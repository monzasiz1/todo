-- ═════════════════════════════════════════════════════════════════════════
-- BeeQu Realtime: Datenbank-Trigger -> Broadcast pro Nutzer
-- ═════════════════════════════════════════════════════════════════════════
-- Warum: Die App hat bisher "postgres_changes" OHNE Filter abonniert
-- (tasks, group_tasks, groups, group_members, notes, spending_*). Supabase
-- prueft dann fuer JEDE Aenderung die RLS-Policy fuer JEDEN verbundenen
-- Client. Bei 1000 offenen Apps sind das 1000 Pruefungen pro Schreibvorgang
-- – das skaliert nicht und verzoegert alle Realtime-Events.
--
-- Jetzt: Ein Trigger pro Tabelle ermittelt nach dem Schreiben die betroffenen
-- Nutzer und schickt ihnen per realtime.send() einen leichten Ping auf ihren
-- eigenen Kanal (rt-tasks-<id>, rt-groups-<id>, rt-notes-<id>,
-- rt-spending-<id>). Der Ping enthaelt KEINE Inhalte; die App laedt die Daten
-- danach ueber die normale, abgesicherte REST-API.
--
-- Ausfuehren: Supabase Dashboard -> SQL Editor -> komplette Datei einfuegen
-- -> Run. Die Datei ist idempotent (kann mehrfach laufen).
-- Danach (erst NACHDEM die neue App-Version live ist) optional Abschnitt 9
-- ausfuehren, um die Tabellen aus der postgres_changes-Publikation zu nehmen.
-- ═════════════════════════════════════════════════════════════════════════

-- ── 0) Voraussetzung pruefen ───────────────────────────────────────────────
DO $$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    RAISE EXCEPTION 'realtime.send() fehlt – Realtime ist in diesem Projekt nicht aktuell.';
  END IF;
END $$;

-- ── 1) Helper: Ping an eine Liste von Nutzern ─────────────────────────────
-- Fehler werden nur als WARNING geloggt: ein Realtime-Problem darf NIE einen
-- Schreibvorgang der App scheitern lassen.
CREATE OR REPLACE FUNCTION public.rt_ping_users(_prefix text, _event text, _user_ids text[], _payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid text;
BEGIN
  FOR uid IN SELECT DISTINCT u FROM unnest(_user_ids) AS u WHERE u IS NOT NULL AND u <> '' LOOP
    PERFORM realtime.send(_payload, _event, _prefix || uid, false);
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_ping_users(%) failed: %', _prefix, SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_ping_users(text, text, text[], jsonb) FROM public, anon, authenticated;

-- ── 2) TASKS: Besitzer + Mitglieder der Gruppen, in denen die Aufgabe liegt ─
CREATE OR REPLACE FUNCTION public.rt_trg_tasks()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uids text[] := '{}';
  tids int[]  := '{}';
BEGIN
  IF TG_OP <> 'DELETE' THEN
    SELECT uids || COALESCE(array_agg(user_id::text), '{}'), tids || COALESCE(array_agg(id), '{}')
      INTO uids, tids FROM new_rows;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT uids || COALESCE(array_agg(user_id::text), '{}'), tids || COALESCE(array_agg(id), '{}')
      INTO uids, tids FROM old_rows;
  END IF;
  uids := uids || ARRAY(
    SELECT gm.user_id::text
      FROM group_tasks gt
      JOIN group_members gm ON gm.group_id = gt.group_id
     WHERE gt.task_id = ANY(tids)
  );
  PERFORM public.rt_ping_users('rt-tasks-', 'task_changed', uids, '{"change":"db","table":"tasks"}'::jsonb);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_trg_tasks failed: %', SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS rt_tasks_ins ON public.tasks;
DROP TRIGGER IF EXISTS rt_tasks_upd ON public.tasks;
DROP TRIGGER IF EXISTS rt_tasks_del ON public.tasks;
CREATE TRIGGER rt_tasks_ins AFTER INSERT ON public.tasks
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_tasks();
CREATE TRIGGER rt_tasks_upd AFTER UPDATE ON public.tasks
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_tasks();
CREATE TRIGGER rt_tasks_del AFTER DELETE ON public.tasks
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_tasks();

-- ── 3) GROUP_TASKS: alle Mitglieder der betroffenen Gruppen ───────────────
CREATE OR REPLACE FUNCTION public.rt_trg_group_tasks()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  gids int[] := '{}';
BEGIN
  IF TG_OP <> 'DELETE' THEN
    SELECT gids || COALESCE(array_agg(group_id), '{}') INTO gids FROM new_rows;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT gids || COALESCE(array_agg(group_id), '{}') INTO gids FROM old_rows;
  END IF;
  PERFORM public.rt_ping_users(
    'rt-tasks-', 'task_changed',
    ARRAY(SELECT user_id::text FROM group_members WHERE group_id = ANY(gids)),
    '{"change":"db","table":"group_tasks"}'::jsonb
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_trg_group_tasks failed: %', SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS rt_group_tasks_ins ON public.group_tasks;
DROP TRIGGER IF EXISTS rt_group_tasks_upd ON public.group_tasks;
DROP TRIGGER IF EXISTS rt_group_tasks_del ON public.group_tasks;
CREATE TRIGGER rt_group_tasks_ins AFTER INSERT ON public.group_tasks
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_group_tasks();
CREATE TRIGGER rt_group_tasks_upd AFTER UPDATE ON public.group_tasks
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_group_tasks();
CREATE TRIGGER rt_group_tasks_del AFTER DELETE ON public.group_tasks
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_group_tasks();

-- ── 4) GROUPS: alle Mitglieder der Gruppe ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.rt_trg_groups()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  gids int[] := '{}';
BEGIN
  IF TG_OP <> 'DELETE' THEN
    SELECT gids || COALESCE(array_agg(id), '{}') INTO gids FROM new_rows;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT gids || COALESCE(array_agg(id), '{}') INTO gids FROM old_rows;
  END IF;
  PERFORM public.rt_ping_users(
    'rt-groups-', 'groups_changed',
    ARRAY(SELECT user_id::text FROM group_members WHERE group_id = ANY(gids)),
    '{"table":"groups"}'::jsonb
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_trg_groups failed: %', SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS rt_groups_ins ON public.groups;
DROP TRIGGER IF EXISTS rt_groups_upd ON public.groups;
DROP TRIGGER IF EXISTS rt_groups_del ON public.groups;
CREATE TRIGGER rt_groups_ins AFTER INSERT ON public.groups
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_groups();
CREATE TRIGGER rt_groups_upd AFTER UPDATE ON public.groups
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_groups();
CREATE TRIGGER rt_groups_del AFTER DELETE ON public.groups
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_groups();

-- ── 5) GROUP_MEMBERS: betroffene Nutzer + restliche Mitglieder ────────────
-- membership=true -> App invalidiert zusaetzlich den Aufgaben-Cache
-- (sichtbare Gruppen-Aufgaben aendern sich bei Beitritt/Austritt).
CREATE OR REPLACE FUNCTION public.rt_trg_group_members()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  gids int[]  := '{}';
  uids text[] := '{}';
BEGIN
  IF TG_OP <> 'DELETE' THEN
    SELECT gids || COALESCE(array_agg(group_id), '{}'), uids || COALESCE(array_agg(user_id::text), '{}')
      INTO gids, uids FROM new_rows;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT gids || COALESCE(array_agg(group_id), '{}'), uids || COALESCE(array_agg(user_id::text), '{}')
      INTO gids, uids FROM old_rows;
  END IF;
  uids := uids || ARRAY(SELECT user_id::text FROM group_members WHERE group_id = ANY(gids));
  PERFORM public.rt_ping_users('rt-groups-', 'groups_changed', uids, '{"table":"group_members","membership":true}'::jsonb);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_trg_group_members failed: %', SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS rt_group_members_ins ON public.group_members;
DROP TRIGGER IF EXISTS rt_group_members_upd ON public.group_members;
DROP TRIGGER IF EXISTS rt_group_members_del ON public.group_members;
CREATE TRIGGER rt_group_members_ins AFTER INSERT ON public.group_members
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_group_members();
CREATE TRIGGER rt_group_members_upd AFTER UPDATE ON public.group_members
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_group_members();
CREATE TRIGGER rt_group_members_del AFTER DELETE ON public.group_members
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_group_members();

-- ── 6) NOTES / NOTE_SHARES / NOTE_CONNECTIONS ─────────────────────────────
-- Empfaenger: Besitzer der Notiz + alle, mit denen sie geteilt ist.
-- (api/notes.js schickt zusaetzlich eigene Pings; doppelte Pings fasst die
-- App per Debounce zusammen.) Joins laufen ueber die nativen Spaltentypen,
-- damit die Indizes auf notes.id / note_shares.note_id greifen.
DROP FUNCTION IF EXISTS public.rt_note_audience(text[]);

CREATE OR REPLACE FUNCTION public.rt_trg_notes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uids text[] := '{}';
BEGIN
  IF TG_TABLE_NAME = 'notes' THEN
    IF TG_OP <> 'DELETE' THEN
      uids := uids || ARRAY(SELECT user_id::text FROM new_rows)
                   || ARRAY(SELECT s.friend_id::text FROM note_shares s WHERE s.note_id IN (SELECT id FROM new_rows));
    END IF;
    IF TG_OP <> 'INSERT' THEN
      uids := uids || ARRAY(SELECT user_id::text FROM old_rows)
                   || ARRAY(SELECT s.friend_id::text FROM note_shares s WHERE s.note_id IN (SELECT id FROM old_rows));
    END IF;
  ELSIF TG_TABLE_NAME = 'note_shares' THEN
    IF TG_OP <> 'DELETE' THEN
      uids := uids || ARRAY(SELECT friend_id::text FROM new_rows)
                   || ARRAY(SELECT n.user_id::text FROM notes n WHERE n.id IN (SELECT note_id FROM new_rows))
                   || ARRAY(SELECT s.friend_id::text FROM note_shares s WHERE s.note_id IN (SELECT note_id FROM new_rows));
    END IF;
    IF TG_OP <> 'INSERT' THEN
      uids := uids || ARRAY(SELECT friend_id::text FROM old_rows)
                   || ARRAY(SELECT n.user_id::text FROM notes n WHERE n.id IN (SELECT note_id FROM old_rows))
                   || ARRAY(SELECT s.friend_id::text FROM note_shares s WHERE s.note_id IN (SELECT note_id FROM old_rows));
    END IF;
  ELSE -- note_connections
    IF TG_OP <> 'DELETE' THEN
      uids := uids
        || ARRAY(SELECT n.user_id::text FROM notes n
                  WHERE n.id IN (SELECT note_id_1 FROM new_rows UNION SELECT note_id_2 FROM new_rows))
        || ARRAY(SELECT s.friend_id::text FROM note_shares s
                  WHERE s.note_id IN (SELECT note_id_1 FROM new_rows UNION SELECT note_id_2 FROM new_rows));
    END IF;
    IF TG_OP <> 'INSERT' THEN
      uids := uids
        || ARRAY(SELECT n.user_id::text FROM notes n
                  WHERE n.id IN (SELECT note_id_1 FROM old_rows UNION SELECT note_id_2 FROM old_rows))
        || ARRAY(SELECT s.friend_id::text FROM note_shares s
                  WHERE s.note_id IN (SELECT note_id_1 FROM old_rows UNION SELECT note_id_2 FROM old_rows));
    END IF;
  END IF;
  PERFORM public.rt_ping_users(
    'rt-notes-', 'note_changed', uids,
    jsonb_build_object('op', 'db', 'table', TG_TABLE_NAME)
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_trg_notes(%) failed: %', TG_TABLE_NAME, SQLERRM;
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notes', 'note_shares', 'note_connections'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS rt_%s_ins ON public.%I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS rt_%s_upd ON public.%I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS rt_%s_del ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER rt_%s_ins AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_notes()', t, t);
    EXECUTE format('CREATE TRIGGER rt_%s_upd AFTER UPDATE ON public.%I REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_notes()', t, t);
    EXECUTE format('CREATE TRIGGER rt_%s_del AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_notes()', t, t);
  END LOOP;
END $$;

-- ── 7) AUSGABEN (spending_*) ──────────────────────────────────────────────
-- Empfaenger: Owner + akzeptierte Mitglieder, bei verknuepften Gruppen-
-- Budgets zusaetzlich alle Mitglieder der echten Gruppe.
CREATE OR REPLACE FUNCTION public.rt_spending_audience(_sg_ids int[])
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ARRAY(
    SELECT g.owner_id::text FROM spending_groups g WHERE g.id = ANY(_sg_ids)
    UNION
    SELECT m.user_id::text FROM spending_members m
     WHERE m.spending_group_id = ANY(_sg_ids) AND m.status = 'accepted'
    UNION
    SELECT gm.user_id::text
      FROM spending_groups g
      JOIN group_members gm ON gm.group_id = g.group_id
     WHERE g.id = ANY(_sg_ids) AND g.group_id IS NOT NULL
  );
$$;
REVOKE ALL ON FUNCTION public.rt_spending_audience(int[]) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rt_trg_spending()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  sgids int[]  := '{}';
  uids  text[] := '{}';
BEGIN
  IF TG_TABLE_NAME = 'spending_groups' THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT sgids || COALESCE(array_agg(id), '{}'), uids || COALESCE(array_agg(owner_id::text), '{}')
        INTO sgids, uids FROM new_rows;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT sgids || COALESCE(array_agg(id), '{}'), uids || COALESCE(array_agg(owner_id::text), '{}')
        INTO sgids, uids FROM old_rows;
    END IF;
  ELSIF TG_TABLE_NAME = 'spending_members' THEN
    -- Eingeladene (auch pending) muessen die Einladung live sehen.
    IF TG_OP <> 'DELETE' THEN
      SELECT sgids || COALESCE(array_agg(spending_group_id), '{}'), uids || COALESCE(array_agg(user_id::text), '{}')
        INTO sgids, uids FROM new_rows;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT sgids || COALESCE(array_agg(spending_group_id), '{}'), uids || COALESCE(array_agg(user_id::text), '{}')
        INTO sgids, uids FROM old_rows;
    END IF;
  ELSIF TG_TABLE_NAME = 'spending_overrides' THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT sgids || ARRAY(SELECT e.spending_group_id FROM spending_expenses e WHERE e.id IN (SELECT entry_id FROM new_rows))
        INTO sgids;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT sgids || ARRAY(SELECT e.spending_group_id FROM spending_expenses e WHERE e.id IN (SELECT entry_id FROM old_rows))
        INTO sgids;
    END IF;
  ELSE -- spending_expenses, spending_custom_categories
    IF TG_OP <> 'DELETE' THEN
      SELECT sgids || COALESCE(array_agg(spending_group_id), '{}') INTO sgids FROM new_rows;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT sgids || COALESCE(array_agg(spending_group_id), '{}') INTO sgids FROM old_rows;
    END IF;
  END IF;
  uids := uids || public.rt_spending_audience(sgids);
  PERFORM public.rt_ping_users(
    'rt-spending-', 'spending_changed', uids,
    jsonb_build_object('table', TG_TABLE_NAME)
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'rt_trg_spending(%) failed: %', TG_TABLE_NAME, SQLERRM;
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['spending_groups', 'spending_members', 'spending_expenses', 'spending_custom_categories', 'spending_overrides'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS rt_%s_ins ON public.%I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS rt_%s_upd ON public.%I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS rt_%s_del ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER rt_%s_ins AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_spending()', t, t);
    EXECUTE format('CREATE TRIGGER rt_%s_upd AFTER UPDATE ON public.%I REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_spending()', t, t);
    EXECUTE format('CREATE TRIGGER rt_%s_del AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.rt_trg_spending()', t, t);
  END LOOP;
END $$;

-- ── 8) Indizes ────────────────────────────────────────────────────────────
-- Die Empfaenger-Suche braucht Indizes auf group_tasks(task_id),
-- group_members(group_id), note_shares(note_id), spending_members(...).
-- Die legt backend/models/release_indexes.sql an (nur wenn sie fehlen).

-- ── 9) OPTIONAL, ERST NACH DEM RELEASE DER NEUEN APP-VERSION ──────────────
-- Die neue App hoert nur noch auf die Pings oben. Sobald keine alte Version
-- mehr in Umlauf ist, koennen die Tabellen aus der postgres_changes-
-- Publikation raus. Das spart Supabase das Mitlesen jeder Aenderung (WAL).
-- Zum Ausfuehren die Kommentarzeichen entfernen:
--
-- DO $$
-- DECLARE t text;
-- BEGIN
--   FOREACH t IN ARRAY ARRAY['tasks','group_tasks','groups','group_members','notes','note_shares',
--                            'note_connections','spending_groups','spending_members','spending_expenses',
--                            'spending_custom_categories','spending_overrides','group_messages','user_status'] LOOP
--     IF EXISTS (SELECT 1 FROM pg_publication_tables
--                 WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
--       EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
--     END IF;
--   END LOOP;
-- END $$;

-- ── Test (optional) ──────────────────────────────────────────────────────
--   SELECT tgname, tgrelid::regclass FROM pg_trigger WHERE tgname LIKE 'rt\_%' ORDER BY 2, 1;
