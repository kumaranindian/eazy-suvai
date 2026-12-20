import 'dart:async';

import 'package:core/core.dart';
import 'package:owner_app/features/ai/data/illustration_repository.dart';

/// In-memory dish illustrations (M15).
class FakeIllustrationRepository implements IllustrationRepository {
  final docs = <String, DishIllustration>{};
  AiImageJob? job;

  /// Item ids of each `generate` call.
  final generated = <List<String>>[];
  final approved = <String>[];
  final discarded = <String>[];

  /// Thrown once by the next call.
  Object? nextError;

  final _events = StreamController<void>.broadcast();

  void set(DishIllustration d) {
    docs[d.itemId] = d;
    _events.add(null);
  }

  void _maybeThrow() {
    final e = nextError;
    if (e != null) {
      nextError = null;
      throw e;
    }
  }

  Stream<T> _watch<T>(T Function() read) async* {
    yield read();
    yield* _events.stream.map((_) => read());
  }

  @override
  Stream<List<DishIllustration>> watchAll(String restaurantId) =>
      _watch(() => docs.values.toList());

  @override
  Stream<AiImageJob?> watchLatestJob(String restaurantId) => _watch(() => job);

  @override
  Future<int> generate(String restaurantId, List<String> itemIds) async {
    _maybeThrow();
    generated.add([...itemIds]);
    for (final id in itemIds) {
      docs[id] = DishIllustration(itemId: id, status: AiImageStatus.queued);
    }
    job = AiImageJob(id: 'job${generated.length}', total: itemIds.length);
    _events.add(null);
    return itemIds.length;
  }

  @override
  Future<void> approve(String restaurantId, String itemId) async {
    _maybeThrow();
    approved.add(itemId);
    set(DishIllustration(itemId: itemId, status: AiImageStatus.approved));
  }

  @override
  Future<void> discard(String restaurantId, String itemId) async {
    _maybeThrow();
    discarded.add(itemId);
    set(DishIllustration(itemId: itemId, status: AiImageStatus.discarded));
  }

  /// No network in tests: the image falls back to its error icon.
  @override
  Future<String> draftUrl(String path) async => 'https://example.test/$path';
}
