import 'package:core/core.dart';
import 'package:flutter/material.dart';

import '../../../l10n/generated/app_localizations.dart';

/// Keys used by tests.
abstract final class AiKeys {
  static const panel = ValueKey('ai.panel');
  static const write = ValueKey('ai.write');
  static const approve = ValueKey('ai.approve');
  static const regenerate = ValueKey('ai.regenerate');
  static const discard = ValueKey('ai.discard');
  static const start = ValueKey('ai.options.start');
  static const ingredients = ValueKey('ai.options.ingredients');
  static const cuisine = ValueKey('ai.options.cuisine');
  static const scopeAll = ValueKey('ai.options.scope.all');
  static const bulk = ValueKey('ai.bulk');
  static const banner = ValueKey('ai.banner');
  static const review = ValueKey('ai.review');
  static const approveAll = ValueKey('ai.approveAll');

  static ValueKey<String> language(MenuLanguage l) =>
      ValueKey('ai.options.lang.${l.wire}');
  static ValueKey<String> tone(DescriptionTone t) =>
      ValueKey('ai.options.tone.${t.name}');
  static ValueKey<String> field(MenuLanguage l) =>
      ValueKey('ai.field.${l.wire}');
  static ValueKey<String> reviewCard(String itemId) =>
      ValueKey('ai.review.$itemId');
  static ValueKey<String> reviewApprove(String itemId) =>
      ValueKey('ai.review.$itemId.approve');
  static ValueKey<String> reviewDiscard(String itemId) =>
      ValueKey('ai.review.$itemId.discard');
}

/// What the owner chose in [showAiOptionsDialog].
@immutable
class AiOptions {
  const AiOptions({
    required this.tone,
    required this.languages,
    this.facts = const DescriptionFacts(),
    this.onlyMissing = true,
  });

  final DescriptionTone tone;
  final List<MenuLanguage> languages;
  final DescriptionFacts facts;
  final bool onlyMissing;
}

/// The owner's name for a language (the switcher on the public menu uses
/// each language's own name instead).
String languageLabel(AppLocalizations l10n, MenuLanguage l) => switch (l) {
  MenuLanguage.en => l10n.aiLanguageEn,
  MenuLanguage.ta => l10n.aiLanguageTa,
  MenuLanguage.ar => l10n.aiLanguageAr,
};

/// Asks how to write: languages, style, and (one dish) optional facts or
/// (bulk) which dishes. Returns null when cancelled.
Future<AiOptions?> showAiOptionsDialog(
  BuildContext context, {
  required bool bulk,
  required int dailyLimit,
  AiOptions? initial,
  bool askScope = true,
}) => showDialog<AiOptions>(
  context: context,
  builder: (_) => _AiOptionsDialog(
    bulk: bulk,
    dailyLimit: dailyLimit,
    initial: initial,
    askScope: askScope,
  ),
);

class _AiOptionsDialog extends StatefulWidget {
  const _AiOptionsDialog({
    required this.bulk,
    required this.dailyLimit,
    this.initial,
    this.askScope = true,
  });

  /// Bulk only: ask which dishes (off when the dishes are already chosen).
  final bool askScope;
  final bool bulk;
  final int dailyLimit;
  final AiOptions? initial;

  @override
  State<_AiOptionsDialog> createState() => _AiOptionsDialogState();
}

class _AiOptionsDialogState extends State<_AiOptionsDialog> {
  late Set<MenuLanguage> _languages;
  late DescriptionTone _tone;
  late bool _onlyMissing;
  SpiceLevel? _spice;
  late final TextEditingController _ingredients;
  late final TextEditingController _cuisine;

  @override
  void initState() {
    super.initState();
    final i = widget.initial;
    _languages = {...?i?.languages};
    if (_languages.isEmpty) _languages = {...MenuLanguage.values};
    _tone = i?.tone ?? DescriptionTone.classic;
    _onlyMissing = i?.onlyMissing ?? true;
    _spice = i?.facts.spiceLevel;
    _ingredients = TextEditingController(text: i?.facts.ingredients ?? '');
    _cuisine = TextEditingController(text: i?.facts.cuisine ?? '');
  }

  @override
  void dispose() {
    _ingredients.dispose();
    _cuisine.dispose();
    super.dispose();
  }

  void _submit() {
    if (_languages.isEmpty) return;
    Navigator.of(context).pop(
      AiOptions(
        tone: _tone,
        languages: [
          for (final l in MenuLanguage.values)
            if (_languages.contains(l)) l,
        ],
        facts: DescriptionFacts(
          ingredients: _ingredients.text,
          cuisine: _cuisine.text,
          spiceLevel: _spice,
        ),
        onlyMissing: _onlyMissing,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final core = CoreLocalizations.of(context);
    final theme = Theme.of(context);
    Widget heading(String text) => Padding(
      padding: const EdgeInsetsDirectional.only(top: 16, bottom: 8),
      child: Semantics(
        header: true,
        child: Text(text, style: theme.textTheme.titleSmall),
      ),
    );
    final toneLabel = {
      DescriptionTone.classic: l10n.aiToneClassic,
      DescriptionTone.premium: l10n.aiTonePremium,
      DescriptionTone.casual: l10n.aiToneCasual,
    };
    final spiceLabel = {
      SpiceLevel.none: l10n.aiSpiceNone,
      SpiceLevel.mild: l10n.aiSpiceMild,
      SpiceLevel.medium: l10n.aiSpiceMedium,
      SpiceLevel.hot: l10n.aiSpiceHot,
    };

    return AlertDialog(
      icon: const Icon(Icons.auto_awesome_outlined),
      title: Text(widget.bulk ? l10n.aiBulkTitle : l10n.aiOptionsTitle),
      scrollable: true,
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.bulk && widget.askScope) ...[
              heading(l10n.aiBulkScope),
              SegmentedButton<bool>(
                showSelectedIcon: false,
                segments: [
                  ButtonSegment(value: true, label: Text(l10n.aiBulkMissing)),
                  ButtonSegment(
                    value: false,
                    label: Text(l10n.aiBulkAll, key: AiKeys.scopeAll),
                  ),
                ],
                selected: {_onlyMissing},
                onSelectionChanged: (v) =>
                    setState(() => _onlyMissing = v.first),
              ),
              if (!_onlyMissing)
                Padding(
                  padding: const EdgeInsetsDirectional.only(top: 8),
                  child: Text(
                    l10n.aiBulkAllHelp,
                    style: theme.textTheme.bodySmall,
                  ),
                ),
            ],
            heading(l10n.aiOptionsLanguages),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final l in MenuLanguage.values)
                  FilterChip(
                    key: AiKeys.language(l),
                    label: Text(languageLabel(l10n, l)),
                    selected: _languages.contains(l),
                    onSelected: (v) => setState(
                      () => v ? _languages.add(l) : _languages.remove(l),
                    ),
                  ),
              ],
            ),
            if (_languages.isEmpty)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: 8),
                child: Text(
                  l10n.aiOptionsLanguagesRequired,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.error,
                  ),
                ),
              ),
            heading(l10n.aiOptionsTone),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final t in DescriptionTone.values)
                  ChoiceChip(
                    key: AiKeys.tone(t),
                    label: Text(toneLabel[t]!),
                    selected: _tone == t,
                    onSelected: (_) => setState(() => _tone = t),
                  ),
              ],
            ),
            if (!widget.bulk) ...[
              heading(l10n.aiOptionsFacts),
              Text(l10n.aiOptionsFactsHelp, style: theme.textTheme.bodySmall),
              const SizedBox(height: 12),
              TextField(
                key: AiKeys.ingredients,
                controller: _ingredients,
                maxLength: 300,
                decoration: InputDecoration(labelText: l10n.aiFieldIngredients),
              ),
              TextField(
                key: AiKeys.cuisine,
                controller: _cuisine,
                maxLength: 60,
                decoration: InputDecoration(labelText: l10n.aiFieldCuisine),
              ),
              DropdownButtonFormField<SpiceLevel?>(
                value: _spice,
                decoration: InputDecoration(labelText: l10n.aiFieldSpice),
                items: [
                  DropdownMenuItem(value: null, child: Text(l10n.aiSpiceUnset)),
                  for (final s in SpiceLevel.values)
                    DropdownMenuItem(value: s, child: Text(spiceLabel[s]!)),
                ],
                onChanged: (v) => setState(() => _spice = v),
              ),
            ],
            const SizedBox(height: 16),
            Text(
              l10n.aiQuotaNote(widget.dailyLimit),
              style: theme.textTheme.bodySmall,
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(core.actionCancel),
        ),
        FilledButton(
          key: AiKeys.start,
          onPressed: _languages.isEmpty ? null : _submit,
          child: Text(l10n.aiStart),
        ),
      ],
    );
  }
}
