BEGIN;

ALTER TABLE project_board_column
  ADD COLUMN IF NOT EXISTS task_state text
  CHECK(task_state IS NULL OR task_state IN ('OPEN','IN_PROGRESS','WAITING','DONE','CANCELLED'));

UPDATE project_board_column
SET task_state=CASE
  WHEN name='Бэклог' THEN 'OPEN'
  WHEN name='Запланировано' THEN 'OPEN'
  WHEN name='В работе' THEN 'IN_PROGRESS'
  WHEN name='На проверке' THEN 'WAITING'
  WHEN name='Готово' THEN 'DONE'
  ELSE task_state
END
WHERE task_state IS NULL;

COMMIT;
