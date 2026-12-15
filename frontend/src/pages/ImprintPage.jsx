import LegalPageLayout, { LegalSection } from '../components/LegalPageLayout';

export default function ImprintPage() {
  return (
    <LegalPageLayout
      title="Impressum"
      intro="Anbieterkennzeichnung für BeeQu Digital und die BeeQu-Website sowie App."
    >
      <LegalSection title="Angaben zum Anbieter">
        <address>
          <strong>BeeQu Digital</strong>
          <br />
          Inhaber: René Schroers
          <br />
          Süchtelner Straße 45
          <br />
          47877 Willich
          <br />
          Deutschland
        </address>
      </LegalSection>

      <LegalSection title="Kontakt">
        <p>
          E-Mail: <a href="mailto:support@beequ.de">support@beequ.de</a>
        </p>
      </LegalSection>

      <LegalSection title="Geschäftsbezeichnung">
        <p>
          „BeeQu Digital“ ist die Geschäftsbezeichnung. Anbieter und Inhaber des Angebots ist
          René Schroers.
        </p>
      </LegalSection>
    </LegalPageLayout>
  );
}
