#!/usr/bin/env node
/**
 * Дев-туннель для мини-приложения: поднимает https-адрес до локального
 * NestJS и прописывает его в .env (WEBAPP_URL), чтобы кнопки бота
 * «Открыть каталог» и menu button открывали приложение из Telegram.
 *
 *   node scripts/dev-tunnel.mjs [порт]
 *
 * URL быстрого туннеля меняется при каждом запуске — после старта
 * перезапустите сервер и обновите кнопки: npm run bot:setup -- --profile.
 * Бинарник cloudflared кладётся в .tools при первом запуске.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "./lib.mjs";

/** Каталог server/ — от расположения скрипта, cwd не важен. */
const SERVER_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const ENV_PATH = resolve(SERVER_DIR, ".env");

loadEnvFileFrom(ENV_PATH);

const port = Number(process.argv[2] || process.env.PORT || 3008);
const binary = resolve(SERVER_DIR, ".tools/cloudflared");

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

function loadEnvFileFrom(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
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

async function main() {
  if (!existsSync(binary)) {
    console.error("cloudflared не найден в .tools — скачайте его:");
    console.error(
      "  curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz | tar xz -C .tools",
    );
    process.exit(1);
  }
  const child = spawn(binary, [
    "tunnel",
    "--url",
    `http://127.0.0.1:${port}`,
    "--no-autoupdate",
  ]);

  const onExit = () => child.kill("SIGTERM");
  process.on("SIGINT", () => {
    onExit();
    process.exit(0);
  });
  process.on("SIGTERM", onExit);
  child.on("exit", (code) => {
    console.error(`cloudflared завершился (${code})`);
    process.exit(1);
  });

  let announced = false;
  const handle = (chunk) => {
    const text = chunk.toString();
    const match = text.match(URL_RE);
    if (match && !announced) {
      announced = true;
      const url = match[0];
      updateEnv(url);
      console.log("=".repeat(60));
      console.log("Мини-приложение доступно извне:", url);
      console.log("WEBAPP_URL обновлён в server/.env");
      console.log("");
      console.log("Дальше (в другом терминале):");
      console.log("  1) перезапустить сервер:  npm run -w server start:dev (или npm start)");
      console.log("  2) обновить кнопки бота:  npm run -w server bot:setup -- --profile");
      console.log("=".repeat(60));
      console.log("Туннель работает, пока открыт этот процесс. Ctrl+C — остановить.");
    }
  };
  child.stdout.on("data", handle);
  child.stderr.on("data", handle);
}

function updateEnv(url) {
  if (!existsSync(ENV_PATH)) return;
  const lines = readFileSync(ENV_PATH, "utf8").split("\n");
  const index = lines.findIndex((line) => line.startsWith("WEBAPP_URL="));
  if (index >= 0) lines[index] = `WEBAPP_URL=${url}`;
  else lines.push(`WEBAPP_URL=${url}`);
  writeFileSync(ENV_PATH, lines.join("\n"));
}

main();
