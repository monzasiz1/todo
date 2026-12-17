import { useCallback, useEffect, useState } from 'react';
import { UserPlus, Users } from 'lucide-react';
import { api } from '../utils/api';
import { useTaskStore } from '../store/taskStore';
import AvatarBadge from './AvatarBadge';
import EventItemsCard from './EventItemsCard';
import './GuestAccess.css';

const RSVP_LABEL = { yes: 'Zugesagt', no: 'Abgesagt' };

/**
 * Erweiterung der Termin-Detailansicht:
 *  - Gaeste (ohne Account) in der Teilnehmeruebersicht, als Gast markiert
 *  - Einstieg "Gast einladen" fuer den Ersteller
 */
export default function EventGuestsSection({ taskId, isOwner, onInviteGuest, refreshKey = 0 }) {
  const [guests, setGuests] = useState([]);

  useEffect(() => {
    if (!taskId) return undefined;
    let alive = true;
    api.getTaskGuests(taskId)
      .then((g) => { if (alive) setGuests(Array.isArray(g?.guests) ? g.guests : []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [taskId, refreshKey]);

  return (
    <div className="task-detail-section ga-detail-section">
      <div className="task-detail-description-header">
        <Users size={16} /><span>Gäste</span>
        {isOwner && (
          <button type="button" className="ga-btn ga-btn-small ga-btn-ghost ga-header-action" onClick={onInviteGuest}>
            <UserPlus size={14} /> Gast einladen
          </button>
        )}
      </div>
      {guests.length === 0 ? (
        <div className="ga-muted ga-small">
          {isOwner ? 'Lade Personen ohne Account per Link ein – sie brauchen keine App.' : 'Keine Gäste eingeladen.'}
        </div>
      ) : (
        <div className="ga-guest-chips">
          {guests.map((g) => (
            <span key={g.key} className="ga-guest-chip">
              <AvatarBadge name={g.name} color={g.color} size={22} />
              <span>{g.name}</span>
              <span className="ga-guest-badge">Gast</span>
              {g.rsvp && <span className={`ga-rsvp ga-rsvp-${g.rsvp}`}>{RSVP_LABEL[g.rsvp]}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * "Aufgaben zum Termin" fuer registrierte Teilnehmer. Wie die Abstimmung
 * optional: erscheint nur, wenn sie fuer den Termin aktiviert wurde
 * (Schalter beim Erstellen/Bearbeiten). Meldet den Zustand nach oben, damit
 * der Bearbeiten-Dialog den Schalter korrekt vorbelegt.
 */
export function EventItemsSection({ taskId, isOwner, refreshKey = 0, onEnabledChange, className = '' }) {
  const addToast = useTaskStore((s) => s.addToast);
  const [state, setState] = useState({ enabled: false, items: [] });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!taskId) return;
    try {
      const res = await api.getEventItems(taskId);
      const enabled = res?.enabled === true;
      setState({ enabled, items: Array.isArray(res?.items) ? res.items : [] });
      onEnabledChange?.(enabled);
    } catch {
      // Funktion nicht verfuegbar: Karte bleibt ausgeblendet
    }
  }, [taskId, onEnabledChange]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const run = async (fn, fallbackMsg) => {
    setBusy(true);
    try {
      const res = await fn();
      if (Array.isArray(res?.items)) setState((s) => ({ ...s, items: res.items }));
    } catch (err) {
      addToast?.(err?.message || fallbackMsg);
      load();
    } finally {
      setBusy(false);
    }
  };

  if (!state.enabled) return null;

  return (
    <EventItemsCard
      className={className}
      items={state.items}
      busy={busy}
      canClaim
      canCheck={(it) => it.is_mine || isOwner}
      canRelease={(it) => it.is_mine || isOwner}
      canDelete={(it) => it.can_delete === true}
      onToggleDone={(it) => run(() => api.updateEventItem(it.id, { done: !it.done }), 'Konnte nicht gespeichert werden')}
      onClaim={(it) => run(() => api.updateEventItem(it.id, { claim: true }), 'Konnte nicht übernommen werden')}
      onRelease={(it) => run(() => api.updateEventItem(it.id, { claim: false }), 'Konnte nicht gespeichert werden')}
      onDelete={(it) => run(() => api.deleteEventItem(it.id), 'Konnte nicht gelöscht werden')}
      onAdd={(title) => run(() => api.addEventItem(taskId, title), 'Aufgabe konnte nicht angelegt werden')}
    />
  );
}
