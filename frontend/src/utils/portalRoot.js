// Ziel fuer createPortal: im Kalender-Vollbild ist nur das Vollbild-Element
// sichtbar – Overlays muessen dort hinein, sonst liegen sie unsichtbar dahinter.
export function getPortalRoot() {
  if (typeof document === 'undefined') return null;
  return document.fullscreenElement
    || document.webkitFullscreenElement
    || document.querySelector('.calendar-is-fullscreen')
    || document.body;
}
