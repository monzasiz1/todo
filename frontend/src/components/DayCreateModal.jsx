import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { lockScroll, unlockScroll } from '../utils/scrollLock';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Sparkles, ArrowUp, Calendar, CalendarCheck, Clock, Tag, Flag, Loader2, Pencil, ChevronLeft, ChevronRight, ListTodo, Video } from 'lucide-react';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { useTaskStore } from '../store/taskStore';
import ManualTaskForm from './ManualTaskForm';
import TaskDetailModal from './TaskDetailModal';
import AvatarBadge from './AvatarBadge';

const isDesktopBP = () =>
  typeof window !== 'undefined' && window.matchMedia('(min-width: 1025px)').matches;

const priorityLabels = {
  low: 'Niedrig',
  medium: 'Mittel',
  high: 'Hoch',
  urgent: 'Dringend',
};

function getEventStartDate(task) {
  if (!task?.date) return null;
  const datePart = String(task.date).slice(0, 10);
  const rawStart = String(task.time || '00:00').slice(0, 5);
  const parts = rawStart.split(':');
  const hh = String(Math.min(23, Math.max(0, Number(parts[0]) || 0))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, Number(parts[1]) || 0))).padStart(2, '0');
  const dt = new Date(`${datePart}T${hh}:${mm}:00`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function getEventEndDate(task) {
  if (!task?.date) return null;
  // Mehrtages-Events: date_end nutzen, sonst Start-Datum.
  const datePart = String(task.date_end || task.date).slice(0, 10);
  const rawEnd = String(task.time_end || task.time || '23:59').slice(0, 5);
  const parts = rawEnd.split(':');
  const hh = String(Math.min(23, Math.max(0, Number(parts[0]) || 23))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, Number(parts[1]) || 59))).padStart(2, '0');
  const dt = new Date(`${datePart}T${hh}:${mm}:00`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function isEventEnded(task) {
  if (task?.type !== 'event') return false;
  const end = getEventEndDate(task);
  return !!end && end.getTime() < Date.now();
}

// Anteiliger Grau-Verlauf fuer laufende Events. Liefert { bg, pct }.
function buildProgressBackground(task, accentBg, fallback) {
  const off = { bg: accentBg || fallback, pct: null };
  if (task?.type !== 'event') return off;
  const start = getEventStartDate(task);
  const end = getEventEndDate(task);
  if (!start || !end) return off;
  const total = end.getTime() - start.getTime();
  if (total <= 0) return off;
  const elapsed = Date.now() - start.getTime();
  if (elapsed <= 0) return off;
  if (elapsed >= total) return { bg: 'rgba(142,142,147,0.10)', pct: null };
  const pct = Math.round((elapsed / total) * 1000) / 10;
  const past = 'rgba(142,142,147,0.22)';
  const remain = accentBg || fallback;
  return {
    bg: `linear-gradient(to right, ${past} 0%, ${past} ${pct}%, ${remain} ${pct}%, ${remain} 100%)`,
    pct,
  };
}

function isHolidayEntry(task) {
  return task?.isHoliday === true;
}

export default function DayCreateModal({ date, tasks, onClose, onTaskCreated, portalTarget, initialMode = null, defaultType = 'event' }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState(initialMode); // null | 'ai' | 'manual'
  const [aiInput, setAiInput] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [showPreview, setShowPreview] = useState(false);
  const [detailTask, setDetailTask] = useState(null);
  const [localTasks, setLocalTasks] = useState(tasks || []);
  const inputRef = useRef(null);
  const debounceRef = useRef(null);
  const swipeRef = useRef({ startY: 0, active: false });
  const pullRafRef = useRef(null);
  const pullNextRef = useRef(0);
  const pullOffsetRef = useRef(0);
  const [pullOffset, setPullOffset] = useState(0);
  const aiCreateTask = useTaskStore((s) => s.aiCreateTask);
  const aiParseOnly = useTaskStore((s) => s.aiParseOnly);
  // detected once — used for animation variant
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 1024;

  const dateStr = format(date, 'EEEE, d. MMMM yyyy', { locale: de });

  useEffect(() => {
    setLocalTasks(tasks || []);
  }, [tasks]);

  // Kein Auto-Fokus: Tastatur öffnet sich erst, wenn der Nutzer ins Feld tippt.

  // Debounced preview for AI
  useEffect(() => {
    let mounted = true;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (aiInput.trim().length > 3) {
      debounceRef.current = setTimeout(async () => {
        const parsed = await aiParseOnly(aiInput);
        if (parsed && mounted) {
          setPreview(parsed);
          setShowPreview(true);
        }
      }, 800);
    } else {
      setShowPreview(false);
      setPreview(null);
    }
    return () => {
      mounted = false;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [aiInput]);

  const handleAiSubmit = async (e) => {
    e.preventDefault();
    if (!aiInput.trim() || aiLoading) return;
    setAiLoading(true);
    setShowPreview(false);

    // Append date context so AI knows which day
    const formattedDate = format(date, 'd. MMMM yyyy', { locale: de });
    const textWithDate = `${aiInput.trim()} am ${formattedDate}`;

    const result = await aiCreateTask(textWithDate);
    if (result) {
      setAiInput('');
      setPreview(null);
      onTaskCreated?.();
      onClose();
    }
    setAiLoading(false);
  };

  const handleManualCreated = (created) => {
    onTaskCreated?.(created);
    onClose();
  };

  const handleTaskClick = (task) => {
    if (isHolidayEntry(task)) return;
    if (isDesktopBP()) {
      setDetailTask(task);
    } else {
      onClose();
      navigate(`/app/tasks/${task.id}`);
    }
  };

  useEffect(() => { lockScroll(); return () => unlockScroll(); }, []);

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
    swipeRef.current = { startY: e.touches[0].clientY, active: true };
  };

  const handleTouchMove = (e) => {
    if (!isMobile || !swipeRef.current.active) return;
    const dy = e.touches[0].clientY - swipeRef.current.startY;
    if (dy <= 0 || e.currentTarget.scrollTop > 0) {
      if (pullOffsetRef.current !== 0) {
        pullOffsetRef.current = 0;
        queuePullOffset(0);
      }
      return;
    }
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
    const shouldClose = dy > 120 && e.currentTarget.scrollTop <= 0;
    pullOffsetRef.current = 0;
    queuePullOffset(0);
    if (shouldClose) onClose();
  };

  useEffect(() => {
    if (!isMobile) return;
    const stopBackgroundTouchWhilePulling = (e) => {
      if (pullOffsetRef.current > 0 && e.cancelable) e.preventDefault();
    };
    document.addEventListener('touchmove', stopBackgroundTouchWhilePulling, { passive: false });
    return () => document.removeEventListener('touchmove', stopBackgroundTouchWhilePulling);
  }, [isMobile]);

  useEffect(() => {
    return () => {
      if (pullRafRef.current !== null) window.cancelAnimationFrame(pullRafRef.current);
    };
  }, []);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const modalInner = (
    <>
      <motion.div
        className={`day-create-modal${isMobile ? ' day-create-fullscreen' : ''}${isMobile && mode === 'manual' ? ' day-create-form-view' : ''}${!isMobile && mode === 'manual' ? ' day-create-wide' : ''}${isMobile && pullOffset > 0 ? ' is-pulling' : ''}`}
        onClick={(e) => e.stopPropagation()}
        initial={isMobile ? { y: '100%' } : { opacity: 0, scale: 0.96, y: 16 }}
        animate={isMobile ? { y: pullOffset } : { opacity: 1, scale: 1, y: 0 }}
        exit={isMobile ? { y: '100%' } : { opacity: 0, scale: 0.96, y: 16 }}
        transition={isMobile
          ? { type: 'tween', duration: pullOffset > 0 ? 0 : 0.16, ease: 'easeOut' }
          : { type: 'spring', damping: 28, stiffness: 350 }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {/* Drag handle — mobile only */}
        <div className="modal-pull-handle day-create-drag-handle" />

        {/* Header */}
        <div className="day-create-header">
          <div>
            <div className="day-create-date">{dateStr}</div>
            {localTasks.length > 0 && (
              <div className="day-create-count">
                {localTasks.length} {localTasks.length === 1 ? 'Eintrag' : 'Einträge'}
              </div>
            )}
          </div>
          <button className="day-create-close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        {/* Existing Tasks */}
        {tasks.length > 0 && (
          <div className="day-create-tasks">
            {localTasks.map((task) => (
              (() => {
                const endedEvent = isEventEnded(task);
                const holidayEntry = isHolidayEntry(task);
                const startDay = String(task?.date || '').slice(0, 10);
                const endDay = String(task?.date_end || task?.date || '').slice(0, 10);
                const isTrueMultiDayEvent = task?.type === 'event' && !!startDay && !!endDay && endDay > startDay;
                const catColor = task.group_category_color || task.category_color;
                const accentColor = catColor || (task.group_id ? (task.group_color || '#5856D6') : null);
                const catName = task.group_category_name || task.category;
                // Kraeftigere Akzentfarbe (frueher 12 = ~7% Alpha, jetzt 33 = ~20%).
                const accentBg = accentColor ? `${accentColor}33` : 'var(--hover)';
                const progress = isTrueMultiDayEvent && !endedEvent && !holidayEntry
                  ? buildProgressBackground(task, accentBg, 'var(--hover)')
                  : null;
                const liveBg = progress ? progress.bg : null;
                const livePct = progress && progress.pct;
                return (
              <div
                key={task.id}
                className={`day-create-task-item ${task.completed ? 'completed' : ''} ${endedEvent ? 'ended-event' : ''} ${holidayEntry ? 'holiday-entry' : ''}${livePct != null ? ' has-progress' : ''}`}
                style={{
                  borderLeft: `3px solid ${holidayEntry ? '#D92C2C' : (endedEvent ? 'rgba(142,142,147,0.28)' : (accentColor || 'var(--primary)'))}`,
                  background: holidayEntry
                    ? 'rgba(217,44,44,0.08)'
                    : endedEvent
                    ? 'rgba(142, 142, 147, 0.10)'
                    : (liveBg || accentBg),
                  cursor: holidayEntry ? 'default' : 'pointer',
                  ...(livePct != null ? { '--progress-pct': `${livePct}%` } : {}),
                }}
                onClick={() => handleTaskClick(task)}
              >
                <div className="day-create-task-info">
                  <div className="day-create-task-main">
                    {task.type === 'event' && (
                      <CalendarCheck size={14} style={{ color: '#AF52DE', flexShrink: 0 }} />
                    )}
                    {task.group_id && (
                      <AvatarBadge
                        name={task.group_name}
                        color={task.group_color || '#5856D6'}
                        avatarUrl={task.group_image_url} group
                        size={14}
                      />
                    )}
                    <span className={`day-create-task-title ${task.completed ? 'completed' : ''}`}>
                      {task.title}
                    </span>
                    {holidayEntry && <span className="day-create-task-status">Feiertag</span>}
                    {task.teams_join_url && (
                      <span className="day-create-task-chip teams">
                        <Video size={11} /> Teams
                      </span>
                    )}
                    {endedEvent && <span className="day-create-task-status">Beendet</span>}
                  </div>
                  {catName && !endedEvent && !holidayEntry && (
                    <div className="day-create-task-cat">
                      <span
                        className="day-create-task-cat-dot"
                        style={{ background: catColor || '#8E8E93' }}
                      />
                      <span className="day-create-task-cat-label">{catName}</span>
                    </div>
                  )}
                </div>
                {task.time && (
                  <span className="day-create-task-time">{task.time.slice(0, 5)}</span>
                )}
              </div>
                );
              })()
            ))}
          </div>
        )}

        {/* Mode Selection */}
        <AnimatePresence mode="wait">
          {!mode && (
            <motion.div
              className="day-create-actions"
              key="actions"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.15 }}
            >
              <motion.button
                className="day-create-action-btn ai"
                onClick={() => setMode('ai')}
                whileTap={{ scale: 0.97 }}
                initial={{ opacity: 0, y: 14, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 420, damping: 30, delay: 0.04 }}
              >
                <div className="day-create-action-icon ai">
                  <Sparkles size={20} className="day-create-ai-sparkle" />
                </div>
                <div className="day-create-action-text">
                  <strong>Mit KI erstellen</strong>
                  <span>Beschreib deine Aufgabe natürlich</span>
                </div>
                <ChevronRight size={16} className="day-create-action-arrow" />
              </motion.button>
              <motion.button
                className="day-create-action-btn manual"
                onClick={() => setMode('manual')}
                whileTap={{ scale: 0.97 }}
                initial={{ opacity: 0, y: 14, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 420, damping: 30, delay: 0.1 }}
              >
                <div className="day-create-action-icon manual">
                  <Pencil size={20} />
                </div>
                <div className="day-create-action-text">
                  <strong>Manuell erstellen</strong>
                  <span>Alle Felder selbst ausfüllen</span>
                </div>
                <ChevronRight size={16} className="day-create-action-arrow" />
              </motion.button>
            </motion.div>
          )}

          {/* AI Mode */}
          {mode === 'ai' && (
            <motion.div
              className="day-create-form-section"
              key="ai"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.15 }}
            >
              <button className="day-create-back" onClick={() => setMode(null)}>
                <ChevronLeft size={16} />
                Zurück
              </button>
              <form onSubmit={handleAiSubmit} className="day-create-ai-form">
                <div className="day-create-ai-input-row">
                  <div className="day-create-ai-icon">
                    <Sparkles size={18} />
                  </div>
                  <input
                    ref={inputRef}
                    type="text"
                    placeholder="z.B. Meeting um 14 Uhr mit Team"
                    value={aiInput}
                    onChange={(e) => setAiInput(e.target.value)}
                    disabled={aiLoading}
                    className="day-create-ai-input"
                    autoComplete="off"
                  />
                  <motion.button
                    type="submit"
                    className="day-create-ai-submit"
                    disabled={!aiInput.trim() || aiLoading}
                    whileTap={{ scale: 0.9 }}
                  >
                    {aiLoading ? (
                      <Loader2 size={18} className="spinner" style={{ border: 'none', animation: 'spin 0.6s linear infinite' }} />
                    ) : (
                      <ArrowUp size={18} />
                    )}
                  </motion.button>
                </div>

                {/* AI Preview Tags */}
                <AnimatePresence>
                  {showPreview && preview && (
                    <motion.div
                      className="day-create-ai-preview"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2 }}
                    >
                      {preview.type && (
                        <span className={`ai-tag ${preview.type === 'event' ? 'event-type' : 'task-type'}`}>
                          {preview.type === 'event' ? <CalendarCheck size={12} /> : <ListTodo size={12} />}
                          {preview.type === 'event' ? 'Termin' : 'Aufgabe'}
                        </span>
                      )}
                      {preview.title && (
                        <span className="ai-tag"><Tag size={12} />{preview.title}</span>
                      )}
                      {preview.date && (
                        <span className="ai-tag date"><Calendar size={12} />{preview.date}</span>
                      )}
                      {preview.time && (
                        <span className="ai-tag time"><Clock size={12} />{preview.time}</span>
                      )}
                      {preview.category && (
                        <span className="ai-tag category">{preview.category}</span>
                      )}
                      {preview.priority && preview.priority !== 'medium' && (
                        <span className="ai-tag priority">
                          <Flag size={12} />{priorityLabels[preview.priority] || preview.priority}
                        </span>
                      )}
                      {preview.group_name && (
                        <span className="ai-tag group">
                          <AvatarBadge
                            name={preview.group_name}
                            color={preview.group_color || '#5856D6'}
                            avatarUrl={preview.group_image_url} group
                            size={12}
                          />
                          {preview.group_name}
                        </span>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </form>
            </motion.div>
          )}

          {/* Manual Mode */}
          {mode === 'manual' && (
            <motion.div
              className="day-create-form-section"
              key="manual"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.15 }}
            >
              <button className="day-create-back" onClick={() => setMode(null)}>
                <ChevronLeft size={16} />
                Zurück
              </button>
              <ManualTaskForm
                key={format(date, 'yyyy-MM-dd')}
                defaultType={defaultType}
                onTaskCreated={handleManualCreated}
                defaultDate={format(date, 'yyyy-MM-dd')}
                embedded
                onCancel={() => setMode(null)}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
      {detailTask && (
        <TaskDetailModal
          task={detailTask}
          onClose={() => setDetailTask(null)}
          onUpdated={(updatedTask) => {
            if (!updatedTask?.id) return;
            setLocalTasks((prev) => prev.map((item) => item.id === updatedTask.id ? { ...item, ...updatedTask } : item));
            setDetailTask((prev) => (prev?.id === updatedTask.id ? { ...prev, ...updatedTask } : prev));
          }}
        />
      )}
    </>
  );

  // Overlay-Wrapper sowohl auf Desktop als auch auf dem Handy: liefert die
  // Positionierung (fixed, flex-end = Bottom-Sheet auf Mobile) und den Backdrop.
  return createPortal(
    <motion.div
      className="modal-overlay day-create-overlay"
      onClick={onClose}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      {modalInner}
    </motion.div>,
    portalTarget || document.body
  );
}
