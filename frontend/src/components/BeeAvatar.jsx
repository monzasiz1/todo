/**
 * Standard-Avatar fuer Personen ohne eigenes Bild: Bienenkopf im Stil der
 * PeekingBuddies. Fuellt seinen Container (der Kreis + Profilfarbe liefert).
 */
const HEAD = '#ffc23a';
const DARK = '#e0a10f';

export default function BeeAvatar({ className = '', style }) {
  return (
    <svg
      viewBox="0 0 100 100"
      className={`bee-avatar ${className}`.trim()}
      style={{ width: '100%', height: '100%', display: 'block', ...style }}
      aria-hidden="true"
      focusable="false"
    >
      <g transform="translate(50 60) scale(0.78) translate(-50 -58)">
        <path d="M40 26 C36 16, 30 10, 27 6" stroke={DARK} strokeWidth="4" fill="none" strokeLinecap="round" />
        <path d="M60 26 C64 16, 70 10, 73 6" stroke={DARK} strokeWidth="4" fill="none" strokeLinecap="round" />
        <circle cx="27" cy="6" r="5.5" fill={DARK} />
        <circle cx="73" cy="6" r="5.5" fill={DARK} />
        <path d="M50 20 C73 20, 92 40, 92 62 C92 82, 73 94, 50 94 C27 94, 8 82, 8 62 C8 40, 27 20, 50 20 Z" fill={HEAD} />
        <path d="M40 74 Q50 82, 60 74" stroke="#1b2140" strokeWidth="4" fill="none" strokeLinecap="round" />
        <ellipse cx="34" cy="36" rx="12" ry="7" fill="#fff" opacity="0.25" transform="rotate(-24 34 36)" />
        <ellipse cx="37" cy="55" rx="9" ry="10" fill="#fff" />
        <ellipse cx="63" cy="55" rx="9" ry="10" fill="#fff" />
        <circle cx="38" cy="57" r="4.8" fill="#1b2140" />
        <circle cx="64" cy="57" r="4.8" fill="#1b2140" />
        <circle cx="39.7" cy="55.2" r="1.6" fill="#fff" />
        <circle cx="65.7" cy="55.2" r="1.6" fill="#fff" />
        <ellipse cx="23" cy="66" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.5" />
        <ellipse cx="77" cy="66" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.5" />
      </g>
    </svg>
  );
}
