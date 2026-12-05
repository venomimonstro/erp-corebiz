BEGIN;

-- Project collaboration layer: Trello/WEEEK-style task boards + Miro-like whiteboards.
-- All mutable records are tenant-owned, RLS-scoped and versioned for optimistic locking.

ALTER TABLE task
  ADD COLUMN IF NOT EXISTS parent_task_id uuid REFERENCES task(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS estimate_minutes integer CHECK (estimate_minutes IS NULL OR estimate_minutes BETWEEN 1 AND 100000),
  ADD COLUMN IF NOT EXISTS start_at timestamptz,
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

CREATE TABLE project_board (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  project_id uuid REFERENCES work_project(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_by_membership_id uuid NOT NULL REFERENCES tenant_membership(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,project_id,name)
);

CREATE INDEX project_board_project_idx
  ON project_board(tenant_id,project_id,status,created_at DESC);

CREATE TABLE project_board_column (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES project_board(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
  position integer NOT NULL CHECK(position BETWEEN 0 AND 100000),
  color text,
  wip_limit integer CHECK(wip_limit IS NULL OR wip_limit BETWEEN 1 AND 10000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(board_id,position)
);

CREATE TABLE project_board_card (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES project_board(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  column_id uuid NOT NULL REFERENCES project_board_column(id) ON DELETE RESTRICT,
  position bigint NOT NULL DEFAULT 1000 CHECK(position>=0),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(board_id,task_id)
);

CREATE INDEX project_board_card_column_idx
  ON project_board_card(tenant_id,board_id,column_id,position,task_id);

CREATE TABLE task_checklist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
  position integer NOT NULL DEFAULT 100 CHECK(position BETWEEN 0 AND 100000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE task_checklist_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  checklist_id uuid NOT NULL REFERENCES task_checklist(id) ON DELETE CASCADE,
  title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 500),
  position integer NOT NULL DEFAULT 100 CHECK(position BETWEEN 0 AND 100000),
  is_done boolean NOT NULL DEFAULT false,
  completed_by_membership_id uuid REFERENCES tenant_membership(id) ON DELETE SET NULL,
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE task_comment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  author_membership_id uuid NOT NULL REFERENCES tenant_membership(id) ON DELETE RESTRICT,
  body text NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz
);

CREATE INDEX task_comment_task_idx
  ON task_comment(tenant_id,task_id,created_at,id);

CREATE TABLE task_label (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
  color text NOT NULL CHECK(length(color) BETWEEN 3 AND 32),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,name)
);

CREATE TABLE task_label_link (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  label_id uuid NOT NULL REFERENCES task_label(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(task_id,label_id)
);

CREATE TABLE task_dependency (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  depends_on_task_id uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(task_id,depends_on_task_id),
  CHECK(task_id<>depends_on_task_id)
);

CREATE TABLE project_whiteboard (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  project_id uuid REFERENCES work_project(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 160),
  viewport jsonb NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1}'::jsonb,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  version integer NOT NULL DEFAULT 1,
  created_by_membership_id uuid NOT NULL REFERENCES tenant_membership(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX project_whiteboard_project_idx
  ON project_whiteboard(tenant_id,project_id,status,updated_at DESC);

CREATE TABLE project_whiteboard_element (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES project_whiteboard(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('STICKY','TEXT','RECT','ELLIPSE','ARROW','FRAME')),
  x double precision NOT NULL CHECK(x BETWEEN -1000000 AND 1000000),
  y double precision NOT NULL CHECK(y BETWEEN -1000000 AND 1000000),
  width double precision NOT NULL CHECK(width BETWEEN 8 AND 100000),
  height double precision NOT NULL CHECK(height BETWEEN 8 AND 100000),
  rotation double precision NOT NULL DEFAULT 0 CHECK(rotation BETWEEN -3600 AND 3600),
  z_index integer NOT NULL DEFAULT 0 CHECK(z_index BETWEEN -1000000 AND 1000000),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_by_membership_id uuid NOT NULL REFERENCES tenant_membership(id) ON DELETE RESTRICT,
  updated_by_membership_id uuid NOT NULL REFERENCES tenant_membership(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX project_whiteboard_element_board_idx
  ON project_whiteboard_element(tenant_id,board_id,status,z_index,id);

ALTER TABLE project_board ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_board_column ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_board_card ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_checklist ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_checklist_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_comment ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_label ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_label_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_dependency ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_whiteboard ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_whiteboard_element ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'project_board','project_board_column','project_board_card',
    'task_checklist','task_checklist_item','task_comment',
    'task_label','task_label_link','task_dependency',
    'project_whiteboard','project_whiteboard_element'
  ]
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',
      tbl||'_isolation',tbl
    );
  END LOOP;
END;
$$;

DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='corebiz_app') THEN
    GRANT SELECT,INSERT,UPDATE ON
      project_board,project_board_column,project_board_card,
      task_checklist,task_checklist_item,task_comment,
      task_label,task_label_link,task_dependency,
      project_whiteboard,project_whiteboard_element
    TO corebiz_app;
  END IF;
END;
$$;

COMMIT;
