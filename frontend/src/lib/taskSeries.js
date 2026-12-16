// Hilfen rund um wiederkehrende Eintraege (Serien).
// Eine Serie hat eine Vorlage (recurrence_rule, kein recurrence_parent_id),
// materialisierte Vorkommen (recurrence_parent_id = Vorlage) und virtuelle
// Vorkommen mit der ID "v_<vorlagenId>_<YYYY-MM-DD>".

export function getSeriesParentId(task) {
  if (!task) return null;
  const rawId = String(task.id ?? '');
  if (rawId.startsWith('v_')) {
    const parts = rawId.split('_');
    if (parts.length >= 3) {
      const parentId = Number(parts.slice(1, -1).join('_'));
      if (Number.isSafeInteger(parentId) && parentId > 0) return parentId;
    }
  }
  const parentId = Number(task.recurrence_parent_id);
  if (Number.isSafeInteger(parentId) && parentId > 0) return parentId;
  if (task.recurrence_rule) {
    const ownId = Number(task.id);
    if (Number.isSafeInteger(ownId) && ownId > 0) return ownId;
  }
  return null;
}

export function isRecurringTask(task) {
  return Boolean(task?.recurrence_rule) || getSeriesParentId(task) !== null;
}

export function belongsToSeries(task, seriesId) {
  if (!task || !seriesId) return false;
  return getSeriesParentId(task) === Number(seriesId);
}

const RULE_LABELS = {
  daily: 'Täglich',
  weekly: 'Wöchentlich',
  biweekly: 'Alle 2 Wochen',
  monthly: 'Monatlich',
  yearly: 'Jährlich',
  weekdays: 'Werktags',
};

export function getRecurrenceLabel(task) {
  const rule = String(task?.recurrence_rule || '').toLowerCase();
  const interval = Math.max(1, Number(task?.recurrence_interval) || 1);
  if (!rule) return 'Wiederkehrend';
  if (interval > 1) {
    if (rule === 'daily') return `Alle ${interval} Tage`;
    if (rule === 'weekly') return `Alle ${interval} Wochen`;
    if (rule === 'monthly') return `Alle ${interval} Monate`;
    if (rule === 'yearly') return `Alle ${interval} Jahre`;
  }
  return RULE_LABELS[rule] || 'Wiederkehrend';
}
