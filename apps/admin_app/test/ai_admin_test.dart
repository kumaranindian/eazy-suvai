// M14: AI settings per restaurant, AI fields in the plan editor, AI usage.
import 'package:admin_app/features/ai/ai_pages.dart';
import 'package:admin_app/features/catalog/catalog_pages.dart';
import 'package:admin_app/router/app_router.dart';
import 'package:admin_app/widgets/admin_widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'admin_pages_test.dart' show api, open;
import 'fake_admin_api.dart';

Map<String, Object?> feature({
  bool plan = false,
  int planLimit = 100,
  bool? override,
  int? overrideLimit,
}) => {
  'planEnabled': plan,
  'planDailyLimit': planLimit,
  'overrideEnabled': override,
  'overrideDailyLimit': overrideLimit,
  'enabled': override ?? plan,
  'dailyLimit': overrideLimit ?? planLimit,
};

FakeAdminApi aiApi() {
  final a = api();
  a.handlers['adminGetRestaurantAi'] = (_) => {
    'restaurantId': 'r1',
    'planId': 'free',
    'features': {
      'descriptions': feature(),
      'menuImport': feature(planLimit: 5),
      'chat': feature(planLimit: 500, override: true, overrideLimit: 50),
      'images': feature(planLimit: 50),
    },
    'usage': [
      {
        'day': '2026-11-29',
        'calls': {'chat': 12},
        'errors': {'chat': 1},
        'costMicroUsd': 25000,
      },
    ],
  };
  a.handlers['adminAiUsage'] = (d) => {
    'days': d['days'],
    'totals': {
      'costMicroUsd': 1250000,
      'calls': 340,
      'errors': 4,
      'tokens': {'in': 900000, 'out': 120000, 'cacheRead': 600000},
    },
    'byFeature': {
      'descriptions': {'calls': 100, 'errors': 2},
      'menuImport': {'calls': 20, 'errors': 2},
      'chat': {'calls': 220, 'errors': 0},
      'images': {'calls': 7, 'errors': 3},
    },
    'byModel': {
      'claude-sonnet-5-5': {'calls': 120, 'costMicroUsd': 1100000},
      'claude-haiku-5-5': {'calls': 220, 'costMicroUsd': 150000},
    },
    'byDay': [
      {'day': '2026-11-28', 'costMicroUsd': 500000, 'calls': 140, 'errors': 1},
      {'day': '2026-11-29', 'costMicroUsd': 750000, 'calls': 200, 'errors': 3},
    ],
    'topRestaurants': [
      {
        'restaurantId': 'r2',
        'name': 'Al Bait',
        'planId': 'pro',
        'costMicroUsd': 900000,
        'calls': 200,
      },
    ],
  };
  return a;
}

void main() {
  testWidgets('restaurant detail: AI state per feature and audited overrides', (
    tester,
  ) async {
    final a = aiApi();
    final app = await open(tester, a, Routes.restaurant('r1'));
    await tester.ensureVisible(find.byKey(AiAdminKeys.card));
    expect(find.text('AI features'), findsOneWidget);
    expect(
      find.textContaining('Overridden for this restaurant'),
      findsOneWidget,
    );
    expect(
      find.textContaining('Last 30 days: 12 calls, 1 errors, \$0.03 estimated'),
      findsOneWidget,
    );
    expect(find.text('50 a day'), findsOneWidget);
    // M15: dish illustrations has its own row (off on Free).
    expect(find.text('Dish illustrations'), findsOneWidget);
    expect(find.byKey(AiAdminKeys.state('images')), findsOneWidget);

    await tester.ensureVisible(find.byKey(AiAdminKeys.edit));
    await app.tap(find.byKey(AiAdminKeys.edit));
    // Descriptions on for this restaurant with 20 a day; chat back to the plan.
    await app.tap(
      find.descendant(
        of: find.byKey(AiAdminKeys.mode('descriptions')),
        matching: find.text('On'),
      ),
    );
    await tester.enterText(find.byKey(AiAdminKeys.quota('descriptions')), '20');
    await app.tap(
      find.descendant(
        of: find.byKey(AiAdminKeys.mode('chat')),
        matching: find.text('Plan'),
      ),
    );
    await tester.enterText(find.byKey(AiAdminKeys.quota('chat')), '');
    // Illustrations on with 10 a day.
    await tester.ensureVisible(find.byKey(AiAdminKeys.mode('images')));
    await app.tap(
      find.descendant(
        of: find.byKey(AiAdminKeys.mode('images')),
        matching: find.text('On'),
      ),
    );
    await tester.enterText(find.byKey(AiAdminKeys.quota('images')), '10');
    await tester.ensureVisible(find.byKey(AiAdminKeys.save));
    await app.tap(find.byKey(AiAdminKeys.save));
    await tester.enterText(find.byKey(ReasonKeys.field), 'Trial for a pilot');
    await tester.pump();
    await app.tap(find.byKey(ReasonKeys.confirm));

    expect(a.callsTo('setAiOverrides').single, {
      'restaurantId': 'r1',
      'overrides': {
        'descriptions': true,
        'dailyDescriptions': 20,
        'menuImport': null,
        'dailyImports': null,
        'chat': null,
        'dailyChat': null,
        'images': true,
        'dailyImages': 10,
      },
      'reason': 'Trial for a pilot',
    });
    expect(find.text('AI settings saved.'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('AI usage: totals, features, models, days and top restaurants', (
    tester,
  ) async {
    final a = aiApi();
    final app = await open(tester, a, Routes.aiUsage);
    expect(find.byKey(AiAdminKeys.page), findsOneWidget);
    expect(find.text('\$1.25'), findsOneWidget);
    expect(find.text('340'), findsOneWidget);
    expect(find.text('claude-haiku-5-5'), findsOneWidget);
    expect(find.text('Al Bait'), findsOneWidget);
    expect(find.text('Dish illustrations'), findsOneWidget);
    expect(find.text('7 · Errors: 3'), findsOneWidget);
    expect(a.callsTo('adminAiUsage').single, {'days': 30});

    await app.tap(find.byKey(AiAdminKeys.days(7)));
    expect(a.callsTo('adminAiUsage').last, {'days': 7});

    await tester.ensureVisible(find.text('Al Bait'));
    await app.tap(find.text('Al Bait'));
    expect(app.location, Routes.restaurant('r2'));
    expect(tester.takeException(), isNull);
  });

  test('cost formatting', () {
    expect(fmtUsd(0), r'$0.00');
    expect(fmtUsd(4000), r'<$0.01');
    expect(fmtUsd(1250000), r'$1.25');
  });

  testWidgets('plan editor sends the AI fields', (tester) async {
    final a = api();
    final app = await open(tester, a, Routes.plans);
    await app.tap(find.byKey(CatalogKeys.edit('plan', 'pro')));
    await tester.ensureVisible(find.byKey(CatalogKeys.field('aiChat')));
    await app.tap(find.byKey(CatalogKeys.field('aiChat')));
    await tester.enterText(find.byKey(CatalogKeys.field('aiDailyChat')), '250');
    // M15: dish illustrations switch and quota.
    await tester.ensureVisible(find.byKey(CatalogKeys.field('aiDailyImages')));
    expect(find.text('AI dish illustrations'), findsOneWidget);
    await tester.enterText(
      find.byKey(CatalogKeys.field('aiDailyImages')),
      '40',
    );
    await tester.ensureVisible(find.byKey(CatalogKeys.save));
    await app.tap(find.byKey(CatalogKeys.save));
    final limits = (a.callsTo('upsertPlan').single['limits'] as Map?)!;
    expect(limits['aiDailyChat'], 250);
    expect(limits['aiDailyImages'], 40);
    expect(limits['aiImages'], isA<bool>());
    expect(
      limits.keys,
      containsAll([
        'aiDescriptions',
        'aiMenuImport',
        'aiChat',
        'aiDailyDescriptions',
        'aiDailyImports',
        'aiImages',
        'aiDailyImages',
      ]),
    );
  });
}
