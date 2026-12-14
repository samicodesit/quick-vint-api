import type { SiteLocale } from "./site";

type TemplateExample = {
  description: string;
  intro: string;
  edit: string;
  title: string;
  body: string;
  copy: string;
  templates: string;
  photoHeading: string;
  photoAction: string;
};

export const templateExamples: Partial<Record<SiteLocale, TemplateExample>> = {
  en: {
    description:
      "Edit a Vinted title and description for a cardigan, or copy a blank template for clothes, shoes or an item with flaws. You can also start from your own photos.",
    intro:
      "Start with the brand, item and label size. Add measurements and describe any wear, including where to find it in the photos.",
    edit: "Edit this example",
    title: "Cream Polo Ralph Lauren cardigan, size M",
    body: "Cable knit with a V-neck and brown buttons down the front. Ribbed cuffs and hem.",
    copy: "Copy text",
    templates: "3 blank templates",
    photoHeading: "Have your own photos?",
    photoAction: "Draft from my photos",
  },
  pl: {
    description:
      "Edytuj przykładowy tytuł i opis na Vinted lub skopiuj wzór dla ubrań, butów albo rzeczy z wadą. Możesz też przygotować opis ze zdjęć.",
    intro:
      "Podaj markę, rodzaj rzeczy i rozmiar z metki. Dodaj wymiary i opisz ślady noszenia. Wskaż zdjęcie, na którym je widać.",
    edit: "Edytuj przykładowy opis",
    title: "Kardigan Polo Ralph Lauren, rozmiar M",
    body: "Kremowy sweter w warkocze z dekoltem w serek i brązowymi guzikami. Rękawy ze ściągaczami.",
    copy: "Kopiuj tekst",
    templates: "3 wzory do uzupełnienia",
    photoHeading: "Masz już zdjęcia?",
    photoAction: "Utwórz opis ze zdjęć",
  },
  es: {
    description:
      "Edita un ejemplo de título y descripción para Vinted o copia una plantilla para ropa, calzado o artículos con defectos. También puedes usar tus fotos.",
    intro:
      "Empieza por la marca, la prenda y la talla de la etiqueta. Añade las medidas y señala en qué foto se ve cada desperfecto.",
    edit: "Edita este ejemplo",
    title: "Cárdigan de punto color crema Polo Ralph Lauren, talla M",
    body: "Punto de ochos, escote de pico y botones marrones. Puños y bajo de canalé.",
    copy: "Copiar texto",
    templates: "3 plantillas para rellenar",
    photoHeading: "¿Ya tienes las fotos?",
    photoAction: "Crear un borrador con mis fotos",
  },
  it: {
    description:
      "Modifica un esempio di titolo e descrizione per Vinted o copia un modello per vestiti, scarpe o articoli con difetti. Puoi anche partire dalle tue foto.",
    intro:
      "Indica la marca, il capo e la taglia riportata sull’etichetta. Aggiungi le misure e specifica in quale foto si vede ogni segno di usura.",
    edit: "Modifica questo esempio",
    title: "Cardigan color panna Polo Ralph Lauren, taglia M",
    body: "Maglia a trecce con scollo a V e bottoni marroni. Polsini e bordo inferiore a coste.",
    copy: "Copia testo",
    templates: "3 modelli da compilare",
    photoHeading: "Hai già le foto?",
    photoAction: "Crea una bozza dalle mie foto",
  },
};
