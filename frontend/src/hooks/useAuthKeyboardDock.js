import { useEffect } from 'react';

/**
 * Login/Registrieren auf dem Handy: Sobald die Tastatur offen ist, wird das
 * Formular-Fenster in den sichtbaren Bereich gelegt (html.auth-kb-open) und nur
 * sein Inhalt scrollt zum aktiven Feld. So schiebt iOS die Seite nicht mehr nach
 * oben und die Kerlchen an der Fensterkante bleiben immer sichtbar.
 */
export function useAuthKeyboardDock() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const root = document.documentElement;
    const mq = window.matchMedia('(max-width: 600px)');
    let raf = 0;
    let lastFocused = null;

    const scrollFieldIntoPanel = (el) => {
      const scroller = el?.closest?.('.bq-auth-form-inner');
      if (!scroller) return;
      const offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const target = scroller.scrollTop + offset - scroller.clientHeight / 3;
      scroller.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    };

    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const kbOpen = mq.matches && window.innerHeight - vv.height > 120;
        root.style.setProperty('--auth-vvh', `${Math.round(vv.height)}px`);
        root.classList.toggle('auth-kb-open', kbOpen);
        if (!kbOpen) { lastFocused = null; return; }
        // iOS hat die Seite hochgeschoben -> zuruecksetzen; unser Layout passt selbst.
        if (window.scrollY !== 0 || vv.offsetTop > 0) window.scrollTo(0, 0);
        const el = document.activeElement;
        if (el && el !== lastFocused && el.tagName === 'INPUT') {
          lastFocused = el;
          // nach dem Layout-Wechsel scrollen
          requestAnimationFrame(() => scrollFieldIntoPanel(el));
        }
      });
    };

    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    update();

    return () => {
      cancelAnimationFrame(raf);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
      root.classList.remove('auth-kb-open');
      root.style.removeProperty('--auth-vvh');
    };
  }, []);
}
