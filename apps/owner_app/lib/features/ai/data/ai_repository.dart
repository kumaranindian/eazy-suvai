import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:core/core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../restaurant/data/restaurant_repository.dart';

/// AI dish descriptions (M14, Feature 1).
///
/// Claude is only ever called through Functions; this app reads the drafts,
/// translations and batch progress that Functions write, and calls the
/// callables. It never writes an AI document itself (the rules refuse).
abstract class AiRepository {
  /// Drafts waiting for review (`status == draft`).
  Stream<List<AiDescriptionDraft>> watchPendingDrafts(String restaurantId);

  /// The latest draft of one dish, whatever its status, or null.
  Stream<AiDescriptionDraft?> watchDraft(String restaurantId, String itemId);

  /// The approved translations of one dish, or null.
  Stream<ItemTranslation?> watchTranslation(String restaurantId, String itemId);

  /// The most recent bulk batch, or null.
  Stream<AiBatch?> watchLatestBatch(String restaurantId);

  /// Quota units used on [day] (`aiUsageDaily/{day}.counts`), by feature.
  Stream<Map<AiFeature, int>> watchDayCounts(String restaurantId, String day);

  /// `generateDishDescriptions`: a new draft for one dish.
  Future<void> generate(
    String restaurantId,
    String itemId, {
    required DescriptionTone tone,
    required List<MenuLanguage> languages,
    DescriptionFacts facts = const DescriptionFacts(),
  });

  /// `generateDescriptionsForMenu`.
  Future<BulkDescriptionResult> generateForMenu(
    String restaurantId, {
    required bool onlyMissing,
    required DescriptionTone tone,
    required List<MenuLanguage> languages,
    List<String>? itemIds,
  });

  /// `reviewDishDescription` with `approve`; [text] holds the owner's edits.
  Future<void> approve(
    String restaurantId,
    String itemId, {
    Map<MenuLanguage, String> text = const {},
  });

  /// `reviewDishDescription` with `discard`.
  Future<void> discard(String restaurantId, String itemId);
}

class FirestoreAiRepository implements AiRepository {
  FirestoreAiRepository(this._db);

  final FirebaseFirestore _db;

  CollectionReference<Map<String, dynamic>> _col(String rid, String name) =>
      _db.collection('restaurants/$rid/$name');

  Future<Map<Object?, Object?>> _call(
    String name,
    Map<String, Object?> data,
  ) async {
    final result = await regionalFunctions
        .httpsCallable(name)
        .call<Map<Object?, Object?>>(data);
    return result.data;
  }

  @override
  Stream<List<AiDescriptionDraft>> watchPendingDrafts(String restaurantId) =>
      _col(restaurantId, 'aiDescriptions')
          .where('status', isEqualTo: 'draft')
          .snapshots()
          .map(
            (s) => [
              for (final d in s.docs)
                AiDescriptionDraft.fromMap(d.id, d.data()),
            ],
          );

  @override
  Stream<AiDescriptionDraft?> watchDraft(String restaurantId, String itemId) =>
      _col(restaurantId, 'aiDescriptions')
          .doc(itemId)
          .snapshots()
          .map(
            (d) =>
                d.exists ? AiDescriptionDraft.fromMap(d.id, d.data()!) : null,
          );

  @override
  Stream<ItemTranslation?> watchTranslation(
    String restaurantId,
    String itemId,
  ) => _col(restaurantId, 'translations')
      .doc(itemId)
      .snapshots()
      .map((d) => d.exists ? ItemTranslation.fromMap(d.id, d.data()!) : null);

  @override
  Stream<AiBatch?> watchLatestBatch(String restaurantId) =>
      _col(restaurantId, 'aiBatches')
          .orderBy('submittedAt', descending: true)
          .limit(1)
          .snapshots()
          .map(
            (s) => s.docs.isEmpty
                ? null
                : AiBatch.fromMap(s.docs.first.id, s.docs.first.data()),
          );

  @override
  Stream<Map<AiFeature, int>> watchDayCounts(String restaurantId, String day) =>
      _col(restaurantId, 'aiUsageDaily').doc(day).snapshots().map((d) {
        final counts = d.data()?['counts'];
        return {
          for (final f in AiFeature.values)
            f: counts is Map && counts[f.name] is num
                ? (counts[f.name] as num).toInt()
                : 0,
        };
      });

  @override
  Future<void> generate(
    String restaurantId,
    String itemId, {
    required DescriptionTone tone,
    required List<MenuLanguage> languages,
    DescriptionFacts facts = const DescriptionFacts(),
  }) => _call('generateDishDescriptions', {
    'restaurantId': restaurantId,
    'itemId': itemId,
    'tone': tone.name,
    'languages': [for (final l in languages) l.wire],
    'facts': facts.toJson(),
  });

  @override
  Future<BulkDescriptionResult> generateForMenu(
    String restaurantId, {
    required bool onlyMissing,
    required DescriptionTone tone,
    required List<MenuLanguage> languages,
    List<String>? itemIds,
  }) async => BulkDescriptionResult.fromJson(
    await _call('generateDescriptionsForMenu', {
      'restaurantId': restaurantId,
      'scope': onlyMissing ? 'missing' : 'all',
      'tone': tone.name,
      'languages': [for (final l in languages) l.wire],
      'itemIds': ?itemIds,
    }),
  );

  @override
  Future<void> approve(
    String restaurantId,
    String itemId, {
    Map<MenuLanguage, String> text = const {},
  }) => _call('reviewDishDescription', {
    'restaurantId': restaurantId,
    'itemId': itemId,
    'action': 'approve',
    if (text.isNotEmpty)
      'text': {for (final e in text.entries) e.key.wire: e.value},
  });

  @override
  Future<void> discard(String restaurantId, String itemId) => _call(
    'reviewDishDescription',
    {'restaurantId': restaurantId, 'itemId': itemId, 'action': 'discard'},
  );
}

final aiRepositoryProvider = Provider<AiRepository>(
  (ref) => FirestoreAiRepository(FirebaseFirestore.instance),
);

/// Description access for the signed-in owner's restaurant.
final aiDescriptionsAccessProvider = Provider<AiAccess>((ref) {
  final r = ref.watch(currentRestaurantProvider).value;
  return r == null
      ? const AiAccess(enabled: false, dailyLimit: 0)
      : AiAccess.of(r, AiFeature.descriptions);
});

final pendingDraftsProvider = StreamProvider<List<AiDescriptionDraft>>((ref) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(const []);
  return ref.watch(aiRepositoryProvider).watchPendingDrafts(rid);
});

final itemDraftProvider = StreamProvider.family<AiDescriptionDraft?, String>((
  ref,
  itemId,
) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(null);
  return ref.watch(aiRepositoryProvider).watchDraft(rid, itemId);
});

final itemTranslationProvider = StreamProvider.family<ItemTranslation?, String>(
  (ref, itemId) {
    final rid = ref.watch(currentRestaurantIdProvider);
    if (rid == null) return Stream.value(null);
    return ref.watch(aiRepositoryProvider).watchTranslation(rid, itemId);
  },
);

/// Today's AI use (restaurant's local day), for the plan page.
final aiTodayCountsProvider = StreamProvider<Map<AiFeature, int>>((ref) {
  final rid = ref.watch(currentRestaurantIdProvider);
  final zone = ref.watch(
    currentRestaurantProvider.select((r) => r.value?.timezone),
  );
  if (rid == null || zone == null) return Stream.value(const {});
  final clock = ref.watch(aiClockProvider);
  final day = TimeService(clock: clock).dayKey(clock(), zone);
  return ref.watch(aiRepositoryProvider).watchDayCounts(rid, day);
});

/// Tests override the clock.
final aiClockProvider = Provider<Clock>((ref) => DateTime.now);

final latestBatchProvider = StreamProvider<AiBatch?>((ref) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(null);
  return ref.watch(aiRepositoryProvider).watchLatestBatch(rid);
});
