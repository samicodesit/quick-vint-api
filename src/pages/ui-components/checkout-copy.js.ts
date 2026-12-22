import { uiCatalogs } from "../../app/mobile-web/ui";
import { UI_LOCALES } from "../../app/mobile-web/uiCopy";
import billing from "../../data/billingCopy.json";

// The standalone receipt needs a small subset of the web and seller copy.
// Keep the full app bundle off this page so extension return stays fast.
export const prerender = true;

const rows = {
  home: "Home|Accueil|Domů|Forside|Home|Startseite|Αρχική|Početna|Etusivu|Kezdőlap|Home|Pradžia|Strona główna|Início|Acasă|Inicio|Domov|Hem",
  rights:
    "All rights reserved|Tous droits réservés|Všechna práva vyhrazena|Alle rettigheder forbeholdes|Alle rechten voorbehouden|Alle Rechte vorbehalten|Με επιφύλαξη παντός δικαιώματος|Sva prava pridržana|Kaikki oikeudet pidätetään|Minden jog fenntartva|Tutti i diritti riservati|Visos teisės saugomos|Wszelkie prawa zastrzeżone|Todos os direitos reservados|Toate drepturile rezervate|Todos los derechos reservados|Všetky práva vyhradené|Alla rättigheter förbehållna",
  received:
    "Payment received|Paiement reçu|Platba přijata|Betaling modtaget|Betaling ontvangen|Zahlung erhalten|Η πληρωμή ελήφθη|Plaćanje je primljeno|Maksu vastaanotettu|Fizetés beérkezett|Pagamento ricevuto|Mokėjimas gautas|Płatność przyjęta|Pagamento recebido|Plată primită|Pago recibido|Platba prijatá|Betalning mottagen",
  updating:
    "Updating your account…|Mise à jour de votre compte…|Aktualizujeme váš účet…|Opdaterer din konto…|Je account wordt bijgewerkt…|Dein Konto wird aktualisiert…|Ενημέρωση του λογαριασμού σας…|Ažuriranje računa…|Päivitetään tiliäsi…|Fiók frissítése…|Aggiornamento dell’account…|Atnaujiname paskyrą…|Aktualizujemy Twoje konto…|A atualizar a tua conta…|Se actualizează contul…|Actualizando tu cuenta…|Aktualizujeme váš účet…|Uppdaterar ditt konto…",
  returning:
    "Returning to your Vinted listing…|Retour à votre annonce Vinted…|Vracíme se k vašemu inzerátu na Vinted…|Vender tilbage til din annonce på Vinted…|Terug naar je advertentie op Vinted…|Zurück zu deinem Vinted-Angebot…|Επιστροφή στην αγγελία σας στο Vinted…|Povratak na oglas na Vintedu…|Palataan Vinted-ilmoitukseesi…|Visszatérés a Vinted-hirdetésedhez…|Ritorno al tuo annuncio su Vinted…|Grįžtame į jūsų skelbimą „Vinted“…|Wracamy do Twojej oferty na Vinted…|A voltar ao teu anúncio na Vinted…|Revenire la anunțul tău de pe Vinted…|Volviendo a tu anuncio de Vinted…|Vraciame sa k vášmu inzerátu na Vinted…|Återgår till din annons på Vinted…",
  returnButton:
    "Return to Vinted|Retourner sur Vinted|Zpět na Vinted|Tilbage til Vinted|Terug naar Vinted|Zurück zu Vinted|Επιστροφή στο Vinted|Povratak na Vinted|Takaisin Vintediin|Vissza a Vintedre|Torna su Vinted|Grįžti į „Vinted“|Wróć do Vinted|Voltar à Vinted|Înapoi la Vinted|Volver a Vinted|Späť na Vinted|Tillbaka till Vinted",
  recovery:
    "Open Vinted in the browser you used to pay. On another device, sign in with your checkout email.|Ouvrez Vinted dans le navigateur utilisé pour le paiement. Sur un autre appareil, connectez-vous avec l’adresse e-mail utilisée pour payer.|Otevřete Vinted v prohlížeči, ve kterém jste zaplatili. Na jiném zařízení se přihlaste e-mailem zadaným při platbě.|Åbn Vinted i den browser, du betalte i. På en anden enhed skal du logge ind med den mailadresse, du brugte til betalingen.|Open Vinted in de browser waarmee je hebt betaald. Log op een ander apparaat in met het e-mailadres dat je bij de betaling hebt gebruikt.|Öffne Vinted in dem Browser, in dem du bezahlt hast. Melde dich auf einem anderen Gerät mit der E-Mail-Adresse an, die du beim Bezahlen angegeben hast.|Ανοίξτε το Vinted στο πρόγραμμα περιήγησης που χρησιμοποιήσατε για την πληρωμή. Σε άλλη συσκευή, συνδεθείτε με το email της πληρωμής.|Otvorite Vinted u pregledniku u kojem ste platili. Na drugom se uređaju prijavite e-adresom koju ste unijeli pri plaćanju.|Avaa Vinted selaimessa, jolla maksoit. Kirjaudu toisella laitteella maksun yhteydessä antamallasi sähköpostiosoitteella.|Nyisd meg a Vintedet abban a böngészőben, amelyben fizettél. Másik eszközön a fizetéskor megadott e-mail-címmel jelentkezz be.|Apri Vinted nel browser che hai usato per pagare. Su un altro dispositivo, accedi con l’email usata per il pagamento.|Atidarykite „Vinted“ naršyklėje, kurioje sumokėjote. Kitame įrenginyje prisijunkite naudodami mokant nurodytą el. pašto adresą.|Otwórz Vinted w przeglądarce użytej do płatności. Na innym urządzeniu zaloguj się adresem e-mail podanym przy płatności.|Abre a Vinted no navegador em que pagaste. Noutro dispositivo, inicia sessão com o e-mail usado no pagamento.|Deschide Vinted în browserul în care ai plătit. Pe alt dispozitiv, conectează-te cu adresa de e-mail folosită la plată.|Abre Vinted en el navegador que usaste para pagar. En otro dispositivo, inicia sesión con el correo que usaste para el pago.|Otvorte Vinted v prehliadači, v ktorom ste zaplatili. Na inom zariadení sa prihláste e-mailom zadaným pri platbe.|Öppna Vinted i webbläsaren där du betalade. På en annan enhet loggar du in med e-postadressen du angav vid betalningen.",
  active:
    "Subscription active|Abonnement actif|Předplatné je aktivní|Abonnement aktivt|Abonnement actief|Abo aktiv|Ενεργή συνδρομή|Pretplata je aktivna|Tilaus on voimassa|Aktív előfizetés|Abbonamento attivo|Prenumerata aktyvi|Subskrypcja jest aktywna|Subscrição ativa|Abonament activ|Suscripción activa|Predplatné je aktívne|Prenumerationen är aktiv",
  added:
    "Credits added|Crédits ajoutés|Kredity přidány|Kreditter tilføjet|Credits toegevoegd|Credits hinzugefügt|Προστέθηκαν μονάδες|Krediti su dodani|Krediitit lisätty|Kreditek hozzáadva|Crediti aggiunti|Kreditai pridėti|Dodano kredyty|Créditos adicionados|Credite adăugate|Créditos añadidos|Kredity pridané|Krediter tillagda",
  costs:
    "Credit costs|Coût en crédits|Cena v kreditech|Pris i kreditter|Kosten in credits|Kosten in Credits|Κόστος σε μονάδες|Cijena u kreditima|Hinta krediitteinä|Költség kreditben|Costo in crediti|Kaina kreditais|Koszt w kredytach|Custo em créditos|Cost în credite|Coste en créditos|Cena v kreditoch|Kostnad i krediter",
  unconfirmed:
    "Payment not confirmed|Paiement non confirmé|Platba nebyla potvrzena|Betaling ikke bekræftet|Betaling niet bevestigd|Zahlung nicht bestätigt|Η πληρωμή δεν επιβεβαιώθηκε|Plaćanje nije potvrđeno|Maksua ei vahvistettu|A fizetés nincs megerősítve|Pagamento non confermato|Mokėjimas nepatvirtintas|Nie potwierdzono płatności|Pagamento não confirmado|Plată neconfirmată|Pago sin confirmar|Platba nebola potvrdená|Betalningen är inte bekräftad",
  support:
    "If you were charged, contact support so we can check your payment.|Si le montant a été débité, contactez l’assistance pour vérifier votre paiement.|Pokud vám byla částka stržena, kontaktujte podporu a platbu prověříme.|Kontakt support, hvis beløbet er trukket, så vi kan tjekke betalingen.|Is het bedrag afgeschreven? Neem contact op met support zodat we de betaling kunnen controleren.|Wenn der Betrag abgebucht wurde, kontaktiere den Support, damit wir die Zahlung prüfen können.|Αν χρεωθήκατε, επικοινωνήστε με την υποστήριξη για να ελέγξουμε την πληρωμή.|Ako vam je iznos naplaćen, obratite se podršci kako bismo provjerili uplatu.|Jos summa veloitettiin, ota yhteyttä tukeen, niin tarkistamme maksun.|Ha levonták az összeget, fordulj az ügyfélszolgálathoz, hogy ellenőrizhessük a fizetést.|Se ti è stato addebitato l’importo, contatta l’assistenza per verificare il pagamento.|Jei pinigai buvo nuskaičiuoti, susisiekite su pagalbos komanda, kad patikrintume mokėjimą.|Jeśli pobrano pieniądze, skontaktuj się z pomocą techniczną, abyśmy mogli sprawdzić płatność.|Se o valor foi cobrado, contacta o suporte para verificarmos o pagamento.|Dacă suma a fost debitată, contactează echipa de asistență pentru a verifica plata.|Si se te ha cobrado, contacta con soporte para que podamos comprobar el pago.|Ak vám sumu strhli, kontaktujte podporu a platbu preveríme.|Om beloppet har dragits kontaktar du supporten så att vi kan kontrollera betalningen.",
};
const columns = Object.entries(rows).map(([name, row]) => {
  const values = row.split("|");
  if (values.length !== UI_LOCALES.length || values.some((v) => !v.trim()))
    throw Error("Incomplete receipt translation: " + name);
  return [name, values] as const;
});

export const GET = () => {
  const catalogs = Object.fromEntries(
    UI_LOCALES.map((code, index) => {
      const ui = uiCatalogs[code];
      const {
        creditCount,
        perMonth,
        perYear,
        frontRule,
        backRule,
        creditValidity,
      } = billing[code];
      return [
        code,
        {
          ...Object.fromEntries(
            columns.map(([key, values]) => [key, values[index]]),
          ),
          limits: billing[code].limits,
          creditCount,
          perMonth,
          perYear,
          frontRule,
          backRule,
          creditValidity,
          plans: ui["View plans"],
          contact: ui["Contact support"],
          privacy: ui.Privacy,
          terms: ui.Terms,
        },
      ];
    }),
  );
  return new Response(
    `window.AutoListerCheckoutCopy=${JSON.stringify(catalogs)};`,
    {
      headers: { "Content-Type": "application/javascript; charset=utf-8" },
    },
  );
};
