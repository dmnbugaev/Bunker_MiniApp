import { BadRequestException, Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { STAFF_TELEGRAM, USER_TELEGRAM } from "../telegram/telegram-tokens";
import type { TelegramClient } from "../telegram/telegram-tokens";
import { CatalogService } from "../catalog/catalog.service";
import { normalizePhone, plain } from "../common/phone";
import { config } from "../config/env";
import { allocateReservationDailyIndex } from "./reservations.daily-counter";
import { ReservationsStore } from "./reservations.store";
import {
  buildStaffMessage,
  buildUserConfirmation,
  buildUserStatusMessage,
  staffKeyboard,
  userCancelKeyboard,
} from "./reservations.telegram";
import {
  RESERVATION_LIMITS,
  type CreateReservationInput,
  type ReservationStatus,
  type StaffAction,
  type StoredReservation,
} from "./reservations.types";
import type { AuthenticatedUser } from "../auth/current-user";

/** Верхняя граница количества по бакету наличия (как на сайте). */
function availabilityCap(availability: string): number {
  switch (availability) {
    case "plenty":
    case "available":
      return RESERVATION_LIMITS.maxItemQuantity;
    case "low":
    case "unknown":
      return 3;
    default:
      return 0;
  }
}

/**
 * Заявки на резерв. Канал уведомлений сотрудникам — бот заявок сайта
 * «Бункер» (STAFF_TELEGRAM, тот же токен и те же чаты, что у сайта);
 * клиенту пишет бот приложения (USER_TELEGRAM) — подтверждение,
 * статусы, кнопка отмены.
 */
@Injectable()
export class ReservationsService implements OnModuleInit {
  private readonly logger = new Logger(ReservationsService.name);

  constructor(
    private readonly store: ReservationsStore,
    private readonly catalog: CatalogService,
    @Inject(USER_TELEGRAM) private readonly userBot: TelegramClient,
    @Inject(STAFF_TELEGRAM) private readonly staffBot: TelegramClient,
  ) {}

  onModuleInit(): void {
    const chatIds = config.telegramStaffChatIds;
    if (config.staffBotToken && chatIds.length > 0) {
      this.logger.log(
        `Заявки сотрудникам: бот сайта → чаты ${chatIds.join(", ")}`,
      );
    } else if (!config.staffBotToken) {
      this.logger.warn(
        "Бот заявок сайта не настроен (нет TELEGRAM_STAFF_BOT_TOKEN и TELEGRAM_BOT_TOKEN в .env сайта) — уведомления сотрудникам не отправляются",
      );
    } else {
      this.logger.warn(
        "Список chat_id сотрудников пуст (TELEGRAM_STAFF_CHAT_IDS / TELEGRAM_RESERVATION_CHAT_IDS сайта)",
      );
    }
  }

  async create(
    input: CreateReservationInput,
    user: AuthenticatedUser,
    options?: { notify?: boolean },
  ): Promise<StoredReservation> {
    // Имя не запрашивается формой: аккаунт = Telegram, имя берётся из
    // initData (fallback — «Клиент <id>», если пользователь его скрыл).
    const name =
      plain(String(input?.name ?? "")) ||
      [user.firstName, user.lastName]
        .filter(Boolean)
        .map((part) => plain(String(part)))
        .join(" ")
        .trim() ||
      `Клиент ${user.telegramId}`;
    if (name.length > RESERVATION_LIMITS.maxNameLength) {
      throw new BadRequestException("Имя слишком длинное");
    }
    const phone = normalizePhone(String(input?.phone ?? ""));
    if (!phone) {
      throw new BadRequestException(
        "Укажите телефон в формате +7 900 123-45-67",
      );
    }
    const comment = String(input?.comment ?? "").slice(0, RESERVATION_LIMITS.maxCommentLength);
    if (input?.consent !== true || input?.consentTelegram !== true) {
      throw new BadRequestException("Необходимо подтвердить оба согласия");
    }
    const store = this.catalog.findStore(String(input?.storeId ?? ""));
    if (!store) throw new BadRequestException("Выберите магазин");

    const rawItems = Array.isArray(input?.items) ? input.items : [];
    if (rawItems.length === 0) throw new BadRequestException("Список товаров пуст");
    if (rawItems.length > RESERVATION_LIMITS.maxItems) {
      throw new BadRequestException(
        `Не больше ${RESERVATION_LIMITS.maxItems} позиций в заявке`,
      );
    }
    const seen = new Set<string>();
    let totalQuantity = 0;
    const items: StoredReservation["items"] = [];
    for (const raw of rawItems) {
      const quantity = Math.floor(Number(raw?.quantity));
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > RESERVATION_LIMITS.maxItemQuantity) {
        throw new BadRequestException(
          `Количество — от 1 до ${RESERVATION_LIMITS.maxItemQuantity}`,
        );
      }
      const productId = String(raw?.productId ?? "");
      if (seen.has(productId)) continue;
      seen.add(productId);
      const product = await this.catalog.refreshProductFromWebsite(productId);
      if (!product) throw new BadRequestException("Товар не найден, обновите список");
      const offer = product.offers.find((entry) => entry.storeId === store.id);
      if (!offer || offer.price <= 0) {
        throw new BadRequestException(
          `«${product.name}» недоступен в выбранном магазине`,
        );
      }
      const cap = availabilityCap(offer.availability);
      if (quantity > cap) {
        throw new BadRequestException(
          cap === 0
            ? `«${product.name}» нет в наличии в выбранном магазине`
            : `«${product.name}»: доступно не больше ${cap} шт.`,
        );
      }
      totalQuantity += quantity;
      if (totalQuantity > RESERVATION_LIMITS.maxTotalQuantity) {
        throw new BadRequestException(
          `Всего в заявке — не больше ${RESERVATION_LIMITS.maxTotalQuantity} шт.`,
        );
      }
      items.push({
        productId: product.id,
        name: product.name,
        sku: product.sku,
        unit: product.unit,
        unitPrice: offer.price,
        quantity,
      });
    }
    if (items.length === 0) throw new BadRequestException("Список товаров пуст");

    const now = new Date().toISOString();
    const monitorProbe = options?.notify === false;
    const reservation = await this.store.add({
      publicId: await this.store.nextPublicId(),
      dailyIndex: monitorProbe
        ? undefined
        : await allocateReservationDailyIndex(now),
      monitorProbe,
      telegramId: user.telegramId,
      telegramUsername: user.username,
      customerName: name,
      phone,
      storeId: store.id,
      storeName: store.name,
      storeAddress: store.address,
      comment,
      items,
      status: "PENDING",
      createdAt: now,
      updatedAt: now,
    });
    // Тестовые заявки монитор-бота не рассылаются (мандат владельца
    // 05.11.2026): конвейер проверяется, чаты не шумят. Дневной номер
    // таким заявкам не выделяется.
    if (options?.notify === false) {
      this.logger.log(
        `Reservation monitor probe — notify skipped: ${reservation.publicId}`,
      );
      return reservation;
    }
    void this.notifyNewReservation(reservation);
    return reservation;
  }

  listForUser(telegramId: number, limit = 20): Promise<StoredReservation[]> {
    return this.store.listForUser(telegramId, limit);
  }

  findByPublicId(publicId: string): Promise<StoredReservation | null> {
    return this.store.findByPublicId(publicId);
  }

  /**
   * Переход статуса сотрудником (кнопки под сообщением в чате команды).
   * Возвращает текст результата для answerCallbackQuery.
   */
  async applyStaffAction(
    publicId: string,
    action: StaffAction,
  ): Promise<{ ok: boolean; message: string }> {
    const reservation = await this.store.findByPublicId(publicId);
    if (!reservation) return { ok: false, message: "Заявка не найдена" };
    const allowed: Record<StaffAction, ReservationStatus[]> = {
      ready: ["PENDING"],
      completed: ["PENDING", "READY"],
      rejected: ["PENDING", "READY"],
    };
    const nextStatus: Record<StaffAction, ReservationStatus> = {
      ready: "READY",
      completed: "COMPLETED",
      rejected: "REJECTED",
    };
    if (!allowed[action].includes(reservation.status)) {
      return {
        ok: false,
        message: `Недоступно: заявка уже «${reservation.status}»`,
      };
    }
    reservation.status = nextStatus[action];
    reservation.statusBy = "staff";
    reservation.updatedAt = new Date().toISOString();
    await this.store.update(reservation);
    // Кнопка должна отвечать мгновенно: уведомление клиенту уходит
    // в фоне и не задерживает answerCallbackQuery.
    void this.userBot
      .sendMessage(
        reservation.telegramId,
        buildUserStatusMessage(
          reservation,
          this.catalog.meta().content.contacts.phone,
        ),
      )
      .catch(() => undefined);
    return { ok: true, message: `Заявка ${publicId}: ${reservation.status}` };
  }

  /** Отмена клиентом (кнопка в личном чате с ботом или в приложении). */
  async cancelByUser(
    publicId: string,
    telegramId: number,
  ): Promise<{ ok: boolean; message: string }> {
    const reservation = await this.store.findByPublicId(publicId);
    if (!reservation || reservation.telegramId !== telegramId) {
      return { ok: false, message: "Заявка не найдена" };
    }
    if (reservation.status !== "PENDING" && reservation.status !== "READY") {
      return { ok: false, message: "Эту заявку уже нельзя отменить" };
    }
    reservation.status = "CANCELLED";
    reservation.statusBy = "user";
    reservation.updatedAt = new Date().toISOString();
    await this.store.update(reservation);
    void this.notifyStaffCancelled(reservation);
    void this.userBot
      .sendMessage(
        reservation.telegramId,
        buildUserStatusMessage(
          reservation,
          this.catalog.meta().content.contacts.phone,
        ),
      )
      .catch(() => undefined);
    return { ok: true, message: `Заявка ${publicId} отменена` };
  }

  private async notifyNewReservation(reservation: StoredReservation): Promise<void> {
    const chatIds = config.telegramStaffChatIds;
    if (!config.staffBotToken || chatIds.length === 0) {
      this.logger.warn(
        `Канал заявок сайта не настроен — заявка ${reservation.publicId} сохранена без уведомления сотрудникам`,
      );
    } else {
      const text = buildStaffMessage(reservation);
      const deliveredTo: string[] = [];
      await Promise.all(
        chatIds.map(async (chatId) => {
          const sent = await this.staffBot.sendMessage(chatId, text, {
            keyboard: staffKeyboard(reservation.publicId),
          });
          if (sent) deliveredTo.push(chatId);
        }),
      );
      reservation.deliveredTo = deliveredTo;
      await this.store.update(reservation);
    }
    // Подтверждение клиенту в личный чат с ботом приложения.
    await this.userBot.sendMessage(
      reservation.telegramId,
      buildUserConfirmation(reservation),
      { keyboard: userCancelKeyboard(reservation.publicId) },
    );
  }

  private async notifyStaffCancelled(reservation: StoredReservation): Promise<void> {
    const chatIds = config.telegramStaffChatIds;
    if (!config.staffBotToken || chatIds.length === 0) return;
    const text = [
      `🗑 Клиент отменил заявку ${reservation.publicId}`,
      "",
      `Магазин: ${plain(reservation.storeName)}`,
      `Клиент: ${plain(reservation.customerName)}, ${reservation.phone}`,
    ].join("\n");
    await Promise.all(
      chatIds.map((chatId) => this.staffBot.sendMessage(chatId, text)),
    );
  }
}
