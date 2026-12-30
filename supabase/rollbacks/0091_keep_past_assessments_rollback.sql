-- ============================================================================
-- !!! DO NOT RUN THIS AS PART OF INSTALLING 0091 !!!
-- UNDO for 0091: a retest or class change will again remove the first
-- teacher's assessment from their count, and the kept copies are deleted.
-- Copies made after 0091 include subject scores that exist nowhere else, so
-- export past_assessments first.
-- ============================================================================
drop trigger if exists trg_keep_past_assessment on assessment_results;
drop function if exists keep_past_assessment();
drop table if exists past_assessments;
