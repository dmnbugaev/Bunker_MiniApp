import { Injectable } from "@nestjs/common";

interface Entry {
  expiresAt: number;
  response: unknown;
}

/** Replay-защита POST-запросов по ключу идемпотентности (TTL 24 часа). */
@Injectable()
export class IdempotencyService {
  private readonly entries = new Map<string, Entry>();

  get<T>(key: string): T | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.response as T;
  }

  set(key: string, response: unknown): void {
    if (!key) return;
    this.entries.set(key, { response, expiresAt: Date.now() + 24 * 3600_000 });
  }
}
