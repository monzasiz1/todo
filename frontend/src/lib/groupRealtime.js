// Realtime pro Gruppe: Chat-Trigger, "tippt gerade" und Online-Status.
//
// Früher lief das über globale Channels ('rt-chat', 'rt-typing',
// 'rt-presence'), die JEDER eingeloggte Client abonniert hat. Dadurch bekam
// jedes Gerät die Chat-Trigger, Tipp-Signale und Online-Meldungen ALLER
// Nutzer — der Traffic wächst quadratisch mit der Nutzerzahl und fremde
// Aktivität war sichtbar.
//
// Jetzt gibt es einen Channel 'rt-group-<groupId>', den ein Client nur
// abonniert, solange der Chat dieser Gruppe offen ist. Der Server sendet
// 'new_message' an genau diesen Topic.

import { getSupabase } from './supabase';
import { useStatusStore } from '../store/statusStore';

let current = null; // { groupId, channel, cleanup }

function isForeground() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

export function leaveGroupRealtime() {
  if (!current) return;
  const { channel, cleanup } = current;
  current = null;
  try { cleanup?.(); } catch { /* ignore */ }
  try { channel.untrack?.(); } catch { /* ignore */ }
  try { getSupabase()?.removeChannel(channel); } catch { /* ignore */ }
  try { useStatusStore.getState().setOnlineUsers([]); } catch { /* ignore */ }
}

export function joinGroupRealtime(groupId, userId) {
  if (!groupId || !userId) { leaveGroupRealtime(); return; }
  if (current && String(current.groupId) === String(groupId)) return;
  leaveGroupRealtime();

  const supabase = getSupabase();
  if (!supabase) return;

  const gid = String(groupId);
  const channel = supabase.channel(`rt-group-${gid}`, {
    config: { presence: { key: String(userId) }, broadcast: { self: false } },
  });

  const syncOnline = () => {
    const state = channel.presenceState();
    const ids = Object.keys(state)
      .filter((k) => Array.isArray(state[k]) && state[k].length > 0)
      .map(Number)
      .filter(Boolean);
    useStatusStore.getState().setOnlineUsers(ids);
  };

  const track = () => {
    channel.track({ user_id: userId, online_at: Date.now() }).catch(() => {});
  };

  channel
    .on('broadcast', { event: 'new_message' }, (msg) => {
      try {
        window.dispatchEvent(new CustomEvent('beequ:chat-changed', {
          detail: { groupId: msg?.payload?.group_id ?? gid, eventType: 'INSERT', via: 'broadcast' },
        }));
      } catch { /* ignore */ }
    })
    .on('broadcast', { event: 'typing' }, (msg) => {
      const sender = msg?.payload?.userId;
      if (!sender || Number(sender) === Number(userId)) return;
      useStatusStore.getState().markTyping(gid, sender);
    })
    .on('presence', { event: 'sync' }, syncOnline)
    .on('presence', { event: 'join' }, syncOnline)
    .on('presence', { event: 'leave' }, syncOnline)
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        if (isForeground()) track();
        try {
          window.dispatchEvent(new CustomEvent('beequ:realtime-reconnected', {
            detail: { channel: `rt-group-${gid}` },
          }));
        } catch { /* ignore */ }
      } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        useStatusStore.getState().setOnlineUsers([]);
      }
    });

  // App im Hintergrund => offline melden, zurück => wieder online.
  const onVisibility = () => {
    if (!isForeground()) {
      try { channel.untrack(); } catch { /* ignore */ }
    } else if (channel.state === 'joined') {
      track();
      syncOnline();
    }
  };
  const onPageHide = () => { try { channel.untrack(); } catch { /* ignore */ } };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  let lastTypingAt = 0;
  const sendTyping = () => {
    if (channel.state !== 'joined') return;
    const now = Date.now();
    if (now - lastTypingAt < 2000) return;
    lastTypingAt = now;
    channel.send({ type: 'broadcast', event: 'typing', payload: { groupId: gid, userId } }).catch(() => {});
  };
  try { window.__beequBroadcastTyping = (g) => { if (String(g) === gid) sendTyping(); }; } catch { /* ignore */ }

  current = {
    groupId: gid,
    channel,
    cleanup: () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      try { delete window.__beequBroadcastTyping; } catch { /* ignore */ }
    },
  };
}
