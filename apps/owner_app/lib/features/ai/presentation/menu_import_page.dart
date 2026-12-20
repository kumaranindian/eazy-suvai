import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../l10n/generated/app_localizations.dart';
import '../../../router/app_router.dart';
import '../../menu/application/menu_state.dart';
import '../../menu/presentation/menu_actions.dart';
import '../../menu/presentation/tag_dialog.dart' show maxTagName;
import '../../restaurant/data/restaurant_repository.dart';
import '../data/ai_repository.dart';
import '../data/illustration_repository.dart';
import '../data/menu_import_repository.dart';
import 'ai_options_dialog.dart';
import 'illustrations_page.dart';

part 'menu_import_review.dart';

/// Keys used by tests.
abstract final class ImportKeys {
  static const pick = ValueKey('import.pick');
  static const read = ValueKey('import.read');
  static const commit = ValueKey('import.commit');
  static const discard = ValueKey('import.discard');
  static const discardConfirm = ValueKey('import.discard.confirm');
  static const describe = ValueKey('import.describe');
  static const photo = ValueKey('import.photo');
  static const previewHide = ValueKey('import.preview.hide');
  static const button = ValueKey('import.button');
  static const banner = ValueKey('import.banner');
  static const steps = ValueKey('import.steps');
  static const progress = ValueKey('import.progress');
  static const attention = ValueKey('import.attention');
  static const bulkDiet = ValueKey('import.bulkDiet');
  static const newTagField = ValueKey('import.newTag.field');
  static const newTagSave = ValueKey('import.newTag.save');

  static ValueKey<String> include(String key) =>
      ValueKey('import.$key.include');
  static ValueKey<String> name(String key) => ValueKey('import.$key.name');
  static ValueKey<String> price(String key) => ValueKey('import.$key.price');
  static ValueKey<String> dietary(String key) =>
      ValueKey('import.$key.dietary');
  static ValueKey<String> page(String key) => ValueKey('import.$key.page');
  static ValueKey<String> row(String key) => ValueKey('import.$key.row');
  static ValueKey<String> more(String key) => ValueKey('import.$key.more');
  static ValueKey<String> looksRight(String key) =>
      ValueKey('import.$key.looksRight');
  static ValueKey<String> description(String key) =>
      ValueKey('import.$key.description');
  static ValueKey<String> filter(String name) =>
      ValueKey('import.filter.$name');
  static ValueKey<String> show(String issue) => ValueKey('import.show.$issue');
  static ValueKey<String> sectionTarget(String key) =>
      ValueKey('import.section.$key.target');
  static ValueKey<String> sectionName(String key) =>
      ValueKey('import.section.$key.name');

  // M15: tags, moving dishes and the confirmation.
  static ValueKey<String> addTag(String key) => ValueKey('import.$key.addTag');
  static ValueKey<String> tag(String key, String tagKey) =>
      ValueKey('import.$key.tag.$tagKey');

  /// The dish's section (a dropdown in the table).
  static ValueKey<String> move(String key) => ValueKey('import.$key.move');
  static const confirm = ValueKey('import.confirm');
  static const confirmSave = ValueKey('import.confirm.save');
  static const confirmIllustrations = ValueKey('import.confirm.illustrations');
  static const reviewIllustrations = ValueKey('import.reviewIllustrations');
}

/// The steps of an import, shown at the top of the page.
enum ImportStep { upload, read, review, confirm, done }

/// Menu import (M14, Feature 3; reworked 2026-11-30): pick photos or a PDF,
/// watch AI read them step by step, review and map every dish in a table,
/// confirm, then add them to the draft menu. Every step stays on this page,
/// inside the app's navigation. [importId] reopens an import started before.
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
  bool _confirming = false;

  /// Illustrations queued for the new dishes (M15).
  int _illustrationsQueued = 0;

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

  /// Called after the owner confirmed in the review's save bar.
  Future<void> _discard(MenuImport imp) async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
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
    final ImportStep step;
    final Widget body;
    if (_createdItemIds != null) {
      step = ImportStep.done;
      body = _DoneStep(
        itemIds: _createdItemIds!,
        illustrationsQueued: _illustrationsQueued,
        onClose: _close,
      );
    } else if (_sending ||
        imp == null ||
        imp.status == MenuImportStatus.uploading) {
      step = ImportStep.upload;
      body = _pickStep(l10n);
    } else {
      switch (imp.status) {
        case MenuImportStatus.queued || MenuImportStatus.processing:
          step = ImportStep.read;
          body = _ReadingStep(menuImport: imp);
        case MenuImportStatus.failed:
          step = ImportStep.read;
          body = _FailedStep(
            error: imp.error,
            onTryAgain: () => _startOver(imp),
          );
        case MenuImportStatus.readyForReview:
          step = _confirming ? ImportStep.confirm : ImportStep.review;
          body = _ReviewStep(
            menuImport: imp,
            onDiscard: () => _discard(imp),
            onConfirmingChanged: (v) => setState(() => _confirming = v),
            onCommitted: (ids, illustrations) => setState(() {
              _createdItemIds = ids;
              _illustrationsQueued = illustrations;
            }),
          );
        default:
          step = ImportStep.done;
          body = _DoneStep(
            itemIds: const [],
            illustrationsQueued: 0,
            onClose: _close,
          );
      }
    }
    return Scaffold(
      appBar: AppBar(
        leading: BackButton(onPressed: _close),
        title: Text(l10n.importTitle),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _StepHeader(
            current: step,
            failed: imp?.status == MenuImportStatus.failed,
          ),
          const Divider(height: 1),
          Expanded(child: body),
        ],
      ),
    );
  }

  Widget _pickStep(AppLocalizations l10n) {
    final theme = Theme.of(context);
    final starting = _sending && _uploaded == _files.length;
    return Align(
      alignment: AlignmentDirectional.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 720),
        child: ListView(
          padding: const EdgeInsetsDirectional.all(16),
          children: [
            Text(l10n.importIntro, style: theme.textTheme.bodyMedium),
            const SizedBox(height: 16),
            for (final (i, f) in _files.indexed)
              _FileRow(
                file: f,
                status: !_sending
                    ? null
                    : i < _uploaded
                    ? _FileStatus.uploaded
                    : i == _uploaded
                    ? _FileStatus.uploading
                    : _FileStatus.waiting,
                onRemove: _sending
                    ? null
                    : () => setState(() => _files.removeAt(i)),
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
            const SizedBox(height: 8),
            if (_sending) ...[
              Text(
                starting
                    ? l10n.importStarting
                    : l10n.importUploading(_uploaded, _files.length),
                style: theme.textTheme.titleSmall,
              ),
              const SizedBox(height: 8),
              LinearProgressIndicator(
                key: ImportKeys.progress,
                value: starting || _files.isEmpty
                    ? null
                    : _uploaded / _files.length,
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
        ),
      ),
    );
  }
}

/// The five steps, with the current one highlighted and the earlier ones
/// ticked. On phones only the current step's name is written out.
class _StepHeader extends StatelessWidget {
  const _StepHeader({required this.current, this.failed = false});

  final ImportStep current;
  final bool failed;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final names = [
      l10n.importStepUpload,
      l10n.importStepRead,
      l10n.importStepReview,
      l10n.importStepConfirm,
      l10n.importStepDone,
    ];
    return LayoutBuilder(
      builder: (context, constraints) {
        // Step names are written out only when they fit (width and text size).
        final perStep = MediaQuery.textScalerOf(context).scale(150);
        final compact = constraints.maxWidth < perStep * names.length;
        return _build(context, names, compact);
      },
    );
  }

  Widget _build(BuildContext context, List<String> names, bool compact) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final summary = l10n.importStepOf(
      current.index + 1,
      names.length,
      names[current.index],
    );
    Widget dot(int i) {
      final done = i < current.index || current == ImportStep.done;
      final active = i == current.index;
      final error = active && failed;
      final bg = error
          ? scheme.error
          : done || active
          ? scheme.primary
          : scheme.surfaceContainerHighest;
      final fg = error
          ? scheme.onError
          : done || active
          ? scheme.onPrimary
          : scheme.onSurfaceVariant;
      return CircleAvatar(
        radius: 14,
        backgroundColor: bg,
        child: done
            ? Icon(Icons.check, size: 16, color: fg)
            : error
            ? Icon(Icons.priority_high, size: 16, color: fg)
            : Text(
                '${i + 1}',
                style: theme.textTheme.labelMedium?.copyWith(color: fg),
              ),
      );
    }

    return Semantics(
      key: ImportKeys.steps,
      label: summary,
      container: true,
      child: ExcludeSemantics(
        child: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(16, 12, 16, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  for (var i = 0; i < names.length; i++) ...[
                    dot(i),
                    if (!compact) ...[
                      const SizedBox(width: 8),
                      Flexible(
                        flex: 2,
                        child: Text(
                          names[i],
                          overflow: TextOverflow.ellipsis,
                          style: theme.textTheme.labelLarge?.copyWith(
                            fontWeight: i == current.index
                                ? FontWeight.w700
                                : FontWeight.w400,
                            color: i <= current.index
                                ? scheme.onSurface
                                : scheme.onSurfaceVariant,
                          ),
                        ),
                      ),
                    ],
                    if (i < names.length - 1)
                      Expanded(
                        child: Container(
                          height: 2,
                          margin: const EdgeInsetsDirectional.symmetric(
                            horizontal: 8,
                          ),
                          color: i < current.index
                              ? scheme.primary
                              : scheme.outlineVariant,
                        ),
                      ),
                  ],
                ],
              ),
              if (compact) ...[
                const SizedBox(height: 8),
                Text(summary, style: theme.textTheme.labelLarge),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

enum _FileStatus { waiting, uploading, uploaded }

class _FileRow extends StatelessWidget {
  const _FileRow({required this.file, this.status, this.onRemove});

  final MenuImportFile file;
  final _FileStatus? status;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final size = '${(file.bytes.length / 1024).ceil()} KB';
    final Widget trailing = switch (status) {
      null => IconButton(
        tooltip: MaterialLocalizations.of(context).deleteButtonTooltip,
        icon: const Icon(Icons.close),
        onPressed: onRemove,
      ),
      _FileStatus.waiting => Icon(
        Icons.schedule,
        color: theme.colorScheme.onSurfaceVariant,
        semanticLabel: l10n.importFileWaiting,
      ),
      _FileStatus.uploading => const SizedBox.square(
        dimension: 24,
        child: CircularProgressIndicator(strokeWidth: 2.5),
      ),
      _FileStatus.uploaded => Icon(
        Icons.check_circle,
        color: theme.colorScheme.primary,
        semanticLabel: l10n.importFileUploaded,
      ),
    };
    return ListTile(
      contentPadding: EdgeInsetsDirectional.zero,
      leading: Icon(
        file.isPdf ? Icons.picture_as_pdf_outlined : Icons.image_outlined,
      ),
      title: Text(file.name, overflow: TextOverflow.ellipsis),
      subtitle: Text(switch (status) {
        null => size,
        _FileStatus.waiting => '$size · ${l10n.importFileWaiting}',
        _FileStatus.uploading => '$size · ${l10n.importFileUploading}',
        _FileStatus.uploaded => '$size · ${l10n.importFileUploaded}',
      }),
      trailing: trailing,
    );
  }
}

/// Live checklist while Functions read the pages (`progress` on the import).
class _ReadingStep extends StatelessWidget {
  const _ReadingStep({required this.menuImport});

  final MenuImport menuImport;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final p = menuImport.progress;
    final stage = menuImport.status == MenuImportStatus.queued
        ? ImportStage.waiting
        : p.stage;

    // 0: uploaded, 1: preparing, 2: reading, 3: organising, 4: review.
    final active = switch (stage) {
      ImportStage.waiting || ImportStage.preparing => 1,
      ImportStage.reading => 2,
      ImportStage.organizing => 3,
    };
    Widget line(int i, String text, {Widget? extra}) {
      final done = i < active;
      final now = i == active;
      return Padding(
        padding: const EdgeInsetsDirectional.only(bottom: 16),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox.square(
              dimension: 24,
              child: done
                  ? Icon(Icons.check_circle, color: theme.colorScheme.primary)
                  : now
                  ? const Padding(
                      padding: EdgeInsetsDirectional.all(2),
                      child: CircularProgressIndicator(strokeWidth: 2.5),
                    )
                  : Icon(
                      Icons.radio_button_unchecked,
                      color: theme.colorScheme.outline,
                    ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    text,
                    style: theme.textTheme.bodyLarge?.copyWith(
                      fontWeight: now ? FontWeight.w600 : null,
                      color: i > active
                          ? theme.colorScheme.onSurfaceVariant
                          : null,
                    ),
                  ),
                  if (extra != null) extra,
                ],
              ),
            ),
          ],
        ),
      );
    }

    final pages = p.pagesTotal > 0
        ? Padding(
            padding: const EdgeInsetsDirectional.only(top: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                LinearProgressIndicator(
                  key: ImportKeys.progress,
                  value: p.pagesDone / p.pagesTotal,
                ),
                const SizedBox(height: 4),
                Text(
                  l10n.importProgressPages(p.pagesDone, p.pagesTotal),
                  style: theme.textTheme.bodySmall,
                ),
              ],
            ),
          )
        : null;

    return Align(
      alignment: AlignmentDirectional.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: ListView(
          padding: const EdgeInsetsDirectional.all(24),
          children: [
            Text(l10n.importReading, style: theme.textTheme.titleLarge),
            const SizedBox(height: 8),
            Text(l10n.importReadingHelp, style: theme.textTheme.bodyMedium),
            const SizedBox(height: 24),
            line(0, l10n.importProgressUploaded(menuImport.fileNames.length)),
            line(
              1,
              stage == ImportStage.waiting
                  ? l10n.importProgressWaiting
                  : l10n.importProgressPreparing,
            ),
            line(
              2,
              l10n.importProgressReading,
              extra: stage == ImportStage.reading ? pages : null,
            ),
            line(3, l10n.importProgressOrganizing),
            line(4, l10n.importProgressReview),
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

class _DoneStep extends ConsumerStatefulWidget {
  const _DoneStep({
    required this.itemIds,
    required this.illustrationsQueued,
    required this.onClose,
  });

  final List<String> itemIds;
  final int illustrationsQueued;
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
          BulkDone(:final succeeded, :final skipped) => [
            l10n.aiBulkDone(succeeded),
            if (skipped > 0) l10n.aiBulkQuotaLeft(skipped),
          ].join(' '),
          BulkQueued(:final count, :final skipped) => [
            l10n.aiBulkQueued(count),
            if (skipped > 0) l10n.aiBulkQuotaLeft(skipped),
          ].join(' '),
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
      child: SingleChildScrollView(
        padding: const EdgeInsetsDirectional.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.task_alt,
              size: 48,
              color: Theme.of(context).colorScheme.primary,
            ),
            const SizedBox(height: 16),
            Text(
              l10n.importDoneTitle(widget.itemIds.length),
              style: Theme.of(context).textTheme.titleLarge,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(l10n.importDoneMessage, textAlign: TextAlign.center),
            if (widget.illustrationsQueued > 0) ...[
              const SizedBox(height: 8),
              Text(
                l10n.importIllustrationsQueued(widget.illustrationsQueued),
                textAlign: TextAlign.center,
              ),
            ],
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
                if (widget.illustrationsQueued > 0)
                  OutlinedButton.icon(
                    key: ImportKeys.reviewIllustrations,
                    onPressed: () => context.go(Routes.menuIllustrations),
                    icon: const Icon(Icons.palette_outlined),
                    label: Text(l10n.importReviewIllustrations),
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
