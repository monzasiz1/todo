import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPortalRoot } from '../utils/portalRoot';
import { motion, AnimatePresence } from 'framer-motion';
import { usePullToClose } from '../hooks/usePullToClose';
import {
  UserPlus, Link as LinkIcon, Copy, Check, Share2, MessageCircle, Send, Mail, Smartphone,
  Trash2, RefreshCw, ChevronDown, ChevronUp, Sparkles, ArrowRight, Clock, Users, X, ShieldCheck,
} from 'lucide-react';
import { api, getPublicAppOrigin } from '../utils/api';
import { useTaskStore } from '../store/taskStore';
import UpgradeModal from './UpgradeModal';
import AvatarBadge from './AvatarBadge';
import {
  GUEST_PERMISSION_AREAS, GUEST_EXTRA_PERMISSIONS, getAreaLevel, setAreaLevel, GUEST_PRESETS, GUEST_DURATIONS, DEFAULT_GUEST_PRESET,
  normalizePermissions, togglePermission, matchPreset, formatRemaining, buildGuestInviteText,
} from '../lib/guestAccess';
import './GuestAccess.css';

function toLocalInputValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* Fallback unten */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  } catch { return false; }
}

const RSVP_LABEL = { yes: 'Zugesagt', no: 'Abgesagt' };

// onChange erhaelt eine Funktion (perms) => neuePerms
function PermissionToggles({ value, onChange, disabled }) {
  return (
    <div className="ga-perm-list">
      {GUEST_PERMISSION_AREAS.map((area) => {
        const level = getAreaLevel(value, area);
        const levels = [
          !area.viewLocked && { id: 'off', label: 'Aus' },
          { id: 'view', label: 'Ansehen' },
          area.act && { id: 'act', label: area.actLabel || 'Mitmachen' },
        ].filter(Boolean);
        return (
          <div key={area.id} className="ga-perm-row ga-perm-area">
            <span className="ga-perm-text">
              <span className="ga-perm-label">{area.label}</span>
              {area.hint && <span className="ga-perm-hint">{area.hint}</span>}
            </span>
            <div className="ga-perm-seg" role="radiogroup" aria-label={area.label}>
              {levels.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  role="radio"
                  aria-checked={level === l.id}
                  className={`ga-perm-seg-btn${level === l.id ? ' active' : ''}${l.id === 'off' ? ' off' : ''}`}
                  disabled={disabled || (levels.length === 1)}
                  onClick={() => { if (level !== l.id) onChange((p) => setAreaLevel(p, area, l.id)); }}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {GUEST_EXTRA_PERMISSIONS.map((p) => (
        <label key={p.key} className="ga-perm-row">
          <span className="ga-perm-text">
            <span className="ga-perm-label">{p.label}</span>
          </span>
          <input
            type="checkbox"
            className="ga-switch"
            checked={!!value[p.key]}
            disabled={disabled}
            onChange={() => onChange((prev) => togglePermission(prev, p.key))}
          />
        </label>
      ))}
    </div>
  );
}

function ShareLinkPanel({ url, title, organizerName, onDone }) {
  const [copied, setCopied] = useState(false);
  const text = buildGuestInviteText({ title, url, organizerName });
  const canNative = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const isIOS = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent || '');
  const open = (href) => { try { window.open(href, '_blank', 'noopener,noreferrer'); } catch { /* noop */ } };

  const actions = [
    canNative && { key: 'native', icon: Share2, label: 'Teilen…', tone: 'primary',
      onClick: () => navigator.share({ title: title || 'Einladung', text, url }).catch(() => {}) },
    { key: 'wa', icon: MessageCircle, label: 'WhatsApp', tone: 'whatsapp',
      onClick: () => open(`https://wa.me/?text=${encodeURIComponent(text)}`) },
    { key: 'sms', icon: Smartphone, label: 'SMS', tone: 'neutral',
      onClick: () => { window.location.href = `sms:${isIOS ? '&' : '?'}body=${encodeURIComponent(text)}`; } },
    { key: 'mail', icon: Mail, label: 'E-Mail', tone: 'mail',
      onClick: () => { window.location.href = `mailto:?subject=${encodeURIComponent(`Einladung: ${title || 'Termin'}`)}&body=${encodeURIComponent(text)}`; } },
    { key: 'tg', icon: Send, label: 'Telegram', tone: 'telegram',
      onClick: () => open(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text.replace(url, '').trim())}`) },
    { key: 'copy', icon: copied ? Check : Copy, label: copied ? 'Kopiert!' : 'Link kopieren', tone: copied ? 'success' : 'link',
      onClick: async () => { if (await copyText(url)) { setCopied(true); setTimeout(() => setCopied(false), 1600); } } },
  ].filter(Boolean);

  return (
    <div className="ga-share-panel">
      <div className="ga-share-head"><Check size={16} /> Einladungslink erstellt</div>
      <div className="ga-link-box">
        <LinkIcon size={14} />
        <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Einladungslink" />
      </div>
      <p className="ga-muted">
        Aus Sicherheitsgründen wird der Link nur jetzt angezeigt. Du kannst später jederzeit einen neuen Link erzeugen.
      </p>
      <div className="share-actions-grid">
        {actions.map(({ key, icon: Icon, label, tone, onClick }) => (
          <button key={key} type="button" className={`share-action share-action-${tone}`} onClick={onClick}>
            <span className="share-action-icon"><Icon size={22} /></span>
            <span className="share-action-label">{label}</span>
          </button>
        ))}
      </div>
      <button type="button" className="ga-btn ga-btn-secondary" onClick={onDone}>Fertig</button>
    </div>
  );
}

export default function GuestAccessSheet({ task, open, onClose }) {
  const addToast = useTaskStore((s) => s.addToast);
  const [loading, setLoading] = useState(true);
  const [invites, setInvites] = useState([]);
  const [canCreate, setCanCreate] = useState(false);
  const [loadError, setLoadError] = useState(null);

  const [label, setLabel] = useState('');
  const [multi, setMulti] = useState(false);
  const [maxGuests, setMaxGuests] = useState(10);
  const [duration, setDuration] = useState('7d');
  const [customDate, setCustomDate] = useState(() => toLocalInputValue(new Date(Date.now() + 7 * 86400000)));
  const [perms, setPerms] = useState(() => normalizePermissions(GUEST_PRESETS.find((p) => p.id === DEFAULT_GUEST_PRESET).permissions));
  const [showPermDetails, setShowPermDetails] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createdUrl, setCreatedUrl] = useState(null);
  const [expanded, setExpanded] = useState(null); // `g<id>` | `i<id>`
  const [busyId, setBusyId] = useState(null);

  const organizerName = useMemo(() => {
    try { return String(JSON.parse(localStorage.getItem('user') || 'null')?.name || '').split(/\s+/)[0]; } catch { return ''; }
  }, []);

  const load = useCallback(async () => {
    if (!task?.id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getGuestInvites(task.id);
      setInvites(Array.isArray(res?.invites) ? res.invites : []);
      setCanCreate(res?.can_create === true);
    } catch (err) {
      setLoadError(err?.message || 'Gastzugänge konnten nicht geladen werden');
    } finally {
      setLoading(false);
    }
  }, [task?.id]);

  useEffect(() => { if (open) { setCreatedUrl(null); load(); } }, [open, load]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const presetId = matchPreset(perms);
  const minCustom = toLocalInputValue(new Date(Date.now() + 3600000));
  const maxCustom = toLocalInputValue(new Date(Date.now() + 90 * 86400000));

  const handleCreate = async () => {
    if (!canCreate) { goToPricing(); return; }
    setCreating(true);
    try {
      const payload = {
        taskId: task.id,
        label: label.trim() || null,
        max_guests: multi ? Math.min(Math.max(Number(maxGuests) || 2, 2), 50) : 1,
        permissions: perms,
        duration,
      };
      if (duration === 'custom') {
        const d = new Date(customDate);
        if (Number.isNaN(d.getTime())) { addToast?.('Bitte ein gültiges Ablaufdatum wählen'); setCreating(false); return; }
        payload.expires_at = d.toISOString();
      }
      const res = await api.createGuestInvite(payload);
      setCreatedUrl(`${getPublicAppOrigin()}${res.path}`);
      setLabel('');
      await load();
    } catch (err) {
      // 402 zeigt der zentrale UpgradeGate-Listener bereits an.
      if (!err?.upgradeRequired) addToast?.(err?.message || 'Link konnte nicht erstellt werden');
    } finally {
      setCreating(false);
    }
  };

  const handleRotate = async (invite) => {
    setBusyId(`i${invite.id}`);
    try {
      const res = await api.rotateGuestInvite(invite.id);
      setCreatedUrl(`${getPublicAppOrigin()}${res.path}`);
      addToast?.('Neuer Link erstellt – der alte Link funktioniert nicht mehr');
    } catch (err) {
      if (!err?.upgradeRequired) addToast?.(err?.message || 'Link konnte nicht erneuert werden');
    } finally { setBusyId(null); }
  };

  const handleRevoke = async (invite) => {
    const n = invite.guests?.length || 0;
    const msg = n > 0
      ? `Link widerrufen? ${n === 1 ? 'Der Gast verliert' : `${n} Gäste verlieren`} sofort den Zugriff. Gastnamen, Kommentare und Zusagen der Gäste werden gelöscht.`
      : 'Link widerrufen? Er funktioniert danach nicht mehr.';
    if (!window.confirm(msg)) return;
    setBusyId(`i${invite.id}`);
    try {
      await api.revokeGuestInvite(invite.id);
      setInvites((prev) => prev.filter((i) => i.id !== invite.id));
      addToast?.('Gastzugang widerrufen');
    } catch (err) {
      addToast?.(err?.message || 'Widerruf fehlgeschlagen');
    } finally { setBusyId(null); }
  };

  const handleRemoveGuest = async (guest) => {
    if (!window.confirm(`${guest.name} entfernen? Der Zugriff endet sofort, Kommentare und Zusagen von ${guest.name} werden gelöscht.`)) return;
    setBusyId(`g${guest.id}`);
    try {
      await api.removeGuest(guest.id);
      setInvites((prev) => prev.map((inv) => ({ ...inv, guests: (inv.guests || []).filter((g) => g.id !== guest.id) })));
    } catch (err) {
      addToast?.(err?.message || 'Gast konnte nicht entfernt werden');
    } finally { setBusyId(null); }
  };

  const handleGuestPerm = async (guest, apply) => {
    const next = normalizePermissions(apply(normalizePermissions(guest.permissions)));
    setInvites((prev) => prev.map((inv) => ({
      ...inv, guests: (inv.guests || []).map((g) => (g.id === guest.id ? { ...g, permissions: next } : g)),
    })));
    try {
      await api.updateGuestPermissions(guest.id, next);
    } catch (err) {
      if (!err?.upgradeRequired) addToast?.(err?.message || 'Rechte konnten nicht gespeichert werden');
      load();
    }
  };

  const handleInvitePerm = async (invite, apply) => {
    const next = normalizePermissions(apply(normalizePermissions(invite.permissions)));
    setBusyId(`i${invite.id}`);
    try {
      const res = await api.updateGuestInvite(invite.id, { permissions: next });
      if (Array.isArray(res?.invites)) setInvites(res.invites);
    } catch (err) {
      if (!err?.upgradeRequired) addToast?.(err?.message || 'Rechte konnten nicht gespeichert werden');
    } finally { setBusyId(null); }
  };

  const isSheet = typeof window !== 'undefined' && window.innerWidth < 720;
  // Handy: ueberall nach unten ziehen schliesst – wie Termin-Details.
  const { pullOffset, isPulling, pullHandlers } = usePullToClose({ enabled: open && isSheet, onClose });
  // Upgrade-Fenster (wie bei Statistiken) – liegt per z-index ueber dem Sheet.
  const [showUpgrade, setShowUpgrade] = useState(false);
  const goToPricing = () => setShowUpgrade(true);
  if (!task || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            className="modal-overlay share-sheet-overlay"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
          >
            <motion.div
              className={`share-sheet ga-sheet${isPulling ? ' is-pulling' : ''}`}
              style={isSheet ? { '--pull': Math.min(1, pullOffset / 420) } : undefined}
              initial={isSheet ? { y: '100%' } : { opacity: 0, y: 16, scale: 0.97 }}
              animate={isSheet ? { y: pullOffset } : { opacity: 1, y: 0, scale: 1 }}
              exit={isSheet ? { y: '100%' } : { opacity: 0, y: 16, scale: 0.97 }}
              transition={isPulling ? { duration: 0 } : { type: 'spring', damping: 30, stiffness: 320, mass: 0.8 }}
              onClick={(e) => e.stopPropagation()}
              role="dialog" aria-modal="true" aria-label="Gast einladen"
              {...pullHandlers}
            >
              <div className="share-sheet-handle" aria-hidden="true" />
              <div className="share-sheet-head">
                <div className="share-sheet-head-left">
                  <span className="share-sheet-head-icon"><UserPlus size={18} /></span>
                  <div>
                    <div className="share-sheet-title">Gast einladen</div>
                    <div className="share-sheet-subtitle">Für „{task.title}“ – ohne Account, ohne App</div>
                  </div>
                </div>
                <button type="button" className="ga-icon-btn" onClick={onClose} aria-label="Schließen"><X size={18} /></button>
              </div>

              {createdUrl ? (
                <ShareLinkPanel url={createdUrl} title={task.title} organizerName={organizerName} onDone={() => setCreatedUrl(null)} />
              ) : (
                <div className="ga-card">
                  {!canCreate && !loading && (
                    <div className="ga-pro-hint">
                      <span className="ga-pro-hint-icon"><Sparkles size={18} /></span>
                      <div className="ga-pro-hint-text">
                        <strong>Gastlinks sind ein Pro-Feature</strong>
                        <span>Lade Menschen ohne Account zu deinen Terminen ein – mit Pro oder Team.</span>
                      </div>
                      <button type="button" className="ga-pro-hint-btn" onClick={goToPricing}>
                        Pro ansehen <ArrowRight size={14} />
                      </button>
                    </div>
                  )}

                  <label className="ga-field">
                    <span className="ga-field-label">Für wen? <span className="ga-muted">(optional)</span></span>
                    <input
                      className="ga-input" value={label} maxLength={60}
                      placeholder="z. B. Sarah oder „Nachbarn“"
                      onChange={(e) => setLabel(e.target.value)}
                    />
                  </label>

                  <div className="ga-field">
                    <span className="ga-field-label"><Users size={13} /> Wer darf den Link nutzen?</span>
                    <div className="ga-chips">
                      <button type="button" className={`ga-chip${!multi ? ' active' : ''}`} onClick={() => setMulti(false)}>Eine Person</button>
                      <button type="button" className={`ga-chip${multi ? ' active' : ''}`} onClick={() => setMulti(true)}>Mehrere Personen</button>
                    </div>
                    {multi && (
                      <div className="ga-inline">
                        <span className="ga-muted">bis zu</span>
                        <input
                          type="number" className="ga-input ga-input-num" min={2} max={50}
                          value={maxGuests} onChange={(e) => setMaxGuests(e.target.value)}
                        />
                        <span className="ga-muted">Gäste, jeder mit eigenem Namen</span>
                      </div>
                    )}
                  </div>

                  <div className="ga-field">
                    <span className="ga-field-label"><Clock size={13} /> Gültig für</span>
                    <div className="ga-chips">
                      {GUEST_DURATIONS.map((d) => (
                        <button key={d.id} type="button" className={`ga-chip${duration === d.id ? ' active' : ''}`} onClick={() => setDuration(d.id)}>
                          {d.label}
                        </button>
                      ))}
                    </div>
                    {duration === 'custom' && (
                      <input
                        type="datetime-local" className="ga-input" value={customDate}
                        min={minCustom} max={maxCustom} onChange={(e) => setCustomDate(e.target.value)}
                      />
                    )}
                    <span className="ga-muted">Danach werden Link, Gastname und Gastdaten automatisch gelöscht.</span>
                  </div>

                  <div className="ga-field">
                    <span className="ga-field-label"><ShieldCheck size={13} /> Was darf der Gast?</span>
                    <div className="ga-chips">
                      {GUEST_PRESETS.map((p) => (
                        <button
                          key={p.id} type="button"
                          className={`ga-chip${presetId === p.id ? ' active' : ''}`}
                          onClick={() => setPerms(normalizePermissions(p.permissions))}
                        >{p.label}</button>
                      ))}
                      {!presetId && <span className="ga-chip active">Individuell</span>}
                    </div>
                    <button type="button" className="ga-link-btn" onClick={() => setShowPermDetails((s) => !s)}>
                      {showPermDetails ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Einzeln anpassen
                    </button>
                    {showPermDetails && (
                      <PermissionToggles value={perms} onChange={(apply) => setPerms((prev) => apply(prev))} />
                    )}
                  </div>

                  <button type="button" className="ga-btn ga-btn-primary" onClick={handleCreate} disabled={creating || loading}>
                    <LinkIcon size={16} /> {creating ? 'Erstelle Link…' : 'Einladungslink erstellen'}
                  </button>
                </div>
              )}

              <div className="ga-section-title">Aktive Gastzugänge</div>
              {loading ? (
                <div className="ga-muted ga-pad">Lädt…</div>
              ) : loadError ? (
                <div className="ga-error">{loadError}</div>
              ) : invites.length === 0 ? (
                <div className="ga-muted ga-pad">Noch keine Gäste eingeladen.</div>
              ) : (
                <div className="ga-invite-list">
                  {invites.map((inv) => (
                    <div key={inv.id} className="ga-invite">
                      <div className="ga-invite-head">
                        <div className="ga-invite-title">
                          <LinkIcon size={14} />
                          <span>{inv.label || (inv.max_guests > 1 ? 'Gruppen-Link' : 'Persönlicher Link')}</span>
                          {inv.created_by_guest_name && <span className="ga-muted">· von {inv.created_by_guest_name}</span>}
                        </div>
                        <span className="ga-pill">{formatRemaining(inv.expires_at)}</span>
                      </div>
                      <div className="ga-muted ga-small">
                        {inv.guests?.length || 0} / {inv.max_guests} {inv.max_guests === 1 ? 'Gast' : 'Gäste'} beigetreten
                      </div>

                      {(inv.guests || []).map((g) => (
                        <div key={g.id} className="ga-guest">
                          <div className="ga-guest-row">
                            <AvatarBadge name={g.name} color={g.avatar_color} size={26} />
                            <span className="ga-guest-name">{g.name}</span>
                            <span className="ga-guest-badge">Gast</span>
                            {g.rsvp && <span className={`ga-rsvp ga-rsvp-${g.rsvp}`}>{RSVP_LABEL[g.rsvp]}</span>}
                            <span className="ga-spacer" />
                            <button type="button" className="ga-icon-btn" title="Rechte" aria-label={`Rechte von ${g.name}`}
                              onClick={() => setExpanded(expanded === `g${g.id}` ? null : `g${g.id}`)}>
                              <ShieldCheck size={15} />
                            </button>
                            <button type="button" className="ga-icon-btn danger" title="Entfernen" aria-label={`${g.name} entfernen`}
                              disabled={busyId === `g${g.id}`} onClick={() => handleRemoveGuest(g)}>
                              <Trash2 size={15} />
                            </button>
                          </div>
                          {expanded === `g${g.id}` && (
                            <PermissionToggles value={normalizePermissions(g.permissions)} onChange={(apply) => handleGuestPerm(g, apply)} />
                          )}
                        </div>
                      ))}

                      {expanded === `i${inv.id}` && (
                        <>
                          <div className="ga-muted ga-small">Rechte für diesen Link (gilt auch für bereits beigetretene Gäste):</div>
                          <PermissionToggles
                            value={normalizePermissions(inv.permissions)}
                            disabled={busyId === `i${inv.id}`}
                            onChange={(apply) => handleInvitePerm(inv, apply)}
                          />
                        </>
                      )}

                      <div className="ga-invite-actions">
                        <button type="button" className="ga-btn ga-btn-small ga-btn-ghost"
                          onClick={() => setExpanded(expanded === `i${inv.id}` ? null : `i${inv.id}`)}>
                          <ShieldCheck size={14} /> Rechte
                        </button>
                        <button type="button" className="ga-btn ga-btn-small ga-btn-ghost" disabled={busyId === `i${inv.id}`}
                          onClick={() => handleRotate(inv)}>
                          <RefreshCw size={14} /> Neuer Link
                        </button>
                        <button type="button" className="ga-btn ga-btn-small ga-btn-danger" disabled={busyId === `i${inv.id}`}
                          onClick={() => handleRevoke(inv)}>
                          <Trash2 size={14} /> Widerrufen
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      {showUpgrade && <UpgradeModal feature="guestAccess" onClose={() => setShowUpgrade(false)} />}
    </>,
    getPortalRoot()
  );
}
