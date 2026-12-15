import { ArrowLeft } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

const LEGAL_PAGES = [
  { path: '/datenschutz', label: 'Datenschutz' },
  { path: '/agb', label: 'AGB' },
  { path: '/impressum', label: 'Impressum' },
];

export default function LegalPageLayout({ title, intro, children }) {
  const { pathname } = useLocation();

  return (
    <main className="legal-page">
      <div className="legal-page-inner">
        <div className="legal-top-nav">
          <Link to="/" className="legal-back-link">
            <ArrowLeft size={15} aria-hidden="true" />
            BeeQu-Startseite
          </Link>
          <nav className="legal-doc-nav" aria-label="Rechtliche Informationen">
            {LEGAL_PAGES.map((page) => (
              <Link
                key={page.path}
                to={page.path}
                className={pathname === page.path ? 'active' : ''}
                aria-current={pathname === page.path ? 'page' : undefined}
              >
                {page.label}
              </Link>
            ))}
          </nav>
        </div>

        <header className="legal-header">
          <div className="legal-header-top">
            <div>
              <span className="legal-eyebrow">BeeQu Digital · Rechtliches</span>
              <h1>{title}</h1>
            </div>
            <time className="legal-updated" dateTime="2026-12-15">
              Stand: 15. Dezember 2026
            </time>
          </div>
          {intro && <p className="legal-intro">{intro}</p>}
        </header>

        <section className="legal-section">{children}</section>

        <footer className="legal-footer">
          <span>BeeQu Digital</span>
          <a href="mailto:support@beequ.de">support@beequ.de</a>
        </footer>
      </div>
    </main>
  );
}

export function LegalSection({ title, children }) {
  return (
    <article className="legal-card">
      <h2>{title}</h2>
      {children}
    </article>
  );
}
