import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { createReadStream, existsSync, statSync } from "node:fs";
import { PromosService } from "./promos.service";

@Controller("api/promos")
export class PromosController {
  constructor(private readonly promos: PromosService) {}

  @Get()
  list() {
    return {
      items: this.promos.list(),
      /** source: "site" — живое хранилище промо-бота сайта. */
      source: this.promos.readPromos().source,
    };
  }

  @Get(":id/image")
  @Header("Cache-Control", "public, max-age=300")
  image(@Param("id") id: string, @Res() response: Response): void {
    const image = this.promos.findImageFile(id);
    if (!image || !existsSync(image.file)) {
      throw new NotFoundException("Изображение недоступно");
    }
    response.setHeader("Content-Type", image.contentType);
    const size = statSync(image.file).size;
    response.setHeader("Content-Length", size);
    createReadStream(image.file).pipe(response);
  }
}
