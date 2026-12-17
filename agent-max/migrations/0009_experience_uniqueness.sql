-- Agent Max production hardening: one experience per (owner, execution).
-- Deterministic deduplication keeps the lexicographically smallest
-- (created_at, experience_id) row per (owner_id, execution_id); the unique
-- index is the race and restart backstop. Additive only; safe to re-run.

DELETE FROM nora_experiences
WHERE execution_id IS NOT NULL
  AND rowid NOT IN (
    SELECT keep.rowid
    FROM nora_experiences keep
    WHERE keep.execution_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM nora_experiences other
        WHERE other.owner_id = keep.owner_id
          AND other.execution_id = keep.execution_id
          AND (
            other.created_at < keep.created_at
            OR (other.created_at = keep.created_at AND other.experience_id < keep.experience_id)
          )
      )
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_nora_experiences_owner_execution
  ON nora_experiences (owner_id, execution_id);
