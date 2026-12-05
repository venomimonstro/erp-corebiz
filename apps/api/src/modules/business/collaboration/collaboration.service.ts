import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import type { TenantContext } from "@corebiz/contracts";
import { DatabaseService } from "../../../infrastructure/database/database.service";

const uuid=(value:unknown): value is string =>
  typeof value==="string" && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value);

@Injectable()
export class CollaborationService {
  constructor(private readonly database:DatabaseService){}

  async listTaskBoards(context:TenantContext){
    return this.database.withTenantTransaction(context,async client=>{
      const result=await client.query(
        `SELECT b.id,b.name,b.project_id,b.status,b.updated_at,
                p.name AS project_name,
                (SELECT count(*)::integer FROM project_board_column c
                 WHERE c.tenant_id=b.tenant_id AND c.board_id=b.id AND c.status='ACTIVE') AS columns,
                (SELECT count(*)::integer FROM project_board_card bc
                 WHERE bc.tenant_id=b.tenant_id AND bc.board_id=b.id) AS cards
         FROM project_board b
         LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
         WHERE b.tenant_id=$1 AND b.status='ACTIVE'
         ORDER BY b.updated_at DESC,b.created_at DESC LIMIT 100`,
        [context.tenantId]
      );
      return result.rows;
    });
  }

  async createTaskBoard(context:TenantContext,input:{name?:string;projectId?:string}){
    const name=(input?.name??"Доска задач").trim();
    if(name.length<1||name.length>160)throw new BadRequestException("Некорректное название доски");
    if(input.projectId!==undefined&&!uuid(input.projectId))
      throw new BadRequestException("Некорректный проект");
    return this.database.withTenantTransaction(context,async client=>{
      if(input.projectId){
        const project=await client.query(
          "SELECT 1 FROM work_project WHERE tenant_id=$1 AND id=$2 AND status NOT IN ('COMPLETED','CANCELLED')",
          [context.tenantId,input.projectId]
        );
        if(!project.rowCount)throw new NotFoundException("Проект не найден");
      }
      const created=await client.query<{id:string}>(
        `INSERT INTO project_board(tenant_id,project_id,name,created_by_membership_id)
         VALUES($1,$2,$3,$4) RETURNING id`,
        [context.tenantId,input.projectId??null,name,context.membershipId]
      );
      const boardId=created.rows[0]!.id;
      const defaults=[
        ["Бэклог",100,"#94a3b8"],
        ["Запланировано",200,"#60a5fa"],
        ["В работе",300,"#f59e0b"],
        ["На проверке",400,"#a78bfa"],
        ["Готово",500,"#10b981"]
      ] as const;
      for(const [title,position,color] of defaults){
        await client.query(
          `INSERT INTO project_board_column(tenant_id,board_id,name,position,color)
           VALUES($1,$2,$3,$4,$5)`,
          [context.tenantId,boardId,title,position,color]
        );
      }
      await this.audit(client,context,"project.board_created","project_board",boardId);
      return {id:boardId};
    });
  }

  async taskBoard(context:TenantContext,boardId:string){
    this.id(boardId);
    return this.database.withTenantTransaction(context,async client=>{
      const board=await client.query(
        `SELECT b.id,b.name,b.project_id,b.updated_at,p.name AS project_name
         FROM project_board b
         LEFT JOIN work_project p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
         WHERE b.tenant_id=$1 AND b.id=$2 AND b.status='ACTIVE'`,
        [context.tenantId,boardId]
      );
      if(!board.rows[0])throw new NotFoundException("Доска не найдена");
      const columns=await client.query(
        `SELECT id,name,position,color,wip_limit
         FROM project_board_column
         WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE'
         ORDER BY position,id`,
        [context.tenantId,boardId]
      );
      const cards=await client.query(
        `SELECT bc.task_id AS id,bc.column_id,bc.position,bc.version AS card_version,
                t.title,t.state,t.priority,t.due_at,t.start_at,t.estimate_minutes,
                t.responsible_membership_id,t.description,t.version,
                tm.user_id,au.email AS responsible_email,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'color',l.color) ORDER BY l.name)
                  FROM task_label_link ll JOIN task_label l
                    ON l.tenant_id=ll.tenant_id AND l.id=ll.label_id
                  WHERE ll.tenant_id=t.tenant_id AND ll.task_id=t.id AND l.status='ACTIVE'
                ),'[]'::jsonb) AS labels,
                (SELECT count(*)::integer FROM task_checklist cl
                  JOIN task_checklist_item ci ON ci.tenant_id=cl.tenant_id AND ci.checklist_id=cl.id
                  WHERE cl.tenant_id=t.tenant_id AND cl.task_id=t.id AND cl.status='ACTIVE' AND ci.status='ACTIVE') AS checklist_total,
                (SELECT count(*)::integer FROM task_checklist cl
                  JOIN task_checklist_item ci ON ci.tenant_id=cl.tenant_id AND ci.checklist_id=cl.id
                  WHERE cl.tenant_id=t.tenant_id AND cl.task_id=t.id AND cl.status='ACTIVE' AND ci.status='ACTIVE' AND ci.is_done) AS checklist_done,
                (SELECT count(*)::integer FROM task_comment cm
                  WHERE cm.tenant_id=t.tenant_id AND cm.task_id=t.id) AS comments
         FROM project_board_card bc
         JOIN task t ON t.tenant_id=bc.tenant_id AND t.id=bc.task_id
         JOIN tenant_membership tm ON tm.tenant_id=t.tenant_id AND tm.id=t.responsible_membership_id
         JOIN app_user au ON au.id=tm.user_id
         WHERE bc.tenant_id=$1 AND bc.board_id=$2 AND t.state<>'CANCELLED'
         ORDER BY bc.column_id,bc.position,bc.task_id`,
        [context.tenantId,boardId]
      );
      return {...board.rows[0],columns:columns.rows,cards:cards.rows};
    });
  }

  async addColumn(context:TenantContext,boardId:string,input:{name?:string;wipLimit?:number|null}){
    this.id(boardId);
    const name=(input?.name??"").trim();
    if(name.length<1||name.length>120)throw new BadRequestException("Некорректное название колонки");
    if(input.wipLimit!==undefined&&input.wipLimit!==null&&
      (!Number.isSafeInteger(input.wipLimit)||input.wipLimit<1||input.wipLimit>10000))
      throw new BadRequestException("Некорректный WIP-лимит");
    return this.database.withTenantTransaction(context,async client=>{
      const board=await client.query("SELECT 1 FROM project_board WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'",[context.tenantId,boardId]);
      if(!board.rowCount)throw new NotFoundException("Доска не найдена");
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
    const title=(input?.title??"").trim();
    if(title.length<2||title.length>240)throw new BadRequestException("Некорректное название задачи");
    if(input.columnId!==undefined&&!uuid(input.columnId))throw new BadRequestException("Некорректная колонка");
    const due=input.dueAt?new Date(input.dueAt):null;
    if(due&&Number.isNaN(due.getTime()))throw new BadRequestException("Некорректный срок");
    if(input.estimateMinutes!==undefined&&(!Number.isSafeInteger(input.estimateMinutes)||input.estimateMinutes<1||input.estimateMinutes>100000))
      throw new BadRequestException("Некорректная оценка");
    return this.database.withTenantTransaction(context,async client=>{
      const board=await client.query<{project_id:string|null}>(
        "SELECT project_id FROM project_board WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE' FOR UPDATE",
        [context.tenantId,boardId]
      );
      if(!board.rows[0])throw new NotFoundException("Доска не найдена");
      let columnId=input.columnId;
      if(!columnId){
        const first=await client.query<{id:string}>(
          "SELECT id FROM project_board_column WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE' ORDER BY position LIMIT 1",
          [context.tenantId,boardId]
        );
        columnId=first.rows[0]?.id;
      }
      if(!columnId)throw new ConflictException("На доске нет колонок");
      const column=await client.query(
        "SELECT 1 FROM project_board_column WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND status='ACTIVE'",
        [context.tenantId,boardId,columnId]
      );
      if(!column.rowCount)throw new NotFoundException("Колонка не найдена");
      const created=await client.query<{id:string}>(
        `INSERT INTO task(
           tenant_id,title,type,state,priority,due_at,responsible_membership_id,
           linked_type,linked_id,description,created_by_membership_id,estimate_minutes
         ) VALUES($1,$2,'PROJECT_TASK','OPEN',$3,$4,$5,$6,$7,$8,$5,$9)
         RETURNING id`,
        [context.tenantId,title,input.priority??"NORMAL",due,context.membershipId,
          board.rows[0].project_id?"PROJECT":null,board.rows[0].project_id,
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
    if(!Number.isSafeInteger(input.position)||input.position!<0||input.position!>Number.MAX_SAFE_INTEGER)
      throw new BadRequestException("Некорректная позиция");
    if(!Number.isSafeInteger(input.version)||input.version!<1)
      throw new BadRequestException("Некорректная версия карточки");
    return this.database.withTenantTransaction(context,async client=>{
      const col=await client.query<{wip_limit:number|null}>(
        "SELECT wip_limit FROM project_board_column WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND status='ACTIVE'",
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
        `UPDATE project_board_card SET column_id=$4,position=$5,version=version+1,updated_at=now()
         WHERE tenant_id=$1 AND board_id=$2 AND task_id=$3 AND version=$6 RETURNING version`,
        [context.tenantId,boardId,taskId,input.columnId,String(input.position),input.version]
      );
      if(!moved.rows[0])throw new ConflictException("Карточка уже была изменена другим пользователем");
      return moved.rows[0];
    });
  }

  async taskDetail(context:TenantContext,taskId:string){
    this.id(taskId);
    return this.database.withTenantTransaction(context,async client=>{
      const task=await client.query(
        `SELECT id,title,state,priority,due_at,start_at,estimate_minutes,description,
                responsible_membership_id,version
         FROM task WHERE tenant_id=$1 AND id=$2`,
        [context.tenantId,taskId]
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
      return {...task.rows[0],checklists:checklists.rows,comments:comments.rows};
    });
  }

  async addChecklist(context:TenantContext,taskId:string,input:{title?:string}){
    this.id(taskId);const title=(input?.title??"Чек-лист").trim();
    if(title.length<1||title.length>160)throw new BadRequestException("Некорректный чек-лист");
    return this.database.withTenantTransaction(context,async client=>{
      const task=await client.query("SELECT 1 FROM task WHERE tenant_id=$1 AND id=$2",[context.tenantId,taskId]);
      if(!task.rowCount)throw new NotFoundException("Задача не найдена");
      const row=await client.query<{id:string}>(
        "INSERT INTO task_checklist(tenant_id,task_id,title) VALUES($1,$2,$3) RETURNING id",
        [context.tenantId,taskId,title]
      );return row.rows[0]!;
    });
  }

  async addChecklistItem(context:TenantContext,taskId:string,checklistId:string,input:{title?:string}){
    this.id(taskId);this.id(checklistId);const title=(input?.title??"").trim();
    if(title.length<1||title.length>500)throw new BadRequestException("Некорректный пункт");
    return this.database.withTenantTransaction(context,async client=>{
      const list=await client.query(
        "SELECT 1 FROM task_checklist WHERE tenant_id=$1 AND task_id=$2 AND id=$3 AND status='ACTIVE'",
        [context.tenantId,taskId,checklistId]
      );if(!list.rowCount)throw new NotFoundException("Чек-лист не найден");
      const pos=await client.query<{position:number}>(
        "SELECT COALESCE(max(position),0)+100 AS position FROM task_checklist_item WHERE tenant_id=$1 AND checklist_id=$2",
        [context.tenantId,checklistId]
      );
      const row=await client.query<{id:string}>(
        "INSERT INTO task_checklist_item(tenant_id,checklist_id,title,position) VALUES($1,$2,$3,$4) RETURNING id",
        [context.tenantId,checklistId,title,pos.rows[0]?.position??100]
      );return row.rows[0]!;
    });
  }

  async toggleChecklistItem(context:TenantContext,itemId:string,input:{isDone?:boolean;version?:number}){
    this.id(itemId);
    if(typeof input.isDone!=="boolean"||!Number.isSafeInteger(input.version)||input.version!<1)
      throw new BadRequestException("Некорректное изменение");
    return this.database.withTenantTransaction(context,async client=>{
      const row=await client.query<{version:number}>(
        `UPDATE task_checklist_item SET is_done=$3,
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
    this.id(taskId);const body=(input?.body??"").trim();
    if(body.length<1||body.length>10000)throw new BadRequestException("Комментарий от 1 до 10000 символов");
    return this.database.withTenantTransaction(context,async client=>{
      const task=await client.query("SELECT 1 FROM task WHERE tenant_id=$1 AND id=$2",[context.tenantId,taskId]);
      if(!task.rowCount)throw new NotFoundException("Задача не найдена");
      const row=await client.query<{id:string}>(
        "INSERT INTO task_comment(tenant_id,task_id,author_membership_id,body) VALUES($1,$2,$3,$4) RETURNING id",
        [context.tenantId,taskId,context.membershipId,body]
      );return row.rows[0]!;
    });
  }

  async listWhiteboards(context:TenantContext){
    return this.database.withTenantTransaction(context,async client=>
      (await client.query(
        `SELECT b.id,b.name,b.project_id,b.version,b.updated_at,p.name AS project_name,
          (SELECT count(*)::integer FROM project_whiteboard_element e
           WHERE e.tenant_id=b.tenant_id AND e.board_id=b.id AND e.status='ACTIVE') AS elements
         FROM project_whiteboard b LEFT JOIN work_project p
           ON p.tenant_id=b.tenant_id AND p.id=b.project_id
         WHERE b.tenant_id=$1 AND b.status='ACTIVE'
         ORDER BY b.updated_at DESC LIMIT 100`,
        [context.tenantId]
      )).rows);
  }

  async createWhiteboard(context:TenantContext,input:{name?:string;projectId?:string}){
    const name=(input?.name??"Новая доска").trim();
    if(name.length<1||name.length>160)throw new BadRequestException("Некорректное название доски");
    if(input.projectId!==undefined&&!uuid(input.projectId))throw new BadRequestException("Некорректный проект");
    return this.database.withTenantTransaction(context,async client=>{
      if(input.projectId){
        const p=await client.query("SELECT 1 FROM work_project WHERE tenant_id=$1 AND id=$2",[context.tenantId,input.projectId]);
        if(!p.rowCount)throw new NotFoundException("Проект не найден");
      }
      const row=await client.query<{id:string}>(
        "INSERT INTO project_whiteboard(tenant_id,project_id,name,created_by_membership_id) VALUES($1,$2,$3,$4) RETURNING id",
        [context.tenantId,input.projectId??null,name,context.membershipId]
      );return row.rows[0]!;
    });
  }

  async whiteboard(context:TenantContext,boardId:string){
    this.id(boardId);
    return this.database.withTenantTransaction(context,async client=>{
      const board=await client.query(
        "SELECT id,name,project_id,viewport,version,updated_at FROM project_whiteboard WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'",
        [context.tenantId,boardId]
      );if(!board.rows[0])throw new NotFoundException("Доска не найдена");
      const elements=await client.query(
        `SELECT id,kind,x,y,width,height,rotation,z_index,payload,version,updated_at
         FROM project_whiteboard_element
         WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE'
         ORDER BY z_index,id LIMIT 5000`,
        [context.tenantId,boardId]
      );return {...board.rows[0],elements:elements.rows};
    });
  }

  async createWhiteboardElement(context:TenantContext,boardId:string,input:any){
    this.id(boardId);
    const normalized=this.elementInput(input,false);
    return this.database.withTenantTransaction(context,async client=>{
      const count=await client.query<{count:string}>(
        "SELECT count(*)::text AS count FROM project_whiteboard_element WHERE tenant_id=$1 AND board_id=$2 AND status='ACTIVE'",
        [context.tenantId,boardId]
      );
      if(Number(count.rows[0]?.count??"0")>=5000)throw new ConflictException("Лимит 5000 элементов на доске");
      const board=await client.query("SELECT 1 FROM project_whiteboard WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'",[context.tenantId,boardId]);
      if(!board.rowCount)throw new NotFoundException("Доска не найдена");
      const row=await client.query<{id:string}>(
        `INSERT INTO project_whiteboard_element(
          tenant_id,board_id,kind,x,y,width,height,rotation,z_index,payload,
          created_by_membership_id,updated_by_membership_id
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [context.tenantId,boardId,normalized.kind,normalized.x,normalized.y,
          normalized.width,normalized.height,normalized.rotation,normalized.zIndex,
          JSON.stringify(normalized.payload),context.membershipId]
      );return row.rows[0]!;
    });
  }

  async updateWhiteboardElement(context:TenantContext,boardId:string,elementId:string,input:any){
    this.id(boardId);this.id(elementId);
    const normalized=this.elementInput(input,true);
    if(!Number.isSafeInteger(input.version)||input.version<1)throw new BadRequestException("Некорректная версия");
    return this.database.withTenantTransaction(context,async client=>{
      const row=await client.query<{version:number}>(
        `UPDATE project_whiteboard_element SET
          x=$4,y=$5,width=$6,height=$7,rotation=$8,z_index=$9,payload=$10,
          version=version+1,updated_by_membership_id=$11,updated_at=now()
         WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND version=$12 AND status='ACTIVE'
         RETURNING version`,
        [context.tenantId,boardId,elementId,normalized.x,normalized.y,normalized.width,
          normalized.height,normalized.rotation,normalized.zIndex,JSON.stringify(normalized.payload),
          context.membershipId,input.version]
      );
      if(!row.rows[0])throw new ConflictException("Элемент изменён другим участником. Обновите доску.");
      return row.rows[0];
    });
  }

  async archiveWhiteboardElement(context:TenantContext,boardId:string,elementId:string,input:{version?:number}){
    this.id(boardId);this.id(elementId);
    if(!Number.isSafeInteger(input.version)||input.version!<1)throw new BadRequestException("Некорректная версия");
    return this.database.withTenantTransaction(context,async client=>{
      const row=await client.query(
        `UPDATE project_whiteboard_element SET status='ARCHIVED',version=version+1,
          updated_by_membership_id=$4,updated_at=now()
         WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND version=$5 AND status='ACTIVE' RETURNING id`,
        [context.tenantId,boardId,elementId,context.membershipId,input.version]
      );
      if(!row.rowCount)throw new ConflictException("Элемент уже изменён");
      return {archived:true};
    });
  }

  private elementInput(input:any,update:boolean){
    const kinds=["STICKY","TEXT","RECT","ELLIPSE","ARROW","FRAME"];
    if(!input||(!update&&!kinds.includes(input.kind))||
      !Number.isFinite(Number(input.x))||!Number.isFinite(Number(input.y))||
      !Number.isFinite(Number(input.width))||!Number.isFinite(Number(input.height)))
      throw new BadRequestException("Некорректный элемент доски");
    const width=Number(input.width),height=Number(input.height);
    if(width<8||width>100000||height<8||height>100000)throw new BadRequestException("Некорректный размер элемента");
    const payload=input.payload??{};
    if(typeof payload!=="object"||Array.isArray(payload)||payload===null)
      throw new BadRequestException("Некорректные данные элемента");
    const encoded=JSON.stringify(payload);
    if(encoded.length>20000)throw new BadRequestException("Элемент слишком большой");
    if("text" in payload && (typeof payload.text!=="string"||payload.text.length>10000))
      throw new BadRequestException("Текст элемента слишком большой");
    return {
      kind:input.kind,x:Number(input.x),y:Number(input.y),width,height,
      rotation:Number.isFinite(Number(input.rotation))?Number(input.rotation):0,
      zIndex:Number.isSafeInteger(Number(input.zIndex))?Number(input.zIndex):0,
      payload
    };
  }

  private id(value:unknown):asserts value is string{
    if(!uuid(value))throw new BadRequestException("Некорректный идентификатор");
  }

  private async audit(client:import("pg").PoolClient,context:TenantContext,action:string,type:string,id:string){
    await client.query(
      `INSERT INTO audit_event(tenant_id,actor_user_id,actor_membership_id,action,resource_type,resource_id)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [context.tenantId,context.userId,context.membershipId,action,type,id]
    );
  }
}
