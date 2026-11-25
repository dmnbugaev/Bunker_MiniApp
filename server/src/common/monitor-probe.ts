import { timingSafeEqual } from "node:crypto";
import { config } from "../config/env";

/**
 * Пометка полноцепочечных проверок монитор-бота: заголовок
 * x-monitor-secret, равный MONITOR_SECRET сервера. Такая заявка создаётся
 * и сохраняется, но уведомления сотрудникам и клиенту не отправляются
 * (мандат владельца 05.11.2026 — тесты не должны шуметь в бизнес-ботах).
 * Секрет известен только серверу и монитор-боту; сравнение агностично
 * по времени.
 */
export function isMonitorProbe(headerValue: string | undefined): boolean {
  const expected = config.monitorSecret;
  const provided = headerValue?.trim() ?? "";
  if (!expected || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}
