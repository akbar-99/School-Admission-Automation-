-- ============================================================================
-- Tests for 0090 — run AFTER 0090, as a separate run. Creates one fake
-- applicant, checks the hold and the return, then undoes everything it
-- created. Returns a PASS/FAIL table.
-- ============================================================================
create or replace function pg_temp.assessment_hold_tests()
returns table (test text, result text) language plpgsql as $$
declare
  r text[] := '{}';
  v_parent uuid; v_app uuid; v_row applications; v_n int; v_line text;
begin
  begin
    insert into parents (full_name, phone) values ('Test Parent', '+910000000000') returning id into v_parent;
    insert into applications (parent_id, status, grade_applying, category)
    values (v_parent, 'ASSESSMENT_SCHEDULED', 'STD 5', 'GRADE') returning id into v_app;

    insert into assessment_results (application_id, outcome, remarks)
    values (v_app, 'HOLD', 'Communication needs work');
    update applications set status = 'ASSESSMENT_COMPLETED' where id = v_app;
    select * into v_row from applications where id = v_app;
    r := r || ('1 hold is saved|' || case when exists (
      select 1 from assessment_results where application_id = v_app and outcome = 'HOLD') then 'PASS' else 'FAIL' end);
    r := r || ('2 no admission number and no class while held|' || case when
      v_row.admission_number is null and v_row.section_id is null then 'PASS' else 'FAIL' end);

    update assessment_results set outcome = 'PASS' where application_id = v_app and outcome = 'HOLD';
    get diagnostics v_n = row_count;
    r := r || ('3 bringing back works once|' || case when v_n = 1 then 'PASS' else 'FAIL' end);
    update assessment_results set outcome = 'PASS' where application_id = v_app and outcome = 'HOLD';
    get diagnostics v_n = row_count;
    r := r || ('4 a second click changes nothing|' || case when v_n = 0 then 'PASS' else 'FAIL' end);

    update applications set status = 'DETAILS_PENDING' where id = v_app;
    r := r || ('5 moves on to the details step without a new assessment|' || case when
      (select status from applications where id = v_app) = 'DETAILS_PENDING' then 'PASS' else 'FAIL' end);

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

select * from pg_temp.assessment_hold_tests();
