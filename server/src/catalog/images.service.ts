import { Injectable, Logger } from "@nestjs/common";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { config } from "../config/env";

const MS_API = "https://api.moysklad.ru/api/remap/1.2";
const LIST_TTL_MS = 5 * 60_000;

interface ImageListEntry {
  expiresAt: number;
  urls: string[];
}

export interface ServedImage {
  file: string;
  contentType: string;
}

/**
 * Фотографии товаров из МойСклад — тот же механизм, что на сайте:
 * список ссылок кешируется в памяти, бинарник скачивается с токеном
 * (только сервер) и сохраняется на диск единым файлом; тип картинки
 * определяется по магическим байтам (content-type МойСклад бывает
 * неточным). МойСклад дёргается один раз на каждое фото.
 */
@Injectable()
export class ImagesService {
  private readonly logger = new Logger(ImagesService.name);
  private readonly lists = new Map<string, ImageListEntry>();
  private readonly inFlight = new Map<string, Promise<ServedImage | null>>();
  private warnedNoToken = false;

  private get cacheDir(): string {
    return resolve(process.cwd(), config.imagesCacheDir);
  }

  /** Готовое фото из кеша или null. */
  cached(productId: string, index: number): ServedImage | null {
    const file = this.cachePath(productId, index);
    if (!existsSync(file)) return null;
    return { file, contentType: sniffImageType(file) };
  }

  async getImage(
    productId: string,
    index: number,
  ): Promise<ServedImage | null> {
    if (!/^[0-9a-f-]{36}$/.test(productId) || index < 0 || index > 4) {
      return null;
    }
    const cachedImage = this.cached(productId, index);
    if (cachedImage) return cachedImage;

    const key = `${productId}:${index}`;
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const task = this.download(productId, index)
      .catch(() => null)
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, task);
    return task;
  }

  private async download(
    productId: string,
    index: number,
  ): Promise<ServedImage | null> {
    const token = config.moyskladToken;
    if (!token) {
      if (!this.warnedNoToken) {
        this.warnedNoToken = true;
        this.logger.warn("Токен МойСклад не настроен — фото недоступны");
      }
      return null;
    }
    const url = await this.downloadUrl(productId, index, token);
    if (!url) return null;
    const buffer = await this.fetchBinary(url, token);
    if (!buffer || buffer.length === 0) return null;
    const file = this.cachePath(productId, index);
    mkdirSync(this.cacheDir, { recursive: true });
    await writeFile(file, buffer);
    return { file, contentType: sniffImageType(file) };
  }

  /** Бинарник фото с одним повтором при троттлинге МойСклад (429/5xx). */
  private async fetchBinary(url: string, token: string): Promise<Buffer | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      if (response?.ok && response.body) {
        return Buffer.from(await response.arrayBuffer());
      }
      const throttled = response && (response.status === 429 || response.status >= 500);
      if (!throttled || attempt === 1) return null;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return null;
  }

  /** Список downloadHref товара (кеш 5 минут, как на сайте). */
  private async downloadUrl(
    productId: string,
    index: number,
    token: string,
  ): Promise<string | null> {
    const entry = this.lists.get(productId);
    if (entry && entry.expiresAt > Date.now()) {
      return entry.urls[index] ?? null;
    }
    const response = await fetch(
      `${MS_API}/entity/product/${productId}/images?limit=5`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json;charset=utf-8",
        },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) return null;
    const collection = (await response.json()) as {
      rows?: { meta?: { downloadHref?: string } }[];
    };
    const urls = (collection.rows ?? []).map(
      (row) => row.meta?.downloadHref ?? "",
    );
    this.lists.set(productId, { expiresAt: Date.now() + LIST_TTL_MS, urls });
    return urls[index] ?? null;
  }

  private cachePath(productId: string, index: number): string {
    return resolve(this.cacheDir, `${productId}-${index}.img`);
  }
}

/** Тип картинки по первым байтам: МойСклад присылает неточный content-type. */
function sniffImageType(file: string): string {
  try {
    const head = readFileSync(file).subarray(0, 8);
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return "image/png";
    }
    if (head[0] === 0xff && head[1] === 0xd8) return "image/jpeg";
    if (head.subarray(0, 4).toString("ascii") === "RIFF") return "image/webp";
  } catch {
    // пусто — тип не критичен, отдаём как jpeg
  }
  return "image/jpeg";
}

/** Потоковая отдача файла с Content-Length. */
export function imageStream(
  image: ServedImage,
): { stream: Readable; length: number; contentType: string } {
  return {
    stream: createReadStream(image.file),
    length: statSync(image.file).size,
    contentType: image.contentType,
  };
}
