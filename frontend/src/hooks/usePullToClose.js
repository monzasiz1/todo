import { useEffect, useRef, useState } from 'react';

/**
 * Nach unten ziehen zum Schliessen – gleiches Verhalten wie die
 * Termin-/Aufgaben-Details am Handy: ueberall im Overlay greifbar, sobald
 * der Inhalt ganz oben ist; ab 130px Zug wird geschlossen.
 *
 * Rueckgabe: pullOffset (px) fuer animate={{ y }} und die Touch-Handler fuer
 * das scrollende Sheet-Element.
 */
export function usePullToClose({ enabled, onClose, threshold = 130 }) {
  const [pullOffset, setPullOffset] = useState(0);
  const startRef = useRef({ y: 0, active: false });
  const offsetRef = useRef(0);
  const nextRef = useRef(0);
  const rafRef = useRef(null);

  const queue = (next) => {
    nextRef.current = next;
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      setPullOffset((prev) => (prev === nextRef.current ? prev : nextRef.current));
    });
  };

  useEffect(() => () => {
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
  }, []);

  useEffect(() => {
    if (!enabled) { offsetRef.current = 0; setPullOffset(0); }
  }, [enabled]);

  const onTouchStart = (e) => {
    if (!enabled) return;
    startRef.current = { y: e.touches[0].clientY, active: true };
  };

  const onTouchMove = (e) => {
    if (!enabled || !startRef.current.active) return;
    const dy = e.touches[0].clientY - startRef.current.y;
    if (dy <= 0 || e.currentTarget.scrollTop > 0) {
      if (offsetRef.current !== 0) { offsetRef.current = 0; queue(0); }
      return;
    }
    if (e.cancelable) e.preventDefault();
    const maxPull = Math.max(420, window.innerHeight - 28);
    const resisted = Math.min(dy * 0.95, maxPull);
    offsetRef.current = resisted;
    queue(resisted);
  };

  const onTouchEnd = (e) => {
    if (!enabled || !startRef.current.active) return;
    const dy = e.changedTouches[0].clientY - startRef.current.y;
    startRef.current.active = false;
    const shouldClose = dy > threshold && e.currentTarget.scrollTop <= 0;
    offsetRef.current = 0;
    queue(0);
    if (shouldClose) onClose?.();
  };

  return {
    pullOffset,
    isPulling: enabled && pullOffset > 0,
    pullHandlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: onTouchEnd },
  };
}
