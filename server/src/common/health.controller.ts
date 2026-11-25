import { Controller, Get } from "@nestjs/common";
import { config } from "../config/env";

@Controller("api/health")
export class HealthController {
  @Get()
  health(): Record<string, unknown> {
    return {
      ok: true,
      service: "bunker-miniapp",
      botConfigured: config.telegramBotToken.length > 0,
      staffBotConfigured: config.staffBotToken.length > 0,
      polling: config.telegramPolling,
      devMode: config.devMode,
      time: new Date().toISOString(),
    };
  }
}
