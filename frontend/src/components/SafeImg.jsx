import { useEffect, useState } from 'react';

// Bild mit Fallback: Laedt die URL nicht (geloeschtes/abgelaufenes
// Profilbild, Netzfehler), wird `fallback` gezeigt statt des kaputten
// Bild-Symbols mit Alt-Text.
export default function SafeImg({ src, fallback = null, ...imgProps }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);
  if (!src || broken) return fallback;
  return <img src={src} {...imgProps} onError={() => setBroken(true)} />;
}
