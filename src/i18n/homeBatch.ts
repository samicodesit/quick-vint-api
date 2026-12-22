import type { SiteLocale } from "./site";

interface BatchCopy {
  label: string;
  heading: string;
  body: string;
  about: string;
  cta: string;
  openVinted: string;
  gallery: string;
  selected: string;
  groupPrompt: string;
  generate: string;
  stages: [string, string, string, string];
}

export const HOME_BATCH = {
  en: {
    label: "Batch listing",
    heading: "Draft multiple listings in one click.",
    body: "Group your photos by item. The extension opens a separate Vinted tab for each one, with the title and description filled in.",
    about: "About your item",
    cta: "Try it with your photos",
    openVinted: "Open on Vinted",
    gallery: "Photo library",
    selected: "6 selected",
    groupPrompt: "You group the photos by item",
    generate: "Generate 3 drafts",
    stages: ["Shoot", "Upload", "Group", "Drafts"],
  },
  fr: {
    label: "Annonces par lots",
    heading: "Un clic, un brouillon par article.",
    body: "Regroupez les photos de votre téléphone ou ordinateur par article. L’extension ouvre un onglet Vinted par article et remplit le titre et la description.",
    about: "À propos de votre article",
    cta: "Essayer avec mes photos",
    openVinted: "Ouvrir sur Vinted",
    gallery: "Photothèque",
    selected: "6 sélectionnées",
    groupPrompt: "Vous regroupez les photos par article",
    generate: "Générer 3 brouillons",
    stages: ["Photos", "Importer", "Grouper", "Brouillons"],
  },
  de: {
    label: "Mehrere Anzeigen erstellen",
    heading: "Ein Klick, ein Entwurf pro Artikel.",
    body: "Gruppiere die Fotos vom Handy oder Computer nach Artikel. Die Erweiterung öffnet für jeden Artikel einen eigenen Vinted-Tab und füllt Titel und Beschreibung aus.",
    about: "Über deinen Artikel",
    cta: "Mit eigenen Fotos ausprobieren",
    openVinted: "Auf Vinted öffnen",
    gallery: "Fotomediathek",
    selected: "6 ausgewählt",
    groupPrompt: "Du gruppierst die Fotos nach Artikel",
    generate: "3 Entwürfe erstellen",
    stages: ["Fotos", "Upload", "Gruppieren", "Entwürfe"],
  },
  nl: {
    label: "Meerdere advertenties tegelijk",
    heading: "Eén klik, een concept per item.",
    body: "Groepeer de foto’s van je telefoon of computer per item. De extensie opent voor elk item een apart Vinted-tabblad en vult de titel en beschrijving in.",
    about: "Over je item",
    cta: "Probeer het met je eigen foto’s",
    openVinted: "Openen op Vinted",
    gallery: "Fotobibliotheek",
    selected: "6 geselecteerd",
    groupPrompt: "Jij groepeert de foto’s per item",
    generate: "3 concepten maken",
    stages: ["Foto’s", "Uploaden", "Groeperen", "Concepten"],
  },
  es: {
    label: "Anuncios por lotes",
    heading: "Un clic, un borrador por artículo.",
    body: "Agrupa las fotos del móvil o del ordenador por artículo. La extensión abre una pestaña de Vinted por artículo y rellena el título y la descripción.",
    about: "Sobre tu artículo",
    cta: "Pruébalo con tus fotos",
    openVinted: "Abrir en Vinted",
    gallery: "Fototeca",
    selected: "6 seleccionadas",
    groupPrompt: "Tú agrupas las fotos por artículo",
    generate: "Generar 3 borradores",
    stages: ["Fotos", "Subir", "Agrupar", "Borradores"],
  },
  it: {
    label: "Annunci in blocco",
    heading: "Un clic, una bozza per articolo.",
    body: "Raggruppa le foto del telefono o del computer per articolo. L’estensione apre una scheda Vinted per ogni articolo e compila titolo e descrizione.",
    about: "Informazioni sul tuo articolo",
    cta: "Prova con le tue foto",
    openVinted: "Apri su Vinted",
    gallery: "Libreria foto",
    selected: "6 selezionate",
    groupPrompt: "Raggruppa le foto per articolo",
    generate: "Genera 3 bozze",
    stages: ["Scatta", "Carica", "Raggruppa", "Bozze"],
  },
  pl: {
    label: "Ogłoszenia seriami",
    heading: "Jedno kliknięcie, osobny szkic dla każdej rzeczy.",
    body: "Pogrupuj zdjęcia z telefonu lub komputera według przedmiotów. Rozszerzenie otwiera każdy z nich w osobnej karcie Vinted i uzupełnia tytuł oraz opis.",
    about: "O przedmiocie",
    cta: "Wypróbuj na swoich zdjęciach",
    openVinted: "Otwórz na Vinted",
    gallery: "Biblioteka zdjęć",
    selected: "Wybrano 6",
    groupPrompt: "Grupujesz zdjęcia według przedmiotu",
    generate: "Wygeneruj 3 szkice",
    stages: ["Zdjęcia", "Prześlij", "Grupuj", "Szkice"],
  },
  pt: {
    label: "Anúncios em lote",
    heading: "Um clique, um rascunho por artigo.",
    body: "Agrupa as fotos do telemóvel ou do computador por artigo. A extensão abre um separador da Vinted para cada artigo e preenche o título e a descrição.",
    about: "Sobre o teu artigo",
    cta: "Experimenta com as tuas fotos",
    openVinted: "Abrir na Vinted",
    gallery: "Fototeca",
    selected: "6 selecionadas",
    groupPrompt: "Agrupa as fotos por artigo",
    generate: "Gerar 3 rascunhos",
    stages: ["Fotos", "Enviar", "Agrupar", "Rascunhos"],
  },
  el: {
    label: "Πολλές αγγελίες μαζί",
    heading: "Ένα κλικ, ένα προσχέδιο για κάθε προϊόν.",
    body: "Ομαδοποιήστε τις φωτογραφίες από το κινητό ή τον υπολογιστή ανά προϊόν. Η επέκταση ανοίγει ξεχωριστή καρτέλα Vinted για κάθε προϊόν και συμπληρώνει τον τίτλο και την περιγραφή.",
    about: "Σχετικά με το προϊόν σας",
    cta: "Δοκιμάστε με δικές σας φωτογραφίες",
    openVinted: "Άνοιγμα στο Vinted",
    gallery: "Συλλογή φωτογραφιών",
    selected: "6 επιλεγμένες",
    groupPrompt: "Ομαδοποιείτε τις φωτογραφίες ανά είδος",
    generate: "Δημιουργία 3 προσχεδίων",
    stages: ["Λήψη", "Ανέβασμα", "Ομάδες", "Προσχέδια"],
  },
} satisfies Record<SiteLocale, BatchCopy>;
