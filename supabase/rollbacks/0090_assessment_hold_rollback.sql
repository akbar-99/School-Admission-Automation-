-- ============================================================================
-- !!! DO NOT RUN THIS AS PART OF INSTALLING 0090 !!!
-- This is the UNDO file. Put the previous version of the app back first,
-- then run this. It refuses to run while any child is still on hold: bring
-- them back (Admin -> On hold) or mark them withdrawn and clear the result.
--
-- Postgres can't drop one enum value, so the type is rebuilt without it.
-- ============================================================================
begin;

do $$
begin
  if exists (select 1 from assessment_results where outcome::text = 'HOLD') then
    raise exception 'Children are still on hold after their assessment — bring them back first, then run this rollback.';
  end if;
end $$;

alter type assessment_outcome rename to assessment_outcome_old;
create type assessment_outcome as enum ('PASS', 'FAIL');
alter table assessment_results
  alter column outcome type assessment_outcome using outcome::text::assessment_outcome;
drop type assessment_outcome_old;

commit;
