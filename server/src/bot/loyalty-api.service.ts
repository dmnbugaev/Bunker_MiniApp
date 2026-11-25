import { Injectable, Logger } from "@nestjs/common";
import { config } from "../config/env";

/** Снапшот лояльности из POST /integrations/bot/loyalty (Loyalty). */
interface LoyaltySnapshot {
  status: "bound";
  member: { id: string; phone: string; firstName: string | null; lastName: string | null };
  account: { balancePoints: number; status: string };
}

/** Результат POST /integrations/bot/identity-requests (Loyalty). */
interface BindingRequestResult {
  status: "pending" | "already_bound";
  requestId?: string;
  pairingCode?: string;
}

export type CardStatus =
  | { kind: "unavailable"; reason: "not-configured" | "error" }
  | { kind: "not_bound" }
  | { kind: "bound"; phone: string; firstName: string | null; lastName: string | null };

export type BindingOutcome =
  | { kind: "pending"; pairingCode: string }
  | { kind: "already_bound" }
  | { kind: "conflict" }
  | { kind: "invalid_phone" }
  | { kind: "error" };

/**
 * Служебные вызовы Loyalty для бота: статус карты и заявка на привязку.
 * Сервер-к-серверу, X-Service-Token сети. Витрины бонусов здесь нет —
 * только то, что нужно для доставки кодов подтверждения списаний.
 */
@Injectable()
export class LoyaltyApiService {
  private readonly logger = new Logger(LoyaltyApiService.name);

  get configured(): boolean {
    return Boolean(config.loyaltyApiUrl && config.loyaltyServiceToken);
  }

  async cardStatus(telegramUserId: number): Promise<CardStatus> {
    if (!this.configured) return { kind: "unavailable", reason: "not-configured" };
    const body = await this.post<unknown>("loyalty", {
      tenantSlug: config.loyaltyTenantSlug,
      telegramUserId,
    });
    if (body === null) return { kind: "unavailable", reason: "error" };
    const status = (body as { status?: string }).status;
    if (status !== "bound") return { kind: "not_bound" };
    const snapshot = body as LoyaltySnapshot;
    return {
      kind: "bound",
      phone: snapshot.member.phone,
      firstName: snapshot.member.firstName,
      lastName: snapshot.member.lastName,
    };
  }

  async requestBinding(
    telegramUserId: number,
    username: string | undefined,
    phone: string,
  ): Promise<BindingOutcome> {
    if (!this.configured) return { kind: "error" };
    const response = await fetch(
      `${config.loyaltyApiUrl}/v1/integrations/bot/identity-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Service-Token": config.loyaltyServiceToken,
        },
        body: JSON.stringify({
          tenantSlug: config.loyaltyTenantSlug,
          telegramUserId,
          ...(username ? { username } : {}),
          phone,
        }),
        signal: AbortSignal.timeout(8000),
      },
    ).catch((error: unknown) => {
      this.logger.warn(
        `identity-requests: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });
    if (!response) return { kind: "error" };
    if (response.status === 400) return { kind: "invalid_phone" };
    if (response.status === 409) return { kind: "conflict" };
    if (!response.ok) {
      this.logger.warn(`identity-requests: HTTP ${response.status}`);
      return { kind: "error" };
    }
    const body = (await response.json().catch(() => null)) as BindingRequestResult | null;
    if (!body) return { kind: "error" };
    if (body.status === "already_bound") return { kind: "already_bound" };
    if (body.status === "pending" && body.pairingCode) {
      return { kind: "pending", pairingCode: body.pairingCode };
    }
    return { kind: "error" };
  }

  /** null при сетевой ошибке или неверном ответе — вызывающий код решает сам. */
  private async post<T>(path: string, payload: Record<string, unknown>): Promise<T | null> {
    const response = await fetch(`${config.loyaltyApiUrl}/v1/integrations/bot/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Service-Token": config.loyaltyServiceToken,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    }).catch((error: unknown) => {
      this.logger.warn(
        `${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });
    if (!response || !response.ok) {
      if (response) this.logger.warn(`${path}: HTTP ${response.status}`);
      return null;
    }
    return (await response.json().catch(() => null)) as T | null;
  }
}
