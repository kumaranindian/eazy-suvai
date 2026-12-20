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
import '../data/illustration_repository.dart';
import '../data/menu_import_repository.dart';
import 'ai_options_dialog.dart';
import 'illustrations_page.dart';
import 'menu_import_page.dart';

/// Every AI description waiting for review (M14). Approve or discard each,
/// or approve them all; "Open dish" edits the text in the item editor first.
class AiReviewPage extends ConsumerWidget {
  const AiReviewPage({super.key});

  Future<void> _approveAll(
    BuildContext context,
    WidgetRef ref,
    List<AiDescriptionDraft> drafts,
  ) async {
    final l10n = AppLocalizations.of(context);
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final ok = await showConfirmDialog(
      context,
      title: l10n.aiApproveAllTitle(drafts.length),
      message: l10n.aiApproveAllMessage,
      confirmLabel: l10n.aiApproveAll,
    );
    if (!ok || !context.mounted) return;
    final repo = ref.read(aiRepositoryProvider);
    var approved = 0;
    await runMenuAction(context, () async {
      // One at a time: each approval is its own transaction on the server.
      for (final d in drafts) {
        await repo.approve(rid, d.itemId);
        approved++;
      }
    });
    if (approved > 0 && context.mounted) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(SnackBar(content: Text(l10n.aiApprovedCount(approved))));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final drafts = ref.watch(pendingDraftsProvider);
    final menu = ref.watch(menuDataProvider).value;
    final list = drafts.value ?? const <AiDescriptionDraft>[];
    // Menu order, so the review reads like the menu.
    final order = {
      for (final (i, item) in (menu?.items ?? const <MenuItem>[]).indexed)
        item.id: i,
    };
    final sorted = [...list]
      ..sort(
        (a, b) =>
            (order[a.itemId] ?? 1 << 30).compareTo(order[b.itemId] ?? 1 << 30),
      );
    return Scaffold(
      appBar: AppBar(
        leading: BackButton(
          onPressed: () =>
              context.canPop() ? context.pop() : context.go(Routes.menu),
        ),
        title: Text(l10n.aiReviewTitle),
        actions: [
          if (sorted.isNotEmpty)
            TextButton(
              key: AiKeys.approveAll,
              onPressed: () => _approveAll(context, ref, sorted),
              child: Text(l10n.aiApproveAll),
            ),
        ],
      ),
      body: drafts.when(
        skipLoadingOnReload: true,
        loading: () => const LoadingState(),
        error: (e, _) => ErrorState(
          message: CoreLocalizations.of(context).messageForError(e),
        ),
        data: (_) => sorted.isEmpty
            ? EmptyState(
                icon: Icons.task_alt,
                title: l10n.aiReviewEmptyTitle,
                message: l10n.aiReviewEmptyMessage,
              )
            : ListView.separated(
                padding: const EdgeInsetsDirectional.all(16),
                itemCount: sorted.length,
                separatorBuilder: (_, _) => const SizedBox(height: 12),
                itemBuilder: (context, i) => _DraftCard(
                  draft: sorted[i],
                  item: menu?.item(sorted[i].itemId),
                ),
              ),
      ),
    );
  }
}

class _DraftCard extends ConsumerStatefulWidget {
  const _DraftCard({required this.draft, required this.item});

  final AiDescriptionDraft draft;
  final MenuItem? item;

  @override
  ConsumerState<_DraftCard> createState() => _DraftCardState();
}

class _DraftCardState extends ConsumerState<_DraftCard> {
  bool _busy = false;

  Future<void> _run(
    Future<void> Function(AiRepository repo, String rid) action,
    String success,
  ) async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    setState(() => _busy = true);
    await runMenuAction(
      context,
      () => action(ref.read(aiRepositoryProvider), rid),
      success: success,
    );
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final d = widget.draft;
    final item = widget.item;
    return Card.outlined(
      key: AiKeys.reviewCard(d.itemId),
      margin: EdgeInsetsDirectional.zero,
      child: Padding(
        padding: const EdgeInsetsDirectional.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              item?.name ?? l10n.aiDishGone,
              style: theme.textTheme.titleMedium,
            ),
            for (final l in d.languages) ...[
              const SizedBox(height: 8),
              Text(languageLabel(l10n, l), style: theme.textTheme.labelMedium),
              Text(
                d.text[l] ?? '',
                textDirection: l.direction,
                locale: l.locale,
                style: theme.textTheme.bodyMedium,
              ),
            ],
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  key: AiKeys.reviewApprove(d.itemId),
                  onPressed: _busy || item == null
                      ? null
                      : () => _run(
                          (repo, rid) => repo.approve(rid, d.itemId),
                          l10n.aiApproved,
                        ),
                  icon: const Icon(Icons.check),
                  label: Text(l10n.aiApprove),
                ),
                if (item != null)
                  OutlinedButton(
                    onPressed: _busy
                        ? null
                        : () => context.push(Routes.menuItem(item.id)),
                    child: Text(l10n.aiEditDish),
                  ),
                TextButton(
                  key: AiKeys.reviewDiscard(d.itemId),
                  onPressed: _busy
                      ? null
                      : () => _run(
                          (repo, rid) => repo.discard(rid, d.itemId),
                          l10n.aiDiscarded,
                        ),
                  child: Text(l10n.aiDiscard),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// The menu page's AI strip (M14): bulk-run progress, drafts waiting, a
/// menu import being read or ready, and the "Write descriptions with AI"
/// and "Import menu from photos" actions. Empty when the plan has neither
/// feature and nothing is waiting.
class AiMenuStrip extends ConsumerWidget {
  const AiMenuStrip({super.key});

  Future<void> _bulk(BuildContext context, WidgetRef ref) async {
    final l10n = AppLocalizations.of(context);
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final access = ref.read(aiDescriptionsAccessProvider);
    final options = await showAiOptionsDialog(
      context,
      bulk: true,
      dailyLimit: access.dailyLimit,
    );
    if (options == null || !context.mounted) return;
    BulkDescriptionResult? result;
    await runMenuAction(context, () async {
      result = await ref
          .read(aiRepositoryProvider)
          .generateForMenu(
            rid,
            onlyMissing: options.onlyMissing,
            tone: options.tone,
            languages: options.languages,
          );
    });
    if (!context.mounted || result == null) return;
    final message = switch (result!) {
      BulkNothing() => l10n.aiBulkNothing,
      BulkDone(:final succeeded, :final failed, :final skipped) => [
        if (succeeded > 0) l10n.aiBulkDone(succeeded),
        if (failed > 0) l10n.aiBulkSomeFailed(failed),
        if (skipped > 0) l10n.aiBulkQuotaLeft(skipped),
      ].join(' '),
      BulkQueued(:final count, :final skipped) => [
        l10n.aiBulkQueued(count),
        if (skipped > 0) l10n.aiBulkQuotaLeft(skipped),
      ].join(' '),
    };
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(
        SnackBar(
          content: Text(message),
          action: result is BulkDone && (result! as BulkDone).succeeded > 0
              ? SnackBarAction(
                  label: l10n.aiReview,
                  onPressed: () => GoRouter.of(context).go(Routes.menuAiReview),
                )
              : null,
        ),
      );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final access = ref.watch(aiDescriptionsAccessProvider);
    final pending = ref.watch(pendingDraftsProvider).value?.length ?? 0;
    final batch = ref.watch(latestBatchProvider).value;
    final running = batch != null && batch.status.isOpen;
    final failed = batch != null && batch.status == AiBatchStatus.failed;
    final importAccess = ref.watch(menuImportAccessProvider);
    final latestImport = ref.watch(latestMenuImportProvider).value;
    final importOpen =
        latestImport != null &&
        (latestImport.status.isWorking ||
            latestImport.status == MenuImportStatus.readyForReview);
    // M15: dish illustrations.
    final imageAccess = ref.watch(illustrationAccessProvider);
    final illustrations =
        ref.watch(illustrationsProvider).value?.values ??
        const <DishIllustration>[];
    final toReview = illustrations.where((i) => i.canReview).length;
    final drawing = illustrations.where((i) => i.status.isBusy).length;
    if (!access.enabled &&
        pending == 0 &&
        !importAccess.enabled &&
        !importOpen &&
        !imageAccess.enabled &&
        toReview == 0 &&
        drawing == 0) {
      return const SizedBox.shrink();
    }

    return Padding(
      key: AiKeys.banner,
      padding: const EdgeInsetsDirectional.fromSTEB(16, 0, 16, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (running) ...[
            Text(
              l10n.aiBatchRunning(batch.done, batch.total),
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: 4),
            LinearProgressIndicator(
              value: batch.total == 0 ? null : batch.done / batch.total,
            ),
            const SizedBox(height: 8),
          ] else if (failed) ...[
            Text(
              l10n.aiBatchFailed,
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.error,
              ),
            ),
            const SizedBox(height: 8),
          ],
          if (importOpen) ...[
            Card.filled(
              margin: EdgeInsetsDirectional.zero,
              child: ListTile(
                key: ImportKeys.banner,
                leading: latestImport.status.isWorking
                    ? const SizedBox.square(
                        dimension: 24,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.document_scanner_outlined),
                title: Text(
                  latestImport.status.isWorking
                      ? l10n.importBannerReading
                      : l10n.importBannerReady,
                ),
                onTap: () => context.push(Routes.menuImportOf(latestImport.id)),
              ),
            ),
            const SizedBox(height: 8),
          ],
          if (pending > 0)
            Card.filled(
              margin: EdgeInsetsDirectional.zero,
              child: ListTile(
                key: AiKeys.review,
                leading: const Icon(Icons.rate_review_outlined),
                title: Text(l10n.aiPendingBanner(pending)),
                trailing: Text(
                  l10n.aiReview,
                  style: TextStyle(color: theme.colorScheme.primary),
                ),
                onTap: () => context.go(Routes.menuAiReview),
              ),
            ),
          if (access.enabled && !running) ...[
            if (pending > 0) const SizedBox(height: 8),
            OutlinedButton.icon(
              key: AiKeys.bulk,
              onPressed: () => _bulk(context, ref),
              icon: const Icon(Icons.auto_awesome_outlined),
              label: Text(l10n.aiBulkTitle),
            ),
          ],
          if (importAccess.enabled && !importOpen) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: ImportKeys.button,
              onPressed: () => context.push(Routes.menuImport),
              icon: const Icon(Icons.document_scanner_outlined),
              label: Text(l10n.importButton),
            ),
          ],
          if (drawing > 0 || toReview > 0) ...[
            const SizedBox(height: 8),
            Card.filled(
              margin: EdgeInsetsDirectional.zero,
              child: ListTile(
                key: IllustrationKeys.banner,
                leading: drawing > 0
                    ? const SizedBox.square(
                        dimension: 24,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.palette_outlined),
                title: Text(
                  drawing > 0
                      ? l10n.illustrationsBannerDrawing(drawing)
                      : l10n.illustrationsBannerReady(toReview),
                ),
                trailing: toReview > 0
                    ? Text(
                        l10n.aiReview,
                        style: TextStyle(color: theme.colorScheme.primary),
                      )
                    : null,
                onTap: () => context.go(Routes.menuIllustrations),
              ),
            ),
          ] else if (imageAccess.enabled) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: IllustrationKeys.open,
              onPressed: () => context.go(Routes.menuIllustrations),
              icon: const Icon(Icons.palette_outlined),
              label: Text(l10n.illustrationsButton),
            ),
          ],
        ],
      ),
    );
  }
}
