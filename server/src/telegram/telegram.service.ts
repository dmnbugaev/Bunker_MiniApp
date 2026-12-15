import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Subject } from "rxjs";
import { Agent, request as httpsRequest } from "node:https";
import { TLSSocket } from "node:tls";

export interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  web_app?: { url: string };
  url?: string;
}

export interface TelegramBotUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: TelegramBotUser;
    chat: { id: number; type: string };
    text?: string;
    /** Контакт, приложенный вручную; user_id есть только у своего контакта. */
    contact?: { phone_number: string; first_name?: string; user_id?: number };
  };
  callback_query?: {
    id: string;
    from: TelegramBotUser;
    data?: string;
    message?: {
      message_id: number;
      chat: { id: number };
      text?: string;
    };
  };
}

export interface TelegramClientOptions {
  /** Имя для логов, например «user-bot». */
  name: string;
  token: string;
  /** Long polling getUpdates (dev или приём кнопок без вебхука). */
  polling: boolean;
  allowedUpdates?: string[];
}

export interface SendResult {
  ok: boolean;
  description?: string;
}

const API_TIMEOUT_MS = 12_000;
const POLL_TIMEOUT_S = 25;
const POLL_RETRY_MS = 3000;
/**
 * Канал до api.telegram.org (SSH-туннель через myserver) теряет около
 * половины НОВЫХ TCP-соединений: рукопожатие виснет до 20+ секунд
 * (замер 09.11.2026: новое соединение — 0.2 с или стопор; тёплое
 * соединение — стабильно 50–60 мс). Поэтому транспорт работает на
 * постоянных keep-alive сокетах, дешёвый getMe-«пинг» держит их
 * тёплыми, а зависшее рукопожатие рвётся быстро и пробует снова.
 */
const KEEPALIVE_PING_MS = 20_000;
const CONNECT_STALL_MS = 3500;
const CONNECT_ATTEMPTS = 4;
/** Повтор отложенных сообщений (туннель к Telegram бывает нестабилен). */
const QUEUE_RETRY_MS = 20_000;
const QUEUE_MAX_ATTEMPTS = 180; // ~1 час попыток
const QUEUE_MAX_SIZE = 200;

interface QueuedMessage {
  chatId: number | string;
  text: string;
  keyboard?: InlineKeyboardButton[][];
  /** Reply-клавиатура и её снятие сохраняются для повтора из очереди. */
  replyKeyboard?: Array<Array<{ text: string; request_contact?: boolean }>>;
  removeKeyboard?: boolean;
  parseMode?: boolean;
  attempts: number;
}

/**
 * Тонкий клиент Telegram Bot API на глобальном fetch — без SDK.
 * Создаётся по одному экземпляру на бота (см. TelegramModule):
 * бот приложения (диалоги с клиентами) и бот заявок сайта (уведомления
 * сотрудникам). Входящие апдейты публикуются в updates$; бот-логика
 * подписывается отдельно — без циклических зависимостей. Ошибки
 * Telegram не бросаются исключениями: токен и тексты в логи не попадают.
 */
@Injectable()
export class TelegramService implements OnModuleDestroy {
  readonly logger: Logger;
  readonly updates$ = new Subject<TelegramUpdate>();
  private pollAbort: AbortController | null = null;
  private pollOffset: number | undefined;
  private pollStopped = false;
  private started = false;
  /** Постоянные сокеты к api.telegram.org — без нового соединения на каждый запрос. */
  private readonly agent = new Agent({
    keepAlive: true,
    keepAliveMsecs: 15_000,
    maxSockets: 4,
    maxFreeSockets: 2,
  });
  /** Сокеты, прошедшие рукопожатие: для них сторожевой таймер не нужен. */
  private readonly warmSockets = new WeakSet<TLSSocket>();
  private keepAliveTimer: NodeJS.Timeout | null = null;

  constructor(readonly options: TelegramClientOptions) {
    this.logger = new Logger(`Telegram:${options.name}`);
  }

  /** Запуск после создания (вызывается фабрикой провайдера). */
  start(): this {
    if (this.started) return this;
    this.started = true;
    if (!this.options.token) {
      this.logger.warn("Токен не задан — бот отключён");
      return this;
    }
    this.startQueue();
    this.startKeepAlive();
    void this.getMe().then((me) => {
      if (me.ok && me.result?.username) {
        this.logger.log(`Подключён бот @${me.result.username}`);
      } else if (me.error_code !== 401) {
        this.logger.warn(`getMe: ${me.description}`);
      }
    });
    if (this.options.polling) void this.startPolling();
    return this;
  }

  stop(): void {
    this.pollStopped = true;
    this.pollAbort?.abort();
    if (this.queueTimer) clearInterval(this.queueTimer);
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.agent.destroy();
    this.updates$.complete();
  }

  /**
   * Пинг раз в 20 с: тёплый сокет живёт неделями, а новое соединение
   * рискует зависнуть на ~20 с. getMe дешёвый и держит сокет в пуле,
   * чтобы sendMessage пользователя всегда уходил по тёплому пути.
   */
  private startKeepAlive(): void {
    if (this.keepAliveTimer) return;
    const timer = setInterval(() => {
      // call() с повторами: переиспользованный сокет может быть уже
      // закрыт сервером (гонка ECONNRESET) — повтор на свежем лечит.
      void this.call<TelegramBotUser>("getMe", {}).then((result) => {
        if (!result.ok && result.description !== "no token") {
          this.logger.warn(`keep-alive getMe: ${result.description}`);
        }
      });
    }, KEEPALIVE_PING_MS);
    timer.unref?.();
    this.keepAliveTimer = timer;
  }

  onModuleDestroy(): void {
    this.stop();
  }

  /** Единая точка приёма апдейтов: вебхук и long polling. */
  dispatch(update: TelegramUpdate): void {
    this.updates$.next(update);
  }

  private async call<T>(
    method: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<TelegramResponse<T>> {
    if (!this.options.token) return { ok: false, description: "no token" };
    // Короткие повторы на сетевых сбоях: канал к Telegram (штатно —
    // SSH-туннель через myserver) бывает нестабилен секунды.
    const attempts = method === "getUpdates" ? 1 : 3;
    let response: TelegramResponse<T> = { ok: false, description: "no attempt" };
    for (let attempt = 1; attempt <= attempts; attempt++) {
      response = await this.request<T>(method, payload, signal);
      if (response.ok || !isNetworkFailure(response.description)) break;
      if (attempt < attempts) await delay(attempt * 1500);
    }
    return response;
  }

  private async request<T>(
    method: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<TelegramResponse<T>> {
    let last: TelegramResponse<T> = { ok: false, description: "no attempt" };
    for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
      last = await this.requestOnce<T>(method, payload, signal);
      // Зависшее рукопожатие рвётся сторожем и повторяется сразу на
      // свежем сокете — без пауз, шанс прорыва растёт с каждой попыткой.
      if (last.ok || last.description !== "connect stall") return last;
    }
    return last;
  }

  private requestOnce<T>(
    method: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<TelegramResponse<T>> {
    return new Promise((resolve) => {
      const body = JSON.stringify(payload);
      const request = httpsRequest(
        {
          hostname: "api.telegram.org",
          path: `/bot${this.options.token}/${method}`,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          agent: this.agent,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            if (response.socket instanceof TLSSocket) {
              this.warmSockets.add(response.socket);
            }
            try {
              resolve(
                JSON.parse(Buffer.concat(chunks).toString("utf8")) as TelegramResponse<T>,
              );
            } catch {
              resolve({ ok: false, description: "invalid json" });
            }
          });
        },
      );
      // Таймаут бездействия: обычным вызовам — 12 с; long-poll штатно
      // молчит до 25 с в ожидании апдейтов, ему даём запас и заодно
      // страховку от тихо умершего канала туннеля.
      const idleTimeoutMs =
        method === "getUpdates" ? POLL_TIMEOUT_S * 1000 + 10_000 : API_TIMEOUT_MS;
      request.setTimeout(idleTimeoutMs, () => {
        request.destroy(new Error("TimeoutError"));
      });
      request.on("error", (error: NodeJS.ErrnoException) => {
        const sentinel = ["connect stall", "TimeoutError", "AbortError"];
        resolve({
          ok: false,
          description: sentinel.includes(error.message)
            ? error.message
            : (error.code ?? error.name ?? "network error"),
        });
      });
      signal?.addEventListener(
        "abort",
        () => request.destroy(new Error("AbortError")),
        { once: true },
      );
      // Сторож нового сокета: если за 3.5 с не прошло TLS-рукопожатие —
      // канал завис, рвём и пробуем снова (тёплые сокеты не задействованы).
      request.on("socket", (socket) => {
        if (!(socket instanceof TLSSocket)) return;
        if (this.warmSockets.has(socket) || socket.authorized) return;
        const watchdog = setTimeout(() => {
          if (!socket.destroyed && !socket.authorized) {
            socket.destroy();
            request.destroy(new Error("connect stall"));
          }
        }, CONNECT_STALL_MS);
        const done = () => clearTimeout(watchdog);
        socket.once("secureConnect", done);
        socket.once("close", done);
        request.once("close", done);
      });
      request.end(body);
    });
  }

  async sendMessage(
    chatId: number | string,
    text: string,
    options: {
      keyboard?: InlineKeyboardButton[][];
      /** Reply-клавиатура (например, request_contact для шаринга номера). */
      replyKeyboard?: Array<Array<{ text: string; request_contact?: boolean }>>;
      /** Убрать reply-клавиатуру после завершения сценария. */
      removeKeyboard?: boolean;
      disablePreview?: boolean;
      /** HTML-разметка: текст обязан пройти через escapeHtml. */
      parseMode?: boolean;
    } = {},
  ): Promise<boolean> {
    return (await this.sendMessageDetailed(chatId, text, options)).ok;
  }

  async sendMessageDetailed(
    chatId: number | string,
    text: string,
    options: {
      keyboard?: InlineKeyboardButton[][];
      replyKeyboard?: Array<Array<{ text: string; request_contact?: boolean }>>;
      removeKeyboard?: boolean;
      disablePreview?: boolean;
      parseMode?: boolean;
    } = {},
  ): Promise<SendResult> {
    const replyMarkup = buildReplyMarkup(options);
    const result = await this.call<true>("sendMessage", {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: options.disablePreview ?? true },
      ...(options.parseMode ? { parse_mode: "HTML" } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (result.ok) return { ok: true };
    this.logger.warn(
      `sendMessage не доставлен в чат ${chatId}: ${result.description}`,
    );
    // Сетевой сбой — ставим в отложенную очередь: дойдёт, когда канал
    // до Telegram восстановится (туннель мигает минутами).
    if (isNetworkFailure(result.description) && this.queue.length < QUEUE_MAX_SIZE) {
      this.queue.push({
        chatId,
        text,
        keyboard: options.keyboard,
        replyKeyboard: options.replyKeyboard,
        removeKeyboard: options.removeKeyboard,
        parseMode: options.parseMode,
        attempts: 0,
      });
    }
    return { ok: false, description: result.description };
  }

  /**
   * Правка текста и кнопок существующего сообщения — навигация меню
   * «на месте», без потока новых сообщений. false, если сообщение
   * недоступно (старое, удалено) — вызывающий код шлёт новое.
   */
  async editMessageText(
    chatId: number | string,
    messageId: number,
    text: string,
    options: {
      keyboard?: InlineKeyboardButton[][];
      parseMode?: boolean;
    } = {},
  ): Promise<boolean> {
    const result = await this.call<true>("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      ...(options.parseMode ? { parse_mode: "HTML" } : {}),
      ...(options.keyboard
        ? { reply_markup: { inline_keyboard: options.keyboard } }
        : {}),
    });
    // «message is not modified» — тоже успех: содержимое совпадает.
    return result.ok || String(result.description ?? "").includes("not modified");
  }

  private readonly queue: QueuedMessage[] = [];
  private queueTimer: NodeJS.Timeout | null = null;

  private startQueue(): void {
    if (this.queueTimer) return;
    const timer = setInterval(() => void this.flushQueue(), QUEUE_RETRY_MS);
    timer.unref?.();
    this.queueTimer = timer;
  }

  private async flushQueue(): Promise<void> {
    const pending = [...this.queue];
    if (pending.length === 0) return;
    for (const message of pending) {
      const index = this.queue.indexOf(message);
      if (index < 0) continue;
      message.attempts += 1;
      if (message.attempts > QUEUE_MAX_ATTEMPTS) {
        this.queue.splice(index, 1);
        continue;
      }
      const replyMarkup = buildReplyMarkup(message);
      const result = await this.call<true>("sendMessage", {
        chat_id: message.chatId,
        text: message.text,
        link_preview_options: { is_disabled: true },
        ...(message.parseMode ? { parse_mode: "HTML" } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (result.ok || !isNetworkFailure(result.description)) {
        // Доставлено (или уже неактуально — чат удалён и т.п.).
        this.queue.splice(index, 1);
        if (result.ok) {
          this.logger.log(
            `Отложенное сообщение доставлено в чат ${message.chatId} (попытка ${message.attempts})`,
          );
        }
      }
    }
  }

  async answerCallbackQuery(
    callbackQueryId: string,
    text?: string,
  ): Promise<boolean> {
    const result = await this.call<true>("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
    return result.ok;
  }

  async getMe(): Promise<TelegramResponse<TelegramBotUser>> {
    return this.call<TelegramBotUser>("getMe", {});
  }

  private async startPolling(): Promise<void> {
    this.logger.log("Запущен long polling getUpdates");
    while (!this.pollStopped) {
      this.pollAbort = new AbortController();
      const response = await this.call<TelegramUpdate[]>(
        "getUpdates",
        {
          timeout: POLL_TIMEOUT_S,
          allowed_updates: this.options.allowedUpdates ?? [
            "message",
            "callback_query",
          ],
          ...(this.pollOffset !== undefined ? { offset: this.pollOffset } : {}),
        },
        this.pollAbort.signal,
      );
      if (this.pollStopped) return;
      if (!response.ok) {
        if (response.error_code === 409) {
          this.logger.error(
            "getUpdates: конфликт с активным вебхуком этого бота — polling остановлен. Удалите вебхук (bot:setup -- --reset) или выключите polling.",
          );
          return;
        }
        this.logger.warn(`getUpdates: ${response.description}; повтор через ${POLL_RETRY_MS / 1000}с`);
        await delay(POLL_RETRY_MS);
        continue;
      }
      for (const update of response.result ?? []) {
        this.pollOffset = update.update_id + 1;
        this.dispatch(update);
      }
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** reply_markup для sendMessage: reply-клавиатура важнее снятия, снятие — inline. */
function buildReplyMarkup(options: {
  keyboard?: InlineKeyboardButton[][];
  replyKeyboard?: Array<Array<{ text: string; request_contact?: boolean }>>;
  removeKeyboard?: boolean;
}): Record<string, unknown> | undefined {
  if (options.replyKeyboard) {
    return {
      keyboard: options.replyKeyboard,
      resize_keyboard: true,
      one_time_keyboard: true,
    };
  }
  if (options.removeKeyboard) return { remove_keyboard: true };
  if (options.keyboard) return { inline_keyboard: options.keyboard };
  return undefined;
}

/** Сетевой уровень (таймаут/сброс/DNS/зависшее рукопожатие) — повтор уместен. */
function isNetworkFailure(description: string | undefined): boolean {
  return [
    "TypeError",
    "TimeoutError",
    "AbortError",
    "invalid json",
    "network error",
    "connect stall",
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
  ].includes(String(description ?? ""));
}
