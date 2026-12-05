import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import type { TenantContext } from "@corebiz/contracts";
import type { PoolClient } from "pg";
import { DatabaseService } from "../../../infrastructure/database/database.service";
import { AuthorizationService } from "../../platform/authorization/authorization.service";

const isUuid=(value:unknown): value is string =>
  typeof value==="string" && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value);

@Injectable()
export class CollaborationService {
  constructor(
    private readonly database:DatabaseService,
    private readonly authorization:AuthorizationService
  ){}

  async listTaskBoards(context:TenantContext){
    const ids=await this.scopeIds(context,"tasks.read");
    return this.database.withTenantTransaction(context,async client=>{
      const result=await client.query(
        `SELECT b.id,b.name,b.project_id,b.status,b.updated_at,
                CASE WHEN $2::uuid[] IS NULL OR p.responsible_membership_id=ANY($2::uuid[])
                  THEN p.name ELSE NULL END AS project_name,
                (SELECT count(*)::integer FROM project_board_column c
                 WHERE c.tenant_id=b.tenant_id AND c.board_id=b.id AND c.status='ACTIVE') AS columns,
                (SELECT count(*)::integer
                   FROM project_board_card bc
                   JOIN task t ON t.tenant_id=bc.tenant_id AND t.id=bc.task_id
                  WHERE bc.tenant_id=b.tenant_id AND bc.board_id=b.id
                    AND ($2::uuid[] IS NULL OR t.responsible_membership_id=ANY($2::uuid[]))
                ) AS cards
         FROM project_board b
         LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
         WHERE b.tenant_id=$1 AND b.status='ACTIVE'
           AND (
             $2::uuid[] IS NULL
             OR b.project_id IS NULL
             OR p.responsible_membership_id=ANY($2::uuid[])
           )
         ORDER BY b.updated_at DESC,b.created_at DESC
         LIMIT 100`,
        [context.tenantId,ids]
      );
      return result.rows;
    });
  }

  async createTaskBoard(context:TenantContext,input:{name?:string;projectId?:string}){
    const ids=await this.scopeIds(context,"tasks.write");
    const name=(input?.name??"Доска задач").trim();
    if(name.length<1||name.length>160)throw new BadRequestException("Некорректное название доски");
    if(input.projectId!==undefined&&!isUuid(input.projectId))
      throw new BadRequestException("Некорректный проект");
    if(!input.projectId&&ids!==null)
      throw new ForbiddenException(
        "Общую доску может создать только пользователь с полным доступом к задачам"
      );

    return this.database.withTenantTransaction(context,async client=>{
      if(input.projectId){
        await this.assertProjectAccess(client,context.tenantId,input.projectId,ids);
      }
      let boardId:string;
      try{
        const created=await client.query<{id:string}>(
          `INSERT INTO project_board(tenant_id,project_id,name,created_by_membership_id)
           VALUES($1,$2,$3,$4) RETURNING id`,
          [context.tenantId,input.projectId??null,name,context.membershipId]
        );
        boardId=created.rows[0]!.id;
      }catch(error){
        if(this.uniqueViolation(error))throw new ConflictException("Доска с таким названием уже существует");
        throw error;
      }

      const defaults=[
        ["Бэклог",100,"#94a3b8","OPEN"],
        ["Запланировано",200,"#60a5fa","OPEN"],
        ["В работе",300,"#f59e0b","IN_PROGRESS"],
        ["На проверке",400,"#a78bfa","WAITING"],
        ["Готово",500,"#10b981","DONE"]
      ] as const;
      for(const [title,position,color,state] of defaults){
        await client.query(
          `INSERT INTO project_board_column(
             tenant_id,board_id,name,position,color,task_state
           ) VALUES($1,$2,$3,$4,$5,$6)`,
          [context.tenantId,boardId,title,position,color,state]
        );
      }
      await this.audit(client,context,"project.board_created","project_board",boardId);
      return {id:boardId};
    });
  }

  async taskBoard(context:TenantContext,boardId:string){
    this.id(boardId);
    const ids=await this.scopeIds(context,"tasks.read");
    return this.database.withTenantTransaction(context,async client=>{
      const board=await client.query(
        `SELECT b.id,b.name,b.project_id,b.updated_at,
                CASE WHEN $3::uuid[] IS NULL OR p.responsible_membership_id=ANY($3::uuid[])
                  THEN p.name ELSE NULL END AS project_name
         FROM project_board b
         LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
         WHERE b.tenant_id=$1 AND b.id=$2 AND b.status='ACTIVE'
           AND (
             $3::uuid[] IS NULL
             OR b.project_id IS NULL
             OR p.responsible_membership_id=ANY($3::uuid[])
           )`,
        [context.tenantId,boardId,ids]
      );
      if(!board.rows[0])throw new NotFoundException("Доска не найдена");

      const columns=await client.query(
        `SELECT id,name,position,color,wip_limit,task_state
         FROM project_board_column
         WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE'
         ORDER BY position,id`,
        [context.tenantId,boardId]
      );

      const cards=await client.query(
        `SELECT bc.task_id AS id,bc.column_id,bc.position,bc.version AS card_version,
                t.title,t.state,t.priority,t.due_at,t.start_at,t.estimate_minutes,
                t.responsible_membership_id,t.description,t.version,
                au.email AS responsible_email,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'color',l.color) ORDER BY l.name)
                  FROM task_label_link ll
                  JOIN task_label l ON l.tenant_id=ll.tenant_id AND l.id=ll.label_id
                  WHERE ll.tenant_id=t.tenant_id AND ll.task_id=t.id AND l.status='ACTIVE'
                ),'[]'::jsonb) AS labels,
                (SELECT count(*)::integer
                   FROM task_checklist cl
                   JOIN task_checklist_item ci ON ci.tenant_id=cl.tenant_id AND ci.checklist_id=cl.id
                  WHERE cl.tenant_id=t.tenant_id AND cl.task_id=t.id
                    AND cl.status='ACTIVE' AND ci.status='ACTIVE') AS checklist_total,
                (SELECT count(*)::integer
                   FROM task_checklist cl
                   JOIN task_checklist_item ci ON ci.tenant_id=cl.tenant_id AND ci.checklist_id=cl.id
                  WHERE cl.tenant_id=t.tenant_id AND cl.task_id=t.id
                    AND cl.status='ACTIVE' AND ci.status='ACTIVE' AND ci.is_done) AS checklist_done,
                (SELECT count(*)::integer FROM task_comment cm
                  WHERE cm.tenant_id=t.tenant_id AND cm.task_id=t.id) AS comments
         FROM project_board_card bc
         JOIN task t ON t.tenant_id=bc.tenant_id AND t.id=bc.task_id
         JOIN tenant_membership tm ON tm.tenant_id=t.tenant_id AND tm.id=t.responsible_membership_id
         JOIN app_user au ON au.id=tm.user_id
         WHERE bc.tenant_id=$1 AND bc.board_id=$2
           AND t.state<>'CANCELLED'
           AND ($3::uuid[] IS NULL OR t.responsible_membership_id=ANY($3::uuid[]))
         ORDER BY bc.column_id,bc.position,bc.task_id`,
        [context.tenantId,boardId,ids]
      );
      return {...board.rows[0],columns:columns.rows,cards:cards.rows};
    });
  }

  async addColumn(context:TenantContext,boardId:string,input:{name?:string;wipLimit?:number|null}){
    this.id(boardId);
    const ids=await this.scopeIds(context,"tasks.write");
    const name=(input?.name??"").trim();
    if(name.length<1||name.length>120)throw new BadRequestException("Некорректное название колонки");
    if(input.wipLimit!==undefined&&input.wipLimit!==null&&
      (!Number.isSafeInteger(input.wipLimit)||input.wipLimit<1||input.wipLimit>10000))
      throw new BadRequestException("Некорректный WIP-лимит");

    return this.database.withTenantTransaction(context,async client=>{
      const board=await this.assertBoardAccess(
        client,context.tenantId,boardId,ids
      );
      if(ids!==null&&board.project_id===null)
        throw new ForbiddenException(
          "Менять структуру общей доски может только пользователь с полным доступом"
        );
      const pos=await client.query<{position:number}>(
        "SELECT COALESCE(max(position),0)+100 AS position FROM project_board_column WHERE tenant_id=$1 AND board_id=$2",
        [context.tenantId,boardId]
      );
      const row=await client.query<{id:string}>(
        `INSERT INTO project_board_column(tenant_id,board_id,name,position,wip_limit)
         VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [context.tenantId,boardId,name,pos.rows[0]?.position??100,input.wipLimit??null]
      );
      return row.rows[0]!;
    });
  }

  async createBoardTask(context:TenantContext,boardId:string,input:{
    columnId?:string;title?:string;priority?:"LOW"|"NORMAL"|"HIGH"|"URGENT";
    dueAt?:string;description?:string;estimateMinutes?:number
  }){
    this.id(boardId);
    const ids=await this.scopeIds(context,"tasks.write");
    const title=(input?.title??"").trim();
    if(title.length<2||title.length>240)throw new BadRequestException("Некорректное название задачи");
    if(input.columnId!==undefined&&!isUuid(input.columnId))throw new BadRequestException("Некорректная колонка");
    if(input.priority!==undefined&&!["LOW","NORMAL","HIGH","URGENT"].includes(input.priority))
      throw new BadRequestException("Некорректный приоритет");
    const due=input.dueAt?new Date(input.dueAt):null;
    if(due&&Number.isNaN(due.getTime()))throw new BadRequestException("Некорректный срок");
    if(input.estimateMinutes!==undefined&&
      (!Number.isSafeInteger(input.estimateMinutes)||input.estimateMinutes<1||input.estimateMinutes>100000))
      throw new BadRequestException("Некорректная оценка");

    return this.database.withTenantTransaction(context,async client=>{
      const board=await this.assertBoardAccess(client,context.tenantId,boardId,ids);
      let columnId=input.columnId;
      if(!columnId){
        const first=await client.query<{id:string}>(
          "SELECT id FROM project_board_column WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE' ORDER BY position LIMIT 1",
          [context.tenantId,boardId]
        );
        columnId=first.rows[0]?.id;
      }
      if(!columnId)throw new ConflictException("На доске нет колонок");
      const column=await client.query<{task_state:string|null}>(
        "SELECT task_state FROM project_board_column WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND status='ACTIVE'",
        [context.tenantId,boardId,columnId]
      );
      if(!column.rows[0])throw new NotFoundException("Колонка не найдена");

      const initialState=column.rows[0].task_state??"OPEN";
      const created=await client.query<{id:string}>(
        `INSERT INTO task(
           tenant_id,title,type,state,priority,due_at,responsible_membership_id,
           linked_type,linked_id,description,created_by_membership_id,estimate_minutes
         ) VALUES($1,$2,'PROJECT_TASK',$3,$4,$5,$6,$7,$8,$9,$6,$10)
         RETURNING id`,
        [context.tenantId,title,initialState,input.priority??"NORMAL",due,context.membershipId,
          board.project_id?"PROJECT":null,board.project_id,
          input.description?.trim().slice(0,10000)||null,input.estimateMinutes??null]
      );
      const taskId=created.rows[0]!.id;
      const next=await client.query<{position:string}>(
        "SELECT (COALESCE(max(position),0)+1000)::text AS position FROM project_board_card WHERE tenant_id=$1 AND board_id=$2 AND column_id=$3",
        [context.tenantId,boardId,columnId]
      );
      await client.query(
        "INSERT INTO project_board_card(tenant_id,board_id,task_id,column_id,position) VALUES($1,$2,$3,$4,$5)",
        [context.tenantId,boardId,taskId,columnId,next.rows[0]?.position??"1000"]
      );
      await this.audit(client,context,"task.board_created","task",taskId);
      return {id:taskId};
    });
  }

  async moveBoardTask(context:TenantContext,boardId:string,taskId:string,input:{
    columnId?:string;position?:number;version?:number
  }){
    this.id(boardId);this.id(taskId);this.id(input.columnId);
    const ids=await this.scopeIds(context,"tasks.write");
    if(!Number.isSafeInteger(input.position)||Number(input.position)<0||Number(input.position)>Number.MAX_SAFE_INTEGER)
      throw new BadRequestException("Некорректная позиция");
    if(!Number.isSafeInteger(input.version)||Number(input.version)<1)
      throw new BadRequestException("Некорректная версия карточки");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertBoardAccess(client,context.tenantId,boardId,ids);
      const task=await client.query(
        `SELECT 1 FROM task
         WHERE tenant_id=$1 AND id=$2
           AND ($3::uuid[] IS NULL OR responsible_membership_id=ANY($3::uuid[]))
         FOR UPDATE`,
        [context.tenantId,taskId,ids]
      );
      if(!task.rowCount)throw new NotFoundException("Задача не найдена");

      const col=await client.query<{wip_limit:number|null;task_state:string|null}>(
        "SELECT wip_limit,task_state FROM project_board_column WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND status='ACTIVE'",
        [context.tenantId,boardId,input.columnId]
      );
      if(!col.rows[0])throw new NotFoundException("Колонка не найдена");

      if(col.rows[0].wip_limit){
        const count=await client.query<{count:string}>(
          "SELECT count(*)::text AS count FROM project_board_card WHERE tenant_id=$1 AND board_id=$2 AND column_id=$3 AND task_id<>$4",
          [context.tenantId,boardId,input.columnId,taskId]
        );
        if(Number(count.rows[0]?.count??"0")>=col.rows[0].wip_limit)
          throw new ConflictException("WIP-лимит колонки достигнут");
      }

      const moved=await client.query<{version:number}>(
        `UPDATE project_board_card
         SET column_id=$4,position=$5,version=version+1,updated_at=now()
         WHERE tenant_id=$1 AND board_id=$2 AND task_id=$3 AND version=$6
         RETURNING version`,
        [context.tenantId,boardId,taskId,input.columnId,String(input.position),input.version]
      );
      if(!moved.rows[0])throw new ConflictException("Карточка уже была изменена другим пользователем");

      if(col.rows[0].task_state){
        await client.query(
          `UPDATE task
           SET state=$3,
               completed_at=CASE WHEN $3='DONE' THEN COALESCE(completed_at,now()) ELSE NULL END,
               version=version+1,updated_at=now()
           WHERE tenant_id=$1 AND id=$2`,
          [context.tenantId,taskId,col.rows[0].task_state]
        );
      }
      await this.audit(client,context,"task.board_moved","task",taskId);
      return moved.rows[0];
    });
  }

  async taskBoardLocation(context:TenantContext,taskId:string){
    this.id(taskId);
    const ids=await this.scopeIds(context,"tasks.read");
    return this.database.withTenantTransaction(context,async client=>{
      const row=await client.query<{
        board_id:string;project_id:string|null;
      }>(
        `SELECT bc.board_id,b.project_id
         FROM project_board_card bc
         JOIN project_board b
           ON b.tenant_id=bc.tenant_id AND b.id=bc.board_id
         JOIN task t
           ON t.tenant_id=bc.tenant_id AND t.id=bc.task_id
         WHERE bc.tenant_id=$1 AND bc.task_id=$2
           AND b.status='ACTIVE'
           AND ($3::uuid[] IS NULL OR t.responsible_membership_id=ANY($3::uuid[]))
         ORDER BY b.updated_at DESC,b.id
         LIMIT 1`,
        [context.tenantId,taskId,ids]
      );
      if(!row.rows[0])throw new NotFoundException("Доска задачи не найдена");
      return {
        boardId:row.rows[0].board_id,
        projectId:row.rows[0].project_id
      };
    });
  }

  async taskDetail(context:TenantContext,taskId:string){
    this.id(taskId);
    const ids=await this.scopeIds(context,"tasks.read");
    return this.database.withTenantTransaction(context,async client=>{
      const task=await client.query(
        `SELECT id,title,state,priority,due_at,start_at,estimate_minutes,description,
                responsible_membership_id,version
         FROM task
         WHERE tenant_id=$1 AND id=$2
           AND ($3::uuid[] IS NULL OR responsible_membership_id=ANY($3::uuid[]))`,
        [context.tenantId,taskId,ids]
      );
      if(!task.rows[0])throw new NotFoundException("Задача не найдена");

      const checklists=await client.query(
        `SELECT cl.id,cl.title,cl.position,
          COALESCE(jsonb_agg(jsonb_build_object(
            'id',ci.id,'title',ci.title,'position',ci.position,'isDone',ci.is_done,'version',ci.version
          ) ORDER BY ci.position,ci.id) FILTER(WHERE ci.id IS NOT NULL),'[]'::jsonb) AS items
         FROM task_checklist cl
         LEFT JOIN task_checklist_item ci ON ci.tenant_id=cl.tenant_id
          AND ci.checklist_id=cl.id AND ci.status='ACTIVE'
         WHERE cl.tenant_id=$1 AND cl.task_id=$2 AND cl.status='ACTIVE'
         GROUP BY cl.id ORDER BY cl.position,cl.id`,
        [context.tenantId,taskId]
      );
      const comments=await client.query(
        `SELECT cm.id,cm.body,cm.created_at,cm.edited_at,au.email AS author
         FROM task_comment cm
         JOIN tenant_membership tm ON tm.tenant_id=cm.tenant_id AND tm.id=cm.author_membership_id
         JOIN app_user au ON au.id=tm.user_id
         WHERE cm.tenant_id=$1 AND cm.task_id=$2
         ORDER BY cm.created_at,cm.id LIMIT 500`,
        [context.tenantId,taskId]
      );
      const labels=await client.query(
        `SELECT l.id,l.name,l.color
         FROM task_label_link ll
         JOIN task_label l ON l.tenant_id=ll.tenant_id AND l.id=ll.label_id
         WHERE ll.tenant_id=$1 AND ll.task_id=$2 AND l.status='ACTIVE'
         ORDER BY l.name,l.id`,
        [context.tenantId,taskId]
      );
      const dependencies=await client.query(
        `SELECT d.depends_on_task_id AS id,t.title,t.state,t.priority,t.due_at
         FROM task_dependency d
         JOIN task t ON t.tenant_id=d.tenant_id AND t.id=d.depends_on_task_id
         WHERE d.tenant_id=$1 AND d.task_id=$2
           AND ($3::uuid[] IS NULL OR t.responsible_membership_id=ANY($3::uuid[]))
         ORDER BY t.state,t.due_at NULLS LAST,t.title`,
        [context.tenantId,taskId,ids]
      );
      return {
        ...task.rows[0],
        checklists:checklists.rows,
        comments:comments.rows,
        labels:labels.rows,
        dependencies:dependencies.rows
      };
    });
  }

  async addChecklist(context:TenantContext,taskId:string,input:{title?:string}){
    this.id(taskId);
    const ids=await this.scopeIds(context,"tasks.write");
    const title=(input?.title??"Чек-лист").trim();
    if(title.length<1||title.length>160)throw new BadRequestException("Некорректный чек-лист");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertTaskAccess(client,context.tenantId,taskId,ids);
      const row=await client.query<{id:string}>(
        "INSERT INTO task_checklist(tenant_id,task_id,title) VALUES($1,$2,$3) RETURNING id",
        [context.tenantId,taskId,title]
      );
      return row.rows[0]!;
    });
  }

  async addChecklistItem(context:TenantContext,taskId:string,checklistId:string,input:{title?:string}){
    this.id(taskId);this.id(checklistId);
    const ids=await this.scopeIds(context,"tasks.write");
    const title=(input?.title??"").trim();
    if(title.length<1||title.length>500)throw new BadRequestException("Некорректный пункт");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertTaskAccess(client,context.tenantId,taskId,ids);
      const list=await client.query(
        "SELECT 1 FROM task_checklist WHERE tenant_id=$1 AND task_id=$2 AND id=$3 AND status='ACTIVE'",
        [context.tenantId,taskId,checklistId]
      );
      if(!list.rowCount)throw new NotFoundException("Чек-лист не найден");
      const pos=await client.query<{position:number}>(
        "SELECT COALESCE(max(position),0)+100 AS position FROM task_checklist_item WHERE tenant_id=$1 AND checklist_id=$2",
        [context.tenantId,checklistId]
      );
      const row=await client.query<{id:string}>(
        "INSERT INTO task_checklist_item(tenant_id,checklist_id,title,position) VALUES($1,$2,$3,$4) RETURNING id",
        [context.tenantId,checklistId,title,pos.rows[0]?.position??100]
      );
      return row.rows[0]!;
    });
  }

  async toggleChecklistItem(context:TenantContext,itemId:string,input:{isDone?:boolean;version?:number}){
    this.id(itemId);
    const ids=await this.scopeIds(context,"tasks.write");
    if(typeof input.isDone!=="boolean"||!Number.isSafeInteger(input.version)||Number(input.version)<1)
      throw new BadRequestException("Некорректное изменение");

    return this.database.withTenantTransaction(context,async client=>{
      const access=await client.query(
        `SELECT 1
         FROM task_checklist_item ci
         JOIN task_checklist cl ON cl.tenant_id=ci.tenant_id AND cl.id=ci.checklist_id
         JOIN task t ON t.tenant_id=cl.tenant_id AND t.id=cl.task_id
         WHERE ci.tenant_id=$1 AND ci.id=$2 AND ci.status='ACTIVE'
           AND ($3::uuid[] IS NULL OR t.responsible_membership_id=ANY($3::uuid[]))`,
        [context.tenantId,itemId,ids]
      );
      if(!access.rowCount)throw new NotFoundException("Пункт не найден");

      const row=await client.query<{version:number}>(
        `UPDATE task_checklist_item
         SET is_done=$3,
             completed_by_membership_id=CASE WHEN $3 THEN $4 ELSE NULL END,
             completed_at=CASE WHEN $3 THEN now() ELSE NULL END,
             version=version+1,updated_at=now()
         WHERE tenant_id=$1 AND id=$2 AND version=$5 AND status='ACTIVE'
         RETURNING version`,
        [context.tenantId,itemId,input.isDone,context.membershipId,input.version]
      );
      if(!row.rows[0])throw new ConflictException("Пункт уже изменён");
      return row.rows[0];
    });
  }

  async addComment(context:TenantContext,taskId:string,input:{body?:string}){
    this.id(taskId);
    const ids=await this.scopeIds(context,"tasks.write");
    const body=(input?.body??"").trim();
    if(body.length<1||body.length>10000)throw new BadRequestException("Комментарий от 1 до 10000 символов");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertTaskAccess(client,context.tenantId,taskId,ids);
      const row=await client.query<{id:string}>(
        "INSERT INTO task_comment(tenant_id,task_id,author_membership_id,body) VALUES($1,$2,$3,$4) RETURNING id",
        [context.tenantId,taskId,context.membershipId,body]
      );
      return row.rows[0]!;
    });
  }

  async taskMembers(context:TenantContext){
    const ids=await this.scopeIds(context,"tasks.write");
    return this.database.withTenantTransaction(context,async client=>{
      const values:unknown[]=[context.tenantId];
      let scopeSql="";
      if(ids){
        values.push(ids);
        scopeSql="AND m.id=ANY($2::uuid[])";
      }
      const rows=await client.query(
        `SELECT m.id AS membership_id,u.email,m.is_owner
         FROM tenant_membership m
         JOIN app_user u ON u.id=m.user_id
         WHERE m.tenant_id=$1 AND m.status='ACTIVE'
           ${scopeSql}
         ORDER BY m.is_owner DESC,u.email
         LIMIT 500`,
        values
      );
      return rows.rows;
    });
  }

  async updateTask(context:TenantContext,taskId:string,input:unknown){
    this.id(taskId);
    if(!input||typeof input!=="object"||Array.isArray(input))
      throw new BadRequestException("Некорректные данные задачи");
    const body=input as Record<string,unknown>;
    const ids=await this.scopeIds(context,"tasks.write");
    const version=Number(body.version);
    if(!Number.isSafeInteger(version)||version<1)
      throw new BadRequestException("Некорректная версия задачи");

    return this.database.withTenantTransaction(context,async client=>{
      const current=await client.query<{
        title:string;priority:string;due_at:Date|null;start_at:Date|null;
        estimate_minutes:number|null;description:string|null;
        responsible_membership_id:string;version:number;
      }>(
        `SELECT title,priority,due_at,start_at,estimate_minutes,description,
                responsible_membership_id,version
         FROM task
         WHERE tenant_id=$1 AND id=$2
           AND ($3::uuid[] IS NULL OR responsible_membership_id=ANY($3::uuid[]))
         FOR UPDATE`,
        [context.tenantId,taskId,ids]
      );
      const row=current.rows[0];
      if(!row)throw new NotFoundException("Задача не найдена");
      if(row.version!==version)throw new ConflictException("Задача уже изменена другим пользователем");

      const title=body.title===undefined?row.title:
        (typeof body.title==="string"?body.title.trim():"");
      if(title.length<2||title.length>240)
        throw new BadRequestException("Название задачи: от 2 до 240 символов");

      const priority=body.priority===undefined?row.priority:String(body.priority);
      if(!["LOW","NORMAL","HIGH","URGENT"].includes(priority))
        throw new BadRequestException("Некорректный приоритет");

      let dueAt:Date|null=row.due_at;
      if(body.dueAt===null||body.dueAt==="")dueAt=null;
      else if(body.dueAt!==undefined){
        if(typeof body.dueAt!=="string")throw new BadRequestException("Некорректный срок");
        dueAt=new Date(body.dueAt);
        if(Number.isNaN(dueAt.getTime()))throw new BadRequestException("Некорректный срок");
      }

      let startAt:Date|null=row.start_at;
      if(body.startAt===null||body.startAt==="")startAt=null;
      else if(body.startAt!==undefined){
        if(typeof body.startAt!=="string")throw new BadRequestException("Некорректная дата начала");
        startAt=new Date(body.startAt);
        if(Number.isNaN(startAt.getTime()))throw new BadRequestException("Некорректная дата начала");
      }
      if(startAt&&dueAt&&startAt.getTime()>dueAt.getTime())
        throw new BadRequestException("Дата начала позже срока");

      let estimateMinutes:number|null=row.estimate_minutes;
      if(body.estimateMinutes===null||body.estimateMinutes==="")estimateMinutes=null;
      else if(body.estimateMinutes!==undefined){
        const estimate=Number(body.estimateMinutes);
        if(!Number.isSafeInteger(estimate)||estimate<1||estimate>100000)
          throw new BadRequestException("Некорректная оценка времени");
        estimateMinutes=estimate;
      }

      let description=row.description;
      if(body.description===null)description=null;
      else if(body.description!==undefined){
        if(typeof body.description!=="string")
          throw new BadRequestException("Некорректное описание");
        if(body.description.length>10000)
          throw new BadRequestException("Описание слишком большое");
        description=body.description.trim();
      }

      let responsible=row.responsible_membership_id;
      if(body.responsibleMembershipId!==undefined){
        this.id(body.responsibleMembershipId);
        responsible=body.responsibleMembershipId;
      }
      if(ids&&!ids.includes(responsible))
        throw new NotFoundException("Исполнитель недоступен");
      const member=await client.query(
        `SELECT 1 FROM tenant_membership
         WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'`,
        [context.tenantId,responsible]
      );
      if(!member.rowCount)throw new NotFoundException("Исполнитель не найден");

      const updated=await client.query<{version:number}>(
        `UPDATE task SET title=$3,priority=$4,due_at=$5,start_at=$6,
           estimate_minutes=$7,description=$8,responsible_membership_id=$9,
           version=version+1,updated_at=now()
         WHERE tenant_id=$1 AND id=$2 AND version=$10
         RETURNING version`,
        [context.tenantId,taskId,title,priority,dueAt,startAt,estimateMinutes,
          description,responsible,version]
      );
      if(!updated.rows[0])throw new ConflictException("Задача уже изменена другим пользователем");
      await this.audit(client,context,"task.updated","task",taskId);
      return updated.rows[0];
    });
  }

  async labels(context:TenantContext){
    await this.scopeIds(context,"tasks.read");
    return this.database.withTenantTransaction(context,async client=>
      (await client.query(
        `SELECT id,name,color FROM task_label
         WHERE tenant_id=$1 AND status='ACTIVE'
         ORDER BY name LIMIT 200`,
        [context.tenantId]
      )).rows
    );
  }

  async createLabel(context:TenantContext,input:{name?:string;color?:string}){
    await this.scopeIds(context,"tasks.write");
    const name=(input?.name??"").trim();
    const color=(input?.color??"").trim();
    if(name.length<1||name.length>80)
      throw new BadRequestException("Некорректное название метки");
    if(!/^#[0-9a-f]{6}$/i.test(color))
      throw new BadRequestException("Цвет метки должен быть HEX #RRGGBB");
    return this.database.withTenantTransaction(context,async client=>{
      try{
        const row=await client.query<{id:string}>(
          `INSERT INTO task_label(tenant_id,name,color)
           VALUES($1,$2,$3) RETURNING id`,
          [context.tenantId,name,color]
        );
        return row.rows[0]!;
      }catch(error){
        if(this.uniqueViolation(error))throw new ConflictException("Такая метка уже существует");
        throw error;
      }
    });
  }

  async setTaskLabels(context:TenantContext,taskId:string,input:{labelIds?:unknown}){
    this.id(taskId);
    const ids=await this.scopeIds(context,"tasks.write");
    if(!Array.isArray(input?.labelIds)||input.labelIds.length>20)
      throw new BadRequestException("Некорректный список меток");
    const labelIds=[...new Set(input.labelIds.map(String))];
    if(labelIds.some(id=>!isUuid(id)))
      throw new BadRequestException("Некорректная метка");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertTaskAccess(client,context.tenantId,taskId,ids);
      if(labelIds.length){
        const valid=await client.query<{id:string}>(
          `SELECT id FROM task_label
           WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND status='ACTIVE'`,
          [context.tenantId,labelIds]
        );
        if(valid.rowCount!==labelIds.length)
          throw new NotFoundException("Одна или несколько меток недоступны");
      }
      await client.query(
        "DELETE FROM task_label_link WHERE tenant_id=$1 AND task_id=$2",
        [context.tenantId,taskId]
      );
      for(const labelId of labelIds){
        await client.query(
          `INSERT INTO task_label_link(tenant_id,task_id,label_id)
           VALUES($1,$2,$3)`,
          [context.tenantId,taskId,labelId]
        );
      }
      await this.audit(client,context,"task.labels_updated","task",taskId);
      return {labels:labelIds.length};
    });
  }

  async addDependency(context:TenantContext,taskId:string,input:{dependsOnTaskId?:string}){
    this.id(taskId);
    const dependsOnTaskId=input?.dependsOnTaskId;
    this.id(dependsOnTaskId);
    if(taskId===dependsOnTaskId)throw new BadRequestException("Задача не может зависеть от самой себя");
    const ids=await this.scopeIds(context,"tasks.write");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertTaskAccess(client,context.tenantId,taskId,ids);
      await this.assertTaskAccess(client,context.tenantId,dependsOnTaskId,ids);

      const cycle=await client.query(
        `WITH RECURSIVE deps(id) AS (
           SELECT depends_on_task_id FROM task_dependency
           WHERE tenant_id=$1 AND task_id=$2
           UNION
           SELECT d.depends_on_task_id
           FROM task_dependency d
           JOIN deps ON deps.id=d.task_id
           WHERE d.tenant_id=$1
         )
         SELECT 1 FROM deps WHERE id=$3 LIMIT 1`,
        [context.tenantId,dependsOnTaskId,taskId]
      );
      if(cycle.rowCount)throw new ConflictException("Зависимость создаёт цикл");

      await client.query(
        `INSERT INTO task_dependency(tenant_id,task_id,depends_on_task_id)
         VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
        [context.tenantId,taskId,dependsOnTaskId]
      );
      await this.audit(client,context,"task.dependency_added","task",taskId);
      return {added:true};
    });
  }

  async removeDependency(context:TenantContext,taskId:string,dependsOnTaskId:string){
    this.id(taskId);this.id(dependsOnTaskId);
    const ids=await this.scopeIds(context,"tasks.write");
    return this.database.withTenantTransaction(context,async client=>{
      await this.assertTaskAccess(client,context.tenantId,taskId,ids);
      await client.query(
        `DELETE FROM task_dependency
         WHERE tenant_id=$1 AND task_id=$2 AND depends_on_task_id=$3`,
        [context.tenantId,taskId,dependsOnTaskId]
      );
      await this.audit(client,context,"task.dependency_removed","task",taskId);
      return {removed:true};
    });
  }

  async listWhiteboards(context:TenantContext){
    const ids=await this.scopeIds(context,"projects.read");
    return this.database.withTenantTransaction(context,async client=>{
      const values:unknown[]=[context.tenantId];
      let scopeSql="";
      if(ids){
        values.push(ids);
        scopeSql="AND b.project_id IS NOT NULL AND p.responsible_membership_id=ANY($2::uuid[])";
      }
      const result=await client.query(
        `SELECT b.id,b.name,b.project_id,b.version,b.updated_at,p.name AS project_name,
          (SELECT count(*)::integer FROM project_whiteboard_element e
           WHERE e.tenant_id=b.tenant_id AND e.board_id=b.id AND e.status='ACTIVE') AS elements
         FROM project_whiteboard b
         LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
         WHERE b.tenant_id=$1 AND b.status='ACTIVE'
           ${scopeSql}
         ORDER BY b.updated_at DESC LIMIT 100`,
        values
      );
      return result.rows;
    });
  }

  async createWhiteboard(context:TenantContext,input:{name?:string;projectId?:string}){
    const ids=await this.scopeIds(context,"projects.write");
    const name=(input?.name??"Новая доска").trim();
    if(name.length<1||name.length>160)throw new BadRequestException("Некорректное название доски");
    if(input.projectId!==undefined&&!isUuid(input.projectId))throw new BadRequestException("Некорректный проект");
    if(!input.projectId&&ids!==null)
      throw new ForbiddenException("Общую доску может создать только пользователь с полным доступом к проектам");

    return this.database.withTenantTransaction(context,async client=>{
      if(input.projectId)await this.assertProjectAccess(client,context.tenantId,input.projectId,ids);
      const row=await client.query<{id:string}>(
        "INSERT INTO project_whiteboard(tenant_id,project_id,name,created_by_membership_id) VALUES($1,$2,$3,$4) RETURNING id",
        [context.tenantId,input.projectId??null,name,context.membershipId]
      );
      return row.rows[0]!;
    });
  }

  async whiteboard(context:TenantContext,boardId:string){
    this.id(boardId);
    const ids=await this.scopeIds(context,"projects.read");
    return this.database.withTenantTransaction(context,async client=>{
      const board=await this.assertWhiteboardAccess(client,context.tenantId,boardId,ids);
      const boundary=await client.query<{cursor:Date}>(
        "SELECT clock_timestamp() AS cursor"
      );
      const elements=await client.query(
        `SELECT id,kind,x,y,width,height,rotation,z_index,payload,version,updated_at
         FROM project_whiteboard_element
         WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE'
           AND updated_at<=$3
         ORDER BY z_index,id LIMIT 5000`,
        [context.tenantId,boardId,boundary.rows[0]!.cursor]
      );
      return {
        ...board,
        elements:elements.rows,
        syncCursor:boundary.rows[0]!.cursor.toISOString()
      };
    });
  }

  async whiteboardChanges(context:TenantContext,boardId:string,sinceInput:string){
    this.id(boardId);
    const ids=await this.scopeIds(context,"projects.read");
    if(typeof sinceInput!=="string"||sinceInput.length<20||sinceInput.length>40)
      throw new BadRequestException("Некорректный cursor");
    const since=new Date(sinceInput);
    if(Number.isNaN(since.getTime()))
      throw new BadRequestException("Некорректный cursor");
    if(Date.now()-since.getTime()>24*60*60*1000)
      throw new ConflictException("Cursor устарел: перезагрузите доску");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertWhiteboardAccess(client,context.tenantId,boardId,ids);
      const boundary=await client.query<{cursor:Date}>(
        "SELECT clock_timestamp() AS cursor"
      );
      const cursor=boundary.rows[0]!.cursor;
      const changes=await client.query(
        `SELECT id,kind,x,y,width,height,rotation,z_index,payload,
                version,status,updated_at
         FROM project_whiteboard_element
         WHERE tenant_id=$1 AND board_id=$2
           AND updated_at>$3 AND updated_at<=$4
         ORDER BY updated_at,id
         LIMIT 1000`,
        [context.tenantId,boardId,since,cursor]
      );
      return {
        elements:changes.rows,
        cursor:cursor.toISOString(),
        hasMore:false
      };
    });
  }

  async createWhiteboardElement(context:TenantContext,boardId:string,input:unknown){
    this.id(boardId);
    const ids=await this.scopeIds(context,"projects.write");
    const normalized=this.elementInput(input,false);

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertWhiteboardAccess(client,context.tenantId,boardId,ids);
      const count=await client.query<{count:string}>(
        "SELECT count(*)::text AS count FROM project_whiteboard_element WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE'",
        [context.tenantId,boardId]
      );
      if(Number(count.rows[0]?.count??"0")>=5000)throw new ConflictException("Лимит 5000 элементов на доске");

      const row=await client.query<{id:string}>(
        `INSERT INTO project_whiteboard_element(
          tenant_id,board_id,kind,x,y,width,height,rotation,z_index,payload,
          created_by_membership_id,updated_by_membership_id
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [context.tenantId,boardId,normalized.kind,normalized.x,normalized.y,
          normalized.width,normalized.height,normalized.rotation,normalized.zIndex,
          JSON.stringify(normalized.payload),context.membershipId]
      );
      return row.rows[0]!;
    });
  }

  async updateWhiteboardElement(context:TenantContext,boardId:string,elementId:string,input:unknown){
    this.id(boardId);this.id(elementId);
    const ids=await this.scopeIds(context,"projects.write");
    const normalized=this.elementInput(input,true);
    const body=input as Record<string,unknown>;
    const version=Number(body.version);
    if(!Number.isSafeInteger(version)||version<1)throw new BadRequestException("Некорректная версия");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertWhiteboardAccess(client,context.tenantId,boardId,ids);
      const row=await client.query<{version:number}>(
        `UPDATE project_whiteboard_element SET
          x=$4,y=$5,width=$6,height=$7,rotation=$8,z_index=$9,payload=$10,
          version=version+1,updated_by_membership_id=$11,updated_at=now()
         WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND version=$12 AND status='ACTIVE'
         RETURNING version`,
        [context.tenantId,boardId,elementId,normalized.x,normalized.y,normalized.width,
          normalized.height,normalized.rotation,normalized.zIndex,JSON.stringify(normalized.payload),
          context.membershipId,version]
      );
      if(!row.rows[0])throw new ConflictException("Элемент изменён другим участником. Обновите доску.");
      return row.rows[0];
    });
  }

  async archiveWhiteboardElement(context:TenantContext,boardId:string,elementId:string,input:{version?:number}){
    this.id(boardId);this.id(elementId);
    const ids=await this.scopeIds(context,"projects.write");
    const version=Number(input?.version);
    if(!Number.isSafeInteger(version)||version<1)throw new BadRequestException("Некорректная версия");

    return this.database.withTenantTransaction(context,async client=>{
      await this.assertWhiteboardAccess(client,context.tenantId,boardId,ids);
      const row=await client.query(
        `UPDATE project_whiteboard_element
         SET status='ARCHIVED',version=version+1,updated_by_membership_id=$4,updated_at=now()
         WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND version=$5 AND status='ACTIVE'
         RETURNING id`,
        [context.tenantId,boardId,elementId,context.membershipId,version]
      );
      if(!row.rowCount)throw new ConflictException("Элемент уже изменён");
      return {archived:true};
    });
  }

  private elementInput(input:unknown,update:boolean){
    if(!input||typeof input!=="object"||Array.isArray(input))
      throw new BadRequestException("Некорректный элемент доски");
    const body=input as Record<string,unknown>;
    const kinds=["STICKY","TEXT","RECT","ELLIPSE","ARROW","FRAME"];
    const kind=typeof body.kind==="string"?body.kind:"TEXT";
    if(!update&&!kinds.includes(kind))throw new BadRequestException("Некорректный тип элемента");
    const x=Number(body.x),y=Number(body.y),width=Number(body.width),height=Number(body.height);
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(width)||!Number.isFinite(height))
      throw new BadRequestException("Некорректная геометрия элемента");
    if(Math.abs(x)>1_000_000||Math.abs(y)>1_000_000||width<8||width>100_000||height<8||height>100_000)
      throw new BadRequestException("Элемент вне допустимой области");
    const rotation=body.rotation===undefined?0:Number(body.rotation);
    const zIndex=body.zIndex===undefined?0:Number(body.zIndex);
    if(!Number.isFinite(rotation)||rotation<-3600||rotation>3600||
      !Number.isSafeInteger(zIndex)||zIndex<-1_000_000||zIndex>1_000_000)
      throw new BadRequestException("Некорректное положение элемента");

    const payload=body.payload??{};
    if(!payload||typeof payload!=="object"||Array.isArray(payload))
      throw new BadRequestException("Некорректные данные элемента");
    const record=payload as Record<string,unknown>;
    if("text" in record&&(typeof record.text!=="string"||record.text.length>10000))
      throw new BadRequestException("Текст элемента слишком большой");
    for(const key of Object.keys(record)){
      if(!["text","fill","stroke"].includes(key))
        throw new BadRequestException("Недопустимое поле элемента");
    }
    for(const key of ["fill","stroke"]){
      const value=record[key];
      if(value!==undefined&&(typeof value!=="string"||value.length>64))
        throw new BadRequestException("Некорректный стиль элемента");
    }
    const encoded=JSON.stringify(record);
    if(encoded.length>20000)throw new BadRequestException("Элемент слишком большой");
    return {kind,x,y,width,height,rotation,zIndex,payload:record};
  }

  private async scopeIds(context:TenantContext,permission:string):Promise<string[]|null>{
    const scope=await this.authorization.resolveScope(context,permission);
    if(!scope)throw new ForbiddenException("Недостаточно прав");
    return this.authorization.membershipIdsForScope(context,scope);
  }

  private async assertProjectAccess(
    client:PoolClient,tenantId:string,projectId:string,ids:string[]|null
  ):Promise<void>{
    const row=await client.query(
      `SELECT 1 FROM work_project
       WHERE tenant_id=$1 AND id=$2
         AND ($3::uuid[] IS NULL OR responsible_membership_id=ANY($3::uuid[]))`,
      [tenantId,projectId,ids]
    );
    if(!row.rowCount)throw new NotFoundException("Проект не найден");
  }

  private async assertBoardAccess(
    client:PoolClient,tenantId:string,boardId:string,ids:string[]|null
  ):Promise<{project_id:string|null}>{
    const row=await client.query<{project_id:string|null}>(
      `SELECT b.project_id
       FROM project_board b
       LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
       WHERE b.tenant_id=$1 AND b.id=$2 AND b.status='ACTIVE'
         AND ($3::uuid[] IS NULL OR b.project_id IS NULL OR p.responsible_membership_id=ANY($3::uuid[]))
       FOR UPDATE OF b`,
      [tenantId,boardId,ids]
    );
    if(!row.rows[0])throw new NotFoundException("Доска не найдена");
    return row.rows[0];
  }

  private async assertTaskAccess(
    client:PoolClient,tenantId:string,taskId:string,ids:string[]|null
  ):Promise<void>{
    const row=await client.query(
      `SELECT 1 FROM task
       WHERE tenant_id=$1 AND id=$2
         AND ($3::uuid[] IS NULL OR responsible_membership_id=ANY($3::uuid[]))`,
      [tenantId,taskId,ids]
    );
    if(!row.rowCount)throw new NotFoundException("Задача не найдена");
  }

  private async assertWhiteboardAccess(
    client:PoolClient,tenantId:string,boardId:string,ids:string[]|null
  ):Promise<Record<string,unknown>>{
    const values:unknown[]=[tenantId,boardId];
    let scopeSql="";
    if(ids){
      values.push(ids);
      scopeSql="AND b.project_id IS NOT NULL AND p.responsible_membership_id=ANY($3::uuid[])";
    }
    const row=await client.query(
      `SELECT b.id,b.name,b.project_id,b.viewport,b.version,b.updated_at
       FROM project_whiteboard b
       LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
       WHERE b.tenant_id=$1 AND b.id=$2 AND b.status='ACTIVE'
         ${scopeSql}`,
      values
    );
    if(!row.rows[0])throw new NotFoundException("Доска не найдена");
    return row.rows[0];
  }

  private id(value:unknown):asserts value is string{
    if(!isUuid(value))throw new BadRequestException("Некорректный идентификатор");
  }

  private async audit(
    client:PoolClient,context:TenantContext,action:string,type:string,id:string
  ){
    await client.query(
      `INSERT INTO audit_event(
         tenant_id,actor_user_id,actor_membership_id,action,resource_type,resource_id
       ) VALUES($1,$2,$3,$4,$5,$6)`,
      [context.tenantId,context.userId,context.membershipId,action,type,id]
    );
  }

  private uniqueViolation(error:unknown):boolean{
    return Boolean(error&&typeof error==="object"&&"code" in error&&error.code==="23505");
  }
}
