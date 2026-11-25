import {
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Post,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { config } from "../config/env";
import { parseInitData, parseInitDataBySignature } from "./init-data";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { CurrentUser, type AuthenticatedUser } from "./current-user";

interface TelegramAuthBody {
  initData?: string;
  /** Строка initData от SDK — второй кандидат (может отличаться кодированием). */
  sdkInitData?: string;
  /** Диагностика: исходный URL webview и платформа (только для журнала отказов). */
  href?: string;
  platform?: string;
}

@Controller("api/auth")
export class AuthController {
  private readonly logger = new Logger("Auth");
  /** Бот приложения по умолчанию; заявки подписываются этим же бот-контекстом. */
  private readonly botId = config.telegramBotToken.split(":")[0] ?? "";

  constructor(private readonly jwt: JwtService) {}

  /**
   * Обмен валидного initData на JWT-сессию (7 дней). Проверяются оба
   * варианта строки (свой разбор hash и строка SDK), затем — резервный
   * путь: Ed25519-signature публичным ключом Telegram (официальная
   * сторонняя проверка, без токена). В DEV_MODE без Telegram доступен
   * вход тестовым пользователем; подделка не принимается никогда.
   */
  @Post("telegram")
  telegram(
    @Body() body: TelegramAuthBody,
    @Headers("user-agent") userAgent: string | undefined,
  ): { token: string; user: AuthenticatedUser } {
    const rawInitData = String(body?.initData ?? "");
    const rawSdkInitData = String(body?.sdkInitData ?? "");
    const attempts: { label: string; initData: string }[] = [
      { label: "raw", initData: rawInitData },
      ...(rawSdkInitData && rawSdkInitData !== rawInitData
        ? [{ label: "sdk", initData: rawSdkInitData }]
        : []),
    ];

    for (const attempt of attempts) {
      const result = parseInitData(
        attempt.initData,
        config.telegramBotToken,
        config.initDataTtlHours,
      );
      if (result.data?.user) return this.session(result.data.user);
    }

    // Резерв: официальная сторонняя проверка по Ed25519-signature.
    for (const attempt of attempts) {
      if (!attempt.initData) continue;
      const result = parseInitDataBySignature(
        attempt.initData,
        this.botId,
        config.initDataTtlHours,
      );
      if (result.data?.user) {
        this.logger.warn(
          `initData принят по Ed25519-signature (${attempt.label}); hash не сошёлся — клиент '${body?.platform ?? "?"}' повредил данные`,
        );
        return this.session(result.data.user);
      }
    }

    const first = parseInitData(
      rawInitData,
      config.telegramBotToken,
      config.initDataTtlHours,
    );
    if (first.reject && first.reject !== "empty" && first.reject !== "parse") {
      // Причина отказа — в журнал; при несовпадении подписи сохраняем
      // сами строки и исходный URL webview (владельческий лог отладки;
      // hash и URL секретами не являются).
      this.logger.warn(
        `initData отвергнут: ${first.reject}, поля=[${first.debug?.keys.join(",")}], ` +
          `auth_date=${first.debug?.authDate}, возраст=${first.debug?.ageSec}с, ` +
          `клиент=${body?.platform ?? "?"}, UA=${(userAgent ?? "").slice(0, 120)}`,
      );
      for (const attempt of attempts) {
        if (attempt.initData.length < 4096) {
          this.logger.warn(
            `initData-отладка (${attempt.label}): ${attempt.initData}`,
          );
        }
      }
      if (body?.href && body.href.length < 2048) {
        this.logger.warn(`initData-отладка (href): ${body.href}`);
      }
    } else {
      this.logger.warn(`initData отвергнут: ${first.reject ?? "no-user"}`);
    }
    if (config.devMode && !rawInitData.trim() && !rawSdkInitData.trim()) {
      const user: AuthenticatedUser = {
        telegramId: 999000111,
        firstName: "Тестовый",
        lastName: "Пользователь",
        username: "dev_user",
        dev: true,
      };
      return { token: this.sign(user), user };
    }
    throw new UnauthorizedException("initData не прошёл проверку");
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  private session(user: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
    photo_url?: string;
  }): { token: string; user: AuthenticatedUser } {
    const authenticated: AuthenticatedUser = {
      telegramId: user.id,
      firstName: user.first_name,
      lastName: user.last_name,
      username: user.username,
      photoUrl: user.photo_url,
    };
    return { token: this.sign(authenticated), user: authenticated };
  }

  private sign(user: AuthenticatedUser): string {
    return this.jwt.sign({
      sub: user.telegramId,
      first_name: user.firstName,
      last_name: user.lastName,
      username: user.username,
      photo_url: user.photoUrl,
      dev: user.dev ?? false,
    });
  }
}
