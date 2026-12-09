import type { SiteLocale } from "./site";

export type SupportLocale = Exclude<SiteLocale, "en">;

interface SupportCopy {
  heading: string;
  description: string;
  chatgpt: [string, string, string];
  install: [string, string];
  orion: [string, string, string, string, string, string, string];
  icon: [string, string];
  billing: [string, string, string, string, string, string];
  errors: [string, string, string, string];
  independent: [string, string];
  contact: [string, string];
  orionGuide: string;
}

export const SUPPORT_COPY: Record<SupportLocale, SupportCopy> = {
  fr: {
    orionGuide: "Guide des extensions Orion (en anglais)",
    heading: "Aide et assistance",
    description:
      "Utilisez AutoLister sur téléphone ou ordinateur, installez l’extension et gérez votre abonnement.",
    chatgpt: [
      "Ouvrir un brouillon créé dans ChatGPT",
      "Dans AutoLister dans ChatGPT, choisissez jusqu’à quatre photos du même article et demandez un brouillon d’annonce Vinted. Suivez le lien, choisissez « Ouvrir dans AutoLister » et connectez-vous si nécessaire. Si une note vendeur est activée pour votre compte dans ce navigateur, elle sera ajoutée au brouillon. Relisez le texte avant de publier.",
      "Le lien expire au bout de 15 minutes. Passé ce délai, recréez le brouillon dans ChatGPT. Si le transfert automatique échoue, sélectionnez les mêmes photos sur la page de transfert.",
    ],
    install: [
      "Comment installer l’extension ?",
      "Ouvrez le Chrome Web Store dans le navigateur où vous comptez utiliser AutoLister. Il doit accepter les extensions Chrome. Une fois l’installation terminée, ouvrez AutoLister et connectez-vous.",
    ],
    orion: [
      "Utiliser l’extension sur iPhone ou iPad avec Orion",
      "Pour créer des brouillons sur votre téléphone sans rien installer, ouvrez l’appli web AutoLister.",
      "Installez Orion depuis l’App Store et ouvrez cette page dans Orion.",
      "Dans le menu à trois points, ouvrez les réglages et activez les extensions Chrome dans la rubrique Extensions.",
      "Ouvrez la fiche AutoLister dans Orion et installez l’extension.",
      "Commencez une annonce, connectez-vous à AutoLister et sélectionnez vos photos. Vérifiez le brouillon avant de le publier.",
      "Vous pouvez choisir les photos sur le même appareil. Le code QR sert à les envoyer depuis un autre appareil. La prise en charge des extensions dans Orion est encore en bêta.",
    ],
    icon: [
      "Pourquoi l’icône AutoLister n’apparaît-elle pas ?",
      "Actualisez la page Vinted. Si l’icône manque toujours, ouvrez le gestionnaire d’extensions Chrome et vérifiez qu’AutoLister est activé.",
    ],
    billing: [
      "Modifier ou résilier mon abonnement",
      "Dans l’appli web, ouvrez le menu de votre profil puis la gestion de l’abonnement. Dans l’extension, cliquez sur AutoLister dans la barre d’outils du navigateur pour gérer votre abonnement.",
      "La résiliation arrête les prochains prélèvements. Vous gardez l’accès jusqu’à la fin de la période payée. Le temps inutilisé et les mois entamés ne sont pas remboursés, sauf si la loi le prévoit.",
      "Gérer l’abonnement ou arrêter le renouvellement",
      "Consulter les tarifs",
      "Exercer votre droit de rétractation (en anglais)",
    ],
    errors: [
      "Que faire si l’IA se trompe ?",
      "Comparez le texte et les photos avec l’article réel. Corrigez les erreurs et retirez les images trompeuses avant de publier. Les photos sur mannequin IA illustrent l’article. Elles ne prouvent ni sa coupe réelle ni son état.",
      "Contactez-nous en cas de problème. Nous examinons les demandes selon vos droits et nos conditions de remboursement. Une erreur de l’IA ne suffit pas à rejeter une demande valable.",
      "Droits des consommateurs et remboursements (en anglais)",
    ],
    independent: [
      "AutoLister est-il lié à Vinted ?",
      "AutoLister est un outil indépendant, sans affiliation ni approbation de Vinted.",
    ],
    contact: ["Besoin d’aide ?", "Écrire à l’assistance"],
  },
  de: {
    orionGuide: "Anleitung für Orion-Erweiterungen (auf Englisch)",
    heading: "Hilfe und Support",
    description:
      "Hier erfährst du, wie du AutoLister am Handy oder Computer nutzt, die Erweiterung installierst und dein Abo verwaltest.",
    chatgpt: [
      "Einen ChatGPT-Entwurf in AutoLister öffnen",
      "Wähle in AutoLister für ChatGPT bis zu vier Fotos desselben Artikels aus und bitte um einen Vinted-Entwurf. Folge dem Link, wähle „In AutoLister öffnen“ und melde dich bei Bedarf an. Deine aktive Verkäufernotiz wird übernommen, wenn sie für dieses Konto in diesem Browser gespeichert ist. Prüfe den Entwurf vor der Veröffentlichung.",
      "Der Link ist 15 Minuten gültig. Ist er abgelaufen, erstelle den Entwurf erneut in ChatGPT. Falls die automatische Übertragung scheitert, wähle dieselben Fotos auf der Übertragungsseite aus.",
    ],
    install: [
      "Wie installiere ich die Erweiterung?",
      "Öffne den Chrome Web Store in dem Browser, in dem du AutoLister nutzen möchtest. Der Browser muss Chrome-Erweiterungen unterstützen. Öffne AutoLister nach der Installation und melde dich an.",
    ],
    orion: [
      "Die Erweiterung mit Orion auf dem iPhone oder iPad nutzen",
      "Wenn du am Handy ohne Installation Entwürfe erstellen willst, öffne die AutoLister-Web-App.",
      "Installiere Orion aus dem App Store und öffne diese Seite in Orion.",
      "Öffne im Drei-Punkte-Menü die Einstellungen und aktiviere unter „Erweiterungen“ die Chrome-Erweiterungen.",
      "Öffne die AutoLister-Seite in Orion und installiere die Erweiterung.",
      "Beginne eine Anzeige, melde dich bei AutoLister an und wähle die Artikelfotos aus. Prüfe den Entwurf, bevor du ihn veröffentlichst.",
      "Fotos kannst du direkt auf demselben Gerät auswählen. Der QR-Code dient zur Übertragung von einem zweiten Gerät. Die Erweiterungsunterstützung in Orion ist noch in der Beta.",
    ],
    icon: [
      "Warum sehe ich das AutoLister-Symbol nicht?",
      "Lade die Vinted-Seite neu. Fehlt das Symbol weiterhin, öffne die Chrome-Erweiterungsverwaltung und prüfe, ob AutoLister aktiviert ist.",
    ],
    billing: [
      "Wie ändere oder kündige ich mein Abo?",
      "Die Abo-Verwaltung findest du in der Web-App im Profilmenü. In der Erweiterung öffnest du sie über das AutoLister-Symbol in der Browserleiste.",
      "Nach der Kündigung endet die automatische Verlängerung. Dein Zugang bleibt bis zum Ende des bezahlten Zeitraums bestehen. Ungenutzte Zeit und angebrochene Monate werden nur erstattet, wenn ein gesetzlicher Anspruch besteht.",
      "Abo verwalten oder Verlängerung kündigen",
      "Preise ansehen",
      "Widerrufsrecht ausüben (auf Englisch)",
    ],
    errors: [
      "Was tun, wenn die KI falsche Angaben oder Bilder liefert?",
      "Vergleiche Text und Bilder mit dem echten Artikel. Korrigiere Fehler und entferne irreführende Bilder vor der Veröffentlichung. KI-Modelfotos veranschaulichen den Artikel. Sie belegen weder seine tatsächliche Passform noch seinen Zustand.",
      "Melde dich bei Problemen bei uns. Wir prüfen Ansprüche nach deinen Verbraucherrechten und den Erstattungsbedingungen. Ein KI-Fehler allein ist kein Grund, einen berechtigten Anspruch abzulehnen.",
      "Verbraucherrechte und Erstattungsbedingungen (auf Englisch)",
    ],
    independent: [
      "Gehört AutoLister zu Vinted?",
      "AutoLister ist ein unabhängiges Tool. Vinted ist weder mit AutoLister verbunden noch empfiehlt es den Dienst offiziell.",
    ],
    contact: ["Brauchst du Hilfe?", "Support per E-Mail kontaktieren"],
  },
  nl: {
    orionGuide: "Handleiding voor Orion-extensies (Engelstalig)",
    heading: "Hulp en ondersteuning",
    description:
      "Lees hoe je AutoLister op je telefoon of computer gebruikt, de extensie installeert en je abonnement beheert.",
    chatgpt: [
      "Een ChatGPT-concept openen in AutoLister",
      "Kies in AutoLister voor ChatGPT maximaal vier foto’s van hetzelfde artikel en vraag om een Vinted-concept. Volg de link, kies ‘Openen in AutoLister’ en log zo nodig in. Als er voor dat account in deze browser een verkopersnotitie actief is, wordt die aan het concept toegevoegd. Controleer het concept voordat je publiceert.",
      "De link is 15 minuten geldig. Maak het concept opnieuw in ChatGPT als de link is verlopen. Lukt de automatische overdracht niet, selecteer dan dezelfde foto’s op de overdrachtspagina.",
    ],
    install: [
      "Hoe installeer ik de extensie?",
      "Open de Chrome Web Store in de browser waarin je AutoLister wilt gebruiken. Die browser moet Chrome-extensies ondersteunen. Open daarna AutoLister en log in.",
    ],
    orion: [
      "De extensie op iPhone of iPad gebruiken met Orion",
      "Wil je zonder installatie concepten maken op je telefoon? Open de AutoLister-webapp.",
      "Installeer Orion uit de App Store en open deze pagina in Orion.",
      "Open Instellingen via het menu met de drie stippen en zet Chrome-extensies aan onder Extensies.",
      "Open de AutoLister-pagina in Orion en installeer de extensie.",
      "Begin een advertentie, log in bij AutoLister en selecteer je foto’s. Controleer het concept voordat je het plaatst.",
      "Je kunt foto’s op hetzelfde apparaat kiezen. De QR-code is bedoeld om foto’s vanaf een tweede apparaat te sturen. Ondersteuning voor extensies in Orion is nog in bèta.",
    ],
    icon: [
      "Waarom zie ik het AutoLister-pictogram niet?",
      "Vernieuw de Vinted-pagina. Zie je het pictogram nog steeds niet? Open dan het extensiebeheer van Chrome en controleer of AutoLister is ingeschakeld.",
    ],
    billing: [
      "Hoe wijzig of stop ik mijn abonnement?",
      "In de webapp beheer je je abonnement via het profielmenu. In de extensie vind je die optie via het AutoLister-pictogram in de werkbalk van je browser.",
      "Na opzegging wordt je abonnement niet meer verlengd. Je houdt toegang tot het eind van de betaalde periode. Ongebruikte tijd en delen van maanden worden alleen terugbetaald als je daar wettelijk recht op hebt.",
      "Abonnement beheren of verlenging stopzetten",
      "Prijzen bekijken",
      "Gebruikmaken van je herroepingsrecht (Engelstalig)",
    ],
    errors: [
      "Wat als AI de verkeerde tekst of foto’s maakt?",
      "Vergelijk tekst en foto’s met het echte artikel. Corrigeer fouten en verwijder misleidende beelden voordat je publiceert. AI-modelfoto’s laten het artikel zien en geven geen zekerheid over de echte pasvorm of staat.",
      "Neem contact op als er iets misgaat. We beoordelen verzoeken volgens je consumentenrechten en onze terugbetalingsvoorwaarden. Een AI-fout is op zichzelf geen reden om een terecht verzoek af te wijzen.",
      "Consumentenrechten en terugbetalingsvoorwaarden (Engelstalig)",
    ],
    independent: [
      "Is AutoLister onderdeel van Vinted?",
      "AutoLister is een onafhankelijke dienst en is niet verbonden aan of goedgekeurd door Vinted.",
    ],
    contact: ["Nog hulp nodig?", "Mail de klantenservice"],
  },
  pl: {
    orionGuide: "Instrukcja rozszerzeń w Orionie (po angielsku)",
    heading: "Pomoc i kontakt",
    description:
      "Sprawdź, jak korzystać z AutoListera na telefonie lub komputerze, zainstalować rozszerzenie i zarządzać subskrypcją.",
    chatgpt: [
      "Jak otworzyć szkic z ChatGPT w AutoListerze?",
      "W AutoListerze w ChatGPT wybierz maksymalnie cztery zdjęcia tego samego przedmiotu i poproś o szkic ogłoszenia na Vinted. Otwórz link, wybierz „Otwórz w AutoListerze” i w razie potrzeby się zaloguj. Aktywna notatka sprzedającego zapisana dla tego konta w przeglądarce zostanie dodana do szkicu. Sprawdź treść przed publikacją.",
      "Link działa przez 15 minut. Jeśli wygaśnie, utwórz szkic ponownie w ChatGPT. Gdy zdjęcia nie przeniosą się automatycznie, wybierz je na stronie przesyłania.",
    ],
    install: [
      "Jak zainstalować rozszerzenie?",
      "Otwórz Chrome Web Store w przeglądarce, w której chcesz używać AutoListera. Przeglądarka musi obsługiwać rozszerzenia Chrome. Po instalacji otwórz AutoLister i się zaloguj.",
    ],
    orion: [
      "Jak używać rozszerzenia na iPhonie lub iPadzie z Orionem?",
      "Jeśli chcesz tworzyć szkice na telefonie bez instalacji, otwórz aplikację webową AutoLister.",
      "Zainstaluj przeglądarkę Orion z App Store i otwórz w niej tę stronę.",
      "Otwórz ustawienia z menu z trzema kropkami i włącz rozszerzenia Chrome w sekcji rozszerzeń.",
      "Otwórz stronę AutoListera w Orionie i zainstaluj rozszerzenie.",
      "Zacznij tworzyć ogłoszenie, zaloguj się do AutoListera i wybierz zdjęcia przedmiotu. Sprawdź szkic przed publikacją.",
      "Zdjęcia możesz wybrać na tym samym urządzeniu. Kod QR służy do przesyłania zdjęć z drugiego urządzenia. Obsługa rozszerzeń w Orionie jest w wersji beta.",
    ],
    icon: [
      "Dlaczego nie widzę ikony AutoListera?",
      "Odśwież stronę Vinted. Jeśli ikony nadal nie ma, otwórz menedżer rozszerzeń Chrome i sprawdź, czy AutoLister jest włączony.",
    ],
    billing: [
      "Jak zmienić lub anulować subskrypcję?",
      "W aplikacji webowej opcję zarządzania subskrypcją znajdziesz w menu profilu. W rozszerzeniu kliknij ikonę AutoListera na pasku przeglądarki.",
      "Po anulowaniu subskrypcja nie odnowi się. Dostęp pozostanie aktywny do końca opłaconego okresu. Za niewykorzystany czas ani część miesiąca nie przysługuje zwrot, chyba że wynika to z przepisów.",
      "Zarządzaj subskrypcją lub wyłącz odnowienie",
      "Sprawdź ceny",
      "Skorzystaj z prawa odstąpienia od umowy (po angielsku)",
    ],
    errors: [
      "Co zrobić, jeśli AI pomyli się w opisie lub na zdjęciu?",
      "Porównaj opis i zdjęcia z rzeczywistym przedmiotem. Popraw błędy i usuń mylące obrazy przed publikacją. Zdjęcia z modelem AI pokazują przedmiot poglądowo. Nie potwierdzają tego, jak leży ani w jakim jest stanie.",
      "Jeśli coś poszło nie tak, skontaktuj się z nami. Rozpatrujemy zgłoszenia zgodnie z prawami konsumenta i zasadami zwrotów. Sam błąd AI nie jest powodem do odrzucenia uzasadnionego zgłoszenia.",
      "Prawa konsumenta i zasady zwrotów (po angielsku)",
    ],
    independent: [
      "Czy AutoLister jest powiązany z Vinted?",
      "AutoLister to niezależne narzędzie. Nie jest powiązane z Vinted ani przez nie oficjalnie polecane.",
    ],
    contact: ["Potrzebujesz pomocy?", "Napisz do pomocy technicznej"],
  },
  es: {
    orionGuide: "Guía de extensiones de Orion (en inglés)",
    heading: "Ayuda y soporte",
    description:
      "Aprende a usar AutoLister en el móvil o el ordenador, instalar la extensión y gestionar tu suscripción.",
    chatgpt: [
      "Abrir en AutoLister un borrador de ChatGPT",
      "En AutoLister para ChatGPT, selecciona hasta cuatro fotos del mismo artículo y pide un borrador para Vinted. Sigue el enlace, elige «Abrir en AutoLister» e inicia sesión si hace falta. Si tienes activada una nota de vendedor para esa cuenta en ese navegador, se añadirá al borrador. Revísalo antes de publicar.",
      "El enlace caduca a los 15 minutos. Si ha caducado, vuelve a preparar el borrador en ChatGPT. Si las fotos no se transfieren automáticamente, selecciónalas en la página de transferencia.",
    ],
    install: [
      "¿Cómo instalo la extensión?",
      "Abre Chrome Web Store en el navegador en el que quieras usar AutoLister. Ese navegador debe admitir extensiones de Chrome. Cuando termines la instalación, abre AutoLister e inicia sesión.",
    ],
    orion: [
      "Usar la extensión en iPhone o iPad con Orion",
      "Para crear borradores en el móvil sin instalar nada, abre la aplicación web de AutoLister.",
      "Instala Orion desde App Store y abre esta página en Orion.",
      "En el menú de tres puntos, abre los ajustes y activa las extensiones de Chrome en la sección de extensiones.",
      "Abre la ficha de AutoLister en Orion e instala la extensión.",
      "Crea un anuncio, inicia sesión en AutoLister y elige las fotos del artículo. Revisa el borrador antes de publicarlo.",
      "Puedes elegir fotos desde el mismo dispositivo. El código QR sirve para enviarlas desde otro dispositivo. La compatibilidad con extensiones en Orion sigue en fase beta.",
    ],
    icon: [
      "¿Por qué no veo el icono de AutoLister?",
      "Actualiza la página de Vinted. Si el icono sigue sin aparecer, abre el administrador de extensiones de Chrome y comprueba que AutoLister esté activado.",
    ],
    billing: [
      "¿Cómo cambio o cancelo mi suscripción?",
      "En la aplicación web, entra en el menú de tu perfil para gestionar la suscripción. En la extensión, haz clic en el icono de AutoLister en la barra del navegador.",
      "Si cancelas, no se harán más cobros y conservarás el acceso hasta que termine el periodo pagado. No se reembolsan los periodos sin usar ni los meses parciales, salvo que lo exija la ley.",
      "Gestionar mi suscripción o cancelar la renovación",
      "Ver precios",
      "Ejercer el derecho de desistimiento (en inglés)",
    ],
    errors: [
      "¿Qué hago si la IA se equivoca en el texto o las fotos?",
      "Compara el texto y las imágenes con el artículo real. Corrige los errores y retira las imágenes engañosas antes de publicar. Las fotos con modelos de IA son orientativas. No demuestran cómo queda el artículo en realidad ni su estado.",
      "Si hay un problema, ponte en contacto con nosotros. Revisamos las reclamaciones de acuerdo con tus derechos y nuestras condiciones de reembolso. Un error de la IA no basta para rechazar una reclamación válida.",
      "Derechos de los consumidores y condiciones de reembolso (en inglés)",
    ],
    independent: [
      "¿AutoLister está afiliado a Vinted?",
      "AutoLister es una herramienta independiente. No está afiliado a Vinted ni cuenta con su respaldo.",
    ],
    contact: ["¿Necesitas ayuda?", "Escribir a soporte"],
  },
  it: {
    orionGuide: "Guida alle estensioni di Orion (in inglese)",
    heading: "Aiuto e assistenza",
    description:
      "Scopri come usare AutoLister da telefono o computer, installare l’estensione e gestire l’abbonamento.",
    chatgpt: [
      "Aprire una bozza di ChatGPT in AutoLister",
      "In AutoLister per ChatGPT, seleziona fino a quattro foto dello stesso articolo e chiedi una bozza per Vinted. Segui il link, scegli «Apri in AutoLister» e accedi se necessario. Se hai attivato una nota venditore per quell’account in quel browser, verrà aggiunta alla bozza. Rileggi la bozza prima di pubblicarla.",
      "Il link scade dopo 15 minuti. Se è scaduto, crea di nuovo la bozza in ChatGPT. Se le foto non vengono trasferite automaticamente, selezionale nella pagina di trasferimento.",
    ],
    install: [
      "Come installo l’estensione?",
      "Apri il Chrome Web Store nel browser in cui vuoi usare AutoLister. Il browser deve supportare le estensioni di Chrome. Dopo l’installazione, apri AutoLister e accedi.",
    ],
    orion: [
      "Usare l’estensione su iPhone o iPad con Orion",
      "Per creare bozze dal telefono senza installare nulla, apri l’app web di AutoLister.",
      "Installa Orion dall’App Store e apri questa pagina in Orion.",
      "Dal menu con i tre puntini, apri le impostazioni e attiva le estensioni di Chrome nella sezione Estensioni.",
      "Apri la pagina di AutoLister in Orion e installa l’estensione.",
      "Inizia un annuncio, accedi ad AutoLister e scegli le foto dell’articolo. Controlla la bozza prima di pubblicarla.",
      "Puoi scegliere le foto sullo stesso dispositivo. Il codice QR serve a inviarle da un secondo dispositivo. Il supporto alle estensioni in Orion è ancora in beta.",
    ],
    icon: [
      "Perché non vedo l’icona di AutoLister?",
      "Aggiorna la pagina di Vinted. Se l’icona non compare, apri il gestore delle estensioni di Chrome e controlla che AutoLister sia attivo.",
    ],
    billing: [
      "Come cambio o disdico l’abbonamento?",
      "Nell’app web, gestisci l’abbonamento dal menu del profilo. Se usi l’estensione, clicca sull’icona di AutoLister nella barra del browser.",
      "La disdetta interrompe i rinnovi. Continui ad avere accesso fino alla fine del periodo pagato. Il tempo non utilizzato e le frazioni di mese non vengono rimborsati, salvo nei casi previsti dalla legge.",
      "Gestisci l’abbonamento o annulla il rinnovo",
      "Vedi i prezzi",
      "Esercita il diritto di recesso (in inglese)",
    ],
    errors: [
      "Cosa faccio se l’IA sbaglia il testo o le foto?",
      "Confronta testo e foto con l’articolo reale. Prima di pubblicare, correggi gli errori e rimuovi le immagini fuorvianti. Le foto con un modello IA sono illustrative e non dimostrano la vestibilità o le condizioni effettive dell’articolo.",
      "Se qualcosa è andato storto, contattaci. Valutiamo le richieste in base ai tuoi diritti e alle condizioni sui rimborsi. Un errore dell’IA da solo non è motivo per respingere una richiesta valida.",
      "Diritti dei consumatori e condizioni sui rimborsi (in inglese)",
    ],
    independent: [
      "AutoLister è affiliato a Vinted?",
      "AutoLister è uno strumento indipendente e non è affiliato a Vinted né approvato da Vinted.",
    ],
    contact: ["Hai bisogno di aiuto?", "Scrivi all’assistenza"],
  },
  pt: {
    orionGuide: "Guia de extensões do Orion (em inglês)",
    heading: "Ajuda e apoio",
    description:
      "Saiba como usar o AutoLister no telemóvel ou no computador, instalar a extensão e gerir a sua subscrição.",
    chatgpt: [
      "Abrir um rascunho do ChatGPT no AutoLister",
      "No AutoLister para ChatGPT, escolha até quatro fotografias do mesmo artigo e peça um rascunho para a Vinted. Siga a ligação, selecione «Abrir no AutoLister» e inicie sessão se necessário. Se tiver uma nota de vendedor ativa para essa conta nesse navegador, será adicionada ao rascunho. Reveja o rascunho antes de o publicar.",
      "A ligação expira após 15 minutos. Se tiver expirado, crie o rascunho novamente no ChatGPT. Se as fotografias não forem transferidas automaticamente, selecione-as na página de transferência.",
    ],
    install: [
      "Como instalo a extensão?",
      "Abra a Chrome Web Store no navegador em que pretende usar o AutoLister. O navegador tem de suportar extensões do Chrome. Depois de instalar, abra o AutoLister e inicie sessão.",
    ],
    orion: [
      "Usar a extensão no iPhone ou iPad com o Orion",
      "Para criar rascunhos no telemóvel sem instalar nada, abra a aplicação web do AutoLister.",
      "Instale o Orion a partir da App Store e abra esta página no Orion.",
      "No menu de três pontos, abra as definições e ative as extensões do Chrome na secção Extensões.",
      "Abra a página do AutoLister no Orion e instale a extensão.",
      "Comece um anúncio, inicie sessão no AutoLister e escolha as fotografias do artigo. Reveja o rascunho antes de o publicar.",
      "Pode escolher fotografias no próprio dispositivo. O código QR serve para as enviar de outro dispositivo. O suporte de extensões no Orion ainda está em beta.",
    ],
    icon: [
      "Porque não vejo o ícone do AutoLister?",
      "Atualize a página da Vinted. Se o ícone continuar sem aparecer, abra o gestor de extensões do Chrome e confirme que o AutoLister está ativo.",
    ],
    billing: [
      "Como altero ou cancelo a minha subscrição?",
      "Na aplicação web, pode gerir a subscrição no menu do perfil. Se usar a extensão, clique no ícone do AutoLister na barra de ferramentas do navegador.",
      "O cancelamento impede novas cobranças. Mantém o acesso até ao fim do período pago. Não há reembolso pelo tempo não utilizado ou por parte de um mês, salvo quando a lei o prevê.",
      "Gerir a subscrição ou cancelar a renovação",
      "Ver preços",
      "Exercer o direito de livre resolução (em inglês)",
    ],
    errors: [
      "O que faço se a IA se enganar no texto ou nas fotografias?",
      "Compare o texto e as imagens com o artigo real. Corrija os erros e remova imagens enganosas antes de publicar. As fotografias com modelos de IA são ilustrativas e não comprovam como a peça assenta nem o seu estado.",
      "Se algo correr mal, contacte-nos. Analisamos os pedidos de acordo com os seus direitos e as condições de reembolso. Um erro da IA, por si só, não é motivo para rejeitar um pedido válido.",
      "Direitos dos consumidores e condições de reembolso (em inglês)",
    ],
    independent: [
      "O AutoLister está associado à Vinted?",
      "O AutoLister é uma ferramenta independente, sem afiliação ou aprovação da Vinted.",
    ],
    contact: ["Precisa de ajuda?", "Enviar e-mail ao apoio"],
  },
  el: {
    orionGuide: "Οδηγός για τις επεκτάσεις Orion (στα αγγλικά)",
    heading: "Βοήθεια και υποστήριξη",
    description:
      "Μάθε πώς να χρησιμοποιείς το AutoLister από κινητό ή υπολογιστή, να εγκαταστήσεις την επέκταση και να διαχειριστείς τη συνδρομή σου.",
    chatgpt: [
      "Πώς ανοίγω στο AutoLister ένα προσχέδιο από το ChatGPT;",
      "Στο AutoLister μέσα στο ChatGPT, επίλεξε έως τέσσερις φωτογραφίες του ίδιου είδους και ζήτησε ένα προσχέδιο για το Vinted. Ακολούθησε τον σύνδεσμο και πάτησε «Άνοιγμα στο AutoLister». Συνδέσου αν χρειάζεται. Αν έχεις ενεργή σημείωση πωλητή για αυτόν τον λογαριασμό στον ίδιο browser, προστίθεται στο προσχέδιο. Έλεγξε το προσχέδιο πριν το δημοσιεύσεις.",
      "Ο σύνδεσμος ισχύει για 15 λεπτά. Αν λήξει, ετοίμασε ξανά το προσχέδιο στο ChatGPT. Αν δεν μεταφερθούν αυτόματα οι φωτογραφίες, επίλεξέ τες στη σελίδα μεταφοράς.",
    ],
    install: [
      "Πώς εγκαθιστώ την επέκταση;",
      "Άνοιξε το Chrome Web Store από τον browser όπου θέλεις να χρησιμοποιείς το AutoLister. Ο browser πρέπει να υποστηρίζει επεκτάσεις Chrome. Μετά την εγκατάσταση, άνοιξε το AutoLister και συνδέσου.",
    ],
    orion: [
      "Χρήση της επέκτασης σε iPhone ή iPad με το Orion",
      "Αν θέλεις να δημιουργείς προσχέδια από το κινητό χωρίς εγκατάσταση, άνοιξε την εφαρμογή AutoLister.",
      "Εγκατάστησε το Orion από το App Store και άνοιξε αυτή τη σελίδα στο Orion.",
      "Άνοιξε τις ρυθμίσεις από το μενού με τις τρεις τελείες και ενεργοποίησε τις επεκτάσεις Chrome στην ενότητα επεκτάσεων.",
      "Στο Orion, άνοιξε τη σελίδα του AutoLister και εγκατάστησε την επέκταση.",
      "Ξεκίνα μια αγγελία, συνδέσου στο AutoLister και διάλεξε τις φωτογραφίες του είδους σου. Έλεγξε το προσχέδιο πριν δημοσιεύσεις.",
      "Μπορείς να επιλέξεις φωτογραφίες απευθείας από την ίδια συσκευή. Ο κωδικός QR χρησιμοποιείται για μεταφορά από δεύτερη συσκευή. Η υποστήριξη επεκτάσεων στο Orion είναι σε δοκιμαστική έκδοση.",
    ],
    icon: [
      "Γιατί δεν βλέπω το εικονίδιο του AutoLister;",
      "Ανανέωσε τη σελίδα στο Vinted. Αν το εικονίδιο συνεχίζει να λείπει, άνοιξε τη διαχείριση επεκτάσεων του Chrome και βεβαιώσου ότι το AutoLister είναι ενεργό.",
    ],
    billing: [
      "Πώς αλλάζω πρόγραμμα ή ακυρώνω τη συνδρομή μου;",
      "Στην εφαρμογή, βρες τη διαχείριση προγράμματος στο μενού του προφίλ σου. Στην επέκταση, άνοιξε το AutoLister από τη γραμμή εργαλείων και επίλεξε τη διαχείριση συνδρομής.",
      "Με την ακύρωση σταματούν οι επόμενες χρεώσεις και κρατάς την πρόσβαση μέχρι να λήξει η περίοδος που πλήρωσες. Δεν επιστρέφονται χρήματα για χρόνο που δεν χρησιμοποίησες ή για μέρος του μήνα, εκτός αν ισχύει σχετικό νόμιμο δικαίωμα.",
      "Διαχειρίσου τη συνδρομή ή ακύρωσε την ανανέωση",
      "Δες τις τιμές",
      "Άσκησε το δικαίωμα υπαναχώρησης (στα αγγλικά)",
    ],
    errors: [
      "Τι κάνω αν το AI δώσει λάθος κείμενο ή φωτογραφία;",
      "Σύγκρινε το προσχέδιο και τις εικόνες με το πραγματικό είδος. Διόρθωσε τις ανακρίβειες και αφαίρεσε τυχόν παραπλανητικές εικόνες πριν δημοσιεύσεις. Οι φωτογραφίες με μοντέλο AI είναι ενδεικτικές και δεν αποδεικνύουν την εφαρμογή ή την κατάσταση του είδους.",
      "Αν κάτι πήγε στραβά, επικοινώνησε μαζί μας. Εξετάζουμε τα προβλήματα και τυχόν επιστροφές βάσει των δικαιωμάτων σου και των όρων επιστροφής. Ένα σφάλμα AI δεν αποτελεί από μόνο του λόγο απόρριψης ενός έγκυρου αιτήματος.",
      "Δικαιώματα καταναλωτή και όροι επιστροφής (στα αγγλικά)",
    ],
    independent: [
      "Έχει επίσημη σχέση το AutoLister με το Vinted;",
      "Το AutoLister είναι ανεξάρτητο εργαλείο. Δεν συνδέεται επίσημα με το Vinted και δεν υποστηρίζεται από αυτό.",
    ],
    contact: ["Χρειάζεσαι βοήθεια;", "Στείλε μας email"],
  },
};
