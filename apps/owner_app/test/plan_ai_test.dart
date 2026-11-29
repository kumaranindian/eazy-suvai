// M14: the plan page shows the AI features of each plan and today's AI use.
import 'package:core/core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:owner_app/features/plan/presentation/plan_page.dart';
import 'package:owner_app/router/app_router.dart';

import 'fake_ai.dart';
import 'fake_plan.dart';
import 'helpers.dart';

Future<TestApp> openPlan(
  WidgetTester tester,
  Map<String, dynamic> extra, {
  FakeAiRepository? ai,
}) async {
  final restaurants = FakeRestaurantRepository(restaurantData(extra));
  final app = await pumpOwnerApp(
    tester,
    width: 1280,
    signedIn: verifiedOwner(),
    restaurant: restaurants,
    plans: FakePlanRepository(restaurants: restaurants),
    ai: ai,
  );
  await app.go(Routes.plan);
  return app;
}

void main() {
  testWidgets('Settings lists the plan and opens the plan page', (
    tester,
  ) async {
    final app = await openPlan(tester, proData());
    await app.go(Routes.settings);
    final tile = find.byKey(const ValueKey('settings.plan'));
    expect(tile, findsOneWidget);
    expect(
      find.descendant(of: tile, matching: find.text('Pro')),
      findsOneWidget,
    );
    await app.tap(tile);
    expect(app.location, Routes.plan);
    expect(find.text('AI use today'), findsOneWidget);
  });

  testWidgets('plan cards list the AI features; Free has none', (tester) async {
    await openPlan(tester, const {});
    expect(
      find.text(
        'AI dish descriptions in English, Tamil and Arabic (100 a day)',
      ),
      findsOneWidget,
    );
    expect(
      find.text('AI menu import from photos or PDF (5 a day)'),
      findsOneWidget,
    );
    expect(
      find.text('"Help me choose" AI chat for customers (500 messages a day)'),
      findsOneWidget,
    );
    expect(find.text('No AI features'), findsOneWidget);
    // Free: no AI use section on the current plan.
    expect(find.text('AI use today'), findsNothing);
  });

  testWidgets('Pro shows today\'s AI use against the limits that apply', (
    tester,
  ) async {
    final ai = FakeAiRepository()
      ..todayCounts = {AiFeature.descriptions: 12, AiFeature.chat: 40};
    await openPlan(tester, {
      ...proData(),
      'aiOverrides': {'menuImport': false, 'dailyChat': 50},
    }, ai: ai);
    expect(find.text('AI use today'), findsOneWidget);
    expect(find.text('Descriptions: 12 of 100'), findsOneWidget);
    expect(find.text('Chat messages: 40 of 50'), findsOneWidget);
    // Turned off for this restaurant by an admin: not listed.
    expect(find.byKey(PlanKeys.aiUsage(AiFeature.menuImport)), findsNothing);
  });
}
