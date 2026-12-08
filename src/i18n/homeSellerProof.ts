import type { SiteLocale } from "./site";

type SellerProofCopy = {
  badge: string;
  heading: string;
  body: string;
  views: string;
  favourites: string;
  sold: string;
  before: string;
  after: string;
  beforeCounts: string;
  afterCounts: string;
};

export const HOME_SELLER_PROOF = {
  en: {
    badge: "Experimental",
    heading: "Show buyers how it looks on.",
    body: "Add an AI model photo alongside your own to show the cut and length. We tested the same dress with and without it.",
    views: "more views",
    favourites: "favourites",
    sold: "Sold",
    before: "Item photo only",
    after: "With AI fit preview",
    beforeCounts: "5 views · 0 favourites",
    afterCounts: "135 views · 33 favourites",
  },
  nl: {
    badge: "Experimenteel",
    heading: "Laat kopers zien hoe een kledingstuk valt.",
    body: "Voeg een AI-aanfoto toe aan je eigen foto’s om de pasvorm en lengte te laten zien. We testten dezelfde jurk met en zonder aanfoto.",
    views: "zoveel weergaven",
    favourites: "favorieten",
    sold: "Verkocht",
    before: "Alleen de productfoto",
    after: "Met AI-aanfoto",
    beforeCounts: "5 weergaven · 0 favorieten",
    afterCounts: "135 weergaven · 33 favorieten",
  },
  fr: {
    badge: "Expérimental",
    heading: "Montrez comment tombe le vêtement.",
    body: "Ajoutez à vos photos une image portée générée par IA pour montrer la coupe et la longueur. Nous avons testé la même robe avec et sans cette image.",
    views: "plus de vues",
    favourites: "favoris",
    sold: "Vendue",
    before: "Photo de la robe seule",
    after: "Avec la photo portée par IA",
    beforeCounts: "5 vues · 0 favori",
    afterCounts: "135 vues · 33 favoris",
  },
  de: {
    badge: "Experimentell",
    heading: "Zeig, wie das Kleidungsstück getragen aussieht.",
    body: "Ergänze deine eigenen Fotos mit einem KI-Tragefoto, das Schnitt und Länge zeigt. Wir haben dasselbe Kleid mit und ohne Tragefoto getestet.",
    views: "so viele Aufrufe",
    favourites: "Favoriten",
    sold: "Verkauft",
    before: "Nur das Artikelfoto",
    after: "Mit KI-Tragefoto",
    beforeCounts: "5 Aufrufe · 0 Favoriten",
    afterCounts: "135 Aufrufe · 33 Favoriten",
  },
  es: {
    badge: "Experimental",
    heading: "Enseña cómo queda la prenda puesta.",
    body: "Añade a tus fotos una imagen con modelo generada por IA para mostrar el corte y el largo. Probamos el mismo vestido con y sin esa imagen.",
    views: "más visitas",
    favourites: "favoritos",
    sold: "Vendido",
    before: "Solo la foto del vestido",
    after: "Con la foto de modelo por IA",
    beforeCounts: "5 visitas · 0 favoritos",
    afterCounts: "135 visitas · 33 favoritos",
  },
  it: {
    badge: "Sperimentale",
    heading: "Mostra come cade il capo quando è indossato.",
    body: "Aggiungi alle tue foto un’immagine del capo indossato creata con l’IA per mostrare il taglio e la lunghezza. Abbiamo provato con lo stesso vestito, con e senza questa immagine.",
    views: "più visualizzazioni",
    favourites: "preferiti",
    sold: "Venduto",
    before: "Solo la foto del vestito",
    after: "Con la foto del vestito indossato (IA)",
    beforeCounts: "5 visualizzazioni · 0 preferiti",
    afterCounts: "135 visualizzazioni · 33 preferiti",
  },
  pl: {
    badge: "Eksperymentalne",
    heading: "Pokaż, jak ubranie leży na sylwetce.",
    body: "Do własnych zdjęć dodaj wygenerowane przez AI zdjęcie na modelce, żeby pokazać krój i długość. Sprawdziliśmy tę samą sukienkę ze zdjęciem na modelce i bez niego.",
    views: "więcej wyświetleń",
    favourites: "polubienia",
    sold: "Sprzedana",
    before: "Tylko zdjęcie sukienki",
    after: "Ze zdjęciem na modelce (AI)",
    beforeCounts: "5 wyświetleń · 0 polubień",
    afterCounts: "135 wyświetleń · 33 polubienia",
  },
  pt: {
    badge: "Experimental",
    heading: "Mostra como a peça fica vestida.",
    body: "Junta às tuas fotos uma imagem da peça vestida, criada com IA, para mostrar o corte e o comprimento. Testámos o mesmo vestido com e sem essa imagem.",
    views: "mais visualizações",
    favourites: "favoritos",
    sold: "Vendido",
    before: "Só a fotografia do vestido",
    after: "Com a fotografia do vestido no corpo (IA)",
    beforeCounts: "5 visualizações · 0 favoritos",
    afterCounts: "135 visualizações · 33 favoritos",
  },
  el: {
    badge: "Πειραματική λειτουργία",
    heading: "Δείξτε στους αγοραστές πώς φαίνεται φορεμένο.",
    body: "Προσθέστε μια φωτογραφία με μοντέλο AI δίπλα στις δικές σας για να φαίνεται η γραμμή και το μήκος. Δοκιμάσαμε το ίδιο φόρεμα με και χωρίς αυτή τη φωτογραφία.",
    views: "περισσότερες προβολές",
    favourites: "αγαπημένα",
    sold: "Πωλήθηκε",
    before: "Μόνο φωτογραφία του είδους",
    after: "Με φωτογραφία μοντέλου AI",
    beforeCounts: "5 προβολές · 0 αγαπημένα",
    afterCounts: "135 προβολές · 33 αγαπημένα",
  },
} satisfies Record<SiteLocale, SellerProofCopy>;
