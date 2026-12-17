import { useEffect, useId, useState } from 'react';
import '../styles/peek-buddies.css';

/**
 * Kleine Bienen-Kerlchen, die sich von hinten an einer Kante hochziehen
 * und drueber gucken.
 *  - Passwortfeld aktiv: Augen zuhalten
 *  - celebrate=true (Login/Registrierung geschafft): huepfen, Haende hoch,
 *    Freude-Augen, offener Mund, Konfetti
 * Muss in einem position:relative-Container stehen.
 */
// Glanz-Look wie im BeeQu-Header-Video: weiche 3D-Schattierung, Glanzlichter,
// glänzende Fühlerkugeln und Hände. light = Glanzton, head = Grundfarbe,
// dark = Schattenton.
const BUDDIES = [
  { id: 'blue',   left: '13%', w: 62, light: '#8fd0ff', head: '#2f8cff', dark: '#1257c4', delay: 0.15, duck: 11, blink: 4.2, look: 6.5 },
  { id: 'bee',    left: '44%', w: 76, light: '#ffe58f', head: '#ffbf2e', dark: '#d98a06', delay: 0.35, duck: 13, blink: 5.1, look: 7.5, mouth: 'grin' },
  { id: 'violet', left: '74%', w: 56, light: '#c4bcff', head: '#7f70ff', dark: '#4a3bd1', delay: 0.55, duck: 9.5, blink: 3.7, look: 5.5, mouth: 'smile' },
];

const CONFETTI_COLORS = ['#ff5f7e', '#ffc23a', '#34c759', '#2f8cff', '#7b6cff', '#ff9f0a'];
// feste "Zufallswerte", damit jeder Buddy ein eigenes Konfetti-Muster hat
const CONFETTI = Array.from({ length: 7 }, (_, i) => ({
  dx: Math.round(Math.cos((i / 7) * Math.PI * 1.1 + Math.PI * 1.45) * (34 + (i % 3) * 10)),
  dy: Math.round(-34 - ((i * 13) % 26)),
  r: (i % 2 ? 1 : -1) * (90 + i * 40),
  c: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
  d: (i % 4) * 40,
}));

function Hand({ side, b, p }) {
  const g = `${p}-hand-${side}`;
  return (
    <svg className={`peek-hand peek-hand-${side}`} viewBox="0 0 30 18" aria-hidden="true">
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={b.light} />
          <stop offset="0.45" stopColor={b.head} />
          <stop offset="1" stopColor={b.dark} />
        </linearGradient>
      </defs>
      <rect x="2" y="7" width="26" height="11" rx="5.5" fill={`url(#${g})`} />
      <circle cx="7.5" cy="7.5" r="5.2" fill={`url(#${g})`} />
      <circle cx="15" cy="6.4" r="5.4" fill={`url(#${g})`} />
      <circle cx="22.5" cy="7.5" r="5.2" fill={`url(#${g})`} />
      <path d="M11.2 5 v4.6 M18.8 5 v4.6" stroke={b.dark} strokeWidth="0.9" strokeLinecap="round" opacity="0.3" />
      <path d="M5 6.2 Q15 1.6 25 6.2" stroke="#fff" strokeOpacity="0.45" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    </svg>
  );
}

function Head({ b, p }) {
  const body = `${p}-body`, shade = `${p}-shade`, ball = `${p}-ball`, spec = `${p}-spec`, cheek = `${p}-cheek`, eye = `${p}-eye`;
  const headPath = 'M8 90 C8 44, 27 20, 50 20 C73 20, 92 44, 92 90 Z';
  return (
    <svg className="peek-head" viewBox="0 0 100 90" aria-hidden="true">
      <defs>
        <radialGradient id={body} gradientUnits="userSpaceOnUse" cx="36" cy="36" r="64">
          <stop offset="0" stopColor={b.light} />
          <stop offset="0.42" stopColor={b.head} />
          <stop offset="1" stopColor={b.dark} />
        </radialGradient>
        <linearGradient id={shade} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.55" stopColor="#0a0f2e" stopOpacity="0" />
          <stop offset="1" stopColor="#0a0f2e" stopOpacity="0.32" />
        </linearGradient>
        <radialGradient id={ball} cx="0.35" cy="0.3" r="0.75">
          <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
          <stop offset="0.3" stopColor={b.light} />
          <stop offset="1" stopColor={b.dark} />
        </radialGradient>
        <radialGradient id={spec} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#fff" stopOpacity="0.75" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={cheek} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ff6f93" stopOpacity="0.75" />
          <stop offset="1" stopColor="#ff6f93" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={eye} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.5" stopColor="#ffffff" />
          <stop offset="1" stopColor="#d9e1f2" />
        </linearGradient>
      </defs>

      {/* Fühler mit Glanzkugel */}
      <path d="M40 26 C37 17, 32 11, 28 7" stroke={b.dark} strokeWidth="2.6" fill="none" strokeLinecap="round" />
      <path d="M60 26 C63 17, 68 11, 72 7" stroke={b.dark} strokeWidth="2.6" fill="none" strokeLinecap="round" />
      <circle cx="28" cy="6.5" r="5" fill={`url(#${ball})`} />
      <circle cx="72" cy="6.5" r="5" fill={`url(#${ball})`} />

      {/* Kopf (unten flach = Kante): Volumen + Bodenschatten */}
      <path d={headPath} fill={`url(#${body})`} />
      <path d={headPath} fill={`url(#${shade})`} />

      {/* Glanzlichter */}
      <ellipse cx="33" cy="34" rx="15" ry="8" fill={`url(#${spec})`} transform="rotate(-26 33 34)" />
      <ellipse cx="27.5" cy="31" rx="3.2" ry="2" fill="#fff" opacity="0.8" transform="rotate(-26 27.5 31)" />

      {/* Bäckchen */}
      <ellipse className="peek-cheek" cx="24" cy="68" rx="8" ry="5" fill={`url(#${cheek})`} />
      <ellipse className="peek-cheek" cx="76" cy="68" rx="8" ry="5" fill={`url(#${cheek})`} />

      {/* Normale Augen */}
      <g className="peek-eyes" style={{ animationDuration: `${b.blink}s` }}>
        <ellipse cx="37" cy="55" rx="9.6" ry="10.6" fill={`url(#${eye})`} />
        <ellipse cx="63" cy="55" rx="9.6" ry="10.6" fill={`url(#${eye})`} />
        <g className="peek-pupils" style={{ animationDuration: `${b.look}s` }}>
          <circle cx="38" cy="56.5" r="5.4" fill="#141833" />
          <circle cx="64" cy="56.5" r="5.4" fill="#141833" />
          <circle cx="40" cy="54.2" r="1.9" fill="#fff" />
          <circle cx="66" cy="54.2" r="1.9" fill="#fff" />
          <circle cx="36.4" cy="58.6" r="0.9" fill="#fff" opacity="0.8" />
          <circle cx="62.4" cy="58.6" r="0.9" fill="#fff" opacity="0.8" />
        </g>
      </g>

      {/* Mund (bei Jubel durch den Freude-Mund ersetzt) */}
      {b.mouth === 'grin' && (
        <g className="peek-mouth">
          <path d="M42 69 Q50 79 58 69 Z" fill="#5a1f2e" />
          <path d="M45.5 73.5 Q50 77 54.5 73.5 Q50 75.2 45.5 73.5 Z" fill="#ff7a92" />
        </g>
      )}
      {b.mouth === 'smile' && (
        <path className="peek-mouth" d="M45 70 Q50 74 55 70" stroke="#2a1d5c" strokeWidth="2.2" fill="none" strokeLinecap="round" />
      )}

      {/* Freude: ^ ^ Augen + offener Mund */}
      <g className="peek-happy">
        <path d="M29 58 Q37 47 45 58" stroke="#141833" strokeWidth="3.6" fill="none" strokeLinecap="round" />
        <path d="M55 58 Q63 47 71 58" stroke="#141833" strokeWidth="3.6" fill="none" strokeLinecap="round" />
        <path d="M41 67 Q50 80 59 67 Z" fill="#5a1f2e" />
        <path d="M45 72 Q50 77 55 72 Q50 74 45 72 Z" fill="#ff7a92" />
      </g>
    </svg>
  );
}

// only: optional nur bestimmte Buddies zeigen, z. B. ['bee'] (Gastseite).
export default function PeekingBuddies({ positions, scale = 1, className = '', celebrate = false, only = null }) {
  const [shy, setShy] = useState(false);
  // eindeutige Präfixe für SVG-Verläufe (mehrere Instanzen pro Seite)
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    const isPw = (el) => el && el.tagName === 'INPUT' && (el.type === 'password' || el.dataset?.peekShy === 'true');
    const onIn = (e) => { if (isPw(e.target)) setShy(true); };
    const onOut = (e) => { if (isPw(e.target)) setShy(false); };
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, []);

  const cls = [
    'peek-buddies',
    shy && !celebrate ? 'is-shy' : '',
    celebrate ? 'is-celebrating' : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <div className={cls} style={scale !== 1 ? { '--peek-scale': scale } : undefined} aria-hidden="true">
      {BUDDIES.filter((b) => !only || only.includes(b.id)).map((b, i) => (
        <div
          key={b.id}
          className={`peek-buddy peek-buddy-${b.id}`}
          style={{
            left: positions?.[i] ?? b.left,
            '--w': `calc(${b.w}px * var(--peek-scale, 1))`,
            '--d': `${b.delay}s`,
            '--duck': `${b.duck}s`,
            '--i': i,
          }}
        >
          <div className="peek-head-clip">
            <div className="peek-bob">
              <div className="peek-shy-shift">
                <Head b={b} p={`pb${uid}-${b.id}`} />
              </div>
            </div>
          </div>
          <Hand side="l" b={b} p={`pb${uid}-${b.id}`} />
          <Hand side="r" b={b} p={`pb${uid}-${b.id}`} />
          {celebrate && (
            <div className="peek-confetti-burst">
              {CONFETTI.map((c, k) => (
                <i
                  key={k}
                  className="peek-confetti"
                  style={{
                    '--dx': `${c.dx}px`,
                    '--dy': `${c.dy}px`,
                    '--r': `${c.r}deg`,
                    '--c': c.c,
                    animationDelay: `${i * 90 + c.d + 120}ms`,
                  }}
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
