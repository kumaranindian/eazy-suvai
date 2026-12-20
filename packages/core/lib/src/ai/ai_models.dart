import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/widgets.dart';

import '../restaurant/restaurant.dart';

/// The AI features (M14). Wire names match `AiFeature` in
/// `functions/src/ai/config.ts`.
enum AiFeature { descriptions, menuImport, chat, images }

/// `restaurants/{rid}.aiOverrides`: a platform admin's per-restaurant
/// override of the plan's AI flags and daily quotas (audited). Null fields
/// fall back to the plan.
@immutable
class AiOverrides {
  const AiOverrides({
    this.descriptions,
    this.menuImport,
    this.chat,
    this.dailyDescriptions,
    this.dailyImports,
    this.dailyChat,
    this.images,
    this.dailyImages,
  });

  factory AiOverrides.fromMap(Object? map) {
    if (map is! Map) return const AiOverrides();
    bool? flag(String k) => map[k] is bool ? map[k] as bool : null;
    int? quota(String k) =>
        map[k] is int && (map[k] as int) >= 0 ? map[k] as int : null;
    return AiOverrides(
      descriptions: flag('descriptions'),
      menuImport: flag('menuImport'),
      chat: flag('chat'),
      dailyDescriptions: quota('dailyDescriptions'),
      dailyImports: quota('dailyImports'),
      dailyChat: quota('dailyChat'),
      images: flag('images'),
      dailyImages: quota('dailyImages'),
    );
  }

  final bool? descriptions;
  final bool? menuImport;
  final bool? chat;
  final int? dailyDescriptions;
  final int? dailyImports;
  final int? dailyChat;

  /// M15: dish illustrations.
  final bool? images;
  final int? dailyImages;

  bool get isEmpty =>
      descriptions == null &&
      menuImport == null &&
      chat == null &&
      dailyDescriptions == null &&
      dailyImports == null &&
      dailyChat == null &&
      images == null &&
      dailyImages == null;

  /// The map sent to `setAiOverrides`; nulls clear an override.
  Map<String, Object?> toJson() => {
    'descriptions': descriptions,
    'menuImport': menuImport,
    'chat': chat,
    'dailyDescriptions': dailyDescriptions,
    'dailyImports': dailyImports,
    'dailyChat': dailyChat,
    'images': images,
    'dailyImages': dailyImages,
  };

  @override
  bool operator ==(Object other) =>
      other is AiOverrides &&
      other.descriptions == descriptions &&
      other.menuImport == menuImport &&
      other.chat == chat &&
      other.dailyDescriptions == dailyDescriptions &&
      other.dailyImports == dailyImports &&
      other.dailyChat == dailyChat &&
      other.images == images &&
      other.dailyImages == dailyImages;

  @override
  int get hashCode => Object.hash(
    descriptions,
    menuImport,
    chat,
    dailyDescriptions,
    dailyImports,
    dailyChat,
    images,
    dailyImages,
  );
}

/// Whether a feature is on for a restaurant and its daily quota: the admin
/// override, then the plan (mirrors `aiAccessFor` in Functions, which is the
/// one that decides; this only hides buttons that would be refused).
@immutable
class AiAccess {
  const AiAccess({required this.enabled, required this.dailyLimit});

  factory AiAccess.of(Restaurant restaurant, AiFeature feature) {
    final o = restaurant.aiOverrides;
    final p = restaurant.planFeatures;
    return switch (feature) {
      AiFeature.descriptions => AiAccess(
        enabled: o.descriptions ?? p.aiDescriptions,
        dailyLimit: o.dailyDescriptions ?? p.aiDailyDescriptions,
      ),
      AiFeature.menuImport => AiAccess(
        enabled: o.menuImport ?? p.aiMenuImport,
        dailyLimit: o.dailyImports ?? p.aiDailyImports,
      ),
      AiFeature.chat => AiAccess(
        enabled: o.chat ?? p.aiChat,
        dailyLimit: o.dailyChat ?? p.aiDailyChat,
      ),
      AiFeature.images => AiAccess(
        enabled: o.images ?? p.aiImages,
        dailyLimit: o.dailyImages ?? p.aiDailyImages,
      ),
    };
  }

  final bool enabled;
  final int dailyLimit;
}

/// Languages of AI descriptions and of the public menu switcher.
enum MenuLanguage {
  en('en', TextDirection.ltr),
  ta('ta', TextDirection.ltr),
  ar('ar', TextDirection.rtl);

  const MenuLanguage(this.wire, this.direction);

  final String wire;
  final TextDirection direction;

  /// The language's own name, as the public menu shows it.
  String get nativeName => switch (this) {
    MenuLanguage.en => 'English',
    MenuLanguage.ta => 'தமிழ்',
    MenuLanguage.ar => 'العربية',
  };

  /// The `Locale` for text fields (keyboard and shaping hints).
  Locale get locale => Locale(wire);

  static MenuLanguage? fromWire(Object? v) =>
      MenuLanguage.values.where((l) => l.wire == v).firstOrNull;
}

/// The writing style of a description (`DESCRIPTION_TONES` in Functions).
enum DescriptionTone {
  classic,
  premium,
  casual;

  static DescriptionTone fromWire(Object? v) =>
      DescriptionTone.values.asNameMap()[v] ?? DescriptionTone.classic;
}

/// `SPICE_LEVELS` in Functions.
enum SpiceLevel { none, mild, medium, hot }

/// Facts the owner may add before generating (all optional).
@immutable
class DescriptionFacts {
  const DescriptionFacts({this.ingredients, this.cuisine, this.spiceLevel});

  final String? ingredients;
  final String? cuisine;
  final SpiceLevel? spiceLevel;

  Map<String, Object?> toJson() => {
    if (ingredients?.trim().isNotEmpty ?? false)
      'ingredients': ingredients!.trim(),
    if (cuisine?.trim().isNotEmpty ?? false) 'cuisine': cuisine!.trim(),
    'spiceLevel': ?spiceLevel?.name,
  };
}

enum AiDraftStatus {
  draft,
  approved,
  edited,
  discarded;

  static AiDraftStatus fromWire(Object? v) =>
      AiDraftStatus.values.asNameMap()[v] ?? AiDraftStatus.discarded;
}

DateTime? _time(Object? v) =>
    v is Timestamp ? v.toDate() : (v is DateTime ? v : null);

/// `restaurants/{rid}/aiDescriptions/{iid}`: what Claude wrote for one dish,
/// waiting for the owner (written only by Functions).
@immutable
class AiDescriptionDraft {
  const AiDescriptionDraft({
    required this.itemId,
    required this.status,
    required this.languages,
    required this.text,
    this.tone = DescriptionTone.classic,
    this.generatedAt,
    this.promptVersion = '',
    this.batchId,
  });

  factory AiDescriptionDraft.fromMap(String itemId, Map<String, dynamic> d) {
    final languages = [
      for (final l in (d['languages'] as List?) ?? const [])
        ?MenuLanguage.fromWire(l),
    ];
    return AiDescriptionDraft(
      itemId: itemId,
      status: AiDraftStatus.fromWire(d['status']),
      languages: languages,
      text: {
        for (final l in languages)
          if (d[l.wire] is String) l: d[l.wire] as String,
      },
      tone: DescriptionTone.fromWire(d['tone']),
      generatedAt: _time(d['generatedAt']),
      promptVersion: d['promptVersion'] as String? ?? '',
      batchId: d['batchId'] as String?,
    );
  }

  final String itemId;
  final AiDraftStatus status;
  final List<MenuLanguage> languages;
  final Map<MenuLanguage, String> text;
  final DescriptionTone tone;
  final DateTime? generatedAt;
  final String promptVersion;
  final String? batchId;

  bool get isPending => status == AiDraftStatus.draft;
}

/// `restaurants/{rid}/translations/{iid}`: approved Tamil and Arabic, valid
/// for the English text they were approved with ([forText]).
@immutable
class ItemTranslation {
  const ItemTranslation({
    required this.itemId,
    required this.description,
    this.forText = '',
    this.fromOwner = false,
  });

  factory ItemTranslation.fromMap(String itemId, Map<String, dynamic> d) {
    final desc = d['description'];
    return ItemTranslation(
      itemId: itemId,
      description: {
        if (desc is Map)
          for (final l in const [MenuLanguage.ta, MenuLanguage.ar])
            if (desc[l.wire] is String && (desc[l.wire] as String).isNotEmpty)
              l: desc[l.wire] as String,
      },
      forText: d['forText'] as String? ?? '',
      fromOwner: d['source'] == 'owner',
    );
  }

  final String itemId;
  final Map<MenuLanguage, String> description;
  final String forText;
  final bool fromOwner;

  /// Whether the translations still match [english] (the item's current
  /// description). The server publishes them only then.
  bool isCurrentFor(String english) => forText.trim() == english.trim();
}

enum AiBatchStatus {
  submitting,
  inProgress,
  processing,
  ended,
  failed;

  static AiBatchStatus fromWire(Object? v) => switch (v) {
    'submitting' => AiBatchStatus.submitting,
    'in_progress' => AiBatchStatus.inProgress,
    'processing' => AiBatchStatus.processing,
    'ended' => AiBatchStatus.ended,
    _ => AiBatchStatus.failed,
  };

  bool get isOpen =>
      this == submitting || this == inProgress || this == processing;
}

/// `restaurants/{rid}/aiBatches/{id}`: a bulk description run sent to the
/// Message Batches API (over 20 dishes).
@immutable
class AiBatch {
  const AiBatch({
    required this.id,
    required this.status,
    required this.total,
    this.succeeded = 0,
    this.failed = 0,
    this.processing,
    this.submittedAt,
    this.endedAt,
  });

  factory AiBatch.fromMap(String id, Map<String, dynamic> d) {
    final c = d['counts'];
    int n(String k) => c is Map && c[k] is int ? c[k] as int : 0;
    return AiBatch(
      id: id,
      status: AiBatchStatus.fromWire(d['status']),
      total: n('total'),
      succeeded: n('succeeded'),
      failed: n('failed'),
      processing: c is Map && c['processing'] is int
          ? c['processing'] as int
          : null,
      submittedAt: _time(d['submittedAt']),
      endedAt: _time(d['endedAt']),
    );
  }

  final String id;
  final AiBatchStatus status;
  final int total;
  final int succeeded;
  final int failed;

  /// Requests the API is still working on (while open).
  final int? processing;
  final DateTime? submittedAt;
  final DateTime? endedAt;

  /// Dishes done so far, for a progress bar.
  int get done => status.isOpen
      ? (processing == null ? 0 : (total - processing!).clamp(0, total))
      : succeeded + failed;
}

/// The outcome of `generateDescriptionsForMenu`.
sealed class BulkDescriptionResult {
  const BulkDescriptionResult();

  factory BulkDescriptionResult.fromJson(Map<Object?, Object?> j) {
    final count = j['count'] is int ? j['count'] as int : 0;
    final skipped = j['skipped'] is int ? j['skipped'] as int : 0;
    return switch (j['mode']) {
      'sync' => BulkDone(
        count: count,
        succeeded: (j['succeeded'] as List?)?.length ?? 0,
        failed: (j['failed'] as List?)?.length ?? 0,
        skipped: skipped,
      ),
      'batch' => BulkQueued(
        count: count,
        batchId: j['batchId'] as String,
        skipped: skipped,
      ),
      _ => const BulkNothing(),
    };
  }
}

class BulkNothing extends BulkDescriptionResult {
  const BulkNothing();
}

class BulkDone extends BulkDescriptionResult {
  const BulkDone({
    required this.count,
    required this.succeeded,
    required this.failed,
    this.skipped = 0,
  });
  final int count;
  final int succeeded;
  final int failed;

  /// Dishes left out because today's AI quota ran out.
  final int skipped;
}

class BulkQueued extends BulkDescriptionResult {
  const BulkQueued({
    required this.count,
    required this.batchId,
    this.skipped = 0,
  });
  final int count;
  final String batchId;

  /// Dishes left out because today's AI quota ran out.
  final int skipped;
}

/// Status of a dish illustration (M15).
enum AiImageStatus {
  queued,
  drawing,
  draft,
  approved,
  discarded,
  failed;

  static AiImageStatus fromWire(Object? v) =>
      AiImageStatus.values.asNameMap()[v] ?? AiImageStatus.failed;

  /// Claude is still on it.
  bool get isBusy => this == queued || this == drawing;
}

/// `restaurants/{rid}/aiImages/{iid}`: the illustration Claude drew for a
/// dish, waiting for the owner (written only by Functions, M15). [path] is
/// the draft PNG in Storage (owner-readable); a failed redraw keeps the
/// earlier draft's path.
@immutable
class DishIllustration {
  const DishIllustration({
    required this.itemId,
    required this.status,
    this.path,
    this.error,
    this.generatedAt,
    this.jobId,
  });

  factory DishIllustration.fromMap(String itemId, Map<String, dynamic> d) =>
      DishIllustration(
        itemId: itemId,
        status: AiImageStatus.fromWire(d['status']),
        path: d['path'] as String?,
        error: d['error'] as String?,
        generatedAt: _time(d['generatedAt']),
        jobId: d['jobId'] as String?,
      );

  final String itemId;
  final AiImageStatus status;
  final String? path;
  final String? error;
  final DateTime? generatedAt;
  final String? jobId;

  /// A drawing the owner can approve or discard.
  bool get canReview =>
      path != null &&
      (status == AiImageStatus.draft || status == AiImageStatus.failed);
}

/// `restaurants/{rid}/aiImageJobs/{id}`: progress of one "draw
/// illustrations" request (M15).
@immutable
class AiImageJob {
  const AiImageJob({
    required this.id,
    required this.total,
    this.done = 0,
    this.failed = 0,
    this.createdAt,
  });

  factory AiImageJob.fromMap(String id, Map<String, dynamic> d) {
    final c = d['counts'];
    int n(String k) => c is Map && c[k] is int ? c[k] as int : 0;
    return AiImageJob(
      id: id,
      total: n('total'),
      done: n('done'),
      failed: n('failed'),
      createdAt: _time(d['createdAt']),
    );
  }

  final String id;
  final int total;
  final int done;
  final int failed;
  final DateTime? createdAt;

  int get finished => (done + failed).clamp(0, total);
  bool get isRunning => finished < total;
}
