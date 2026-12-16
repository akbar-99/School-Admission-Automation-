-- ============================================================================
-- 0089 — Hold an admission for a later academic year.
--
-- A family that has paid and been given an admission number sometimes turns
-- out to want a LATER year (e.g. 2028-29 instead of 2027-28). They keep the
-- admission and what they paid (no refund, no extra charge), but they must
-- not take a seat, sit on a class roster, or be sent to Broadway for the
-- current admission year.
--
-- Like a withdrawal (0053), a hold is layered on top of `status` — the
-- family really did pay and enrol, so funnel stats stay true. Unlike a
-- withdrawal it is temporary and gives the class up completely: the seat is
-- freed and section_id is cleared (where they were is kept in
-- on_hold_from_section_id / on_hold_from_grade). When they come back, the
-- admin picks whichever class and section fits them then; no new assessment
-- and no new payment. The admission number never changes (it comes from one
-- global sequence, not a per-year one).
--
--   admin_hold_admission(app, for_year, reason, actor)
--     ENROLLED or NEEDS_ADMIN (paid) only; frees the seat; clears the
--     section; marks the Google Sheet row as not synced so it is re-added on
--     return.
--   admin_resume_admission(app, section, actor)
--     takes a seat in the chosen section (any class), sets the class to that
--     section's grade, gives an admission number if they never had one,
--     sets ENROLLED and clears the hold.
--
-- Broadway, Google Sheets and messages are handled by the server around
-- these calls (they are external). Both functions take the acting user's id
-- from the server (which gets it from the logged-in session), so EXECUTE is
-- revoked from the browser-facing roles and granted to service_role only.
-- ============================================================================

-- on_hold_from_section_id deliberately has NO foreign key: applications has
-- exactly one link to sections (section_id), and the app's queries embed
-- "sections(...)" from applications relying on that. A second link would
-- make every one of those embeds ambiguous to the API and break them.
alter table applications
  add column if not exists on_hold_at              timestamptz,
  add column if not exists on_hold_for_year        integer check (on_hold_for_year between 2000 and 2100),
  add column if not exists on_hold_reason          text,
  add column if not exists on_hold_by              uuid references users(id) on delete set null,
  add column if not exists on_hold_from_section_id uuid,
  add column if not exists on_hold_from_grade      text;

create index if not exists idx_applications_on_hold
  on applications(on_hold_at) where on_hold_at is not null;

-- ---------------------------------------------------------------------------
create or replace function admin_hold_admission(
  p_application uuid,
  p_for_year    integer,
  p_reason      text,
  p_actor       uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app applications;
begin
  select * into v_app from applications where id = p_application for update;
  if v_app.id is null then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;
  if v_app.on_hold_at is not null then
    return jsonb_build_object('status', 'ALREADY_ON_HOLD', 'for_year', v_app.on_hold_for_year);
  end if;
  if v_app.withdrawn_at is not null then
    return jsonb_build_object('status', 'WITHDRAWN');
  end if;
  -- Paid only. PAYMENT_COMPLETED is the short in-between moment while
  -- enrolment is still running, so it is refused rather than raced.
  if v_app.status not in ('ENROLLED', 'NEEDS_ADMIN') then
    return jsonb_build_object('status', 'INVALID_STATUS', 'current_status', v_app.status);
  end if;
  if exists (select 1 from application_class_changes
              where application_id = p_application and status = 'awaiting_assessment') then
    return jsonb_build_object('status', 'CHANGE_OPEN');
  end if;
  if p_for_year is null or p_for_year < 2000 or p_for_year > 2100 then
    return jsonb_build_object('status', 'BAD_YEAR');
  end if;
  if coalesce(trim(p_reason), '') = '' then
    return jsonb_build_object('status', 'BAD_REASON');
  end if;

  if v_app.section_id is not null then
    perform 1 from sections where id = v_app.section_id for update;
    update sections set filled = greatest(filled - 1, 0) where id = v_app.section_id;
  end if;

  update applications
     set on_hold_at              = now(),
         on_hold_for_year        = p_for_year,
         on_hold_reason          = trim(p_reason),
         on_hold_by              = p_actor,
         on_hold_from_section_id = v_app.section_id,
         on_hold_from_grade      = v_app.grade_applying,
         section_id              = null,
         google_sheet_synced     = false
   where id = p_application;

  return jsonb_build_object(
    'status', 'OK',
    'from_section_id', v_app.section_id,
    'from_grade', v_app.grade_applying,
    'admission_number', v_app.admission_number,
    'broadway_student_id', v_app.broadway_student_id,
    'broadway_status', v_app.broadway_status
  );
end $$;

-- ---------------------------------------------------------------------------
create or replace function admin_resume_admission(
  p_application uuid,
  p_section     uuid,
  p_actor       uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app        applications;
  v_section    sections;
  v_curriculum  text;
  v_section_cur text;
  v_adm         text;
begin
  select * into v_app from applications where id = p_application for update;
  if v_app.id is null then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;
  if v_app.on_hold_at is null then
    return jsonb_build_object('status', 'NOT_ON_HOLD');
  end if;
  if v_app.withdrawn_at is not null then
    return jsonb_build_object('status', 'WITHDRAWN');
  end if;

  select * into v_section from sections where id = p_section for update;
  if v_section.id is null then
    return jsonb_build_object('status', 'SECTION_NOT_FOUND');
  end if;
  if v_section.filled >= v_section.capacity then
    return jsonb_build_object('status', 'FULL');
  end if;

  -- Bringing back changes the class, never the curriculum (that is what
  -- "Change class" is for). A KG section stores its curriculum; every other
  -- class carries it in its name — STD n is CBSE, STAGE n is Cambridge
  -- (same rule as src/lib/class-change.ts).
  select coalesce(st.curriculum, v_app.preferred_curriculum) into v_curriculum
    from students st where st.id = v_app.student_id;
  if v_curriculum is null then
    v_curriculum := v_app.preferred_curriculum;
  end if;
  v_section_cur := coalesce(
    v_section.curriculum,
    case when v_section.grade ~* '^\s*std\s*\d+\s*$' then 'CBSE'
         when v_section.grade ~* '^\s*stage\s*\d+\s*$' then 'Cambridge' end);
  if v_section_cur is not null and v_curriculum is not null and v_section_cur <> v_curriculum then
    return jsonb_build_object('status', 'CURRICULUM_MISMATCH',
                              'section_curriculum', v_section_cur,
                              'student_curriculum', v_curriculum);
  end if;

  update sections set filled = filled + 1 where id = p_section;
  v_adm := coalesce(v_app.admission_number, next_broadway_admission_number());

  -- NEEDS_ADMIN -> ENROLLED is a normal move; ENROLLED -> ENROLLED is not a
  -- move at all. Bypass anyway so a held NEEDS_ADMIN applicant can never be
  -- stuck by the transition table.
  perform set_config('app.bypass_status_check', 'on', true);

  update applications
     set status                  = 'ENROLLED',
         section_id              = p_section,
         grade_applying          = v_section.grade,
         category                = (case when v_section.grade ~* '^\s*kg' then 'KG' else 'GRADE' end)::category_type,
         admission_number        = v_adm,
         on_hold_at              = null,
         on_hold_for_year        = null,
         on_hold_reason          = null,
         on_hold_by              = null,
         on_hold_from_section_id = null,
         on_hold_from_grade      = null
   where id = p_application;

  return jsonb_build_object(
    'status', 'OK',
    'admission_number', v_adm,
    'new_admission_number', v_app.admission_number is null,
    'section_id', p_section,
    'section', v_section.grade || '-' || v_section.name || coalesce(' - ' || v_section.batch, ''),
    'grade', v_section.grade,
    'from_grade', v_app.on_hold_from_grade,
    'for_year', v_app.on_hold_for_year,
    'held_since', v_app.on_hold_at
  );
end $$;

-- ---------------------------------------------------------------------------
-- Server only. Supabase grants EXECUTE on new public functions to anon and
-- authenticated by default, which would let anyone with the browser key
-- call these with any actor id.
-- ---------------------------------------------------------------------------
revoke all on function admin_hold_admission(uuid, integer, text, uuid) from public, anon, authenticated;
revoke all on function admin_resume_admission(uuid, uuid, uuid) from public, anon, authenticated;

grant execute on function admin_hold_admission(uuid, integer, text, uuid) to service_role;
grant execute on function admin_resume_admission(uuid, uuid, uuid) to service_role;
