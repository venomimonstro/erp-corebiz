"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AppSidebar } from "../../../components/app-sidebar";
import { apiRequest } from "../../../lib/api";

type Project={id:string;name:string;status:string};
type BoardList={id:string;name:string;project_id:string|null;project_name:string|null;columns:number;cards:number};
type Column={id:string;name:string;position:number;color:string|null;wip_limit:number|null};
type Label={id:string;name:string;color:string};
type Card={
  id:string;column_id:string;position:string;card_version:number;title:string;
  state:string;priority:"LOW"|"NORMAL"|"HIGH"|"URGENT";due_at:string|null;
  start_at:string|null;estimate_minutes:number|null;responsible_email:string;
  description:string|null;labels:Label[];checklist_total:number;checklist_done:number;comments:number;
};
type Board={id:string;name:string;project_id:string|null;project_name:string|null;columns:Column[];cards:Card[]};
type ChecklistItem={id:string;title:string;position:number;isDone:boolean;version:number};
type Checklist={id:string;title:string;position:number;items:ChecklistItem[]};
type Comment={id:string;body:string;created_at:string;author:string};
type TaskDetail={
  id:string;title:string;state:string;priority:string;due_at:string|null;
  description:string|null;estimate_minutes:number|null;version:number;
  checklists:Checklist[];comments:Comment[];
};

const priorityTitle:Record<Card["priority"],string>={
  LOW:"Низкий",NORMAL:"Обычный",HIGH:"Высокий",URGENT:"Срочно"
};

function due(value:string|null){
  if(!value)return "Без срока";
  return new Date(value).toLocaleString("ru-RU",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"});
}

export default function BoardsPage(){
  const [projects,setProjects]=useState<Project[]>([]);
  const [boards,setBoards]=useState<BoardList[]>([]);
  const [selectedId,setSelectedId]=useState<string>("");
  const [board,setBoard]=useState<Board|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [newBoardName,setNewBoardName]=useState("Рабочая доска");
  const [projectId,setProjectId]=useState("");
  const [newTask,setNewTask]=useState("");
  const [detail,setDetail]=useState<TaskDetail|null>(null);
  const [comment,setComment]=useState("");

  const loadBoards=useCallback(async()=>{
    const [b,p]=await Promise.all([
      apiRequest<BoardList[]>("/collaboration/task-boards"),
      apiRequest<Project[]>("/projects")
    ]);
    setBoards(b);
    setProjects(p.filter(x=>!["COMPLETED","CANCELLED"].includes(x.status)));
    if(!selectedId&&b[0])setSelectedId(b[0].id);
  },[selectedId]);

  const loadBoard=useCallback(async(id:string)=>{
    if(!id){setBoard(null);return;}
    setBoard(await apiRequest<Board>("/collaboration/task-boards/"+id));
  },[]);

  useEffect(()=>{
    let cancelled=false;
    setLoading(true);
    loadBoards().catch(c=>!cancelled&&setError(c instanceof Error?c.message:"Не удалось загрузить доски"))
      .finally(()=>!cancelled&&setLoading(false));
    return()=>{cancelled=true;};
  },[loadBoards]);

  useEffect(()=>{
    if(!selectedId)return;
    void loadBoard(selectedId).catch(c=>setError(c instanceof Error?c.message:"Не удалось загрузить доску"));
  },[selectedId,loadBoard]);

  const counts=useMemo(()=>{
    if(!board)return {total:0,done:0,overdue:0};
    return {
      total:board.cards.length,
      done:board.cards.filter(x=>x.state==="DONE").length,
      overdue:board.cards.filter(x=>x.due_at&&new Date(x.due_at).getTime()<Date.now()&&x.state!=="DONE").length
    };
  },[board]);

  async function createBoard(e:FormEvent){
    e.preventDefault();
    setError("");
    try{
      const created=await apiRequest<{id:string}>("/collaboration/task-boards",{
        method:"POST",body:JSON.stringify({name:newBoardName.trim(),projectId:projectId||undefined})
      });
      await loadBoards();setSelectedId(created.id);setNewBoardName("Рабочая доска");
    }catch(c){setError(c instanceof Error?c.message:"Не удалось создать доску");}
  }

  async function addTask(columnId?:string){
    if(!board||!newTask.trim())return;
    try{
      await apiRequest("/collaboration/task-boards/"+board.id+"/tasks",{
        method:"POST",body:JSON.stringify({title:newTask.trim(),columnId,priority:"NORMAL"})
      });
      setNewTask("");await loadBoard(board.id);await loadBoards();
    }catch(c){setError(c instanceof Error?c.message:"Не удалось создать задачу");}
  }

  async function addColumn(){
    if(!board)return;
    const name=window.prompt("Название колонки");
    if(!name?.trim())return;
    const raw=window.prompt("WIP-лимит, пусто = без лимита","");
    const wipLimit=raw?.trim()?Number(raw):null;
    try{
      await apiRequest("/collaboration/task-boards/"+board.id+"/columns",{
        method:"POST",body:JSON.stringify({name:name.trim(),wipLimit})
      });
      await loadBoard(board.id);
    }catch(c){setError(c instanceof Error?c.message:"Не удалось добавить колонку");}
  }

  async function move(card:Card,columnId:string,position:number){
    if(!board||card.column_id===columnId&&Number(card.position)===position)return;
    const before=board;
    setBoard({
      ...board,
      cards:board.cards.map(x=>x.id===card.id?{...x,column_id:columnId,position:String(position)}:x)
    });
    try{
      const result=await apiRequest<{version:number}>(
        "/collaboration/task-boards/"+board.id+"/tasks/"+card.id+"/move",
        {method:"PATCH",body:JSON.stringify({columnId,position,version:card.card_version})}
      );
      setBoard(current=>current?{
        ...current,cards:current.cards.map(x=>x.id===card.id?{...x,card_version:result.version}:x)
      }:current);
    }catch(c){
      setBoard(before);
      setError(c instanceof Error?c.message:"Не удалось переместить карточку");
      await loadBoard(board.id);
    }
  }

  async function openTask(id:string){
    try{setDetail(await apiRequest<TaskDetail>("/collaboration/tasks/"+id));}
    catch(c){setError(c instanceof Error?c.message:"Не удалось открыть задачу");}
  }

  async function addChecklist(){
    if(!detail)return;
    const title=window.prompt("Название чек-листа","Чек-лист");
    if(!title?.trim())return;
    await apiRequest("/collaboration/tasks/"+detail.id+"/checklists",{
      method:"POST",body:JSON.stringify({title:title.trim()})
    });
    await openTask(detail.id);if(board)await loadBoard(board.id);
  }

  async function addChecklistItem(checklistId:string){
    if(!detail)return;
    const title=window.prompt("Новый пункт");
    if(!title?.trim())return;
    await apiRequest("/collaboration/tasks/"+detail.id+"/checklists/"+checklistId+"/items",{
      method:"POST",body:JSON.stringify({title:title.trim()})
    });
    await openTask(detail.id);if(board)await loadBoard(board.id);
  }

  async function toggleItem(item:ChecklistItem){
    if(!detail)return;
    await apiRequest("/collaboration/checklist-items/"+item.id,{
      method:"PATCH",body:JSON.stringify({isDone:!item.isDone,version:item.version})
    });
    await openTask(detail.id);if(board)await loadBoard(board.id);
  }

  async function addComment(e:FormEvent){
    e.preventDefault();
    if(!detail||!comment.trim())return;
    await apiRequest("/collaboration/tasks/"+detail.id+"/comments",{
      method:"POST",body:JSON.stringify({body:comment.trim()})
    });
    setComment("");await openTask(detail.id);if(board)await loadBoard(board.id);
  }

  return <main className="app-shell">
    <AppSidebar active="boards"/>
    <section className="workspace workspace-wide">
      <header className="workspace-header">
        <div>
          <p className="muted">Проекты / Командная работа</p>
          <h1>Доски задач</h1>
          <p className="workspace-summary">Kanban, WIP-лимиты, чек-листы, обсуждения и проектная работа.</p>
        </div>
        <div className="header-actions">
          <a className="button-link secondary-button" href="/app/whiteboards">Доски идей</a>
          {board?<button onClick={addColumn} type="button">+ Колонка</button>:null}
        </div>
      </header>

      {error?<div className="inline-error"><strong>Ошибка</strong><span>{error}</span></div>:null}

      <div className="project-collab-layout">
        <aside className="collab-nav">
          <form className="collab-create" onSubmit={createBoard}>
            <strong>Новая доска</strong>
            <input value={newBoardName} maxLength={160} onChange={e=>setNewBoardName(e.target.value)} placeholder="Название"/>
            <select value={projectId} onChange={e=>setProjectId(e.target.value)}>
              <option value="">Без привязки к проекту</option>
              {projects.map(p=><option value={p.id} key={p.id}>{p.name}</option>)}
            </select>
            <button type="submit">Создать</button>
          </form>
          <div className="collab-board-list">
            {boards.map(b=><button className={selectedId===b.id?"collab-board-link active":"collab-board-link"}
              key={b.id} onClick={()=>setSelectedId(b.id)} type="button">
              <strong>{b.name}</strong>
              <span>{b.project_name??"Общая"} · {b.cards} задач</span>
            </button>)}
            {!boards.length&&!loading?<div className="support-empty"><strong>Досок пока нет</strong><span>Создайте первую рабочую доску.</span></div>:null}
          </div>
        </aside>

        <section className="collab-main">
          {loading?<div className="board-loading">Загружаем рабочее пространство…</div>:null}
          {board?<>
            <div className="collab-board-head">
              <div><h2>{board.name}</h2><span>{board.project_name??"Без проекта"}</span></div>
              <div className="collab-metrics">
                <span>{counts.total} задач</span><span>{counts.done} готово</span>
                <span className={counts.overdue?"danger-text":""}>{counts.overdue} просрочено</span>
              </div>
            </div>
            <div className="quick-task-create">
              <input value={newTask} maxLength={240} onChange={e=>setNewTask(e.target.value)}
                onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void addTask();}}}
                placeholder="Быстро добавить задачу и нажать Enter"/>
              <button onClick={()=>void addTask()} type="button">Добавить</button>
            </div>
            <div className="advanced-task-board">
              {board.columns.map(column=>{
                const cards=board.cards.filter(c=>c.column_id===column.id);
                return <section className="advanced-task-column" key={column.id}
                  onDragOver={e=>e.preventDefault()}
                  onDrop={e=>{
                    e.preventDefault();
                    const id=e.dataTransfer.getData("text/task-id");
                    const card=board.cards.find(x=>x.id===id);
                    if(card)void move(card,column.id,(cards.length+1)*1000);
                  }}>
                  <header style={{borderTopColor:column.color??"#9ca3af"}}>
                    <div><strong>{column.name}</strong><span>{cards.length}{column.wip_limit?" / "+column.wip_limit:""}</span></div>
                    <button onClick={()=>{const title=window.prompt("Название задачи");if(title){setNewTask(title);setTimeout(()=>void addTask(column.id),0);}}} type="button">+</button>
                  </header>
                  <div className="advanced-task-list">
                    {cards.map(card=><article className="advanced-task-card" key={card.id} draggable
                      onDragStart={e=>e.dataTransfer.setData("text/task-id",card.id)}
                      onClick={()=>void openTask(card.id)}>
                      <div className="card-label-row">
                        {card.labels.slice(0,4).map(l=><span key={l.id} title={l.name} style={{background:l.color}}/>)}
                      </div>
                      <strong>{card.title}</strong>
                      {card.description?<p>{card.description}</p>:null}
                      <div className="card-meta">
                        <span className={"priority "+card.priority.toLowerCase()}>{priorityTitle[card.priority]}</span>
                        <span className={card.due_at&&new Date(card.due_at).getTime()<Date.now()&&card.state!=="DONE"?"danger-text":""}>{due(card.due_at)}</span>
                      </div>
                      <footer>
                        <span>{card.responsible_email.split("@")[0]}</span>
                        <span>☑ {card.checklist_done}/{card.checklist_total}</span>
                        <span>💬 {card.comments}</span>
                      </footer>
                    </article>)}
                    {!cards.length?<div className="kanban-empty">Перетащите карточку сюда</div>:null}
                  </div>
                </section>;
              })}
            </div>
          </>:!loading?<div className="empty-state">Создайте доску слева — она может быть общей или привязанной к конкретному проекту.</div>:null}
        </section>
      </div>
    </section>

    {detail?<div className="task-drawer-backdrop" onClick={()=>setDetail(null)}>
      <aside className="task-drawer" onClick={e=>e.stopPropagation()}>
        <header><div><span className="status-pill">{detail.priority}</span><h2>{detail.title}</h2></div>
          <button className="secondary-button" onClick={()=>setDetail(null)} type="button">×</button></header>
        {detail.description?<p className="task-detail-description">{detail.description}</p>:null}
        <div className="task-detail-meta">
          <div><span>Срок</span><strong>{due(detail.due_at)}</strong></div>
          <div><span>Оценка</span><strong>{detail.estimate_minutes?Math.round(detail.estimate_minutes/60*10)/10+" ч":"—"}</strong></div>
        </div>
        <section className="task-detail-section">
          <div className="section-heading"><h3>Чек-листы</h3><button onClick={addChecklist} type="button">+ Чек-лист</button></div>
          {detail.checklists.map(list=><div className="checklist" key={list.id}>
            <strong>{list.title}</strong>
            {list.items.map(item=><label key={item.id}><input type="checkbox" checked={item.isDone}
              onChange={()=>void toggleItem(item)}/><span>{item.title}</span></label>)}
            <button className="secondary-button" onClick={()=>void addChecklistItem(list.id)} type="button">+ пункт</button>
          </div>)}
        </section>
        <section className="task-detail-section">
          <h3>Обсуждение</h3>
          <div className="comment-stream">
            {detail.comments.map(c=><article key={c.id}><strong>{c.author.split("@")[0]}</strong><p>{c.body}</p>
              <span>{new Date(c.created_at).toLocaleString("ru-RU")}</span></article>)}
          </div>
          <form className="comment-form" onSubmit={addComment}>
            <textarea value={comment} maxLength={10000} onChange={e=>setComment(e.target.value)} placeholder="Комментарий…"/>
            <button type="submit">Отправить</button>
          </form>
        </section>
      </aside>
    </div>:null}
  </main>;
}
