import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:core/core.dart';
import 'package:file_picker/file_picker.dart';
import 'package:firebase_storage/firebase_storage.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../restaurant/data/restaurant_repository.dart';

/// Limits shared with `IMPORT_LIMITS` in `functions/src/ai/menuImport.ts`.
abstract final class MenuImportLimits {
  static const maxFiles = 10;
  static const maxFileBytes = 10 * 1024 * 1024;
  static const extensions = ['jpg', 'jpeg', 'png', 'webp', 'pdf'];
}

/// A photo or PDF the owner picked.
@immutable
class MenuImportFile {
  const MenuImportFile({required this.name, required this.bytes});

  /// The name on the device (shown only; uploads get a generated name).
  final String name;
  final Uint8List bytes;

  String get extension {
    final dot = name.lastIndexOf('.');
    final ext = dot < 0 ? '' : name.substring(dot + 1).toLowerCase();
    return ext == 'jpeg' ? 'jpg' : ext;
  }

  bool get isPdf => extension == 'pdf';

  String get contentType => switch (extension) {
    'png' => 'image/png',
    'webp' => 'image/webp',
    'pdf' => 'application/pdf',
    _ => 'image/jpeg',
  };
}

enum MenuImportStatus {
  uploading,
  queued,
  processing,
  readyForReview,
  committed,
  failed,
  discarded;

  static MenuImportStatus fromWire(Object? v) => switch (v) {
    'uploading' => uploading,
    'queued' => queued,
    'processing' => processing,
    'ready_for_review' => readyForReview,
    'committed' => committed,
    'discarded' => discarded,
    _ => failed,
  };

  bool get isWorking => this == queued || this == processing;
}

enum ImportConfidence { high, medium, low }

/// One dish as read from the menu (`result.categories[].items[]`).
@immutable
class ImportedDish {
  const ImportedDish({
    required this.key,
    required this.name,
    this.description = '',
    this.priceMinor,
    this.dietaryLabelId,
    this.confidence = ImportConfidence.high,
    this.page = 0,
    this.duplicateOfItemId,
    this.tagKeys = const [],
    this.group,
    this.variant = '',
  });

  factory ImportedDish.fromMap(Map<Object?, Object?> m) => ImportedDish(
    key: m['key'] as String? ?? '',
    name: m['name'] as String? ?? '',
    description: m['description'] as String? ?? '',
    priceMinor: m['priceMinor'] is int ? m['priceMinor'] as int : null,
    dietaryLabelId: m['dietaryLabelId'] as String?,
    confidence:
        ImportConfidence.values.asNameMap()[m['confidence']] ??
        ImportConfidence.medium,
    page: m['page'] is int ? m['page'] as int : 0,
    duplicateOfItemId: m['duplicateOfItemId'] as String?,
    tagKeys: [
      for (final k in (m['tagKeys'] as List?) ?? const [])
        if (k is String) k,
    ],
    group: m['group'] as String?,
    variant: m['variant'] as String? ?? '',
  );

  final String key;
  final String name;
  final String description;
  final int? priceMinor;
  final String? dietaryLabelId;
  final ImportConfidence confidence;

  /// Index into [MenuImport.pages].
  final int page;
  final String? duplicateOfItemId;

  /// Keys into [MenuImport.tags] (M15).
  final List<String> tagKeys;

  /// Dishes read from the versions of one printed dish (Half / Full, Veg /
  /// Chicken) share a group; null otherwise.
  final String? group;

  /// The version's label as printed ("Veg", "Half"), or empty.
  final String variant;
}

/// What the reader is doing while an import is `processing`.
enum ImportStage { waiting, preparing, reading, organizing }

/// `menuImports/{id}.progress`, written by Functions while reading.
@immutable
class MenuImportProgress {
  const MenuImportProgress({
    this.stage = ImportStage.waiting,
    this.pagesTotal = 0,
    this.pagesDone = 0,
  });

  factory MenuImportProgress.fromMap(Object? v) {
    if (v is! Map) return const MenuImportProgress();
    int n(Object? x) => x is int ? x : 0;
    return MenuImportProgress(
      stage: switch (v['stage']) {
        'preparing' => ImportStage.preparing,
        'reading' => ImportStage.reading,
        'organizing' => ImportStage.organizing,
        _ => ImportStage.waiting,
      },
      pagesTotal: n(v['pagesTotal']),
      pagesDone: n(v['pagesDone']).clamp(0, n(v['pagesTotal'])),
    );
  }

  final ImportStage stage;
  final int pagesTotal;
  final int pagesDone;
}

/// A tag the import proposes (M15): an existing platform or restaurant tag,
/// or a new restaurant tag created only when the owner confirms.
@immutable
class ImportedTag {
  const ImportedTag({
    required this.key,
    required this.name,
    this.existingTagId,
    this.platform = false,
  });

  factory ImportedTag.fromMap(Map<Object?, Object?> m) => ImportedTag(
    key: m['key'] as String? ?? '',
    name: m['name'] as String? ?? '',
    existingTagId: m['existingTagId'] as String?,
    platform: m['platform'] == true,
  );

  final String key;
  final String name;
  final String? existingTagId;
  final bool platform;

  bool get isNew => existingTagId == null;

  Map<String, Object?> toJson() => {
    'key': key,
    'name': name,
    'existingTagId': existingTagId,
  };
}

@immutable
class ImportedCategory {
  const ImportedCategory({
    required this.key,
    required this.name,
    this.description = '',
    this.existingCategoryId,
    this.dishes = const [],
  });

  factory ImportedCategory.fromMap(Map<Object?, Object?> m) => ImportedCategory(
    key: m['key'] as String? ?? '',
    name: m['name'] as String? ?? '',
    description: m['description'] as String? ?? '',
    existingCategoryId: m['existingCategoryId'] as String?,
    dishes: [
      for (final i in (m['items'] as List?) ?? const [])
        if (i is Map) ImportedDish.fromMap(i),
    ],
  );

  final String key;
  final String name;
  final String description;
  final String? existingCategoryId;
  final List<ImportedDish> dishes;
}

/// `restaurants/{rid}/menuImports/{id}` (written only by Functions).
@immutable
class MenuImport {
  const MenuImport({
    required this.id,
    required this.status,
    this.fileNames = const [],
    this.pages = const [],
    this.categories = const [],
    this.tags = const [],
    this.organized = false,
    this.warnings = const [],
    this.detectedCurrency = '',
    this.error,
    this.createdAt,
    this.progress = const MenuImportProgress(),
  });

  factory MenuImport.fromMap(String id, Map<String, dynamic> d) {
    final r = d['result'];
    final result = r is Map ? r : const {};
    return MenuImport(
      id: id,
      status: MenuImportStatus.fromWire(d['status']),
      fileNames: [
        for (final f in (d['files'] as List?) ?? const [])
          if (f is Map && f['name'] is String) f['name'] as String,
      ],
      pages: [
        for (final p in (result['pages'] as List?) ?? const [])
          if (p is int) p,
      ],
      categories: [
        for (final c in (result['categories'] as List?) ?? const [])
          if (c is Map) ImportedCategory.fromMap(c),
      ],
      tags: [
        for (final t in (result['tags'] as List?) ?? const [])
          if (t is Map) ImportedTag.fromMap(t),
      ],
      organized: result['organized'] == true,
      warnings: [
        for (final w in (result['warnings'] as List?) ?? const [])
          if (w is String) w,
      ],
      detectedCurrency: result['detectedCurrency'] as String? ?? '',
      error: d['error'] as String?,
      createdAt: d['createdAt'] is Timestamp
          ? (d['createdAt'] as Timestamp).toDate()
          : null,
      progress: MenuImportProgress.fromMap(d['progress']),
    );
  }

  /// Live reading progress (only meaningful while [MenuImportStatus.isWorking]).
  final MenuImportProgress progress;

  final String id;
  final MenuImportStatus status;

  /// Uploaded file names, in order.
  final List<String> fileNames;

  /// For each page read, the index of its file in [fileNames].
  final List<int> pages;
  final List<ImportedCategory> categories;

  /// Tags used by the dishes' [ImportedDish.tagKeys] (M15).
  final List<ImportedTag> tags;

  /// True when Claude regrouped the dishes into logical categories (M15).
  final bool organized;
  final List<String> warnings;
  final String detectedCurrency;

  /// Why it failed: an app error code or `nothing-found`, `no-readable-page`.
  final String? error;
  final DateTime? createdAt;

  int get dishCount => categories.fold(0, (n, c) => n + c.dishes.length);

  /// The file a page came from, or null.
  String? fileOfPage(int page) =>
      page >= 0 && page < pages.length && pages[page] < fileNames.length
      ? fileNames[pages[page]]
      : null;
}

/// A dish the owner keeps, as sent to `commitMenuImport`.
@immutable
class CommitDish {
  const CommitDish({
    required this.name,
    required this.priceMinor,
    required this.dietaryLabelId,
    this.description = '',
    this.tagKeys = const [],
  });

  final String name;
  final String description;
  final int priceMinor;
  final String dietaryLabelId;

  /// Keys into the commit's tags (M15).
  final List<String> tagKeys;

  Map<String, Object?> toJson() => {
    'name': name,
    'description': description,
    'priceMinor': priceMinor,
    'dietaryLabelId': dietaryLabelId,
    'tagKeys': tagKeys,
  };
}

@immutable
class CommitCategory {
  const CommitCategory({
    required this.name,
    required this.dishes,
    this.description = '',
    this.existingCategoryId,
  });

  final String name;
  final String description;
  final String? existingCategoryId;
  final List<CommitDish> dishes;

  Map<String, Object?> toJson() => {
    'name': name,
    'description': description,
    'existingCategoryId': existingCategoryId,
    'items': [for (final d in dishes) d.toJson()],
  };
}

/// Menu import (M14, Feature 3). Files go to Storage; Functions read them
/// with Claude and write the import document; the owner reviews and
/// commits.
abstract class MenuImportRepository {
  /// `startMenuImport`: returns the new import id.
  Future<String> start(String restaurantId);

  /// Uploads one file as `name` (generated, for example `p1.jpg`).
  Future<void> upload(
    String restaurantId,
    String importId,
    String name,
    MenuImportFile file,
  );

  /// `processMenuImport`.
  Future<void> process(
    String restaurantId,
    String importId,
    List<String> names,
  );

  Stream<MenuImport?> watch(String restaurantId, String importId);

  /// The most recent import, or null.
  Stream<MenuImport?> watchLatest(String restaurantId);

  /// `commitMenuImport`: returns the new item ids. [tags] are the tags the
  /// dishes use (M15); new ones are created in the same transaction.
  Future<List<String>> commit(
    String restaurantId,
    String importId,
    List<CommitCategory> categories, {
    List<ImportedTag> tags = const [],
  });

  /// `discardMenuImport`.
  Future<void> discard(String restaurantId, String importId);

  /// A download URL for an uploaded photo (owner-readable in the rules).
  Future<String> fileUrl(String restaurantId, String importId, String name);
}

class FirebaseMenuImportRepository implements MenuImportRepository {
  FirebaseMenuImportRepository(this._db, this._storage);

  final FirebaseFirestore _db;
  final FirebaseStorage _storage;

  CollectionReference<Map<String, dynamic>> _col(String rid) =>
      _db.collection('restaurants/$rid/menuImports');

  Reference _file(String rid, String id, String name) =>
      _storage.ref('restaurants/$rid/menu-imports/$id/$name');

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
  Future<String> start(String restaurantId) async =>
      (await _call('startMenuImport', {
            'restaurantId': restaurantId,
          }))['importId']!
          as String;

  @override
  Future<void> upload(
    String restaurantId,
    String importId,
    String name,
    MenuImportFile file,
  ) async {
    await _file(
      restaurantId,
      importId,
      name,
    ).putData(file.bytes, SettableMetadata(contentType: file.contentType));
  }

  @override
  Future<void> process(
    String restaurantId,
    String importId,
    List<String> names,
  ) => _call('processMenuImport', {
    'restaurantId': restaurantId,
    'importId': importId,
    'files': names,
  });

  @override
  Stream<MenuImport?> watch(String restaurantId, String importId) =>
      _col(restaurantId)
          .doc(importId)
          .snapshots()
          .map((d) => d.exists ? MenuImport.fromMap(d.id, d.data()!) : null);

  @override
  Stream<MenuImport?> watchLatest(String restaurantId) => _col(restaurantId)
      .orderBy('createdAt', descending: true)
      .limit(1)
      .snapshots()
      .map(
        (s) => s.docs.isEmpty
            ? null
            : MenuImport.fromMap(s.docs.first.id, s.docs.first.data()),
      );

  @override
  Future<List<String>> commit(
    String restaurantId,
    String importId,
    List<CommitCategory> categories, {
    List<ImportedTag> tags = const [],
  }) async {
    final r = await _call('commitMenuImport', {
      'restaurantId': restaurantId,
      'importId': importId,
      'categories': [for (final c in categories) c.toJson()],
      'tags': [for (final t in tags) t.toJson()],
    });
    return [for (final id in (r['itemIds'] as List?) ?? const []) id as String];
  }

  @override
  Future<void> discard(String restaurantId, String importId) => _call(
    'discardMenuImport',
    {'restaurantId': restaurantId, 'importId': importId},
  );

  @override
  Future<String> fileUrl(String restaurantId, String importId, String name) =>
      _file(restaurantId, importId, name).getDownloadURL();
}

/// Picks photos or a PDF (tests pass a fake).
abstract class MenuImportFilePicker {
  /// Null when cancelled.
  Future<List<MenuImportFile>?> pick();
}

class DeviceMenuImportFilePicker implements MenuImportFilePicker {
  @override
  Future<List<MenuImportFile>?> pick() async {
    final result = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: MenuImportLimits.extensions,
      allowMultiple: true,
      withData: true,
    );
    if (result == null) return null;
    return [
      for (final f in result.files)
        if (f.bytes != null) MenuImportFile(name: f.name, bytes: f.bytes!),
    ];
  }
}

final menuImportRepositoryProvider = Provider<MenuImportRepository>(
  (ref) => FirebaseMenuImportRepository(
    FirebaseFirestore.instance,
    FirebaseStorage.instance,
  ),
);

final menuImportFilePickerProvider = Provider<MenuImportFilePicker>(
  (ref) => DeviceMenuImportFilePicker(),
);

final menuImportAccessProvider = Provider<AiAccess>((ref) {
  final r = ref.watch(currentRestaurantProvider).value;
  return r == null
      ? const AiAccess(enabled: false, dailyLimit: 0)
      : AiAccess.of(r, AiFeature.menuImport);
});

final menuImportProvider = StreamProvider.family<MenuImport?, String>((
  ref,
  id,
) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(null);
  return ref.watch(menuImportRepositoryProvider).watch(rid, id);
});

final latestMenuImportProvider = StreamProvider<MenuImport?>((ref) {
  final rid = ref.watch(currentRestaurantIdProvider);
  if (rid == null) return Stream.value(null);
  return ref.watch(menuImportRepositoryProvider).watchLatest(rid);
});
