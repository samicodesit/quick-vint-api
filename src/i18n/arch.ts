import type { SiteLocale } from "./site";

export const ARCH_COPY = {
  en: {
    start: "Start 5 free",
    final: "Start with 5 Free Listings",
    extension: "get the Chrome extension",
    helper: "1-click form helper on Chrome",
    trust: "No Vinted login · No credit card required",
  },
  nl: {
    start: "Start met 5 gratis",
    final: "Begin met 5 gratis advertenties",
    extension: "download de Chrome-extensie",
    helper: "Formulierhulp met één klik in Chrome",
    trust: "Geen Vinted-login · Geen creditcard nodig",
  },
  fr: {
    start: "5 annonces offertes",
    final: "Commencer avec 5 annonces gratuites",
    extension: "installer l’extension Chrome",
    helper: "Aide à la saisie en un clic sur Chrome",
    trust: "Sans connexion Vinted · Sans carte bancaire",
  },
  de: {
    start: "5 gratis starten",
    final: "Mit 5 kostenlosen Anzeigen starten",
    extension: "Chrome-Erweiterung holen",
    helper: "Formularhilfe per Klick in Chrome",
    trust: "Kein Vinted-Login · Keine Kreditkarte nötig",
  },
  es: {
    start: "Empieza con 5 gratis",
    final: "Empezar con 5 anuncios gratis",
    extension: "instala la extensión de Chrome",
    helper: "Ayuda para rellenar formularios con un clic en Chrome",
    trust: "Sin iniciar sesión en Vinted · Sin tarjeta",
  },
  it: {
    start: "Inizia con 5 gratis",
    final: "Inizia con 5 annunci gratuiti",
    extension: "installa l’estensione Chrome",
    helper: "Assistenza alla compilazione con un clic su Chrome",
    trust: "Senza login Vinted · Senza carta di credito",
  },
  pl: {
    start: "Zacznij od 5 gratis",
    final: "Zacznij od 5 darmowych ogłoszeń",
    extension: "pobierz rozszerzenie do Chrome",
    helper: "Pomoc w wypełnianiu formularza jednym kliknięciem w Chrome",
    trust: "Bez logowania do Vinted · Bez karty płatniczej",
  },
  pt: {
    start: "Começa com 5 grátis",
    final: "Começa com 5 anúncios grátis",
    extension: "instala a extensão do Chrome",
    helper: "Ajuda no preenchimento com um clique no Chrome",
    trust: "Sem iniciar sessão na Vinted · Sem cartão de crédito",
  },
} satisfies Record<SiteLocale, Record<string, string>>;
