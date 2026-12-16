-- ═════════════════════════════════════════════════════════════════════════
-- BeeQu Release: fehlende Indizes fuer 1000+ Nutzer
-- ═════════════════════════════════════════════════════════════════════════
-- Ausfuehren: Supabase Dashboard -> SQL Editor -> komplette Datei -> Run.
-- Idempotent. Ein Index wird NUR angelegt, wenn es auf der Tabelle noch
-- keinen Index gibt, der mit denselben Spalten beginnt (keine Duplikate,
-- die jeden Schreibvorgang verlangsamen wuerden).
--
-- Hinweis: CREATE INDEX sperrt die Tabelle kurz fuer Schreibzugriffe. Bei
-- den aktuellen Datenmengen dauert das Sekundenbruchteile. Trotzdem am
-- besten zu einer ruhigen Zeit ausfuehren.
-- ═════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION pg_temp.beequ_ensure_index(_table text, _cols text[], _name text, _where text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  rel regclass := to_regclass('public.' || _table);
  col_nums text[];
  covered boolean;
BEGIN
  IF rel IS NULL THEN
    RETURN format('%s: Tabelle fehlt – uebersprungen', _table);
  END IF;

  SELECT array_agg(a.attnum::text ORDER BY u.ord)
    INTO col_nums
    FROM unnest(_cols) WITH ORDINALITY AS u(col, ord)
    JOIN pg_attribute a ON a.attrelid = rel AND a.attname = u.col AND NOT a.attisdropped;

  IF col_nums IS NULL OR array_length(col_nums, 1) <> array_length(_cols, 1) THEN
    RETURN format('%s(%s): Spalte fehlt – uebersprungen', _table, array_to_string(_cols, ','));
  END IF;

  -- Gibt es schon einen (nicht-partiellen) Index, der mit diesen Spalten beginnt?
  SELECT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indrelid = rel
       AND i.indpred IS NULL
       AND (string_to_array(i.indkey::text, ' '))[1:array_length(col_nums, 1)] = col_nums
  ) INTO covered;

  IF covered THEN
    RETURN format('%s(%s): vorhanden', _table, array_to_string(_cols, ','));
  END IF;

  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS %I ON public.%I (%s)%s',
    _name, _table,
    (SELECT string_agg(quote_ident(c), ', ') FROM unnest(_cols) AS c),
    COALESCE(' WHERE ' || _where, '')
  );
  RETURN format('%s(%s): ANGELEGT', _table, array_to_string(_cols, ','));
END;
$$;

SELECT r AS ergebnis FROM (VALUES
  -- Aufgaben
  (pg_temp.beequ_ensure_index('tasks',            ARRAY['user_id','date'],            'idx_tasks_user_date')),
  (pg_temp.beequ_ensure_index('tasks',            ARRAY['recurrence_parent_id'],      'idx_tasks_recurrence_parent')),
  (pg_temp.beequ_ensure_index('tasks',            ARRAY['reminder_at'],               'idx_tasks_reminder_at')),
  (pg_temp.beequ_ensure_index('task_permissions', ARRAY['task_id'],                   'idx_task_permissions_task')),
  (pg_temp.beequ_ensure_index('task_permissions', ARRAY['user_id'],                   'idx_task_permissions_user')),
  (pg_temp.beequ_ensure_index('task_dismissals',  ARRAY['user_id'],                   'idx_task_dismissals_user')),
  -- Gruppen
  (pg_temp.beequ_ensure_index('group_members',    ARRAY['user_id'],                   'idx_group_members_user')),
  (pg_temp.beequ_ensure_index('group_members',    ARRAY['group_id'],                  'idx_group_members_group')),
  (pg_temp.beequ_ensure_index('group_tasks',      ARRAY['group_id'],                  'idx_group_tasks_group')),
  (pg_temp.beequ_ensure_index('group_tasks',      ARRAY['task_id'],                   'idx_group_tasks_task')),
  (pg_temp.beequ_ensure_index('group_messages',   ARRAY['group_id','created_at'],     'idx_group_messages_group_created')),
  -- Freunde
  (pg_temp.beequ_ensure_index('friends',          ARRAY['user_id','status'],          'idx_friends_user_status')),
  (pg_temp.beequ_ensure_index('friends',          ARRAY['friend_id','status'],        'idx_friends_friend_status')),
  -- Notizen
  (pg_temp.beequ_ensure_index('notes',            ARRAY['user_id'],                   'idx_notes_user')),
  (pg_temp.beequ_ensure_index('note_shares',      ARRAY['note_id'],                   'idx_note_shares_note')),
  (pg_temp.beequ_ensure_index('note_shares',      ARRAY['friend_id'],                 'idx_note_shares_friend')),
  (pg_temp.beequ_ensure_index('note_connections', ARRAY['note_id_1'],                 'idx_note_connections_n1')),
  (pg_temp.beequ_ensure_index('note_connections', ARRAY['note_id_2'],                 'idx_note_connections_n2')),
  -- Benachrichtigungen / Push
  (pg_temp.beequ_ensure_index('notification_log', ARRAY['user_id'],                   'idx_notification_log_user')),
  (pg_temp.beequ_ensure_index('push_subscriptions', ARRAY['user_id'],                 'idx_push_subscriptions_user')),
  -- Ausgaben
  (pg_temp.beequ_ensure_index('spending_members', ARRAY['spending_group_id'],         'idx_spending_members_group')),
  (pg_temp.beequ_ensure_index('spending_members', ARRAY['user_id'],                   'idx_spending_members_user')),
  (pg_temp.beequ_ensure_index('spending_expenses', ARRAY['spending_group_id'],        'idx_spending_expenses_group')),
  (pg_temp.beequ_ensure_index('spending_groups',  ARRAY['owner_id'],                  'idx_spending_groups_owner')),
  -- Kategorien
  (pg_temp.beequ_ensure_index('categories',       ARRAY['user_id'],                   'idx_categories_user'))
) AS t(r);

-- Statistiken auffrischen, damit der Planner die neuen Indizes nutzt.
ANALYZE public.tasks;
ANALYZE public.group_members;
ANALYZE public.group_tasks;

-- ── Diagnose (optional, separat ausfuehren) ──────────────────────────────
-- Die 15 teuersten Abfragen (benoetigt pg_stat_statements, bei Supabase aktiv):
--   SELECT round(total_exec_time) AS ms_total, calls, round(mean_exec_time::numeric, 1) AS ms_avg,
--          left(query, 160) AS query
--     FROM pg_stat_statements
--    ORDER BY total_exec_time DESC
--    LIMIT 15;
--
-- Tabellen mit vielen Seq-Scans (Kandidaten fuer weitere Indizes):
--   SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
--     FROM pg_stat_user_tables
--    ORDER BY seq_tup_read DESC
--    LIMIT 15;
