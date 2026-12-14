import type { SiteLocale } from "./site";

// Translated excerpts from the 14 December English run, item 8, short draft.
// The size check is editorial. Keep this copy separate from shared home cards.
export type PhotoGuideExample = {
  heading: string;
  description: string;
  action: string;
  label: string;
  title: string;
  details: string;
  check: string;
  alt: string;
};

export const photoGuideExamples: Partial<
  Record<SiteLocale, PhotoGuideExample>
> = {
  it: {
    heading: "Crea un annuncio Vinted dalle foto",
    description:
      "Carica le foto di un articolo. AutoLister prepara il titolo e la descrizione. Puoi modificare la bozza e copiarla su Vinted.",
    action: "Crea una bozza con le mie foto",
    label: "Bozza di AutoLister tradotta dall’inglese",
    title: "Converse All Star alte rosse",
    details:
      "Lacci bianchi, punta bianca e logo a stella sulla caviglia. Suole bianche con strisce nere.",
    check:
      "Il numero non si vede nella foto. Controlla l’etichetta sulla linguetta e aggiungilo al titolo.",
    alt: "Converse rosse con lacci bianchi su uno sfondo di jeans",
  },
};
