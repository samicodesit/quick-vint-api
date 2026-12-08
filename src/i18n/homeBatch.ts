import type { SiteLocale } from "./site";

interface BatchCopy {
  label: string;
  heading: string;
  body: string;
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
    heading: "Draft several Vinted listings at once.",
    body: "Add photos from your phone or computer and group them by item. AutoLister writes a separate title and description for each one, ready for you to review.",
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
    heading: "Préparez plusieurs annonces Vinted en une fois.",
    body: "Ajoutez vos photos depuis votre téléphone ou votre ordinateur, puis regroupez-les par article. AutoLister rédige pour chacun un titre et une description que vous pouvez relire.",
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
    heading: "Erstelle mehrere Vinted-Entwürfe auf einmal.",
    body: "Lade Fotos vom Handy oder Computer hoch und gruppiere sie nach Artikel. AutoLister schreibt für jeden Artikel einen eigenen Titel und eine Beschreibung. Beides kannst du in Ruhe prüfen.",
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
    heading: "Maak meerdere Vinted-advertenties in één keer.",
    body: "Voeg foto’s toe vanaf je telefoon of computer en groepeer ze per item. AutoLister schrijft voor elk item een eigen titel en beschrijving die je kunt nalezen.",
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
    heading: "Prepara varios anuncios de Vinted a la vez.",
    body: "Añade las fotos desde el móvil o el ordenador y agrúpalas por artículo. AutoLister redacta un título y una descripción para cada uno, listos para que los revises.",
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
    heading: "Prepara più annunci Vinted in una volta sola.",
    body: "Carica le foto dal telefono o dal computer e raggruppale per articolo. AutoLister scrive un titolo e una descrizione per ciascuno, pronti da rivedere.",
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
    heading: "Przygotuj kilka ogłoszeń na Vinted naraz.",
    body: "Dodaj zdjęcia z telefonu lub komputera i pogrupuj je według przedmiotów. AutoLister napisze dla każdej rzeczy osobny tytuł i opis. Możesz je sprawdzić przed publikacją.",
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
    heading: "Prepara vários anúncios para a Vinted de uma só vez.",
    body: "Adiciona fotos do telemóvel ou do computador e agrupa-as por artigo. O AutoLister escreve um título e uma descrição para cada um, prontos para reveres.",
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
    heading: "Ετοιμάστε πολλές αγγελίες για το Vinted ταυτόχρονα.",
    body: "Προσθέστε φωτογραφίες από το κινητό ή τον υπολογιστή και ομαδοποιήστε τες ανά είδος. Το AutoLister γράφει ξεχωριστό τίτλο και περιγραφή για καθένα, έτοιμα για έλεγχο.",
    cta: "Δοκιμάστε με δικές σας φωτογραφίες",
    openVinted: "Άνοιγμα στο Vinted",
    gallery: "Συλλογή φωτογραφιών",
    selected: "6 επιλεγμένες",
    groupPrompt: "Ομαδοποιείτε τις φωτογραφίες ανά είδος",
    generate: "Δημιουργία 3 προσχεδίων",
    stages: ["Λήψη", "Ανέβασμα", "Ομάδες", "Προσχέδια"],
  },
} satisfies Record<SiteLocale, BatchCopy>;
