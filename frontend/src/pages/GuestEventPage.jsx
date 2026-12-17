import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import {
  CalendarDays, Clock, MapPin, AlignLeft, Users, ThumbsUp, ThumbsDown, MessageCircle, Send, Trash2,
  ListChecks, CheckCircle2, Circle, Hand, Undo2, StickyNote, Paperclip, Download, Pencil, UserPlus,
  Copy, Check, Share2, LogOut, ShieldCheck, Sparkles,
} from 'lucide-react';
import {
  guestApi, loadGuestSession, saveGuestSession, clearGuestSession, guestFileUrl,
} from '../utils/guestApi';
import { getPublicAppOrigin } from '../utils/api';
import { GUEST_DURATIONS, formatRemaining, buildGuestInviteText } from '../lib/guestAccess';
import AvatarBadge from '../components/AvatarBadge';
import '../components/GuestAccess.css';

const APP_NAME = 'BeeQu';
const RSVP_LABEL = { yes: 'Zugesagt', no: 'Abgesagt' };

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

function Section({ icon: Icon, title, children, action }) {
  return (
    <section className="gv-section">
      <div className="gv-section-head">
        <Icon size={16} /><h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function GuestInviteBox({ guestToken, title, guestName }) {
  const [duration, setDuration] = useState('7d');
  const [url, setUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const res = await guestApi.createInvite(guestToken, { duration });
      setUrl(`${getPublicAppOrigin()}${res.path}`);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  if (url) {
    const text = buildGuestInviteText({ title, url, organizerName: guestName });
    return (
      <div className="gv-invite-result">
        <div className="ga-link-box"><input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Einladungslink" /></div>
        <div className="gv-row-wrap">
          {typeof navigator.share === 'function' && (
            <button type="button" className="ga-btn ga-btn-small ga-btn-primary"
              onClick={() => navigator.share({ title, text, url }).catch(() => {})}>
              <Share2 size={14} /> Teilen
            </button>
          )}
          <a className="ga-btn ga-btn-small ga-btn-ghost" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
          <button type="button" className="ga-btn ga-btn-small ga-btn-ghost"
            onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* noop */ } }}>
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Kopiert' : 'Kopieren'}
          </button>
        </div>
        <button type="button" className="ga-link-btn" onClick={() => setUrl(null)}>Weiteren Link erstellen</button>
      </div>
    );
  }

  return (
    <div>
      <div className="ga-chips">
        {GUEST_DURATIONS.filter((d) => d.id !== 'custom').map((d) => (
          <button key={d.id} type="button" className={`ga-chip${duration === d.id ? ' active' : ''}`} onClick={() => setDuration(d.id)}>{d.label}</button>
        ))}
      </div>
      <p className="ga-muted ga-small">Der neue Gast bekommt höchstens deine eigenen Rechte und ist nicht länger gültig als dein Zugang.</p>
      {error && <div className="ga-error">{error}</div>}
      <button type="button" className="ga-btn ga-btn-primary" onClick={create} disabled={busy}>
        <UserPlus size={16} /> {busy ? 'Erstelle…' : 'Einladungslink erstellen'}
      </button>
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

export default function GuestEventPage() {
  const { token } = useParams();
  const [phase, setPhase] = useState('loading'); // loading | invalid | join | ready | ended
  const [invite, setInvite] = useState(null);
  const [view, setView] = useState(null);
  const [guestToken, setGuestToken] = useState(null);
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [commentText, setCommentText] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const pollRef = useRef(null);

  usePrivatePageMeta(view?.event?.title || invite?.title);

  const flash = (msg) => { setNotice(msg); setTimeout(() => setNotice(null), 3000); };

  const handleSessionLost = useCallback(async () => {
    await clearGuestSession(token);
    setGuestToken(null);
    setView(null);
    setPhase('ended');
  }, [token]);

  const refresh = useCallback(async (gt = guestToken) => {
    if (!gt) return;
    try {
      const data = await guestApi.getView(gt);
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

  // Leichtes Polling, solange die Seite sichtbar ist (neue Kommentare/Zusagen).
  useEffect(() => {
    if (phase !== 'ready' || !guestToken) return undefined;
    pollRef.current = setInterval(() => {
      if (document.visibilityState === 'visible') refresh(guestToken);
    }, 30000);
    return () => clearInterval(pollRef.current);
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
      else setError(err.message);
    } finally { setJoining(false); }
  };

  // Gemeinsamer Wrapper fuer Gast-Aktionen
  const act = async (fn, apply) => {
    setBusy(true);
    try {
      const res = await fn();
      apply?.(res);
    } catch (err) {
      if (err.status === 401) handleSessionLost();
      else flash(err.message);
    } finally { setBusy(false); }
  };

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
        <div className="gv-card gv-center-card">
          <ShieldCheck size={32} className="gv-icon-muted" />
          <h1>{phase === 'ended' ? 'Gastzugang beendet' : 'Link nicht mehr gültig'}</h1>
          <p className="ga-muted">
            {error || (phase === 'ended'
              ? 'Dein Zugang zu diesem Termin ist abgelaufen oder wurde beendet. Deine Gastdaten wurden gelöscht.'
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
        <div className="gv-guest-tag"><ShieldCheck size={13} /> Gastzugang</div>
        <div className="gv-card">
          <p className="ga-muted gv-eyebrow">{invite?.organizer_name} lädt dich ein</p>
          <h1 className="gv-title">{invite?.title}</h1>
          {(dateLine || invite?.time) && (
            <p className="gv-meta"><CalendarDays size={15} /> {dateLine}{invite?.time ? ` · ${invite.time} Uhr` : ''}</p>
          )}
          <form className="gv-join" onSubmit={join}>
            <label className="ga-field">
              <span className="ga-field-label">Wie heißt du?</span>
              <input
                className="ga-input" value={name} onChange={(e) => setName(e.target.value)}
                placeholder="Dein Name" autoComplete="name" maxLength={40} required autoFocus
              />
            </label>
            {invite?.is_full && (
              <p className="ga-muted ga-small">Dieser Link wurde schon verwendet. Warst du das? Dann gib denselben Namen wie beim ersten Mal ein.</p>
            )}
            {error && <div className="ga-error">{error}</div>}
            <button type="submit" className="ga-btn ga-btn-primary" disabled={joining || name.trim().length < 2}>
              {joining ? 'Einen Moment…' : 'Termin ansehen'}
            </button>
            <p className="ga-muted ga-small">
              Kein Account, keine App, keine E-Mail nötig. Dein Name ist nur für die Teilnehmenden dieses Termins sichtbar
              und wird nach Ablauf des Zugangs ({formatRemaining(invite?.expires_at)}) automatisch gelöscht.
            </p>
          </form>
        </div>
        <MarketingFooter />
      </div>
    );
  }

  // ── Terminansicht ──
  const { guest, event } = view;
  const perms = guest.permissions || {};
  const dateLine = formatDate(event.date);
  const endDateLine = event.date_end && event.date_end !== event.date ? formatDate(event.date_end) : null;
  const timeLine = event.time ? `${event.time}${event.time_end ? ` – ${event.time_end}` : ''} Uhr` : null;
  const mapsUrl = event.location ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}` : null;

  return (
    <div className="gv-page">
      <div className="gv-topbar">
        <span className="gv-guest-tag"><ShieldCheck size={13} /> Gastzugang · {guest.name}</span>
        <span className="ga-muted ga-small">{formatRemaining(guest.expires_at)}</span>
      </div>

      {notice && <div className="gv-toast" role="status">{notice}</div>}

      <div className="gv-card">
        <p className="ga-muted gv-eyebrow">Organisiert von {event.organizer_name}</p>
        {editing ? (
          <EditEventForm
            event={event}
            onCancel={() => setEditing(false)}
            onSave={(form) => act(() => guestApi.updateEvent(guestToken, form), (res) => { setView(res); setEditing(false); flash('Termin gespeichert'); })}
          />
        ) : (
          <>
            <h1 className="gv-title">{event.title}</h1>
            <div className="gv-meta-list">
              {dateLine && <p className="gv-meta"><CalendarDays size={15} /> {dateLine}{endDateLine ? ` – ${endDateLine}` : ''}</p>}
              {timeLine && <p className="gv-meta"><Clock size={15} /> {timeLine}</p>}
              {event.location && (
                <p className="gv-meta"><MapPin size={15} /> <a href={mapsUrl} target="_blank" rel="noopener noreferrer">{event.location}</a></p>
              )}
            </div>
            {event.description && <p className="gv-description"><AlignLeft size={15} /> <span>{event.description}</span></p>}
            {perms.edit_event && !event.is_recurring_occurrence && (
              <button type="button" className="ga-btn ga-btn-small ga-btn-ghost" onClick={() => setEditing(true)}>
                <Pencil size={14} /> Termin bearbeiten
              </button>
            )}
          </>
        )}
      </div>

      {perms.vote && view.rsvp && (
        <Section icon={ThumbsUp} title="Bist du dabei?">
          <div className="gv-rsvp">
            <button type="button" disabled={busy}
              className={`gv-rsvp-btn yes${view.rsvp.my_vote === 'yes' ? ' active' : ''}`}
              onClick={() => act(() => guestApi.vote(guestToken, view.rsvp.my_vote === 'yes' ? null : 'yes'), setView)}>
              <ThumbsUp size={16} /> Zusagen <span className="gv-count">{view.rsvp.yes_count}</span>
            </button>
            <button type="button" disabled={busy}
              className={`gv-rsvp-btn no${view.rsvp.my_vote === 'no' ? ' active' : ''}`}
              onClick={() => act(() => guestApi.vote(guestToken, view.rsvp.my_vote === 'no' ? null : 'no'), setView)}>
              <ThumbsDown size={16} /> Absagen <span className="gv-count">{view.rsvp.no_count}</span>
            </button>
          </div>
        </Section>
      )}

      {perms.view_participants && Array.isArray(view.participants) && (
        <Section icon={Users} title={`Teilnehmer (${view.participants.length})`}>
          <ul className="gv-people">
            {view.participants.map((p) => (
              <li key={p.key}>
                <AvatarBadge name={p.name} color={p.color} size={28} />
                <span className="gv-person-name">{p.name}{p.is_me ? ' (du)' : ''}</span>
                {p.kind === 'organizer' && <span className="ga-pill">Organisator</span>}
                {p.is_guest && <span className="ga-guest-badge">Gast</span>}
                {p.rsvp && <span className={`ga-rsvp ga-rsvp-${p.rsvp}`}>{RSVP_LABEL[p.rsvp]}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {perms.view_items && Array.isArray(view.items) && (
        <Section icon={ListChecks} title="Aufgaben">
          {view.items.length === 0 ? <p className="ga-muted ga-small">Noch keine Aufgaben.</p> : (
            <ul className="ga-items">
              {view.items.map((it) => (
                <li key={it.id} className={`ga-item${it.done ? ' done' : ''}`}>
                  <button type="button" className="ga-item-check"
                    disabled={busy || !(it.is_mine && perms.complete_own_items)}
                    aria-label={it.done ? 'Wieder öffnen' : 'Als erledigt markieren'}
                    onClick={() => act(() => guestApi.updateItem(guestToken, it.id, { done: !it.done }), (r) => setView((v) => ({ ...v, items: r.items })))}>
                    {it.done ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                  </button>
                  <span className="ga-item-title">{it.title}</span>
                  {it.assignee ? (
                    <span className="ga-item-assignee">
                      {it.is_mine ? 'Du' : it.assignee.name}
                      {it.assignee.is_guest && !it.is_mine && <span className="ga-guest-badge">Gast</span>}
                    </span>
                  ) : perms.claim_items ? (
                    <button type="button" className="ga-btn ga-btn-small ga-btn-ghost" disabled={busy}
                      onClick={() => act(() => guestApi.updateItem(guestToken, it.id, { claim: true }), (r) => setView((v) => ({ ...v, items: r.items })))}>
                      <Hand size={13} /> Übernehmen
                    </button>
                  ) : <span className="ga-muted ga-small">offen</span>}
                  {it.is_mine && perms.claim_items && (
                    <button type="button" className="ga-icon-btn" title="Abgeben" aria-label="Abgeben" disabled={busy}
                      onClick={() => act(() => guestApi.updateItem(guestToken, it.id, { claim: false }), (r) => setView((v) => ({ ...v, items: r.items })))}>
                      <Undo2 size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {perms.view_notes && Array.isArray(view.notes) && view.notes.length > 0 && (
        <Section icon={StickyNote} title="Notizen">
          {view.notes.map((n) => (
            <details key={n.id} className="gv-note">
              <summary>{n.title}</summary>
              <p>{n.text}</p>
            </details>
          ))}
        </Section>
      )}

      {perms.view_files && Array.isArray(view.files) && view.files.length > 0 && (
        <Section icon={Paperclip} title="Dateien">
          <ul className="gv-files">
            {view.files.map((f) => (
              <li key={f.id}>
                <a href={guestFileUrl(f.url)} target="_blank" rel="noopener noreferrer">
                  <Download size={14} /> <span>{f.file_name}</span>
                </a>
                <span className="ga-muted ga-small">{formatSize(f.file_size)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {perms.comment && Array.isArray(view.comments) && (
        <Section icon={MessageCircle} title="Kommentare">
          {view.comments.length === 0 && <p className="ga-muted ga-small">Noch keine Kommentare.</p>}
          <ul className="gv-comments">
            {view.comments.map((c) => (
              <li key={c.id}>
                <div className="gv-comment-head">
                  <AvatarBadge name={c.author} color={c.author_color} size={20} />
                  <strong>{c.author}</strong>
                  {c.is_guest && <span className="ga-guest-badge">Gast</span>}
                  <span className="ga-muted ga-small">{format(new Date(c.created_at), 'd. MMM, HH:mm', { locale: de })}</span>
                  {c.is_mine && (
                    <button type="button" className="ga-icon-btn danger" aria-label="Kommentar löschen" disabled={busy}
                      onClick={() => act(() => guestApi.deleteComment(guestToken, c.id), (r) => setView((v) => ({ ...v, comments: r.comments })))}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
                <p>{c.text}</p>
              </li>
            ))}
          </ul>
          <form className="gv-comment-form" onSubmit={(e) => {
            e.preventDefault();
            const text = commentText.trim();
            if (!text) return;
            act(() => guestApi.addComment(guestToken, text), (r) => { setCommentText(''); setView((v) => ({ ...v, comments: r.comments })); });
          }}>
            <input className="ga-input" value={commentText} onChange={(e) => setCommentText(e.target.value)} placeholder="Kommentar schreiben…" maxLength={2000} />
            <button type="submit" className="ga-btn ga-btn-primary ga-btn-small" disabled={busy || !commentText.trim()} aria-label="Senden"><Send size={14} /></button>
          </form>
        </Section>
      )}

      {perms.invite_guests && (
        <Section icon={UserPlus} title="Weitere Gäste einladen">
          <GuestInviteBox guestToken={guestToken} title={event.title} guestName={guest.name} />
        </Section>
      )}

      <div className="gv-leave">
        <button type="button" className="ga-link-btn" onClick={leave}><LogOut size={14} /> Gastzugang beenden & meine Daten löschen</button>
      </div>

      <MarketingFooter />
    </div>
  );
}

function MarketingFooter() {
  return (
    <footer className="gv-footer">
      <p>Dieser Termin wurde mit <strong>{APP_NAME}</strong> organisiert.</p>
      <p className="ga-muted ga-small">Möchtest du deinen eigenen Kalender organisieren?</p>
      <Link to="/register" className="ga-btn ga-btn-small ga-btn-ghost"><Sparkles size={14} /> Eigenen Kalender erstellen</Link>
    </footer>
  );
}
