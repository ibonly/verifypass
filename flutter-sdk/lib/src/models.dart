import 'client.dart' show defaultLiveHostedBase;

enum VerificationType {
  idAndFace('ID_AND_FACE', 'ID + Face (document, liveness, selfie)'),
  faceOnly('FACE_ONLY', 'Face only (liveness, selfie)'),
  idOnly('ID_ONLY', 'ID only (document)');

  final String value;
  final String label;

  const VerificationType(this.value, this.label);

  static VerificationType fromValue(String value) {
    return VerificationType.values.firstWhere(
      (t) => t.value == value,
      orElse: () => VerificationType.idAndFace,
    );
  }
}

class VerificationSession {
  final String sessionId;
  final String sdkToken;
  final String? attemptId;
  final String verificationType;
  final String? customerReference;
  final String? hostedBaseUrl;
  final String? hostedUrl;
  final DateTime? expiresAt;
  final Map<String, dynamic> raw;

  VerificationSession({
    required this.sessionId,
    required this.sdkToken,
    this.attemptId,
    required this.verificationType,
    this.customerReference,
    this.hostedBaseUrl,
    this.hostedUrl,
    this.expiresAt,
    required this.raw,
  });

  factory VerificationSession.fromJson(Map<String, dynamic> json) {
    final rawHostedUrl = json['hostedUrl'] as String?;
    String? derivedBase;
    if (rawHostedUrl != null && rawHostedUrl.isNotEmpty) {
      try {
        final parsed = Uri.parse(rawHostedUrl);
        if (parsed.hasScheme && parsed.hasAuthority) {
          derivedBase =
              '${parsed.scheme}://${parsed.host}${parsed.hasPort ? ':${parsed.port}' : ''}';
        }
      } catch (_) {}
    }

    return VerificationSession(
      sessionId: json['sessionId'] as String,
      sdkToken: json['sdkToken'] as String,
      attemptId: json['attemptId'] as String?,
      verificationType: (json['verificationType'] as String?) ?? 'ID_AND_FACE',
      customerReference: json['customerReference'] as String?,
      hostedBaseUrl: (json['hostedBaseUrl'] as String?) ?? derivedBase,
      hostedUrl: rawHostedUrl,
      expiresAt: json['expiresAt'] != null
          ? DateTime.tryParse(json['expiresAt'].toString())
          : null,
      raw: json,
    );
  }

  /// Convenience constructor when the host app only has [sessionId] and [sdkToken]
  /// from its backend.
  factory VerificationSession.credentials({
    required String sessionId,
    required String sdkToken,
    String? hostedBaseUrl,
    String? attemptId,
  }) {
    return VerificationSession(
      sessionId: sessionId,
      sdkToken: sdkToken,
      attemptId: attemptId,
      verificationType: 'ID_AND_FACE',
      hostedBaseUrl: hostedBaseUrl,
      raw: const <String, dynamic>{},
    );
  }

  /// Builds the URL for the hosted verification flow.
  ///
  /// [baseUrl] is optional (pass null to use the session's [hostedBaseUrl],
  /// derived origin from [hostedUrl], or the live test hosted service).
  /// [redirectUrl] can be a custom app URI like `verifypass://complete`
  /// or a standard HTTPS callback.
  Uri buildHostedUri(String? baseUrl, {String? redirectUrl}) {
    String? derivedFromHostedUrl;
    if (hostedUrl != null && hostedUrl!.isNotEmpty) {
      try {
        final parsed = Uri.parse(hostedUrl!);
        if (parsed.hasScheme && parsed.host.isNotEmpty) {
          derivedFromHostedUrl =
              '${parsed.scheme}://${parsed.host}${parsed.hasPort ? ':${parsed.port}' : ''}';
        }
      } catch (_) {}
    }
    final effectiveBase = (baseUrl != null && baseUrl.isNotEmpty)
        ? baseUrl
        : (hostedBaseUrl ?? derivedFromHostedUrl ?? defaultLiveHostedBase);
    final cleanBase = effectiveBase.replaceAll(RegExp(r'/+$'), '');
    final uri = Uri.parse('$cleanBase/session/$sessionId');
    final fragParams = <String, String>{
      't': sdkToken,
      if (redirectUrl != null && redirectUrl.isNotEmpty) 'r': redirectUrl,
    };
    final fragment = fragParams.entries
        .map((e) => '${Uri.encodeComponent(e.key)}=${Uri.encodeComponent(e.value)}')
        .join('&');
    return uri.replace(fragment: fragment);
  }
}

mixin VerificationOutcomeScoring {
  double? get livenessScore;
  double? get selfieScore;
  String get status;

  /// Returns true if both liveness confidence and selfie frontal score
  /// are strictly greater than 60% (0.60).
  bool get meetsSixtyPercentThreshold =>
      livenessScore != null &&
      selfieScore != null &&
      livenessScore! > 0.60 &&
      selfieScore! > 0.60;

  /// Returns true if either liveness confidence or selfie frontal score
  /// is less than or equal to 60% (0.60), prompting a retry.
  bool get shouldPromptRetry =>
      (livenessScore != null && livenessScore! <= 0.60) ||
      (selfieScore != null && selfieScore! <= 0.60);

  /// Effective status considering the 60% auto-approval threshold rule:
  /// - Automatically 'approved' if both liveness confidence and selfie frontal score > 60%
  ///   and the backend did not already record a hard rejection/failure/expiry.
  /// - 'retry_required' if either score <= 60%.
  /// - Otherwise falls back to raw backend status.
  String get effectiveStatus {
    if (['rejected', 'failed', 'expired', 'cancelled'].contains(status)) {
      return status;
    }
    if (meetsSixtyPercentThreshold) return 'approved';
    if (shouldPromptRetry) return 'retry_required';
    return status;
  }

  bool get isApproved => effectiveStatus == 'approved';
  bool get isManualReview => effectiveStatus == 'manual_review';
  bool get isRejected => effectiveStatus == 'rejected';
}

class VerificationStatusResponse with VerificationOutcomeScoring {
  final bool success;
  final String sessionId;
  @override
  final String status;
  final String? attemptId;
  final List<String> reasonCodes;
  @override
  final double? livenessScore;
  @override
  final double? selfieScore;
  final Map<String, dynamic> raw;

  VerificationStatusResponse({
    required this.success,
    required this.sessionId,
    required this.status,
    this.attemptId,
    required this.reasonCodes,
    this.livenessScore,
    this.selfieScore,
    required this.raw,
  });

  factory VerificationStatusResponse.fromJson(Map<String, dynamic> json) {
    final decision = json['decision'] as Map<String, dynamic>?;
    final reasonCodesList = decision != null && decision['reasonCodes'] is List
        ? (decision['reasonCodes'] as List).map((e) => e.toString()).toList()
        : <String>[];

    final liveness = json['liveness'] as Map<String, dynamic>?;
    final lScore = (liveness?['score'] as num?)?.toDouble() ??
        (json['livenessScore'] as num?)?.toDouble();
    final sScore = (liveness?['selfieScore'] as num?)?.toDouble() ??
        (json['selfieScore'] as num?)?.toDouble();

    return VerificationStatusResponse(
      success: json['success'] == true,
      sessionId: json['sessionId'] as String? ?? '',
      status: json['status'] as String? ?? 'unknown',
      attemptId: json['attemptId'] as String?,
      reasonCodes: reasonCodesList,
      livenessScore: lScore,
      selfieScore: sScore,
      raw: json,
    );
  }

  bool get isTerminal =>
      ['approved', 'rejected', 'manual_review', 'failed', 'expired', 'cancelled']
          .contains(status);

  bool get isFailed => status == 'failed';
  bool get isExpired => status == 'expired';
  bool get isCancelled => status == 'cancelled';
}

class VerificationResult with VerificationOutcomeScoring {
  final bool success;
  final String sessionId;
  @override
  final String status;
  final String? riskLevel;
  final String? customerReference;
  final String? verificationType;
  final List<String> reasonCodes;

  // Document details
  final String? documentStatus;
  final double? ocrConfidence;
  final Map<String, dynamic>? extractedData;

  // Liveness details
  final String? livenessStatus;
  @override
  final double? livenessScore;
  @override
  final double? selfieScore;
  final String? activeStatus;
  final Map<String, dynamic>? livenessChallenge;

  // Face match
  final String? faceMatchStatus;
  final double? faceMatchScore;

  final DateTime? completedAt;
  final Map<String, dynamic> raw;

  VerificationResult({
    required this.success,
    required this.sessionId,
    required this.status,
    this.riskLevel,
    this.customerReference,
    this.verificationType,
    required this.reasonCodes,
    this.documentStatus,
    this.ocrConfidence,
    this.extractedData,
    this.livenessStatus,
    this.livenessScore,
    this.selfieScore,
    this.activeStatus,
    this.livenessChallenge,
    this.faceMatchStatus,
    this.faceMatchScore,
    this.completedAt,
    required this.raw,
  });

  factory VerificationResult.fromJson(Map<String, dynamic> json) {
    final decision = json['decision'] as Map<String, dynamic>?;
    final codes = decision != null && decision['reasonCodes'] is List
        ? (decision['reasonCodes'] as List).map((e) => e.toString()).toList()
        : <String>[];

    final doc = json['document'] as Map<String, dynamic>?;
    final liveness = json['liveness'] as Map<String, dynamic>?;
    final faceMatch = json['faceMatch'] as Map<String, dynamic>?;
    final lc = json['livenessChallenge'] as Map<String, dynamic>?;

    return VerificationResult(
      success: json['success'] == true,
      sessionId: json['sessionId'] as String? ?? '',
      status: json['status'] as String? ?? 'unknown',
      riskLevel: json['riskLevel'] as String?,
      customerReference: json['customerReference'] as String?,
      verificationType: json['verificationType'] as String?,
      reasonCodes: codes,
      documentStatus: doc?['status'] as String?,
      ocrConfidence: (doc?['ocrConfidence'] as num?)?.toDouble(),
      extractedData: doc?['extractedData'] as Map<String, dynamic>?,
      livenessStatus: liveness?['status'] as String?,
      livenessScore: (liveness?['score'] as num?)?.toDouble(),
      selfieScore: (liveness?['selfieScore'] as num?)?.toDouble(),
      activeStatus: liveness?['activeStatus'] as String?,
      livenessChallenge: lc,
      faceMatchStatus: faceMatch?['status'] as String?,
      faceMatchScore: (faceMatch?['similarityScore'] as num?)?.toDouble(),
      completedAt: json['completedAt'] != null
          ? DateTime.tryParse(json['completedAt'].toString())
          : null,
      raw: json,
    );
  }
}

/// Most candidates one `compareFacesBatch` call accepts.
const int faceCompareMaxCandidates = 10;

/// Verdict of a standalone face comparison.
enum FaceCompareStatus {
  matched('matched'),
  review('review'),
  notMatched('not_matched'),
  noFace('no_face'),

  /// Batch only: this candidate could not be compared.
  error('error'),

  /// A status this SDK version does not know. Treat it as not matched.
  unknown('unknown');

  final String value;

  const FaceCompareStatus(this.value);

  static FaceCompareStatus fromValue(String? value) {
    return FaceCompareStatus.values.firstWhere(
      (s) => s.value == value,
      orElse: () => FaceCompareStatus.unknown,
    );
  }
}

/// What the detector saw in one image.
class FaceInfo {
  /// Faces found (0 when the status is `no_face`).
  final int count;

  /// Width of the face in pixels; small faces give less reliable scores.
  final double? widthPx;

  /// Degrees the image was turned to find a face (0, 90, 180 or 270).
  final int rotated;

  const FaceInfo({required this.count, this.widthPx, this.rotated = 0});

  factory FaceInfo.fromJson(Map<String, dynamic>? json) {
    return FaceInfo(
      count: (json?['count'] as num?)?.toInt() ?? 0,
      widthPx: (json?['widthPx'] as num?)?.toDouble(),
      rotated: (json?['rotated'] as num?)?.toInt() ?? 0,
    );
  }
}

/// Score bands of the engine that answered. Scores are only comparable
/// against these, never against a fixed number.
class FaceCompareThresholds {
  final double reject;
  final double pass;

  const FaceCompareThresholds({required this.reject, required this.pass});

  factory FaceCompareThresholds.fromJson(Map<String, dynamic>? json) {
    return FaceCompareThresholds(
      reject: (json?['reject'] as num?)?.toDouble() ?? 0,
      pass: (json?['pass'] as num?)?.toDouble() ?? 0,
    );
  }
}

Map<String, dynamic>? _asMap(Object? value) =>
    value is Map<String, dynamic> ? value : null;

List<String> _asStrings(Object? value) =>
    value is List ? value.map((e) => e.toString()).toList() : <String>[];

/// Result of `VerifyPassClient.compareFaces`.
class FaceCompareResult {
  final FaceCompareStatus status;

  /// Similarity on the engine's own scale; null when a face is missing.
  final double? score;

  /// `NO_FACE_*`, `ROTATED_*`, `SMALL_FACE_*`.
  final List<String> warnings;

  /// How the second image was given: `url`, `base64` or `session`.
  final String reference;
  final FaceInfo image1;
  final FaceInfo image2;
  final FaceCompareThresholds thresholds;
  final String? provider;
  final String? modelVersion;
  final Map<String, dynamic> raw;

  const FaceCompareResult({
    required this.status,
    this.score,
    this.warnings = const [],
    this.reference = 'url',
    required this.image1,
    required this.image2,
    required this.thresholds,
    this.provider,
    this.modelVersion,
    this.raw = const {},
  });

  /// True only for an outright match. `review` is not a match.
  bool get isMatch => status == FaceCompareStatus.matched;

  factory FaceCompareResult.fromJson(Map<String, dynamic> json) {
    final faces = _asMap(json['faces']);
    return FaceCompareResult(
      status: FaceCompareStatus.fromValue(json['status'] as String?),
      score: (json['score'] as num?)?.toDouble(),
      warnings: _asStrings(json['warnings']),
      reference: (json['reference'] as String?) ?? 'url',
      image1: FaceInfo.fromJson(_asMap(faces?['image1'])),
      image2: FaceInfo.fromJson(_asMap(faces?['image2'])),
      thresholds: FaceCompareThresholds.fromJson(_asMap(json['thresholds'])),
      provider: json['provider'] as String?,
      modelVersion: json['modelVersion'] as String?,
      raw: json,
    );
  }
}

/// One candidate of a batch comparison.
class FaceCompareBatchItem {
  /// Position in the `candidateUrls` you sent.
  final int index;
  final FaceCompareStatus status;
  final double? score;
  final List<String> warnings;
  final FaceInfo? face;

  /// Set when [isError]: why this candidate could not be compared.
  final String? errorCode;
  final String? errorMessage;

  const FaceCompareBatchItem({
    required this.index,
    required this.status,
    this.score,
    this.warnings = const [],
    this.face,
    this.errorCode,
    this.errorMessage,
  });

  bool get isError => status == FaceCompareStatus.error;
  bool get isMatch => status == FaceCompareStatus.matched;

  factory FaceCompareBatchItem.fromJson(Map<String, dynamic> json) {
    final error = _asMap(json['error']);
    final face = _asMap(json['face']);
    return FaceCompareBatchItem(
      index: (json['index'] as num?)?.toInt() ?? 0,
      status: FaceCompareStatus.fromValue(json['status'] as String?),
      score: (json['score'] as num?)?.toDouble(),
      warnings: _asStrings(json['warnings']),
      face: face == null ? null : FaceInfo.fromJson(face),
      errorCode: error?['code']?.toString(),
      errorMessage: error?['message']?.toString(),
    );
  }
}

/// Result of `VerifyPassClient.compareFacesBatch`.
class FaceCompareBatchResult {
  /// Index into `candidateUrls` of the best outright match, or null.
  final int? bestMatch;
  final FaceInfo probe;
  final List<FaceCompareBatchItem> results;
  final FaceCompareThresholds thresholds;
  final String? provider;
  final String? modelVersion;
  final Map<String, dynamic> raw;

  const FaceCompareBatchResult({
    this.bestMatch,
    required this.probe,
    required this.results,
    required this.thresholds,
    this.provider,
    this.modelVersion,
    this.raw = const {},
  });

  factory FaceCompareBatchResult.fromJson(Map<String, dynamic> json) {
    final results = json['results'];
    return FaceCompareBatchResult(
      bestMatch: (json['bestMatch'] as num?)?.toInt(),
      probe: FaceInfo.fromJson(_asMap(json['probe'])),
      results: results is List
          ? results
              .whereType<Map<String, dynamic>>()
              .map(FaceCompareBatchItem.fromJson)
              .toList()
          : <FaceCompareBatchItem>[],
      thresholds: FaceCompareThresholds.fromJson(_asMap(json['thresholds'])),
      provider: json['provider'] as String?,
      modelVersion: json['modelVersion'] as String?,
      raw: json,
    );
  }
}
