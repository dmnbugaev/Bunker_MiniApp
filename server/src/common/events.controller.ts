import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user";
import { RateLimitService } from "./rate-limit.service";

const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;
const NAME_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

/**
 * Лёгкая аналитика mini app: клиент шлёт события вида «product_view»
 * fire-and-forget, сервер пишет их в журнал — фундамент для оценки
 * конверсии без внешних сервисов. Защита: JWT, лимит 60/мин на клиента.
 */
@Controller("api/events")
@UseGuards(JwtAuthGuard)
export class EventsController {
  private readonly logger = new Logger("AppEvent");

  constructor(private readonly rateLimit: RateLimitService) {}

  @Post()
  @HttpCode(204)
  track(
    @Body() body: { name?: unknown; payload?: unknown },
    @CurrentUser() user: AuthenticatedUser,
  ): void {
    if (!this.rateLimit.hit(`ev:${user.telegramId}`, RATE_LIMIT, RATE_WINDOW_MS)) {
      throw new HttpException("Слишком много событий", HttpStatus.TOO_MANY_REQUESTS);
    }
    const name = String(body?.name ?? "");
    if (!NAME_PATTERN.test(name)) return;
    let payload = "";
    if (body?.payload !== undefined && body?.payload !== null) {
      try {
        payload = JSON.stringify(body.payload).slice(1, -1).slice(0, 300);
      } catch {
        payload = "";
      }
    }
    const who = user.dev ? "dev" : String(user.telegramId);
    this.logger.log(`${name} user=${who}${payload ? ` ${payload}` : ""}`);
  }
}
