import { Module } from "@nestjs/common";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ServeStaticModule } from "@nestjs/serve-static";
import { TelegramModule } from "./telegram/telegram.module";
import { BotModule } from "./bot/bot.module";
import { AuthModule } from "./auth/auth.module";
import { CatalogModule } from "./catalog/catalog.module";
import { PromosModule } from "./promos/promos.module";
import { ReservationsModule } from "./reservations/reservations.module";
import { HealthController } from "./common/health.controller";
import { EventsController } from "./common/events.controller";
import { RateLimitService } from "./common/rate-limit.service";

/**
 * В production NestJS раздаёт собранный Vue-клиент (../client/dist):
 * мини-приложение и API живут на одном origin. В dev клиент запускается
 * отдельным Vite-сервером с прокси на /api.
 */
const clientDist = resolve(process.cwd(), "../client/dist");

@Module({
  imports: [
    ...(existsSync(clientDist)
      ? [
          ServeStaticModule.forRoot({
            rootPath: clientDist,
            exclude: ["api/{*s}", "telegram/{*s}"],
            serveStaticOptions: {
              index: "index.html",
              maxAge: "1h",
              setHeaders: (response, path) => {
                if (path.endsWith("index.html")) {
                  response.setHeader("Cache-Control", "no-cache");
                }
              },
            },
          }),
        ]
      : []),
    TelegramModule,
    BotModule,
    AuthModule,
    CatalogModule,
    PromosModule,
    ReservationsModule,
  ],
  controllers: [HealthController, EventsController],
  providers: [RateLimitService],
})
export class AppModule {}
