import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { EditorialPresetsService } from "./editorial-presets.service";

type Actor = { operator: { id: string; permissions: string[] } };

@Controller("api/admin/drafts/:id/presets")
export class EditorialPresetsController {
  constructor(private readonly presets: EditorialPresetsService) {}

  @Get()
  @RequirePermissions("content.read")
  list(@Param("id", ParseUUIDPipe) id: string) {
    return this.presets.list(id);
  }

  @Post()
  @RequirePermissions("content.write")
  create(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { name?: unknown; category?: unknown; blocks?: unknown; lockVersion?: unknown } | undefined,
    @Req() request: Actor,
  ) {
    const rawName = typeof body?.name === "string" ? body.name.trim() : "";
    const category = typeof body?.category === "string" ? body.category.trim().slice(0, 30) : "";
    const name = category && !rawName.startsWith("[") ? `[${category}] ${rawName}`.slice(0, 80) : rawName;
    const ids = body?.blocks;
    const version = body?.lockVersion;
    if (!name || name.length > 80 || !Array.isArray(ids) || !ids.length || ids.length > 20 ||
      new Set(ids).size !== ids.length || ids.some((value) => typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)) ||
      typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("Revisa el nombre y la selección de bloques");
    }
    return this.presets.create(id, version, name, ids, request.operator.id, request.operator.permissions.includes("media.read"));
  }

  @Post(":presetId/apply")
  @RequirePermissions("content.write")
  apply(
    @Param("id", ParseUUIDPipe) id: string, @Param("presetId", ParseUUIDPipe) presetId: string,
    @Body() body: { lockVersion?: unknown } | undefined, @Req() request: Actor,
  ) {
    const version = body?.lockVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("El borrador no tiene una versión válida");
    }
    return this.presets.apply(id, version, presetId, request.operator.id, request.operator.permissions.includes("media.read"));
  }

  // código nuevo edizon
  @Patch(":presetId")
  @RequirePermissions("content.write")
  rename(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("presetId", ParseUUIDPipe) presetId: string,
    @Body() body: { name?: unknown; category?: unknown } | undefined,
    @Req() request: Actor,
  ) {
    const rawName = typeof body?.name === "string" ? body.name.trim() : "";
    const category = typeof body?.category === "string" ? body.category.trim().slice(0, 30) : "";
    const name = category && !rawName.startsWith("[") ? `[${category}] ${rawName}`.slice(0, 80) : rawName;
    if (!name || name.length > 80) {
      throw new BadRequestException("Introduce un nombre válido para la plantilla");
    }
    return this.presets.rename(id, presetId, name, request.operator.id);
  }

  // código nuevo edizon
  @Delete(":presetId")
  @RequirePermissions("content.write")
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("presetId", ParseUUIDPipe) presetId: string,
    @Req() request: Actor,
  ) {
    return this.presets.remove(id, presetId, request.operator.id);
  }
}
