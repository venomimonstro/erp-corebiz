import { Body, Controller, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { ApiSuccess, TenantContext } from "@corebiz/contracts";
import type { AuthenticatedRequest } from "../../platform/auth/auth.types";
import { RequirePermission } from "../../platform/authorization/require-permission.decorator";
import { CatalogService } from "./catalog.service";

@Controller("catalog/products")
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get("page")
  @RequirePermission("catalog.read")
  async page(
    @Req() request:AuthenticatedRequest,
    @Query("limit") limit?:string,
    @Query("cursor") cursor?:string,
    @Query("q") query?:string
  ):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.page(this.context(request),{
      limit:limit===undefined?100:Number(limit),
      ...(cursor !== undefined ? {cursor} : {}), ...(query !== undefined ? {query} : {})
    })};
  }

  @Get()
  @RequirePermission("catalog.read")
  async list(@Req() request: AuthenticatedRequest): Promise<ApiSuccess<unknown>> {
    return {
      ok: true,
      data: await this.catalog.list(this.context(request))
    };
  }


  @Get("categories")
  @RequirePermission("catalog.read")
  async categories(@Req() request:AuthenticatedRequest):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.categories(this.context(request))};
  }

  @Post("categories")
  @RequirePermission("catalog.write")
  async createCategory(@Req() request:AuthenticatedRequest,
    @Body() body:{name:string;parentId?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.createCategory(this.context(request),body)};
  }

  @Get(":productId")
  @RequirePermission("catalog.read")
  async detail(@Req() request:AuthenticatedRequest,
    @Param("productId") id:string):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.detail(this.context(request),id)};
  }

  @Patch(":productId")
  @RequirePermission("catalog.write")
  async update(@Req() request:AuthenticatedRequest,
    @Param("productId") id:string,
    @Body() body:{name?:string;description?:string|null;imageUrl?:string|null;
      categoryId?:string|null;barcode?:string|null;attributes?:Record<string,string>;
      salePriceMinor?:string;costPriceMinor?:string}):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.update(this.context(request),id,body)};
  }

  @Post(":productId/archive")
  @RequirePermission("catalog.write")
  async archive(@Req() request:AuthenticatedRequest,
    @Param("productId") id:string):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.archive(this.context(request),id)};
  }

  @Patch(":productId/image")
  @RequirePermission("catalog.write")
  async updateImage(
    @Req() request:AuthenticatedRequest,
    @Param("productId") productId:string,
    @Body() body:{imageUrl?:string|null}
  ):Promise<ApiSuccess<unknown>>{
    return {ok:true,data:await this.catalog.updateImage(this.context(request),productId,body)};
  }

  @Post()
  @RequirePermission("catalog.write")
  async create(
    @Req() request: AuthenticatedRequest,
    @Body() body: {
      name: string;
      kind?: "STOCKABLE" | "NON_STOCK";
      sku?: string;
      barcode?: string;
      salePriceMinor?: string;
      costPriceMinor?: string;
      categoryId?: string;
      description?: string;
      imageUrl?: string;
      attributes?:Record<string,string>;
    }
  ): Promise<ApiSuccess<unknown>> {
    return {
      ok: true,
      data: await this.catalog.create(this.context(request), body)
    };
  }

  private context(request: AuthenticatedRequest): TenantContext {
    const auth = request.auth!;
    return {
      tenantId: auth.tenantId,
      userId: auth.userId,
      membershipId: auth.membershipId
    };
  }
}
