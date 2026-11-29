import 'package:core/core.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

Restaurant restaurant(Map<String, dynamic> extra) =>
    Restaurant.fromMap('rest_1', {'name': 'R', 'planId': 'free', ...extra});

void main() {
  group('AiAccess (mirrors aiAccessFor in Functions)', () {
    test('Free has AI off, Pro on, with the agreed quotas', () {
      expect(
        AiAccess.of(restaurant({}), AiFeature.descriptions).enabled,
        isFalse,
      );
      final pro = restaurant({'planId': 'pro'});
      final d = AiAccess.of(pro, AiFeature.descriptions);
      expect(d.enabled, isTrue);
      expect(d.dailyLimit, 100);
      expect(AiAccess.of(pro, AiFeature.menuImport).dailyLimit, 5);
      expect(AiAccess.of(pro, AiFeature.chat).dailyLimit, 500);
    });

    test('the plan copy wins over the plan id, and an override over both', () {
      final r = restaurant({
        'planId': 'pro',
        'planFeatures': {'aiDescriptions': false, 'aiDailyChat': 50},
        'aiOverrides': {
          'chat': false,
          'dailyDescriptions': 7,
          'menuImport': 'yes',
        },
      });
      expect(AiAccess.of(r, AiFeature.descriptions).enabled, isFalse);
      expect(AiAccess.of(r, AiFeature.descriptions).dailyLimit, 7);
      expect(AiAccess.of(r, AiFeature.chat).enabled, isFalse);
      expect(AiAccess.of(r, AiFeature.chat).dailyLimit, 50);
      // A malformed override is ignored.
      expect(AiAccess.of(r, AiFeature.menuImport).enabled, isTrue);
    });
  });

  test('AiDescriptionDraft reads only the languages it lists', () {
    final d = AiDescriptionDraft.fromMap('i1', {
      'status': 'draft',
      'languages': ['en', 'ar', 'xx'],
      'en': 'Rice.',
      'ar': 'أرز.',
      'ta': 'ignored',
      'tone': 'premium',
    });
    expect(d.isPending, isTrue);
    expect(d.languages, [MenuLanguage.en, MenuLanguage.ar]);
    expect(d.text, {MenuLanguage.en: 'Rice.', MenuLanguage.ar: 'أرز.'});
    expect(d.tone, DescriptionTone.premium);
    expect(MenuLanguage.ar.direction, TextDirection.rtl);
  });

  test(
    'ItemTranslation is current only for the English it was approved with',
    () {
      final t = ItemTranslation.fromMap('i1', {
        'description': {'ta': 'சாதம்', 'ar': ''},
        'forText': 'Rice. ',
        'source': 'owner',
      });
      expect(t.description, {MenuLanguage.ta: 'சாதம்'});
      expect(t.fromOwner, isTrue);
      expect(t.isCurrentFor('Rice.'), isTrue);
      expect(t.isCurrentFor('Rice and dal.'), isFalse);
    },
  );

  test('AiBatch progress', () {
    final open = AiBatch.fromMap('b1', {
      'status': 'in_progress',
      'counts': {'total': 40, 'processing': 30},
    });
    expect(open.status.isOpen, isTrue);
    expect(open.done, 10);
    final ended = AiBatch.fromMap('b1', {
      'status': 'ended',
      'counts': {'total': 40, 'succeeded': 38, 'failed': 2},
    });
    expect(ended.done, 40);
  });

  test('BulkDescriptionResult', () {
    expect(
      BulkDescriptionResult.fromJson({'mode': 'none', 'count': 0}),
      isA<BulkNothing>(),
    );
    final done =
        BulkDescriptionResult.fromJson({
              'mode': 'sync',
              'count': 3,
              'succeeded': ['a', 'b'],
              'failed': [{}],
            })
            as BulkDone;
    expect((done.succeeded, done.failed), (2, 1));
    final queued =
        BulkDescriptionResult.fromJson({
              'mode': 'batch',
              'count': 40,
              'batchId': 'b1',
            })
            as BulkQueued;
    expect(queued.batchId, 'b1');
  });

  test('DescriptionFacts sends only what was filled in', () {
    expect(
      const DescriptionFacts(
        ingredients: ' ',
        spiceLevel: SpiceLevel.hot,
      ).toJson(),
      {'spiceLevel': 'hot'},
    );
  });
}
