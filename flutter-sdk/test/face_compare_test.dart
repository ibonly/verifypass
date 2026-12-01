import 'dart:async';
import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:verifypass_flutter/verifypass_flutter.dart';

const key = 'vp_sec_test_abc123';
const a = 'https://img.example/a.jpg';
const b = 'https://img.example/b.jpg';

VerifyPassClient clientFor(MockClient mock) =>
    VerifyPassClient(apiBaseUrl: 'https://api.example/', httpClient: mock);

void main() {
  group('compareFaces', () {
    test('posts two URLs with the secret key and parses the result', () async {
      late http.Request sent;
      final mock = MockClient((request) async {
        sent = request;
        return http.Response(jsonEncode({
          'status': 'matched', 'score': 0.69, 'warnings': ['ROTATED_IMAGE1'],
          'reference': 'url',
          'faces': {
            'image1': {'count': 1, 'widthPx': 317.4, 'rotated': 90},
            'image2': {'count': 1, 'widthPx': 428, 'rotated': 0},
          },
          'thresholds': {'reject': 0.28, 'pass': 0.42},
          'provider': 'onnx', 'modelVersion': null,
        }), 200);
      });
      final result = await clientFor(mock)
          .compareFaces(secretKey: ' $key\n', image1Url: a, image2Url: b);

      expect(sent.method, 'POST');
      expect(sent.url.toString(), 'https://api.example/v1/face-compare');
      expect(sent.headers['Authorization'], 'Bearer $key');
      expect(jsonDecode(sent.body), {'image1Url': a, 'image2Url': b});
      expect(result.status, FaceCompareStatus.matched);
      expect(result.isMatch, isTrue);
      expect(result.score, 0.69);
      expect(result.warnings, ['ROTATED_IMAGE1']);
      expect(result.reference, 'url');
      expect(result.image1.count, 1);
      expect(result.image1.widthPx, 317.4);
      expect(result.image1.rotated, 90);
      expect(result.image2.widthPx, 428.0);
      expect(result.thresholds.reject, 0.28);
      expect(result.thresholds.pass, 0.42);
      expect(result.provider, 'onnx');
      expect(result.modelVersion, isNull);
    });

    test('session reference sends sessionId and no image2Url', () async {
      late http.Request sent;
      final mock = MockClient((request) async {
        sent = request;
        return http.Response(jsonEncode({
          'status': 'review', 'score': 0.35, 'reference': 'session',
        }), 200);
      });
      final result = await clientFor(mock)
          .compareFaces(secretKey: key, image1Url: a, sessionId: 'vps_1');
      expect(jsonDecode(sent.body), {'image1Url': a, 'sessionId': 'vps_1'});
      expect(result.status, FaceCompareStatus.review);
      expect(result.isMatch, isFalse);
      expect(result.reference, 'session');
      // absent optional fields do not throw
      expect(result.warnings, isEmpty);
      expect(result.image1.count, 0);
    });

    test('no_face has a null score; an unknown status is never a match', () {
      final none = FaceCompareResult.fromJson(
          {'status': 'no_face', 'score': null, 'warnings': ['NO_FACE_IMAGE1']});
      expect(none.status, FaceCompareStatus.noFace);
      expect(none.score, isNull);
      final future = FaceCompareResult.fromJson({'status': 'something_new'});
      expect(future.status, FaceCompareStatus.unknown);
      expect(future.isMatch, isFalse);
      expect(FaceCompareResult.fromJson({'status': 'not_matched'}).status,
          FaceCompareStatus.notMatched);
    });

    test('base64 images go in the Base64 fields', () async {
      final bodies = <Object?>[];
      final client = clientFor(MockClient((request) async {
        bodies.add(jsonDecode(request.body));
        return http.Response(
            request.url.path.endsWith('/batch')
                ? '{"bestMatch":null,"probe":{"count":1},"results":[]}'
                : '{"status":"matched","score":0.9,"reference":"base64"}',
            200);
      }));
      final both = await client.compareFaces(secretKey: key, image1Base64: 'AAAA', image2Base64: 'BBBB');
      expect(both.reference, 'base64');
      await client.compareFaces(secretKey: key, image1Url: a, image2Base64: 'BBBB');
      await client.compareFaces(secretKey: key, image1Base64: 'AAAA', sessionId: 'vps_1');
      await client.compareFacesBatch(secretKey: key, imageBase64: 'AAAA', candidateUrls: [b]);
      expect(bodies, [
        {'image1Base64': 'AAAA', 'image2Base64': 'BBBB'},
        {'image1Url': a, 'image2Base64': 'BBBB'},
        {'image1Base64': 'AAAA', 'sessionId': 'vps_1'},
        {'imageBase64': 'AAAA', 'candidateUrls': [b]},
      ]);
    });

    test('bad input throws before any request', () async {
      var calls = 0;
      final client = clientFor(MockClient((request) async {
        calls++;
        return http.Response('{}', 200);
      }));
      final bad = <Future<Object?> Function()>[
        () => client.compareFaces(secretKey: key, image1Url: 'http://x/a.jpg', image2Url: b),
        () => client.compareFaces(secretKey: key, image1Url: 'data:image/jpeg;base64,AA', image2Url: b),
        () => client.compareFaces(secretKey: key, image1Url: a),
        () => client.compareFaces(secretKey: key, image1Url: a, image2Url: b, sessionId: 'vps_1'),
        () => client.compareFaces(secretKey: key, image1Url: a, image2Url: 'ftp://x'),
        () => client.compareFaces(secretKey: key, image1Url: a, sessionId: ''),
        () => client.compareFaces(secretKey: key, image2Url: b),
        () => client.compareFaces(secretKey: key, image1Url: a, image1Base64: 'AAAA', image2Url: b),
        () => client.compareFaces(secretKey: key, image1Base64: 'AAAA', image2Url: b, image2Base64: 'AAAA'),
        () => client.compareFaces(secretKey: key, image1Base64: '', image2Url: b),
        () => client.compareFacesBatch(secretKey: key, imageUrl: a, imageBase64: 'AAAA', candidateUrls: [b]),
        () => client.compareFacesBatch(secretKey: key, candidateUrls: [b]),
        () => client.compareFacesBatch(secretKey: key, imageUrl: a, candidateUrls: []),
        () => client.compareFacesBatch(secretKey: key, imageUrl: a, candidateUrls: List.filled(11, b)),
        () => client.compareFacesBatch(secretKey: key, imageUrl: a, candidateUrls: [b, 'nope']),
        () => client.compareFacesBatch(secretKey: key, imageUrl: 'nope', candidateUrls: [b]),
      ];
      for (final call in bad) {
        await expectLater(call(), throwsArgumentError);
      }
      expect(calls, 0);
    });

    test('API errors keep code, status, details and Retry-After', () async {
      final multi = clientFor(MockClient((request) async => http.Response(
          jsonEncode({
            'success': false,
            'error': {
              'code': 'MULTIPLE_FACES_DETECTED',
              'message': 'image2Url: 2 faces detected',
              'details': {'field': 'image2Url', 'faceCount': 2},
            },
          }),
          422)));
      await expectLater(
        multi.compareFaces(secretKey: key, image1Url: a, image2Url: b),
        throwsA(isA<VerifyPassException>()
            .having((e) => e.code, 'code', 'MULTIPLE_FACES_DETECTED')
            .having((e) => e.statusCode, 'statusCode', 422)
            .having((e) => e.details?['field'], 'field', 'image2Url')
            .having((e) => e.details?['faceCount'], 'faceCount', 2)
            .having((e) => e.retryAfterSeconds, 'retryAfter', isNull)),
      );

      final limited = clientFor(MockClient((request) async => http.Response(
          jsonEncode({'error': {'code': 'RATE_LIMITED', 'message': 'Too many requests'}}),
          429,
          headers: {'retry-after': '60'})));
      await expectLater(
        limited.compareFaces(secretKey: key, image1Url: a, image2Url: b),
        throwsA(isA<VerifyPassException>()
            .having((e) => e.code, 'code', 'RATE_LIMITED')
            .having((e) => e.retryAfterSeconds, 'retryAfter', 60)),
      );

      for (final entry in {400: 'VALIDATION_ERROR', 401: 'INVALID_API_KEY', 404: 'SESSION_NOT_FOUND', 503: 'PROVIDER_UNAVAILABLE'}.entries) {
        final client = clientFor(MockClient((request) async => http.Response(
            jsonEncode({'error': {'code': entry.value, 'message': 'm'}}), entry.key)));
        await expectLater(
          client.compareFaces(secretKey: key, image1Url: a, image2Url: b),
          throwsA(isA<VerifyPassException>()
              .having((e) => e.code, 'code', entry.value)
              .having((e) => e.statusCode, 'statusCode', entry.key)),
        );
      }
    });

    test('a non-JSON answer is a VerifyPassException with the status', () async {
      final client = clientFor(
          MockClient((request) async => http.Response('<html>Bad gateway</html>', 502)));
      await expectLater(
        client.compareFaces(secretKey: key, image1Url: a, image2Url: b),
        throwsA(isA<VerifyPassException>().having((e) => e.statusCode, 'statusCode', 502)),
      );
    });

    test('a timeout is not retried', () async {
      var calls = 0;
      final client = clientFor(MockClient((request) async {
        calls++;
        await Future<void>.delayed(const Duration(milliseconds: 200));
        return http.Response('{}', 200);
      }));
      await expectLater(
        client.compareFaces(
            secretKey: key, image1Url: a, image2Url: b,
            timeout: const Duration(milliseconds: 20)),
        throwsA(isA<TimeoutException>()),
      );
      expect(calls, 1);
    });
  });

  group('compareFacesBatch', () {
    test('posts probe and candidates; a failed candidate is an item, not a throw', () async {
      late http.Request sent;
      final mock = MockClient((request) async {
        sent = request;
        return http.Response(jsonEncode({
          'bestMatch': 1,
          'probe': {'count': 1, 'widthPx': 317, 'rotated': 0},
          'results': [
            {'index': 0, 'status': 'not_matched', 'score': -0.03, 'warnings': [], 'face': {'count': 1, 'widthPx': 395, 'rotated': 0}},
            {'index': 1, 'status': 'matched', 'score': 0.69, 'warnings': [], 'face': {'count': 1, 'widthPx': 428, 'rotated': 0}},
            {'index': 2, 'status': 'error', 'score': null, 'error': {'code': 'MULTIPLE_FACES_DETECTED', 'message': 'candidateUrls[2]: 2 faces detected'}},
          ],
          'thresholds': {'reject': 0.28, 'pass': 0.42},
          'provider': 'onnx', 'modelVersion': null,
        }), 200);
      });
      final result = await clientFor(mock).compareFacesBatch(
          secretKey: key, imageUrl: a, candidateUrls: [b, a, b]);

      expect(sent.url.toString(), 'https://api.example/v1/face-compare/batch');
      expect(sent.headers['Authorization'], 'Bearer $key');
      expect(jsonDecode(sent.body), {'imageUrl': a, 'candidateUrls': [b, a, b]});
      expect(result.bestMatch, 1);
      expect(result.probe.count, 1);
      expect(result.results.map((r) => r.status), [
        FaceCompareStatus.notMatched, FaceCompareStatus.matched, FaceCompareStatus.error,
      ]);
      expect(result.results[1].isMatch, isTrue);
      expect(result.results[1].face?.widthPx, 428.0);
      expect(result.results[2].isError, isTrue);
      expect(result.results[2].score, isNull);
      expect(result.results[2].face, isNull);
      expect(result.results[2].errorCode, 'MULTIPLE_FACES_DETECTED');
      expect(result.thresholds.pass, 0.42);
    });

    test('no match gives a null bestMatch', () {
      final result = FaceCompareBatchResult.fromJson({'bestMatch': null, 'results': []});
      expect(result.bestMatch, isNull);
      expect(result.results, isEmpty);
    });
  });
}
