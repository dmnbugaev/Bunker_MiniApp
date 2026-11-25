import { Global, Module } from "@nestjs/common";
import { TelegramService } from "./telegram.service";
import { WebhookController } from "./webhook.controller";
import { STAFF_TELEGRAM, USER_TELEGRAM } from "./telegram-tokens";
import { config } from "../config/env";

/**
 * Два клиента Bot API:
 *  - USER_TELEGRAM  — бот приложения «Бункер»: команды, кнопки,
 *    подтверждения и статусы клиентам; polling в dev;
 *  - STAFF_TELEGRAM — бот заявок сайта Бункера: те же чаты сотрудников,
 *    что и у сайта; принимает callback-кнопки статусов (polling
 *    callback_query — сайт вебхук этому боту не ставит).
 */
@Global()
@Module({
  controllers: [WebhookController],
  providers: [
    {
      provide: USER_TELEGRAM,
      useFactory: () =>
        new TelegramService({
          name: "user-bot",
          token: config.telegramBotToken,
          polling: config.telegramPolling,
          allowedUpdates: ["message", "callback_query"],
        }).start(),
    },
    {
      provide: STAFF_TELEGRAM,
      useFactory: () => {
        const token = config.staffBotToken;
        if (!token) {
          return new TelegramService({
            name: "staff-bot",
            token: "",
            polling: false,
            allowedUpdates: ["callback_query"],
          }).start();
        }
        // Кнопки статусов приходят long polling (сайт вебхук этому боту
        // не ставит); на проде можно перевести на /telegram/staff/webhook
        // (TELEGRAM_STAFF_POLLING=0 + bot:setup).
        return new TelegramService({
          name: "staff-bot",
          token,
          polling: config.staffPolling,
          allowedUpdates: ["callback_query"],
        }).start();
      },
    },
  ],
  exports: [USER_TELEGRAM, STAFF_TELEGRAM],
})
export class TelegramModule {}
