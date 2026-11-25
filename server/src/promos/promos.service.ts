import { Injectable, Logger } from "@nestjs/common";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "../config/env";

export interface PromoDto {
  id: string;
  title: string;
  text: string;
  badge: string | null;
  accent: string | null;
  ctaLabel: string | null;
  ctaHref: string | null;
  hasImage: boolean;
  createdAt: string;
}

interface WebsitePromo {
  id: string;
  title: string;
  text: string;
  badge: string | null;
  accent: string | null;
  ctaLabel: string | null;
  ctaHref: string | null;
  mediaFile: string | null;
  status: string;
  order: number;
  createdAt: string;
}

/**
 * Акции берутся из хранилища промо-бота сайта ПроХук
 * (.data/promos/promos.json), если путь доступен, иначе — из снимка
 * data/promos-seed.json, который готовит sync-catalog.mjs. Карточки
 * наполняет владелец через Telegram-бот; мини-приложение только читает.
 */
/**
 * Демо/тестовые карточки не публикуются: сайт сеет их только в dev
 * (PROMO_SEED_DEMO), и владельцем отправлялись тесты боту. Признаки —
 * бейдж «ТЕСТ» или название «Тест…». Реальные карточки владельца
 * (без этих признаков) показываются.
 */
function isTestPromo(promo: WebsitePromo): boolean {
  const badge = (promo.badge ?? "").trim().toLowerCase();
  const title = (promo.title ?? "").trim().toLowerCase();
  return (
    badge === "тест" ||
    title.startsWith("тест ") ||
    title.startsWith("тест бота") ||
    title.startsWith("тестовая") ||
    title.includes("демо-карточк")
  );
}

@Injectable()
export class PromosService {
  private readonly logger = new Logger(PromosService.name);

  private get websitePromosPath(): string {
    return resolve(process.cwd(), config.webroot, ".data/promos/promos.json");
  }

  private get websiteMediaDir(): string {
    return resolve(process.cwd(), config.webroot, ".data/promos/media");
  }

  private get seedPromosPath(): string {
    return resolve(process.cwd(), "data/promos-seed.json");
  }

  private get seedMediaDir(): string {
    return resolve(process.cwd(), "data/promos-media");
  }

  /**
   * Чтение из хранилища промо-бота сайта — того же бота, которым
   * владелец наполняет блок «Акции и предложения» на сайте. Файл
   * читается при каждом запросе: новая карточка, отправленная боту,
   * появляется здесь сразу после её записи сайтом.
   */
  readPromos(): { promos: WebsitePromo[]; source: "site" | "seed" } {
    if (existsSync(this.websitePromosPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.websitePromosPath, "utf8")) as {
          promos?: WebsitePromo[];
        };
        return { promos: parsed.promos ?? [], source: "site" };
      } catch (error) {
        this.logger.warn(
          `Не удалось прочитать акции промо-бота сайта: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const seedPath = this.seedPromosPath;
    if (existsSync(seedPath)) {
      try {
        const parsed = JSON.parse(readFileSync(seedPath, "utf8")) as {
          promos?: WebsitePromo[];
        };
        return { promos: parsed.promos ?? [], source: "seed" };
      } catch {
        return { promos: [], source: "seed" };
      }
    }
    return { promos: [], source: "seed" };
  }

  /** Путь к живому хранилищу промо-бота сайта (для fs.watch). */
  get websitePromosFile(): string {
    return this.websitePromosPath;
  }

  list(): PromoDto[] {
    return this.readPromos()
      .promos.filter((promo) => promo.status === "active" && !isTestPromo(promo))
      .sort((a, b) => a.order - b.order)
      .map((promo) => ({
        id: promo.id,
        title: promo.title,
        text: promo.text,
        badge: promo.badge,
        accent: promo.accent,
        ctaLabel: promo.ctaLabel,
        ctaHref: promo.ctaHref,
        hasImage: this.findImageFile(promo.id) !== null,
        createdAt: promo.createdAt,
      }));
  }

  /** Медиа карточки: файл из медиа-каталога промо-бота сайта. */
  findImageFile(promoId: string): { file: string; contentType: string } | null {
    const promo = this.readPromos().promos.find((item) => item.id === promoId);
    if (promo?.mediaFile) {
      const file = resolve(this.websiteMediaDir, promo.mediaFile);
      if (existsSync(file)) {
        return {
          file,
          contentType: file.endsWith(".png") ? "image/png" : "image/jpeg",
        };
      }
    }
    if (existsSync(this.seedMediaDir)) {
      try {
        const match = readdirSync(this.seedMediaDir).find((name) =>
          name.startsWith(promoId),
        );
        if (match) {
          const file = resolve(this.seedMediaDir, match);
          return {
            file,
            contentType: match.endsWith(".png") ? "image/png" : "image/jpeg",
          };
        }
      } catch {
        return null;
      }
    }
    return null;
  }
}
