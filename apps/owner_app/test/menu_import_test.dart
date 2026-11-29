// M14, Feature 3: menu import from photos or a PDF in the owner app.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:owner_app/features/ai/data/menu_import_repository.dart';
import 'package:owner_app/features/ai/presentation/ai_options_dialog.dart';
import 'package:owner_app/features/ai/presentation/menu_import_page.dart';
import 'package:owner_app/router/app_router.dart';

import 'fake_ai.dart';
import 'fake_menu.dart';
import 'fake_menu_import.dart';
import 'helpers.dart';

const readyImport = MenuImport(
  id: 'imp1',
  status: MenuImportStatus.readyForReview,
  fileNames: ['p1.jpg'],
  pages: [0],
  detectedCurrency: '₹',
  categories: [
    ImportedCategory(
      key: 'c0',
      name: 'Starters',
      existingCategoryId: 'c1',
      dishes: [
        ImportedDish(
          key: 'c0i0',
          name: 'Paneer tikka',
          priceMinor: 24900,
          dietaryLabelId: 'vegetarian',
          duplicateOfItemId: 'i1',
        ),
        ImportedDish(
          key: 'c0i1',
          name: 'Gobi 65',
          priceMinor: 19900,
          dietaryLabelId: 'vegetarian',
        ),
      ],
    ),
    ImportedCategory(
      key: 'c1',
      name: 'Biryani',
      dishes: [
        ImportedDish(
          key: 'c1i0',
          name: 'Chicken Biryani (Half)',
          priceMinor: 18000,
          confidence: ImportConfidence.low,
        ),
      ],
    ),
  ],
);

Future<TestApp> pumpImport(
  WidgetTester tester, {
  String planId = 'pro',
  FakeMenuImportRepository? imports,
  FakeMenuImportFilePicker? picker,
  FakeAiRepository? ai,
  double width = 360,
}) async {
  final app = await pumpOwnerApp(
    tester,
    width: width,
    signedIn: verifiedOwner(),
    restaurant: FakeRestaurantRepository(restaurantData({'planId': planId})),
    menu: sampleMenu(),
    imports: imports,
    importPicker: picker,
    ai: ai,
  );
  await app.go(Routes.menu);
  return app;
}

void main() {
  testWidgets('Free plan: no import button', (tester) async {
    await pumpImport(tester, planId: 'free');
    expect(find.byKey(ImportKeys.button), findsNothing);
  });

  testWidgets('pick, upload with generated names, read, and wait', (
    tester,
  ) async {
    final imports = FakeMenuImportRepository();
    final picker = FakeMenuImportFilePicker()
      ..next = [
        fakeFile('IMG_2041.JPEG'),
        fakeFile('menu.pdf'),
        fakeFile('huge.jpg', bytes: MenuImportLimits.maxFileBytes + 1),
      ];
    final app = await pumpImport(tester, imports: imports, picker: picker);
    await app.tap(find.byKey(ImportKeys.button));
    expect(find.text('Import your menu'), findsOneWidget);

    await app.tap(find.byKey(ImportKeys.pick));
    expect(find.text('IMG_2041.JPEG'), findsOneWidget);
    expect(find.text('huge.jpg is larger than 10 MB.'), findsOneWidget);
    await tester.tap(find.byKey(ImportKeys.read));
    await tester.pump();
    await tester.pump();

    expect(imports.uploads, [
      'imp1/p1.jpg:image/jpeg',
      'imp1/p2.pdf:application/pdf',
    ]);
    expect(imports.processed.single, ['p1.jpg', 'p2.pdf']);
    await tester.pump();
    expect(find.text('Reading your menu…'), findsOneWidget);
  });

  testWidgets(
    'review: duplicates left out, labels required, then commit and describe',
    (tester) async {
      final imports = FakeMenuImportRepository()..set(readyImport);
      final ai = FakeAiRepository();
      final app = await pumpImport(
        tester,
        imports: imports,
        ai: ai,
        width: 1280,
      );
      expect(find.text('Your menu import is ready to review'), findsOneWidget);
      await app.tap(find.byKey(ImportKeys.banner));

      // The photo is shown beside the list on wide screens.
      expect(find.byKey(ImportKeys.photo), findsOneWidget);
      expect(find.text('Already on your menu'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.text('Check this one'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Check this one'), findsOneWidget);
      expect(
        find.text('New section · hidden until you turn it on'),
        findsOneWidget,
      );
      expect(
        tester.widget<Checkbox>(find.byKey(ImportKeys.include('c0i0'))).value,
        isFalse,
      );
      expect(find.text('Add 2 dishes'), findsOneWidget);

      // The biryani has no dietary classification yet.
      await app.tap(find.byKey(ImportKeys.commit));
      expect(imports.commits, isEmpty);
      expect(
        find.text(
          'Fill in the price and dietary classification of every dish you add.',
        ),
        findsOneWidget,
      );

      await tester.ensureVisible(find.byKey(ImportKeys.dietary('c1i0')));
      await app.tap(find.byKey(ImportKeys.dietary('c1i0')));
      await app.tap(find.text('Non-vegetarian').last);
      await tester.enterText(
        find.byKey(ImportKeys.name('c0i1')),
        'Gobi 65 (dry)',
      );
      await app.tap(find.byKey(ImportKeys.commit));

      final sent = imports.commits.single;
      expect(
        sent
            .map(
              (c) => (
                c.name,
                c.existingCategoryId,
                c.dishes.map((d) => d.name).join('|'),
              ),
            )
            .toList(),
        [
          ('Starters', 'c1', 'Gobi 65 (dry)'),
          ('Biryani', null, 'Chicken Biryani (Half)'),
        ],
      );
      expect(sent[1].dishes.single.dietaryLabelId, 'non-vegetarian');
      expect(sent[1].dishes.single.priceMinor, 18000);
      expect(find.text('2 dishes added'), findsOneWidget);

      await app.tap(find.byKey(ImportKeys.describe));
      // The dishes are already chosen: no "which dishes" question.
      expect(find.byKey(AiKeys.scopeAll), findsNothing);
      await app.tap(find.byKey(AiKeys.start));
      expect(ai.bulk.single.onlyMissing, isTrue);
      expect(app.location, Routes.menuAiReview);
    },
  );

  testWidgets('a failed import explains and starts over', (tester) async {
    final imports = FakeMenuImportRepository()
      ..set(
        const MenuImport(
          id: 'imp9',
          status: MenuImportStatus.failed,
          error: 'nothing-found',
        ),
      );
    final app = await pumpImport(tester, imports: imports);
    app.router.push(Routes.menuImportOf('imp9'));
    await tester.pumpAndSettle();
    expect(find.textContaining('No dishes were found.'), findsOneWidget);
    await app.tap(find.text('Try again'));
    expect(imports.discarded, ['imp9']);
    expect(find.byKey(ImportKeys.pick), findsOneWidget);
  });

  testWidgets('discard from review', (tester) async {
    final imports = FakeMenuImportRepository()..set(readyImport);
    final app = await pumpImport(tester, imports: imports);
    app.router.push(Routes.menuImportOf('imp1'));
    await tester.pumpAndSettle();
    await app.tap(find.byKey(ImportKeys.discard));
    await app.tap(find.widgetWithText(FilledButton, 'Discard import'));
    expect(imports.discarded, ['imp1']);
    expect(find.byType(MenuImportPage), findsNothing);
  });
}
