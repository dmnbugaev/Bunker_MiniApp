import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnvFile() {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (process.env[key] === undefined) {
      process.env[key] = trimmed.slice(eq + 1).trim();
    }
  }
}

export function botToken() {
  return process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
}

export async function api(method, payload = {}) {
  const token = botToken();
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN не задан в .env");
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new Error(
      `Нет соединения с api.telegram.org (${error.name}). ` +
        "Похоже, сеть блокирует Telegram — включите VPN/прокси " +
        "(Node 24: NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://… npm run bot:info) " +
        "или выполните настройку с другой машины.",
    );
  }
  return await response.json();
}
