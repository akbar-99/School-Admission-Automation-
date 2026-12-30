-- ============================================================================
-- 0091 — Keep every assessment a teacher conducted.
--
-- assessment_results holds one row per application, so "Grant retest" (0073)
-- and "Change class" (0085) delete the first result to make room for the
-- next one. The teacher who did the first assessment then lost it from their
-- count, and teachers are paid per assessment.
--
-- A deleted result is now copied to past_assessments by a trigger, so every
-- path that replaces a result is covered. If the result is put back (a class
-- change that failed or was cancelled), the copy goes away again, so nothing
-- is counted twice. Deleting the whole application still removes both.
--
-- The end of the file brings back the assessments already lost this way.
-- Safe to run twice.
-- ============================================================================

create table if not exists past_assessments (
  id             uuid primary key,  -- the assessment_results id it had
  application_id uuid not null references applications(id) on delete cascade,
  slot_id        uuid references assessment_slots(id) on delete set null,
  teacher_id     uuid references users(id) on delete set null,
  grade          text,              -- the class it was for, which may change later
  outcome        assessment_outcome not null,
  remarks        text,
  subjects       jsonb,
  created_at     timestamptz not null,
  archived_at    timestamptz not null default now()
);
create index if not exists idx_past_assessments_teacher on past_assessments(teacher_id);
create index if not exists idx_past_assessments_application on past_assessments(application_id);

-- Server only: RLS on with no policies.
alter table past_assessments enable row level security;
revoke all on table past_assessments from anon, authenticated;
grant all on table past_assessments to service_role;

create or replace function keep_past_assessment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    delete from past_assessments where id = new.id;
    return null;
  end if;

  -- No application left means the whole application is being deleted.
  insert into past_assessments (id, application_id, slot_id, teacher_id, grade, outcome, remarks, subjects, created_at)
  select old.id, a.id,
         coalesce(
           (select s.id from assessment_slots s where s.id = old.slot_id),
           (select s.id from assessment_slots s where s.application_id = a.id and s.teacher_id = old.teacher_id limit 1)),
         (select u.id from users u where u.id = old.teacher_id),
         a.grade_applying, old.outcome, old.remarks, to_jsonb(old.subjects), old.created_at
    from applications a
   where a.id = old.application_id
  on conflict (id) do nothing;
  return null;
end $$;
revoke all on function keep_past_assessment() from public, anon, authenticated;

drop trigger if exists trg_keep_past_assessment on assessment_results;
create trigger trg_keep_past_assessment
  after insert or delete on assessment_results
  for each row execute function keep_past_assessment();

-- ---------------------------------------------------------------------------
-- Bring back what was already lost: class changes (the full old result is in
-- the change row) ...
-- ---------------------------------------------------------------------------
insert into past_assessments (id, application_id, slot_id, teacher_id, grade, outcome, remarks, subjects, created_at)
select x.id, c.application_id,
       (select s.id from assessment_slots s where s.id = coalesce(x.slot_id, x.linked_slot)),
       (select u.id from users u where u.id = x.teacher_id),
       x.grade, x.outcome, x.remarks, to_jsonb(x.subjects), x.created_at
  from application_class_changes c
  cross join lateral (
    select r.*, c.old_slot_id as linked_slot, c.from_grade as grade
      from jsonb_populate_record(null::assessment_results, c.old_result) r
     where c.old_result is not null and c.status in ('awaiting_assessment', 'applied')
    union all
    select r.*, null::uuid, c.to_grade
      from jsonb_populate_record(null::assessment_results, c.new_result) r
     where c.new_result is not null and c.status = 'failed'
  ) x
 where not exists (select 1 from assessment_results r where r.id = x.id)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- ... and retests. The audit log has who recorded the result, when, the
-- outcome and the remarks. The subject scores were not kept anywhere.
-- ---------------------------------------------------------------------------
insert into past_assessments (id, application_id, slot_id, teacher_id, grade, outcome, remarks, created_at)
select md5('retest-' || g.id)::uuid, a.id, slot.id,
       (select u.id from users u where u.id = rec.actor_id),
       a.grade_applying, (g.details->>'previous_outcome')::assessment_outcome,
       g.details->>'previous_remarks', rec.created_at
  from audit_logs g
  join applications a on a.id::text = g.entity_id
  cross join lateral (
    select l.actor_id, l.created_at
      from audit_logs l
     where l.action = 'assessment.result_recorded' and l.entity_id = g.entity_id and l.created_at < g.created_at
     order by l.created_at desc limit 1
  ) rec
  left join lateral (
    select s.id
      from audit_logs b
      join assessment_slots s
        on s.id::text = b.details->>'slot_id'
        or (s.teacher_id::text = b.details->>'teacher_id' and s.starts_at = (b.details->>'starts_at')::timestamptz)
     where b.entity_id = g.entity_id
       and b.action in ('assessment.slot_booked', 'assessment.assigned', 'assessment.logged_external')
       and b.created_at < rec.created_at
       and s.teacher_id = rec.actor_id
     order by b.created_at desc limit 1
  ) slot on true
 where g.action = 'admin.grant_retest'
   and g.details->>'previous_outcome' is not null
   -- Already kept by the trigger (the log is written moments after the result).
   and not exists (
     select 1 from past_assessments p
      where p.application_id = a.id
        and p.created_at between rec.created_at - interval '5 minutes' and rec.created_at + interval '5 minutes')
on conflict (id) do nothing;

-- What was brought back, per teacher.
select coalesce(u.full_name, 'Unknown') as teacher, count(*) as assessments_brought_back
  from past_assessments p left join users u on u.id = p.teacher_id
 group by 1 order by 2 desc, 1;
