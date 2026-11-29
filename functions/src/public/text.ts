/**
 * Customer-facing words of the public menu (FRD §6.3: English in the MVP;
 * Tamil and Arabic added with M14 for translated menus).
 *
 * Every string the public pages show lives here, never inline in a
 * template, so adding a language means adding one more object of the same
 * shape and choosing it by locale in {@link menuText}.
 */
export const MENU_TEXT_EN = {
  menu: "Menu",
  titleSuffix: "Menu | EazySuvai",
  skip: "Skip to menu",
  categories: "Categories",
  featured: "Featured",
  soldOut: "Currently unavailable",
  more: "more",
  less: "less",
  close: "Close",
  enlarge: "Enlarge photo of",
  poweredBy: "Powered by EazySuvai",
  privacy: "Privacy",
  terms: "Terms",
  previewBanner: "Preview – this is your unpublished draft. Customers can't see it yet.",
  empty: "This menu has no items yet.",
  /** Filter bar (dietary labels and tags). */
  filters: "Filter dishes",
  clearFilters: "Clear filters",
  noMatch: "No dishes match these filters.",
  /** Announced to screen readers after a filter change: `{count}` is filled in. */
  shown: "Dishes shown: {count}",
  /** Meta description when the owner wrote none: `{name}` and `{place}` are filled in. */
  defaultDescription: "See the menu of {name}{place}: dishes, prices and opening hours.",
  /** Label of the language switcher (M14). */
  language: "Language",
  states: {
    comingSoonTitle: "Menu coming soon",
    comingSoonBody: "{name} is getting its menu ready. Please check back soon.",
    unavailableTitle: "Menu temporarily unavailable",
    unavailableBody: "The menu of {name} can't be shown right now. Please try again later.",
    goneTitle: "Menu no longer available",
    goneBody: "This menu is no longer available.",
    notFoundTitle: "Menu not found",
    notFoundBody: "We couldn't find a menu at this address. Check the link or scan the QR code again.",
    errorTitle: "Something went wrong",
    errorBody: "We couldn't load this menu. Please try again in a moment.",
    retry: "Try again",
    /** Used for {name} when the restaurant has no name. */
    someRestaurant: "This restaurant",
    someRestaurantLower: "this restaurant",
  },
};

export type MenuText = typeof MENU_TEXT_EN;

/**
 * Tamil (M14). Machine-assisted; a native speaker reviews it before launch
 * (docs/AI_FEATURES.md). The state pages stay in English: they are shown
 * before a language can be chosen.
 */
export const MENU_TEXT_TA: MenuText = {
  menu: "மெனு",
  titleSuffix: "மெனு | EazySuvai",
  skip: "மெனுவுக்குச் செல்லவும்",
  categories: "வகைகள்",
  featured: "சிறப்பு உணவுகள்",
  soldOut: "தற்போது கிடைக்காது",
  more: "மேலும்",
  less: "குறைவாக",
  close: "மூடு",
  enlarge: "படத்தைப் பெரிதாக்கு:",
  poweredBy: "EazySuvai மூலம் இயங்குகிறது",
  privacy: "தனியுரிமை",
  terms: "விதிமுறைகள்",
  previewBanner: "முன்னோட்டம் – இது வெளியிடப்படாத வரைவு. வாடிக்கையாளர்கள் இன்னும் இதைப் பார்க்க முடியாது.",
  empty: "இந்த மெனுவில் இன்னும் உணவுகள் இல்லை.",
  filters: "உணவுகளை வடிகட்டு",
  clearFilters: "வடிகட்டிகளை நீக்கு",
  noMatch: "இந்த வடிகட்டிகளுக்குப் பொருந்தும் உணவுகள் இல்லை.",
  shown: "காட்டப்படும் உணவுகள்: {count}",
  defaultDescription: MENU_TEXT_EN.defaultDescription,
  language: "மொழி",
  states: MENU_TEXT_EN.states,
};

/** Arabic (M14), shown right to left. Reviewed like the Tamil. */
export const MENU_TEXT_AR: MenuText = {
  menu: "قائمة الطعام",
  titleSuffix: "قائمة الطعام | EazySuvai",
  skip: "انتقل إلى القائمة",
  categories: "الأقسام",
  featured: "أطباق مميزة",
  soldOut: "غير متوفر حالياً",
  more: "المزيد",
  less: "أقل",
  close: "إغلاق",
  enlarge: "تكبير صورة",
  poweredBy: "مدعوم من EazySuvai",
  privacy: "الخصوصية",
  terms: "الشروط",
  previewBanner: "معاينة – هذه مسودتك غير المنشورة. لا يمكن للعملاء رؤيتها بعد.",
  empty: "لا توجد أطباق في هذه القائمة بعد.",
  filters: "تصفية الأطباق",
  clearFilters: "مسح التصفية",
  noMatch: "لا توجد أطباق تطابق هذه التصفية.",
  shown: "الأطباق المعروضة: {count}",
  defaultDescription: MENU_TEXT_EN.defaultDescription,
  language: "اللغة",
  states: MENU_TEXT_EN.states,
};

/** Each language's own name, for the switcher. */
export const LANGUAGE_NAMES: Readonly<Record<"en" | "ta" | "ar", string>> = {
  en: "English",
  ta: "தமிழ்",
  ar: "العربية",
};

/** Right-to-left languages. */
export const RTL_LANGUAGES: ReadonlySet<string> = new Set(["ar"]);

/** Bundles by language subtag. */
const TEXTS: Record<string, MenuText> = { en: MENU_TEXT_EN, ta: MENU_TEXT_TA, ar: MENU_TEXT_AR };

/**
 * The words for the chosen menu language (M14), else the restaurant's
 * locale. Unknown languages fall back to English.
 *
 * @param locale BCP 47 locale of the restaurant, for example `en-IN`.
 * @param lang The language the customer chose (`?lang=`), if any.
 * @return The text bundle.
 */
export function menuText(locale?: string, lang?: string): MenuText {
  if (lang && TEXTS[lang]) return TEXTS[lang];
  return TEXTS[(locale ?? "en").split("-")[0]] ?? MENU_TEXT_EN;
}

/** Fills `{key}` placeholders. Values are plain text; escape the result when it goes into HTML. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k] : m));
}
