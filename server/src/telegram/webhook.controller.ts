import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  RawBody,
} from "@nestjs/common";
import type { TelegramUpdate } from "./telegram.service";
import { STAFF_TELEGRAM, USER_TELEGRAM } from "./telegram-tokens";
import type { TelegramClient } from "./telegram-tokens";
import { config } from "../config/env";

/**
 * Приёмники вебхуков Telegram. Секрет проверяется по заголовку
 * X-Telegram-Bot-Api-Secret-Token. На проде вебхук ставится боту
 * приложения (/telegram/webhook); бот сайта принимает кнопки статусов
 * через polling, поэтому /telegram/staff/webhook — опциональная
 * замена этому polling.
 */
@Controller("telegram")
export class WebhookController {
  constructor(
    @Inject(USER_TELEGRAM) private readonly userBot: TelegramClient,
    @Inject(STAFF_TELEGRAM) private readonly staffBot: TelegramClient,
  ) {}

  @Post("webhook")
  @HttpCode(200)
  user(
    @Headers("x-telegram-bot-api-secret-token") secret: string | undefined,
    @RawBody() body: Buffer,
  ): { ok: boolean } {
    return this.accept(this.userBot, secret, body);
  }

  @Post("staff/webhook")
  @HttpCode(200)
  staff(
    @Headers("x-telegram-bot-api-secret-token") secret: string | undefined,
    @RawBody() body: Buffer,
  ): { ok: boolean } {
    return this.accept(this.staffBot, secret, body);
  }

  private accept(
    client: TelegramClient,
    secret: string | undefined,
    body: Buffer,
  ): { ok: boolean } {
    if (
      !config.telegramWebhookSecret ||
      secret !== config.telegramWebhookSecret
    ) {
      throw new BadRequestException();
    }
    try {
      const update = JSON.parse(body.toString("utf8")) as TelegramUpdate;
      if (typeof update?.update_id === "number") {
        client.dispatch(update);
      }
    } catch {
      // Некорректное тело игнорируется: Telegram получит 200 и не будет
      // повторять невалидную доставку.
    }
    return { ok: true };
  }
}
