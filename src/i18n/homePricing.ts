import type { SiteLocale } from "./site";

export const HOME_PRICING = {
  en: {
    portraitNote: "I built AutoLister for my girlfriend. She loves Vinted.",
    heading: "Simple plans for every closet.",
    packLink: "See pack options",
    monthlyLink: "Compare plans",
    assistant: "Independent listing assistant for secondhand sellers.",
    independence: "Not affiliated with or endorsed by Vinted.",
    withdrawal: "Withdraw from contract",
  },
  nl: {
    portraitNote:
      "Ik heb AutoLister voor mijn vriendin gemaakt. Ze is gek op Vinted.",
    heading: "Eenvoudige opties voor elke kledingkast.",
    packLink: "Bekijk de pakketten",
    monthlyLink: "Bekijk de abonnementen",
    assistant: "Onafhankelijke advertentiehulp voor tweedehandsverkopers.",
    independence: "Niet verbonden aan of aanbevolen door Vinted.",
    withdrawal: "Overeenkomst herroepen",
  },
  fr: {
    portraitNote: "J’ai créé AutoLister pour ma copine. Elle adore Vinted.",
    heading: "Des formules pour chaque dressing.",
    packLink: "Voir les packs",
    monthlyLink: "Voir les abonnements",
    assistant: "Assistant indépendant pour la vente de seconde main.",
    independence: "Sans affiliation ni partenariat avec Vinted.",
    withdrawal: "Se rétracter du contrat",
  },
  de: {
    portraitNote:
      "Ich habe AutoLister für meine Freundin entwickelt. Sie liebt Vinted.",
    heading: "Einfache Tarife für jeden Kleiderschrank.",
    packLink: "Pakete ansehen",
    monthlyLink: "Abos vergleichen",
    assistant: "Unabhängiger Anzeigenassistent für den Secondhand-Verkauf.",
    independence: "Nicht mit Vinted verbunden oder von Vinted empfohlen.",
    withdrawal: "Vertrag widerrufen",
  },
  es: {
    portraitNote: "Creé AutoLister para mi novia. Le encanta Vinted.",
    heading: "Planes sencillos para cada armario.",
    packLink: "Ver los packs",
    monthlyLink: "Comparar planes",
    assistant: "Asistente independiente para vendedores de segunda mano.",
    independence: "Sin afiliación ni respaldo de Vinted.",
    withdrawal: "Desistir del contrato",
  },
  it: {
    portraitNote: "Ho creato AutoLister per la mia ragazza. Adora Vinted.",
    heading: "Piani semplici per ogni guardaroba.",
    packLink: "Vedi i pacchetti",
    monthlyLink: "Confronta i piani",
    assistant:
      "Assistente indipendente per chi vende articoli di seconda mano.",
    independence: "Non affiliato né approvato da Vinted.",
    withdrawal: "Recedi dal contratto",
  },
  pl: {
    portraitNote:
      "Stworzyłem AutoLister dla mojej dziewczyny. Uwielbia Vinted.",
    heading: "Pakiety i abonamenty.",
    packLink: "Zobacz pakiety",
    monthlyLink: "Zobacz abonamenty",
    assistant: "Niezależna pomoc w wystawianiu rzeczy z drugiej ręki.",
    independence: "Bez powiązań z Vinted ani rekomendacji ze strony Vinted.",
    withdrawal: "Odstąp od umowy",
  },
  pt: {
    portraitNote:
      "Criei o AutoLister para a minha namorada. Ela adora a Vinted.",
    heading: "Packs e subscrições.",
    packLink: "Ver os packs",
    monthlyLink: "Comparar planos",
    assistant: "Assistente independente para quem vende em segunda mão.",
    independence: "Sem afiliação nem patrocínio da Vinted.",
    withdrawal: "Resolver o contrato",
  },
  el: {
    portraitNote:
      "Έφτιαξα το AutoLister για την κοπέλα μου. Λατρεύει το Vinted.",
    heading: "Απλά πακέτα για κάθε ντουλάπα.",
    packLink: "Δείτε τα πακέτα",
    monthlyLink: "Δείτε τις συνδρομές",
    assistant: "Ανεξάρτητος βοηθός για αγγελίες μεταχειρισμένων ειδών.",
    independence: "Δεν συνδέεται με το Vinted και δεν έχει την έγκρισή του.",
    withdrawal: "Υπαναχώρηση από τη σύμβαση",
  },
} satisfies Record<SiteLocale, Record<string, string>>;
