import { ShieldCheck, CalendarDays, UserPlus, Link2, CheckCircle2, Users, ThumbsUp } from 'lucide-react';

// Landing-Vorschau "Gastzugang": zeigt nur, was es so nur beim Gastzugang gibt –
// den Weg vom Link zum Gast (die Termin-Inhalte selbst zeigt der Abschnitt
// "Ein Termin. Alles geklärt."). Drei Stationen = die drei Schritte links.
// Markup/Texte folgen GuestAccessSheet (Organisator) und der Beitreten-Seite.
export default function LandingGuestPreview({ step = 0 }) {
  return (
    <div className="lp-gf" data-step={step}>
      {/* 1 · Organisator erstellt den Link */}
      <div className="lp-gf-stage is-sheet">
        <span className="lp-gf-no">1</span>
        <div className="lp-gf-sheet-head">
          <span className="lp-gf-sheet-ic"><UserPlus size={15} /></span>
          <div><strong>Gast einladen</strong><span>Geburtstagsparty Tom</span></div>
        </div>
        <em className="lp-gf-label">Was dürfen Gäste?</em>
        <div className="lp-gf-seg">
          <span>Nur ansehen</span><span className="is-active">Teilnehmen</span><span>Mitorganisieren</span>
        </div>
        <em className="lp-gf-label">Gültig für</em>
        <div className="lp-gf-chips">
          <span>24 Std.</span><span>3 Tage</span><span className="is-active">7 Tage</span><span>30 Tage</span>
        </div>
        <div className="lp-gf-btn"><Link2 size={14} /> Link erstellen</div>
      </div>

      {/* 2 · Link landet im Messenger – mit Vorschau */}
      <div className="lp-gf-stage is-chat">
        <span className="lp-gf-no">2</span>
        <div className="lp-guest-bubble">
          <div className="lp-guest-preview">
            <img className="lp-guest-preview-logo" src="/icons/icon-192.png" alt="" width="48" height="48" loading="lazy" />
            <div>
              <strong>Einladung: Geburtstagsparty Tom</strong>
              <span>Lisa lädt dich ein · Do., 25. Feb., 19:30 Uhr. Tritt als Gast bei – ohne Account und ohne App.</span>
              <em>beequ.de</em>
            </div>
          </div>
          <p>Kommst du auch? 🎉</p>
          <time>18:02</time>
        </div>
      </div>

      {/* 3 · Gast tritt bei – nur mit Namen */}
      <div className="lp-gf-stage is-join">
        <span className="lp-gf-no">3</span>
        <span className="lp-gx-tag"><ShieldCheck size={13} /> Gastzugang</span>
        <p className="lp-gf-eyebrow">Lisa lädt dich ein</p>
        <strong className="lp-gf-title">Geburtstagsparty Tom</strong>
        <p className="lp-gf-meta"><CalendarDays size={14} /> Do., 25. Februar 2027 · 19:30 Uhr</p>
        <em className="lp-gf-label">Wie heißt du?</em>
        <div className="lp-gf-input">Paul<i /></div>
        <div className="lp-gf-btn">Termin ansehen</div>
        <p className="lp-gf-fine">Kein Account, keine App, keine E-Mail nötig. Dein Name wird nach Ablauf automatisch gelöscht.</p>

        <div className="lp-gf-toast">
          <CheckCircle2 size={15} />
          <div><strong>Paul ist dabei</strong><span><ThumbsUp size={10} /> zugesagt · <Users size={10} /> als „Gast“ sichtbar</span></div>
        </div>
      </div>
    </div>
  );
}
