"use client";

import { PointerEvent as ReactPointerEvent, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AppSidebar } from "../../../components/app-sidebar";
import { apiRequest } from "../../../lib/api";

type Project={id:string;name:string;status:string};
type BoardList={id:string;name:string;project_id:string|null;project_name:string|null;elements:number;version:number};
type ElementKind="STICKY"|"TEXT"|"RECT"|"ELLIPSE"|"ARROW"|"FRAME";
type BoardElement={
  id:string;kind:ElementKind;x:number;y:number;width:number;height:number;
  rotation:number;z_index:number;payload:{text?:string;fill?:string;stroke?:string};
  version:number;updated_at:string;
};
type Board={
  id:string;name:string;project_id:string|null;viewport:any;version:number;
  syncCursor:string;elements:BoardElement[]
};
type BoardChange=BoardElement&{status:"ACTIVE"|"ARCHIVED"};

const toolTitle:Record<ElementKind,string>={
  STICKY:"Стикер",TEXT:"Текст",RECT:"Прямоугольник",ELLIPSE:"Эллипс",ARROW:"Стрелка",FRAME:"Фрейм"
};

function defaults(kind:ElementKind){
  if(kind==="STICKY")return {width:220,height:150,payload:{text:"Новая идея",fill:"#fff3a3"}};
  if(kind==="TEXT")return {width:260,height:80,payload:{text:"Введите текст",fill:"transparent"}};
  if(kind==="ELLIPSE")return {width:180,height:120,payload:{text:"",fill:"#eef2ff"}};
  if(kind==="ARROW")return {width:220,height:40,payload:{text:"",fill:"#1f2937"}};
  if(kind==="FRAME")return {width:420,height:300,payload:{text:"Фрейм",fill:"transparent"}};
  return {width:180,height:120,payload:{text:"",fill:"#f3f4f6"}};
}

export default function WhiteboardsPage(){
  return <Suspense fallback={null}><WhiteboardsWorkspace /></Suspense>;
}

function WhiteboardsWorkspace(){
  const searchParams=useSearchParams();
  const requestedProject=searchParams.get("project")??"";
  const [projects,setProjects]=useState<Project[]>([]);
  const [boards,setBoards]=useState<BoardList[]>([]);
  const [selectedId,setSelectedId]=useState("");
  const [board,setBoard]=useState<Board|null>(null);
  const [selectedElement,setSelectedElement]=useState<string|null>(null);
  const [error,setError]=useState("");
  const [newBoardName,setNewBoardName]=useState("Брейншторм");
  const [projectId,setProjectId]=useState(requestedProject);
  const dragging=useRef<{id:string;offsetX:number;offsetY:number}|null>(null);
  const syncCursor=useRef("");
  const canvasRef=useRef<HTMLDivElement|null>(null);

  const loadLists=useCallback(async()=>{
    const [b,p]=await Promise.all([
      apiRequest<BoardList[]>("/collaboration/whiteboards"),
      apiRequest<Project[]>("/projects")
    ]);
    setBoards(b);
    setProjects(p.filter(x=>!["COMPLETED","CANCELLED"].includes(x.status)));
    if(requestedProject){
      setProjectId(requestedProject);
      const linked=b.find(x=>x.project_id===requestedProject);
      if(linked&&!selectedId)setSelectedId(linked.id);
    }else if(!selectedId&&b[0]){
      setSelectedId(b[0].id);
    }
  },[selectedId,requestedProject]);

  const loadBoard=useCallback(async(id:string)=>{
    if(!id){setBoard(null);syncCursor.current="";return;}
    const next=await apiRequest<Board>("/collaboration/whiteboards/"+id);
    syncCursor.current=next.syncCursor;
    setBoard(next);
  },[]);

  useEffect(()=>{void loadLists().catch(c=>setError(c instanceof Error?c.message:"Ошибка загрузки"));},[loadLists]);
  useEffect(()=>{if(selectedId)void loadBoard(selectedId).catch(c=>setError(c instanceof Error?c.message:"Ошибка доски"));},[selectedId,loadBoard]);

  useEffect(()=>{
    if(!selectedId)return;
    let stopped=false;
    const sync=async()=>{
      if(stopped||dragging.current||!syncCursor.current)return;
      try{
        const result=await apiRequest<{
          elements:BoardChange[];cursor:string;hasMore:boolean
        }>(
          "/collaboration/whiteboards/"+selectedId+
          "/changes?since="+encodeURIComponent(syncCursor.current)
        );
        if(stopped)return;
        setBoard(current=>{
          if(!current||current.id!==selectedId)return current;
          const map=new Map(current.elements.map(item=>[item.id,item]));
          for(const change of result.elements){
            if(change.status==="ARCHIVED"){
              map.delete(change.id);
              continue;
            }
            const {status:_,...active}=change;
            void _;
            map.set(change.id,active);
          }
          return {
            ...current,
            elements:Array.from(map.values()).sort(
              (a,b)=>a.z_index-b.z_index||a.id.localeCompare(b.id)
            )
          };
        });
        syncCursor.current=result.cursor;
      }catch{
        if(!stopped)void loadBoard(selectedId).catch(()=>{});
      }
    };
    const timer=window.setInterval(()=>{void sync();},2500);
    return()=>{stopped=true;window.clearInterval(timer);};
  },[selectedId,loadBoard]);

  async function createBoard(){
    try{
      const created=await apiRequest<{id:string}>("/collaboration/whiteboards",{
        method:"POST",body:JSON.stringify({name:newBoardName.trim(),projectId:projectId||undefined})
      });
      await loadLists();setSelectedId(created.id);
    }catch(c){setError(c instanceof Error?c.message:"Не удалось создать доску");}
  }

  async function addElement(kind:ElementKind){
    if(!board)return;
    const d=defaults(kind);
    try{
      const created=await apiRequest<{id:string}>("/collaboration/whiteboards/"+board.id+"/elements",{
        method:"POST",
        body:JSON.stringify({
          kind,x:120+board.elements.length*12,y:100+board.elements.length*12,
          width:d.width,height:d.height,rotation:0,zIndex:board.elements.length+1,payload:d.payload
        })
      });
      await loadBoard(board.id);setSelectedElement(created.id);
    }catch(c){setError(c instanceof Error?c.message:"Не удалось добавить элемент");}
  }

  function startDrag(e:ReactPointerEvent,el:BoardElement){
    if(e.button!==0)return;
    const root=canvasRef.current?.getBoundingClientRect();
    if(!root)return;
    dragging.current={id:el.id,offsetX:e.clientX-root.left-el.x,offsetY:e.clientY-root.top-el.y};
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setSelectedElement(el.id);
  }

  function drag(e:ReactPointerEvent){
    const state=dragging.current;
    const root=canvasRef.current?.getBoundingClientRect();
    if(!state||!root||!board)return;
    const x=Math.max(0,Math.round(e.clientX-root.left-state.offsetX));
    const y=Math.max(0,Math.round(e.clientY-root.top-state.offsetY));
    setBoard({...board,elements:board.elements.map(el=>el.id===state.id?{...el,x,y}:el)});
  }

  async function endDrag(){
    const state=dragging.current;
    dragging.current=null;
    if(!state||!board)return;
    const el=board.elements.find(x=>x.id===state.id);
    if(!el)return;
    try{
      const updated=await apiRequest<{version:number}>(
        "/collaboration/whiteboards/"+board.id+"/elements/"+el.id,
        {method:"PATCH",body:JSON.stringify({
          x:el.x,y:el.y,width:el.width,height:el.height,rotation:el.rotation,
          zIndex:el.z_index,payload:el.payload,version:el.version
        })}
      );
      setBoard(current=>current?{
        ...current,elements:current.elements.map(x=>x.id===el.id?{...x,version:updated.version}:x)
      }:current);
    }catch(c){
      setError(c instanceof Error?c.message:"Конфликт изменения");
      await loadBoard(board.id);
    }
  }

  async function editText(el:BoardElement){
    if(!board)return;
    const next=window.prompt("Текст",el.payload.text??"");
    if(next===null)return;
    const payload={...el.payload,text:next.slice(0,10000)};
    try{
      const updated=await apiRequest<{version:number}>(
        "/collaboration/whiteboards/"+board.id+"/elements/"+el.id,
        {method:"PATCH",body:JSON.stringify({
          x:el.x,y:el.y,width:el.width,height:el.height,rotation:el.rotation,
          zIndex:el.z_index,payload,version:el.version
        })}
      );
      setBoard({...board,elements:board.elements.map(x=>x.id===el.id?{...x,payload,version:updated.version}:x)});
    }catch(c){setError(c instanceof Error?c.message:"Не удалось сохранить текст");await loadBoard(board.id);}
  }

  async function archive(el:BoardElement){
    if(!board)return;
    try{
      await apiRequest("/collaboration/whiteboards/"+board.id+"/elements/"+el.id+"/archive",{
        method:"POST",body:JSON.stringify({version:el.version})
      });
      setBoard({...board,elements:board.elements.filter(x=>x.id!==el.id)});
      setSelectedElement(null);
    }catch(c){setError(c instanceof Error?c.message:"Не удалось удалить элемент");}
  }

  return <main className="app-shell">
    <AppSidebar active="whiteboards"/>
    <section className="workspace workspace-wide whiteboard-workspace">
      <header className="workspace-header">
        <div>
          <p className="muted">Проекты / Идеи и схемы</p>
          <h1>Доски идей</h1>
          <p className="workspace-summary">Совместные брейнштормы, схемы процессов, стикеры и фреймы.</p>
        </div>
        <a className="button-link secondary-button"
          href={"/app/boards"+(board?.project_id?"?project="+encodeURIComponent(board.project_id):"")}>
          Доски задач
        </a>
      </header>

      {error?<div className="inline-error"><strong>Ошибка</strong><span>{error}</span></div>:null}

      <div className="whiteboard-layout">
        <aside className="whiteboard-sidebar">
          <div className="collab-create">
            <strong>Новая доска</strong>
            <input value={newBoardName} maxLength={160} onChange={e=>setNewBoardName(e.target.value)}/>
            <select value={projectId} onChange={e=>setProjectId(e.target.value)}>
              <option value="">Без проекта</option>
              {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button type="button" onClick={()=>void createBoard()}>Создать</button>
          </div>
          <div className="collab-board-list">
            {boards.map(b=><button type="button" key={b.id}
              className={selectedId===b.id?"collab-board-link active":"collab-board-link"}
              onClick={()=>setSelectedId(b.id)}>
              <strong>{b.name}</strong><span>{b.project_name??"Общая"} · {b.elements} эл.</span>
            </button>)}
          </div>
        </aside>

        <section className="whiteboard-main">
          {board?<>
            <div className="whiteboard-toolbar">
              <div><strong>{board.name}</strong><span>{board.elements.length} элементов</span></div>
              <div className="whiteboard-tools">
                {(Object.keys(toolTitle) as ElementKind[]).map(kind=>
                  <button key={kind} onClick={()=>void addElement(kind)} type="button">{toolTitle[kind]}</button>
                )}
              </div>
            </div>
            <div className="whiteboard-canvas-shell">
              <div className="whiteboard-canvas" ref={canvasRef}
                onPointerMove={drag} onPointerUp={()=>void endDrag()} onPointerCancel={()=>void endDrag()}
                onClick={()=>setSelectedElement(null)}>
                {board.elements.map(el=><div key={el.id}
                  className={"wb-element wb-"+el.kind.toLowerCase()+(selectedElement===el.id?" selected":"")}
                  style={{
                    left:el.x,top:el.y,width:el.width,height:el.height,
                    transform:"rotate("+el.rotation+"deg)",zIndex:el.z_index,
                    background:el.payload.fill||undefined
                  }}
                  onClick={e=>{e.stopPropagation();setSelectedElement(el.id);}}
                  onDoubleClick={e=>{e.stopPropagation();void editText(el);}}
                  onPointerDown={e=>startDrag(e,el)}>
                  {el.kind==="ARROW"?<div className="wb-arrow-line"><span>➜</span></div>:
                    <span className="wb-element-text">{el.payload.text??""}</span>}
                  {selectedElement===el.id?<button className="wb-delete"
                    onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();void archive(el);}}
                    type="button">×</button>:null}
                </div>)}
              </div>
            </div>
            <div className="whiteboard-hint">
              Перетаскивайте элементы мышью. Двойной клик меняет текст. Изменения других участников синхронизируются инкрементально примерно каждые 2,5 секунды; конфликтующая запись не перезаписывает чужую версию.
            </div>
          </>:<div className="empty-state">Создайте первую доску идей слева.</div>}
        </section>
      </div>
    </section>
  </main>;
}
