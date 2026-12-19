import { create } from 'zustand';
import { api } from '../utils/api';

const GROUP_CACHE_KEY = 'beequ_groups_cache_v1';
const groupsFetchPromises = new Map();

function getGroupsCacheKey() {
  try {
    const token = localStorage.getItem('token') || 'anon';
    return `${GROUP_CACHE_KEY}:${token.slice(0, 24)}`;
  } catch {
    return `${GROUP_CACHE_KEY}:anon`;
  }
}

function readGroupCache() {
  try {
    const raw = localStorage.getItem(getGroupsCacheKey());
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      currentGroup: parsed.currentGroup || null,
      members: Array.isArray(parsed.members) ? parsed.members : [],
      groupTasks: Array.isArray(parsed.groupTasks) ? parsed.groupTasks : [],
      myRole: parsed.myRole || null,
      subgroups: Array.isArray(parsed.subgroups) ? parsed.subgroups : [],
      groupDetailsById: parsed.groupDetailsById && typeof parsed.groupDetailsById === 'object'
        ? parsed.groupDetailsById
        : {},
    };
  } catch {
    return null;
  }
}

function writeGroupCache(state) {
  try {
    localStorage.setItem(getGroupsCacheKey(), JSON.stringify({
      groups: state.groups || [],
      currentGroup: state.currentGroup || null,
      members: state.members || [],
      groupTasks: state.groupTasks || [],
      myRole: state.myRole || null,
      subgroups: state.subgroups || [],
      groupDetailsById: state.groupDetailsById || {},
    }));
  } catch {
    // ignore
  }
}

const cached = readGroupCache();
let groupsFetchPromise = null;

// Termine/Aufgaben einer Gruppe sofort aus dem Task-Store werfen (dynamischer
// Import: taskStore importiert groupStore, sonst Zirkelbezug beim Laden).
function purgeGroupTasksLocally(groupId) {
  import('./taskStore')
    .then(({ useTaskStore }) => useTaskStore.getState().purgeGroupTasks?.(groupId))
    .catch(() => {});
}

export const useGroupStore = create((set, get) => ({
  groups: cached?.groups || [],
  currentGroup: cached?.currentGroup || null,
  members: cached?.members || [],
  groupTasks: cached?.groupTasks || [],
  myRole: cached?.myRole || null,
  subgroups: cached?.subgroups || [],
  groupDetailsById: cached?.groupDetailsById || {},
  loading: false,

  fetchGroups: async () => {
    let scope = 'anon';
    try { scope = (localStorage.getItem('token') || 'anon').slice(0, 24); } catch { /* use anon scope */ }
    const inFlight = groupsFetchPromises.get(scope);
    if (inFlight) return inFlight;
    set({ loading: get().groups.length === 0 });
    let request;
    request = (async () => {
      try {
        const data = await api.getGroups();
        const nextGroups = data.groups || [];
        set({ groups: nextGroups, loading: false });
        return nextGroups;
      } catch {
        set({ loading: false });
        return get().groups;
      } finally {
        if (groupsFetchPromises.get(scope) === request) groupsFetchPromises.delete(scope);
      }
    })();
    groupsFetchPromises.set(scope, request);
    return request;
  },

  createGroup: async (groupData) => {
    try {
      const data = await api.createGroup(groupData);
      set((s) => ({ groups: [data.group, ...s.groups] }));
      return data.group;
    } catch (err) {
      throw err;
    }
  },

  joinGroup: async (code) => {
    const data = await api.joinGroup(code);
    set((s) => ({ groups: [data.group, ...s.groups] }));
    // Gruppeneintraege sofort in Home & Kalender (taskStore importiert groupStore,
    // daher dynamisch importieren) und Gruppenliste mit vollen Daten laden.
    import('./taskStore')
      .then((m) => m.useTaskStore.getState().invalidateTaskCaches?.())
      .catch(() => {});
    get().fetchGroups?.().catch?.(() => {});
    return data;
  },

  fetchGroup: async (id) => {
    const key = String(id);
    const cachedDetail = get().groupDetailsById?.[key];
    if (cachedDetail) {
      set({
        currentGroup: cachedDetail.group || null,
        members: cachedDetail.members || [],
        groupTasks: cachedDetail.tasks || [],
        myRole: cachedDetail.myRole || null,
        subgroups: cachedDetail.subgroups || [],
        loading: false,
      });
    } else {
      set({ loading: true });
    }

    try {
      const data = await api.getGroup(id);
      set({
        currentGroup: data.group,
        members: data.members || [],
        groupTasks: data.tasks || [],
        myRole: data.myRole,
        subgroups: data.subgroups || [],
        groupDetailsById: {
          ...(get().groupDetailsById || {}),
          [key]: {
            group: data.group || null,
            members: data.members || [],
            tasks: data.tasks || [],
            myRole: data.myRole || null,
            subgroups: data.subgroups || [],
          },
        },
        loading: false,
      });
      return data;
    } catch {
      set({ loading: false });
    }
  },

  updateGroup: async (id, updates) => {
    const data = await api.updateGroup(id, updates);
    set((s) => ({
      // Eigene Felder (z. B. notifications_muted) behalten, die das Update nicht liefert.
      currentGroup: s.currentGroup && String(s.currentGroup.id) === String(id)
        ? { ...s.currentGroup, ...data.group }
        : data.group,
      groups: s.groups.map(g => g.id === id ? { ...g, ...data.group } : g),
      groupDetailsById: {
        ...(s.groupDetailsById || {}),
        [String(id)]: {
          group: data.group,
          members: s.members,
          tasks: s.groupTasks,
          myRole: s.myRole,
        },
      },
    }));
    return data.group;
  },

  // Push-Mitteilungen dieser Gruppe fuer mich an/aus (optimistisch).
  setGroupNotificationsMuted: async (groupId, muted) => {
    const key = String(groupId);
    const apply = (value) => set((s) => {
      const isCurrent = s.currentGroup && String(s.currentGroup.id) === key;
      const nextCurrent = isCurrent ? { ...s.currentGroup, notifications_muted: value } : s.currentGroup;
      const detail = s.groupDetailsById?.[key];
      return {
        currentGroup: nextCurrent,
        groupDetailsById: detail
          ? { ...s.groupDetailsById, [key]: { ...detail, group: { ...(detail.group || {}), notifications_muted: value } } }
          : s.groupDetailsById,
      };
    });
    apply(muted === true);
    try {
      await api.setGroupNotificationsMuted(groupId, muted === true);
    } catch (err) {
      apply(muted !== true);
      throw err;
    }
  },

  deleteGroup: async (id) => {
    await api.deleteGroup(id);
    purgeGroupTasksLocally(id);
    set((s) => ({
      groups: s.groups.filter(g => g.id !== id),
      currentGroup: null,
    }));
  },

  addGroupTask: async (groupId, task) => {
    const data = await api.addGroupTask(groupId, task);
    set((s) => {
      const nextTasks = [data.task, ...s.groupTasks];
      return {
        groupTasks: nextTasks,
        groupDetailsById: {
          ...(s.groupDetailsById || {}),
          [String(groupId)]: {
            group: s.currentGroup,
            members: s.members,
            tasks: nextTasks,
            myRole: s.myRole,
          },
        },
      };
    });
    return data.task;
  },

  removeGroupTask: async (groupId, taskId) => {
    await api.removeGroupTask(groupId, taskId);
    set((s) => {
      const nextTasks = s.groupTasks.filter((t) => t.id !== taskId);
      return {
        groupTasks: nextTasks,
        groupDetailsById: {
          ...(s.groupDetailsById || {}),
          [String(groupId)]: {
            group: s.currentGroup,
            members: s.members,
            tasks: nextTasks,
            myRole: s.myRole,
          },
        },
      };
    });
  },

  removeTaskLocally: (taskId) => {
    set((s) => {
      const key = String(taskId);
      const nextTasks = s.groupTasks.filter((t) => String(t.id) !== key);
      if (nextTasks.length === s.groupTasks.length) return s;
      const currentId = s.currentGroup?.id;
      return {
        groupTasks: nextTasks,
        groupDetailsById: currentId
          ? {
              ...(s.groupDetailsById || {}),
              [String(currentId)]: {
                group: s.currentGroup,
                members: s.members,
                tasks: nextTasks,
                myRole: s.myRole,
              },
            }
          : s.groupDetailsById,
      };
    });
  },

  updateGroupTask: (taskId, updates) => {
    set((s) => {
      const key = String(taskId);
      if (!s.groupTasks.some((t) => String(t.id) === key)) return s;
      const nextTasks = s.groupTasks.map((t) => (String(t.id) === key ? { ...t, ...updates } : t));
      const currentId = s.currentGroup?.id;
      return {
        groupTasks: nextTasks,
        groupDetailsById: currentId
          ? {
              ...(s.groupDetailsById || {}),
              [String(currentId)]: {
                group: s.currentGroup,
                members: s.members,
                tasks: nextTasks,
                myRole: s.myRole,
              },
            }
          : s.groupDetailsById,
      };
    });
  },

  changeMemberRole: async (groupId, userId, role) => {
    await api.changeGroupMemberRole(groupId, userId, role);
    set((s) => ({
      members: s.members.map(m => m.user_id === userId ? { ...m, role } : m),
    }));
  },

  removeMember: async (groupId, userId) => {
    const data = await api.removeGroupMember(groupId, userId);
    if (data.dissolved) {
      purgeGroupTasksLocally(groupId);
      set((s) => ({
        groups: s.groups.filter(g => g.id !== groupId),
        currentGroup: null,
      }));
    } else {
      set((s) => ({
        members: s.members.filter(m => m.user_id !== userId),
      }));
    }
    return data;
  },

  updateGroupPermissions: async (groupId, permissions) => {
    const data = await api.updateGroupPermissions(groupId, permissions);
    set((s) => {
      const nextGroup = s.currentGroup && s.currentGroup.id === groupId
        ? { ...s.currentGroup, member_permissions: data.permissions }
        : s.currentGroup;
      const detail = s.groupDetailsById?.[String(groupId)];
      const nextDetailsById = detail
        ? {
            ...s.groupDetailsById,
            [String(groupId)]: {
              ...detail,
              group: detail.group
                ? { ...detail.group, member_permissions: data.permissions }
                : detail.group,
            },
          }
        : s.groupDetailsById;
      return { currentGroup: nextGroup, groupDetailsById: nextDetailsById };
    });
    return data.permissions;
  },

  // Custom-Rollen pro Gruppe
  createCustomRole: async (groupId, data) => {
    const res = await api.createGroupRole(groupId, data);
    set((s) => {
      if (!s.currentGroup || s.currentGroup.id !== groupId) return s;
      return { currentGroup: { ...s.currentGroup, custom_roles: res.roles } };
    });
    return res.role;
  },

  updateCustomRole: async (groupId, roleId, data) => {
    const res = await api.updateGroupRole(groupId, roleId, data);
    set((s) => {
      if (!s.currentGroup || s.currentGroup.id !== groupId) return s;
      return { currentGroup: { ...s.currentGroup, custom_roles: res.roles } };
    });
    return res.role;
  },

  deleteCustomRole: async (groupId, roleId) => {
    const res = await api.deleteGroupRole(groupId, roleId);
    set((s) => {
      if (!s.currentGroup || s.currentGroup.id !== groupId) return s;
      // Auch in-memory members updaten: alle die diese Rolle hatten -> null
      const nextMembers = s.members.map((m) => (
        m.custom_role_id === roleId ? { ...m, custom_role_id: null } : m
      ));
      return {
        currentGroup: { ...s.currentGroup, custom_roles: res.roles },
        members: nextMembers,
      };
    });
    return res.roles;
  },

  assignCustomRole: async (groupId, userId, customRoleId) => {
    const res = await api.assignGroupMemberCustomRole(groupId, userId, customRoleId);
    set((s) => ({
      members: s.members.map((m) => (
        m.user_id === userId ? { ...m, custom_role_id: res.custom_role_id } : m
      )),
    }));
    return res.custom_role_id;
  },
}));

useGroupStore.subscribe((state) => {
  writeGroupCache(state);
});

