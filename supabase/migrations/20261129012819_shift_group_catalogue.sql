-- Dynamic shift groups, phase 1 (database): groups and subgroups become lists
-- that an organisation owns, instead of five fixed groups copied onto every
-- roster day.
--
--   shift_groups     one list per ORGANISATION. Unlimited, named, coloured from
--                    a fixed palette. Every organisation has exactly one LOCKED
--                    system group, Office (system_key 'office'), for full-time
--                    shifts: it can be recoloured and reordered, never renamed,
--                    archived or deleted.
--   shift_subgroups  one list per SUB-DEPARTMENT, under a group. Sub-departments
--                    create them freely. Under Office there is exactly one,
--                    LOCKED: Administration (system_key 'administration'),
--                    created for every sub-department automatically.
--
-- Archive, don't delete: archived rows stay readable (past shifts still show
-- them); pickers hide them. A row that anything references cannot be deleted
-- (the foreign keys refuse). A rename relabels everywhere, past shifts
-- included (user decision 2026-11-29).
--
-- Tenancy is enforced by keys, not by trust: subgroup → group is a composite
-- key on (group, organisation), shift → subgroup on (subgroup, organisation,
-- sub-department), so nothing can point at another organisation's list.
--
-- Transition (expand only — nothing is dropped here): roster_subgroups,
-- template_groups, template_subgroups and shifts each gain a NOT NULL link to
-- the lists, kept filled by triggers so every existing write path keeps
-- working unchanged. Phase 2 rewrites those paths onto the lists; phase 8
-- drops rosters / roster_groups / roster_subgroups and the links' old twins.
--
-- Palette tokens are names, not hex: the client maps each to tested light and
-- dark shades (phase 4).

-- ── 1. Groups ───────────────────────────────────────────────────────────────
CREATE TABLE public.shift_groups (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
    name            text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 60),
    color           text NOT NULL DEFAULT 'blue' CHECK (color IN (
                        'blue', 'sky', 'cyan', 'teal', 'emerald', 'green', 'lime',
                        'amber', 'orange', 'red', 'rose', 'pink', 'violet', 'indigo')),
    sort_order      integer NOT NULL DEFAULT 0,
    system_key      text CHECK (system_key IN ('office')),
    archived_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shift_groups_id_org_key UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX shift_groups_org_name_key ON public.shift_groups (organization_id, lower(name));
CREATE UNIQUE INDEX shift_groups_org_system_key ON public.shift_groups (organization_id, system_key)
    WHERE system_key IS NOT NULL;

COMMENT ON TABLE public.shift_groups IS
    'An organisation''s shift groups (unlimited). system_key ''office'' = the locked full-time group every organisation has.';

-- ── 2. Subgroups ────────────────────────────────────────────────────────────
CREATE TABLE public.shift_subgroups (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id    uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
    sub_department_id  uuid NOT NULL REFERENCES public.sub_departments (id) ON DELETE CASCADE,
    group_id           uuid NOT NULL,
    name               text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 60),
    sort_order         integer NOT NULL DEFAULT 0,
    required_headcount integer NOT NULL DEFAULT 0 CHECK (required_headcount >= 0),
    min_headcount      integer NOT NULL DEFAULT 0 CHECK (min_headcount >= 0),
    system_key         text CHECK (system_key IN ('administration')),
    archived_at        timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shift_subgroups_group_fkey FOREIGN KEY (group_id, organization_id)
        REFERENCES public.shift_groups (id, organization_id) ON DELETE CASCADE,
    CONSTRAINT shift_subgroups_scope_key UNIQUE (id, organization_id, sub_department_id)
);
CREATE UNIQUE INDEX shift_subgroups_name_key
    ON public.shift_subgroups (sub_department_id, group_id, lower(name));
CREATE UNIQUE INDEX shift_subgroups_administration_key
    ON public.shift_subgroups (sub_department_id) WHERE system_key = 'administration';
CREATE INDEX shift_subgroups_group_idx ON public.shift_subgroups (group_id);
CREATE INDEX shift_subgroups_org_idx   ON public.shift_subgroups (organization_id);

COMMENT ON TABLE public.shift_subgroups IS
    'A sub-department''s subgroups under its organisation''s groups (unlimited). Headcounts are defaults. system_key ''administration'' = the locked one under Office.';

CREATE TRIGGER update_shift_groups_updated_at BEFORE UPDATE ON public.shift_groups
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_shift_subgroups_updated_at BEFORE UPDATE ON public.shift_subgroups
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ── 3. Rules: trimming, locks, immutables, Office holds only Administration ─
CREATE OR REPLACE FUNCTION public.fn_shift_group_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- A cascade from the organisation passes: the parent is already gone.
        IF OLD.system_key IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
            RAISE EXCEPTION 'The % group belongs to every organisation and cannot be deleted.', OLD.name
                USING ERRCODE = 'check_violation', HINT = 'SYSTEM_GROUP_LOCKED';
        END IF;
        RETURN OLD;
    END IF;

    NEW.name := btrim(NEW.name);

    IF TG_OP = 'UPDATE' THEN
        IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
           OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
            RAISE EXCEPTION 'A group cannot move to another organisation or change its system role.'
                USING ERRCODE = 'check_violation', HINT = 'GROUP_IMMUTABLE';
        END IF;
        IF OLD.system_key IS NOT NULL
           AND (NEW.name IS DISTINCT FROM OLD.name OR NEW.archived_at IS NOT NULL) THEN
            RAISE EXCEPTION 'The % group is locked: it can be recoloured and reordered, not renamed or archived.', OLD.name
                USING ERRCODE = 'check_violation', HINT = 'SYSTEM_GROUP_LOCKED';
        END IF;
        -- Archiving hides a group from pickers; its upcoming shifts must go first.
        IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.shifts s
                         JOIN public.shift_subgroups x ON x.id = s.subgroup_id
                        WHERE x.group_id = NEW.id AND NOT s.is_cancelled AND s.start_at > now()) THEN
            RAISE EXCEPTION 'The % group still has upcoming shifts. Move or delete them before archiving it.', OLD.name
                USING ERRCODE = 'check_violation', HINT = 'GROUP_HAS_UPCOMING_SHIFTS';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_shift_group_rules
    BEFORE INSERT OR UPDATE OR DELETE ON public.shift_groups
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_group_rules();

CREATE OR REPLACE FUNCTION public.fn_shift_subgroup_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_group public.shift_groups%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- Cascades from the group, sub-department or organisation pass.
        IF OLD.system_key IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.shift_groups g WHERE g.id = OLD.group_id)
           AND EXISTS (SELECT 1 FROM public.sub_departments s WHERE s.id = OLD.sub_department_id) THEN
            RAISE EXCEPTION 'The % subgroup belongs to every sub-department and cannot be deleted.', OLD.name
                USING ERRCODE = 'check_violation', HINT = 'SYSTEM_SUBGROUP_LOCKED';
        END IF;
        RETURN OLD;
    END IF;

    NEW.name := btrim(NEW.name);

    IF TG_OP = 'UPDATE' THEN
        IF NEW.organization_id   IS DISTINCT FROM OLD.organization_id
           OR NEW.sub_department_id IS DISTINCT FROM OLD.sub_department_id
           OR NEW.group_id       IS DISTINCT FROM OLD.group_id
           OR NEW.system_key     IS DISTINCT FROM OLD.system_key THEN
            RAISE EXCEPTION 'A subgroup cannot move to another group, sub-department or organisation.'
                USING ERRCODE = 'check_violation', HINT = 'SUBGROUP_IMMUTABLE';
        END IF;
        IF OLD.system_key IS NOT NULL
           AND (NEW.name IS DISTINCT FROM OLD.name OR NEW.archived_at IS NOT NULL) THEN
            RAISE EXCEPTION 'The % subgroup is locked: it cannot be renamed or archived.', OLD.name
                USING ERRCODE = 'check_violation', HINT = 'SYSTEM_SUBGROUP_LOCKED';
        END IF;
        IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.shifts s
                        WHERE s.subgroup_id = NEW.id AND NOT s.is_cancelled AND s.start_at > now()) THEN
            RAISE EXCEPTION 'The % subgroup still has upcoming shifts. Move or delete them before archiving it.', OLD.name
                USING ERRCODE = 'check_violation', HINT = 'SUBGROUP_HAS_UPCOMING_SHIFTS';
        END IF;
        RETURN NEW;
    END IF;

    IF NOT EXISTS (SELECT 1
                     FROM public.sub_departments s
                     JOIN public.departments d ON d.id = s.department_id
                    WHERE s.id = NEW.sub_department_id
                      AND d.organization_id = NEW.organization_id) THEN
        RAISE EXCEPTION 'The sub-department is not in this organisation.'
            USING ERRCODE = 'check_violation', HINT = 'SUBGROUP_SCOPE_MISMATCH';
    END IF;

    SELECT * INTO v_group FROM public.shift_groups g WHERE g.id = NEW.group_id;
    IF v_group.archived_at IS NOT NULL THEN
        RAISE EXCEPTION 'The % group is archived; restore it before adding subgroups.', v_group.name
            USING ERRCODE = 'check_violation', HINT = 'GROUP_ARCHIVED';
    END IF;
    IF (v_group.system_key IS NOT DISTINCT FROM 'office')
       <> (NEW.system_key IS NOT DISTINCT FROM 'administration') THEN
        RAISE EXCEPTION 'The Office group holds only its Administration subgroup.'
            USING ERRCODE = 'check_violation', HINT = 'OFFICE_ADMINISTRATION_ONLY';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_shift_subgroup_rules
    BEFORE INSERT OR UPDATE OR DELETE ON public.shift_subgroups
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_subgroup_rules();

-- ── 4. Every organisation has Office; every sub-department has Administration
CREATE OR REPLACE FUNCTION public.fn_seed_organization_office_group()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    INSERT INTO public.shift_groups (organization_id, name, color, sort_order, system_key)
    VALUES (NEW.id, 'Office', 'cyan', 0, 'office');
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_seed_organization_office_group
    AFTER INSERT ON public.organizations
    FOR EACH ROW EXECUTE FUNCTION public.fn_seed_organization_office_group();

CREATE OR REPLACE FUNCTION public.fn_seed_sub_department_administration()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, system_key)
    SELECT d.organization_id, NEW.id, g.id, 'Administration', 'administration'
      FROM public.departments d
      JOIN public.shift_groups g ON g.organization_id = d.organization_id AND g.system_key = 'office'
     WHERE d.id = NEW.department_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The organisation of this sub-department has no Office group.'
            USING ERRCODE = 'check_violation', HINT = 'NO_OFFICE_GROUP';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_seed_sub_department_administration
    AFTER INSERT ON public.sub_departments
    FOR EACH ROW EXECUTE FUNCTION public.fn_seed_sub_department_administration();

-- ── 5. Backfill the lists from what exists ──────────────────────────────────
-- Groups: the five fixed groups each organisation has rosters for, coloured
-- and ordered as the client showed them (GROUP_COLORS / ALL_GROUP_TYPES). The
-- legacy keys are read here once and never again.
INSERT INTO public.shift_groups (organization_id, name, color, sort_order, system_key)
SELECT DISTINCT r.organization_id, rg.name,
       CASE rg.external_id WHEN 'convention_centre' THEN 'blue'
                           WHEN 'exhibition_centre' THEN 'emerald'
                           WHEN 'theatre'           THEN 'red'
                           WHEN 'the_cutaway'       THEN 'amber'
                           WHEN 'office'            THEN 'cyan' END,
       CASE rg.external_id WHEN 'convention_centre' THEN 1
                           WHEN 'exhibition_centre' THEN 2
                           WHEN 'theatre'           THEN 3
                           WHEN 'the_cutaway'       THEN 4
                           WHEN 'office'            THEN 5 END,
       CASE WHEN rg.external_id = 'office' THEN 'office' END
  FROM public.roster_groups rg
  JOIN public.rosters r ON r.id = rg.roster_id;

INSERT INTO public.shift_groups (organization_id, name, color, sort_order, system_key)
SELECT o.id, 'Office', 'cyan', 0, 'office'
  FROM public.organizations o
 WHERE NOT EXISTS (SELECT 1 FROM public.shift_groups g
                    WHERE g.organization_id = o.id AND g.system_key = 'office');

-- Administration for every sub-department.
INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, system_key)
SELECT d.organization_id, s.id, g.id, 'Administration', 'administration'
  FROM public.sub_departments s
  JOIN public.departments d  ON d.id = s.department_id
  JOIN public.shift_groups g ON g.organization_id = d.organization_id AND g.system_key = 'office';

-- Roster subgroups collapse to one row per (sub-department, group, name).
INSERT INTO public.shift_subgroups
       (organization_id, sub_department_id, group_id, name, sort_order, required_headcount, min_headcount)
SELECT DISTINCT ON (r.sub_department_id, g.id, lower(btrim(rs.name)))
       r.organization_id, r.sub_department_id, g.id, btrim(rs.name),
       rs.sort_order, rs.required_headcount, rs.min_headcount
  FROM public.roster_subgroups rs
  JOIN public.roster_groups rg ON rg.id = rs.roster_group_id
  JOIN public.rosters r        ON r.id = rg.roster_id
  JOIN public.shift_groups g   ON g.organization_id = r.organization_id AND lower(g.name) = lower(rg.name)
 WHERE g.system_key IS NULL
 ORDER BY r.sub_department_id, g.id, lower(btrim(rs.name)), rs.sort_order, rs.created_at;

-- Template subgroups the rosters never had.
INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, sort_order)
SELECT DISTINCT ON (t.sub_department_id, g.id, lower(btrim(ts.name)))
       t.organization_id, t.sub_department_id, g.id, btrim(ts.name), ts.sort_order
  FROM public.template_subgroups ts
  JOIN public.template_groups tg ON tg.id = ts.group_id
  JOIN public.roster_templates t ON t.id = tg.template_id
  JOIN public.shift_groups g     ON g.organization_id = t.organization_id AND lower(g.name) = lower(tg.name)
 WHERE g.system_key IS NULL
 ORDER BY t.sub_department_id, g.id, lower(btrim(ts.name)), ts.sort_order
ON CONFLICT (sub_department_id, group_id, lower(name)) DO NOTHING;

-- ── 6. Resolvers the transition links use ───────────────────────────────────
CREATE OR REPLACE FUNCTION internal.resolve_shift_group(p_org uuid, p_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_id uuid;
BEGIN
    SELECT g.id INTO v_id FROM public.shift_groups g
     WHERE g.organization_id = p_org AND lower(g.name) = lower(btrim(p_name));
    IF v_id IS NULL THEN
        RAISE EXCEPTION 'This organisation has no group called "%".', p_name
            USING ERRCODE = 'check_violation', HINT = 'UNKNOWN_GROUP';
    END IF;
    RETURN v_id;
END;
$function$;

-- Finds the subgroup, or creates it (a sub-department creates subgroups
-- freely). Under Office it is always the sub-department's Administration.
CREATE OR REPLACE FUNCTION internal.resolve_shift_subgroup(
    p_org uuid, p_sub_dept uuid, p_group uuid, p_name text,
    p_required integer DEFAULT 0, p_min integer DEFAULT 0)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_id uuid;
BEGIN
    IF EXISTS (SELECT 1 FROM public.shift_groups g WHERE g.id = p_group AND g.system_key = 'office') THEN
        SELECT s.id INTO v_id FROM public.shift_subgroups s
         WHERE s.sub_department_id = p_sub_dept AND s.system_key = 'administration';
        RETURN v_id;
    END IF;

    SELECT s.id INTO v_id FROM public.shift_subgroups s
     WHERE s.sub_department_id = p_sub_dept AND s.group_id = p_group
       AND lower(s.name) = lower(btrim(p_name));
    IF v_id IS NULL THEN
        INSERT INTO public.shift_subgroups
               (organization_id, sub_department_id, group_id, name, required_headcount, min_headcount)
        VALUES (p_org, p_sub_dept, p_group, p_name, coalesce(p_required, 0), coalesce(p_min, 0))
        RETURNING id INTO v_id;
    END IF;
    RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION internal.resolve_shift_group(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.resolve_shift_subgroup(uuid, uuid, uuid, text, integer, integer)
    FROM PUBLIC, anon, authenticated;

-- ── 7. Link columns, filled without firing the existing row triggers ────────
-- A plain UPDATE would run every shift trigger (past-shift lock, published
-- freeze, version bump, event capture, notifications) for a column those
-- triggers know nothing about. replica skips them for this backfill only.
-- replica also skips foreign-key checks, so the keys are added AFTER it: ADD
-- CONSTRAINT then validates every backfilled row. Session-level SET (reset
-- below) because SET LOCAL is a no-op when a runner applies outside a
-- transaction.
ALTER TABLE public.roster_subgroups   ADD COLUMN subgroup_id uuid;
ALTER TABLE public.template_groups    ADD COLUMN group_id    uuid;
ALTER TABLE public.template_subgroups ADD COLUMN subgroup_id uuid;
ALTER TABLE public.shifts             ADD COLUMN subgroup_id uuid;

SET session_replication_role = replica;

UPDATE public.roster_subgroups rs
   SET subgroup_id = internal.resolve_shift_subgroup(
           r.organization_id, r.sub_department_id,
           internal.resolve_shift_group(r.organization_id, rg.name), rs.name)
  FROM public.roster_groups rg
  JOIN public.rosters r ON r.id = rg.roster_id
 WHERE rg.id = rs.roster_group_id;

UPDATE public.template_groups tg
   SET group_id = internal.resolve_shift_group(t.organization_id, tg.name)
  FROM public.roster_templates t
 WHERE t.id = tg.template_id;

UPDATE public.template_subgroups ts
   SET subgroup_id = internal.resolve_shift_subgroup(t.organization_id, t.sub_department_id, tg.group_id, ts.name)
  FROM public.template_groups tg
  JOIN public.roster_templates t ON t.id = tg.template_id
 WHERE tg.id = ts.group_id;

UPDATE public.shifts s
   SET subgroup_id = rs.subgroup_id
  FROM public.roster_subgroups rs
 WHERE rs.id = s.roster_subgroup_id;

SET session_replication_role = origin;

ALTER TABLE public.roster_subgroups   ALTER COLUMN subgroup_id SET NOT NULL;
ALTER TABLE public.template_groups    ALTER COLUMN group_id    SET NOT NULL;
ALTER TABLE public.template_subgroups ALTER COLUMN subgroup_id SET NOT NULL;
ALTER TABLE public.shifts             ALTER COLUMN subgroup_id SET NOT NULL;
-- Subgroups belong to a sub-department, and a NULL here would let the
-- composite key below pass unchecked (MATCH SIMPLE). No shift lacks one.
ALTER TABLE public.shifts             ALTER COLUMN sub_department_id SET NOT NULL;

ALTER TABLE public.roster_subgroups ADD CONSTRAINT roster_subgroups_subgroup_id_fkey
    FOREIGN KEY (subgroup_id) REFERENCES public.shift_subgroups (id);
ALTER TABLE public.template_groups ADD CONSTRAINT template_groups_group_id_fkey
    FOREIGN KEY (group_id) REFERENCES public.shift_groups (id);
ALTER TABLE public.template_subgroups ADD CONSTRAINT template_subgroups_subgroup_id_fkey
    FOREIGN KEY (subgroup_id) REFERENCES public.shift_subgroups (id);
ALTER TABLE public.shifts ADD CONSTRAINT shifts_subgroup_scope_fkey
    FOREIGN KEY (subgroup_id, organization_id, sub_department_id)
    REFERENCES public.shift_subgroups (id, organization_id, sub_department_id);
CREATE INDEX idx_shifts_subgroup ON public.shifts (subgroup_id);

-- ── 8. Transition links: the old write paths keep the new columns filled ────
-- Roster subgroups: a new one resolves (or creates) its list entry; a rename
-- relabels the list entry, because a rename relabels everywhere.
CREATE OR REPLACE FUNCTION public.fn_roster_subgroup_catalogue_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_org   uuid;
    v_sub   uuid;
    v_group uuid;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.roster_group_id IS NOT DISTINCT FROM OLD.roster_group_id THEN
        IF NEW.name IS DISTINCT FROM OLD.name THEN
            UPDATE public.shift_subgroups SET name = NEW.name
             WHERE id = OLD.subgroup_id AND system_key IS NULL;
        END IF;
        NEW.subgroup_id := OLD.subgroup_id;
        RETURN NEW;
    END IF;

    SELECT r.organization_id, r.sub_department_id,
           internal.resolve_shift_group(r.organization_id, rg.name)
      INTO v_org, v_sub, v_group
      FROM public.roster_groups rg
      JOIN public.rosters r ON r.id = rg.roster_id
     WHERE rg.id = NEW.roster_group_id;

    NEW.subgroup_id := internal.resolve_shift_subgroup(
        v_org, v_sub, v_group, NEW.name, NEW.required_headcount, NEW.min_headcount);
    RETURN NEW;
END;
$function$;

-- zz: after trg_roster_subgroup_rules has trimmed the name and applied the
-- Office rule.
CREATE TRIGGER trg_roster_subgroup_zz_catalogue_link
    BEFORE INSERT OR UPDATE OF name, roster_group_id ON public.roster_subgroups
    FOR EACH ROW EXECUTE FUNCTION public.fn_roster_subgroup_catalogue_link();

-- Shifts written the old way (a roster subgroup, no subgroup_id) take their
-- subgroup from that roster subgroup. A writer that sends subgroup_id itself
-- (the new way) is left alone.
CREATE OR REPLACE FUNCTION public.fn_shift_subgroup_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF NEW.roster_subgroup_id IS NOT NULL
       AND ((TG_OP = 'INSERT' AND NEW.subgroup_id IS NULL)
            OR (TG_OP = 'UPDATE'
                AND NEW.roster_subgroup_id IS DISTINCT FROM OLD.roster_subgroup_id
                AND NEW.subgroup_id IS NOT DISTINCT FROM OLD.subgroup_id)) THEN
        SELECT rs.subgroup_id INTO NEW.subgroup_id
          FROM public.roster_subgroups rs WHERE rs.id = NEW.roster_subgroup_id;
    END IF;
    RETURN NEW;
END;
$function$;

-- 000: the FIRST BEFORE trigger (sorts before trg_00_…), so every later
-- trigger — placement, the Office rule — sees subgroup_id filled.
CREATE TRIGGER trg_000_shift_subgroup_link
    BEFORE INSERT OR UPDATE OF roster_subgroup_id ON public.shifts
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_subgroup_link();

-- Template groups resolve by name within the template's organisation; a
-- caller that already sends group_id must stay inside that organisation.
CREATE OR REPLACE FUNCTION public.fn_template_group_catalogue_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_org uuid;
BEGIN
    SELECT t.organization_id INTO v_org FROM public.roster_templates t WHERE t.id = NEW.template_id;
    IF NEW.group_id IS NULL THEN
        NEW.group_id := internal.resolve_shift_group(v_org, NEW.name);
    ELSIF NOT EXISTS (SELECT 1 FROM public.shift_groups g
                       WHERE g.id = NEW.group_id AND g.organization_id = v_org) THEN
        RAISE EXCEPTION 'The group is not in this template''s organisation.'
            USING ERRCODE = 'check_violation', HINT = 'GROUP_SCOPE_MISMATCH';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_template_group_zz_catalogue_link
    BEFORE INSERT OR UPDATE OF group_id, template_id ON public.template_groups
    FOR EACH ROW EXECUTE FUNCTION public.fn_template_group_catalogue_link();

-- Template subgroups resolve (or create) under the template's sub-department;
-- a caller that sends subgroup_id must match that sub-department and group.
CREATE OR REPLACE FUNCTION public.fn_template_subgroup_catalogue_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_org   uuid;
    v_sub   uuid;
    v_group uuid;
BEGIN
    SELECT t.organization_id, t.sub_department_id, tg.group_id
      INTO v_org, v_sub, v_group
      FROM public.template_groups tg
      JOIN public.roster_templates t ON t.id = tg.template_id
     WHERE tg.id = NEW.group_id;

    IF NEW.subgroup_id IS NULL
       OR (TG_OP = 'UPDATE' AND NEW.name IS DISTINCT FROM OLD.name
           AND NEW.subgroup_id IS NOT DISTINCT FROM OLD.subgroup_id) THEN
        NEW.subgroup_id := internal.resolve_shift_subgroup(v_org, v_sub, v_group, NEW.name);
    ELSIF NOT EXISTS (SELECT 1 FROM public.shift_subgroups s
                       WHERE s.id = NEW.subgroup_id
                         AND s.sub_department_id = v_sub AND s.group_id = v_group) THEN
        RAISE EXCEPTION 'The subgroup is not under this template''s group and sub-department.'
            USING ERRCODE = 'check_violation', HINT = 'SUBGROUP_SCOPE_MISMATCH';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_template_subgroup_zz_catalogue_link
    BEFORE INSERT OR UPDATE OF name, group_id, subgroup_id ON public.template_subgroups
    FOR EACH ROW EXECUTE FUNCTION public.fn_template_subgroup_catalogue_link();

-- ── 9. Access ───────────────────────────────────────────────────────────────
-- Read: members of the organisation. Groups: organisation admins (org.manage).
-- Subgroups: whoever edits rosters or manages templates for that sub-department.
-- Column grants keep system_key and the scope columns out of clients' reach.
CREATE OR REPLACE FUNCTION public.can_manage_shift_subgroups(p_sub_dept_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT auth.uid() IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.sub_departments s
          JOIN public.departments d ON d.id = s.department_id
         WHERE s.id = p_sub_dept_id
           AND (public.user_has_action_in_scope('roster.edit', d.organization_id, d.id, s.id)
                OR public.user_has_action_in_scope('template.manage', d.organization_id, d.id, s.id)));
$function$;
REVOKE ALL ON FUNCTION public.can_manage_shift_subgroups(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_shift_subgroups(uuid) TO authenticated, service_role;

ALTER TABLE public.shift_groups    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_subgroups ENABLE ROW LEVEL SECURITY;

CREATE POLICY shift_groups_select ON public.shift_groups FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));
CREATE POLICY shift_groups_insert ON public.shift_groups FOR INSERT TO authenticated
    WITH CHECK (public.is_org_admin(organization_id));
CREATE POLICY shift_groups_update ON public.shift_groups FOR UPDATE TO authenticated
    USING (public.is_org_admin(organization_id)) WITH CHECK (public.is_org_admin(organization_id));
CREATE POLICY shift_groups_delete ON public.shift_groups FOR DELETE TO authenticated
    USING (public.is_org_admin(organization_id));

CREATE POLICY shift_subgroups_select ON public.shift_subgroups FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));
CREATE POLICY shift_subgroups_insert ON public.shift_subgroups FOR INSERT TO authenticated
    WITH CHECK (public.can_manage_shift_subgroups(sub_department_id));
CREATE POLICY shift_subgroups_update ON public.shift_subgroups FOR UPDATE TO authenticated
    USING (public.can_manage_shift_subgroups(sub_department_id))
    WITH CHECK (public.can_manage_shift_subgroups(sub_department_id));
CREATE POLICY shift_subgroups_delete ON public.shift_subgroups FOR DELETE TO authenticated
    USING (public.can_manage_shift_subgroups(sub_department_id));

REVOKE ALL ON public.shift_groups, public.shift_subgroups FROM anon, authenticated;
GRANT SELECT, DELETE ON public.shift_groups, public.shift_subgroups TO authenticated;
GRANT INSERT (organization_id, name, color, sort_order)      ON public.shift_groups TO authenticated;
GRANT UPDATE (name, color, sort_order, archived_at)          ON public.shift_groups TO authenticated;
GRANT INSERT (organization_id, sub_department_id, group_id, name, sort_order,
              required_headcount, min_headcount)             ON public.shift_subgroups TO authenticated;
GRANT UPDATE (name, sort_order, required_headcount, min_headcount, archived_at)
                                                             ON public.shift_subgroups TO authenticated;
GRANT ALL ON public.shift_groups, public.shift_subgroups TO service_role;
