import LegalPageLayout, { LegalSection } from '../components/LegalPageLayout';

export default function PrivacyPage() {
  return (
    <LegalPageLayout
      title="Datenschutzerklärung"
      intro="Hier erfährst du, welche personenbezogenen Daten BeeQu bei der Nutzung von Website und App verarbeitet, wofür wir sie benötigen und welche Rechte du hast."
    >
      <LegalSection title="1. Verantwortlicher">
        <p>
          Verantwortlicher im Sinne der Datenschutz-Grundverordnung (DSGVO) ist René Schroers,
          handelnd unter der Geschäftsbezeichnung BeeQu Digital.
        </p>
        <address>
          Süchtelner Straße 45<br />
          47877 Willich<br />
          Deutschland
        </address>
        <p>
          Kontakt: <a href="mailto:support@beequ.de">support@beequ.de</a>
        </p>
      </LegalSection>

      <LegalSection title="2. Welche Daten wir verarbeiten">
        <p>
          Wenn du ein Konto erstellst oder BeeQu nutzt, verarbeiten wir je nach verwendeter Funktion:
        </p>
        <ul>
          <li>Kontodaten wie Name, E-Mail-Adresse und ein sicher gespeicherter Passwort-Hash;</li>
          <li>
            von dir eingegebene Inhalte wie Aufgaben, Termine, Notizen, Whiteboard-Inhalte,
            Gruppen- und Chatbeiträge, Budgets, Erinnerungen und Anhänge;
          </li>
          <li>
            Profil- und Einstellungsdaten, Gruppenmitgliedschaften, Freigaben sowie von dir
            ausgewählte Benachrichtigungseinstellungen;
          </li>
          <li>
            technische Daten, die für Anmeldung, Betrieb und Sicherheit erforderlich sind,
            beispielsweise IP-Adresse, Geräte-/Browserinformationen, Protokoll- und Push-Daten;
          </li>
          <li>
            Abonnementinformationen wie Tarif, Laufzeit, Zahlungsanbieter und Transaktions- bzw.
            Anbieterkennungen. Vollständige Kartendaten speichern wir nicht.
          </li>
        </ul>
        <p>
          In Gruppen geteilte Inhalte sind für die von dir eingeladenen bzw. berechtigten
          Gruppenmitglieder sichtbar. Bitte teile nur Daten, die du dort teilen darfst.
        </p>
      </LegalSection>

      <LegalSection title="3. Zwecke und Rechtsgrundlagen">
        <ul>
          <li>
            Konto, Aufgaben, Kalender, Zusammenarbeit und Abonnements: Vertragserfüllung,
            Art. 6 Abs. 1 lit. b DSGVO;
          </li>
          <li>
            Betrieb, Fehlerbehebung, Missbrauchsschutz und IT-Sicherheit: berechtigte Interessen,
            Art. 6 Abs. 1 lit. f DSGVO;
          </li>
          <li>
            Aufbewahrung von Rechnungs- und Geschäftsdaten: gesetzliche Verpflichtungen,
            Art. 6 Abs. 1 lit. c DSGVO;
          </li>
          <li>
            Optionale Funktionen wie Push-Mitteilungen oder die Verbindung mit Microsoft Teams
            werden nur genutzt, wenn du sie aktivierst. Soweit dafür eine Einwilligung erforderlich
            ist, verarbeiten wir die Daten auf Grundlage von Art. 6 Abs. 1 lit. a DSGVO; du kannst
            sie jederzeit widerrufen.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="4. KI-Funktionen und Ortssuche">
        <p>
          Wenn du eine KI-Funktion verwendest, werden die dafür eingegebene Anfrage und der
          notwendige Kontext – etwa Aufgaben-, Kategorien- oder Gruppennamen – an Mistral AI
          übermittelt, um einen Vorschlag zu erstellen. KI-Ergebnisse können unvollständig oder
          fehlerhaft sein. Bitte gib keine besonderen Kategorien personenbezogener Daten ein,
          sofern dies für deine Nutzung nicht erforderlich ist.
        </p>
        <p>
          Bei der Ortssuche wird deine Suchanfrage zur Ermittlung von Ortsvorschlägen an Mapbox
          und gegebenenfalls OpenStreetMap Nominatim übermittelt. Eine Standortabfrage des Geräts
          erfolgt dadurch nicht automatisch.
        </p>
      </LegalSection>

      <LegalSection title="5. Dienstleister und Empfänger">
        <p>
          Für Betrieb und optionale Funktionen werden – abhängig von der genutzten Funktion und
          der Produktionskonfiguration – folgende Anbieter eingesetzt:
        </p>
        <ul>
          <li>Vercel für Website-Hosting und serverseitige API-Funktionen;</li>
          <li>Supabase für PostgreSQL-Datenbank, Echtzeitfunktionen und Profilbild-Speicherung;</li>
          <li>IONOS für den Versand von Konto- und Servicemails;</li>
          <li>Mistral AI für von dir angeforderte KI-Verarbeitung;</li>
          <li>Mapbox und OpenStreetMap Nominatim für die Ortssuche;</li>
          <li>Microsoft für die optionale Microsoft-Teams-Integration;</li>
          <li>Stripe für Website-Abonnements;</li>
          <li>Apple und RevenueCat für iOS-In-App-Käufe und die Zuordnung des Abo-Status;</li>
          <li>Web-Push-Dienste für aktivierte Browser-Mitteilungen;</li>
          <li>
            Apple Push Notification Service (APNs) für iOS sowie – sofern für Android konfiguriert –
            Firebase Cloud Messaging (FCM); dabei werden Push-Token, Plattform und Geräteinformationen
            verarbeitet;
          </li>
          <li>Upstash Redis, sofern der serverseitige Zwischenspeicher aktiviert ist.</li>
        </ul>
        <p>
          Bei Zahlungen verarbeitet der jeweilige Zahlungsanbieter die Zahlungsdaten. BeeQu erhält
          die für Tarif und Vertragsverwaltung erforderlichen Kennungen und Statusinformationen.
          Gruppeninhalte werden außerdem den von dir ausgewählten Gruppenmitgliedern angezeigt.
        </p>
      </LegalSection>

      <LegalSection title="6. Speicherung und Drittlandübermittlungen">
        <p>
          Konto- und Nutzungsdaten speichern wir, solange dein Konto besteht und die Daten für
          BeeQu-Funktionen benötigt werden. Nach einer Kontolöschung werden sie gelöscht, soweit
          keine gesetzlichen Aufbewahrungspflichten oder überwiegenden Gründe für eine begrenzte
          weitere Speicherung entgegenstehen. Rechnungs- und Geschäftsdaten können deshalb
          entsprechend den gesetzlichen Fristen aufbewahrt werden. Technische Protokolle und
          Sicherungskopien unterliegen den Aufbewahrungsregeln der jeweiligen Anbieter.
        </p>
        <p>
          Für Gastzugänge gelten die kürzeren Löschfristen aus Abschnitt 7.
        </p>
        <p>
          Je nach Anbieter und gewählter Rechenzentrumsregion kann eine Verarbeitung außerhalb
          des Europäischen Wirtschaftsraums nicht ausgeschlossen werden. Soweit eine
          Drittlandübermittlung stattfindet, muss sie die Voraussetzungen der Art. 44 ff. DSGVO
          erfüllen, etwa durch einen Angemessenheitsbeschluss oder geeignete Garantien wie
          EU-Standardvertragsklauseln.
        </p>
      </LegalSection>

      <LegalSection title="7. Gastzugänge (Teilnahme ohne Konto)" id="gastzugang">
        <p>
          Organisatoren können Termine per Einladungslink mit Personen teilen, die kein
          BeeQu-Konto haben („Gäste“). Für Gäste gilt Folgendes:
        </p>
        <ul>
          <li>
            <strong>Welche Daten:</strong> nur der Name, den du beim Beitritt eingibst (ein
            Vorname oder Spitzname genügt), eine zufällige Avatar-Farbe, die vom Organisator
            vergebenen Rechte und ein zufälliges Sitzungstoken, das wir nur als Hash speichern.
            Dazu kommen die Inhalte, die du selbst erstellst: Zu- oder Absagen, Kommentare,
            übernommene Aufgaben und gegebenenfalls von dir erzeugte Einladungslinks.
            E-Mail-Adresse, Telefonnummer oder ein Passwort benötigen wir nicht.
          </li>
          <li>
            <strong>Zweck und Rechtsgrundlage:</strong> die von dir gewünschte Teilnahme am Termin
            (Art. 6 Abs. 1 lit. b DSGVO) sowie Betrieb, Missbrauchsschutz und Sicherheit,
            etwa die Begrenzung von Zugriffen pro IP-Adresse (Art. 6 Abs. 1 lit. f DSGVO).
          </li>
          <li>
            <strong>Wer die Daten sieht:</strong> nur die Teilnehmenden dieses einen Termins,
            also der Organisator, berechtigte Gruppenmitglieder und andere Gäste. In der
            Teilnehmerliste bist du als „Gast“ gekennzeichnet. Welche Termininhalte (z. B.
            Notizen oder Dateien) du sehen darfst, legt der Organisator fest.
          </li>
          <li>
            <strong>Speicher in deinem Browser:</strong> Damit du beim nächsten Öffnen des Links
            nicht erneut beitreten musst, legen wir das Sitzungstoken im lokalen Speicher deines
            Browsers ab. Tracking-, Werbe- oder Analyse-Cookies setzen wir nicht.
          </li>
          <li>
            <strong>Link-Vorschau:</strong> Wird ein Einladungslink in einem Messenger geteilt,
            ruft dieser Titel und Datum des Termins ab, um eine Vorschau anzuzeigen. Daten von
            Gästen sind darin nicht enthalten.
          </li>
          <li>
            <strong>Löschung:</strong> Alle Gastdaten werden automatisch gelöscht, sobald der
            Gastzugang abläuft (höchstens 90 Tage), der Organisator ihn widerruft oder du ihn
            über „Gastzugang beenden &amp; meine Daten löschen“ selbst beendest. Übernommene
            Aufgaben werden dabei wieder freigegeben. IP-Adressen werden für die
            Zugriffsbegrenzung nur gehasht und höchstens einen Tag gespeichert.
          </li>
        </ul>
        <p>
          Die Rechte aus Abschnitt 9 stehen dir auch als Gast zu. Schreib uns dazu an{' '}
          <a href="mailto:support@beequ.de">support@beequ.de</a> und nenne den Termin und deinen
          Gastnamen.
        </p>
      </LegalSection>

      <LegalSection title="8. Lokaler Speicher und Benachrichtigungen">
        <p>
          Website und App verwenden den lokalen Gerätespeicher für die Anmeldung, funktionale
          Zwischenspeicher und Einstellungen. Push-Mitteilungen benötigen eine Berechtigung in
          deinem Browser oder Betriebssystem; du kannst sie dort jederzeit wieder deaktivieren.
          Der aktuelle Web-/App-Code enthält keine Werbe- oder Analyse-Pixel.
        </p>
      </LegalSection>

      <LegalSection title="9. Datenexport, Löschung und deine Rechte">
        <p>
          In den Profileinstellungen kannst du Profildaten, Aufgaben und Kategorien exportieren
          sowie die Löschung deines Kontos veranlassen. Für Auskunft oder einen Export weiterer
          personenbezogener Daten kannst du uns kontaktieren. Bei einer Kontolöschung bleiben nur
          Daten erhalten, die wir aufgrund gesetzlicher Pflichten oder zur Geltendmachung bzw.
          Abwehr von Ansprüchen weiterhin benötigen.
        </p>
        <p>
          Nach Maßgabe der DSGVO hast du insbesondere Rechte auf Auskunft, Berichtigung, Löschung,
          Einschränkung der Verarbeitung, Datenübertragbarkeit und Widerspruch. Eine erteilte
          Einwilligung kannst du jederzeit mit Wirkung für die Zukunft widerrufen. Außerdem kannst
          du dich bei einer Datenschutzaufsichtsbehörde beschweren.
        </p>
        <p>
          Für Datenschutzanfragen erreichst du uns unter{' '}
          <a href="mailto:support@beequ.de">support@beequ.de</a>.
        </p>
      </LegalSection>

      <LegalSection title="10. Änderungen dieser Erklärung">
        <p>
          Wir aktualisieren diese Erklärung, wenn sich BeeQu, die eingesetzten Dienste oder die
          rechtlichen Anforderungen ändern. Es gilt die jeweils auf dieser Seite veröffentlichte
          Fassung.
        </p>
      </LegalSection>
    </LegalPageLayout>
  );
}
