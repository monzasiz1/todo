import { createPortal } from 'react-dom';
import { getPortalRoot } from '../utils/portalRoot';
import { motion, AnimatePresence } from 'framer-motion';
import { Trash2, EyeOff, AlertTriangle, Repeat } from 'lucide-react';

/**
 * Native-app feeling delete-choice dialog.
 * Bottom-sheet on mobile, centered card on desktop.
 *
 * Props:
 *   open: boolean
 *   onClose(): void
 *   onFullDelete(): void
 *   onDismiss(): void
 *   taskTitle?: string
 *   taskType?: 'task' | 'event'
 *   canFullDelete?: boolean
 *   isOwner?: boolean
 *   isRecurringOccurrence?: boolean  virtuelles Serien-Vorkommen
 *   isRecurring?: boolean            gehoert zu einer Serie (egal welches Vorkommen)
 *   isSeriesTemplate?: boolean       der erste/urspruengliche Eintrag der Serie
 *   recurrenceLabel?: string         z. B. "Wöchentlich"
 *   onSeriesDelete?(): void          ganze Serie fuer alle loeschen
 *   onSeriesDismiss?(): void         ganze Serie aus dem eigenen Kalender entfernen
 */
export default function DeleteTaskChoiceModal({
  open,
  onClose,
  onFullDelete,
  onDismiss,
  taskTitle,
  taskType,
  canFullDelete = true,
  isOwner = false,
  isRecurringOccurrence = false,
  isRecurring = false,
  isSeriesTemplate = false,
  recurrenceLabel = '',
  onSeriesDelete,
  onSeriesDismiss,
}) {
  const isEvent = taskType === 'event';
  const nounAcc = isEvent ? 'den Termin' : 'die Aufgabe';
  const heading = isRecurring
    ? (isEvent ? 'Wiederkehrenden Termin entfernen' : 'Wiederkehrende Aufgabe entfernen')
    : (isEvent ? 'Termin entfernen' : 'Aufgabe entfernen');
  const hasSeriesActions = isRecurring && (onSeriesDelete || onSeriesDismiss);
  // Die Vorlage IST die Serie: einzelnes Entfernen wuerde ohnehin die ganze
  // Serie treffen — deshalb dort nur die Serien-Aktionen anbieten.
  const showSingleActions = !(hasSeriesActions && isSeriesTemplate);
  const singleIsOccurrence = isRecurring && !isSeriesTemplate;

  const description = (() => {
    if (hasSeriesActions) {
      if (isSeriesTemplate) {
        return `Das ist der erste Eintrag einer Serie${recurrenceLabel ? ` (${recurrenceLabel})` : ''}. Du kannst die ganze Serie entfernen.`;
      }
      return canFullDelete
        ? 'Entferne nur dieses Vorkommen oder gleich die ganze Serie — inklusive des ersten Eintrags.'
        : 'Entferne nur dieses Vorkommen oder die ganze Serie aus deinem Kalender.';
    }
    if (!canFullDelete) return `Du kannst ${nounAcc} aus deinem Kalender entfernen.`;
    if (!isOwner) return `Als Gruppen-Admin kannst du wählen, wie ${nounAcc} entfernt werden soll.`;
    return isRecurringOccurrence
      ? 'Du kannst dieses Serien-Vorkommen für alle löschen oder nur aus deinem eigenen Kalender entfernen. Die übrigen Termine der Serie bleiben bestehen.'
      : `Du kannst ${nounAcc} komplett löschen oder nur aus deinem eigenen Kalender entfernen.`;
  })();

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-overlay dt-choice-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
        >
          <motion.div
            className="dt-choice-sheet"
            initial={{ y: 40, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 40, opacity: 0, scale: 0.98 }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            dragMomentum={false}
            onDragEnd={(_, info) => {
              if (info.offset.y > 120 || info.velocity.y > 600) onClose();
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dt-choice-handle" aria-hidden="true" />

            <div className="dt-choice-header">
              <h2 className="dt-choice-title">{heading}</h2>
              {taskTitle && (
                <p className="dt-choice-task-title">„{taskTitle}"</p>
              )}
              <p className="dt-choice-description">{description}</p>
            </div>

            <div className="dt-choice-actions">
              {showSingleActions && hasSeriesActions && (
                <p className="dt-choice-group-label">Nur dieses Vorkommen</p>
              )}
              {showSingleActions && (
                <button
                  type="button"
                  className="dt-choice-btn dt-choice-btn-secondary"
                  onClick={() => { onDismiss(); onClose(); }}
                >
                  <span className="dt-choice-btn-icon">
                    <EyeOff size={20} />
                  </span>
                  <span className="dt-choice-btn-content">
                    <span className="dt-choice-btn-label">
                      {singleIsOccurrence ? 'Dieses Vorkommen aus meinem Kalender entfernen' : 'Aus meinem Kalender entfernen'}
                    </span>
                    <span className="dt-choice-btn-hint">
                      {isEvent ? 'Der Termin bleibt' : 'Die Aufgabe bleibt'} für alle anderen sichtbar.
                      Du kannst sie später wiederherstellen.
                    </span>
                  </span>
                </button>
              )}

              {showSingleActions && canFullDelete && (
                <button
                  type="button"
                  className="dt-choice-btn dt-choice-btn-danger"
                  onClick={() => { onFullDelete(); onClose(); }}
                >
                  <span className="dt-choice-btn-icon">
                    <Trash2 size={20} />
                  </span>
                  <span className="dt-choice-btn-content">
                    <span className="dt-choice-btn-label">
                      {singleIsOccurrence || isRecurringOccurrence
                        ? 'Dieses Vorkommen für alle löschen'
                        : (isEvent ? 'Termin komplett löschen' : 'Aufgabe komplett löschen')}
                    </span>
                    <span className="dt-choice-btn-hint">
                      <AlertTriangle size={12} aria-hidden="true" />
                      {singleIsOccurrence || isRecurringOccurrence
                        ? 'Nur dieses Datum wird für alle aus der Serie entfernt.'
                        : 'Endgültig — auch für alle anderen Mitglieder entfernt.'}
                    </span>
                  </span>
                </button>
              )}

              {hasSeriesActions && (
                <p className="dt-choice-group-label">
                  <Repeat size={12} aria-hidden="true" />
                  Ganze Serie{recurrenceLabel ? ` · ${recurrenceLabel}` : ''}
                </p>
              )}
              {hasSeriesActions && onSeriesDismiss && (
                <button
                  type="button"
                  className="dt-choice-btn dt-choice-btn-secondary"
                  onClick={() => { onSeriesDismiss(); onClose(); }}
                >
                  <span className="dt-choice-btn-icon">
                    <EyeOff size={20} />
                  </span>
                  <span className="dt-choice-btn-content">
                    <span className="dt-choice-btn-label">Ganze Serie aus meinem Kalender entfernen</span>
                    <span className="dt-choice-btn-hint">
                      Alle Vorkommen verschwinden nur bei dir. Für andere bleibt die Serie bestehen.
                    </span>
                  </span>
                </button>
              )}
              {hasSeriesActions && canFullDelete && onSeriesDelete && (
                <button
                  type="button"
                  className="dt-choice-btn dt-choice-btn-danger"
                  onClick={() => { onSeriesDelete(); onClose(); }}
                >
                  <span className="dt-choice-btn-icon">
                    <Trash2 size={20} />
                  </span>
                  <span className="dt-choice-btn-content">
                    <span className="dt-choice-btn-label">Ganze Serie löschen</span>
                    <span className="dt-choice-btn-hint">
                      <AlertTriangle size={12} aria-hidden="true" />
                      Alle Vorkommen inkl. des ersten Eintrags — endgültig, für alle.
                    </span>
                  </span>
                </button>
              )}
            </div>

            <button type="button" className="dt-choice-cancel" onClick={onClose}>
              Abbrechen
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    getPortalRoot()
  );
}
