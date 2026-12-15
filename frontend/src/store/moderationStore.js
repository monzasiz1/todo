import { create } from 'zustand';
import { api } from '../utils/api';

// Blockierte Nutzer des eingeloggten Users. Der Server filtert deren
// Chat-Nachrichten bereits aus; die Liste hier dient zum sofortigen
// Ausblenden im UI und zur Verwaltung in den Profileinstellungen.
export const useModerationStore = create((set, get) => ({
  blocked: [],
  loaded: false,

  loadBlocks: async () => {
    try {
      const data = await api.getBlockedUsers();
      set({ blocked: Array.isArray(data?.blocks) ? data.blocks : [], loaded: true });
    } catch {
      set({ loaded: true });
    }
  },

  isBlocked: (userId) => get().blocked.some((b) => String(b.id) === String(userId)),

  blockUser: async (user) => {
    await api.blockUser(user.id);
    set((s) => ({
      blocked: s.blocked.some((b) => String(b.id) === String(user.id))
        ? s.blocked
        : [{ id: user.id, name: user.name, avatar_color: user.avatar_color, avatar_url: user.avatar_url }, ...s.blocked],
    }));
  },

  unblockUser: async (userId) => {
    await api.unblockUser(userId);
    set((s) => ({ blocked: s.blocked.filter((b) => String(b.id) !== String(userId)) }));
  },
}));
