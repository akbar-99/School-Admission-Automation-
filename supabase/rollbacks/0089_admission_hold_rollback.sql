-- ============================================================================
-- !!! DO NOT RUN THIS AS PART OF INSTALLING 0089 !!!
-- This is the UNDO file. Run it only if you want to REMOVE the "Hold for a
-- later year" feature again. To install: run 0089_admission_hold.sql, then
-- the test file — never this one.
-- ============================================================================
-- Rollback for 0089: removes the hold/bring-back functions and the hold
-- columns. Refuses to run while any student is still on hold — dropping the
-- columns would lose where they were and why. Bring them back first (Admin →
-- On hold → open the student → Bring back), then run this.
-- ============================================================================

do $$
begin
  if exists (select 1 from applications where on_hold_at is not null) then
    raise exception 'Students are still on hold — bring them back first, then run this rollback.';
  end if;
end $$;

drop function if exists admin_resume_admission(uuid, uuid, uuid);
drop function if exists admin_hold_admission(uuid, integer, text, uuid);

drop index if exists idx_applications_on_hold;

alter table applications
  drop column if exists on_hold_from_grade,
  drop column if exists on_hold_from_section_id,
  drop column if exists on_hold_by,
  drop column if exists on_hold_reason,
  drop column if exists on_hold_for_year,
  drop column if exists on_hold_at;
