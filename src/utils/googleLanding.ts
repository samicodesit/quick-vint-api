// Persisted browser and extension identifiers. Append only. Never reuse an ID.
export const GOOGLE_LANDING_PAGES: Readonly<Record<string, number>> = {
  "/": 1,
  "/it/vinted-photo-to-listing": 2,
  "/ai-model-photos": 3,
  "/blog": 4,
  "/blog/ai-model-photos-vinted": 5,
  "/blog/batch-generate-vinted-listings": 6,
  "/blog/fastest-way-to-sell-many-items-at-once": 7,
  "/blog/how-to-sell-faster-on-vinted": 8,
  "/blog/how-to-sell-on-vinted": 9,
  "/blog/how-to-write-vinted-descriptions-that-sell": 10,
  "/blog/model-photos-four-listings": 11,
  "/blog/sell-unwanted-christmas-gifts-on-vinted": 12,
  "/blog/vinted-photos-that-sell": 13,
  "/blog/what-is-vinted-how-it-works": 14,
  "/blog/why-are-my-vinted-items-not-selling": 15,
  "/de/": 16,
  "/de/ai-model-photos": 17,
  "/de/blog": 18,
  "/de/blog/ai-model-photos-vinted": 19,
  "/de/blog/auf-vinted-schneller-verkaufen": 20,
  "/de/blog/auf-vinted-verkaufen": 21,
  "/de/blog/model-photos-four-listings": 22,
  "/de/blog/ungewollte-weihnachtsgeschenke-auf-vinted-verkaufen": 23,
  "/de/blog/viele-artikel-auf-vinted-schnell-verkaufen": 24,
  "/de/blog/vinted-angebote-im-batch-erstellen": 25,
  "/de/blog/vinted-beschreibungen-die-verkaufen": 26,
  "/de/blog/vinted-fotos-die-verkaufen": 27,
  "/de/blog/warum-verkaufen-sich-meine-vinted-artikel-nicht": 28,
  "/de/blog/was-ist-vinted-wie-funktioniert-es": 29,
  "/de/pricing": 30,
  "/de/vinted-description-template": 31,
  "/de/vinted-listing-checklist": 32,
  "/de/vinted-photo-to-listing": 33,
  "/el/": 34,
  "/el/ai-model-photos": 35,
  "/el/pricing": 36,
  "/el/vinted-description-template": 37,
  "/el/vinted-listing-checklist": 38,
  "/el/vinted-photo-to-listing": 39,
  "/es/": 40,
  "/es/ai-model-photos": 41,
  "/es/pricing": 42,
  "/es/vinted-description-template": 43,
  "/es/vinted-listing-checklist": 44,
  "/es/vinted-photo-to-listing": 45,
  "/fr/": 46,
  "/fr/ai-model-photos": 47,
  "/fr/blog": 48,
  "/fr/blog/ai-model-photos-vinted": 49,
  "/fr/blog/comment-vendre-plus-vite-sur-vinted": 50,
  "/fr/blog/comment-vendre-sur-vinted": 51,
  "/fr/blog/generer-annonces-vinted-en-lot": 52,
  "/fr/blog/how-to-write-vinted-descriptions-that-sell": 53,
  "/fr/blog/model-photos-four-listings": 54,
  "/fr/blog/pourquoi-mes-articles-vinted-ne-se-vendent-pas": 55,
  "/fr/blog/quest-ce-que-vinted-comment-ca-marche": 56,
  "/fr/blog/revendre-cadeaux-noel-vinted": 57,
  "/fr/blog/vendre-plusieurs-articles-vinted-rapidement": 58,
  "/fr/blog/vinted-photos-that-sell": 59,
  "/fr/pricing": 60,
  "/fr/vinted-description-template": 61,
  "/fr/vinted-listing-checklist": 62,
  "/fr/vinted-photo-to-listing": 63,
  "/it/": 64,
  "/it/ai-model-photos": 65,
  "/it/pricing": 66,
  "/it/vinted-description-template": 67,
  "/it/vinted-listing-checklist": 68,
  "/nl/": 69,
  "/nl/ai-model-photos": 70,
  "/nl/blog": 71,
  "/nl/blog/ai-model-photos-vinted": 72,
  "/nl/blog/model-photos-four-listings": 73,
  "/nl/blog/ongewenste-kerstcadeaus-verkopen-op-vinted": 74,
  "/nl/blog/snel-veel-items-op-vinted-verkopen": 75,
  "/nl/blog/sneller-verkopen-op-vinted": 76,
  "/nl/blog/verkopen-op-vinted": 77,
  "/nl/blog/vinted-advertenties-in-batches-genereren": 78,
  "/nl/blog/vinted-beschrijvingen-die-verkopen": 79,
  "/nl/blog/vinted-fotos-die-verkopen": 80,
  "/nl/blog/waarom-verkopen-mijn-vinted-items-niet": 81,
  "/nl/blog/wat-is-vinted-hoe-werkt-het": 82,
  "/nl/pricing": 83,
  "/nl/vinted-description-template": 84,
  "/nl/vinted-listing-checklist": 85,
  "/nl/vinted-photo-to-listing": 86,
  "/pl/": 87,
  "/pl/ai-model-photos": 88,
  "/pl/pricing": 89,
  "/pl/vinted-description-template": 90,
  "/pl/vinted-listing-checklist": 91,
  "/pl/vinted-photo-to-listing": 92,
  "/pricing": 93,
  "/pt/": 94,
  "/pt/ai-model-photos": 95,
  "/pt/pricing": 96,
  "/pt/vinted-description-template": 97,
  "/pt/vinted-listing-checklist": 98,
  "/pt/vinted-photo-to-listing": 99,
  "/vinted-chatgpt-guide": 100,
  "/vinted-description-generator": 101,
  "/vinted-description-template": 102,
  "/vinted-extension-iphone-orion": 103,
  "/vinted-listing-checklist": 104,
  "/vinted-photo-to-listing": 105,
};

const paths = new Map(
  Object.entries(GOOGLE_LANDING_PAGES).map(([path, id]) => [id, path]),
);

export function landingIdForUrl(url: URL) {
  if (url.origin !== "https://autolister.app" || url.pathname.includes("//"))
    return;
  for (const key of url.searchParams.keys()) {
    if (/^(utm_|gclid$|gbraid$|wbraid$|gad_|dclid$|gclsrc$)/i.test(key)) return;
  }
  const path = url.pathname.replace(/\/$/, "");
  return GOOGLE_LANDING_PAGES[
    /^\/[a-z]{2}$/.test(path) ? path + "/" : path || "/"
  ];
}

export function googleLandingPath(
  fields: {
    source: string;
    medium: string;
    campaign: string | null;
    content: string | null;
    referrerHost: string | null;
  },
  id: unknown,
) {
  if (
    typeof id !== "number" ||
    fields.source !== "google" ||
    fields.medium !== "search" ||
    fields.campaign !== null ||
    fields.content !== null ||
    (fields.referrerHost !== "google.com" &&
      fields.referrerHost !== "www.google.com")
  )
    return;
  return paths.get(id);
}
