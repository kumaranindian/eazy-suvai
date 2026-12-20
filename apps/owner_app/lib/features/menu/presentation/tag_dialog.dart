import 'package:core/core.dart';
import 'package:flutter/material.dart';

import '../../../l10n/generated/app_localizations.dart';

/// Keys used by tests.
abstract final class TagDialogKeys {
  static const name = ValueKey('tagDialog.name');
  static const save = ValueKey('tagDialog.save');
}

/// Longest tag name (`TAG_LIMITS.name` in `functions/src/menu/tags.ts`).
const maxTagName = 30;

/// Asks for a new restaurant tag's name (M15). Returns the trimmed name,
/// or null when cancelled.
Future<String?> showNewTagDialog(BuildContext context) =>
    showDialog<String>(context: context, builder: (_) => const _NewTagDialog());

class _NewTagDialog extends StatefulWidget {
  const _NewTagDialog();

  @override
  State<_NewTagDialog> createState() => _NewTagDialogState();
}

class _NewTagDialogState extends State<_NewTagDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _save() {
    final name = _controller.text.trim();
    if (name.isEmpty) return;
    Navigator.of(context).pop(name);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return AlertDialog(
      title: Text(l10n.tagNewTitle),
      content: TextField(
        key: TagDialogKeys.name,
        controller: _controller,
        autofocus: true,
        maxLength: maxTagName,
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => _save(),
        onChanged: (_) => setState(() {}),
        decoration: InputDecoration(
          labelText: l10n.tagNameLabel,
          helperText: l10n.tagNameHelper,
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(CoreLocalizations.of(context).actionCancel),
        ),
        FilledButton(
          key: TagDialogKeys.save,
          onPressed: _controller.text.trim().isEmpty ? null : _save,
          child: Text(l10n.tagCreate),
        ),
      ],
    );
  }
}
