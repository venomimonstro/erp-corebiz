import {
  MiddlewareConsumer,
  Module,
  NestModule
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { RedisModule } from "./infrastructure/cache/redis.module";
import { ApiRateLimitGuard } from "./infrastructure/http/api-rate-limit.guard";
import { DatabaseModule } from "./infrastructure/database/database.module";
import { AccountingModule } from "./modules/business/accounting/accounting.module";
import { AutomotiveModule } from "./modules/business/automotive/automotive.module";
import { ActionQueueModule } from "./modules/business/action-queue/action-queue.module";
import { OwnerAssistantModule } from "./modules/business/assistant/owner-assistant.module";
import { CatalogModule } from "./modules/business/catalog/catalog.module";
import { ChannelsModule } from "./modules/business/channels/channels.module";
import { CrmModule } from "./modules/business/crm/crm.module";
import { CollaborationModule } from "./modules/business/collaboration/collaboration.module";
import { DashboardModule } from "./modules/business/dashboard/dashboard.module";
import { DanceStudioModule } from "./modules/business/dance-studio/dance-studio.module";
import { FinanceModule } from "./modules/business/finance/finance.module";
import { GrowthModule } from "./modules/business/growth/growth.module";
import { GlobalSearchModule } from "./modules/business/search/global-search.module";
import { InventoryModule } from "./modules/business/inventory/inventory.module";
import { MigrationModule } from "./modules/business/migration/migration.module";
import { OrganizationModule } from "./modules/business/organization/organization.module";
import { RetailNetworkModule } from "./modules/business/retail/retail-network.module";
import { OmsModule } from "./modules/business/oms/oms.module";
import { PartyModule } from "./modules/business/party/party.module";
import { ProcurementModule } from "./modules/business/procurement/procurement.module";
import { ProjectsModule } from "./modules/business/projects/projects.module";
import { SalesModule } from "./modules/business/sales/sales.module";
import { ServiceOpsModule } from "./modules/business/service-ops/service-ops.module";
import { SitesModule } from "./modules/business/sites/sites.module";
import { SupportModule } from "./modules/business/support/support.module";
import { WorkflowModule } from "./modules/business/workflow/workflow.module";
import { WmsModule } from "./modules/business/wms/wms.module";
import { TasksModule } from "./modules/business/tasks/tasks.module";
import { AuthModule } from "./modules/platform/auth/auth.module";
import { BillingModule } from "./modules/platform/billing/billing.module";
import { PaymentsModule } from "./modules/platform/payments/payments.module";
import { PlatformOperationsModule } from "./modules/platform/platform-operations/platform-operations.module";
import { MerchantConnectorModule } from "./modules/platform/provider-connectors/merchant-connector.module";
import { CustomizationModule } from "./modules/platform/customization/customization.module";
import { DataManagementModule } from "./modules/platform/data-management/data-management.module";
import { SessionContextMiddleware } from "./modules/platform/auth/session-context.middleware";
import { AuthorizationModule } from "./modules/platform/authorization/authorization.module";
import { HealthModule } from "./modules/platform/health/health.module";
import { GoLiveModule } from "./modules/platform/go-live/go-live.module";
import { PilotModule } from "./modules/platform/pilot/pilot.module";
import { ReleaseVerificationModule } from "./modules/platform/release/release-verification.module";
import { RuntimePressureModule } from "./modules/platform/runtime-pressure/runtime-pressure.module";
import { SecurityCenterModule } from "./modules/platform/security-center/security-center.module";
import { TenantContextModule } from "./modules/platform/tenant-context/tenant-context.module";
import { TenantsModule } from "./modules/platform/tenants/tenants.module";

@Module({
  imports: [
    DatabaseModule,
    RedisModule,
    TenantContextModule,
    AuthModule,
    BillingModule,
    PaymentsModule,
    PlatformOperationsModule,
    MerchantConnectorModule,
    CustomizationModule,
    DataManagementModule,
    AuthorizationModule,
    TenantsModule,
    OrganizationModule,
    RetailNetworkModule,
    AccountingModule,
    AutomotiveModule,
    ActionQueueModule,
    OwnerAssistantModule,
    PartyModule,
    CrmModule,
    CollaborationModule,
    DashboardModule,
    DanceStudioModule,
    TasksModule,
    CatalogModule,
    ChannelsModule,
    SalesModule,
    ServiceOpsModule,
    SitesModule,
    FinanceModule,
    GrowthModule,
    GlobalSearchModule,
    InventoryModule,
    MigrationModule,
    OmsModule,
    ProcurementModule,
    ProjectsModule,
    SupportModule,
    WorkflowModule,
    WmsModule,
    HealthModule,
    GoLiveModule,
    PilotModule,
    ReleaseVerificationModule,
    RuntimePressureModule,
    SecurityCenterModule
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ApiRateLimitGuard
    }
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SessionContextMiddleware).forRoutes("*");
  }
}
