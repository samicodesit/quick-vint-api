import type { SiteLocale } from "./site";

interface BatchCopy {
  label: string;
  heading: string;
  body: string;
  cta: string;
  stages: [string, string, string];
}

export const HOME_BATCH = {
  en: {
    label: "Batch listing",
    heading: "Draft several Vinted listings at once.",
    body: "Add photos from your phone or computer and group them by item. AutoLister writes a separate title and description for each one, ready for you to review.",
    cta: "Try it with your photos",
    stages: ["6 photos", "3 items", "3 drafts"],
  },
  fr: {
    label: "Annonces par lots",
    heading: "Préparez plusieurs annonces Vinted en une fois.",
    body: "Ajoutez vos photos depuis votre téléphone ou votre ordinateur, puis regroupez-les par article. AutoLister rédige pour chacun un titre et une description que vous pouvez relire.",
    cta: "Essayer avec mes photos",
    stages: ["6 photos", "3 articles", "3 brouillons"],
  },
  de: {
    label: "Mehrere Anzeigen erstellen",
    heading: "Erstelle mehrere Vinted-Entwürfe auf einmal.",
    body: "Lade Fotos vom Handy oder Computer hoch und gruppiere sie nach Artikel. AutoLister schreibt für jeden Artikel einen eigenen Titel und eine Beschreibung. Beides kannst du in Ruhe prüfen.",
    cta: "Mit eigenen Fotos ausprobieren",
    stages: ["6 Fotos", "3 Artikel", "3 Entwürfe"],
  },
  nl: {
    label: "Meerdere advertenties tegelijk",
    heading: "Maak meerdere Vinted-advertenties in één keer.",
    body: "Voeg foto’s toe vanaf je telefoon of computer en groepeer ze per item. AutoLister schrijft voor elk item een eigen titel en beschrijving die je kunt nalezen.",
    cta: "Probeer het met je eigen foto’s",
    stages: ["6 foto’s", "3 items", "3 concepten"],
  },
  es: {
    label: "Anuncios por lotes",
    heading: "Prepara varios anuncios de Vinted a la vez.",
    body: "Añade las fotos desde el móvil o el ordenador y agrúpalas por artículo. AutoLister redacta un título y una descripción para cada uno, listos para que los revises.",
    cta: "Pruébalo con tus fotos",
    stages: ["6 fotos", "3 artículos", "3 borradores"],
  },
  it: {
    label: "Annunci in blocco",
    heading: "Prepara più annunci Vinted in una volta sola.",
    body: "Carica le foto dal telefono o dal computer e raggruppale per articolo. AutoLister scrive un titolo e una descrizione per ciascuno, pronti da rivedere.",
    cta: "Prova con le tue foto",
    stages: ["6 foto", "3 articoli", "3 bozze"],
  },
  pl: {
    label: "Ogłoszenia seriami",
    heading: "Przygotuj kilka ogłoszeń na Vinted naraz.",
    body: "Dodaj zdjęcia z telefonu lub komputera i pogrupuj je według przedmiotów. AutoLister napisze dla każdej rzeczy osobny tytuł i opis. Możesz je sprawdzić przed publikacją.",
    cta: "Wypróbuj na swoich zdjęciach",
    stages: ["6 zdjęć", "3 rzeczy", "3 szkice"],
  },
  pt: {
    label: "Anúncios em lote",
    heading: "Prepara vários anúncios para a Vinted de uma só vez.",
    body: "Adiciona fotos do telemóvel ou do computador e agrupa-as por artigo. O AutoLister escreve um título e uma descrição para cada um, prontos para reveres.",
    cta: "Experimenta com as tuas fotos",
    stages: ["6 fotos", "3 artigos", "3 rascunhos"],
  },
} satisfies Record<SiteLocale, BatchCopy>;
