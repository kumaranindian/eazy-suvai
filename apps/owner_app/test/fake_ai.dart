import 'dart:async';

import 'package:core/core.dart';
import 'package:owner_app/features/ai/data/ai_repository.dart';

import 'fake_menu.dart';

const sampleDraftText = {
  MenuLanguage.en: 'Smoky cottage cheese cubes from the tandoor.',
  MenuLanguage.ta: 'தந்தூரில் சுட்ட புகை மணம் கொண்ட பனீர் துண்டுகள்.',
  MenuLanguage.ar: 'مكعبات جبن مشوية في التنور بنكهة مدخنة.',
};

/// The AI callables and documents in memory, with the server behaviour the
/// screens depend on: generate writes a draft, approve writes the English to
/// the dish (through [menu]) and the translations.
class FakeAiRepository implements AiRepository {
  FakeAiRepository({this.menu});

  FakeMenuRepository? menu;

  final drafts = <String, AiDescriptionDraft>{};
  final translations = <String, ItemTranslation>{};
  AiBatch? batch;
  Map<AiFeature, int> todayCounts = const {};

  final generated =
      <
        ({
          String itemId,
          DescriptionTone tone,
          List<MenuLanguage> languages,
          DescriptionFacts facts,
        })
      >[];
  final approved = <({String itemId, Map<MenuLanguage, String> text})>[];
  final discarded = <String>[];
  final bulk =
      <
        ({bool onlyMissing, DescriptionTone tone, List<MenuLanguage> languages})
      >[];

  /// Thrown (once) by the next callable.
  Object? nextError;
  BulkDescriptionResult nextBulk = const BulkDone(
    count: 2,
    succeeded: 2,
    failed: 0,
  );

  final _changes = StreamController<void>.broadcast();

  void changed() => _changes.add(null);

  Stream<T> _watch<T>(T Function() read) async* {
    yield read();
    await for (final _ in _changes.stream) {
      yield read();
    }
  }

  void _maybeThrow() {
    final e = nextError;
    if (e != null) {
      nextError = null;
      throw e;
    }
  }

  @override
  Stream<List<AiDescriptionDraft>> watchPendingDrafts(String restaurantId) =>
      _watch(
        () => [
          for (final d in drafts.values)
            if (d.isPending) d,
        ],
      );

  @override
  Stream<AiDescriptionDraft?> watchDraft(String restaurantId, String itemId) =>
      _watch(() => drafts[itemId]);

  @override
  Stream<ItemTranslation?> watchTranslation(
    String restaurantId,
    String itemId,
  ) => _watch(() => translations[itemId]);

  @override
  Stream<AiBatch?> watchLatestBatch(String restaurantId) => _watch(() => batch);

  @override
  Stream<Map<AiFeature, int>> watchDayCounts(String restaurantId, String day) =>
      _watch(() => todayCounts);

  @override
  Future<void> generate(
    String restaurantId,
    String itemId, {
    required DescriptionTone tone,
    required List<MenuLanguage> languages,
    DescriptionFacts facts = const DescriptionFacts(),
  }) async {
    _maybeThrow();
    generated.add((
      itemId: itemId,
      tone: tone,
      languages: languages,
      facts: facts,
    ));
    drafts[itemId] = AiDescriptionDraft(
      itemId: itemId,
      status: AiDraftStatus.draft,
      languages: languages,
      text: {for (final l in languages) l: sampleDraftText[l]!},
      tone: tone,
      generatedAt: DateTime.utc(2026, 11, 28, 10, generated.length),
    );
    changed();
  }

  @override
  Future<BulkDescriptionResult> generateForMenu(
    String restaurantId, {
    required bool onlyMissing,
    required DescriptionTone tone,
    required List<MenuLanguage> languages,
    List<String>? itemIds,
  }) async {
    _maybeThrow();
    bulk.add((onlyMissing: onlyMissing, tone: tone, languages: languages));
    return nextBulk;
  }

  @override
  Future<void> approve(
    String restaurantId,
    String itemId, {
    Map<MenuLanguage, String> text = const {},
  }) async {
    _maybeThrow();
    approved.add((itemId: itemId, text: text));
    final d = drafts[itemId]!;
    final finalText = {...d.text, ...text};
    final english = finalText[MenuLanguage.en];
    if (english != null) {
      await menu?.updateItem(restaurantId, itemId, {
        MenuFields.description: english,
      });
    }
    translations[itemId] = ItemTranslation(
      itemId: itemId,
      description: {
        for (final l in const [MenuLanguage.ta, MenuLanguage.ar])
          if (finalText[l] != null) l: finalText[l]!,
      },
      forText: english ?? '',
      fromOwner: text.isNotEmpty,
    );
    drafts[itemId] = AiDescriptionDraft(
      itemId: itemId,
      status: text.isEmpty ? AiDraftStatus.approved : AiDraftStatus.edited,
      languages: d.languages,
      text: finalText,
      generatedAt: d.generatedAt,
    );
    changed();
  }

  @override
  Future<void> discard(String restaurantId, String itemId) async {
    _maybeThrow();
    discarded.add(itemId);
    final d = drafts[itemId]!;
    drafts[itemId] = AiDescriptionDraft(
      itemId: itemId,
      status: AiDraftStatus.discarded,
      languages: d.languages,
      text: d.text,
      generatedAt: d.generatedAt,
    );
    changed();
  }
}
