import { Module } from "@nestjs/common";
import { AuthorizationModule } from "../../platform/authorization/authorization.module";
import { CollaborationController } from "./collaboration.controller";
import { CollaborationService } from "./collaboration.service";

@Module({
  imports:[AuthorizationModule],
  controllers:[CollaborationController],
  providers:[CollaborationService],
  exports:[CollaborationService]
})
export class CollaborationModule{}
