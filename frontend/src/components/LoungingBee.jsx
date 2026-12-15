import '../styles/lounging-bee.css';

/**
 * Laessige Biene auf der Oberkante der Karte des aktuellen Abos.
 * Gleicher Stil wie die PeekingBuddies (Kuppelform, Augen, Baeckchen,
 * Fuehler, Faeustlinge) - nur liegend, Lider halb zu.
 * Elternelement braucht position:relative. Kartenkante im viewBox bei y=64.
 */
const HEAD = '#ffc23a';
const DARK = '#e0a10f';
const STRIPE = '#3a2b12';

function Hand({ x, y, className }) {
  // Faeustling wie bei den Guckern, Finger zeigen nach unten (ueber die Kante)
  return (
    <g className={className} transform={`translate(${x} ${y})`}>
      <g transform="scale(0.78 -0.78) translate(0 -18)">
        <rect x="2" y="7" width="26" height="11" rx="5.5" fill={HEAD} />
        <circle cx="7.5" cy="7.5" r="5.2" fill={HEAD} />
        <circle cx="15" cy="6.4" r="5.4" fill={HEAD} />
        <circle cx="22.5" cy="7.5" r="5.2" fill={HEAD} />
        <path d="M11.2 4.5 v5 M18.8 4.5 v5" stroke={DARK} strokeWidth="1.2" strokeLinecap="round" opacity="0.45" />
      </g>
    </g>
  );
}

export default function LoungingBee({ className = '' }) {
  return (
    <div className={`lounging-bee ${className}`} aria-hidden="true">
      <svg viewBox="0 0 140 80" className="lounging-bee-svg">
        <defs>
          <clipPath id="lb-body-clip">
            <path d="M12 64 C12 40, 30 24, 52 24 C74 24, 88 32, 102 40 C118 48, 128 54, 128 64 Z" />
          </clipPath>
        </defs>

        <g className="lb-body">
          {/* Fuehler */}
          <g className="lb-antennae">
            <path d="M38 28 C34 18, 28 12, 25 8" stroke={DARK} strokeWidth="3.2" fill="none" strokeLinecap="round" />
            <path d="M56 27 C60 17, 66 12, 70 9" stroke={DARK} strokeWidth="3.2" fill="none" strokeLinecap="round" />
            <circle cx="25" cy="8" r="4.6" fill={DARK} />
            <circle cx="70" cy="9" r="4.6" fill={DARK} />
          </g>

          {/* Liegender Koerper: Kuppel, unten flach = Kartenkante */}
          <path d="M12 64 C12 40, 30 24, 52 24 C74 24, 88 32, 102 40 C118 48, 128 54, 128 64 Z" fill={HEAD} />
          <g clipPath="url(#lb-body-clip)">
            <path d="M80 20 C86 34, 88 50, 86 70 L97 70 C99 50, 97 34, 91 20 Z" fill={STRIPE} opacity="0.85" />
            <path d="M104 30 C109 42, 111 54, 110 70 L119 70 C120 56, 118 44, 113 32 Z" fill={STRIPE} opacity="0.85" />
            <path d="M66 20 C70 34, 71 50, 70 70 L74 70 C75 50, 74 34, 70 20 Z" fill={STRIPE} opacity="0.18" />
          </g>
          {/* Stachel */}
          <path d="M127 58 L135 61 L127 64 Z" fill={STRIPE} />

          {/* Glanz */}
          <ellipse cx="34" cy="37" rx="11" ry="6" fill="#fff" opacity="0.22" transform="rotate(-24 34 37)" />

          {/* Augen: entspannt, Lider halb zu */}
          <g className="lb-eyes">
            <ellipse cx="36" cy="47" rx="8" ry="9" fill="#fff" />
            <ellipse cx="58" cy="47" rx="8" ry="9" fill="#fff" />
            <circle cx="37" cy="50" r="4.2" fill="#1b2140" />
            <circle cx="59" cy="50" r="4.2" fill="#1b2140" />
            <circle cx="38.4" cy="48.6" r="1.4" fill="#fff" />
            <circle cx="60.4" cy="48.6" r="1.4" fill="#fff" />
            <g className="lb-lids">
              <path d="M27 47.5 C27 35, 45 35, 45 47.5 Z" fill={HEAD} />
              <path d="M49 47.5 C49 35, 67 35, 67 47.5 Z" fill={HEAD} />
              <path d="M28 47.5 H44 M50 47.5 H66" stroke={DARK} strokeWidth="1.6" strokeLinecap="round" />
            </g>
          </g>
          {/* Laecheln */}
          <path d="M42 59 Q47 62.5, 52 59" stroke="#1b2140" strokeWidth="1.8" fill="none" strokeLinecap="round" opacity="0.75" />
          {/* Baeckchen */}
          <ellipse cx="24" cy="57" rx="5" ry="3" fill="#ff6b8a" opacity="0.45" />
          <ellipse cx="70" cy="57" rx="5" ry="3" fill="#ff6b8a" opacity="0.45" />
        </g>

        {/* Faeustlinge haengen laessig ueber die Kartenkante */}
        <Hand x={22} y={61} className="lb-hand lb-hand-a" />
        <Hand x={84} y={61} className="lb-hand lb-hand-b" />
      </svg>
    </div>
  );
}
