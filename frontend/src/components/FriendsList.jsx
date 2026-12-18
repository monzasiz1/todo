import { useState, useEffect, useRef, useCallback } from 'react';
import { lockScroll, unlockScroll } from '../utils/scrollLock';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { UserPlus, UserCheck, UserX, Copy, Check, X, Mail, Hash, Users, Clock, Trash2, Eye, ChevronLeft, CheckCircle2, BarChart2, Lock, Target, Flame, TrendingUp, Calendar, Award, Star } from 'lucide-react';
import { useFriendsStore } from '../store/friendsStore';
import { api } from '../utils/api';
import AvatarBadge from './AvatarBadge';

export default function FriendsList({ onClose }) {
  const { friends, pending, loading, fetchFriends, inviteFriend, acceptFriend, declineFriend, removeFriend, redeemInviteCode } = useFriendsStore();
  const [tab, setTab] = useState('friends');
  const [email, setEmail] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [message, setMessage] = useState(null);
  const [sending, setSending] = useState(false);
  const [viewProfile, setViewProfile] = useState(null); // { loading, data, error }
  const [confirmRemove, setConfirmRemove] = useState(null); // friend.id, das gerade bestaetigt wird

  const openFriendProfile = async (friend) => {
    setViewProfile({ loading: true, friend });
    try {
      const data = await api.getFriendProfile(friend.friend_user_id);
      setViewProfile({ loading: false, friend, data });
    } catch (err) {
      setViewProfile({ loading: false, friend, error: err.message });
    }
  };

  useEffect(() => { fetchFriends(); }, []);
  useEffect(() => { lockScroll(); return () => unlockScroll(); }, []);

  // Zentraler Toast-Timer mit Cleanup beim Unmount, damit setState nicht
  // auf einer unmounted Komponente landet.
  const toastTimerRef = useRef(null);
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);
  const showMessage = useCallback((msg) => {
    setMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setMessage(null);
    }, 3000);
  }, []);

  const handleInvite = async (e) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSending(true);
    const result = await inviteFriend(email.trim());
    setSending(false);
    if (result.success) {
      showMessage({ type: 'success', text: 'Einladung gesendet!' });
      setEmail('');
    } else {
      showMessage({ type: 'error', text: result.error || 'Fehler beim Einladen' });
    }
  };

  const handleRedeemCode = async (e) => {
    e.preventDefault();
    if (!inviteCode.trim()) return;
    setSending(true);
    const result = await redeemInviteCode(inviteCode.trim());
    setSending(false);
    if (result.success) {
      showMessage({ type: 'success', text: 'Einladung angenommen!' });
      setInviteCode('');
    } else {
      showMessage({ type: 'error', text: result.error || 'Ungültiger Code' });
    }
  };

  const incomingPending = pending.filter(p => p.direction === 'incoming');
  const outgoingPending = pending.filter(p => p.direction === 'outgoing');

  const friendsPanel = createPortal(
    <motion.div
      className="friends-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <motion.div
        className="friends-panel"
        initial={{ x: 300, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 300, opacity: 0 }}
        transition={{ type: 'spring', damping: 25 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="friends-header">
          <h2><Users size={20} /> Freunde</h2>
          <button className="friends-close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="friends-tabs">
          <button
            className={`friends-tab ${tab === 'friends' ? 'active' : ''}`}
            onClick={() => setTab('friends')}
          >
            <UserCheck size={16} />
            Freunde ({friends.length})
          </button>
          <button
            className={`friends-tab ${tab === 'pending' ? 'active' : ''}`}
            onClick={() => setTab('pending')}
          >
            <Clock size={16} />
            Anfragen {incomingPending.length > 0 && <span className="friends-badge">{incomingPending.length}</span>}
          </button>
          <button
            className={`friends-tab ${tab === 'invite' ? 'active' : ''}`}
            onClick={() => setTab('invite')}
          >
            <UserPlus size={16} />
            Einladen
          </button>
        </div>

        <AnimatePresence mode="wait">
          {message && (
            <motion.div
              className={`friends-message ${message.type}`}
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
            >
              {message.text}
            </motion.div>
          )}
        </AnimatePresence>

        <div className="friends-content">
          {tab === 'friends' && (
            <div className="friends-list">
              {friends.length === 0 ? (
                <div className="friends-empty">
                  <div className="friends-empty-icon"><Users size={26} /></div>
                  <p>Noch keine Freunde</p>
                  <span>Lade Freunde ein, um Termine und Aufgaben miteinander zu teilen.</span>
                  <button type="button" className="friends-empty-cta" onClick={() => setTab('invite')}>
                    <UserPlus size={15} /> Freunde einladen
                  </button>
                </div>
              ) : (
                <>
                  <div className="friends-section-label">Deine Freunde · {friends.length}</div>
                  {friends.map((friend) => (
                    <motion.div
                      key={friend.id}
                      className="friend-card"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      layout
                    >
                      <button
                        type="button"
                        className="friend-main"
                        onClick={() => openFriendProfile(friend)}
                        title="Profil ansehen"
                      >
                        <AvatarBadge
                          className="friend-avatar"
                          name={friend.name}
                          color={friend.avatar_color || '#007AFF'}
                          avatarUrl={friend.avatar_url}
                          size={44}
                        />
                        <span className="friend-info">
                          <span className="friend-name">{friend.name}</span>
                          <span className="friend-email">{friend.email}</span>
                        </span>
                      </button>
                      {confirmRemove === friend.id ? (
                        <div className="friend-remove-confirm">
                          <button
                            type="button"
                            className="friend-remove-yes"
                            onClick={() => { setConfirmRemove(null); removeFriend(friend.id); }}
                          >
                            Entfernen
                          </button>
                          <button
                            type="button"
                            className="friend-action-btn"
                            onClick={() => setConfirmRemove(null)}
                            title="Abbrechen"
                          >
                            <X size={15} />
                          </button>
                        </div>
                      ) : (
                        <div className="friend-actions">
                          <button
                            type="button"
                            className="friend-action-btn"
                            onClick={() => openFriendProfile(friend)}
                            title="Profil ansehen"
                          >
                            <Eye size={16} />
                          </button>
                          <button
                            type="button"
                            className="friend-action-btn danger"
                            onClick={() => setConfirmRemove(friend.id)}
                            title="Entfernen"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      )}
                    </motion.div>
                  ))}
                </>
              )}
            </div>
          )}

          {tab === 'pending' && (
            <div className="friends-list">
              {incomingPending.length > 0 && (
                <>
                  <div className="friends-section-label">Eingehend · {incomingPending.length}</div>
                  {incomingPending.map((req) => (
                    <motion.div
                      key={req.id}
                      className="friend-card pending"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                    >
                      <AvatarBadge
                        className="friend-avatar"
                        name={req.name}
                        color={req.avatar_color || '#FF9500'}
                        avatarUrl={req.avatar_url}
                        size={42}
                      />
                      <div className="friend-info">
                        <span className="friend-name">{req.name}</span>
                        <span className="friend-email">möchte mit dir befreundet sein</span>
                      </div>
                      <div className="friend-actions">
                        <button
                          className="friend-action-btn success"
                          onClick={() => acceptFriend(req.id)}
                          title="Annehmen"
                        >
                          <Check size={16} />
                        </button>
                        <button
                          className="friend-action-btn danger"
                          onClick={() => declineFriend(req.id)}
                          title="Ablehnen"
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </motion.div>
                  ))}
                </>
              )}
              {outgoingPending.length > 0 && (
                <>
                  <div className="friends-section-label">Gesendet · {outgoingPending.length}</div>
                  {outgoingPending.map((req) => (
                    <motion.div
                      key={req.id}
                      className="friend-card outgoing"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                    >
                      <AvatarBadge
                        className="friend-avatar"
                        name={req.name}
                        color="#8E8E93"
                        avatarUrl={req.avatar_url}
                        size={42}
                      />
                      <div className="friend-info">
                        <span className="friend-name">{req.name}</span>
                        <span className="friend-email">{req.email}</span>
                      </div>
                      <span className="friend-status-label">Ausstehend</span>
                    </motion.div>
                  ))}
                </>
              )}
              {pending.length === 0 && (
                <div className="friends-empty">
                  <div className="friends-empty-icon"><Clock size={26} /></div>
                  <p>Keine offenen Anfragen</p>
                  <span>Wenn dir jemand eine Freundschaftsanfrage schickt, erscheint sie hier.</span>
                  <button type="button" className="friends-empty-cta" onClick={() => setTab('invite')}>
                    <UserPlus size={15} /> Freunde einladen
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'invite' && (
            <div className="friends-invite">
              <form onSubmit={handleInvite} className="invite-form">
                <div className="invite-form-label">
                  <Mail size={16} /> Per E-Mail einladen
                </div>
                <div className="invite-input-group">
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="freund@email.de"
                    className="invite-input"
                  />
                  <button type="submit" className="invite-btn" disabled={sending || !email.trim()}>
                    {sending ? '...' : 'Einladen'}
                  </button>
                </div>
              </form>

              <div className="invite-divider">
                <span>oder</span>
              </div>

              <form onSubmit={handleRedeemCode} className="invite-form">
                <div className="invite-form-label">
                  <Hash size={16} /> Einladungscode einlösen
                </div>
                <div className="invite-input-group">
                  <input
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="CODE123"
                    className="invite-input"
                    style={{ textTransform: 'uppercase', letterSpacing: '2px' }}
                  />
                  <button type="submit" className="invite-btn" disabled={sending || !inviteCode.trim()}>
                    {sending ? '...' : 'Einlösen'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>,
    document.body
  );

  const profileModal = viewProfile ? createPortal(
    <motion.div
      className="friend-profile-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => setViewProfile(null)}
    >
      <motion.div
        className="friend-profile-modal"
        initial={{ scale: 0.92, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.92, opacity: 0 }}
        transition={{ type: 'spring', damping: 22 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="friend-profile-header">
          <button className="friend-profile-back" onClick={() => setViewProfile(null)}>
            <ChevronLeft size={20} />
          </button>
          <div className="friend-profile-title">Profil</div>
        </div>

        {viewProfile.loading && (
          <div className="friend-profile-loading">
            <div className="friend-profile-spinner" />
          </div>
        )}

        {viewProfile.error && (
          <div className="friend-profile-error">
            <Lock size={32} strokeWidth={1.5} />
            <p>Profil nicht sichtbar</p>
            <span>
              {/privat/i.test(viewProfile.error || '')
                ? `${viewProfile.friend?.name || 'Diese Person'} hat das Profil auf privat gestellt.`
                : (viewProfile.error || 'Profil konnte nicht geladen werden.')}
            </span>
          </div>
        )}

        {viewProfile.data && (() => {
          const d = viewProfile.data;
          const memberSince = new Date(d.user.member_since).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
          const rate = d.stats.completion_rate;
          const circumference = 2 * Math.PI * 44;
          return (
            <div className="friend-profile-body">
              {/* Hero */}
              <div className="friend-profile-hero">
                <AvatarBadge
                  name={d.user.name}
                  color={d.user.avatar_color || '#007AFF'}
                  avatarUrl={d.user.avatar_url}
                  size={80}
                />
                <div className="friend-profile-name">{d.user.name}</div>
                {d.user.bio && <div className="friend-profile-bio">{d.user.bio}</div>}
                <div className="friend-profile-since">
                  <Calendar size={12} /> Dabei seit {memberSince}
                </div>
              </div>

              {/* Stats Grid */}
              <div className="friend-profile-stats-grid">
                <div className="friend-profile-stat-card">
                  <div className="friend-profile-stat-icon" style={{ background: 'rgba(0,122,255,0.1)', color: '#007AFF' }}><Target size={18} /></div>
                  <div className="friend-profile-stat-value">{d.stats.total_tasks}</div>
                  <div className="friend-profile-stat-label">Gesamt</div>
                </div>
                <div className="friend-profile-stat-card">
                  <div className="friend-profile-stat-icon" style={{ background: 'rgba(52,199,89,0.1)', color: '#34C759' }}><CheckCircle2 size={18} /></div>
                  <div className="friend-profile-stat-value">{d.stats.completed_tasks}</div>
                  <div className="friend-profile-stat-label">Erledigt</div>
                </div>
                <div className="friend-profile-stat-card">
                  <div className="friend-profile-stat-icon" style={{ background: 'rgba(255,149,0,0.1)', color: '#FF9500' }}><Flame size={18} /></div>
                  <div className="friend-profile-stat-value">{d.stats.streak}</div>
                  <div className="friend-profile-stat-label">Streak</div>
                </div>
                <div className="friend-profile-stat-card">
                  <div className="friend-profile-stat-icon" style={{ background: 'rgba(88,86,214,0.1)', color: '#5856D6' }}><TrendingUp size={18} /></div>
                  <div className="friend-profile-stat-value">{rate}%</div>
                  <div className="friend-profile-stat-label">Quote</div>
                </div>
              </div>

              {/* Progress Ring */}
              <div className="friend-profile-progress">
                <div className="friend-profile-ring-wrap">
                  <svg viewBox="0 0 100 100" className="friend-profile-ring">
                    <circle cx="50" cy="50" r="44" fill="none" stroke="rgba(0,0,0,0.06)" strokeWidth="8" />
                    <circle
                      cx="50" cy="50" r="44" fill="none"
                      stroke="var(--primary)"
                      strokeWidth="8"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={circumference * (1 - rate / 100)}
                      transform="rotate(-90 50 50)"
                      style={{ transition: 'stroke-dashoffset 1s ease' }}
                    />
                  </svg>
                  <div className="friend-profile-ring-center">
                    <span className="friend-profile-ring-value">{rate}%</span>
                    <span className="friend-profile-ring-label">Produktiv</span>
                  </div>
                </div>
                <div className="friend-profile-progress-details">
                  <div className="friend-profile-progress-item">
                    <Clock size={13} />
                    <span>{d.stats.week_completed} diese Woche</span>
                  </div>
                  <div className="friend-profile-progress-item">
                    <Calendar size={13} />
                    <span>{d.stats.active_days} aktive Tage</span>
                  </div>
                  <div className="friend-profile-progress-item">
                    <Award size={13} />
                    <span>Seit {memberSince}</span>
                  </div>
                </div>
              </div>

              {/* Category Breakdown */}
              {d.stats.category_breakdown?.length > 0 && (
                <div className="friend-profile-categories">
                  <div className="friend-profile-section-title">Top Kategorien</div>
                  {d.stats.category_breakdown.map((cat, i) => (
                    <div key={cat.name || i} className="friend-profile-cat-bar">
                      <div className="friend-profile-cat-info">
                        <span className="friend-profile-cat-dot" style={{ background: cat.color }} />
                        <span className="friend-profile-cat-name">{cat.name}</span>
                        <span className="friend-profile-cat-count">{cat.done}/{cat.count}</span>
                      </div>
                      <div className="friend-profile-cat-track">
                        <div
                          className="friend-profile-cat-fill"
                          style={{ background: cat.color, width: `${cat.count > 0 ? (cat.done / cat.count) * 100 : 0}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </motion.div>
    </motion.div>,
    document.body
  ) : null;

  return <>{friendsPanel}{profileModal}</>;
}
