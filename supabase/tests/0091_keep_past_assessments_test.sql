-- ============================================================================
-- Tests for 0091 — run AFTER 0091, as a separate run. Creates fake data,
-- checks it, then undoes everything it created. Returns a PASS/FAIL table.
-- ============================================================================
create or replace function pg_temp.past_assessment_tests()
returns table (test text, result text) language plpgsql as $$
declare
  r text[] := '{}';
  v_parent uuid; v_app uuid; v_slot uuid; v_first uuid; v_second uuid; v_n int; v_line text; v_j jsonb;
begin
  begin
    insert into parents (full_name, phone) values ('Test Parent', '+910000000000') returning id into v_parent;
    insert into applications (parent_id, status, grade_applying, category)
    values (v_parent, 'REJECTED', 'STD 5', 'GRADE') returning id into v_app;
    insert into assessment_slots (starts_at, ends_at, is_open, application_id)
    values (now() - interval '1 day', now() - interval '23 hours', false, v_app) returning id into v_slot;
    insert into assessment_results (application_id, slot_id, outcome, remarks)
    values (v_app, v_slot, 'FAIL', 'first') returning id into v_first;

    v_j := admin_grant_retest(v_app);
    select count(*) into v_n from past_assessments
     where id = v_first and slot_id = v_slot and outcome = 'FAIL' and remarks = 'first' and grade = 'STD 5';
    r := r || ('1 a retest keeps the first assessment|' || case when v_j->>'status' = 'OK' and v_n = 1 then 'PASS' else 'FAIL' end);

    insert into assessment_results (application_id, outcome) values (v_app, 'FAIL') returning id into v_second;
    select count(*) into v_n from past_assessments where application_id = v_app;
    r := r || ('2 the second result does not remove the first|' || case when v_n = 1 then 'PASS' else 'FAIL' end);

    perform set_config('app.bypass_status_check', 'on', true);
    update applications set status = 'REJECTED' where id = v_app;
    v_j := start_class_change(v_app, 'STAGE 5', 'Cambridge', 'curriculum', true, 'test', null);
    select count(*) into v_n from past_assessments where application_id = v_app;
    r := r || ('3 a class change keeps the assessment too|' || case when v_j->>'status' = 'STARTED' and v_n = 2 then 'PASS' else 'FAIL' end);

    v_j := cancel_class_change(v_app, null);
    r := r || ('4 cancelling it does not count the assessment twice|' || case when
      v_j->>'status' = 'CANCELLED'
      and exists (select 1 from assessment_results where id = v_second)
      and not exists (select 1 from past_assessments where id = v_second) then 'PASS' else 'FAIL' end);

    v_j := start_class_change(v_app, 'STAGE 5', 'Cambridge', 'curriculum', true, 'test', null);
    insert into assessment_results (application_id, outcome) values (v_app, 'FAIL');
    perform set_config('app.bypass_status_check', 'on', true);
    update applications set status = 'ASSESSMENT_COMPLETED' where id = v_app;
    v_j := finish_class_change(v_app, false, null);
    select (select count(*) from past_assessments where application_id = v_app)
         + (select count(*) from assessment_results where application_id = v_app) into v_n;
    r := r || ('5 three assessments done, three kept|' || case when v_j->>'status' = 'REVERTED' and v_n = 3 then 'PASS' else 'FAIL (' || v_n || ')' end);

    delete from applications where id = v_app;
    select count(*) into v_n from past_assessments where application_id = v_app;
    r := r || ('6 deleting the application still works|' || case when v_n = 0 then 'PASS' else 'FAIL' end);

    raise exception 'UNDO_TEST_DATA';
  exception when others then
    if sqlerrm <> 'UNDO_TEST_DATA' then
      r := r || ('stopped early|FAIL — ' || sqlerrm);
    end if;
  end;
  foreach v_line in array r loop
    test := split_part(v_line, '|', 1);
    result := split_part(v_line, '|', 2);
    return next;
  end loop;
end $$;

select * from pg_temp.past_assessment_tests();
