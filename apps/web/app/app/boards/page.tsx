"use client";

import {
  Suspense,
  FormEvent,useCallback,useEffect,useMemo,useState
} from "react";
import { useSearchParams } from "next/navigation";
import { AppSidebar } from "../../../components/app-sidebar";
import { apiRequest } from "../../../lib/api";

type Project={id:string;name:string;status:string};
type BoardList={
  id:string;name:string;project_id:string|null;project_name:string|null;
  columns:number;cards:number
};
type Column={
  id:string;name:string;position:number;color:string|null;
  wip_limit:number|null;task_state:string|null
};
type Label={id:string;name:string;color:string};
type Member={membership_id:string;email:string;is_owner:boolean};
type Card={
  id:string;column_id:string;position:string;card_version:number;title:string;
  state:string;priority:"LOW"|"NORMAL"|"HIGH"|"URGENT";due_at:string|null;
  start_at:string|null;estimate_minutes:number|null;responsible_email:string;
  description:string|null;labels:Label[];checklist_total:number;
  checklist_done:number;comments:number;
};
type Board={
  id:string;name:string;project_id:string|null;project_name:string|null;
  columns:Column[];cards:Card[]
};
type ChecklistItem={
  id:string;title:string;position:number;isDone:boolean;version:number
};
type Checklist={id:string;title:string;position:number;items:ChecklistItem[]};
type Comment={id:string;body:string;created_at:string;author:string};
type Dependency={
  id:string;title:string;state:string;priority:string;due_at:string|null
};
type TaskDetail={
  id:string;title:string;state:string;priority:"LOW"|"NORMAL"|"HIGH"|"URGENT";
  due_at:string|null;start_at:string|null;description:string|null;
  estimate_minutes:number|null;responsible_membership_id:string;version:number;
  checklists:Checklist[];comments:Comment[];labels:Label[];
  dependencies:Dependency[];
};
type TaskDraft={
  title:string;description:string;priority:"LOW"|"NORMAL"|"HIGH"|"URGENT";
  startLocal:string;dueLocal:string;estimateHours:string;responsibleMembershipId:string;
};

const priorityTitle:Record<Card["priority"],string>={
  LOW:"Низкий",NORMAL:"Обычный",HIGH:"Высокий",URGENT:"Срочно"
};

function due(value:string|null){
  if(!value)return "Без срока";
  return new Date(value).toLocaleString("ru-RU",{
    day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"
  });
}

function dateTimeLocal(value:string|null){
  if(!value)return "";
  const d=new Date(value);
  const local=new Date(d.getTime()-d.getTimezoneOffset()*60000);
  return local.toISOString().slice(0,16);
}

function draftFromTask(task:TaskDetail):TaskDraft{
  return {
    title:task.title,
    description:task.description??"",
    priority:task.priority,
    startLocal:dateTimeLocal(task.start_at),
    dueLocal:dateTimeLocal(task.due_at),
    estimateHours:task.estimate_minutes
      ?String(Math.round(task.estimate_minutes/6)/10)
      :"",
    responsibleMembershipId:task.responsible_membership_id
  };
}

export default function BoardsPage(){
  return <Suspense fallback={null}><BoardsWorkspace /></Suspense>;
}

function BoardsWorkspace(){
  const searchParams=useSearchParams();
  const requestedProject=searchParams.get("project")??"";
  const requestedTask=searchParams.get("task")??"";

  const [projects,setProjects]=useState<Project[]>([]);
  const [boards,setBoards]=useState<BoardList[]>([]);
  const [members,setMembers]=useState<Member[]>([]);
  const [labels,setLabels]=useState<Label[]>([]);
  const [canEdit,setCanEdit]=useState(false);

  const [selectedId,setSelectedId]=useState("");
  const [board,setBoard]=useState<Board|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [newBoardName,setNewBoardName]=useState("Рабочая доска");
  const [projectId,setProjectId]=useState(requestedProject);
  const [newTask,setNewTask]=useState("");
  const [view,setView]=useState<"BOARD"|"LIST"|"TIMELINE">("BOARD");
  const [query,setQuery]=useState("");
  const [assigneeFilter,setAssigneeFilter]=useState("");

  const [detail,setDetail]=useState<TaskDetail|null>(null);
  const [draft,setDraft]=useState<TaskDraft|null>(null);
  const [taskSaving,setTaskSaving]=useState(false);
  const [comment,setComment]=useState("");
  const [dependencyId,setDependencyId]=useState("");
  const [deepLinkOpened,setDeepLinkOpened]=useState(false);

  const loadBoards=useCallback(async()=>{
    const [b,p,labelResult,memberResult,location]=await Promise.all([
      apiRequest<BoardList[]>("/collaboration/task-boards"),
      apiRequest<Project[]>("/projects"),
      apiRequest<Label[]>("/collaboration/labels").catch(()=>[]),
      apiRequest<Member[]>("/collaboration/task-members")
        .then(value=>({ok:true,value}))
        .catch(()=>({ok:false,value:[] as Member[]})),
      requestedTask
        ?apiRequest<{boardId:string;projectId:string|null}>(
          "/collaboration/tasks/"+encodeURIComponent(requestedTask)+
          "/board-location"
        ).catch(()=>null)
        :Promise.resolve(null)
    ]);
    setBoards(b);
    const activeProjects=p.filter(x=>!["COMPLETED","CANCELLED"].includes(x.status));
    setProjects(activeProjects);
    setLabels(labelResult);
    setMembers(memberResult.value);
    setCanEdit(memberResult.ok);

    if(location){
      if(location.projectId)setProjectId(location.projectId);
      if(selectedId!==location.boardId)setSelectedId(location.boardId);
    }else if(requestedProject){
      setProjectId(requestedProject);
      const linked=b.find(x=>x.project_id===requestedProject);
      if(linked&&!selectedId)setSelectedId(linked.id);
      else if(!linked&&!selectedId)setSelectedId("");
    }else if(!selectedId&&b[0]){
      setSelectedId(b[0].id);
    }
  },[requestedProject,requestedTask,selectedId]);

  const loadBoard=useCallback(async(id:string)=>{
    if(!id){setBoard(null);return;}
    setBoard(await apiRequest<Board>("/collaboration/task-boards/"+id));
  },[]);

  useEffect(()=>{
    let cancelled=false;
    setLoading(true);
    loadBoards()
      .catch(c=>!cancelled&&setError(
        c instanceof Error?c.message:"Не удалось загрузить доски"
      ))
      .finally(()=>!cancelled&&setLoading(false));
    return()=>{cancelled=true;};
  },[loadBoards]);

  useEffect(()=>{
    if(!selectedId){setBoard(null);return;}
    void loadBoard(selectedId).catch(c=>setError(
      c instanceof Error?c.message:"Не удалось загрузить доску"
    ));
  },[selectedId,loadBoard]);

  useEffect(()=>{
    if(!requestedTask||deepLinkOpened||!board)return;
    if(!board.cards.some(card=>card.id===requestedTask))return;
    setDeepLinkOpened(true);
    void openTask(requestedTask);
  },[requestedTask,deepLinkOpened,board]);

  const counts=useMemo(()=>{
    if(!board)return {total:0,done:0,overdue:0};
    return {
      total:board.cards.length,
      done:board.cards.filter(x=>x.state==="DONE").length,
      overdue:board.cards.filter(x=>
        x.due_at&&new Date(x.due_at).getTime()<Date.now()&&x.state!=="DONE"
      ).length
    };
  },[board]);

  const filteredCards=useMemo(()=>{
    if(!board)return [] as Card[];
    const needle=query.trim().toLowerCase();
    return board.cards.filter(card=>{
      if(needle&&!card.title.toLowerCase().includes(needle)&&
        !(card.description??"").toLowerCase().includes(needle))return false;
      if(assigneeFilter&&card.responsible_email!==assigneeFilter)return false;
      return true;
    });
  },[board,query,assigneeFilter]);

  const timeline=useMemo(()=>{
    const dated=filteredCards.filter(card=>card.start_at||card.due_at);
    const now=Date.now();
    const starts=dated.map(card=>new Date(card.start_at??card.due_at!).getTime());
    const ends=dated.map(card=>new Date(card.due_at??card.start_at!).getTime());
    const min=Math.min(now,...starts)-86400000;
    const max=Math.max(now+7*86400000,...ends)+86400000;
    const span=Math.max(86400000,max-min);
    return {
      min,max,span,
      labelStart:new Date(min).toLocaleDateString("ru-RU",{day:"2-digit",month:"short"}),
      labelEnd:new Date(max).toLocaleDateString("ru-RU",{day:"2-digit",month:"short"})
    };
  },[filteredCards]);

  async function createBoard(e:FormEvent){
    e.preventDefault();
    if(!canEdit)return;
    setError("");
    try{
      const created=await apiRequest<{id:string}>("/collaboration/task-boards",{
        method:"POST",
        body:JSON.stringify({
          name:newBoardName.trim(),projectId:projectId||undefined
        })
      });
      await loadBoards();
      setSelectedId(created.id);
      setNewBoardName("Рабочая доска");
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось создать доску");
    }
  }

  async function createTask(title:string,columnId?:string){
    if(!board||!title.trim()||!canEdit)return;
    try{
      await apiRequest("/collaboration/task-boards/"+board.id+"/tasks",{
        method:"POST",
        body:JSON.stringify({
          title:title.trim(),columnId,priority:"NORMAL"
        })
      });
      await loadBoard(board.id);
      await loadBoards();
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось создать задачу");
    }
  }

  async function quickAdd(){
    const title=newTask.trim();
    if(!title)return;
    setNewTask("");
    await createTask(title);
  }

  async function addColumn(){
    if(!board||!canEdit)return;
    const name=window.prompt("Название колонки");
    if(!name?.trim())return;
    const raw=window.prompt("WIP-лимит, пусто = без лимита","");
    const wipLimit=raw?.trim()?Number(raw):null;
    try{
      await apiRequest("/collaboration/task-boards/"+board.id+"/columns",{
        method:"POST",
        body:JSON.stringify({name:name.trim(),wipLimit})
      });
      await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось добавить колонку");
    }
  }

  async function move(card:Card,columnId:string,position:number){
    if(!board||!canEdit||
      (card.column_id===columnId&&Number(card.position)===position))return;
    const before=board;
    setBoard({
      ...board,
      cards:board.cards.map(x=>
        x.id===card.id?{...x,column_id:columnId,position:String(position)}:x
      )
    });
    try{
      const result=await apiRequest<{version:number}>(
        "/collaboration/task-boards/"+board.id+"/tasks/"+card.id+"/move",
        {
          method:"PATCH",
          body:JSON.stringify({
            columnId,position,version:card.card_version
          })
        }
      );
      setBoard(current=>current?{
        ...current,
        cards:current.cards.map(x=>
          x.id===card.id?{...x,card_version:result.version}:x
        )
      }:current);
    }catch(c){
      setBoard(before);
      setError(c instanceof Error?c.message:"Не удалось переместить карточку");
      await loadBoard(board.id);
    }
  }

  async function openTask(id:string){
    try{
      const task=await apiRequest<TaskDetail>("/collaboration/tasks/"+id);
      setDetail(task);
      setDraft(draftFromTask(task));
      setDependencyId("");
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось открыть задачу");
    }
  }

  async function saveTask(){
    if(!detail||!draft||!canEdit)return;
    const hours=draft.estimateHours.trim()
      ?Number(draft.estimateHours.replace(",","."))
      :null;
    if(hours!==null&&(!Number.isFinite(hours)||hours<=0||hours>1666)){
      setError("Некорректная оценка времени");
      return;
    }
    setTaskSaving(true);
    setError("");
    try{
      await apiRequest("/collaboration/tasks/"+detail.id,{
        method:"PATCH",
        body:JSON.stringify({
          version:detail.version,
          title:draft.title.trim(),
          description:draft.description,
          priority:draft.priority,
          startAt:draft.startLocal
            ?new Date(draft.startLocal).toISOString()
            :null,
          dueAt:draft.dueLocal
            ?new Date(draft.dueLocal).toISOString()
            :null,
          estimateMinutes:hours===null?null:Math.round(hours*60),
          responsibleMembershipId:draft.responsibleMembershipId
        })
      });
      await openTask(detail.id);
      if(board)await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось сохранить задачу");
      await openTask(detail.id).catch(()=>{});
    }finally{
      setTaskSaving(false);
    }
  }

  async function addChecklist(){
    if(!detail||!canEdit)return;
    const title=window.prompt("Название чек-листа","Чек-лист");
    if(!title?.trim())return;
    try{
      await apiRequest(
        "/collaboration/tasks/"+detail.id+"/checklists",
        {method:"POST",body:JSON.stringify({title:title.trim()})}
      );
      await openTask(detail.id);
      if(board)await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось создать чек-лист");
    }
  }

  async function addChecklistItem(checklistId:string){
    if(!detail||!canEdit)return;
    const title=window.prompt("Новый пункт");
    if(!title?.trim())return;
    try{
      await apiRequest(
        "/collaboration/tasks/"+detail.id+"/checklists/"+checklistId+"/items",
        {method:"POST",body:JSON.stringify({title:title.trim()})}
      );
      await openTask(detail.id);
      if(board)await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось добавить пункт");
    }
  }

  async function toggleItem(item:ChecklistItem){
    if(!detail||!canEdit)return;
    try{
      await apiRequest("/collaboration/checklist-items/"+item.id,{
        method:"PATCH",
        body:JSON.stringify({isDone:!item.isDone,version:item.version})
      });
      await openTask(detail.id);
      if(board)await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось изменить пункт");
      await openTask(detail.id);
    }
  }

  async function addComment(e:FormEvent){
    e.preventDefault();
    if(!detail||!comment.trim()||!canEdit)return;
    try{
      await apiRequest("/collaboration/tasks/"+detail.id+"/comments",{
        method:"POST",body:JSON.stringify({body:comment.trim()})
      });
      setComment("");
      await openTask(detail.id);
      if(board)await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось отправить комментарий");
    }
  }

  async function createLabel(){
    if(!canEdit)return;
    const name=window.prompt("Название метки");
    if(!name?.trim())return;
    const color=window.prompt("HEX-цвет","#4f46e5")??"";
    try{
      await apiRequest("/collaboration/labels",{
        method:"POST",
        body:JSON.stringify({name:name.trim(),color:color.trim()})
      });
      setLabels(await apiRequest<Label[]>("/collaboration/labels"));
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось создать метку");
    }
  }

  async function toggleLabel(labelId:string){
    if(!detail||!canEdit)return;
    const active=new Set(detail.labels.map(x=>x.id));
    if(active.has(labelId))active.delete(labelId);
    else active.add(labelId);
    try{
      await apiRequest("/collaboration/tasks/"+detail.id+"/labels",{
        method:"PATCH",
        body:JSON.stringify({labelIds:Array.from(active)})
      });
      await openTask(detail.id);
      if(board)await loadBoard(board.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось изменить метки");
    }
  }

  async function addDependency(){
    if(!detail||!dependencyId||!canEdit)return;
    try{
      await apiRequest("/collaboration/tasks/"+detail.id+"/dependencies",{
        method:"POST",
        body:JSON.stringify({dependsOnTaskId:dependencyId})
      });
      setDependencyId("");
      await openTask(detail.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось добавить зависимость");
    }
  }

  async function removeDependency(id:string){
    if(!detail||!canEdit)return;
    try{
      await apiRequest(
        "/collaboration/tasks/"+detail.id+"/dependencies/"+id+"/remove",
        {method:"POST"}
      );
      await openTask(detail.id);
    }catch(c){
      setError(c instanceof Error?c.message:"Не удалось удалить зависимость");
    }
  }

  const dependencyCandidates=useMemo(()=>{
    if(!board||!detail)return [];
    const existing=new Set(detail.dependencies.map(x=>x.id));
    return board.cards.filter(x=>x.id!==detail.id&&!existing.has(x.id));
  },[board,detail]);

  return <main className="app-shell">
    <AppSidebar active="boards"/>
    <section className="workspace workspace-wide">
      <header className="workspace-header">
        <div>
          <p className="muted">Проекты / Командная работа</p>
          <h1>Доски задач</h1>
          <p className="workspace-summary">
            Kanban, WIP-лимиты, исполнители, сроки, labels, зависимости,
            чек-листы и обсуждения.
          </p>
        </div>
        <div className="header-actions">
          <a className="button-link secondary-button"
            href={"/app/whiteboards"+(board?.project_id
              ?"?project="+encodeURIComponent(board.project_id):"")}>
            Доски идей
          </a>
          {board&&canEdit
            ?<button onClick={addColumn} type="button">+ Колонка</button>
            :null}
        </div>
      </header>

      {error?<div className="inline-error">
        <strong>Ошибка</strong><span>{error}</span>
      </div>:null}

      <div className="project-collab-layout">
        <aside className="collab-nav">
          {canEdit?<form className="collab-create" onSubmit={createBoard}>
            <strong>Новая доска</strong>
            <input
              value={newBoardName}
              maxLength={160}
              onChange={e=>setNewBoardName(e.target.value)}
              placeholder="Название"
            />
            <select value={projectId} onChange={e=>setProjectId(e.target.value)}>
              <option value="">Без привязки к проекту</option>
              {projects.map(p=>
                <option value={p.id} key={p.id}>{p.name}</option>
              )}
            </select>
            <button type="submit">Создать</button>
          </form>:null}

          <div className="collab-board-list">
            {boards.map(b=>
              <button
                className={selectedId===b.id
                  ?"collab-board-link active"
                  :"collab-board-link"}
                key={b.id}
                onClick={()=>setSelectedId(b.id)}
                type="button"
              >
                <strong>{b.name}</strong>
                <span>{b.project_name??"Общая"} · {b.cards} задач</span>
              </button>
            )}
            {!boards.length&&!loading
              ?<div className="support-empty">
                <strong>Досок пока нет</strong>
                <span>
                  {canEdit
                    ?"Создайте первую рабочую доску."
                    :"Доступных досок пока нет."}
                </span>
              </div>
              :null}
          </div>
        </aside>

        <section className="collab-main">
          {loading
            ?<div className="board-loading">
              Загружаем рабочее пространство…
            </div>
            :null}

          {board?<>
            <div className="collab-board-head">
              <div>
                <h2>{board.name}</h2>
                <span>{board.project_name??"Без проекта"}</span>
              </div>
              <div className="collab-metrics">
                <span>{counts.total} задач</span>
                <span>{counts.done} готово</span>
                <span className={counts.overdue?"danger-text":""}>
                  {counts.overdue} просрочено
                </span>
              </div>
            </div>

            <div className="task-view-toolbar">
              <div className="task-view-tabs">
                {([
                  ["BOARD","Доска"],
                  ["LIST","Список"],
                  ["TIMELINE","Timeline"]
                ] as const).map(([code,title])=>
                  <button
                    type="button"
                    key={code}
                    className={view===code?"active":""}
                    onClick={()=>setView(code)}
                  >{title}</button>
                )}
              </div>
              <div className="task-view-filters">
                <input
                  value={query}
                  onChange={e=>setQuery(e.target.value)}
                  placeholder="Поиск задач"
                />
                <select
                  value={assigneeFilter}
                  onChange={e=>setAssigneeFilter(e.target.value)}
                >
                  <option value="">Все исполнители</option>
                  {Array.from(new Set(board.cards.map(x=>x.responsible_email)))
                    .sort()
                    .map(email=><option key={email} value={email}>{email}</option>)}
                </select>
              </div>
            </div>

            {canEdit?<div className="quick-task-create">
              <input
                value={newTask}
                maxLength={240}
                onChange={e=>setNewTask(e.target.value)}
                onKeyDown={e=>{
                  if(e.key==="Enter"){
                    e.preventDefault();
                    void quickAdd();
                  }
                }}
                placeholder="Быстро добавить задачу и нажать Enter"
              />
              <button onClick={()=>void quickAdd()} type="button">
                Добавить
              </button>
            </div>:null}

            {view==="BOARD"?<div className="advanced-task-board">
              {board.columns.map(column=>{
                const cards=filteredCards.filter(c=>c.column_id===column.id);
                return <section
                  className="advanced-task-column"
                  key={column.id}
                  onDragOver={e=>{if(canEdit)e.preventDefault();}}
                  onDrop={e=>{
                    if(!canEdit)return;
                    e.preventDefault();
                    const id=e.dataTransfer.getData("text/task-id");
                    const card=board.cards.find(x=>x.id===id);
                    if(card)void move(
                      card,column.id,(cards.length+1)*1000
                    );
                  }}
                >
                  <header style={{borderTopColor:column.color??"#9ca3af"}}>
                    <div>
                      <strong>{column.name}</strong>
                      <span>
                        {cards.length}
                        {column.wip_limit?" / "+column.wip_limit:""}
                      </span>
                    </div>
                    {canEdit?<button
                      onClick={()=>{
                        const title=window.prompt("Название задачи");
                        if(title?.trim())void createTask(title,column.id);
                      }}
                      type="button"
                    >+</button>:null}
                  </header>

                  <div className="advanced-task-list">
                    {cards.map(card=>
                      <article
                        className="advanced-task-card"
                        key={card.id}
                        draggable={canEdit}
                        onDragStart={e=>{
                          if(canEdit)e.dataTransfer.setData(
                            "text/task-id",card.id
                          );
                        }}
                        onClick={()=>void openTask(card.id)}
                      >
                        <div className="card-label-row">
                          {card.labels.slice(0,4).map(l=>
                            <span
                              key={l.id}
                              title={l.name}
                              style={{background:l.color}}
                            />
                          )}
                        </div>
                        <strong>{card.title}</strong>
                        {card.description?<p>{card.description}</p>:null}
                        <div className="card-meta">
                          <span className={
                            "priority "+card.priority.toLowerCase()
                          }>
                            {priorityTitle[card.priority]}
                          </span>
                          <span className={
                            card.due_at&&
                            new Date(card.due_at).getTime()<Date.now()&&
                            card.state!=="DONE"
                              ?"danger-text":""
                          }>
                            {due(card.due_at)}
                          </span>
                        </div>
                        <footer>
                          <span>{card.responsible_email.split("@")[0]}</span>
                          <span>☑ {card.checklist_done}/{card.checklist_total}</span>
                          <span>💬 {card.comments}</span>
                        </footer>
                      </article>
                    )}
                    {!cards.length
                      ?<div className="kanban-empty">
                        {query||assigneeFilter
                          ?"Нет задач по фильтру"
                          :canEdit?"Перетащите карточку сюда":"Нет задач"}
                      </div>
                      :null}
                  </div>
                </section>;
              })}
            </div>:null}

            {view==="LIST"?<div className="data-table-wrap task-list-view">
              <table className="data-table">
                <thead><tr>
                  <th>Задача</th>
                  <th>Статус</th>
                  <th>Исполнитель</th>
                  <th>Приоритет</th>
                  <th>Начало</th>
                  <th>Срок</th>
                  <th>Чек-лист</th>
                </tr></thead>
                <tbody>
                  {filteredCards.map(card=><tr
                    key={card.id}
                    onClick={()=>void openTask(card.id)}
                    className="clickable-row"
                  >
                    <td>
                      <strong>{card.title}</strong>
                      {card.labels.length?<small>
                        {card.labels.map(x=>x.name).join(" · ")}
                      </small>:null}
                    </td>
                    <td>{board.columns.find(x=>x.id===card.column_id)?.name??card.state}</td>
                    <td>{card.responsible_email}</td>
                    <td><span className={"priority "+card.priority.toLowerCase()}>
                      {priorityTitle[card.priority]}
                    </span></td>
                    <td>{card.start_at?due(card.start_at):"—"}</td>
                    <td className={
                      card.due_at&&new Date(card.due_at).getTime()<Date.now()&&
                      card.state!=="DONE"?"danger-text":""
                    }>{due(card.due_at)}</td>
                    <td>{card.checklist_done}/{card.checklist_total}</td>
                  </tr>)}
                </tbody>
              </table>
              {!filteredCards.length?<div className="table-empty">
                <strong>Задач не найдено</strong>
                <span>Измените фильтры или создайте новую задачу.</span>
              </div>:null}
            </div>:null}

            {view==="TIMELINE"?<div className="task-timeline">
              <header>
                <strong>{timeline.labelStart}</strong>
                <span>Временная шкала задач</span>
                <strong>{timeline.labelEnd}</strong>
              </header>
              <div className="timeline-grid">
                {filteredCards.map(card=>{
                  const startAt=new Date(
                    card.start_at??card.due_at??new Date(timeline.min).toISOString()
                  ).getTime();
                  const dueAt=new Date(
                    card.due_at??card.start_at??new Date(startAt+86400000).toISOString()
                  ).getTime();
                  const safeEnd=Math.max(dueAt,startAt+6*60*60*1000);
                  const left=Math.max(
                    0,Math.min(98,((startAt-timeline.min)/timeline.span)*100)
                  );
                  const width=Math.max(
                    2,
                    Math.min(
                      100-left,
                      ((safeEnd-startAt)/timeline.span)*100
                    )
                  );
                  return <article key={card.id} onClick={()=>void openTask(card.id)}>
                    <div className="timeline-task-label">
                      <strong>{card.title}</strong>
                      <span>{card.responsible_email.split("@")[0]}</span>
                    </div>
                    <div className="timeline-track">
                      <span
                        className={
                          "timeline-bar priority-"+card.priority.toLowerCase()
                        }
                        style={{left:left+"%",width:width+"%"}}
                        title={(card.start_at?due(card.start_at):"без начала")+
                          " → "+due(card.due_at)}
                      />
                    </div>
                  </article>;
                })}
                {!filteredCards.length?<div className="timeline-empty">
                  Нет задач по текущему фильтру.
                </div>:null}
              </div>
            </div>:null}
          </>:!loading
            ?<div className="empty-state">
              {canEdit
                ?"Создайте доску слева — общую или привязанную к проекту."
                :"Нет доступной доски задач."}
            </div>
            :null}
        </section>
      </div>
    </section>

    {detail&&draft?<div
      className="task-drawer-backdrop"
      onClick={()=>{setDetail(null);setDraft(null);}}
    >
      <aside className="task-drawer" onClick={e=>e.stopPropagation()}>
        <header>
          <div>
            <span className="status-pill">{detail.state}</span>
            <h2>{detail.title}</h2>
          </div>
          <button
            className="secondary-button"
            onClick={()=>{setDetail(null);setDraft(null);}}
            type="button"
          >×</button>
        </header>

        <section className="task-editor">
          <label>
            <span>Название</span>
            <input
              disabled={!canEdit}
              maxLength={240}
              value={draft.title}
              onChange={e=>setDraft({...draft,title:e.target.value})}
            />
          </label>

          <div className="task-editor-grid">
            <label>
              <span>Исполнитель</span>
              <select
                disabled={!canEdit}
                value={draft.responsibleMembershipId}
                onChange={e=>setDraft({
                  ...draft,responsibleMembershipId:e.target.value
                })}
              >
                {members.map(member=>
                  <option
                    key={member.membership_id}
                    value={member.membership_id}
                  >
                    {member.email}{member.is_owner?" · владелец":""}
                  </option>
                )}
              </select>
            </label>

            <label>
              <span>Приоритет</span>
              <select
                disabled={!canEdit}
                value={draft.priority}
                onChange={e=>setDraft({
                  ...draft,
                  priority:e.target.value as TaskDraft["priority"]
                })}
              >
                <option value="LOW">Низкий</option>
                <option value="NORMAL">Обычный</option>
                <option value="HIGH">Высокий</option>
                <option value="URGENT">Срочно</option>
              </select>
            </label>

            <label>
              <span>Начало</span>
              <input
                disabled={!canEdit}
                type="datetime-local"
                value={draft.startLocal}
                onChange={e=>setDraft({...draft,startLocal:e.target.value})}
              />
            </label>

            <label>
              <span>Срок</span>
              <input
                disabled={!canEdit}
                type="datetime-local"
                value={draft.dueLocal}
                onChange={e=>setDraft({...draft,dueLocal:e.target.value})}
              />
            </label>

            <label>
              <span>Оценка, часов</span>
              <input
                disabled={!canEdit}
                inputMode="decimal"
                value={draft.estimateHours}
                onChange={e=>setDraft({
                  ...draft,estimateHours:e.target.value
                })}
                placeholder="2.5"
              />
            </label>
          </div>

          <label>
            <span>Описание</span>
            <textarea
              disabled={!canEdit}
              maxLength={10000}
              value={draft.description}
              onChange={e=>setDraft({
                ...draft,description:e.target.value
              })}
              placeholder="Контекст, результат и критерии готовности"
            />
          </label>

          {canEdit?<button
            disabled={taskSaving||draft.title.trim().length<2}
            onClick={()=>void saveTask()}
            type="button"
          >
            {taskSaving?"Сохраняем…":"Сохранить карточку"}
          </button>:null}
        </section>

        <section className="task-detail-section">
          <div className="section-heading">
            <h3>Метки</h3>
            {canEdit?<button
              onClick={()=>void createLabel()}
              type="button"
            >+ Метка</button>:null}
          </div>
          <div className="task-label-picker">
            {labels.map(label=>{
              const active=detail.labels.some(x=>x.id===label.id);
              return <button
                key={label.id}
                type="button"
                disabled={!canEdit}
                className={active?"task-label active":"task-label"}
                onClick={()=>void toggleLabel(label.id)}
              >
                <span style={{background:label.color}}/>
                {label.name}
              </button>;
            })}
            {!labels.length?<span className="muted">
              Меток пока нет.
            </span>:null}
          </div>
        </section>

        <section className="task-detail-section">
          <div className="section-heading">
            <h3>Зависимости</h3>
          </div>
          <div className="dependency-list">
            {detail.dependencies.map(dep=>
              <article key={dep.id}>
                <div>
                  <span className="status-pill">{dep.state}</span>
                  <strong>{dep.title}</strong>
                </div>
                {canEdit?<button
                  className="secondary-button"
                  type="button"
                  onClick={()=>void removeDependency(dep.id)}
                >×</button>:null}
              </article>
            )}
          </div>
          {canEdit&&dependencyCandidates.length?<div className="dependency-add">
            <select
              value={dependencyId}
              onChange={e=>setDependencyId(e.target.value)}
            >
              <option value="">Выберите задачу</option>
              {dependencyCandidates.map(item=>
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              )}
            </select>
            <button
              disabled={!dependencyId}
              type="button"
              onClick={()=>void addDependency()}
            >Добавить зависимость</button>
          </div>:null}
        </section>

        <section className="task-detail-section">
          <div className="section-heading">
            <h3>Чек-листы</h3>
            {canEdit?<button onClick={addChecklist} type="button">
              + Чек-лист
            </button>:null}
          </div>
          {detail.checklists.map(list=>
            <div className="checklist" key={list.id}>
              <strong>{list.title}</strong>
              {list.items.map(item=>
                <label key={item.id}>
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={item.isDone}
                    onChange={()=>void toggleItem(item)}
                  />
                  <span>{item.title}</span>
                </label>
              )}
              {canEdit?<button
                className="secondary-button"
                onClick={()=>void addChecklistItem(list.id)}
                type="button"
              >+ пункт</button>:null}
            </div>
          )}
        </section>

        <section className="task-detail-section">
          <h3>Обсуждение</h3>
          <div className="comment-stream">
            {detail.comments.map(c=>
              <article key={c.id}>
                <strong>{c.author.split("@")[0]}</strong>
                <p>{c.body}</p>
                <span>{new Date(c.created_at).toLocaleString("ru-RU")}</span>
              </article>
            )}
          </div>
          {canEdit?<form className="comment-form" onSubmit={addComment}>
            <textarea
              value={comment}
              maxLength={10000}
              onChange={e=>setComment(e.target.value)}
              placeholder="Комментарий…"
            />
            <button type="submit">Отправить</button>
          </form>:null}
        </section>
      </aside>
    </div>:null}
  </main>;
}
