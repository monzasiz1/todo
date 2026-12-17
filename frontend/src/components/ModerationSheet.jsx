import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPortalRoot } from '../utils/portalRoot';
import { motion, AnimatePresence } from 'framer-motion';
import { Flag, Ban, Loader2, Trash2 } from 'lucide-react';
import { api } from '../utils/api';
import { useModerationStore } from '../store/moderationStore';
import { useTaskStore } from '../store/taskStore';

const REASONS = [
  { key: 'spam', label: 'Spam' },
  { key: 'harassment', label: 'Belästigung / Mobbing' },
  { key: 'hate', label: 'Hassrede' },
  { key: 'sexual', label: 'Sexuelle Inhalte' },
  { key: 'violence', label: 'Gewalt / Bedrohung' },
  { key: 'other', label: 'Sonstiges' },
];

/**
 * Melden & Blockieren (App Store Guideline 1.2).
 *
 * Props:
 *   open, onClose
 *   target: { type: 'message' | 'group' | 'user', id, groupId?, label? }
 *   blockTarget?: { id, name, avatar_color?, avatar_url? } — Nutzer, der
 *     blockiert werden kann (bei Gruppen-Meldungen weglassen)
 *   onBlocked?(userId)
 *   onAdminDelete?() — nur fuer Gruppen-Owner/Admins: Nachricht fuer alle loeschen
 */
export default function ModerationSheet({ open, onClose, target, blockTarget, onBlocked, onAdminDelete }) {
  const addToast = useTaskStore((s) => s.addToast);
  const blockUser = useModerationStore((s) => s.blockUser);
  const [step, setStep] = useState(blockTarget ? 'menu' : 'report');
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setStep(blockTarget ? 'menu' : 'report');
      setReason('');
      setDetails('');
      setBusy(false);
      setError('');
    }
  // Nur beim Öffnen zurücksetzen – blockTarget ist pro Render ein neues Objekt.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const noun = target?.type === 'group' ? 'Gruppe' : target?.type === 'user' ? 'Nutzer' : 'Nachricht';

  const submitReport = async () => {
    if (!reason || busy || !target) return;
    setBusy(true);
    setError('');
    try {
      await api.reportContent({
        target_type: target.type,
        target_id: String(target.id),
        group_id: target.groupId != null ? String(target.groupId) : undefined,
        reason,
        details: details.trim() || undefined,
      });
      addToast('Danke für deine Meldung. Wir prüfen sie innerhalb von 24 Stunden.');
      if (blockTarget) {
        setStep('afterReport');
        setBusy(false);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err?.message || 'Meldung konnte nicht gesendet werden');
      setBusy(false);
    }
  };

  const confirmBlock = async () => {
    if (!blockTarget || busy) return;
    setBusy(true);
    setError('');
    try {
      await blockUser(blockTarget);
      addToast(`${blockTarget.name || 'Nutzer'} wurde blockiert`);
      onBlocked?.(blockTarget.id);
      onClose();
    } catch (err) {
      setError(err?.message || 'Blockieren fehlgeschlagen');
      setBusy(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-overlay dt-choice-overlay mod-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={busy ? undefined : onClose}
        >
          <motion.div
            className="dt-choice-sheet"
            role="dialog"
            aria-modal="true"
            initial={{ y: 40, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 40, opacity: 0, scale: 0.98 }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dt-choice-handle" aria-hidden="true" />

            {step === 'menu' && (
              <>
                <div className="dt-choice-header">
                  <h2 className="dt-choice-title">{noun} von {blockTarget?.name || 'Nutzer'}</h2>
                  {target?.label && <p className="dt-choice-task-title">„{target.label}"</p>}
                </div>
                <div className="dt-choice-actions">
                  <button type="button" className="dt-choice-btn" onClick={() => setStep('report')}>
                    <span className="dt-choice-btn-icon"><Flag size={20} /></span>
                    <span className="dt-choice-btn-content">
                      <span className="dt-choice-btn-label">{noun} melden</span>
                      <span className="dt-choice-btn-hint">Unangemessene Inhalte an das BeeQu-Team melden.</span>
                    </span>
                  </button>
                  <button type="button" className="dt-choice-btn dt-choice-btn-danger" onClick={() => setStep('block')}>
                    <span className="dt-choice-btn-icon"><Ban size={20} /></span>
                    <span className="dt-choice-btn-content">
                      <span className="dt-choice-btn-label">{blockTarget?.name || 'Nutzer'} blockieren</span>
                      <span className="dt-choice-btn-hint">Du siehst keine Nachrichten dieser Person mehr.</span>
                    </span>
                  </button>
                  {onAdminDelete && (
                    <button type="button" className="dt-choice-btn dt-choice-btn-danger" onClick={() => setStep('adminDelete')}>
                      <span className="dt-choice-btn-icon"><Trash2 size={20} /></span>
                      <span className="dt-choice-btn-content">
                        <span className="dt-choice-btn-label">Nachricht löschen</span>
                        <span className="dt-choice-btn-hint">Als Gruppen-Admin für alle Mitglieder entfernen.</span>
                      </span>
                    </button>
                  )}
                </div>
              </>
            )}

            {step === 'report' && (
              <>
                <div className="dt-choice-header">
                  <h2 className="dt-choice-title">{noun} melden</h2>
                  <p className="dt-choice-description">
                    Warum meldest du {target?.type === 'group' ? 'diese Gruppe' : target?.type === 'user' ? 'diesen Nutzer' : 'diese Nachricht'}?
                    Meldungen sind anonym und werden innerhalb von 24 Stunden geprüft.
                  </p>
                </div>
                <div className="mod-reasons" role="radiogroup" aria-label="Grund der Meldung">
                  {REASONS.map((r) => (
                    <button
                      key={r.key}
                      type="button"
                      role="radio"
                      aria-checked={reason === r.key}
                      className={`mod-reason ${reason === r.key ? 'active' : ''}`}
                      onClick={() => setReason(r.key)}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <div className="mod-details">
                  <textarea
                    value={details}
                    onChange={(e) => setDetails(e.target.value)}
                    placeholder="Weitere Details (optional)"
                    maxLength={2000}
                    rows={3}
                  />
                </div>
                <div className="dt-choice-actions">
                  <button
                    type="button"
                    className="mod-submit"
                    disabled={!reason || busy}
                    onClick={submitReport}
                  >
                    {busy ? <Loader2 size={18} className="spin" /> : <Flag size={18} />}
                    Meldung senden
                  </button>
                </div>
              </>
            )}

            {step === 'afterReport' && (
              <>
                <div className="dt-choice-header">
                  <h2 className="dt-choice-title">Danke für deine Meldung</h2>
                  <p className="dt-choice-description">
                    Möchtest du {blockTarget?.name || 'diese Person'} zusätzlich blockieren?
                    Du siehst dann keine Nachrichten mehr von ihr.
                  </p>
                </div>
                <div className="dt-choice-actions">
                  <button type="button" className="dt-choice-btn dt-choice-btn-danger" disabled={busy} onClick={confirmBlock}>
                    <span className="dt-choice-btn-icon"><Ban size={20} /></span>
                    <span className="dt-choice-btn-content">
                      <span className="dt-choice-btn-label">{blockTarget?.name || 'Nutzer'} blockieren</span>
                    </span>
                  </button>
                </div>
              </>
            )}

            {step === 'block' && (
              <>
                <div className="dt-choice-header">
                  <h2 className="dt-choice-title">{blockTarget?.name || 'Nutzer'} blockieren?</h2>
                  <p className="dt-choice-description">
                    Nachrichten dieser Person werden dir in allen Gruppen nicht mehr angezeigt.
                    Du kannst die Blockierung jederzeit im Profil unter „Blockierte Nutzer" aufheben.
                  </p>
                </div>
                <div className="dt-choice-actions">
                  <button type="button" className="dt-choice-btn dt-choice-btn-danger" disabled={busy} onClick={confirmBlock}>
                    <span className="dt-choice-btn-icon">{busy ? <Loader2 size={20} className="spin" /> : <Ban size={20} />}</span>
                    <span className="dt-choice-btn-content">
                      <span className="dt-choice-btn-label">Blockieren</span>
                    </span>
                  </button>
                </div>
              </>
            )}

            {step === 'adminDelete' && (
              <>
                <div className="dt-choice-header">
                  <h2 className="dt-choice-title">Nachricht löschen?</h2>
                  {target?.label && <p className="dt-choice-task-title">„{target.label}"</p>}
                  <p className="dt-choice-description">
                    Die Nachricht von {blockTarget?.name || 'diesem Mitglied'} wird für alle
                    Mitglieder der Gruppe entfernt. Das kann nicht rückgängig gemacht werden.
                  </p>
                </div>
                <div className="dt-choice-actions">
                  <button
                    type="button"
                    className="dt-choice-btn dt-choice-btn-danger"
                    onClick={() => { onAdminDelete?.(); onClose(); }}
                  >
                    <span className="dt-choice-btn-icon"><Trash2 size={20} /></span>
                    <span className="dt-choice-btn-content">
                      <span className="dt-choice-btn-label">Endgültig löschen</span>
                    </span>
                  </button>
                </div>
              </>
            )}

            {error && <p className="mod-error" role="alert">{error}</p>}

            <button type="button" className="dt-choice-cancel" onClick={onClose} disabled={busy}>
              {step === 'afterReport' ? 'Fertig' : 'Abbrechen'}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    getPortalRoot()
  );
}
