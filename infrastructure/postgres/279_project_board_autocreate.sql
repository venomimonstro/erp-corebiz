BEGIN;

CREATE OR REPLACE FUNCTION corebiz_seed_project_collaboration_board()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_board_id uuid;
BEGIN
  SELECT id INTO v_board_id
  FROM project_board
  WHERE tenant_id=NEW.tenant_id
    AND project_id=NEW.id
    AND status='ACTIVE'
  ORDER BY created_at,id
  LIMIT 1;

  IF v_board_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO project_board(
    tenant_id,project_id,name,created_by_membership_id
  )
  VALUES(
    NEW.tenant_id,NEW.id,'Рабочая доска',NEW.created_by_membership_id
  )
  RETURNING id INTO v_board_id;

  INSERT INTO project_board_column(
    tenant_id,board_id,name,position,color,task_state
  )
  VALUES
    (NEW.tenant_id,v_board_id,'Бэклог',100,'#94a3b8','OPEN'),
    (NEW.tenant_id,v_board_id,'Запланировано',200,'#60a5fa','OPEN'),
    (NEW.tenant_id,v_board_id,'В работе',300,'#f59e0b','IN_PROGRESS'),
    (NEW.tenant_id,v_board_id,'На проверке',400,'#a78bfa','WAITING'),
    (NEW.tenant_id,v_board_id,'Готово',500,'#10b981','DONE');

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS work_project_seed_collaboration_board ON work_project;
CREATE TRIGGER work_project_seed_collaboration_board
AFTER INSERT ON work_project
FOR EACH ROW
EXECUTE FUNCTION corebiz_seed_project_collaboration_board();

DO $$
DECLARE
  p record;
  v_board_id uuid;
BEGIN
  FOR p IN
    SELECT id,tenant_id,created_by_membership_id
    FROM work_project wp
    WHERE NOT EXISTS(
      SELECT 1 FROM project_board b
      WHERE b.tenant_id=wp.tenant_id
        AND b.project_id=wp.id
        AND b.status='ACTIVE'
    )
    ORDER BY created_at,id
  LOOP
    INSERT INTO project_board(
      tenant_id,project_id,name,created_by_membership_id
    )
    VALUES(
      p.tenant_id,p.id,'Рабочая доска',p.created_by_membership_id
    )
    RETURNING id INTO v_board_id;

    INSERT INTO project_board_column(
      tenant_id,board_id,name,position,color,task_state
    )
    VALUES
      (p.tenant_id,v_board_id,'Бэклог',100,'#94a3b8','OPEN'),
      (p.tenant_id,v_board_id,'Запланировано',200,'#60a5fa','OPEN'),
      (p.tenant_id,v_board_id,'В работе',300,'#f59e0b','IN_PROGRESS'),
      (p.tenant_id,v_board_id,'На проверке',400,'#a78bfa','WAITING'),
      (p.tenant_id,v_board_id,'Готово',500,'#10b981','DONE');
  END LOOP;
END;
$$;

COMMIT;
