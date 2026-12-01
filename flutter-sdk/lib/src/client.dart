import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'models.dart';

class VerifyPassException implements Exception {
  final String message;
  final String? code;
  final int? statusCode;

  /// Extra fields from the API error, e.g. `field` and `faceCount` for
  /// `MULTIPLE_FACES_DETECTED`.
  final Map<String, dynamic>? details;

  /// Seconds to wait before retrying; set when the API answers 429.
  final int? retryAfterSeconds;

  VerifyPassException(
    this.message, {
    this.code,
    this.statusCode,
    this.details,
    this.retryAfterSeconds,
  });

  @override
  String toString() =>
      'VerifyPassException: $message${code != null ? ' (code: $code)' : ''}${statusCode != null ? ' [HTTP $statusCode]' : ''}';
}

/// Default production/live test API base URL.
const String defaultLiveApiBase =
    'https://uybb6wv27prwyijtkcteovvvke0hfkqw.lambda-url.us-east-2.on.aws';

/// Default production/live test hosted verification base URL.
const String defaultLiveHostedBase =
    'https://verify.verix.ifsolutions.org';

/// Decodes the embedded API origin from a self-locating `sdk_v1_...` token.
/// Returns null if the token is not a self-locating v1 token.
String? parseSdkTokenOrigin(String token) {
  if (token.isEmpty) return null;
  final match = RegExp(r'^sdk_v1_([A-Za-z0-9_-]+)$').firstMatch(token);
  if (match == null) return null;
  try {
    var b64 = match.group(1)!;
    b64 = b64.replaceAll('-', '+').replaceAll('_', '/');
    while (b64.length % 4 != 0) {
      b64 += '=';
    }
    final jsonStr = utf8.decode(base64Decode(b64));
    final data = jsonDecode(jsonStr) as Map<String, dynamic>;
    final u = data['u']?.toString();
    if (u != null && u.isNotEmpty) {
      final uri = Uri.parse(u);
      if (uri.hasScheme && uri.hasAuthority) {
        return '${uri.scheme}://${uri.host}${uri.hasPort ? ':${uri.port}' : ''}';
      }
    }
  } catch (_) {}
  return null;
}

class VerifyPassClient {
  final String apiBaseUrl;
  final Duration requestTimeout;
  final http.Client _http;
  final bool _ownsClient;

  VerifyPassClient({
    String? apiBaseUrl,
    this.requestTimeout = const Duration(seconds: 30),
    http.Client? httpClient,
  })  : apiBaseUrl = (apiBaseUrl != null && apiBaseUrl.isNotEmpty)
            ? apiBaseUrl
            : defaultLiveApiBase,
        _http = httpClient ?? http.Client(),
        _ownsClient = httpClient == null;

  void close() {
    if (_ownsClient) _http.close();
  }

  String get _normalizedApiBase => apiBaseUrl.replaceAll(RegExp(r'/+$'), '');

  String _resolveApiBase(String? sdkToken) {
    if (sdkToken != null && sdkToken.isNotEmpty) {
      final tokenBase = parseSdkTokenOrigin(sdkToken);
      if (tokenBase != null) return tokenBase;
    }
    return _normalizedApiBase;
  }

  Map<String, dynamic> _parseJsonObject(http.Response response, String errMsg) {
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is Map<String, dynamic>) return decoded;
    } catch (_) {}
    throw VerifyPassException(errMsg, statusCode: response.statusCode);
  }

  void _throwIfError(
    http.Response response,
    Map<String, dynamic> body,
    String fallbackMessage,
  ) {
    if (response.statusCode < 400 && body['error'] == null) return;
    final rawError = body['error'];
    if (rawError is Map<String, dynamic>) {
      final details = rawError['details'];
      throw VerifyPassException(
        rawError['message']?.toString() ?? fallbackMessage,
        code: rawError['code']?.toString(),
        statusCode: response.statusCode,
        details: details is Map<String, dynamic> ? details : null,
        retryAfterSeconds: int.tryParse(response.headers['retry-after'] ?? ''),
      );
    }
    throw VerifyPassException(
      rawError?.toString() ?? body['message']?.toString() ?? fallbackMessage,
      statusCode: response.statusCode,
    );
  }

  /// Creates a verification session on the VerifyPass API.
  ///
  /// NOTE: In production, sessions should be created by your trusted backend
  /// using your secret API key (`vp_sec_...`). Exposing secret keys inside client
  /// applications is not recommended for production environments.
  Future<VerificationSession> createSession({
    required String secretKey,
    String? customerReference,
    VerificationType verificationType = VerificationType.idAndFace,
  }) async {
    final uri = Uri.parse('$_normalizedApiBase/v1/verification-sessions');
    final response = await _http
        .post(
          uri,
          headers: {
            'Authorization': 'Bearer ${secretKey.trim()}',
            'Content-Type': 'application/json',
          },
          body: jsonEncode({
            if (customerReference != null && customerReference.isNotEmpty)
              'customerReference': customerReference,
            'verificationType': verificationType.value,
          }),
        )
        .timeout(requestTimeout);

    final body = _parseJsonObject(response, 'Server returned invalid JSON response');
    _throwIfError(response, body, 'Session creation failed');
    return VerificationSession.fromJson(body);
  }

  static bool _isHttpsUrl(String value) =>
      value.toLowerCase().startsWith('https://');

  Future<Map<String, dynamic>> _postFaceCompare(
    String path,
    String secretKey,
    Map<String, dynamic> payload,
    Duration timeout,
  ) async {
    // No automatic retry: a compare that timed out may already have run and
    // been metered.
    final response = await _http
        .post(
          Uri.parse('$_normalizedApiBase$path'),
          headers: {
            'Authorization': 'Bearer ${secretKey.trim()}',
            'Content-Type': 'application/json',
          },
          body: jsonEncode(payload),
        )
        .timeout(timeout);
    final body = _parseJsonObject(response, 'Server returned invalid JSON response');
    _throwIfError(response, body, 'Face comparison failed');
    return body;
  }

  /// One image of a request: exactly one of an https URL or base64 text.
  static MapEntry<String, String> _imageSource(
    String urlName,
    String? url,
    String base64Name,
    String? base64,
  ) {
    if ((url == null) == (base64 == null)) {
      throw ArgumentError('Send exactly one of $urlName or $base64Name');
    }
    if (url != null) {
      if (!_isHttpsUrl(url)) {
        throw ArgumentError.value(url, urlName, 'must be an https URL');
      }
      return MapEntry(urlName, url);
    }
    if (base64!.isEmpty) {
      throw ArgumentError.value('', base64Name, 'must not be empty');
    }
    return MapEntry(base64Name, base64);
  }

  /// Compares two faces. Each image is an `https` URL ([image1Url],
  /// [image2Url]) or base64 text of a JPEG, PNG or WebP ([image1Base64],
  /// [image2Base64], e.g. `base64Encode(bytes)`): send exactly one per image.
  /// The second image can instead be [sessionId], the stored selfie of an
  /// approved session. Every image must hold exactly one face.
  ///
  /// No liveness check runs: `matched` is a similarity verdict, not an
  /// identity verification.
  ///
  /// NOTE: this call needs your secret API key (`vp_sec_...`). Call it from
  /// your trusted backend (for example a Dart server). A secret key shipped
  /// inside a mobile or web app can be extracted by anyone.
  Future<FaceCompareResult> compareFaces({
    required String secretKey,
    String? image1Url,
    String? image1Base64,
    String? image2Url,
    String? image2Base64,
    String? sessionId,
    Duration timeout = const Duration(seconds: 45),
  }) async {
    final one = _imageSource('image1Url', image1Url, 'image1Base64', image1Base64);
    if ([image2Url, image2Base64, sessionId].where((v) => v != null).length != 1) {
      throw ArgumentError(
        'Send exactly one of image2Url, image2Base64 or sessionId',
      );
    }
    if (sessionId != null && sessionId.isEmpty) {
      throw ArgumentError.value(sessionId, 'sessionId', 'must not be empty');
    }
    final two = sessionId != null
        ? MapEntry('sessionId', sessionId)
        : _imageSource('image2Url', image2Url, 'image2Base64', image2Base64);
    final body = await _postFaceCompare('/v1/face-compare', secretKey, {
      one.key: one.value,
      two.key: two.value,
    }, timeout);
    return FaceCompareResult.fromJson(body);
  }

  /// Compares the face in [imageUrl] or [imageBase64] (send exactly one) with
  /// each of up to [faceCompareMaxCandidates] candidate URLs. A candidate that
  /// cannot be used fails alone (`FaceCompareBatchItem.isError`); the others
  /// still return.
  ///
  /// NOTE: needs your secret API key; see [compareFaces].
  Future<FaceCompareBatchResult> compareFacesBatch({
    required String secretKey,
    String? imageUrl,
    String? imageBase64,
    required List<String> candidateUrls,
    Duration timeout = const Duration(seconds: 45),
  }) async {
    final probe = _imageSource('imageUrl', imageUrl, 'imageBase64', imageBase64);
    if (candidateUrls.isEmpty ||
        candidateUrls.length > faceCompareMaxCandidates ||
        !candidateUrls.every(_isHttpsUrl)) {
      throw ArgumentError.value(
        candidateUrls,
        'candidateUrls',
        'must be 1 to $faceCompareMaxCandidates https URLs',
      );
    }
    final body = await _postFaceCompare('/v1/face-compare/batch', secretKey, {
      probe.key: probe.value,
      'candidateUrls': candidateUrls,
    }, timeout);
    return FaceCompareBatchResult.fromJson(body);
  }

  /// Polls the session status using the client SDK token.
  ///
  /// Safe to call from client applications; does not require the secret key.
  Future<VerificationStatusResponse> getStatus({
    required String sessionId,
    required String sdkToken,
  }) async {
    final effectiveBase = _resolveApiBase(sdkToken);
    final uri = Uri.parse(
      '$effectiveBase/v1/verification-sessions/$sessionId/status',
    );
    final response = await _http
        .get(
          uri,
          headers: {
            'X-VP-SDK-Token': sdkToken,
            'Accept': 'application/json',
          },
        )
        .timeout(requestTimeout);

    final body = _parseJsonObject(response, 'Failed to parse status response');
    _throwIfError(response, body, 'Failed to get session status');
    return VerificationStatusResponse.fromJson(body);
  }

  /// Periodically polls for a terminal outcome until completed or timed out.
  Future<VerificationStatusResponse> waitForResult({
    required String sessionId,
    required String sdkToken,
    Duration interval = const Duration(seconds: 2),
    Duration timeout = const Duration(minutes: 10),
  }) async {
    final stopwatch = Stopwatch()..start();
    while (stopwatch.elapsed < timeout) {
      final status = await getStatus(sessionId: sessionId, sdkToken: sdkToken);
      if (status.isTerminal) {
        return status;
      }
      await Future.delayed(interval);
    }
    throw TimeoutException('Timed out waiting for verification outcome');
  }

  /// Fetches the full verification result using the secret key.
  Future<VerificationResult> getResult({
    required String sessionId,
    required String secretKey,
  }) async {
    final uri =
        Uri.parse('$_normalizedApiBase/v1/verification-sessions/$sessionId/result');
    final response = await _http
        .get(
          uri,
          headers: {
            'Authorization': 'Bearer ${secretKey.trim()}',
            'Accept': 'application/json',
          },
        )
        .timeout(requestTimeout);

    final body = _parseJsonObject(response, 'Failed to parse verification result');
    _throwIfError(response, body, 'Failed to fetch result');
    return VerificationResult.fromJson(body);
  }

  /// Reopens a terminal-but-retryable session for another attempt,
  /// generating a new attemptId and reissuing the liveness challenge.
  Future<VerificationSession> retrySession({
    required String sessionId,
    required String sdkToken,
    String? attemptId,
    String verificationType = 'ID_AND_FACE',
    String? hostedBaseUrl,
  }) async {
    // Result-only screens may not have retained the creation response. Fetch
    // the current attempt before retrying; never weaken the server's fence.
    final currentAttemptId = attemptId ??
        (await getStatus(sessionId: sessionId, sdkToken: sdkToken)).attemptId;
    final effectiveBase = _resolveApiBase(sdkToken);
    final uri =
        Uri.parse('$effectiveBase/v1/verification-sessions/$sessionId/retry');
    final response = await _http
        .post(
          uri,
          headers: {
            'X-VP-SDK-Token': sdkToken,
            'Content-Type': 'application/json',
          },
          body: jsonEncode({
            'sdkToken': sdkToken,
            if (currentAttemptId != null) 'attemptId': currentAttemptId,
          }),
        )
        .timeout(requestTimeout);

    final body = _parseJsonObject(response, 'Server returned invalid JSON response');
    _throwIfError(response, body, 'Retry failed');

    return VerificationSession(
      sessionId: sessionId,
      sdkToken: sdkToken,
      attemptId: body['attemptId'] as String?,
      verificationType: verificationType,
      hostedBaseUrl: hostedBaseUrl,
      raw: body,
    );
  }
}
