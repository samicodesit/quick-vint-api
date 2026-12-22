import type { SiteLocale } from "./site";

export const HOME_PRICING = {
  en: {
    portraitNote:
      "I first built AutoLister for my girlfriend. She’s a huge Vinted fan.",
    heading: "Simple plans for every closet.",
    summary:
      "Buy credits that never expire, or subscribe for a fresh allowance every month.",
    packLink: "See pack options",
    monthlyLink: "Compare plans",
    assistant: "Independent listing assistant for secondhand sellers.",
    independence: "Not affiliated with or endorsed by Vinted.",
    withdrawal: "Withdraw from contract",
  },
  nl: {
    portraitNote:
      "Ik maakte AutoLister eerst voor mijn vriendin. Ze is gek op Vinted.",
    heading: "Eenvoudige opties voor elke kledingkast.",
    summary:
      "Koop credits die nooit verlopen of kies een abonnement met elke maand nieuwe credits.",
    packLink: "Bekijk de pakketten",
    monthlyLink: "Bekijk de abonnementen",
    assistant: "Onafhankelijke advertentiehulp voor tweedehandsverkopers.",
    independence: "Niet verbonden aan of aanbevolen door Vinted.",
    withdrawal: "Overeenkomst herroepen",
  },
  fr: {
    portraitNote:
      "Au départ, j’ai créé AutoLister pour ma copine. Elle adore Vinted.",
    heading: "Des formules pour chaque dressing.",
    summary:
      "Achetez des crédits sans date d’expiration ou abonnez-vous pour en recevoir chaque mois.",
    packLink: "Voir les packs",
    monthlyLink: "Voir les abonnements",
    assistant: "Assistant indépendant pour la vente de seconde main.",
    independence: "Sans affiliation ni partenariat avec Vinted.",
    withdrawal: "Se rétracter du contrat",
  },
  de: {
    portraitNote:
      "Am Anfang habe ich AutoLister für meine Freundin gebaut. Sie liebt Vinted.",
    heading: "Einfache Tarife für jeden Kleiderschrank.",
    summary:
      "Kaufe Credits ohne Ablaufdatum oder erhalte mit einem Abo jeden Monat neue Credits.",
    packLink: "Pakete ansehen",
    monthlyLink: "Abos vergleichen",
    assistant: "Unabhängiger Anzeigenassistent für den Secondhand-Verkauf.",
    independence: "Nicht mit Vinted verbunden oder von Vinted empfohlen.",
    withdrawal: "Vertrag widerrufen",
  },
  es: {
    portraitNote:
      "Al principio creé AutoLister para mi novia. Le encanta Vinted.",
    heading: "Planes sencillos para cada armario.",
    summary:
      "Compra créditos que no caducan o suscríbete para recibir créditos cada mes.",
    packLink: "Ver los packs",
    monthlyLink: "Comparar planes",
    assistant: "Asistente independiente para vendedores de segunda mano.",
    independence: "Sin afiliación ni respaldo de Vinted.",
    withdrawal: "Desistir del contrato",
  },
  it: {
    portraitNote:
      "All’inizio ho creato AutoLister per la mia ragazza. Adora Vinted.",
    heading: "Piani semplici per ogni guardaroba.",
    summary:
      "Acquista crediti senza scadenza o abbonati per riceverne di nuovi ogni mese.",
    packLink: "Vedi i pacchetti",
    monthlyLink: "Confronta i piani",
    assistant:
      "Assistente indipendente per chi vende articoli di seconda mano.",
    independence: "Non affiliato né approvato da Vinted.",
    withdrawal: "Recedi dal contratto",
  },
  pl: {
    portraitNote:
      "Na początku stworzyłem AutoLister dla mojej dziewczyny. Uwielbia Vinted.",
    heading: "Pakiety i abonamenty.",
    summary:
      "Kup kredyty bez terminu ważności lub wybierz abonament i otrzymuj nowe kredyty co miesiąc.",
    packLink: "Zobacz pakiety",
    monthlyLink: "Zobacz abonamenty",
    assistant: "Niezależna pomoc w wystawianiu rzeczy z drugiej ręki.",
    independence: "Bez powiązań z Vinted ani rekomendacji ze strony Vinted.",
    withdrawal: "Odstąp od umowy",
  },
  pt: {
    portraitNote:
      "Comecei por criar o AutoLister para a minha namorada. Ela adora a Vinted.",
    heading: "Packs e subscrições.",
    summary:
      "Compra créditos sem prazo de validade ou subscreve um plano para receberes créditos todos os meses.",
    packLink: "Ver os packs",
    monthlyLink: "Comparar planos",
    assistant: "Assistente independente para quem vende em segunda mão.",
    independence: "Sem afiliação nem patrocínio da Vinted.",
    withdrawal: "Resolver o contrato",
  },
  el: {
    portraitNote:
      "Έφτιαξα το AutoLister αρχικά για την κοπέλα μου. Λατρεύει το Vinted.",
    heading: "Απλά πακέτα για κάθε ντουλάπα.",
    summary:
      "Αγοράστε μονάδες που δεν λήγουν ή επιλέξτε συνδρομή για να λαμβάνετε νέες μονάδες κάθε μήνα.",
    packLink: "Δείτε τα πακέτα",
    monthlyLink: "Δείτε τις συνδρομές",
    assistant: "Ανεξάρτητος βοηθός για αγγελίες μεταχειρισμένων ειδών.",
    independence: "Δεν συνδέεται με το Vinted και δεν έχει την έγκρισή του.",
    withdrawal: "Υπαναχώρηση από τη σύμβαση",
  },
} satisfies Record<SiteLocale, Record<string, string>>;
