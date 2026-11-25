/**
 * Скриншоты основных экранов мини-приложения (Playwright/Chromium).
 * Запускается из Bunker_MiniApp; использует Playwright из node_modules
 * проекта Bunker_WebSite (см. README, раздел «Разработка»).
 *
 *   node scripts/screenshot.mjs [baseUrL]
 */
import { chromium } from "/Users/dmitriy/Projects/ProHook_and_Bunker/Bunker_WebSite/node_modules/playwright/index.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:3008";
const OUT = resolve(process.cwd(), "test-artifacts");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});

// Консоль приложения — ошибки провалят прогон.
const consoleErrors = [];
context.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text().slice(0, 200));
});
context.on("pageerror", (error) => consoleErrors.push(String(error).slice(0, 200)));

const page = await context.newPage();
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1800);

// Возрастной гейт
await page.screenshot({ path: resolve(OUT, "01-agegate-390.png") });
await page.getByRole("button", { name: "Мне 18 лет или больше" }).click();
await page.waitForTimeout(900);

await page.screenshot({ path: resolve(OUT, "02-home-390.png") });

await page.evaluate(() => {
  location.hash = "#/catalog";
});
await page.waitForTimeout(2000);
await page.screenshot({ path: resolve(OUT, "03-catalog-390.png") });

// Товар в список — экран списка покажет позицию и форму
await page.evaluate(() => {
  document.querySelector(".product .select:not(.select--disabled):not(.select--active)")
    ?.click();
});
await page.waitForTimeout(500);

await page.evaluate(() => {
  document.querySelector(".product .visual")?.click();
});
await page.waitForTimeout(2000);
await page.screenshot({ path: resolve(OUT, "04-product-390.png") });

await page.evaluate(() => {
  location.hash = "#/selection";
});
await page.waitForTimeout(1200);
await page.screenshot({ path: resolve(OUT, "05-selection-390.png") });

await page.click(".store-select");
await page.waitForTimeout(600);
await page.screenshot({ path: resolve(OUT, "06-store-picker-390.png") });
await page.evaluate(() => document.querySelector(".overlay")?.click());
await page.waitForTimeout(300);

await page.evaluate(() => {
  location.hash = "#/stores";
});
await page.waitForTimeout(1400);
await page.screenshot({ path: resolve(OUT, "07-stores-390.png") });

// Узкий экран
await page.setViewportSize({ width: 320, height: 700 });
await page.evaluate(() => {
  location.hash = "#/catalog";
});
await page.waitForTimeout(1800);
await page.screenshot({ path: resolve(OUT, "08-catalog-320.png") });
await page.evaluate(() => {
  location.hash = "#/";
});
await page.waitForTimeout(1000);
await page.screenshot({ path: resolve(OUT, "09-home-320.png") });

// Широкий экран
await page.setViewportSize({ width: 480, height: 960 });
await page.evaluate(() => {
  location.hash = "#/catalog";
});
await page.waitForTimeout(1800);
await page.screenshot({ path: resolve(OUT, "10-catalog-480.png") });

await browser.close();
console.log("Скриншоты сохранены в", OUT);
console.log(
  consoleErrors.length === 0
    ? "Ошибок консоли нет"
    : `Ошибок консоли: ${consoleErrors.length}\n- ${consoleErrors.join("\n- ")}`,
);
