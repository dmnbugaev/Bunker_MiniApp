import { api } from "@/api/client";

/**
 * Аналитика событий: fire-and-forget POST /api/events (сервер пишет в
 * журнал). Ошибки и лимиты глушатся — метрики не должны мешать UI.
 */
const ALLOWED = /^[a-z][a-z0-9_]{1,39}$/;

export function track(
  name: string,
  payload?: Record<string, string | number | boolean | null>,
): void {
  if (!ALLOWED.test(name)) return;
  void api("api/events", {
    method: "POST",
    body: JSON.stringify({ name, payload: payload ?? null }),
  }).catch(() => undefined);
}
