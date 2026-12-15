import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { Subscription } from "rxjs";
import type {
  InlineKeyboardButton,
  TelegramUpdate,
} from "../telegram/telegram.service";
import type { TelegramClient } from "../telegram/telegram-tokens";
import { STAFF_TELEGRAM, USER_TELEGRAM } from "../telegram/telegram-tokens";
import { ReservationsService } from "../reservations/reservations.service";
import { buildUserOrdersList } from "../reservations/reservations.telegram";
import { CatalogService } from "../catalog/catalog.service";
import { config } from "../config/env";
import { plain } from "../common/phone";
import { escapeHtml } from "../common/markup";
import type { StaffAction } from "../reservations/reservations.types";
import { LoyaltyApiService } from "./loyalty-api.service";

const STAFF_ACTIONS: ReadonlySet<string> = new Set<StaffAction>([
  "ready",
  "completed",
  "rejected",
]);

/** Экраны бота: каждый — текст + кнопки, навигация правкой сообщения. */
type Screen = "start" | "new" | "orders" | "stores" | "help" | "card";

/** Ждём свой контакт для привязки карты: chatId → до какого времени. */
const CARD_CONTACT_WAIT_MS = 10 * 60 * 1000;

interface RenderedScreen {
  text: string;
  keyboard: InlineKeyboardButton[][];
  /** Тексты с разметкой отправляются как HTML. */
  parseMode?: boolean;
}

/** Строка для HTML-сообщения: чистка управляющих символов + экранирование. */
function esc(value: string): string {
  return escapeHtml(plain(value));
}

/**
 * Логика бота приложения «Бункер» — витрина и диалог с клиентами.
 * Управление полностью кнопочное: сквозное меню (каталог, новинки,
 * заявки, магазины) доступно из любого экрана; нажатия кнопок
 * меню правят то же сообщение, не засоряя чат. Кнопки статусов заявок
 * приходят от бота сайта (STAFF_TELEGRAM) и обрабатываются здесь же.
 *
 * Акции/бонусы в боте сознательно не показываются (решение владелицы
 * 11.11.2026): их витрина — личный кабинет на сайте и касса (в самом
 * мини-приложении раздела бонусов нет). Рассылка бонусов подписчикам
 * также не переносится: активное
 * продвижение никотинсодержащей продукции ограничено 38-ФЗ ст. 7
 * (см. README, раздел «Правовая модель»); решение о подписке — за
 * владельцем сети.
 *
 * Карта лояльности — служебный блок, витриной не является: статус
 * привязки и привязка шарингом своего номера (request_contact); без
 * неё коды подтверждения списаний бонусов участнику не доставить.
 */
@Injectable()
export class UpdatesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UpdatesService.name);
  private subscriptions: Subscription[] = [];
  /** Чаты, в которых ждём свой контакт для привязки карты. */
  private readonly awaitingCardContact = new Map<number, number>();

  constructor(
    @Inject(USER_TELEGRAM) private readonly bot: TelegramClient,
    @Inject(STAFF_TELEGRAM) private readonly staffBot: TelegramClient,
    private readonly reservations: ReservationsService,
    private readonly catalog: CatalogService,
    private readonly loyalty: LoyaltyApiService,
  ) {}

  onModuleInit(): void {
    this.subscriptions.push(
      this.bot.updates$.subscribe({
        next: (update) => void this.handleUserUpdate(update),
        error: (error) => this.logStreamError(error),
      }),
      this.staffBot.updates$.subscribe({
        next: (update) => void this.handleStaffUpdate(update),
        error: (error) => this.logStreamError(error),
      }),
    );
  }

  onModuleDestroy(): void {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
  }

  private logStreamError(error: unknown): void {
    this.logger.error(
      `Ошибка потока апдейтов: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  private async handleUserUpdate(update: TelegramUpdate): Promise<void> {
    try {
      if (update.callback_query) {
        await this.handleUserCallback(update.callback_query);
        return;
      }
      const message = update.message;
      if (!message || !message.from) return;
      if (message.contact) {
        await this.handleContactMessage(message);
        return;
      }
      if (!message.text) return;
      await this.handleMessage(message.chat.id, message.from.id, message.from.username, message.from.first_name, message.text);
    } catch (error) {
      this.logger.error(
        `Ошибка обработки апдейта ${update.update_id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async handleStaffUpdate(update: TelegramUpdate): Promise<void> {
    try {
      const callback = update.callback_query;
      if (callback?.data?.startsWith("res:")) {
        await this.handleStaffCallback(callback);
      }
    } catch (error) {
      this.logger.error(
        `Ошибка обработки апдейта ${update.update_id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // ---------------------------------------------------------------- Команды

  /** Ожидание контакта для сценария сайта: chatId → цель и nonce. */
  private readonly authContactWait = new Map<
    number,
    { purpose: "login" | "recover"; nonce: string; expiresAt: number }
  >();
  private static readonly AUTH_CONTACT_TTL_MS = 15 * 60 * 1000;

  /**
   * /start login-<nonce> | recover-<nonce>: запоминаем ожидание и
   * показываем нативную кнопку «Поделиться номером» (request_contact).
   * Сам контакт обрабатывает takeAuthContact.
   */
  private async handleAuthContactRequest(
    chatId: number,
    payload: string,
  ): Promise<void> {
    const dash = payload.indexOf("-");
    const purpose = payload.slice(0, dash) as "login" | "recover";
    const nonce = payload.slice(dash + 1);
    if (
      (purpose !== "login" && purpose !== "recover") ||
      !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)
    ) {
      await this.bot.sendMessage(
        chatId,
        "Не понял ссылку. Начните заново на сайте.",
      );
      return;
    }
    // Старт сценария сайта отменяет ожидание контакта карты (и наоборот
    // при нажатии «Привязать карту») — контакт не попадает не в тот сценарий.
    this.awaitingCardContact.delete(chatId);
    this.authContactWait.set(chatId, {
      purpose,
      nonce,
      expiresAt: Date.now() + UpdatesService.AUTH_CONTACT_TTL_MS,
    });
    await this.bot.sendMessage(
      chatId,
      purpose === "login"
        ? "Нажмите кнопку, чтобы подтвердить вход через этот Telegram, — код придёт в этот чат."
        : "Нажмите кнопку, чтобы подтвердить сброс пароля, — код придёт в этот чат.",
      {
        replyKeyboard: [
          [{ text: "📱 Поделиться номером", request_contact: true }],
        ],
      },
    );
  }

  /**
   * Контакт из чата. Свой (user_id совпадает с отправителем): сначала
   * сценарий входа/восстановления сайта (2FA), затем — привязка карты
   * Лоя при активном ожидании. Чужой контакт при ожидании карты
   * отклоняется; вне активных сценариев контакт игнорируется — карта
   * не создаётся.
   */
  private async handleContactMessage(
    message: NonNullable<TelegramUpdate["message"]>,
  ): Promise<void> {
    const contact = message.contact;
    const from = message.from;
    if (!contact || !from) return;
    const chatId = message.chat.id;
    if (contact.user_id === from.id) {
      const authContactTaken = await this.takeAuthContact(
        chatId,
        from.username,
        from.first_name,
        contact.phone_number,
      );
      if (authContactTaken) return;
      if (this.cardContactWaitActive(chatId)) {
        await this.handleCardContact(
          chatId,
          from.id,
          contact.user_id,
          from.username,
          contact.phone_number,
        );
      }
      return;
    }
    if (this.cardContactWaitActive(chatId)) {
      await this.bot.sendMessage(
        chatId,
        "Нужен именно ваш номер: нажмите кнопку «Поделиться номером» — чужой контакт не подойдёт.",
      );
    }
  }

  /**
   * Контакт от пользователя при активном ожидании: номер передаётся на
   * сайт (/api/internal/telegram/contact), ответ показывается как есть,
   * reply-клавиатура убирается. false — ожидания нет (прочие сценарии).
   */
  private async takeAuthContact(
    chatId: number,
    username: string | undefined,
    firstName: string | undefined,
    phone: string,
  ): Promise<boolean> {
    const wait = this.authContactWait.get(chatId);
    if (!wait) return false;
    this.authContactWait.delete(chatId);
    if (wait.expiresAt <= Date.now()) {
      await this.bot.sendMessage(
        chatId,
        "Время на подтверждение истекло — начните заново на сайте.",
        { removeKeyboard: true },
      );
      return true;
    }
    const secret = config.telegramLinkSecret;
    if (!secret) {
      await this.bot.sendMessage(
        chatId,
        "Подтверждение входа временно недоступно — попробуйте позже.",
        { removeKeyboard: true },
      );
      return true;
    }
    try {
      const response = await fetch(
        `${config.siteApiUrl}/api/internal/telegram/contact`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-service-token": secret,
          },
          body: JSON.stringify({
            purpose: wait.purpose,
            nonce: wait.nonce,
            chatId: String(chatId),
            phone,
            username: username ?? "",
            firstName: firstName ?? "",
          }),
          signal: AbortSignal.timeout(15000),
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      const message =
        payload?.message ??
        (response.ok ? "Готово — вернитесь на сайт." : "Не получилось — попробуйте ещё раз.");
      await this.bot.sendMessage(chatId, message, {
        removeKeyboard: true,
      });
    } catch (error) {
      this.logger.error(
        `Передача контакта сайту не прошла: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.bot.sendMessage(
        chatId,
        "Сайт не ответил — начните заново на сайте.",
        { removeKeyboard: true },
      );
    }
    return true;
  }

  /**
   * Подтверждение deep-link сайта: токен из /start link-<токен> передаётся
   * на сайт (/api/internal/telegram/link) с общим секретом
   * TELEGRAM_LINK_SECRET; сайт привязывает chat_id к аккаунту и возвращает
   * текст для пользователя. Сайт отправляет коды входа в этот чат сам
   * (sendMessage тем же токеном бота) — здесь только подтверждение.
   */
  private async handleAuthLink(
    chatId: number,
    username: string | undefined,
    firstName: string | undefined,
    token: string,
  ): Promise<void> {
    // Deep-link сайта отменяет прочие сценарии контакта: ожидания карты
    // и login/recover сбрасываются. Если в чате висела reply-клавиатура
    // request_contact — снимаем её этим же ответным сообщением (тогда
    // inline-меню в нём не помещается — Bot API допускает один markup).
    const staleReplyKeyboard =
      this.awaitingCardContact.delete(chatId) ||
      this.authContactWait.delete(chatId);
    const keyboard = {
      keyboard: this.menuKeyboard(),
      ...(staleReplyKeyboard ? { removeKeyboard: true } : {}),
    };
    const secret = config.telegramLinkSecret;
    if (!secret) {
      await this.bot.sendMessage(
        chatId,
        "Привязка аккаунта временно недоступна — попробуйте позже.",
        keyboard,
      );
      return;
    }
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
      await this.bot.sendMessage(
        chatId,
        "Не понял ссылку. Запросите привязку заново на сайте.",
        keyboard,
      );
      return;
    }
    try {
      const response = await fetch(
        `${config.siteApiUrl}/api/internal/telegram/link`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-service-token": secret,
          },
          body: JSON.stringify({
            code: token,
            chatId: String(chatId),
            username: username ?? "",
            firstName: firstName ?? "",
          }),
          signal: AbortSignal.timeout(15000),
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      const message =
        payload?.message ??
        (response.ok
          ? "Готово — вернитесь на сайт."
          : "Сайт не смог обработать привязку — попробуйте позже.");
      await this.bot.sendMessage(chatId, message, keyboard);
    } catch (error) {
      this.logger.error(
        `Привязка Telegram не прошла: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.bot.sendMessage(
        chatId,
        "Сайт не ответил — попробуйте привязать ещё раз через минуту.",
        keyboard,
      );
    }
  }

  private async handleMessage(
    chatId: number,
    fromId: number,
    username: string | undefined,
    firstName: string | undefined,
    text: string,
  ): Promise<void> {
    const trimmed = text.trim();
    // /start@bunker_app_bot → /start
    const [commandWord, payload] = trimmed.split(/\s+/);
    const command = (commandWord ?? "").split("@")[0].toLowerCase();

    // Deep-link сайта: t.me/bunker_app_bot?start=link-<токен> — привязка
    // Telegram к аккаунту сайта для кодов входа/восстановления
    // (двухфакторная аутентификация, решение владельца 30.11.2026).
    if (command === "/start" && payload?.startsWith("link-")) {
      await this.handleAuthLink(chatId, username, firstName, payload.slice(5));
      return;
    }
    // start=login-<nonce> / recover-<nonce> — шаринг номера кнопкой
    // request_contact: номер уходит сайту, код (входа/сброса) приходит
    // в этот чат.
    if (
      command === "/start" &&
      (payload?.startsWith("login-") || payload?.startsWith("recover-"))
    ) {
      await this.handleAuthContactRequest(chatId, payload);
      return;
    }

    switch (command) {
      case "/start":
        await this.showScreen(chatId, fromId, "start", firstName);
        return;
      case "/help":
        await this.showScreen(chatId, fromId, "help");
        return;
      case "/new":
      case "/новинки":
        await this.showScreen(chatId, fromId, "new");
        return;
      case "/stores":
      case "/магазины":
        await this.showScreen(chatId, fromId, "stores");
        return;
      case "/orders":
      case "/order":
      case "/заявки":
        await this.showScreen(chatId, fromId, "orders");
        return;
      case "/card":
      case "/карта":
        await this.showScreen(chatId, fromId, "card");
        return;
      default:
        if (command.startsWith("/")) {
          const canceledCardWait = this.awaitingCardContact.delete(chatId);
          await this.bot.sendMessage(
            chatId,
            "Не знаю такую команду — пользуйтесь кнопками ниже 👇",
            {
              keyboard: this.menuKeyboard(),
              parseMode: false,
              // Отмена ожидания карты: снимаем reply-клавиатуру этим же
              // ответом (inline-меню тогда не помещается — один markup).
              ...(canceledCardWait ? { removeKeyboard: true } : {}),
            },
          );
          return;
        }
        if (this.cardContactWaitActive(chatId)) {
          await this.bot.sendMessage(
            chatId,
            [
              "Ручной ввод не нужен: нажмите кнопку «Поделиться номером»",
              "под полем сообщения. Любая кнопка меню отменяет привязку.",
            ].join("\n"),
          );
          return;
        }
        await this.bot.sendMessage(
          chatId,
          [
            "Я передаю сообщения сотрудникам только по заявкам на резерв 📝",
            "",
            "Каталог, цены и наличие — в приложении, кнопкой ниже.",
          ].join("\n"),
          { keyboard: this.menuKeyboard() },
        );
    }
  }

  // ------------------------------------------------------------ Привязка карты

  private cardContactWaitActive(chatId: number): boolean {
    const until = this.awaitingCardContact.get(chatId);
    if (until === undefined) return false;
    if (until <= Date.now()) {
      this.awaitingCardContact.delete(chatId);
      return false;
    }
    return true;
  }

  /**
   * Привязка карты по своему контакту из request_contact: в Loyalty
   * уходят telegramUserId, реальный user id контакта и номер. После
   * успеха reply-клавиатура убирается и показывается экран привязанной
   * карты; повторный шаринг завершается тем же экраном (already_bound).
   */
  private async handleCardContact(
    chatId: number,
    fromId: number,
    contactUserId: number,
    username: string | undefined,
    phone: string,
  ): Promise<void> {
    this.awaitingCardContact.delete(chatId);
    const outcome = await this.loyalty.registerContact(
      fromId,
      contactUserId,
      username,
      phone,
    );
    switch (outcome.kind) {
      case "created":
        await this.bot.sendMessage(
          chatId,
          "✅ Карта Лоя оформлена и привязана к этому Telegram — коды подтверждения списаний будут приходить сюда.",
          { removeKeyboard: true },
        );
        await this.showScreen(chatId, fromId, "card");
        return;
      case "linked_existing":
        await this.bot.sendMessage(
          chatId,
          "✅ Карта Лоя найдена по номеру и привязана к этому Telegram — коды подтверждения списаний будут приходить сюда.",
          { removeKeyboard: true },
        );
        await this.showScreen(chatId, fromId, "card");
        return;
      case "already_bound":
        await this.bot.sendMessage(
          chatId,
          "Карта уже привязана к этому Telegram.",
          { removeKeyboard: true },
        );
        await this.showScreen(chatId, fromId, "card");
        return;
      case "conflict":
        await this.bot.sendMessage(
          chatId,
          "Этот номер уже привязан к другому Telegram-аккаунту. Если это ваш номер — обратитесь на кассу.",
          { removeKeyboard: true },
        );
        return;
      case "rate_limited":
        await this.bot.sendMessage(
          chatId,
          "Слишком много попыток — попробуйте привязать карту позже.",
          { removeKeyboard: true },
        );
        return;
      case "invalid_contact":
        await this.bot.sendMessage(
          chatId,
          "Сервис не принял контакт — откройте «Карта Лоя» и нажмите «Поделиться номером» ещё раз.",
          { removeKeyboard: true },
        );
        return;
      case "error":
      default:
        await this.bot.sendMessage(
          chatId,
          "Сервис карты временно недоступен — попробуйте позже.",
          { removeKeyboard: true },
        );
    }
  }

  /** Отправка экрана новым сообщением (команды и вход в бот). */
  private async showScreen(
    chatId: number,
    userId: number,
    screen: Screen,
    firstName?: string,
  ): Promise<void> {
    const rendered = await this.renderScreen(screen, userId, firstName);
    await this.bot.sendMessage(chatId, rendered.text, {
      keyboard: rendered.keyboard,
      parseMode: rendered.parseMode,
    });
  }

  // ---------------------------------------------------------------- Экраны

  /**
   * Сквозное меню кнопок — из любого экрана бота. Web_app-кнопка в
   * сообщении ровно одна («Каталог»): переход в приложение не должен
   * дублироваться ни одной другой кнопкой этого же сообщения.
   */
  private menuKeyboard(): InlineKeyboardButton[][] {
    const rows: InlineKeyboardButton[][] = [];
    if (config.webappUrl) {
      rows.push([{ text: "🛍 Каталог", web_app: { url: config.webappUrl } }]);
    }
    rows.push([
      { text: "🆕 Новинки", callback_data: "menu:new" },
      { text: "📝 Мои заявки", callback_data: "menu:orders" },
    ]);
    rows.push([{ text: "🏪 Магазины", callback_data: "menu:stores" }]);
    if (this.loyalty.configured) {
      rows.push([{ text: "💳 Карта Лоя", callback_data: "menu:card" }]);
    }
    return rows;
  }

  private productRows(
    items: { name: string; slug: string }[],
    icon: string,
  ): InlineKeyboardButton[][] {
    if (!config.webappUrl) return [];
    return items.map((item) => [
      {
        text: `${icon} ${trimButton(item.name)}`,
        web_app: { url: `${config.webappUrl}#/product/${item.slug}` },
      },
    ]);
  }

  private async renderScreen(
    screen: Screen,
    userId: number,
    firstName?: string,
  ): Promise<RenderedScreen> {
    const meta = this.catalog.meta();

    switch (screen) {
      case "start": {
        const name = firstName ? `, ${plain(firstName)}` : "";
        const text = [
          `Привет${esc(name)}! 👋`,
          "",
          "<b>«Бункер» — сеть вейп-магазинов для ценителей пара и вкуса.</b>",
          `${meta.stores.length} ${plural(meta.stores.length, "точка", "точки", "точек")} — ${esc(joinCities(meta.cities.map((city) => city.name)))}.`,
          "",
          "В приложении:",
          "🛍 Каталог — цены и наличие по магазинам",
          "📝 Резерв — соберите список, и мы отложим его к вашему визиту",
          "🆕 Новинки — свежие поступления сети",
          "",
          "Статус заявки приходит прямо в этот чат.",
          ...(this.loyalty.configured
            ? [
                "",
                "<b>Карта Лоя за три шага</b>",
                "1) Откройте «💳 Карта Лоя» и нажмите «Привязать карту»",
                "2) Нажмите «Поделиться номером» — вводить ничего не нужно",
                "3) Готово — коды подтверждения списаний придут в этот чат",
              ]
            : []),
          "Продажа только в магазинах после проверки возраста · 18+",
        ].join("\n");
        const keyboard: InlineKeyboardButton[][] = [];
        if (config.webappUrl) {
          // Отдельной кнопки «Открыть каталог» не добавляем: меню ниже
          // уже начинается с «Каталог» — кнопка не должна дублироваться.
          // Витринная тройка: фото + наличие — сразу к карточке товара.
          const top = this.catalog.query({ limit: 3, sort: "popular" }).items;
          keyboard.push(...this.productRows(top, "🔥"));
        }
        keyboard.push(...this.menuKeyboard());
        return { text, keyboard, parseMode: true };
      }

      case "new": {
        const newest = this.catalog.query({ limit: 5, sort: "newest" }).items;
        if (newest.length === 0) {
          return {
            text: "🆕 Новинок пока нет — свежие поступления появятся здесь сразу после обновления каталога.",
            keyboard: this.menuKeyboard(),
            parseMode: true,
          };
        }
        const text = [
          "🆕 <b>Новинки каталога</b>",
          "",
          "Свежие поступления сети — цены и наличие в карточке товара:",
        ].join("\n");
        return {
          text,
          keyboard: [...this.productRows(newest, "•"), ...this.menuKeyboard()],
          parseMode: true,
        };
      }

      case "orders": {
        const items = await this.reservations.listForUser(userId, 10);
        const text = buildUserOrdersList(items);
        const keyboard: InlineKeyboardButton[][] = [];
        // Кнопка отмены под каждой активной заявкой.
        for (const reservation of items) {
          if (reservation.status !== "PENDING" && reservation.status !== "READY") {
            continue;
          }
          keyboard.push([
            {
              text: `🗑 Отменить ${reservation.publicId}`,
              callback_data: `resu:${reservation.publicId}:cancel`,
            },
          ]);
        }
        keyboard.push(...this.menuKeyboard());
        return { text, keyboard };
      }

      case "stores": {
        return { text: this.storesText(), keyboard: this.menuKeyboard(), parseMode: true };
      }

      case "card": {
        const status = await this.loyalty.cardStatus(userId);
        switch (status.kind) {
          case "bound": {
            const name = [status.lastName, status.firstName].filter(Boolean).join(" ");
            const text = [
              "💳 <b>Карта Лоя привязана</b>",
              name ? `Участник: ${esc(name)}` : "",
              `Телефон: ${esc(plain(status.phone))}`,
              "",
              "Коды подтверждения списания бонусов приходят в этот чат.",
              "Баланс и история — в личном кабинете на сайте и на кассе.",
            ]
              .filter(Boolean)
              .join("\n");
            return { text, keyboard: this.menuKeyboard(), parseMode: true };
          }
          case "not_bound": {
            const text = [
              "💳 <b>Карта Лоя</b>",
              "",
              "Бонусная карта пока не привязана к этому Telegram.",
              "Нажмите «Привязать карту», затем «Поделиться номером» —",
              "карта привяжется автоматически, касса не нужна.",
              "",
              "После привязки коды подтверждения списаний будут приходить сюда.",
            ].join("\n");
            return {
              text,
              keyboard: [
                [{ text: "💳 Привязать карту", callback_data: "loy:bind" }],
                ...this.menuKeyboard(),
              ],
              parseMode: true,
            };
          }
          case "unavailable":
          default:
            return {
              text:
                status.reason === "not-configured"
                  ? "Сервис карты подключается — скоро здесь появится привязка."
                  : "Не удалось получить статус карты — попробуйте позже.",
              keyboard: this.menuKeyboard(),
            };
        }
      }

      case "help":
      default: {
        const phone = meta.content.contacts.phone;
        const text = [
          "ℹ️ <b>Чем могу помочь</b>",
          "",
          "🛍 Каталог — все товары, цены и наличие",
          "🆕 Новинки — свежие поступления",
          "📝 Мои заявки — статусы и отмена",
          "🏪 Магазины — адреса точек",
          ...(this.loyalty.configured ? ["💳 Карта Лоя — привязка и коды подтверждения"] : []),
          "",
          "<b>Как сделать резерв</b>",
          "1) Откройте каталог и выберите магазин",
          "2) Добавьте товары в список",
          "3) Отправьте заявку — статус придёт в этот чат",
          "",
          ...(this.loyalty.configured
            ? [
                "<b>Как привязать Карту Лоя</b>",
                "1) «💳 Карта Лоя» → «Привязать карту»",
                "2) «Поделиться номером» — вводить ничего не нужно",
                "3) Готово — коды списаний приходят в этот чат",
                "",
              ]
            : []),
          ...(phone ? [`Вопросы по заказу: ${esc(phone)}`, ""] : []),
          "Продажа, проверка возраста и оплата — только в магазине · 18+",
        ].join("\n");
        return { text, keyboard: this.menuKeyboard(), parseMode: true };
      }
    }
  }

  /** Адреса точек по городам (часы у сети общие). */
  private storesText(): string {
    const meta = this.catalog.meta();
    const lines = ["🏪 <b>Магазины сети «Бункер»</b>", ""];
    for (const city of meta.cities) {
      const stores = meta.stores.filter((store) => store.cityId === city.id);
      if (stores.length === 0) continue;
      lines.push(`<b>${esc(city.name)}</b>`);
      for (const store of stores) {
        lines.push(`• ${esc(storeLine(store.name, store.address))}`);
      }
      lines.push("");
    }
    const hours = meta.stores[0]?.hours;
    if (hours) lines.push(`🕒 Часы работы всех точек: ${esc(hours)}.`);
    lines.push("Точную цену и наличие смотрите в каталоге с выбранной точкой.");
    return lines.join("\n");
  }

  // ------------------------------------------------------- Callback-кнопки

  private async handleUserCallback(
    callback: NonNullable<TelegramUpdate["callback_query"]>,
  ): Promise<void> {
    const data = callback.data ?? "";
    const chatId = callback.message?.chat.id ?? callback.from.id;
    const messageId = callback.message?.message_id;

    // Навигация по меню: правим то же сообщение — чат остаётся чистым.
    const menuMatch = /^(?:menu|cmd):(start|new|orders|stores|help|card)$/.exec(data);
    if (menuMatch) {
      await this.bot.answerCallbackQuery(callback.id);
      const canceledCardWait = this.awaitingCardContact.delete(chatId); // навигация отменяет привязку карты
      const screen = menuMatch[1] as Screen;
      const rendered = await this.renderScreen(screen, callback.from.id, callback.from.first_name);
      const edited = messageId
        ? await this.bot.editMessageText(chatId, messageId, rendered.text, {
            keyboard: rendered.keyboard,
            parseMode: rendered.parseMode,
          })
        : false;
      // Сообщение слишком старое или удалено — присылаем новое.
      if (!edited) {
        await this.bot.sendMessage(chatId, rendered.text, {
          keyboard: rendered.keyboard,
          parseMode: rendered.parseMode,
        });
      }
      if (canceledCardWait) {
        // Правка сообщения не снимает reply-клавиатуру — короткое
        // подтверждение отмены со снятием request_contact.
        await this.bot.sendMessage(
          chatId,
          "Привязка карты отменена — номер не передан.",
          { removeKeyboard: true },
        );
      }
      return;
    }
    if (data === "loy:bind") {
      await this.bot.answerCallbackQuery(callback.id);
      // Старт привязки карты отменяет ожидание контакта сайта (и наоборот
      // в handleAuthContactRequest) — контакт никогда не уйдёт не туда.
      this.authContactWait.delete(chatId);
      this.awaitingCardContact.set(chatId, Date.now() + CARD_CONTACT_WAIT_MS);
      await this.bot.sendMessage(
        chatId,
        [
          "Нажмите кнопку «Поделиться номером» под полем сообщения —",
          "карта привяжется автоматически, ничего вводить не нужно.",
          "Любая кнопка меню отменяет привязку.",
        ].join("\n"),
        {
          replyKeyboard: [
            [{ text: "📱 Поделиться номером", request_contact: true }],
          ],
        },
      );
      return;
    }
    if (data.startsWith("resu:")) {
      const [, publicId] = data.split(":");
      const result = await this.reservations.cancelByUser(
        publicId,
        callback.from.id,
      );
      await this.bot.answerCallbackQuery(callback.id, result.message);
      return;
    }
    await this.bot.answerCallbackQuery(callback.id);
  }

  /** Кнопки «Готов/Выдан/Отклонить» под заявкой в чате сотрудников. */
  private async handleStaffCallback(
    callback: NonNullable<TelegramUpdate["callback_query"]>,
  ): Promise<void> {
    const [, publicId, action] = (callback.data ?? "").split(":");
    const chatId = callback.message?.chat.id;
    if (!chatId || !STAFF_ACTIONS.has(action)) {
      await this.staffBot.answerCallbackQuery(callback.id, "Неизвестное действие");
      return;
    }
    const staffIds = config.telegramStaffChatIds.map(Number);
    if (!staffIds.includes(chatId)) {
      await this.staffBot.answerCallbackQuery(
        callback.id,
        "Недоступно: вы не в списке сотрудников",
      );
      return;
    }
    const result = await this.reservations.applyStaffAction(
      publicId,
      action as StaffAction,
    );
    await this.staffBot.answerCallbackQuery(callback.id, result.message);
  }
}

/** «17 точка/точки/точек» — города и числа в текстах бота из данных. */
function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

/** «Саратов и Энгельс», «Саратов, Энгельс и Балаково». */
function joinCities(cities: string[]): string {
  if (cities.length <= 1) return cities[0] ?? "вашем городе";
  return `${cities.slice(0, -1).join(", ")} и ${cities[cities.length - 1]}`;
}

/** Подпись кнопки товара — без переноса строки, до 36 символов. */
function trimButton(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  return clean.length > 36 ? `${clean.slice(0, 35)}…` : clean;
}

/** Город-аббревиатура в имени точки («МСК.») — город уже в заголовке. */
const CITY_PREFIX_TOKENS: ReadonlySet<string> = new Set(["мск"]);

/** Значимые токены адреса: буквы (≥2), цифры отброшены («6е» → «е»). */
function addressTokens(value: string, dropCityPrefix: boolean): Set<string> {
  const tokens = new Set<string>();
  for (const raw of value.toLowerCase().replace(/ё/g, "е").split(/[^\p{L}\p{N}]+/u)) {
    const letters = raw.replace(/\d+/gu, "");
    if (letters.length < 2) continue;
    if (dropCityPrefix && CITY_PREFIX_TOKENS.has(letters)) continue;
    tokens.add(letters);
  }
  return tokens;
}

/**
 * Имя точки часто повторяет адрес («2 садовая 99» / «ул. 2-я Садовая, 99»).
 * Если значимая часть имени целиком входит в адрес — имя избыточно.
 * Ориентиры: «Вокзал» и «Ильинская площадь» остаются именами, уличные
 * короткие имена схлопываются в адрес.
 */
function isNameRedundant(name: string, address: string): boolean {
  const nameTokens = addressTokens(name, true);
  if (nameTokens.size === 0) return true;
  const addressSet = addressTokens(address, false);
  for (const token of nameTokens) {
    if (!addressSet.has(token)) return false;
  }
  return true;
}

/** Строка адреса точки без повтора: «ул. 2-я Садовая, 99». */
function storeLine(name: string, address?: string): string {
  if (!address) return name;
  return isNameRedundant(name, address) ? address : `${name}, ${address}`;
}
