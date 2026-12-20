import 'dart:async';
import 'dart:typed_data';

import 'package:owner_app/features/ai/data/menu_import_repository.dart';

/// Picks the files a test sets.
class FakeMenuImportFilePicker implements MenuImportFilePicker {
  List<MenuImportFile>? next;

  @override
  Future<List<MenuImportFile>?> pick() async => next;
}

MenuImportFile fakeFile(String name, {int bytes = 2048}) =>
    MenuImportFile(name: name, bytes: Uint8List(bytes));

/// Menu import in memory. Tests move the import through its states with
/// [set], as the trigger would.
class FakeMenuImportRepository implements MenuImportRepository {
  final imports = <String, MenuImport>{};
  final uploads = <String>[];
  final processed = <List<String>>[];
  final commits = <List<CommitCategory>>[];

  /// The tags sent with each commit (M15).
  final commitTags = <List<ImportedTag>>[];
  final discarded = <String>[];
  Object? nextError;
  var _n = 0;

  final _changes = StreamController<void>.broadcast();

  void set(MenuImport imp) {
    imports[imp.id] = imp;
    _changes.add(null);
  }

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
  Future<String> start(String restaurantId) async {
    _maybeThrow();
    final id = 'imp${++_n}';
    set(
      MenuImport(
        id: id,
        status: MenuImportStatus.uploading,
        createdAt: DateTime.utc(2026, 11, 29, 6, _n),
      ),
    );
    return id;
  }

  @override
  Future<void> upload(
    String restaurantId,
    String importId,
    String name,
    MenuImportFile file,
  ) async {
    _maybeThrow();
    uploads.add('$importId/$name:${file.contentType}');
  }

  @override
  Future<void> process(
    String restaurantId,
    String importId,
    List<String> names,
  ) async {
    _maybeThrow();
    processed.add(names);
    set(
      MenuImport(
        id: importId,
        status: MenuImportStatus.queued,
        fileNames: names,
        createdAt: imports[importId]?.createdAt,
      ),
    );
  }

  @override
  Stream<MenuImport?> watch(String restaurantId, String importId) =>
      _watch(() => imports[importId]);

  @override
  Stream<MenuImport?> watchLatest(String restaurantId) => _watch(() {
    final all = imports.values.toList()
      ..sort(
        (a, b) =>
            (b.createdAt ?? DateTime(0)).compareTo(a.createdAt ?? DateTime(0)),
      );
    return all.firstOrNull;
  });

  @override
  Future<List<String>> commit(
    String restaurantId,
    String importId,
    List<CommitCategory> categories, {
    List<ImportedTag> tags = const [],
  }) async {
    _maybeThrow();
    commits.add(categories);
    commitTags.add(tags);
    final ids = [
      for (final (ci, c) in categories.indexed)
        for (var i = 0; i < c.dishes.length; i++) 'new_${ci}_$i',
    ];
    final old = imports[importId]!;
    set(
      MenuImport(
        id: importId,
        status: MenuImportStatus.committed,
        fileNames: old.fileNames,
        createdAt: old.createdAt,
      ),
    );
    return ids;
  }

  @override
  Future<void> discard(String restaurantId, String importId) async {
    _maybeThrow();
    discarded.add(importId);
    final old = imports[importId]!;
    set(
      MenuImport(
        id: importId,
        status: MenuImportStatus.discarded,
        createdAt: old.createdAt,
      ),
    );
  }

  @override
  Future<String> fileUrl(
    String restaurantId,
    String importId,
    String name,
  ) async => 'https://img.test/$importId/$name';
}
