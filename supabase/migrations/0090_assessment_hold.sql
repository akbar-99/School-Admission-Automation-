-- ============================================================================
-- 0090 — "On hold" as a third assessment result.
--
-- A child can do well in the subjects but not be ready yet (e.g. weak
-- communication). The teacher records the scores and picks "On hold": the
-- application stays at ASSESSMENT_COMPLETED — no details form, agreement,
-- payment, admission number or class. When the child is ready, the same
-- result row is changed to PASS and the normal steps continue; no second
-- assessment.
--
-- Not the same as 0089 (a PAID admission held for a later year).
--
-- Only the new value is needed: who held it and when are the result's own
-- teacher_id / created_at, and the release is in audit_logs.
-- ============================================================================

alter type assessment_outcome add value if not exists 'HOLD';
