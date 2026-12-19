import BeeAvatar from './BeeAvatar';
import { motion, AnimatePresence } from 'framer-motion';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTaskStore } from '../store/taskStore';
import { useGroupStore } from '../store/groupStore';
import { useNotesStore } from '../store/notesStore';
import { htmlToPlain } from '../lib/noteFormat';
import NoteEditorModal from './NoteEditorModal';
import { lockScroll, unlockScroll } from '../utils/scrollLock';
import { api } from '../utils/api';

// Im Kalender-Vollbild ist nur das Vollbild-Element sichtbar: Fenster dort
// einhaengen, sonst oeffnen sie unsichtbar "im Hintergrund".
function formatTimeSpan(start, end) {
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

function getPortalRoot() {
  if (typeof document === 'undefined') return null;
  return document.fullscreenElement
    || document.webkitFullscreenElement
    || document.querySelector('.calendar-is-fullscreen')
    || document.body;
}
import {
  X, ArrowLeft, Calendar, CalendarCheck, Clock, Tag, Flag, CheckCircle2, Circle,
  Trash2, AlertTriangle, Repeat, Bell, FileText, ListChecks,
  Users, UserCheck, Eye, Edit3, Share2, MoreVertical, MessageCircle, Send, Video, ThumbsUp, ThumbsDown,
  Lock, ChevronDown, MapPin, ExternalLink, StickyNote, Link2, Link2Off, Search, UserPlus
} from 'lucide-react';
import { format, parseISO, isToday, isTomorrow, isPast } from 'date-fns';
import { de } from 'date-fns/locale';
// TaskEditModal nur on-demand: oeffnet sich erst per Edit-Klick.
const TaskEditModal = lazy(() => import('./TaskEditModal'));
const ShareTaskSheet = lazy(() => import('./ShareTaskSheet'));
const GuestAccessSheet = lazy(() => import('./GuestAccessSheet'));
import EventGuestsSection, { EventItemsSection, EventPollSection } from './EventGuestsSection';
import TaskAttachments from './TaskAttachments';
import AvatarBadge from './AvatarBadge';
import DeleteTaskChoiceModal from './DeleteTaskChoiceModal';
import { isRecurringTask, getSeriesParentId, getRecurrenceLabel } from '../lib/taskSeries';
import { canEditTask, canManageGroupNotes, canAttachFiles } from '../lib/groupTaskAccess';

// ── Abstimmung: sofort anzeigen statt nachladen ─────────────────────────
// Die Aufgabe bringt die Zahlen (und die eigene Stimme) schon aus der Liste
// mit; vollstaendige Ergebnisse (Namen) werden pro Task im Speicher gehalten,
// damit erneutes Oeffnen ohne Wartezeit den letzten Stand zeigt.
const EMPTY_TASK_VOTES = { yes_count: 0, no_count: 0, yes_users: [], no_users: [], unanswered_users: [], my_vote: null, member_count: null, unanswered_count: null };
const taskVoteCache = new Map();
// Kommentare ebenso: erneutes Oeffnen zeigt sofort den letzten Stand.
const commentCache = new Map();
// Offene Termine still aktualisieren (Stimmen, Aufgaben, Kommentare anderer).
const LIVE_REFRESH_MS = 15000;

function normalizeTaskVotes(res) {
  return {
    yes_count: Number(res?.yes_count || 0),
    no_count: Number(res?.no_count || 0),
    yes_users: Array.isArray(res?.yes_users) ? res.yes_users : [],
    no_users: Array.isArray(res?.no_users) ? res.no_users : [],
    unanswered_users: Array.isArray(res?.unanswered_users) ? res.unanswered_users : [],
    my_vote: res?.my_vote === 'yes' || res?.my_vote === 'no' ? res.my_vote : null,
    member_count: Number.isFinite(Number(res?.member_count)) ? Number(res.member_count) : null,
    unanswered_count: Number.isFinite(Number(res?.unanswered_count)) ? Number(res.unanswered_count) : null,
  };
}

function seedTaskVotes(task) {
  if (!task?.id || task?.enable_group_rsvp !== true) return EMPTY_TASK_VOTES;
  const cached = taskVoteCache.get(String(task.id));
  if (cached) return cached;
  const memberCount = Number(task.vote_member_count);
  const unanswered = Number(task.vote_unanswered_count);
  return {
    ...EMPTY_TASK_VOTES,
    yes_count: Number(task.vote_yes_count || 0),
    no_count: Number(task.vote_no_count || 0),
    my_vote: task.vote_my_status === 'yes' || task.vote_my_status === 'no' ? task.vote_my_status : null,
    member_count: Number.isFinite(memberCount) && memberCount > 0 ? memberCount : null,
    unanswered_count: Number.isFinite(unanswered) && memberCount > 0 ? Math.max(0, unanswered) : null,
  };
}

const priorityConfig = {
  low: { label: 'Niedrig', color: 'var(--success)', icon: Flag },
  medium: { label: 'Mittel', color: 'var(--primary)', icon: Flag },
  high: { label: 'Hoch', color: 'var(--warning)', icon: Flag },
  urgent: { label: 'Dringend', color: 'var(--danger)', icon: AlertTriangle },
};

// ── Drum / Wheel Picker ────────────────────────────────────────
const DRUM_H = 44;
const HOUR_ITEMS = Array.from({ length: 24 }, (_, i) => { const s = String(i).padStart(2, '0'); return { value: s, label: s }; });
const MINUTE_ITEMS = Array.from({ length: 12 }, (_, i) => { const s = String(i * 5).padStart(2, '0'); return { value: s, label: s }; });

// Endlos-Rad: Stunden/Minuten laufen nach 23 → 00 bzw. 55 → 00 weiter.
const WHEEL_LOOP_COPIES = 9;
function findWheelIndex(items, value) {
  const exact = items.findIndex((it) => it.value === value);
  if (exact >= 0) return exact;
  const n = Number(value);
  if (value !== '' && value != null && Number.isFinite(n)) {
    let best = 0;
    let bestDiff = Infinity;
    items.forEach((it, i) => {
      const d = Math.abs(Number(it.value) - n);
      if (d < bestDiff) { bestDiff = d; best = i; }
    });
    return best;
  }
  return 0;
}

function WheelCol({ items, initialValue, onChange, loop = false }) {
  const ref = useRef(null);
  const timerRef = useRef(null);
  const len = items.length;
  const copies = loop ? WHEEL_LOOP_COPIES : 1;
  const midBase = loop ? Math.floor(WHEEL_LOOP_COPIES / 2) * len : 0;
  const [rawIdx, setRawIdx] = useState(() => midBase + findWheelIndex(items, initialValue));
  const rawRef = useRef(rawIdx);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = rawRef.current * DRUM_H;
    return () => clearTimeout(timerRef.current);
  }, []); // eslint-disable-line

  const settle = () => {
    const el = ref.current;
    if (!el) return;
    let raw = Math.round(el.scrollTop / DRUM_H);
    raw = Math.max(0, Math.min(raw, len * copies - 1));
    const real = ((raw % len) + len) % len;
    // Bei Endlos-Rädern unauffällig in die mittlere Kopie zurückspringen,
    // damit man in beide Richtungen beliebig weiterdrehen kann.
    if (loop && Math.abs(raw - (midBase + real)) >= len) {
      raw = midBase + real;
      el.scrollTop = raw * DRUM_H;
    }
    rawRef.current = raw;
    setRawIdx(raw);
    onChange(items[real].value);
  };

  const onScroll = () => {
    const el = ref.current;
    if (el) {
      const live = Math.max(0, Math.min(Math.round(el.scrollTop / DRUM_H), len * copies - 1));
      if (live !== rawRef.current) { rawRef.current = live; setRawIdx(live); }
    }
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(settle, 120);
  };

  const pick = (raw) => {
    if (!ref.current) return;
    ref.current.scrollTo({ top: raw * DRUM_H, behavior: 'smooth' });
  };

  const rows = [];
  for (let c = 0; c < copies; c += 1) {
    for (let i = 0; i < len; i += 1) {
      const raw = c * len + i;
      const dist = Math.abs(raw - rawIdx);
      rows.push(
        <div
          key={`${c}-${items[i].value}`}
          className={`drum-item${dist === 0 ? ' sel' : dist === 1 ? ' near' : ''}`}
          onClick={() => pick(raw)}
        >
          {items[i].label}
        </div>
      );
    }
  }

  return (
    <div className="drum-col-wrap" data-no-swipe="true">
      <div className="drum-sel-stripe" />
      <div className="drum-col" ref={ref} onScroll={onScroll}>
        <div className="drum-spacer" />
        {rows}
        <div className="drum-spacer" />
      </div>
      <div className="drum-fade-t" />
      <div className="drum-fade-b" />
    </div>
  );
}
// ────────────────────────────────────────────────────────────────

// pageMode=true → renders as a scrollable page (mobile/tablet)
// pageMode=false (default) → renders as a modal popup (desktop)
export default function TaskDetailModal({ task: taskProp, onClose, onUpdated, pageMode = false, hidePrivateShareInfo = false }) {
  // Änderungen aus dem Fenster selbst (Uhrzeit-Rad, Bearbeiten) sofort
  // anzeigen, ohne dass der Aufrufer den Termin neu laden oder schließen muss.
  const [taskPatch, setTaskPatch] = useState(null);
  useEffect(() => { setTaskPatch(null); }, [taskProp?.id]);
  const task = useMemo(
    () => (taskPatch && taskProp ? { ...taskProp, ...taskPatch } : taskProp),
    [taskProp, taskPatch]
  );
  const applyTaskPatch = (updated) => {
    if (updated && typeof updated === 'object') setTaskPatch((prev) => ({ ...(prev || {}), ...updated }));
  };
  const toggleTask = useTaskStore((s) => s.toggleTask);
  const deleteTask = useTaskStore((s) => s.deleteTask);
  const fetchTasks = useTaskStore((s) => s.fetchTasks);
  const addToast = useTaskStore((s) => s.addToast);
  const notesAll = useNotesStore((s) => s.notes);
  const updateNoteStore = useNotesStore((s) => s.updateNote);
  const deleteNoteStore = useNotesStore((s) => s.deleteNote);
  const completeNoteStore = useNotesStore((s) => s.completeNote);
  const fetchNotesStore = useNotesStore((s) => s.fetchNotes);
  const navigate = useNavigate();
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [notePickerQuery, setNotePickerQuery] = useState('');
  const [openNoteId, setOpenNoteId] = useState(null);
  const [friends, setFriends] = useState([]);
  const [freshSender, setFreshSender] = useState(null); // cached-Task-unabhängige Sender-Daten
  const [showEdit, setShowEdit] = useState(false);
  const [showSharePanel, setShowSharePanel] = useState(false);
  const [shareVisibility, setShareVisibility] = useState('private');
  const [sharePermissions, setSharePermissions] = useState([]);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareSaving, setShareSaving] = useState(false);
  const [showSubgroupList, setShowSubgroupList] = useState(false);
  const [groupSubgroups, setGroupSubgroups] = useState([]);
  const [showSubgroupPicker, setShowSubgroupPicker] = useState(false);
  const [subgroupSaving, setSubgroupSaving] = useState(false);
  const [showDateTimeEdit, setShowDateTimeEdit] = useState(false);
  const [dtDate, setDtDate] = useState('');
  const [dtHour, setDtHour] = useState('12');
  const [dtMinute, setDtMinute] = useState('00');
  const [dtEndHour, setDtEndHour] = useState('13');
  const [dtEndMinute, setDtEndMinute] = useState('00');
  const [dtEndEnabled, setDtEndEnabled] = useState(false);
  const [dtDateEnd, setDtDateEnd] = useState('');
  const [dtEndDateEnabled, setDtEndDateEnabled] = useState(false);
  const [dtSaving, setDtSaving] = useState(false);
  const [sharingToChat, setSharingToChat] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showShareMenu, setShowShareMenu] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [guestSheetOpen, setGuestSheetOpen] = useState(false);
  const [guestRefreshKey, setGuestRefreshKey] = useState(0);
  // null = noch unbekannt; wird von der Aufgaben-Karte gemeldet
  const [eventItemsEnabled, setEventItemsEnabled] = useState(null);
  const [showMapChoice, setShowMapChoice] = useState(false);
  const [mapChoicePos, setMapChoicePos] = useState(null);
  const mapBtnRef = useRef(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [comments, setComments] = useState(() => (task?.id ? commentCache.get(String(task.id)) || [] : []));
  const [taskVotes, setTaskVotes] = useState(() => seedTaskVotes(task));
  const [liveTick, setLiveTick] = useState(0);
  // Lokale Aenderungen erhoehen den Zaehler; aeltere Abrufe werden dann verworfen,
  // damit nichts kurz zurueckspringt.
  const voteSeqRef = useRef(0);
  const votePendingRef = useRef(false);
  const commentSeqRef = useRef(0);
  const [voting, setVoting] = useState(false);
  const [votesOpen, setVotesOpen] = useState(null);
  const menuRef = useRef(null);
  const emojiPickerRef = useRef(null);
  const swipeRef = useRef({ startY: 0, active: false });
  const pullRafRef = useRef(null);
  const pullNextRef = useRef(0);
  const pullOffsetRef = useRef(0);
  const [pullOffset, setPullOffset] = useState(0);
  const titleRef = useRef(null);
  const stickyTopRef = useRef(null);
  const [titleHidden, setTitleHidden] = useState(false);
  const [scrollDarkened, setScrollDarkened] = useState(false);
  const [pullHandleHidden, setPullHandleHidden] = useState(false);
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1024px)').matches
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1024px)');
    const handler = (e) => setIsMobile(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const currentUser = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('user') || 'null'); } catch { return null; }
  }, []);
  const currentUserId = currentUser?.id != null ? String(currentUser.id) : '';
  const isOwnerResolved = useMemo(() => {
    const ownerId = Number(task?.user_id);
    const selfId = Number(currentUser?.id);
    if (Number.isFinite(ownerId) && Number.isFinite(selfId)) {
      return ownerId === selfId;
    }
    return task?.is_owner === true;
  }, [task?.user_id, task?.is_owner, currentUser?.id]);
  const blockedShareUserIds = useMemo(() => {
    const set = new Set();
    const ownerId = Number(task?.user_id);
    const selfId = Number(currentUser?.id);
    if (Number.isFinite(ownerId)) set.add(ownerId);
    if (Number.isFinite(selfId)) set.add(selfId);
    return set;
  }, [task?.user_id, currentUser?.id]);

  const groupsFromStore = useGroupStore((s) => s.groups);
  const isGroupAdminTask = useMemo(() => {
    if (isOwnerResolved || !task?.group_id) return false;
    if (task?.my_group_role === 'owner' || task?.my_group_role === 'admin') return true;
    const grp = (groupsFromStore || []).find((g) => String(g.id) === String(task.group_id));
    return grp?.role === 'owner' || grp?.role === 'admin';
  }, [isOwnerResolved, task?.group_id, task?.my_group_role, groupsFromStore]);

  const [deleteChoiceOpen, setDeleteChoiceOpen] = useState(false);

  // Swipe down to close on mobile
  const queuePullOffset = (next) => {
    pullNextRef.current = next;
    if (pullRafRef.current !== null) return;
    pullRafRef.current = window.requestAnimationFrame(() => {
      pullRafRef.current = null;
      setPullOffset((prev) => (prev === pullNextRef.current ? prev : pullNextRef.current));
    });
  };

  const handleTouchStart = (e) => {
    if (!isMobile) return;
    // Räder (Datum/Uhrzeit) und andere Scroll-Bereiche dürfen das Fenster nicht schließen.
    if (e.target?.closest?.('[data-no-swipe]')) { swipeRef.current = { startY: 0, active: false }; return; }
    swipeRef.current = { startY: e.touches[0].clientY, active: true };
  };
  const handleTouchMove = (e) => {
    if (!isMobile || !swipeRef.current.active) return;
    const dy = e.touches[0].clientY - swipeRef.current.startY;

    // Only pull down when content is already at top.
    if (dy <= 0 || e.currentTarget.scrollTop > 0) {
      if (pullOffsetRef.current !== 0) {
        pullOffsetRef.current = 0;
        queuePullOffset(0);
      }
      return;
    }

    // Prevent iOS rubber-band/background scroll and move modal itself instead.
    if (e.cancelable) e.preventDefault();
    const maxPull = Math.max(420, (typeof window !== 'undefined' ? window.innerHeight : 800) - 28);
    const resisted = Math.min(dy * 0.95, maxPull);
    pullOffsetRef.current = resisted;
    queuePullOffset(resisted);
  };
  const handleTouchEnd = (e) => {
    if (!isMobile || !swipeRef.current.active) return;
    const dy = e.changedTouches[0].clientY - swipeRef.current.startY;
    swipeRef.current.active = false;
    const shouldClose = dy > 130 && e.currentTarget.scrollTop <= 0;
    pullOffsetRef.current = 0;
    queuePullOffset(0);
    // Down swipe: close and return to underlying previous view.
    if (shouldClose) { onClose(); return; }
  };

  useEffect(() => {
    return () => {
      if (pullRafRef.current !== null) {
        window.cancelAnimationFrame(pullRafRef.current);
      }
    };
  }, []);

  // Notizen erst laden, wenn der Picker gebraucht wird. Beim bloßen Öffnen
  // der Task-Details ist ein zusätzlicher Listen-Request unnötig.
  useEffect(() => {
    if (!notePickerOpen) return;
    fetchNotesStore?.({ maxAgeMs: 30000 });
  }, [notePickerOpen, fetchNotesStore]);

  useEffect(() => {
    if (!isMobile || pageMode) return;
    const stopBackgroundTouchWhilePulling = (e) => {
      if (pullOffsetRef.current > 0 && e.cancelable) {
        e.preventDefault();
      }
    };
    document.addEventListener('touchmove', stopBackgroundTouchWhilePulling, { passive: false });
    return () => document.removeEventListener('touchmove', stopBackgroundTouchWhilePulling);
  }, [isMobile, pageMode]);

  useEffect(() => {
    // Lock background scroll while modal is open (desktop + mobile overlay mode)
    // pageMode stays unlocked because it is rendered as normal page content.
    if (pageMode) return;
    lockScroll();
    return () => unlockScroll();
  }, [pageMode]);

  useEffect(() => {
    const titleEl = titleRef.current;
    const stickyEl = stickyTopRef.current;
    if (!titleEl || !stickyEl) return;
    const check = () => {
      const titleRect = titleEl.getBoundingClientRect();
      const stickyRect = stickyEl.getBoundingClientRect();
      const scrolled = titleRect.top < stickyRect.bottom;
      // Show sticky title only when the full title row is behind the header
      setTitleHidden(titleRect.bottom < stickyRect.bottom);
      setScrollDarkened(scrolled);
      setPullHandleHidden(scrolled);
    };
    const scrollEl =
      titleEl.closest('.is-mobile-fullscreen') ||
      titleEl.closest('.task-detail-main') ||
      titleEl.closest('.task-detail-modal');
    scrollEl?.addEventListener('scroll', check, { passive: true });
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check, { passive: true });
    check();
    return () => {
      scrollEl?.removeEventListener('scroll', check);
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, [isMobile]);

  // Für weitergeleitete Tasks: Sender direkt vom Server laden (ohne localStorage-Cache-Flackern)
  useEffect(() => {
    if (!task?.id) return;
    const ownerId = Number(task?.user_id);
    const selfId = Number(currentUser?.id);
    const isForwarded = Number.isFinite(ownerId) && Number.isFinite(selfId) && ownerId !== selfId
      && task?.visibility === 'selected_users';
    if (!isForwarded) { setFreshSender(null); return; }
    let mounted = true;
    api.getTask(task.id)
      .then((data) => {
        const t = data?.task || data;
        if (mounted && t?.creator_name) {
          setFreshSender({
            name: t.creator_name,
            color: t.creator_color || '#007AFF',
            avatar_url: t.creator_avatar_url || null,
          });
        }
      })
      .catch(() => {});
    return () => { mounted = false; };
  }, [task?.id, task?.user_id, task?.visibility, currentUser?.id]);

  useEffect(() => {
    if (!showSharePanel) return;
    let mounted = true;
    setShareLoading(true);
    api.getFriends()
      .then((data) => { if (mounted) setFriends(Array.isArray(data) ? data : (data?.friends || [])); })
      .catch(() => {});
    api.getPermissions(task.id)
      .then((data) => {
        if (!mounted) return;
        setShareVisibility(data.visibility || 'private');
        setSharePermissions(
          (data.permissions || []).map((p) => ({
            user_id: p.user_id,
            can_view: p.can_view,
            can_edit: p.can_edit,
            name: p.user_name,
            avatar_color: p.avatar_color,
            avatar_url: p.avatar_url,
          })).filter((p) => {
            const id = Number(p.user_id);
            return Number.isFinite(id) && !blockedShareUserIds.has(id);
          })
        );
      })
      .catch(() => {})
      .finally(() => { if (mounted) setShareLoading(false); });
    return () => { mounted = false; };
  }, [showSharePanel, task.id, blockedShareUserIds]);

  useEffect(() => {
    const hasGroupAdminRole = task?.my_group_role === 'owner' || task?.my_group_role === 'admin';
    if (!hasGroupAdminRole || !task?.group_id) return;
    api.getGroupSubgroups(task.group_id)
      .then((data) => setGroupSubgroups(Array.isArray(data) ? data : (data?.subgroups || [])))
      .catch(() => {});
  }, [task?.group_id, task?.my_group_role]);

  const handleSubgroupChange = async (subgroupId) => {
    setSubgroupSaving(true);
    try {
      await api.updateGroupTask(task.group_id, task.id, { subgroup_id: subgroupId });
      addToast('Untergruppe aktualisiert', 'success');
      if (onUpdated) onUpdated();
      setShowSubgroupPicker(false);
    } catch {
      addToast('Fehler beim Speichern', 'error');
    }
    setSubgroupSaving(false);
  };

  const dateItems = useMemo(() => {
    const base = new Date(); base.setHours(0, 0, 0, 0);
    return Array.from({ length: 426 }, (_, i) => {
      const d = i - 60;
      const date = new Date(base.getTime() + d * 86_400_000);
      const val = format(date, 'yyyy-MM-dd');
      const label = d === 0 ? 'Heute' : d === 1 ? 'Morgen' : d === -1 ? 'Gestern'
        : format(date, 'EEE, d. MMM', { locale: de });
      return { value: val, label };
    });
  }, []);

  const openDateTimeEdit = () => {
    const startStr = task.date ? String(task.date).slice(0, 10) : format(new Date(), 'yyyy-MM-dd');
    const endStr = task.date_end ? String(task.date_end).slice(0, 10) : '';
    setDtDate(startStr);
    setDtDateEnd(endStr && endStr !== startStr ? endStr : startStr);
    setDtEndDateEnabled(!!endStr && endStr !== startStr);
    const t = task.time ? String(task.time).slice(0, 5) : '';
    const te = task.time_end ? String(task.time_end).slice(0, 5) : '';
    setDtHour(t ? t.split(':')[0] : '12');
    setDtMinute(t ? t.split(':')[1] : '00');
    setDtEndHour(te ? te.split(':')[0] : '13');
    setDtEndMinute(te ? te.split(':')[1] : '00');
    setDtEndEnabled(!!task.time_end);
    setShowDateTimeEdit(true);
  };

  const handleSaveDateTime = async (opts = {}) => {
    const clearDate = opts?.clear === true;
    setDtSaving(true);
    try {
      // Sicherstellen, dass Enddatum nie vor Startdatum liegt
      const safeDateEnd = dtEndDateEnabled && dtDateEnd && dtDate && dtDateEnd >= dtDate
        ? dtDateEnd
        : null;
      const updates = {
        date: clearDate ? null : (dtDate || null),
        date_end: clearDate ? null : safeDateEnd,
        time: !clearDate && dtHour ? `${dtHour}:${dtMinute}` : null,
        time_end: !clearDate && dtEndEnabled ? `${dtEndHour}:${dtEndMinute}` : null,
      };
      const { updateTask } = useTaskStore.getState();
      const updated = await updateTask(task.id, updates);
      if (!updated) { setDtSaving(false); return; } // Fehler-Meldung kommt aus dem Store
      applyTaskPatch({ ...updates, ...updated });
      addToast(updates.date ? 'Datum & Uhrzeit gespeichert' : 'Datum entfernt', 'success');
      setShowDateTimeEdit(false);
    } catch {
      addToast('Fehler beim Speichern', 'error');
    }
    setDtSaving(false);
  };

  const handleSaveShare = async () => {
    setShareSaving(true);
    try {
      const delegatedEditor = !isOwnerResolved && canEdit;
      const nextVisibility = delegatedEditor ? 'selected_users' : shareVisibility;
      const sanitizedPermissions = sharePermissions
        .filter((p) => {
          const id = Number(p.user_id);
          return Number.isFinite(id) && !blockedShareUserIds.has(id);
        })
        .map((p) => ({ user_id: p.user_id, can_view: p.can_view, can_edit: p.can_edit }));
      await api.setPermissions(task.id, {
        visibility: nextVisibility,
        permissions: nextVisibility === 'selected_users'
          ? sanitizedPermissions
          : [],
      });
      addToast('Freigabe gespeichert', 'success');
      if (onUpdated) onUpdated();
    } catch {
      addToast('Fehler beim Speichern', 'error');
    }
    setShareSaving(false);
  };

  const shareTargetFriends = useMemo(
    () => friends.filter((f) => {
      const id = Number(f.friend_user_id);
      return Number.isFinite(id) && !blockedShareUserIds.has(id) && f.status === 'accepted';
    }),
    [friends, blockedShareUserIds]
  );

  const formatDate = (dateStr) => {
    if (!dateStr) return null;
    const date = parseISO(dateStr);
    if (isToday(date)) return 'Heute';
    if (isTomorrow(date)) return 'Morgen';
    return format(date, 'EEEE, d. MMMM yyyy', { locale: de });
  };

  // Langes Datum (z. B. „Donnerstag, 12. November 2026“) oder Zeitraum:
  // eigene Kachel über die volle Breite, alles andere darunter.
  const dateWide = !!task?.date && (
    (task.date_end && task.date_end !== task.date) ||
    String(formatDate(task.date) || '').length > 12
  );

  const formatTime = (timeStr) => {
    if (!timeStr) return null;
    const [h, m] = timeStr.split(':');
    return `${h}:${m} Uhr`;
  };

  const getEventEndDate = (t) => {
    if (!t?.date) return null;
    // Bei mehrtaegigen Eintraegen zaehlt das Enddatum (date_end), nicht der
    // erste Tag - sonst gilt das Event schon nach Tag 1 als beendet.
    const datePart = String(t.date_end || t.date).slice(0, 10);
    const rawEnd = String(t.time_end || t.time || '23:59').slice(0, 5);
    const parts = rawEnd.split(':');
    const hh = String(Math.min(23, Math.max(0, Number(parts[0]) || 23))).padStart(2, '0');
    const mm = String(Math.min(59, Math.max(0, Number(parts[1]) || 59))).padStart(2, '0');
    const end = new Date(`${datePart}T${hh}:${mm}:00`);
    return Number.isNaN(end.getTime()) ? null : end;
  };

  // Bei mehrtaegigen Tasks zaehlt das Enddatum: solange heute im Bereich
  // [date, date_end] liegt, ist die Aufgabe nicht ueberfaellig.
  const overdueRef = task?.date_end || task?.date;
  const isOverdue = task?.date && !task?.completed && !!overdueRef
    && isPast(parseISO(overdueRef)) && !isToday(parseISO(overdueRef));
  const priority = priorityConfig[task?.priority] || priorityConfig.medium;
  const PriorityIcon = priority.icon;
  // is_group_member: true = echtes Gruppenmitglied, false = extern per Permission geteilt
  // undefined + my_group_role gesetzt → alter Cache-Task, User ist Mitglied
  // undefined + my_group_role fehlt → geteilter Task, User ist KEIN Mitglied
  const isGroupMember = task?.group_id
    ? (task?.is_group_member === true ||
       (task?.is_group_member === undefined && task?.my_group_role != null))
    : false;
  // Nur Owner/Admin der Gruppe dürfen Berechtigungen verteilen
  const isGroupAdmin = task?.my_group_role === 'owner' || task?.my_group_role === 'admin';
  // Bearbeiten nur, wenn die Rolle es erlaubt (eigene/fremde Eintraege, siehe
  // lib/groupTaskAccess) – nicht erst anbieten und dann "Keine Berechtigung".
  const canEdit = canEditTask(task, { isOwner: isOwnerResolved, groups: groupsFromStore });
  const canManageNotes = canManageGroupNotes(task, groupsFromStore);
  const canAttach = canAttachFiles(task, { isOwner: isOwnerResolved, groups: groupsFromStore });
  // Komplett loeschen: eigener Eintrag mit Bearbeiten-Recht oder Gruppen-Admin.
  const canFullDeleteTask = (isOwnerResolved && canEdit) || isGroupAdminTask;
  const isExternallySharedTask = !isOwnerResolved && (!task?.group_id || !isGroupMember);
  const isDirectShareToMe = !isOwnerResolved
    && task?.visibility === 'selected_users'
    && task?.can_see_private_share_info === true
    && !isGroupMember  // Ich bin kein Gruppenmitglied
    && !task?.group_task_creator_name;  // Es ist KEINE (geteilte) Gruppenaufgabe
  const isGroupContextTask = !!task?.group_id && isGroupMember;
  const canManageShare = isOwnerResolved
    || (!!task?.group_id && isGroupAdmin)
    || ((isExternallySharedTask || isDirectShareToMe) && canEdit);
  // Gruppenaufgaben mit externen Nutzern teilen: nur Lesen erlaubt
  const isGroupTaskSharingExternally = task?.group_id && (isOwnerResolved || isGroupMember);
  // canShare: bei Gruppenaufgaben nur Owner/Admin; persönliche Tasks → canEdit
  const canShare = task?.group_id ? isGroupAdmin : canEdit;
  const isShared = task?.visibility && task.visibility !== 'private';
  const canSeePrivateShareInfo = task?.visibility !== 'selected_users' || task?.can_see_private_share_info === true;
  const showPrivateShareSection = isShared && !hidePrivateShareInfo && canSeePrivateShareInfo;

  // Wer hat die (geteilte/Gruppen-)Aufgabe erledigt? Kommt aus der Toggle-
  // Antwort oder wird bei Bedarf einmal vom Server nachgeladen.
  const isCollabTask = !!isShared || !!task?.group_id;
  const [completedInfo, setCompletedInfo] = useState(null);
  useEffect(() => {
    if (!task?.id || !task?.completed || !isCollabTask || task?.type === 'event') {
      setCompletedInfo(null);
      return undefined;
    }
    if (task.completed_by_name) {
      setCompletedInfo({
        id: task.completed_by,
        name: task.completed_by_name,
        color: task.completed_by_color,
        avatar_url: task.completed_by_avatar_url,
        at: task.completed_at,
      });
      return undefined;
    }
    let alive = true;
    api.getTask(task.id)
      .then((data) => {
        const t = data?.task || data;
        if (!alive || !t?.completed || !t?.completed_by_name) return;
        setCompletedInfo({
          id: t.completed_by,
          name: t.completed_by_name,
          color: t.completed_by_color,
          avatar_url: t.completed_by_avatar_url,
          at: t.completed_at,
        });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [task?.id, task?.completed, task?.completed_by, task?.completed_by_name, task?.type, isCollabTask]);
  const shareRowVisibility = showSharePanel ? shareVisibility : (task?.visibility || shareVisibility || 'private');
  const shareRowUsers = showSharePanel
    ? sharePermissions
    : (Array.isArray(task?.shared_with_users)
        ? task.shared_with_users.map((u, index) => ({
            user_id: u.user_id || u.id || `${task?.id || 'task'}_${index}`,
            name: u.name,
            avatar_color: u.avatar_color || u.color,
            avatar_url: u.avatar_url,
          }))
        : []);
  const shareRowLabel = isGroupContextTask && shareRowVisibility === 'private'
    ? 'In der Gruppe'
    : shareRowVisibility === 'shared'
    ? 'Alle Freunde'
    : shareRowVisibility === 'selected_users'
      ? (!isOwnerResolved
          ? 'Mit dir geteilt'
          : (shareRowUsers.length > 0 ? `Mit ${shareRowUsers.length} Person${shareRowUsers.length === 1 ? '' : 'en'}` : 'Auswahl'))
      : 'Nur ich';
  const isEvent = task?.type === 'event';
  const groupWatermarkUrl = task?.group_image_url || task?.group_avatar_url || task?.group_photo_url || task?.group_logo_url || null;
  const hasGroupWatermark = Boolean(groupWatermarkUrl && (isOwnerResolved || isGroupMember));
  const eventEndAt = isEvent ? getEventEndDate(task) : null;
  const isEventEnded = isEvent && !!eventEndAt && eventEndAt.getTime() < Date.now();
  const voteYesCount = Number(taskVotes.yes_count || 0);
  const voteNoCount = Number(taskVotes.no_count || 0);
  const votePendingCount = Number.isFinite(Number(taskVotes?.unanswered_count))
    ? Math.max(0, Number(taskVotes.unanswered_count))
    : (Number.isFinite(Number(task?.vote_unanswered_count)) ? Math.max(0, Number(task.vote_unanswered_count)) : null);
  const voteNeedsAction = taskVotes.my_vote !== 'yes' && taskVotes.my_vote !== 'no';

  // Lokale Kommentar-Aenderung: Zustand + Cache gemeinsam, laufende Abrufe verwerfen
  const updateComments = (updater) => {
    commentSeqRef.current += 1;
    const cacheKey = task?.id ? String(task.id) : null;
    setComments((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (cacheKey) commentCache.set(cacheKey, next);
      return next;
    });
  };

  // Anderer Termin: sofort dessen bekannte Kommentare zeigen
  useEffect(() => {
    setComments(task?.id ? commentCache.get(String(task.id)) || [] : []);
  }, [task?.id]);

  useEffect(() => {
    if (!task?.id) return undefined;
    let cancelled = false;
    const key = String(task.id);
    const seq = commentSeqRef.current;
    api.getComments(task.id)
      .then((res) => {
        if (cancelled || seq !== commentSeqRef.current) return;
        if (Array.isArray(res?.comments)) {
          commentCache.set(key, res.comments);
          setComments(res.comments);
        }
      })
      // Netzfehler: vorhandene Kommentare stehen lassen statt sie zu leeren
      .catch(() => {});
    return () => { cancelled = true; };
  }, [task?.id, liveTick]);

  useEffect(() => {
    if (!task?.id || task?.enable_group_rsvp !== true) {
      setTaskVotes(EMPTY_TASK_VOTES);
      setVotesOpen(null);
      return;
    }
    // Sofort mit dem bekannten Stand fuellen; aktualisiert wird unten.
    setTaskVotes(seedTaskVotes(task));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, task?.enable_group_rsvp]);

  useEffect(() => {
    if (!task?.id || task?.enable_group_rsvp !== true || votePendingRef.current) return undefined;
    let cancelled = false;
    const voteTaskId = task.id;
    const seq = voteSeqRef.current;
    api.getTaskVotes(voteTaskId)
      .then((res) => {
        // Inzwischen selbst abgestimmt? Dann ist dieser Stand veraltet.
        if (cancelled || seq !== voteSeqRef.current || votePendingRef.current) return;
        const next = normalizeTaskVotes(res);
        taskVoteCache.set(String(voteTaskId), next);
        setTaskVotes(next);
      })
      .catch(() => { /* bekannten Stand stehen lassen */ });
    return () => { cancelled = true; };
  }, [task?.id, task?.enable_group_rsvp, liveTick]);

  // Solange der Termin offen ist: still aktualisieren, und sofort beim
  // Zurueckkehren in den Tab / die App.
  useEffect(() => {
    if (!task?.id) return undefined;
    const tick = () => { if (document.visibilityState === 'visible') setLiveTick((t) => t + 1); };
    const iv = setInterval(tick, LIVE_REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [task?.id]);

  useEffect(() => {
    setShareVisibility(task?.visibility || 'private');
    setSharePermissions(
      Array.isArray(task?.shared_with_users)
        ? task.shared_with_users.map((u, index) => ({
            user_id: u.user_id || u.id || `${task?.id || 'task'}_${index}`,
            can_view: true,
            can_edit: false,
            name: u.name,
            avatar_color: u.avatar_color || u.color,
            avatar_url: u.avatar_url,
          })).filter((p) => {
            const id = Number(p.user_id);
            return Number.isFinite(id) && !blockedShareUserIds.has(id);
          })
        : []
    );
  }, [task?.id, task?.visibility, task?.shared_with_users, blockedShareUserIds]);

  useEffect(() => {
    const onClickOutside = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      if (emojiPickerRef.current?.contains(e.target)) return;
      setShowMenu(false);
      setShowShareMenu(false);
      setShowEmojiPicker(false);
    };
    if (showMenu || showEmojiPicker) document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [showMenu, showEmojiPicker]);

  if (!task) return null;

  const handleToggle = async () => {
    // Abhaken ist Bearbeiten: ohne Recht der Rolle passiert nichts.
    if (!canEdit) return;
    // Eigenes Abhaken: "Erledigt von dir" sofort zeigen, nicht erst nach der Server-Antwort.
    if (!task.completed && isCollabTask && !isEvent) {
      setCompletedInfo({
        id: currentUser?.id,
        name: currentUser?.name || 'Du',
        color: currentUser?.avatar_color || currentUser?.color,
        avatar_url: currentUser?.avatar_url,
        at: new Date().toISOString(),
      });
    }
    const updated = await toggleTask(task.id);
    if (updated && onUpdated) onUpdated(updated);
  };

  const handleDelete = () => {
    // Owner ODER Admin → Wahldialog. Andere → direkt dismissen.
    // Wiederkehrende: immer den Dialog, damit jeder die ganze Serie entfernen kann.
    if (canFullDeleteTask || isRecurringTask(task)) {
      setDeleteChoiceOpen(true);
      return;
    }
    deleteTask(task.id, { mode: 'dismiss' });
    onClose();
  };

  const handleAddComment = async () => {
    const text = commentText.trim();
    if (!text) return;
    const optimistic = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      emoji: '💬', text,
      author: currentUser?.name || 'Du',
      author_avatar_url: currentUser?.avatar_url || null,
      author_color: currentUser?.avatar_color || currentUser?.color || '#007AFF',
      created_at: new Date().toISOString(),
      user_id: currentUser?.id || null,
    };
    setCommentText('');
    updateComments((prev) => [...prev, optimistic]);
    try {
      const res = await api.addComment(task.id, '💬', text);
      if (res.comment) {
        updateComments((prev) => prev.map((c) => (c.id === optimistic.id ? res.comment : c)));
        addToast('Kommentar hinzugefügt');
      }
    } catch {
      updateComments((prev) => prev.filter((c) => c.id !== optimistic.id));
      addToast('Kommentar konnte nicht gespeichert werden');
    }
  };

  const buildShareText = () => {
    const lines = [];
    lines.push(isEvent ? `Termin: ${task.title}` : `Aufgabe: ${task.title}`);
    if (task.date) {
      const dateLabel = formatDate(task.date);
      lines.push(`Datum: ${dateLabel}`);
    }
    if (task.time) {
      const timeStr = task.time.slice(0, 5) + (task.time_end ? ` – ${task.time_end.slice(0, 5)}` : '');
      lines.push(`Uhrzeit: ${timeStr}`);
    }
    if (isOwnerResolved && task.category_name) lines.push(`Kategorie: ${task.category_name}`);
    if (task.priority) {
      const prioLabels = { low: 'Niedrig', medium: 'Mittel', high: 'Hoch', urgent: 'Dringend' };
      lines.push(`Priorität: ${prioLabels[task.priority] || task.priority}`);
    }
    if (task.description) lines.push(`\n${task.description}`);
    if (task.location && task.location.trim()) {
      lines.push(`\n📍 ${task.location.trim()}`);
      lines.push(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(task.location.trim())}`);
    }
    lines.push('\nBeeQu – smarter planen. https://beequ.app');
    return lines.join('\n');
  };

  const handleShare = async (target) => {
    setShowMenu(false);
    setShowShareMenu(false);
    const text = buildShareText();
    const link = `https://beequ.app/?task=${task.id}`;
    if (target === 'native' && navigator.share) {
      try { await navigator.share({ title: task.title, text, url: link }); } catch { /* abgebrochen */ }
      return;
    }
    if (target === 'whatsapp') {
      window.open(`https://wa.me/?text=${encodeURIComponent(text + '\n' + link)}`, '_blank', 'noopener,noreferrer');
      return;
    }
    if (target === 'copy') {
      try {
        await navigator.clipboard.writeText(link);
        addToast('Link kopiert');
      } catch {
        addToast('Kopieren fehlgeschlagen');
      }
    }
  };

  const handleShareToGroupChat = async () => {
    if (!task.group_id || sharingToChat) return;
    setSharingToChat(true);
    try {
      await api.shareTaskToGroupChat(task.group_id, task.id);
      // GroupChatPanel sofort refreshen (sonst erscheint die Nachricht erst beim
      // nächsten Poll-Intervall, das je nach Realtime-Status 30s–5min dauern kann).
      try {
        window.dispatchEvent(new CustomEvent('beequ:chat-changed', {
          detail: { groupId: Number(task.group_id) },
        }));
      } catch { /* ignore */ }
      addToast('📤 In den Gruppen-Chat geteilt');
    } catch (err) {
      addToast(err.message || 'Teilen fehlgeschlagen', 'error');
    } finally {
      setSharingToChat(false);
    }
  };

  const handleVote = async (status) => {
    if (!task?.id || voting) return;
    setVoting(true);
    voteSeqRef.current += 1;
    votePendingRef.current = true;
    try {
      const next = taskVotes.my_vote === status ? null : status;
      // Optimistisch: eigene Stimme + Zahlen sofort umstellen.
      setTaskVotes((prev) => {
        const adjust = (key, count) => {
          let c = count;
          if (prev.my_vote === key) c -= 1;
          if (next === key) c += 1;
          return Math.max(0, c);
        };
        const wasOpen = prev.my_vote !== 'yes' && prev.my_vote !== 'no';
        const unanswered = prev.unanswered_count == null ? null
          : Math.max(0, prev.unanswered_count + (wasOpen && next ? -1 : 0) + (!wasOpen && !next ? 1 : 0));
        return { ...prev, my_vote: next, yes_count: adjust('yes', prev.yes_count), no_count: adjust('no', prev.no_count), unanswered_count: unanswered };
      });
      const res = await api.voteTask(task.id, next);
      const fresh = normalizeTaskVotes(res);
      taskVoteCache.set(String(task.id), fresh);
      setTaskVotes(fresh);
      // Uebersicht (Dashboard/Kalender) sofort mit denselben Zahlen versorgen.
      const votePatch = {
        vote_yes_count: fresh.yes_count,
        vote_no_count: fresh.no_count,
        vote_my_status: fresh.my_vote || null,
        ...(fresh.unanswered_count != null ? { vote_unanswered_count: fresh.unanswered_count } : {}),
        ...(fresh.member_count != null ? { vote_member_count: fresh.member_count } : {}),
      };
      useTaskStore.getState().patchTaskLocal?.(task.id, votePatch);
      // Gruppenansicht (eigene Taskliste im groupStore) ebenso.
      useGroupStore.getState().updateGroupTask?.(task.id, votePatch);
    } catch {
      setTaskVotes(seedTaskVotes(task));
      addToast('Abstimmung konnte nicht gespeichert werden');
    } finally {
      votePendingRef.current = false;
      voteSeqRef.current += 1;
      setVoting(false);
    }
  };

  const renderVoteSection = () => {
    const pending = votePendingCount ?? taskVotes.unanswered_users.length;
    const voted = voteYesCount + voteNoCount;
    const total = voted + pending;
    const pct = (n) => (total > 0 ? `${(n / total) * 100}%` : '0%');
    const myVote = taskVotes.my_vote;
    const voteGroups = [
      { key: 'yes', label: 'Zugesagt', users: taskVotes.yes_users, count: voteYesCount, Icon: ThumbsUp, fallback: '#34C759' },
      { key: 'no', label: 'Abgesagt', users: taskVotes.no_users, count: voteNoCount, Icon: ThumbsDown, fallback: '#FF453A' },
      { key: 'pending', label: 'Offen', users: taskVotes.unanswered_users, count: pending, Icon: Clock, fallback: '#8e8e93' },
    ];
    const openGroup = voteGroups.find((g) => g.key === votesOpen && g.users.length > 0);

    return (
      <div className={`task-detail-section task-detail-votes-section rsvp-card${voteNeedsAction ? ' vote-needs-action' : ''}${myVote ? ` has-vote-${myVote}` : ''}`}>
        <div className="rsvp-head">
          <span className="rsvp-head-ic" aria-hidden><ThumbsUp size={15} /></span>
          <div className="rsvp-head-text">
            <strong>Abstimmung</strong>
            <span>
              {total > 0
                ? `${voted} von ${total} ${total === 1 ? 'hat' : 'haben'} abgestimmt`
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
          <div
            className="rsvp-bar"
            role="img"
            aria-label={`${voteYesCount} Zusagen, ${voteNoCount} Absagen, ${pending} offen`}
          >
            <span className="rsvp-bar-yes" style={{ width: pct(voteYesCount) }} />
            <span className="rsvp-bar-no" style={{ width: pct(voteNoCount) }} />
          </div>
        )}

        {voteNeedsAction && (
          <p className="rsvp-cta">Bist du dabei? Stimme ab, damit alle planen können.</p>
        )}

        <div className="rsvp-choices" role="group" aria-label="Deine Stimme">
          <button
            type="button"
            className={`rsvp-choice is-yes${myVote === 'yes' ? ' is-active' : ''}`}
            onClick={() => handleVote('yes')}
            disabled={voting}
            aria-pressed={myVote === 'yes'}
          >
            <span className="rsvp-choice-ic"><ThumbsUp size={16} /></span>
            <span className="rsvp-choice-label">Bin dabei</span>
          </button>
          <button
            type="button"
            className={`rsvp-choice is-no${myVote === 'no' ? ' is-active' : ''}`}
            onClick={() => handleVote('no')}
            disabled={voting}
            aria-pressed={myVote === 'no'}
          >
            <span className="rsvp-choice-ic"><ThumbsDown size={16} /></span>
            <span className="rsvp-choice-label">Kann nicht</span>
          </button>
        </div>

        <div className="rsvp-groups">
          {voteGroups.map((g) => {
            const GIcon = g.Icon;
            const isOpen = votesOpen === g.key;
            return (
              <button
                key={g.key}
                type="button"
                className={`rsvp-group is-${g.key}${isOpen ? ' is-open' : ''}`}
                onClick={() => setVotesOpen(isOpen ? null : g.key)}
                disabled={g.users.length === 0}
                aria-expanded={isOpen}
                title={g.users.length ? `${g.label} anzeigen` : undefined}
              >
                <span className="rsvp-group-label"><GIcon size={11} /> {g.label}</span>
                <span className="rsvp-group-row">
                  {g.users.length > 0 ? (
                    <span className="rsvp-stack">
                      {g.users.slice(0, 3).map((u, i) => (
                        <span key={`${g.key}_${i}`} className="rsvp-stack-item" style={{ zIndex: 4 - i }}>
                          <AvatarBadge name={u.name} color={u.avatar_color || g.fallback} avatarUrl={u.avatar_url} size={22} />
                        </span>
                      ))}
                      {g.users.length > 3 && (
                        <span className="rsvp-stack-item rsvp-stack-more">+{g.users.length - 3}</span>
                      )}
                    </span>
                  ) : (
                    <span className="rsvp-group-empty">–</span>
                  )}
                  <strong className="rsvp-group-count">{g.count}</strong>
                </span>
              </button>
            );
          })}
        </div>

        <AnimatePresence initial={false}>
          {openGroup && (
            <motion.div
              key={openGroup.key}
              className={`rsvp-list is-${openGroup.key}`}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
            >
              <div className="rsvp-list-inner">
                {openGroup.users.map((u, i) => (
                  <div key={`${openGroup.key}_row_${i}`} className="rsvp-list-row">
                    <AvatarBadge name={u.name} color={u.avatar_color || openGroup.fallback} avatarUrl={u.avatar_url} size={26} />
                    <span className="rsvp-list-name">{u.name}{u.is_guest && <span className="ga-guest-badge">Gast</span>}</span>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const content = (
    <motion.div
      className={`task-detail-modal${pageMode ? ' task-detail-page-mode' : ''}${isMobile ? ' is-mobile-fullscreen' : ''}${!isEvent ? ' is-task-detail' : ''}${isMobile && pullOffset > 0 ? ' is-pulling' : ''}`}
      style={isMobile ? { '--prio-color': priority.color, '--pull': Math.min(1, pullOffset / 420) } : undefined}
      initial={isMobile ? { y: '100%' } : (pageMode ? { opacity: 0, x: 30 } : false)}
      animate={isMobile ? { y: pullOffset } : (pageMode ? { opacity: 1, x: 0 } : { opacity: 1, y: 0 })}
      exit={isMobile ? { y: '100%' } : (pageMode ? {} : undefined)}
      transition={{
        type: 'tween',
        duration: isMobile ? (pullOffset > 0 ? 0 : 0.16) : (pageMode ? 0.22 : 0.2),
        ease: 'easeOut'
      }}
      onClick={(!pageMode && !isMobile) ? (e) => e.stopPropagation() : undefined}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <div className={`task-detail-main${hasGroupWatermark ? ' has-group-watermark' : ''}`}>
        <div className={`task-detail-top-shadow${scrollDarkened ? ' visible' : ''}`} aria-hidden="true" />
        {hasGroupWatermark && (
          <div className="task-detail-group-watermark" aria-hidden="true">
            <img src={groupWatermarkUrl} alt="" loading="lazy" />
          </div>
        )}
        <div className="task-detail-sticky-top" ref={stickyTopRef}>
          <div className="task-detail-header">
            {pageMode && (
              <button className="task-detail-back-btn" onClick={onClose}>
                <ArrowLeft size={18} />
              </button>
            )}
            <div className="task-detail-priority-bar" style={{ background: priority.color }} />
            {isMobile && <div className={`modal-pull-handle${pullHandleHidden ? ' pull-handle-hidden' : ''}`} />}
            <div className={`task-detail-sticky-title${titleHidden ? ' visible' : ''}`}>
              <span>{task.title}</span>
            </div>
            <div className="task-detail-header-actions" ref={menuRef} style={{ zIndex: 200, pointerEvents: 'auto' }}>
              <button className="task-detail-more-btn" onClick={() => setShowMenu((s) => !s)} title="Mehr" aria-label="Mehr" style={{ position: 'relative', zIndex: 201, pointerEvents: 'auto' }}>
                <MoreVertical size={18} />
              </button>
              {showMenu && (
                <div className="task-detail-more-menu tdm">
                  {canEdit && (
                    <button className="task-detail-more-item tdm-item" onClick={() => { setShowMenu(false); setShowEdit(true); }}>
                      <span className="tdm-ic tdm-ic--edit"><Edit3 size={15} /></span>
                      <span className="tdm-txt"><strong>Bearbeiten</strong><small>Titel, Zeit und Details ändern</small></span>
                    </button>
                  )}
                  {/* Teilen: bei Gruppeneintraegen nur mit passendem Recht */}
                  {(!isGroupContextTask || canShare || canEdit) && (
                    <div className="task-detail-more-item-wrap">
                      <button
                        className="task-detail-more-item tdm-item"
                        onClick={() => { setShowMenu(false); setShowShareMenu(false); setShareSheetOpen(true); }}
                      >
                        <span className="tdm-ic tdm-ic--share"><Share2 size={15} /></span>
                        <span className="tdm-txt"><strong>Teilen</strong><small>Mit Freunden oder Gruppe</small></span>
                      </button>
                    </div>
                  )}
                  {isEvent && isOwnerResolved && (
                    <button
                      className="task-detail-more-item tdm-item"
                      onClick={() => { setShowMenu(false); setGuestSheetOpen(true); }}
                    >
                      <span className="tdm-ic tdm-ic--guest"><UserPlus size={15} /></span>
                      <span className="tdm-txt"><strong>Gast einladen</strong><small>Per Link, ohne Konto</small></span>
                    </button>
                  )}
                  <div className="tdm-sep" aria-hidden="true" />
                  {canFullDeleteTask ? (
                    <button className="task-detail-more-item tdm-item danger" onClick={() => { setShowMenu(false); handleDelete(); }}>
                      <span className="tdm-ic tdm-ic--danger"><Trash2 size={15} /></span>
                      <span className="tdm-txt"><strong>{task?.type === 'event' ? 'Termin löschen' : 'Aufgabe löschen'}</strong></span>
                    </button>
                  ) : (
                    <button className="task-detail-more-item tdm-item danger" onClick={() => { setShowMenu(false); handleDelete(); }}>
                      <span className="tdm-ic tdm-ic--danger"><Trash2 size={15} /></span>
                      <span className="tdm-txt"><strong>Aus meinem Kalender entfernen</strong></span>
                    </button>
                  )}
                </div>
              )}
              {!pageMode && (
                <button className="task-detail-close" onClick={onClose} style={{ position: 'relative', zIndex: 201, pointerEvents: 'auto' }}><X size={20} /></button>
              )}
            </div>
          </div>
        </div>

        <div className="task-detail-title-row" ref={titleRef}>
          {isEvent ? (
            <div className="task-detail-event-icon"><CalendarCheck size={28} /></div>
          ) : (
            <motion.div className={`task-detail-checkbox ${task.completed ? 'checked' : ''}${!canEdit ? ' disabled' : ''}`} onClick={handleToggle} whileTap={canEdit ? { scale: 0.85 } : {}} style={!canEdit ? { cursor: 'default', opacity: 0.6 } : undefined}>
              {task.completed ? <CheckCircle2 size={28} /> : <Circle size={28} />}
            </motion.div>
          )}
          <div>
            <h2 className={`task-detail-title ${task.completed && !isEvent ? 'completed' : ''}`}>{task.title}</h2>
            {!isEvent && <span className="task-detail-status task">Aufgabe</span>}
            {isEvent && <span className="task-detail-status event">Termin</span>}
            {isEvent && isEventEnded && <span className="task-detail-status ended">Beendet</span>}
            {!isEvent && task.completed && <span className="task-detail-status done">Erledigt</span>}
            {!isEvent && task.completed && completedInfo && (
              <div className="task-detail-completed-by">
                <AvatarBadge
                  name={completedInfo.name}
                  color={completedInfo.color || '#34C759'}
                  avatarUrl={completedInfo.avatar_url}
                  size={18}
                />
                <span>
                  Erledigt von{' '}
                  <strong>
                    {String(completedInfo.id) === String(currentUser?.id) ? 'dir' : completedInfo.name}
                  </strong>
                  {completedInfo.at && (() => {
                    try {
                      return ` · ${format(new Date(completedInfo.at), "d. MMM, HH:mm 'Uhr'", { locale: de })}`;
                    } catch { return ''; }
                  })()}
                </span>
              </div>
            )}
            {isOverdue && !isEvent && <span className="task-detail-status overdue">Überfällig</span>}
          </div>
        </div>

        {task.teams_join_url && (
          <div className="task-detail-section task-detail-teams-card">
            <div className="task-detail-teams-top">
              <div className="task-detail-teams-icon"><Video size={18} /></div>
              <div>
                <div className="task-detail-teams-title">Teams-Meeting aktiv</div>
                <div className="task-detail-teams-copy">Für diesen Termin wurde ein Microsoft-Teams-Meeting erstellt.</div>
              </div>
            </div>
            <a href={task.teams_join_url} target="_blank" rel="noopener noreferrer" className="task-detail-teams-join">
              <Video size={16} /> Via Teams beitreten
            </a>
          </div>
        )}

        <div className={`task-detail-grid${dateWide ? ' task-detail-grid--date-wide' : ''}`}>
          {task.date && (
            <button
              type="button"
              className={`task-detail-item task-detail-item--dt${dateWide ? ' task-detail-item--wide' : ''}${canEdit ? ' task-detail-item--editable' : ''}${showDateTimeEdit ? ' active' : ''}`}
              onClick={canEdit ? openDateTimeEdit : undefined}
              disabled={!canEdit}
            >
              <div className="task-detail-item-icon" style={isOverdue ? { color: 'var(--danger)' } : {}}><Calendar size={18} /></div>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <div className="task-detail-item-label">{task.date_end && task.date_end !== task.date ? 'Zeitraum' : 'Datum'}</div>
                {task.date_end && task.date_end !== task.date ? (
                  <div className="task-detail-daterange" style={isOverdue ? { color: 'var(--danger)' } : {}}>
                    <div className="task-detail-daterange-row">
                      <span className="task-detail-daterange-tag">Von</span>
                      <span className="task-detail-daterange-date">{formatDate(task.date)}</span>
                    </div>
                    <div className="task-detail-daterange-row">
                      <span className="task-detail-daterange-tag">Bis</span>
                      <span className="task-detail-daterange-date">{formatDate(task.date_end)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="task-detail-item-value" style={isOverdue ? { color: 'var(--danger)' } : {}}>
                    {formatDate(task.date)}
                  </div>
                )}
              </div>
            </button>
          )}
          {task.time && (
            <button
              type="button"
              className={`task-detail-item task-detail-item--dt${canEdit ? ' task-detail-item--editable' : ''}${showDateTimeEdit ? ' active' : ''}`}
              onClick={canEdit ? openDateTimeEdit : undefined}
              disabled={!canEdit}
            >
              <div className="task-detail-item-icon"><Clock size={18} /></div>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <div className="tdt-head">
                  <span className="task-detail-item-label">Uhrzeit</span>
                  {task.time_end && formatTimeSpan(task.time, task.time_end) && (
                    <span className="tdt-dur">{formatTimeSpan(task.time, task.time_end)}</span>
                  )}
                </div>
                <div className={`tdt${task.time_end ? '' : ' tdt--single'}`}>
                  <span className="tdt-time">{task.time.slice(0, 5)}</span>
                  {task.time_end && (
                    <>
                      <span className="tdt-line" aria-hidden="true" />
                      <span className="tdt-time tdt-time--end">{task.time_end.slice(0, 5)}</span>
                    </>
                  )}
                  {!task.time_end && <span className="tdt-suffix">Uhr</span>}
                </div>
              </div>
            </button>
          )}
          {!task.date && canEdit && (
            <button
              type="button"
              className={`task-detail-item task-detail-item--dt task-detail-item--editable task-detail-item--add-date${showDateTimeEdit ? ' active' : ''}`}
              onClick={openDateTimeEdit}
            >
              <div className="task-detail-item-icon"><Calendar size={18} /></div>
              <span style={{ textAlign: 'left', fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>Datum hinzufügen</span>
            </button>
          )}

          <div className="task-detail-item">
            <div className="task-detail-item-icon" style={{ color: priority.color }}><PriorityIcon size={18} /></div>
            <div>
              <div className="task-detail-item-label">Priorität</div>
              <div className="task-detail-item-value" style={{ color: priority.color }}>{priority.label}</div>
            </div>
          </div>
          {isOwnerResolved && task.category_name && (
            <div className="task-detail-item">
              <div className="task-detail-item-icon" style={{ color: task.category_color || 'var(--primary)' }}><Tag size={18} /></div>
              <div>
                <div className="task-detail-item-label">Kategorie</div>
                <div className="task-detail-item-value">
                  <span className="task-detail-category-badge" style={{ background: task.category_color ? `${task.category_color}18` : 'var(--primary-bg)', color: task.category_color || 'var(--primary)' }}>
                    {task.category_name}
                  </span>
                </div>
              </div>
            </div>
          )}
          {task.group_category_name && (
            <div className="task-detail-item">
              <div className="task-detail-item-icon" style={{ color: task.group_category_color || '#8E8E93' }}><Tag size={18} /></div>
              <div>
                <div className="task-detail-item-label">Gruppenkategorie</div>
                <div className="task-detail-item-value">
                  <span className="task-detail-category-badge task-detail-category-badge--group" style={{ background: task.group_category_color ? `${task.group_category_color}18` : 'rgba(142,142,147,0.12)', color: task.group_category_color || '#636366', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span className="task-detail-category-dot" style={{ width: 8, height: 8, borderRadius: '50%', background: task.group_category_color || '#8E8E93', flexShrink: 0, display: 'inline-block' }} />
                    {task.group_category_name}
                  </span>
                </div>
              </div>
            </div>
          )}
          {task.reminder_at && (
            <div className="task-detail-item">
              <div className="task-detail-item-icon" style={{ color: 'var(--warning)' }}><Bell size={18} /></div>
              <div>
                <div className="task-detail-item-label">Erinnerung</div>
                <div className="task-detail-item-value">{format(parseISO(task.reminder_at), 'd. MMM, HH:mm', { locale: de })} Uhr</div>
              </div>
            </div>
          )}
          {task.recurrence_rule && (
            <div className="task-detail-item">
              <div className="task-detail-item-icon" style={{ color: '#007AFF' }}><Repeat size={18} /></div>
              <div>
                <div className="task-detail-item-label">Wiederholung</div>
                <div className="task-detail-item-value" style={{ color: '#007AFF' }}>
                  {{ daily: 'Täglich', weekly: 'Wöchentlich', biweekly: 'Alle 2 Wochen', monthly: 'Monatlich', yearly: 'Jährlich', weekdays: 'Werktags (Mo–Fr)' }[task.recurrence_rule] || task.recurrence_rule}
                  {task.recurrence_end && ` bis ${format(parseISO(task.recurrence_end), 'd. MMM yyyy', { locale: de })}`}
                </div>
              </div>
            </div>
          )}
          {task.location && task.location.trim() && (
            <button
              type="button"
              ref={mapBtnRef}
              className="task-detail-item task-detail-item--editable task-detail-item--location"
              onClick={(e) => {
                e.stopPropagation();
                if (!showMapChoice && mapBtnRef.current && window.innerWidth > 600) {
                  const r = mapBtnRef.current.getBoundingClientRect();
                  setMapChoicePos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
                } else {
                  setMapChoicePos(null);
                }
                setShowMapChoice((s) => !s);
              }}
              aria-haspopup="menu"
              aria-expanded={showMapChoice}
            >
              <div className="task-detail-item-icon" style={{ color: '#EE0979' }}><MapPin size={18} /></div>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <div className="task-detail-item-label">Ort</div>
                <div className="task-detail-item-value task-detail-item-value--location">{task.location.trim()}</div>
              </div>
              <ExternalLink size={12} className="task-detail-item-edit-hint" />
            </button>
          )}
        </div>

        {/* Datum & Uhrzeit Drum-Picker */}
        <AnimatePresence>
          {showDateTimeEdit && canEdit && (
            <motion.div className="drum-panel"
              initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: 'easeInOut' }}
              style={{ overflow: 'hidden' }}>
              <div className="drum-panel-inner">
                {/* Datum */}
                <div className="drum-section">
                  <div className="drum-section-label">
                    {dtEndDateEnabled ? 'Von' : 'Datum'}
                    <button
                      type="button"
                      className="drum-end-toggle"
                      onClick={() => setDtEndDateEnabled((e) => {
                        const next = !e;
                        if (next && (!dtDateEnd || dtDateEnd < dtDate)) setDtDateEnd(dtDate);
                        return next;
                      })}
                    >
                      {dtEndDateEnabled ? '✕' : '+ Enddatum'}
                    </button>
                  </div>
                  <WheelCol key={`d-${showDateTimeEdit}`} items={dateItems} initialValue={dtDate} onChange={setDtDate} />
                </div>
                {dtEndDateEnabled && (
                  <>
                    <div className="drum-divider" />
                    <div className="drum-section">
                      <div className="drum-section-label">Bis</div>
                      <WheelCol key={`d2-${showDateTimeEdit}`} items={dateItems} initialValue={dtDateEnd} onChange={setDtDateEnd} />
                    </div>
                  </>
                )}
                <div className="drum-divider" />
                {/* Von */}
                <div className="drum-section">
                  <div className="drum-section-label">Von</div>
                  <div className="drum-time-pair">
                    <WheelCol key={`vh-${showDateTimeEdit}`} items={HOUR_ITEMS} loop initialValue={dtHour} onChange={setDtHour} />
                    <div className="drum-colon">:</div>
                    <WheelCol key={`vm-${showDateTimeEdit}`} items={MINUTE_ITEMS} loop initialValue={dtMinute} onChange={setDtMinute} />
                  </div>
                </div>
                <div className="drum-divider" />
                {/* Bis */}
                <div className="drum-section">
                  <div className="drum-section-label">
                    Bis
                    <button type="button" className="drum-end-toggle" onClick={() => setDtEndEnabled((e) => !e)}>
                      {dtEndEnabled ? '✕' : '+ Endzeit'}
                    </button>
                  </div>
                  {dtEndEnabled ? (
                    <div className="drum-time-pair">
                      <WheelCol key={`bh-${showDateTimeEdit}`} items={HOUR_ITEMS} loop initialValue={dtEndHour} onChange={setDtEndHour} />
                      <div className="drum-colon">:</div>
                      <WheelCol key={`bm-${showDateTimeEdit}`} items={MINUTE_ITEMS} loop initialValue={dtEndMinute} onChange={setDtEndMinute} />
                    </div>
                  ) : (
                    <div className="drum-no-end">—</div>
                  )}
                </div>
              </div>
              <div className="drum-panel-footer">
                <button type="button" className="drum-cancel" onClick={() => setShowDateTimeEdit(false)}>Abbrechen</button>
                {task.date && <button type="button" className="drum-clear" onClick={() => handleSaveDateTime({ clear: true })}>Löschen</button>}
                <motion.button type="button" className="drum-save" onClick={() => handleSaveDateTime()} disabled={dtSaving} whileTap={{ scale: 0.97 }}>
                  {dtSaving ? '…' : 'Speichern'}
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="task-detail-section">
          <div className="task-detail-description-header">
            {task.description?.includes('•') ? <ListChecks size={16} /> : <FileText size={16} />}
            <span>{task.description?.includes('•') ? 'Liste' : 'Details'}</span>
          </div>
          <div className="task-detail-description">
            {task.description
              ? task.description.split('\n').map((line, i) => (
                  <div key={i} className={line.startsWith('•') ? 'task-detail-list-item' : 'task-detail-desc-line'}>
                    {line.startsWith('•') ? (<><span className="task-detail-bullet">•</span>{line.substring(1).trim()}</>) : line}
                  </div>
                ))
              : <div className="task-detail-desc-line">Keine Details hinterlegt.</div>}
          </div>
        </div>

        {/* Verknuepfte Notizen (bidirektional via notes.linked_task_id) */}
        <LinkedNotesSection
          task={task}
          notesAll={notesAll}
          updateNoteStore={updateNoteStore}
          onOpenNote={(noteId) => setOpenNoteId(noteId)}
          pickerOpen={notePickerOpen}
          setPickerOpen={setNotePickerOpen}
          pickerQuery={notePickerQuery}
          setPickerQuery={setNotePickerQuery}
          currentUserId={currentUserId}
          canManageNotes={canManageNotes}
        />

        {task.location && task.location.trim() && showMapChoice && createPortal(
          <>
            <div className="task-detail-mapchoice-backdrop" onClick={() => setShowMapChoice(false)} />
            <motion.div
              className="task-detail-mapchoice"
              role="menu"
              style={mapChoicePos ? { position: 'fixed', top: mapChoicePos.top, right: mapChoicePos.right } : undefined}
              initial={{ opacity: 0, y: -6, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.14 }}
            >
                  <div className="task-detail-mapchoice-title">Öffnen mit</div>
                  <a
                    className="task-detail-mapchoice-item"
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(task.location.trim())}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setShowMapChoice(false)}
                    role="menuitem"
                  >
                    <span className="task-detail-mapchoice-logo google">G</span>
                    <span className="task-detail-mapchoice-label">
                      <span className="task-detail-mapchoice-name">Google Maps</span>
                      <span className="task-detail-mapchoice-sub">Browser / App</span>
                    </span>
                    <ExternalLink size={13} />
                  </a>
                  <a
                    className="task-detail-mapchoice-item"
                    href={`https://maps.apple.com/?q=${encodeURIComponent(task.location.trim())}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setShowMapChoice(false)}
                    role="menuitem"
                  >
                    <span className="task-detail-mapchoice-logo apple"></span>
                    <span className="task-detail-mapchoice-label">
                      <span className="task-detail-mapchoice-name">Apple Karten</span>
                      <span className="task-detail-mapchoice-sub">iOS / macOS</span>
                    </span>
                    <ExternalLink size={13} />
                  </a>
            </motion.div>
          </>,
          getPortalRoot()
        )}

        {isMobile && task.enable_group_rsvp === true && (!task.group_id || isGroupMember) && renderVoteSection()}

        {isMobile && isEvent && (
          <EventPollSection
            taskId={task.id}
            enabledHint={task.enable_event_poll === true}
            refreshKey={guestRefreshKey + liveTick}
          />
        )}

        {isMobile && isEvent && (
          <EventItemsSection
            taskId={task.id}
            enabledHint={task.enable_event_items === true}
            isOwner={isOwnerResolved}
            refreshKey={guestRefreshKey + liveTick}
            onEnabledChange={setEventItemsEnabled}
          />
        )}

        <TaskAttachments taskId={task.id} canEdit={canAttach} isTaskOwner={isOwnerResolved} />

        <div className="task-detail-actions">
          {task.group_id && !(isEvent && isEventEnded) && (
            <motion.button className="task-detail-btn edit" onClick={handleShareToGroupChat} whileTap={{ scale: 0.97 }} disabled={sharingToChat}>
              <Share2 size={18} /> {sharingToChat ? 'Teile...' : 'In Chat teilen'}
            </motion.button>
          )}
          {canEdit && !isEvent && (
            <motion.button className={`task-detail-btn ${task.completed ? 'reopen' : 'complete'}`} onClick={handleToggle} whileTap={{ scale: 0.97 }}>
              {task.completed ? <><Circle size={18} /> Wieder öffnen</> : <><CheckCircle2 size={18} /> Als erledigt markieren</>}
            </motion.button>
          )}
        </div>
        {task.created_at && (
          <div className="task-detail-footer-info tdc-created tdc-created--main">
            <Clock size={12} />
            <span>Erstellt am {format(parseISO(task.created_at), 'd. MMMM yyyy', { locale: de })} um {format(parseISO(task.created_at), 'HH:mm', { locale: de })} Uhr</span>
          </div>
        )}
      </div>

      <div className="task-detail-aside">
        {/* "Mit dir geteilt" – nur für direkt geteilte persönliche Tasks */}
        {isDirectShareToMe && (
          <div className="shared-with-me-card">
            <div className="shared-with-me-header">
              <UserCheck size={13} />
              <span>Mit dir geteilt</span>
            </div>
            {task.creator_name && (
              <div className="shared-with-me-creator">
                <AvatarBadge
                  name={task.creator_name}
                  color={task.creator_color || '#007AFF'}
                  avatarUrl={task.creator_avatar_url}
                  size={26}
                />
                <div>
                  <div className="shared-with-me-creator-label">Von</div>
                  <div className="shared-with-me-creator-name">{task.creator_name}</div>
                </div>
              </div>
            )}
            <div className="shared-with-me-access">
              {canEdit
                ? <><Edit3 size={11} /><span>Bearbeiten erlaubt</span></>
                : <><Eye size={11} /><span>Nur lesen</span></>}
            </div>
            {canManageShare && (
              <button
                type="button"
                className="task-edit-pill active shared-with-me-forward-btn"
                style={{ marginTop: 8 }}
                onClick={() => setShowSharePanel((s) => !s)}
              >
                <Share2 size={12} /> Weiterteilen
              </button>
            )}
          </div>
        )}

        {/* Teilen */}
        {(!isDirectShareToMe ? (canShare || isExternallySharedTask) : canManageShare) && (
          <div className="shr-wrap">
            {/* Kompakte Status-Zeile */}
            {!isDirectShareToMe && (!canManageShare ? (
              /* Empfänger mit Nur-Lesen: nur Anzeige, kein Aufklappen */
              <div className="shr-row shr-row-readonly">
                <div className="shr-row-main">
                  <div className={`shr-row-vis-dot ${shareRowVisibility}`} />
                  <div className="shr-row-copy">
                    <span className="shr-row-label">{shareRowLabel}</span>
                    <span className="shr-row-sub">
                      {shareRowVisibility === 'private' && (isGroupContextTask ? 'Für Gruppenmitglieder sichtbar' : 'Nicht mit anderen geteilt')}
                      {shareRowVisibility === 'shared' && 'Sichtbar für alle Freunde'}
                      {shareRowVisibility === 'selected_users' && (canEdit ? 'Gezielt mit dir geteilt (Bearbeiten)' : 'Gezielt mit dir geteilt (Nur lesen)')}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              /* Besitzer oder Empfänger mit Bearbeiten: klickbar, Panel aufklappbar */
              <button type="button" className={`shr-row${showSharePanel ? ' open' : ''}`} onClick={() => setShowSharePanel(s => !s)}>
                <div className="shr-row-main">
                  <div className={`shr-row-vis-dot ${shareRowVisibility}`} />
                  <div className="shr-row-copy">
                    <span className="shr-row-label">{shareRowLabel}</span>
                    <span className="shr-row-sub">
                      {shareRowVisibility === 'private' && (isGroupContextTask ? 'Für Gruppenmitglieder sichtbar' : 'Nicht mit anderen geteilt')}
                      {shareRowVisibility === 'shared' && 'Sichtbar für alle Freunde'}
                      {shareRowVisibility === 'selected_users' && (!isOwnerResolved ? 'Gezielt mit Personen geteilt (Du darfst weiterteilen)' : 'Gezielt mit Personen geteilt')}
                    </span>
                  </div>
                </div>
                {canSeePrivateShareInfo && shareRowUsers.length > 0 && (
                  <div className="shr-row-avatars">
                    {shareRowUsers.slice(0, 4).map((p, i) => (
                      <span key={p.user_id} className="shr-row-avatar" style={{ zIndex: 10 - i, marginLeft: i > 0 ? -8 : 0 }}>
                        <AvatarBadge name={p.name} color={p.avatar_color || '#007AFF'} avatarUrl={p.avatar_url} size={22} />
                      </span>
                    ))}
                    {shareRowUsers.length > 4 && <span className="shr-row-avatar-more">+{shareRowUsers.length - 4}</span>}
                  </div>
                )}
                <span className="shr-row-edit-hint">{!isOwnerResolved ? 'Weiterteilen' : 'Bearbeiten'} <ChevronDown size={12} className={showSharePanel ? 'shr-chevron-open' : ''} /></span>
              </button>
            ))}

            <AnimatePresence initial={false}>
              {showSharePanel && canManageShare && (
                <motion.div className="shr-panel"
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}>
                  {shareLoading ? (
                    <div className="shr-panel-inner shr-panel-skeleton">
                      <div className="shr-skel shr-skel-tiles" />
                      <div className="shr-skel shr-skel-line" />
                      <div className="shr-skel shr-skel-line short" />
                    </div>
                  ) : (
                    <div className="shr-panel-inner">

                      {/* Sichtbarkeit: 3 Kacheln – nur für Besitzer */}
                      {isOwnerResolved && (isGroupAdmin || !task.group_id) && (
                        <div className="shr-vis-tiles">
                          {[
                            { value: 'private', Icon: Lock, label: 'Privat', sub: 'Nur du', color: '#8E8E93' },
                            { value: 'shared', Icon: Users, label: 'Alle Freunde', sub: 'Alle sehen', color: '#007AFF' },
                            { value: 'selected_users', Icon: UserCheck, label: 'Auswahl', sub: 'Bestimmte', color: '#34C759' },
                          ].map(({ value, Icon, label, sub, color }) => (
                            <button key={value} type="button"
                              className={`shr-vis-tile${shareVisibility === value ? ' active' : ''}`}
                              style={shareVisibility === value ? { '--tc': color } : {}}
                              onClick={() => { setShareVisibility(value); if (value !== 'selected_users') setSharePermissions([]); }}>
                              <div className="shr-vis-tile-icon"><Icon size={16} /></div>
                              <span className="shr-vis-tile-label">{label}</span>
                              <span className="shr-vis-tile-sub">{sub}</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Info für Gruppenaufgaben-Sharing */}
                      {isGroupTaskSharingExternally && (
                        <div className="shr-external-note">
                          Externe Nutzer erhalten eine schreibgeschützte Kopie dieses Gruppe-Termins. Der Zugriff ist auf Leseberechtigung beschränkt.
                        </div>
                      )}

                      {/* Personen wählen – Avatar-Strip – nur für Besitzer */}
                      {canManageShare && ((isOwnerResolved && (isGroupAdmin || !task.group_id) ? shareVisibility === 'selected_users' : true) || !isOwnerResolved) && shareTargetFriends.length > 0 && (
                        <div className="shr-friends">
                          <div className="shr-friends-label">Freunde</div>
                          <div className="shr-friends-strip">
                            {shareTargetFriends.map((f) => {
                              const selected = sharePermissions.find(p => p.user_id === f.friend_user_id);
                              return (
                                <button key={f.friend_user_id} type="button"
                                  className={`shr-friend-chip${selected ? ' selected' : ''}`}
                                  onClick={() => selected
                                    ? setSharePermissions(prev => prev.filter(p => p.user_id !== f.friend_user_id))
                                    : setSharePermissions(prev => [...prev, { user_id: f.friend_user_id, can_view: true, can_edit: false, name: f.name, avatar_color: f.avatar_color, avatar_url: f.avatar_url }])
                                  }>
                                  <div className="shr-friend-chip-av">
                                    <AvatarBadge name={f.name} color={f.avatar_color || '#007AFF'} avatarUrl={f.avatar_url} size={36} />
                                    {selected && <div className="shr-friend-chip-check">✓</div>}
                                  </div>
                                  <span className="shr-friend-chip-name">{f.name.split(' ')[0]}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Berechtigungen – nur für Besitzer, nie für Empfänger */}
                      {canManageShare && canSeePrivateShareInfo && sharePermissions.length > 0 && (isOwnerResolved ? (isGroupAdmin || !task.group_id) : true) && (
                        <div className="shr-perms">
                          {sharePermissions.map((p) => (
                            <div key={p.user_id} className="shr-perm-row">
                              <AvatarBadge name={p.name} color={p.avatar_color || '#007AFF'} avatarUrl={p.avatar_url} size={26} />
                              <span className="shr-perm-name">{p.name}</span>
                              <div className="shr-perm-toggle">
                                <button type="button" className={`shr-perm-opt${!p.can_edit ? ' on' : ''}`}
                                  onClick={() => setSharePermissions(prev => prev.map(pp => pp.user_id === p.user_id ? { ...pp, can_edit: false } : pp))}>
                                  <Eye size={11} /> Lesen
                                </button>
                                {!isGroupTaskSharingExternally && (
                                  <button type="button" className={`shr-perm-opt${p.can_edit ? ' on' : ''}`}
                                    onClick={() => setSharePermissions(prev => prev.map(pp => pp.user_id === p.user_id ? { ...pp, can_edit: true } : pp))}>
                                    <Edit3 size={11} /> Bearbeiten
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {canManageShare && (
                      <motion.button type="button" className="shr-save" onClick={handleSaveShare} disabled={shareSaving} whileTap={{ scale: 0.97 }}>
                        {shareSaving ? 'Speichert…' : 'Speichern'}
                      </motion.button>
                      )}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* ── Gruppe + Untergruppe: eine gemeinsame Karte ── */}
        {(task.group_name && (isOwnerResolved || isGroupMember)) && (
          <div className="task-detail-section task-detail-collab task-detail-group-subgroup-card"
            style={{ '--group-color': task.group_color || '#5856D6' }}>

            {/* Gruppe-Zeile */}
            {task.group_name && (
              <div className="task-detail-group-row">
                <div className="task-detail-group-row-icon">
                  <AvatarBadge name={task.group_name} color={task.group_color || '#5856D6'} avatarUrl={task.group_image_url} group size={34} />
                </div>
                <div className="task-detail-group-row-info">
                  <span className="task-detail-group-row-label">Gruppe</span>
                  <span className="task-detail-group-row-name">{task.group_name}</span>
                  {task.group_task_creator_name && (
                    <span className="task-detail-group-row-creator">
                      <AvatarBadge name={task.group_task_creator_name} color={task.group_task_creator_color || '#007AFF'} avatarUrl={task.group_task_creator_avatar_url} size={14} />
                      Erstellt von {task.group_task_creator_name}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Trennlinie + Untergruppe-Zeile */}
            {isGroupMember && (task.subgroup_id || isGroupAdmin) && (
              <div className="task-detail-subgroup-row">
                <div className="task-detail-subgroup-row-connector">
                  <span className="task-detail-subgroup-row-line" />
                </div>
                <div className="task-detail-subgroup-row-top">
                  <div className="task-detail-subgroup-head-left">
                    {task.subgroup_id
                      ? <span className="task-detail-subgroup-dot" style={{ '--subgroup-color': task.subgroup_color || '#8E8E93' }} />
                      : <span className="task-detail-subgroup-dot is-empty" />}
                    <span className="task-detail-subgroup-title">
                      {task.subgroup_id
                        ? <><span className="task-detail-subgroup-label">Untergruppe: </span><strong>{task.subgroup_name}</strong></>
                        : <span className="task-detail-subgroup-label">Keine Untergruppe</span>}
                    </span>
                  </div>
                  {isGroupAdmin && (
                    <button type="button" onClick={() => setShowSubgroupPicker((s) => !s)} className="task-detail-subgroup-action">
                      {task.subgroup_id ? 'Ändern' : '+ Zuweisen'}
                    </button>
                  )}
                </div>

                {/* Admin: Untergruppe-Picker */}
                <AnimatePresence>
                  {isGroupAdmin && showSubgroupPicker && (
                    <motion.div className="task-detail-subgroup-picker-wrap" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
                      <div className="task-detail-subgroup-picker">
                        {task.subgroup_id && (
                          <button type="button" className="task-detail-subgroup-option is-clear"
                            disabled={subgroupSaving}
                            onClick={() => handleSubgroupChange(null)}>
                            <span className="task-detail-subgroup-option-label">Keine Untergruppe</span>
                            <span className="task-edit-perm-btn" style={{ marginLeft: 'auto' }}>Entfernen</span>
                          </button>
                        )}
                        {groupSubgroups.map((sg) => (
                          <button key={sg.id} type="button"
                            className={`task-detail-subgroup-option ${String(task.subgroup_id) === String(sg.id) ? 'selected' : ''}`}
                            disabled={subgroupSaving || String(task.subgroup_id) === String(sg.id)}
                            onClick={() => handleSubgroupChange(sg.id)}>
                            <span className="task-detail-subgroup-option-dot" style={{ '--subgroup-color': sg.color || '#8E8E93' }} />
                            <span className="task-detail-subgroup-option-name">{sg.name}</span>
                            {Array.isArray(sg.members) && <span className="task-detail-subgroup-option-meta">{sg.members.length} Mitgl.</span>}
                            {String(task.subgroup_id) !== String(sg.id) && <span className="task-edit-perm-btn add" style={{ marginLeft: 'auto', flexShrink: 0 }}>Auswählen</span>}
                          </button>
                        ))}
                        {groupSubgroups.length === 0 && (
                          <span className="task-detail-subgroup-empty">Keine Untergruppen vorhanden</span>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Mitgliederliste der aktuellen Untergruppe */}
                {task.subgroup_id && Array.isArray(task.subgroup_members) && task.subgroup_members.length > 0 && (
                  <>
                    <button type="button" className="task-detail-shared-stack-wrap"
                      style={{ background: 'none', border: 'none' }}
                      onClick={() => setShowSubgroupList((s) => !s)}>
                      <div className="task-detail-shared-avatars">
                        {task.subgroup_members.slice(0, 5).map((u, i) => (
                          <span key={u.user_id || u.id || u.name || i} className="task-detail-shared-avatar" style={{ zIndex: 10 - i, marginLeft: i > 0 ? -10 : 0 }} title={u.name}>
                            <AvatarBadge name={u.name} color={u.avatar_color || '#007AFF'} avatarUrl={u.avatar_url} size={26} />
                          </span>
                        ))}
                        {task.subgroup_members.length > 5 && <span className="task-detail-shared-overflow">+{task.subgroup_members.length - 5}</span>}
                      </div>
                      <span className="task-detail-shared-count">
                        {task.subgroup_members.length} Mitglied{task.subgroup_members.length === 1 ? '' : 'er'}
                        <ChevronDown size={13} className={`task-detail-subgroup-chevron${showSubgroupList ? ' open' : ''}`} />
                      </span>
                    </button>
                    <AnimatePresence>
                      {showSubgroupList && (
                        <motion.div className="task-detail-subgroup-list-wrap" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
                          <div className="task-detail-subgroup-list">
                            {task.subgroup_members.map((u, i) => (
                              <div key={u.user_id || u.id || u.name || i} className="task-detail-subgroup-member-row">
                                <AvatarBadge name={u.name} color={u.avatar_color || '#007AFF'} avatarUrl={u.avatar_url} size={26} />
                                <span className="task-detail-subgroup-member-name">{u.name}</span>
                              </div>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {!isMobile && task.enable_group_rsvp === true && (!task.group_id || isGroupMember) && renderVoteSection()}

        {!isMobile && isEvent && (
          <EventPollSection
            taskId={task.id}
            enabledHint={task.enable_event_poll === true}
            refreshKey={guestRefreshKey + liveTick}
          />
        )}

        {!isMobile && isEvent && (
          <EventItemsSection
            taskId={task.id}
            enabledHint={task.enable_event_items === true}
            isOwner={isOwnerResolved}
            refreshKey={guestRefreshKey + liveTick}
            onEnabledChange={setEventItemsEnabled}
          />
        )}

        {isEvent && (
          <EventGuestsSection
            taskId={task.id}
            isOwner={isOwnerResolved}
            refreshKey={guestRefreshKey + liveTick}
            onInviteGuest={() => setGuestSheetOpen(true)}
          />
        )}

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
                  <AvatarBadge
                    className="task-detail-comment-avatar"
                    name={c.author || 'Nutzer'}
                    color={c.author_color || '#8E8E93'}
                    avatarUrl={c.author_avatar_url}
                    size={20}
                  />
                  <span className="task-detail-comment-author">{c.author}{c.is_guest && <span className="ga-guest-badge">Gast</span>}</span>
                  <span className="task-detail-comment-time">{format(parseISO(c.created_at), 'd. MMM, HH:mm', { locale: de })}</span>
                  {currentUser?.id === c.user_id && (
                    <button type="button" className="task-detail-comment-delete" onClick={async () => {
                      // Sofort ausblenden; bei Fehler an alter Stelle zurueck
                      let before = null;
                      updateComments((prev) => { before = prev; return prev.filter((item) => item.id !== c.id); });
                      try {
                        await api.deleteComment(c.id);
                        addToast('Kommentar gelöscht');
                      } catch {
                        if (before) updateComments(before);
                        addToast('Kommentar konnte nicht gelöscht werden');
                      }
                    }} title="Löschen"><Trash2 size={14} /></button>
                  )}
                </div>
                <div className="task-detail-comment-text">{c.text}</div>
              </div>
            ))}
          </div>
          <div className="task-detail-comment-input-wrap">
            <div className="task-detail-comment-row">
              <button type="button" className="task-detail-emoji-picker-btn" onClick={() => setShowEmojiPicker(!showEmojiPicker)} title="Emoji einfügen">😊</button>
              <input className="task-detail-comment-input" placeholder="Kommentar schreiben..." value={commentText} onChange={(e) => setCommentText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleAddComment(); }} />
              <button type="button" className="task-detail-comment-send" onClick={handleAddComment}><Send size={14} /></button>
            </div>
            {showEmojiPicker && (
              <div ref={emojiPickerRef} className="task-detail-emoji-picker">
                {['👍', '❤️', '😊', '😂', '🥳', '🎉', '🔥', '✅', '❌', '🙏', '👏', '💪', '🚀', '⭐', '✨', '💡', '📌', '⏰', '👀', '🤝', '🙌', '💬', '❓', '😅'].map((emoji) => (
                  <button key={emoji} type="button" className="task-detail-emoji-btn" onClick={() => { setCommentText(commentText + emoji); setShowEmojiPicker(false); }} title={emoji}>{emoji}</button>
                ))}
              </div>
            )}
          </div>
        </div>
        {/* Handy/Tablet: „Erstellt am" ganz am Ende (Desktop zeigt es in der Hauptspalte) */}
        {task.created_at && (
          <div className="task-detail-footer-info tdc-created tdc-created--end">
            <Clock size={12} />
            <span>Erstellt am {format(parseISO(task.created_at), 'd. MMMM yyyy', { locale: de })} um {format(parseISO(task.created_at), 'HH:mm', { locale: de })} Uhr</span>
          </div>
        )}
      </div>
    </motion.div>
  );

  const editPortal = showEdit && createPortal(
    <Suspense fallback={null}>
      <TaskEditModal
        task={eventItemsEnabled === null ? task : { ...task, enable_event_items: eventItemsEnabled }}
        onClose={() => setShowEdit(false)}
        onSaved={(updatedTask) => {
          fetchTasks({ dashboard: 'true', limit: '300', horizon_days: '42', completed_lookback_days: '30' }, { force: true });
          // Nach dem Bearbeiten bleibt der Termin offen und zeigt die neuen Daten.
          applyTaskPatch(updatedTask);
          setShowEdit(false);
        }}
      />
    </Suspense>,
    getPortalRoot()
  );

  const deleteChoicePortal = (
    <DeleteTaskChoiceModal
      open={deleteChoiceOpen}
      onClose={() => setDeleteChoiceOpen(false)}
      taskTitle={task?.title}
      taskType={task?.type}
      canFullDelete={canFullDeleteTask}
      isOwner={isOwnerResolved}
      isRecurringOccurrence={String(task?.id || '').startsWith('v_')}
      isRecurring={isRecurringTask(task)}
      isSeriesTemplate={isRecurringTask(task) && String(getSeriesParentId(task)) === String(task?.id)}
      recurrenceLabel={getRecurrenceLabel(task)}
      onSeriesDelete={() => { deleteTask(task.id, { mode: 'series', task }); onClose(); }}
      onSeriesDismiss={() => { deleteTask(task.id, { mode: 'series_dismiss', task }); onClose(); }}
      onFullDelete={() => { deleteTask(task.id, { mode: 'full' }); onClose(); }}
      onDismiss={() => { deleteTask(task.id, { mode: 'dismiss' }); onClose(); }}
    />
  );

  const sharePortal = (
    <>
      {shareSheetOpen && createPortal(
        <Suspense fallback={null}>
          <ShareTaskSheet
            task={task}
            open={shareSheetOpen}
            onClose={() => setShareSheetOpen(false)}
          />
        </Suspense>,
        getPortalRoot()
      )}
      {guestSheetOpen && (
        <Suspense fallback={null}>
          <GuestAccessSheet
            task={task}
            open={guestSheetOpen}
            onClose={() => { setGuestSheetOpen(false); setGuestRefreshKey((k) => k + 1); }}
          />
        </Suspense>
      )}
    </>
  );

  // Verknuepfte Notiz direkt im Vollbild-Editor oeffnen (statt zur NotesPage zu navigieren).
  const openedNote = openNoteId != null
    ? (Array.isArray(notesAll) ? notesAll.find((n) => String(n.id) === String(openNoteId)) : null)
    : null;
  const openedNoteIsForeign = !!openedNote && !!currentUserId && String(openedNote.user_id) !== currentUserId;
  const noteEditorPortal = openedNote && createPortal(
    <NoteEditorModal
      note={openedNote}
      readOnly={openedNoteIsForeign}
      onClose={() => setOpenNoteId(null)}
      onUpdate={async (id, updates) => { try { await updateNoteStore(id, updates); } catch (e) { console.error(e); } }}
      onDelete={async (id) => {
        if (!window.confirm('Notiz wirklich löschen?')) return;
        try { await deleteNoteStore?.(id); setOpenNoteId(null); } catch (e) { console.error(e); }
      }}
      onComplete={async (id) => { try { await completeNoteStore?.(id); setOpenNoteId(null); } catch (e) { console.error(e); } }}
    />,
    getPortalRoot()
  );

  if (pageMode) {
    return <>{content}{editPortal}{deleteChoicePortal}{sharePortal}{noteEditorPortal}</>;
  }

  // Mobile/tablet: render directly into body — no overlay wrapper
  // This ensures position:fixed works relative to viewport (not a stacking context)
  if (isMobile) {
    return (
      <>
        {createPortal(
          <AnimatePresence>{content}</AnimatePresence>,
          getPortalRoot()
        )}
        {editPortal}
        {deleteChoicePortal}
        {sharePortal}
        {noteEditorPortal}
      </>
    );
  }

  // Desktop: classic centered overlay modal. Ebenfalls per Portal an <body>,
  // sonst erbt das Fenster die Transparenz der Liste, in der die Karte steht
  // (z. B. halbtransparente "Erledigt"-Sektion).
  return (
    <>
      {createPortal(
        <AnimatePresence>
          <motion.div
            className="modal-overlay task-detail-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          >
            {content}
          </motion.div>
        </AnimatePresence>,
        getPortalRoot()
      )}
      {editPortal}
      {deleteChoicePortal}
      {sharePortal}
      {noteEditorPortal}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────
// Verknuepfte Notizen (bidirektional). Liest notes aus dem Store,
// filtert nach linked_task_id, erlaubt Anheften via inline-Picker.
// Click auf Notiz-Chip oeffnet die Notiz im NoteEditorModal (auf der
// NotesPage). Falls man nicht dort ist, navigiert ?openNote=ID.
// ─────────────────────────────────────────────────────────────────
const NOTE_COLOR_MAP = {
  Gelb: '#E6D35C', Blau: '#5DADE2', 'Grün': '#58D68D', Gruen: '#58D68D',
  Rosa: '#F1948A', Orange: '#F39C12', Lila: '#BB8FCE',
};
function parseNoteMeta(content) {
  const raw = content || '';
  const m = raw.match(/^\[COLOR:([^\]]+)\]\s*/);
  const accent = m ? (NOTE_COLOR_MAP[m[1]] || '#E6D35C') : '#E6D35C';
  const rest = m ? raw.slice(m[0].length) : raw;
  const plain = htmlToPlain(rest);
  const snippet = plain.replace(/^[#>\-*`\s]+/g, '').slice(0, 60);
  return { accent, snippet };
}

function resolveTaskLinkId(task) {
  const rawId = String(task?.id || '');
  if (!rawId) return '';
  if (!rawId.startsWith('v_')) return rawId;
  const parts = rawId.split('_');
  if (parts.length < 3) return rawId;
  const parentId = parts.slice(1, -1).join('_');
  return parentId || rawId;
}

function LinkedNotesSection({ task, notesAll, updateNoteStore, onOpenNote, pickerOpen, setPickerOpen, pickerQuery, setPickerQuery, currentUserId, canManageNotes = true }) {
  const taskLinkId = useMemo(() => resolveTaskLinkId(task), [task]);

  const linkedNotes = useMemo(() => {
    if (!Array.isArray(notesAll) || !taskLinkId) return [];
    return notesAll.filter((n) => n && String(n.linked_task_id || '') === String(taskLinkId));
  }, [notesAll, taskLinkId]);

  const availableNotes = useMemo(() => {
    if (!Array.isArray(notesAll)) return [];
    const q = pickerQuery.trim().toLowerCase();
    return notesAll
      // Nur eigene Notes, die noch nicht an die aktuelle Task gehängt sind,
      // können via Picker angeheftet werden — fremde Team-Notes bleiben aussen vor.
      .filter((n) => n && (!currentUserId || String(n.user_id) === String(currentUserId)))
        .filter((n) => n && String(n.linked_task_id || '') !== String(taskLinkId || ''))
      .filter((n) => !q || (n.title || '').toLowerCase().includes(q) || (n.content || '').toLowerCase().includes(q))
      .slice(0, 30);
      }, [notesAll, pickerQuery, taskLinkId, currentUserId]);

  const isTaskCreator = !!currentUserId && !!task?.user_id && String(task.user_id) === String(currentUserId);

  const handleAttach = async (noteId) => {
    try {
      await updateNoteStore(noteId, { linked_task_id: taskLinkId || task?.id });
      setPickerOpen(false);
      setPickerQuery('');
    } catch (err) {
      console.error('[TaskDetailModal] attach note failed:', err);
    }
  };
  const handleDetach = async (noteId, e) => {
    e?.stopPropagation();
    try { await updateNoteStore(noteId, { linked_task_id: null }); } catch (err) { console.error(err); }
  };
  const handleOpenNote = (note) => {
    // Notiz direkt im Vollbild-Editor öffnen (statt zur NotesPage zu navigieren).
    try { onOpenNote?.(note.id); } catch (err) { console.error(err); }
  };

  return (
    <div className="task-detail-section task-detail-notes-section">
      <div className="task-detail-description-header">
        <StickyNote size={16} />
        <span>Notizen</span>
        {linkedNotes.length > 0 && <span className="task-detail-notes-count">{linkedNotes.length}</span>}
      </div>

      {linkedNotes.length > 0 && (
        <div className="task-detail-notes-list">
          {linkedNotes.map((note) => {
            const meta = parseNoteMeta(note.content);
            const isOwn = !currentUserId || String(note.user_id) === String(currentUserId);
            const isShared = note.visibility === 'group';
            const canDetach = isOwn || isTaskCreator;
            const chipClasses = [
              'task-detail-note-chip',
              !isOwn ? 'task-detail-note-chip--foreign' : '',
              isOwn && !isShared ? 'task-detail-note-chip--private' : '',
              isOwn && isShared ? 'task-detail-note-chip--shared' : '',
            ].filter(Boolean).join(' ');
            return (
              <button
                key={note.id}
                type="button"
                className={chipClasses}
                style={{ '--note-accent': meta.accent }}
                onClick={() => handleOpenNote(note)}
                title={isOwn ? 'Notiz öffnen' : `Notiz von ${note.owner_name || 'Teammitglied'} ansehen`}
              >
                <span className="task-detail-note-chip-stripe" aria-hidden="true" />
                {!isOwn ? (
                  <span className="task-detail-note-chip-avatar" aria-hidden="true" title={note.owner_name || ''}>
                    {note.owner_avatar_url ? (
                      <img src={note.owner_avatar_url} alt="" />
                    ) : (
                      <BeeAvatar />
                    )}
                  </span>
                ) : (
                  <span className="task-detail-note-chip-badge" aria-hidden="true">
                    {isShared ? <Users size={12} /> : <Lock size={12} />}
                  </span>
                )}
                <span className="task-detail-note-chip-body">
                  <span className="task-detail-note-chip-title">{note.title || 'Ohne Titel'}</span>
                  {meta.snippet && <span className="task-detail-note-chip-snippet">{meta.snippet}</span>}
                </span>
                {canDetach && (
                  <span
                    className="task-detail-note-chip-remove"
                    role="button"
                    tabIndex={0}
                    onClick={(e) => handleDetach(note.id, e)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleDetach(note.id, e); } }}
                    title={isOwn ? 'Verknüpfung lösen' : 'Notiz von dieser Task entfernen (Moderation)'}
                    aria-label="Verknüpfung lösen"
                  >
                    <Link2Off size={13} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Ohne Rolle "Notizen verwalten" kein Anheften (Server lehnt es ab). */}
      {canManageNotes && (
      <div className="task-detail-notes-add-wrap">
        <button
          type="button"
          className="task-detail-notes-add"
          onClick={() => setPickerOpen((v) => !v)}
          aria-expanded={pickerOpen}
        >
          <Link2 size={14} /> <span>{linkedNotes.length > 0 ? 'Weitere Notiz anheften' : 'Notiz anheften'}</span>
        </button>
        {createPortal(
          <AnimatePresence>
            {pickerOpen && (
              <motion.div
                key="task-detail-notes-picker-backdrop"
                className="task-detail-notes-picker-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => { setPickerOpen(false); setPickerQuery(''); }}
              >
                <motion.div
                  className="task-detail-notes-picker"
                  role="listbox"
                  initial={{ opacity: 0, y: 12, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.97 }}
                  transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="task-detail-notes-picker-search">
                    <Search size={13} />
                    <input
                      type="text"
                      placeholder="Notiz suchen…"
                      value={pickerQuery}
                      onChange={(e) => setPickerQuery(e.target.value)}
                      autoFocus={typeof window !== 'undefined' && !window.matchMedia('(max-width: 720px)').matches}
                    />
                    <button
                      type="button"
                      className="task-detail-notes-picker-close"
                      onClick={() => { setPickerOpen(false); setPickerQuery(''); }}
                      aria-label="Schließen"
                    >×</button>
                  </div>
                  <div className="task-detail-notes-picker-list">
                    {availableNotes.length === 0 ? (
                      <div className="task-detail-notes-picker-empty">Keine Notizen gefunden.</div>
                    ) : availableNotes.map((n) => {
                      const meta = parseNoteMeta(n.content);
                      return (
                        <button
                          key={n.id}
                          type="button"
                          className="task-detail-notes-picker-item"
                          onClick={() => handleAttach(n.id)}
                          role="option"
                        >
                          <span className="task-detail-notes-picker-dot" style={{ background: meta.accent }} aria-hidden="true" />
                          <span className="task-detail-notes-picker-title">{n.title || 'Ohne Titel'}</span>
                          {meta.snippet && <span className="task-detail-notes-picker-snippet">{meta.snippet}</span>}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          getPortalRoot()
        )}
      </div>
      )}
    </div>
  );
}
