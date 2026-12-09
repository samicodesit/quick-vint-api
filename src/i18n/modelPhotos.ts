import type { SiteLocale } from "./site";

type ModelPhotoCopy = {
  title: string;
  description: string;
  heading: string;
  intro: string;
  web: string;
  extension: string;
  access: string;
  comparison: string;
  example: string;
  exampleNote: string;
  sellerExample: string;
  open: string;
  how: string;
  counts: string;
  steps: readonly (readonly [string, string])[];
  setupAlt: string;
  useTitle: string;
  useBody: string;
  detailTitle: string;
  detailBody: string;
  more: string;
  howto: string;
  results: string;
  pricing: string;
};

export const MODEL_PHOTO_COPY = {
  en: {
    title: "AI model photos for clothing sellers | AutoLister",
    description:
      "Turn your clothing photos into AI model photos. Create a model once, reuse it for your next listings and save the photos from your phone or computer.",
    heading: "Show your clothes on a model.",
    intro:
      "Turn your item photos into two AI model photos. Create your model once and reuse it for your next listings.",
    web: "Try it in the web app",
    extension: "Get the Vinted extension",
    access: "On your phone or computer. No extension needed.",
    comparison: "Beige dress: item photo and AI model photo",
    example:
      "Beige embroidered top: original item photo and current AI model photo",
    exampleNote:
      "AI-generated example. Compare the item details with your originals.",
    sellerExample: "A seller’s before and after",
    open: "View the comparison at full size",
    how: "Create your model once.",
    counts: "5 to 135 views. 0 to 33 favourites. Sold.",
    steps: [
      [
        "Create your model",
        "Choose its appearance before you create it. You can’t change it afterwards.",
      ],
      [
        "Add your item photos",
        "Upload clear photos of the front, back and any details. Enable Your model and generate your listing.",
      ],
      [
        "Review and save",
        "Check both model photos against the originals, then save them as JPEGs. Keep your detail photos alongside them.",
      ],
    ],
    setupAlt:
      "AutoLister model setup with gender, hair colour, height, build and skin tone options",
    useTitle: "Use them where you sell.",
    useBody:
      "For eligible adult clothing, shoes and bags. In the web app, save the photos and add them to your listing yourself. With the Vinted extension, AutoLister adds them directly to the photo area for you to review.",
    detailTitle: "Keep the real details in view.",
    detailBody:
      "Check colours, seams, logos and wear before using a photo. AI can get details wrong. The photos illustrate the item, not its actual fit.",
    more: "See it in practice",
    howto: "How to add model photos to a Vinted listing",
    results: "A seller’s wardrobe, before and after model photos",
    pricing: "See plans and allowances",
  },
  nl: {
    title: "AI-modelfoto’s voor kledingverkopers | AutoLister",
    description:
      "Maak AI-modelfoto’s van je eigen kledingfoto’s. Maak één keer je model, gebruik het voor volgende advertenties en sla de foto’s op via je telefoon of computer.",
    heading: "Laat je kleding op een model zien.",
    intro:
      "Maak van je kledingfoto’s twee AI-modelfoto’s. Je maakt je model één keer en gebruikt het voor je volgende advertenties.",
    web: "Probeer de webapp",
    extension: "Download de Vinted-extensie",
    access: "Op je telefoon of computer. Zonder extensie.",
    comparison: "Beige jurk: kledingfoto en AI-modelfoto",
    example:
      "Beige geborduurde top: originele kledingfoto en huidige AI-modelfoto",
    exampleNote:
      "AI-gegenereerd voorbeeld. Vergelijk de artikeldetails met je originele foto’s.",
    sellerExample: "Voor en na bij een verkoper",
    open: "Bekijk de vergelijking op volledig formaat",
    how: "Maak je model één keer.",
    counts: "Van 5 naar 135 weergaven. Van 0 naar 33 favorieten. Verkocht.",
    steps: [
      [
        "Maak je model",
        "Kies het uiterlijk voordat je het model maakt. Je kunt het daarna niet meer aanpassen.",
      ],
      [
        "Voeg je kledingfoto’s toe",
        "Upload duidelijke foto’s van de voor- en achterkant en de details. Schakel Je model in en genereer je advertentie.",
      ],
      [
        "Controleer en sla op",
        "Vergelijk beide modelfoto’s met je eigen foto’s en sla ze op als JPEG. Bewaar ook de detailfoto’s in je advertentie.",
      ],
    ],
    setupAlt:
      "AutoLister-modelinstellingen met geslacht, haarkleur, lengte, lichaamsbouw en huidskleur",
    useTitle: "Gebruik ze waar je verkoopt.",
    useBody:
      "Voor geschikte kleding voor volwassenen, schoenen en tassen. In de webapp sla je de foto’s op en voeg je ze zelf aan je advertentie toe. Met de Vinted-extensie zet AutoLister ze direct bij je advertentiefoto’s, zodat je ze kunt controleren.",
    detailTitle: "Verlies de echte details niet uit het oog.",
    detailBody:
      "Controleer kleuren, naden, logo’s en gebruikssporen. AI kan details verkeerd weergeven. De foto’s tonen het kledingstuk, niet de werkelijke pasvorm.",
    more: "Bekijk hoe het werkt",
    howto: "Zo voeg je modelfoto’s toe aan een Vinted-advertentie",
    results: "Een garderobe, voor en na modelfoto’s",
    pricing: "Bekijk abonnementen en limieten",
  },
  fr: {
    title: "Photos de vêtements sur mannequin IA | AutoLister",
    description:
      "Transformez vos photos de vêtements en photos sur mannequin IA. Créez votre mannequin une fois et enregistrez les photos sur téléphone ou ordinateur.",
    heading: "Montrez vos vêtements portés.",
    intro:
      "Obtenez deux photos sur mannequin IA à partir de vos photos d’article. Créez votre mannequin une fois, puis réutilisez-le pour vos prochaines annonces.",
    web: "Essayer l’appli web",
    extension: "Installer l’extension Vinted",
    access: "Sur téléphone ou ordinateur. Sans extension.",
    comparison: "Robe beige : photo de l’article et photo sur mannequin IA",
    example:
      "Haut beige brodé : photo d’origine et photo actuelle sur mannequin IA",
    exampleNote:
      "Exemple généré par IA. Comparez les détails de l’article avec vos photos d’origine.",
    sellerExample: "Les photos avant et après d’une vendeuse",
    open: "Voir le comparatif en grand",
    how: "Créez votre mannequin une fois.",
    counts: "De 5 à 135 vues. De 0 à 33 favoris. Vendu.",
    steps: [
      [
        "Créez votre mannequin",
        "Choisissez son apparence avant de le créer. Vous ne pourrez plus la modifier ensuite.",
      ],
      [
        "Ajoutez vos photos",
        "Importez des photos nettes de l’avant, du dos et des détails. Activez Votre mannequin et générez votre annonce.",
      ],
      [
        "Vérifiez et enregistrez",
        "Comparez les deux photos aux originales, puis enregistrez-les au format JPEG. Gardez aussi vos photos de détails dans l’annonce.",
      ],
    ],
    setupAlt:
      "Création du mannequin AutoLister : genre, couleur des cheveux, taille, morphologie et teint",
    useTitle: "Utilisez-les là où vous vendez.",
    useBody:
      "Pour les vêtements adultes, chaussures et sacs compatibles. Dans l’appli web, enregistrez les photos et ajoutez-les vous-même à votre annonce. Avec l’extension Vinted, AutoLister les ajoute directement aux photos de l’annonce pour que vous puissiez les vérifier.",
    detailTitle: "Gardez les vrais détails visibles.",
    detailBody:
      "Vérifiez les couleurs, les coutures, les logos et les traces d’usure. L’IA peut se tromper sur les détails. Les photos illustrent l’article, pas son ajustement réel.",
    more: "Voir des exemples",
    howto: "Ajouter des photos sur mannequin à une annonce Vinted",
    results: "Une garde-robe, avant et après les photos sur mannequin",
    pricing: "Voir les offres et les limites",
  },
  de: {
    title: "KI-Modelfotos für Kleidungsverkäufer | AutoLister",
    description:
      "Erstelle KI-Modelfotos aus deinen Kleidungsfotos. Richte dein Model einmal ein und speichere die Bilder am Handy oder Computer für deine nächsten Anzeigen.",
    heading: "Zeig deine Kleidung an einem Model.",
    intro:
      "Aus deinen Artikelfotos werden zwei KI-Modelfotos. Erstelle dein Model einmal und nutze es für deine nächsten Anzeigen.",
    web: "Web-App ausprobieren",
    extension: "Vinted-Erweiterung installieren",
    access: "Am Handy oder Computer. Ohne Erweiterung.",
    comparison: "Beiges Kleid: Artikelfoto und KI-Modelfoto",
    example:
      "Beigefarbenes besticktes Oberteil: Originalfoto und aktuelles KI-Modelfoto",
    exampleNote:
      "KI-generiertes Beispiel. Vergleiche die Artikeldetails mit deinen Originalfotos.",
    sellerExample: "Vorher und nachher bei einer Verkäuferin",
    open: "Vergleich in voller Größe ansehen",
    how: "Erstelle dein Model einmal.",
    counts: "Von 5 auf 135 Aufrufe. Von 0 auf 33 Favoriten. Verkauft.",
    steps: [
      [
        "Erstelle dein Model",
        "Wähle das Aussehen vor dem Erstellen aus. Danach kannst du es nicht mehr ändern.",
      ],
      [
        "Lade Artikelfotos hoch",
        "Nutze klare Fotos von Vorderseite, Rückseite und Details. Aktiviere Dein Model und erstelle deine Anzeige.",
      ],
      [
        "Prüfe und speichere",
        "Vergleiche beide Modelfotos mit den Originalen und speichere sie als JPEG. Behalte auch deine Detailfotos in der Anzeige.",
      ],
    ],
    setupAlt:
      "AutoLister-Model erstellen: Geschlecht, Haarfarbe, Größe, Körperbau und Hautton",
    useTitle: "Nutze sie dort, wo du verkaufst.",
    useBody:
      "Für geeignete Erwachsenenkleidung, Schuhe und Taschen. In der Web-App speicherst du die Fotos und fügst sie selbst in deine Anzeige ein. Mit der Vinted-Erweiterung fügt AutoLister sie direkt zum Fotobereich hinzu, damit du sie prüfen kannst.",
    detailTitle: "Behalte die echten Details im Blick.",
    detailBody:
      "Prüfe Farben, Nähte, Logos und Gebrauchsspuren. KI kann Details falsch darstellen. Die Fotos zeigen den Artikel, nicht die tatsächliche Passform.",
    more: "So sieht es in der Praxis aus",
    howto: "Modelfotos zu einer Vinted-Anzeige hinzufügen",
    results: "Eine Garderobe vor und nach den Modelfotos",
    pricing: "Tarife und Nutzungslimits ansehen",
  },
  el: {
    title: "Φωτογραφίες ρούχων με μοντέλο AI | AutoLister",
    description:
      "Μετατρέψτε τις φωτογραφίες των ρούχων σας σε φωτογραφίες με μοντέλο AI. Δημιουργήστε το μοντέλο μία φορά, χρησιμοποιήστε το ξανά και αποθηκεύστε τις φωτογραφίες από κινητό ή υπολογιστή.",
    heading: "Δείξτε τα ρούχα σας φορεμένα.",
    intro:
      "Από τις φωτογραφίες του είδους σε δύο φωτογραφίες με μοντέλο AI. Δημιουργήστε το μοντέλο μία φορά και χρησιμοποιήστε το στις επόμενες αγγελίες σας.",
    web: "Δοκιμάστε στην εφαρμογή web",
    extension: "Πάρτε την επέκταση για το Vinted",
    access: "Από κινητό ή υπολογιστή. Δεν χρειάζεται επέκταση.",
    comparison:
      "Μπεζ φόρεμα: φωτογραφία του είδους και φωτογραφία με μοντέλο AI",
    example:
      "Μπεζ κεντημένη μπλούζα: αρχική φωτογραφία και φωτογραφία με μοντέλο AI",
    exampleNote:
      "Παράδειγμα δημιουργημένο με AI. Συγκρίνετε τις λεπτομέρειες με τις αρχικές φωτογραφίες.",
    sellerExample: "Πριν και μετά σε αγγελία πωλήτριας",
    open: "Δείτε τη σύγκριση σε πλήρες μέγεθος",
    how: "Δημιουργήστε το μοντέλο σας μία φορά.",
    counts: "Από 5 σε 135 προβολές. Από 0 σε 33 αγαπημένα. Πωλήθηκε.",
    steps: [
      [
        "Δημιουργήστε το μοντέλο σας",
        "Επιλέξτε την εμφάνισή του πριν το δημιουργήσετε. Μετά δεν μπορείτε να την αλλάξετε.",
      ],
      [
        "Προσθέστε φωτογραφίες του είδους",
        "Ανεβάστε καθαρές φωτογραφίες μπροστά, πίσω και από κοντά. Ενεργοποιήστε την επιλογή «Το μοντέλο σας» και δημιουργήστε το προσχέδιο.",
      ],
      [
        "Ελέγξτε και αποθηκεύστε",
        "Συγκρίνετε τις δύο φωτογραφίες με μοντέλο με τις αρχικές και αποθηκεύστε τες ως JPEG. Κρατήστε και τις κοντινές φωτογραφίες του είδους.",
      ],
    ],
    setupAlt:
      "Ρύθμιση μοντέλου AutoLister με επιλογές φύλου, χρώματος μαλλιών, ύψους, σωματότυπου και τόνου δέρματος",
    useTitle: "Χρησιμοποιήστε τις φωτογραφίες εκεί όπου πουλάτε.",
    useBody:
      "Για ρούχα ενηλίκων, παπούτσια και τσάντες που υποστηρίζονται. Στην εφαρμογή web, αποθηκεύστε τις φωτογραφίες και προσθέστε τες στην αγγελία. Με την επέκταση Vinted, το AutoLister τις προσθέτει στο πεδίο φωτογραφιών για να τις ελέγξετε.",
    detailTitle: "Δείξτε τις πραγματικές λεπτομέρειες.",
    detailBody:
      "Ελέγξτε χρώματα, ραφές, λογότυπα και σημάδια χρήσης πριν χρησιμοποιήσετε μια φωτογραφία. Το AI μπορεί να κάνει λάθη. Οι φωτογραφίες δείχνουν ενδεικτικά το είδος, όχι την πραγματική εφαρμογή του.",
    more: "Δείτε το στην πράξη",
    howto: "Πώς να προσθέσετε φωτογραφίες με μοντέλο σε αγγελία Vinted",
    results:
      "Οι αγγελίες μιας πωλήτριας πριν και μετά τις φωτογραφίες με μοντέλο",
    pricing: "Δείτε πακέτα και όρια χρήσης",
  },
  pl: {
    title: "Zdjęcia ubrań na modelu AI do ogłoszeń | AutoLister",
    description:
      "Pokaż ubrania na modelu AI. Utwórz własny model, korzystaj z niego w kolejnych ogłoszeniach i zapisuj zdjęcia na telefonie lub komputerze.",
    heading: "Pokaż, jak ubranie wygląda na modelu.",
    intro:
      "Z Twoich zdjęć przedmiotu powstaną dwa ujęcia z modelem AI. Utwórz model raz i używaj go w kolejnych ogłoszeniach.",
    web: "Wypróbuj w aplikacji webowej",
    extension: "Zainstaluj rozszerzenie do Vinted",
    access: "Na telefonie lub komputerze, bez instalowania rozszerzenia.",
    comparison: "Beżowa sukienka: zdjęcie przedmiotu i zdjęcie z modelem AI",
    example:
      "Beżowa haftowana bluzka: oryginalne zdjęcie i zdjęcie z modelem AI",
    exampleNote:
      "Przykład wygenerowany przez AI. Porównaj szczegóły z oryginalnymi zdjęciami.",
    sellerExample: "Ogłoszenie sprzedającej przed i po",
    open: "Zobacz porównanie w pełnym rozmiarze",
    how: "Utwórz model raz",
    counts:
      "Wzrost z 5 do 135 wyświetleń i z 0 do 33 polubień. Sukienka się sprzedała.",
    steps: [
      [
        "Utwórz model",
        "Wybierz wygląd przed utworzeniem modelu. Później nie będzie można go zmienić.",
      ],
      [
        "Dodaj zdjęcia przedmiotu",
        "Prześlij wyraźne zdjęcia przodu, tyłu i detali. Włącz opcję własnego modelu i wygeneruj szkic ogłoszenia.",
      ],
      [
        "Sprawdź i zapisz",
        "Porównaj oba zdjęcia z oryginałami i zapisz je w formacie JPEG. Zachowaj też zdjęcia detali.",
      ],
    ],
    setupAlt: "Ustawienia modelu w AutoListerze",
    useTitle: "Dodaj zdjęcia do ogłoszenia",
    useBody:
      "Funkcja działa z obsługiwanymi ubraniami dla dorosłych, butami i torebkami. Z aplikacji webowej pobierz zdjęcia i dodaj je samodzielnie. Rozszerzenie do Vinted umieszcza je wśród zdjęć ogłoszenia do Twojej weryfikacji.",
    detailTitle: "Sprawdź szczegóły przed publikacją",
    detailBody:
      "Sprawdź kolory, szwy, logo i ślady użytkowania. AI potrafi się pomylić. Zdjęcia pokazują przedmiot poglądowo i nie potwierdzają tego, jak leży.",
    more: "Zobacz przykłady",
    howto: "Jak dodać zdjęcia z modelem do ogłoszenia na Vinted",
    results:
      "Ogłoszenia jednej sprzedającej przed i po dodaniu zdjęć z modelem",
    pricing: "Sprawdź ceny i limity",
  },
  es: {
    title: "Fotos de ropa con modelos de IA | AutoLister",
    description:
      "Crea fotos de ropa con modelos de IA para tus anuncios. Reutiliza el mismo modelo y guarda las imágenes desde el móvil o el ordenador.",
    heading: "Muestra cómo queda tu ropa puesta.",
    intro:
      "Crea dos fotos con un modelo de IA a partir de las fotos de tu artículo. Configura el modelo una vez y úsalo en tus próximos anuncios.",
    web: "Probar en la aplicación web",
    extension: "Instalar la extensión para Vinted",
    access: "En el móvil o el ordenador, sin instalar la extensión.",
    comparison: "Vestido beige: foto del artículo y foto con modelo de IA",
    example: "Blusa beige bordada: foto original y foto con modelo de IA",
    exampleNote:
      "Ejemplo generado con IA. Compara los detalles con las fotos originales.",
    sellerExample: "El antes y el después de un anuncio",
    open: "Ver la comparación a tamaño completo",
    how: "Configura tu modelo una vez",
    counts: "De 5 a 135 visitas y de 0 a 33 favoritos. Vestido vendido.",
    steps: [
      [
        "Crea tu modelo",
        "Elige su aspecto antes de crearlo. Luego no podrás cambiarlo.",
      ],
      [
        "Añade las fotos de tu artículo",
        "Sube fotos claras del frente, la parte de atrás y los detalles. Activa la opción de tu modelo y genera el borrador del anuncio.",
      ],
      [
        "Revisa y guarda",
        "Compara las dos imágenes con las originales y guárdalas en JPEG. Conserva también tus fotos de detalle.",
      ],
    ],
    setupAlt: "Ajustes del modelo en AutoLister",
    useTitle: "Añade las fotos a tu anuncio",
    useBody:
      "Disponible para prendas de adulto, calzado y bolsos compatibles. En la aplicación web, guarda las fotos y añádelas al anuncio. Con la extensión para Vinted, AutoLister las añade a las fotos del anuncio para que puedas revisarlas.",
    detailTitle: "Comprueba los detalles antes de publicar",
    detailBody:
      "Revisa los colores, las costuras, los logotipos y las marcas de uso. La IA puede equivocarse. Las fotos muestran el artículo de forma orientativa y no garantizan cómo queda en realidad.",
    more: "Ver ejemplos",
    howto: "Cómo añadir fotos con modelo a un anuncio de Vinted",
    results:
      "Los anuncios de una vendedora antes y después de usar fotos con modelo",
    pricing: "Ver planes y límites",
  },
  it: {
    title: "Foto di abiti con modelli IA per i tuoi annunci | AutoLister",
    description:
      "Mostra i tuoi vestiti indossati da un modello IA. Riutilizza lo stesso modello nei prossimi annunci e salva le foto da telefono o computer.",
    heading: "Mostra i tuoi vestiti indossati.",
    intro:
      "Ottieni due foto con un modello IA a partire dalle foto del tuo articolo. Crea il modello una volta e riusalo nei prossimi annunci.",
    web: "Prova nell’app web",
    extension: "Installa l’estensione per Vinted",
    access: "Da telefono o computer, senza installare l’estensione.",
    comparison: "Vestito beige: foto dell’articolo e foto con modello IA",
    example: "Blusa beige ricamata: foto originale e foto con modello IA",
    exampleNote:
      "Esempio generato con IA. Confronta i dettagli con le foto originali.",
    sellerExample: "Il prima e il dopo di un annuncio",
    open: "Vedi il confronto a grandezza intera",
    how: "Crea il modello una volta",
    counts:
      "Da 5 a 135 visualizzazioni e da 0 a 33 preferiti. Vestito venduto.",
    steps: [
      [
        "Crea il tuo modello",
        "Scegli l’aspetto prima di creare il modello. Dopo non potrai più modificarlo.",
      ],
      [
        "Aggiungi le foto dell’articolo",
        "Carica foto nitide del davanti, del retro e dei dettagli. Attiva l’opzione del tuo modello e genera la bozza dell’annuncio.",
      ],
      [
        "Controlla e salva",
        "Confronta entrambe le immagini con le originali e salvale in JPEG. Conserva anche le fotografie dei dettagli.",
      ],
    ],
    setupAlt: "Configurazione del modello in AutoLister",
    useTitle: "Aggiungi le foto all’annuncio",
    useBody:
      "Disponibile per abbigliamento da adulto, scarpe e borse compatibili. Nell’app web puoi salvare le foto e aggiungerle al tuo annuncio. Con l’estensione per Vinted, AutoLister le aggiunge alle foto dell’annuncio per consentirti di controllarle.",
    detailTitle: "Controlla i dettagli prima di pubblicare",
    detailBody:
      "Verifica colori, cuciture, loghi e segni di utilizzo. L’IA può sbagliare. Le foto illustrano l’articolo e non ne garantiscono la vestibilità reale.",
    more: "Guarda gli esempi",
    howto: "Come aggiungere foto con modello a un annuncio su Vinted",
    results: "Gli annunci di una venditrice prima e dopo le foto con modello",
    pricing: "Vedi piani e limiti",
  },
  pt: {
    title: "Fotografias de roupa com modelos de IA | AutoLister",
    description:
      "Mostre a sua roupa vestida por um modelo de IA. Reutilize o modelo nos seus anúncios e guarde as fotografias no telemóvel ou no computador.",
    heading: "Mostre a roupa vestida num modelo.",
    intro:
      "Crie duas fotografias com um modelo de IA a partir das fotografias do seu artigo. Crie o modelo uma vez e volte a usá-lo nos próximos anúncios.",
    web: "Experimentar na aplicação web",
    extension: "Instalar a extensão para a Vinted",
    access: "No telemóvel ou no computador, sem instalar a extensão.",
    comparison:
      "Vestido bege: fotografia do artigo e fotografia com modelo de IA",
    example:
      "Blusa bege bordada: fotografia original e fotografia com modelo de IA",
    exampleNote:
      "Exemplo gerado com IA. Compare os detalhes com as fotografias originais.",
    sellerExample: "O antes e o depois de um anúncio",
    open: "Ver a comparação em tamanho original",
    how: "Crie o modelo uma vez",
    counts:
      "De 5 para 135 visualizações e de 0 para 33 favoritos. Vestido vendido.",
    steps: [
      [
        "Crie o seu modelo",
        "Escolha o aspeto antes de criar o modelo. Depois já não o poderá alterar.",
      ],
      [
        "Adicione as fotografias do artigo",
        "Envie fotografias nítidas da frente, das costas e dos pormenores. Ative a opção do seu modelo e gere o rascunho do anúncio.",
      ],
      [
        "Reveja e guarde",
        "Compare as duas imagens com as originais e guarde-as em JPEG. Mantenha também as fotografias de pormenor.",
      ],
    ],
    setupAlt: "Configuração do modelo no AutoLister",
    useTitle: "Adicione as fotografias ao anúncio",
    useBody:
      "Disponível para roupa de adulto, calçado e malas compatíveis. Na aplicação web, guarde as fotografias e adicione-as ao anúncio. Com a extensão para a Vinted, o AutoLister coloca-as na área de fotografias do anúncio para que possa revê-las.",
    detailTitle: "Confira os pormenores antes de publicar",
    detailBody:
      "Verifique cores, costuras, logótipos e marcas de uso. A IA pode falhar nos pormenores. As fotografias servem para ilustrar o artigo. Não mostram exatamente como a peça assenta.",
    more: "Ver exemplos",
    howto: "Como adicionar fotografias com modelo a um anúncio na Vinted",
    results:
      "Os anúncios de uma vendedora antes e depois das fotografias com modelo",
    pricing: "Ver planos e limites",
  },
} as const satisfies Record<SiteLocale, ModelPhotoCopy>;
