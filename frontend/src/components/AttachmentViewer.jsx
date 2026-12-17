import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPortalRoot } from '../utils/portalRoot';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Download, ChevronLeft, ChevronRight, Loader2, ImageOff } from 'lucide-react';
import '../styles/attachment-viewer.css';

/**
 * Vollbild-Bildansicht für Anhänge, direkt in der App statt im nackten
 * Browser-Tab. Schließen per X, Esc, Tipp auf den Hintergrund oder
 * Wischen nach unten; Pfeile/Tasten blättern; Doppeltipp zoomt.
 *
 * images: [{ id, file_name, file_size, url }]  — url = frische Download-URL
 */
export default function AttachmentViewer({ images, startIndex = 0, onClose, formatSize }) {
  const [index, setIndex] = useState(startIndex);
  const [zoomed, setZoomed] = useState(false);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [downloading, setDownloading] = useState(false);

  const count = images.length;
  const current = images[index];

  const go = useCallback((dir) => {
    if (count < 2) return;
    setIndex((i) => (i + dir + count) % count);
  }, [count]);

  useEffect(() => { setZoomed(false); setStatus('loading'); }, [index]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    // capture: Esc schließt nur die Bildansicht, nicht das Modal dahinter
    window.addEventListener('keydown', onKey, true);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prevOverflow;
    };
  }, [go, onClose]);

  const handleDownload = async () => {
    if (!current) return;
    setDownloading(true);
    try {
      const res = await fetch(current.url);
      if (!res.ok) throw new Error('download failed');
      const blob = await res.blob();
      const file = new File([blob], current.file_name, { type: blob.type });
      // iPhone/Android-App: Teilen-Menü ("Bild sichern", "In Dateien sichern")
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: current.file_name });
      } else {
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = current.file_name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 4000);
      }
    } catch (err) {
      // Teilen abgebrochen ist kein Fehler; sonst Datei direkt öffnen
      if (err?.name !== 'AbortError') window.open(current.url, '_blank');
    } finally {
      setDownloading(false);
    }
  };

  if (!current) return null;

  return createPortal(
    <motion.div
      className="att-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`Bild: ${current.file_name}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={(e) => { e.stopPropagation(); onClose(); }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      <div className="att-viewer-bar" onClick={(e) => e.stopPropagation()}>
        <div className="att-viewer-title">
          <strong>{current.file_name}</strong>
          <span>
            {formatSize ? formatSize(current.file_size) : ''}
            {count > 1 ? `${formatSize ? ' · ' : ''}${index + 1} von ${count}` : ''}
          </span>
        </div>
        <button type="button" className="att-viewer-btn" onClick={handleDownload} disabled={downloading} aria-label="Herunterladen">
          {downloading ? <Loader2 size={18} className="spin" /> : <Download size={18} />}
        </button>
        <button type="button" className="att-viewer-btn" onClick={onClose} aria-label="Schließen">
          <X size={20} />
        </button>
      </div>

      <div className="att-viewer-stage">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={current.id}
            className="att-viewer-frame"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.18 }}
            drag={zoomed ? false : 'y'}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={0.6}
            onDragEnd={(_, info) => {
              if (Math.abs(info.offset.y) > 120 || Math.abs(info.velocity.y) > 700) onClose();
            }}
          >
            {status === 'loading' && <Loader2 size={28} className="spin att-viewer-spinner" />}
            {status === 'error' ? (
              <div className="att-viewer-error" onClick={(e) => e.stopPropagation()}>
                <ImageOff size={30} />
                <span>Bild konnte nicht geladen werden.</span>
              </div>
            ) : (
              <img
                src={current.url}
                alt={current.file_name}
                draggable={false}
                className={`att-viewer-img${zoomed ? ' is-zoomed' : ''}${status === 'ready' ? ' is-ready' : ''}`}
                onLoad={() => setStatus('ready')}
                onError={() => setStatus('error')}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => { e.stopPropagation(); setZoomed((z) => !z); }}
              />
            )}
          </motion.div>
        </AnimatePresence>

        {count > 1 && (
          <>
            <button type="button" className="att-viewer-nav is-prev" onClick={(e) => { e.stopPropagation(); go(-1); }} aria-label="Vorheriges Bild">
              <ChevronLeft size={24} />
            </button>
            <button type="button" className="att-viewer-nav is-next" onClick={(e) => { e.stopPropagation(); go(1); }} aria-label="Nächstes Bild">
              <ChevronRight size={24} />
            </button>
          </>
        )}
      </div>
    </motion.div>,
    getPortalRoot(),
  );
}
