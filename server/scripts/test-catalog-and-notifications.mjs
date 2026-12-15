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


// ------------------------------------------------------------------
// Hotfix: привязка Карты Лоя нативным контактом (request_contact)
// вместо заявки на кассу. Проверки на скомпилированном dist с
// поддельными fetch и Telegram-клиентом.
// ------------------------------------------------------------------
const { LoyaltyApiService } = require("../dist/bot/loyalty-api.service.js");
const { UpdatesService } = require("../dist/bot/updates.service.js");
const { Subject } = require("rxjs");

const CHAT_ID = 424242;
const USER_ID = 1456772311;

process.env.LOYALTY_API_URL = "https://loyalty.test";
process.env.LOYALTY_SERVICE_TOKEN = "test-service-token";

function stubFetch(impl) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return impl(url, options);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test("registerContact posts to /bot/register with contactUserId and maps statuses", async () => {
  const seen = [];
  const stub = stubFetch(async (_url, options) => {
    seen.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ status: "created" }), { status: 200 });
  });
  try {
    const service = new LoyaltyApiService();
    const outcome = await service.registerContact(USER_ID, USER_ID, "someone", "79001234567");
    assert.equal(outcome.kind, "created");
    assert.equal(stub.calls.length, 1);
    assert.ok(stub.calls[0].url.endsWith("/v1/integrations/bot/register"));
    assert.equal(stub.calls[0].options.headers["X-Service-Token"], "test-service-token");
    assert.deepEqual(seen[0], {
      tenantSlug: "bunker",
      telegramUserId: USER_ID,
      contactUserId: USER_ID,
      username: "someone",
      phone: "79001234567",
    });
  } finally {
    stub.restore();
  }
});

test("registerContact maps linked_existing, already_bound and error statuses", async () => {
  const service = new LoyaltyApiService();
  const cases = [
    [{ status: 200, body: { status: "linked_existing" } }, "linked_existing"],
    [{ status: 200, body: { status: "already_bound" } }, "already_bound"],
    [{ status: 400, body: {} }, "invalid_contact"],
    [{ status: 409, body: {} }, "conflict"],
    [{ status: 429, body: {} }, "rate_limited"],
    [{ status: 500, body: {} }, "error"],
  ];
  for (const [response, expected] of cases) {
    const stub = stubFetch(
      async () =>
        new Response(JSON.stringify(response.body), { status: response.status }),
    );
    try {
      const outcome = await service.registerContact(USER_ID, USER_ID, undefined, "79001234567");
      assert.equal(outcome.kind, expected, `HTTP ${response.status}`);
    } finally {
      stub.restore();
    }
  }
  const failing = stubFetch(async () => {
    throw new Error("network down");
  });
  try {
    const outcome = await service.registerContact(USER_ID, USER_ID, undefined, "79001234567");
    assert.equal(outcome.kind, "error");
  } finally {
    failing.restore();
  }
});

function fakeTelegramBot() {
  const sent = [];
  return {
    sent,
    updates$: new Subject(),
    async sendMessage(chatId, text, options = {}) {
      sent.push({ chatId, text, options });
      return true;
    },
    async editMessageText() {
      return false;
    },
    async answerCallbackQuery() {
      return true;
    },
  };
}

function makeUpdatesService(loyalty) {
  const bot = fakeTelegramBot();
  const staffBot = fakeTelegramBot();
  const catalog = {
    meta: () => ({ stores: [], cities: [], content: { contacts: {} } }),
    query: () => ({ items: [] }),
  };
  const reservations = { listForUser: async () => [] };
  const service = new UpdatesService(bot, staffBot, reservations, catalog, loyalty);
  service.onModuleInit();
  return { service, bot };
}

async function flush() {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function contactUpdate(userId, contactUserId) {
  return {
    update_id: 1,
    message: {
      message_id: 10,
      from: { id: userId, username: "someone", first_name: "Саша" },
      chat: { id: CHAT_ID, type: "private" },
      contact: { phone_number: "79001234567", user_id: contactUserId },
    },
  };
}

test("loy:bind shows request_contact keyboard; own contact binds the card", async () => {
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (telegramUserId, contactUserId, username, phone) => {
      registered.push({ telegramUserId, contactUserId, username, phone });
      return { kind: "created" };
    },
    cardStatus: async () => ({
      kind: "bound",
      phone: "79001234567",
      firstName: "Саша",
      lastName: null,
    }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  try {
    bot.updates$.next({
      update_id: 1,
      callback_query: {
        id: "cb1",
        from: { id: USER_ID, first_name: "Саша" },
        data: "loy:bind",
        message: { message_id: 5, chat: { id: CHAT_ID } },
      },
    });
    await flush();
    const prompt = bot.sent.find((msg) => msg.options.replyKeyboard);
    assert.ok(prompt, "ожидается сообщение с reply-клавиатурой");
    assert.deepEqual(prompt.options.replyKeyboard, [
      [{ text: "📱 Поделиться номером", request_contact: true }],
    ]);

    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    assert.deepEqual(registered, [
      {
        telegramUserId: USER_ID,
        contactUserId: USER_ID,
        username: "someone",
        phone: "79001234567",
      },
    ]);
    const done = bot.sent.find((msg) => msg.options.removeKeyboard === true);
    assert.ok(done, "после успеха reply-клавиатура убирается");
    const bound = bot.sent.find((msg) => msg.text.includes("Карта Лоя привязана"));
    assert.ok(bound, "показывается экран привязанной карты");
  } finally {
    service.onModuleDestroy();
  }
});

test("foreign contact is rejected and never reaches Loyalty", async () => {
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (...args) => {
      registered.push(args);
      return { kind: "created" };
    },
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  try {
    bot.updates$.next({
      update_id: 1,
      callback_query: {
        id: "cb1",
        from: { id: USER_ID, first_name: "Саша" },
        data: "loy:bind",
        message: { message_id: 5, chat: { id: CHAT_ID } },
      },
    });
    await flush();
    bot.updates$.next(contactUpdate(USER_ID, 999999));
    await flush();
    assert.equal(registered.length, 0);
    assert.ok(
      bot.sent.some((msg) => msg.text.includes("чужой контакт")),
      "чужой контакт отклоняется с пояснением",
    );
  } finally {
    service.onModuleDestroy();
  }
});

test("contact outside the binding scenario creates nothing", async () => {
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (...args) => {
      registered.push(args);
      return { kind: "created" };
    },
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  try {
    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    assert.equal(registered.length, 0);
    assert.equal(bot.sent.length, 0);
  } finally {
    service.onModuleDestroy();
  }
});


// ------------------------------------------------------------------
// Review fixes: очередь повторов сохраняет replyKeyboard/removeKeyboard;
// link deep-link сбрасывает ожидания контактов; терминальные ответы
// сайтового сценария снимают reply-клавиатуру.
// ------------------------------------------------------------------
const { TelegramService } = require("../dist/telegram/telegram.service.js");

test("queued retry preserves replyKeyboard and restores it on flush", async () => {
  const service = new TelegramService({ name: "test", token: "fake", polling: false });
  const payloads = [];
  // Сетевой сбой → сообщение уходит в отложенную очередь.
  service.call = async (_method, payload) => {
    payloads.push(payload);
    return { ok: false, description: "ECONNRESET" };
  };
  const replyKeyboard = [[{ text: "📱 Поделиться номером", request_contact: true }]];
  try {
    await service.sendMessageDetailed(CHAT_ID, "bind", { replyKeyboard });
    assert.equal(service.queue.length, 1);
    assert.deepEqual(service.queue[0].replyKeyboard, replyKeyboard);

    // Канал восстановился — повтор обязан нести тот же request_contact.
    service.call = async (_method, payload) => {
      payloads.push(payload);
      return { ok: true, result: true };
    };
    await service.flushQueue();
    assert.equal(service.queue.length, 0);
    assert.deepEqual(payloads.at(-1).reply_markup, {
      keyboard: replyKeyboard,
      resize_keyboard: true,
      one_time_keyboard: true,
    });
  } finally {
    service.onModuleDestroy();
  }
});

test("queued retry preserves removeKeyboard and restores it on flush", async () => {
  const service = new TelegramService({ name: "test", token: "fake", polling: false });
  const payloads = [];
  service.call = async (_method, payload) => {
    payloads.push(payload);
    return { ok: false, description: "ECONNRESET" };
  };
  try {
    await service.sendMessageDetailed(CHAT_ID, "done", { removeKeyboard: true });
    assert.equal(service.queue.length, 1);
    assert.equal(service.queue[0].removeKeyboard, true);

    service.call = async (_method, payload) => {
      payloads.push(payload);
      return { ok: true, result: true };
    };
    await service.flushQueue();
    assert.equal(service.queue.length, 0);
    assert.deepEqual(payloads.at(-1).reply_markup, { remove_keyboard: true });
  } finally {
    service.onModuleDestroy();
  }
});

function textUpdate(text) {
  return {
    update_id: 1,
    message: {
      message_id: 20,
      from: { id: USER_ID, username: "someone", first_name: "Саша" },
      chat: { id: CHAT_ID, type: "private" },
      text,
    },
  };
}

function bindUpdate() {
  return {
    update_id: 2,
    callback_query: {
      id: "cb-bind",
      from: { id: USER_ID, first_name: "Саша" },
      data: "loy:bind",
      message: { message_id: 5, chat: { id: CHAT_ID } },
    },
  };
}

function makeSiteFetch(routes, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const href = String(url);
    if (href.includes("/api/internal/telegram/")) {
      routes.push({ url: href, body: JSON.parse(options.body) });
      return impl(href);
    }
    return new Response("{}", { status: 404 });
  };
  return () => {
    globalThis.fetch = original;
  };
}

const LINK_TOKEN = "linktoken1234567890";
const LOGIN_NONCE = "loginnonce12345678";

test("link deep-link clears card wait and removes the stale reply keyboard", async () => {
  process.env.TELEGRAM_LINK_SECRET = "test-link-secret";
  process.env.BUNKER_SITE_API_URL = "https://site.test";
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (...args) => {
      registered.push(args);
      return { kind: "created" };
    },
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  const siteCalls = [];
  const restore = makeSiteFetch(siteCalls, async () =>
    new Response(JSON.stringify({ ok: true, message: "Привязано" }), { status: 200 }),
  );
  try {
    bot.updates$.next(bindUpdate());
    await flush();
    assert.ok(bot.sent.some((msg) => msg.options.replyKeyboard));

    bot.updates$.next(textUpdate(`/start link-${LINK_TOKEN}`));
    await flush();
    assert.ok(
      siteCalls.some((call) => call.url.includes("/api/internal/telegram/link")),
      "токен link передан на сайт",
    );
    const linkAnswer = bot.sent.at(-1);
    assert.equal(linkAnswer.text, "Привязано");
    assert.equal(
      linkAnswer.options.removeKeyboard,
      true,
      "устаревшая reply-клавиатура снимается ответом link",
    );

    // Ожидание карты сброшено: свой контакт больше не уходит в Loyalty.
    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    assert.equal(registered.length, 0);
    assert.ok(
      !siteCalls.some((call) => call.url.includes("/api/internal/telegram/contact")),
      "контакт не уходит в сценарий сайта",
    );
  } finally {
    restore();
    service.onModuleDestroy();
  }
});

test("login request clears the card wait; contact goes to the site", async () => {
  process.env.TELEGRAM_LINK_SECRET = "test-link-secret";
  process.env.BUNKER_SITE_API_URL = "https://site.test";
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (...args) => {
      registered.push(args);
      return { kind: "created" };
    },
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  const siteCalls = [];
  const restore = makeSiteFetch(siteCalls, async () =>
    new Response(JSON.stringify({ ok: true, message: "Код отправлен" }), { status: 200 }),
  );
  try {
    bot.updates$.next(bindUpdate());
    await flush();
    bot.updates$.next(textUpdate(`/start login-${LOGIN_NONCE}`));
    await flush();
    // Новая reply-клавиатура сайта заменяет клавиатуру карты.
    assert.ok(bot.sent.at(-1).options.replyKeyboard);

    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    assert.equal(registered.length, 0, "контакт не уходит в Loyalty");
    const contactCall = siteCalls.find((call) =>
      call.url.includes("/api/internal/telegram/contact"),
    );
    assert.ok(contactCall, "контакт ушёл на сайт (login)");
    assert.equal(contactCall.body.purpose, "login");
    assert.equal(contactCall.body.nonce, LOGIN_NONCE);
  } finally {
    restore();
    service.onModuleDestroy();
  }
});

test("loy:bind clears the auth wait; contact goes to Loyalty", async () => {
  process.env.TELEGRAM_LINK_SECRET = "test-link-secret";
  process.env.BUNKER_SITE_API_URL = "https://site.test";
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (...args) => {
      registered.push(args);
      return { kind: "already_bound" };
    },
    cardStatus: async () => ({
      kind: "bound",
      phone: "79001234567",
      firstName: "Саша",
      lastName: null,
    }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  const siteCalls = [];
  const restore = makeSiteFetch(siteCalls, async () =>
    new Response(JSON.stringify({ ok: true, message: "ok" }), { status: 200 }),
  );
  try {
    bot.updates$.next(textUpdate(`/start recover-${LOGIN_NONCE}`));
    await flush();
    bot.updates$.next(bindUpdate());
    await flush();
    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    assert.equal(registered.length, 1, "контакт ушёл в Loyalty (register)");
    assert.ok(
      !siteCalls.some((call) => call.url.includes("/api/internal/telegram/contact")),
      "контакт не уходит на сайт",
    );
  } finally {
    restore();
    service.onModuleDestroy();
  }
});

test("expired auth wait answers with removeKeyboard and never calls the site", async () => {
  process.env.TELEGRAM_LINK_SECRET = "test-link-secret";
  const loyalty = {
    configured: true,
    registerContact: async () => ({ kind: "created" }),
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  const siteCalls = [];
  const restore = makeSiteFetch(siteCalls, async () =>
    new Response(JSON.stringify({ ok: true, message: "ok" }), { status: 200 }),
  );
  try {
    // Истёкшее ожидание login — как будто пользователь нажал кнопку поздно.
    service.authContactWait.set(CHAT_ID, {
      purpose: "login",
      nonce: LOGIN_NONCE,
      expiresAt: Date.now() - 1000,
    });
    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    const answer = bot.sent.at(-1);
    assert.ok(answer.text.includes("истекло"));
    assert.equal(answer.options.removeKeyboard, true);
    assert.equal(siteCalls.length, 0);
  } finally {
    restore();
    service.onModuleDestroy();
  }
});

test("site network failure answers with removeKeyboard", async () => {
  process.env.TELEGRAM_LINK_SECRET = "test-link-secret";
  process.env.BUNKER_SITE_API_URL = "https://site.test";
  const loyalty = {
    configured: true,
    registerContact: async () => ({ kind: "created" }),
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  const siteCalls = [];
  const restore = makeSiteFetch(siteCalls, async () => {
    throw new Error("network down");
  });
  try {
    bot.updates$.next(textUpdate(`/start login-${LOGIN_NONCE}`));
    await flush();
    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    const answer = bot.sent.at(-1);
    assert.ok(answer.text.includes("Сайт не ответил"));
    assert.equal(answer.options.removeKeyboard, true);
  } finally {
    restore();
    service.onModuleDestroy();
  }
});

test("menu navigation cancels the card wait and removes the reply keyboard", async () => {
  const registered = [];
  const loyalty = {
    configured: true,
    registerContact: async (...args) => {
      registered.push(args);
      return { kind: "created" };
    },
    cardStatus: async () => ({ kind: "not_bound" }),
  };
  const { service, bot } = makeUpdatesService(loyalty);
  try {
    bot.updates$.next(bindUpdate());
    await flush();
    bot.updates$.next({
      update_id: 3,
      callback_query: {
        id: "cb-nav",
        from: { id: USER_ID, first_name: "Саша" },
        data: "menu:stores",
        message: { message_id: 6, chat: { id: CHAT_ID } },
      },
    });
    await flush();
    const cancel = bot.sent.find((msg) => msg.text.includes("Привязка карты отменена"));
    assert.ok(cancel, "навигация подтверждает отмену привязки");
    assert.equal(cancel.options.removeKeyboard, true);

    bot.updates$.next(contactUpdate(USER_ID, USER_ID));
    await flush();
    assert.equal(registered.length, 0, "после отмены контакт не создаёт карту");
  } finally {
    service.onModuleDestroy();
  }
});
