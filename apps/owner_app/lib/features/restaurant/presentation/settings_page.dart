import 'package:core/core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../l10n/generated/app_localizations.dart';
import '../../../router/app_router.dart';
import '../../plan/data/plan_repository.dart';
import '../../plan/presentation/plan_page.dart';
import '../data/restaurant_repository.dart';
import '../../theme/data/theme_repository.dart';
import 'menu_link_page.dart';
import 'regional_page.dart';

/// Settings section home (M03): links to the restaurant's profile, opening
/// hours, currency and time zone, and menu link, each with a one-line
/// summary.
class SettingsPage extends ConsumerWidget {
  const SettingsPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final core = CoreLocalizations.of(context);
    final r = ref.watch(currentRestaurantProvider).value;

    final items = <(Key, IconData, String, String?, String)>[
      (
        const ValueKey('settings.profile'),
        Icons.storefront_outlined,
        l10n.profileTitle,
        r?.name,
        Routes.profile,
      ),
      (
        const ValueKey('settings.hours'),
        Icons.schedule,
        l10n.hoursTitle,
        r == null
            ? null
            : (r.openingHours == null ? l10n.hoursNotSet : l10n.hoursSet),
        Routes.hours,
      ),
      (
        const ValueKey('settings.regional'),
        Icons.public,
        l10n.regionalTitle,
        r == null
            ? null
            : '${core.currencyName(r.currency)} · ${r.timezone} (${utcOffsetLabel(r.timezone)})',
        Routes.regional,
      ),
      (
        const ValueKey('settings.theme'),
        Icons.palette_outlined,
        l10n.themeTitle,
        r == null
            ? null
            : (r.themeId == null
                  ? l10n.themeNotChosen
                  : _themeName(
                      ref.watch(themePresetsProvider).value,
                      r.themeId!,
                      customized: !r.themeSettings.isEmpty,
                      l10n: l10n,
                    )),
        Routes.theme,
      ),
      (
        const ValueKey('settings.versions'),
        Icons.history,
        l10n.versionsTitle,
        r == null
            ? null
            : (r.isPublished
                  ? l10n.settingsVersionsLive(r.publishedVersion!)
                  : l10n.publishBarDraft),
        Routes.versions,
      ),
      (
        const ValueKey('settings.menuLink'),
        Icons.link,
        l10n.menuLinkTitle,
        r == null ? null : menuUrl(r.slug),
        Routes.menuLink,
      ),
      // The plan: limits, AI features and today's AI use, upgrades.
      (
        const ValueKey('settings.plan'),
        Icons.workspace_premium_outlined,
        l10n.planTitle,
        r == null
            ? null
            : planName(ref.watch(plansProvider).value ?? const [], r.planId),
        Routes.plan,
      ),
      (
        const ValueKey('settings.account'),
        Icons.manage_accounts_outlined,
        l10n.accountTitle,
        l10n.accountSubtitle,
        Routes.account,
      ),
    ];

    return Align(
      alignment: AlignmentDirectional.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 720),
        child: ListView(
          padding: const EdgeInsetsDirectional.symmetric(vertical: 8),
          children: [
            for (final (key, icon, title, subtitle, route) in items)
              ListTile(
                key: key,
                minTileHeight: 64,
                leading: Icon(icon),
                title: Text(title),
                subtitle: subtitle == null
                    ? null
                    : Text(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => context.go(route),
              ),
          ],
        ),
      ),
    );
  }
}

/// "Saffron" or "Saffron (customized)"; the id while themes load.
String _themeName(
  List<ThemePreset>? presets,
  String id, {
  required bool customized,
  required AppLocalizations l10n,
}) {
  final name = presets?.where((p) => p.id == id).firstOrNull?.name ?? id;
  return customized ? l10n.themeCustomizedName(name) : name;
}
