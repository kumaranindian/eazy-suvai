// M14, Feature 1: AI dish descriptions in the owner app.
import 'package:cloud_functions/cloud_functions.dart';
import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:owner_app/features/ai/presentation/ai_options_dialog.dart';
import 'package:owner_app/features/menu/presentation/item_editor.dart';
import 'package:owner_app/router/app_router.dart';

import 'fake_ai.dart';
import 'fake_menu.dart';
import 'helpers.dart';

Future<TestApp> openDish(
  WidgetTester tester, {
  String planId = 'pro',
  FakeAiRepository? ai,
  FakeMenuRepository? menu,
  String itemId = 'i1',
}) async {
  final app = await pumpOwnerApp(
    tester,
    signedIn: verifiedOwner(),
    restaurant: FakeRestaurantRepository(restaurantData({'planId': planId})),
    menu: menu ?? sampleMenu(),
    ai: ai,
  );
  await app.go(Routes.menu);
  app.router.push(Routes.menuItem(itemId));
  await tester.pumpAndSettle();
  return app;
}

Future<void> scrollTo(WidgetTester tester, Finder finder) => tester
    .scrollUntilVisible(finder, 200, scrollable: find.byType(Scrollable).first);

void main() {
  testWidgets('Free plan: no AI panel and no bulk button', (tester) async {
    final app = await openDish(tester, planId: 'free');
    expect(find.byKey(AiKeys.panel), findsNothing);
    app.router.pop();
    await tester.pumpAndSettle();
    expect(find.byKey(AiKeys.bulk), findsNothing);
  });

  testWidgets('write, edit the Tamil, approve: English goes into the form', (
    tester,
  ) async {
    final ai = FakeAiRepository();
    final app = await openDish(tester, ai: ai);
    await scrollTo(tester, find.byKey(AiKeys.write));
    await app.tap(find.byKey(AiKeys.write));

    // Options: drop Arabic, pick a style, add an ingredient.
    await app.tap(find.byKey(AiKeys.language(MenuLanguage.ar)));
    await app.tap(find.byKey(AiKeys.tone(DescriptionTone.premium)));
    await tester.enterText(find.byKey(AiKeys.ingredients), 'paneer, yoghurt');
    await app.tap(find.byKey(AiKeys.start));

    expect(ai.generated.single.languages, [MenuLanguage.en, MenuLanguage.ta]);
    expect(ai.generated.single.tone, DescriptionTone.premium);
    expect(ai.generated.single.facts.toJson(), {
      'ingredients': 'paneer, yoghurt',
    });

    await scrollTo(tester, find.byKey(AiKeys.approve));
    expect(find.text(sampleDraftText[MenuLanguage.en]!), findsOneWidget);
    expect(find.byKey(AiKeys.field(MenuLanguage.ar)), findsNothing);
    await tester.enterText(
      find.byKey(AiKeys.field(MenuLanguage.ta)),
      'பனீர் டிக்கா.',
    );
    await app.tap(find.byKey(AiKeys.approve));

    expect(ai.approved.single.itemId, 'i1');
    expect(ai.approved.single.text, {MenuLanguage.ta: 'பனீர் டிக்கா.'});
    expect(
      find.text('Description approved. Publish to show it to customers.'),
      findsOneWidget,
    );
    // The form shows the approved English and has nothing unsaved.
    final description = tester.widget<TextField>(
      find.descendant(
        of: find.byKey(ItemEditorKeys.description),
        matching: find.byType(TextField),
      ),
    );
    expect(description.controller!.text, sampleDraftText[MenuLanguage.en]);
    expect(find.text('Unsaved changes'), findsNothing);
    expect(find.textContaining('Approved translations: Tamil'), findsOneWidget);
  });

  testWidgets('the Arabic field is right to left', (tester) async {
    final ai = FakeAiRepository();
    await openDish(tester, ai: ai);
    await ai.generate(
      'rest_1',
      'i1',
      tone: DescriptionTone.classic,
      languages: MenuLanguage.values,
    );
    await tester.pumpAndSettle();
    await scrollTo(tester, find.byKey(AiKeys.field(MenuLanguage.ar)));
    final field = tester.widget<TextField>(
      find.byKey(AiKeys.field(MenuLanguage.ar)),
    );
    expect(field.textDirection, TextDirection.rtl);
  });

  testWidgets('approve waits until other edits are saved', (tester) async {
    final ai = FakeAiRepository();
    final app = await openDish(tester, ai: ai);
    await ai.generate(
      'rest_1',
      'i1',
      tone: DescriptionTone.classic,
      languages: const [MenuLanguage.en],
    );
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(ItemEditorKeys.name),
      'Paneer tikka (6 pcs)',
    );
    await tester.pumpAndSettle();
    await scrollTo(tester, find.byKey(AiKeys.approve));
    expect(
      tester.widget<FilledButton>(find.byKey(AiKeys.approve)).onPressed,
      isNull,
    );
    expect(
      find.text('Save or cancel your other changes before approving.'),
      findsOneWidget,
    );
    await app.tap(find.byKey(AiKeys.discard));
    expect(ai.discarded, ['i1']);
  });

  testWidgets('a quota error is explained', (tester) async {
    final ai = FakeAiRepository()
      ..nextError = FirebaseFunctionsException(
        message: 'x',
        code: 'resource-exhausted',
        details: {
          'code': 'ai-quota-reached',
          'feature': 'descriptions',
          'limit': 100,
        },
      );
    final app = await openDish(tester, ai: ai);
    await scrollTo(tester, find.byKey(AiKeys.write));
    await app.tap(find.byKey(AiKeys.write));
    await app.tap(find.byKey(AiKeys.start));
    expect(
      find.text("You've reached today's AI limit. It resets tomorrow."),
      findsOneWidget,
    );
    expect(find.byKey(AiKeys.write), findsOneWidget);
  });

  testWidgets('translations approved for older English are flagged', (
    tester,
  ) async {
    final ai = FakeAiRepository()
      ..translations['i1'] = const ItemTranslation(
        itemId: 'i1',
        description: {MenuLanguage.ta: 'பழைய உரை'},
        forText: 'Old English text.',
      );
    await openDish(tester, ai: ai);
    await scrollTo(tester, find.byKey(AiKeys.panel));
    expect(
      find.textContaining(
        'The English changed after the Tamil and Arabic were approved',
      ),
      findsOneWidget,
    );
  });

  testWidgets('bulk: small menus finish at once, large ones are queued', (
    tester,
  ) async {
    final ai = FakeAiRepository();
    final app = await pumpOwnerApp(
      tester,
      signedIn: verifiedOwner(),
      restaurant: FakeRestaurantRepository(restaurantData({'planId': 'pro'})),
      menu: sampleMenu(),
      ai: ai,
    );
    await app.go(Routes.menu);
    await app.tap(find.byKey(AiKeys.bulk));
    await app.tap(find.byKey(AiKeys.scopeAll));
    await app.tap(find.byKey(AiKeys.start));
    expect(ai.bulk.single.onlyMissing, isFalse);
    expect(find.text('2 descriptions are ready to review.'), findsOneWidget);

    ai.nextBulk = const BulkQueued(count: 40, batchId: 'b1');
    await app.tap(find.byKey(AiKeys.bulk));
    await app.tap(find.byKey(AiKeys.start));
    expect(find.textContaining('Writing 40 descriptions.'), findsOneWidget);

    ai.batch = AiBatch.fromMap('b1', {
      'status': 'in_progress',
      'counts': {'total': 40, 'processing': 30},
    });
    ai.changed();
    await tester.pumpAndSettle();
    expect(find.text('Writing descriptions: 10 of 40'), findsOneWidget);
    expect(find.byKey(AiKeys.bulk), findsNothing);
  });

  testWidgets('review page: drafts in menu order, approve all', (tester) async {
    final ai = FakeAiRepository();
    final app = await pumpOwnerApp(
      tester,
      signedIn: verifiedOwner(),
      restaurant: FakeRestaurantRepository(restaurantData({'planId': 'pro'})),
      menu: sampleMenu(),
      ai: ai,
    );
    await ai.generate(
      'rest_1',
      'i3',
      tone: DescriptionTone.classic,
      languages: MenuLanguage.values,
    );
    await ai.generate(
      'rest_1',
      'i1',
      tone: DescriptionTone.classic,
      languages: MenuLanguage.values,
    );
    await app.go(Routes.menu);
    expect(find.text('2 AI descriptions to review'), findsOneWidget);
    await app.tap(find.byKey(AiKeys.review));
    expect(app.location, Routes.menuAiReview);

    final first = tester.getTopLeft(find.byKey(AiKeys.reviewCard('i1'))).dy;
    final second = tester.getTopLeft(find.byKey(AiKeys.reviewCard('i3'))).dy;
    expect(first, lessThan(second));

    await app.tap(find.byKey(AiKeys.approveAll));
    await app.tap(find.widgetWithText(FilledButton, 'Approve all'));
    expect(ai.approved.map((a) => a.itemId), ['i1', 'i3']);
    expect(find.text('Nothing to review'), findsOneWidget);
    expect(app.menu.updates['i1']?.last, {
      MenuFields.description: sampleDraftText[MenuLanguage.en],
    });
  });
}
