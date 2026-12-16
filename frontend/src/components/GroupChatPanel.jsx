import BeeAvatar from './BeeAvatar';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, ArrowLeft, Send, Pin, ChevronDown, ChevronUp,
  MessageCircle, Users, Sparkles, Check,
  Pencil, Trash2, Undo2, BarChart2, AlertTriangle,
  CalendarCheck, UserCheck, ThumbsUp, ThumbsDown, MessageSquare, Paperclip, Search, Eye, Flag
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useGroupStore } from '../store/groupStore';
import { useAuthStore } from '../store/authStore';
import { useTaskStore } from '../store/taskStore';
import { useStatusStore } from '../store/statusStore';
import { joinGroupRealtime, leaveGroupRealtime } from '../lib/groupRealtime';
import { useNotificationStore } from '../store/notificationStore';
import { api } from '../utils/api';
import AvatarBadge from './AvatarBadge';
import SafeImg from './SafeImg';
import ModerationSheet from './ModerationSheet';
import { useModerationStore } from '../store/moderationStore';

// ── AI: Detect German time/date patterns ──────────────────────────────────────
const TIME_PATTERNS = [
  /\b\d{1,2}[.:]\d{2}\s*Uhr\b/i,
  /\b\d{1,2}\s*Uhr\b/i,
  /\b(morgen|übermorgen|heute\s+abend|heute\s+nacht|heute\s+früh|heute\s+nachmittag|heute)\b/i,
  /\b(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
  /\bnächste[rn]?\s+(woche|wochenende|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
  /\bam\s+wochenende\b/i,
  /\b\d{1,2}\.\d{1,2}\.(\d{4})?\b/,
];

function detectTimeHint(text) {
  return TIME_PATTERNS.some((re) => re.test(text));
}

// ── Parse event details from message text ─────────────────────────────────────
function parseEventPreview(text) {
  // Time
  let timeStr = null;
  const tm1 = text.match(/\b(\d{1,2})[.:](\d{2})\s*Uhr\b/i);
  const tm2 = text.match(/\b(\d{1,2})\s*Uhr\b/i);
  if (tm1) timeStr = tm1[1].padStart(2, '0') + ':' + tm1[2];
  else if (tm2) timeStr = tm2[1].padStart(2, '00') + ':00';

  // Date
  let dateStr = null;
  const today = new Date();
  const addDays = (n) => { const d = new Date(today); d.setDate(today.getDate() + n); return d; };
  const fmtDE = (d) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

  if (/\bübermorgen\b/i.test(text)) dateStr = fmtDE(addDays(2));
  else if (/\bmorgen\b/i.test(text)) dateStr = fmtDE(addDays(1));
  else if (/\bheute\b/i.test(text)) dateStr = fmtDE(today);

  if (!dateStr) {
    const days = ['sonntag','montag','dienstag','mittwoch','donnerstag','freitag','samstag'];
    for (let i = 0; i < days.length; i++) {
      if (new RegExp(`\\b${days[i]}\\b`, 'i').test(text)) {
        let diff = i - today.getDay();
        if (diff <= 0) diff += 7;
        dateStr = fmtDE(addDays(diff));
        break;
      }
    }
  }
  if (!dateStr) {
    const dm = text.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})?\b/);
    if (dm) {
      const y = dm[3] || today.getFullYear();
      dateStr = `${dm[1].padStart(2,'0')}.${dm[2].padStart(2,'0')}.${y}`;
    }
  }

  // Title: first meaningful sentence or first 55 chars
  let title = text.replace(/\s+/g, ' ').trim();
  const end = title.search(/[.!?]/);
  if (end > 5) title = title.slice(0, end);
  if (title.length > 55) title = title.slice(0, 55) + '…';

  // Convert DD.MM.YYYY → YYYY-MM-DD for input[type=date]
  let dateISO = '';
  if (dateStr) {
    const parts = dateStr.split('.');
    if (parts.length === 3) dateISO = `${parts[2]}-${parts[1]}-${parts[0]}`;
  }

  return { title, dateStr, timeStr, dateISO };
}

// ── Smart reply chips ─────────────────────────────────────────────────────────
const SMART_REPLIES = [
  { label: '✅ Erledigt', text: 'Erledigt!' },
  { label: '⏰ Später', text: 'Melde mich später!' },
  { label: '📋 Übernehmen', text: 'Ich übernehme das!' },
];

// ── Format timestamp ──────────────────────────────────────────────────────────
function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  if (isToday) {
    return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) +
    ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

// ── Initials avatar fallback ──────────────────────────────────────────────────
function toLocalDateTimeInputValue(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

function formatReminderLabel(localDateTime) {
  const dt = new Date(localDateTime);
  if (isNaN(dt.getTime())) return 'Erinnerung erstellt';
  return `Erinnerung am ${dt.toLocaleDateString('de-DE')} um ${dt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} erstellt`;
}

// ── Tipp-Indikator (rein lokal, Daten kommen ueber statusStore) ───────────
function TypingIndicator({ groupId, selfId, messages }) {
  // Reaktiv: re-rendert wenn statusStore.typingByGroup sich aendert.
  const typingByGroup = useStatusStore((s) => s.typingByGroup);
  if (!groupId) return null;
  const set = typingByGroup.get(String(groupId));
  if (!set || set.size === 0) return null;
  const ids = [...set].filter((id) => Number(id) !== Number(selfId));
  if (ids.length === 0) return null;
  const nameById = new Map();
  for (const m of (messages || [])) {
    if (m?.user_id && m?.user_name) nameById.set(Number(m.user_id), m.user_name);
  }
  const names = ids.map((id) => nameById.get(Number(id))).filter(Boolean);
  let label;
  if (names.length === 0) {
    label = ids.length === 1 ? 'Jemand schreibt…' : `${ids.length} Personen schreiben…`;
  } else if (names.length === 1) {
    label = `${names[0]} schreibt…`;
  } else if (names.length === 2) {
    label = `${names[0]} und ${names[1]} schreiben…`;
  } else {
    label = `${names[0]}, ${names[1]} und ${names.length - 2} weitere schreiben…`;
  }
  return (
    <div className="gchat-typing-indicator" aria-live="polite">
      <span className="gchat-typing-dots" aria-hidden="true">
        <span /><span /><span />
      </span>
      <span className="gchat-typing-label">{label}</span>
    </div>
  );
}

// pageMode=false (default): fixed panel, controlled via open/onClose (desktop)
// pageMode=true: renders as a page (mobile/tablet, used by ChatPage)
export default function GroupChatPanel({ open, onClose, pageMode = false }) {
  const navigate = useNavigate();
  // pageMode is always "open" — treat both identically in effects
  const isActive = open || pageMode;
  const { groups, fetchGroups } = useGroupStore();
  const { user } = useAuthStore();
  const allTasks = useTaskStore((s) => s.tasks);
  // Live Online-Status (Presence). Set re-rendert nur bei Aenderung.
  const onlineUserIds = useStatusStore((s) => s.onlineUserIds);

  // Moderation: blockierte Nutzer ausblenden, Melden/Blockieren-Sheet
  const blockedUsers = useModerationStore((s) => s.blocked);
  const blocksLoaded = useModerationStore((s) => s.loaded);
  const loadBlocks = useModerationStore((s) => s.loadBlocks);
  const [moderationMsg, setModerationMsg] = useState(null);

  const [selectedGroupId, setSelectedGroupId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const [groupDropOpen, setGroupDropOpen] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState(null);
  const [editText, setEditText] = useState('');
  const [deletingMsgId, setDeletingMsgId] = useState(null);
  // Nachricht, deren Aktionen (Pin/Loeschen/...) gerade per Tipp offen sind (Touch).
  const [actionsMsgId, setActionsMsgId] = useState(null);
  const [creatingFor, setCreatingFor] = useState(null); // '${msgId}_${type}'
  const [undoInfo, setUndoInfo] = useState(null);       // { taskId, label }
  const [votingId, setVotingId] = useState(null);        // 'msgId_optionId'
  const [pollBuilder, setPollBuilder] = useState(null);  // { msgId, question, options: string[] }
  const [ignoredCards, setIgnoredCards] = useState(new Set()); // msgIds of dismissed event cards
  const [eventModal, setEventModal] = useState(null);   // { msgId, title, date, time, location, description }
  const [reminderModal, setReminderModal] = useState(null); // { msgId, content, remindAtLocal }
  const [submittingModal, setSubmittingModal] = useState(false);
  const [submittingReminder, setSubmittingReminder] = useState(false);
  const [conflictInfo, setConflictInfo] = useState(null);
  const [claimingMsgId, setClaimingMsgId] = useState(null);
  const [rsvpMsgId, setRsvpMsgId] = useState(null);
  const [rsvpPopup, setRsvpPopup] = useState(null); // { msgId, type: 'yes'|'no' }
  const [showTaskPicker, setShowTaskPicker] = useState(false);
  const [taskPickerSearch, setTaskPickerSearch] = useState('');
  const [taskPickerTasks, setTaskPickerTasks] = useState([]);
  const [taskPickerLoading, setTaskPickerLoading] = useState(false);
  const taskPickerRef = useRef(null);
  const [followUpMsgId, setFollowUpMsgId] = useState(null);
  const [dragShareActive, setDragShareActive] = useState(false);
  const [dragShareOver, setDragShareOver] = useState(false);
  const [dragShareTaskId, setDragShareTaskId] = useState(null);
  const [dragShareGroupId, setDragShareGroupId] = useState(null);
  const [sharingDroppedTask, setSharingDroppedTask] = useState(false);
  const [dragShareSuccess, setDragShareSuccess] = useState(false);
  const [showPastEvents, setShowPastEvents] = useState(false);
  const [nowTs, setNowTs] = useState(Date.now());
  // Resizable Desktop-Panel (nur wenn nicht pageMode/mobile).
  const GCHAT_WIDTH_MIN = 320;
  const GCHAT_WIDTH_MAX_PX = 900;
  const [panelWidth, setPanelWidth] = useState(() => {
    if (typeof window === 'undefined') return 360;
    const stored = parseInt(localStorage.getItem('gchat:width') || '', 10);
    if (Number.isFinite(stored) && stored >= GCHAT_WIDTH_MIN) {
      return Math.min(stored, Math.min(GCHAT_WIDTH_MAX_PX, Math.round(window.innerWidth * 0.9)));
    }
    return 360;
  });
  const [isResizing, setIsResizing] = useState(false);
  const resizeStartRef = useRef({ startX: 0, startWidth: 360 });
  const undoTimerRef = useRef(null);
  const conflictTimerRef = useRef(null);
  const dragSuccessTimerRef = useRef(null);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const pollRef = useRef(null);

  // ── Fetch groups on mount ─────────────────────────────────────────────────
  useEffect(() => {
    if (isActive && groups.length === 0) fetchGroups();
  }, [isActive]);

  // ── Resize-Handle: PointerMove / PointerUp global verfolgen ───────────────
  useEffect(() => {
    if (!isResizing) return undefined;
    const onMove = (e) => {
      const { startX, startWidth } = resizeStartRef.current;
      // Panel klebt rechts -> beim Ziehen nach links waechst die Breite.
      const delta = startX - e.clientX;
      const maxPx = Math.min(GCHAT_WIDTH_MAX_PX, Math.round(window.innerWidth * 0.9));
      const next = Math.max(GCHAT_WIDTH_MIN, Math.min(maxPx, startWidth + delta));
      setPanelWidth(next);
    };
    const onUp = () => {
      setIsResizing(false);
      try { localStorage.setItem('gchat:width', String(panelWidth)); } catch {}
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    document.body.classList.add('gchat-resizing');
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('gchat-resizing');
    };
  }, [isResizing, panelWidth]);

  const handleResizeStart = (e) => {
    if (pageMode) return;
    e.preventDefault();
    resizeStartRef.current = { startX: e.clientX, startWidth: panelWidth };
    setIsResizing(true);
  };

  // ── Auto-select first group ───────────────────────────────────────────────
  useEffect(() => {
    if (groups.length > 0 && !selectedGroupId) {
      setSelectedGroupId(groups[0].id);
    }
  }, [groups]);

  // ── Load messages + poll ─────────────────────────────────────────────────
  const loadMessages = useCallback(async () => {
    if (!selectedGroupId) return;
    try {
      const data = await api.getGroupMessages(selectedGroupId);
      setMessages(data.messages || []);
      // Chat dieser Gruppe als gelesen markieren → roter Badge am Chat-Icon weg.
      try { useNotificationStore.getState().markChatRead(selectedGroupId); } catch { /* ignore */ }
    } catch {
      // silently ignore poll errors
    }
  }, [selectedGroupId]);

  // Realtime nur fuer die offene Gruppe (Chat-Trigger, Tippen, Online-Status).
  const myUserId = user?.id;
  useEffect(() => {
    if (!isActive || !selectedGroupId || !myUserId) return undefined;
    joinGroupRealtime(selectedGroupId, myUserId);
    return () => leaveGroupRealtime();
  }, [isActive, selectedGroupId, myUserId]);

  useEffect(() => {
    if (!isActive || !selectedGroupId) return;
    setLoadingMsgs(true);
    loadMessages().finally(() => setLoadingMsgs(false));

    clearInterval(pollRef.current);
    // Polling-Strategie (Egress-schonend):
    //   • Realtime aktiv  + Tab sichtbar  → 5 min Safety-Heartbeat
    //   • Realtime aktiv  + Tab versteckt → kein Poll
    //   • Realtime aus    + Tab sichtbar  → 30 s
    //   • Realtime aus    + Tab versteckt → kein Poll (refresh on visible)
    const computeInterval = () => {
      if (typeof document !== 'undefined' && document.hidden) return 0;
      return (typeof window !== 'undefined' && window.__beequRealtimeActive) ? 300000 : 30000;
    };
    const startPoll = () => {
      clearInterval(pollRef.current);
      const ms = computeInterval();
      if (ms > 0) pollRef.current = setInterval(loadMessages, ms);
    };
    startPoll();

    // Realtime-Trigger: bei Postgres-Events auf group_messages sofort neu laden.
    const onChatChanged = (e) => {
      const gid = e?.detail?.groupId;
      if (!gid || Number(gid) === Number(selectedGroupId)) loadMessages();
    };
    window.addEventListener('beequ:chat-changed', onChatChanged);

    // Realtime-Trigger fuer Gruppenliste (neue Member, Name etc.):
    const onGroupsChanged = () => {
      try { fetchGroups(); } catch { /* ignore */ }
    };
    window.addEventListener('beequ:groups-changed', onGroupsChanged);

    // Tab-Sichtbarkeit: bei Wechsel auf "sichtbar" einmal nachladen + Poll neu starten.
    const onVisibility = () => {
      if (!document.hidden) loadMessages();
      startPoll();
    };
    document.addEventListener('visibilitychange', onVisibility);

    // Realtime-Reconnect: wenn der WebSocket nach einem Verbindungsabbruch
    // wieder SUBSCRIBED ist, koennen wir Nachrichten waehrend des Aussetzers
    // verpasst haben. Sofort neu laden — und Polling-Intervall neu setzen
    // (kann sich von 30s auf 60s entspannen, sobald Realtime wieder lebt).
    const onReconnect = () => {
      loadMessages();
      startPoll();
    };
    window.addEventListener('beequ:realtime-reconnected', onReconnect);

    return () => {
      clearInterval(pollRef.current);
      window.removeEventListener('beequ:chat-changed', onChatChanged);
      window.removeEventListener('beequ:groups-changed', onGroupsChanged);
      window.removeEventListener('beequ:realtime-reconnected', onReconnect);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isActive, selectedGroupId, loadMessages, fetchGroups]);

  // ── Focus input when opening ──────────────────────────────────────────────
  useEffect(() => {
    if (isActive && !pageMode && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 300);
    }
  }, [isActive, pageMode]);

  // ── Deep-Link aus Benachrichtigung: /app/chat?group=<id>&msg=<id> ─────────
  // (z. B. gemeldete Nachricht an Gruppen-Admins). Gruppe wählen, zur
  // Nachricht scrollen und sie kurz hervorheben.
  const [searchParams, setSearchParams] = useSearchParams();
  const [focusMsgId, setFocusMsgId] = useState(null);
  const [highlightMsgId, setHighlightMsgId] = useState(null);
  const holdAutoScrollUntilRef = useRef(0);

  useEffect(() => {
    if (!pageMode) return;
    const groupParam = searchParams.get('group');
    if (!groupParam) return;
    const match = groups.find((g) => String(g.id) === String(groupParam));
    if (!match) return; // Gruppen noch nicht geladen – Effekt läuft erneut
    if (String(selectedGroupId) !== String(match.id)) {
      setSelectedGroupId(match.id);
      setMessages([]);
    }
    const msgParam = searchParams.get('msg');
    if (msgParam) {
      setFocusMsgId(String(msgParam));
      holdAutoScrollUntilRef.current = Date.now() + 20000;
    }
    const next = new URLSearchParams(searchParams);
    next.delete('group');
    next.delete('msg');
    setSearchParams(next, { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageMode, searchParams, groups]);

  useEffect(() => {
    if (!focusMsgId || loadingMsgs) return undefined;
    // Erst reagieren, wenn die Nachrichten der Zielgruppe geladen sind.
    if (!messages.length || !messages.some((m) => String(m.group_id) === String(selectedGroupId))) return undefined;
    if (!messages.some((m) => String(m.id) === focusMsgId)) {
      try {
        useTaskStore.getState().addToast('Diese Nachricht wurde bereits entfernt.', 'info');
      } catch { /* ignore */ }
      setFocusMsgId(null);
      holdAutoScrollUntilRef.current = 0;
      return undefined;
    }
    const target = focusMsgId;
    const t = setTimeout(() => {
      document.getElementById(`gchat-msg-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightMsgId(target);
      setFocusMsgId(null);
      setTimeout(() => setHighlightMsgId((cur) => (cur === target ? null : cur)), 4000);
    }, 400);
    return () => clearTimeout(t);
  }, [focusMsgId, messages, loadingMsgs, selectedGroupId]);

  // ── Scroll to bottom on new messages ─────────────────────────────────────
  useEffect(() => {
    // Nach einem Deep-Link nicht sofort wieder ans Ende springen.
    if (Date.now() < holdAutoScrollUntilRef.current) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // ── Mobile-Tastatur: Panel an den sichtbaren Bereich (visualViewport)
  // pinnen, statt die ganze Seite hochscrollen zu lassen. Das Eingabefeld
  // sitzt so direkt über der Tastatur, der Rest bleibt an Ort und Stelle. ──
  useEffect(() => {
    if (!pageMode) return undefined;
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const root = document.documentElement;
    let prevH = vv.height;
    const apply = () => {
      const inputFocused = document.activeElement === inputRef.current;
      const keyboardOpen = inputFocused && window.innerHeight - vv.height > 120;
      if (keyboardOpen) {
        const top = Math.max(0, vv.offsetTop);
        const height = Math.max(0, Math.min(vv.height, window.innerHeight - top));
        root.style.setProperty('--gchat-vv-top', `${Math.round(top)}px`);
        root.style.setProperty('--gchat-vv-h', `${Math.round(height)}px`);
      } else {
        root.style.removeProperty('--gchat-vv-top');
        root.style.removeProperty('--gchat-vv-h');
      }
      // Tastatur ist gerade aufgegangen (sichtbare Höhe schrumpft deutlich)
      // → ans Ende scrollen, damit die LETZTE Nachricht über der Tastatur
      // sichtbar bleibt. Nur bei Schrumpfen, damit Hochscrollen weiter geht.
      const shrank = vv.height < prevH - 80;
      prevH = vv.height;
      if (shrank) {
        requestAnimationFrame(() => {
          const cont = messagesEndRef.current?.closest('.gchat-messages');
          if (cont) cont.scrollTop = cont.scrollHeight;
        });
      }
    };
    const handleViewportScroll = () => {
      if (document.activeElement === inputRef.current) apply();
    };
    const handleFocusOut = () => requestAnimationFrame(apply);
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', handleViewportScroll);
    document.addEventListener('focusin', apply);
    document.addEventListener('focusout', handleFocusOut);
    return () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', handleViewportScroll);
      document.removeEventListener('focusin', apply);
      document.removeEventListener('focusout', handleFocusOut);
      root.style.removeProperty('--gchat-vv-top');
      root.style.removeProperty('--gchat-vv-h');
    };
  }, [pageMode]);

  useEffect(() => () => {
    clearTimeout(undoTimerRef.current);
    clearTimeout(conflictTimerRef.current);
    clearTimeout(dragSuccessTimerRef.current);
  }, []);

  // Close task picker when clicking outside
  useEffect(() => {
    if (!showTaskPicker) return;
    const handler = (e) => {
      if (taskPickerRef.current && !taskPickerRef.current.contains(e.target)) {
        setShowTaskPicker(false);
        setTaskPickerSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showTaskPicker]);

  useEffect(() => {
    if (!showTaskPicker || !selectedGroupId) {
      setTaskPickerTasks([]);
      setTaskPickerLoading(false);
      return undefined;
    }

    let cancelled = false;
    setTaskPickerTasks([]);
    setTaskPickerLoading(true);
    api.getGroup(selectedGroupId)
      .then((data) => {
        if (!cancelled) setTaskPickerTasks(data.tasks || []);
      })
      .catch((err) => {
        if (cancelled) return;
        setTaskPickerTasks([]);
        useTaskStore.getState().addToast(
          err?.message || 'Gruppenaufgaben konnten nicht geladen werden.',
          'error',
        );
      })
      .finally(() => {
        if (!cancelled) setTaskPickerLoading(false);
      });

    return () => { cancelled = true; };
  }, [showTaskPicker, selectedGroupId]);

  const filteredPickerTasks = useMemo(() => {
    const q = taskPickerSearch.toLowerCase().trim();
    return (taskPickerTasks || [])
      .filter((t) => !t.deleted && !t.is_archived)
      .filter((t) => !q || (t.title || '').toLowerCase().includes(q))
  }, [taskPickerTasks, taskPickerSearch]);

  useEffect(() => {
    let mounted = true;
    let intervalId = null;
    let timeoutId = null;

    const syncNow = () => { if (mounted) setNowTs(Date.now()); };
    const startMinuteAlignedTicker = () => {
      const msToNextMinute = 60000 - (Date.now() % 60000) + 30;
      timeoutId = setTimeout(() => {
        syncNow();
        intervalId = setInterval(syncNow, 60000);
      }, msToNextMinute);
    };

    const onVisibilityOrFocus = () => syncNow();

    startMinuteAlignedTicker();
    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);

    return () => {
      mounted = false;
      if (timeoutId) clearTimeout(timeoutId);
      if (intervalId) clearInterval(intervalId);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, []);

  const shareDroppedTaskToChat = useCallback(async (taskId, forcedGroupId = null) => {
    if (!taskId || sharingDroppedTask) return;

    // Ziel-Gruppe IMMER aus der Aufgabe selbst ableiten. So kann eine Task aus
    // Gruppe A nicht versehentlich in Gruppe B gepostet werden, egal welcher
    // Chat gerade offen ist.
    const task = (allTasks || []).find((t) => Number(t.id) === Number(taskId));
    const taskGroupId = task && task.group_id != null ? Number(task.group_id) : null;
    const fallbackGroupId = forcedGroupId != null ? Number(forcedGroupId) : null;
    const targetGroupId = taskGroupId || fallbackGroupId || null;

    if (!targetGroupId) {
      try {
        useTaskStore.getState().addToast(
          'Diese Aufgabe ist keiner Gruppe zugeordnet und kann nicht im Chat geteilt werden.',
          'error',
        );
      } catch {}
      return;
    }

    // Auto-Switch in die zugehoerige Gruppe, falls aktuell eine andere offen ist.
    if (selectedGroupId !== targetGroupId) {
      setSelectedGroupId(targetGroupId);
      setMessages([]);
    }

    setSharingDroppedTask(true);
    try {
      const data = await api.shareTaskToGroupChat(targetGroupId, taskId);
      if (data?.message) {
        setMessages((prev) => [...prev, data.message]);
        setDragShareSuccess(true);
        clearTimeout(dragSuccessTimerRef.current);
        dragSuccessTimerRef.current = setTimeout(() => setDragShareSuccess(false), 700);
      }
    } catch (err) {
      // 403 = Aufgabe gehoert nicht zu dieser Gruppe; 404 = Aufgabe weg.
      // User braucht klare Rueckmeldung statt stillem Schlucken.
      const status = err?.status;
      const msg = status === 403
        ? 'Diese Aufgabe gehört zu einer anderen Gruppe und kann hier nicht geteilt werden.'
        : status === 404
          ? 'Aufgabe nicht gefunden.'
          : (err?.message || 'Teilen fehlgeschlagen');
      try { useTaskStore.getState().addToast(msg, 'error'); } catch {}
    } finally {
      setSharingDroppedTask(false);
    }
  }, [allTasks, selectedGroupId, sharingDroppedTask]);

  useEffect(() => {
    const onStart = (e) => {
      setDragShareActive(true);
      setDragShareTaskId(e?.detail?.taskId || null);
      setDragShareGroupId(e?.detail?.groupId || null);
    };
    const onEnd = () => {
      setDragShareOver(false);
      setDragShareActive(false);
      setDragShareTaskId(null);
      setDragShareGroupId(null);
    };
    const onHover = (e) => {
      if (!dragShareActive) return;
      setDragShareOver(!!e?.detail?.over);
    };
    const onTouchDrop = async (e) => {
      const droppedOnChat = !!e?.detail?.droppedOnChat;
      const taskId = e?.detail?.taskId;
      const groupId = e?.detail?.groupId || dragShareGroupId;
      if (!droppedOnChat || !taskId) return;
      setDragShareOver(false);
      await shareDroppedTaskToChat(taskId, groupId);
      setDragShareActive(false);
      setDragShareTaskId(null);
      setDragShareGroupId(null);
    };

    window.addEventListener('task-share-drag-start', onStart);
    window.addEventListener('task-share-drag-end', onEnd);
    window.addEventListener('task-share-drag-hover', onHover);
    window.addEventListener('task-share-touch-drop', onTouchDrop);
    return () => {
      window.removeEventListener('task-share-drag-start', onStart);
      window.removeEventListener('task-share-drag-end', onEnd);
      window.removeEventListener('task-share-drag-hover', onHover);
      window.removeEventListener('task-share-touch-drop', onTouchDrop);
    };
  }, [dragShareActive, dragShareGroupId, shareDroppedTaskToChat]);

  // ── Send message ──────────────────────────────────────────────────────────
  const sendMessage = async (text) => {
    const content = (text || input).trim();
    if (!content || sending || !selectedGroupId) return;
    if (writeDenied) return; // Rolle ohne Schreibrecht — Composer ist ohnehin ausgeblendet
    setSending(true);
    setInput('');
    try {
      const data = await api.sendGroupMessage(selectedGroupId, content);
      setMessages((prev) => [...prev, data.message]);
    } catch (err) {
      // restore input on error
      if (!text) setInput(content);
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  // ── Pin / unpin ───────────────────────────────────────────────────────────
  const togglePin = async (msg) => {
    const newPinned = !msg.is_pinned;
    // Optimistic update
    setMessages((prev) =>
      prev.map((m) => m.id === msg.id ? { ...m, is_pinned: newPinned } : m)
    );
    try {
      await api.pinGroupMessage(selectedGroupId, msg.id, newPinned);
    } catch {
      // Revert
      setMessages((prev) =>
        prev.map((m) => m.id === msg.id ? { ...m, is_pinned: !newPinned } : m)
      );
    }
  };

  // ── Edit message ──────────────────────────────────────────────────────────
  const startEdit = (msg) => {
    setEditingMsgId(msg.id);
    setEditText(msg.content);
  };

  const cancelEdit = () => {
    setEditingMsgId(null);
    setEditText('');
  };

  const saveEdit = async (msgId) => {
    const content = editText.trim();
    if (!content) return;
    const original = messages.find((m) => m.id === msgId);
    // Optimistic update
    setMessages((prev) => prev.map((m) => m.id === msgId ? { ...m, content, edited_at: new Date().toISOString() } : m));
    setEditingMsgId(null);
    setEditText('');
    try {
      await api.editGroupMessage(selectedGroupId, msgId, content);
    } catch {
      // Revert on error
      setMessages((prev) => prev.map((m) => m.id === msgId ? original : m));
    }
  };

  // ── Delete message ────────────────────────────────────────────────────────
  const deleteMessage = async (msgId) => {
    setDeletingMsgId(msgId);
    // Optimistic remove
    const backup = messages.find((m) => m.id === msgId);
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
    try {
      await api.deleteGroupMessage(selectedGroupId, msgId);
    } catch {
      // Revert on error
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.created_at < backup.created_at);
        if (idx === -1) return [...prev, backup];
        const next = [...prev];
        next.splice(idx, 0, backup);
        return next;
      });
    } finally {
      setDeletingMsgId(null);
    }
  };

  // ── Auto-create with type + undo toast ───────────────────────────────────
  const createWithType = async (msg, type) => {
    const key = `${msg.id}_${type}`;
    setCreatingFor(key);
    try {
      const groupContext = selectedGroup
        ? { groupId: selectedGroup.id, groupName: selectedGroup.name, memberCount: selectedGroup.member_count }
        : null;
      const data = await api.parseAndCreateTask(msg.content, type, groupContext);
      const taskId = data?.task?.id;
      const typeLabel = type === 'termin' ? '📅 Termin' : type === 'aufgabe' ? '✅ Aufgabe' : '⏰ Erinnerung';
      setUndoInfo({ taskId, label: `${typeLabel} erstellt` });
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => setUndoInfo(null), 8000);
      if (data?.conflict_info?.has_conflict) {
        setConflictInfo(data.conflict_info);
        clearTimeout(conflictTimerRef.current);
        conflictTimerRef.current = setTimeout(() => setConflictInfo(null), 12000);
      }
    } catch (err) {
      setConflictInfo({
        has_conflict: true,
        message: err?.message || 'Aktion konnte nicht erstellt werden.',
      });
      clearTimeout(conflictTimerRef.current);
      conflictTimerRef.current = setTimeout(() => setConflictInfo(null), 10000);
    } finally {
      setCreatingFor(null);
    }
  };

  const undoCreate = async () => {
    if (!undoInfo?.taskId) { setUndoInfo(null); return; }
    try { await api.deleteTask(undoInfo.taskId); } catch { /* ignore */ }
    clearTimeout(undoTimerRef.current);
    setUndoInfo(null);
  };

  // ── Event card handlers ──────────────────────────────────────────────────
  const openEventModal = (msg, preview) => {
    setEventModal({
      msgId: msg.id,
      originalContent: msg.content,
      title: preview.title,
      date: preview.dateISO,
      time: preview.timeStr || '',
      location: '',
      description: '',
    });
  };

  const ignoreEventCard = (msgId) => {
    setIgnoredCards(prev => new Set([...prev, msgId]));
  };

  const submitEventModal = async () => {
    if (!eventModal) return;
    setSubmittingModal(true);
    try {
      const parts = [eventModal.title];
      if (eventModal.date) {
        const [y, m, d] = eventModal.date.split('-');
        parts.push(`am ${d}.${m}.${y}`);
      }
      if (eventModal.time) parts.push(`um ${eventModal.time} Uhr`);
      if (eventModal.location) parts.push(`in ${eventModal.location}`);
      if (eventModal.description) parts.push(eventModal.description);
      const syntheticMsg = { id: eventModal.msgId, content: parts.join(' ') };
      await createWithType(syntheticMsg, 'termin');
      setIgnoredCards(prev => new Set([...prev, eventModal.msgId]));
      setEventModal(null);
    } catch { /* ignore */ } finally {
      setSubmittingModal(false);
    }
  };

  const openReminderModal = (msg, preview = null) => {
    let base = new Date();
    if (preview?.dateISO) {
      const [y, m, d] = preview.dateISO.split('-').map(Number);
      const hh = preview.timeStr ? Number(preview.timeStr.split(':')[0]) : 9;
      const mm = preview.timeStr ? Number(preview.timeStr.split(':')[1]) : 0;
      base = new Date(y, (m || 1) - 1, d || 1, hh || 9, mm || 0, 0, 0);
    } else {
      base.setHours(base.getHours() + 1, 0, 0, 0);
    }

    setReminderModal({
      msgId: msg.id,
      content: msg.content,
      remindAtLocal: toLocalDateTimeInputValue(base),
    });
  };

  const submitReminderModal = async () => {
    if (!reminderModal || !selectedGroupId) return;
    const localVal = reminderModal.remindAtLocal;
    if (!localVal) return;

    const parsed = new Date(localVal);
    if (isNaN(parsed.getTime())) return;

    setSubmittingReminder(true);
    const key = `${reminderModal.msgId}_erinnerung`;
    setCreatingFor(key);
    try {
      const groupContext = selectedGroup
        ? { groupId: selectedGroup.id, groupName: selectedGroup.name, memberCount: selectedGroup.member_count }
        : null;

      const data = await api.parseAndCreateTask(
        reminderModal.content,
        'erinnerung',
        groupContext,
        { reminder_at_override: parsed.toISOString() }
      );

      setUndoInfo({ taskId: data?.task?.id, label: `🔔 ${formatReminderLabel(localVal)}` });
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => setUndoInfo(null), 8000);
      setReminderModal(null);
    } catch {
      // ignore
    } finally {
      setSubmittingReminder(false);
      setCreatingFor(null);
    }
  };

  // ── Poll builder ─────────────────────────────────────────────────────────
  const openPollBuilder = (msg) => {
    setPollBuilder({ msgId: msg.id, question: msg.content, options: ['', '', ''] });
  };

  const submitPoll = async () => {
    if (!pollBuilder || !selectedGroupId) return;
    const opts = pollBuilder.options.map(o => o.trim()).filter(Boolean);
    if (opts.length < 2) return;
    try {
      const data = await api.createGroupPoll(selectedGroupId, pollBuilder.question, opts);
      setMessages(prev => [...prev, data.message]);
      setPollBuilder(null);
    } catch { /* ignore */ }
  };

  // ── Cast vote ─────────────────────────────────────────────────────────────
  const castVote = async (pollMsgId, optionId) => {
    const vKey = `${pollMsgId}_${optionId}`;
    if (votingId === vKey) return;
    setVotingId(vKey);
    // Optimistic update
    setMessages(prev => prev.map(m => {
      if (m.id !== pollMsgId) return m;
      const vd = { ...(m.vote_data || {}) };
      const wasVoted = vd[optionId]?.user_voted;
      vd[optionId] = { count: (vd[optionId]?.count || 0) + (wasVoted ? -1 : 1), user_voted: !wasVoted };
      return { ...m, vote_data: vd };
    }));
    try {
      const data = await api.voteGroupPoll(selectedGroupId, pollMsgId, optionId);
      setMessages(prev => prev.map(m => m.id === pollMsgId ? { ...m, vote_data: data.vote_data } : m));
    } catch {
      loadMessages(); // revert via reload
    } finally {
      setVotingId(null);
    }
  };

  const claimEvent = async (msgId) => {
    if (!selectedGroupId || claimingMsgId === msgId) return;
    setClaimingMsgId(msgId);
    try {
      const data = await api.claimGroupEvent(selectedGroupId, msgId, 'organizer');
      if (data?.message) {
        setMessages(prev => prev.map(m => m.id === msgId ? { ...m, ...data.message } : m));
      }
    } catch {
      // ignore
    } finally {
      setClaimingMsgId(null);
    }
  };

  const rsvpEvent = async (msgId, status = 'yes') => {
    if (!selectedGroupId || rsvpMsgId === msgId) return;
    setRsvpMsgId(msgId);
    try {
      const data = await api.rsvpGroupEvent(selectedGroupId, msgId, status);
      if (data?.message) {
        setMessages(prev => prev.map(m => m.id === msgId ? { ...m, ...data.message } : m));
      }
    } catch {
      // ignore
    } finally {
      setRsvpMsgId(null);
    }
  };

  const commentOnEvent = (msg) => {
    const title = msg.linked_task_title || msg.content || 'Termin';
    setInput(`Zu "${title}": `);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const createFollowUpTask = async (msg) => {
    if (!selectedGroupId || !msg?.id || followUpMsgId === msg.id) return;
    setFollowUpMsgId(msg.id);
    try {
      const baseTitle = msg.linked_task_title || msg.content || 'Termin';
      const title = `Nachbereitung: ${baseTitle}`;
      const followUpDate = msg.linked_task_date
        ? String(msg.linked_task_date).slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      const parts = [];
      if (msg.linked_task_date) parts.push(`Datum: ${String(msg.linked_task_date).substring(0, 10)}`);
      if (msg.linked_task_time) parts.push(`Zeit: ${String(msg.linked_task_time).substring(0, 5)} Uhr`);
      if (msg.responsible_name) parts.push(`Verantwortlich: ${msg.responsible_name}`);
      const description = parts.length > 0 ? `Automatisch aus beendetem Gruppen-Termin\n${parts.join('\n')}` : 'Automatisch aus beendetem Gruppen-Termin erstellt';

      const created = await api.createTask({
        title,
        description,
        date: followUpDate,
        group_id: selectedGroupId,
        priority: 'medium',
        type: 'task',
      });

      if (created?.task?.id) {
        setUndoInfo({ taskId: created.task.id, label: `✅ Nachbereitung erstellt (fällig: ${followUpDate})` });
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setUndoInfo(null), 8000);
      } else {
        setConflictInfo({
          has_conflict: true,
          message: 'Nachbereitung konnte nicht erstellt werden.',
        });
        clearTimeout(conflictTimerRef.current);
        conflictTimerRef.current = setTimeout(() => setConflictInfo(null), 10000);
      }
    } catch (err) {
      setConflictInfo({
        has_conflict: true,
        message: err?.message || 'Fehler beim Erstellen der Nachbereitung.',
      });
      clearTimeout(conflictTimerRef.current);
      conflictTimerRef.current = setTimeout(() => setConflictInfo(null), 10000);
    } finally {
      setFollowUpMsgId(null);
    }
  };

  const parseEventEndLocal = (msg) => {
    if (!msg?.linked_task_date) return null;
    const datePart = String(msg.linked_task_date).slice(0, 10);
    const rawEnd = String(msg.linked_task_time_end || msg.linked_task_time || '23:59').slice(0, 5);
    const parts = rawEnd.split(':');
    const hh = String(Math.min(23, Math.max(0, Number(parts[0]) || 23))).padStart(2, '0');
    const mm = String(Math.min(59, Math.max(0, Number(parts[1]) || 59))).padStart(2, '0');
    const dt = new Date(`${datePart}T${hh}:${mm}:00`);
    return Number.isNaN(dt.getTime()) ? null : dt;
  };

  const isEndedEvent = (msg) => {
    if (msg?.message_type !== 'group_event') return false;
    const localEnd = parseEventEndLocal(msg);
    if (localEnd) return localEnd.getTime() < nowTs;
    return msg?.linked_task_ended === true;
  };

  const isArchivedEndedEvent = (msg) => {
    if (!isEndedEvent(msg)) return false;
    const localEnd = parseEventEndLocal(msg);
    const endTs = localEnd?.getTime() || new Date(msg.linked_task_ends_at || '').getTime();
    if (Number.isNaN(endTs)) return true;
    return (nowTs - endTs) > (24 * 60 * 60 * 1000);
  };

  // ── Derived data ──────────────────────────────────────────────────────────
  const { hiddenPastEventsCount, visibleMessages, pinnedMessages } = useMemo(() => {
    // Nachrichten blockierter Nutzer sofort ausblenden (der Server filtert sie
    // beim nächsten Laden ohnehin heraus).
    const blockedSet = new Set(blockedUsers.map((b) => String(b.id)));
    const unblocked = blockedSet.size
      ? messages.filter((m) => !blockedSet.has(String(m.user_id)))
      : messages;
    const hidden = unblocked.filter(isArchivedEndedEvent).length;
    const visible = showPastEvents ? unblocked : unblocked.filter((m) => !isArchivedEndedEvent(m));
    const pinned = visible.filter((m) => m.is_pinned);
    return { hiddenPastEventsCount: hidden, visibleMessages: visible, pinnedMessages: pinned };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, showPastEvents, nowTs, blockedUsers]);

  useEffect(() => {
    if (isActive && !blocksLoaded) loadBlocks();
  }, [isActive, blocksLoaded, loadBlocks]);

  const openModeration = (msg) => setModerationMsg(msg);
  const selectedGroup = groups.find((g) => g.id === selectedGroupId);
  const chatLocked = !!selectedGroup && selectedGroup.chat_available === false;
  // Owner/Admin duerfen fremde Nachrichten loeschen (Moderation).
  const canModerate = ['owner', 'admin'].includes(String(selectedGroup?.role || '').toLowerCase());
  // Chat ist verfuegbar (Team-Plan), aber die Rolle des Users hat kein Schreibrecht:
  // mitlesen erlaubt, Composer wird durch einen Lesezugriff-Hinweis ersetzt.
  const writeDenied = !!selectedGroup && !chatLocked && selectedGroup.can_write === false;

  // ── Render ─────────────────────────────────────────────────────────────────
  const panelContent = (
        <motion.div
          className={`gchat-panel${pageMode ? ' gchat-page-mode' : ''}`}
          style={pageMode ? undefined : { '--gchat-width': `${panelWidth}px` }}
          initial={pageMode ? { opacity: 0, x: 20 } : { x: '100%' }}
          animate={pageMode ? { opacity: 1, x: 0 } : { x: 0 }}
          exit={pageMode ? {} : { x: '100%' }}
          transition={pageMode
            ? { type: 'tween', duration: 0.22, ease: 'easeOut' }
            : { type: 'spring', stiffness: 340, damping: 32 }}
        >
            {/* Resize-Handle (nur Desktop, nicht pageMode) */}
            {!pageMode && (
              <div
                className={`gchat-resize-handle${isResizing ? ' is-resizing' : ''}`}
                onPointerDown={handleResizeStart}
                role="separator"
                aria-orientation="vertical"
                aria-label="Chat-Breite anpassen"
                title="Ziehen zum Anpassen der Chat-Breite"
              />
            )}
            {/* ── Header ── */}
            <div className="gchat-header">
              {pageMode ? (
                <div className="gchat-header-row gchat-header-row--page">
                  <button className="gchat-back-btn" onClick={() => navigate(-1)}>
                    <ArrowLeft size={18} />
                  </button>
                  <div className="gchat-header-left">
                    <div className="gchat-icon"><MessageCircle size={16} /></div>
                    <span className="gchat-title">Gruppen-Chat</span>
                  </div>
                  <div className="gchat-header-spacer" />
                </div>
              ) : (
                <div className="gchat-header-row">
                  <div className="gchat-header-left">
                    <div className="gchat-icon"><MessageCircle size={16} /></div>
                    <span className="gchat-title">Gruppen-Chat</span>
                  </div>
                  <button className="gchat-close" onClick={onClose}>
                    <X size={18} />
                  </button>
                </div>
              )}
            </div>

            {/* ── Group Selector ── */}
            {groups.length === 0 ? (
              <div className="gchat-empty-groups">
                <Users size={28} />
                <p>Keine Gruppen vorhanden</p>
                <span>Erstelle oder tritt einer Gruppe bei, um zu chatten.</span>
              </div>
            ) : (
              <>
                <div className="gchat-group-selector">
                  <button
                    className="gchat-group-btn"
                    onClick={() => setGroupDropOpen((v) => !v)}
                  >
                    <span
                      className="gchat-group-dot"
                      style={{ background: selectedGroup?.color || 'var(--primary)' }}
                    />
                    <span className="gchat-group-name">{selectedGroup?.name || 'Gruppe wählen'}</span>
                    <ChevronDown size={14} className={groupDropOpen ? 'rotated' : ''} />
                  </button>
                  <AnimatePresence>
                    {groupDropOpen && (
                      <motion.div
                        className="gchat-group-dropdown"
                        initial={{ opacity: 0, y: -6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                      >
                        {groups.map((g) => (
                          <button
                            key={g.id}
                            className={`gchat-group-option ${g.id === selectedGroupId ? 'active' : ''}`}
                            onClick={() => {
                              setGroupDropOpen(false);
                              // Gleiche Gruppe erneut gewaehlt: nichts leeren. Sonst
                              // bleibt der Chat leer, bis das naechste Polling laeuft.
                              if (String(g.id) === String(selectedGroupId)) return;
                              setSelectedGroupId(g.id);
                              setMessages([]);
                            }}
                          >
                            <span className="gchat-group-dot" style={{ background: g.color || '#007AFF' }} />
                            {g.name}
                            {g.id === selectedGroupId && <Check size={12} style={{ marginLeft: 'auto' }} />}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <AnimatePresence>
                  {dragShareActive && (
                    <motion.div
                      className={`gchat-dropzone ${dragShareOver ? 'over' : ''} ${dragShareSuccess ? 'success' : ''}`}
                      initial={{ opacity: 0, y: -8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      onDragEnter={(e) => { e.preventDefault(); setDragShareOver(true); }}
                      onDragOver={(e) => { e.preventDefault(); setDragShareOver(true); }}
                      onDragLeave={() => setDragShareOver(false)}
                      onDrop={async (e) => {
                        e.preventDefault();
                        setDragShareOver(false);
                        const taskId = e.dataTransfer.getData('application/x-task-id') || dragShareTaskId;
                        const groupId = e.dataTransfer.getData('application/x-task-group-id') || dragShareGroupId;
                        if (taskId) await shareDroppedTaskToChat(taskId, groupId);
                        setDragShareActive(false);
                        setDragShareTaskId(null);
                        setDragShareGroupId(null);
                      }}
                    >
                      <MessageCircle size={14} />
                      <span>
                        {sharingDroppedTask
                          ? 'Teile Termin…'
                          : dragShareSuccess
                            ? 'Geteilt!'
                            : 'Termin hier ablegen, um im Chat zu teilen'}
                      </span>
                    </motion.div>
                  )}
                </AnimatePresence>

                {hiddenPastEventsCount > 0 && (
                  <div className="gchat-event-archive-toggle">
                    <button
                      className="gchat-event-archive-btn"
                      onClick={() => setShowPastEvents((v) => !v)}
                    >
                      {showPastEvents
                        ? `Vergangenheit ausblenden (${hiddenPastEventsCount})`
                        : `Vergangenheit anzeigen (${hiddenPastEventsCount})`}
                    </button>
                  </div>
                )}

                {/* ── Pinned Messages ── */}
                {pinnedMessages.length > 0 && (
                  <div className="gchat-pinned-section">
                    <button
                      className="gchat-pinned-header"
                      onClick={() => setPinnedOpen((v) => !v)}
                    >
                      <Pin size={12} />
                      <span>{pinnedMessages.length} angepinnte Nachricht{pinnedMessages.length !== 1 ? 'en' : ''}</span>
                      {pinnedOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    </button>
                    <AnimatePresence>
                      {pinnedOpen && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          style={{ overflow: 'hidden' }}
                        >
                          {pinnedMessages.map((m) => (
                            <div key={m.id} className="gchat-pinned-msg">
                              <span className="gchat-pinned-sender">{m.user_id === user?.id ? 'Du' : m.sender_name}:</span>
                              <span className="gchat-pinned-content">{m.content}</span>
                            </div>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}

                {/* ── Messages ── */}
                <div className="gchat-messages">
                  {chatLocked && (
                    <div className="gchat-locked">
                      <div className="gchat-locked-badge">Team-Feature</div>
                      <h4>Chat ist nur in Team-Gruppen verfügbar</h4>
                      <p>
                        Der Eigentümer dieser Gruppe benötigt den <strong>Team-Plan</strong>,
                        damit alle Mitglieder im Chat schreiben können.
                      </p>
                      <button
                        className="gchat-locked-cta"
                        onClick={() => navigate('/pricing')}
                      >
                        Plan ansehen
                      </button>
                    </div>
                  )}
                  {!chatLocked && loadingMsgs && messages.length === 0 && (
                    <div className="gchat-loading">
                      <div className="gchat-spinner" />
                    </div>
                  )}
                  {!chatLocked && !loadingMsgs && messages.length === 0 && (
                    <div className="gchat-no-messages">
                      <MessageCircle size={28} />
                      <p>Noch keine Nachrichten</p>
                      <span>Schreib die erste Nachricht!</span>
                    </div>
                  )}

                  {!chatLocked && visibleMessages.map((msg, idx) => {
                    const isOwn = msg.user_id === user?.id;
                    const canReport = msg.user_id != null && String(msg.user_id) !== String(user?.id);
                    const isLinkedEvent = String(msg.linked_task_type || '').toLowerCase() === 'event';
                    const isEventMsg = msg.message_type === 'group_event' && (isLinkedEvent || !msg.linked_task_type);
                    const isTaskMsg = msg.message_type === 'group_task' || msg.message_type === 'group_task_rsvp' || (msg.message_type === 'group_event' && msg.linked_task_type && !isLinkedEvent);
                    const isEnded = isEndedEvent(msg);
                    const hasTime = !msg.is_poll && !isEventMsg && !isTaskMsg && detectTimeHint(msg.content);
                    const showSender =
                      idx === 0 || visibleMessages[idx - 1].user_id !== msg.user_id;

                    return (
                      <div
                        key={msg.id}
                        id={`gchat-msg-${msg.id}`}
                        className={`gchat-msg-row ${isOwn ? 'own' : 'other'} ${highlightMsgId === String(msg.id) ? 'gchat-msg-highlight' : ''} ${actionsMsgId === msg.id ? 'show-actions' : ''}`}
                        onClick={(e) => {
                          if (e.target.closest('button, a, input, textarea, select, label')) return;
                          setActionsMsgId((cur) => (cur === msg.id ? null : msg.id));
                        }}
                      >
                        {/* Avatar (only for first message in a streak) */}
                        {!isOwn && (
                          <div className="gchat-msg-avatar">
                            {showSender ? (
                              <div className="gchat-avatar-wrap">
                                <SafeImg
                                    src={msg.sender_avatar}
                                    alt={msg.sender_name}
                                    fallback={(
                                  <div
                                    className="gchat-avatar-initials"
                                    style={{ background: msg.sender_color || '#007AFF' }}
                                  >
                                    <BeeAvatar />
                                  </div>
                                    )}
                                  />
                                {onlineUserIds.has(Number(msg.user_id)) && (
                                  <span className="gchat-online-dot" title="Online" />
                                )}
                              </div>
                            ) : (
                              <div className="gchat-avatar-spacer" />
                            )}
                          </div>
                        )}

                        <div className="gchat-msg-col">
                          {showSender && (
                            <span className="gchat-sender-name">{isOwn ? 'Du' : msg.sender_name}</span>
                          )}

                          {/* ── Poll card ── */}
                          {msg.is_poll ? (
                            <div className="gchat-poll-card">
                              <div className="gchat-poll-header">
                                <BarChart2 size={13} />
                                <span>Abstimmung</span>
                              </div>
                              <p className="gchat-poll-question">{msg.content}</p>
                              {(msg.poll_options || []).map(opt => {
                                const vd = msg.vote_data?.[opt.id];
                                const count = vd?.count || 0;
                                const voted = vd?.user_voted || false;
                                const total = (msg.poll_options || []).reduce(
                                  (s, o) => s + (msg.vote_data?.[o.id]?.count || 0), 0
                                );
                                const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                                return (
                                  <button
                                    key={opt.id}
                                    className={`gchat-poll-option ${voted ? 'voted' : ''}`}
                                    onClick={() => castVote(msg.id, opt.id)}
                                    disabled={votingId === `${msg.id}_${opt.id}`}
                                  >
                                    <span className="gchat-poll-label">{opt.label}</span>
                                    <span className="gchat-poll-count">{count}</span>
                                    <div
                                      className="gchat-poll-bar"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </button>
                                );
                              })}
                              <span className="gchat-poll-footer">
                                {(msg.poll_options || []).reduce((s, o) => s + (msg.vote_data?.[o.id]?.count || 0), 0)} Stimmen
                              </span>
                            </div>
                          ) : isEventMsg ? (
                            <div className={`gchat-shared-event ${isOwn ? 'own' : ''} ${msg.is_pinned ? 'pinned' : ''} ${isEnded ? 'ended' : ''}`}>
                              <div className="gchat-shared-event-head">
                                <CalendarCheck size={14} />
                                <span>Gruppen-Termin</span>
                                {isEnded && <span className="gchat-shared-event-status">Beendet</span>}
                              </div>
                              <p className="gchat-shared-event-title">{msg.linked_task_title || msg.content}</p>
                              <div className="gchat-shared-event-meta">
                                {msg.linked_task_date && <span>📆 {String(msg.linked_task_date).substring(0, 10)}</span>}
                                {msg.linked_task_time && <span>🕕 {String(msg.linked_task_time).substring(0, 5)} Uhr</span>}
                                <span>👤 erstellt von {isOwn ? 'dir' : msg.sender_name}</span>
                              </div>
                              {msg.responsible_name && (
                                <div className="gchat-shared-event-owner">
                                  <UserCheck size={13} />
                                  <span>Organisiert von: <strong>{msg.responsible_name}</strong></span>
                                </div>
                              )}
                              <div className="gchat-shared-event-actions">
                                <button
                                  className="gchat-shared-btn gchat-shared-btn--primary"
                                  onClick={() => claimEvent(msg.id)}
                                  disabled={claimingMsgId === msg.id || isEnded}
                                >
                                  <UserCheck size={12} />
                                  {isEnded ? 'Beendet' : (msg.responsible_user_id === user?.id ? 'Du übernimmst' : 'Übernehmen')}
                                </button>
                                <button
                                  className={`gchat-shared-btn gchat-rsvp-yes-btn ${msg.my_rsvp === 'yes' ? 'active' : ''}`}
                                  onClick={() => rsvpEvent(msg.id, msg.my_rsvp === 'yes' ? null : 'yes')}
                                  disabled={rsvpMsgId === msg.id || isEnded}
                                  title="Zusagen"
                                >
                                  <ThumbsUp size={12} />
                                  Zusagen ({msg.rsvp_yes_count || 0})
                                </button>
                                <button
                                  className={`gchat-shared-btn gchat-rsvp-no-btn ${msg.my_rsvp === 'no' ? 'active' : ''}`}
                                  onClick={() => rsvpEvent(msg.id, msg.my_rsvp === 'no' ? null : 'no')}
                                  disabled={rsvpMsgId === msg.id || isEnded}
                                  title="Absagen"
                                >
                                  <ThumbsDown size={12} />
                                  Absagen ({msg.rsvp_no_count || 0})
                                </button>
                                <button
                                  className="gchat-shared-btn"
                                  onClick={() => commentOnEvent(msg)}
                                  disabled={isEnded}
                                >
                                  <MessageSquare size={12} />
                                  Kommentieren
                                </button>
                                {isEnded && (
                                  <button
                                    className="gchat-shared-btn gchat-shared-btn--followup"
                                    onClick={() => createFollowUpTask(msg)}
                                    disabled={followUpMsgId === msg.id}
                                  >
                                    {followUpMsgId === msg.id ? <span className="gchat-spinner-inline" /> : <Check size={12} />}
                                    {followUpMsgId === msg.id ? 'Erstelle…' : 'Als Aufgabe nachbereiten'}
                                  </button>
                                )}
                              </div>

                              {/* RSVP-Teilnehmerliste – nur Avatare, Popup bei Klick */}
                              {((msg.rsvp_yes_users?.length > 0) || (msg.rsvp_no_users?.length > 0)) && (
                                <div className="gchat-rsvp-attendees">
                                  {msg.rsvp_yes_users?.length > 0 && (
                                    <button
                                      className="gchat-rsvp-stack-btn gchat-rsvp-stack-btn--yes"
                                      onClick={(e) => { e.stopPropagation(); setRsvpPopup(rsvpPopup?.msgId === msg.id && rsvpPopup.type === 'yes' ? null : { msgId: msg.id, type: 'yes' }); }}
                                    >
                                      <ThumbsUp size={11} />
                                      <span className="gchat-rsvp-stack">
                                        {msg.rsvp_yes_users.slice(0, 5).map((u, i) => (
                                          <SafeImg key={i} className="gchat-rsvp-avatar gchat-rsvp-avatar--img" src={u.avatar_url} alt={u.name} style={{ zIndex: 5 - i }} fallback={<span key={i} className="gchat-rsvp-avatar" style={{ background: u.avatar_color || '#4C7BD9', zIndex: 5 - i }}><BeeAvatar /></span>} />
                                        ))}
                                        {msg.rsvp_yes_users.length > 5 && (
                                          <span className="gchat-rsvp-avatar gchat-rsvp-avatar--more">+{msg.rsvp_yes_users.length - 5}</span>
                                        )}
                                      </span>
                                      <span className="gchat-rsvp-count">{msg.rsvp_yes_users.length}</span>
                                    </button>
                                  )}
                                  {msg.rsvp_no_users?.length > 0 && (
                                    <button
                                      className="gchat-rsvp-stack-btn gchat-rsvp-stack-btn--no"
                                      onClick={(e) => { e.stopPropagation(); setRsvpPopup(rsvpPopup?.msgId === msg.id && rsvpPopup.type === 'no' ? null : { msgId: msg.id, type: 'no' }); }}
                                    >
                                      <ThumbsDown size={11} />
                                      <span className="gchat-rsvp-stack">
                                        {msg.rsvp_no_users.slice(0, 5).map((u, i) => (
                                          <SafeImg key={i} className="gchat-rsvp-avatar gchat-rsvp-avatar--img gchat-rsvp-avatar--no" src={u.avatar_url} alt={u.name} style={{ zIndex: 5 - i }} fallback={<span key={i} className="gchat-rsvp-avatar gchat-rsvp-avatar--no" style={{ background: u.avatar_color || '#8e8e93', zIndex: 5 - i }}><BeeAvatar /></span>} />
                                        ))}
                                        {msg.rsvp_no_users.length > 5 && (
                                          <span className="gchat-rsvp-avatar gchat-rsvp-avatar--more gchat-rsvp-avatar--no">+{msg.rsvp_no_users.length - 5}</span>
                                        )}
                                      </span>
                                      <span className="gchat-rsvp-count">{msg.rsvp_no_users.length}</span>
                                    </button>
                                  )}

                                  {/* Popup */}
                                  {rsvpPopup?.msgId === msg.id && (() => {
                                    const isYes = rsvpPopup.type === 'yes';
                                    const users = isYes ? (msg.rsvp_yes_users || []) : (msg.rsvp_no_users || []);
                                    return (
                                      <div className={`gchat-rsvp-popup ${isYes ? 'gchat-rsvp-popup--yes' : 'gchat-rsvp-popup--no'}`}>
                                        <div className="gchat-rsvp-popup-head">
                                          {isYes ? <ThumbsUp size={12} /> : <ThumbsDown size={12} />}
                                          <span>{isYes ? 'Zusagen' : 'Absagen'} ({users.length})</span>
                                          <button className="gchat-rsvp-popup-close" onClick={() => setRsvpPopup(null)}><X size={12} /></button>
                                        </div>
                                        <div className="gchat-rsvp-popup-list">
                                          {users.map((u, i) => (
                                            <div key={u.user_id || u.id || u.name || i} className="gchat-rsvp-popup-row">
                                              {<SafeImg className="gchat-rsvp-popup-avatar gchat-rsvp-popup-avatar--img" src={u.avatar_url} alt={u.name} fallback={<span className="gchat-rsvp-popup-avatar" style={{ background: u.avatar_color || (isYes ? '#4C7BD9' : '#8e8e93') }}><BeeAvatar /></span>} />
                                              }
                                              <span className="gchat-rsvp-popup-name">{u.name}</span>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    );
                                  })()}
                                </div>
                              )}
                              <div className="gchat-bubble-meta">
                                {msg.is_pinned && <Pin size={10} className="gchat-pinned-mark" aria-label="Angepinnt" />}
                                <span className="gchat-time">{formatTime(msg.created_at)}</span>
                                </div>
                                <div className="gchat-bubble-actions">
                                {isOwn && (
                                  <button
                                    className={`gchat-pin-btn gchat-delete-btn ${deletingMsgId === msg.id ? 'deleting' : ''}`}
                                    onClick={() => deleteMessage(msg.id)}
                                    title="Löschen"
                                    disabled={deletingMsgId === msg.id}
                                  >
                                    <Trash2 size={10} />
                                  </button>
                                )}
                                {canReport && (
                                  <button
                                    className="gchat-pin-btn gchat-report-btn"
                                    onClick={() => openModeration(msg)}
                                    title="Melden oder blockieren"
                                    aria-label="Nachricht melden oder Nutzer blockieren"
                                  >
                                    <Flag size={10} />
                                  </button>
                                )}
                                <button
                                  className={`gchat-pin-btn ${msg.is_pinned ? 'active' : ''}`}
                                  onClick={() => togglePin(msg)}
                                  title={msg.is_pinned ? 'Losgelöst' : 'Anpinnen'}
                                >
                                  <Pin size={10} />
                                </button>
                              </div>
                            </div>
                          ) : isTaskMsg ? (
                            <div className={`gchat-shared-event ${isOwn ? 'own' : ''} ${msg.is_pinned ? 'pinned' : ''}`}>
                              <div className="gchat-shared-event-head">
                                <Check size={14} />
                                <span>Gruppen-Aufgabe</span>
                              </div>
                              <p className="gchat-shared-event-title">{msg.linked_task_title || msg.content}</p>
                              <div className="gchat-shared-event-meta">
                                {msg.linked_task_date && <span>📆 {String(msg.linked_task_date).substring(0, 10)}</span>}
                                {msg.linked_task_time && <span>🕕 {String(msg.linked_task_time).substring(0, 5)} Uhr</span>}
                                <span>👤 erstellt von {isOwn ? 'dir' : msg.sender_name}</span>
                              </div>
                              <div className="gchat-shared-event-actions">
                                <button
                                  className="gchat-shared-btn"
                                  onClick={() => commentOnEvent(msg)}
                                >
                                  <MessageSquare size={12} />
                                  Kommentieren
                                </button>
                              </div>
                              <div className="gchat-bubble-meta">
                                {msg.is_pinned && <Pin size={10} className="gchat-pinned-mark" aria-label="Angepinnt" />}
                                <span className="gchat-time">{formatTime(msg.created_at)}</span>
                                </div>
                                <div className="gchat-bubble-actions">
                                {isOwn && (
                                  <button
                                    className={`gchat-pin-btn gchat-delete-btn ${deletingMsgId === msg.id ? 'deleting' : ''}`}
                                    onClick={() => deleteMessage(msg.id)}
                                    title="Löschen"
                                    disabled={deletingMsgId === msg.id}
                                  >
                                    <Trash2 size={10} />
                                  </button>
                                )}
                                {canReport && (
                                  <button
                                    className="gchat-pin-btn gchat-report-btn"
                                    onClick={() => openModeration(msg)}
                                    title="Melden oder blockieren"
                                    aria-label="Nachricht melden oder Nutzer blockieren"
                                  >
                                    <Flag size={10} />
                                  </button>
                                )}
                                <button
                                  className={`gchat-pin-btn ${msg.is_pinned ? 'active' : ''}`}
                                  onClick={() => togglePin(msg)}
                                  title={msg.is_pinned ? 'Losgelöst' : 'Anpinnen'}
                                >
                                  <Pin size={10} />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className={`gchat-bubble ${isOwn ? 'own' : ''} ${msg.is_pinned ? 'pinned' : ''}`}>
                              {editingMsgId === msg.id ? (
                                <div className="gchat-edit-area">
                                  <textarea
                                    className="gchat-edit-input"
                                    value={editText}
                                    onChange={(e) => setEditText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(msg.id); }
                                      if (e.key === 'Escape') cancelEdit();
                                    }}
                                    autoFocus
                                    rows={2}
                                  />
                                  <div className="gchat-edit-actions">
                                    <button className="gchat-edit-cancel" onClick={cancelEdit}>Abbrechen</button>
                                    <button className="gchat-edit-save" onClick={() => saveEdit(msg.id)} disabled={!editText.trim()}>Speichern</button>
                                  </div>
                                </div>
                              ) : (
                                <p className="gchat-bubble-text">
                                  {msg.content}
                                  {msg.edited_at && <span className="gchat-edited-tag"> (bearbeitet)</span>}
                                </p>
                              )}

                              {/* AI hint: event card + other chips */}
                              {hasTime && editingMsgId !== msg.id && (() => {
                                const preview = parseEventPreview(msg.content);
                                const isIgnored = ignoredCards.has(msg.id);
                                return (
                                  <div className="gchat-ai-hint">
                                    {/* ── Event Card ── */}
                                    {!isIgnored && (
                                      <div className="gchat-event-card">
                                        <div className="gchat-event-card-header">
                                          <span className="gchat-event-card-badge">📅 Termin erkannt</span>
                                          <span className="gchat-event-card-ai"><Sparkles size={10} /> KI-Vorschlag</span>
                                        </div>
                                        <div className="gchat-event-card-title">{preview.title}</div>
                                        <div className="gchat-event-card-meta">
                                          {preview.dateStr && <span>📆 {preview.dateStr}</span>}
                                          {preview.timeStr && <span>🕕 {preview.timeStr} Uhr</span>}
                                          <span>⏱ Dauer: unbekannt</span>
                                        </div>
                                        <div className="gchat-event-card-actions">
                                          <button
                                            className="gchat-event-card-btn gchat-event-card-btn--primary"
                                            disabled={!!creatingFor}
                                            onClick={() => openEventModal(msg, preview)}
                                          >
                                            {creatingFor === `${msg.id}_termin` ? <span className="gchat-spinner-inline" /> : '➕ Termin erstellen'}
                                          </button>
                                          <button
                                            className="gchat-event-card-btn gchat-event-card-btn--ghost"
                                            onClick={() => ignoreEventCard(msg.id)}
                                          >
                                            ❌ Ignorieren
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                    {/* ── Other chips ── */}
                                    <div className="gchat-ai-subactions-title">Weitere Aktionen</div>
                                    <div className="gchat-type-chips gchat-type-chips--slim">
                                      {[
                                        { type: 'aufgabe', label: '✅ Als Aufgabe' },
                                        { type: 'erinnerung', label: '⏰ Als Erinnerung' },
                                      ].map(({ type, label }) => (
                                        <button
                                          key={type}
                                          className="gchat-type-chip"
                                          disabled={!!creatingFor}
                                          onClick={() => {
                                            if (type === 'erinnerung') {
                                              openReminderModal(msg, preview);
                                              return;
                                            }
                                            createWithType(msg, type);
                                          }}
                                        >
                                          {creatingFor === `${msg.id}_${type}` ? (
                                            <span className="gchat-spinner-inline" />
                                          ) : label}
                                        </button>
                                      ))}
                                      <button
                                        className="gchat-type-chip gchat-type-chip--poll"
                                        onClick={() => openPollBuilder(msg)}
                                      >
                                        📊 Abstimmung
                                      </button>
                                    </div>
                                  </div>
                                );
                              })()}

                              {/* Inline Poll Builder */}
                              {pollBuilder?.msgId === msg.id && (
                                <div className="gchat-poll-builder">
                                  <p className="gchat-poll-builder-title">Optionen eingeben:</p>
                                  {pollBuilder.options.map((opt, i) => (
                                    <input
                                      key={i}
                                      className="gchat-poll-option-input"
                                      placeholder={`Option ${i + 1}…`}
                                      value={opt}
                                      onChange={e => {
                                        const next = [...pollBuilder.options];
                                        next[i] = e.target.value;
                                        setPollBuilder(pb => ({ ...pb, options: next }));
                                      }}
                                    />
                                  ))}
                                  <button
                                    className="gchat-poll-builder-add"
                                    onClick={() => setPollBuilder(pb => ({ ...pb, options: [...pb.options, ''] }))}
                                    disabled={pollBuilder.options.length >= 6}
                                  >+ Option</button>
                                  <div className="gchat-edit-actions">
                                    <button className="gchat-edit-cancel" onClick={() => setPollBuilder(null)}>Abbrechen</button>
                                    <button
                                      className="gchat-edit-save"
                                      onClick={submitPoll}
                                      disabled={pollBuilder.options.filter(o => o.trim()).length < 2}
                                    >Umfrage senden</button>
                                  </div>
                                </div>
                              )}

                              {/* Timestamp + pin + edit/delete for own messages */}
                              <div className="gchat-bubble-meta">
                                {msg.is_pinned && <Pin size={10} className="gchat-pinned-mark" aria-label="Angepinnt" />}
                                <span className="gchat-time">{formatTime(msg.created_at)}</span>
                                </div>
                                <div className="gchat-bubble-actions">
                                {isOwn && editingMsgId !== msg.id && (
                                  <>
                                    <button
                                      className="gchat-pin-btn"
                                      onClick={() => startEdit(msg)}
                                      title="Bearbeiten"
                                    >
                                      <Pencil size={10} />
                                    </button>
                                    <button
                                      className={`gchat-pin-btn gchat-delete-btn ${deletingMsgId === msg.id ? 'deleting' : ''}`}
                                      onClick={() => deleteMessage(msg.id)}
                                      title="Löschen"
                                      disabled={deletingMsgId === msg.id}
                                    >
                                      <Trash2 size={10} />
                                    </button>
                                  </>
                                )}
                                {canReport && (
                                  <button
                                    className="gchat-pin-btn gchat-report-btn"
                                    onClick={() => openModeration(msg)}
                                    title="Melden oder blockieren"
                                    aria-label="Nachricht melden oder Nutzer blockieren"
                                  >
                                    <Flag size={10} />
                                  </button>
                                )}
                                <button
                                  className={`gchat-pin-btn ${msg.is_pinned ? 'active' : ''}`}
                                  onClick={() => togglePin(msg)}
                                  title={msg.is_pinned ? 'Losgelöst' : 'Anpinnen'}
                                >
                                  <Pin size={10} />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>

                {writeDenied ? (
                  <div className="gchat-readonly-note">
                    <div className="gchat-readonly-icon"><Eye size={16} /></div>
                    <div className="gchat-readonly-texts">
                      <strong>Nur Lesezugriff</strong>
                      <span>Schreiben ist für deine Rolle in dieser Gruppe deaktiviert. Ein Admin kann dir Schreibrechte geben.</span>
                    </div>
                  </div>
                ) : (
                <>
                {/* ── Smart Replies ── */}
                <div className="gchat-smart-replies">
                  {SMART_REPLIES.map((r) => (
                    <button
                      key={r.text}
                      className="gchat-smart-chip"
                      onClick={() => sendMessage(r.text)}
                      disabled={sending}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>

                {/* ── Tipp-Indikator (live, ohne DB) ── */}
                <TypingIndicator groupId={selectedGroupId} selfId={user?.id} messages={messages} />

                {/* ── Input ── */}
                <div className="gchat-input-row" ref={taskPickerRef}>
                  {/* Task-Picker Dropdown */}
                  {showTaskPicker && (
                    <div className="gchat-task-picker">
                      <div className="gchat-task-picker-search">
                        <Search size={13} />
                        <input
                          autoFocus
                          placeholder="Aufgabe suchen…"
                          value={taskPickerSearch}
                          onChange={(e) => setTaskPickerSearch(e.target.value)}
                          className="gchat-task-picker-input"
                        />
                      </div>
                      <div className="gchat-task-picker-list">
                        {taskPickerLoading && (
                          <div className="gchat-task-picker-empty">Aufgaben und Termine werden geladen…</div>
                        )}
                        {!taskPickerLoading && filteredPickerTasks.length === 0 && (
                          <div className="gchat-task-picker-empty">Keine Aufgaben gefunden</div>
                        )}
                        {!taskPickerLoading && filteredPickerTasks.map((t) => (
                          <button
                            key={t.id}
                            className="gchat-task-picker-item"
                            onClick={() => {
                              setShowTaskPicker(false);
                              setTaskPickerSearch('');
                              shareDroppedTaskToChat(t.id, selectedGroupId);
                            }}
                          >
                            <span className="gchat-task-picker-dot" style={{ background: t.color || '#4C7BD9' }} />
                            <span className="gchat-task-picker-title">{t.title || '(ohne Titel)'}</span>
                            {t.type === 'event' && <span className="gchat-task-picker-date">Termin</span>}
                            {t.date && (
                              <span className="gchat-task-picker-date">
                                {new Date(t.date).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <button
                    className={`gchat-attach-btn${showTaskPicker ? ' active' : ''}`}
                    title="Aufgabe teilen"
                    onClick={() => { setShowTaskPicker((v) => !v); setTaskPickerSearch(''); }}
                    disabled={chatLocked}
                  >
                    <Paperclip size={16} />
                  </button>
                  <textarea
                    ref={inputRef}
                    className="gchat-input"
                    placeholder={chatLocked ? 'Chat erfordert Team-Plan' : 'Nachricht schreiben…'}
                    value={input}
                    onChange={(e) => {
                      setInput(e.target.value);
                      // Tipp-Indikator broadcasten (von useRealtime bereitgestellt).
                      try { window.__beequBroadcastTyping?.(selectedGroupId); } catch { /* ignore */ }
                    }}
                    onKeyDown={handleKeyDown}
                    rows={1}
                    disabled={chatLocked}
                  />
                  <button
                    className="gchat-send-btn"
                    onClick={() => sendMessage()}
                    disabled={chatLocked || !input.trim() || sending}
                  >
                    {sending ? (
                      <div className="gchat-spinner-inline" />
                    ) : (
                      <Send size={16} />
                    )}
                  </button>
                </div>
                </>
                )}
              </>
            )}

            {/* ── Undo Toast ── */}
            <AnimatePresence>
              {undoInfo && (
                <motion.div
                  className="gchat-undo-toast"
                  initial={{ y: 60, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={{ y: 60, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                >
                  <Check size={14} />
                  <span>{undoInfo.label}</span>
                  <button className="gchat-undo-btn" onClick={undoCreate}>
                    <Undo2 size={13} /> Rückgängig
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {/* ── Conflict Toast ── */}
            <AnimatePresence>
              {conflictInfo?.has_conflict && (
                <motion.div
                  className="gchat-conflict-toast"
                  initial={{ y: 60, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={{ y: 60, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 30 }}
                >
                  <AlertTriangle size={14} />
                  <span>{conflictInfo.message}</span>
                  <button className="gchat-undo-btn" onClick={() => setConflictInfo(null)}>
                    Verstanden
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {/* ── Event Modal ── */}
            <AnimatePresence>
              {eventModal && (
                <motion.div
                  className="gchat-modal-overlay"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => !submittingModal && setEventModal(null)}
                >
                  <motion.div
                    className="gchat-modal"
                    initial={{ scale: 0.92, opacity: 0, y: 20 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.92, opacity: 0, y: 20 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 32 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="gchat-modal-top">
                      <span className="gchat-modal-icon">📅</span>
                      <h3 className="gchat-modal-title">Termin erstellen</h3>
                      <button className="gchat-modal-close" onClick={() => setEventModal(null)}>
                        <X size={16} />
                      </button>
                    </div>

                    <div className="gchat-modal-fields">
                      <label className="gchat-modal-label">Titel</label>
                      <input
                        className="gchat-modal-input"
                        value={eventModal.title}
                        onChange={(e) => setEventModal(m => ({ ...m, title: e.target.value }))}
                        placeholder="Titel des Termins"
                        autoFocus
                      />

                      <div className="gchat-modal-row">
                        <div className="gchat-modal-col">
                          <label className="gchat-modal-label">Datum</label>
                          <input
                            className="gchat-modal-input"
                            type="date"
                            value={eventModal.date}
                            onChange={(e) => setEventModal(m => ({ ...m, date: e.target.value }))}
                          />
                        </div>
                        <div className="gchat-modal-col">
                          <label className="gchat-modal-label">Uhrzeit</label>
                          <input
                            className="gchat-modal-input"
                            type="time"
                            value={eventModal.time}
                            onChange={(e) => setEventModal(m => ({ ...m, time: e.target.value }))}
                          />
                        </div>
                      </div>

                      <label className="gchat-modal-label">Ort <span className="gchat-modal-optional">(optional)</span></label>
                      <input
                        className="gchat-modal-input"
                        value={eventModal.location}
                        onChange={(e) => setEventModal(m => ({ ...m, location: e.target.value }))}
                        placeholder="z.B. Büro, Zoom-Link…"
                      />

                      <label className="gchat-modal-label">Beschreibung <span className="gchat-modal-optional">(optional)</span></label>
                      <textarea
                        className="gchat-modal-input gchat-modal-textarea"
                        value={eventModal.description}
                        onChange={(e) => setEventModal(m => ({ ...m, description: e.target.value }))}
                        placeholder="Weitere Details…"
                        rows={3}
                      />
                    </div>

                    <div className="gchat-modal-actions">
                      <button
                        className="gchat-modal-btn gchat-modal-btn--ghost"
                        onClick={() => setEventModal(null)}
                        disabled={submittingModal}
                      >
                        Abbrechen
                      </button>
                      <button
                        className="gchat-modal-btn gchat-modal-btn--primary"
                        onClick={submitEventModal}
                        disabled={submittingModal || !eventModal.title.trim()}
                      >
                        {submittingModal ? <span className="gchat-spinner-inline" /> : '➕ Termin erstellen'}
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* ── Reminder Modal ── */}
            <AnimatePresence>
              {reminderModal && (
                <motion.div
                  className="gchat-modal-overlay"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => !submittingReminder && setReminderModal(null)}
                >
                  <motion.div
                    className="gchat-modal"
                    initial={{ scale: 0.92, opacity: 0, y: 20 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.92, opacity: 0, y: 20 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 32 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="gchat-modal-top">
                      <span className="gchat-modal-icon">🔔</span>
                      <h3 className="gchat-modal-title">Erinnerung planen</h3>
                      <button className="gchat-modal-close" onClick={() => setReminderModal(null)}>
                        <X size={16} />
                      </button>
                    </div>

                    <div className="gchat-modal-fields">
                      <label className="gchat-modal-label">Benachrichtigung</label>
                      <input
                        className="gchat-modal-input"
                        type="datetime-local"
                        value={reminderModal.remindAtLocal}
                        onChange={(e) => setReminderModal(m => ({ ...m, remindAtLocal: e.target.value }))}
                        autoFocus
                      />
                      <p className="gchat-reminder-note">
                        Erinnerung am {reminderModal.remindAtLocal ? new Date(reminderModal.remindAtLocal).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '-'}
                      </p>
                    </div>

                    <div className="gchat-modal-actions">
                      <button
                        className="gchat-modal-btn gchat-modal-btn--ghost"
                        onClick={() => setReminderModal(null)}
                        disabled={submittingReminder}
                      >
                        Abbrechen
                      </button>
                      <button
                        className="gchat-modal-btn gchat-modal-btn--primary"
                        onClick={submitReminderModal}
                        disabled={submittingReminder || !reminderModal.remindAtLocal}
                      >
                        {submittingReminder ? <span className="gchat-spinner-inline" /> : '🔔 Erinnerung erstellen'}
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>

            <ModerationSheet
              open={!!moderationMsg}
              onClose={() => setModerationMsg(null)}
              target={moderationMsg ? {
                type: 'message',
                id: moderationMsg.id,
                groupId: moderationMsg.group_id,
                label: String(moderationMsg.linked_task_title || moderationMsg.content || '').slice(0, 120),
              } : null}
              blockTarget={moderationMsg ? {
                id: moderationMsg.user_id,
                name: moderationMsg.sender_name,
                avatar_color: moderationMsg.sender_color,
                avatar_url: moderationMsg.sender_avatar,
              } : null}
              onAdminDelete={canModerate && moderationMsg
                ? () => deleteMessage(moderationMsg.id)
                : undefined}
            />
          </motion.div>
  );

  if (pageMode) return panelContent;

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="gchat-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          {panelContent}
        </>
      )}
    </AnimatePresence>
  );
}
