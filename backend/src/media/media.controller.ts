import { randomUUID } from "node:crypto";
import { BadRequestException, Controller, Get, Post, Query, Req, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { diskStorage } from "multer";
import { RequirePermissions } from "../access/permissions";
import { prepareMediaStorage } from "./media-storage";
import { MediaService } from "./media.service";
import { MAX_UPLOAD_BYTES } from "./upload-policy";

@Controller("api/admin/media")
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Get()
  @RequirePermissions("media.read")
  list(@Query("q") rawQuery?: string, @Query("type") type?: string, @Query("page") rawPage?: string) {
    if ((rawQuery !== undefined && (typeof rawQuery !== "string" || rawQuery.length > 100)) ||
      (type !== undefined && type !== "image" && type !== "pdf") ||
      (rawPage !== undefined && (typeof rawPage !== "string" || !/^[1-9]\d{0,7}$/.test(rawPage)))) {
      throw new BadRequestException("Revisa los filtros de la biblioteca");
    }
    return this.media.list(rawQuery?.trim() ?? "", type, rawPage ? Number(rawPage) : 1);
  }

  @Post()
  @RequirePermissions("media.write")
  @UseInterceptors(FileInterceptor("file", {
    limits: { files: 1, fields: 0, fileSize: MAX_UPLOAD_BYTES + 1 },
    storage: diskStorage({
      destination: (_request, _file, next) => {
        void prepareMediaStorage().then(({ quarantine }) => next(null, quarantine)).catch((error: Error) => next(error, ""));
      },
      filename: (_request, _file, next) => next(null, randomUUID()),
    }),
  }))
  upload(@UploadedFile() file: Express.Multer.File | undefined, @Req() request: { operator: { id: string } }) {
    if (!file) throw new BadRequestException("Selecciona un archivo");
    return this.media.upload(file, request.operator.id);
  }
}
