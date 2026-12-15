import { ExternalLink, Info } from 'lucide-react';
import { Link } from 'react-router-dom';

const APPLE_STANDARD_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

export default function AppleSubscriptionNotice() {
  return (
    <aside className="apple-subscription-notice" role="note" aria-label="Informationen zum Apple-Abo">
      <span className="apple-subscription-notice-icon" aria-hidden="true">
        <Info size={17} />
      </span>
      <div className="apple-subscription-notice-content">
        <strong className="apple-subscription-notice-title">Zahlung &amp; Abo-Verwaltung über Apple</strong>
        <p>
          Die Zahlung wird bei Kaufbestätigung deinem Apple Account belastet. Dein Abo verlängert sich
          automatisch, sofern du es nicht mindestens 24 Stunden vor Ende des Abrechnungszeitraums kündigst.
          Die Verlängerung wird innerhalb von 24 Stunden vor Ablauf berechnet. Verwalte oder kündige dein
          Abo in den Apple-Aboeinstellungen.
        </p>
        <nav className="apple-subscription-notice-links" aria-label="Rechtliche Informationen">
          <Link to="/datenschutz">Datenschutz</Link>
          <Link to="/agb">AGB</Link>
          <Link to="/impressum">Impressum</Link>
          <a href={APPLE_STANDARD_EULA_URL} target="_blank" rel="noopener noreferrer">
            Apple Standard-EULA
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        </nav>
      </div>
    </aside>
  );
}
