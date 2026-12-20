import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../l10n/generated/app_localizations.dart';
import '../../../router/app_router.dart';
import '../../menu/application/menu_state.dart';
import '../../menu/presentation/menu_actions.dart';
import '../../restaurant/data/restaurant_repository.dart';
import '../data/illustration_repository.dart';

/// Keys used by tests.
abstract final class IllustrationKeys {
  static const banner = ValueKey('illustrations.banner');
  static const open = ValueKey('illustrations.open');
  static const drawMissing = ValueKey('illustrations.drawMissing');
  static const progress = ValueKey('illustrations.progress');

  static ValueKey<String> card(String id) => ValueKey('illustration.$id');
  static ValueKey<String> approve(String id) =>
      ValueKey('illustration.$id.approve');
  static ValueKey<String> redraw(String id) =>
      ValueKey('illustration.$id.redraw');
  static ValueKey<String> discard(String id) =>
      ValueKey('illustration.$id.discard');
}

/// Asks the owner to confirm drawing [itemIds] and queues them (M15).
/// Returns how many were queued, or null when cancelled or refused.
Future<int?> drawIllustrations(
  BuildContext context,
  WidgetRef ref,
  List<String> itemIds, {
  bool confirm = true,
}) async {
  final l10n = AppLocalizations.of(context);
  final rid = ref.read(currentRestaurantIdProvider);
  if (rid == null || itemIds.isEmpty) return null;
  final access = ref.read(illustrationAccessProvider);
  if (confirm) {
    final ok = await showConfirmDialog(
      context,
      title: l10n.illustrationsDrawTitle(itemIds.length),
      message: l10n.illustrationsDrawMessage(itemIds.length, access.dailyLimit),
      confirmLabel: l10n.illustrationsDrawConfirm,
    );
    if (!ok || !context.mounted) return null;
  }
  int? queued;
  await runMenuAction(context, () async {
    queued = await ref
        .read(illustrationRepositoryProvider)
        .generate(rid, itemIds);
  });
  return queued;
}

/// Dish illustrations drawn by AI, waiting for the owner (M15). Approve one
/// to make it the dish's photo (it goes live with the next publish), draw
/// it again, or discard it. "Draw for dishes without a photo" queues the
/// rest of the menu.
class IllustrationsPage extends ConsumerWidget {
  const IllustrationsPage({super.key});

  Future<void> _drawMissing(
    BuildContext context,
    WidgetRef ref,
    List<String> ids,
  ) async {
    final l10n = AppLocalizations.of(context);
    final queued = await drawIllustrations(context, ref, ids);
    if (queued == null || !context.mounted) return;
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(SnackBar(content: Text(l10n.illustrationsQueued(queued))));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final access = ref.watch(illustrationAccessProvider);
    final menu = ref.watch(menuDataProvider).value;
    final docs = ref.watch(illustrationsProvider);
    final byItem = docs.value ?? const <String, DishIllustration>{};
    final job = ref.watch(latestImageJobProvider).value;
    final items = menu?.items ?? const <MenuItem>[];

    // In menu order; approved and discarded ones are done.
    final open = [
      for (final item in items)
        if (byItem[item.id] case final d?
            when d.status != AiImageStatus.approved &&
                d.status != AiImageStatus.discarded)
          (item, d),
    ];
    final missing = [
      for (final item in items)
        if (item.image == null && !(byItem[item.id]?.status.isBusy ?? false))
          item.id,
    ];

    final columns = switch (Breakpoint.of(context)) {
      Breakpoint.compact => 1,
      Breakpoint.medium => 2,
      Breakpoint.expanded => 3,
    };

    return Scaffold(
      appBar: AppBar(
        leading: BackButton(
          onPressed: () =>
              context.canPop() ? context.pop() : context.go(Routes.menu),
        ),
        title: Text(l10n.illustrationsTitle),
      ),
      body: docs.when(
        skipLoadingOnReload: true,
        loading: () => const LoadingState(),
        error: (e, _) => ErrorState(
          message: CoreLocalizations.of(context).messageForError(e),
        ),
        data: (_) => ListView(
          padding: const EdgeInsetsDirectional.all(16),
          children: [
            Text(l10n.illustrationsIntro, style: theme.textTheme.bodyMedium),
            const SizedBox(height: 12),
            if (job != null && job.isRunning) ...[
              Text(
                l10n.illustrationsProgress(job.finished, job.total),
                style: theme.textTheme.bodySmall,
              ),
              const SizedBox(height: 4),
              LinearProgressIndicator(
                key: IllustrationKeys.progress,
                value: job.total == 0 ? null : job.finished / job.total,
              ),
              const SizedBox(height: 12),
            ],
            if (access.enabled && missing.isNotEmpty)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: OutlinedButton.icon(
                  key: IllustrationKeys.drawMissing,
                  onPressed: () => _drawMissing(context, ref, missing),
                  icon: const Icon(Icons.palette_outlined),
                  label: Text(l10n.illustrationsDrawMissing(missing.length)),
                ),
              ),
            const SizedBox(height: 16),
            if (open.isEmpty)
              EmptyState(
                icon: Icons.task_alt,
                title: l10n.illustrationsEmptyTitle,
                message: l10n.illustrationsEmptyMessage,
              )
            else
              // Cards size to their content, so enlarged text never overflows.
              LayoutBuilder(
                builder: (context, constraints) {
                  final cardWidth =
                      (constraints.maxWidth - 12 * (columns - 1)) / columns;
                  return Wrap(
                    spacing: 12,
                    runSpacing: 12,
                    children: [
                      for (final (item, d) in open)
                        SizedBox(
                          width: cardWidth,
                          child: _IllustrationCard(
                            item: item,
                            illustration: d,
                            canDraw: access.enabled,
                          ),
                        ),
                    ],
                  );
                },
              ),
          ],
        ),
      ),
    );
  }
}

class _IllustrationCard extends ConsumerStatefulWidget {
  const _IllustrationCard({
    required this.item,
    required this.illustration,
    required this.canDraw,
  });

  final MenuItem item;
  final DishIllustration illustration;
  final bool canDraw;

  @override
  ConsumerState<_IllustrationCard> createState() => _IllustrationCardState();
}

class _IllustrationCardState extends ConsumerState<_IllustrationCard> {
  bool _busy = false;

  Future<void> _review(bool approve) async {
    final l10n = AppLocalizations.of(context);
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final repo = ref.read(illustrationRepositoryProvider);
    setState(() => _busy = true);
    await runMenuAction(
      context,
      () => approve
          ? repo.approve(rid, widget.item.id)
          : repo.discard(rid, widget.item.id),
      success: approve
          ? l10n.illustrationApproved(widget.item.name)
          : l10n.illustrationDiscarded,
    );
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _redraw() async {
    setState(() => _busy = true);
    await drawIllustrations(context, ref, [widget.item.id], confirm: false);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final d = widget.illustration;
    final id = widget.item.id;
    final failed = d.status == AiImageStatus.failed;
    return Card.outlined(
      key: IllustrationKeys.card(id),
      margin: EdgeInsetsDirectional.zero,
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          AspectRatio(
            aspectRatio: 1,
            child: d.status.isBusy
                ? Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const CircularProgressIndicator(),
                        const SizedBox(height: 12),
                        Text(l10n.illustrationDrawing),
                      ],
                    ),
                  )
                : d.path == null
                ? Center(
                    child: Icon(
                      Icons.broken_image_outlined,
                      size: 48,
                      color: theme.colorScheme.error,
                    ),
                  )
                : _DraftImage(path: d.path!, dishName: widget.item.name),
          ),
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(12, 8, 12, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  widget.item.name,
                  style: theme.textTheme.titleSmall,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                Text(
                  failed
                      ? l10n.illustrationFailed
                      : (widget.item.image != null
                            ? l10n.illustrationReplacesPhoto
                            : l10n.illustrationAiNote),
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: failed ? theme.colorScheme.error : null,
                  ),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          const SizedBox(height: 4),
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(4, 0, 4, 4),
            child: OverflowBar(
              alignment: MainAxisAlignment.end,
              spacing: 4,
              children: [
                if (d.canReview)
                  TextButton(
                    key: IllustrationKeys.discard(id),
                    onPressed: _busy ? null : () => _review(false),
                    child: Text(l10n.illustrationDiscard),
                  ),
                if (widget.canDraw && !d.status.isBusy)
                  TextButton(
                    key: IllustrationKeys.redraw(id),
                    onPressed: _busy ? null : _redraw,
                    child: Text(l10n.illustrationRedraw),
                  ),
                if (d.canReview)
                  FilledButton(
                    key: IllustrationKeys.approve(id),
                    onPressed: _busy ? null : () => _review(true),
                    child: Text(l10n.illustrationApprove),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// The draft PNG from Storage.
class _DraftImage extends ConsumerWidget {
  const _DraftImage({required this.path, required this.dishName});

  final String path;
  final String dishName;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    return FutureBuilder<String>(
      key: ValueKey(path),
      future: ref.read(illustrationRepositoryProvider).draftUrl(path),
      builder: (context, snap) {
        if (snap.hasError) {
          return const Center(child: Icon(Icons.broken_image_outlined));
        }
        if (!snap.hasData) return const LoadingState();
        return Image.network(
          snap.data!,
          fit: BoxFit.cover,
          semanticLabel: l10n.illustrationOf(dishName),
          errorBuilder: (_, _, _) =>
              const Center(child: Icon(Icons.broken_image_outlined)),
        );
      },
    );
  }
}
