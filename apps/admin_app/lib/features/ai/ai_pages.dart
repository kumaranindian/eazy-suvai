import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/admin_api.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../router/app_router.dart';
import '../../widgets/admin_widgets.dart';
import '../../widgets/read_only.dart';

/// Keys used by tests.
abstract final class AiAdminKeys {
  static const card = ValueKey('ai.card');
  static const edit = ValueKey('ai.edit');
  static const save = ValueKey('ai.save');
  static const page = ValueKey('ai.usage');
  static ValueKey<String> state(String feature) =>
      ValueKey('ai.state.$feature');
  static ValueKey<String> mode(String feature) => ValueKey('ai.mode.$feature');
  static ValueKey<String> quota(String feature) =>
      ValueKey('ai.quota.$feature');
  static ValueKey<String> days(int days) => ValueKey('ai.days.$days');
}

/// Wire names of the AI features, in display order (`AI_FEATURES`).
const aiFeatures = ['descriptions', 'menuImport', 'chat', 'images'];

/// Override keys per feature (`aiOverrides` in Functions).
const _overrideKeys = {
  'descriptions': ('descriptions', 'dailyDescriptions'),
  'menuImport': ('menuImport', 'dailyImports'),
  'chat': ('chat', 'dailyChat'),
  'images': ('images', 'dailyImages'),
};

String aiFeatureName(AppLocalizations l10n, String f) => switch (f) {
  'descriptions' => l10n.aiFeatureDescriptions,
  'menuImport' => l10n.aiFeatureMenuImport,
  'images' => l10n.aiFeatureImages,
  _ => l10n.aiFeatureChat,
};

/// Micro-dollars as `$1.23` (estimates; below a cent shows `<$0.01`).
String fmtUsd(Object? micro) {
  final m = micro is num ? micro : 0;
  if (m > 0 && m < 10000) return r'<$0.01';
  return '\$${(m / 1e6).toStringAsFixed(2)}';
}

int _int(Object? v) => v is num ? v.toInt() : 0;

final restaurantAiProvider = FutureProvider.autoDispose
    .family<Map<String, dynamic>, String>(
      (ref, id) => ref.watch(adminApiProvider).call('adminGetRestaurantAi', {
        'restaurantId': id,
      }),
    );

/// The AI card on the restaurant detail page (M14): what applies per
/// feature (plan or override), 30 days of usage, and "Change AI settings"
/// (reason required, audited).
class RestaurantAiCard extends ConsumerWidget {
  const RestaurantAiCard({super.key, required this.restaurantId});

  final String restaurantId;

  Future<void> _edit(
    BuildContext context,
    WidgetRef ref,
    Map<String, dynamic> features,
  ) async {
    final l10n = AppLocalizations.of(context);
    final overrides = await showDialog<Map<String, Object?>>(
      context: context,
      builder: (_) => _OverridesDialog(features: features),
    );
    if (overrides == null || !context.mounted) return;
    final reason = await askReason(
      context,
      title: l10n.aiOverridesReason,
      confirmLabel: l10n.aiOverridesReason,
    );
    if (reason == null || !context.mounted) return;
    final ok = await runAdminAction(
      context,
      () => ref.read(adminApiProvider).call('setAiOverrides', {
        'restaurantId': restaurantId,
        'overrides': overrides,
        'reason': reason,
      }),
      done: l10n.aiOverridesSaved,
    );
    if (ok) ref.invalidate(restaurantAiProvider(restaurantId));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final core = CoreLocalizations.of(context);
    final theme = Theme.of(context);
    final data = ref.watch(restaurantAiProvider(restaurantId));
    return AdminSectionCard(
      key: AiAdminKeys.card,
      title: l10n.aiCardTitle,
      children: [
        data.when(
          loading: () => const LinearProgressIndicator(),
          error: (e, _) => Text(core.messageForError(e)),
          data: (d) {
            final features = Map<String, dynamic>.from(
              (d['features'] as Map?) ?? const {},
            );
            final usage = listOf(d['usage']);
            var calls = 0;
            var errors = 0;
            var cost = 0;
            for (final u in usage) {
              for (final v in ((u['calls'] as Map?) ?? const {}).values) {
                calls += _int(v);
              }
              for (final v in ((u['errors'] as Map?) ?? const {}).values) {
                errors += _int(v);
              }
              cost += _int(u['costMicroUsd']);
            }
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final f in aiFeatures)
                  if (features[f] is Map)
                    _FeatureRow(
                      feature: f,
                      data: Map<String, dynamic>.from(features[f] as Map),
                    ),
                const SizedBox(height: 8),
                Text(
                  l10n.aiUsage30(calls, errors, fmtUsd(cost)),
                  style: theme.textTheme.bodySmall,
                ),
                if (!adminReadOnly(context)) ...[
                  const SizedBox(height: 8),
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: OutlinedButton.icon(
                      key: AiAdminKeys.edit,
                      onPressed: () => _edit(context, ref, features),
                      icon: const Icon(Icons.tune),
                      label: Text(l10n.aiEditOverrides),
                    ),
                  ),
                ],
              ],
            );
          },
        ),
      ],
    );
  }
}

class _FeatureRow extends StatelessWidget {
  const _FeatureRow({required this.feature, required this.data});

  final String feature;
  final Map<String, dynamic> data;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final enabled = data['enabled'] == true;
    final overridden =
        data['overrideEnabled'] != null || data['overrideDailyLimit'] != null;
    final plan = l10n.aiFromPlan(
      data['planEnabled'] == true ? l10n.aiOn : l10n.aiOff,
      l10n.aiPerDay(_int(data['planDailyLimit'])),
    );
    return ListTile(
      contentPadding: EdgeInsetsDirectional.zero,
      title: Text(aiFeatureName(l10n, feature)),
      subtitle: Text(
        overridden ? '$plan\n${l10n.aiOverridden}' : plan,
        style: theme.textTheme.bodySmall,
      ),
      isThreeLine: overridden,
      trailing: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          StatusChip(
            key: AiAdminKeys.state(feature),
            label: enabled ? l10n.aiOn : l10n.aiOff,
            tone: enabled ? 'good' : 'neutral',
          ),
          if (enabled)
            Text(
              l10n.aiPerDay(_int(data['dailyLimit'])),
              style: theme.textTheme.bodySmall,
            ),
        ],
      ),
    );
  }
}

/// Plan / On / Off and a daily limit per feature. Returns the overrides to
/// send (null clears a key), or null when cancelled.
class _OverridesDialog extends StatefulWidget {
  const _OverridesDialog({required this.features});

  final Map<String, dynamic> features;

  @override
  State<_OverridesDialog> createState() => _OverridesDialogState();
}

class _OverridesDialogState extends State<_OverridesDialog> {
  late final Map<String, bool?> _mode = {
    for (final f in aiFeatures)
      f: (widget.features[f] as Map?)?['overrideEnabled'] as bool?,
  };
  late final Map<String, TextEditingController> _quota = {
    for (final f in aiFeatures)
      f: TextEditingController(
        text: '${(widget.features[f] as Map?)?['overrideDailyLimit'] ?? ''}',
      ),
  };

  @override
  void dispose() {
    for (final c in _quota.values) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final core = CoreLocalizations.of(context);
    return AlertDialog(
      title: Text(l10n.aiOverridesTitle),
      content: SizedBox(
        width: 520,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(l10n.aiOverridesHelp),
              for (final f in aiFeatures) ...[
                const SizedBox(height: 16),
                Text(
                  aiFeatureName(l10n, f),
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 8),
                SegmentedButton<int>(
                  key: AiAdminKeys.mode(f),
                  showSelectedIcon: false,
                  segments: [
                    ButtonSegment(value: 0, label: Text(l10n.aiFollowPlan)),
                    ButtonSegment(value: 1, label: Text(l10n.aiOn)),
                    ButtonSegment(value: 2, label: Text(l10n.aiOff)),
                  ],
                  selected: {
                    switch (_mode[f]) {
                      null => 0,
                      true => 1,
                      false => 2,
                    },
                  },
                  onSelectionChanged: (v) => setState(
                    () => _mode[f] = switch (v.first) {
                      1 => true,
                      2 => false,
                      _ => null,
                    },
                  ),
                ),
                TextField(
                  key: AiAdminKeys.quota(f),
                  controller: _quota[f],
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: InputDecoration(
                    labelText: l10n.aiDailyLimit,
                    helperText: l10n.aiDailyLimitHelp,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(core.actionCancel),
        ),
        FilledButton(
          key: AiAdminKeys.save,
          onPressed: () => Navigator.of(context).pop({
            for (final f in aiFeatures) ...{
              _overrideKeys[f]!.$1: _mode[f],
              _overrideKeys[f]!.$2: _quota[f]!.text.trim().isEmpty
                  ? null
                  : int.tryParse(_quota[f]!.text.trim()),
            },
          }),
          child: Text(l10n.save),
        ),
      ],
    );
  }
}

final aiUsageProvider = FutureProvider.autoDispose
    .family<Map<String, dynamic>, int>(
      (ref, days) =>
          ref.watch(adminApiProvider).call('adminAiUsage', {'days': days}),
    );

/// Platform AI usage (M14): estimated cost, calls and errors, by feature,
/// model and day, and the restaurants that cost the most.
class AiUsagePage extends ConsumerStatefulWidget {
  const AiUsagePage({super.key});

  @override
  ConsumerState<AiUsagePage> createState() => _AiUsagePageState();
}

class _AiUsagePageState extends ConsumerState<AiUsagePage> {
  int _days = 30;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final core = CoreLocalizations.of(context);
    final theme = Theme.of(context);
    final data = ref.watch(aiUsageProvider(_days));
    return AdminPageBody(
      key: AiAdminKeys.page,
      children: [
        Text(l10n.aiUsageTitle, style: theme.textTheme.headlineSmall),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          children: [
            for (final d in const [1, 7, 30, 90])
              ChoiceChip(
                key: AiAdminKeys.days(d),
                label: Text(l10n.aiUsageDays(d)),
                selected: _days == d,
                onSelected: (_) => setState(() => _days = d),
              ),
          ],
        ),
        const SizedBox(height: 16),
        data.when(
          loading: () => const LoadingState(),
          error: (e, _) => ErrorState(message: core.messageForError(e)),
          data: (u) => _UsageView(usage: u),
        ),
        const SizedBox(height: 8),
        Text(l10n.aiUsageNote, style: theme.textTheme.bodySmall),
      ],
    );
  }
}

class _UsageView extends StatelessWidget {
  const _UsageView({required this.usage});

  final Map<String, dynamic> usage;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final totals = Map<String, dynamic>.from(
      (usage['totals'] as Map?) ?? const {},
    );
    final tokens = Map<String, dynamic>.from(
      (totals['tokens'] as Map?) ?? const {},
    );
    if (_int(totals['calls']) == 0) {
      return EmptyState(
        icon: Icons.auto_awesome_outlined,
        title: l10n.aiUsageEmpty,
        message: '',
      );
    }
    final byFeature = Map<String, dynamic>.from(
      (usage['byFeature'] as Map?) ?? const {},
    );
    final byModel = Map<String, dynamic>.from(
      (usage['byModel'] as Map?) ?? const {},
    );
    final byDay = listOf(usage['byDay']);
    final top = listOf(usage['topRestaurants']);
    final maxDay = byDay.fold<int>(
      1,
      (m, d) => _int(d['costMicroUsd']) > m ? _int(d['costMicroUsd']) : m,
    );
    Widget metric(String label, String value) => Card.outlined(
      child: Padding(
        padding: const EdgeInsetsDirectional.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: theme.textTheme.bodySmall),
            Text(value, style: theme.textTheme.headlineSmall),
          ],
        ),
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (usage['truncated'] == true)
          Text(
            l10n.aiUsageTruncated,
            style: TextStyle(color: theme.colorScheme.error),
          ),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            metric(l10n.aiUsageCost, fmtUsd(totals['costMicroUsd'])),
            metric(l10n.aiUsageCalls, '${_int(totals['calls'])}'),
            metric(l10n.aiUsageErrors, '${_int(totals['errors'])}'),
            metric(
              l10n.aiUsageTokens,
              '${_int(tokens['in'])} / ${_int(tokens['out'])} / ${_int(tokens['cacheRead'])}',
            ),
          ],
        ),
        const SizedBox(height: 16),
        AdminSectionCard(
          title: l10n.aiUsageByFeature,
          children: [
            for (final f in aiFeatures)
              ListTile(
                contentPadding: EdgeInsetsDirectional.zero,
                title: Text(aiFeatureName(l10n, f)),
                trailing: Text(
                  '${_int((byFeature[f] as Map?)?['calls'])} · ${l10n.aiUsageErrors}: ${_int((byFeature[f] as Map?)?['errors'])}',
                ),
              ),
          ],
        ),
        AdminSectionCard(
          title: l10n.aiUsageByModel,
          children: [
            for (final e in byModel.entries)
              ListTile(
                contentPadding: EdgeInsetsDirectional.zero,
                title: Text(e.key),
                trailing: Text(
                  '${_int((e.value as Map?)?['calls'])} · ${fmtUsd((e.value as Map?)?['costMicroUsd'])}',
                ),
              ),
          ],
        ),
        AdminSectionCard(
          title: l10n.aiUsageByDay,
          children: [
            for (final d in byDay)
              Padding(
                padding: const EdgeInsetsDirectional.symmetric(vertical: 4),
                child: Row(
                  children: [
                    SizedBox(
                      width: 100,
                      child: Text(
                        '${d['day']}',
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                    Expanded(
                      child: LinearProgressIndicator(
                        value: _int(d['costMicroUsd']) / maxDay,
                        minHeight: 10,
                        semanticsLabel: '${d['day']}',
                        semanticsValue: fmtUsd(d['costMicroUsd']),
                      ),
                    ),
                    SizedBox(
                      width: 120,
                      child: Text(
                        '${fmtUsd(d['costMicroUsd'])} · ${_int(d['calls'])}',
                        textAlign: TextAlign.end,
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
        AdminSectionCard(
          title: l10n.aiUsageTop,
          children: [
            for (final r in top)
              ListTile(
                contentPadding: EdgeInsetsDirectional.zero,
                title: Text('${r['name'] ?? r['restaurantId']}'),
                subtitle: Text(
                  '${r['planId']} · ${_int(r['calls'])} ${l10n.aiUsageCalls.toLowerCase()}',
                ),
                trailing: Text(fmtUsd(r['costMicroUsd'])),
                onTap: () =>
                    context.go(Routes.restaurant('${r['restaurantId']}')),
              ),
          ],
        ),
      ],
    );
  }
}
