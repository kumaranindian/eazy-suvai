import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../l10n/generated/app_localizations.dart';
import '../../../router/app_router.dart';
import '../../menu/application/menu_state.dart';
import '../../menu/presentation/menu_actions.dart';
import '../../restaurant/data/restaurant_repository.dart';
import '../data/ai_repository.dart';
import '../data/menu_import_repository.dart';
import 'ai_options_dialog.dart';

/// Keys used by tests.
abstract final class ImportKeys {
  static const pick = ValueKey('import.pick');
  static const read = ValueKey('import.read');
  static const commit = ValueKey('import.commit');
  static const discard = ValueKey('import.discard');
  static const describe = ValueKey('import.describe');
  static const photo = ValueKey('import.photo');
  static const button = ValueKey('import.button');
  static const banner = ValueKey('import.banner');

  static ValueKey<String> include(String key) =>
      ValueKey('import.$key.include');
  static ValueKey<String> name(String key) => ValueKey('import.$key.name');
  static ValueKey<String> price(String key) => ValueKey('import.$key.price');
  static ValueKey<String> dietary(String key) =>
      ValueKey('import.$key.dietary');
  static ValueKey<String> page(String key) => ValueKey('import.$key.page');
}

/// Menu import (M14, Feature 3): pick photos or a PDF, let AI read them,
/// review every dish next to its photo, then add them to the draft menu.
/// [importId] reopens an import started before.
class MenuImportPage extends ConsumerStatefulWidget {
  const MenuImportPage({super.key, this.importId});

  final String? importId;

  @override
  ConsumerState<MenuImportPage> createState() => _MenuImportPageState();
}

class _MenuImportPageState extends ConsumerState<MenuImportPage> {
  String? _importId;
  final List<MenuImportFile> _files = [];
  String? _pickError;
  bool _sending = false;
  int _uploaded = 0;
  List<String>? _createdItemIds;

  @override
  void initState() {
    super.initState();
    _importId = widget.importId;
  }

  void _close() => context.canPop() ? context.pop() : context.go(Routes.menu);

  Future<void> _pick() async {
    final l10n = AppLocalizations.of(context);
    final picked = await ref.read(menuImportFilePickerProvider).pick();
    if (picked == null || !mounted) return;
    String? error;
    final next = [..._files];
    for (final f in picked) {
      if (!MenuImportLimits.extensions.contains(f.extension) &&
          f.extension != 'jpg') {
        continue;
      }
      if (f.bytes.length > MenuImportLimits.maxFileBytes) {
        error = l10n.importTooBig(f.name);
        continue;
      }
      next.add(f);
    }
    if (next.length > MenuImportLimits.maxFiles) {
      error = l10n.importTooMany;
      next.removeRange(MenuImportLimits.maxFiles, next.length);
    }
    setState(() {
      _files
        ..clear()
        ..addAll(next);
      _pickError = error;
    });
  }

  Future<void> _send() async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null || _files.isEmpty) return;
    final repo = ref.read(menuImportRepositoryProvider);
    setState(() {
      _sending = true;
      _uploaded = 0;
    });
    await runMenuAction(context, () async {
      final id = _importId ?? await repo.start(rid);
      if (mounted) setState(() => _importId = id);
      // Generated names: nothing from the device's file name is stored.
      final names = [
        for (var i = 0; i < _files.length; i++)
          'p${i + 1}.${_files[i].extension}',
      ];
      for (var i = 0; i < _files.length; i++) {
        await repo.upload(rid, id, names[i], _files[i]);
        if (mounted) setState(() => _uploaded = i + 1);
      }
      await repo.process(rid, id, names);
    });
    if (mounted) setState(() => _sending = false);
  }

  Future<void> _startOver(MenuImport? old) async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid != null && old != null && old.status == MenuImportStatus.failed) {
      await runMenuAction(
        context,
        () => ref.read(menuImportRepositoryProvider).discard(rid, old.id),
      );
    }
    if (!mounted) return;
    setState(() {
      _importId = null;
      _files.clear();
      _pickError = null;
    });
  }

  Future<void> _discard(MenuImport imp) async {
    final l10n = AppLocalizations.of(context);
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final ok = await showConfirmDialog(
      context,
      title: l10n.importDiscardTitle,
      message: l10n.importDiscardMessage,
      confirmLabel: l10n.importDiscard,
      destructive: true,
    );
    if (!ok || !mounted) return;
    final done = await runMenuAction(
      context,
      () => ref.read(menuImportRepositoryProvider).discard(rid, imp.id),
    );
    if (done && mounted) _close();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final id = _importId;
    final imp = id == null ? null : ref.watch(menuImportProvider(id)).value;
    final Widget body;
    if (_createdItemIds != null) {
      body = _DoneStep(itemIds: _createdItemIds!, onClose: _close);
    } else if (_sending ||
        imp == null ||
        imp.status == MenuImportStatus.uploading) {
      body = _pickStep(l10n);
    } else {
      body = switch (imp.status) {
        MenuImportStatus.queued ||
        MenuImportStatus.processing => _ReadingStep(),
        MenuImportStatus.failed => _FailedStep(
          error: imp.error,
          onTryAgain: () => _startOver(imp),
        ),
        MenuImportStatus.readyForReview => _ReviewStep(
          menuImport: imp,
          onDiscard: () => _discard(imp),
          onCommitted: (ids) => setState(() => _createdItemIds = ids),
        ),
        _ => _DoneStep(itemIds: const [], onClose: _close),
      };
    }
    return Scaffold(
      appBar: AppBar(
        leading: BackButton(onPressed: _close),
        title: Text(l10n.importTitle),
      ),
      body: body,
    );
  }

  Widget _pickStep(AppLocalizations l10n) {
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsetsDirectional.all(16),
      children: [
        Text(l10n.importIntro, style: theme.textTheme.bodyMedium),
        const SizedBox(height: 16),
        for (final (i, f) in _files.indexed)
          ListTile(
            contentPadding: EdgeInsetsDirectional.zero,
            leading: Icon(
              f.isPdf ? Icons.picture_as_pdf_outlined : Icons.image_outlined,
            ),
            title: Text(f.name, overflow: TextOverflow.ellipsis),
            subtitle: Text('${(f.bytes.length / 1024).ceil()} KB'),
            trailing: _sending
                ? null
                : IconButton(
                    tooltip: MaterialLocalizations.of(
                      context,
                    ).deleteButtonTooltip,
                    icon: const Icon(Icons.close),
                    onPressed: () => setState(() => _files.removeAt(i)),
                  ),
          ),
        if (_pickError != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(bottom: 8),
            child: Text(
              _pickError!,
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.error,
              ),
            ),
          ),
        if (_sending) ...[
          Text(l10n.importUploading(_uploaded, _files.length)),
          const SizedBox(height: 8),
          LinearProgressIndicator(
            value: _files.isEmpty ? null : _uploaded / _files.length,
          ),
        ] else
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              OutlinedButton.icon(
                key: ImportKeys.pick,
                onPressed: _files.length >= MenuImportLimits.maxFiles
                    ? null
                    : _pick,
                icon: const Icon(Icons.add_photo_alternate_outlined),
                label: Text(
                  _files.isEmpty ? l10n.importPick : l10n.importPickMore,
                ),
              ),
              FilledButton.icon(
                key: ImportKeys.read,
                onPressed: _files.isEmpty ? null : _send,
                icon: const Icon(Icons.auto_awesome_outlined),
                label: Text(l10n.importRead),
              ),
            ],
          ),
      ],
    );
  }
}

class _ReadingStep extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsetsDirectional.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const CircularProgressIndicator(),
            const SizedBox(height: 16),
            Text(
              l10n.importReading,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            Text(l10n.importReadingHelp, textAlign: TextAlign.center),
          ],
        ),
      ),
    );
  }
}

class _FailedStep extends StatelessWidget {
  const _FailedStep({required this.error, required this.onTryAgain});

  final String? error;
  final VoidCallback onTryAgain;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final core = CoreLocalizations.of(context);
    final message = switch (error) {
      'nothing-found' => l10n.importFailedNothing,
      'no-readable-page' || 'invalid-input' => l10n.importFailedUnreadable,
      final String code
          when AppErrorCode.fromWire(code) != AppErrorCode.unknown =>
        core.messageFor(AppErrorCode.fromWire(code)),
      _ => l10n.importFailedOther,
    };
    return EmptyState(
      icon: Icons.document_scanner_outlined,
      title: l10n.importFailedTitle,
      message: message,
      actionLabel: l10n.importTryAgain,
      onAction: onTryAgain,
    );
  }
}

/// One dish being reviewed.
class _DishEdit {
  _DishEdit(this.source)
    : include = source.duplicateOfItemId == null,
      name = TextEditingController(text: source.name),
      description = TextEditingController(text: source.description),
      priceMinor = source.priceMinor,
      dietaryLabelId = source.dietaryLabelId;

  final ImportedDish source;
  bool include;
  final TextEditingController name;
  final TextEditingController description;
  int? priceMinor;
  String? dietaryLabelId;

  bool get complete =>
      name.text.trim().isNotEmpty &&
      priceMinor != null &&
      dietaryLabelId != null;
}

class _CategoryEdit {
  _CategoryEdit(this.source)
    : name = TextEditingController(text: source.name),
      dishes = [for (final d in source.dishes) _DishEdit(d)];

  final ImportedCategory source;
  final TextEditingController name;
  final List<_DishEdit> dishes;
}

class _ReviewStep extends ConsumerStatefulWidget {
  const _ReviewStep({
    required this.menuImport,
    required this.onDiscard,
    required this.onCommitted,
  });

  final MenuImport menuImport;
  final VoidCallback onDiscard;
  final ValueChanged<List<String>> onCommitted;

  @override
  ConsumerState<_ReviewStep> createState() => _ReviewStepState();
}

class _ReviewStepState extends ConsumerState<_ReviewStep> {
  late final List<_CategoryEdit> _categories = [
    for (final c in widget.menuImport.categories) _CategoryEdit(c),
  ];
  int _page = 0;
  bool _saving = false;
  bool _showErrors = false;

  @override
  void dispose() {
    for (final c in _categories) {
      c.name.dispose();
      for (final d in c.dishes) {
        d.name.dispose();
        d.description.dispose();
      }
    }
    super.dispose();
  }

  Iterable<_DishEdit> get _included =>
      _categories.expand((c) => c.dishes).where((d) => d.include);

  Future<void> _commit() async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    if (_included.any((d) => !d.complete)) {
      setState(() => _showErrors = true);
      return;
    }
    final payload = [
      for (final c in _categories)
        if (c.dishes.any((d) => d.include))
          CommitCategory(
            name: c.name.text.trim().isEmpty
                ? c.source.name
                : c.name.text.trim(),
            description: c.source.description,
            existingCategoryId: c.source.existingCategoryId,
            dishes: [
              for (final d in c.dishes)
                if (d.include)
                  CommitDish(
                    name: d.name.text.trim(),
                    description: d.description.text.trim(),
                    priceMinor: d.priceMinor!,
                    dietaryLabelId: d.dietaryLabelId!,
                  ),
            ],
          ),
    ];
    setState(() => _saving = true);
    List<String>? ids;
    await runMenuAction(context, () async {
      ids = await ref
          .read(menuImportRepositoryProvider)
          .commit(rid, widget.menuImport.id, payload);
    });
    if (!mounted) return;
    setState(() => _saving = false);
    if (ids != null) widget.onCommitted(ids!);
  }

  void _showPage(int page) {
    setState(() => _page = page);
    if (!Breakpoint.of(context).isExpanded) {
      showDialog<void>(
        context: context,
        builder: (_) => Dialog.fullscreen(
          child: Scaffold(
            appBar: AppBar(
              title: Text(AppLocalizations.of(context).importPage(page + 1)),
            ),
            body: _PageView(menuImport: widget.menuImport, page: page),
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final restaurant = ref.watch(currentRestaurantProvider).value;
    final labels =
        ref.watch(dietaryLabelsProvider).value ?? const <MenuLabel>[];
    final dietary = selectableLabels(labels, keep: const []);
    final currency =
        restaurant != null && Currencies.isKnown(restaurant.currency)
        ? Currencies.of(restaurant.currency)
        : Currencies.inr;
    final imp = widget.menuImport;
    final count = _included.length;
    final notes = <String>[
      l10n.importReviewIntro,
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
          !imp.detectedCurrency.contains(currency.code) &&
          (currency.symbol == null ||
              !imp.detectedCurrency.contains(currency.symbol!)))
        l10n.importWarningsCurrency(imp.detectedCurrency, currency.code),
    ];

    final list = ListView(
      padding: const EdgeInsetsDirectional.fromSTEB(16, 16, 16, 96),
      children: [
        for (final n in notes)
          Padding(
            padding: const EdgeInsetsDirectional.only(bottom: 8),
            child: Text(n, style: theme.textTheme.bodySmall),
          ),
        for (final c in _categories) ...[
          const SizedBox(height: 16),
          TextField(
            controller: c.name,
            readOnly: c.source.existingCategoryId != null,
            maxLength: MenuLimits.categoryName,
            style: theme.textTheme.titleMedium,
            decoration: InputDecoration(
              labelText: l10n.importSectionName,
              helperText: c.source.existingCategoryId != null
                  ? l10n.importExistingCategory
                  : l10n.importNewCategory,
            ),
          ),
          for (final d in c.dishes)
            _DishRow(
              edit: d,
              currency: currency,
              labels: dietary,
              showErrors: _showErrors,
              onChanged: () => setState(() {}),
              onShowPage: () => _showPage(d.source.page),
            ),
        ],
      ],
    );

    final bar = Material(
      elevation: 3,
      color: theme.colorScheme.surfaceContainer,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(16, 8, 16, 8),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_showErrors && _included.any((d) => !d.complete))
                Padding(
                  padding: const EdgeInsetsDirectional.only(bottom: 4),
                  child: Text(
                    l10n.importFixErrors,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.error,
                    ),
                  ),
                ),
              // Side by side when they fit; stacked (import first) with
              // large text on a phone.
              OverflowBar(
                alignment: MainAxisAlignment.spaceBetween,
                overflowAlignment: OverflowBarAlignment.end,
                overflowDirection: VerticalDirection.up,
                spacing: 8,
                overflowSpacing: 4,
                children: [
                  TextButton(
                    key: ImportKeys.discard,
                    onPressed: _saving ? null : widget.onDiscard,
                    child: Text(l10n.importDiscard),
                  ),
                  AppPrimaryButton(
                    key: ImportKeys.commit,
                    label: l10n.importCommit(count),
                    loading: _saving,
                    onPressed: count == 0 ? null : _commit,
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );

    final content = Breakpoint.of(context).isExpanded
        ? Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(child: list),
              const VerticalDivider(width: 1),
              SizedBox(
                width: 440,
                child: _PageView(menuImport: imp, page: _page),
              ),
            ],
          )
        : list;
    return Column(
      children: [
        Expanded(child: content),
        bar,
      ],
    );
  }
}

class _DishRow extends StatelessWidget {
  const _DishRow({
    required this.edit,
    required this.currency,
    required this.labels,
    required this.showErrors,
    required this.onChanged,
    required this.onShowPage,
  });

  final _DishEdit edit;
  final Currency currency;
  final List<MenuLabel> labels;
  final bool showErrors;
  final VoidCallback onChanged;
  final VoidCallback onShowPage;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final key = edit.source.key;
    final error = showErrors && edit.include && !edit.complete;
    return Card.outlined(
      margin: const EdgeInsetsDirectional.only(top: 8),
      shape: error
          ? RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: BorderSide(color: theme.colorScheme.error),
            )
          : null,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(8, 8, 16, 12),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Checkbox(
              key: ImportKeys.include(key),
              semanticLabel: l10n.importInclude(edit.name.text),
              value: edit.include,
              onChanged: (v) {
                edit.include = v ?? false;
                onChanged();
              },
            ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Wrap(
                    spacing: 8,
                    runSpacing: 4,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      if (edit.source.duplicateOfItemId != null)
                        Chip(
                          visualDensity: VisualDensity.compact,
                          avatar: const Icon(Icons.content_copy, size: 16),
                          label: Text(l10n.importAlreadyOnMenu),
                        ),
                      if (edit.source.confidence == ImportConfidence.low)
                        Chip(
                          visualDensity: VisualDensity.compact,
                          avatar: Icon(
                            Icons.warning_amber_outlined,
                            size: 16,
                            color: theme.colorScheme.error,
                          ),
                          label: Text(l10n.importCheckThis),
                        ),
                      TextButton.icon(
                        key: ImportKeys.page(key),
                        onPressed: onShowPage,
                        icon: const Icon(Icons.image_search, size: 18),
                        label: Text(l10n.importPage(edit.source.page + 1)),
                      ),
                    ],
                  ),
                  TextField(
                    key: ImportKeys.name(key),
                    controller: edit.name,
                    enabled: edit.include,
                    maxLength: MenuLimits.itemName,
                    onChanged: (_) => onChanged(),
                    decoration: InputDecoration(
                      labelText: l10n.menuFieldItemName,
                    ),
                  ),
                  PriceField(
                    key: ImportKeys.price(key),
                    currency: currency,
                    label: l10n.menuFieldPrice,
                    initialMinor: edit.priceMinor,
                    enabled: edit.include,
                    onChanged: (v) {
                      edit.priceMinor = v;
                      onChanged();
                    },
                  ),
                  const SizedBox(height: 8),
                  DropdownButtonFormField<String>(
                    key: ImportKeys.dietary(key),
                    value: labels.any((l) => l.id == edit.dietaryLabelId)
                        ? edit.dietaryLabelId
                        : null,
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: l10n.menuFieldDietary,
                      errorText: error && edit.dietaryLabelId == null
                          ? l10n.menuErrorDietaryRequired
                          : null,
                    ),
                    items: [
                      for (final l in labels)
                        DropdownMenuItem(
                          value: l.id,
                          child: Row(
                            children: [
                              MenuLabelIcon(label: l),
                              const SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  l.name,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                    onChanged: edit.include
                        ? (v) {
                            edit.dietaryLabelId = v;
                            onChanged();
                          }
                        : null,
                  ),
                  const SizedBox(height: 8),
                  TextField(
                    controller: edit.description,
                    enabled: edit.include,
                    maxLength: MenuLimits.itemDescription,
                    minLines: 1,
                    maxLines: 4,
                    decoration: InputDecoration(
                      labelText: l10n.menuFieldDescriptionOptional,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The photo a page came from (zoomable). PDF pages have no preview.
class _PageView extends ConsumerWidget {
  const _PageView({required this.menuImport, required this.page});

  final MenuImport menuImport;
  final int page;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final rid = ref.watch(currentRestaurantIdProvider);
    final file = menuImport.fileOfPage(page);
    if (rid == null || file == null) return const SizedBox.shrink();
    if (file.endsWith('.pdf')) {
      return Center(child: Text(l10n.importPhotoPdf));
    }
    return FutureBuilder<String>(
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
}

class _DoneStep extends ConsumerStatefulWidget {
  const _DoneStep({required this.itemIds, required this.onClose});

  final List<String> itemIds;
  final VoidCallback onClose;

  @override
  ConsumerState<_DoneStep> createState() => _DoneStepState();
}

class _DoneStepState extends ConsumerState<_DoneStep> {
  bool _busy = false;

  Future<void> _describe() async {
    final l10n = AppLocalizations.of(context);
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final access = ref.read(aiDescriptionsAccessProvider);
    final options = await showAiOptionsDialog(
      context,
      bulk: true,
      askScope: false,
      dailyLimit: access.dailyLimit,
    );
    if (options == null || !mounted) return;
    setState(() => _busy = true);
    BulkDescriptionResult? result;
    await runMenuAction(context, () async {
      result = await ref
          .read(aiRepositoryProvider)
          .generateForMenu(
            rid,
            onlyMissing: true,
            tone: options.tone,
            languages: options.languages,
            itemIds: widget.itemIds,
          );
    });
    if (!mounted) return;
    setState(() => _busy = false);
    final r = result;
    if (r == null) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(switch (r) {
          BulkNothing() => l10n.aiBulkNothing,
          BulkDone(:final succeeded) => l10n.aiBulkDone(succeeded),
          BulkQueued(:final count) => l10n.aiBulkQueued(count),
        }),
      ),
    );
    context.go(r is BulkDone ? Routes.menuAiReview : Routes.menu);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final canDescribe =
        ref.watch(aiDescriptionsAccessProvider).enabled &&
        widget.itemIds.isNotEmpty;
    return Center(
      child: Padding(
        padding: const EdgeInsetsDirectional.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.task_alt, size: 48),
            const SizedBox(height: 16),
            Text(
              l10n.importDoneTitle(widget.itemIds.length),
              style: Theme.of(context).textTheme.titleLarge,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(l10n.importDoneMessage, textAlign: TextAlign.center),
            const SizedBox(height: 24),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              alignment: WrapAlignment.center,
              children: [
                if (canDescribe)
                  FilledButton.icon(
                    key: ImportKeys.describe,
                    onPressed: _busy ? null : _describe,
                    icon: const Icon(Icons.auto_awesome_outlined),
                    label: Text(l10n.importWriteDescriptions),
                  ),
                OutlinedButton(
                  onPressed: () => context.go(Routes.menu),
                  child: Text(l10n.importGoToMenu),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
