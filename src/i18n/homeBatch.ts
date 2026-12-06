import type { SiteLocale } from "./site";

interface BatchCopy {
  label: string;
  heading: string;
  body: string;
  stages: [string, string, string];
}

export const HOME_BATCH = {
  en: {
    label: "Batch listing",
    heading: "One photo session. A draft for every item.",
    body: "Add photos from your phone or computer and group them by item. Generate all your drafts in one go, then review each listing before you post.",
    stages: ["6 photos", "3 items", "3 drafts"],
  },
  fr: {
    label: "Annonces par lots",
    heading: "Une séance photo. Un brouillon par article.",
    body: "Ajoutez vos photos depuis votre téléphone ou votre ordinateur et regroupez-les par article. Générez tous vos brouillons en une fois, puis relisez chaque annonce avant de la publier.",
    stages: ["6 photos", "3 articles", "3 brouillons"],
  },
  de: {
    label: "Mehrere Anzeigen erstellen",
    heading: "Einmal fotografieren. Ein Entwurf pro Artikel.",
    body: "Füge Fotos vom Handy oder Computer hinzu und gruppiere sie nach Artikel. Erstelle alle Entwürfe auf einmal und prüfe jede Anzeige, bevor du sie veröffentlichst.",
    stages: ["6 Fotos", "3 Artikel", "3 Entwürfe"],
  },
  nl: {
    label: "Meerdere advertenties tegelijk",
    heading: "Eén fotosessie. Een concept voor elk item.",
    body: "Voeg foto’s toe vanaf je telefoon of computer en groepeer ze per item. Maak alle concepten in één keer en loop elke advertentie na voordat je die plaatst.",
    stages: ["6 foto’s", "3 items", "3 concepten"],
  },
  es: {
    label: "Anuncios por lotes",
    heading: "Una sesión de fotos. Un borrador por artículo.",
    body: "Añade las fotos desde el móvil o el ordenador y agrúpalas por artículo. Genera todos los borradores de una vez y revisa cada anuncio antes de publicarlo.",
    stages: ["6 fotos", "3 artículos", "3 borradores"],
  },
  it: {
    label: "Annunci in blocco",
    heading: "Una sessione di foto. Una bozza per ogni articolo.",
    body: "Aggiungi le foto dal telefono o dal computer e raggruppale per articolo. Genera tutte le bozze in una volta e rivedi ogni annuncio prima di pubblicarlo.",
    stages: ["6 foto", "3 articoli", "3 bozze"],
  },
  pl: {
    label: "Ogłoszenia seriami",
    heading: "Jedna sesja zdjęciowa. Osobny szkic dla każdej rzeczy.",
    body: "Dodaj zdjęcia z telefonu lub komputera i pogrupuj je według przedmiotów. Wygeneruj wszystkie szkice naraz i sprawdź każde ogłoszenie przed publikacją.",
    stages: ["6 zdjęć", "3 rzeczy", "3 szkice"],
  },
  pt: {
    label: "Anúncios em lote",
    heading: "Uma sessão de fotos. Um rascunho por artigo.",
    body: "Adiciona fotos do telemóvel ou do computador e agrupa-as por artigo. Gera todos os rascunhos de uma só vez e revê cada anúncio antes de o publicares.",
    stages: ["6 fotos", "3 artigos", "3 rascunhos"],
  },
} satisfies Record<SiteLocale, BatchCopy>;
