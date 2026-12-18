import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback, memo } from 'react';
import { createPortal } from 'react-dom';
import { motion, useDragControls } from 'framer-motion';
import { Plus, ZoomIn, ZoomOut, X, CalendarDays, Pin, CheckSquare, Calendar, Check, Archive, RotateCcw, Trash2, LayoutGrid, Link2, Unlink, Maximize2, Wand2, Palette, Search, MoreHorizontal, Hash } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useOpenTask } from '../hooks/useOpenTask';
import TaskDetailModal from '../components/TaskDetailModal';
import NoteEditorModal from '../components/NoteEditorModal';
import NoteShareRequestsBanner from '../components/NoteShareRequestsBanner';
import { useNotesStore, noteMatchesId } from '../store/notesStore';
import { useTaskStore } from '../store/taskStore';
import { looksLikeHtml, toDisplayHtml, sanitizeHtml, shortenUrlLabel } from '../lib/noteFormat';
import '../styles/notes.css';
// Drosselt Fehler-Toasts beim Auto-Save (max. alle 8 s)
const notesUpdateToastState = { at: 0 };

// Leere Notiz? (kein Titel, kein sichtbarer Text, nichts verknuepft)
function isNoteBlank(n) {
  if (!n) return false;
  if (String(n.title || '').trim()) return false;
  if (n.linked_task_id) return false;
  const text = String(n.content || '')
    .replace(/^\[COLOR:[^\]]+\]\s*/, '')
    .replace(/<(img|video|iframe|input)\b/gi, 'X')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|\u00a0|\u200b/g, '')
    .trim();
  return text.length === 0;
}
import BeeAvatar from '../components/BeeAvatar';

// Profilbild mit Fallback: kaputte URL -> Biene statt Bild-Symbol.
function NsiAvatar({ src }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);
  if (src && !broken) {
    return <img src={src} alt="" className="nsi-avatar" onError={() => setBroken(true)} />;
  }
  return <span className="nsi-avatar nsi-avatar--initial"><BeeAvatar /></span>;
}

// Kurzes Datum fuer die Karten-Fusszeile: "Heute, 14:05", "Gestern", "12. Dez."
function formatNoteDate(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const now = new Date();
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (days === 0) return `Heute, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'Gestern';
  return d.toLocaleDateString('de-DE', {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

// Link in der Board-Uebersicht: nur Anzeige, NICHT klickbar. Ein Tipp auf die
// Karte oeffnet wie ueberall den Editor; dort sind Links oeffen- und kopierbar.
function LinkChip({ url }) {
  return (
    <span className="note-link note-link--static" title={url}>
      <span className="note-link-label">{shortenUrlLabel(url)}</span>
    </span>
  );
}

const NOTE_COLORS = [
  { name: 'Gelb', bg: '#FFFE94', border: '#E6D35C', shadow: '#D4AC0D', accent: '#F5B400' },
  { name: 'Blau', bg: '#B3D9F7', border: '#5DADE2', shadow: '#2E86AB', accent: '#3B82F6' },
  { name: 'Grün', bg: '#A9F5A9', border: '#58D68D', shadow: '#27AE60', accent: '#22C55E' },
  { name: 'Rosa', bg: '#FFB3BA', border: '#F1948A', shadow: '#E74C3C', accent: '#F43F5E' },
  { name: 'Orange', bg: '#FFCC99', border: '#F39C12', shadow: '#D35400', accent: '#F97316' },
  { name: 'Lila', bg: '#E8DAEF', border: '#BB8FCE', shadow: '#8E44AD', accent: '#8B5CF6' },
];

// ── Mini-Markdown (Inline): **fett**, *kursiv*, __unterstrichen__, ~~strike~~, `code`, Links ─────────
// Bewusst klein gehalten — kein dangerouslySetInnerHTML, kein XSS-Risiko.
function renderInlineMd(text, baseKey) {
  if (!text) return null;
  // Token-Regex: **bold**, ~~strike~~, __underline__, *italic*, `code`, URL
  const re = /(\*\*[^*]+\*\*|~~[^~]+~~|__[^_]+__|\*[^*\n]+\*|`[^`\n]+`|https?:\/\/[^\s)]+)/g;
  const parts = [];
  let last = 0; let m; let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) parts.push(<strong key={`${baseKey}-b-${i}`}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith('~~')) parts.push(<del key={`${baseKey}-s-${i}`}>{tok.slice(2, -2)}</del>);
    else if (tok.startsWith('__')) parts.push(<u key={`${baseKey}-u-${i}`}>{tok.slice(2, -2)}</u>);
    else if (tok.startsWith('`')) parts.push(<code key={`${baseKey}-c-${i}`} className="note-md-code">{tok.slice(1, -1)}</code>);
    else if (tok.startsWith('*')) parts.push(<em key={`${baseKey}-i-${i}`}>{tok.slice(1, -1)}</em>);
    else parts.push(
      <LinkChip key={`${baseKey}-a-${i}`} url={tok} />
    );
    last = m.index + tok.length;
    i++;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

// ── Block-Renderer: Zeile-für-Zeile inkl. Checklisten und Listen ──────────────
// onToggleLine(lineIndex) wird aufgerufen, wenn der User eine Checkbox klickt.
// Der gerenderte JSX-Baum darf auf .note-display geklickt werden (öffnet Editor),
// Checkboxen und Links stoppen die Propagation.
function renderNoteMarkdown(text, onToggleLine) {
  if (!text) return null;
  const lines = text.split('\n');
  const out = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) {
      out.push(<div key={`ln-${idx}`} className="note-md-blank" />);
      continue;
    }
    const cbMatch = line.match(/^(\s*)-\s\[( |x|X)\]\s?(.*)$/);
    if (cbMatch) {
      const checked = cbMatch[2].toLowerCase() === 'x';
      const rest = cbMatch[3];
      out.push(
        <div key={`ln-${idx}`} className={`note-md-check ${checked ? 'checked' : ''}`}>
          <button
            type="button"
            className="note-md-checkbox"
            aria-checked={checked}
            role="checkbox"
            onClick={(e) => { e.stopPropagation(); onToggleLine?.(idx); }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {checked ? <Check size={11} strokeWidth={3} /> : null}
          </button>
          <span className="note-md-check-text">{renderInlineMd(rest, `ln-${idx}`)}</span>
        </div>
      );
      continue;
    }
    const liMatch = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (liMatch) {
      out.push(
        <div key={`ln-${idx}`} className="note-md-li">
          <span className="note-md-bullet">•</span>
          <span>{renderInlineMd(liMatch[2], `ln-${idx}`)}</span>
        </div>
      );
      continue;
    }
    out.push(
      <div key={`ln-${idx}`} className="note-md-p">{renderInlineMd(line, `ln-${idx}`)}</div>
    );
  }
  return out;
}

// ── Checklist-Fortschritt ──────────────────────────────────────────────
// Zählt Markdown-Checkboxen (- [ ] / - [x]) und HTML-Checkboxen
// (<input type="checkbox" checked>). Liefert { total, done, percent }
// oder null wenn keine Checklist im content vorhanden ist.
function computeChecklistProgress(rawContent) {
  if (!rawContent) return null;
  const str = String(rawContent);
  let total = 0;
  let done = 0;
  if (looksLikeHtml(str)) {
    // HTML-Pfad: per DOMParser sicher zählen, keine Regex auf HTML.
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(str, 'text/html');
      const boxes = doc.querySelectorAll('input[type="checkbox"]');
      boxes.forEach((b) => {
        total += 1;
        if (b.hasAttribute('checked')) done += 1;
      });
    } catch {
      return null;
    }
  } else {
    // Markdown-Pfad
    const re = /^\s*-\s\[( |x|X)\]\s?/gm;
    let m;
    while ((m = re.exec(str)) !== null) {
      total += 1;
      if (m[1].toLowerCase() === 'x') done += 1;
    }
  }
  if (total <= 0) return null;
  return { total, done, percent: Math.round((done / total) * 100) };
}

function toPlainText(value) {
  if (!value) return '';
  const raw = String(value);
  try {
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    return String(doc.body?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
  } catch {
    return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
}

// Elemente, auf denen ein Druck KEIN Ziehen startet.
const NOTE_DRAG_IGNORE = [
  '.note-actions', '.note-linked-tasks', '.note-title-input', '.note-textarea',
  '.task-picker-overlay', '.expand-text-btn', '.collapse-text-btn', '.note-tags',
  '.note-md-checkbox', 'button', 'input', 'textarea', 'select', '[contenteditable="true"]',
].join(', ');

function StickyNoteImpl({ note, onUpdate, onDelete, onComplete, onPositionChange, isSelected, onSelect, tasks = [], onOpenTask, boardScaleRef, gridPos = null, dragDisabled = false, onDragLive, onOpenEditor, isDimmed = false, noteTags = [], onTagClick, unreadCount = 0, hasUnreadMention = false }) {
  const isReadOnly = note?.read_only === true
    || (note?.is_foreign === true && note?.shared_permission !== 'edit' && note?.permission !== 'edit');
  const [isEditing, setIsEditing] = useState(false);
  const [content, setContent] = useState(note.content || '');
  const [title, setTitle] = useState(note.title || '');
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [showTaskPicker, setShowTaskPicker] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const noteRef = useRef(null);
  // Doppelklick-Erkennung auf .note-display: erster Klick startet
  // setIsEditing erst nach kurzer Verzögerung — kommt ein zweiter Klick
  // davor, wird stattdessen der Vollbild-Editor geöffnet.
  const displayClickRef = useRef({ time: 0, timer: null });
  // Drag-Controls für swipe-to-close des Termin-Pickers — Drag startet
  // nur vom Handle/Header, damit Scrollen in der Liste nicht blockiert wird.
  const taskPickerDragControls = useDragControls();

  const noteColor = useMemo(() => {
    // Bevorzugt die neue notes.color-Spalte. Legacy '[COLOR:Name]' Prefix
    // im content bleibt als Fallback für alte / noch nicht backfillete
    // Notes erhalten.
    if (note.color) {
      const match = NOTE_COLORS.find((c) => c.name.toLowerCase() === String(note.color).toLowerCase());
      if (match) return match;
    }
    const contentStr = note.content || '';
    const colorMatch = contentStr.match(/^\[COLOR:([^\]]+)\]/);
    if (colorMatch) {
      const colorName = colorMatch[1];
      return NOTE_COLORS.find(c => c.name === colorName) || NOTE_COLORS[0];
    }
    return NOTE_COLORS[0];
  }, [note.color, note.content]);

  const actualContent = useMemo(() => {
    const contentStr = note.content || '';
    // Legacy-Prefix nur strippen falls Backend ihn (noch) nicht entfernt hat.
    return contentStr.replace(/^\[COLOR:[^\]]+\]\s*/, '');
  }, [note.content]);

  const isLongText = useMemo(() => {
    // HTML-Inhalte (WYSIWYG-Editor) NIE kürzen — würde Tags zerschneiden.
    if (looksLikeHtml(actualContent)) return false;
    // Mehr Platz für Listen / Checklisten: erst ab 220 Zeichen kürzen.
    // Wenn der Inhalt Checklisten oder Mehrzeiler enthält, NIE kürzen.
    if (/\n/.test(actualContent)) return false;
    return actualContent.length > 220;
  }, [actualContent]);

  const displayContent = useMemo(() => {
    if (!isLongText || isExpanded) return actualContent;
    return actualContent.slice(0, 220) + '...';
  }, [actualContent, isLongText, isExpanded]);

  // HTML-Content (vom WYSIWYG-Editor) erkennen und für sicheres
  // Rendering vorbereiten. Bestands-Notizen in Markdown laufen weiter
  // über renderNoteMarkdown.
  const isHtmlContent = useMemo(() => looksLikeHtml(displayContent), [displayContent]);
  const htmlForDisplay = useMemo(() => (isHtmlContent ? toDisplayHtml(displayContent) : ''), [isHtmlContent, displayContent]);

  // Vorschau auf der Karte ist in der Hoehe begrenzt. Nur wenn der Inhalt
  // wirklich abgeschnitten wird, blenden wir unten weich aus.
  const contentRef = useRef(null);
  const [isClipped, setIsClipped] = useState(false);
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return undefined;
    const measure = () => setIsClipped(el.scrollHeight > el.clientHeight + 2);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [htmlForDisplay, displayContent, isEditing]);

  // Checklist-Fortschritt für die Card-Anzeige. Basiert auf dem ECHTEN
  // content, nicht auf displayContent (damit auch gekürzte/expanded
  // Zustände konsistent sind).
  const checklistProgress = useMemo(() => computeChecklistProgress(actualContent), [actualContent]);

  // 0 = pin+curl-BR, 1 = sheen, 2 = tape, 3 = clip+curl-BL
  const variantIndex = useMemo(() => {
    const id = String(note?.__tempId ?? note?.id ?? Math.random());
    const sum = id.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
    return sum % 4;
  }, [note?.__tempId, note?.id]);

  const linkedTasks = useMemo(() => {
    if (!Array.isArray(tasks) || !note.linked_task_id) return [];
    return tasks.filter(task => task != null && task.id === note.linked_task_id);
  }, [tasks, note.linked_task_id]);

  const availableTasks = useMemo(() => {
    if (!Array.isArray(tasks)) return [];
    return tasks.filter(task => task != null && task.id !== note.linked_task_id && !task.completed);
  }, [tasks, note.linked_task_id]);

  const handleSave = useCallback(async () => {
    const cleanContent = content.trim();
    if (cleanContent !== (note.content || '').trim()) {
      await onUpdate(note.id, { content: cleanContent, color: noteColor.name });
    }
    setIsEditing(false);
  }, [content, note.content, note.id, onUpdate, noteColor.name]);

  // Checkbox-Toggle in einer bestimmten Zeile (color geht über Spalte).
  const handleToggleLine = useCallback(async (lineIndex) => {
    const text = actualContent || '';
    const lines = text.split('\n');
    if (lineIndex < 0 || lineIndex >= lines.length) return;
    const m = lines[lineIndex].match(/^(\s*-\s\[)( |x|X)(\]\s?.*)$/);
    if (!m) return;
    const newMark = m[2].toLowerCase() === 'x' ? ' ' : 'x';
    lines[lineIndex] = `${m[1]}${newMark}${m[3]}`;
    const updated = lines.join('\n');
    try { await onUpdate(note.id, { content: updated, color: noteColor.name }); }
    catch (err) { console.error('Checklist-Toggle failed:', err); }
  }, [actualContent, noteColor.name, note.id, onUpdate]);

  // HTML-Checkbox-Toggle (WYSIWYG-Notizen).
  const handleToggleHtmlCheckbox = useCallback(async (cbIndex) => {
    if (cbIndex < 0) return;
    const html = looksLikeHtml(actualContent) ? actualContent : toDisplayHtml(actualContent);
    const tmp = document.createElement('div');
    tmp.innerHTML = sanitizeHtml(html);
    const checkboxes = tmp.querySelectorAll('input[type="checkbox"]');
    const target = checkboxes[cbIndex];
    if (!target) return;
    if (target.hasAttribute('checked')) target.removeAttribute('checked');
    else target.setAttribute('checked', '');
    const nextHtml = sanitizeHtml(tmp.innerHTML);
    try { await onUpdate(note.id, { content: nextHtml, color: noteColor.name }); }
    catch (err) { console.error('HTML-Checklist-Toggle failed:', err); }
  }, [actualContent, noteColor.name, note.id, onUpdate]);

  // Ziehen: von ueberall auf der Karte (ausser Buttons/Eingaben), startet erst
  // ab ein paar Pixeln Bewegung -> Klick/Doppelklick funktionieren weiter.
  // Listener haengen sofort am document (nicht erst nach Re-Render), und die
  // neue Position bleibt nach dem Loslassen stehen, bis der Server sie bestaetigt.
  const rafIdRef = useRef(0);
  const pendingPosRef = useRef(null);
  const dragCleanupRef = useRef(null);
  const [localPos, setLocalPos] = useState(null);
  const latestRef = useRef({});
  latestRef.current = { note, onSelect, onPositionChange, onDragLive, boardScaleRef, dragDisabled, isReadOnly };

  // Server-/Realtime-Position angekommen -> lokale Zwischenposition verwerfen.
  useEffect(() => { setLocalPos(null); }, [note.x, note.y]);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  const handlePointerDown = useCallback((e) => {
    const isTouch = !!e.touches;
    if (!isTouch && e.button !== 0) return;
    if (isTouch && e.touches.length !== 1) return;
    const t = e.target;
    if (t && t.closest && t.closest(NOTE_DRAG_IGNORE)) return;

    const L = latestRef.current;
    L.onSelect(L.note.id);
    if (L.dragDisabled || L.isReadOnly) return;

    dragCleanupRef.current?.();
    const p = isTouch ? e.touches[0] : e;
    const el = noteRef.current;
    const d = {
      isTouch,
      startX: p.clientX,
      startY: p.clientY,
      noteX: el ? el.offsetLeft : (L.note.x ?? 100),
      noteY: el ? el.offsetTop : (L.note.y ?? 100),
      lastX: null,
      lastY: null,
      started: false,
    };

    const onMove = (ev) => {
      const q = ev.touches ? ev.touches[0] : ev;
      if (!q) return;
      const dx = q.clientX - d.startX;
      const dy = q.clientY - d.startY;
      if (!d.started) {
        if (Math.hypot(dx, dy) < (d.isTouch ? 6 : 4)) return;
        d.started = true;
        setIsDragging(true);
      }
      if (ev.cancelable) ev.preventDefault();
      // Pointer-Delta durch Board-Zoom teilen -> Karte bleibt unter dem Finger.
      const zoom = latestRef.current.boardScaleRef?.current ?? 1;
      d.lastX = Math.max(0, d.noteX + dx / zoom);
      d.lastY = Math.max(0, d.noteY + dy / zoom);
      pendingPosRef.current = { x: d.lastX, y: d.lastY };
      if (rafIdRef.current) return;
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = 0;
        const pos = pendingPosRef.current;
        const node = noteRef.current;
        if (!pos || !node) return;
        node.style.left = `${pos.x}px`;
        node.style.top = `${pos.y}px`;
        latestRef.current.onDragLive?.(latestRef.current.note.id, pos.x, pos.y);
      });
    };

    const cleanup = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onUp);
      document.removeEventListener('touchcancel', onUp);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };

    function onUp() {
      cleanup();
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      if (!d.started) return;
      const L2 = latestRef.current;
      const node = noteRef.current;
      const prevX = L2.note.x ?? 100;
      const prevY = L2.note.y ?? 100;
      setIsDragging(false);
      L2.onDragLive?.(null);
      // Den Klick, den der Browser nach dem Loslassen schickt, schlucken —
      // sonst oeffnet sich nach jedem Verschieben der Editor.
      const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 350);

      if (d.lastX != null && (Math.abs(d.lastX - prevX) > 2 || Math.abs(d.lastY - prevY) > 2)) {
        if (node) {
          node.style.left = `${d.lastX}px`;
          node.style.top = `${d.lastY}px`;
        }
        setLocalPos({ x: d.lastX, y: d.lastY });
        L2.onPositionChange(L2.note.id, d.lastX, d.lastY);
      } else if (node) {
        node.style.left = `${prevX}px`;
        node.style.top = `${prevY}px`;
      }
    }

    if (isTouch) {
      document.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend', onUp);
      document.addEventListener('touchcancel', onUp);
    } else {
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    }
    dragCleanupRef.current = cleanup;
  }, []);

  // Touchstart als native Listener anhaengen (React-Touch-Events sind passive).
  useEffect(() => {
    const el = noteRef.current;
    if (!el) return undefined;
    const handler = (ev) => handlePointerDown(ev);
    el.addEventListener('touchstart', handler, { passive: true });
    return () => el.removeEventListener('touchstart', handler);
  }, [handlePointerDown]);

  const handleLinkTask = useCallback(async (taskId) => {
    try {
      await onUpdate(note.id, { linked_task_id: taskId });
      setShowTaskPicker(false);
    } catch (error) {
      console.error('Task-Linking fehlgeschlagen:', error);
      try { useTaskStore.getState().addToast('Termin konnte nicht angeheftet werden.', 'error'); } catch {}
      setShowTaskPicker(false);
    }
  }, [note.id, onUpdate]);

  const handleUnlinkTask = useCallback(async () => {
    await onUpdate(note.id, { linked_task_id: null });
  }, [note.id, onUpdate]);

  useEffect(() => {
    setContent(actualContent);
  }, [actualContent]);

  useEffect(() => {
    setTitle(note.title || '');
  }, [note.title]);

  const handleTitleSave = useCallback(async () => {
    const trimmed = (title || '').trim();
    if (trimmed !== (note.title || '').trim()) {
      try { await onUpdate(note.id, { title: trimmed }); } catch (err) { console.error('Title-Save failed:', err); }
    }
    setIsEditingTitle(false);
  }, [title, note.title, note.id, onUpdate]);

  const hasTitle = !!(note.title && String(note.title).trim());
  const posX = gridPos ? gridPos.x : (localPos?.x ?? note.x ?? 100);
  const posY = gridPos ? gridPos.y : (localPos?.y ?? note.y ?? 100);

  return (
    <div
      ref={noteRef}
      className={`sticky-note ${isSelected ? 'selected' : ''} ${isDragging ? 'dragging' : ''} ${linkedTasks.length > 0 ? 'has-linked-task' : ''} ${hasTitle ? 'has-title' : ''} ${isDimmed ? 'is-dimmed' : ''}`}
      data-variant={variantIndex}
      style={{
        position: 'absolute',
        left: posX,
        top: posY,
        // Farbe der Notiz nur als Akzent; Karte, Schatten und Rahmen kommen aus notes.css.
        '--note-accent': noteColor.accent,
        zIndex: isDragging ? 20 : isSelected ? 15 : 1,
        transform: 'translateZ(0)',
      }}
      onMouseDown={handlePointerDown}
      onDoubleClick={(e) => {
        // Doppelklick auf der Note (nicht auf Buttons/Links/Eingabefeldern)
        // öffnet den Vollbild-Editor.
        if (e.target.closest('button') || e.target.closest('input') || e.target.closest('textarea') || e.target.closest('a')) return;
        e.stopPropagation();
        onOpenEditor?.(note.id);
      }}>
      
      {unreadCount > 0 && (
        <div
          className={`note-unread-badge${hasUnreadMention ? ' has-mention' : ''}`}
          title={hasUnreadMention
            ? `${unreadCount} ungelesene Kommentare - du wurdest erwähnt`
            : `${unreadCount} ungelesene Kommentare`}
          aria-label={hasUnreadMention
            ? `${unreadCount} ungelesene Kommentare mit Erwähnung`
            : `${unreadCount} ungelesene Kommentare`}
        >
          {hasUnreadMention ? '@' : ''}{unreadCount > 99 ? '99+' : unreadCount}
        </div>
      )}

      {/* Visual indicator for linked tasks */}
      {linkedTasks.length > 0 && (
        <div className="note-linked-task-visual" title={`Verknüpft mit: ${linkedTasks.map(t => t.title).join(', ')}`}>
          <div className="task-visual-icon">📅</div>
          <div className="task-visual-info">
            <span className="task-count">{linkedTasks.length}</span>
          </div>
        </div>
      )}

      <div className="sticky-note-header">
        <span className="note-attach-anchor" />
        <div className="note-actions">
          <button
            type="button"
            className="note-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenEditor?.(note.id);
            }}
            title="Im Vollbild-Editor öffnen"
            aria-label="Notiz im Vollbild-Editor öffnen"
          >
            <Maximize2 size={12} />
          </button>
          <button
            type="button"
            className="note-action-btn complete"
            onClick={(e) => {
              e.stopPropagation();
              if (isReadOnly) return;
              onComplete?.(note.id);
            }}
            title={isReadOnly ? 'Nur lesen' : 'Erledigt - ins Archiv'}
            aria-label="Notiz als erledigt markieren"
            disabled={isReadOnly}
          >
            <Check size={12} />
          </button>
          <button
            type="button"
            className="note-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              if (isReadOnly) return;
              setShowTaskPicker(true);
            }}
            title={isReadOnly ? 'Nur lesen' : 'Termin anheften'}
            aria-label="Termin an Notiz anheften"
            disabled={isReadOnly}
          >
            <CalendarDays size={12} />
          </button>
          <button
            type="button"
            className="note-action-btn delete"
            onClick={(e) => {
              e.stopPropagation();
              if (isReadOnly) return;
              onDelete(note.id);
            }}
            title={isReadOnly ? 'Nur lesen' : 'Löschen'}
            aria-label="Notiz löschen"
            disabled={isReadOnly}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Titel-Zeile (optional). Inline-editierbar wie der Content. */}
      {isEditingTitle ? (
        <input
          type="text"
          className="note-title-input"
          value={title}
          maxLength={80}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={handleTitleSave}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); handleTitleSave(); }
            if (e.key === 'Escape') { setTitle(note.title || ''); setIsEditingTitle(false); }
          }}
          placeholder="Titel…"
          autoFocus
          onPointerDown={(e) => e.stopPropagation()}
        />
      ) : (
        <div
          className="note-title-display"
          onClick={(e) => {
            e.stopPropagation();
            if (isReadOnly) return;
            setIsEditingTitle(true);
          }}
          title={hasTitle ? note.title : 'Titel hinzufügen'}
        >
          {hasTitle ? note.title : ''}
        </div>
      )}

      {checklistProgress && (
        <div
          className={`note-checklist-progress${checklistProgress.percent === 100 ? ' is-complete' : ''}`}
          title={`${checklistProgress.done} von ${checklistProgress.total} erledigt`}
        >
          <div className="note-checklist-progress-bar">
            <div
              className="note-checklist-progress-fill"
              style={{ width: `${checklistProgress.percent}%` }}
            />
          </div>
          <span className="note-checklist-progress-label">
            {checklistProgress.done}/{checklistProgress.total}
          </span>
        </div>
      )}

      <div ref={contentRef} className={`note-content${isClipped && !isEditing ? ' is-clipped' : ''}`}>
        {isEditing ? (
          <textarea
            className="note-textarea"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onInput={(e) => {
              // Auto-Grow: Textarea wächst mit dem Inhalt, .note-content
              // capped per CSS und scrollt darüber hinaus.
              const ta = e.currentTarget;
              ta.style.height = 'auto';
              ta.style.height = `${ta.scrollHeight}px`;
            }}
            ref={(el) => {
              if (el && el.scrollHeight && el.style.height !== `${el.scrollHeight}px`) {
                el.style.height = 'auto';
                el.style.height = `${el.scrollHeight}px`;
              }
            }}
            onBlur={handleSave}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) {
                handleSave();
              }
              if (e.key === 'Escape') {
                setContent(actualContent);
                setIsEditing(false);
              }
            }}
            placeholder="Notiz schreiben..."
            autoFocus
          />
        ) : (
          <div
            className="note-display"
            onClick={(e) => {
              e.stopPropagation();
              // Klicks auf interaktive Elemente (Checkbox / Link-Chip / Copy) öffnen NICHT den Editor.
              if (e.target.closest('.note-md-checkbox')) return;
              // Karte ist nicht mehr inline editierbar — jeder Klick öffnet den Editor.
              onOpenEditor?.(note.id);
            }}
            onDoubleClick={(e) => {
              // Fallback (Browser dispatcht dblclick nativ): direkt öffnen.
              e.stopPropagation();
              if (displayClickRef.current.timer) {
                clearTimeout(displayClickRef.current.timer);
                displayClickRef.current.timer = null;
              }
              displayClickRef.current.time = 0;
              onOpenEditor?.(note.id);
            }}
          >
            {displayContent ? (
              isHtmlContent ? (
                <div
                  className="note-html"
                  dangerouslySetInnerHTML={{ __html: htmlForDisplay }}
                  onClickCapture={(e) => {
                    const t = e.target;
                    // Links sind in der Uebersicht nur Anzeige: Navigation verhindern,
                    // der Klick laeuft weiter zur Karte und oeffnet den Editor.
                    if (t && t.closest && t.closest('a')) {
                      e.preventDefault();
                      return;
                    }
                    if (t && t.tagName === 'INPUT' && t.getAttribute && t.getAttribute('type') === 'checkbox') {
                      e.stopPropagation();
                      e.preventDefault();
                      // n-ten Checkbox-Index im Container ermitteln
                      const container = e.currentTarget;
                      const all = container.querySelectorAll('input[type="checkbox"]');
                      const idx = Array.prototype.indexOf.call(all, t);
                      if (idx >= 0 && !isReadOnly) handleToggleHtmlCheckbox(idx);
                    }
                  }}
                  onPointerDown={(e) => {
                    const t = e.target;
                    if (t && t.tagName === 'INPUT') e.stopPropagation();
                  }}
                />
              ) : (
                renderNoteMarkdown(displayContent, isReadOnly ? (() => {}) : handleToggleLine)
              )
            ) : null}
            {isLongText && !isExpanded && (
              <button 
                className="expand-text-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsExpanded(true);
                }}
                title="Vollständigen Text anzeigen"
              >
                ...mehr
              </button>
            )}
            {isLongText && isExpanded && (
              <button 
                className="collapse-text-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsExpanded(false);
                }}
                title="Text einklappen"
              >
                ᵕ
              </button>
            )}
          </div>
        )}
      </div>

      {noteTags.length > 0 && (
        <div
          className="note-tags"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {noteTags.slice(0, 6).map((t) => (
            <button
              key={t}
              type="button"
              className="note-tag-chip"
              title={`Nach #${t} filtern`}
              onClick={(e) => {
                e.stopPropagation();
                onTagClick?.(t);
              }}
            >
              #{t}
            </button>
          ))}
        </div>
      )}

      {linkedTasks.length > 0 && (
        <div className="note-linked-tasks">
          {linkedTasks.filter(Boolean).map((task) => (
            <div
              key={task.id}
              className="linked-task-item"
              onClick={(e) => { e.stopPropagation(); onOpenTask?.(task); }}
              style={{ cursor: 'pointer', '--task-color': task.color || '#4CAF50' }}
            >
              <div className="task-preview">
                <div 
                  className="task-color-indicator"
                  style={{ backgroundColor: task.color || '#4CAF50' }}
                />
                <span className="task-name" title={task.title}>
                  {task.title}
                </span>
                {task.date && (
                  <span className="task-date">
                    {new Date(task.date).toLocaleDateString('de-DE', { 
                      day: '2-digit', 
                      month: '2-digit' 
                    })}
                  </span>
                )}
              </div>
              <button
                className="task-unlink-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isReadOnly) return;
                  handleUnlinkTask();
                }}
                title={isReadOnly ? 'Nur lesen' : 'Termin entfernen'}
                disabled={isReadOnly}
              >
                <X size={8} />
              </button>
            </div>
          ))}
        </div>
      )}

      {(note.updated_at || note.created_at) && (
        <div className="note-meta">{formatNoteDate(note.updated_at || note.created_at)}</div>
      )}

      {/* Share-Indikator: zeigt klein in der Ecke, dass die Notiz geteilt ist,
          ohne den inneren Content-Bereich zu verkleinern (absolute Position). */}
      {(() => {
        const sharesArr = Array.isArray(note?.shares) ? note.shares : [];
        const isRecipient = !!note?.is_shared_note || !!note?.is_foreign;
        if (!isRecipient && sharesArr.length === 0) return null;
        if (isRecipient) {
          const ownerName = note?.owner_name || 'Eigentuemer';
          const initial = (ownerName[0] || '?').toUpperCase();
          return (
            <div className="note-share-indicator note-share-indicator--from" title={`Geteilt von ${ownerName}`} onPointerDown={(e) => e.stopPropagation()}>
              <NsiAvatar src={note?.owner_avatar_url} />
            </div>
          );
        }
        const visible = sharesArr.slice(0, 3);
        const overflow = Math.max(0, sharesArr.length - visible.length);
        const tooltip = `Geteilt mit ${sharesArr.map((s) => s?.name || '?').join(', ')}`;
        return (
          <div className="note-share-indicator note-share-indicator--to" title={tooltip} onPointerDown={(e) => e.stopPropagation()}>
            {visible.map((s, i) => {
              return <NsiAvatar key={s?.user_id || i} src={s?.avatar_url} />;
            })}
            {overflow > 0 && (
              <span className="nsi-avatar nsi-avatar--overflow">+{overflow}</span>
            )}
          </div>
        );
      })()}

      {showTaskPicker && createPortal(
        <div
          className="task-picker-overlay"
          onPointerDown={(e) => {
            // Schließe nur, wenn direkt auf den Overlay-Backdrop geklickt/getippt wurde
            if (e.target === e.currentTarget) setShowTaskPicker(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Termin anheften"
        >
          <motion.div
            className="task-picker-modal"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            dragMomentum={false}
            onDragEnd={(_, info) => {
              if (info.offset.y > 120 || info.velocity.y > 600) setShowTaskPicker(false);
            }}
          >
            <div className="task-picker-handle" aria-hidden="true" />
            <div className="task-picker-header">
              <h3>Termin anheften</h3>
              <button
                className="close-btn"
                onClick={() => setShowTaskPicker(false)}
                aria-label="Schließen"
              >
                <X size={18} />
              </button>
            </div>
            <div className="task-picker-list">
              {availableTasks.length > 0 ? (
                availableTasks.map((task) => (
                  <button
                    type="button"
                    key={task.id}
                    className="task-picker-item"
                    onClick={() => handleLinkTask(task.id)}
                  >
                    <div
                      className="task-color-dot"
                      style={{ backgroundColor: task.color || '#007AFF' }}
                    />
                    <div className="task-type-icon">
                      {task.type === 'event' ? (
                        <Calendar size={14} color="#666" />
                      ) : (
                        <CheckSquare size={14} color="#666" />
                      )}
                    </div>
                    <div className="task-info">
                      <div className="task-title">{task.title}</div>
                      <div className="task-meta">
                        <span className="task-type-label">
                          {task.type === 'event' ? 'Termin' : 'Aufgabe'}
                        </span>
                        {task.date && (
                          <>
                            <span className="task-meta-separator">•</span>
                            <span className="task-date">
                              {new Date(task.date).toLocaleDateString('de-DE')}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                ))
              ) : (
                <div className="task-picker-empty">
                  <CalendarDays size={32} />
                  <p>Keine verfügbaren Aufgaben oder Termine</p>
                  <small>Erstelle zuerst Aufgaben oder Termine im Kalender</small>
                </div>
              )}
            </div>
          </motion.div>
        </div>,
        document.body
      )}
    </div>
  );
}

// Memoisierter Export: nur re-rendern, wenn sich relevante Props ändern.
// Pan/Zoom des Boards ändern KEINE dieser Props mehr -> keine Note re-rendert
// während man das Canvas verschiebt/zoomt.
// Waehrend eine Notiz im Editor offen ist, wird ihre Karte im Hintergrund
// NICHT bei jedem Auto-Save neu gerendert (lange Notizen = teures HTML-
// Rendering, das auf dem Handy das Tippen blockiert). Nach dem Schliessen
// zeigt sie wieder den aktuellen Stand.
const StickyNote = memo(StickyNoteImpl, (prev, next) => (
  (prev.note === next.note || (prev.isBeingEdited && next.isBeingEdited)) &&
  prev.isBeingEdited === next.isBeingEdited &&
  prev.isSelected === next.isSelected &&
  prev.tasks === next.tasks &&
  prev.onUpdate === next.onUpdate &&
  prev.onDelete === next.onDelete &&
  prev.onComplete === next.onComplete &&
  prev.onPositionChange === next.onPositionChange &&
  prev.onSelect === next.onSelect &&
  prev.onOpenTask === next.onOpenTask &&
  prev.boardScaleRef === next.boardScaleRef &&
  prev.gridPos?.x === next.gridPos?.x &&
  prev.gridPos?.y === next.gridPos?.y &&
  prev.dragDisabled === next.dragDisabled &&
  prev.onDragLive === next.onDragLive &&
  prev.onOpenEditor === next.onOpenEditor &&
  prev.isDimmed === next.isDimmed &&
  prev.onTagClick === next.onTagClick &&
  prev.noteTags?.length === next.noteTags?.length &&
  (prev.noteTags || []).every((t, i) => t === (next.noteTags || [])[i]) &&
  prev.unreadCount === next.unreadCount &&
  prev.hasUnreadMention === next.hasUnreadMention
));

const BOARD_W = 3200;
const BOARD_H = 2400;
const MIN_SCALE = 0.3;
const MAX_SCALE = 2.0;

// ── Hashtag-Extraktion ──────────────────────────────────────────────
// Erkennt #tag in Titel + Content (HTML wird gestrippt). Liefert eine
// unique, lowercased Liste in der Reihenfolge des ersten Vorkommens.
// Tags: 1-30 Zeichen aus [a-z0-9_-], case-insensitive. Erlaubt deutsche
// Umlaute (\u00e4\u00f6\u00fc\u00df) und Backend-verträglich.
const TAG_RE = /(?:^|\s)#([a-z0-9_\-\u00e4\u00f6\u00fc\u00df]{1,30})/gi;
function extractNoteTags(note) {
  if (!note) return [];
  const title = String(note.title || '');
  const html = String(note.content || '');
  const text = html.replace(/<[^>]+>/g, ' ');
  const haystack = `${title} ${text}`;
  const seen = new Set();
  const out = [];
  let m;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(haystack)) !== null) {
    const tag = String(m[1] || '').toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

export default function NotesPage() {
  const { detailTask, openTask, closeTask } = useOpenTask();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    notes, createNote, updateNote, deleteNote, fetchNotes,
    completeNote, restoreArchivedNote, fetchArchivedNotes,
    archivedNotes, archivedLoading,
    connections, fetchConnections, addConnection, removeConnection,
  } = useNotesStore();
  const notesLoaded = useNotesStore((s) => s.notesLoaded);
  const tasks = useTaskStore((s) => s.tasks);
  const fetchTasks = useTaskStore((s) => s.fetchTasks);
  const [showArchive, setShowArchive] = useState(false);
  // Mobile: zeigt Bottom-Sheet mit Zoom/Layout/Connect/Whiteboard/Archiv
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  // Swipe-to-dismiss State für das Bottom-Sheet.
  // dragY = aktuelles Drag-Offset in px (>=0). Wenn > 120 oder Velocity
  // beim Release > 0.5 px/ms, schließen wir das Sheet.
  const [sheetDragY, setSheetDragY] = useState(0);
  const sheetDragRef = useRef({ startY: 0, lastY: 0, lastT: 0, active: false });
  const handleSheetTouchStart = useCallback((e) => {
    const t = e.touches?.[0];
    if (!t) return;
    // Verhindert, dass der Canvas-Pan-Handler darunter das Touch verarbeitet
    // (sonst wandert die Notes-Bühne mit, während man das Sheet zieht).
    e.stopPropagation();
    sheetDragRef.current = { startY: t.clientY, lastY: t.clientY, lastT: performance.now(), active: true };
  }, []);
  const handleSheetTouchMove = useCallback((e) => {
    if (!sheetDragRef.current.active) return;
    const t = e.touches?.[0];
    if (!t) return;
    e.stopPropagation();
    const dy = Math.max(0, t.clientY - sheetDragRef.current.startY);
    sheetDragRef.current.lastY = t.clientY;
    sheetDragRef.current.lastT = performance.now();
    setSheetDragY(dy);
  }, []);
  const handleSheetTouchEnd = useCallback((e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (!sheetDragRef.current.active) return;
    const dragged = Math.max(0, sheetDragRef.current.lastY - sheetDragRef.current.startY);
    const dt = Math.max(1, performance.now() - sheetDragRef.current.lastT);
    const velocity = dragged / dt; // px/ms
    sheetDragRef.current.active = false;
    if (dragged > 120 || velocity > 0.5) {
      setMobileMoreOpen(false);
      setSheetDragY(0);
    } else {
      setSheetDragY(0);
    }
  }, []);
  // Suche im Board: dimmt nicht-passende Notes, behält aber alle
  // Positionen, damit das Layout nicht springt.
  const [searchQuery, setSearchQuery] = useState('');
  // Aktiv ausgewählte Hashtag-Filter (Set lowercase). AND-Logik: eine
  // Notiz muss ALLE aktiven Tags besitzen, um sichtbar zu bleiben.
  const [activeTags, setActiveTags] = useState(() => new Set());

  const [scale, setScale] = useState(1);
  // Initial-Pan: grobe Schätzung der Canvas-Mitte relativ zum Viewport.
  // Verhindert das kurze Aufblitzen von oben-links beim ersten Rendern,
  // bevor centerView() den exakten Pan berechnet hat.
  const [pan, setPan] = useState(() => {
    if (typeof window === 'undefined') return { x: 0, y: 0 };
    // Sidebar (Desktop) belegt links etwa 280 px; auf Mobile nichts.
    const sidebarOffset = window.innerWidth > 1024 ? 280 : 0;
    const vw = window.innerWidth - sidebarOffset;
    const vh = window.innerHeight - 60; // Header
    return {
      x: vw / 2 - BOARD_W / 2,
      y: vh / 2 - BOARD_H / 2,
    };
  });
  const [selectedNoteIds, setSelectedNoteIds] = useState([]);
  const [selectedConnectionId, setSelectedConnectionId] = useState(null);
  const [showMobileHint, setShowMobileHint] = useState(false);
  // Vollbild-Editor-Modal ("Notizblatt"): id der Notiz oder null.
  const [editorNoteId, setEditorNoteId] = useState(null);
  // In dieser Sitzung neu angelegte Notizen (fuer "leer geschlossen -> entfernen")
  const createdNoteKeysRef = useRef(new Set());

  // Unread-Comments-Map: noteId -> { count, hasMention }. Wird vom
  // /api/note-comments?action=unread Endpoint befüllt und nach jedem
  // Notes-Realtime-Tick oder Editor-Close refresht. Beim Öffnen des
  // Editors wird der Eintrag lokal entfernt (optimistic), Server-Seite
  // markiert das GET im Modal als read.
  const [unreadByNoteId, setUnreadByNoteId] = useState(() => new Map());
  const refreshUnreadComments = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      const res = await fetch('/api/note-comments?action=unread', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const list = Array.isArray(data?.unread) ? data.unread : [];
      const map = new Map();
      for (const row of list) {
        const noteId = String(row?.note_id ?? '');
        if (!noteId) continue;
        map.set(noteId, {
          count: Number(row?.unread_count) || 0,
          hasMention: Boolean(row?.has_mention),
        });
      }
      setUnreadByNoteId(map);
    } catch {
      // Stiller Fail - Badges sind UX-Bonus, kein Pflicht-Feature.
    }
  }, []);

  // Globaler ESC-Handler: schließt Bottom-Sheet bzw. Archiv-Overlay.
  // Greift nicht in Inputs/Textareas/contentEditable ein, damit z. B.
  // das Inline-Title-Edit weiterhin sein eigenes ESC nutzen kann.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const target = e.target;
      const tag = target?.tagName;
      const isEditable = target?.isContentEditable
        || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (isEditable) return;
      if (mobileMoreOpen) { setMobileMoreOpen(false); return; }
      if (showArchive) { setShowArchive(false); return; }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMoreOpen, showArchive]);

  // Editor öffnen + Unread-Eintrag optimistisch entfernen.
  // Das eigentliche Markieren passiert serverseitig beim GET im Modal.
  const openEditorClearUnread = useCallback((id) => {
    setEditorNoteId(id);
    setUnreadByNoteId((prev) => {
      const key = String(id);
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  // Bridge: ?openNote=ID -> Editor öffnen (zB Aufruf aus TaskDetailModal).
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const id = params.get('openNote');
    if (!id) return;
    setEditorNoteId(id);
    // Query-Param entfernen, damit Reload nicht erneut auftriggert.
    params.delete('openNote');
    navigate({ pathname: location.pathname, search: params.toString() ? `?${params.toString()}` : '' }, { replace: true });
  }, [location.search, location.pathname, navigate]);

  // Bridge: NoteEditorModal dispatcht beequ:open-task -> hier öffnen wir
  // den Task über useOpenTask (bidirektionaler Click-Through).
  useEffect(() => {
    const handler = (ev) => {
      const t = ev?.detail?.task;
      if (t) openTask(t);
    };
    window.addEventListener('beequ:open-task', handler);
    return () => window.removeEventListener('beequ:open-task', handler);
  }, [openTask]);

  // Live-Drag-Position der gerade gezogenen Note. Wird per rAF aktualisiert,
  // damit Verbindungslinien smooth mitziehen, ohne pro Frame alle Notes neu zu
  // rendern (StickyNote ist memoisiert).
  const [draggingPos, setDraggingPos] = useState(null); // { id, x, y } | null
  const handleDragLive = useCallback((id, x, y) => {
    if (id == null) setDraggingPos(null);
    else setDraggingPos({ id, x, y });
  }, []);

  // Layout-Modus: 'free' (Standard, frei positionierbar) oder 'grid' (Raster, Drag aus).
  const [layoutMode, setLayoutMode] = useState(() => {
    try {
      const v = localStorage.getItem('beequ:notes:layout');
      return v === 'grid' ? 'grid' : 'free';
    } catch { return 'free'; }
  });
  const isGrid = layoutMode === 'grid';
  const toggleLayoutMode = useCallback(() => {
    setLayoutMode((prev) => {
      const next = prev === 'grid' ? 'free' : 'grid';
      try { localStorage.setItem('beequ:notes:layout', next); } catch {}
      return next;
    });
  }, []);

  // Mindmap-Verbindungs-Workflow:
  //   connectMode true → nächster Klick wird zur Quelle, der danach zum Ziel.
  //   connectSourceId  → bereits ausgewählte Quelle (wartet auf zweiten Klick).
  const [connectMode, setConnectMode] = useState(false);
  const [connectSourceId, setConnectSourceId] = useState(null);

  const viewportRef = useRef(null);
  const boardRef = useRef(null);

  // interaction state refs (no re-render needed)
  const interactionRef = useRef({
    isPanning: false,
    isPinching: false,
    lastPointer: { x: 0, y: 0 },
    pinchDist: 0,
    pinchMid: { x: 0, y: 0 },
    pinchScale: 1,
    pinchPan: { x: 0, y: 0 },
  });

  // Hat der Nutzer manuell ge-pannt/-zoomt? Solange nein, zentrieren wir
  // bei Mount und bei Viewport-Resize automatisch.
  const userInteractedRef = useRef(false);
  // 'none' | 'empty' | 'with-notes' — beschreibt, für welchen Zustand
  // wir zuletzt zentriert haben.
  const initialCenteredRef = useRef('none');

  // exposed so StickyNote can read current scale without re-render
  const scaleRef = useRef(scale);
  const panRef = useRef(pan);
  useEffect(() => { scaleRef.current = scale; }, [scale]);
  useEffect(() => { panRef.current = pan; }, [pan]);

  // rAF-throttle für pan/pinch — verhindert Layout-Thrash bei 60fps Pointer-Events
  const rafPanRef = useRef(0);
  const pendingTransformRef = useRef(null);
  const wheelSyncRef = useRef(0);
  const scheduleTransform = useCallback(() => {
    if (rafPanRef.current) return;
    rafPanRef.current = requestAnimationFrame(() => {
      rafPanRef.current = 0;
      const t = pendingTransformRef.current;
      if (!t || !boardRef.current) return;
      boardRef.current.style.transform = `translate(${t.p.x}px,${t.p.y}px) scale(${t.s})`;
    });
  }, []);
  // Sync React-State mit aktuellem ref-Stand (nur am Interaktions-Ende aufrufen).
  const commitInteractionState = useCallback(() => {
    setScale(scaleRef.current);
    setPan(panRef.current);
  }, []);

  useEffect(() => {
    fetchNotes();
    fetchTasks();
    fetchConnections?.();
    refreshUnreadComments();
    if ('ontouchstart' in window && !localStorage.getItem('notes-mobile-hint-shown')) {
      setShowMobileHint(true);
      localStorage.setItem('notes-mobile-hint-shown', 'true');
      setTimeout(() => setShowMobileHint(false), 4000);
    }
  }, [fetchNotes, fetchTasks, fetchConnections, refreshUnreadComments]);

  // Auto-Refresh: wenn der Tab/Fenster wieder Fokus bekommt oder sichtbar
  // wird, Notes & Tasks neu laden. Löst "andere User schreibt Note, ich
  // sehe es nicht" ohne dedizierten Realtime-Channel.
  //
  // Zusätzlich hören wir auf 'beequ:notes-changed' (vom useRealtime-Hook
  // via Supabase Broadcast + postgres_changes) — damit kommen Updates in
  // <1 Sekunde rein und das Polling-Intervall ist nur noch Safety-Net.
  // Wenn Realtime aktiv ist, können wir den Poll auf 60s entspannen.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      try { fetchNotes?.({ force: true }); } catch {}
      try { fetchConnections?.(); } catch {}
      try { refreshUnreadComments(); } catch {}
    };
    const onNotesChanged = () => {
      // Auch wenn Tab gerade nicht sichtbar ist: Store aktualisieren, damit
      // beim Re-Open sofort der frische Stand da ist.
      try { fetchNotes?.({ force: true }); } catch {}
      try { fetchConnections?.(); } catch {}
      try { refreshUnreadComments(); } catch {}
    };
    const onReconnect = () => refresh();

    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('beequ:notes-changed', onNotesChanged);
    window.addEventListener('beequ:realtime-reconnected', onReconnect);

    // Sanftes Background-Polling während Tab sichtbar. Bei aktivem
    // Realtime nur alle 60s (Safety-Net), sonst alle 30s.
    const pollMs = (typeof window !== 'undefined' && window.__beequRealtimeActive) ? 60000 : 30000;
    const pollId = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, pollMs);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('beequ:notes-changed', onNotesChanged);
      window.removeEventListener('beequ:realtime-reconnected', onReconnect);
      window.clearInterval(pollId);
    };
  }, [fetchNotes, fetchConnections, refreshUnreadComments]);

  // ── helpers ──────────────────────────────────────────────────────────────
  const clampPan = useCallback((x, y, s) => {
    if (!viewportRef.current) return { x, y };
    const vw = viewportRef.current.clientWidth;
    const vh = viewportRef.current.clientHeight;
    const maxX = 0;
    const minX = vw - BOARD_W * s;
    const maxY = 0;
    const minY = vh - BOARD_H * s;
    return {
      x: Math.min(maxX, Math.max(minX, x)),
      y: Math.min(maxY, Math.max(minY, y)),
    };
  }, []);

  const applyTransform = useCallback((s, p) => {
    if (boardRef.current) {
      boardRef.current.style.transform = `translate(${p.x}px,${p.y}px) scale(${s})`;
    }
  }, []);

  // ── zoom buttons ──────────────────────────────────────────────────────────
  const handleZoomIn = useCallback(() => {
    userInteractedRef.current = true;
    setScale(prev => {
      const next = Math.min(MAX_SCALE, parseFloat((prev + 0.2).toFixed(2)));
      const vp = viewportRef.current;
      if (!vp) return next;
      const cx = vp.clientWidth / 2;
      const cy = vp.clientHeight / 2;
      const p = panRef.current;
      const canvasX = (cx - p.x) / prev;
      const canvasY = (cy - p.y) / prev;
      const np = clampPan(cx - canvasX * next, cy - canvasY * next, next);
      setPan(np);
      applyTransform(next, np);
      return next;
    });
  }, [clampPan, applyTransform]);

  const handleZoomOut = useCallback(() => {
    userInteractedRef.current = true;
    setScale(prev => {
      const next = Math.max(MIN_SCALE, parseFloat((prev - 0.2).toFixed(2)));
      const vp = viewportRef.current;
      if (!vp) return next;
      const cx = vp.clientWidth / 2;
      const cy = vp.clientHeight / 2;
      const p = panRef.current;
      const canvasX = (cx - p.x) / prev;
      const canvasY = (cy - p.y) / prev;
      const np = clampPan(cx - canvasX * next, cy - canvasY * next, next);
      setPan(np);
      applyTransform(next, np);
      return next;
    });
  }, [clampPan, applyTransform]);

  // ── create note in visible center ─────────────────────────────────────────
  const handleCreateNote = useCallback(async () => {
    const randomColor = NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)];
    const vp = viewportRef.current;
    let x = 100 + Math.random() * 300;
    let y = 100 + Math.random() * 300;
    if (vp) {
      const s = scaleRef.current;
      const p = panRef.current;
      const vw = vp.clientWidth;
      const vh = vp.clientHeight;
      const visX = -p.x / s;
      const visY = -p.y / s;
      const visW = vw / s;
      const visH = vh / s;
      const noteW = 190, noteH = 190, margin = 24;
      x = visX + margin + Math.random() * Math.max(0, visW - noteW - margin * 2);
      y = visY + margin + Math.random() * Math.max(0, visH - noteH - margin * 2);
    }
    try {
      const created = await createNote({
        title: '',
        content: '',
        color: randomColor.name,
        x: Math.round(x),
        y: Math.round(y),
      });
      // Direkt im Vollbild-Editor öffnen (Erstellungs-Flow wie iOS Notes).
      if (created && created.id != null) {
        createdNoteKeysRef.current.add(String(created.id));
        setEditorNoteId(created.id);
      }
    } catch (err) {
      console.error('[NotesPage] createNote failed:', err);
      try {
        useTaskStore.getState().addToast(
          err?.message || 'Notiz konnte nicht erstellt werden',
          'error',
        );
      } catch {}
    }
  }, [createNote]);

  const handleUpdateNote = useCallback(async (noteId, updates) => {
    try {
      await updateNote(noteId, updates);
    } catch (error) {
      console.error('Note update failed:', error);
      // Kein blockierendes alert() bei jedem Auto-Save – ruhiger Toast,
      // hoechstens alle 8 s. Der lokale Stand bleibt erhalten.
      const nowTs = Date.now();
      if (nowTs - (notesUpdateToastState.at || 0) > 8000) {
        notesUpdateToastState.at = nowTs;
        try { useTaskStore.getState().addToast('Änderung konnte nicht gespeichert werden – bitte Verbindung prüfen.', 'error'); } catch {}
      }
      throw error;
    }
  }, [updateNote]);

  const handleDeleteNote = useCallback(async (noteId) => {
    if (window.confirm('Notiz wirklich löschen?')) {
      try {
        await deleteNote(noteId);
        setSelectedNoteIds(prev => prev.filter(id => id !== noteId));
      } catch (error) {
        console.error('Note deletion failed:', error);
        try { useTaskStore.getState().addToast('Notiz konnte nicht gelöscht werden. Sie ist wieder da.', 'error'); } catch {}
      }
    }
  }, [deleteNote]);

  const handleCompleteNote = useCallback(async (noteId) => {
    try {
      await completeNote(noteId);
      setSelectedNoteIds(prev => prev.filter(id => id !== noteId));
    } catch (error) {
      console.error('Note complete failed:', error);
      try { useTaskStore.getState().addToast('Notiz konnte nicht archiviert werden.', 'error'); } catch {}
    }
  }, [completeNote]);

  const handleRestoreArchived = useCallback(async (noteId) => {
    try { await restoreArchivedNote(noteId); }
    catch (error) {
      console.error('Restore failed:', error);
      try { useTaskStore.getState().addToast('Notiz konnte nicht wiederhergestellt werden.', 'error'); } catch {}
    }
  }, [restoreArchivedNote]);

  // Beim Öffnen des Archivs frisch laden
  useEffect(() => {
    if (showArchive) fetchArchivedNotes();
  }, [showArchive, fetchArchivedNotes]);

  const handlePositionChange = useCallback(async (noteId, x, y) => {
    try {
      await updateNote(noteId, { x, y });
    } catch (error) {
      console.error('Position update failed:', error);
    }
  }, [updateNote]);

  // Tidy / Auto-Arrange: ordnet alle nicht-archivierten Notizen in einem
  // sauberen Raster an (ausgehend von 60/60 oben-links). Persistiert die
  // neuen x/y-Werte einzeln — langsam aber sicher, bei Fehlern werden
  // die übrigen Notizen trotzdem positioniert. Bestätigung per confirm,
  // damit das Layout nicht versehentlich zerstört wird.
  const handleAutoArrange = useCallback(async () => {
    const active = (notes || []).filter((n) => !(n.completed || n.status === 'archived'));
    if (active.length === 0) return;
    const ok = window.confirm(
      `${active.length} Notizen im Raster anordnen? Die aktuellen Positionen werden überschrieben.`
    );
    if (!ok) return;
    const COL_W = 260;
    const ROW_H = 240;
    const PAD_X = 60;
    const PAD_Y = 60;
    const COLS = Math.max(1, Math.floor(((boardRef.current?.clientWidth || 1600) - PAD_X * 2) / COL_W));
    const sorted = [...active].sort((a, b) => {
      const at = new Date(a.created_at || a.updated_at || 0).getTime();
      const bt = new Date(b.created_at || b.updated_at || 0).getTime();
      return at - bt;
    });
    for (let i = 0; i < sorted.length; i += 1) {
      const row = Math.floor(i / COLS);
      const col = i % COLS;
      const x = PAD_X + col * COL_W;
      const y = PAD_Y + row * ROW_H;
      // Sequenziell, damit der Server nicht von parallelen PATCHes
      // überrannt wird. Fehler einzeln loggen, Schleife läuft weiter.
      try {
        await updateNote(sorted[i].id, { x, y });
      } catch (err) {
        console.warn('[NotesPage] auto-arrange update failed for', sorted[i].id, err?.message || err);
      }
    }
  }, [notes, updateNote]);

  const handleSelectNote = useCallback((noteId) => {
    setSelectedNoteIds([noteId]);

    // Im Connect-Mode wird der erste Klick zur Quelle, der zweite
    // (auf eine andere Note) zum Ziel und legt eine Verbindung an.
    if (!connectMode) return;
    if (connectSourceId == null) {
      setConnectSourceId(noteId);
      return;
    }
    if (String(connectSourceId) === String(noteId)) {
      setConnectSourceId(null);
      return;
    }
    addConnection?.(connectSourceId, noteId).catch((err) => {
      console.error('[NotesPage] addConnection failed:', err?.message || err);
    });
    setConnectSourceId(null);
  }, [connectMode, connectSourceId, addConnection]);

  // Klick/Tipp auf freie Board-Flaeche waehlt Notizen ab (Aktionsleiste
  // verschwindet). Laeuft ueber document, weil das Board-Pan den Pointer
  // kapert und der onClick des Boards dann nie die freie Flaeche sieht.
  useEffect(() => {
    if (selectedNoteIds.length === 0) return undefined;
    const onDown = (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      if (!t.closest('.notes-viewport')) return;
      if (t.closest('.sticky-note, .connection-hitbox, .connection-delete-btn, .board-controls, .notes-board-header, button, input, textarea, select, a')) return;
      setSelectedNoteIds([]);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const tag = (e.target && e.target.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag) || e.target?.isContentEditable) return;
      setSelectedNoteIds([]);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [selectedNoteIds.length]);

  const handleToggleConnectMode = useCallback(() => {
    setConnectMode((prev) => {
      if (prev) setConnectSourceId(null);
      return !prev;
    });
  }, []);

  const handleRemoveConnection = useCallback((conn) => {
    if (!conn) return;
    setSelectedConnectionId(null);
    removeConnection?.(conn).catch((err) => {
      console.error('[NotesPage] removeConnection failed:', err?.message || err);
    });
  }, [removeConnection]);

  // Index Note-ID -> Note für schnelle Position-Lookups beim Linien-Render.
  const notesById = useMemo(() => {
    const map = new Map();
    notes.forEach((n) => {
      if (n && n.id != null) map.set(String(n.id), n);
    });
    return map;
  }, [notes]);

  // Grid-Positionen berechnen (nur wenn layoutMode === 'grid').
  // Notizen werden stabil nach id sortiert und in einem Raster ausgerichtet.
  // Position-Updates werden NICHT in die DB geschrieben — wenn der User
  // zurück auf 'free' wechselt, stehen die Notes wieder an ihren x/y-Werten.
  const NOTE_CELL = 220;
  const GRID_PAD = 60;
  const gridPositions = useMemo(() => {
    if (!isGrid) return null;
    const vp = viewportRef.current;
    const cols = Math.max(2, Math.floor(((vp?.clientWidth || 1200) - GRID_PAD * 2) / NOTE_CELL)) || 4;
    const sorted = [...notes].filter((n) => n && n.id != null).sort((a, b) => Number(a.id) - Number(b.id));
    const map = new Map();
    sorted.forEach((n, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      map.set(String(n.id), { x: GRID_PAD + col * NOTE_CELL, y: GRID_PAD + row * NOTE_CELL });
    });
    return map;
  }, [isGrid, notes]);

  // Suchindex: Set der IDs, die zum aktuellen searchQuery passen.
  // null = keine aktive Suche -> alle Notes voll sichtbar. Beim Suchen
  // dimmen wir Non-Matches nur via CSS, statt sie zu entfernen, damit
  // das Board-Layout (Verbindungen, Positionen) konsistent bleibt.
  // Tags aus Content + Titel pro Notiz extrahieren.
  const tagsByNoteId = useMemo(() => {
    const map = new Map();
    for (const n of (notes || [])) {
      if (!n || n.id == null) continue;
      map.set(n.id, extractNoteTags(n));
    }
    return map;
  }, [notes]);

  // Alle bekannten Tags nach Häufigkeit sortiert (max 30 zur Anzeige).
  const allTagsRanked = useMemo(() => {
    const counts = new Map();
    for (const tags of tagsByNoteId.values()) {
      for (const t of tags) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
      .slice(0, 30)
      .map(([tag, count]) => ({ tag, count }));
  }, [tagsByNoteId]);

  const toggleTag = useCallback((tag) => {
    setActiveTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }, []);
  const clearTagFilters = useCallback(() => setActiveTags(new Set()), []);

  const matchedNoteIds = useMemo(() => {
    const raw = searchQuery.trim();
    const q = raw.toLowerCase();
    // "#tag" als Suchsyntax: filtert ausschließlich auf Tags (substring).
    const hashOnly = raw.startsWith('#');
    const hashQuery = hashOnly ? raw.replace(/^#+/, '').toLowerCase() : '';
    const tagActive = activeTags.size > 0;
    if (!q && !tagActive) return null;
    const stripHtml = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const out = new Set();
    for (const n of (notes || [])) {
      if (!n || n.id == null) continue;
      const tags = tagsByNoteId.get(n.id) || [];
      // Aktive Tag-Filter: ALLE müssen vorhanden sein (AND).
      if (tagActive) {
        let allHit = true;
        for (const at of activeTags) { if (!tags.includes(at)) { allHit = false; break; } }
        if (!allHit) continue;
      }
      if (hashOnly) {
        if (!hashQuery) { out.add(n.id); continue; }
        if (tags.some((t) => t.includes(hashQuery))) out.add(n.id);
        continue;
      }
      if (!q) { out.add(n.id); continue; }
      const hay = `${n.title || ''} ${stripHtml(n.content)} ${n.color || ''} ${tags.map((t) => '#' + t).join(' ')}`.toLowerCase();
      if (hay.includes(q)) out.add(n.id);
    }
    return out;
  }, [notes, searchQuery, activeTags, tagsByNoteId]);

  // Connections für Render aufbereiten (nur Linien, deren beide Notes
  // aktuell sichtbar sind — geteilte Verbindungen mit fehlender Note überspringen).
  const renderableConnections = useMemo(() => {
    const NOTE_HALF = 95; // Note ist ~190px breit -> Mittelpunkt-Offset
    const posOf = (n) => {
      // Live-Position während Drag hat Vorrang → Linie folgt smooth.
      if (draggingPos && String(draggingPos.id) === String(n.id)) {
        return { x: draggingPos.x, y: draggingPos.y };
      }
      if (gridPositions) {
        const g = gridPositions.get(String(n.id));
        if (g) return { x: g.x, y: g.y };
      }
      return { x: n.x || 100, y: n.y || 100 };
    };
    return (connections || [])
      .map((c) => {
        const a = notesById.get(String(c.note_id_1));
        const b = notesById.get(String(c.note_id_2));
        if (!a || !b) return null;
        const pa = posOf(a);
        const pb = posOf(b);
        const x1 = pa.x + NOTE_HALF;
        const y1 = pa.y + NOTE_HALF;
        const x2 = pb.x + NOTE_HALF;
        const y2 = pb.y + NOTE_HALF;
        // Quadratische Bezier-Kurve für eleganten Schwung. Kontrollpunkt
        // senkrecht zur Verbindungsachse, Offset proportional zur Distanz.
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.hypot(dx, dy) || 1;
        const curve = Math.min(60, dist * 0.18);
        const cx = (x1 + x2) / 2 + (-dy / dist) * curve;
        const cy = (y1 + y2) / 2 + (dx / dist) * curve;
        return {
          id: c.id,
          note_id_1: c.note_id_1,
          note_id_2: c.note_id_2,
          x1, y1, x2, y2, cx, cy,
          d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        };
      })
      .filter(Boolean);
  }, [connections, notesById, gridPositions, draggingPos]);

  const selectedConnection = useMemo(() => (
    selectedConnectionId == null
      ? null
      : renderableConnections.find((c) => String(c.id) === String(selectedConnectionId)) || null
  ), [renderableConnections, selectedConnectionId]);

  // Ausgewählte Verbindung abwählen, sobald irgendwo anders hingeklickt/getippt
  // wird (Notiz, Board, Toolbar …). Escape wählt ab, Entf/Rücktaste löscht.
  useEffect(() => {
    if (selectedConnectionId == null) return undefined;
    const onDown = (e) => {
      const t = e.target;
      if (t && t.closest && t.closest('.connection-hitbox, .connection-delete-btn')) return;
      setSelectedConnectionId(null);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setSelectedConnectionId(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const tag = (e.target && e.target.tagName) || '';
        if (/INPUT|TEXTAREA|SELECT/.test(tag) || e.target?.isContentEditable) return;
        if (selectedConnection) {
          e.preventDefault();
          handleRemoveConnection(selectedConnection);
        }
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [selectedConnectionId, selectedConnection, handleRemoveConnection]);

  // ── "fit all" button ──────────────────────────────────────────────────────
  const handleFitAll = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || notes.length === 0) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const pad = 48;
    const minX = Math.min(...notes.map(n => n.x ?? 0));
    const minY = Math.min(...notes.map(n => n.y ?? 0));
    const maxX = Math.max(...notes.map(n => (n.x ?? 0) + 190));
    const maxY = Math.max(...notes.map(n => (n.y ?? 0) + 190));
    const cw = maxX - minX + pad * 2;
    const ch = maxY - minY + pad * 2;
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(vw / cw, vh / ch)));
    const np = clampPan((vw - cw * s) / 2 - (minX - pad) * s, (vh - ch * s) / 2 - (minY - pad) * s, s);
    setScale(s);
    setPan(np);
    applyTransform(s, np);
    userInteractedRef.current = false; // expliziter Klick = wieder „auto-center"
  }, [notes, clampPan, applyTransform]);

  // ── Auto-zentrieren: Notizen sollen auf jedem Bildschirm sichtbar sein ────
  const centerView = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    if (vw === 0 || vh === 0) return;

    // Im Grid-Modus zentrieren wir auf die Grid-Positionen, nicht auf note.x/y.
    const posOf = (n) => {
      if (gridPositions) {
        const g = gridPositions.get(String(n.id));
        if (g) return { x: g.x, y: g.y };
      }
      return { x: n.x ?? 0, y: n.y ?? 0 };
    };

    if (notes.length > 0) {
      const pad = 64;
      const positions = notes.map(posOf);
      const minX = Math.min(...positions.map(p => p.x));
      const minY = Math.min(...positions.map(p => p.y));
      const maxX = Math.max(...positions.map(p => p.x + 190));
      const maxY = Math.max(...positions.map(p => p.y + 190));
      const cw = maxX - minX + pad * 2;
      const ch = maxY - minY + pad * 2;
      // Auf Mobile/Tablet: nicht über 1.0 hochskalieren (sonst zu groß), auf Desktop genauso.
      const s = Math.min(1, Math.max(MIN_SCALE, Math.min(vw / cw, vh / ch)));
      const px = (vw - cw * s) / 2 - (minX - pad) * s;
      const py = (vh - ch * s) / 2 - (minY - pad) * s;
      const np = clampPan(px, py, s);
      setScale(s);
      setPan(np);
      applyTransform(s, np);
    } else {
      // Leere Pinnwand: Mitte des Canvas in die Viewport-Mitte legen
      const s = 1;
      const np = clampPan(vw / 2 - (BOARD_W / 2) * s, vh / 2 - (BOARD_H / 2) * s, s);
      setScale(s);
      setPan(np);
      applyTransform(s, np);
    }
  }, [notes, clampPan, applyTransform, gridPositions]);

  // Auto-Zentrierung:
  //  • beim allerersten Mount, sobald Viewport gemessen ist (useLayoutEffect
  //    läuft synchron vor dem Paint → kein Aufblitzen von oben-links)
  //  • erneut, wenn aus 0 Notizen → ≥1 wird (also nach fetchNotes)
  //  • nicht mehr nach manueller Interaktion (Pan/Zoom/Pinch)
  useLayoutEffect(() => {
    if (userInteractedRef.current) return;
    const vp = viewportRef.current;
    if (!vp || vp.clientWidth === 0 || vp.clientHeight === 0) return;

    const newState = notes.length > 0 ? 'with-notes' : 'empty';
    if (initialCenteredRef.current === newState) return;

    centerView();
    initialCenteredRef.current = newState;
  }, [notes.length, centerView]);

  // Re-center beim Wechsel des Layout-Modus (Grid <-> Frei)
  useEffect(() => {
    if (!viewportRef.current) return;
    // Erlaubt expliziten Re-Center auch nach Interaktion (User hat Toggle geklickt)
    userInteractedRef.current = false;
    initialCenteredRef.current = 'none';
    // setTimeout, damit der Render mit neuen Positionen abgeschlossen ist
    const t = setTimeout(() => centerView(), 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutMode]);

  // Resize/Orientation + ResizeObserver auf dem Viewport (fängt auch Layout-
  // Wechsel ein, die kein window.resize feuern — z. B. Sidebar-Collapse).
  // Solange der User noch nicht selbst gepant/gezoomt hat, wird neu zentriert.
  useEffect(() => {
    const onResize = () => {
      if (userInteractedRef.current) return;
      centerView();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);

    let ro = null;
    const vp = viewportRef.current;
    if (vp && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(vp);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      if (ro) ro.disconnect();
    };
  }, [centerView]);

  // ── viewport touch/pointer handlers ──────────────────────────────────────
  const onViewportPointerDown = useCallback((e) => {
    // only pan on direct board clicks (not on notes or buttons)
    const target = e.target;
    if (
      target.closest('.sticky-note') ||
      target.closest('.board-controls') ||
      target.closest('.notes-board-header') ||
      target.closest('.empty-board-content') ||
      target.closest('button, a, input, textarea, select, label, [role="button"]')
    ) return;
    if (e.touches) return; // handled by touch events
    interactionRef.current.isPanning = true;
    interactionRef.current.lastPointer = { x: e.clientX, y: e.clientY };
    userInteractedRef.current = true;
    viewportRef.current?.setPointerCapture?.(e.pointerId);
  }, []);

  const onViewportPointerMove = useCallback((e) => {
    if (!interactionRef.current.isPanning) return;
    const dx = e.clientX - interactionRef.current.lastPointer.x;
    const dy = e.clientY - interactionRef.current.lastPointer.y;
    interactionRef.current.lastPointer = { x: e.clientX, y: e.clientY };
    const np = clampPan(panRef.current.x + dx, panRef.current.y + dy, scaleRef.current);
    panRef.current = np;
    pendingTransformRef.current = { s: scaleRef.current, p: np };
    scheduleTransform();
  }, [clampPan, scheduleTransform]);

  const onViewportPointerUp = useCallback(() => {
    if (!interactionRef.current.isPanning) return;
    interactionRef.current.isPanning = false;
    if (rafPanRef.current) {
      cancelAnimationFrame(rafPanRef.current);
      rafPanRef.current = 0;
      if (pendingTransformRef.current && boardRef.current) {
        const t = pendingTransformRef.current;
        boardRef.current.style.transform = `translate(${t.p.x}px,${t.p.y}px) scale(${t.s})`;
      }
    }
    commitInteractionState();
  }, [commitInteractionState]);

  // ── touch events (pan + pinch) ────────────────────────────────────────────
  const onTouchStart = useCallback((e) => {
    const ir = interactionRef.current;
    if (e.touches.length === 2) {
      ir.isPinching = true;
      ir.isPanning = false;
      const t1 = e.touches[0], t2 = e.touches[1];
      ir.pinchDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      ir.pinchMid = { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 };
      ir.pinchScale = scaleRef.current;
      ir.pinchPan = { ...panRef.current };
      userInteractedRef.current = true;
      e.preventDefault();
    } else if (e.touches.length === 1) {
      const target = e.touches[0].target;
      if (
        target.closest('.sticky-note') ||
        target.closest('.board-controls') ||
        target.closest('.notes-board-header') ||
        target.closest('.empty-board-content') ||
        target.closest('button, a, input, textarea, select, label, [role="button"]')
      ) return;
      ir.isPanning = true;
      ir.lastPointer = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      userInteractedRef.current = true;
    }
  }, []);

  const onTouchMove = useCallback((e) => {
    const ir = interactionRef.current;
    if (ir.isPinching && e.touches.length === 2) {
      e.preventDefault();
      const t1 = e.touches[0], t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const mid = { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 };
      const ratio = dist / ir.pinchDist;
      const ns = Math.min(MAX_SCALE, Math.max(MIN_SCALE, ir.pinchScale * ratio));
      // focal-point pan: keep pinch midpoint fixed in canvas space
      const canvasX = (ir.pinchMid.x - ir.pinchPan.x) / ir.pinchScale;
      const canvasY = (ir.pinchMid.y - ir.pinchPan.y) / ir.pinchScale;
      const panDx = mid.x - ir.pinchMid.x;
      const panDy = mid.y - ir.pinchMid.y;
      const np = clampPan(mid.x - canvasX * ns + panDx, mid.y - canvasY * ns + panDy, ns);
      scaleRef.current = ns;
      panRef.current = np;
      pendingTransformRef.current = { s: ns, p: np };
      scheduleTransform();
    } else if (ir.isPanning && e.touches.length === 1) {
      e.preventDefault();
      const dx = e.touches[0].clientX - ir.lastPointer.x;
      const dy = e.touches[0].clientY - ir.lastPointer.y;
      ir.lastPointer = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      const np = clampPan(panRef.current.x + dx, panRef.current.y + dy, scaleRef.current);
      panRef.current = np;
      pendingTransformRef.current = { s: scaleRef.current, p: np };
      scheduleTransform();
    }
  }, [clampPan, scheduleTransform]);

  const onTouchEnd = useCallback((e) => {
    const ir = interactionRef.current;
    const wasInteracting = ir.isPinching || ir.isPanning;
    if (e.touches.length < 2) ir.isPinching = false;
    if (e.touches.length === 0) ir.isPanning = false;
    if (wasInteracting && e.touches.length === 0) {
      if (rafPanRef.current) {
        cancelAnimationFrame(rafPanRef.current);
        rafPanRef.current = 0;
        if (pendingTransformRef.current && boardRef.current) {
          const t = pendingTransformRef.current;
          boardRef.current.style.transform = `translate(${t.p.x}px,${t.p.y}px) scale(${t.s})`;
        }
      }
      commitInteractionState();
    }
  }, [commitInteractionState]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.addEventListener('touchstart', onTouchStart, { passive: false });
    vp.addEventListener('touchmove', onTouchMove, { passive: false });
    vp.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      vp.removeEventListener('touchstart', onTouchStart);
      vp.removeEventListener('touchmove', onTouchMove);
      vp.removeEventListener('touchend', onTouchEnd);
    };
  }, [onTouchStart, onTouchMove, onTouchEnd]);

  // ── Desktop-Mausrad: nur Pan, kein Zoom ────────────────────────────────────
  //   plain wheel      → vertikal pannen
  //   shift + wheel    → horizontal pannen
  //   Zoom passiert ausschließlich über die +/- Buttons in der Toolbar.
  const onWheel = useCallback((e) => {
    const target = e.target;
    if (
      target.closest?.('.sticky-note') ||
      target.closest?.('.board-controls') ||
      target.closest?.('.notes-board-header')
    ) return;

    e.preventDefault();
    userInteractedRef.current = true;

    const dx = e.shiftKey ? -e.deltaY : -e.deltaX;
    const dy = e.shiftKey ? 0 : -e.deltaY;
    if (dx === 0 && dy === 0) return;
    const np = clampPan(panRef.current.x + dx, panRef.current.y + dy, scaleRef.current);
    panRef.current = np;
    pendingTransformRef.current = { s: scaleRef.current, p: np };
    scheduleTransform();
    // Defer state sync to idle — Wheel-Events können sehr dicht kommen
    if (wheelSyncRef.current) clearTimeout(wheelSyncRef.current);
    wheelSyncRef.current = setTimeout(() => {
      wheelSyncRef.current = 0;
      commitInteractionState();
    }, 120);
  }, [clampPan, scheduleTransform, commitInteractionState]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  if (detailTask) {
    return <TaskDetailModal task={detailTask} onClose={closeTask} />;
  }

  return (
    <div className={`notes-board-container ${connectMode ? 'connect-mode' : ''}`}>
      <div className="notes-board-header">
        <div className="board-title">
          <h1>
            <LayoutGrid className="board-title-icon" size={18} aria-hidden="true" />
            <span>Notizen Board</span>
          </h1>
          <span className="notes-count">{notes.length} Notizen</span>
        </div>

        <div className="board-controls">
          <NoteShareRequestsBanner />
          <div className={`notes-search ${searchQuery ? 'has-value' : ''}`}>
            <Search size={14} className="notes-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="notes-search-input"
              placeholder="Notizen durchsuchen..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setSearchQuery(''); }}
              aria-label="Notizen durchsuchen"
            />
            {searchQuery && (
              <>
                <span className="notes-search-count" aria-live="polite">
                  {(matchedNoteIds?.size ?? 0)}/{notes.length}
                </span>
                <button
                  type="button"
                  className="notes-search-clear"
                  onClick={() => setSearchQuery('')}
                  title="Suche zurücksetzen"
                  aria-label="Suche zurücksetzen"
                >
                  <X size={12} />
                </button>
              </>
            )}
          </div>
          <div className="board-controls-secondary">
            <button className="board-control-btn" onClick={handleZoomOut} disabled={scale <= MIN_SCALE} title="Verkleinern" aria-label="Board verkleinern">
              <ZoomOut size={16} />
            </button>
            <span className="zoom-indicator" aria-live="polite" aria-label={`Zoom ${Math.round(scale * 100)} Prozent`}>{Math.round(scale * 100)}%</span>
            <button className="board-control-btn" onClick={handleZoomIn} disabled={scale >= MAX_SCALE} title="Vergrößern" aria-label="Board vergrößern">
              <ZoomIn size={16} />
            </button>
            {notes.length > 0 && (
              <button className="board-control-btn" onClick={handleFitAll} title="Alle Notizen anzeigen" aria-label="Alle Notizen ins Bild zoomen">
                <ZoomOut size={14} /><ZoomIn size={14} />
              </button>
            )}
            <button
              className={`board-control-btn ${isGrid ? 'active' : ''}`}
              onClick={toggleLayoutMode}
              title={isGrid ? 'Freies Layout (Drag & Drop)' : 'Raster-Layout aktivieren'}
              aria-label={isGrid ? 'Auf freies Layout wechseln' : 'Auf Raster-Layout wechseln'}
              aria-pressed={isGrid}
            >
              <LayoutGrid size={16} />
            </button>
            {!isGrid && notes.length > 1 && (
              <button
                className="board-control-btn"
                onClick={handleAutoArrange}
                title="Notizen automatisch im Raster anordnen"
                aria-label="Notizen automatisch anordnen"
              >
                <Wand2 size={16} />
              </button>
            )}
            <button
              className={`board-control-btn ${connectMode ? 'active' : ''}`}
              onClick={handleToggleConnectMode}
              title={connectMode
                ? (connectSourceId ? 'Zweite Notiz wählen ... (Klick zum Abbrechen)' : 'Verbindungs-Modus beenden')
                : 'Notizen verbinden (Mindmap)'}
              aria-label={connectMode ? 'Verbindungs-Modus beenden' : 'Notizen verbinden'}
              aria-pressed={connectMode}
            >
              <Link2 size={16} />
            </button>
            <button
              className="board-control-btn"
              onClick={() => navigate('/app/whiteboard')}
              title="Whiteboard öffnen"
              aria-label="Whiteboard öffnen"
            >
              <Palette size={16} />
            </button>
            <button
              className="board-control-btn"
              onClick={() => setShowArchive(true)}
              title="Archiv (erledigte Notizen)"
              aria-label="Archiv mit erledigten Notizen öffnen"
            >
              <Archive size={16} />
            </button>
          </div>
          {/* Mobile-only: Mehr-Menü öffnet Bottom-Sheet mit den Secondary-Aktionen */}
          <button
            type="button"
            className="board-control-btn board-more-btn"
            onClick={() => setMobileMoreOpen(true)}
            title="Weitere Aktionen"
            aria-label="Weitere Aktionen"
          >
            <MoreHorizontal size={18} />
          </button>
          <button className="board-control-btn primary large" onClick={handleCreateNote} title="Neue Notiz erstellen" aria-label="Neue Notiz erstellen">
            <Plus size={18} />
            <span className="btn-label">Neue Notiz</span>
          </button>
        </div>
      </div>

      {/* Mobile Bottom-Sheet: Sekundäre Board-Aktionen.
          Per Portal auf document.body — innerhalb der Seite sperrt ein
          Vorfahren-Stacking-Context (transform/filter) den z-index sonst
          UNTER die Bottom-Nav (sichtbar auf iOS). */}
      {mobileMoreOpen && createPortal(
        <div
          className="board-mobile-sheet-backdrop"
          onClick={() => { setMobileMoreOpen(false); setSheetDragY(0); }}
          role="presentation"
          style={sheetDragY > 0 ? { backgroundColor: `rgba(15,20,30,${Math.max(0.12, 0.45 - sheetDragY / 400)})` } : undefined}
        >
          <div
            className="board-mobile-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Board-Aktionen"
            onClick={(e) => e.stopPropagation()}
            style={sheetDragY > 0 ? { transform: `translateY(${sheetDragY}px)`, transition: 'none' } : undefined}
            onTouchStart={handleSheetTouchStart}
            onTouchMove={handleSheetTouchMove}
            onTouchEnd={handleSheetTouchEnd}
            onTouchCancel={handleSheetTouchEnd}
          >
            <div className="board-mobile-sheet-handle" aria-hidden="true" />
            <div className="board-mobile-sheet-title">Board-Aktionen</div>

            <div className="board-mobile-sheet-zoom">
              <button
                type="button"
                className="board-control-btn"
                onClick={() => { handleZoomOut(); }}
                disabled={scale <= MIN_SCALE}
                aria-label="Verkleinern"
              >
                <ZoomOut size={18} />
              </button>
              <span className="zoom-indicator" aria-live="polite">{Math.round(scale * 100)}%</span>
              <button
                type="button"
                className="board-control-btn"
                onClick={() => { handleZoomIn(); }}
                disabled={scale >= MAX_SCALE}
                aria-label="Vergrößern"
              >
                <ZoomIn size={18} />
              </button>
              {notes.length > 0 && (
                <button
                  type="button"
                  className="board-control-btn"
                  onClick={() => { handleFitAll(); setMobileMoreOpen(false); }}
                  aria-label="Alle Notizen anzeigen"
                >
                  <Maximize2 size={16} />
                </button>
              )}
            </div>

            <div className="board-mobile-sheet-grid">
              <button
                type="button"
                className={`board-mobile-sheet-item ${isGrid ? 'is-active' : ''}`}
                onClick={() => { toggleLayoutMode(); setMobileMoreOpen(false); }}
              >
                <LayoutGrid size={20} />
                <span>{isGrid ? 'Freies Layout' : 'Raster-Layout'}</span>
              </button>
              {!isGrid && notes.length > 1 && (
                <button
                  type="button"
                  className="board-mobile-sheet-item"
                  onClick={() => { handleAutoArrange(); setMobileMoreOpen(false); }}
                >
                  <Wand2 size={20} />
                  <span>Auto-Anordnen</span>
                </button>
              )}
              <button
                type="button"
                className={`board-mobile-sheet-item ${connectMode ? 'is-active' : ''}`}
                onClick={() => { handleToggleConnectMode(); setMobileMoreOpen(false); }}
              >
                <Link2 size={20} />
                <span>{connectMode ? 'Verbinden beenden' : 'Verbinden'}</span>
              </button>
              <button
                type="button"
                className="board-mobile-sheet-item"
                onClick={() => { navigate('/app/whiteboard'); setMobileMoreOpen(false); }}
              >
                <Palette size={20} />
                <span>Whiteboard</span>
              </button>
              <button
                type="button"
                className="board-mobile-sheet-item"
                onClick={() => { setShowArchive(true); setMobileMoreOpen(false); }}
              >
                <Archive size={20} />
                <span>Archiv</span>
              </button>
            </div>

            <button
              type="button"
              className="board-mobile-sheet-close"
              onClick={() => setMobileMoreOpen(false)}
            >
              Schließen
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Hashtag-Filter-Leiste: zeigt die häufigsten Tags als Chips,
          aktive Tags sind hervorgehoben. AND-Filter (alle aktiven Tags
          müssen vorhanden sein). Auf Mobile horizontal scrollbar. */}
      {allTagsRanked.length > 0 && (
        <div className="notes-tagbar" role="toolbar" aria-label="Tag-Filter">
          <div className="notes-tagbar-scroll">
            {activeTags.size > 0 && (
              <button
                type="button"
                className="notes-tag-chip is-clear"
                onClick={clearTagFilters}
                title="Alle Tag-Filter zurücksetzen"
              >
                <X size={11} /> Alle
              </button>
            )}
            {allTagsRanked.map(({ tag, count }) => {
              const active = activeTags.has(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  className={`notes-tag-chip ${active ? 'is-active' : ''}`}
                  onClick={() => toggleTag(tag)}
                  aria-pressed={active}
                  title={`${count} Notiz${count === 1 ? '' : 'en'} mit #${tag}`}
                >
                  <span className="notes-tag-chip-hash">#</span>{tag}
                  <span className="notes-tag-chip-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Viewport: clips canvas, captures pointer/touch */}
      <div
        ref={viewportRef}
        className="notes-viewport"
        onPointerDown={onViewportPointerDown}
        onPointerMove={onViewportPointerMove}
        onPointerUp={onViewportPointerUp}
        onPointerCancel={onViewportPointerUp}
      >
        {/* Canvas: panned + scaled */}
        <div
          ref={boardRef}
          className={`notes-board ${isGrid ? 'layout-grid' : ''}`}
          style={{ transform: `translate(${pan.x}px,${pan.y}px) scale(${scale})` }}
          onClick={(e) => {
            if (e.target === boardRef.current || e.target.classList.contains('board-background') || e.target.classList.contains('cork-board-background')) {
              setSelectedNoteIds([]);
              setSelectedConnectionId(null);
            }
          }}
        >
          <div className="board-background" />
          <div className="cork-board-background" />

          {/* Mindmap-Verbindungslinien zwischen Notes.
              Liegt VOR den Notes (untere z-Ebene), reagiert nur auf
              Klicks auf die Linie selbst (pointer-events: stroke). */}
          {renderableConnections.length > 0 && (
            <svg
              className="notes-connections-layer"
              width={BOARD_W}
              height={BOARD_H}
              viewBox={`0 0 ${BOARD_W} ${BOARD_H}`}
            >
              {renderableConnections.map((c) => {
                const isSel = String(selectedConnectionId) === String(c.id);
                const onLineClick = (e) => {
                  e.stopPropagation();
                  setSelectedConnectionId((prev) => (String(prev) === String(c.id) ? prev : c.id));
                };
                return (
                  <g key={c.id} className={`connection-group${isSel ? ' is-selected' : ''}`}>
                    {/* Unsichtbare breite Hitbox für Touch/Klick */}
                    <path
                      className="connection-hitbox"
                      role="button"
                      d={c.d}
                      onClick={onLineClick}
                      onPointerDown={(e) => e.stopPropagation()}
                    />
                    {/* Weicher Glow-Hintergrund */}
                    <path
                      className="connection-glow"
                      d={c.d}
                    />
                    {/* Sichtbare Linie */}
                    <path
                      className="connection-line"
                      d={c.d}
                      onClick={onLineClick}
                      onPointerDown={(e) => e.stopPropagation()}
                    />
                  </g>
                );
              })}
            </svg>
          )}

          {notes.filter(note => note != null && note.id != null).map((note) => (
            <StickyNote
              key={note.__tempId || note.id}
              note={note}
              onUpdate={handleUpdateNote}
              onDelete={handleDeleteNote}
              onComplete={handleCompleteNote}
              onPositionChange={handlePositionChange}
              isSelected={selectedNoteIds.includes(note.id)}
              onSelect={handleSelectNote}
              tasks={tasks}
              onOpenTask={openTask}
              boardScaleRef={scaleRef}
              gridPos={gridPositions ? gridPositions.get(String(note.id)) : null}
              dragDisabled={isGrid}
              onDragLive={handleDragLive}
              onOpenEditor={openEditorClearUnread}
              isBeingEdited={editorNoteId != null && noteMatchesId(note, editorNoteId)}
              isDimmed={matchedNoteIds != null && !matchedNoteIds.has(note.id)}
              noteTags={tagsByNoteId.get(note.id) || []}
              onTagClick={toggleTag}
              unreadCount={unreadByNoteId.get(String(note.id))?.count || 0}
              hasUnreadMention={!!unreadByNoteId.get(String(note.id))?.hasMention}
            />
          ))}

          {/* Lösch-Button der ausgewählten Verbindung: eigene Ebene ÜBER den
              Notes, damit er nicht verdeckt wird, wenn die Linienmitte unter
              einer Notiz liegt. */}
          {selectedConnection && (
            <svg
              className="notes-connections-layer notes-connections-overlay"
              width={BOARD_W}
              height={BOARD_H}
              viewBox={`0 0 ${BOARD_W} ${BOARD_H}`}
            >
              <g
                className="connection-delete-btn"
                role="button"
                aria-label="Verbindung löschen"
                transform={`translate(${selectedConnection.cx} ${selectedConnection.cy})`}
                onClick={(e) => {
                  e.stopPropagation();
                  handleRemoveConnection(selectedConnection);
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <circle className="connection-delete-hit" r="24" />
                <circle r="15" />
                <line x1="-5" y1="-5" x2="5" y2="5" />
                <line x1="-5" y1="5" x2="5" y2="-5" />
              </g>
            </svg>
          )}

          {notes.length > 0
            && matchedNoteIds != null
            && matchedNoteIds.size === 0 && (
            <div className="empty-board empty-board--no-results">
              <div className="empty-board-content">
                <div className="empty-board-icon"><Search size={28} /></div>
                <h2>Keine Treffer</h2>
                <p>
                  {activeTags.size > 0 && searchQuery
                    ? 'Weder Suche noch Tag-Filter liefern Ergebnisse.'
                    : activeTags.size > 0
                      ? 'Keine Notiz hat alle aktiven Tags.'
                      : 'Deine Suche liefert keine Ergebnisse.'}
                </p>
                <div className="empty-board-actions">
                  {searchQuery && (
                    <button className="board-control-btn" onClick={() => setSearchQuery('')}>
                      Suche löschen
                    </button>
                  )}
                  {activeTags.size > 0 && (
                    <button className="board-control-btn" onClick={clearTagFilters}>
                      Tag-Filter löschen
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {notes.length === 0 && !notesLoaded && (
          <div className="empty-board" aria-busy="true" aria-label="Notizen werden geladen">
            <span className="spinner spinner-dark" />
          </div>
        )}

        {/* Leer-Zustand ausserhalb des gezoomten Boards: bleibt mittig und klein */}
        {notes.length === 0 && notesLoaded && (
          <div className="empty-board empty-board--fresh">
            <motion.div
              className="notes-empty-card"
              initial={{ opacity: 0, y: 14, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ type: 'spring', stiffness: 360, damping: 28 }}
            >
              <span className="notes-empty-glow" aria-hidden="true" />
              <div className="notes-empty-icon" aria-hidden="true">
                <Pin size={22} strokeWidth={2.3} />
              </div>
              <h2>Noch keine Notizen</h2>
              <p>Halte Ideen fest, sortiere sie frei und finde alles per #Tag wieder.</p>
              <button type="button" className="notes-empty-cta" onClick={handleCreateNote}>
                <Plus size={17} strokeWidth={2.6} />
                Erste Notiz erstellen
              </button>
              <div className="notes-empty-chips">
                <span><LayoutGrid size={12} /> Frei platzieren</span>
                <span><Hash size={12} /> Tags</span>
                <span><Link2 size={12} /> Verknüpfen</span>
              </div>
            </motion.div>
          </div>
        )}
      </div>

      {showMobileHint && (
        <div className="mobile-hint">
          💡 Mit einem Finger verschieben · Zwei Finger zum Zoomen
        </div>
      )}

      {connectMode && (
        <div className="connect-mode-hint" role="status">
          <Link2 size={14} />
          <span>
            {connectSourceId
              ? 'Zweite Notiz wählen, um Verbindung zu erstellen.'
              : 'Erste Notiz wählen.'}
          </span>
          <button
            type="button"
            className="connect-mode-hint-close"
            onClick={handleToggleConnectMode}
            aria-label="Verbindungs-Modus beenden"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {showArchive && createPortal(
        <div
          className="notes-archive-overlay"
          onPointerDown={(e) => { if (e.target === e.currentTarget) setShowArchive(false); }}
          role="dialog"
          aria-modal="true"
          aria-label="Notizen-Archiv"
        >
          <div className="notes-archive-modal" onPointerDown={(e) => e.stopPropagation()}>
            <div className="notes-archive-handle" aria-hidden="true" />
            <div className="notes-archive-header">
              <div className="notes-archive-title-wrap">
                <Archive size={18} />
                <h3>Archiv</h3>
                <span className="notes-archive-count">{archivedNotes.length}</span>
              </div>
              <button
                className="close-btn"
                onClick={() => setShowArchive(false)}
                aria-label="Schließen"
              >
                <X size={18} />
              </button>
            </div>

            <div className="notes-archive-body">
              {archivedLoading && archivedNotes.length === 0 ? (
                <div className="notes-archive-empty">
                  <p>Wird geladen…</p>
                </div>
              ) : archivedNotes.length === 0 ? (
                <div className="notes-archive-empty">
                  <Archive size={36} />
                  <p>Keine erledigten Notizen</p>
                  <small>Erledigte Notizen landen hier — du kannst sie wiederherstellen oder endgültig löschen.</small>
                </div>
              ) : (
                <ul className="notes-archive-list">
                  {archivedNotes.map((note) => {
                    let colorName = note.color || null;
                    if (!colorName) {
                      const colorMatch = (note.content || '').match(/^\[COLOR:([^\]]+)\]/);
                      colorName = colorMatch ? colorMatch[1] : 'Gelb';
                    }
                    const color = NOTE_COLORS.find((c) => String(c.name).toLowerCase() === String(colorName).toLowerCase()) || NOTE_COLORS[0];
                    const text = toPlainText(note.title || '') || '(Ohne Titel)';
                    const completedAt = note.completed_at
                      ? new Date(note.completed_at).toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: 'numeric' })
                      : '';
                    return (
                      <li key={note.id} className="notes-archive-item" style={{ borderLeftColor: color.border }}>
                        <div className="notes-archive-item-swatch" style={{ background: color.bg }} aria-hidden="true" />
                        <div className="notes-archive-item-body">
                          <p className="notes-archive-item-text" title={text}>{text}</p>
                          {completedAt && <span className="notes-archive-item-meta">Erledigt am {completedAt}</span>}
                        </div>
                        <div className="notes-archive-item-actions">
                          <button
                            type="button"
                            className="notes-archive-btn restore"
                            onClick={() => handleRestoreArchived(note.id)}
                            title="Wiederherstellen"
                          >
                            <RotateCcw size={14} />
                            <span>Wiederherstellen</span>
                          </button>
                          <button
                            type="button"
                            className="notes-archive-btn danger"
                            onClick={() => {
                              if (window.confirm('Notiz endgültig löschen?')) handleDeleteNote(note.id);
                            }}
                            title="Endgültig löschen"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Vollbild-Editor („Notizblatt") — wird per Doppelklick oder Maximize-Button geöffnet */}
      {editorNoteId != null && (() => {
        const editorNote = notes.find((n) => noteMatchesId(n, editorNoteId));
        if (!editorNote) return null;
        return (
          <NoteEditorModal
            note={editorNote}
            stableKey={String(editorNoteId)}
            onClose={() => {
              const closingId = editorNoteId;
              setEditorNoteId(null);
              // Neu erstellte Notiz leer geschlossen -> wieder entfernen
              // (wie Apple Notizen), statt leere Zettel liegen zu lassen.
              const k = closingId != null ? String(closingId) : null;
              if (k && createdNoteKeysRef.current.has(k)) {
                createdNoteKeysRef.current.delete(k);
                setTimeout(() => {
                  const n = useNotesStore.getState().notes.find((x) => noteMatchesId(x, closingId));
                  if (n && isNoteBlank(n)) deleteNote(closingId).catch(() => {});
                }, 120);
              }
            }}
            onUpdate={handleUpdateNote}
            onDelete={handleDeleteNote}
            onComplete={handleCompleteNote}
          />
        );
      })()}
    </div>
  );
}