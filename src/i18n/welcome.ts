export const SUPPORTED_WELCOME_LOCALES = [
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

export type WelcomeLocale = (typeof SUPPORTED_WELCOME_LOCALES)[number];

export const DEFAULT_WELCOME_LOCALE: WelcomeLocale = "en";

const LOCALE_SET = new Set<string>(SUPPORTED_WELCOME_LOCALES);

type WelcomeCopy = {
  seoTitle: string;
  heroBadge: string;
  installTitle: string;
  installSubtitle: string;
  draftIntro: string;
  primaryCta: string;
  selectedPlanTemplate: string;
  continuePlanTemplate: string;
  openingSignIn: string;
  finishSignIn: string;
  openingCheckout: string;
  checkoutError: string;
};

export const WELCOME_COPY: Record<WelcomeLocale, WelcomeCopy> = {
  en: {
    seoTitle: "Welcome to AutoLister AI | Start Selling on Vinted in Seconds",
    heroBadge: "Extension installed",
    installTitle: "Create your first listing",
    installSubtitle:
      "Sign in to AutoLister on Vinted. Add your item photos and click Generate to draft a title and description.",
    draftIntro:
      "Add your photos on Vinted and click Generate. Your first draft is free without signing in to AutoLister.",
    primaryCta: "Open Vinted",
    selectedPlanTemplate: "{plan} selected",
    continuePlanTemplate: "Continue with {plan}",
    openingSignIn: "Opening AutoLister AI...",
    finishSignIn: "Finish signing in to continue.",
    openingCheckout: "Opening secure checkout...",
    checkoutError: "Could not continue. Please try again.",
  },
  fr: {
    seoTitle:
      "Bienvenue sur AutoLister AI | Vendez sur Vinted en quelques secondes",
    heroBadge: "Extension installée",
    installTitle: "Créez votre première annonce",
    installSubtitle:
      "Connectez-vous à AutoLister sur Vinted. Ajoutez vos photos et cliquez sur Générer pour préparer le titre et la description.",
    draftIntro:
      "Ajoutez vos photos sur Vinted et cliquez sur Générer. Votre premier brouillon est gratuit, sans connexion à AutoLister.",
    primaryCta: "Ouvrir Vinted",
    selectedPlanTemplate: "{plan} sélectionné",
    continuePlanTemplate: "Continuer avec {plan}",
    openingSignIn: "Ouverture d’AutoLister AI...",
    finishSignIn: "Terminez la connexion pour continuer.",
    openingCheckout: "Ouverture du paiement sécurisé...",
    checkoutError: "Impossible de continuer. Réessayez.",
  },
  de: {
    seoTitle: "Willkommen bei AutoLister AI | In Sekunden auf Vinted verkaufen",
    heroBadge: "Erweiterung installiert",
    installTitle: "Erstelle dein erstes Inserat",
    installSubtitle:
      "Melde dich auf Vinted bei AutoLister an. Lade deine Fotos hoch und klicke auf Generieren, um Titel und Beschreibung zu erstellen.",
    draftIntro:
      "Lade deine Fotos auf Vinted hoch und klicke auf Generieren. Dein erster Entwurf ist kostenlos, ohne Anmeldung bei AutoLister.",
    primaryCta: "Vinted öffnen",
    selectedPlanTemplate: "{plan} ausgewählt",
    continuePlanTemplate: "Weiter mit {plan}",
    openingSignIn: "AutoLister AI wird geöffnet...",
    finishSignIn: "Schließe die Anmeldung ab, um fortzufahren.",
    openingCheckout: "Sicherer Checkout wird geöffnet...",
    checkoutError: "Fortfahren nicht möglich. Versuche es erneut.",
  },
  nl: {
    seoTitle: "Welkom bij AutoLister AI | Verkoop op Vinted in seconden",
    heroBadge: "Extensie geïnstalleerd",
    installTitle: "Maak je eerste advertentie",
    installSubtitle:
      "Meld je op Vinted aan bij AutoLister. Voeg je foto’s toe en klik op Genereren voor een titel en beschrijving.",
    draftIntro:
      "Voeg je foto’s toe op Vinted en klik op Genereren. Je eerste concept is gratis, zonder in te loggen bij AutoLister.",
    primaryCta: "Vinted openen",
    selectedPlanTemplate: "{plan} geselecteerd",
    continuePlanTemplate: "Doorgaan met {plan}",
    openingSignIn: "AutoLister AI openen...",
    finishSignIn: "Rond het inloggen af om door te gaan.",
    openingCheckout: "Beveiligde checkout openen...",
    checkoutError: "Doorgaan is niet gelukt. Probeer het opnieuw.",
  },
  pl: {
    seoTitle: "Witamy w AutoLister AI | Sprzedawaj na Vinted w kilka sekund",
    heroBadge: "Rozszerzenie zainstalowane",
    installTitle: "Utwórz pierwsze ogłoszenie",
    installSubtitle:
      "Zaloguj się do AutoLister na Vinted. Dodaj zdjęcia i kliknij Generuj, aby przygotować tytuł i opis.",
    draftIntro:
      "Dodaj zdjęcia na Vinted i kliknij Generuj. Pierwszy szkic jest darmowy i nie wymaga logowania do AutoLister.",
    primaryCta: "Otwórz Vinted",
    selectedPlanTemplate: "Wybrano {plan}",
    continuePlanTemplate: "Kontynuuj z {plan}",
    openingSignIn: "Otwieranie AutoLister AI...",
    finishSignIn: "Dokończ logowanie, aby kontynuować.",
    openingCheckout: "Otwieranie bezpiecznej płatności...",
    checkoutError: "Nie udało się kontynuować. Spróbuj ponownie.",
  },
  es: {
    seoTitle: "Bienvenido a AutoLister AI | Vende en Vinted en segundos",
    heroBadge: "Extensión instalada",
    installTitle: "Crea tu primer anuncio",
    installSubtitle:
      "Inicia sesión en AutoLister desde Vinted. Añade fotos y pulsa Generar para crear el título y la descripción.",
    draftIntro:
      "Añade fotos en Vinted y pulsa Generar. Tu primer borrador es gratis, sin iniciar sesión en AutoLister.",
    primaryCta: "Abrir Vinted",
    selectedPlanTemplate: "{plan} seleccionado",
    continuePlanTemplate: "Continuar con {plan}",
    openingSignIn: "Abriendo AutoLister AI...",
    finishSignIn: "Completa el inicio de sesión para continuar.",
    openingCheckout: "Abriendo el pago seguro...",
    checkoutError: "No se pudo continuar. Inténtalo de nuevo.",
  },
  it: {
    seoTitle: "Benvenuto in AutoLister AI | Vendi su Vinted in pochi secondi",
    heroBadge: "Estensione installata",
    installTitle: "Crea il tuo primo annuncio",
    installSubtitle:
      "Accedi ad AutoLister su Vinted. Aggiungi le foto e clicca su Genera per creare il titolo e la descrizione.",
    draftIntro:
      "Aggiungi le foto su Vinted e clicca su Genera. La prima bozza è gratis, senza accedere ad AutoLister.",
    primaryCta: "Apri Vinted",
    selectedPlanTemplate: "{plan} selezionato",
    continuePlanTemplate: "Continua con {plan}",
    openingSignIn: "Apertura di AutoLister AI...",
    finishSignIn: "Completa l'accesso per continuare.",
    openingCheckout: "Apertura del pagamento sicuro...",
    checkoutError: "Impossibile continuare. Riprova.",
  },
  pt: {
    seoTitle: "Bem-vindo ao AutoLister AI | Venda no Vinted em segundos",
    heroBadge: "Extensão instalada",
    installTitle: "Cria o teu primeiro anúncio",
    installSubtitle:
      "Inicia sessão no AutoLister no Vinted. Adiciona as fotos e clica em Gerar para criar o título e a descrição.",
    draftIntro:
      "Adiciona fotos no Vinted e clica em Gerar. O primeiro rascunho é grátis, sem iniciar sessão no AutoLister.",
    primaryCta: "Abrir o Vinted",
    selectedPlanTemplate: "{plan} selecionado",
    continuePlanTemplate: "Continuar com {plan}",
    openingSignIn: "A abrir o AutoLister AI...",
    finishSignIn: "Conclua o início de sessão para continuar.",
    openingCheckout: "A abrir o pagamento seguro...",
    checkoutError: "Não foi possível continuar. Tente novamente.",
  },
  el: {
    seoTitle:
      "Καλώς ήρθατε στο AutoLister AI | Οι πρώτες σας αγγελίες στο Vinted",
    heroBadge: "Η επέκταση εγκαταστάθηκε",
    installTitle: "Δημιουργήστε την πρώτη σας αγγελία",
    installSubtitle:
      "Συνδεθείτε στο AutoLister μέσα από το Vinted. Προσθέστε φωτογραφίες και πατήστε «Δημιουργία» για να ετοιμάσετε τίτλο και περιγραφή.",
    draftIntro:
      "Προσθέστε φωτογραφίες στο Vinted και πατήστε «Δημιουργία». Το πρώτο προσχέδιο είναι δωρεάν, χωρίς σύνδεση στο AutoLister.",
    primaryCta: "Άνοιγμα Vinted",
    selectedPlanTemplate: "Επιλέχθηκε το {plan}",
    continuePlanTemplate: "Συνέχεια με {plan}",
    openingSignIn: "Άνοιγμα του AutoLister AI…",
    finishSignIn: "Ολοκληρώστε τη σύνδεση για να συνεχίσετε.",
    openingCheckout: "Άνοιγμα ασφαλούς πληρωμής…",
    checkoutError: "Δεν ήταν δυνατή η συνέχεια. Δοκιμάστε ξανά.",
  },
};

export function normalizeWelcomeLocale(input?: string | null): WelcomeLocale {
  if (!input) return DEFAULT_WELCOME_LOCALE;

  const lowerValue = input.toLowerCase();
  const shortCode = lowerValue.split(/[-_]/)[0];

  if (LOCALE_SET.has(lowerValue)) {
    return lowerValue as WelcomeLocale;
  }

  if (LOCALE_SET.has(shortCode)) {
    return shortCode as WelcomeLocale;
  }

  return DEFAULT_WELCOME_LOCALE;
}
