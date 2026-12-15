import {
  BadRequestException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { CatalogService } from "./catalog.service";
import { ImagesService, imageStream } from "./images.service";
import type { CatalogSort } from "./catalog.types";

const SORTS: ReadonlySet<string> = new Set([
  "popular",
  "price-asc",
  "price-desc",
  "newest",
  "name",
] as CatalogSort[]);

@Controller("api")
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly images: ImagesService,
  ) {}

  @Get("catalog/meta")
  meta() {
    return this.catalog.meta();
  }

  @Get("products")
  products(
    @Query("q") q?: string,
    @Query("category") category?: string,
    @Query("storeId") storeId?: string,
    @Query("available") available?: string,
    @Query("sort") sort?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    if (storeId && !this.catalog.storeExists(storeId)) {
      throw new BadRequestException("Неизвестный магазин");
    }
    if (sort !== undefined && !SORTS.has(sort)) {
      throw new BadRequestException("Неизвестная сортировка");
    }
    const pageNumber = page !== undefined ? Number(page) : 1;
    const limitNumber = limit !== undefined ? Number(limit) : 20;
    if (!Number.isFinite(pageNumber) || pageNumber < 1) {
      throw new BadRequestException("Некорректная страница");
    }
    if (!Number.isFinite(limitNumber) || limitNumber < 1) {
      throw new BadRequestException("Некорректный размер страницы");
    }
    return this.catalog.query({
      q,
      category,
      storeId,
      availableOnly: available === "1",
      sort: (sort as CatalogSort) ?? "popular",
      page: Math.floor(pageNumber),
      limit: Math.floor(limitNumber),
    });
  }

  @Get("products/:slug")
  async detail(@Param("slug") slug: string, @Query("storeId") storeId?: string) {
    if (storeId && !this.catalog.storeExists(storeId)) {
      throw new BadRequestException("Неизвестный магазин");
    }
    const detail = await this.catalog.detailCurrent(slug, storeId);
    if (!detail) throw new NotFoundException("Товар не найден");
    return detail;
  }

  /**
   * Фотография товара (index 0–4). Первая загрузка идёт в МойСклад с
   * серверным токеном, далее фото раздаётся из дискового кеша. Доступ
   * регулируется возрастным гейтом 18+ внутри приложения (модель
   * мини-приложения ПроХук, согласованная владельцем сети).
   */
  @Get("products/:slug/image/:index")
  @Header("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800")
  async image(
    @Param("slug") slug: string,
    @Param("index") indexParam: string,
    @Res() response: Response,
  ): Promise<void> {
    const index = Math.max(0, Math.min(4, Number(indexParam) || 0));
    const image = this.catalog.productImage(slug, index);
    if (!image) {
      throw new NotFoundException("Фотография не найдена");
    }
    const served = await this.images.getImage(image.productId, index);
    if (!served) {
      response.status(502).json({ message: "Фото временно недоступно" });
      return;
    }
    const { stream, length, contentType } = imageStream(served);
    response.setHeader("Content-Type", contentType);
    response.setHeader("Content-Length", String(length));
    stream.pipe(response);
  }
}
