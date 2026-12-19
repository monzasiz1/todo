// Darf ich diesen Eintrag bearbeiten? Bei Gruppen-Eintraegen entscheidet die
// Rolle in der Gruppe (wie auf dem Server, api/tasks.js canEditGroupTask):
//   - Owner/Admin der Gruppe: immer
//   - eigener Eintrag: Recht "Eigene Tasks bearbeiten" (edit_own_tasks)
//   - fremder Eintrag: Recht "Fremde Tasks bearbeiten" (edit_others_tasks)
// So zeigt die App nur an, was die Rolle auch wirklich erlaubt.

function findGroup(groups, groupId) {
  if (!Array.isArray(groups) || groupId == null) return null;
  return groups.find((g) => String(g.id) === String(groupId)) || null;
}

function isTaskGroupMember(task, group) {
  if (!task?.group_id) return false;
  if (task.is_group_member === true) return true;
  if (task.is_group_member === false) return false;
  return task.my_group_role != null || !!group;
}

export function getGroupRole(task, groups) {
  const group = findGroup(groups, task?.group_id);
  return task?.my_group_role || group?.role || null;
}

export function isGroupAdminRole(role) {
  return role === 'owner' || role === 'admin';
}

/**
 * Recht "Notizen verwalten" (manage_notes) fuer einen Gruppen-Eintrag:
 * Notizen anheften und fremde Team-Notizen daran bearbeiten
 * (wie api/notes.js canUserManageGroupNotesForTask).
 * Kein Gruppen-Eintrag -> immer erlaubt.
 */
export function canManageGroupNotes(task, groups) {
  if (!task) return false;
  const group = findGroup(groups, task.group_id);
  if (!isTaskGroupMember(task, group)) return true;
  const role = task.my_group_role || group?.role || null;
  if (isGroupAdminRole(role)) return true;
  const perms = group?.my_perms || null;
  return perms ? perms.manage_notes !== false : true;
}

/**
 * Recht "Dateien anhaengen" (attach_files), wie api/attachments.js
 * userCanAttachToTask: im Gruppen-Eintrag entscheidet die Rolle,
 * sonst Eigentuemer oder Freigabe mit Bearbeiten-Recht.
 */
export function canAttachFiles(task, { isOwner, groups }) {
  if (!task) return false;
  const group = findGroup(groups, task.group_id);
  if (!isTaskGroupMember(task, group)) return isOwner === true || task.can_edit === true;
  const role = task.my_group_role || group?.role || null;
  if (isGroupAdminRole(role)) return true;
  const perms = group?.my_perms || null;
  return perms ? perms.attach_files !== false : true;
}

/**
 * @returns {boolean} true, wenn der Nutzer den Eintrag bearbeiten darf.
 */
export function canEditTask(task, { isOwner, groups }) {
  if (!task) return false;
  const group = findGroup(groups, task.group_id);
  const inGroup = isTaskGroupMember(task, group);

  if (!inGroup) {
    // Kein Gruppenkontext: Eigentuemer oder per Freigabe mit Bearbeiten-Recht.
    return isOwner === true || task.can_edit === true;
  }

  const role = task.my_group_role || group?.role || null;
  if (isGroupAdminRole(role)) return true;

  // Eigene Rechte in dieser Gruppe (aus der Gruppenliste). Unbekannt ->
  // Standardrechte annehmen; der Server prueft ohnehin.
  const perms = group?.my_perms || null;
  if (isOwner) return perms ? perms.edit_own_tasks !== false : true;
  if (perms) return perms.edit_others_tasks === true;
  // Ohne Rechte-Info: frueheres Verhalten (fremde nur per Freigabe).
  return task.can_edit === true;
}
