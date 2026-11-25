#!/usr/bin/env node
/** Состояние бота: профиль, вебхук, menu button. */
import { loadEnvFile, api } from "./lib.mjs";

loadEnvFile();

async function main() {
  const me = await api("getMe");
  console.log(me.ok ? `Бот: @${me.result.username} (${me.result.first_name})` : `getMe: ${me.description}`);
  const info = await api("getWebhookInfo");
  if (info.ok) {
    console.log("Вебхук:", info.result.url || "не установлен");
    if (info.result.pending_update_count) {
      console.log("Ожидают доставки:", info.result.pending_update_count);
    }
    if (info.result.last_error_message) {
      console.log("Последняя ошибка:", info.result.last_error_message);
    }
  }
  const menu = await api("getChatMenuButton", {});
  if (menu.ok) {
    console.log("Menu button:", JSON.stringify(menu.result));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
