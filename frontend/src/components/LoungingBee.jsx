import '../styles/lounging-bee.css';

/**
 * Laessige Biene, die auf dem Ruecken auf der Oberkante der Karte des
 * aktuellen Abos liegt. Kopf im Stil der PeekingBuddies (Kuppel, Augen,
 * Baeckchen, Fuehler), schlanker Koerper, Beinchen ueberschlagen in der Luft.
 * Elternelement braucht position:relative. Kartenkante im viewBox bei y=64.
 */
const HEAD = '#ffc23a';
const DARK = '#e0a10f';
const STRIPE = '#3a2b12';

export default function LoungingBee({ className = '' }) {
  return (
    <div className={`lounging-bee ${className}`} aria-hidden="true">
      <svg viewBox="0 0 140 80" className="lounging-bee-svg">
        <defs>
          <clipPath id="lb-body-clip">
            <rect x="40" y="45" width="84" height="19" rx="9.5" />
          </clipPath>
        </defs>

        {/* Beinchen in der Luft, eins ueber das andere geschlagen */}
        <g className="lb-leg lb-leg-a">
          <path d="M84 46 C83 38, 86 32, 92 29" stroke={STRIPE} strokeWidth="2.6" fill="none" strokeLinecap="round" />
          <ellipse cx="93.5" cy="28.5" rx="3.4" ry="2.3" fill={STRIPE} transform="rotate(-20 93.5 28.5)" />
        </g>
        <g className="lb-leg lb-leg-b">
          <path d="M97 46 C96 40, 93 35, 87 33" stroke={STRIPE} strokeWidth="2.6" fill="none" strokeLinecap="round" />
          <ellipse cx="85.5" cy="32.5" rx="3.4" ry="2.3" fill={STRIPE} transform="rotate(15 85.5 32.5)" />
        </g>

        {/* Schlanker Koerper, Bauch nach oben (atmet) */}
        <g className="lb-body">
          <rect x="40" y="45" width="84" height="19" rx="9.5" fill={HEAD} />
          <g clipPath="url(#lb-body-clip)">
            <rect x="70" y="43" width="8" height="23" fill={STRIPE} opacity="0.85" />
            <rect x="89" y="43" width="8" height="23" fill={STRIPE} opacity="0.85" />
            <rect x="108" y="43" width="8" height="23" fill={STRIPE} opacity="0.85" />
            <rect x="52" y="48" width="56" height="4" rx="2" fill="#fff" opacity="0.22" />
          </g>
          <path d="M123 51.5 L131 54.5 L123 57.5 Z" fill={STRIPE} />
        </g>

        {/* Kopf wie bei den Guckern, nach hinten gelegt */}
        <g className="lb-head" transform="translate(36 48) rotate(-16) scale(0.38) translate(-50 -58)">
          <g className="lb-antennae">
            <path d="M40 26 C36 16, 30 10, 27 6" stroke={DARK} strokeWidth="3.2" fill="none" strokeLinecap="round" />
            <path d="M60 26 C64 16, 70 10, 73 6" stroke={DARK} strokeWidth="3.2" fill="none" strokeLinecap="round" />
            <circle cx="27" cy="6" r="4.6" fill={DARK} />
            <circle cx="73" cy="6" r="4.6" fill={DARK} />
          </g>
          <path d="M50 20 C73 20, 92 40, 92 62 C92 82, 73 94, 50 94 C27 94, 8 82, 8 62 C8 40, 27 20, 50 20 Z" fill={HEAD} />
          <ellipse cx="34" cy="36" rx="12" ry="7" fill="#fff" opacity="0.22" transform="rotate(-24 34 36)" />
          {/* Augen: entspannt, Lider halb zu */}
          <ellipse cx="37" cy="55" rx="9" ry="10" fill="#fff" />
          <ellipse cx="63" cy="55" rx="9" ry="10" fill="#fff" />
          <circle cx="38" cy="58" r="4.6" fill="#1b2140" />
          <circle cx="64" cy="58" r="4.6" fill="#1b2140" />
          <circle cx="39.6" cy="56.2" r="1.5" fill="#fff" />
          <circle cx="65.6" cy="56.2" r="1.5" fill="#fff" />
          <g className="lb-lids">
            <path d="M27 55.5 C27 41, 47 41, 47 55.5 Z" fill={HEAD} />
            <path d="M53 55.5 C53 41, 73 41, 73 55.5 Z" fill={HEAD} />
            <path d="M28 55.5 H46 M54 55.5 H72" stroke={DARK} strokeWidth="1.8" strokeLinecap="round" />
          </g>
          <ellipse cx="25" cy="68" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.45" />
          <ellipse cx="75" cy="68" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.45" />
        </g>
      </svg>
    </div>
  );
}
