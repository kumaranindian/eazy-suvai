// M14, Feature 3: menu import from photos or a PDF in the owner app.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:owner_app/features/ai/data/menu_import_repository.dart';
import 'package:owner_app/features/ai/presentation/ai_options_dialog.dart';
import 'package:owner_app/features/ai/presentation/menu_import_page.dart';
import 'package:owner_app/router/app_router.dart';

import 'fake_ai.dart';
import 'fake_illustrations.dart';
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
  FakeIllustrationRepository? illustrations,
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
    illustrations: illustrations,
  );
  await app.go(Routes.menu);
  return app;
}

/// Scrolls the review until [f] is built and visible (the table builds its
/// rows lazily).
Future<void> reveal(WidgetTester tester, Finder f, {bool up = false}) async {
  final table = find
      .descendant(
        of: find.byType(CustomScrollView),
        matching: find.byType(Scrollable),
      )
      .first;
  await tester.scrollUntilVisible(f, up ? -200 : 200, scrollable: table);
  await tester.pumpAndSettle();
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

      // Inside the app's navigation; step 3 of 5.
      expect(find.byType(MenuImportPage), findsOneWidget);
      expect(
        find.bySemanticsLabel('Step 3 of 5: Review & map'),
        findsOneWidget,
      );

      // Save and what needs attention are at the top.
      expect(find.text('2 of 3 dishes selected'), findsOneWidget);
      expect(find.text('1 needs attention'), findsOneWidget);
      expect(find.text('1 dish needs Veg / Non-veg'), findsOneWidget);
      expect(
        find.text('1 dish is already on your menu and is left out'),
        findsOneWidget,
      );

      // The photo opens beside the table from a dish's page number.
      expect(find.byKey(ImportKeys.photo), findsNothing);
      expect(
        find.text('New section · hidden until you turn it on'),
        findsOneWidget,
      );
      // The dish needing attention is the first row.
      await reveal(tester, find.byKey(ImportKeys.page('c1i0')));
      expect(find.text('Check this one'), findsOneWidget);
      await app.tap(find.byKey(ImportKeys.page('c1i0')));
      expect(find.byKey(ImportKeys.photo), findsOneWidget);
      await reveal(tester, find.text('Already on your menu'));
      expect(find.text('Already on your menu'), findsOneWidget);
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

      // The table now shows only what needs attention.
      expect(find.byKey(ImportKeys.row('c1i0')), findsOneWidget);
      expect(find.byKey(ImportKeys.row('c0i1')), findsNothing);

      await tester.ensureVisible(find.byKey(ImportKeys.dietary('c1i0')));
      await app.tap(find.byKey(ImportKeys.dietary('c1i0')));
      await app.tap(find.text('Non-vegetarian').last);
      expect(find.text('Everything looks good'), findsNothing);
      // Hard to read, but checked against the photo.
      await app.tap(find.byKey(ImportKeys.looksRight('c1i0')));
      expect(find.text('Everything looks good'), findsOneWidget);

      await reveal(tester, find.byKey(ImportKeys.filter('all')), up: true);
      await app.tap(find.byKey(ImportKeys.filter('all')));
      await reveal(tester, find.byKey(ImportKeys.name('c0i1')));
      await tester.enterText(
        find.byKey(ImportKeys.name('c0i1')),
        'Gobi 65 (dry)',
      );
      await app.tap(find.byKey(ImportKeys.commit));

      // M15: nothing is written before the owner confirms what is created,
      // and the confirmation is on the same page (no dialog).
      expect(imports.commits, isEmpty);
      expect(find.byType(Dialog), findsNothing);
      expect(find.bySemanticsLabel('Step 4 of 5: Confirm'), findsOneWidget);
      expect(find.text('Add these to your menu?'), findsOneWidget);
      expect(find.text('1 new section'), findsOneWidget);
      final confirm = find.byKey(ImportKeys.confirm);
      expect(
        find.descendant(of: confirm, matching: find.text('Biryani')),
        findsOneWidget,
      );
      // Turn the illustrations off for this run.
      await app.tap(find.byKey(ImportKeys.confirmIllustrations));
      await app.tap(find.byKey(ImportKeys.confirmSave));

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
    // Asked inline in the save bar, not in a dialog.
    expect(find.byType(Dialog), findsNothing);
    expect(find.text('Discard this import?'), findsOneWidget);
    await app.tap(find.byKey(ImportKeys.discardConfirm));
    expect(imports.discarded, ['imp1']);
    expect(find.byType(MenuImportPage), findsNothing);
  });

  testWidgets('reading: live progress per step', (tester) async {
    final imports = FakeMenuImportRepository()
      ..set(
        const MenuImport(
          id: 'imp3',
          status: MenuImportStatus.processing,
          fileNames: ['p1.jpg', 'p2.pdf'],
          progress: MenuImportProgress(
            stage: ImportStage.reading,
            pagesTotal: 4,
            pagesDone: 1,
          ),
        ),
      );
    // Spinners run (here and in the menu page's banner): pump instead of
    // settling.
    final app = await pumpOwnerApp(
      tester,
      signedIn: verifiedOwner(),
      restaurant: FakeRestaurantRepository(restaurantData({'planId': 'pro'})),
      menu: sampleMenu(),
      imports: imports,
    );
    app.router.go(Routes.menuImportOf('imp3'));
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.bySemanticsLabel('Step 2 of 5: AI reads'), findsOneWidget);
    expect(find.text('2 files uploaded'), findsOneWidget);
    expect(find.text('1 of 4 pages read'), findsOneWidget);
    expect(
      tester
          .widget<LinearProgressIndicator>(find.byKey(ImportKeys.progress))
          .value,
      0.25,
    );

    imports.set(
      const MenuImport(
        id: 'imp3',
        status: MenuImportStatus.processing,
        fileNames: ['p1.jpg', 'p2.pdf'],
        progress: MenuImportProgress(
          stage: ImportStage.organizing,
          pagesTotal: 4,
          pagesDone: 4,
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('1 of 4 pages read'), findsNothing);
    expect(
      find.text('Sorting dishes into sections and suggesting tags'),
      findsOneWidget,
    );
  });

  testWidgets(
    'phone: split into Veg and Non-veg, set marks at once, map a section',
    (tester) async {
      final imports = FakeMenuImportRepository()
        ..set(
          const MenuImport(
            id: 'imp4',
            status: MenuImportStatus.readyForReview,
            fileNames: ['p1.jpg'],
            pages: [0],
            categories: [
              ImportedCategory(
                key: 'c0',
                name: 'Rice',
                dishes: [
                  ImportedDish(
                    key: 'c0i0',
                    name: 'Fried Rice (Veg)',
                    priceMinor: 12000,
                    dietaryLabelId: 'vegetarian',
                    group: 'g0',
                    variant: 'Veg',
                  ),
                  ImportedDish(
                    key: 'c0i1',
                    name: 'Fried Rice (Chicken)',
                    priceMinor: 15000,
                    dietaryLabelId: 'non-vegetarian',
                    group: 'g0',
                    variant: 'Chicken',
                  ),
                  ImportedDish(key: 'c0i2', name: 'Noodles', priceMinor: 11000),
                  ImportedDish(
                    key: 'c0i3',
                    name: 'Lime soda',
                    priceMinor: 6000,
                  ),
                ],
              ),
            ],
          ),
        );
      final app = await pumpImport(tester, imports: imports);
      await app.go(Routes.menuImportOf('imp4'));
      expect(tester.takeException(), isNull);
      // The table builds its rows lazily: scroll to them.
      final table = find
          .descendant(
            of: find.byType(CustomScrollView),
            matching: find.byType(Scrollable),
          )
          .first;
      Future<void> reveal(Finder f, {bool up = false}) async {
        await tester.scrollUntilVisible(f, up ? -200 : 200, scrollable: table);
        await tester.pumpAndSettle();
      }

      expect(find.text('2 dishes need Veg / Non-veg'), findsOneWidget);
      // Versions read from the menu are shown as such.
      await reveal(find.text('Version: Chicken'));
      expect(find.text('Version: Veg'), findsOneWidget);

      // The noodles come in veg and chicken: one row becomes two.
      await reveal(find.byKey(ImportKeys.more('c0i2')), up: true);
      await app.tap(find.byKey(ImportKeys.more('c0i2')));
      await app.tap(find.text('Split into Veg and Non-veg'));
      expect(
        find.text('Split into two dishes. Add the Non-veg price.'),
        findsOneWidget,
      );
      expect(find.text('5 of 5 dishes selected'), findsOneWidget);
      await reveal(find.byKey(ImportKeys.price('x0')));
      await tester.enterText(find.byKey(ImportKeys.price('x0')), '140');
      await tester.pumpAndSettle();

      // The soda's mark, set for all missing ones at once.
      await reveal(find.byKey(ImportKeys.bulkDiet), up: true);
      expect(find.text('1 dish has no price'), findsNothing);
      expect(find.text('1 dish needs Veg / Non-veg'), findsOneWidget);
      await app.tap(find.byKey(ImportKeys.bulkDiet));
      await app.tap(find.text('Vegan').last);
      expect(find.text('Everything looks good'), findsOneWidget);

      // "Rice" goes into the existing "Mains".
      await reveal(find.byKey(ImportKeys.sectionTarget('c0')));
      await app.tap(find.byKey(ImportKeys.sectionTarget('c0')));
      await app.tap(find.text('Mains').last);

      // The save bar stays at the top.
      await app.tap(find.byKey(ImportKeys.commit));
      expect(
        find.text('1 dish has separate Veg and Non-veg versions.'),
        findsNothing,
      );
      expect(
        find.text('2 dishes have separate Veg and Non-veg versions.'),
        findsOneWidget,
      );
      await tester.ensureVisible(find.byKey(ImportKeys.confirmSave));
      await app.tap(find.byKey(ImportKeys.confirmSave));

      final sent = imports.commits.single.single;
      expect((sent.name, sent.existingCategoryId), ('Mains', 'c2'));
      expect(sent.dishes.map((d) => (d.name, d.priceMinor, d.dietaryLabelId)), [
        ('Fried Rice (Veg)', 12000, 'vegetarian'),
        ('Fried Rice (Chicken)', 15000, 'non-vegetarian'),
        ('Noodles (Veg)', 11000, 'vegetarian'),
        ('Noodles (Non-veg)', 14000, 'non-vegetarian'),
        ('Lime soda', 6000, 'vegan'),
      ]);
      expect(tester.takeException(), isNull);
    },
  );
}
