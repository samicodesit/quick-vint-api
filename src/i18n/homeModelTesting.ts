import type { SiteLocale } from "./site";

type ModelTestingCopy = {
  heading: string;
  body: string;
  criteriaHeading: string;
  criteria: {
    accuracy: [string, string];
    search: [string, string];
    writing: [string, string];
    speed: [string, string];
  };
};

export const HOME_MODEL_TESTING = {
  en: {
    heading: "We test the AI behind your drafts.",
    body: "We keep testing leading AI models on the same listing photos. Reviewers compare the drafts without knowing which model wrote them. We use the results to choose the best fit for your listings.",
    criteriaHeading: "What we check",
    criteria: {
      accuracy: [
        "Accurate details",
        "Do the brand, size and other details match the photos?",
      ],
      search: [
        "Searchable titles",
        "Does the title name the item and the details buyers look for?",
      ],
      writing: [
        "Ready-to-use copy",
        "Is it clear, in your language and written the way you asked?",
      ],
      speed: ["Time to draft", "How long until you have a draft to review?"],
    },
  },
  fr: {
    heading: "Nous testons l’IA qui rédige vos annonces.",
    body: "Nous comparons régulièrement des modèles d’IA de pointe à partir des mêmes photos. Les personnes qui évaluent les brouillons ignorent quel modèle les a rédigés. Les résultats nous aident à choisir le modèle le mieux adapté à vos annonces.",
    criteriaHeading: "Ce que nous vérifions",
    criteria: {
      accuracy: [
        "Des détails exacts",
        "La marque, la taille et les autres détails correspondent-ils aux photos ?",
      ],
      search: [
        "Des titres faciles à trouver",
        "Le titre indique-t-il l’article et les détails que recherchent les acheteurs ?",
      ],
      writing: [
        "Un texte prêt à l’emploi",
        "Est-il clair, dans la langue et le style demandés ?",
      ],
      speed: [
        "Le temps d’attente",
        "Combien de temps faut-il pour obtenir un brouillon à relire ?",
      ],
    },
  },
  de: {
    heading: "Wir testen die KI hinter deinen Entwürfen.",
    body: "Wir testen regelmäßig führende KI-Modelle mit denselben Artikelfotos. Bei der Bewertung ist nicht bekannt, welches Modell welchen Entwurf geschrieben hat. Die Ergebnisse zeigen uns, welches Modell am besten zu deinen Anzeigen passt.",
    criteriaHeading: "Darauf achten wir",
    criteria: {
      accuracy: [
        "Korrekte Angaben",
        "Stimmen Marke, Größe und andere Details mit den Fotos überein?",
      ],
      search: [
        "Gut auffindbare Titel",
        "Nennt der Titel den Artikel und die Details, nach denen Käufer suchen?",
      ],
      writing: [
        "Direkt nutzbare Texte",
        "Ist der Text klar und entspricht er deiner Sprache und deinen Vorgaben?",
      ],
      speed: [
        "Zeit bis zum Entwurf",
        "Wie lange dauert es, bis du den Entwurf prüfen kannst?",
      ],
    },
  },
  nl: {
    heading: "We testen de AI achter je concepten.",
    body: "We testen regelmatig toonaangevende AI-modellen met dezelfde artikelfoto’s. Beoordelaars vergelijken de concepten zonder te weten welk model ze heeft geschreven. Met de resultaten kiezen we welk model het beste bij je advertenties past.",
    criteriaHeading: "Waar we op letten",
    criteria: {
      accuracy: [
        "Kloppende details",
        "Komen het merk, de maat en andere details overeen met de foto’s?",
      ],
      search: [
        "Goed vindbare titels",
        "Noemt de titel het artikel en de details waar kopers op zoeken?",
      ],
      writing: [
        "Direct bruikbare tekst",
        "Is de tekst duidelijk en volgt hij je taal- en stijlvoorkeuren?",
      ],
      speed: [
        "Tijd tot je concept",
        "Hoe lang duurt het voordat je het concept kunt bekijken?",
      ],
    },
  },
  es: {
    heading: "Ponemos a prueba la IA que redacta tus anuncios.",
    body: "Probamos con regularidad los modelos de IA más avanzados con las mismas fotos de un artículo. Quienes revisan los borradores no saben qué modelo ha escrito cada uno. Con los resultados elegimos el que mejor se adapta a tus anuncios.",
    criteriaHeading: "Qué comprobamos",
    criteria: {
      accuracy: [
        "Detalles correctos",
        "¿Coinciden la marca, la talla y el resto de los detalles con las fotos?",
      ],
      search: [
        "Títulos fáciles de encontrar",
        "¿El título identifica el artículo e incluye los detalles que buscan los compradores?",
      ],
      writing: [
        "Texto listo para usar",
        "¿Es claro y respeta el idioma y el estilo que pediste?",
      ],
      speed: [
        "Tiempo de espera",
        "¿Cuánto esperas hasta tener un borrador que puedas revisar?",
      ],
    },
  },
  it: {
    heading: "Mettiamo alla prova l’IA che scrive le tue bozze.",
    body: "Testiamo regolarmente i modelli di IA più avanzati con le stesse foto degli articoli. Chi valuta le bozze non sa quale modello le ha scritte. Usiamo i risultati per scegliere quello più adatto ai tuoi annunci.",
    criteriaHeading: "Cosa controlliamo",
    criteria: {
      accuracy: [
        "Dettagli corretti",
        "Marca, taglia e altri dettagli corrispondono alle foto?",
      ],
      search: [
        "Titoli facili da trovare",
        "Il titolo identifica l’articolo e include i dettagli che cercano gli acquirenti?",
      ],
      writing: [
        "Testo pronto all’uso",
        "Il testo è chiaro e rispetta la lingua e lo stile che hai scelto?",
      ],
      speed: [
        "Tempo di attesa",
        "Quanto tempo passa prima di avere una bozza da rivedere?",
      ],
    },
  },
  pl: {
    heading: "Testujemy AI, która tworzy Twoje szkice.",
    body: "Regularnie testujemy czołowe modele AI na tych samych zdjęciach przedmiotów. Osoby oceniające szkice nie wiedzą, który model je napisał. Wyniki pomagają nam wybrać model najlepiej dopasowany do Twoich ogłoszeń.",
    criteriaHeading: "Co sprawdzamy",
    criteria: {
      accuracy: [
        "Zgodność ze zdjęciami",
        "Czy marka, rozmiar i pozostałe szczegóły zgadzają się ze zdjęciami?",
      ],
      search: [
        "Tytuły łatwe do znalezienia",
        "Czy tytuł nazywa przedmiot i zawiera szczegóły, których szukają kupujący?",
      ],
      writing: [
        "Tekst gotowy do użycia",
        "Czy tekst jest jasny i zgodny z wybranym językiem oraz stylem?",
      ],
      speed: [
        "Czas oczekiwania",
        "Ile czasu mija, zanim możesz przejrzeć szkic?",
      ],
    },
  },
  pt: {
    heading: "Testamos a IA que escreve os teus rascunhos.",
    body: "Testamos regularmente modelos de IA de referência com as mesmas fotografias dos artigos. Quem avalia os rascunhos não sabe qual foi o modelo que os escreveu. Os resultados ajudam-nos a escolher o modelo mais adequado para os teus anúncios.",
    criteriaHeading: "O que verificamos",
    criteria: {
      accuracy: [
        "Detalhes corretos",
        "A marca, o tamanho e os outros detalhes correspondem às fotografias?",
      ],
      search: [
        "Títulos fáceis de encontrar",
        "O título identifica o artigo e inclui os detalhes que os compradores procuram?",
      ],
      writing: [
        "Texto pronto a usar",
        "O texto é claro e respeita o idioma e o estilo que escolheste?",
      ],
      speed: [
        "Tempo de espera",
        "Quanto tempo demora até teres um rascunho para rever?",
      ],
    },
  },
  el: {
    heading: "Δοκιμάζουμε το AI που γράφει τις αγγελίες σας.",
    body: "Δοκιμάζουμε συστηματικά κορυφαία μοντέλα AI με τις ίδιες φωτογραφίες. Οι αξιολογητές συγκρίνουν τα προσχέδια χωρίς να ξέρουν ποιο μοντέλο έγραψε το καθένα. Με βάση τα αποτελέσματα επιλέγουμε το καταλληλότερο για τις αγγελίες σας.",
    criteriaHeading: "Τι ελέγχουμε",
    criteria: {
      accuracy: [
        "Ακρίβεια στοιχείων",
        "Ταιριάζουν η μάρκα, το μέγεθος και οι υπόλοιπες λεπτομέρειες με τις φωτογραφίες;",
      ],
      search: [
        "Τίτλοι που βρίσκονται εύκολα",
        "Αναφέρει ο τίτλος το είδος και τις λεπτομέρειες που αναζητούν οι αγοραστές;",
      ],
      writing: [
        "Κείμενο έτοιμο για χρήση",
        "Είναι σαφές, στη γλώσσα σας και γραμμένο όπως ζητήσατε;",
      ],
      speed: [
        "Χρόνος δημιουργίας",
        "Πόσο γρήγορα έχετε ένα προσχέδιο για έλεγχο;",
      ],
    },
  },
} satisfies Record<SiteLocale, ModelTestingCopy>;
