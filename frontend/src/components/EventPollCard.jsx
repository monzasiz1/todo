import { useState } from 'react';
import { BarChart3, Plus, Trash2, Check } from 'lucide-react';
import AvatarBadge from './AvatarBadge';
import './GuestAccess.css';

/**
 * "Umfrage zum Termin" wie bei WhatsApp: Frage, beliebige Antworten, alle
 * tippen ihre Wahl an und sehen Balken, Anzahl und (falls erlaubt) wer
 * abgestimmt hat. Rein darstellend – Mitglieder- und Gastansicht reichen
 * ihre eigenen Aktionen und Rechte herein.
 */
export default function EventPollCard({
  poll,
  busy = false,
  className = '',
  canVote = true,
  canDelete = () => false,
  onVote,
  onDelete,
  onAdd, // ohne onAdd kein Eingabefeld (z. B. Gaeste oder Hinzufuegen gesperrt)
  addPlaceholder = 'Antwort hinzufügen, z. B. Pizza',
}) {
  const [newLabel, setNewLabel] = useState('');
  const options = Array.isArray(poll?.options) ? poll.options : [];
  const voterCount = Number(poll?.voter_count) || 0;
  const multi = poll?.multi === true;
  const myVotes = options.filter((o) => o.mine).length;

  const submit = () => {
    const label = newLabel.trim();
    if (!label || !onAdd) return;
    setNewLabel('');
    onAdd(label);
  };

  const subtitle = [
    multi ? 'Mehrere Antworten möglich' : 'Eine Antwort wählen',
    voterCount === 1 ? '1 Person hat abgestimmt' : `${voterCount} Personen haben abgestimmt`,
  ].join(' · ');

  return (
    <div className={`task-detail-section rsvp-card ev-poll-card ${className}`.trim()}>
      <div className="rsvp-head">
        <span className="rsvp-head-ic ev-poll-ic" aria-hidden><BarChart3 size={15} /></span>
        <div className="rsvp-head-text">
          <strong className="ev-poll-question">{poll?.question || 'Umfrage'}</strong>
          <span>{subtitle}</span>
        </div>
        {myVotes > 0 && (
          <span className="rsvp-my-badge ev-poll-my-badge">
            <Check size={12} /> Abgestimmt
          </span>
        )}
      </div>

      {options.length === 0 ? (
        <div className="ev-poll-empty">
          {onAdd ? 'Noch keine Antworten – füge die erste hinzu.' : 'Noch keine Antworten.'}
        </div>
      ) : (
        <ul className="ev-poll-list" role={multi ? 'group' : 'radiogroup'} aria-label={poll?.question || 'Umfrage'}>
          {options.map((o) => {
            const pct = voterCount > 0 ? Math.round((o.count / voterCount) * 100) : 0;
            const voters = Array.isArray(o.voters) ? o.voters : [];
            return (
              <li key={o.id} className={`ev-poll-option${o.mine ? ' is-mine' : ''}`}>
                <button
                  type="button"
                  className="ev-poll-choice"
                  role={multi ? 'checkbox' : 'radio'}
                  aria-checked={o.mine === true}
                  disabled={!canVote || busy}
                  onClick={() => onVote?.(o, !o.mine)}
                >
                  <span className="ev-poll-bar" style={{ width: `${pct}%` }} aria-hidden />
                  <span className={`ev-poll-mark${multi ? ' is-multi' : ''}`} aria-hidden>
                    {o.mine && <Check size={12} strokeWidth={3} />}
                  </span>
                  <span className="ev-poll-label">{o.label}</span>
                  {voters.length > 0 && (
                    <span className="ev-poll-voters" aria-hidden>
                      {voters.slice(0, 3).map((v, i) => (
                        <AvatarBadge key={`${v.name}_${i}`} name={v.name} color={v.color} avatarUrl={v.avatar_url} size={18} />
                      ))}
                    </span>
                  )}
                  <span className="ev-poll-count">{o.count}</span>
                </button>
                {canDelete(o) && (
                  <button type="button" className="ga-icon-btn danger" title="Antwort löschen" aria-label="Antwort löschen"
                    disabled={busy} onClick={() => onDelete?.(o)}>
                    <Trash2 size={14} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {onAdd && (
        <div className="ev-items-add ev-poll-add">
          <input
            className="ga-input" value={newLabel} maxLength={120}
            placeholder={addPlaceholder}
            aria-label="Antwort hinzufügen"
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          />
          <button type="button" className="ev-items-add-btn ev-poll-add-btn" onClick={submit}
            disabled={busy || !newLabel.trim()} aria-label="Antwort hinzufügen">
            <Plus size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Stimme sofort lokal anwenden (vor der Server-Antwort). Einzelauswahl
 * nimmt die bisherige eigene Stimme weg, wie bei WhatsApp.
 */
export function applyPollVote(poll, option, vote, me) {
  if (!poll) return poll;
  const multi = poll.multi === true;
  const hadAny = (poll.options || []).some((o) => o.mine);
  const meVoter = me ? { ...me, is_me: true } : null;
  const withoutMe = (voters) => (voters || []).filter((v) => !v.is_me);
  const options = (poll.options || []).map((o) => {
    if (o.id === option.id) {
      if (vote && !o.mine) return { ...o, mine: true, count: o.count + 1, voters: meVoter ? [...withoutMe(o.voters), meVoter] : o.voters };
      if (!vote && o.mine) return { ...o, mine: false, count: Math.max(0, o.count - 1), voters: withoutMe(o.voters) };
      return o;
    }
    if (vote && !multi && o.mine) {
      return { ...o, mine: false, count: Math.max(0, o.count - 1), voters: withoutMe(o.voters) };
    }
    return o;
  });
  const hasAny = options.some((o) => o.mine);
  const voterCount = (Number(poll.voter_count) || 0) + (hasAny && !hadAny ? 1 : 0) - (!hasAny && hadAny ? 1 : 0);
  return { ...poll, options, voter_count: Math.max(0, voterCount) };
}
