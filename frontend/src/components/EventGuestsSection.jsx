import { useCallback, useEffect, useRef, useState } from 'react';
import { UserPlus, Users } from 'lucide-react';
import { api } from '../utils/api';
import { useTaskStore } from '../store/taskStore';
import { useAuthStore } from '../store/authStore';
import AvatarBadge from './AvatarBadge';
import EventItemsCard from './EventItemsCard';
import EventPollCard, { applyPollVote } from './EventPollCard';
import './GuestAccess.css';

/**
 * Erweiterung der Termin-Detailansicht:
 *  - Gaeste (ohne Account) in der Teilnehmeruebersicht, als Gast markiert
 *  - Einstieg "Gast einladen" fuer den Ersteller
 */
export default function EventGuestsSection({ taskId, isOwner, onInviteGuest, refreshKey = 0, hideWhenEmpty = false }) {
  const [guests, setGuests] = useState([]);

  useEffect(() => {
    if (!taskId) return undefined;
    let alive = true;
    api.getTaskGuests(taskId)
      .then((g) => { if (alive) setGuests(Array.isArray(g?.guests) ? g.guests : []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [taskId, refreshKey]);

  // Zu-/Absagen stehen in der Abstimmung, nicht hier.
  const subtitle = guests.length === 0
    ? 'Ohne Account, nur per Link'
    : `${guests.length === 1 ? '1 Gast' : `${guests.length} Gäste`} eingeladen`;

  // Bei Aufgaben nur zeigen, wenn wirklich Gaeste da sind (Einladen ueber das Menue)
  if (hideWhenEmpty && guests.length === 0) return null;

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
            ? 'Lade Familie oder Freunde ohne Account per Link ein – sie brauchen keine App.'
            : 'Hierzu wurden keine Gäste eingeladen.'}
        </div>
      ) : (
        <ul className="ev-guests-list">
          {guests.map((g) => (
            <li key={g.key} className="ev-guest-row">
              <AvatarBadge name={g.name} color={g.color} size={30} />
              <div className="ev-guest-text">
                <span className="ev-guest-name">{g.name}</span>
                <span className="ev-guest-sub">Per Link eingeladen</span>
              </div>
              <span className="ga-guest-badge">Gast</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Letzter bekannter Stand je Termin: beim erneuten Oeffnen sofort sichtbar,
// aktualisiert wird still im Hintergrund.
const itemsCache = new Map();
const pollCache = new Map();

/**
 * "Umfrage zum Termin" fuer registrierte Teilnehmer (wie bei WhatsApp).
 * Optional: erscheint nur, wenn sie fuer den Termin aktiviert wurde.
 * Abstimmen zeigt sofort an, der Server bestaetigt im Hintergrund.
 */
export function EventPollSection({ taskId, enabledHint, refreshKey = 0, onEnabledChange, className = '' }) {
  const addToast = useTaskStore((s) => s.addToast);
  const me = useAuthStore((s) => s.user);
  const cacheKey = String(taskId || '');
  const [poll, setPoll] = useState(() => pollCache.get(cacheKey) || { enabled: enabledHint === true, options: [] });
  const versionRef = useRef(0);
  const pendingRef = useRef(0);

  useEffect(() => {
    setPoll(pollCache.get(cacheKey) || { enabled: enabledHint === true, options: [] });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  const commit = useCallback((next) => {
    pollCache.set(cacheKey, next);
    setPoll(next);
  }, [cacheKey]);

  const load = useCallback(async () => {
    if (!taskId || pendingRef.current > 0) return;
    const startedAt = versionRef.current;
    try {
      const res = await api.getEventPoll(taskId);
      if (versionRef.current !== startedAt || pendingRef.current > 0) return;
      commit(res || { enabled: false, options: [] });
      onEnabledChange?.(res?.enabled === true);
    } catch {
      // Netzfehler: bisherigen Stand stehen lassen
    }
  }, [taskId, onEnabledChange, commit]);

  useEffect(() => { load(); }, [load, refreshKey]);

  // Aenderungen sofort anzeigen, an den Server aber nacheinander senden.
  // Eine Server-Antwort uebernimmt nur die letzte Anfrage, sonst wuerde ein
  // schnelles Umklicken von einer verspaeteten Antwort zurueckgesetzt.
  const queueRef = useRef(Promise.resolve());
  const run = (optimistic, fn, fallbackMsg) => {
    versionRef.current += 1;
    pendingRef.current += 1;
    if (optimistic) setPoll((p) => { const n = optimistic(p); pollCache.set(cacheKey, n); return n; });
    const job = queueRef.current.then(async () => {
      let failed = false;
      try {
        const res = await fn();
        versionRef.current += 1;
        if (pendingRef.current === 1 && res && Array.isArray(res.options)) commit(res);
      } catch (err) {
        failed = true;
        addToast?.(err?.message || fallbackMsg, 'error');
      } finally {
        pendingRef.current -= 1;
      }
      if (failed) load();
    });
    queueRef.current = job.catch(() => {});
    return job;
  };

  if (!poll?.enabled) return null;

  const meVoter = me
    ? { name: me.name, color: me.avatar_color || '#007AFF', avatar_url: me.avatar_url || null, is_guest: false }
    : null;

  return (
    <EventPollCard
      className={className}
      poll={poll}
      canDelete={(o) => o.can_delete === true}
      addPlaceholder={poll.can_manage && poll.allow_add === false
        ? 'Antwort hinzufügen (nur Organisatoren)'
        : undefined}
      onVote={(o, vote) => String(o.id).startsWith('tmp_') ? undefined : run(
        (p) => applyPollVote(p, o, vote, meVoter),
        () => api.voteEventPoll(o.id, vote),
        'Stimme konnte nicht gespeichert werden',
      )}
      onDelete={(o) => {
        if (!window.confirm(`Antwort „${o.label}“ löschen? Die Stimmen dafür gehen verloren.`)) return;
        run(
          (p) => ({ ...p, options: (p.options || []).filter((x) => x.id !== o.id) }),
          () => api.deleteEventPollOption(o.id),
          'Antwort konnte nicht gelöscht werden',
        );
      }}
      onAdd={poll.can_add ? (label) => run(
        (p) => ({ ...p, options: [...(p.options || []), { id: `tmp_${Date.now()}`, label, count: 0, mine: false, voters: [], can_delete: false }] }),
        () => api.addEventPollOption(taskId, label),
        'Antwort konnte nicht hinzugefügt werden',
      ) : undefined}
    />
  );
}

/**
 * "Aufgaben zum Termin" fuer registrierte Teilnehmer. Wie die Abstimmung
 * optional: erscheint nur, wenn sie fuer den Termin aktiviert wurde
 * (Schalter beim Erstellen/Bearbeiten). Meldet den Zustand nach oben, damit
 * der Bearbeiten-Dialog den Schalter korrekt vorbelegt.
 */
export function EventItemsSection({ taskId, isOwner, enabledHint, refreshKey = 0, onEnabledChange, className = '' }) {
  const addToast = useTaskStore((s) => s.addToast);
  const me = useAuthStore((s) => s.user);
  const cacheKey = String(taskId || '');
  const [state, setState] = useState(() => itemsCache.get(cacheKey)
    || { enabled: enabledHint === true, items: [] });
  const versionRef = useRef(0);
  const pendingRef = useRef(0);

  // Anderer Termin: sofort dessen bekannten Stand zeigen
  useEffect(() => {
    setState(itemsCache.get(cacheKey) || { enabled: enabledHint === true, items: [] });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  const commit = useCallback((next) => {
    itemsCache.set(cacheKey, next);
    setState(next);
  }, [cacheKey]);

  const load = useCallback(async () => {
    if (!taskId || pendingRef.current > 0) return;
    const startedAt = versionRef.current;
    try {
      const res = await api.getEventItems(taskId);
      // Waehrend des Ladens geaendert? Dann gilt der neuere lokale Stand.
      if (versionRef.current !== startedAt || pendingRef.current > 0) return;
      const enabled = res?.enabled === true;
      commit({
        enabled,
        items: Array.isArray(res?.items) ? res.items : [],
        can_add: res?.can_add !== false,
        can_manage: res?.can_manage === true,
        allow_add: res?.allow_add !== false,
      });
      onEnabledChange?.(enabled);
    } catch {
      // Netzfehler: bisherigen Stand stehen lassen (nicht ausblenden)
    }
  }, [taskId, onEnabledChange, commit]);

  useEffect(() => { load(); }, [load, refreshKey]);

  // Sofort anzeigen, Server bestaetigt im Hintergrund.
  const run = async (optimistic, fn, fallbackMsg) => {
    versionRef.current += 1;
    pendingRef.current += 1;
    if (optimistic) setState((s) => { const n = { ...s, items: optimistic(s.items) }; itemsCache.set(cacheKey, n); return n; });
    let failed = false;
    try {
      const res = await fn();
      versionRef.current += 1;
      if (Array.isArray(res?.items)) setState((s) => { const n = { ...s, items: res.items }; itemsCache.set(cacheKey, n); return n; });
    } catch (err) {
      failed = true;
      addToast?.(err?.message || fallbackMsg);
    } finally {
      pendingRef.current -= 1;
    }
    if (failed) load(); // echten Stand wiederherstellen
  };

  const patch = (it, change) => (items) => items.map((x) => (x.id === it.id ? { ...x, ...change } : x));
  const myAssignee = me ? { name: me.name, color: me.avatar_color || '#007AFF', avatar_url: me.avatar_url || null, is_guest: false } : null;

  if (!state.enabled) return null;

  return (
    <EventItemsCard
      className={className}
      items={state.items}
      busy={false}
      canClaim
      canCheck={(it) => it.is_mine || isOwner}
      canRelease={(it) => it.is_mine || isOwner}
      canDelete={(it) => it.can_delete === true}
      onToggleDone={(it) => run(patch(it, { done: !it.done }), () => api.updateEventItem(it.id, { done: !it.done }), 'Konnte nicht gespeichert werden')}
      onClaim={(it) => run(patch(it, { assignee: myAssignee, is_mine: true }), () => api.updateEventItem(it.id, { claim: true }), 'Konnte nicht übernommen werden')}
      onRelease={(it) => run(patch(it, { assignee: null, is_mine: false, done: false }), () => api.updateEventItem(it.id, { claim: false }), 'Konnte nicht gespeichert werden')}
      onDelete={(it) => run((items) => items.filter((x) => x.id !== it.id), () => api.deleteEventItem(it.id), 'Konnte nicht gelöscht werden')}
      addPlaceholder={state.can_manage && state.allow_add === false ? 'Neue Aufgabe (nur Organisatoren)' : undefined}
      onAdd={state.can_add === false ? undefined : (title) => run(
        (items) => [...items, { id: `tmp_${Date.now()}`, title, done: false, assignee: null, is_mine: false, can_delete: false }],
        () => api.addEventItem(taskId, title),
        'Aufgabe konnte nicht angelegt werden',
      )}
    />
  );
}
