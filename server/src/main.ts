import "reflect-metadata";
import { loadEnvFile } from "./config/env";

loadEnvFile();

import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "@nestjs/common";
import { AppModule } from "./app.module";

/**
 * Стек мини-приложения «Бункер»: NestJS (API + бот) и собранный
 * Vue-клиент на одном origin. Порт — PORT (.env), по умолчанию 3008.
 */
export async function bootstrap(): Promise<void> {
  const logger = new Logger("Bootstrap");
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger: ["log", "warn", "error"],
  });
  // Мини-приложение открывается в webview/iframe клиентов Telegram.
  app.enableCors({ origin: true });
  app.use((req: { headers: Record<string, string | undefined> }, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.enableShutdownHooks();
  const { config } = await import("./config/env");
  await app.listen(config.port, "0.0.0.0");
  logger.log(`HTTP на порту ${config.port}; API /api, вебхук /telegram/webhook`);
}

void bootstrap();
