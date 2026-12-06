import type { SiteLocale } from "./site";

type SellerProofCopy = {
  badge: string;
  heading: string;
  body: string;
  views: string;
  favourites: string;
  sold: string;
  price: string;
  before: string;
  after: string;
  beforeCounts: string;
  afterCounts: string;
};

export const HOME_SELLER_PROOF = {
  en: {
    badge: "Experimental",
    heading: "Turn flat-lays into real clicks.",
    body: "Real test on the same €6.50 dress. Add an optional AI fit preview alongside your real item photos.",
    views: "more views",
    favourites: "favourites",
    sold: "Sold",
    price: "at €6.50",
    before: "Item photo only",
    after: "With AI fit preview",
    beforeCounts: "5 views · 0 favourites",
    afterCounts: "135 views · 33 favourites",
  },
  nl: {
    badge: "Experimenteel",
    heading: "Meer klikken op je plat gefotografeerde kleding.",
    body: "Getest met dezelfde jurk van € 6,50. Naast je eigen foto’s kun je met AI laten zien hoe de jurk staat.",
    views: "zoveel weergaven",
    favourites: "favorieten",
    sold: "Verkocht",
    price: "voor € 6,50",
    before: "Alleen de productfoto",
    after: "Met AI-aanfoto",
    beforeCounts: "5 weergaven · 0 favorieten",
    afterCounts: "135 weergaven · 33 favorieten",
  },
  fr: {
    badge: "Expérimental",
    heading: "Des photos à plat qui donnent envie de cliquer.",
    body: "Test réalisé avec la même robe à 6,50 €. En plus de vos photos, vous pouvez montrer la robe portée grâce à l’IA.",
    views: "plus de vues",
    favourites: "favoris",
    sold: "Vendue",
    price: "à 6,50 €",
    before: "Photo de la robe seule",
    after: "Avec la photo portée par IA",
    beforeCounts: "5 vues · 0 favori",
    afterCounts: "135 vues · 33 favoris",
  },
  de: {
    badge: "Experimentell",
    heading: "Mehr Klicks für flach fotografierte Kleidung.",
    body: "Getestet mit demselben Kleid für 6,50 €. Ergänze deine eigenen Fotos auf Wunsch um ein KI-Bild, das das Kleid getragen zeigt.",
    views: "so viele Aufrufe",
    favourites: "Favoriten",
    sold: "Verkauft",
    price: "für 6,50 €",
    before: "Nur das Artikelfoto",
    after: "Mit KI-Tragefoto",
    beforeCounts: "5 Aufrufe · 0 Favoriten",
    afterCounts: "135 Aufrufe · 33 Favoriten",
  },
  es: {
    badge: "Experimental",
    heading: "De la foto en plano al clic.",
    body: "Prueba real con el mismo vestido de 6,50 €. Si quieres, añade a tus fotos una imagen de IA que muestre cómo queda puesto.",
    views: "más visitas",
    favourites: "favoritos",
    sold: "Vendido",
    price: "por 6,50 €",
    before: "Solo la foto del vestido",
    after: "Con la foto de modelo por IA",
    beforeCounts: "5 visitas · 0 favoritos",
    afterCounts: "135 visitas · 33 favoritos",
  },
  it: {
    badge: "Sperimentale",
    heading: "Dalle foto dei capi stesi ai clic.",
    body: "Prova reale con lo stesso vestito da 6,50 €. Se vuoi, aggiungi alle tue foto un’immagine creata con l’IA che mostra il vestito indossato.",
    views: "più visualizzazioni",
    favourites: "preferiti",
    sold: "Venduto",
    price: "a 6,50 €",
    before: "Solo la foto del vestito",
    after: "Con la foto del vestito indossato (IA)",
    beforeCounts: "5 visualizzazioni · 0 preferiti",
    afterCounts: "135 visualizzazioni · 33 preferiti",
  },
  pl: {
    badge: "Eksperymentalne",
    heading: "Pokaż, jak leży ubranie, i przyciągnij więcej kliknięć.",
    body: "Test na tej samej sukience za 6,50 €. Do własnych zdjęć możesz dodać zdjęcie wygenerowane przez AI, które pokazuje sukienkę na sylwetce.",
    views: "więcej wyświetleń",
    favourites: "polubienia",
    sold: "Sprzedana",
    price: "za 6,50 €",
    before: "Tylko zdjęcie sukienki",
    after: "Ze zdjęciem na modelce (AI)",
    beforeCounts: "5 wyświetleń · 0 polubień",
    afterCounts: "135 wyświetleń · 33 polubienia",
  },
  pt: {
    badge: "Experimental",
    heading: "Das fotos da roupa estendida aos cliques.",
    body: "Teste real com o mesmo vestido de 6,50 €. Se quiseres, junta às tuas fotos uma imagem criada com IA que mostra como o vestido fica no corpo.",
    views: "mais visualizações",
    favourites: "favoritos",
    sold: "Vendido",
    price: "por 6,50 €",
    before: "Só a fotografia do vestido",
    after: "Com a fotografia do vestido no corpo (IA)",
    beforeCounts: "5 visualizações · 0 favoritos",
    afterCounts: "135 visualizações · 33 favoritos",
  },
} satisfies Record<SiteLocale, SellerProofCopy>;
