import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { Bell, BellRing, X, Clock, Users, CheckCircle2, Sparkles, Settings, ArrowLeft, RefreshCw, AlertCircle, Wifi, WifiOff, MessageCircle, Flag } from 'lucide-react';
import { useNotificationStore } from '../store/notificationStore';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';

const TYPE_CONFIG = {
  reminder: { icon: Clock, color: '#FF9500' },
  reminder_created: { icon: Clock, color: '#FFB340' },
  daily_tasks: { icon: CheckCircle2, color: '#007AFF' },
  engagement: { icon: Sparkles, color: '#AF52DE' },
  team_task: { icon: Users, color: '#5856D6' },
  team_task_created: { icon: Users, color: '#5856D6' },
  task_completed: { icon: CheckCircle2, color: '#34C759' },
  group_message: { icon: Users, color: '#2F80ED' },
  task_comment: { icon: MessageCircle, color: '#34AADC' },
  content_report: { icon: Flag, color: '#FF3B30' },
  test: { icon: Bell, color: '#34C759' },
};

const SETTINGS_CONFIG = [
  { key: 'reminder', icon: Clock, color: '#FF9500', label: 'Erinnerungen', desc: 'Termin-Erinnerung (5 Std. vorher) und Erinnerung geplant', prefKeys: ['reminder'] },
  { key: 'group_activity', icon: Users, color: '#2F80ED', label: 'Gruppen-Benachrichtigungen', desc: 'Neue Gruppenaufgaben, Kommentare und Gruppennachrichten', prefKeys: ['team_task', 'group_message'] },
  { key: 'daily_tasks', icon: CheckCircle2, color: '#007AFF', label: 'Tägliche Zusammenfassung', desc: 'Offene Aufgaben am Abend', prefKeys: ['daily_tasks'] },
  { key: 'engagement', icon: Sparkles, color: '#AF52DE', label: 'Motivations-Tipps', desc: 'Nach längerer Inaktivität', prefKeys: ['engagement'] },
];

function getTarget(notification) {
  const { type, task_id, group_id, ref_id } = notification;
  // Gemeldete Chat-Nachricht (an Gruppen-Admins): direkt zur Nachricht im Chat.
  if (type === 'content_report' && group_id) {
    return `/app/chat?group=${group_id}${ref_id ? `&msg=${ref_id}` : ''}`;
  }
  // Neue Gruppen-Aufgaben/Termine: direkt den Eintrag öffnen (nicht die Gruppe).
  if ((type === 'team_task' || type === 'team_task_created') && task_id) {
    return `/app/calendar?task=${task_id}`;
  }
  if (type === 'group_message' || type === 'team_task' || type === 'team_task_created') {
    return group_id ? `/app/groups?group=${group_id}` : '/app/groups';
  }
  if (type === 'task_completed') {
    if (group_id) return `/app/groups?group=${group_id}`;
    if (task_id) return `/app/calendar?task=${task_id}`;
    return '/app/calendar';
  }
  if (task_id) return `/app/calendar?task=${task_id}`;
  if (type === 'reminder' || type === 'reminder_created') return '/app/calendar';
  if (type === 'daily_tasks') return '/app/calendar';
  return '/app/calendar';
}

export default function NotificationBell() {
  const {
    permission, subscribed, notifications, prefs, loading,
    subscribe, unsubscribe, fetchLog, checkStatus, updatePref, updatePrefsBatch,
    deleteNotification, clearAllNotifications, markAsSeen, getUnseenNotifications
  } = useNotificationStore();

  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState('list');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pos, setPos] = useState(null);
  // Mobile = Bottom-Sheet. Schon beim ersten Render korrekt bestimmen, damit
  // das Panel mit dem richtigen initial/animate mountet (sonst bleibt es beim
  // ersten Öffnen unsichtbar — nur der Backdrop war zu sehen).
  const [isSheet, setIsSheet] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1024px)').matches
  );
  const dragControls = useDragControls();
  const ref = useRef(null);
  const dropdownRef = useRef(null);
  const pollRef = useRef(null);
  // Track previous `open` so we only mark-as-seen on a true close transition
  // (verhindert, dass beim initialen Mount alles direkt als gesehen markiert wird).
  const prevOpenRef = useRef(false);

  const startPolling = useCallback((fast = false) => {
    if (pollRef.current) clearInterval(pollRef.current);
    // Polls als `silent` markieren — kein Loading-Flag, kein Skeleton-Flash.
    // Datenverkehr sparen (Supabase-Egress):
    //  • Panel offen      → alle 8 s
    //  • App im Hintergrund → gar nicht (beim Zurückkehren wird sofort geladen)
    //  • Realtime aktiv   → höchstens alle 60 s, sonst alle 20 s
    let lastTick = Date.now();
    pollRef.current = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const minGap = fast ? 8000 : (window.__beequRealtimeActive ? 60000 : 20000);
      if (Date.now() - lastTick < minGap - 500) return;
      lastTick = Date.now();
      fetchLog({ silent: true });
    }, fast ? 8000 : 10000);
  }, [fetchLog]);

  // Beim Zurückkehren in die App sofort einmal aktualisieren.
  useEffect(() => {
    const onVisible = () => {
      if (typeof document !== 'undefined' && !document.hidden) fetchLog({ silent: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [fetchLog]);

  useEffect(() => {
    checkStatus();
    fetchLog();
    startPolling(false);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [checkStatus, fetchLog, startPolling]);

  useEffect(() => {
    if (open) { fetchLog(); startPolling(true); }
    else startPolling(false);
  }, [open, fetchLog, startPolling]);

  useEffect(() => {
    // Nur markieren, wenn das Panel tatsaechlich von "offen" -> "zu" wechselt.
    // Beim initialen Mount (prev=false, open=false) passiert nichts.
    if (prevOpenRef.current && !open && notifications.length > 0) {
      markAsSeen();
    }
    prevOpenRef.current = open;
  }, [open, notifications.length, markAsSeen]);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      const inBell = ref.current && ref.current.contains(e.target);
      const inDropdown = dropdownRef.current && dropdownRef.current.contains(e.target);
      if (!inBell && !inDropdown) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    document.addEventListener('touchstart', handler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('touchstart', handler);
    };
  }, [open]);

  // Portal-Position: relativ zur Bell-Position berechnen (Mobile/Tablet/Desktop)
  useLayoutEffect(() => {
    if (!open || !ref.current) { setPos(null); return; }
    const compute = () => {
      const bellEl = ref.current?.querySelector('.notif-bell') || ref.current;
      if (!bellEl) return;
      const rect = bellEl.getBoundingClientRect();
      const isMobile = window.matchMedia('(max-width: 1024px)').matches;
      setIsSheet(isMobile);
      if (isMobile) {
        setPos({}); // Position kommt per CSS (Bottom-Sheet)
      } else if (ref.current.closest('.sidebar-notif-row')) {
        setPos({ top: rect.top, left: rect.right + 8 });
      } else {
        setPos({ top: rect.bottom + 8, right: Math.max(8, window.innerWidth - rect.right) });
      }
    };
    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute, true);
    };
  }, [open]);

  const handleToggle = () => {
    // Glocke öffnet NUR das Panel — kein automatisches subscribe()/Permission-
    // Request mehr. In der nativen App ist die Web-permission dauerhaft 'denied',
    // wodurch hier sonst bei JEDEM Öffnen PushNotifications.register() (Beta-
    // Plugin) erneut gefeuert wurde — das konnte die App zum Absturz bringen.
    // Das Abo passiert jetzt ausschließlich über den expliziten Schalter in den
    // Einstellungen (handleSubscribeClick).
    setOpen(v => !v);
    if (!open) setView('list');
  };

  const handleNotifClick = (notification) => {
    navigate(getTarget(notification));
    setOpen(false);
  };

  const handleDeleteNotification = (id) => deleteNotification(id);
  const handleClearAll = () => clearAllNotifications();
  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    await fetchLog();
    setTimeout(() => setIsRefreshing(false), 600);
  };
  const handleSubscribeClick = async () => {
    const ok = await subscribe();
    if (ok) {
      const token = localStorage.getItem('token');
      if (token && navigator.serviceWorker?.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'SET_AUTH_TOKEN', token });
      }
    }
  };
  const handleToggleSetting = async (setting) => {
    const prefKeys = Array.isArray(setting.prefKeys) ? setting.prefKeys : [setting.key];
    const isEnabled = prefKeys.every(k => prefs[k] !== false);
    if (prefKeys.length === 1) { await updatePref(prefKeys[0], !isEnabled); return; }
    const patch = {};
    for (const k of prefKeys) patch[k] = !isEnabled;
    await updatePrefsBatch(patch);
  };

  const unseenCount = getUnseenNotifications().length;
  const sortedNotifications = [...(notifications || [])].sort((a, b) => new Date(b.sent_at) - new Date(a.sent_at));
  // In der nativen Capacitor-App (Android/iOS) kommt Push ueber FCM/APNs, NICHT
  // ueber die Web-Notification-API. Dort ist Notification.permission in der
  // WebView immer 'denied' — das darf hier NICHT als "Blockiert / im Browser
  // erlauben" interpretiert werden. Der Status ergibt sich nativ aus `subscribed`
  // (OS-Berechtigung + registrierter FCM-Token).
  const isNativeApp = typeof window !== 'undefined' && !!window.Capacitor
    && (typeof window.Capacitor.isNativePlatform === 'function'
      ? window.Capacitor.isNativePlatform()
      : ['android', 'ios'].includes(window.Capacitor.getPlatform?.()));
  const pushBlocked = !isNativeApp && permission === 'denied';
  const pushStatus = pushBlocked
    ? { ok: false, label: 'Blockiert', color: '#FF3B30' }
    : subscribed ? { ok: true, label: 'Aktiv', color: '#34C759' }
    : { ok: false, label: 'Nicht aktiviert', color: '#FF9500' };

  return (
    <div className="notif-wrap" ref={ref} style={{ position: 'relative' }}>
      <button className="notif-bell" onClick={handleToggle} aria-label="Benachrichtigungen">
        {unseenCount > 0 ? <BellRing size={20} /> : <Bell size={20} />}
        {unseenCount > 0 && <span className="notif-badge">{unseenCount > 9 ? '9+' : unseenCount}</span>}
      </button>

      {createPortal(
      <AnimatePresence>
        {/* Backdrop und Panel müssen DIREKTE Kinder von AnimatePresence sein
            (kein umschließendes Fragment) — sonst mountet/animiert das Panel
            sporadisch nicht und es bleibt nur der Backdrop sichtbar. */}
        {open && (
          /* Abdunkelnder Backdrop (nur Mobile sichtbar) — Tipp schließt */
          <motion.div
            key="notif-backdrop"
            className="notif-backdrop"
            onClick={() => setOpen(false)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          />
        )}
        {open && (
          <motion.div
            key="notif-dropdown"
            className={`notif-dropdown${isSheet ? ' notif-sheet' : ''}`}
            ref={dropdownRef}
            style={pos ? { top: pos.top, left: pos.left, right: pos.right } : undefined}
            initial={isSheet ? { y: '100%', opacity: 1 } : { opacity: 0, y: -8, scale: 0.95 }}
            animate={isSheet ? { y: 0, opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={isSheet ? { y: '100%', opacity: 1 } : { opacity: 0, y: -8, scale: 0.95 }}
            transition={isSheet
              ? { type: 'tween', duration: 0.26, ease: [0.22, 0.61, 0.36, 1] }
              : { duration: 0.15 }}
            drag={isSheet ? 'y' : false}
            dragListener={false}
            dragControls={dragControls}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_e, info) => {
              if (info.offset.y > 110 || info.velocity.y > 600) setOpen(false);
            }}
          >
            {/* Header — auf dem Sheet zugleich Greif-/Wischbereich zum
                Schließen (Buttons ausgenommen, Liste bleibt scrollbar). */}
            <div
              className="notif-header"
              onPointerDown={(e) => {
                if (isSheet && !e.target.closest('button')) dragControls.start(e);
              }}
              style={isSheet ? { touchAction: 'none', cursor: 'grab' } : undefined}
            >
              {view === 'settings' && (
                <button className="notif-back" onClick={() => setView('list')}><ArrowLeft size={16} /></button>
              )}
              <span className="notif-title">{view === 'settings' ? 'Einstellungen' : 'Benachrichtigungen'}</span>
              <div style={{ display: 'flex', gap: 4, marginLeft: 'auto', alignItems: 'center' }}>
                {view === 'list' && (
                  <>
                    <button className="notif-clear-all" onClick={handleClearAll} disabled={sortedNotifications.length === 0}>Alle löschen</button>
                    <button className="notif-settings-btn" onClick={handleManualRefresh} style={{ opacity: isRefreshing ? 0.5 : 1 }}>
                      <RefreshCw size={15} style={{ animation: isRefreshing ? 'spin 0.6s linear infinite' : 'none' }} />
                    </button>
                    <button className="notif-settings-btn" onClick={() => setView('settings')}><Settings size={16} /></button>
                  </>
                )}
                <button className="notif-close" onClick={() => setOpen(false)}><X size={16} /></button>
              </div>
            </div>

            {/* Settings */}
            {view === 'settings' && (
              <div className="notif-settings">
                <div className="notif-status-banner" style={{ background: pushStatus.ok ? '#34C75915' : '#FF950015', border: `1px solid ${pushStatus.ok ? '#34C75940' : '#FF950040'}`, borderRadius: 10, padding: '10px 12px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {pushStatus.ok ? <Wifi size={16} style={{ color: '#34C759', flexShrink: 0 }} /> : <WifiOff size={16} style={{ color: '#FF9500', flexShrink: 0 }} />}
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: pushStatus.color }}>{pushStatus.label}</div>
                    {!pushStatus.ok && !pushBlocked && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>Aktiviere Push um Benachrichtigungen bei geschlossener App zu erhalten</div>}
                    {pushBlocked && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>In Browser-Einstellungen für diese Seite erlauben</div>}
                  </div>
                </div>
                <div className="notif-master">
                  <div className="notif-master-info">
                    <BellRing size={18} />
                    <div>
                      <div className="notif-master-label">Push-Benachrichtigungen</div>
                      <div className="notif-master-desc">{subscribed ? 'Aktiv auf diesem Gerät' : 'Nicht aktiviert'}</div>
                    </div>
                  </div>
                  <button className={`notif-toggle-master ${subscribed ? 'active' : ''}`} onClick={() => subscribed ? unsubscribe() : handleSubscribeClick()} disabled={pushBlocked}>
                    <span className="notif-toggle-knob" />
                  </button>
                </div>
                <div className="notif-types-label">Benachrichtigungstypen</div>
                {SETTINGS_CONFIG.map(cfg => {
                  const Icon = cfg.icon;
                  const prefKeys = Array.isArray(cfg.prefKeys) ? cfg.prefKeys : [cfg.key];
                  const enabled = prefKeys.every(k => prefs[k] !== false);
                  return (
                    <div key={cfg.key} className={`notif-type-row ${!subscribed ? 'disabled' : ''}`}>
                      <div className="notif-type-icon" style={{ background: `${cfg.color}15`, color: cfg.color }}><Icon size={16} /></div>
                      <div className="notif-type-info">
                        <div className="notif-type-name">{cfg.label}</div>
                        <div className="notif-type-desc">{cfg.desc}</div>
                      </div>
                      <button className={`notif-toggle ${enabled ? 'active' : ''}`} disabled={!subscribed} onClick={() => handleToggleSetting(cfg)}>
                        <span className="notif-toggle-knob" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* List */}
            {view === 'list' && (
              <>
                {!subscribed && (
                  <div className="notif-perm" style={{ background: 'linear-gradient(135deg, #FF950010, #FF600010)', border: '1px solid #FF950030', borderRadius: 12, margin: '0 12px 8px', padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <AlertCircle size={18} style={{ color: '#FF9500', flexShrink: 0 }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Push nicht aktiviert</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>Ohne Push bekommst du keine Benachrichtigungen bei geschlossener App</div>
                      <button className="notif-perm-btn" onClick={handleSubscribeClick} style={{ fontSize: 12, padding: '5px 12px' }}>Push jetzt aktivieren</button>
                    </div>
                  </div>
                )}
                <div className="notif-list">
                  {loading && sortedNotifications.length === 0 ? (
                    <div className="notif-empty"><RefreshCw size={24} strokeWidth={1.5} style={{ animation: 'spin 1s linear infinite', opacity: 0.5 }} /><span>Laden…</span></div>
                  ) : sortedNotifications.length === 0 ? (
                    <div className="notif-empty"><Bell size={28} strokeWidth={1.5} /><span>Keine Benachrichtigungen</span></div>
                  ) : sortedNotifications.map(n => {
                    const config = TYPE_CONFIG[n.type] || TYPE_CONFIG.reminder;
                    const Icon = config.icon;
                    const isUnseen = new Date(n.sent_at).getTime() > (useNotificationStore.getState().lastSeenAt || 0);
                    return (
                      <div
                        key={n.id}
                        className={`notif-item ${isUnseen ? 'notif-item-unseen' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={(e) => { e.stopPropagation(); handleNotifClick(n); }}
                      >
                        <div className="notif-item-icon" style={{ background: `${config.color}15`, color: config.color }}><Icon size={16} /></div>
                        <div className="notif-item-body">
                          <div className="notif-item-title" style={{ fontSize: 12, fontWeight: 600, marginBottom: 2 }}>{n.title}</div>
                          <div className="notif-item-text">{n.body}</div>
                          <div className="notif-item-time">{formatDistanceToNow(parseISO(n.sent_at), { addSuffix: true, locale: de })}</div>
                        </div>
                        <button
                          className="notif-item-delete"
                          aria-label="Benachrichtigung löschen"
                          onMouseDown={e => { e.stopPropagation(); handleDeleteNotification(n.id); }}
                        >
                          <X size={12} />
                        </button>
                        {isUnseen && <div className="notif-unseen-dot" />}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>,
      document.body
      )}
    </div>
  );
}
