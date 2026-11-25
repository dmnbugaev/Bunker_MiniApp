import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user";
import { RateLimitService } from "../common/rate-limit.service";
import { IdempotencyService } from "../common/idempotency.service";
import { isMonitorProbe } from "../common/monitor-probe";
import { ReservationsService } from "./reservations.service";
import type { CreateReservationInput, StoredReservation } from "./reservations.types";

const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 15 * 60_000;

@Controller("api/reservations")
@UseGuards(JwtAuthGuard)
export class ReservationsController {
  constructor(
    private readonly reservations: ReservationsService,
    private readonly rateLimit: RateLimitService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  @HttpCode(201)
  async create(
    @Body() body: CreateReservationInput,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-monitor-secret") monitorSecret: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ ok: true; publicId: string; replayed?: boolean }> {
    const key = idempotencyKey?.trim() ?? "";
    if (key) {
      const replayed = this.idempotency.get<{ publicId: string }>(key);
      if (replayed) return { ok: true, ...replayed, replayed: true };
    }
    if (user.dev) {
      throw new BadRequestException(
        "В тестовом режиме заявки не создаются — откройте приложение в Telegram",
      );
    }
    if (!this.rateLimit.hit(`res:${user.telegramId}`, RATE_LIMIT, RATE_WINDOW_MS)) {
      throw new HttpException(
        "Слишком много заявок. Попробуйте позже — не чаще 5 за 15 минут.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const created: StoredReservation = await this.reservations.create(
      body,
      user,
      { notify: !isMonitorProbe(monitorSecret) },
    );
    if (key) this.idempotency.set(key, { publicId: created.publicId });
    return { ok: true, publicId: created.publicId };
  }

  @Get("mine")
  async mine(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ items: StoredReservation[] }> {
    return { items: await this.reservations.listForUser(user.telegramId, 20) };
  }

  @Post(":publicId/cancel")
  @HttpCode(200)
  async cancel(
    @Body() body: { publicId?: string },
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ ok: boolean; message: string }> {
    if (user.dev) {
      throw new BadRequestException("В тестовом режиме недоступно");
    }
    return this.reservations.cancelByUser(
      String(body?.publicId ?? ""),
      user.telegramId,
    );
  }
}
