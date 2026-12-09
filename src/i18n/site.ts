export const SUPPORTED_SITE_LOCALES = [
  "en",
  "fr",
  "de",
  "nl",
  "pl",
  "es",
  "it",
  "pt",
  "el",
] as const;

export type SiteLocale = (typeof SUPPORTED_SITE_LOCALES)[number];

export const DEFAULT_SITE_LOCALE: SiteLocale = "en";

type NavCopy = {
  features: string;
  pricing: string;
  blog: string;
  support: string;
  contact: string;
  cta: string;
  switcherLabel: string;
  privacy: string;
  terms: string;
  copyright: string;
  independence: string;
  ebayAccessNote: string;
};

type HomeCopy = {
  seoTitle: string;
  seoDescription: string;
  heroTitle: string;
  heroSubtitle: string;
  heroMobileSubtitle: string;
  heroAction: string;
  heroIndependence?: string;
};

type PricingCopy = {
  seoTitle: string;
  seoDescription: string;
  heading: string;
  headingAccent: string;
  subtitle: string;
  subtitleLine2: string;
};

export type SiteCopy = {
  languageName: string;
  nav: NavCopy;
  home: HomeCopy;
  pricing: PricingCopy;
};

export const SITE_COPY: Record<SiteLocale, SiteCopy> = {
  en: {
    languageName: "English",
    nav: {
      features: "Features",
      pricing: "Pricing",
      blog: "Blog",
      support: "Support",
      contact: "Contact",
      cta: "Get Started Free",
      switcherLabel: "Language",
      privacy: "Privacy Policy",
      terms: "Terms of Service",
      copyright: "All rights reserved.",
      independence:
        "AutoLister AI is an independent tool and is not affiliated with, endorsed by, or sponsored by Vinted.",
      ebayAccessNote: "* eBay is available with limited access.",
    },
    home: {
      seoTitle: "Vinted AI Listing Agent & Description Generator | AutoLister",
      seoDescription:
        "Generate editable titles, descriptions and hashtags for Vinted from your photos. Prepare one item or several in your browser or with the Chrome extension.",
      heroTitle: "Turn your photos into Vinted listing drafts.",
      heroSubtitle:
        "Your AI listing agent for Vinted. Turn photos into titles, descriptions and hashtags, with your seller notes. One item or several.",
      heroMobileSubtitle:
        "Your AI listing agent for Vinted. Turn photos into titles, descriptions and hashtags, with your seller notes. One item or several.",
      heroIndependence: "Independent tool. Not affiliated with Vinted.",
      heroAction: "Create a free listing draft",
    },
    pricing: {
      seoTitle: "Pricing - AutoLister AI",
      seoDescription:
        "Discover simple and transparent pricing plans for AutoLister AI.",
      heading: "Simple, Transparent",
      headingAccent: "Pricing",
      subtitle: "Choose the perfect plan for your selling journey.",
      subtitleLine2: "Scale up or down at any time.",
    },
  },
  fr: {
    languageName: "Français",
    nav: {
      features: "Fonctionnalités",
      pricing: "Tarifs",
      blog: "Blog",
      support: "Support",
      contact: "Contact",
      cta: "Commencer Gratuitement",
      switcherLabel: "Langue",
      privacy: "Politique de confidentialité",
      terms: "Conditions d'utilisation",
      copyright: "Tous droits réservés.",
      independence:
        "AutoLister AI est un outil indépendant, sans affiliation, approbation ni parrainage de Vinted.",
      ebayAccessNote: "* eBay est disponible en accès limité.",
    },
    home: {
      seoTitle:
        "Générateur d’annonces et de descriptions Vinted par IA | AutoLister",
      seoDescription:
        "Créez des titres et descriptions modifiables pour Vinted à partir de vos photos. Préparez un ou plusieurs articles dans le navigateur ou avec l’extension Chrome.",
      heroTitle: "Vos photos deviennent des brouillons d’annonces Vinted.",
      heroSubtitle:
        "Votre générateur d’annonces IA pour Vinted. Créez titres, descriptions et hashtags depuis vos photos, avec vos notes vendeur. Un article ou plusieurs.",
      heroMobileSubtitle:
        "Votre générateur d’annonces IA pour Vinted. Créez titres, descriptions et hashtags depuis vos photos, avec vos notes vendeur. Un article ou plusieurs.",
      heroIndependence: "Outil indépendant, sans affiliation à Vinted.",
      heroAction: "Créer une annonce gratuitement",
    },
    pricing: {
      seoTitle: "Tarifs AutoLister pour les annonces Vinted",
      seoDescription:
        "Commencez avec 5 brouillons d’annonces Vinted gratuits. Comparez les abonnements mensuels et les packs de crédits à l’unité.",
      heading: "Les offres",
      headingAccent: "AutoLister",
      subtitle: "Choisissez l’offre qui vous convient.",
      subtitleLine2: "Vous pouvez changer d’offre à tout moment.",
    },
  },
  de: {
    languageName: "Deutsch",
    nav: {
      features: "Funktionen",
      pricing: "Preise",
      blog: "Blog",
      support: "Support",
      contact: "Kontakt",
      cta: "Kostenlos Starten",
      switcherLabel: "Sprache",
      privacy: "Datenschutzrichtlinie",
      terms: "Nutzungsbedingungen",
      copyright: "Alle Rechte vorbehalten.",
      independence:
        "AutoLister AI ist ein unabhängiges Tool und weder mit Vinted verbunden noch von Vinted unterstützt oder gesponsert.",
      ebayAccessNote: "* eBay ist mit eingeschränktem Zugang verfügbar.",
    },
    home: {
      seoTitle: "Vinted KI: Anzeigen und Beschreibungen erstellen | AutoLister",
      seoDescription:
        "Erstelle aus Artikelfotos bearbeitbare Titel und Beschreibungen für Vinted. Bereite einen oder mehrere Artikel vor, im Browser oder mit der Chrome-Erweiterung.",
      heroTitle: "Aus deinen Fotos werden Vinted-Anzeigenentwürfe.",
      heroSubtitle:
        "Dein KI-Anzeigengenerator für Vinted. Erstelle Titel, Beschreibungen und Hashtags aus Fotos, mit deinen Verkäufernotizen. Für einen oder mehrere Artikel.",
      heroMobileSubtitle:
        "Dein KI-Anzeigengenerator für Vinted. Erstelle Titel, Beschreibungen und Hashtags aus Fotos, mit deinen Verkäufernotizen. Für einen oder mehrere Artikel.",
      heroIndependence: "Unabhängiges Tool. Nicht mit Vinted verbunden.",
      heroAction: "Kostenlosen Entwurf erstellen",
    },
    pricing: {
      seoTitle: "Preise für Vinted-Anzeigenentwürfe | AutoLister",
      seoDescription:
        "Erstelle 5 kostenlose Anzeigenentwürfe für Vinted. Vergleiche Monatsabos und Guthabenpakete für deine nächsten Anzeigen.",
      heading: "Tarife und",
      headingAccent: "Pakete",
      subtitle: "Wähle den Tarif, der dazu passt, wie oft du verkaufst.",
      subtitleLine2: "Du kannst deinen Tarif jederzeit ändern.",
    },
  },
  nl: {
    languageName: "Nederlands",
    nav: {
      features: "Functies",
      pricing: "Prijzen",
      blog: "Blog",
      support: "Support",
      contact: "Contact",
      cta: "Gratis Starten",
      switcherLabel: "Taal",
      privacy: "Privacybeleid",
      terms: "Gebruiksvoorwaarden",
      copyright: "Alle rechten voorbehouden.",
      independence:
        "AutoLister AI is een onafhankelijke tool en is niet gelieerd aan, goedgekeurd door of gesponsord door Vinted.",
      ebayAccessNote: "* eBay is beschikbaar met beperkte toegang.",
    },
    home: {
      seoTitle: "Vinted AI: advertenties en beschrijvingen maken | AutoLister",
      seoDescription:
        "Maak van je foto’s bewerkbare titels en beschrijvingen voor Vinted. Bereid één of meerdere artikelen voor, in je browser of met de Chrome-extensie.",
      heroTitle: "Van je foto’s naar conceptadvertenties voor Vinted.",
      heroSubtitle:
        "Je AI-advertentiegenerator voor Vinted. Maak titels, beschrijvingen en hashtags van je foto’s, met je verkopersnotities. Voor één of meerdere artikelen.",
      heroMobileSubtitle:
        "Je AI-advertentiegenerator voor Vinted. Maak titels, beschrijvingen en hashtags van je foto’s, met je verkopersnotities. Voor één of meerdere artikelen.",
      heroIndependence: "Onafhankelijke tool. Niet verbonden aan Vinted.",
      heroAction: "Maak gratis een concept",
    },
    pricing: {
      seoTitle: "Prijzen voor Vinted-advertentieconcepten | AutoLister",
      seoDescription:
        "Maak 5 gratis concepten voor je Vinted-advertenties. Vergelijk maandabonnementen en eenmalige kredietpakketten.",
      heading: "Prijzen en",
      headingAccent: "pakketten",
      subtitle: "Kies het pakket dat past bij hoe vaak je verkoopt.",
      subtitleLine2: "Je kunt altijd van pakket wisselen.",
    },
  },
  pl: {
    languageName: "Polski",
    nav: {
      features: "Funkcje",
      pricing: "Cennik",
      blog: "Blog",
      support: "Wsparcie",
      contact: "Kontakt",
      cta: "Zacznij za darmo",
      switcherLabel: "Język",
      privacy: "Polityka prywatności",
      terms: "Warunki korzystania",
      copyright: "Wszelkie prawa zastrzeżone.",
      independence:
        "AutoLister AI jest niezależnym narzędziem i nie jest powiązane, zatwierdzone ani sponsorowane przez Vinted.",
      ebayAccessNote: "* eBay jest dostępny w ograniczonym zakresie.",
    },
    home: {
      seoTitle: "Generator ogłoszeń i opisów AI na Vinted | AutoLister",
      seoDescription:
        "Zamień zdjęcia przedmiotów w edytowalne tytuły i opisy na Vinted. Przygotuj jeden lub kilka przedmiotów w przeglądarce albo z rozszerzeniem Chrome.",
      heroTitle: "Zamień zdjęcia w szkice ogłoszeń na Vinted.",
      heroSubtitle:
        "Twój generator ogłoszeń AI na Vinted. Twórz tytuły, opisy i hashtagi ze zdjęć, uwzględniając własne notatki. Dla jednego lub kilku przedmiotów.",
      heroMobileSubtitle:
        "Twój generator ogłoszeń AI na Vinted. Twórz tytuły, opisy i hashtagi ze zdjęć, uwzględniając własne notatki. Dla jednego lub kilku przedmiotów.",
      heroIndependence: "Niezależne narzędzie. Bez powiązania z Vinted.",
      heroAction: "Utwórz bezpłatny szkic",
    },
    pricing: {
      seoTitle: "Cennik AutoLister dla sprzedających na Vinted",
      seoDescription:
        "Utwórz 5 darmowych szkiców ogłoszeń na Vinted. Porównaj abonamenty miesięczne i jednorazowe pakiety, by wybrać opcję dla siebie.",
      heading: "Cennik",
      headingAccent: "AutoLister",
      subtitle: "Wybierz plan dopasowany do tego, jak często sprzedajesz.",
      subtitleLine2: "Możesz go zmienić w dowolnym momencie.",
    },
  },
  es: {
    languageName: "Español",
    nav: {
      features: "Funciones",
      pricing: "Precios",
      blog: "Blog",
      support: "Soporte",
      contact: "Contacto",
      cta: "Empieza Gratis",
      switcherLabel: "Idioma",
      privacy: "Política de privacidad",
      terms: "Términos de servicio",
      copyright: "Todos los derechos reservados.",
      independence:
        "AutoLister AI es una herramienta independiente y no está afiliada, respaldada ni patrocinada por Vinted.",
      ebayAccessNote: "* eBay está disponible con acceso limitado.",
    },
    home: {
      seoTitle:
        "Generador de títulos y anuncios para Vinted con IA | AutoLister",
      seoDescription:
        "Convierte fotos en títulos y descripciones editables para Vinted. Prepara uno o varios artículos en el navegador o con la extensión de Chrome.",
      heroTitle: "Convierte tus fotos en borradores de anuncios para Vinted.",
      heroSubtitle:
        "Tu generador de anuncios con IA para Vinted. Crea títulos, descripciones y hashtags a partir de tus fotos y notas de vendedor. Para uno o varios artículos.",
      heroMobileSubtitle:
        "Tu generador de anuncios con IA para Vinted. Crea títulos, descripciones y hashtags a partir de tus fotos y notas de vendedor. Para uno o varios artículos.",
      heroIndependence: "Herramienta independiente, sin afiliación a Vinted.",
      heroAction: "Crea un borrador gratis",
    },
    pricing: {
      seoTitle: "Precios para crear anuncios en Vinted | AutoLister",
      seoDescription:
        "Crea 5 borradores gratis para Vinted. Compara las suscripciones mensuales y los paquetes de créditos de pago único.",
      heading: "Planes y",
      headingAccent: "precios",
      subtitle: "Elige la opción que mejor encaje con lo que vendes.",
      subtitleLine2: "Puedes cambiar de plan cuando quieras.",
    },
  },
  it: {
    languageName: "Italiano",
    nav: {
      features: "Funzionalità",
      pricing: "Prezzi",
      blog: "Blog",
      support: "Supporto",
      contact: "Contatto",
      cta: "Inizia Gratis",
      switcherLabel: "Lingua",
      privacy: "Informativa sulla privacy",
      terms: "Termini di servizio",
      copyright: "Tutti i diritti riservati.",
      independence:
        "AutoLister AI è uno strumento indipendente e non è affiliato, approvato o sponsorizzato da Vinted.",
      ebayAccessNote: "* eBay è disponibile con accesso limitato.",
    },
    home: {
      seoTitle: "Crea annunci e descrizioni per Vinted con IA | AutoLister",
      seoDescription:
        "Trasforma le foto in titoli e descrizioni modificabili per Vinted. Prepara uno o più articoli nel browser o con l’estensione Chrome.",
      heroTitle: "Dalle tue foto alle bozze di annunci per Vinted.",
      heroSubtitle:
        "Il tuo generatore di annunci IA per Vinted. Crea titoli, descrizioni e hashtag dalle tue foto, con le tue note di vendita. Per uno o più articoli.",
      heroMobileSubtitle:
        "Il tuo generatore di annunci IA per Vinted. Crea titoli, descrizioni e hashtag dalle tue foto, con le tue note di vendita. Per uno o più articoli.",
      heroIndependence: "Strumento indipendente, non affiliato a Vinted.",
      heroAction: "Crea una bozza gratis",
    },
    pricing: {
      seoTitle: "Prezzi per creare annunci su Vinted | AutoLister",
      seoDescription:
        "Crea 5 bozze gratis per Vinted. Confronta gli abbonamenti mensili e i pacchetti di crediti da acquistare una tantum.",
      heading: "Piani e",
      headingAccent: "prezzi",
      subtitle: "Scegli il piano in base a quanto spesso vendi.",
      subtitleLine2: "Puoi cambiare piano quando vuoi.",
    },
  },
  pt: {
    languageName: "Português",
    nav: {
      features: "Funcionalidades",
      pricing: "Preços",
      blog: "Blog",
      support: "Suporte",
      contact: "Contacto",
      cta: "Começa grátis",
      switcherLabel: "Idioma",
      privacy: "Política de privacidade",
      terms: "Termos de serviço",
      copyright: "Todos os direitos reservados.",
      independence:
        "O AutoLister AI é uma ferramenta independente e não é afiliado, aprovado ou patrocinado pela Vinted.",
      ebayAccessNote: "* eBay está disponível com acesso limitado.",
    },
    home: {
      seoTitle:
        "Gerador de anúncios e descrições para Vinted com IA | AutoLister",
      seoDescription:
        "Cria títulos e descrições editáveis para a Vinted a partir das tuas fotos. Prepara um ou vários artigos no navegador ou com a extensão do Chrome.",
      heroTitle: "Das tuas fotos a rascunhos de anúncios para Vinted.",
      heroSubtitle:
        "O teu gerador de anúncios com IA para Vinted. Cria títulos, descrições e hashtags a partir das tuas fotos e notas de vendedor. Para um ou vários artigos.",
      heroMobileSubtitle:
        "O teu gerador de anúncios com IA para Vinted. Cria títulos, descrições e hashtags a partir das tuas fotos e notas de vendedor. Para um ou vários artigos.",
      heroIndependence: "Ferramenta independente, sem afiliação à Vinted.",
      heroAction: "Cria um rascunho grátis",
    },
    pricing: {
      seoTitle: "Planos e preços para anúncios na Vinted | AutoLister",
      seoDescription:
        "Cria 5 rascunhos grátis para a Vinted. Compara as subscrições mensais e os packs de créditos de compra única.",
      heading: "Planos e",
      headingAccent: "preços",
      subtitle: "Escolhe o plano que faz sentido para ti.",
      subtitleLine2: "Podes mudar de plano quando quiseres.",
    },
  },
  el: {
    languageName: "Ελληνικά",
    nav: {
      features: "Λειτουργίες",
      pricing: "Τιμές",
      blog: "Ιστολόγιο",
      support: "Υποστήριξη",
      contact: "Επικοινωνία",
      cta: "Ξεκινήστε δωρεάν",
      switcherLabel: "Γλώσσα",
      privacy: "Πολιτική απορρήτου",
      terms: "Όροι χρήσης",
      copyright: "Με επιφύλαξη παντός δικαιώματος.",
      independence:
        "Το AutoLister AI είναι ανεξάρτητο εργαλείο. Δεν συνδέεται με το Vinted και δεν έχει την έγκριση ή τη χορηγία του.",
      ebayAccessNote: "* Η πρόσβαση στο eBay είναι περιορισμένη.",
    },
    home: {
      seoTitle: "Αγγελίες Vinted από φωτογραφίες με AI | AutoLister",
      seoDescription:
        "Φτιάξε τίτλους, περιγραφές και hashtags για αγγελίες στο Vinted από τις φωτογραφίες σου. Δοκίμασε 5 δωρεάν προσχέδια από κινητό ή υπολογιστή.",
      heroTitle:
        "Μετατρέψτε τις φωτογραφίες σας σε προσχέδια αγγελιών για το Vinted.",
      heroSubtitle:
        "Ο βοηθός AI για τις αγγελίες σας στο Vinted. Δημιουργήστε τίτλους, περιγραφές και hashtags από τις φωτογραφίες σας, μαζί με τη σημείωσή σας. Για ένα ή περισσότερα είδη.",
      heroMobileSubtitle:
        "Ο βοηθός AI για τις αγγελίες σας στο Vinted. Δημιουργήστε τίτλους, περιγραφές και hashtags από τις φωτογραφίες σας, μαζί με τη σημείωσή σας. Για ένα ή περισσότερα είδη.",
      heroIndependence: "Ανεξάρτητο εργαλείο. Δεν συνδέεται με το Vinted.",
      heroAction: "Δημιουργήστε δωρεάν προσχέδιο",
    },
    pricing: {
      seoTitle: "Τιμές και πακέτα για αγγελίες Vinted | AutoLister",
      seoDescription:
        "Ξεκίνα με 5 δωρεάν προσχέδια αγγελιών για το Vinted. Σύγκρινε μηνιαίες συνδρομές και εφάπαξ πακέτα για να διαλέξεις αυτό που σου ταιριάζει.",
      heading: "Απλές και ξεκάθαρες",
      headingAccent: "τιμές",
      subtitle: "Διαλέξτε το πακέτο που ταιριάζει στον τρόπο που πουλάτε.",
      subtitleLine2: "Αλλάξτε πακέτο όποτε θέλετε.",
    },
  },
};

export function normalizeSiteLocale(input?: string | null): SiteLocale {
  const raw = (input || "").toLowerCase().trim();
  if (!raw) return DEFAULT_SITE_LOCALE;

  const base = raw.split(/[-_]/)[0] as SiteLocale;
  if (SUPPORTED_SITE_LOCALES.includes(base)) {
    return base;
  }

  return DEFAULT_SITE_LOCALE;
}

export type SiteExtraHomeCopy = {
  heroBadgePrimary: string;
  watchDemo: string;
  videoCaption: string;
  publicStatsAriaLabel: string;
  publicStatsGenerationsLabel: string;
  screenshotPreviewLabel: string;
  screenshotPreviewHint: string;
  screenshotPreviewBadge: string;
  screenshotPreviewPrimary: string;
  screenshotPreviewSecondary: string;
  screenshotModalEyebrow: string;
  screenshotModalHint: string;
  screenshotModalClose: string;
  screenshotModalCta: string;
  // Hero bullets
  heroBullet1: string;
  heroBullet2: string;
  heroBullet3: string;
  addToChrome: string;
  addToChromeNote: string;
  testimonialQuote: string;
  testimonialAuthor: string;
  tierProof: {
    ariaLabel: string;
    tierLabel: string;
    chooseTier: string;
    noCardRequired: string;
    priceLabel: string;
    comparisonLabel: string;
    listingsLabel: string;
    speedLabel: string;
    tiers: Record<
      "starter" | "pro" | "business",
      {
        name: string;
        priceValue: string;
        comparisonValue: string;
        listingsValue: string;
        speedValue: string;
      }
    >;
  };
  // Features section
  featuresTitle: string;
  featuresSubtitle: string;
  feature1Title: string;
  feature1Body: string;
  feature2Title: string;
  feature2Body: string;
  feature3Title: string;
  feature3Body: string;
  // How it works
  howItWorksTitle: string;
  howItWorksSubtitle: string;
  step1Title: string;
  step1Body: string;
  step2Title: string;
  step2Body: string;
  step3Title: string;
  step3Body: string;
  // Final CTA
  finalCtaTitle: string;
  finalCtaBody: string;
  getStartedFree: string;
};

type SiteExtraPricingCopy = {
  safetyTitle: string;
  safetyBody: string;
  // Plan badges
  mostPopular: string;
  // Period labels
  perMonth: string;
  perForever: string;
  // Free plan
  freePlanName: string;
  freePlanSubtitle: string;
  freePlanCta: string;
  // Starter plan
  starterPlanName: string;
  starterPlanSubtitle: string;
  starterPlanCta: string;
  // Pro plan
  proPlanName: string;
  proPlanSubtitle: string;
  proPlanCta: string;
  // Business plan
  businessPlanName: string;
  businessPlanSubtitle: string;
  businessPlanCta: string;
  creditPackEyebrow: string;
  creditPackTitle: string;
  creditPackBody: string;
  creditPackCta: string;
  // Shared feature bullets
  aiGeneratedTitles: string;
  savedNote: string;
  phoneUpload: string;
  seeIfYouLikeIt: string;
  everythingInStarter: string;
  changeAiTone: string;
  emojiSupport: string;
  noDailyLimit: string;
  listingsPerDay: string;
  listingsPerMonth: string;
  lifetimeListings: string;
  everythingInPro: string;
  highestDailyLimits: string;
  dedicatedSupport: string;
  priorityProcessing: string;
  // Bottom strip
  noCard: string;
  instantAccess: string;
  helpChoosing: string;
  emailSupport: string;
};

export const SITE_EXTRA_COPY: Record<
  SiteLocale,
  { home: SiteExtraHomeCopy; pricing: SiteExtraPricingCopy }
> = {
  en: {
    home: {
      heroBadgePrimary:
        "AI description & listing assistant · You stay in control",
      watchDemo: "Watch Demo",
      videoCaption: "See how it works in 15 seconds",
      publicStatsAriaLabel: "AutoLister public usage stats",
      publicStatsGenerationsLabel: "listings prepared",
      screenshotPreviewLabel: "New version screenshots",
      screenshotPreviewHint: "Open full size",
      screenshotPreviewBadge: "New",
      screenshotPreviewPrimary: "New main screenshot",
      screenshotPreviewSecondary: "New feature screenshot",
      screenshotModalEyebrow: "New AutoLister screenshots",
      screenshotModalHint: "Close this preview to continue on the page.",
      screenshotModalClose: "Close preview",
      screenshotModalCta: "Add to Chrome free",
      heroBullet1:
        "Creates titles, descriptions, and hashtags from your photos",
      heroBullet2: "No copy-paste needed. No emailing photos.",
      heroBullet3: "You review every listing before publishing",
      addToChrome: "Install AutoLister Extension",
      addToChromeNote: "It's Free",
      testimonialQuote:
        "So much faster when I upload several items. The first draft is ready in seconds.",
      testimonialAuthor: "— Otília N., seller",
      tierProof: {
        ariaLabel: "AutoLister plan value",
        tierLabel: "Plan",
        chooseTier: "Try first for free",
        noCardRequired: "No credit card required",
        priceLabel: "per month",
        comparisonLabel: "vs ChatGPT Plus",
        listingsLabel: "included each month",
        speedLabel: "from photos to draft",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "€3.99",
            comparisonValue: "~80% cheaper",
            listingsValue: "75 listings",
            speedValue: "Average 5 seconds",
          },
          pro: {
            name: "Pro",
            priceValue: "€9.99",
            comparisonValue: "~50% cheaper",
            listingsValue: "250 listings",
            speedValue: "Average 5 seconds",
          },
          business: {
            name: "Business",
            priceValue: "€19.99",
            comparisonValue: "Comparable price",
            listingsValue: "600 listings",
            speedValue: "Average 5 seconds",
          },
        },
      },
      featuresTitle: "AI description generator for Vinted listings",
      featuresSubtitle:
        "Turn item photos into draft titles and descriptions for you to review.",
      feature1Title: "Clear Listing Drafts",
      feature1Body:
        "Create a title and description from the details visible in your photos.",
      feature2Title: "Organize photos into items",
      feature2Body:
        "Group mixed photos into separate items before creating your listing drafts.",
      feature3Title: "Smart AI Technology",
      feature3Body:
        "Uses AI to identify visible item details and prepare editable listing text.",
      howItWorksTitle: "How It Works",
      howItWorksSubtitle: "Get professional listings in three simple steps",
      step1Title: "Install Extension",
      step1Body:
        "Add the listing assistant to your browser in seconds. It's free to get started.",
      step2Title: "Add Photos & Generate",
      step2Body:
        "Upload photos on the listing page, or use our mobile feature to snap and sync. Then click Generate.",
      step3Title: "Review & Publish",
      step3Body:
        "Review the draft, adjust it if needed, and publish when ready.",
      finalCtaTitle: "Ready to Prepare Your Next Listing?",
      finalCtaBody:
        "Use AutoLister to prepare editable titles and descriptions from your photos.",
      getStartedFree: "Get Started Free",
    },
    pricing: {
      safetyTitle: "No Vinted account needed",
      safetyBody: "You review and publish your listings yourself.",
      mostPopular: "Most Popular",
      perMonth: "/month",
      perForever: "/forever",
      freePlanName: "Free Trial",
      freePlanSubtitle: "Get a taste of AutoLister AI",
      freePlanCta: "Try Free",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Perfect for casual sellers",
      starterPlanCta: "Get Starter Plan",
      proPlanName: "Pro",
      proPlanSubtitle: "For active sellers",
      proPlanCta: "Get Pro Plan",
      businessPlanName: "Business",
      businessPlanSubtitle: "For resellers and high-volume sellers",
      businessPlanCta: "Get Business Plan",
      creditPackEyebrow: "One-time top-up",
      creditPackTitle: "Need a one-time top-up?",
      creditPackBody:
        "Buy {credits} extra listing credits for {price}. One-time payment. No commitment.",
      creditPackCta: "Buy {credits} credits",
      aiGeneratedTitles: "AI-generated titles & descriptions",
      savedNote: "Reusable seller note",
      phoneUpload: "Phone upload (Soon only available to Pro and Business)",
      seeIfYouLikeIt: "See if you like it first",
      everythingInStarter: "Everything in Starter",
      changeAiTone: "Change AI writing tone",
      emojiSupport: "Emoji Support",
      noDailyLimit: "No Daily Limit",
      listingsPerDay: "/ day",
      listingsPerMonth: "/ month",
      lifetimeListings: "lifetime listings",
      everythingInPro: "Everything in Pro",
      highestDailyLimits: "Highest daily limits",
      dedicatedSupport: "Dedicated support",
      priorityProcessing: "Priority processing",
      noCard: "No credit card required",
      instantAccess: "Instant access to free features.",
      helpChoosing: "Need help choosing?",
      emailSupport: "Email our support team ->",
    },
  },
  fr: {
    home: {
      heroBadgePrimary:
        "Assistant IA pour descriptions et annonces · Vous gardez le contrôle",
      watchDemo: "Voir la démo",
      videoCaption: "Voyez le résultat en 15 secondes",
      publicStatsAriaLabel: "Statistiques publiques d'utilisation d'AutoLister",
      publicStatsGenerationsLabel: "annonces préparées",
      screenshotPreviewLabel: "Nouvelles captures",
      screenshotPreviewHint: "Ouvrir en grand",
      screenshotPreviewBadge: "Nouveau",
      screenshotPreviewPrimary: "Nouvelle capture principale",
      screenshotPreviewSecondary: "Nouvelle capture fonctionnalité",
      screenshotModalEyebrow: "Nouvelles captures AutoLister",
      screenshotModalHint: "Fermez cet aperçu pour continuer sur la page.",
      screenshotModalClose: "Fermer l'aperçu",
      screenshotModalCta: "Ajouter à Chrome gratuitement",
      heroBullet1:
        "Crée des titres, descriptions et hashtags depuis vos photos",
      heroBullet2: "Aucun copier-coller. Aucun envoi de photos par e-mail.",
      heroBullet3: "Vous vérifiez chaque annonce avant de publier",
      addToChrome: "Installer l’extension AutoLister",
      addToChromeNote: "C'est gratuit",
      testimonialQuote:
        "Tellement plus rapide quand j'ajoute plusieurs articles. Le premier brouillon est prêt en quelques secondes.",
      testimonialAuthor: "— Otília N., vendeuse",
      tierProof: {
        ariaLabel: "Valeur des offres AutoLister",
        tierLabel: "Offre",
        chooseTier: "Essayez gratuitement",
        noCardRequired: "Aucune carte bancaire requise",
        priceLabel: "par mois",
        comparisonLabel: "vs ChatGPT Plus",
        listingsLabel: "incluses chaque mois",
        speedLabel: "des photos au brouillon",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "~80 % moins cher",
            listingsValue: "75 annonces",
            speedValue: "5 secondes en moyenne",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "~50 % moins cher",
            listingsValue: "250 annonces",
            speedValue: "5 secondes en moyenne",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Prix comparable",
            listingsValue: "600 annonces",
            speedValue: "5 secondes en moyenne",
          },
        },
      },
      featuresTitle: "Un assistant IA pour vos brouillons d’annonces",
      featuresSubtitle:
        "Transformez vos photos en brouillons de titres et descriptions à vérifier.",
      feature1Title: "Des brouillons clairs",
      feature1Body:
        "Créez un titre et une description à partir des détails visibles sur vos photos.",
      feature2Title: "Organisez vos photos par article",
      feature2Body:
        "Regroupez vos photos mélangées en articles distincts avant de créer vos brouillons d’annonces.",
      feature3Title: "Technologie IA intelligente",
      feature3Body:
        "Propulsé par des modèles de langage avancés adaptés aux annonces de mode.",
      howItWorksTitle: "Comment ça marche",
      howItWorksSubtitle: "Des annonces pro en trois étapes simples",
      step1Title: "Installez l'extension",
      step1Body:
        "Ajoutez l'assistant d'annonces à votre navigateur en quelques secondes. C'est gratuit.",
      step2Title: "Ajoutez des photos et générez",
      step2Body:
        "Ajoutez vos photos puis cliquez sur Générer pour obtenir une annonce optimisée.",
      step3Title: "Vérifiez et publiez",
      step3Body: "Vérifiez le brouillon, ajustez-le si besoin, puis publiez.",
      finalCtaTitle: "Prêt à préparer votre prochaine annonce ?",
      finalCtaBody:
        "Utilisez AutoLister pour préparer des titres et descriptions modifiables depuis vos photos.",
      getStartedFree: "Commencer gratuitement",
    },
    pricing: {
      safetyTitle: "Aucun compte Vinted nécessaire",
      safetyBody: "Vous relisez et publiez vous-même vos annonces.",
      mostPopular: "Le plus populaire",
      perMonth: "/mois",
      perForever: "/à vie",
      freePlanName: "Essai gratuit",
      freePlanSubtitle: "Découvrez AutoLister AI",
      freePlanCta: "Essayer gratuitement",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Parfait pour les vendeurs occasionnels",
      starterPlanCta: "Choisir Starter",
      proPlanName: "Pro",
      proPlanSubtitle: "Pour les vendeurs actifs",
      proPlanCta: "Choisir Pro",
      businessPlanName: "Business",
      businessPlanSubtitle: "Pour les revendeurs et gros volumes",
      businessPlanCta: "Choisir Business",
      creditPackEyebrow: "Top-up ponctuel",
      creditPackTitle: "Besoin d'un top-up ponctuel ?",
      creditPackBody:
        "Achetez {credits} credits d'annonces en plus pour {price}. Paiement unique. Sans engagement.",
      creditPackCta: "Acheter {credits} credits",
      aiGeneratedTitles: "Titres et descriptions générés par IA",
      savedNote: "Note vendeur réutilisable",
      phoneUpload: "Photo depuis mobile (bientôt réservé Pro et Business)",
      seeIfYouLikeIt: "Testez avant de vous engager",
      everythingInStarter: "Tout ce qu'inclut Starter",
      changeAiTone: "Changer le ton de rédaction IA",
      emojiSupport: "Support emoji",
      noDailyLimit: "Sans limite quotidienne",
      listingsPerDay: "/ jour",
      listingsPerMonth: "/ mois",
      lifetimeListings: "annonces au total",
      everythingInPro: "Tout ce qu'inclut Pro",
      highestDailyLimits: "Limites quotidiennes maximales",
      dedicatedSupport: "Support dédié",
      priorityProcessing: "Traitement prioritaire",
      noCard: "Aucune carte bancaire requise",
      instantAccess: "Accès immédiat aux fonctionnalités gratuites.",
      helpChoosing: "Besoin d'aide pour choisir ?",
      emailSupport: "Contacter le support ->",
    },
  },
  de: {
    home: {
      heroBadgePrimary:
        "KI-Assistent für Beschreibungen und Anzeigen · Du behältst die Kontrolle",
      watchDemo: "Demo ansehen",
      videoCaption: "So funktioniert es in 15 Sekunden",
      publicStatsAriaLabel: "Öffentliche Nutzungsstatistiken von AutoLister",
      publicStatsGenerationsLabel: "vorbereitete Anzeigen",
      screenshotPreviewLabel: "Neue Versions-Screenshots",
      screenshotPreviewHint: "Groß öffnen",
      screenshotPreviewBadge: "Neu",
      screenshotPreviewPrimary: "Neuer Haupt-Screenshot",
      screenshotPreviewSecondary: "Neuer Funktions-Screenshot",
      screenshotModalEyebrow: "Neue AutoLister-Screenshots",
      screenshotModalHint:
        "Schließe die Vorschau, um auf der Seite weiterzumachen.",
      screenshotModalClose: "Vorschau schließen",
      screenshotModalCta: "Kostenlos zu Chrome hinzufügen",
      heroBullet1:
        "Erstellt Titel, Beschreibungen und Hashtags aus deinen Fotos",
      heroBullet2: "Kein Kopieren und Einfugen. Keine Fotos per E-Mail senden.",
      heroBullet3: "Du prüfst jede Anzeige vor dem Veröffentlichen",
      addToChrome: "AutoLister-Erweiterung installieren",
      addToChromeNote: "Kostenlos",
      testimonialQuote:
        "So viel schneller, wenn ich mehrere Artikel hochlade. Der erste Entwurf ist in Sekunden fertig.",
      testimonialAuthor: "— Otília N., Verkäuferin",
      tierProof: {
        ariaLabel: "AutoLister Tarifvorteile",
        tierLabel: "Tarif",
        chooseTier: "Kostenlos testen",
        noCardRequired: "Keine Kreditkarte nötig",
        priceLabel: "pro Monat",
        comparisonLabel: "vs. ChatGPT Plus",
        listingsLabel: "jeden Monat enthalten",
        speedLabel: "von Fotos zum Entwurf",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "~80 % günstiger",
            listingsValue: "75 Anzeigen",
            speedValue: "Im Schnitt 5 Sekunden",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "~50 % günstiger",
            listingsValue: "250 Anzeigen",
            speedValue: "Im Schnitt 5 Sekunden",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Vergleichbarer Preis",
            listingsValue: "600 Anzeigen",
            speedValue: "Im Schnitt 5 Sekunden",
          },
        },
      },
      featuresTitle: "Ein KI-Assistent für Anzeigenentwürfe",
      featuresSubtitle:
        "Verwandle Artikelfotos in Titel- und Beschreibungsentwürfe zum Prüfen.",
      feature1Title: "Klare Anzeigenentwürfe",
      feature1Body:
        "Erstelle Titel und Beschreibung aus den sichtbaren Details deiner Fotos.",
      feature2Title: "Fotos nach Artikeln ordnen",
      feature2Body:
        "Gruppiere gemischte Fotos in einzelne Artikel, bevor du deine Anzeigenentwürfe erstellst.",
      feature3Title: "Intelligente KI-Technologie",
      feature3Body:
        "Angetrieben von fortschrittlichen Sprachmodellen für Modeanzeigen.",
      howItWorksTitle: "So funktioniert's",
      howItWorksSubtitle: "Professionelle Anzeigen in drei einfachen Schritten",
      step1Title: "Erweiterung installieren",
      step1Body:
        "Fuge den Anzeigen-Assistenten in Sekunden deinem Browser hinzu. Kostenloser Start.",
      step2Title: "Fotos hinzufugen und generieren",
      step2Body:
        "Fotos hochladen und auf Generieren klicken. AutoLister erstellt den optimierten Text.",
      step3Title: "Prüfen und veröffentlichen",
      step3Body:
        "Prüfe den Entwurf, passe ihn bei Bedarf an und veröffentliche ihn.",
      finalCtaTitle: "Bereit für deinen nächsten Anzeigenentwurf?",
      finalCtaBody:
        "Nutze AutoLister für bearbeitbare Titel und Beschreibungen aus deinen Fotos.",
      getStartedFree: "Kostenlos starten",
    },
    pricing: {
      safetyTitle: "Kein Vinted-Konto nötig",
      safetyBody: "Du prüfst und veröffentlichst deine Anzeigen selbst.",
      mostPopular: "Beliebteste Wahl",
      perMonth: "/Monat",
      perForever: "/dauerhaft",
      freePlanName: "Gratis testen",
      freePlanSubtitle: "Probiere AutoLister AI aus",
      freePlanCta: "Kostenlos testen",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Ideal fur gelegentliche Verkaufer",
      starterPlanCta: "Starter wahlen",
      proPlanName: "Pro",
      proPlanSubtitle: "Wenn du regelmäßig verkaufst",
      proPlanCta: "Pro wahlen",
      businessPlanName: "Business",
      businessPlanSubtitle: "Fur Wiederverkaufer und Vielverkaufer",
      businessPlanCta: "Business wahlen",
      creditPackEyebrow: "Einmaliger Top-up",
      creditPackTitle: "Brauchst du einen einmaligen Top-up?",
      creditPackBody:
        "Kaufe {credits} extra Inserat-Credits fur {price}. Einmalige Zahlung. Kein Abo.",
      creditPackCta: "{credits} Credits kaufen",
      aiGeneratedTitles: "KI-generierte Titel und Beschreibungen",
      savedNote: "Wiederverwendbare Verkäufernotiz",
      phoneUpload: "Foto-Upload per Handy (bald nur fur Pro und Business)",
      seeIfYouLikeIt: "Testen, bevor du dich entscheidest",
      everythingInStarter: "Alles aus Starter",
      changeAiTone: "KI-Schreibton andern",
      emojiSupport: "Emoji-Unterstutzung",
      noDailyLimit: "Kein Tageslimit",
      listingsPerDay: "/ Tag",
      listingsPerMonth: "/ Monat",
      lifetimeListings: "Anzeigen insgesamt",
      everythingInPro: "Alles aus Pro",
      highestDailyLimits: "Hochste Tageslimits",
      dedicatedSupport: "Dedizierter Support",
      priorityProcessing: "Vorrangige Verarbeitung",
      noCard: "Keine Kreditkarte nötig",
      instantAccess: "Sofortiger Zugriff auf kostenlose Funktionen.",
      helpChoosing: "Hilfe bei der Auswahl?",
      emailSupport: "Support-Team kontaktieren ->",
    },
  },
  nl: {
    home: {
      heroBadgePrimary:
        "AI-assistent voor beschrijvingen en advertenties · Jij houdt de controle",
      watchDemo: "Bekijk demo",
      videoCaption: "Zie hoe het werkt in 15 seconden",
      publicStatsAriaLabel: "Openbare gebruiksstatistieken van AutoLister",
      publicStatsGenerationsLabel: "advertenties voorbereid",
      screenshotPreviewLabel: "Nieuwe versie-screenshots",
      screenshotPreviewHint: "Open groot",
      screenshotPreviewBadge: "Nieuw",
      screenshotPreviewPrimary: "Nieuwe hoofdscreenshot",
      screenshotPreviewSecondary: "Nieuwe functiescreenshot",
      screenshotModalEyebrow: "Nieuwe AutoLister-screenshots",
      screenshotModalHint: "Sluit deze preview om verder te gaan op de pagina.",
      screenshotModalClose: "Preview sluiten",
      screenshotModalCta: "Gratis toevoegen aan Chrome",
      heroBullet1: "Maakt titels, beschrijvingen en hashtags van je foto's",
      heroBullet2: "Geen kopieer-plak. Geen foto's mailen.",
      heroBullet3: "Je controleert elke advertentie voordat je publiceert",
      addToChrome: "AutoLister-extensie installeren",
      addToChromeNote: "Gratis",
      testimonialQuote:
        "Zoveel sneller als ik meerdere items upload. De eerste versie staat er binnen een paar seconden.",
      testimonialAuthor: "— Otília N., verkoper",
      tierProof: {
        ariaLabel: "Waarde van AutoLister-abonnementen",
        tierLabel: "Abonnement",
        chooseTier: "Eerst gratis proberen",
        noCardRequired: "Geen creditcard nodig",
        priceLabel: "per maand",
        comparisonLabel: "vs. ChatGPT Plus",
        listingsLabel: "elke maand inbegrepen",
        speedLabel: "van foto's naar concept",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "€ 3,99",
            comparisonValue: "~80% goedkoper",
            listingsValue: "75 advertenties",
            speedValue: "Gemiddeld 5 seconden",
          },
          pro: {
            name: "Pro",
            priceValue: "€ 9,99",
            comparisonValue: "~50% goedkoper",
            listingsValue: "250 advertenties",
            speedValue: "Gemiddeld 5 seconden",
          },
          business: {
            name: "Business",
            priceValue: "€ 19,99",
            comparisonValue: "Vergelijkbare prijs",
            listingsValue: "600 advertenties",
            speedValue: "Gemiddeld 5 seconden",
          },
        },
      },
      featuresTitle: "AI-assistent voor je advertenties",
      featuresSubtitle:
        "Zet itemfoto's om in concepttitels en -beschrijvingen om te controleren.",
      feature1Title: "Duidelijke concepten",
      feature1Body:
        "Maak een titel en beschrijving van de zichtbare details op je foto's.",
      feature2Title: "Foto’s per item ordenen",
      feature2Body:
        "Groepeer gemengde foto’s per item voordat je advertentieconcepten maakt.",
      feature3Title: "Slimme AI-technologie",
      feature3Body:
        "Aangedreven door geavanceerde taalmodellen voor modeadvertenties.",
      howItWorksTitle: "Hoe het werkt",
      howItWorksSubtitle: "Professionele listings in drie eenvoudige stappen",
      step1Title: "Installeer de extensie",
      step1Body:
        "Voeg de advertentie-assistent in seconden toe aan je browser. Gratis starten.",
      step2Title: "Voeg foto's toe en genereer",
      step2Body:
        "Upload foto's en klik op Genereren voor direct geoptimaliseerde listingtekst.",
      step3Title: "Controleer en publiceer",
      step3Body:
        "Controleer het concept, pas het aan en publiceer wanneer je klaar bent.",
      finalCtaTitle: "Klaar voor je volgende advertentie?",
      finalCtaBody:
        "Gebruik AutoLister voor bewerkbare titels en beschrijvingen vanuit je foto's.",
      getStartedFree: "Gratis beginnen",
    },
    pricing: {
      safetyTitle: "Geen Vinted-account nodig",
      safetyBody: "Je controleert en plaatst je advertenties zelf.",
      mostPopular: "Meest populair",
      perMonth: "/maand",
      perForever: "/altijd",
      freePlanName: "Gratis proberen",
      freePlanSubtitle: "Ontdek AutoLister AI",
      freePlanCta: "Gratis proberen",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Perfect voor af-en-toe verkopers",
      starterPlanCta: "Starter kiezen",
      proPlanName: "Pro",
      proPlanSubtitle: "Voor actieve verkopers",
      proPlanCta: "Pro kiezen",
      businessPlanName: "Business",
      businessPlanSubtitle: "Voor doorverkopers en grote volumes",
      businessPlanCta: "Business kiezen",
      creditPackEyebrow: "Eenmalige top-up",
      creditPackTitle: "Een eenmalige top-up nodig?",
      creditPackBody:
        "Koop {credits} extra listingcredits voor {price}. Eenmalige betaling. Geen verplichting.",
      creditPackCta: "{credits} credits kopen",
      aiGeneratedTitles: "AI-gegenereerde titels en beschrijvingen",
      savedNote: "Herbruikbare verkopersnotitie",
      phoneUpload:
        "Foto-upload via telefoon (binnenkort alleen Pro en Business)",
      seeIfYouLikeIt: "Probeer het eerst",
      everythingInStarter: "Alles van Starter",
      changeAiTone: "AI-schrijftoon aanpassen",
      emojiSupport: "Emoji-ondersteuning",
      noDailyLimit: "Geen daglimiet",
      listingsPerDay: "/ dag",
      listingsPerMonth: "/ maand",
      lifetimeListings: "advertenties in totaal",
      everythingInPro: "Alles van Pro",
      highestDailyLimits: "Hoogste daglimieten",
      dedicatedSupport: "Toegewijde ondersteuning",
      priorityProcessing: "Prioritaire verwerking",
      noCard: "Geen creditcard nodig",
      instantAccess: "Direct toegang tot gratis functies.",
      helpChoosing: "Hulp nodig bij kiezen?",
      emailSupport: "Mail ons supportteam ->",
    },
  },
  pl: {
    home: {
      heroBadgePrimary:
        "Asystent AI do opisów i ogłoszeń · Ty zachowujesz kontrolę",
      watchDemo: "Obejrzyj demo",
      videoCaption: "Zobacz w 15 sekund, jak to działa",
      publicStatsAriaLabel: "Publiczne statystyki użycia AutoLister",
      publicStatsGenerationsLabel: "przygotowanych ogłoszeń",
      screenshotPreviewLabel: "Zrzuty nowej wersji",
      screenshotPreviewHint: "Otwórz pełny rozmiar",
      screenshotPreviewBadge: "Nowe",
      screenshotPreviewPrimary: "Nowy główny zrzut",
      screenshotPreviewSecondary: "Nowy zrzut funkcji",
      screenshotModalEyebrow: "Nowe zrzuty AutoLister",
      screenshotModalHint: "Zamknij podgląd, aby kontynuować na stronie.",
      screenshotModalClose: "Zamknij podgląd",
      screenshotModalCta: "Dodaj do Chrome za darmo",
      heroBullet1: "Tworzy tytuły, opisy i hashtagi na podstawie zdjęć",
      heroBullet2: "Prześlij zdjęcia z telefonu za pomocą kodu QR.",
      heroBullet3: "Sprawdzasz każde ogłoszenie przed publikacją",
      addToChrome: "Zainstaluj rozszerzenie AutoLister",
      addToChromeNote: "To jest darmowe",
      testimonialQuote:
        "Dużo szybciej, gdy dodaję kilka rzeczy naraz. Pierwszy szkic jest gotowy w kilka sekund.",
      testimonialAuthor: "— Otília N., sprzedawczyni",
      tierProof: {
        ariaLabel: "Wartość planów AutoLister",
        tierLabel: "Plan",
        chooseTier: "Wypróbuj najpierw za darmo",
        noCardRequired: "Karta płatnicza nie jest wymagana",
        priceLabel: "miesięcznie",
        comparisonLabel: "vs ChatGPT Plus",
        listingsLabel: "co miesiąc w cenie",
        speedLabel: "od zdjęć do wersji roboczej",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "~80% taniej",
            listingsValue: "75 ogłoszeń",
            speedValue: "Średnio 5 sekund",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "~50% taniej",
            listingsValue: "250 ogłoszeń",
            speedValue: "Średnio 5 sekund",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Porównywalna cena",
            listingsValue: "600 ogłoszeń",
            speedValue: "Średnio 5 sekund",
          },
        },
      },
      featuresTitle: "Asystent AI do tworzenia ogłoszeń",
      featuresSubtitle:
        "Utwórz szkic ogłoszenia ze zdjęć i sprawdź go przed publikacją.",
      feature1Title: "Tytuły i opisy ze zdjęć",
      feature1Body:
        "Utwórz tytuł i opis na podstawie szczegółów widocznych na zdjęciach.",
      feature2Title: "Pogrupuj zdjęcia według przedmiotu",
      feature2Body: "Przygotuj jedno ogłoszenie na każdy przedmiot.",
      feature3Title: "Inteligentna technologia AI",
      feature3Body:
        "Twórz opisy na podstawie szczegółów widocznych na zdjęciach.",
      howItWorksTitle: "Jak to działa",
      howItWorksSubtitle: "Przygotuj ogłoszenie w trzech krokach",
      step1Title: "Zainstaluj rozszerzenie",
      step1Body: "Dodaj rozszerzenie do Chrome. Możesz zacząć za darmo.",
      step2Title: "Dodaj zdjęcia i utwórz szkic",
      step2Body:
        "Dodaj zdjęcia, a AutoLister przygotuje tytuł i opis ogłoszenia.",
      step3Title: "Sprawdź i opublikuj",
      step3Body:
        "Sprawdź wersję roboczą, popraw ją i opublikuj, gdy będzie gotowa.",
      finalCtaTitle: "Przygotuj kolejne ogłoszenie",
      finalCtaBody:
        "Użyj AutoLister, aby przygotować edytowalne tytuły i opisy ze zdjęć.",
      getStartedFree: "Zacznij za darmo",
    },
    pricing: {
      safetyTitle: "Nie potrzebujesz konta na Vinted",
      safetyBody: "Samodzielnie sprawdzasz i publikujesz swoje ogłoszenia.",
      mostPopular: "Najpopularniejszy",
      perMonth: "/miesiąc",
      perForever: "/zawsze",
      freePlanName: "Bezpłatna próba",
      freePlanSubtitle: "Wypróbuj AutoLister AI",
      freePlanCta: "Wypróbuj za darmo",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Gdy sprzedajesz od czasu do czasu",
      starterPlanCta: "Wybierz Starter",
      proPlanName: "Pro",
      proPlanSubtitle: "Gdy sprzedajesz regularnie",
      proPlanCta: "Wybierz Pro",
      businessPlanName: "Business",
      businessPlanSubtitle: "Gdy wystawiasz dużo przedmiotów",
      businessPlanCta: "Wybierz Business",
      creditPackEyebrow: "Pakiet jednorazowy",
      creditPackTitle: "Potrzebujesz dodatkowych ogłoszeń?",
      creditPackBody:
        "Kup {credits} dodatkowych kredytów na ogłoszenia za {price}. Płacisz jednorazowo.",
      creditPackCta: "Kup {credits} kredytów",
      aiGeneratedTitles: "Tytuły i opisy tworzone przez AI",
      savedNote: "Zapisana notatka sprzedawcy",
      phoneUpload: "Przesyłanie zdjęć z telefonu",
      seeIfYouLikeIt: "Sprawdź przed zakupem",
      everythingInStarter: "Wszystko ze Starter",
      changeAiTone: "Zmiana tonu pisania AI",
      emojiSupport: "Obsługa emoji",
      noDailyLimit: "Brak limitu dziennego",
      listingsPerDay: "/ dzień",
      listingsPerMonth: "/ miesiąc",
      lifetimeListings: "ogłoszeń łącznie",
      everythingInPro: "Wszystko z Pro",
      highestDailyLimits: "Najwyższe limity dzienne",
      dedicatedSupport: "Dedykowane wsparcie",
      priorityProcessing: "Priorytetowe przetwarzanie",
      noCard: "Karta płatnicza nie jest wymagana",
      instantAccess: "Od razu skorzystasz z darmowych funkcji.",
      helpChoosing: "Potrzebujesz pomocy w wyborze planu?",
      emailSupport: "Napisz do nas",
    },
  },
  es: {
    home: {
      heroBadgePrimary:
        "Asistente IA para descripciones y anuncios · Tú tienes el control",
      watchDemo: "Ver demo",
      videoCaption: "Mira cómo funciona en 15 segundos",
      publicStatsAriaLabel: "Estadísticas públicas de uso de AutoLister",
      publicStatsGenerationsLabel: "anuncios preparados",
      screenshotPreviewLabel: "Capturas de la nueva versión",
      screenshotPreviewHint: "Abrir a tamaño completo",
      screenshotPreviewBadge: "Nuevo",
      screenshotPreviewPrimary: "Nueva captura principal",
      screenshotPreviewSecondary: "Nueva captura de función",
      screenshotModalEyebrow: "Nuevas capturas de AutoLister",
      screenshotModalHint: "Cierra esta vista previa para seguir en la página.",
      screenshotModalClose: "Cerrar vista previa",
      screenshotModalCta: "Añadir a Chrome gratis",
      heroBullet1: "Crea títulos, descripciones y hashtags desde tus fotos",
      heroBullet2: "Sin copiar y pegar. Sin enviar fotos por correo.",
      heroBullet3: "Revisas cada anuncio antes de publicarlo",
      addToChrome: "Instalar la extensión AutoLister",
      addToChromeNote: "Es gratis",
      testimonialQuote:
        "Mucho mas rapido cuando subo varios articulos. El primer borrador esta listo en segundos.",
      testimonialAuthor: "— Otília N., vendedora",
      tierProof: {
        ariaLabel: "Valor de los planes de AutoLister",
        tierLabel: "Plan",
        chooseTier: "Pruébalo gratis primero",
        noCardRequired: "No se requiere tarjeta",
        priceLabel: "al mes",
        comparisonLabel: "vs ChatGPT Plus",
        listingsLabel: "incluidos cada mes",
        speedLabel: "de fotos a borrador",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "~80 % más barato",
            listingsValue: "75 anuncios",
            speedValue: "5 segundos de media",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "~50 % más barato",
            listingsValue: "250 anuncios",
            speedValue: "5 segundos de media",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Precio comparable",
            listingsValue: "600 anuncios",
            speedValue: "5 segundos de media",
          },
        },
      },
      featuresTitle: "Un asistente IA para borradores de anuncios",
      featuresSubtitle:
        "Convierte fotos de artículos en títulos y descripciones para revisar.",
      feature1Title: "Borradores claros",
      feature1Body:
        "Crea un título y una descripción con los detalles visibles en tus fotos.",
      feature2Title: "Organiza las fotos por artículo",
      feature2Body:
        "Agrupa fotos mezcladas en artículos separados antes de crear los borradores de tus anuncios.",
      feature3Title: "IA para anuncios",
      feature3Body:
        "Impulsado por modelos de lenguaje avanzados para anuncios de moda.",
      howItWorksTitle: "Cómo funciona",
      howItWorksSubtitle: "Anuncios profesionales en tres pasos simples",
      step1Title: "Instala la extensión",
      step1Body: "Añade la extensión a Chrome. Puedes empezar gratis.",
      step2Title: "Sube fotos y genera",
      step2Body:
        "Sube tus fotos y pulsa Generar para obtener texto optimizado al instante.",
      step3Title: "Revisa y publica",
      step3Body:
        "Revisa el borrador, ajústalo si hace falta y publícalo cuando esté listo.",
      finalCtaTitle: "¿Listo para preparar tu próximo anuncio?",
      finalCtaBody:
        "Usa AutoLister para preparar títulos y descripciones editables desde tus fotos.",
      getStartedFree: "Empieza gratis",
    },
    pricing: {
      safetyTitle: "No necesitas una cuenta de Vinted",
      safetyBody: "Tú revisas y publicas tus anuncios.",
      mostPopular: "Más popular",
      perMonth: "/mes",
      perForever: "/siempre",
      freePlanName: "Prueba gratuita",
      freePlanSubtitle: "Descubre AutoLister AI",
      freePlanCta: "Probar gratis",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Perfecto para vendedores ocasionales",
      starterPlanCta: "Elegir Starter",
      proPlanName: "Pro",
      proPlanSubtitle: "Para vendedores activos",
      proPlanCta: "Elegir Pro",
      businessPlanName: "Business",
      businessPlanSubtitle: "Para quienes publican muchos anuncios",
      businessPlanCta: "Elegir Business",
      creditPackEyebrow: "Extra puntual",
      creditPackTitle: "¿Necesitas créditos extra?",
      creditPackBody:
        "Compra {credits} créditos para anuncios por {price}. Es un pago único.",
      creditPackCta: "Comprar {credits} créditos",
      aiGeneratedTitles: "Títulos y descripciones generados con IA",
      savedNote: "Nota de vendedor reutilizable",
      phoneUpload: "Subida de fotos desde el móvil",
      seeIfYouLikeIt: "Pruébalo primero",
      everythingInStarter: "Todo lo de Starter",
      changeAiTone: "Cambiar tono de escritura IA",
      emojiSupport: "Soporte de emojis",
      noDailyLimit: "Sin límite diario",
      listingsPerDay: "/ día",
      listingsPerMonth: "/ mes",
      lifetimeListings: "anuncios en total",
      everythingInPro: "Todo lo de Pro",
      highestDailyLimits: "Límites diarios más altos",
      dedicatedSupport: "Soporte dedicado",
      priorityProcessing: "Procesamiento prioritario",
      noCard: "No se requiere tarjeta",
      instantAccess: "Acceso inmediato a las funciones gratuitas.",
      helpChoosing: "¿Necesitas ayuda para elegir?",
      emailSupport: "Escríbenos",
    },
  },
  it: {
    home: {
      heroBadgePrimary: "Assistente AI per descrizioni e annunci · Decidi tu",
      watchDemo: "Guarda demo",
      videoCaption: "Scopri come funziona in 15 secondi",
      publicStatsAriaLabel: "Statistiche pubbliche di utilizzo di AutoLister",
      publicStatsGenerationsLabel: "annunci preparati",
      screenshotPreviewLabel: "Screenshot nuova versione",
      screenshotPreviewHint: "Apri a schermo intero",
      screenshotPreviewBadge: "Nuovo",
      screenshotPreviewPrimary: "Nuovo screenshot principale",
      screenshotPreviewSecondary: "Nuovo screenshot funzione",
      screenshotModalEyebrow: "Nuovi screenshot AutoLister",
      screenshotModalHint:
        "Chiudi questa anteprima per continuare nella pagina.",
      screenshotModalClose: "Chiudi anteprima",
      screenshotModalCta: "Aggiungi a Chrome gratis",
      heroBullet1: "Crea titoli, descrizioni e hashtag dalle tue foto",
      heroBullet2: "Nessun copia-incolla. Nessun invio di foto via email.",
      heroBullet3: "Controlli ogni annuncio prima di pubblicarlo",
      addToChrome: "Installa l’estensione AutoLister",
      addToChromeNote: "E gratis",
      testimonialQuote:
        "Molto piu veloce quando carico piu articoli insieme. La prima bozza e pronta in pochi secondi.",
      testimonialAuthor: "— Otília N., venditrice",
      tierProof: {
        ariaLabel: "Valore dei piani AutoLister",
        tierLabel: "Piano",
        chooseTier: "Prova prima gratuitamente",
        noCardRequired: "Nessuna carta di credito richiesta",
        priceLabel: "al mese",
        comparisonLabel: "vs ChatGPT Plus",
        listingsLabel: "inclusi ogni mese",
        speedLabel: "dalle foto alla bozza",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "~80% più economico",
            listingsValue: "75 annunci",
            speedValue: "5 secondi in media",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "~50% più economico",
            listingsValue: "250 annunci",
            speedValue: "5 secondi in media",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Prezzo comparabile",
            listingsValue: "600 annunci",
            speedValue: "5 secondi in media",
          },
        },
      },
      featuresTitle: "Un assistente IA per le bozze degli annunci",
      featuresSubtitle:
        "Trasforma le foto degli articoli in titoli e descrizioni da controllare.",
      feature1Title: "Bozze chiare",
      feature1Body:
        "Crea un titolo e una descrizione dai dettagli visibili nelle foto.",
      feature2Title: "Organizza le foto per articolo",
      feature2Body:
        "Raggruppa foto miste in articoli separati prima di creare le bozze degli annunci.",
      feature3Title: "Tecnologia AI Intelligente",
      feature3Body:
        "Alimentato da modelli linguistici avanzati per annunci di moda.",
      howItWorksTitle: "Come funziona",
      howItWorksSubtitle: "Annunci professionali in tre passaggi semplici",
      step1Title: "Installa l'estensione",
      step1Body:
        "Aggiungi l'assistente per annunci al browser in pochi secondi. Inizio gratuito.",
      step2Title: "Aggiungi foto e genera",
      step2Body:
        "Carica le foto e clicca Genera per ottenere subito testi ottimizzati.",
      step3Title: "Controlla e pubblica",
      step3Body:
        "Controlla la bozza, modificala se serve e pubblicala quando è pronta.",
      finalCtaTitle: "Pronto a preparare il prossimo annuncio?",
      finalCtaBody:
        "Usa AutoLister per preparare titoli e descrizioni modificabili dalle tue foto.",
      getStartedFree: "Inizia gratis",
    },
    pricing: {
      safetyTitle: "Non serve un account Vinted",
      safetyBody: "Controlli e pubblichi tu i tuoi annunci.",
      mostPopular: "Piu popolare",
      perMonth: "/mese",
      perForever: "/a vita",
      freePlanName: "Prova gratuita",
      freePlanSubtitle: "Scopri AutoLister AI",
      freePlanCta: "Prova gratis",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Perfetto per i venditori occasionali",
      starterPlanCta: "Scegli Starter",
      proPlanName: "Pro",
      proPlanSubtitle: "Per i venditori attivi",
      proPlanCta: "Scegli Pro",
      businessPlanName: "Business",
      businessPlanSubtitle: "Per rivenditori e alti volumi",
      businessPlanCta: "Scegli Business",
      creditPackEyebrow: "Ricarica una tantum",
      creditPackTitle: "Ti serve una ricarica una tantum?",
      creditPackBody:
        "Compra {credits} crediti extra per annunci a {price}. Pagamento unico. Nessun impegno.",
      creditPackCta: "Compra {credits} crediti",
      aiGeneratedTitles: "Titoli e descrizioni generati dall'AI",
      savedNote: "Nota venditore riutilizzabile",
      phoneUpload: "Upload da telefono (presto solo per Pro e Business)",
      seeIfYouLikeIt: "Provalo prima di decidere",
      everythingInStarter: "Tutto di Starter",
      changeAiTone: "Cambia il tono di scrittura AI",
      emojiSupport: "Supporto emoji",
      noDailyLimit: "Nessun limite giornaliero",
      listingsPerDay: "/ giorno",
      listingsPerMonth: "/ mese",
      lifetimeListings: "annunci in totale",
      everythingInPro: "Tutto di Pro",
      highestDailyLimits: "Limiti giornalieri massimi",
      dedicatedSupport: "Supporto dedicato",
      priorityProcessing: "Elaborazione prioritaria",
      noCard: "Nessuna carta di credito richiesta",
      instantAccess: "Accesso immediato alle funzioni gratuite.",
      helpChoosing: "Hai bisogno di aiuto per scegliere?",
      emailSupport: "Contatta il supporto ->",
    },
  },
  pt: {
    home: {
      heroBadgePrimary:
        "Assistente de IA para anúncios que podes rever antes de publicar",
      watchDemo: "Ver demo",
      videoCaption: "Vê como funciona em 15 segundos",
      publicStatsAriaLabel: "Estatísticas públicas de utilização do AutoLister",
      publicStatsGenerationsLabel: "anúncios preparados",
      screenshotPreviewLabel: "Capturas da nova versão",
      screenshotPreviewHint: "Abrir em tamanho real",
      screenshotPreviewBadge: "Novo",
      screenshotPreviewPrimary: "Nova captura principal",
      screenshotPreviewSecondary: "Nova captura de funcionalidade",
      screenshotModalEyebrow: "Novas capturas AutoLister",
      screenshotModalHint: "Fecha a pré-visualização para voltar à página.",
      screenshotModalClose: "Fechar pré-visualização",
      screenshotModalCta: "Adicionar ao Chrome grátis",
      heroBullet1:
        "Cria títulos, descrições e hashtags a partir das tuas fotos",
      heroBullet2: "Sem copiar e colar. Sem enviar fotos por email.",
      heroBullet3: "Revê cada anúncio antes de publicar",
      addToChrome: "Instalar a extensão AutoLister",
      addToChromeNote: "É grátis",
      testimonialQuote:
        "Muito mais rápido quando carrego vários artigos de uma vez. O primeiro rascunho fica pronto em segundos.",
      testimonialAuthor: "— Otília N., vendedora",
      tierProof: {
        ariaLabel: "Valor dos planos AutoLister",
        tierLabel: "Plano",
        chooseTier: "Experimenta grátis",
        noCardRequired: "Não é necessário cartão",
        priceLabel: "por mês",
        comparisonLabel: "vs ChatGPT Plus",
        listingsLabel: "incluídos todos os meses",
        speedLabel: "das fotos ao rascunho",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "~80% mais barato",
            listingsValue: "75 anúncios",
            speedValue: "5 segundos em média",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "~50% mais barato",
            listingsValue: "250 anúncios",
            speedValue: "5 segundos em média",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Preço comparável",
            listingsValue: "600 anúncios",
            speedValue: "5 segundos em média",
          },
        },
      },
      featuresTitle: "Um assistente de IA para os teus anúncios",
      featuresSubtitle:
        "Cria títulos e descrições a partir das tuas fotos. Podes rever o texto antes de publicar.",
      feature1Title: "Títulos e descrições a partir de fotos",
      feature1Body:
        "Aproveita os detalhes visíveis nas fotos para descrever cada artigo.",
      feature2Title: "Organiza as fotos por artigo",
      feature2Body:
        "Agrupa as fotos de cada artigo antes de criar os rascunhos.",
      feature3Title: "IA para anúncios",
      feature3Body:
        "Cria descrições a partir dos detalhes que se veem nas fotos.",
      howItWorksTitle: "Como funciona",
      howItWorksSubtitle: "Prepara um anúncio em três passos",
      step1Title: "Instala a extensão",
      step1Body: "Adiciona a extensão ao Chrome. Podes começar grátis.",
      step2Title: "Adiciona fotos e cria o rascunho",
      step2Body:
        "Carrega as fotos e deixa o AutoLister preparar um título e uma descrição.",
      step3Title: "Revê e publica",
      step3Body:
        "Revê o rascunho, corrige o que for preciso e publica quando quiseres.",
      finalCtaTitle: "Prepara o teu próximo anúncio",
      finalCtaBody:
        "Usa o AutoLister para criar títulos e descrições editáveis a partir das tuas fotos.",
      getStartedFree: "Começa grátis",
    },
    pricing: {
      safetyTitle: "Não precisas de uma conta Vinted",
      safetyBody: "És tu que revês e publicas os teus anúncios.",
      mostPopular: "Mais popular",
      perMonth: "/mês",
      perForever: "/para sempre",
      freePlanName: "Teste gratuito",
      freePlanSubtitle: "Experimenta o AutoLister AI",
      freePlanCta: "Experimenta grátis",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Para quem vende de vez em quando",
      starterPlanCta: "Escolher Starter",
      proPlanName: "Pro",
      proPlanSubtitle: "Para quem vende com regularidade",
      proPlanCta: "Escolher Pro",
      businessPlanName: "Business",
      businessPlanSubtitle: "Para quem publica muitos anúncios",
      businessPlanCta: "Escolher Business",
      creditPackEyebrow: "Pack de compra única",
      creditPackTitle: "Precisas de mais créditos?",
      creditPackBody:
        "Compra {credits} créditos para anúncios por {price}. Pagas uma só vez.",
      creditPackCta: "Compra {credits} créditos",
      aiGeneratedTitles: "Títulos e descrições criados com IA",
      savedNote: "Nota de vendedor reutilizável",
      phoneUpload: "Envio de fotos pelo telemóvel",
      seeIfYouLikeIt: "Experimenta primeiro",
      everythingInStarter: "Tudo do Starter",
      changeAiTone: "Personalização do tom de escrita",
      emojiSupport: "Emojis nos anúncios",
      noDailyLimit: "Sem limite diário",
      listingsPerDay: "/ dia",
      listingsPerMonth: "/ mês",
      lifetimeListings: "anúncios no total",
      everythingInPro: "Tudo do Pro",
      highestDailyLimits: "Limites diários mais altos",
      dedicatedSupport: "Suporte dedicado",
      priorityProcessing: "Processamento prioritário",
      noCard: "Sem cartão de crédito",
      instantAccess: "Acesso imediato a funcionalidades gratuitas.",
      helpChoosing: "Precisas de ajuda a escolher?",
      emailSupport: "Envia-nos um email",
    },
  },
  el: {
    home: {
      heroBadgePrimary: "Βοηθός AI για αγγελίες · Εσείς έχετε τον έλεγχο",
      watchDemo: "Δείτε την επίδειξη",
      videoCaption: "Δείτε πώς λειτουργεί σε 15 δευτερόλεπτα",
      publicStatsAriaLabel: "Δημόσια στατιστικά χρήσης του AutoLister",
      publicStatsGenerationsLabel: "αγγελίες ετοιμάστηκαν",
      screenshotPreviewLabel: "Στιγμιότυπα της νέας έκδοσης",
      screenshotPreviewHint: "Άνοιγμα σε πλήρες μέγεθος",
      screenshotPreviewBadge: "Νέο",
      screenshotPreviewPrimary: "Στιγμιότυπο της νέας αρχικής οθόνης",
      screenshotPreviewSecondary: "Στιγμιότυπο της νέας λειτουργίας",
      screenshotModalEyebrow: "Νέα στιγμιότυπα του AutoLister",
      screenshotModalHint:
        "Κλείστε την προεπισκόπηση για να συνεχίσετε στη σελίδα.",
      screenshotModalClose: "Κλείσιμο προεπισκόπησης",
      screenshotModalCta: "Δωρεάν προσθήκη στο Chrome",
      heroBullet1:
        "Δημιουργεί τίτλους, περιγραφές και hashtags από τις φωτογραφίες σας",
      heroBullet2:
        "Χωρίς αντιγραφή και επικόλληση ή αποστολή φωτογραφιών με email.",
      heroBullet3: "Ελέγχετε κάθε αγγελία πριν τη δημοσιεύσετε",
      addToChrome: "Εγκαταστήστε την επέκταση AutoLister",
      addToChromeNote: "Δωρεάν",
      testimonialQuote:
        "Γίνεται πολύ πιο γρήγορα όταν ανεβάζω πολλά είδη. Το πρώτο προσχέδιο είναι έτοιμο σε δευτερόλεπτα.",
      testimonialAuthor: "Otília N., πωλήτρια",
      tierProof: {
        ariaLabel: "Σύγκριση πακέτων AutoLister",
        tierLabel: "Πακέτο",
        chooseTier: "Δοκιμάστε πρώτα δωρεάν",
        noCardRequired: "Δεν χρειάζεται πιστωτική κάρτα",
        priceLabel: "τον μήνα",
        comparisonLabel: "σε σύγκριση με το ChatGPT Plus",
        listingsLabel: "περιλαμβάνονται κάθε μήνα",
        speedLabel: "από τις φωτογραφίες στο προσχέδιο",
        tiers: {
          starter: {
            name: "Starter",
            priceValue: "3,99 €",
            comparisonValue: "Περίπου 80% οικονομικότερο",
            listingsValue: "75 αγγελίες",
            speedValue: "5 δευτερόλεπτα κατά μέσο όρο",
          },
          pro: {
            name: "Pro",
            priceValue: "9,99 €",
            comparisonValue: "Περίπου 50% οικονομικότερο",
            listingsValue: "250 αγγελίες",
            speedValue: "5 δευτερόλεπτα κατά μέσο όρο",
          },
          business: {
            name: "Business",
            priceValue: "19,99 €",
            comparisonValue: "Παρόμοια τιμή",
            listingsValue: "600 αγγελίες",
            speedValue: "5 δευτερόλεπτα κατά μέσο όρο",
          },
        },
      },
      featuresTitle: "Περιγραφές αγγελιών για το Vinted με AI",
      featuresSubtitle:
        "Από τις φωτογραφίες σας σε τίτλους και περιγραφές που μπορείτε να ελέγξετε και να επεξεργαστείτε.",
      feature1Title: "Ξεκάθαρα προσχέδια αγγελιών",
      feature1Body:
        "Δημιουργήστε τίτλο και περιγραφή από τις λεπτομέρειες που φαίνονται στις φωτογραφίες σας.",
      feature2Title: "Οργανώστε τις φωτογραφίες ανά είδος",
      feature2Body:
        "Ομαδοποιήστε τις φωτογραφίες σας ανά είδος πριν δημιουργήσετε τα προσχέδια.",
      feature3Title: "Εντοπισμός λεπτομερειών με AI",
      feature3Body:
        "Το AI εντοπίζει τις ορατές λεπτομέρειες του είδους και ετοιμάζει κείμενο αγγελίας που μπορείτε να επεξεργαστείτε.",
      howItWorksTitle: "Πώς λειτουργεί",
      howItWorksSubtitle: "Ετοιμάστε τις αγγελίες σας σε τρία απλά βήματα",
      step1Title: "Εγκαταστήστε την επέκταση",
      step1Body:
        "Προσθέστε τον βοηθό αγγελιών στον browser σας. Ξεκινάτε δωρεάν.",
      step2Title: "Προσθέστε φωτογραφίες",
      step2Body:
        "Ανεβάστε φωτογραφίες στη φόρμα αγγελίας ή στείλτε τες από το κινητό σας. Στη συνέχεια, πατήστε «Δημιουργία».",
      step3Title: "Ελέγξτε και δημοσιεύστε",
      step3Body:
        "Ελέγξτε το προσχέδιο, διορθώστε ό,τι χρειάζεται και δημοσιεύστε το όταν είστε έτοιμοι.",
      finalCtaTitle: "Ετοιμάζετε την επόμενη αγγελία σας;",
      finalCtaBody:
        "Χρησιμοποιήστε το AutoLister για να φτιάξετε τίτλους και περιγραφές που μπορείτε να επεξεργαστείτε, απευθείας από τις φωτογραφίες σας.",
      getStartedFree: "Ξεκινήστε δωρεάν",
    },
    pricing: {
      safetyTitle: "Δεν χρειάζεται λογαριασμός Vinted",
      safetyBody: "Εσείς ελέγχετε και δημοσιεύετε τις αγγελίες σας.",
      mostPopular: "Πιο δημοφιλές",
      perMonth: "/μήνα",
      perForever: "χωρίς λήξη",
      freePlanName: "Δωρεάν δοκιμή",
      freePlanSubtitle: "Γνωρίστε το AutoLister AI",
      freePlanCta: "Δοκιμάστε δωρεάν",
      starterPlanName: "Starter",
      starterPlanSubtitle: "Για πωλήσεις πού και πού",
      starterPlanCta: "Επιλέξτε Starter",
      proPlanName: "Pro",
      proPlanSubtitle: "Για όσους πουλούν συχνά",
      proPlanCta: "Επιλέξτε Pro",
      businessPlanName: "Business",
      businessPlanSubtitle: "Για μεταπωλητές και πολλές αγγελίες",
      businessPlanCta: "Επιλέξτε Business",
      creditPackEyebrow: "Εφάπαξ αγορά",
      creditPackTitle: "Χρειάζεστε επιπλέον αγγελίες;",
      creditPackBody:
        "Αγοράστε {credits} πιστώσεις για {price}. Μία πληρωμή, χωρίς δέσμευση.",
      creditPackCta: "Αγορά {credits} πιστώσεων",
      aiGeneratedTitles: "Τίτλοι και περιγραφές με AI",
      savedNote: "Επαναχρησιμοποιήσιμη σημείωση πωλητή",
      phoneUpload: "Ανέβασμα από κινητό (σύντομα μόνο για Pro και Business)",
      seeIfYouLikeIt: "Δοκιμάστε το πρώτα",
      everythingInStarter: "Όλα όσα περιλαμβάνει το Starter",
      changeAiTone: "Αλλαγή ύφους γραφής",
      emojiSupport: "Υποστήριξη emoji",
      noDailyLimit: "Χωρίς ημερήσιο όριο",
      listingsPerDay: "/ ημέρα",
      listingsPerMonth: "/ μήνα",
      lifetimeListings: "αγγελίες συνολικά",
      everythingInPro: "Όλα όσα περιλαμβάνει το Pro",
      highestDailyLimits: "Υψηλότερα ημερήσια όρια",
      dedicatedSupport: "Εξειδικευμένη υποστήριξη",
      priorityProcessing: "Επεξεργασία κατά προτεραιότητα",
      noCard: "Δεν χρειάζεται πιστωτική κάρτα",
      instantAccess: "Άμεση πρόσβαση στις δωρεάν λειτουργίες.",
      helpChoosing: "Χρειάζεστε βοήθεια για να διαλέξετε;",
      emailSupport: "Στείλτε μας email →",
    },
  },
};
