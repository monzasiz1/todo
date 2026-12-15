import { useEffect, useState } from 'react';
import '../styles/peek-buddies.css';

/**
 * Kleine Bienen-Kerlchen, die sich von hinten an der Oberkante des
 * Registrieren-Fensters hochziehen und drueber gucken.
 * Beim Tippen ins Passwortfeld halten sie sich die Augen zu.
 * Muss in einem position:relative-Container (dem Auth-Panel) stehen.
 */
const BUDDIES = [
  { id: 'blue',   left: '13%', w: 62, head: '#2f8cff', dark: '#1667d9', delay: 0.15, duck: 11, blink: 4.2, look: 6.5 },
  { id: 'bee',    left: '44%', w: 76, head: '#ffc23a', dark: '#e0a10f', delay: 0.35, duck: 13, blink: 5.1, look: 7.5, stripes: true },
  { id: 'violet', left: '74%', w: 56, head: '#7b6cff', dark: '#5a4ae6', delay: 0.55, duck: 9.5, blink: 3.7, look: 5.5 },
];

function Hand({ side, color, dark }) {
  return (
    <svg className={`peek-hand peek-hand-${side}`} viewBox="0 0 30 18" aria-hidden="true">
      <rect x="2" y="7" width="26" height="11" rx="5.5" fill={color} />
      <circle cx="7.5" cy="7.5" r="5.2" fill={color} />
      <circle cx="15" cy="6.4" r="5.4" fill={color} />
      <circle cx="22.5" cy="7.5" r="5.2" fill={color} />
      <path d="M11.2 4.5 v5 M18.8 4.5 v5" stroke={dark} strokeWidth="1.2" strokeLinecap="round" opacity="0.45" />
    </svg>
  );
}

function Head({ b }) {
  return (
    <svg className="peek-head" viewBox="0 0 100 90" aria-hidden="true">
      {/* Fuehler */}
      <path d="M40 26 C36 16, 30 10, 27 6" stroke={b.dark} strokeWidth="3.2" fill="none" strokeLinecap="round" />
      <path d="M60 26 C64 16, 70 10, 73 6" stroke={b.dark} strokeWidth="3.2" fill="none" strokeLinecap="round" />
      <circle cx="27" cy="6" r="4.6" fill={b.dark} />
      <circle cx="73" cy="6" r="4.6" fill={b.dark} />
      {/* Kopf (unten flach = Fensterkante) */}
      <path d="M8 90 C8 44, 27 20, 50 20 C73 20, 92 44, 92 90 Z" fill={b.head} />
      {b.stripes && (
        <>
          <path d="M14 70 C30 64, 70 64, 86 70 L88 80 C70 74, 30 74, 12 80 Z" fill="#3a2b12" opacity="0.85" />
          <path d="M18 50 C34 45, 66 45, 82 50 L84 56 C68 52, 32 52, 16 56 Z" fill="#3a2b12" opacity="0.18" />
        </>
      )}
      {/* Glanz */}
      <ellipse cx="34" cy="36" rx="12" ry="7" fill="#fff" opacity="0.22" transform="rotate(-24 34 36)" />
      {/* Augen */}
      <g className="peek-eyes" style={{ animationDuration: `${b.blink}s` }}>
        <ellipse cx="37" cy="55" rx="9" ry="10" fill="#fff" />
        <ellipse cx="63" cy="55" rx="9" ry="10" fill="#fff" />
        <g className="peek-pupils" style={{ animationDuration: `${b.look}s` }}>
          <circle cx="38" cy="57" r="4.6" fill="#1b2140" />
          <circle cx="64" cy="57" r="4.6" fill="#1b2140" />
          <circle cx="39.6" cy="55.2" r="1.5" fill="#fff" />
          <circle cx="65.6" cy="55.2" r="1.5" fill="#fff" />
        </g>
      </g>
      {/* Baeckchen */}
      <ellipse cx="25" cy="68" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.45" />
      <ellipse cx="75" cy="68" rx="5.5" ry="3.2" fill="#ff6b8a" opacity="0.45" />
    </svg>
  );
}

export default function PeekingBuddies({ positions, scale = 1, className = '' }) {
  const [shy, setShy] = useState(false);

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

  return (
    <div
      className={`peek-buddies${shy ? ' is-shy' : ''}${className ? ` ${className}` : ''}`}
      style={scale !== 1 ? { '--peek-scale': scale } : undefined}
      aria-hidden="true"
    >
      {BUDDIES.map((b, i) => (
        <div
          key={b.id}
          className={`peek-buddy peek-buddy-${b.id}`}
          style={{
            left: positions?.[i] ?? b.left,
            '--w': `calc(${b.w}px * var(--peek-scale, 1))`,
            '--d': `${b.delay}s`,
            '--duck': `${b.duck}s`,
          }}
        >
          <div className="peek-head-clip">
            <div className="peek-bob">
              <div className="peek-shy-shift">
                <Head b={b} />
              </div>
            </div>
          </div>
          <Hand side="l" color={b.head} dark={b.dark} />
          <Hand side="r" color={b.head} dark={b.dark} />
        </div>
      ))}
    </div>
  );
}
