import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../l10n/generated/app_localizations.dart';
import '../../menu/presentation/menu_actions.dart';
import '../../restaurant/data/restaurant_repository.dart';
import '../data/ai_repository.dart';
import 'ai_options_dialog.dart';

/// The AI description card in the item editor (M14, Feature 1).
///
/// Writes a draft with Claude (through `generateDishDescriptions`), shows it
/// for review with one editable field per language (Arabic right to left),
/// and approves or discards it. Approving changes the dish's English
/// description and saves the Tamil and Arabic; customers see them after the
/// next publish. Hidden when the plan has no AI descriptions and there is
/// nothing to review or show.
class AiDescriptionPanel extends ConsumerStatefulWidget {
  const AiDescriptionPanel({
    super.key,
    required this.item,
    required this.formDirty,
    required this.onApproved,
  });

  final MenuItem item;

  /// The item form has unsaved edits: approving would overwrite them.
  final bool formDirty;

  /// After approving: the new English description, or null when the draft
  /// had no English.
  final ValueChanged<String?> onApproved;

  @override
  ConsumerState<AiDescriptionPanel> createState() => _AiDescriptionPanelState();
}

class _AiDescriptionPanelState extends ConsumerState<AiDescriptionPanel> {
  final Map<MenuLanguage, TextEditingController> _fields = {
    for (final l in MenuLanguage.values) l: TextEditingController(),
  };
  String? _loadedKey;
  bool _writing = false;
  bool _reviewing = false;
  AiOptions? _lastOptions;

  @override
  void dispose() {
    for (final c in _fields.values) {
      c.dispose();
    }
    super.dispose();
  }

  /// Puts a new draft's text into the fields (once per draft).
  void _load(AiDescriptionDraft draft) {
    final key = '${draft.generatedAt?.millisecondsSinceEpoch}:${draft.status}';
    if (key == _loadedKey) return;
    _loadedKey = key;
    for (final l in MenuLanguage.values) {
      _fields[l]!.text = draft.text[l] ?? '';
    }
  }

  Future<void> _write() async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final access = ref.read(aiDescriptionsAccessProvider);
    final options = await showAiOptionsDialog(
      context,
      bulk: false,
      dailyLimit: access.dailyLimit,
      initial: _lastOptions,
    );
    if (options == null || !mounted) return;
    _lastOptions = options;
    setState(() => _writing = true);
    await runMenuAction(
      context,
      () => ref
          .read(aiRepositoryProvider)
          .generate(
            rid,
            widget.item.id,
            tone: options.tone,
            languages: options.languages,
            facts: options.facts,
          ),
    );
    if (mounted) setState(() => _writing = false);
  }

  Future<void> _approve(AiDescriptionDraft draft) async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final l10n = AppLocalizations.of(context);
    final edits = <MenuLanguage, String>{
      for (final l in draft.languages)
        if (_fields[l]!.text.trim() != (draft.text[l] ?? '').trim())
          l: _fields[l]!.text.trim(),
    };
    final english = draft.languages.contains(MenuLanguage.en)
        ? (edits[MenuLanguage.en] ?? draft.text[MenuLanguage.en] ?? '').trim()
        : null;
    setState(() => _reviewing = true);
    final ok = await runMenuAction(
      context,
      () => ref
          .read(aiRepositoryProvider)
          .approve(rid, draft.itemId, text: edits),
      success: l10n.aiApproved,
    );
    if (!mounted) return;
    setState(() => _reviewing = false);
    if (ok) widget.onApproved(english);
  }

  Future<void> _discard(AiDescriptionDraft draft) async {
    final rid = ref.read(currentRestaurantIdProvider);
    if (rid == null) return;
    final l10n = AppLocalizations.of(context);
    setState(() => _reviewing = true);
    await runMenuAction(
      context,
      () => ref.read(aiRepositoryProvider).discard(rid, draft.itemId),
      success: l10n.aiDiscarded,
    );
    if (mounted) setState(() => _reviewing = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final access = ref.watch(aiDescriptionsAccessProvider);
    final draft = ref.watch(itemDraftProvider(widget.item.id)).value;
    final translation = ref
        .watch(itemTranslationProvider(widget.item.id))
        .value;
    final pending = draft != null && draft.isPending ? draft : null;
    if (!access.enabled && pending == null && translation == null) {
      return const SizedBox.shrink();
    }
    if (pending != null) _load(pending);
    final busy = _writing || _reviewing;

    final children = <Widget>[
      Row(
        children: [
          Icon(Icons.auto_awesome_outlined, color: theme.colorScheme.primary),
          const SizedBox(width: 8),
          Expanded(
            child: Semantics(
              header: true,
              child: Text(l10n.aiPanelTitle, style: theme.textTheme.titleSmall),
            ),
          ),
        ],
      ),
      const SizedBox(height: 8),
    ];

    if (_writing) {
      children.addAll([
        const LinearProgressIndicator(),
        const SizedBox(height: 8),
        Text(l10n.aiWriting),
      ]);
    } else if (pending != null) {
      children.add(Text(l10n.aiDraftReady, style: theme.textTheme.bodySmall));
      for (final l in pending.languages) {
        children.addAll([
          const SizedBox(height: 12),
          Localizations.override(
            context: context,
            locale: l.locale,
            child: TextField(
              key: AiKeys.field(l),
              controller: _fields[l],
              textDirection: l.direction,
              minLines: 2,
              maxLines: 6,
              maxLength: MenuLimits.itemDescription,
              enabled: !busy,
              decoration: InputDecoration(
                labelText: l10n.aiFieldLabel(languageLabel(l10n, l)),
              ),
            ),
          ),
        ]);
      }
      children.addAll([
        if (widget.formDirty)
          Padding(
            padding: const EdgeInsetsDirectional.only(top: 4),
            child: Text(l10n.aiSaveFirst, style: theme.textTheme.bodySmall),
          ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            FilledButton.icon(
              key: AiKeys.approve,
              onPressed: busy || widget.formDirty
                  ? null
                  : () => _approve(pending),
              icon: const Icon(Icons.check),
              label: Text(l10n.aiApprove),
            ),
            if (access.enabled)
              OutlinedButton.icon(
                key: AiKeys.regenerate,
                onPressed: busy ? null : _write,
                icon: const Icon(Icons.refresh),
                label: Text(l10n.aiRegenerate),
              ),
            TextButton(
              key: AiKeys.discard,
              onPressed: busy ? null : () => _discard(pending),
              child: Text(l10n.aiDiscard),
            ),
          ],
        ),
      ]);
    } else {
      children.addAll([
        Text(l10n.aiPanelIntro, style: theme.textTheme.bodySmall),
        if (access.enabled) ...[
          const SizedBox(height: 8),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: OutlinedButton.icon(
              key: AiKeys.write,
              onPressed: busy ? null : _write,
              icon: const Icon(Icons.auto_awesome_outlined),
              label: Text(l10n.aiWriteButton),
            ),
          ),
        ],
      ]);
    }

    if (translation != null && translation.description.isNotEmpty) {
      final current = translation.isCurrentFor(widget.item.description);
      children.addAll([
        const SizedBox(height: 12),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              current ? Icons.translate : Icons.warning_amber_outlined,
              size: 18,
              color: current ? null : theme.colorScheme.error,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                current
                    ? l10n.aiTranslationsLive(
                        translation.description.keys
                            .map((l) => languageLabel(l10n, l))
                            .join(', '),
                      )
                    : l10n.aiTranslationsStale,
                style: theme.textTheme.bodySmall,
              ),
            ),
          ],
        ),
      ]);
    }

    return Card.outlined(
      key: AiKeys.panel,
      margin: EdgeInsetsDirectional.zero,
      child: Padding(
        padding: const EdgeInsetsDirectional.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: children,
        ),
      ),
    );
  }
}
