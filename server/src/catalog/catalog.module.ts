import { Module } from "@nestjs/common";
import { CatalogController } from "./catalog.controller";
import { CatalogService } from "./catalog.service";
import { ImagesService } from "./images.service";

@Module({
  controllers: [CatalogController],
  providers: [CatalogService, ImagesService],
  exports: [CatalogService],
})
export class CatalogModule {}
