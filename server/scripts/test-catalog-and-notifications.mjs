import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { applyWebsiteSnapshot, CatalogService } = require("../dist/catalog/catalog.service.js");
const { buildStaffMessage } = require("../dist/reservations/reservations.telegram.js");
const { ReservationsService } = require("../dist/reservations/reservations.service.js");
const { allocateReservationDailyIndex } = require("../dist/reservations/reservations.daily-counter.js");

test("fresh website snapshot replaces stale store availability", () => {
  assert.equal(typeof applyWebsiteSnapshot, "function");
  const seed = {
    updatedAt: "2026-11-19T17:14:50.507Z",
    products: [
      {
        id: "jelly-green",
        offers: [
          { storeId: "sadovaya", price: 179000, availability: "low" },
          { storeId: "volskaya", price: 179000, availability: "available" },
          { storeId: "shevchenko", price: 179000, availability: "unknown" },
        ],
      },
      {
        id: "miniapp-only",
        availabilityManagedByWebsite: false,
        offers: [{ storeId: "sadovaya", price: 10000, availability: "unknown" }],
      },
      {
        id: "removed-from-website",
        offers: [{ storeId: "sadovaya", price: 10000, availability: "low" }],
      },
    ],
  };

  applyWebsiteSnapshot(seed, {
    updatedAt: 1797273701168,
    products: [
      {
        id: "jelly-green",
        offers: [
          { storeId: "sadovaya", price: 179000, availability: "unavailable" },
          { storeId: "volskaya", price: 179000, availability: "low" },
        ],
      },
    ],
  });

  assert.deepEqual(seed.products[0].offers, [
    { storeId: "sadovaya", price: 179000, availability: "unavailable" },
    { storeId: "volskaya", price: 179000, availability: "low" },
    { storeId: "shevchenko", price: 179000, availability: "unknown" },
  ]);
  assert.equal(seed.products[1].offers[0].availability, "unknown");
  assert.equal(seed.products[2].offers[0].availability, "unavailable");
  assert.equal(seed.updatedAt, "2026-12-14T18:41:41.168Z");
});

test("live website API overrides stale availability before reservation", async () => {
  const catalog = new CatalogService();
  const product = {
    id: "jelly-green",
    slug: "jelly-green",
    offers: [{ storeId: "sadovaya", price: 179000, availability: "low" }],
  };
  const prepared = {
    product,
    minPrice: 179000,
    bestAvailability: "low",
    availableStoresCount: 1,
  };
  catalog.seed = { products: [product] };
  catalog.prepared = [prepared];
  catalog.byId.set(product.id, prepared);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: product.id,
    offers: [{ storeId: "sadovaya", price: 179000, availability: "unavailable" }],
  }), { status: 200 });

  try {
    assert.equal(typeof catalog.refreshProductFromWebsite, "function");
    await catalog.refreshProductFromWebsite(product.id);
    assert.equal(product.offers[0].availability, "unavailable");
    assert.equal(prepared.bestAvailability, "unavailable");
    assert.equal(prepared.availableStoresCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("staff notification exactly matches website format and includes daily index", () => {
  const text = buildStaffMessage({
    publicId: "BN-000O0",
    customerName: "Саша",
    phone: "79608492335",
    storeName: "2-я Садовая, 4",
    storeAddress: "2-я Садовая ул., 4",
    comment: "",
    createdAt: "2026-12-14T10:51:00.000Z",
    status: "PENDING",
    dailyIndex: 5,
    items: [
      {
        name: "Набор Vaporesso XROS 6 MINI Pod Kit 1600mAh Jelly Green",
        quantity: 1,
      },
    ],
  });

  assert.equal(
    text,
    [
      "🛍 Новый запрос на резерв",
      "",
      "Номер: BN-000O0",
      "",
      "Магазин:",
      "2-я Садовая, 4",
      "2-я Садовая ул., 4",
      "",
      "Клиент:",
      "Имя: Саша",
      "Телефон: +7 960 849-23-35",
      "",
      "Товары:",
      "",
      "1. Набор Vaporesso XROS 6 MINI Pod Kit 1600mAh Jelly Green",
      "Количество: 1 шт.",
      "",
      "Комментарий:",
      "—",
      "",
      "Создан: 14.12.2026, 13:51 (МСК)",
      "",
      "Статус:",
      "Ожидает обработки",
      "",
      "Заявка №5 за день · Саратов 14.12.2026, 14:51 (МСК 13:51)",
    ].join("\n"),
  );
});

test("daily index continues the shared website sequence", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bunker-miniapp-counter-"));
  const counterPath = join(dataDir, "daily-counter.json");
  const previousCounter = process.env.RESERVATION_DAILY_COUNTER_PATH;
  const previousDataDir = process.env.RESERVATIONS_DATA_DIR;
  process.env.RESERVATION_DAILY_COUNTER_PATH = counterPath;
  process.env.RESERVATIONS_DATA_DIR = join(dataDir, "miniapp");
  writeFileSync(
    join(dataDir, "reservations.json"),
    JSON.stringify({
      requests: [
        { createdAt: new Date().toISOString(), dailyIndex: 7 },
      ],
    }),
  );

  try {
    assert.equal(await allocateReservationDailyIndex(new Date().toISOString()), 8);
    assert.equal(await allocateReservationDailyIndex(new Date().toISOString()), 9);
  } finally {
    if (previousCounter === undefined) delete process.env.RESERVATION_DAILY_COUNTER_PATH;
    else process.env.RESERVATION_DAILY_COUNTER_PATH = previousCounter;
    if (previousDataDir === undefined) delete process.env.RESERVATIONS_DATA_DIR;
    else process.env.RESERVATIONS_DATA_DIR = previousDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("reservation service rejects a stale available product after the live check", async () => {
  const catalog = new CatalogService();
  const product = {
    id: "jelly-green",
    slug: "jelly-green",
    name: "Jelly Green",
    offers: [{ storeId: "sadovaya", price: 179000, availability: "low" }],
  };
  const prepared = {
    product,
    minPrice: 179000,
    bestAvailability: "low",
    availableStoresCount: 1,
  };
  catalog.seed = {
    products: [product],
    stores: [{ id: "sadovaya", name: "2-я Садовая, 4" }],
  };
  catalog.prepared = [prepared];
  catalog.byId.set(product.id, prepared);
  catalog.storeIds.add("sadovaya");
  const service = new ReservationsService(null, catalog, null, null);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: product.id,
    offers: [{ storeId: "sadovaya", price: 179000, availability: "unavailable" }],
  }), { status: 200 });

  try {
    await assert.rejects(
      service.create({
        items: [{ productId: product.id, quantity: 1 }],
        storeId: "sadovaya",
        phone: "79608492335",
        comment: "",
        consent: true,
        consentTelegram: true,
      }, { telegramId: 1456772311 }, { notify: false }),
      /нет в наличии/i,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
