// M15: restaurant tags, the organised import with its confirmation, and
// dish illustrations in the owner app.
import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:owner_app/features/ai/data/menu_import_repository.dart';
import 'package:owner_app/features/ai/presentation/illustrations_page.dart';
import 'package:owner_app/features/ai/presentation/menu_import_page.dart';
import 'package:owner_app/features/menu/presentation/item_editor.dart';
import 'package:owner_app/features/menu/presentation/tag_dialog.dart';
import 'package:owner_app/router/app_router.dart';

import 'fake_illustrations.dart';
import 'fake_menu.dart';
import 'fake_menu_import.dart';
import 'helpers.dart';

const organizedImport = MenuImport(
  id: 'imp2',
  status: MenuImportStatus.readyForReview,
  fileNames: ['p1.jpg'],
  pages: [0],
  organized: true,
  tags: [
    ImportedTag(
      key: 't0',
      name: 'Spicy',
      existingTagId: 'spicy',
      platform: true,
    ),
    ImportedTag(key: 't1', name: 'Family pack'),
  ],
  categories: [
    ImportedCategory(
      key: 'c0',
      name: 'Soups',
      dishes: [
        ImportedDish(
          key: 'c0i0',
          name: 'Rasam',
          priceMinor: 9900,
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
          name: 'Chicken Biryani (Full)',
          priceMinor: 32000,
          dietaryLabelId: 'non-vegetarian',
          tagKeys: ['t0', 't1'],
        ),
      ],
    ),
  ],
);

void main() {
  testWidgets('item editor: a new restaurant tag is created and selected', (
    tester,
  ) async {
    final menu = sampleMenu();
    final app = await pumpOwnerApp(
      tester,
      signedIn: verifiedOwner(),
      restaurant: FakeRestaurantRepository(restaurantData()),
      menu: menu,
    );
    await app.go(Routes.menu);
    app.router.push('/menu/item/new?category=c1');
    await tester.pumpAndSettle();
    await app.enter(ItemEditorKeys.name, 'Jain thali');
    await app.enter(ItemEditorKeys.price, '250');
    await app.tap(find.byKey(ItemEditorKeys.dietary('vegetarian')));
    await tester.ensureVisible(find.byKey(ItemEditorKeys.newTag));
    await app.tap(find.byKey(ItemEditorKeys.newTag));
    await tester.enterText(find.byKey(TagDialogKeys.name), 'Jain');
    await app.tap(find.byKey(TagDialogKeys.save));
    expect(menu.calls, contains('createTag: Jain'));
    final id = menu.restaurantTags.single.id;
    // The new tag is offered and already selected.
    expect(
      tester.widget<FilterChip>(find.byKey(ItemEditorKeys.tag(id))).selected,
      isTrue,
    );
    await app.tap(find.byKey(ItemEditorKeys.save));
    expect(menu.createdItems.single.tagIds, [id]);
  });

  testWidgets(
    'organised import: edit tags, move a dish, confirm, then illustrations',
    (tester) async {
      final imports = FakeMenuImportRepository()..set(organizedImport);
      final illustrations = FakeIllustrationRepository();
      final app = await pumpOwnerApp(
        tester,
        width: 1280,
        signedIn: verifiedOwner(),
        restaurant: FakeRestaurantRepository(restaurantData({'planId': 'pro'})),
        menu: sampleMenu(),
        imports: imports,
        illustrations: illustrations,
      );
      await app.go(Routes.menuImportOf('imp2'));
      expect(
        find.textContaining('AI sorted the dishes into sections'),
        findsOneWidget,
      );
      expect(find.byKey(ImportKeys.tag('c1i0', 't0')), findsOneWidget);
      expect(find.byKey(ImportKeys.tag('c1i0', 't1')), findsOneWidget);

      // Remove "Spicy"; give the rasam a new tag "Jain".
      await tester.ensureVisible(find.byTooltip('Remove tag Spicy'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Remove tag Spicy'));
      await tester.pumpAndSettle();
      expect(find.byKey(ImportKeys.tag('c1i0', 't0')), findsNothing);
      await app.tap(find.byKey(ImportKeys.addTag('c0i0')));
      await app.tap(find.text('New tag').last);
      // Typed in the table cell: no dialog.
      expect(find.byType(Dialog), findsNothing);
      await tester.enterText(find.byKey(ImportKeys.newTagField), 'Jain');
      await app.tap(find.byKey(ImportKeys.newTagSave));
      expect(find.byKey(ImportKeys.tag('c0i0', 'n0')), findsOneWidget);

      // Move the rasam into the biryani section (the Section column).
      await app.tap(find.byKey(ImportKeys.move('c0i0')));
      await app.tap(find.text('Biryani').last);

      await app.tap(find.byKey(ImportKeys.commit));
      expect(imports.commits, isEmpty);
      final dialog = find.byKey(ImportKeys.confirm);
      expect(find.text('1 new section'), findsOneWidget);
      expect(find.text('2 new tags'), findsOneWidget);
      for (final name in ['Biryani', 'Family pack', 'Jain']) {
        expect(
          find.descendant(of: dialog, matching: find.text(name)),
          findsOneWidget,
        );
      }
      // Illustrations are on by default on Pro.
      expect(
        tester
            .widget<CheckboxListTile>(
              find.byKey(ImportKeys.confirmIllustrations),
            )
            .value,
        isTrue,
      );
      await app.tap(find.byKey(ImportKeys.confirmSave));

      // Saved in the order printed on the menu.
      final sent = imports.commits.single;
      expect(sent.map((c) => c.name), ['Biryani']);
      expect(sent.single.dishes.map((d) => d.name), [
        'Rasam',
        'Chicken Biryani (Full)',
      ]);
      expect(sent.single.dishes.map((d) => d.tagKeys.join(',')), ['n0', 't1']);
      expect(imports.commitTags.single.map((t) => (t.key, t.existingTagId)), [
        ('t1', null),
        ('n0', null),
      ]);
      expect(illustrations.generated.single, hasLength(2));
      expect(
        find.text('AI is drawing 2 illustrations for you to review.'),
        findsOneWidget,
      );
      await app.tap(find.byKey(ImportKeys.reviewIllustrations));
      expect(app.location, Routes.menuIllustrations);
    },
  );

  testWidgets('illustrations: approve, discard and draw the rest', (
    tester,
  ) async {
    final illustrations = FakeIllustrationRepository()
      ..set(
        const DishIllustration(
          itemId: 'i1',
          status: AiImageStatus.draft,
          path: 'restaurants/r1/ai-images/i1/a.png',
        ),
      )
      ..set(
        const DishIllustration(
          itemId: 'i2',
          status: AiImageStatus.draft,
          path: 'restaurants/r1/ai-images/i2/b.png',
        ),
      );
    final app = await pumpOwnerApp(
      tester,
      width: 768,
      signedIn: verifiedOwner(),
      restaurant: FakeRestaurantRepository(restaurantData({'planId': 'pro'})),
      menu: sampleMenu(),
      illustrations: illustrations,
    );
    await app.go(Routes.menu);
    expect(find.text('2 illustrations to review'), findsOneWidget);
    await app.tap(find.byKey(IllustrationKeys.banner));
    expect(app.location, Routes.menuIllustrations);
    expect(find.textContaining('not photos of your food'), findsOneWidget);

    await app.tap(find.byKey(IllustrationKeys.approve('i1')));
    expect(illustrations.approved, ['i1']);
    expect(find.byKey(IllustrationKeys.card('i1')), findsNothing);
    await app.tap(find.byKey(IllustrationKeys.discard('i2')));
    expect(illustrations.discarded, ['i2']);
    expect(find.text('Nothing to review'), findsOneWidget);

    // The sample dishes have no photo; i1 and i2 are done, so all three
    // can be drawn (approved ones are not busy).
    await app.tap(find.byKey(IllustrationKeys.drawMissing));
    // The queued cards spin, so pump instead of settling.
    await tester.tap(find.text('Draw'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(illustrations.generated.single, ['i1', 'i2', 'i3']);
    expect(find.byKey(IllustrationKeys.progress), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Free plan: no illustration button', (tester) async {
    final app = await pumpOwnerApp(
      tester,
      signedIn: verifiedOwner(),
      restaurant: FakeRestaurantRepository(restaurantData({'planId': 'free'})),
      menu: sampleMenu(),
    );
    await app.go(Routes.menu);
    expect(find.byKey(IllustrationKeys.open), findsNothing);
  });
}
