import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Bell, Calendar, CalendarCheck, Check, ChevronDown, Clock, SlidersHorizontal, Edit3, Eye, FileText, Flag, ListChecks, ListTodo, Lock, MapPin, Plus, Repeat, Save, Tag, ThumbsUp, UserCheck, Users, UsersRound, Video, X } from 'lucide-react';
import { useTaskStore } from '../store/taskStore';
import { api } from '../utils/api';
import AvatarBadge from './AvatarBadge';
import LocationAutocomplete from './LocationAutocomplete';
import { useFriendsStore } from '../store/friendsStore';
import { usePlan } from '../hooks/usePlan';
import UpgradeModal from './UpgradeModal';
import ProBadge from './ProBadge';
import EventPollSettingsFields from './EventPollSettingsFields';

const PRIORITIES = [
  { value: 'low', label: 'Niedrig', color: 'var(--success)' },
  { value: 'medium', label: 'Mittel', color: 'var(--primary)' },
  { value: 'high', label: 'Hoch', color: 'var(--warning)' },
  { value: 'urgent', label: 'Dringend', color: 'var(--danger)' },
];

const RECURRENCE_OPTIONS = [
  { value: '', label: 'Keine Wiederholung' },
  { value: 'daily', label: 'Täglich' },
  { value: 'weekdays', label: 'Werktags (Mo-Fr)' },
  { value: 'weekly', label: 'Wöchentlich' },
  { value: 'biweekly', label: 'Alle 2 Wochen' },
  { value: 'monthly', label: 'Monatlich' },
  { value: 'yearly', label: 'Jährlich' },
];

const VISIBILITY_OPTIONS = [
  { value: 'private', label: 'Privat', icon: Lock, color: '#8E8E93' },
  { value: 'shared', label: 'Alle Freunde', icon: Users, color: '#007AFF' },
  { value: 'selected_users', label: 'Auswahl', icon: UserCheck, color: '#34C759' },
];

function toDateValue(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.substring(0, 10);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Wandelt datetime-local Wert in ISO mit Timezone-Offset um
function localToISO(dtLocal) {
  if (!dtLocal) return null;
  const d = new Date(dtLocal);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

const CAT_COLORS = ['#007AFF','#34C759','#FF9500','#FF3B30','#AF52DE','#FF2D55','#5AC8FA','#FFCC00','#00C7BE','#8E8E93'];

function InlineCatCreate({ onSave, onCancel }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState('#007AFF');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', background: 'var(--bg-secondary)', borderRadius: 10, marginTop: 6 }}>
      <input
        autoFocus
        type="text"
        placeholder="Kategoriename"
        value={name}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (name.trim()) onSave(name.trim(), color); } if (e.key === 'Escape') onCancel(); }}
        style={{ background: 'var(--bg-tertiary)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', color: 'var(--text-primary)', fontSize: 13, outline: 'none' }}
      />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {CAT_COLORS.map(c => (
          <button key={c} type="button" onClick={() => setColor(c)}
            style={{ width: 20, height: 20, borderRadius: '50%', background: c, border: color === c ? '2px solid white' : '2px solid transparent', outline: color === c ? `2px solid ${c}` : 'none', cursor: 'pointer', padding: 0, flexShrink: 0 }}
          />
        ))}
        <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
          <button type="button" onClick={onCancel} style={{ fontSize: 12, color: 'var(--text-tertiary)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px' }}>Abbrechen</button>
          <button type="button" onClick={() => { if (name.trim()) onSave(name.trim(), color); }}
            style={{ fontSize: 12, background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', padding: '4px 10px' }}>Erstellen</button>
        </div>
      </div>
    </div>
  );
}

export default function ManualTaskForm({ onTaskCreated, defaultDate = null, embedded = false, onCancel, defaultType = 'event', fixedGroupId = null, submitLabel = null }) {
  // fixedGroupId: Eintrag wird fest dieser Gruppe zugewiesen (Gruppen-Detailseite).
  // Die Gruppenauswahl wird dann ausgeblendet; Kategorien/Untergruppen der Gruppe bleiben waehlbar.
  const lockedGroupId = fixedGroupId != null && fixedGroupId !== '' ? String(fixedGroupId) : '';
  const createTask = useTaskStore((s) => s.createTask);
  const categories = useTaskStore((s) => s.categories);
  const fetchCategories = useTaskStore((s) => s.fetchCategories);
  const { friends, fetchFriends } = useFriendsStore();
  const [isOpen, setIsOpen] = useState(embedded);
  const [taskType, setTaskType] = useState(defaultType === 'task' ? 'task' : 'event');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [date, setDate] = useState(toDateValue(defaultDate));
  const [dateEnd, setDateEnd] = useState('');
  const [time, setTime] = useState('');
  const [timeEnd, setTimeEnd] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [priority, setPriority] = useState('medium');
  const [categoryId, setCategoryId] = useState('');
  const [reminderAt, setReminderAt] = useState('');
  const [recurrenceRule, setRecurrenceRule] = useState('');
  const [recurrenceEnd, setRecurrenceEnd] = useState('');
  const { can: canPlan } = usePlan();
  const canRecurring = canPlan('recurringTasks');
  const [showRecurUpgrade, setShowRecurUpgrade] = useState(false);
  const [groups, setGroups] = useState([]);
  const [groupId, setGroupId] = useState(lockedGroupId);
  const [groupCategories, setGroupCategories] = useState([]);
  const [groupCategoryId, setGroupCategoryId] = useState('');
  const [subgroups, setSubgroups] = useState([]);
  const [subgroupId, setSubgroupId] = useState('');
  const [enableGroupRsvp, setEnableGroupRsvp] = useState(false);
  const [enableEventItems, setEnableEventItems] = useState(false);
  const [itemsAllowAdd, setItemsAllowAdd] = useState(true);
  // Umfrage zum Termin (wie bei WhatsApp): Frage + Antworten direkt beim Erstellen
  const [pollSettings, setPollSettings] = useState({ enabled: false, question: '', multi: false, allow_add: true, options: [] });
  const [visibility, setVisibility] = useState('private');
  const [permissions, setPermissions] = useState([]);
  const [showSharing, setShowSharing] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [addTeamsMeeting, setAddTeamsMeeting] = useState(false);
  const [showNewCat, setShowNewCat] = useState(false);
  const [showNewGroupCat, setShowNewGroupCat] = useState(false);
  const [teamsConnected, setTeamsConnected] = useState(null); // null=unknown, true/false
  const [saving, setSaving] = useState(false);

  // „Weitere Optionen“ automatisch aufklappen, sobald dort etwas gesetzt ist
  // (z. B. beim Erstellen aus einer Gruppe oder mit Vorbelegung).
  const moreActive = !!(reminderAt || recurrenceRule || groupId || permissions.length || enableGroupRsvp || enableEventItems || pollSettings.enabled || addTeamsMeeting);
  useEffect(() => { if (moreActive) setShowMore(true); }, [moreActive]);

  useEffect(() => {
    if (categories.length === 0) fetchCategories();
    loadGroups();
    fetchFriends();
    api.getTeamsStatus().then((d) => setTeamsConnected(d.connected)).catch(() => setTeamsConnected(false));
  }, []);

  const loadGroups = async () => {
    try {
      const data = await api.getGroups();
      setGroups(data.groups || []);
    } catch {
      setGroups([]);
    }
  };

  useEffect(() => {
    if (!defaultDate) return;
    setDate(toDateValue(defaultDate));
  }, [defaultDate]);

  // Persoenliche Kategorie automatisch entfernen, sobald eine Gruppe
  // ausgewaehlt wurde. Group-Tasks nutzen ausschliesslich Gruppen-
  // Kategorien, damit andere Mitglieder keine privaten Kategorien sehen.
  useEffect(() => {
    if (groupId && categoryId) {
      setCategoryId('');
    }
  }, [groupId, categoryId]);

  const resetForm = () => {
    setTaskType(defaultType === 'task' ? 'task' : 'event');
    setTitle('');
    setDescription('');
    setLocation('');
    setDate(toDateValue(defaultDate));
    setDateEnd('');
    setTime('');
    setTimeEnd('');
    setAllDay(false);
    setPriority('medium');
    setCategoryId('');
    setReminderAt('');
    setRecurrenceRule('');
    setRecurrenceEnd('');
    setGroupId(lockedGroupId);
    setGroupCategoryId('');
    setSubgroupId('');
    // Bei fester Gruppe aendert sich groupId nicht -> der Lade-Effekt laeuft nicht
    // erneut; die geladenen Listen deshalb behalten.
    if (!lockedGroupId) {
      setGroupCategories([]);
      setSubgroups([]);
    }
    setEnableGroupRsvp(false);
    setEnableEventItems(false);
    setItemsAllowAdd(true);
    setPollSettings({ enabled: false, question: '', multi: false, allow_add: true, options: [] });
    setVisibility('private');
    setPermissions([]);
    setShowSharing(false);
    setAddTeamsMeeting(false);
  };

  const toggleFriendPermission = (friendUserId, friendName, friendColor, friendAvatarUrl, action) => {
    setPermissions((prev) => {
      const existing = prev.find((permission) => permission.user_id === friendUserId);
      if (action === 'remove') {
        return prev.filter((permission) => permission.user_id !== friendUserId);
      }
      if (action === 'add') {
        if (existing) return prev;
        return [...prev, {
          user_id: friendUserId,
          can_view: true,
          can_edit: false,
          name: friendName,
          avatar_color: friendColor,
          avatar_url: friendAvatarUrl,
        }];
      }
      if (action === 'toggle_edit') {
        if (!existing) return prev;
        return prev.map((permission) => (
          permission.user_id === friendUserId
            ? { ...permission, can_edit: !permission.can_edit }
            : permission
        ));
      }
      return prev;
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!title.trim() || saving) return;

    setSaving(true);
    try {
      const result = await createTask({
        type: taskType,
        title: title.trim(),
        description: description.trim() || null,
        location: location.trim() || null,
        date: date || null,
        date_end: dateEnd || null,
        time: allDay ? null : (time || null),
        time_end: allDay ? null : (timeEnd || null),
        priority,
        category_id: groupId ? null : (categoryId || null),
        reminder_at: localToISO(reminderAt),
        recurrence_rule: recurrenceRule || null,
        recurrence_interval: recurrenceRule ? 1 : null,
        recurrence_end: recurrenceEnd || null,
        group_id: groupId || null,
        group_category_id: groupId ? (groupCategoryId || null) : null,
        subgroup_id: groupId ? (subgroupId || null) : null,
        enable_group_rsvp: enableGroupRsvp === true,
        visibility,
        permissions: visibility === 'selected_users'
          ? permissions.map((permission) => ({
              user_id: permission.user_id,
              can_view: permission.can_view,
              can_edit: permission.can_edit,
            }))
          : [],
      });

      if (result) {
        let createdTask = Array.isArray(result?.created_tasks) && result.created_tasks.length > 0
          ? result.created_tasks[0]
          : (result?.task || result);

        if (visibility === 'selected_users') {
          createdTask = {
            ...createdTask,
            shared_with_users: permissions.map((permission) => ({
              name: permission.name,
              color: permission.avatar_color,
              avatar_url: permission.avatar_url,
            })),
          };
        }

        // Aufgaben zum Termin aktivieren (optional wie die Abstimmung)
        if (enableEventItems && createdTask?.id) {
          try {
            await api.updateEventItemsSettings(createdTask.id, { enabled: true, allow_add: itemsAllowAdd });
            createdTask = { ...createdTask, enable_event_items: true };
          } catch {
            // Termin ist angelegt; Aufgaben lassen sich spaeter im Termin aktivieren
          }
        }

        // Umfrage aktivieren und die eingetragenen Antworten anlegen
        if (pollSettings.enabled && createdTask?.id) {
          try {
            await api.updateEventPollSettings(createdTask.id, {
              enabled: true,
              question: pollSettings.question.trim(),
              multi: pollSettings.multi === true,
              allow_add: pollSettings.allow_add !== false,
            });
            createdTask = { ...createdTask, enable_event_poll: true };
            const labels = (pollSettings.options || []).map((o) => String(o).trim()).filter(Boolean);
            for (const label of labels) {
              // nacheinander, damit die Reihenfolge erhalten bleibt
              await api.addEventPollOption(createdTask.id, label);
            }
          } catch (err) {
            useTaskStore.getState().addToast?.(err?.message || 'Umfrage konnte nicht vollständig angelegt werden', 'error');
          }
        }

        // Attach Teams meeting if requested (event only)
        if (addTeamsMeeting && taskType === 'event' && createdTask?.id) {
          try {
            const teamsResult = await api.createTeamsMeeting({
              task_id: createdTask.id,
              title: title.trim(),
              date: date || null,
              time: allDay ? null : (time || null),
              time_end: allDay ? null : (timeEnd || null),
            });

            createdTask = {
              ...createdTask,
              teams_join_url: teamsResult?.join_url || createdTask?.teams_join_url || null,
              teams_meeting_id: teamsResult?.meeting_id || createdTask?.teams_meeting_id || null,
            };
          } catch {
            // Meeting creation failure should not block task creation
          }
        }
        // Typ sicher mitgeben: Aufrufer oeffnen neue Termine direkt im Detail.
        if (createdTask?.id && !createdTask.type) createdTask = { ...createdTask, type: taskType };
        resetForm();
        setIsOpen(false);
        onTaskCreated?.(createdTask);
      }
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    if (!groupId) {
      setGroupCategories([]);
      setGroupCategoryId('');
      setSubgroups([]);
      setSubgroupId('');
      return () => {
        mounted = false;
      };
    }

    api.getGroupCategories(groupId)
      .then((data) => {
        if (!mounted) return;
        const categories = Array.isArray(data?.categories) ? data.categories : [];
        setGroupCategories(categories);
        setGroupCategoryId((prev) => {
          if (!prev) return '';
          const exists = categories.some((cat) => String(cat.id) === String(prev));
          return exists ? prev : '';
        });
      })
      .catch(() => {
        if (!mounted) return;
        setGroupCategories([]);
        setGroupCategoryId('');
      });

    api.getGroupSubgroups(groupId)
      .then((data) => {
        if (!mounted) return;
        const subs = Array.isArray(data?.subgroups) ? data.subgroups : (Array.isArray(data) ? data : []);
        setSubgroups(subs);
        setSubgroupId((prev) => {
          if (!prev) return '';
          const exists = subs.some((sg) => String(sg.id) === String(prev));
          return exists ? prev : '';
        });
      })
      .catch(() => {
        if (!mounted) return;
        setSubgroups([]);
        setSubgroupId('');
      });

    return () => {
      mounted = false;
    };
  }, [groupId]);

  return (
    <div className={`manual-task-attachment ${embedded ? 'embedded' : ''}`}>
      {!embedded && (
        <button
          type="button"
          className={`manual-task-launcher ${isOpen ? 'open' : ''}`}
          onClick={() => setIsOpen((current) => !current)}
        >
          <span className="manual-task-launcher-left">
            <div className="manual-task-launcher-icon">
              <Plus size={16} />
            </div>
            <div className="manual-task-launcher-copy">
              <strong>Manuell erstellen</strong>
              <span>Aufgabe oder Termin ohne KI anlegen</span>
            </div>
          </span>
          <ChevronDown size={18} className={`manual-task-launcher-chevron ${isOpen ? 'open' : ''}`} />
        </button>
      )}

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.form
            onSubmit={handleSubmit}
            initial={embedded ? false : { opacity: 0, height: 0, y: -12 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={embedded ? { opacity: 0 } : { opacity: 0, height: 0, y: -12 }}
            transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
            style={embedded ? {} : { overflow: 'hidden', transformOrigin: 'top' }}
            className="manual-task-form-panel tf-form"
          >
            <div>
              <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>Manuell erstellen</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Für Aufgaben und Termine mit Datum, Uhrzeit, Erinnerung, Wiederholung und Gruppe.
              </div>
            </div>

            <div className="task-type-toggle">
              <button
                type="button"
                className={`task-type-btn ${taskType === 'task' ? 'active' : ''}`}
                onClick={() => setTaskType('task')}
              >
                <ListTodo size={16} />
                Aufgabe
              </button>
              <button
                type="button"
                className={`task-type-btn event ${taskType === 'event' ? 'active' : ''}`}
                onClick={() => setTaskType('event')}
              >
                <CalendarCheck size={16} />
                Termin
              </button>
            </div>

            <div className="tf-title">Was &amp; Wo</div>
            <div className="tf-section">
            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label><FileText size={14} /> Titel</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="z.B. Probe, Zahnarzt, Rechnung bezahlen"
                className="task-edit-input tf-title-input"
                autoFocus
              />
            </div>

            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label><FileText size={14} /> Beschreibung</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional: Details oder Notizen"
                className="task-edit-input task-edit-textarea"
                rows={3}
              />
            </div>

            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label><MapPin size={14} /> Ort</label>
              <LocationAutocomplete
                value={location}
                onChange={setLocation}
                placeholder="Straße, PLZ, Ort... (Vorschläge erscheinen)"
              />
            </div>
            </div>

            <div className="tf-title">Wann</div>
            <div className="tf-section">

            <div className="task-edit-row manual-task-two-col">
              <div className="task-edit-field flex-1" style={{ marginBottom: 0 }}>
                <label><Calendar size={14} /> Datum</label>
                <div className="manual-task-clearable">
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="task-edit-input" />
                  {date && <button type="button" className="manual-task-clear" onClick={() => setDate('')} aria-label="Datum zurücksetzen" title="Datum zurücksetzen"><X size={15} /></button>}
                </div>
              </div>
              <div className="task-edit-field flex-1" style={{ marginBottom: 0 }}>
                <label><Calendar size={14} /> Enddatum</label>
                <div className="manual-task-clearable">
                  <input type="date" value={dateEnd} onChange={(e) => setDateEnd(e.target.value)} className="task-edit-input" />
                  {dateEnd && <button type="button" className="manual-task-clear" onClick={() => setDateEnd('')} aria-label="Enddatum zurücksetzen" title="Enddatum zurücksetzen"><X size={15} /></button>}
                </div>
              </div>
            </div>

            <div className="task-edit-row manual-task-two-col">
              <div className="task-edit-field flex-1" style={{ marginBottom: 0 }}>
                <label><Clock size={14} /> Uhrzeit</label>
                <div className="manual-task-clearable">
                  <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="task-edit-input" disabled={allDay} style={allDay ? { opacity: 0.35 } : {}} />
                  {time && !allDay && <button type="button" className="manual-task-clear" onClick={() => setTime('')} aria-label="Uhrzeit zurücksetzen" title="Uhrzeit zurücksetzen"><X size={15} /></button>}
                </div>
              </div>
              <div className="task-edit-field flex-1" style={{ marginBottom: 0 }}>
                <label><Clock size={14} /> Endzeit</label>
                <div className="manual-task-clearable">
                  <input type="time" value={timeEnd} onChange={(e) => setTimeEnd(e.target.value)} className="task-edit-input" disabled={allDay} style={allDay ? { opacity: 0.35 } : {}} />
                  {timeEnd && !allDay && <button type="button" className="manual-task-clear" onClick={() => setTimeEnd('')} aria-label="Endzeit zurücksetzen" title="Endzeit zurücksetzen"><X size={15} /></button>}
                </div>
              </div>
            </div>

            {/* Ganztägig toggle */}
            <label className="manual-task-allday-toggle">
              <span>Ganztägig</span>
              <button
                type="button"
                role="switch"
                aria-checked={allDay}
                className={`manual-task-allday-btn${allDay ? ' on' : ''}`}
                onClick={() => { setAllDay(v => !v); if (!allDay) { setTime(''); setTimeEnd(''); } }}
              />
            </label>
            </div>

            <div className="tf-title">Einordnung</div>
            <div className="tf-section">

            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label><Flag size={14} /> Priorität</label>
              <div className="task-edit-priority-pills">
                {PRIORITIES.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`task-edit-pill ${priority === item.value ? 'active' : ''}`}
                    style={priority === item.value ? { background: item.color, color: '#fff' } : {}}
                    onClick={() => setPriority(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="task-edit-field" style={{ marginBottom: 0, display: groupId ? 'none' : undefined }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Tag size={14} /> Persönliche Kategorie
                <button type="button" onClick={() => setShowNewCat(v => !v)}
                  style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: showNewCat ? 'var(--primary)' : 'var(--text-tertiary)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px' }}>
                  <Plus size={13} />{showNewCat ? 'Abbrechen' : 'Neu'}
                </button>
              </label>
              {showNewCat && (
                <InlineCatCreate
                  onCancel={() => setShowNewCat(false)}
                  onSave={async (name, color) => {
                    try {
                      const resp = await api.createCategory({ name, color });
                      const created = resp?.category || resp;
                      if (created?.id) { setCategoryId(String(created.id)); fetchCategories(); }
                    } catch {}
                    setShowNewCat(false);
                  }}
                />
              )}
              <div className="cat-pill-picker">
                <button
                  type="button"
                  className={`cat-pill${!categoryId ? ' active' : ''}`}
                  onClick={() => setCategoryId('')}
                >
                  <span className="cat-pill-dot" style={{ background: 'var(--text-tertiary)' }} />
                  Keine
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={`cat-pill${String(categoryId) === String(cat.id) ? ' active' : ''}`}
                    style={String(categoryId) === String(cat.id) ? { background: `${cat.color || '#007AFF'}22`, borderColor: cat.color || '#007AFF', color: cat.color || '#007AFF' } : {}}
                    onClick={() => setCategoryId(String(cat.id))}
                  >
                    <span className="cat-pill-dot" style={{ background: cat.color || '#007AFF' }} />
                    {cat.name}
                  </button>
                ))}
              </div>
            </div>

            </div>

            <button
              type="button"
              className={`tf-more`}
              onClick={() => setShowMore((v) => !v)}
              aria-expanded={showMore}
            >
              <span className="tf-more-ic"><SlidersHorizontal size={16} /></span>
              <span className="tf-more-text">
                <strong>{showMore ? 'Weniger Optionen' : 'Weitere Optionen'}</strong>
                <small>Erinnerung, Wiederholung, Gruppe, Teilen</small>
              </span>
              <ChevronDown size={18} className="tf-more-chev" />
            </button>

            {showMore && (<>
            <div className="tf-title">Erinnerung &amp; Wiederholung</div>
            <div className="tf-section">
            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label><Bell size={14} /> Erinnerung</label>
              <div className="manual-task-clearable">
                <input
                  type="datetime-local"
                  value={reminderAt}
                  onChange={(e) => setReminderAt(e.target.value)}
                  className="task-edit-input"
                />
                {reminderAt && <button type="button" className="manual-task-clear" onClick={() => setReminderAt('')} aria-label="Erinnerung zurücksetzen" title="Erinnerung zurücksetzen"><X size={15} /></button>}
              </div>
            </div>

            <div className="task-edit-row manual-task-two-col">
              <div className="task-edit-field flex-1" style={{ marginBottom: 0 }}>
                <label>
                  <Repeat size={14} /> Wiederholung
                  {!canRecurring && (
                    <ProBadge />
                  )}
                </label>
                {canRecurring ? (
                  <select
                    value={recurrenceRule}
                    onChange={(e) => {
                      const nextRule = e.target.value;
                      setRecurrenceRule(nextRule);
                      if (!nextRule) setRecurrenceEnd('');
                    }}
                    className="task-edit-input task-edit-select"
                  >
                    {RECURRENCE_OPTIONS.map((item) => (
                      <option key={item.value} value={item.value}>{item.label}</option>
                    ))}
                  </select>
                ) : (
                  <button
                    type="button"
                    className="task-edit-input task-edit-select pro-locked-field"
                    onClick={() => setShowRecurUpgrade(true)}
                  >
                    <span>Keine Wiederholung</span>
                    <span className="pro-locked-field-cta">Freischalten</span>
                  </button>
                )}
              </div>
              <div className="task-edit-field flex-1" style={{ marginBottom: 0 }}>
                <label><Calendar size={14} /> Wiederholen bis</label>
                <div className="manual-task-clearable">
                  <input
                    type="date"
                    value={recurrenceEnd}
                    onChange={(e) => setRecurrenceEnd(e.target.value)}
                    className="task-edit-input"
                    disabled={!recurrenceRule}
                  />
                  {recurrenceEnd && recurrenceRule && <button type="button" className="manual-task-clear" onClick={() => setRecurrenceEnd('')} aria-label="Wiederholungsende zurücksetzen" title="Wiederholungsende zurücksetzen"><X size={15} /></button>}
                </div>
              </div>
            </div>
            {recurrenceRule && !recurrenceEnd && (
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: -4, paddingLeft: 2 }}>
                Ohne Enddatum werden Termine für 5 Jahre erstellt.
              </div>
            )}
            {showRecurUpgrade && (
              <UpgradeModal feature="recurringTasks" onClose={() => setShowRecurUpgrade(false)} />
            )}

            </div>

            <div className="tf-title">Gruppe &amp; Teilen</div>
            <div className="tf-section">
            {!lockedGroupId && (
            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label><UsersRound size={14} /> Gruppe</label>
              <div className="manual-task-stack">
                <div
                  className={`task-edit-shared-item addable tgp-item ${!groupId ? 'selected' : ''}`}
                  onClick={() => setGroupId('')}
                  style={{ cursor: 'pointer' }}
                >
                  <div style={{ width: 32, height: 32, borderRadius: 10, background: 'var(--hover)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-tertiary)' }}>
                    <Plus size={14} style={{ transform: 'rotate(45deg)' }} />
                  </div>
                  <span className="tgp-text"><span className="task-edit-friend-name">Keine Gruppe</span></span>
                  <span className="tgp-check" aria-hidden="true">{(!groupId) && <Check size={13} strokeWidth={3} />}</span>
                </div>
                {groups.map((group) => (
                  <div
                    key={group.id}
                    className={`task-edit-shared-item addable tgp-item ${String(groupId) === String(group.id) ? 'selected' : ''}`}
                    onClick={() => setGroupId(String(group.id))}
                    style={{ cursor: 'pointer' }}
                  >
                    <AvatarBadge
                      name={group.name}
                      color={group.color || '#007AFF'}
                      avatarUrl={group.image_url} group
                      size={32}
                    />
                    <span className="tgp-text">
                      <span className="task-edit-friend-name">{group.name}</span>
                      <span className="tgp-sub">{group.member_count} Mitglieder{(String(groupId) === String(group.id)) ? ' · ausgewählt' : ''}</span>
                    </span>
                    <span className="tgp-check" aria-hidden="true">{(String(groupId) === String(group.id)) && <Check size={13} strokeWidth={3} />}</span>
                  </div>
                ))}
                {groups.length === 0 && (
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Keine Gruppen vorhanden.</div>
                )}
              </div>
            </div>
            )}

            {groupId && (
              <div className="task-edit-field" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Tag size={14} /> Gruppenkategorie
                  <button type="button" onClick={() => setShowNewGroupCat(v => !v)}
                    style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: showNewGroupCat ? 'var(--primary)' : 'var(--text-tertiary)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px' }}>
                    <Plus size={13} />{showNewGroupCat ? 'Abbrechen' : 'Neu'}
                  </button>
                </label>
                {showNewGroupCat && (
                  <InlineCatCreate
                    onCancel={() => setShowNewGroupCat(false)}
                    onSave={async (name, color) => {
                      try {
                        const resp = await api.createGroupCategory(groupId, { name, color });
                        const created = resp?.category || resp;
                        if (created?.id) {
                          setGroupCategoryId(String(created.id));
                          const data = await api.getGroupCategories(groupId);
                          setGroupCategories(Array.isArray(data?.categories) ? data.categories : []);
                        }
                      } catch (err) {
                        useTaskStore.getState().addToast?.(
                          err?.message || 'Kategorie konnte nicht angelegt werden (fehlende Berechtigung?)',
                          'error'
                        );
                      }
                      setShowNewGroupCat(false);
                    }}
                  />
                )}
                <div className="cat-pill-picker">
                  <button
                    type="button"
                    className={`cat-pill${!groupCategoryId ? ' active' : ''}`}
                    onClick={() => setGroupCategoryId('')}
                  >
                    <span className="cat-pill-dot" style={{ background: 'var(--text-tertiary)' }} />
                    Keine
                  </button>
                  {groupCategories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      className={`cat-pill${String(groupCategoryId) === String(cat.id) ? ' active' : ''}`}
                      style={String(groupCategoryId) === String(cat.id) ? { background: `${cat.color || '#8E8E93'}22`, borderColor: cat.color || '#8E8E93', color: cat.color || '#8E8E93' } : {}}
                      onClick={() => setGroupCategoryId(String(cat.id))}
                    >
                      <span className="cat-pill-dot" style={{ background: cat.color || '#8E8E93' }} />
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {groupId && subgroups.length > 0 && (
              <div className="task-edit-field" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <UsersRound size={14} /> Untergruppe
                </label>
                <div className="cat-pill-picker">
                  <button
                    type="button"
                    className={`cat-pill${!subgroupId ? ' active' : ''}`}
                    onClick={() => setSubgroupId('')}
                  >
                    <span className="cat-pill-dot" style={{ background: 'var(--text-tertiary)' }} />
                    Keine
                  </button>
                  {subgroups.map((sg) => (
                    <button
                      key={sg.id}
                      type="button"
                      className={`cat-pill${String(subgroupId) === String(sg.id) ? ' active' : ''}`}
                      style={String(subgroupId) === String(sg.id) ? { background: `${sg.color || '#007AFF'}22`, borderColor: sg.color || '#007AFF', color: sg.color || '#007AFF' } : {}}
                      onClick={() => setSubgroupId(String(sg.id))}
                    >
                      <span className="cat-pill-dot" style={{ background: sg.color || '#007AFF' }} />
                      {sg.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Abstimmung geht auch ohne Gruppe (Freigaben, Gaeste per Link) */}
            <div className="task-edit-field" style={{ marginBottom: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
                <ThumbsUp size={14} style={{ color: '#1f8a47' }} />
                <span style={{ flex: 1 }}>Abstimmung (Zu-/Absage) aktivieren</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enableGroupRsvp}
                  className={`manual-task-allday-btn${enableGroupRsvp ? ' on' : ''}`}
                  onClick={() => setEnableGroupRsvp((v) => !v)}
                />
              </label>
            </div>

            {(
              <div className="task-edit-field" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
                  <ListChecks size={14} style={{ color: '#b45309' }} />
                  <span style={{ flex: 1 }}>Aufgaben (z. B. Mitbringliste) aktivieren</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enableEventItems}
                    className={`manual-task-allday-btn${enableEventItems ? ' on' : ''}`}
                    onClick={() => setEnableEventItems((v) => !v)}
                  />
                </label>
                {enableEventItems && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none', fontSize: '0.9em', color: 'var(--text-secondary)', paddingLeft: 22, marginTop: 8 }}>
                    <span style={{ flex: 1 }}>Teilnehmer dürfen Aufgaben ergänzen</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={itemsAllowAdd}
                      className={`manual-task-allday-btn${itemsAllowAdd ? ' on' : ''}`}
                      onClick={() => setItemsAllowAdd((v) => !v)}
                    />
                  </label>
                )}
              </div>
            )}

            {(
              <div className="task-edit-field" style={{ marginBottom: 0 }}>
                <EventPollSettingsFields value={pollSettings} onChange={setPollSettings} withOptions />
              </div>
            )}

            {/* Teilen & Berechtigungen nur wenn KEINE Gruppe ausgewählt */}
            {!groupId && <div className="task-edit-sharing" style={{ marginTop: 2 }}>
              <button
                type="button"
                className="task-edit-sharing-toggle"
                onClick={() => setShowSharing(!showSharing)}
              >
                <div className="task-edit-sharing-toggle-left">
                  <Users size={16} />
                  <span>Teilen & Berechtigungen</span>
                  {permissions.length > 0 && (
                    <span className="task-edit-sharing-count">{permissions.length}</span>
                  )}
                </div>
                <ChevronDown size={16} className={`task-edit-chevron ${showSharing ? 'open' : ''}`} />
              </button>

              <AnimatePresence>
                {showSharing && (
                  <motion.div
                    className="task-edit-sharing-content"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                  >
                    <div className="task-edit-visibility-pills">
                      {VISIBILITY_OPTIONS.map((option) => {
                        const Icon = option.icon;
                        const isActive = visibility === option.value;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            className={`task-edit-pill ${isActive ? 'active' : ''}`}
                            style={isActive ? { background: option.color, color: '#fff' } : {}}
                            onClick={() => {
                              setVisibility(option.value);
                              if (option.value !== 'selected_users') setPermissions([]);
                            }}
                          >
                            <Icon size={14} /> {option.label}
                          </button>
                        );
                      })}
                    </div>

                    {visibility === 'selected_users' && (
                      <div className="task-edit-friends-section">
                        {permissions.length > 0 && (
                          <div className="task-edit-shared-list">
                            <div className="task-edit-shared-label">Geteilt mit:</div>
                            {permissions.map((permission) => (
                              <div key={permission.user_id} className="task-edit-shared-item">
                                <div className="task-edit-friend-avatar">
                                  <AvatarBadge
                                    name={permission.name}
                                    color={permission.avatar_color || '#007AFF'}
                                    avatarUrl={permission.avatar_url}
                                    size={28}
                                  />
                                </div>
                                <span className="task-edit-friend-name">{permission.name}</span>
                                <div className="task-edit-friend-controls">
                                  <button
                                    type="button"
                                    className={`task-edit-perm-btn ${permission.can_edit ? 'active' : ''}`}
                                    onClick={() => toggleFriendPermission(permission.user_id, permission.name, permission.avatar_color, permission.avatar_url, 'toggle_edit')}
                                  >
                                    {permission.can_edit ? <Edit3 size={12} /> : <Eye size={12} />}
                                    {permission.can_edit ? 'Bearbeiten' : 'Lesen'}
                                  </button>
                                  <button
                                    type="button"
                                    className="task-edit-perm-btn remove"
                                    onClick={() => toggleFriendPermission(permission.user_id, null, null, null, 'remove')}
                                  >
                                    <X size={12} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {friends.length > 0 && (
                          <div className="task-edit-add-friends">
                            <div className="task-edit-shared-label">Freund hinzufügen:</div>
                            {friends
                              .filter((friend) => !permissions.find((permission) => permission.user_id === friend.friend_user_id))
                              .map((friend) => (
                                <div key={friend.friend_user_id} className="task-edit-shared-item addable">
                                  <div className="task-edit-friend-avatar">
                                    <AvatarBadge
                                      name={friend.name}
                                      color={friend.avatar_color || '#007AFF'}
                                      avatarUrl={friend.avatar_url}
                                      size={28}
                                    />
                                  </div>
                                  <span className="task-edit-friend-name">{friend.name}</span>
                                  <button
                                    type="button"
                                    className="task-edit-perm-btn add"
                                    onClick={() => toggleFriendPermission(friend.friend_user_id, friend.name, friend.avatar_color, friend.avatar_url, 'add')}
                                  >
                                    + Hinzufügen
                                  </button>
                                </div>
                              ))}
                          </div>
                        )}

                        {friends.length === 0 && (
                          <div className="task-edit-no-friends">
                            Noch keine Freunde. Füge zuerst Freunde hinzu, um einzelne Personen auszuwählen.
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>}

            {/* Teams Meeting Toggle (events only) */}
            {taskType === 'event' && (
              <div className="task-edit-field" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
                  <Video size={14} style={{ color: '#5558a8' }} />
                  <span style={{ flex: 1 }}>Teams-Meeting erstellen</span>
                  {teamsConnected === false && (
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Profil → Microsoft verbinden</span>
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={addTeamsMeeting}
                    disabled={teamsConnected === false}
                    className={`manual-task-allday-btn${addTeamsMeeting ? ' on' : ''}`}
                    style={teamsConnected === false ? { opacity: 0.4 } : {}}
                    onClick={() => teamsConnected !== false && setAddTeamsMeeting((v) => !v)}
                  />
                </label>
              </div>
            )}

            </div>
            </>)}

            <div className="tf-actions" style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="task-edit-cancel"
                onClick={() => {
                  resetForm();
                  if (embedded) {
                    onCancel?.();
                  } else {
                    setIsOpen(false);
                  }
                }}
              >
                Abbrechen
              </button>
              <button
                type="submit"
                className="task-edit-save"
                disabled={!title.trim() || saving}
              >
                <Save size={16} />
                {saving ? 'Erstellen...' : (submitLabel || 'Erstellen')}
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  );
}
