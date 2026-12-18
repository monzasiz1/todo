import { useEffect, useState } from 'react';
import BeeAvatar from './BeeAvatar';

export default function AvatarBadge({
  name,
  color = '#007AFF',
  avatarUrl,
  size = 32,
  className = '',
  // Gruppen/Quellen behalten ihre Initiale; Personen ohne Bild bekommen die Biene.
  group = false,
  // Farbiger Ring in der Avatar-Farbe (z. B. eigener Avatar in der Sidebar),
  // damit die gewaehlte Farbe auch mit Profilfoto sichtbar ist.
  ring = false,
}) {
  const initial = name?.trim()?.charAt(0)?.toUpperCase() || '?';
  // Bild-URL kaputt (geloeschte Datei, veralteter Cache) -> Biene statt Alt-Text.
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [avatarUrl]);

  return (
    <span
      className={className}
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: color,
        color: '#fff',
        fontWeight: 700,
        fontSize: Math.max(10, Math.round(size * 0.4)),
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        flexShrink: 0,
        ...(ring ? { boxShadow: `0 0 0 2px var(--surface, #fff), 0 0 0 4px ${color}` } : null),
      }}
      aria-label={name || 'Avatar'}
      title={name || 'Avatar'}
    >
      {avatarUrl && !broken ? (
        <img
          onError={() => setBroken(true)}
          src={avatarUrl}
          alt={name || 'Avatar'}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      ) : group ? (
        initial
      ) : (
        <BeeAvatar />
      )}
    </span>
  );
}
