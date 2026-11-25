#!/usr/bin/env node
/**
 * Оформление и настройка бота приложения «Бункер»:
 * профиль (имя, описание, «о боте»), меню команд, menu button и вебхук.
 *
 *   node scripts/bot-setup.mjs https://example.com
 *     — полный сетап + вебхук на <url>/telegram/webhook
 *   node scripts/bot-setup.mjs --profile
 *     — только профиль и команды (без вебхука)
 *   node scripts/bot-setup.mjs --reset
 *     — удалить вебхук (вернуться на dev-polling)
 *
 * URL вебхука по умолчанию — тот же, что у приложения. Если домены
 * разведены (кнопка на miniapp.*, вебхук на api.*), задайте
 * TELEGRAM_WEBHOOK_URL в .env — он переопределяет базу вебхука.
 */
import { loadEnvFile, api } from "./lib.mjs";

loadEnvFile();

const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
const WEBAPP_URL = process.env.WEBAPP_URL?.trim() ?? "";
const WEBHOOK_URL = process.env.TELEGRAM_WEBHOOK_URL?.trim() ?? "";

const COMMANDS = [
  { command: "start", description: "🛍 Каталог и резерв" },
  { command: "bonus", description: "🔥 Бонусы сети" },
  { command: "orders", description: "📝 Мои заявки" },
  { command: "help", description: "❓ Помощь" },
];

const PROFILE = {
  name: "Бункер | Каталог и резерв",
  description:
    "🛍 Каталог сети «Бункер»: цены и наличие по магазинам Саратова и Энгельса\n" +
    "📝 Резерв товара в вашем магазине\n" +
    "🔥 Бонусы сети\n" +
    "18+ · Продажа только в магазинах",
  shortDescription: "Каталог, бонусы и резерв товаров сети «Бункер» 🛍 18+",
};

async function main() {
  const me = await api("getMe");
  if (!me.ok) {
    console.error("getMe:", me.description);
    process.exit(1);
  }
  console.log(`Бот: @${me.result.username}`);

  const args = process.argv.slice(2);
  if (args.includes("--reset")) {
    const removed = await api("deleteWebhook", { drop_pending_updates: false });
    console.log("Вебхук удалён:", removed.ok ? "ок" : removed.description);
    return;
  }

  // Профиль бота — то, что видят в списке чатов и в карточке бота.
  for (const [method, payload] of [
    ["setMyName", { name: PROFILE.name }],
    ["setMyDescription", { description: PROFILE.description }],
    ["setMyShortDescription", { short_description: PROFILE.shortDescription }],
    ["setMyCommands", { commands: COMMANDS }],
  ]) {
    const result = await api(method, payload);
    console.log(`${method}:`, result.ok ? "ок" : result.description);
  }

  const url = (
    args.find((arg) => arg.startsWith("http")) ?? WEBAPP_URL
  ).replace(/\/$/, "");
  if (!url) {
    console.log("WEBAPP_URL не задан — menu button и вебхук пропущены");
    return;
  }

  // Кнопка — URL со слэшем: мини-приложение должно открываться без
  // редиректа (301 обрушивает передачу initData у части клиентов).
  const appUrl = `${url}/`;
  const menu = await api("setChatMenuButton", {
    menu_button: { type: "web_app", text: "🛍 Каталог Бункер", web_app: { url: appUrl } },
  });
  console.log("Menu button:", menu.ok ? appUrl : menu.description);

  if (args.includes("--profile")) {
    console.log("Вебхук не менялся (--profile).");
    return;
  }

  if (!WEBHOOK_SECRET) {
    console.error("TELEGRAM_WEBHOOK_SECRET не задан — вебхук не установлен");
  } else {
    const hookUrl = `${(WEBHOOK_URL || url).replace(/\/$/, "")}/telegram/webhook`;
    const webhook = await api("setWebhook", {
      url: hookUrl,
      secret_token: WEBHOOK_SECRET,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: true,
    });
    console.log("Вебхук:", webhook.ok ? hookUrl : webhook.description);
  }

  const info = await api("getWebhookInfo");
  if (info.ok) {
    const { url: hookUrl, pending_update_count, last_error_message } = info.result;
    console.log("Состояние вебхука:", hookUrl || "не установлен");
    if (pending_update_count) console.log("Ожидают доставки:", pending_update_count);
    if (last_error_message) console.log("Последняя ошибка:", last_error_message);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
