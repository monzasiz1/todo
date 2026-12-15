import '../styles/lounging-bee.css';

/**
 * Laessige Biene, die auf der Oberkante einer Karte liegt (Kopf aufgestuetzt,
 * Sonnenbrille, Beine baumeln ueber den Rand). Wird auf der Karte des aktuellen
 * Abos gezeigt. Elternelement braucht position:relative.
 * Im viewBox liegt die Kartenkante bei y=64.
 */
export default function LoungingBee({ className = '' }) {
  return (
    <div className={`lounging-bee ${className}`} aria-hidden="true">
      <svg viewBox="0 0 120 80" className="lounging-bee-svg">
        <defs>
          <clipPath id="lb-body-clip">
            <ellipse cx="70" cy="49" rx="30" ry="14.5" />
          </clipPath>
          <linearGradient id="lb-lens" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#2b3550" />
            <stop offset="1" stopColor="#0d1222" />
          </linearGradient>
        </defs>

        {/* Schatten auf der Karte */}
        <ellipse cx="66" cy="64" rx="40" ry="3" fill="#0b1630" opacity="0.18" />

        {/* Beine baumeln vor der Karte */}
        <g className="lb-leg lb-leg-a">
          <path d="M88 58 C90 64, 89 70, 86 75" stroke="#3a2b12" strokeWidth="3.2" fill="none" strokeLinecap="round" />
          <ellipse cx="85" cy="76.5" rx="4" ry="2.6" fill="#3a2b12" />
        </g>
        <g className="lb-leg lb-leg-b">
          <path d="M78 59 C79 65, 80 70, 78 74" stroke="#3a2b12" strokeWidth="3.2" fill="none" strokeLinecap="round" />
          <ellipse cx="77" cy="75.5" rx="4" ry="2.6" fill="#3a2b12" />
        </g>

        {/* Fluegel */}
        <g className="lb-wings">
          <ellipse cx="64" cy="31" rx="14" ry="8" fill="#dff0ff" opacity="0.85" transform="rotate(-24 64 31)" stroke="#9fd0ff" strokeWidth="1.2" />
          <ellipse cx="79" cy="30" rx="11" ry="6.5" fill="#dff0ff" opacity="0.7" transform="rotate(18 79 30)" stroke="#9fd0ff" strokeWidth="1.2" />
        </g>

        {/* Koerper (atmet) */}
        <g className="lb-body">
          <ellipse cx="70" cy="49" rx="30" ry="14.5" fill="#ffc23a" />
          <g clipPath="url(#lb-body-clip)">
            <rect x="66" y="30" width="7" height="40" fill="#3a2b12" opacity="0.9" />
            <rect x="80" y="30" width="7" height="40" fill="#3a2b12" opacity="0.9" />
            <rect x="93" y="30" width="7" height="40" fill="#3a2b12" opacity="0.9" />
            <ellipse cx="62" cy="41" rx="14" ry="4" fill="#fff" opacity="0.25" />
          </g>
          {/* Stachel */}
          <path d="M99 47 L108 50 L99 53 Z" fill="#3a2b12" />
          {/* Arm auf dem Bauch */}
          <path d="M58 45 C63 47, 68 48, 73 46" stroke="#e0a10f" strokeWidth="4.4" fill="none" strokeLinecap="round" />
          <circle cx="74" cy="45.5" r="3.2" fill="#e0a10f" />
        </g>

        {/* Stuetz-Arm unter dem Kopf */}
        <path d="M48 58 C42 56, 38 52, 36 46" stroke="#e0a10f" strokeWidth="5" fill="none" strokeLinecap="round" />
        <circle cx="35.5" cy="45" r="4" fill="#e0a10f" />

        {/* Kopf */}
        <g className="lb-head">
          <g className="lb-antennae">
            <path d="M33 21 C31 13, 26 9, 22 7" stroke="#3a2b12" strokeWidth="2.6" fill="none" strokeLinecap="round" />
            <path d="M41 21 C44 13, 49 10, 53 9" stroke="#3a2b12" strokeWidth="2.6" fill="none" strokeLinecap="round" />
            <circle cx="22" cy="7" r="3.4" fill="#3a2b12" />
            <circle cx="53" cy="9" r="3.4" fill="#3a2b12" />
          </g>
          <circle cx="37" cy="33" r="15" fill="#ffc23a" />
          <ellipse cx="31" cy="25" rx="6" ry="3.5" fill="#fff" opacity="0.3" transform="rotate(-30 31 25)" />
          {/* Sonnenbrille */}
          <path d="M22 30 L52 28" stroke="#0d1222" strokeWidth="2" strokeLinecap="round" />
          <rect x="23" y="27.5" width="12" height="8.5" rx="3.6" fill="url(#lb-lens)" />
          <rect x="38" y="26.5" width="12" height="8.5" rx="3.6" fill="url(#lb-lens)" />
          <g className="lb-glint">
            <path d="M25 34 L29 28.5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity="0.8" />
            <path d="M40 33 L44 27.5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity="0.8" />
          </g>
          {/* Grinsen + Baeckchen */}
          <path d="M33 41 Q38.5 45, 44 40" stroke="#3a2b12" strokeWidth="2.2" fill="none" strokeLinecap="round" />
          <ellipse cx="27" cy="40" rx="3.6" ry="2.2" fill="#ff6b8a" opacity="0.5" />
          <ellipse cx="48" cy="39" rx="3.6" ry="2.2" fill="#ff6b8a" opacity="0.5" />
        </g>
      </svg>
    </div>
  );
}
