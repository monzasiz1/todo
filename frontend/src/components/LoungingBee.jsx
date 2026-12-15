import '../styles/lounging-bee.css';

/**
 * Chillende Biene im Liegestuhl auf der Oberkante der Karte des aktuellen
 * Abos: Sonnenbrille, Drink mit Schirmchen, Beine ueberschlagen.
 * Kopf im Stil der PeekingBuddies (runde Kuppel, Fuehler, Baeckchen).
 * Elternelement braucht position:relative. Kartenkante im viewBox bei y=84.
 */
const HEAD = '#ffc23a';
const DARK = '#e0a10f';
const STRIPE = '#3a2b12';
const WOOD = '#c98a3c';
const WOOD_DARK = '#9a6426';

export default function LoungingBee({ className = '' }) {
  return (
    <div className={`lounging-bee ${className}`} aria-hidden="true">
      <svg viewBox="0 0 140 100" className="lounging-bee-svg">
        <defs>
          <clipPath id="lb-body-clip">
            <ellipse cx="88" cy="58" rx="21" ry="12.5" transform="rotate(-28 88 58)" />
          </clipPath>
          <clipPath id="lb-glass-clip">
            <path d="M30 36 L46 36 L44 60 L32 60 Z" />
          </clipPath>
        </defs>

        {/* Liegestuhl: hinteres Gestell */}
        <path d="M98 84 L120 24" stroke={WOOD_DARK} strokeWidth="4" strokeLinecap="round" />
        <path d="M58 84 L84 62" stroke={WOOD_DARK} strokeWidth="4" strokeLinecap="round" />

        {/* Stoffbespannung */}
        <path d="M121 26 C114 46, 102 64, 84 70 C72 73, 60 69, 50 62" stroke="#fff" strokeWidth="10" fill="none" strokeLinecap="round" />
        <path d="M121 26 C114 46, 102 64, 84 70 C72 73, 60 69, 50 62" stroke="#5aa8ff" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeDasharray="5 6" opacity="0.55" />

        {/* Biene */}
        <g className="lb-bee">
          {/* Beine, ueberschlagen, wippen */}
          <g className="lb-leg lb-leg-a">
            <path d="M74 66 C66 70, 58 72, 48 74" stroke={STRIPE} strokeWidth="3" fill="none" strokeLinecap="round" />
            <ellipse cx="46" cy="74.5" rx="4.4" ry="2.6" fill={STRIPE} />
          </g>
          <g className="lb-leg lb-leg-b">
            <path d="M76 63 C68 62, 60 64, 52 70" stroke={STRIPE} strokeWidth="3" fill="none" strokeLinecap="round" />
            <ellipse cx="50" cy="71" rx="4.4" ry="2.6" fill={STRIPE} transform="rotate(-25 50 71)" />
          </g>

          {/* Koerper (atmet) */}
          <g className="lb-body">
            <ellipse cx="88" cy="58" rx="21" ry="12.5" fill={HEAD} transform="rotate(-28 88 58)" />
            <g clipPath="url(#lb-body-clip)">
              <path d="M74 52 L82 44 L88 74 L80 78 Z" fill={STRIPE} opacity="0.85" />
              <path d="M90 44 L97 38 L103 66 L96 72 Z" fill={STRIPE} opacity="0.85" />
              <ellipse cx="82" cy="52" rx="12" ry="3" fill="#fff" opacity="0.22" transform="rotate(-28 82 52)" />
            </g>
          </g>

          {/* Arm hinter dem Kopf */}
          <path d="M100 48 C106 40, 112 34, 118 32" stroke={DARK} strokeWidth="4.4" fill="none" strokeLinecap="round" />

          {/* Kopf wie bei den Guckern, mit Sonnenbrille */}
          <g className="lb-head" transform="translate(108 30) rotate(14) scale(0.36) translate(-50 -58)">
            <g className="lb-antennae">
              <path d="M40 26 C36 16, 30 10, 27 6" stroke={DARK} strokeWidth="3.2" fill="none" strokeLinecap="round" />
              <path d="M60 26 C64 16, 70 10, 73 6" stroke={DARK} strokeWidth="3.2" fill="none" strokeLinecap="round" />
              <circle cx="27" cy="6" r="4.6" fill={DARK} />
              <circle cx="73" cy="6" r="4.6" fill={DARK} />
            </g>
            <path d="M50 20 C73 20, 92 40, 92 62 C92 82, 73 94, 50 94 C27 94, 8 82, 8 62 C8 40, 27 20, 50 20 Z" fill={HEAD} />
            <ellipse cx="34" cy="36" rx="12" ry="7" fill="#fff" opacity="0.22" transform="rotate(-24 34 36)" />
            {/* Sonnenbrille */}
            <path d="M14 50 H86" stroke="#1b2140" strokeWidth="3.5" strokeLinecap="round" />
            <path d="M18 46 H46 C46 60, 40 66, 32 66 C23 66, 18 58, 18 46 Z" fill="#1b2140" />
            <path d="M54 46 H82 C82 60, 77 66, 68 66 C60 66, 54 60, 54 46 Z" fill="#1b2140" />
            <g className="lb-glint">
              <path d="M24 60 L32 50" stroke="#fff" strokeWidth="3" strokeLinecap="round" opacity="0.75" />
              <path d="M60 60 L68 50" stroke="#fff" strokeWidth="3" strokeLinecap="round" opacity="0.75" />
            </g>
            {/* Grinsen + Baeckchen */}
            <path d="M38 76 Q52 86, 64 74" stroke="#1b2140" strokeWidth="3.4" fill="none" strokeLinecap="round" />
            <ellipse cx="20" cy="72" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.45" />
            <ellipse cx="80" cy="72" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.45" />
          </g>

          {/* Arm mit Drink */}
          <g className="lb-drink">
            <path d="M86 54 C80 56, 72 57, 64 56" stroke={DARK} strokeWidth="4.4" fill="none" strokeLinecap="round" />
            <g transform="translate(17 6)">
            {/* Schirmchen */}
            <path d="M41 48 L50 14" stroke="#9aa3b5" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M38 16 C42 6, 56 4, 62 12 Z" fill="#ffc23a" />
            <path d="M44 12.6 C47 7, 52 6, 56 9 L50 14 Z" fill="#fff" opacity="0.85" />
            {/* Glas */}
            <path d="M30 36 L46 36 L44 60 L32 60 Z" fill="#dff0ff" opacity="0.85" />
            <g clipPath="url(#lb-glass-clip)">
              <rect x="28" y="44" width="20" height="18" fill="#ffa63a" opacity="0.9" />
              <rect x="28" y="44" width="20" height="2.4" fill="#fff" opacity="0.5" />
            </g>
            <path d="M40 38 L48 24" stroke="#ff6b8a" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="31" cy="36" r="4.6" fill="#ffa63a" />
            <circle cx="31" cy="36" r="3" fill="#ffd27a" />
            {/* Hand am Glas */}
            <circle cx="47" cy="50" r="4.4" fill={HEAD} />
            </g>
          </g>
        </g>

        {/* Liegestuhl: Armlehne vorne */}
        <path d="M56 58 L104 64" stroke={WOOD} strokeWidth="3.6" strokeLinecap="round" />
        <path d="M62 84 L66 60 M100 84 L98 64" stroke={WOOD} strokeWidth="4" strokeLinecap="round" />
      </svg>
    </div>
  );
}
