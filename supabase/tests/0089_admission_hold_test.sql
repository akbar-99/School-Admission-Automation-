-- ============================================================================
-- Tests for 0089_admission_hold.sql — run after 0089. Safe on the TEST
-- project or on live: paste the whole file into the SQL Editor and Run. It
-- creates its own fake sections and applicants, checks every case, returns
-- a PASS/FAIL table, and then throws everything it created away (nothing is
-- left behind — not even the admission-number counter moves).
-- ============================================================================

create or replace function pg_temp.check_(name text, ok boolean, detail text default null)
returns text language sql as $$
  select name || '|' || case when ok then 'PASS' else 'FAIL' || coalesce(' — ' || detail, '') end
$$;

create or replace function pg_temp.make_section(p_grade text, p_capacity int, p_filled int, p_curriculum text default null)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into sections (grade, name, capacity, filled, curriculum)
  values (p_grade, 'ZZTEST-' || substr(gen_random_uuid()::text, 1, 8), p_capacity, p_filled, p_curriculum)
  returning id into v_id;
  return v_id;
end $$;

-- A parent + paid application. p_section null = NEEDS_ADMIN style (no seat,
-- no admission number).
create or replace function pg_temp.make_paid(p_status app_status, p_grade text, p_curriculum text, p_section uuid)
returns uuid language plpgsql as $$
declare v_parent uuid; v_student uuid; v_app uuid;
begin
  insert into parents (full_name, phone) values ('Test Parent', '+910000000000') returning id into v_parent;
  insert into students (parent_id, full_name, dob, curriculum)
  values (v_parent, 'Test Child', '2019-01-01', p_curriculum) returning id into v_student;
  insert into applications (parent_id, student_id, status, grade_applying, category, preferred_curriculum,
                            section_id, admission_number, google_sheet_synced)
  values (v_parent, v_student, p_status, p_grade,
          (case when p_grade ~* 'kg' then 'KG' else 'GRADE' end)::category_type, p_curriculum,
          p_section,
          case when p_section is not null then 'ZZTEST-' || substr(gen_random_uuid()::text, 1, 8) end,
          p_section is not null)
  returning id into v_app;
  return v_app;
end $$;

create or replace function pg_temp.admission_hold_tests()
returns table (test text, result text) language plpgsql as $$
declare
  r      text[] := '{}';
  v_sec  uuid; v_sec2 uuid; v_full uuid; v_kg_cam uuid; v_kg_cbse uuid;
  v_app  uuid; v_app2 uuid;
  v_res  jsonb; v_row applications; v_adm text; v_filled int;
begin
  begin
    -- 1. Hold an enrolled student: seat freed, class given up, everything else kept.
    v_sec := pg_temp.make_section('STD 5', 30, 1);
    v_app := pg_temp.make_paid('ENROLLED', 'STD 5', 'CBSE', v_sec);
    select admission_number into v_adm from applications where id = v_app;
    perform set_config('app.bypass_status_check', 'off', true);
    v_res := admin_hold_admission(v_app, 2028, 'Family wants 2028-29', null);
    select * into v_row from applications where id = v_app;
    r := r || pg_temp.check_('1a hold returns OK', v_res->>'status' = 'OK', v_res::text);
    r := r || pg_temp.check_('1b seat freed', (select filled from sections where id = v_sec) = 0);
    r := r || pg_temp.check_('1c class given up (no section)', v_row.section_id is null);
    r := r || pg_temp.check_('1d still ENROLLED, same admission number',
      v_row.status = 'ENROLLED' and v_row.admission_number = v_adm, v_row.status::text);
    r := r || pg_temp.check_('1e hold recorded',
      v_row.on_hold_at is not null and v_row.on_hold_for_year = 2028
      and v_row.on_hold_reason = 'Family wants 2028-29');
    r := r || pg_temp.check_('1f where they were is kept',
      v_row.on_hold_from_section_id = v_sec and v_row.on_hold_from_grade = 'STD 5');
    r := r || pg_temp.check_('1g sheet marked for re-adding on return', v_row.google_sheet_synced = false);

    -- 2. Refusals.
    r := r || pg_temp.check_('2a cannot hold twice',
      admin_hold_admission(v_app, 2028, 'again', null)->>'status' = 'ALREADY_ON_HOLD');
    v_app2 := pg_temp.make_paid('AGREEMENT_SENT', 'STD 5', 'CBSE', null);
    r := r || pg_temp.check_('2b unpaid applicant refused',
      admin_hold_admission(v_app2, 2028, 'x', null)->>'status' = 'INVALID_STATUS');
    v_app2 := pg_temp.make_paid('ENROLLED', 'STD 5', 'CBSE', pg_temp.make_section('STD 5', 30, 1));
    r := r || pg_temp.check_('2c blank reason refused',
      admin_hold_admission(v_app2, 2028, '   ', null)->>'status' = 'BAD_REASON');
    r := r || pg_temp.check_('2d bad year refused',
      admin_hold_admission(v_app2, 1999, 'x', null)->>'status' = 'BAD_YEAR');
    update applications set withdrawn_at = now(), withdrawal_type = 'post_admission' where id = v_app2;
    r := r || pg_temp.check_('2e withdrawn student refused',
      admin_hold_admission(v_app2, 2028, 'x', null)->>'status' = 'WITHDRAWN');
    v_app2 := pg_temp.make_paid('ENROLLED', 'STD 5', 'CBSE', pg_temp.make_section('STD 5', 30, 1));
    insert into application_class_changes (application_id, kind, from_status, to_grade, needs_assessment, status)
    values (v_app2, 'next_class', 'ENROLLED', 'STD 6', true, 'awaiting_assessment');
    r := r || pg_temp.check_('2f open class change refused',
      admin_hold_admission(v_app2, 2028, 'x', null)->>'status' = 'CHANGE_OPEN');

    -- 3. Bring back.
    v_full := pg_temp.make_section('STD 6', 1, 1);
    v_res := admin_resume_admission(v_app, v_full, null);
    r := r || pg_temp.check_('3a full section refused, still on hold',
      v_res->>'status' = 'FULL' and (select on_hold_at from applications where id = v_app) is not null, v_res::text);
    v_sec2 := pg_temp.make_section('STD 6', 30, 3);
    v_res := admin_resume_admission(v_app, v_sec2, null);
    select * into v_row from applications where id = v_app;
    r := r || pg_temp.check_('3b bring back returns OK', v_res->>'status' = 'OK', v_res::text);
    r := r || pg_temp.check_('3c moved to the chosen class + section',
      v_row.section_id = v_sec2 and v_row.grade_applying = 'STD 6' and v_row.category = 'GRADE');
    r := r || pg_temp.check_('3d seat taken', (select filled from sections where id = v_sec2) = 4);
    r := r || pg_temp.check_('3e same admission number, ENROLLED',
      v_row.admission_number = v_adm and v_row.status = 'ENROLLED' and (v_res->>'new_admission_number')::boolean = false);
    r := r || pg_temp.check_('3f hold cleared',
      v_row.on_hold_at is null and v_row.on_hold_for_year is null and v_row.on_hold_from_section_id is null);
    r := r || pg_temp.check_('3g old section not touched again', (select filled from sections where id = v_sec) = 0);
    r := r || pg_temp.check_('3h cannot bring back twice',
      admin_resume_admission(v_app, v_sec2, null)->>'status' = 'NOT_ON_HOLD');

    -- 4. Paid but no seat yet (NEEDS_ADMIN): hold, then bring back gives an admission number.
    v_app := pg_temp.make_paid('NEEDS_ADMIN', 'STD 2', 'CBSE', null);
    v_res := admin_hold_admission(v_app, 2028, 'later year', null);
    r := r || pg_temp.check_('4a NEEDS_ADMIN can be held',
      v_res->>'status' = 'OK' and (select status from applications where id = v_app) = 'NEEDS_ADMIN', v_res::text);
    v_sec := pg_temp.make_section('STD 3', 30, 0);
    v_res := admin_resume_admission(v_app, v_sec, null);
    select * into v_row from applications where id = v_app;
    r := r || pg_temp.check_('4b brought back as ENROLLED with a new admission number',
      v_res->>'status' = 'OK' and v_row.status = 'ENROLLED' and v_row.admission_number is not null
      and (v_res->>'new_admission_number')::boolean, v_res::text);

    -- 5. KG sections are tied to a curriculum.
    v_app := pg_temp.make_paid('ENROLLED', 'KG 1', 'CBSE', pg_temp.make_section('KG 1', 30, 1, 'CBSE'));
    perform admin_hold_admission(v_app, 2028, 'later year', null);
    v_kg_cam := pg_temp.make_section('KG 2', 30, 0, 'Cambridge');
    r := r || pg_temp.check_('5a other-curriculum KG section refused',
      admin_resume_admission(v_app, v_kg_cam, null)->>'status' = 'CURRICULUM_MISMATCH');
    v_kg_cbse := pg_temp.make_section('KG 2', 30, 0, 'CBSE');
    v_res := admin_resume_admission(v_app, v_kg_cbse, null);
    select * into v_row from applications where id = v_app;
    r := r || pg_temp.check_('5b same-curriculum KG section accepted, category KG',
      v_res->>'status' = 'OK' and v_row.grade_applying = 'KG 2' and v_row.category = 'KG', v_res::text);
    v_app := pg_temp.make_paid('ENROLLED', 'KG 2', 'CBSE', pg_temp.make_section('KG 2', 30, 1, 'CBSE'));
    perform admin_hold_admission(v_app, 2028, 'later year', null);
    v_res := admin_resume_admission(v_app, pg_temp.make_section('STD 1', 30, 0), null);
    r := r || pg_temp.check_('5c KG -> STD 1 switches category to GRADE',
      v_res->>'status' = 'OK' and (select category from applications where id = v_app) = 'GRADE', v_res::text);

    v_app := pg_temp.make_paid('ENROLLED', 'STD 4', 'CBSE', pg_temp.make_section('STD 4', 30, 1));
    perform admin_hold_admission(v_app, 2028, 'later year', null);
    r := r || pg_temp.check_('5d CBSE student cannot be brought back into a STAGE (Cambridge) class',
      admin_resume_admission(v_app, pg_temp.make_section('STAGE 5', 30, 0), null)->>'status' = 'CURRICULUM_MISMATCH');
    r := r || pg_temp.check_('5e ...but can into an STD (CBSE) class',
      admin_resume_admission(v_app, pg_temp.make_section('STD 5', 30, 0), null)->>'status' = 'OK');

    -- 6. Only the server may call these.
    r := r || pg_temp.check_('6a browser key (anon) cannot hold',
      not has_function_privilege('anon', 'admin_hold_admission(uuid,integer,text,uuid)', 'execute'));
    r := r || pg_temp.check_('6b logged-in users cannot hold',
      not has_function_privilege('authenticated', 'admin_hold_admission(uuid,integer,text,uuid)', 'execute'));
    r := r || pg_temp.check_('6c anon/logged-in cannot bring back',
      not has_function_privilege('anon', 'admin_resume_admission(uuid,uuid,uuid)', 'execute')
      and not has_function_privilege('authenticated', 'admin_resume_admission(uuid,uuid,uuid)', 'execute'));
    r := r || pg_temp.check_('6d the server (service_role) can',
      has_function_privilege('service_role', 'admin_hold_admission(uuid,integer,text,uuid)', 'execute')
      and has_function_privilege('service_role', 'admin_resume_admission(uuid,uuid,uuid)', 'execute'));

    -- 7. The app embeds sections(...) from applications; that only works
    --    while there is exactly one link between the two tables.
    r := r || pg_temp.check_('7  applications still has exactly one link to sections',
      (select count(*) from pg_constraint
        where contype = 'f' and conrelid = 'applications'::regclass and confrelid = 'sections'::regclass) = 1);

    raise exception 'ROLLBACK_TEST_DATA';
  exception when others then
    if sqlerrm <> 'ROLLBACK_TEST_DATA' then
      r := r || ('ERROR (test stopped)|' || sqlerrm);
    end if;
  end;
  return query select split_part(x, '|', 1), split_part(x, '|', 2) from unnest(r) as x;
end $$;

select * from pg_temp.admission_hold_tests();
