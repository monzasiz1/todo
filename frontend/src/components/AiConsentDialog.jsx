import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPortalRoot } from '../utils/portalRoot';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Sparkles } from 'lucide-react';
import { answerAiConsent, subscribeAiConsent } from '../lib/aiConsent';

// Wird einmal in App.jsx gemountet und öffnet sich, sobald zum ersten Mal
// eine KI-Funktion genutzt wird (siehe lib/aiConsent.js).
export default function AiConsentDialog() {
  const [open, setOpen] = useState(false);

  useEffect(() => subscribeAiConsent(setOpen), []);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-overlay dt-choice-overlay mod-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <motion.div
            className="dt-choice-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-consent-title"
            initial={{ y: 40, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 40, opacity: 0, scale: 0.98 }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dt-choice-handle" aria-hidden="true" />
            <div className="dt-choice-header">
              <div className="ai-consent-icon"><Sparkles size={22} /></div>
              <h2 id="ai-consent-title" className="dt-choice-title">KI-Funktionen nutzen?</h2>
              <p className="dt-choice-description ai-consent-text">
                Für die KI-Funktionen (z.&nbsp;B. Aufgaben per Text erstellen, Notizen
                zusammenfassen, Hilfe-Chat) wird der von dir eingegebene Text an unseren
                KI-Dienstleister <strong>Mistral AI</strong> (Mistral AI SAS, Frankreich, EU)
                übermittelt – zusammen mit nötigem Kontext wie Aufgaben-, Kategorien- oder
                Gruppennamen – und dort verarbeitet, um eine Antwort zu erzeugen.
              </p>
              <p className="dt-choice-description ai-consent-text">
                Bitte gib dort keine sensiblen Daten ein. Ohne Zustimmung kannst du BeeQu weiterhin nutzen – nur die KI-Funktionen sind
                dann nicht verfügbar. Details in der{' '}
                <Link to="/datenschutz" onClick={() => answerAiConsent(false)}>Datenschutzerklärung</Link>.
              </p>
            </div>
            <div className="dt-choice-actions">
              <button type="button" className="mod-submit" onClick={() => answerAiConsent(true)}>
                Zustimmen und fortfahren
              </button>
            </div>
            <button type="button" className="dt-choice-cancel" onClick={() => answerAiConsent(false)}>
              Ablehnen
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    getPortalRoot()
  );
}
