import { Injectable, Logger } from "@nestjs/common";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { config } from "../config/env";
import type { StoredReservation } from "./reservations.types";

interface StoreFile {
  version: 1;
  reservations: StoredReservation[];
  counter: number;
}

/**
 * JSON-хранилище заявок с атомарной записью (tmp + rename) — тот же
 * паттерн, что на сайте «Бункер». БД в проекте нет сознательно.
 */
@Injectable()
export class ReservationsStore {
  private readonly logger = new Logger(ReservationsStore.name);
  private file: StoreFile | null = null;
  private writing: Promise<void> = Promise.resolve();

  private get filePath(): string {
    return resolve(process.cwd(), config.reservationsDataDir, "reservations.json");
  }

  private async load(): Promise<StoreFile> {
    if (this.file) return this.file;
    if (!existsSync(this.filePath)) {
      this.file = { version: 1, reservations: [], counter: 0 };
      return this.file;
    }
    try {
      const parsed = JSON.parse(
        await readFile(this.filePath, "utf8"),
      ) as StoreFile;
      this.file = {
        version: 1,
        reservations: Array.isArray(parsed.reservations)
          ? parsed.reservations
          : [],
        counter: Number.isFinite(parsed.counter) ? parsed.counter : 0,
      };
    } catch (error) {
      this.logger.error(
        `Не удалось прочитать ${this.filePath}, создано пустое хранилище: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      this.file = { version: 1, reservations: [], counter: 0 };
    }
    return this.file;
  }

  async nextPublicId(): Promise<string> {
    const store = await this.load();
    store.counter += 1;
    return `BN-${store.counter.toString(36).toUpperCase().padStart(5, "0")}`;
  }

  async add(
    reservation: Omit<StoredReservation, "id">,
  ): Promise<StoredReservation> {
    const store = await this.load();
    const created: StoredReservation = {
      ...reservation,
      id: randomUUID(),
    };
    store.reservations.unshift(created);
    // Храним последние 500 заявок; старые остаются только в Telegram-чатах.
    if (store.reservations.length > 500) {
      store.reservations.length = 500;
    }
    await this.persist();
    return created;
  }

  async findByPublicId(publicId: string): Promise<StoredReservation | null> {
    const store = await this.load();
    return (
      store.reservations.find((item) => item.publicId === publicId) ?? null
    );
  }

  async listForUser(telegramId: number, limit: number): Promise<StoredReservation[]> {
    const store = await this.load();
    return store.reservations
      .filter((item) => item.telegramId === telegramId)
      .slice(0, limit);
  }

  async update(reservation: StoredReservation): Promise<void> {
    await this.load();
    await this.persist();
  }

  private async persist(): Promise<void> {
    const store = this.file;
    if (!store) return;
    // Сериализация очереди записей исключает гонку перезаписи файла.
    this.writing = this.writing.then(() => this.writeAtomic(store));
    await this.writing;
  }

  private async writeAtomic(store: StoreFile): Promise<void> {
    const target = this.filePath;
    const tmp = resolve(dirname(target), `${".reservations"}.tmp`);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(tmp, JSON.stringify(store), "utf8");
    await rename(tmp, target);
  }
}
