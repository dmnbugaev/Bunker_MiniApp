import { Injectable } from "@nestjs/common";

interface Bucket {
  hits: number[];
}

/**
 * Простой rate limit в памяти процесса — тот же паттерн, что на сайте
 * «Бункера». Для нескольких реплик нужен общий лимитер на прокси.
 */
@Injectable()
export class RateLimitService {
  private readonly buckets = new Map<string, Bucket>();
  private readonly timer: NodeJS.Timeout | null = null;

  constructor() {
    const timer = setInterval(() => this.cleanup(), 60_000);
    timer.unref?.();
    this.timer = timer;
  }

  /** true, если запрос в рамках лимита и засчитан. */
  hit(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const bucket = this.buckets.get(key) ?? { hits: [] };
    bucket.hits = bucket.hits.filter((time) => now - time < windowMs);
    if (bucket.hits.length >= limit) {
      this.buckets.set(key, bucket);
      return false;
    }
    bucket.hits.push(now);
    this.buckets.set(key, bucket);
    return true;
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, bucket] of this.buckets) {
      const alive = bucket.hits.filter((time) => now - time < 15 * 60_000);
      if (alive.length === 0) this.buckets.delete(key);
      else bucket.hits = alive;
    }
  }
}
