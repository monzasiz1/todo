import { useCallback, useEffect, useState } from 'react';
import { UserPlus, Users, ThumbsUp, ThumbsDown, Clock } from 'lucide-react';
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

  const yes = guests.filter((g) => g.rsvp === 'yes').length;
  const no = guests.filter((g) => g.rsvp === 'no').length;
  const subtitle = guests.length === 0
    ? 'Ohne Account, nur per Link'
    : [
      guests.length === 1 ? '1 Gast' : `${guests.length} Gäste`,
      yes ? `${yes} zugesagt` : null,
      no ? `${no} abgesagt` : null,
    ].filter(Boolean).join(' · ');

  // Karte im Stil von Abstimmung und Aufgaben (rsvp-card)
  return (
    <div className="task-detail-section rsvp-card ev-guests-card">
      <div className="rsvp-head">
        <span className="rsvp-head-ic ev-guests-ic" aria-hidden><Users size={15} /></span>
        <div className="rsvp-head-text">
          <strong>Gäste</strong>
          <span>{subtitle}</span>
        </div>
        {isOwner && (
          <button type="button" className="ev-guests-invite" onClick={onInviteGuest}>
            <UserPlus size={13} /> Einladen
          </button>
        )}
      </div>

      {guests.length === 0 ? (
        <div className="ev-guests-empty">
          {isOwner
            ? 'Lade Familie oder Freunde ohne Account per Link ein – sie brauchen keine App und können zu- oder absagen.'
            : 'Zu diesem Termin wurden keine Gäste eingeladen.'}
        </div>
      ) : (
        <ul className="ev-guests-list">
          {guests.map((g) => {
            const RsvpIcon = g.rsvp === 'yes' ? ThumbsUp : g.rsvp === 'no' ? ThumbsDown : Clock;
            return (
              <li key={g.key} className="ev-guest-row">
                <AvatarBadge name={g.name} color={g.color} size={30} />
                <div className="ev-guest-text">
                  <span className="ev-guest-name">{g.name}</span>
                  <span className="ev-guest-sub">Gast ohne Account</span>
                </div>
                <span className={`ev-guest-rsvp is-${g.rsvp || 'open'}`}>
                  <RsvpIcon size={11} /> {g.rsvp ? RSVP_LABEL[g.rsvp] : 'Offen'}
                </span>
              </li>
            );
          })}
        </ul>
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
