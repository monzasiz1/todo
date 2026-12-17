import { useCallback, useEffect, useState } from 'react';
import { UserPlus, ListChecks, Plus, Trash2, CheckCircle2, Circle, Hand, Undo2, Users } from 'lucide-react';
import { api } from '../utils/api';
import { useTaskStore } from '../store/taskStore';
import AvatarBadge from './AvatarBadge';
import './GuestAccess.css';

const RSVP_LABEL = { yes: 'Zugesagt', no: 'Abgesagt' };

/**
 * Erweiterung der Termin-Detailansicht:
 *  - Gaeste (ohne Account) in der Teilnehmeruebersicht, als Gast markiert
 *  - "Aufgaben zum Termin": Mitglieder und Gaeste koennen sie uebernehmen
 *  - Einstieg "Gast einladen" fuer den Ersteller
 */
export default function EventGuestsSection({ taskId, isOwner, onInviteGuest, refreshKey = 0 }) {
  const addToast = useTaskStore((s) => s.addToast);
  const [guests, setGuests] = useState([]);
  const [items, setItems] = useState([]);
  const [newTitle, setNewTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!taskId) return;
    const [g, it] = await Promise.allSettled([api.getTaskGuests(taskId), api.getEventItems(taskId)]);
    if (g.status === 'fulfilled') setGuests(Array.isArray(g.value?.guests) ? g.value.guests : []);
    if (it.status === 'fulfilled') setItems(Array.isArray(it.value?.items) ? it.value.items : []);
  }, [taskId]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const run = async (fn, fallbackMsg) => {
    setBusy(true);
    try {
      const res = await fn();
      if (Array.isArray(res?.items)) setItems(res.items);
    } catch (err) {
      addToast?.(err?.message || fallbackMsg);
      load();
    } finally {
      setBusy(false);
    }
  };

  const addItem = () => {
    const title = newTitle.trim();
    if (!title) return;
    setNewTitle('');
    run(() => api.addEventItem(taskId, title), 'Aufgabe konnte nicht angelegt werden');
  };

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

      <div className="task-detail-description-header ga-subheader">
        <ListChecks size={16} /><span>Aufgaben zum Termin</span>
      </div>
      {items.length > 0 && (
        <ul className="ga-items">
          {items.map((it) => {
            const canCheck = it.is_mine || isOwner;
            return (
              <li key={it.id} className={`ga-item${it.done ? ' done' : ''}`}>
                <button
                  type="button" className="ga-item-check" disabled={!canCheck || busy}
                  title={canCheck ? (it.done ? 'Wieder öffnen' : 'Erledigt') : 'Nur die zuständige Person kann abhaken'}
                  onClick={() => run(() => api.updateEventItem(it.id, { done: !it.done }), 'Konnte nicht gespeichert werden')}
                >
                  {it.done ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                </button>
                <span className="ga-item-title">{it.title}</span>
                {it.assignee ? (
                  <span className="ga-item-assignee">
                    <AvatarBadge name={it.assignee.name} color={it.assignee.color} size={18} />
                    {it.is_mine ? 'Du' : it.assignee.name}
                    {it.assignee.is_guest && <span className="ga-guest-badge">Gast</span>}
                  </span>
                ) : (
                  <button type="button" className="ga-btn ga-btn-small ga-btn-ghost" disabled={busy}
                    onClick={() => run(() => api.updateEventItem(it.id, { claim: true }), 'Konnte nicht übernommen werden')}>
                    <Hand size={13} /> Übernehmen
                  </button>
                )}
                {it.assignee && (it.is_mine || isOwner) && (
                  <button type="button" className="ga-icon-btn" title="Abgeben" aria-label="Abgeben" disabled={busy}
                    onClick={() => run(() => api.updateEventItem(it.id, { claim: false }), 'Konnte nicht gespeichert werden')}>
                    <Undo2 size={14} />
                  </button>
                )}
                {it.can_delete && (
                  <button type="button" className="ga-icon-btn danger" title="Löschen" aria-label="Löschen" disabled={busy}
                    onClick={() => run(() => api.deleteEventItem(it.id), 'Konnte nicht gelöscht werden')}>
                    <Trash2 size={14} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="ga-item-add">
        <input
          className="ga-input" value={newTitle} maxLength={200}
          placeholder="z. B. Kuchen mitbringen"
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') addItem(); }}
        />
        <button type="button" className="ga-btn ga-btn-small ga-btn-primary" onClick={addItem} disabled={busy || !newTitle.trim()}>
          <Plus size={14} /> Hinzufügen
        </button>
      </div>
    </div>
  );
}
