import LegalPageLayout, { LegalSection } from '../components/LegalPageLayout';

export default function TermsPage() {
  return (
    <LegalPageLayout
      title="Allgemeine Geschäftsbedingungen"
      intro="Diese Bedingungen regeln die Nutzung von BeeQu über die Website und die mobilen Apps."
    >
      <LegalSection title="1. Anbieter und Geltungsbereich">
        <p>
          Vertragspartner ist René Schroers, handelnd unter der Geschäftsbezeichnung BeeQu Digital,
          Süchtelner Straße 45, 47877 Willich, Deutschland. Kontakt:{' '}
          <a href="mailto:support@beequ.de">support@beequ.de</a>.
        </p>
        <p>
          Diese Bedingungen gelten für die Nutzung von BeeQu durch Verbraucher und Unternehmen.
          Zwingende gesetzliche Rechte, insbesondere Verbraucherrechte, bleiben unberührt.
        </p>
      </LegalSection>

      <LegalSection title="2. BeeQu und dein Konto">
        <p>
          BeeQu stellt Funktionen für Aufgaben, Termine, Notizen, Kalenderansichten,
          Zusammenarbeit in Gruppen, gemeinsame Budgets und weitere in der App beschriebene
          Produktivitätsfunktionen bereit. Der verfügbare Umfang richtet sich nach dem jeweils
          gewählten Tarif und der aktuellen Produktbeschreibung.
        </p>
        <p>
          Für die Nutzung ist ein Konto erforderlich. Du musst bei der Registrierung zutreffende
          Angaben machen und deine Zugangsdaten schützen. Profildaten, Aufgaben und Kategorien
          kannst du über die Profileinstellungen exportieren; dort kannst du auch die
          Kontolöschung veranlassen.
        </p>
      </LegalSection>

      <LegalSection title="3. Kostenlose und kostenpflichtige Tarife">
        <p>
          Umfang und Preis eines kostenpflichtigen Tarifs werden dir vor dem Kauf angezeigt.
          Maßgeblich sind der im Bestellvorgang angezeigte Preis, Abrechnungszeitraum und
          Leistungsumfang. Kostenpflichtige Abonnements verlängern sich entsprechend der
          Kaufanzeige automatisch, sofern sie nicht rechtzeitig vor Ende des laufenden
          Abrechnungszeitraums gekündigt werden.
        </p>
        <p>
          Website-Abonnements werden über Stripe abgerechnet. iOS-In-App-Abonnements werden über
          Apple abgerechnet; RevenueCat unterstützt die Zuordnung des Abo-Status in BeeQu. Die
          Zahlungsdaten verarbeitet der jeweilige Anbieter.
        </p>
      </LegalSection>

      <LegalSection title="4. Verwaltung und Kündigung von Abonnements">
        <p>
          Ein Website-Abonnement kannst du über die Aboverwaltung in BeeQu bzw. das Stripe-Kundenportal
          kündigen. Ein über iOS abgeschlossenes Abonnement verwaltest oder kündigst du in den
          Abonnementeinstellungen deines Apple Accounts. Die Kündigung beendet die automatische
          Verlängerung; der bereits bezahlte Zeitraum bleibt grundsätzlich bis zu seinem Ende
          verfügbar, sofern zwingendes Recht nichts anderes bestimmt.
        </p>
        <p>
          Ein über eine Plattform abgeschlossenes Abonnement muss grundsätzlich auch über den
          jeweiligen Anbieter verwaltet werden. Die Kündigung eines Abonnements auf einer Plattform
          beendet kein separates Abonnement auf einer anderen Plattform.
        </p>
      </LegalSection>

      <LegalSection title="5. Inhalte und Zusammenarbeit">
        <p>
          Deine Inhalte bleiben deine Inhalte. Du räumst BeeQu nur die für Speicherung,
          Verarbeitung, Anzeige und Übermittlung im Rahmen der von dir genutzten Funktionen
          erforderlichen Rechte ein. Eine weitergehende Nutzung zu Werbezwecken erfolgt dadurch
          nicht.
        </p>
        <p>
          Wenn du Aufgaben, Nachrichten, Dateien oder andere Inhalte mit einer Gruppe teilst,
          werden diese für die jeweiligen Gruppenmitglieder sichtbar. Du bist dafür verantwortlich,
          dass du die erforderlichen Rechte und Berechtigungen für von dir eingestellte Inhalte
          besitzt.
        </p>
        <p>
          <strong>Gastzugänge:</strong> In den Tarifen Pro und Team kannst du Termine per
          Einladungslink mit Personen ohne BeeQu-Konto teilen. Du entscheidest, welche Inhalte
          und Rechte Gäste erhalten, und teilst über den Link nur Inhalte, die diese Personen sehen
          dürfen. Wer den Link besitzt, kann ihn bis zum Ablauf nutzen. Du kannst ihn jederzeit
          widerrufen. Gäste nutzen BeeQu ohne Konto und ohne Vertrag über einen Tarif. Für
          ihre Beiträge (z. B. Kommentare) gilt Abschnitt 7 entsprechend. Bei Missbrauch können wir
          Gastzugänge sperren.
        </p>
      </LegalSection>

      <LegalSection title="6. KI-Funktionen">
        <p>
          KI-Funktionen erstellen Vorschläge, zum Beispiel zur Strukturierung von Aufgaben. Die
          Ergebnisse können unvollständig oder falsch sein und müssen von dir geprüft werden.
          BeeQu ersetzt keine fachliche Beratung und ist nicht für Notfälle oder zeitkritische
          Warnungen bestimmt.
        </p>
      </LegalSection>

      <LegalSection title="7. Zulässige Nutzung">
        <p>
          Du darfst BeeQu nur rechtmäßig nutzen. Untersagt sind insbesondere rechtswidrige
          Inhalte, Eingriffe in die Sicherheit oder Verfügbarkeit des Dienstes sowie die Nutzung
          fremder Konten oder Daten ohne Berechtigung. Bei einem Verstoß können wir den Zugang
          nach Prüfung und unter Beachtung der Verhältnismäßigkeit einschränken oder sperren.
        </p>
        <p>
          In Gruppen, Chats und öffentlichen Gruppen gilt null Toleranz für anstößige oder
          missbräuchliche Inhalte und Verhaltensweisen. Untersagt sind insbesondere Belästigung,
          Mobbing, Bedrohungen, Hassrede, diskriminierende, gewaltverherrlichende oder sexuelle
          Inhalte sowie Spam.
        </p>
        <p>
          Du kannst Nachrichten und öffentliche Gruppen jederzeit über das Fähnchen-Symbol melden
          und andere Nutzer blockieren; deren Nachrichten werden dir dann nicht mehr angezeigt.
          Blockierungen kannst du im Profil unter „Blockierte Nutzer" aufheben. Wir prüfen
          Meldungen innerhalb von 24 Stunden, entfernen unzulässige Inhalte und schließen
          Nutzer, die solche Inhalte einstellen, von der Nutzung aus.
        </p>
      </LegalSection>

      <LegalSection title="8. Verfügbarkeit und Änderungen">
        <p>
          Wir bemühen uns um einen zuverlässigen Betrieb, können aber keine ununterbrochene
          Verfügbarkeit garantieren. Wartung, Sicherheitsmaßnahmen und Störungen können zu
          Unterbrechungen führen. Gesetzliche Ansprüche wegen Mängeln digitaler Produkte und
          Dienste bleiben bestehen.
        </p>
        <p>
          Wir können BeeQu weiterentwickeln. Änderungen, die einen kostenpflichtigen Tarif
          erheblich beeinträchtigen, nehmen wir nur im gesetzlich zulässigen Rahmen vor und
          informieren betroffene Nutzer, soweit erforderlich.
        </p>
      </LegalSection>

      <LegalSection title="9. Widerrufsrecht für Verbraucher">
        <p>
          Verbrauchern steht bei einem Fernabsatzvertrag grundsätzlich ein gesetzliches
          Widerrufsrecht von 14 Tagen zu. Die Frist und ihre Voraussetzungen richten sich nach
          den gesetzlichen Bestimmungen. Die gesetzlichen Rechte werden durch diese AGB nicht
          ausgeschlossen. Besondere Folgen können gelten, wenn du ausdrücklich verlangst, dass
          ein digitaler Dienst während der Widerrufsfrist beginnt; darüber informieren wir dich
          gesondert, soweit dies gesetzlich erforderlich ist.
        </p>
        <p>
          Zur Ausübung des Widerrufsrechts kannst du uns mit einer eindeutigen Erklärung
          kontaktieren: BeeQu Digital, René Schroers, Süchtelner Straße 45, 47877 Willich,
          Deutschland, <a href="mailto:support@beequ.de">support@beequ.de</a>. Die Verwendung des
          folgenden Formulars ist freiwillig.
        </p>
        <p>
          <strong>Muster-Widerrufsformular</strong>
          <br />
          An BeeQu Digital, René Schroers, Süchtelner Straße 45, 47877 Willich,
          <a href="mailto:support@beequ.de"> support@beequ.de</a>:
          <br />
          Hiermit widerrufe ich den von mir abgeschlossenen Vertrag über die Bereitstellung des
          BeeQu-Dienstes.
          <br />
          Bestellt am: __________
          <br />
          Name: __________
          <br />
          Anschrift: __________
          <br />
          Datum: __________
        </p>
        <p>
          Bei Käufen über den Apple App Store erfolgt die Zahlungs- und Aboverwaltung über Apple.
          Zwingende gesetzliche Verbraucherrechte bleiben davon unberührt.
        </p>
      </LegalSection>

      <LegalSection title="10. Haftung">
        <p>
          Wir haften unbeschränkt bei Vorsatz und grober Fahrlässigkeit, bei Verletzung von Leben,
          Körper oder Gesundheit sowie in Fällen zwingender gesetzlicher Haftung. Bei leicht
          fahrlässiger Verletzung wesentlicher Vertragspflichten ist die Haftung auf den
          vorhersehbaren, vertragstypischen Schaden begrenzt. Im Übrigen gelten die gesetzlichen
          Vorschriften.
        </p>
      </LegalSection>

      <LegalSection title="11. Recht und Schlussbestimmungen">
        <p>
          Es gilt deutsches Recht. Bei Verbrauchern gilt diese Rechtswahl nur, soweit dadurch
          nicht der Schutz zwingender Bestimmungen des Staates ihres gewöhnlichen Aufenthalts
          entzogen wird. Sollten einzelne Bestimmungen unwirksam sein, gelten an ihrer Stelle die
          gesetzlichen Vorschriften.
        </p>
      </LegalSection>
    </LegalPageLayout>
  );
}
