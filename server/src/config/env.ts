import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Минимальный загрузчик .env без внешних зависимостей. Значения из
 * окружения процесса имеют приоритет над файлом. Файл ищется в cwd
 * (npm-скрипты воркспейса запускаются из server/).
 */
export function loadEnvFile(): void {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function str(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

function int(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function bool(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function csv(name: string): string[] {
  return [
    ...new Set(
      str(name)
        .split(",")
        .map((item) => item.trim())
        .filter((item) => /^\d{1,13}$/.test(item)),
    ),
  ].slice(0, 20);
}

/** Чтение переменных из .env проекта сайта (без изменения process.env). */
function websiteEnv(): Map<string, string> {
  const values = new Map<string, string>();
  const path = resolve(
    process.cwd(),
    str("BUNKER_WEBROOT", "../../Bunker_WebSite"),
    ".env",
  );
  if (!existsSync(path)) return values;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    values.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  return values;
}

export const config = {
  get port(): number {
    return int("PORT", 3008);
  },
  /** Бот мини-приложения: диалоги с клиентами (создаётся во @BotFather). */
  get telegramBotToken(): string {
    return str("TELEGRAM_BOT_TOKEN");
  },
  get telegramWebhookSecret(): string {
    return str("TELEGRAM_WEBHOOK_SECRET");
  },
  get telegramPolling(): boolean {
    return bool("TELEGRAM_POLLING", false);
  },
  /** Polling для бота сайта (кнопки заявок); на проде — вебхук. */
  get staffPolling(): boolean {
    return bool("TELEGRAM_STAFF_POLLING", true);
  },
  get initDataTtlHours(): number {
    return int("TELEGRAM_INITDATA_TTL_HOURS", 24);
  },
  /**
   * Бот заявок сайта Бункера: сотрудникам в него приходят и заявки с
   * сайта, и заявки из мини-приложения — один канал обработки. По
   * умолчанию берётся TELEGRAM_BOT_TOKEN из .env проекта сайта.
   * NUXT_TELEGRAM_BOT_TOKEN принадлежит отдельному боту партнёрства.
   */
  get staffBotToken(): string {
    return (
      str("TELEGRAM_STAFF_BOT_TOKEN") ||
      websiteEnv().get("TELEGRAM_BOT_TOKEN") ||
      ""
    );
  },
  /** chat_id ответственных сотрудников (по умолчанию — как на сайте). */
  get telegramStaffChatIds(): string[] {
    const own = csv("TELEGRAM_STAFF_CHAT_IDS");
    if (own.length > 0) return own;
    const website =
      websiteEnv()
        .get("TELEGRAM_RESERVATION_CHAT_IDS")
        ?.split(",")
        .map((item) => item.trim())
        .filter((item) => /^\d{1,13}$/.test(item)) ?? [];
    return [...new Set(website)].slice(0, 20);
  },
  get jwtSecret(): string {
    return str("JWT_SECRET", "bunker-miniapp-dev-secret-change-me");
  },
  /**
   * Секрет полноцепочечных проверок монитор-бота (MonitorBot на myserver):
   * заявки с заголовком x-monitor-secret == MONITOR_SECRET создаются, но
   * не рассылаются сотрудникам (мандат владельца 05.11.2026 — тесты не
   * должны шуметь в бизнес-ботах). Пустая строка — пометки не принимаются.
   */
  get monitorSecret(): string {
    return str("MONITOR_SECRET");
  },
  get devMode(): boolean {
    return bool("DEV_MODE", false);
  },
  get webappUrl(): string {
    return str("WEBAPP_URL");
  },
  get webroot(): string {
    return str("BUNKER_WEBROOT", "../../Bunker_WebSite");
  },
  get reservationsDataDir(): string {
    return str("RESERVATIONS_DATA_DIR", ".data");
  },
  /** Общий с сайтом счётчик дневных номеров заявок. */
  get reservationDailyCounterPath(): string {
    const explicit = str("RESERVATION_DAILY_COUNTER_PATH");
    if (explicit) return resolve(process.cwd(), explicit);
    const websiteDataDir =
      websiteEnv().get("RESERVATION_DATA_DIR") || ".data/reservations";
    return resolve(
      process.cwd(),
      str("BUNKER_WEBROOT", "../../Bunker_WebSite"),
      websiteDataDir,
      "daily-counter.json",
    );
  },
  /**
   * Токен МойСклад из .env проекта сайта — только серверное окружение,
   * для загрузки фотографий товаров (как это делает сайт). В клиент
   * и логи не попадает.
   */
  get moyskladToken(): string {
    return str("MOYSKLAD_TOKEN") || websiteEnv().get("NUXT_MOYSKLAD_TOKEN") || "";
  },
  /** Каталог дискового кеша фотографий (относительно server/). */
  get imagesCacheDir(): string {
    return str("IMAGES_CACHE_DIR", ".cache/product-images");
  },
  /**
   * Программа лояльности (Loyalty): служебные вызовы бота — статус карты
   * и привязка по нативному контакту Telegram. Витрины бонусов в боте по-прежнему нет (решение
   * владелицы 11.11.2026): привязка нужна только для доставки кодов
   * подтверждения списаний. Не настроено — пункт меню не показывается,
   * бот работает как раньше.
   */
  get loyaltyTenantSlug(): string {
    return str("LOYALTY_TENANT_SLUG", "bunker");
  },
  get loyaltyApiUrl(): string {
    return str("LOYALTY_API_URL").replace(/\/+$/, "");
  },
  /** Сервис-токен сети для Loyalty (X-Service-Token); по умолчанию — из .env сайта. */
  get loyaltyServiceToken(): string {
    return (
      str("LOYALTY_SERVICE_TOKEN") ||
      websiteEnv().get("WEBSITE_API_TOKEN_BUNKER") ||
      ""
    );
  },
  /**
   * Двухфакторная аутентификация сайта (решение владельца 30.11.2026):
   * /start link-<токен> и login-/recover-<nonce> из deep-link сайта
   * передаются на https://<сайт>/api/internal/telegram/*. Секрет ДОЛЖЕН
   * совпадать с TELEGRAM_LINK_SECRET в .env сайта; не задан — deep-link
   * отвечает пользователю, что привязка временно недоступна.
   */
  get telegramLinkSecret(): string {
    return str("TELEGRAM_LINK_SECRET");
  },
  /**
   * Базовый URL сайта для внутренних вызовов. Приложение сайта с
   * миграции 29.11.2026 живёт на web.бункер-табак.рф (apex — лендинг),
   * поэтому дефолт — web.-хост.
   */
  get siteApiUrl(): string {
    return str(
      "BUNKER_SITE_API_URL",
      "https://web.xn----8sbabcv8afu6axg.xn--p1ai",
    ).replace(/\/+$/, "");
  },
} as const;
