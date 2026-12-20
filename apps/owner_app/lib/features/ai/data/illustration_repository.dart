import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:core/core.dart';
import 'package:firebase_storage/firebase_storage.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../restaurant/data/restaurant_repository.dart';

/// Dishes per `generateDishImages` call (`IMAGE_LIMITS.maxPerRequest`).
const illustrationsPerRequest = 100;

/// Dish illustrations drawn by Claude (M15).
///
/// Functions draw them and write `aiImages/{iid}`; this app reads them,
/// shows the draft PNG, and calls the callables. Approving hands the PNG to
/// the image pipeline (M02), which sets the dish's `image`.
abstract class IllustrationRepository {
  /// Every illustration document of the restaurant.
  Stream<List<DishIllustration>> watchAll(String restaurantId);

  /// The most recent "draw illustrations" request, or null.
  Stream<AiImageJob?> watchLatestJob(String restaurantId);

  /// `generateDishImages`, in chunks of [illustrationsPerRequest]. Returns
  /// how many dishes were queued.
  Future<int> generate(String restaurantId, List<String> itemIds);

  /// `reviewDishImage` with `approve`.
  Future<void> approve(String restaurantId, String itemId);

  /// `reviewDishImage` with `discard`.
  Future<void> discard(String restaurantId, String itemId);

  /// A download URL for a draft PNG (owner-readable in the rules).
  Future<String> draftUrl(String path);
}

class FirebaseIllustrationRepository implements IllustrationRepository {
  FirebaseIllustrationRepository(this._db, this._storage);

  final FirebaseFirestore _db;
  final FirebaseStorage _storage;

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
  Stream<List<DishIllustration>> watchAll(String restaurantId) => _db
      .collection('restaurants/$restaurantId/aiImages')
      .snapshots()
      .map(
        (s) => [
          for (final d in s.docs) DishIllustration.fromMap(d.id, d.data()),
        ],
      );

  @override
  Stream<AiImageJob?> watchLatestJob(String restaurantId) => _db
      .collection('restaurants/$restaurantId/aiImageJobs')
      .orderBy('createdAt', descending: true)
      .limit(1)
      .snapshots()
      .map(
        (s) => s.docs.isEmpty
            ? null
            : AiImageJob.fromMap(s.docs.first.id, s.docs.first.data()),
      );

  @override
  Future<int> generate(String restaurantId, List<String> itemIds) async {
    var queued = 0;
    for (var i = 0; i < itemIds.length; i += illustrationsPerRequest) {
      final end = (i + illustrationsPerRequest).clamp(0, itemIds.length);
      final r = await _call('generateDishImages', {
        'restaurantId': restaurantId,
        'itemIds': itemIds.sublist(i, end),
      });
      queued += ((r['queued'] as List?) ?? const []).length;
    }
    return queued;
  }

  Future<void> _review(String rid, String itemId, String action) => _call(
    'reviewDishImage',
    {'restaurantId': rid, 'itemId': itemId, 'action': action},
  );

  @override
  Future<void> approve(String restaurantId, String itemId) =>
      _review(restaurantId, itemId, 'approve');

  @override
  Future<void> discard(String restaurantId, String itemId) =>
      _review(restaurantId, itemId, 'discard');

  @override
  Future<String> draftUrl(String path) => _storage.ref(path).getDownloadURL();
}

final illustrationRepositoryProvider = Provider<IllustrationRepository>(
  (ref) => FirebaseIllustrationRepository(
    FirebaseFirestore.instance,
    FirebaseStorage.instance,
  ),
);

/// Whether dish illustrations are in the plan, and today's quota.
final illustrationAccessProvider = Provider<AiAccess>((ref) {
  final r = ref.watch(currentRestaurantProvider).value;
  return r == null
      ? const AiAccess(enabled: false, dailyLimit: 0)
      : AiAccess.of(r, AiFeature.images);
});

/// Illustration documents by item id.
final illustrationsProvider = StreamProvider<Map<String, DishIllustration>>((
  ref,
) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(const {});
  return ref
      .watch(illustrationRepositoryProvider)
      .watchAll(rid)
      .map((l) => {for (final i in l) i.itemId: i});
});

final latestImageJobProvider = StreamProvider<AiImageJob?>((ref) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(null);
  return ref.watch(illustrationRepositoryProvider).watchLatestJob(rid);
});
