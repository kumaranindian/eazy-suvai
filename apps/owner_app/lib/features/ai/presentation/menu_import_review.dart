part of 'menu_import_page.dart';

// Review step of the menu import (reworked 2026-11-30):
//
// - a save bar fixed at the top: how many dishes are selected, how many need
//   attention, Discard and Add;
// - a "Needs your attention" panel with one line per problem, a Show
//   filter and quick fixes;
// - a section mapping panel: each section read from the menu becomes a new
//   section or goes into an existing one;
// - a data table of every dish (name, section, price, Veg / Non-veg, tags,
//   page), dishes needing attention first; rows can be split into Veg and
//   Non-veg versions with their own prices;
// - the confirmation of what will be created, inline (no dialog).

/// A problem with a selected dish. Only [unsure] does not block saving.
enum _Issue { noName, noPrice, noDiet, unsure }

enum _Filter { all, attention, leftOut, noName, noPrice, noDiet, unsure }

/// The table switches from stacked rows to one line per dish at this width.
const double _wideTable = 980;

/// One section read from the menu, and where its dishes go.
class _SectionEdit {
  _SectionEdit(this.source)
    : name = TextEditingController(text: source.name),
      targetId = source.existingCategoryId;

  final ImportedCategory source;
  final TextEditingController name;

  /// An existing category the dishes go into; null makes a new section.
  String? targetId;

  String get typedName =>
      name.text.trim().isEmpty ? source.name : name.text.trim();
}

/// One row of the table.
class _DishEdit {
  _DishEdit({
    required this.id,
    required this.section,
    required this.source,
    required this.include,
    required String name,
    required String description,
    required this.priceMinor,
    required this.dietaryLabelId,
    required List<String> tagKeys,
    required this.group,
    required this.variant,
    this.added = false,
  }) : name = TextEditingController(text: name),
       description = TextEditingController(text: description),
       tagKeys = [...tagKeys];

  factory _DishEdit.fromSource(ImportedDish d, _SectionEdit s) => _DishEdit(
    id: d.key,
    section: s,
    source: d,
    include: d.duplicateOfItemId == null,
    name: d.name,
    description: d.description,
    priceMinor: d.priceMinor,
    dietaryLabelId: d.dietaryLabelId,
    tagKeys: d.tagKeys,
    group: d.group,
    variant: d.variant,
  );

  /// The same dish as a new row with an empty price (another version).
  _DishEdit copy({
    required String id,
    required String name,
    String? dietaryLabelId,
    String variant = '',
  }) => _DishEdit(
    id: id,
    section: section,
    source: source,
    include: true,
    name: name,
    description: description.text,
    priceMinor: null,
    dietaryLabelId: dietaryLabelId,
    tagKeys: tagKeys,
    group: group,
    variant: variant,
    added: true,
  );

  final String id;
  _SectionEdit section;
  final ImportedDish source;

  /// Made during the review (a split or another version).
  final bool added;
  bool include;
  final TextEditingController name;
  final TextEditingController description;
  int? priceMinor;
  String? dietaryLabelId;

  /// Keys into the review's tags (M15).
  final List<String> tagKeys;
  String? group;
  String variant;

  /// The owner checked a hard-to-read dish against the photo.
  bool checked = false;
  bool showDescription = false;

  Set<_Issue> issues(Set<String> dietIds) {
    if (!include) return const {};
    final diet = dietaryLabelId;
    return {
      if (name.text.trim().isEmpty) _Issue.noName,
      if (priceMinor == null) _Issue.noPrice,
      if (diet == null || (dietIds.isNotEmpty && !dietIds.contains(diet)))
        _Issue.noDiet,
      if (!added && !checked && source.confidence == ImportConfidence.low)
        _Issue.unsure,
    };
  }

  void dispose() {
    name.dispose();
    description.dispose();
  }
}

class _ReviewStep extends ConsumerStatefulWidget {
  const _ReviewStep({
    required this.menuImport,
    required this.onDiscard,
    required this.onCommitted,
    required this.onConfirmingChanged,
  });

  final MenuImport menuImport;

  /// Discards the import (the owner already confirmed in the save bar).
  final Future<void> Function() onDiscard;

  /// The new item ids, and how many illustrations were queued (M15).
  final void Function(List<String> itemIds, int illustrations) onCommitted;
  final ValueChanged<bool> onConfirmingChanged;

  @override
  ConsumerState<_ReviewStep> createState() => _ReviewStepState();
}

class _ReviewStepState extends ConsumerState<_ReviewStep> {
  late final List<_SectionEdit> _sections = [
    for (final c in widget.menuImport.categories) _SectionEdit(c),
  ];

  /// Rows in printed order: the order they are saved in.
  late final List<_DishEdit> _menuOrder = [
    for (final s in _sections)
      for (final d in s.source.dishes) _DishEdit.fromSource(d, s),
  ];

  /// Rows in table order: those needing attention first (fixed when the
  /// review opens, so a row doesn't jump while it is being fixed).
  late final List<_DishEdit> _rows = [
    ..._menuOrder.where((d) => d.issues(const {}).isNotEmpty),
    ..._menuOrder.where((d) => d.issues(const {}).isEmpty),
  ];
  final List<_DishEdit> _removed = [];

  /// Tags proposed by the import, plus any the owner adds (M15).
  late final List<ImportedTag> _tags = [...widget.menuImport.tags];
  int _newTagCount = 0;
  int _rowCount = 0;
  int _groupCount = 0;

  _Filter _filter = _Filter.all;
  int _page = 0;
  bool? _previewOpen;
  bool _confirming = false;
  bool _illustrate = true;
  bool _saving = false;
  bool _showErrors = false;
  bool _askDiscard = false;

  /// The row whose tag cell shows the new-tag field.
  String? _newTagFor;
  final _newTag = TextEditingController();

  @override
  void dispose() {
    for (final s in _sections) {
      s.name.dispose();
    }
    for (final d in [..._menuOrder, ..._removed]) {
      d.dispose();
    }
    _newTag.dispose();
    super.dispose();
  }

  ImportedTag? _tag(String key) => _tags.where((t) => t.key == key).firstOrNull;

  Iterable<_DishEdit> get _included => _menuOrder.where((d) => d.include);

  bool _matches(_DishEdit d, Set<String> diets) {
    final issues = d.issues(diets);
    return switch (_filter) {
      _Filter.all => true,
      _Filter.attention => issues.isNotEmpty,
      _Filter.leftOut => !d.include,
      _Filter.noName => issues.contains(_Issue.noName),
      _Filter.noPrice => issues.contains(_Issue.noPrice),
      _Filter.noDiet => issues.contains(_Issue.noDiet),
      _Filter.unsure => issues.contains(_Issue.unsure),
    };
  }

  void _setFilter(_Filter f) => setState(() => _filter = f);

  void _showPage(int page) => setState(() {
    _page = page;
    _previewOpen = true;
  });

  // ---- Row actions ---------------------------------------------------------

  void _insertAfter(_DishEdit d, _DishEdit copy) {
    _rows.insert(_rows.indexOf(d) + 1, copy);
    _menuOrder.insert(_menuOrder.indexOf(d) + 1, copy);
  }

  static String _withSuffix(String base, String suffix) {
    final s = ' ($suffix)';
    final room = MenuLimits.itemName - s.length;
    return '${base.length > room ? base.substring(0, room).trimRight() : base}$s';
  }

  /// One dish becomes two: the Veg version keeps the price, the Non-veg
  /// version gets its own (empty until the owner fills it in).
  void _split(_DishEdit d, String vegId, String nonVegId) {
    final l10n = AppLocalizations.of(context);
    final base = d.name.text.trim();
    setState(() {
      d.group ??= 'u${_groupCount++}';
      d.variant = l10n.importVariantVeg;
      d.name.text = _withSuffix(base, l10n.importVariantVeg);
      d.dietaryLabelId = vegId;
      d.include = true;
      _insertAfter(
        d,
        d.copy(
          id: 'x${_rowCount++}',
          name: _withSuffix(base, l10n.importVariantNonVeg),
          dietaryLabelId: nonVegId,
          variant: l10n.importVariantNonVeg,
        ),
      );
    });
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(l10n.importSplitDone)));
  }

  void _addVersion(_DishEdit d) => setState(() {
    d.group ??= 'u${_groupCount++}';
    _insertAfter(
      d,
      d.copy(
        id: 'x${_rowCount++}',
        name: d.name.text.trim(),
        dietaryLabelId: d.dietaryLabelId,
      ),
    );
  });

  void _removeRow(_DishEdit d) => setState(() {
    _rows.remove(d);
    _menuOrder.remove(d);
    _removed.add(d);
  });

  void _setDietForMissing(String labelId, Set<String> diets) => setState(() {
    for (final d in _included) {
      if (d.issues(diets).contains(_Issue.noDiet)) d.dietaryLabelId = labelId;
    }
  });

  /// Adds [tag] to [dish]: one of the import's, an existing platform or
  /// restaurant tag, or a new name (created only when the import is saved).
  void _addTag(_DishEdit dish, ImportedTag tag) => setState(() {
    if (!_tags.any((t) => t.key == tag.key)) _tags.add(tag);
    if (!dish.tagKeys.contains(tag.key) &&
        dish.tagKeys.length < MenuLimits.maxTags) {
      dish.tagKeys.add(tag.key);
    }
  });

  void _saveNewTag(_DishEdit dish) {
    final name = _newTag.text.trim();
    if (name.isEmpty) return;
    final same = _tags
        .where((t) => t.name.toLowerCase() == name.toLowerCase())
        .firstOrNull;
    _addTag(dish, same ?? ImportedTag(key: 'n${_newTagCount++}', name: name));
    setState(() {
      _newTagFor = null;
      _newTag.clear();
    });
  }

  List<ImportedTag> _tagOptions(_DishEdit dish) {
    final known = ref.read(itemTagsProvider).value ?? const <MenuLabel>[];
    return [
      for (final t in _tags)
        if (!dish.tagKeys.contains(t.key)) t,
      for (final l in selectableLabels(known))
        if (!_tags.any((t) => t.existingTagId == l.id))
          ImportedTag(
            key: 'x${l.id}',
            name: l.name,
            existingTagId: l.id,
            platform: !l.isRestaurantTag,
          ),
    ];
  }

  // ---- Saving --------------------------------------------------------------

  List<CommitCategory> _payload(Map<String, MenuCategory> existing) {
    final groups =
        <
          String,
          ({
            String name,
            String description,
            String? existingId,
            List<_DishEdit> dishes,
          })
        >{};
    for (final s in _sections) {
      final dishes = [
        for (final d in _menuOrder)
          if (d.include && identical(d.section, s)) d,
      ];
      if (dishes.isEmpty) continue;
      final target = s.targetId;
      final key = target != null
          ? 'e:$target'
          : 'n:${s.typedName.toLowerCase()}';
      final had = groups[key];
      if (had != null) {
        had.dishes.addAll(dishes);
        continue;
      }
      groups[key] = (
        name: target != null
            ? (existing[target]?.name ?? s.source.name)
            : s.typedName,
        description: s.source.description,
        existingId: target,
        dishes: dishes,
      );
    }
    return [
      for (final g in groups.values)
        CommitCategory(
          name: g.name,
          description: g.description,
          existingCategoryId: g.existingId,
          dishes: [
            for (final d in g.dishes)
              CommitDish(
                name: d.name.text.trim(),
                description: d.description.text.trim(),
                priceMinor: d.priceMinor!,
                dietaryLabelId: d.dietaryLabelId!,
                tagKeys: [
                  for (final k in d.tagKeys)
                    if (_tag(k) != null) k,
                ],
              ),
          ],
        ),
    ];
  }

  List<ImportedTag> _usedTags(List<CommitCategory> payload) {
    final used = {
      for (final c in payload)
        for (final d in c.dishes) ...d.tagKeys,
    };
    return [
      for (final t in _tags)
        if (used.contains(t.key)) t,
    ];
  }

  /// Save bar "Add": blocked while any selected dish misses a name, price
  /// or mark; otherwise shows the confirmation.
  void _review(Set<String> diets) {
    final blocked = _included.any(
      (d) => d.issues(diets).any((i) => i != _Issue.unsure),
    );
    if (blocked) {
      setState(() {
        _showErrors = true;
        _filter = _Filter.attention;
      });
      return;
    }
    setState(() {
      _confirming = true;
      _illustrate = ref.read(illustrationAccessProvider).enabled;
    });
    widget.onConfirmingChanged(true);
  }

  void _back() {
    setState(() => _confirming = false);
    widget.onConfirmingChanged(false);
  }

  Future<void> _commit(Map<String, MenuCategory> existing) async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final payload = _payload(existing);
    final tags = _usedTags(payload);
    final illustrate =
        _illustrate && ref.read(illustrationAccessProvider).enabled;
    setState(() => _saving = true);
    List<String>? ids;
    await runMenuAction(context, () async {
      ids = await ref
          .read(menuImportRepositoryProvider)
          .commit(rid, widget.menuImport.id, payload, tags: tags);
    });
    var queued = 0;
    if (ids != null && illustrate && mounted) {
      // The dishes are saved; a refused illustration request (quota) only
      // shows its message.
      queued = await drawIllustrations(context, ref, ids!, confirm: false) ?? 0;
    }
    if (!mounted) return;
    setState(() => _saving = false);
    if (ids != null) widget.onCommitted(ids!, queued);
  }

  // ---- Build ---------------------------------------------------------------

  @override
  Widget build(BuildContext context) {
    final restaurant = ref.watch(currentRestaurantProvider).value;
    final labels =
        ref.watch(dietaryLabelsProvider).value ?? const <MenuLabel>[];
    final diets = selectableLabels(labels);
    final dietIds = {for (final l in diets) l.id};
    final existing = {
      for (final c
          in ref.watch(menuDataProvider).value?.categories ??
              const <MenuCategory>[])
        c.id: c,
    };
    final currency =
        restaurant != null && Currencies.isKnown(restaurant.currency)
        ? Currencies.of(restaurant.currency)
        : Currencies.inr;

    if (_confirming) return _confirmView(existing, dietIds);

    final expanded = Breakpoint.of(context).isExpanded;
    _previewOpen ??= MediaQuery.sizeOf(context).width >= 1460;
    final preview = _previewOpen!
        ? _PreviewPanel(
            menuImport: widget.menuImport,
            page: _page,
            onHide: () => setState(() => _previewOpen = false),
          )
        : null;

    return LayoutBuilder(
      builder: (context, outer) {
        // On a short screen (landscape phone, large text) the save bar and
        // the photo scroll with the table instead of taking the whole height.
        final short = outer.maxHeight < 520;
        final saveBar = _saveBar(dietIds);
        final topPreview = !expanded && preview != null
            ? SizedBox(height: short ? 220 : 260, child: preview)
            : null;
        final table = LayoutBuilder(
          builder: (context, constraints) => _tableView(
            wide: constraints.maxWidth >= _wideTable,
            diets: diets,
            dietIds: dietIds,
            existing: existing,
            currency: currency,
            header: short
                ? [
                    saveBar,
                    const Divider(height: 1),
                    if (topPreview != null) topPreview,
                  ]
                : const [],
          ),
        );
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (!short) ...[
              saveBar,
              const Divider(height: 1),
              if (topPreview != null) topPreview,
            ],
            Expanded(
              child: expanded && preview != null
                  ? Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Expanded(child: table),
                        const VerticalDivider(width: 1),
                        SizedBox(width: 380, child: preview),
                      ],
                    )
                  : table,
            ),
          ],
        );
      },
    );
  }

  Widget _saveBar(Set<String> dietIds) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final count = _included.length;
    final attention = _included
        .where((d) => d.issues(dietIds).isNotEmpty)
        .length;
    final blocked = _included.any(
      (d) => d.issues(dietIds).any((i) => i != _Issue.unsure),
    );
    return Material(
      color: scheme.surfaceContainerLow,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(16, 8, 16, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: 16,
              runSpacing: 8,
              children: [
                Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      l10n.importSummary(count, _menuOrder.length),
                      style: theme.textTheme.titleSmall,
                    ),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          attention == 0
                              ? Icons.check_circle
                              : Icons.error_outline,
                          size: 18,
                          color: attention == 0 ? scheme.primary : scheme.error,
                        ),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(
                            l10n.importAttentionCount(attention),
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: attention == 0
                                  ? scheme.onSurfaceVariant
                                  : scheme.error,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    TextButton(
                      key: ImportKeys.discard,
                      onPressed: _saving
                          ? null
                          : () => setState(() => _askDiscard = true),
                      child: Text(l10n.importDiscard),
                    ),
                    AppPrimaryButton(
                      key: ImportKeys.commit,
                      icon: Icons.playlist_add_check,
                      label: l10n.importCommit(count),
                      onPressed: count == 0 ? null : () => _review(dietIds),
                    ),
                  ],
                ),
              ],
            ),
            if (_showErrors && blocked)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: 4),
                child: Text(
                  l10n.importFixErrors,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: scheme.error,
                  ),
                ),
              ),
            if (_askDiscard)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: 8),
                child: Material(
                  color: scheme.errorContainer,
                  borderRadius: BorderRadius.circular(12),
                  child: Padding(
                    padding: const EdgeInsetsDirectional.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          l10n.importDiscardTitle,
                          style: theme.textTheme.titleSmall?.copyWith(
                            color: scheme.onErrorContainer,
                          ),
                        ),
                        Text(
                          l10n.importDiscardMessage,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: scheme.onErrorContainer,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Wrap(
                          alignment: WrapAlignment.end,
                          spacing: 8,
                          children: [
                            TextButton(
                              onPressed: () =>
                                  setState(() => _askDiscard = false),
                              child: Text(
                                CoreLocalizations.of(context).actionCancel,
                              ),
                            ),
                            FilledButton(
                              key: ImportKeys.discardConfirm,
                              style: FilledButton.styleFrom(
                                backgroundColor: scheme.error,
                                foregroundColor: scheme.onError,
                              ),
                              onPressed: () {
                                setState(() => _askDiscard = false);
                                widget.onDiscard();
                              },
                              child: Text(l10n.importDiscard),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _tableView({
    required bool wide,
    required List<MenuLabel> diets,
    required Set<String> dietIds,
    required Map<String, MenuCategory> existing,
    required Currency currency,
    List<Widget> header = const [],
  }) {
    final l10n = AppLocalizations.of(context);
    final visible = [
      for (final d in _rows)
        if (_matches(d, dietIds)) d,
    ];
    return CustomScrollView(
      slivers: [
        if (header.isNotEmpty) SliverList.list(children: header),
        SliverPadding(
          padding: const EdgeInsetsDirectional.fromSTEB(16, 16, 16, 0),
          sliver: SliverList.list(
            children: [
              _attentionPanel(diets, dietIds),
              const SizedBox(height: 12),
              _sectionsPanel(existing),
              const SizedBox(height: 12),
              _filterBar(dietIds),
              const SizedBox(height: 8),
              if (wide) _tableHeader(),
            ],
          ),
        ),
        if (visible.isEmpty)
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsetsDirectional.all(32),
              child: Text(l10n.importFilterEmpty, textAlign: TextAlign.center),
            ),
          )
        else
          SliverPadding(
            padding: const EdgeInsetsDirectional.symmetric(horizontal: 16),
            sliver: SliverList.builder(
              itemCount: visible.length,
              itemBuilder: (context, i) => _row(
                visible[i],
                wide: wide,
                diets: diets,
                dietIds: dietIds,
                existing: existing,
                currency: currency,
              ),
            ),
          ),
        const SliverToBoxAdapter(child: SizedBox(height: 48)),
      ],
    );
  }

  Widget _attentionPanel(List<MenuLabel> diets, Set<String> dietIds) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final imp = widget.menuImport;
    int count(_Issue i) =>
        _included.where((d) => d.issues(dietIds).contains(i)).length;
    final noName = count(_Issue.noName);
    final noPrice = count(_Issue.noPrice);
    final noDiet = count(_Issue.noDiet);
    final unsure = count(_Issue.unsure);
    final leftOutDuplicates = _menuOrder
        .where((d) => !d.include && d.source.duplicateOfItemId != null)
        .length;
    final restaurant = ref.watch(currentRestaurantProvider).value;
    final code = restaurant?.currency ?? Currencies.inr.code;
    final symbol = Currencies.isKnown(code) ? Currencies.of(code).symbol : null;
    final notes = <String>[
      if (imp.organized) l10n.importOrganizedNote,
      if (imp.warnings.contains('organize-failed')) l10n.importOrganizeFailed,
      if (imp.warnings.any(
        (w) =>
            w.startsWith('page-failed') ||
            w.startsWith('file-unreadable') ||
            w.startsWith('not-a-menu'),
      ))
        l10n.importWarningsPages,
      if (imp.warnings.any((w) => w.endsWith('-shortened')))
        l10n.importWarningsTruncated,
      if (imp.detectedCurrency.isNotEmpty &&
          !imp.detectedCurrency.contains(code) &&
          (symbol == null || !imp.detectedCurrency.contains(symbol)))
        l10n.importWarningsCurrency(imp.detectedCurrency, code),
    ];
    final blocking = noName + noPrice + noDiet;

    Widget line({
      required IconData icon,
      required Color color,
      required String text,
      required _Filter filter,
      Widget? fix,
    }) => Padding(
      padding: const EdgeInsetsDirectional.only(top: 4),
      // The text takes the room; the buttons wrap below it when narrow.
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.only(top: 14),
            child: Icon(icon, size: 20, color: color),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: 4,
              children: [
                ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 48),
                  child: Padding(
                    padding: const EdgeInsetsDirectional.only(top: 12),
                    child: Text(text, style: theme.textTheme.bodyMedium),
                  ),
                ),
                if (fix != null) fix,
                TextButton(
                  key: ImportKeys.show(filter.name),
                  onPressed: () => _setFilter(filter),
                  child: Text(l10n.importShow),
                ),
              ],
            ),
          ),
        ],
      ),
    );

    return Card.outlined(
      key: ImportKeys.attention,
      margin: EdgeInsetsDirectional.zero,
      color: blocking > 0
          ? scheme.errorContainer.withValues(alpha: 0.35)
          : null,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(16, 12, 8, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(
                  blocking > 0 ? Icons.error_outline : Icons.check_circle,
                  color: blocking > 0 ? scheme.error : scheme.primary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    blocking > 0
                        ? l10n.importAttentionTitle
                        : l10n.importAllGood,
                    style: blocking > 0
                        ? theme.textTheme.titleMedium
                        : theme.textTheme.bodyMedium,
                  ),
                ),
              ],
            ),
            if (blocking > 0)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: 2, bottom: 4),
                child: Text(
                  l10n.importAttentionHelp,
                  style: theme.textTheme.bodySmall,
                ),
              ),
            if (noName > 0)
              line(
                icon: Icons.edit_note,
                color: scheme.error,
                text: l10n.importIssueNoName(noName),
                filter: _Filter.noName,
              ),
            if (noPrice > 0)
              line(
                icon: Icons.currency_rupee,
                color: scheme.error,
                text: l10n.importIssueNoPrice(noPrice),
                filter: _Filter.noPrice,
              ),
            if (noDiet > 0)
              line(
                icon: Icons.eco_outlined,
                color: scheme.error,
                text: l10n.importIssueNoDiet(noDiet),
                filter: _Filter.noDiet,
                fix: PopupMenuButton<String>(
                  key: ImportKeys.bulkDiet,
                  tooltip: l10n.importSetAllDiet,
                  onSelected: (id) => _setDietForMissing(id, dietIds),
                  itemBuilder: (_) => [
                    for (final l in diets)
                      PopupMenuItem(
                        value: l.id,
                        child: Row(
                          children: [
                            MenuLabelIcon(label: l),
                            const SizedBox(width: 8),
                            Flexible(child: Text(l.name)),
                          ],
                        ),
                      ),
                  ],
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(
                      minHeight: 48,
                      minWidth: 48,
                    ),
                    child: Padding(
                      padding: const EdgeInsetsDirectional.symmetric(
                        horizontal: 8,
                        vertical: 12,
                      ),
                      child: Text(
                        l10n.importSetAllDiet,
                        style: theme.textTheme.labelLarge?.copyWith(
                          color: scheme.primary,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            if (unsure > 0)
              line(
                icon: Icons.visibility_outlined,
                color: scheme.tertiary,
                text: l10n.importIssueUnsure(unsure),
                filter: _Filter.unsure,
              ),
            if (leftOutDuplicates > 0)
              line(
                icon: Icons.content_copy,
                color: scheme.onSurfaceVariant,
                text: l10n.importIssueDuplicate(leftOutDuplicates),
                filter: _Filter.leftOut,
              ),
            for (final n in notes)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: 8, end: 8),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      Icons.info_outline,
                      size: 18,
                      color: scheme.onSurfaceVariant,
                    ),
                    const SizedBox(width: 8),
                    Expanded(child: Text(n, style: theme.textTheme.bodySmall)),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  String _sectionLabel(_SectionEdit s, Map<String, MenuCategory> existing) {
    final target = s.targetId;
    return target != null
        ? (existing[target]?.name ?? s.source.name)
        : s.typedName;
  }

  Widget _sectionsPanel(Map<String, MenuCategory> existing) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final compact = Breakpoint.of(context).isCompact;
    const newValue = '';
    return Card.outlined(
      margin: EdgeInsetsDirectional.zero,
      clipBehavior: Clip.antiAlias,
      child: ExpansionTile(
        initiallyExpanded: true,
        leading: const Icon(Icons.account_tree_outlined),
        title: Text(l10n.importSectionsTitle(_sections.length)),
        subtitle: Text(l10n.importSectionsHelp),
        childrenPadding: const EdgeInsetsDirectional.fromSTEB(16, 0, 16, 16),
        children: [
          for (final s in _sections)
            Builder(
              builder: (context) {
                final dishes = _menuOrder
                    .where((d) => d.include && identical(d.section, s))
                    .length;
                final isNew = s.targetId == null;
                final options = <String, String>{
                  newValue: l10n.importSectionTargetNew,
                  for (final c in existing.values) c.id: c.name,
                  // Still loading, or deleted meanwhile: keep it selectable.
                  if (s.targetId != null && !existing.containsKey(s.targetId))
                    s.targetId!: s.source.name,
                };
                final name = isNew
                    ? TextField(
                        key: ImportKeys.sectionName(s.source.key),
                        controller: s.name,
                        maxLength: MenuLimits.categoryName,
                        onChanged: (_) => setState(() {}),
                        decoration: InputDecoration(
                          isDense: true,
                          counterText: '',
                          labelText: l10n.importSectionName,
                          helperText: l10n.importNewCategory,
                        ),
                      )
                    : InputDecorator(
                        decoration: InputDecoration(
                          isDense: true,
                          labelText: l10n.importSectionName,
                          helperText: l10n.importExistingCategory,
                        ),
                        child: Text(s.source.name),
                      );
                final target = InputDecorator(
                  decoration: InputDecoration(
                    isDense: true,
                    labelText: l10n.importSectionTarget,
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<String>(
                      key: ImportKeys.sectionTarget(s.source.key),
                      value: s.targetId ?? newValue,
                      isExpanded: true,
                      items: [
                        for (final e in options.entries)
                          DropdownMenuItem(
                            value: e.key,
                            child: Text(
                              e.value,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                      onChanged: (v) => setState(
                        () =>
                            s.targetId = v == null || v == newValue ? null : v,
                      ),
                    ),
                  ),
                );
                final countText = Text(
                  l10n.importConfirmDishes(dishes),
                  style: theme.textTheme.bodySmall,
                );
                return Padding(
                  padding: const EdgeInsetsDirectional.only(top: 12),
                  child: compact
                      ? Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            name,
                            const SizedBox(height: 8),
                            target,
                            const SizedBox(height: 4),
                            countText,
                          ],
                        )
                      : Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(child: name),
                            const Padding(
                              padding: EdgeInsetsDirectional.fromSTEB(
                                12,
                                12,
                                12,
                                0,
                              ),
                              child: Icon(Icons.arrow_forward),
                            ),
                            Expanded(child: target),
                            const SizedBox(width: 12),
                            Padding(
                              padding: const EdgeInsetsDirectional.only(
                                top: 12,
                              ),
                              child: SizedBox(width: 80, child: countText),
                            ),
                          ],
                        ),
                );
              },
            ),
        ],
      ),
    );
  }

  Widget _filterBar(Set<String> dietIds) {
    final l10n = AppLocalizations.of(context);
    final attention = _menuOrder
        .where((d) => d.issues(dietIds).isNotEmpty)
        .length;
    final leftOut = _menuOrder.where((d) => !d.include).length;
    final specific = switch (_filter) {
      _Filter.noName => l10n.importIssueNoName(
        _included
            .where((d) => d.issues(dietIds).contains(_Issue.noName))
            .length,
      ),
      _Filter.noPrice => l10n.importIssueNoPrice(
        _included
            .where((d) => d.issues(dietIds).contains(_Issue.noPrice))
            .length,
      ),
      _Filter.noDiet => l10n.importIssueNoDiet(
        _included
            .where((d) => d.issues(dietIds).contains(_Issue.noDiet))
            .length,
      ),
      _Filter.unsure => l10n.importIssueUnsure(
        _included
            .where((d) => d.issues(dietIds).contains(_Issue.unsure))
            .length,
      ),
      _ => null,
    };
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        ChoiceChip(
          key: ImportKeys.filter(_Filter.all.name),
          label: Text(l10n.importFilterAll(_menuOrder.length)),
          selected: _filter == _Filter.all,
          onSelected: (_) => _setFilter(_Filter.all),
        ),
        ChoiceChip(
          key: ImportKeys.filter(_Filter.attention.name),
          avatar: const Icon(Icons.error_outline, size: 18),
          label: Text(l10n.importFilterAttention(attention)),
          selected: _filter == _Filter.attention,
          onSelected: (_) => _setFilter(_Filter.attention),
        ),
        ChoiceChip(
          key: ImportKeys.filter(_Filter.leftOut.name),
          label: Text(l10n.importFilterLeftOut(leftOut)),
          selected: _filter == _Filter.leftOut,
          onSelected: (_) => _setFilter(_Filter.leftOut),
        ),
        if (specific != null)
          InputChip(
            label: Text(specific),
            selected: true,
            onDeleted: () => _setFilter(_Filter.all),
            deleteButtonTooltipMessage: l10n.importFilterAll(_menuOrder.length),
          ),
      ],
    );
  }

  // Column widths of the wide table; the dish and tag columns share the rest.
  static const _wStatus = 88.0;
  static const _wSection = 170.0;
  static const _wPrice = 120.0;
  static const _wDiet = 160.0;
  static const _wPage = 64.0;
  static const _wMore = 48.0;

  Widget _tableHeader() {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final style = theme.textTheme.labelLarge?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    Widget cell(String text) => Padding(
      padding: const EdgeInsetsDirectional.symmetric(horizontal: 4),
      child: Text(text, style: style, overflow: TextOverflow.ellipsis),
    );
    return Material(
      color: theme.colorScheme.surfaceContainerHigh,
      borderRadius: const BorderRadius.vertical(top: Radius.circular(8)),
      child: Padding(
        padding: const EdgeInsetsDirectional.symmetric(vertical: 12),
        child: Row(
          children: [
            SizedBox(width: _wStatus, child: cell(l10n.importColAdd)),
            Expanded(flex: 3, child: cell(l10n.importColDish)),
            SizedBox(width: _wSection, child: cell(l10n.importColSection)),
            SizedBox(width: _wPrice, child: cell(l10n.importColPrice)),
            SizedBox(width: _wDiet, child: cell(l10n.importColDiet)),
            Expanded(flex: 2, child: cell(l10n.importColTags)),
            SizedBox(width: _wPage, child: cell(l10n.importColPage)),
            const SizedBox(width: _wMore),
          ],
        ),
      ),
    );
  }

  Widget _row(
    _DishEdit d, {
    required bool wide,
    required List<MenuLabel> diets,
    required Set<String> dietIds,
    required Map<String, MenuCategory> existing,
    required Currency currency,
  }) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final key = d.id;
    final issues = d.issues(dietIds);
    final blocking = issues.any((i) => i != _Issue.unsure);
    final showErr = _showErrors && blocking;
    final vegId = diets.where((l) => l.icon == 'veg').firstOrNull?.id;
    final nonVegId = diets.where((l) => l.icon == 'nonVeg').firstOrNull?.id;
    const dense = InputDecoration(
      isDense: true,
      counterText: '',
      contentPadding: EdgeInsetsDirectional.symmetric(
        horizontal: 10,
        vertical: 10,
      ),
      border: OutlineInputBorder(),
    );

    final issueText = [
      for (final i in issues)
        switch (i) {
          _Issue.noName => l10n.importIssueNoName(1),
          _Issue.noPrice => l10n.importIssueNoPrice(1),
          _Issue.noDiet => l10n.importIssueNoDiet(1),
          _Issue.unsure => l10n.importCheckThis,
        },
    ].join('\n');

    final status = SizedBox(
      width: _wStatus,
      child: Row(
        children: [
          Checkbox(
            key: ImportKeys.include(key),
            semanticLabel: l10n.importInclude(d.name.text),
            value: d.include,
            onChanged: (v) => setState(() => d.include = v ?? false),
          ),
          if (issues.isNotEmpty)
            Tooltip(
              message: issueText,
              child: Icon(
                blocking ? Icons.error : Icons.visibility_outlined,
                size: 20,
                color: blocking ? scheme.error : scheme.tertiary,
                semanticLabel: issueText,
              ),
            )
          else if (d.include)
            Icon(Icons.check_circle_outline, size: 20, color: scheme.primary),
        ],
      ),
    );

    final name = TextField(
      key: ImportKeys.name(key),
      controller: d.name,
      enabled: d.include,
      maxLength: MenuLimits.itemName,
      onChanged: (_) => setState(() {}),
      decoration: dense.copyWith(
        labelText: wide ? null : l10n.importColDish,
        hintText: l10n.importColDish,
        errorText: showErr && issues.contains(_Issue.noName) ? '' : null,
      ),
    );

    final badges = <Widget>[
      if (d.source.duplicateOfItemId != null && !d.added)
        Chip(
          visualDensity: VisualDensity.compact,
          avatar: const Icon(Icons.content_copy, size: 16),
          label: Text(l10n.importAlreadyOnMenu),
        ),
      if (issues.contains(_Issue.unsure)) ...[
        Chip(
          visualDensity: VisualDensity.compact,
          avatar: Icon(
            Icons.warning_amber_outlined,
            size: 16,
            color: scheme.error,
          ),
          label: Text(l10n.importCheckThis),
        ),
        TextButton.icon(
          key: ImportKeys.looksRight(key),
          onPressed: () => setState(() => d.checked = true),
          icon: const Icon(Icons.done, size: 18),
          label: Text(l10n.importLooksRight),
        ),
      ],
      if (d.variant.isNotEmpty)
        Chip(
          visualDensity: VisualDensity.compact,
          avatar: const Icon(Icons.call_split, size: 16),
          label: Text(l10n.importVersionOf(d.variant)),
        ),
    ];

    final section = InputDecorator(
      // The dropdown itself is 48 px tall (tap target): no extra padding.
      decoration: dense.copyWith(
        labelText: wide ? null : l10n.importColSection,
        contentPadding: const EdgeInsetsDirectional.symmetric(horizontal: 10),
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<_SectionEdit>(
          key: ImportKeys.move(key),
          value: d.section,
          isExpanded: true,
          items: [
            for (final s in _sections)
              DropdownMenuItem(
                value: s,
                child: Row(
                  children: [
                    Flexible(
                      child: Text(
                        _sectionLabel(s, existing),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    if (s.targetId == null) ...[
                      const SizedBox(width: 4),
                      Text(
                        '· ${l10n.importSectionNew}',
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: scheme.primary,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
          ],
          onChanged: d.include
              ? (s) => setState(() => d.section = s ?? d.section)
              : null,
        ),
      ),
    );

    final price = PriceField(
      key: ImportKeys.price(key),
      currency: currency,
      label: l10n.importColPrice,
      initialMinor: d.priceMinor,
      enabled: d.include,
      onChanged: (v) => setState(() => d.priceMinor = v),
    );

    final diet = InputDecorator(
      decoration: dense.copyWith(
        labelText: wide ? null : l10n.importColDiet,
        contentPadding: const EdgeInsetsDirectional.symmetric(horizontal: 10),
        errorText: showErr && issues.contains(_Issue.noDiet)
            ? l10n.menuErrorDietaryRequired
            : null,
        errorMaxLines: 2,
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<String>(
          key: ImportKeys.dietary(key),
          value: dietIds.contains(d.dietaryLabelId) ? d.dietaryLabelId : null,
          hint: Text(l10n.importColDiet, overflow: TextOverflow.ellipsis),
          isExpanded: true,
          items: [
            for (final l in diets)
              DropdownMenuItem(
                value: l.id,
                child: Row(
                  children: [
                    MenuLabelIcon(label: l),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(l.name, overflow: TextOverflow.ellipsis),
                    ),
                  ],
                ),
              ),
          ],
          onChanged: d.include
              ? (v) => setState(() => d.dietaryLabelId = v)
              : null,
        ),
      ),
    );

    final tags = _tagCell(d);

    final page = Tooltip(
      message: l10n.importPage(d.source.page + 1),
      child: TextButton.icon(
        key: ImportKeys.page(key),
        style: TextButton.styleFrom(
          minimumSize: const Size(48, 48),
          padding: const EdgeInsetsDirectional.symmetric(horizontal: 4),
        ),
        onPressed: () => _showPage(d.source.page),
        icon: const Icon(Icons.image_search, size: 18),
        label: Text('${d.source.page + 1}'),
      ),
    );

    final more = PopupMenuButton<String>(
      key: ImportKeys.more(key),
      tooltip: l10n.importRowActions(d.name.text),
      icon: const Icon(Icons.more_vert),
      onSelected: (a) => switch (a) {
        'split' => _split(d, vegId!, nonVegId!),
        'version' => _addVersion(d),
        'description' => setState(() => d.showDescription = !d.showDescription),
        _ => _removeRow(d),
      },
      itemBuilder: (_) => [
        if (vegId != null && nonVegId != null)
          PopupMenuItem(
            value: 'split',
            child: ListTile(
              leading: const Icon(Icons.call_split),
              title: Text(l10n.importSplitVeg),
            ),
          ),
        PopupMenuItem(
          value: 'version',
          child: ListTile(
            leading: const Icon(Icons.add_box_outlined),
            title: Text(l10n.importAddVersion),
          ),
        ),
        PopupMenuItem(
          value: 'description',
          child: ListTile(
            leading: const Icon(Icons.notes),
            title: Text(l10n.importEditDescription),
          ),
        ),
        if (d.added)
          PopupMenuItem(
            value: 'remove',
            child: ListTile(
              leading: const Icon(Icons.delete_outline),
              title: Text(l10n.importRemoveRow),
            ),
          ),
      ],
    );

    final description = d.showDescription
        ? Padding(
            padding: const EdgeInsetsDirectional.only(top: 8),
            child: TextField(
              key: ImportKeys.description(key),
              controller: d.description,
              enabled: d.include,
              maxLength: MenuLimits.itemDescription,
              minLines: 1,
              maxLines: 3,
              decoration: dense.copyWith(
                labelText: l10n.menuFieldDescriptionOptional,
              ),
            ),
          )
        : null;

    Widget pad(Widget w) => Padding(
      padding: const EdgeInsetsDirectional.symmetric(horizontal: 4),
      child: w,
    );

    final Widget content;
    if (wide) {
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              status,
              Expanded(
                flex: 3,
                child: pad(
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      name,
                      if (badges.isNotEmpty)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(top: 4),
                          child: Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: badges,
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              SizedBox(width: _wSection, child: pad(section)),
              SizedBox(width: _wPrice, child: pad(price)),
              SizedBox(width: _wDiet, child: pad(diet)),
              Expanded(flex: 2, child: pad(tags)),
              SizedBox(width: _wPage, child: page),
              SizedBox(width: _wMore, child: more),
            ],
          ),
          if (description != null)
            Padding(
              padding: const EdgeInsetsDirectional.only(
                start: _wStatus,
                end: _wMore,
              ),
              child: description,
            ),
        ],
      );
    } else {
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              status,
              Expanded(child: name),
              more,
            ],
          ),
          Padding(
            padding: const EdgeInsetsDirectional.only(start: 8, top: 8),
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                SizedBox(width: 130, child: price),
                SizedBox(width: 180, child: diet),
                SizedBox(width: 200, child: section),
                page,
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsetsDirectional.only(start: 8, top: 8),
            child: Wrap(
              spacing: 6,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [...badges, tags],
            ),
          ),
          if (description != null)
            Padding(
              padding: const EdgeInsetsDirectional.only(start: 8),
              child: description,
            ),
        ],
      );
    }

    return DecoratedBox(
      key: ImportKeys.row(key),
      decoration: BoxDecoration(
        color: blocking
            ? scheme.errorContainer.withValues(alpha: 0.25)
            : !d.include
            ? scheme.surfaceContainerLowest
            : null,
        border: BorderDirectional(
          start: BorderSide(
            color: blocking
                ? scheme.error
                : issues.isNotEmpty
                ? scheme.tertiary
                : Colors.transparent,
            width: 3,
          ),
          bottom: BorderSide(color: scheme.outlineVariant),
        ),
      ),
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(0, 8, 0, 8),
        child: content,
      ),
    );
  }

  Widget _tagCell(_DishEdit d) {
    final l10n = AppLocalizations.of(context);
    final key = d.id;
    final tags = [
      for (final k in d.tagKeys)
        if (_tag(k) case final t?) t,
    ];
    const newTag = ImportedTag(key: '', name: '');
    return Wrap(
      spacing: 6,
      runSpacing: 4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        for (final t in tags)
          InputChip(
            key: ImportKeys.tag(key, t.key),
            visualDensity: VisualDensity.compact,
            avatar: Icon(
              t.isNew ? Icons.fiber_new : Icons.sell_outlined,
              size: 16,
            ),
            label: Text(t.name),
            isEnabled: d.include,
            deleteButtonTooltipMessage: l10n.importRemoveTag(t.name),
            onDeleted: () => setState(() => d.tagKeys.remove(t.key)),
          ),
        if (_newTagFor == key)
          SizedBox(
            width: 220,
            child: TextField(
              key: ImportKeys.newTagField,
              controller: _newTag,
              autofocus: true,
              maxLength: maxTagName,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _saveNewTag(d),
              decoration: InputDecoration(
                isDense: true,
                counterText: '',
                hintText: l10n.importNewTagHint,
                border: const OutlineInputBorder(),
                suffixIcon: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(
                      key: ImportKeys.newTagSave,
                      tooltip: l10n.tagCreate,
                      icon: const Icon(Icons.check),
                      onPressed: () => _saveNewTag(d),
                    ),
                    IconButton(
                      tooltip: CoreLocalizations.of(context).actionCancel,
                      icon: const Icon(Icons.close),
                      onPressed: () => setState(() {
                        _newTagFor = null;
                        _newTag.clear();
                      }),
                    ),
                  ],
                ),
              ),
            ),
          )
        else if (d.include && tags.length < MenuLimits.maxTags)
          PopupMenuButton<ImportedTag>(
            key: ImportKeys.addTag(key),
            tooltip: l10n.importAddTag,
            onSelected: (t) {
              if (identical(t, newTag)) {
                setState(() {
                  _newTagFor = key;
                  _newTag.clear();
                });
              } else {
                _addTag(d, t);
              }
            },
            itemBuilder: (_) => [
              for (final t in _tagOptions(d))
                PopupMenuItem(
                  value: t,
                  child: ListTile(
                    leading: Icon(
                      t.isNew ? Icons.fiber_new : Icons.sell_outlined,
                    ),
                    title: Text(t.name),
                    subtitle: t.isNew ? Text(l10n.importTagNew) : null,
                  ),
                ),
              PopupMenuItem(
                value: newTag,
                child: ListTile(
                  leading: const Icon(Icons.add),
                  title: Text(l10n.tagNew),
                ),
              ),
            ],
            // The chip only draws it; the 48 px box is the tap target.
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 48, minWidth: 48),
              child: Center(
                widthFactor: 1,
                child: Chip(
                  visualDensity: VisualDensity.compact,
                  avatar: const Icon(Icons.add, size: 16),
                  label: Text(l10n.importAddTag),
                ),
              ),
            ),
          ),
      ],
    );
  }

  /// What will be created, shown before anything is written (M15).
  Widget _confirmView(Map<String, MenuCategory> existing, Set<String> dietIds) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final payload = _payload(existing);
    final tags = _usedTags(payload);
    final dishes = payload.fold(0, (n, c) => n + c.dishes.length);
    final newSections = [
      for (final c in payload)
        if (c.existingCategoryId == null) c.name,
    ];
    final existingCount = payload
        .where((c) => c.existingCategoryId != null)
        .length;
    final newTags = [
      for (final t in tags)
        if (t.isNew) t.name,
    ];
    final groups = <String, Set<String?>>{};
    for (final d in _included) {
      if (d.group case final g?) {
        (groups[g] ??= {}).add(d.dietaryLabelId);
      }
    }
    final pairs = groups.values.where((s) => s.length > 1).length;
    final access = ref.watch(illustrationAccessProvider);

    Widget chips(String title, List<String> names) => Padding(
      padding: const EdgeInsetsDirectional.only(top: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: theme.textTheme.titleSmall),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final n in names)
                Chip(visualDensity: VisualDensity.compact, label: Text(n)),
            ],
          ),
        ],
      ),
    );

    return Align(
      alignment: AlignmentDirectional.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 680),
        child: ListView(
          padding: const EdgeInsetsDirectional.all(16),
          children: [
            Card.outlined(
              key: ImportKeys.confirm,
              margin: EdgeInsetsDirectional.zero,
              child: Padding(
                padding: const EdgeInsetsDirectional.all(20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      l10n.importConfirmTitle,
                      style: theme.textTheme.titleLarge,
                    ),
                    const SizedBox(height: 12),
                    Text(
                      l10n.importConfirmDishes(dishes),
                      style: theme.textTheme.titleMedium,
                    ),
                    if (existingCount > 0)
                      Text(l10n.importConfirmExisting(existingCount)),
                    if (pairs > 0) Text(l10n.importConfirmPairs(pairs)),
                    if (newSections.isNotEmpty)
                      chips(
                        l10n.importConfirmNewCategories(newSections.length),
                        newSections,
                      ),
                    if (newTags.isNotEmpty)
                      chips(l10n.importConfirmNewTags(newTags.length), newTags),
                    const SizedBox(height: 16),
                    Text(
                      l10n.importDoneMessage,
                      style: theme.textTheme.bodySmall,
                    ),
                    if (access.enabled) ...[
                      const SizedBox(height: 8),
                      CheckboxListTile(
                        key: ImportKeys.confirmIllustrations,
                        contentPadding: EdgeInsetsDirectional.zero,
                        value: _illustrate,
                        onChanged: _saving
                            ? null
                            : (v) => setState(() => _illustrate = v ?? false),
                        title: Text(l10n.importConfirmIllustrate(dishes)),
                        subtitle: Text(
                          l10n.importConfirmIllustrateNote(access.dailyLimit),
                        ),
                      ),
                    ],
                    const SizedBox(height: 16),
                    Wrap(
                      alignment: WrapAlignment.end,
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        TextButton.icon(
                          onPressed: _saving ? null : _back,
                          icon: const Icon(Icons.arrow_back),
                          label: Text(l10n.importBackToReview),
                        ),
                        AppPrimaryButton(
                          key: ImportKeys.confirmSave,
                          label: l10n.importCommit(dishes),
                          loading: _saving,
                          onPressed: dishes == 0
                              ? null
                              : () => _commit(existing),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The photo a page came from (zoomable), beside or above the table. PDF
/// pages have no preview.
class _PreviewPanel extends ConsumerWidget {
  const _PreviewPanel({
    required this.menuImport,
    required this.page,
    required this.onHide,
  });

  final MenuImport menuImport;
  final int page;
  final VoidCallback onHide;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final rid = ref.watch(currentRestaurantIdProvider);
    final file = menuImport.fileOfPage(page);
    final Widget body;
    if (rid == null || file == null) {
      body = const SizedBox.shrink();
    } else if (file.endsWith('.pdf')) {
      body = Center(child: Text(l10n.importPhotoPdf));
    } else {
      body = FutureBuilder<String>(
        key: ValueKey(file),
        future: ref
            .read(menuImportRepositoryProvider)
            .fileUrl(rid, menuImport.id, file),
        builder: (context, snap) {
          if (!snap.hasData) return const LoadingState();
          return InteractiveViewer(
            key: ImportKeys.photo,
            maxScale: 5,
            child: Image.network(
              snap.data!,
              fit: BoxFit.contain,
              semanticLabel: l10n.importPage(page + 1),
              errorBuilder: (_, _, _) => const Center(
                child: Icon(Icons.broken_image_outlined, size: 48),
              ),
            ),
          );
        },
      );
    }
    return ColoredBox(
      color: theme.colorScheme.surfaceContainerLowest,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(16, 4, 4, 4),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    l10n.importPreviewTitle(page + 1),
                    style: theme.textTheme.titleSmall,
                  ),
                ),
                IconButton(
                  key: ImportKeys.previewHide,
                  tooltip: l10n.importPreviewHide,
                  icon: const Icon(Icons.close),
                  onPressed: onHide,
                ),
              ],
            ),
          ),
          Expanded(child: body),
        ],
      ),
    );
  }
}
