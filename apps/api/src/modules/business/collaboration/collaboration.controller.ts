import {
  Body,Controller,Get,Param,Patch,Post,Query,Req
} from "@nestjs/common";
import type { ApiSuccess,TenantContext } from "@corebiz/contracts";
import type { AuthenticatedRequest } from "../../platform/auth/auth.types";
import { ApiCost } from "../../../infrastructure/http/api-cost.decorator";
import { RequirePermission } from "../../platform/authorization/require-permission.decorator";
import { CollaborationService } from "./collaboration.service";

@Controller("collaboration")
export class CollaborationController{
  constructor(private readonly collaboration:CollaborationService){}

  @Get("task-boards")
  @RequirePermission("tasks.read")
  async taskBoards(@Req() req:AuthenticatedRequest):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.listTaskBoards(this.ctx(req))};
  }

  @Post("task-boards")
  @RequirePermission("tasks.write")
  async createTaskBoard(@Req() req:AuthenticatedRequest,@Body() body:{name?:string;projectId?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.createTaskBoard(this.ctx(req),body)};
  }

  @Get("task-boards/:boardId")
  @RequirePermission("tasks.read")
  async taskBoard(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.taskBoard(this.ctx(req),boardId)};
  }

  @Post("task-boards/:boardId/columns")
  @RequirePermission("tasks.write")
  async addColumn(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string,@Body() body:{name?:string;wipLimit?:number|null}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.addColumn(this.ctx(req),boardId,body)};
  }

  @Post("task-boards/:boardId/tasks")
  @RequirePermission("tasks.write")
  async createBoardTask(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string,@Body() body:any):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.createBoardTask(this.ctx(req),boardId,body)};
  }

  @Patch("task-boards/:boardId/tasks/:taskId/move")
  @RequirePermission("tasks.write")
  async moveBoardTask(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string,@Param("taskId") taskId:string,@Body() body:any):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.moveBoardTask(this.ctx(req),boardId,taskId,body)};
  }

  @Get("tasks/:taskId/board-location")
  @RequirePermission("tasks.read")
  async taskBoardLocation(
    @Req() req:AuthenticatedRequest,
    @Param("taskId") taskId:string
  ):Promise<ApiSuccess<unknown>>{
    return {
      ok:true,
      data:await this.collaboration.taskBoardLocation(
        this.ctx(req),taskId
      )
    };
  }

  @Get("tasks/:taskId")
  @RequirePermission("tasks.read")
  async task(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.taskDetail(this.ctx(req),taskId)};
  }

  @Post("tasks/:taskId/checklists")
  @RequirePermission("tasks.write")
  async addChecklist(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Body() body:{title?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.addChecklist(this.ctx(req),taskId,body)};
  }

  @Post("tasks/:taskId/checklists/:checklistId/items")
  @RequirePermission("tasks.write")
  async addChecklistItem(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Param("checklistId") checklistId:string,@Body() body:{title?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.addChecklistItem(this.ctx(req),taskId,checklistId,body)};
  }

  @Patch("checklist-items/:itemId")
  @RequirePermission("tasks.write")
  async toggleChecklistItem(@Req() req:AuthenticatedRequest,@Param("itemId") itemId:string,@Body() body:{isDone?:boolean;version?:number}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.toggleChecklistItem(this.ctx(req),itemId,body)};
  }

  @Post("tasks/:taskId/comments")
  @RequirePermission("tasks.write")
  async addComment(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Body() body:{body?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.addComment(this.ctx(req),taskId,body)};
  }

  @Get("task-members")
  @RequirePermission("tasks.write")
  async taskMembers(@Req() req:AuthenticatedRequest):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.taskMembers(this.ctx(req))};
  }

  @Patch("tasks/:taskId")
  @RequirePermission("tasks.write")
  async updateTask(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Body() body:unknown):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.updateTask(this.ctx(req),taskId,body)};
  }

  @Get("labels")
  @RequirePermission("tasks.read")
  async labels(@Req() req:AuthenticatedRequest):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.labels(this.ctx(req))};
  }

  @Post("labels")
  @RequirePermission("tasks.write")
  async createLabel(@Req() req:AuthenticatedRequest,@Body() body:{name?:string;color?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.createLabel(this.ctx(req),body)};
  }

  @Patch("tasks/:taskId/labels")
  @RequirePermission("tasks.write")
  async setTaskLabels(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Body() body:{labelIds?:unknown}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.setTaskLabels(this.ctx(req),taskId,body)};
  }

  @Post("tasks/:taskId/dependencies")
  @RequirePermission("tasks.write")
  async addDependency(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Body() body:{dependsOnTaskId?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.addDependency(this.ctx(req),taskId,body)};
  }

  @Post("tasks/:taskId/dependencies/:dependsOnTaskId/remove")
  @RequirePermission("tasks.write")
  async removeDependency(@Req() req:AuthenticatedRequest,@Param("taskId") taskId:string,@Param("dependsOnTaskId") dependsOnTaskId:string):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.removeDependency(this.ctx(req),taskId,dependsOnTaskId)};
  }

  @Get("whiteboards")
  @RequirePermission("projects.read")
  async whiteboards(@Req() req:AuthenticatedRequest):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.listWhiteboards(this.ctx(req))};
  }

  @Post("whiteboards")
  @RequirePermission("projects.write")
  async createWhiteboard(@Req() req:AuthenticatedRequest,@Body() body:{name?:string;projectId?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.createWhiteboard(this.ctx(req),body)};
  }

  @Get("whiteboards/:boardId")
  @RequirePermission("projects.read")
  @ApiCost("HEAVY")
  async whiteboard(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.whiteboard(this.ctx(req),boardId)};
  }

  @Get("whiteboards/:boardId/changes")
  @RequirePermission("projects.read")
  @ApiCost("SEARCH")
  async whiteboardChanges(
    @Req() req:AuthenticatedRequest,
    @Param("boardId") boardId:string,
    @Query("since") since:string
  ):Promise<ApiSuccess<unknown>>{
    return {
      ok:true,
      data:await this.collaboration.whiteboardChanges(
        this.ctx(req),boardId,since
      )
    };
  }

  @Post("whiteboards/:boardId/elements")
  @RequirePermission("projects.write")
  async createElement(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string,@Body() body:any):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.createWhiteboardElement(this.ctx(req),boardId,body)};
  }

  @Patch("whiteboards/:boardId/elements/:elementId")
  @RequirePermission("projects.write")
  async updateElement(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string,@Param("elementId") elementId:string,@Body() body:any):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.updateWhiteboardElement(this.ctx(req),boardId,elementId,body)};
  }

  @Post("whiteboards/:boardId/elements/:elementId/archive")
  @RequirePermission("projects.write")
  async archiveElement(@Req() req:AuthenticatedRequest,@Param("boardId") boardId:string,@Param("elementId") elementId:string,@Body() body:{version?:number}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.collaboration.archiveWhiteboardElement(this.ctx(req),boardId,elementId,body)};
  }

  private ctx(req:AuthenticatedRequest):TenantContext{
    const auth=req.auth!;
    return {tenantId:auth.tenantId,userId:auth.userId,membershipId:auth.membershipId};
  }
}
