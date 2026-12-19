import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import {
  CalendarDays, Calendar, CalendarCheck, ListChecks, Clock, MapPin, Users, ThumbsUp, ThumbsDown, MessageCircle, Send, Trash2,
  StickyNote, Paperclip, Download, Pencil, UserPlus, UserRound, ExternalLink, FileText, CheckCircle2, X,
  Copy, Check, Share2, LogOut, ShieldCheck, Sparkles, ChevronDown,
} from 'lucide-react';
import {
  guestApi, loadGuestSession, saveGuestSession, clearGuestSession, guestFileUrl,
} from '../utils/guestApi';
import { getPublicAppOrigin } from '../utils/api';
import { GUEST_DURATIONS, formatRemaining, buildGuestInviteText } from '../lib/guestAccess';
import AvatarBadge from '../components/AvatarBadge';
import EventItemsCard from '../components/EventItemsCard';
import EventPollCard, { applyPollVote } from '../components/EventPollCard';
import PeekingBuddies from '../components/PeekingBuddies';
import AttachmentViewer from '../components/AttachmentViewer';
import '../components/GuestAccess.css';

const APP_NAME = 'BeeQu';
const EVENT_COLOR = '#007AFF';
const MOBILE_QUERY = '(max-width: 1024px)'; // gleiche Grenze wie TaskDetailModal
const DURATION_MS = { '24h': 864e5, '3d': 3 * 864e5, '7d': 7 * 864e5, '14d': 14 * 864e5, '30d': 30 * 864e5 };

// Breite Bildschirme: rechte Seite zweispaltig, damit nicht alles untereinander steht
const WIDE_QUERY = '(min-width: 1280px)';

function useMediaQuery(query) {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (e) => setMatches(e.matches);
    setMatches(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

function useIsMobile() {
  return useMediaQuery(MOBILE_QUERY);
}

// Verteilt Karten (in Reihenfolge) auf zwei Spalten: jede Karte kommt in die
// Spalte, die nach geschaetzter Hoehe gerade kuerzer ist (einfaches Mauerwerk).
function splitIntoColumns(cards) {
  const cols = [[], []];
  const heights = [0, 0];
  cards.forEach((c) => {
    const i = heights[0] <= heights[1] ? 0 : 1;
    cols[i].push(c.node);
    heights[i] += c.weight;
  });
  return cols;
}

function formatDate(date) {
  if (!date) return null;
  try { return format(parseISO(String(date).slice(0, 10)), 'EEEE, d. MMMM yyyy', { locale: de }); } catch { return null; }
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Gaeste-Seiten sollen nicht indexiert werden und den Token nicht per Referer weitergeben.
function usePrivatePageMeta(title) {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = title ? `${title} · Gastzugang` : `Gastzugang · ${APP_NAME}`;
    const metas = [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']].map(([name, content]) => {
      const el = document.createElement('meta');
      el.setAttribute('name', name);
      el.setAttribute('content', content);
      document.head.appendChild(el);
      return el;
    });
    return () => { document.title = prevTitle; metas.forEach((el) => el.remove()); };
  }, [title]);
}

// "Weitere Gaeste einladen" als Karte im Stil von Abstimmung/Aufgaben.
function GuestInviteBox({ guestToken, title, guestName, myExpiresAt }) {
  // Ein weitergeladener Gast kann nie laenger bleiben als der einladende Gast:
  // nur Laufzeiten anbieten, die vor dem eigenen Ablauf enden, plus "Max.".
  const myEnd = myExpiresAt ? new Date(myExpiresAt) : null;
  const remainingMs = myEnd && !Number.isNaN(myEnd.getTime()) ? myEnd.getTime() - Date.now() : Infinity;
  const myEndLabel = Number.isFinite(remainingMs) ? format(myEnd, "d. MMM, HH:mm 'Uhr'", { locale: de }) : null;
  const durations = [
    ...GUEST_DURATIONS.filter((d) => d.id !== 'custom' && DURATION_MS[d.id] < remainingMs),
    ...(Number.isFinite(remainingMs) ? [{ id: 'max', label: 'Max.' }] : []),
  ];
  const [duration, setDuration] = useState(() => (durations.some((d) => d.id === '7d') ? '7d' : durations[durations.length - 1]?.id || '24h'));
  const [url, setUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const validUntil = duration === 'max'
    ? `bis ${myEndLabel}`
    : `für ${durations.find((d) => d.id === duration)?.label || ''}`;

  const create = async () => {
    setBusy(true); setError(null);
    try {
      // "Max.": genau bis zum eigenen Ablauf. Unter ~1 Std. Rest (Minimum fuer
      // ein Datum) die kuerzeste Stufe – der Server kappt ohnehin auf den eigenen Ablauf.
      let payload = { duration };
      if (duration === 'max') {
        payload = remainingMs > 65 * 60 * 1000
          ? { duration: 'custom', expires_at: myEnd.toISOString() }
          : { duration: '24h' };
      }
      const res = await guestApi.createInvite(guestToken, payload);
      setUrl(`${getPublicAppOrigin()}${res.path}`);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* noop */ }
  };

  const text = url ? buildGuestInviteText({ title, url, organizerName: guestName }) : '';

  return (
    <div className="task-detail-section gv-panel gv-invite-card">
      <div className="rsvp-head">
        <span className="rsvp-head-ic gv-panel-ic" aria-hidden><UserPlus size={15} /></span>
        <div className="rsvp-head-text">
          <strong>Weitere Gäste einladen</strong>
          <span>{url ? `Link gültig ${validUntil}` : 'Per Link – ganz ohne Account'}</span>
        </div>
      </div>

      {url ? (
        <div className="gv-invite-result">
          <button type="button" className={`gv-invite-link${copied ? ' is-copied' : ''}`} onClick={copy} title="Link kopieren">
            <span className="gv-invite-link-url">{url.replace(/^https?:\/\//, '')}</span>
            <span className="gv-invite-link-action">{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Kopiert' : 'Kopieren'}</span>
          </button>
          <div className="gv-invite-actions">
            {typeof navigator.share === 'function' && (
              <button type="button" className="gv-invite-action is-primary"
                onClick={() => navigator.share({ title, text, url }).catch(() => {})}>
                <Share2 size={15} /> Teilen
              </button>
            )}
            <a className="gv-invite-action is-whatsapp" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={15} /> WhatsApp
            </a>
          </div>
          <button type="button" className="gv-invite-again" onClick={() => { setUrl(null); setCopied(false); }}>
            Weiteren Link erstellen
          </button>
        </div>
      ) : (
        <>
          <div className="gv-seg" role="radiogroup" aria-label="Gültigkeit des Links">
            {durations.map((d) => (
              <button
                key={d.id} type="button" role="radio" aria-checked={duration === d.id}
                className={`gv-seg-btn${duration === d.id ? ' is-active' : ''}`}
                onClick={() => setDuration(d.id)}
              >
                {d.label}
              </button>
            ))}
          </div>
          <div className="gv-invite-hint">
            <ShieldCheck size={14} />
            <span>
              Der neue Gast bekommt höchstens deine Rechte
              {myEndLabel ? <> und kann höchstens bis <strong>{myEndLabel}</strong> bleiben – so lange wie dein Zugang.</> : '.'}
            </span>
          </div>
          {error && <div className="ga-error">{error}</div>}
          <button type="button" className="gv-invite-create" onClick={create} disabled={busy}>
            <UserPlus size={16} /> {busy ? 'Link wird erstellt…' : 'Einladungslink erstellen'}
          </button>
        </>
      )}
    </div>
  );
}

function EditEventForm({ event, onSave, onCancel }) {
  const [form, setForm] = useState({
    title: event.title || '', date: event.date || '', time: event.time || '', time_end: event.time_end || '',
    location: event.location || '', description: event.description || '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <form className="gv-edit" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave(form); setBusy(false); }}>
      <label className="ga-field"><span className="ga-field-label">Titel</span><input className="ga-input" value={form.title} onChange={set('title')} maxLength={500} required /></label>
      <div className="gv-row-wrap">
        <label className="ga-field"><span className="ga-field-label">Datum</span><input type="date" className="ga-input" value={form.date} onChange={set('date')} required /></label>
        <label className="ga-field"><span className="ga-field-label">Von</span><input type="time" className="ga-input" value={form.time} onChange={set('time')} /></label>
        <label className="ga-field"><span className="ga-field-label">Bis</span><input type="time" className="ga-input" value={form.time_end} onChange={set('time_end')} /></label>
      </div>
      <label className="ga-field"><span className="ga-field-label">Ort</span><input className="ga-input" value={form.location} onChange={set('location')} maxLength={500} /></label>
      <label className="ga-field"><span className="ga-field-label">Beschreibung</span><textarea className="ga-input" rows={4} value={form.description} onChange={set('description')} maxLength={5000} /></label>
      <div className="gv-row-wrap">
        <button type="submit" className="ga-btn ga-btn-primary" disabled={busy}>{busy ? 'Speichere…' : 'Speichern'}</button>
        <button type="button" className="ga-btn ga-btn-ghost" onClick={onCancel}>Abbrechen</button>
      </div>
    </form>
  );
}

function guestTimeSpan(start, end) {
  if (!start || !end) return '';
  const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
  let diff = toMin(end) - toMin(start);
  if (diff <= 0) diff += 24 * 60;
  if (!Number.isFinite(diff) || diff <= 0) return '';
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  if (!h) return `${m} Min`;
  return m ? `${h} Std ${m} Min` : `${h} Std`;
}

export default function GuestEventPage() {
  const { token } = useParams();
  const [phase, setPhase] = useState('loading'); // loading | invalid | join | ready | ended
  const [invite, setInvite] = useState(null);
  const [view, setView] = useState(null);
  const [guestToken, setGuestToken] = useState(null);
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);
  const [nameTaken, setNameTaken] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [viewer, setViewer] = useState(null); // Bildansicht wie in der App
  const pollRef = useRef(null);
  const isMobile = useIsMobile();
  const isWide = useMediaQuery(WIDE_QUERY);

  usePrivatePageMeta(view?.event?.title || invite?.title);

  // Jede lokale Aenderung erhoeht die Version. Ein Abruf, der vorher
  // gestartet wurde, darf den neueren Stand danach nicht mehr ueberschreiben
  // (sonst springt eine Stimme/Aufgabe kurz zurueck und wieder vor).
  const versionRef = useRef(0);
  const pendingRef = useRef(0);
  const bump = () => { versionRef.current += 1; };

  const flash = (msg) => { setNotice(msg); setTimeout(() => setNotice(null), 3000); };
  const setItems = (r) => { if (Array.isArray(r?.items)) { bump(); setView((v) => ({ ...v, items: r.items })); } };

  const handleSessionLost = useCallback(async () => {
    await clearGuestSession(token);
    setGuestToken(null);
    setView(null);
    setPhase('ended');
  }, [token]);

  const refresh = useCallback(async (gt = guestToken) => {
    if (!gt || pendingRef.current > 0) return;
    const startedAt = versionRef.current;
    try {
      const data = await guestApi.getView(gt);
      if (versionRef.current !== startedAt || pendingRef.current > 0) return; // inzwischen neuer
      setView(data);
      setPhase('ready');
    } catch (err) {
      if (err.status === 401 || err.status === 404) handleSessionLost();
    }
  }, [guestToken, handleSessionLost]);

  // Start: gespeicherte Sitzung nutzen, sonst Einladung pruefen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadGuestSession(token);
      if (stored) {
        try {
          const data = await guestApi.getView(stored);
          if (cancelled) return;
          setGuestToken(stored);
          setView(data);
          setPhase('ready');
          return;
        } catch (err) {
          if (err.status === 401) await clearGuestSession(token);
        }
      }
      try {
        const res = await guestApi.openInvite(token);
        if (cancelled) return;
        setInvite(res.invite);
        setPhase('join');
      } catch (err) {
        if (cancelled) return;
        setError(err.status === 429 ? err.message : null);
        setPhase('invalid');
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  // Leichtes Polling, solange die Seite sichtbar ist (neue Kommentare/Zusagen),
  // und sofort aktualisieren, wenn der Gast zur Seite zurueckkehrt.
  useEffect(() => {
    if (phase !== 'ready' || !guestToken) return undefined;
    pollRef.current = setInterval(() => {
      if (document.visibilityState === 'visible') refresh(guestToken);
    }, 12000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(guestToken); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearInterval(pollRef.current);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [phase, guestToken, refresh]);

  const join = async (e) => {
    e.preventDefault();
    setJoining(true); setError(null);
    try {
      const res = await guestApi.join(token, name);
      await saveGuestSession(token, res.guest_token);
      setGuestToken(res.guest_token);
      const data = await guestApi.getView(res.guest_token);
      setView(data);
      setPhase('ready');
    } catch (err) {
      if (err.status === 404) setPhase('invalid');
      else if (err.code === 'name_taken') {
        // Name ist bei diesem Termin vergeben – nie uebernehmen, anderen waehlen lassen.
        setError(err.message);
        setNameTaken(true);
      } else setError(err.message);
    } finally { setJoining(false); }
  };

  // Gemeinsamer Wrapper fuer Gast-Aktionen
  const act = async (fn, apply) => {
    setBusy(true);
    pendingRef.current += 1;
    try {
      const res = await fn();
      bump();
      apply?.(res);
    } catch (err) {
      if (err.status === 401) handleSessionLost();
      else flash(err.message);
    } finally { pendingRef.current -= 1; setBusy(false); }
  };

  // Sofort sichtbar (optimistisch), Server bestaetigt im Hintergrund.
  // Schlaegt es fehl, wird der echte Stand neu geladen.
  const actNow = async (optimistic, fn, apply) => {
    bump();
    setView((v) => (v ? optimistic(v) : v));
    pendingRef.current += 1;
    try {
      const res = await fn();
      bump();
      apply?.(res);
    } catch (err) {
      if (err.status === 401) { handleSessionLost(); return; }
      flash(err.message);
      pendingRef.current -= 1;
      refresh(guestToken);
      return;
    }
    pendingRef.current -= 1;
  };

  const voteNow = (status) => actNow(
    (v) => {
      if (!v.rsvp) return v;
      const prev = v.rsvp.my_vote || null;
      const next = prev === status ? null : status;
      const count = (key, n) => Math.max(0, Number(n || 0) - (prev === key ? 1 : 0) + (next === key ? 1 : 0));
      return {
        ...v,
        rsvp: { ...v.rsvp, my_vote: next, yes_count: count('yes', v.rsvp.yes_count), no_count: count('no', v.rsvp.no_count) },
        participants: Array.isArray(v.participants)
          ? v.participants.map((p) => (p.is_me ? { ...p, rsvp: next } : p))
          : v.participants,
      };
    },
    () => guestApi.vote(guestToken, view.rsvp.my_vote === status ? null : status),
    (res) => { if (res?.event) setView(res); },
  );

  const patchItem = (it, change) => (v) => ({
    ...v,
    items: (v.items || []).map((x) => (x.id === it.id ? { ...x, ...change } : x)),
  });
  const me = view?.guest ? { name: view.guest.name, color: view.guest.color, is_guest: true } : null;

  const leave = async () => {
    if (!window.confirm('Gastzugang beenden? Dein Name, deine Kommentare und Zusagen werden gelöscht.')) return;
    try { await guestApi.leave(guestToken); } catch { /* trotzdem lokal entfernen */ }
    await clearGuestSession(token);
    setGuestToken(null); setView(null); setPhase('ended');
  };

  // ── Zustaende ohne Terminansicht ──
  if (phase === 'loading') {
    return <div className="gv-page"><div className="gv-center ga-muted">Einladung wird geladen…</div></div>;
  }

  if (phase === 'invalid' || phase === 'ended') {
    return (
      <div className="gv-page">
        <GuestBrandBar />
        <div className="gv-card gv-center-card">
          <ShieldCheck size={32} className="gv-icon-muted" />
          <h1>{phase === 'ended' ? 'Gastzugang beendet' : 'Link nicht mehr gültig'}</h1>
          <p className="ga-muted">
            {error || (phase === 'ended'
              ? 'Dein Gastzugang ist abgelaufen oder wurde beendet. Deine Gastdaten wurden gelöscht.'
              : 'Dieser Einladungslink ist abgelaufen, wurde widerrufen oder ist ungültig. Bitte frag die Person, die dich eingeladen hat, nach einem neuen Link.')}
          </p>
        </div>
        <MarketingFooter />
      </div>
    );
  }

  if (phase === 'join') {
    const dateLine = formatDate(invite?.date);
    return (
      <div className="gv-page">
        <GuestBrandBar />
        <div className="gv-card gv-join-card">
          <PeekingBuddies only={['bee']} positions={['80%']} />
          <span className="gv-guest-tag"><ShieldCheck size={13} /> Gastzugang</span>
          <p className="ga-muted gv-eyebrow">{invite?.organizer_name} lädt dich ein</p>
          <h1 className="gv-title">{invite?.title}</h1>
          {(dateLine || invite?.time) && (
            <p className="gv-meta"><CalendarDays size={15} /> {dateLine}{invite?.time ? ` · ${invite.time} Uhr` : ''}</p>
          )}
          <form className="gv-join" onSubmit={join}>
            <label className="ga-field">
              <span className="ga-field-label">Wie heißt du?</span>
              <input
                className="ga-input" value={name}
                onChange={(e) => { setName(e.target.value); if (nameTaken) { setNameTaken(false); setError(null); } }}
                placeholder="Dein Name" autoComplete="name" maxLength={40} required autoFocus
                aria-invalid={nameTaken || undefined}
              />
            </label>
            {invite?.is_full && (
              <p className="ga-muted ga-small">Dieser Link wurde schon verwendet. Bitte frag die Person, die dich eingeladen hat, nach einem eigenen Link.</p>
            )}
            {error && <div className="ga-error">{error}</div>}
            <button type="submit" className="ga-btn ga-btn-primary" disabled={joining || name.trim().length < 2}>
              {joining ? 'Einen Moment…' : (invite?.type === 'task' ? 'Aufgabe ansehen' : 'Termin ansehen')}
            </button>
            <p className="ga-muted ga-small">
              Kein Account, keine App, keine E-Mail nötig. Dein Name ist nur für die Teilnehmenden {invite?.type === 'task' ? 'dieser Aufgabe' : 'dieses Termins'} sichtbar
              und wird nach Ablauf des Zugangs ({formatRemaining(invite?.expires_at)}) automatisch gelöscht.{' '}
              <a href="/datenschutz#gastzugang" target="_blank" rel="noopener noreferrer" className="gv-inline-link">Mehr zum Datenschutz</a>
            </p>
          </form>
        </div>
        <MarketingFooter />
      </div>
    );
  }

  // ── Terminansicht ──
  // Gleiches Markup und gleiche Klassen wie die Termin-Detailansicht der App
  // (TaskDetailModal): Desktop zweispaltig wie das Modal, Handy (<= 1024px)
  // als Vollbild wie in der App. Gaeste sollen die App so erleben, wie sie ist.
  const { guest, event } = view;
  const perms = guest.permissions || {};
  const dateLabel = formatDate(event.date);
  const endDateLabel = event.date_end && event.date_end !== event.date ? formatDate(event.date_end) : null;
  const dateWide = !!event.date && (!!endDateLabel || String(dateLabel || '').length > 12);
  const timeSpan = guestTimeSpan(event.time, event.time_end);
  const mapsUrl = event.location ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}` : null;
  const descriptionLines = String(event.description || '').split('\n');

  // Je Bereich: "Ansehen" zeigt die Karte, "Mitmachen" erlaubt die Aktion.
  const voteCard = perms.view_rsvp && view.rsvp ? (
    <GuestVoteCard
      rsvp={view.rsvp}
      participants={Array.isArray(view.participants) ? view.participants : null}
      busy={false}
      canVote={perms.vote === true}
      onVote={voteNow}
    />
  ) : null;

  // Umfrage (wie bei WhatsApp): nur wenn der Organisator sie aktiviert hat.
  // Gaeste ergaenzen Antworten, wenn sie abstimmen duerfen und der Organisator
  // "Teilnehmer duerfen Antworten ergaenzen" eingeschaltet hat.
  const applyPollRes = (res) => { if (res?.poll && pendingRef.current === 1) setView((v) => ({ ...v, poll: res.poll })); };
  const canAddPoll = perms.vote_poll === true && view.poll?.allow_add !== false;
  const pollCard = perms.view_poll && view.poll && view.poll.enabled ? (
    <EventPollCard
      poll={view.poll}
      canVote={perms.vote_poll === true}
      canDelete={(o) => perms.vote_poll === true && o.can_delete === true}
      onDelete={(o) => {
        if (!window.confirm(`Antwort „${o.label}“ löschen? Die Stimmen dafür gehen verloren.`)) return;
        actNow(
          (v) => ({ ...v, poll: { ...v.poll, options: (v.poll.options || []).filter((x) => x.id !== o.id) } }),
          () => guestApi.deletePollOption(guestToken, o.id),
          applyPollRes,
        );
      }}
      onAdd={canAddPoll ? (label) => actNow(
        (v) => ({ ...v, poll: { ...v.poll, options: [...(v.poll.options || []), { id: `tmp_${Date.now()}`, label, count: 0, mine: false, voters: [], can_delete: false }] } }),
        () => guestApi.addPollOption(guestToken, label),
        applyPollRes,
      ) : undefined}
      onVote={(o, vote) => String(o.id).startsWith('tmp_') ? undefined : actNow(
        (v) => ({ ...v, poll: applyPollVote(v.poll, o, vote, me) }),
        () => guestApi.votePoll(guestToken, o.id, vote),
        // Nur die Antwort der letzten Anfrage uebernehmen (schnelles Umklicken)
        (res) => { if (res?.poll && pendingRef.current === 1) setView((v) => ({ ...v, poll: res.poll })); },
      )}
    />
  ) : null;

  // Nur vorhanden, wenn der Organisator Aufgaben aktiviert hat
  const itemsCard = perms.view_items && Array.isArray(view.items) ? (
    <EventItemsCard
      items={view.items}
      busy={false}
      canClaim={perms.claim_items === true}
      canCheck={(it) => it.is_mine && perms.complete_own_items === true}
      canRelease={(it) => it.is_mine && perms.claim_items === true}
      onToggleDone={(it) => actNow(patchItem(it, { done: !it.done }), () => guestApi.updateItem(guestToken, it.id, { done: !it.done }), setItems)}
      onClaim={(it) => actNow(patchItem(it, { assignee: me, is_mine: true }), () => guestApi.updateItem(guestToken, it.id, { claim: true }), setItems)}
      onRelease={(it) => actNow(patchItem(it, { assignee: null, is_mine: false, done: false }), () => guestApi.updateItem(guestToken, it.id, { claim: false }), setItems)}
      canDelete={(it) => perms.claim_items === true && it.can_delete === true}
      onDelete={(it) => {
        if (!window.confirm(`Aufgabe „${it.title}“ löschen?`)) return;
        actNow((v) => ({ ...v, items: (v.items || []).filter((x) => x.id !== it.id) }), () => guestApi.deleteItem(guestToken, it.id), setItems);
      }}
      onAdd={perms.claim_items === true && view.items_allow_add !== false ? (title) => actNow(
        (v) => ({ ...v, items: [...(v.items || []), { id: `tmp_${Date.now()}`, title, done: false, assignee: null, is_mine: false, can_delete: false }] }),
        () => guestApi.addItem(guestToken, title),
        setItems,
      ) : undefined}
    />
  ) : null;

  const leaveButton = (
    <div className="gv-leave">
      <button type="button" className="ga-link-btn gv-leave-btn" onClick={leave}><LogOut size={14} /> Gastzugang beenden & meine Daten löschen</button>
    </div>
  );

  return (
    <div className={`gv-app${isMobile ? ' is-mobile' : ''}`}>
      {notice && <div className="gv-toast" role="status">{notice}</div>}
      {viewer && (
        <AttachmentViewer
          images={viewer.images}
          startIndex={viewer.startIndex}
          formatSize={formatSize}
          onClose={() => setViewer(null)}
        />
      )}

      <div
        className={`task-detail-modal gv-detail${isMobile ? ' is-mobile-fullscreen' : ''}`}
        style={{ '--prio-color': EVENT_COLOR }}
      >
        <div className="task-detail-main">
          <div className="task-detail-sticky-top">
            <div className="task-detail-header">
              <div className="task-detail-priority-bar" style={{ background: EVENT_COLOR }} />
              <div className="task-detail-header-actions gv-header-actions">
                <span className="gv-guest-tag" title={`Gastzugang · ${formatRemaining(guest.expires_at)}`}>
                  <ShieldCheck size={13} /> Gastzugang · {formatRemaining(guest.expires_at)}
                </span>
              </div>
            </div>
          </div>

          <div className="task-detail-title-row">
            <div className="task-detail-event-icon">{event.type === 'task' ? <ListChecks size={28} /> : <CalendarCheck size={28} />}</div>
            <div>
              <h2 className="task-detail-title">{event.title}</h2>
              {event.type === 'task'
                ? <span className="task-detail-status task">Aufgabe</span>
                : <span className="task-detail-status event">Termin</span>}
              <span className="gv-status-guest">
                <AvatarBadge name={guest.name} color={guest.color} size={16} /> Du bist Gast · {guest.name}
              </span>
            </div>
          </div>

          {editing ? (
            <div className="task-detail-section">
              <EditEventForm
                event={event}
                onCancel={() => setEditing(false)}
                onSave={(form) => act(() => guestApi.updateEvent(guestToken, form), (res) => { setView(res); setEditing(false); flash('Termin gespeichert'); })}
              />
            </div>
          ) : (
            <div className={`task-detail-grid${dateWide ? ' task-detail-grid--date-wide' : ''}`}>
              {event.date && (
                <div className={`task-detail-item task-detail-item--dt${dateWide ? ' task-detail-item--wide' : ''}`}>
                  <div className="task-detail-item-icon"><Calendar size={18} /></div>
                  <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <div className="task-detail-item-label">{endDateLabel ? 'Zeitraum' : 'Datum'}</div>
                    {endDateLabel ? (
                      <div className="task-detail-daterange">
                        <div className="task-detail-daterange-row">
                          <span className="task-detail-daterange-tag">Von</span>
                          <span className="task-detail-daterange-date">{dateLabel}</span>
                        </div>
                        <div className="task-detail-daterange-row">
                          <span className="task-detail-daterange-tag">Bis</span>
                          <span className="task-detail-daterange-date">{endDateLabel}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="task-detail-item-value">{dateLabel}</div>
                    )}
                  </div>
                </div>
              )}
              {event.time && (
                <div className="task-detail-item task-detail-item--dt">
                  <div className="task-detail-item-icon"><Clock size={18} /></div>
                  <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <div className="tdt-head">
                      <span className="task-detail-item-label">Uhrzeit</span>
                      {timeSpan && <span className="tdt-dur">{timeSpan}</span>}
                    </div>
                    <div className={`tdt${event.time_end ? '' : ' tdt--single'}`}>
                      <span className="tdt-time">{String(event.time).slice(0, 5)}</span>
                      {event.time_end ? (
                        <>
                          <span className="tdt-line" aria-hidden="true" />
                          <span className="tdt-time tdt-time--end">{String(event.time_end).slice(0, 5)}</span>
                        </>
                      ) : (
                        <span className="tdt-suffix">Uhr</span>
                      )}
                    </div>
                  </div>
                </div>
              )}
              <div className="task-detail-item">
                <div className="task-detail-item-icon" style={{ color: EVENT_COLOR }}><UserRound size={18} /></div>
                <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                  <div className="task-detail-item-label">Organisiert von</div>
                  <div className="task-detail-item-value">{event.organizer_name}</div>
                </div>
              </div>
              {event.location && (
                <a
                  className="task-detail-item task-detail-item--editable task-detail-item--location gv-item-link"
                  href={mapsUrl} target="_blank" rel="noopener noreferrer"
                >
                  <div className="task-detail-item-icon" style={{ color: '#EE0979' }}><MapPin size={18} /></div>
                  <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <div className="task-detail-item-label">Ort</div>
                    <div className="task-detail-item-value task-detail-item-value--location">{event.location}</div>
                  </div>
                  <ExternalLink size={12} className="task-detail-item-edit-hint" />
                </a>
              )}
            </div>
          )}

          {!editing && (
            <div className="task-detail-section">
              <div className="task-detail-description-header">
                <FileText size={16} /><span>Details</span>
                {perms.edit_event && !event.is_recurring_occurrence && (
                  <button type="button" className="ga-btn ga-btn-small ga-btn-ghost ga-header-action" onClick={() => setEditing(true)}>
                    <Pencil size={14} /> Bearbeiten
                  </button>
                )}
              </div>
              <div className="task-detail-description">
                {event.description
                  ? descriptionLines.map((line, i) => (
                    <div key={i} className={line.startsWith('•') ? 'task-detail-list-item' : 'task-detail-desc-line'}>
                      {line.startsWith('•') ? (<><span className="task-detail-bullet">•</span>{line.substring(1).trim()}</>) : line}
                    </div>
                  ))
                  : <div className="task-detail-desc-line">Keine Details hinterlegt.</div>}
              </div>
            </div>
          )}

          {isMobile && voteCard}
          {isMobile && pollCard}
          {isMobile && itemsCard}

          {perms.view_files && Array.isArray(view.files) && view.files.length > 0 && (() => {
            const isImg = (x) => String(x.file_type || '').startsWith('image/');
            const images = view.files.filter(isImg);
            const docs = view.files.filter((x) => !isImg(x));
            const openImage = (f) => {
              const list = images.map((x) => ({ id: x.id, file_name: x.file_name, file_size: x.file_size, url: guestFileUrl(x.url) }));
              setViewer({ images: list, startIndex: Math.max(0, list.findIndex((x) => x.id === f.id)) });
            };
            return (
              <div className="task-detail-section gv-panel gv-files-card">
                <div className="rsvp-head">
                  <span className="rsvp-head-ic gv-panel-ic" aria-hidden><Paperclip size={15} /></span>
                  <div className="rsvp-head-text">
                    <strong>Dateien</strong>
                    <span>{view.files.length === 1 ? '1 Datei' : `${view.files.length} Dateien`} vom Organisator</span>
                  </div>
                </div>
                {images.length > 0 && (
                  <div className="gv-file-grid">
                    {images.map((f) => (
                      <button key={f.id} type="button" className="gv-file-tile" onClick={() => openImage(f)} title={f.file_name}>
                        <img src={guestFileUrl(f.url)} alt={f.file_name} loading="lazy" />
                      </button>
                    ))}
                  </div>
                )}
                {docs.length > 0 && (
                  <div className="gv-file-list">
                    {docs.map((f) => (
                      <a key={f.id} className="gv-file-row" href={guestFileUrl(f.url)} target="_blank" rel="noopener noreferrer">
                        <span className="gv-file-ic"><FileText size={17} /></span>
                        <span className="gv-file-info">
                          <span className="gv-file-name">{f.file_name}</span>
                          <span className="gv-file-meta">{formatSize(f.file_size)}</span>
                        </span>
                        <Download size={15} className="gv-file-dl" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {perms.view_notes && Array.isArray(view.notes) && view.notes.length > 0 && (
            <div className="task-detail-section gv-panel gv-notes-card">
              <div className="rsvp-head">
                <span className="rsvp-head-ic gv-panel-ic" aria-hidden><StickyNote size={15} /></span>
                <div className="rsvp-head-text">
                  <strong>Notizen</strong>
                  <span>{view.notes.length === 1 ? '1 Notiz' : `${view.notes.length} Notizen`} {event.type === 'task' ? 'zur Aufgabe' : 'zum Termin'}</span>
                </div>
              </div>
              <div className="gv-note-list">
                {view.notes.map((n) => (
                  <details key={n.id} className="gv-note-item">
                    <summary>
                      <span className="gv-note-title">{n.title}</span>
                      {n.updated_at && <span className="gv-note-date">{format(new Date(n.updated_at), 'd. MMM', { locale: de })}</span>}
                      <ChevronDown size={16} className="gv-note-chev" />
                    </summary>
                    {n.text ? <p>{n.text}</p> : <p className="ga-muted">Keine weiteren Inhalte</p>}
                  </details>
                ))}
              </div>
            </div>
          )}

          {!isMobile && <MarketingFooter />}
          {isWide && !isMobile && leaveButton}
        </div>

        <div className={`task-detail-aside${isWide && !isMobile ? ' gv-aside-wide' : ''}`}>
          {(() => {
            const participantsCard = perms.view_participants && Array.isArray(view.participants)
              ? <GuestParticipants participants={view.participants} /> : null;
            const inviteCard = perms.invite_guests
              ? <GuestInviteBox guestToken={guestToken} title={event.title} guestName={guest.name} myExpiresAt={guest.expires_at} /> : null;
            const commentsCard = perms.view_comments && Array.isArray(view.comments) ? (
            <GuestComments
              comments={view.comments}
              busy={false}
              canWrite={perms.comment === true}
              onAdd={(text, done) => {
                done(); // Feld sofort leeren, Kommentar erscheint direkt
                const temp = {
                  id: `tmp_${Date.now()}`, text, created_at: new Date().toISOString(),
                  author: view.guest.name, author_color: view.guest.color || '#8E8E93',
                  author_avatar_url: null, is_guest: true, is_mine: false,
                };
                actNow(
                  (v) => ({ ...v, comments: [...(v.comments || []), temp] }),
                  () => guestApi.addComment(guestToken, text),
                  (r) => { if (Array.isArray(r?.comments)) setView((v) => ({ ...v, comments: r.comments })); },
                );
              }}
              onDelete={(id) => actNow(
                (v) => ({ ...v, comments: (v.comments || []).filter((c) => c.id !== id) }),
                () => guestApi.deleteComment(guestToken, id),
                (r) => { if (Array.isArray(r?.comments)) setView((v) => ({ ...v, comments: r.comments })); },
              )}
            />
            ) : null;

            // Geschaetzte Hoehen fuer die Verteilung auf zwei Spalten
            const n = (a) => (Array.isArray(a) ? a.length : 0);
            const cards = [
              !isMobile && voteCard && { node: <Fragment key="vote">{voteCard}</Fragment>, weight: 260 },
              !isMobile && pollCard && { node: <Fragment key="poll">{pollCard}</Fragment>, weight: 150 + 52 * n(view.poll?.options) },
              !isMobile && itemsCard && { node: <Fragment key="items">{itemsCard}</Fragment>, weight: 130 + 74 * n(view.items) },
              participantsCard && { node: <Fragment key="people">{participantsCard}</Fragment>, weight: 110 + 56 * Math.min(4, n(view.participants)) },
              inviteCard && { node: <Fragment key="invite">{inviteCard}</Fragment>, weight: 170 },
              commentsCard && { node: <Fragment key="comments">{commentsCard}</Fragment>, weight: 180 + 64 * Math.min(6, n(view.comments)) },
            ].filter(Boolean);

            if (!(isWide && !isMobile) || cards.length < 2) return cards.map((c) => c.node);
            // Feste Gruppen: links "Mitmachen" (Zu-/Absage, Umfrage, Aufgaben),
            // rechts "Leute & Austausch" (Teilnehmer, Einladen, Kommentare –
            // Kommentare fuellen die Spalte nach unten). Fehlt eine Gruppe ganz,
            // werden die Karten nach Hoehe auf beide Spalten verteilt.
            const ACT = ['vote', 'poll', 'items'];
            const isAct = (c) => ACT.includes(c.node.key);
            const actCards = cards.filter(isAct);
            const socialCards = cards.filter((c) => !isAct(c));
            const [left, right] = actCards.length && socialCards.length
              ? [actCards.map((c) => c.node), socialCards.map((c) => c.node)]
              : splitIntoColumns(cards);
            return (
              <div className={`gv-aside-cols${actCards.length && socialCards.length ? ' is-grouped' : ''}`}>
                <div className="gv-aside-col">{left}</div>
                <div className="gv-aside-col">{right}</div>
              </div>
            );
          })()}

          {!(isWide && !isMobile) && leaveButton}

          {isMobile && <MarketingFooter />}
        </div>
      </div>
    </div>
  );
}

// Teilnehmer als Karte im Stil der App. Zu-/Absagen stehen bewusst nur in der
// Abstimmung. Bei vielen Personen zuerst nur die ersten zeigen.
const PEOPLE_PREVIEW = 4;
const KIND_ORDER = { organizer: 0, member: 1, guest: 2 };

function GuestParticipants({ participants }) {
  const [showAll, setShowAll] = useState(false);
  const sorted = [...participants].sort((a, b) => {
    if (a.kind === 'organizer' || b.kind === 'organizer') return (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9);
    if (a.is_me !== b.is_me) return a.is_me ? -1 : 1;
    return (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)
      || String(a.name).localeCompare(String(b.name), 'de');
  });
  const total = sorted.length;
  const guestCount = sorted.filter((p) => p.is_guest).length;
  const visible = showAll ? sorted : sorted.slice(0, PEOPLE_PREVIEW);
  const hidden = total - visible.length;
  const subtitle = [
    total === 1 ? '1 Person' : `${total} Personen`,
    guestCount ? (guestCount === 1 ? '1 Gast' : `${guestCount} Gäste`) : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="task-detail-section rsvp-card ev-guests-card gv-people-card">
      <div className="rsvp-head">
        <span className="rsvp-head-ic ev-guests-ic" aria-hidden><Users size={15} /></span>
        <div className="rsvp-head-text">
          <strong>Teilnehmer</strong>
          <span>{subtitle}</span>
        </div>
        {total > 1 && (
          <span className="rsvp-stack gv-people-stack" aria-hidden>
            {sorted.slice(0, 4).map((p, i) => (
              <span key={p.key} className="rsvp-stack-item" style={{ zIndex: 5 - i }}>
                <AvatarBadge name={p.name} color={p.color} avatarUrl={p.avatar_url} size={24} />
              </span>
            ))}
            {total > 4 && <span className="rsvp-stack-item rsvp-stack-more">+{total - 4}</span>}
          </span>
        )}
      </div>

      <ul className="ev-guests-list">
        {visible.map((p) => (
          <li key={p.key} className={`ev-guest-row${p.is_me ? ' is-me' : ''}`}>
            <AvatarBadge name={p.name} color={p.color} avatarUrl={p.avatar_url} size={30} />
            <div className="ev-guest-text">
              <span className="ev-guest-name">{p.name}{p.is_me ? ' (du)' : ''}</span>
              <span className="ev-guest-sub">
                {p.kind === 'organizer' ? 'Organisiert' : p.is_guest ? 'Per Link eingeladen' : 'Mitglied'}
              </span>
            </div>
            {p.kind === 'organizer' && <span className="gv-role-pill">Organisator</span>}
            {p.is_guest && <span className="ga-guest-badge">Gast</span>}
          </li>
        ))}
      </ul>

      {total > PEOPLE_PREVIEW && (
        <button type="button" className="gv-people-more" onClick={() => setShowAll((s) => !s)} aria-expanded={showAll}>
          {showAll ? 'Weniger anzeigen' : `Alle anzeigen (+${hidden})`}
        </button>
      )}
    </div>
  );
}

// Abstimmung im Stil der App (rsvp-card aus TaskDetailModal).
function GuestVoteCard({ rsvp, participants, busy, onVote, canVote = true }) {
  const [openKey, setOpenKey] = useState(null);
  const myVote = rsvp.my_vote;
  const people = Array.isArray(participants) ? participants : null;
  const yesUsers = people ? people.filter((p) => p.rsvp === 'yes') : [];
  const noUsers = people ? people.filter((p) => p.rsvp === 'no') : [];
  const openUsers = people ? people.filter((p) => !p.rsvp) : [];
  const yes = Number(rsvp.yes_count || 0);
  const no = Number(rsvp.no_count || 0);
  const pending = people ? openUsers.length : 0;
  const voted = yes + no;
  const total = voted + pending;
  const pct = (n) => (total > 0 ? `${(n / total) * 100}%` : '0%');
  const groups = [
    { key: 'yes', label: 'Zugesagt', users: yesUsers, count: yes, Icon: ThumbsUp },
    { key: 'no', label: 'Abgesagt', users: noUsers, count: no, Icon: ThumbsDown },
    ...(people ? [{ key: 'pending', label: 'Offen', users: openUsers, count: pending, Icon: Clock }] : []),
  ];
  const openGroup = groups.find((g) => g.key === openKey && g.users.length > 0);

  return (
    <div className={`task-detail-section task-detail-votes-section rsvp-card${canVote && !myVote ? ' vote-needs-action' : ''}${myVote ? ` has-vote-${myVote}` : ''}`}>
      <div className="rsvp-head">
        <span className="rsvp-head-ic" aria-hidden><ThumbsUp size={15} /></span>
        <div className="rsvp-head-text">
          <strong>Abstimmung</strong>
          <span>
            {total > 0
              ? (people ? `${voted} von ${total} ${total === 1 ? 'hat' : 'haben'} abgestimmt` : `${voted} ${voted === 1 ? 'Stimme' : 'Stimmen'}`)
              : 'Noch keine Stimmen'}
          </span>
        </div>
        {myVote && (
          <span className={`rsvp-my-badge is-${myVote}`}>
            {myVote === 'yes' ? <CheckCircle2 size={12} /> : <X size={12} />}
            {myVote === 'yes' ? 'Du bist dabei' : 'Du sagst ab'}
          </span>
        )}
      </div>

      {total > 0 && (
        <div className="rsvp-bar" role="img" aria-label={`${yes} Zusagen, ${no} Absagen, ${pending} offen`}>
          <span className="rsvp-bar-yes" style={{ width: pct(yes) }} />
          <span className="rsvp-bar-no" style={{ width: pct(no) }} />
        </div>
      )}

      {canVote && !myVote && <p className="rsvp-cta">Bist du dabei? Stimme ab, damit alle planen können.</p>}

      {canVote && <div className="rsvp-choices" role="group" aria-label="Deine Stimme">
        <button type="button" className={`rsvp-choice is-yes${myVote === 'yes' ? ' is-active' : ''}`}
          onClick={() => onVote('yes')} disabled={busy} aria-pressed={myVote === 'yes'}>
          <span className="rsvp-choice-ic"><ThumbsUp size={16} /></span>
          <span className="rsvp-choice-label">Bin dabei</span>
        </button>
        <button type="button" className={`rsvp-choice is-no${myVote === 'no' ? ' is-active' : ''}`}
          onClick={() => onVote('no')} disabled={busy} aria-pressed={myVote === 'no'}>
          <span className="rsvp-choice-ic"><ThumbsDown size={16} /></span>
          <span className="rsvp-choice-label">Kann nicht</span>
        </button>
      </div>}

      <div className="rsvp-groups">
        {groups.map((g) => {
          const GIcon = g.Icon;
          const isOpen = openKey === g.key;
          return (
            <button key={g.key} type="button"
              className={`rsvp-group is-${g.key}${isOpen ? ' is-open' : ''}`}
              onClick={() => setOpenKey(isOpen ? null : g.key)}
              disabled={g.users.length === 0} aria-expanded={isOpen}>
              <span className="rsvp-group-label"><GIcon size={11} /> {g.label}</span>
              <span className="rsvp-group-row">
                {g.users.length > 0 ? (
                  <span className="rsvp-stack">
                    {g.users.slice(0, 3).map((u, i) => (
                      <span key={u.key} className="rsvp-stack-item" style={{ zIndex: 4 - i }}>
                        <AvatarBadge name={u.name} color={u.color} avatarUrl={u.avatar_url} size={22} />
                      </span>
                    ))}
                    {g.users.length > 3 && <span className="rsvp-stack-item rsvp-stack-more">+{g.users.length - 3}</span>}
                  </span>
                ) : <span className="rsvp-group-empty">–</span>}
                <strong className="rsvp-group-count">{g.count}</strong>
              </span>
            </button>
          );
        })}
      </div>

      {openGroup && (
        <div className={`rsvp-list is-${openGroup.key}`}>
          <div className="rsvp-list-inner">
            {openGroup.users.map((u) => (
              <div key={u.key} className="rsvp-list-row">
                <AvatarBadge name={u.name} color={u.color} avatarUrl={u.avatar_url} size={26} />
                <span className="rsvp-list-name">{u.name}{u.is_me ? ' (du)' : ''}{u.is_guest && <span className="ga-guest-badge">Gast</span>}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const COMMENT_EMOJIS = ['👍', '❤️', '😊', '😂', '🥳', '🎉', '🔥', '✅', '🙏', '👏', '💪', '✨', '👀', '🙌', '😅', '🎂'];

// Kommentare im Stil der App (task-detail-comments-section).
function GuestComments({ comments, busy, onAdd, onDelete, canWrite = true }) {
  const [text, setText] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const submit = () => {
    const t = text.trim();
    if (!t || busy) return;
    onAdd(t, () => setText(''));
  };
  return (
    <div className="task-detail-section task-detail-comments-section">
      <div className="task-detail-description-header">
        <MessageCircle size={16} /><span>Kommentare</span>
      </div>
      <div className="task-detail-comments-box">
        {comments.length === 0 ? (
          <div className="task-detail-comments-empty">Noch keine Kommentare</div>
        ) : comments.map((c) => (
          <div key={c.id} className="task-detail-comment-item">
            <div className="task-detail-comment-top">
              <AvatarBadge className="task-detail-comment-avatar" name={c.author || 'Nutzer'} color={c.author_color || '#8E8E93'} avatarUrl={c.author_avatar_url} size={20} />
              <span className="task-detail-comment-author">{c.author}{c.is_guest && <span className="ga-guest-badge">Gast</span>}</span>
              <span className="task-detail-comment-time">{format(new Date(c.created_at), 'd. MMM, HH:mm', { locale: de })}</span>
              {canWrite && c.is_mine && (
                <button type="button" className="task-detail-comment-delete" onClick={() => onDelete(c.id)} disabled={busy} title="Löschen" aria-label="Kommentar löschen">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            <div className="task-detail-comment-text">{c.text}</div>
          </div>
        ))}
      </div>
      {canWrite && <div className="task-detail-comment-input-wrap">
        <div className="task-detail-comment-row">
          <button type="button" className="task-detail-emoji-picker-btn" onClick={() => setShowEmoji((s) => !s)} title="Emoji einfügen" aria-label="Emoji einfügen">😊</button>
          <input
            className="task-detail-comment-input" placeholder="Kommentar schreiben..." value={text} maxLength={2000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          />
          <button type="button" className="task-detail-comment-send" onClick={submit} disabled={busy || !text.trim()} aria-label="Senden"><Send size={14} /></button>
        </div>
        {showEmoji && (
          <div className="task-detail-emoji-picker">
            {COMMENT_EMOJIS.map((emoji) => (
              <button key={emoji} type="button" className="task-detail-emoji-btn" onClick={() => { setText((t) => t + emoji); setShowEmoji(false); }} title={emoji}>{emoji}</button>
            ))}
          </div>
        )}
      </div>}
    </div>
  );
}

const SITE_URL = 'https://www.beequ.de';

// Logo + (optional) Gastzugang-Pille oben auf Beitreten-/Ende-Seite.
function GuestBrandBar() {
  return (
    <div className="gv-topbar gv-brandbar">
      <a className="gv-brand" href={SITE_URL} target="_blank" rel="noopener noreferrer" aria-label={`${APP_NAME} – Website öffnen`}>
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>{APP_NAME}</span>
      </a>
    </div>
  );
}

// Rechtliches in neuem Tab, damit der Gast seine Terminseite nicht verliert.
function MarketingFooter() {
  return (
    <footer className="gv-footer">
      <p>Dieses Event wurde mit <a className="gv-footer-site" href={SITE_URL} target="_blank" rel="noopener noreferrer">{APP_NAME}</a> organisiert.</p>
      <p className="ga-muted ga-small">Möchtest du deinen eigenen Kalender organisieren?</p>
      <Link to="/register" className="ga-btn ga-btn-small ga-btn-ghost"><Sparkles size={14} /> Eigenen Kalender erstellen</Link>
      <nav className="gv-legal" aria-label="Rechtliches">
        <a href="/impressum" target="_blank" rel="noopener noreferrer">Impressum</a>
        <a href="/datenschutz#gastzugang" target="_blank" rel="noopener noreferrer">Datenschutz</a>
        <a href="/agb" target="_blank" rel="noopener noreferrer">AGB</a>
      </nav>
    </footer>
  );
}
