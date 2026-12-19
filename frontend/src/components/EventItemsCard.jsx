import { useState } from 'react';
import { ListChecks, Plus, Trash2, CheckCircle2, Circle, Hand, Undo2 } from 'lucide-react';
import AvatarBadge from './AvatarBadge';
import './GuestAccess.css';

/**
 * "Aufgaben zum Termin" als Karte im Stil der Abstimmung (rsvp-card):
 * Kopf mit Status, Fortschrittsbalken (erledigt / uebernommen / offen) und
 * die Liste zum Uebernehmen. Rein darstellend – Mitglieder-Ansicht und
 * Gastansicht reichen ihre eigenen Aktionen und Rechte herein.
 */
export default function EventItemsCard({
  items = [],
  busy = false,
  className = '',
  canClaim = true,
  canCheck = () => false,
  canRelease = () => false,
  canDelete = () => false,
  onToggleDone,
  onClaim,
  onRelease,
  onDelete,
  onAdd, // ohne onAdd kein Eingabefeld (Ergaenzen nicht erlaubt)
  addPlaceholder = 'Neue Aufgabe, z. B. Kuchen',
}) {
  const [newTitle, setNewTitle] = useState('');

  const total = items.length;
  const done = items.filter((it) => it.done).length;
  const claimed = items.filter((it) => it.assignee).length;
  const mine = items.filter((it) => it.is_mine).length;
  const open = total - claimed;
  const pct = (n) => (total > 0 ? `${(n / total) * 100}%` : '0%');

  const submit = () => {
    const title = newTitle.trim();
    if (!title || !onAdd) return;
    setNewTitle('');
    onAdd(title);
  };

  return (
    <div className={`task-detail-section rsvp-card ev-items-card ${className}`.trim()}>
      <div className="rsvp-head">
        <span className="rsvp-head-ic ev-items-ic" aria-hidden><ListChecks size={15} /></span>
        <div className="rsvp-head-text">
          <strong>Aufgaben</strong>
          <span>
            {total === 0
              ? 'Noch keine Aufgaben'
              : `${claimed} von ${total} übernommen · ${done} erledigt`}
          </span>
        </div>
        {mine > 0 && (
          <span className="rsvp-my-badge ev-items-my-badge">
            <Hand size={12} /> {mine === 1 ? '1 von dir' : `${mine} von dir`}
          </span>
        )}
      </div>

      {total > 0 && (
        <div className="rsvp-bar" role="img" aria-label={`${done} erledigt, ${claimed - done} übernommen, ${open} offen`}>
          <span className="rsvp-bar-yes" style={{ width: pct(done) }} />
          <span className="ev-items-bar-claimed" style={{ width: pct(claimed - done) }} />
        </div>
      )}

      {total > 0 && (
        <ul className="ev-items-list">
          {items.map((it) => {
            const checkable = canCheck(it);
            return (
              <li key={it.id} className={`ev-item${it.done ? ' is-done' : ''}${it.is_mine ? ' is-mine' : ''}`}>
                <button
                  type="button" className="ev-item-check" disabled={!checkable || busy}
                  aria-label={it.done ? 'Wieder öffnen' : 'Als erledigt markieren'}
                  title={checkable ? (it.done ? 'Wieder öffnen' : 'Erledigt') : 'Nur die zuständige Person kann abhaken'}
                  onClick={() => onToggleDone?.(it)}
                >
                  {it.done ? <CheckCircle2 size={19} /> : <Circle size={19} />}
                </button>
                <span className="ev-item-title">{it.title}</span>
                {it.assignee ? (
                  <span className="ev-item-assignee">
                    <AvatarBadge name={it.assignee.name} color={it.assignee.color} avatarUrl={it.assignee.avatar_url} size={20} />
                    <span>{it.is_mine ? 'Du' : it.assignee.name}</span>
                    {it.assignee.is_guest && !it.is_mine && <span className="ga-guest-badge">Gast</span>}
                  </span>
                ) : canClaim ? (
                  <button type="button" className="ev-item-claim" disabled={busy} onClick={() => onClaim?.(it)}>
                    <Hand size={13} /> Übernehmen
                  </button>
                ) : (
                  <span className="ev-item-open">offen</span>
                )}
                {it.assignee && canRelease(it) && (
                  <button type="button" className="ga-icon-btn" title="Abgeben" aria-label="Abgeben" disabled={busy}
                    onClick={() => onRelease?.(it)}>
                    <Undo2 size={14} />
                  </button>
                )}
                {canDelete(it) && (
                  <button type="button" className="ga-icon-btn danger" title="Löschen" aria-label="Löschen" disabled={busy}
                    onClick={() => onDelete?.(it)}>
                    <Trash2 size={14} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {onAdd && (
        <div className="ev-items-add">
          <input
            className="ga-input" value={newTitle} maxLength={200}
            placeholder={addPlaceholder}
            aria-label="Neue Aufgabe"
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          />
          <button type="button" className="ev-items-add-btn" onClick={submit} disabled={busy || !newTitle.trim()} aria-label="Aufgabe hinzufügen">
            <Plus size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
