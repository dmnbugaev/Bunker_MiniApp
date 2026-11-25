#!/usr/bin/env node
/**
 * Смоук-тест API мини-приложения «Бункер» против запущенного сервера.
 *
 *   node scripts/smoke.mjs [baseUrl]
 *
 * Проверяет: health, дев-логин, мету каталога, каталог (поиск,
 * сортировки, фильтр магазина, пагинация), карточку товара, акции.
 * Проходит только в DEV_MODE=1 (вход тестовым пользователем).
 */
const BASE = (process.argv[2] ?? "http://127.0.0.1:3008").replace(/\/$/, "");

let passed = 0;
let failed = 0;

function check(name, condition, details = "") {
  if (condition) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name} ${details}`);
  }
}

async function get(path, token) {
  const started = Date.now();
  const response = await fetch(`${BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body, ms: Date.now() - started };
}

const health = await get("/api/health");
check("health", health.status === 200 && health.body?.ok === true);

const auth = await fetch(`${BASE}/api/auth/telegram`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}",
});
const authBody = await auth.json().catch(() => null);
// NestJS отвечает 201 на POST; вход недоступен только без DEV_MODE (401).
check("auth dev login", auth.ok === true && typeof authBody?.token === "string");
if (!auth.ok) {
  console.error("DEV_MODE=1 требуется для смоук-теста");
  process.exit(1);
}
const token = authBody.token;

const me = await get("/api/auth/me", token);
check("auth/me", me.status === 200 && me.body?.telegramId === 999000111);

const meta = await get("/api/catalog/meta", token);
check(
  "meta: каталог",
  meta.status === 200 &&
    meta.body.productsTotal > 0 &&
    meta.body.stores.length > 0 &&
    meta.body.categories.length > 0,
  `products=${meta.body?.productsTotal} stores=${meta.body?.stores?.length}`,
);
check(
  "meta: контент сети",
  Boolean(meta.body?.content?.seller?.shortName && meta.body?.content?.contacts?.phone),
);
check(
  "meta: только реальные города",
  (meta.body?.cities ?? []).every((city) => city.id !== "stores"),
);

const products = await get("/api/products?limit=20", token);
check(
  "каталог: первая страница",
  products.status === 200 &&
    products.body.items.length === 20 &&
    products.body.total === meta.body.productsTotal &&
    products.body.pageCount > 1,
);
check(
  "каталог: наличие по сети в списке",
  products.body.items.every((item) => item.bestAvailability !== undefined),
);

const search = await get("/api/products?q=darkside&limit=5", token);
check(
  "поиск: транслит darkside",
  search.status === 200 && search.body.total > 0 && search.body.items.length > 0,
  `total=${search.body?.total}`,
);

const layout = await get(
  `/api/products?q=${encodeURIComponent("darкside")}&limit=5`,
  token,
);
check("поиск: раскладка не ломает запрос", layout.status === 200);

const sortPrice = await get("/api/products?sort=price-asc&limit=30", token);
const prices = sortPrice.body?.items?.map((item) => item.minPrice ?? Infinity) ?? [];
const sorted = [...prices].sort((a, b) => a - b);
check(
  "сортировка price-asc",
  sortPrice.status === 200 &&
    prices.length === 30 &&
    prices.every((price, index) => price === sorted[index]),
);

const badSort = await get("/api/products?sort=hacker", token);
check("валидация sort → 400", badSort.status === 400);

const badStore = await get("/api/products?storeId=nonexistent", token);
check("валидация storeId → 400", badStore.status === 400);

const store = meta.body.stores.find((item) => item.cityId === "saratov");
const inStore = await get(`/api/products?storeId=${store.id}&limit=20`, token);
check(
  "каталог по магазину: offer у каждого товара",
  inStore.status === 200 &&
    inStore.body.items.every(
      (item) => item.offer && item.offer.price !== null && item.offer.price > 0,
    ),
);

const available = await get(
  `/api/products?storeId=${store.id}&available=1&limit=20`,
  token,
);
check(
  "фильтр «только в наличии»",
  available.status === 200 &&
    available.body.items.every((item) =>
      ["plenty", "available", "low"].includes(item.offer?.availability),
    ),
);

const page42 = await get("/api/products?limit=20&page=42", token);
check(
  "пагинация: clamp страницы",
  page42.status === 200 && page42.body.page <= page42.body.pageCount,
);

const slug = products.body.items[0].slug;
const detail = await get(`/api/products/${slug}?storeId=${store.id}`, token);
check(
  "карточка товара",
  detail.status === 200 &&
    detail.body.slug === slug &&
    Array.isArray(detail.body.offers) &&
    detail.body.offers.length > 0,
);
check(
  "карточка: цена магазина",
  detail.body.offer?.price ===
    detail.body.offers.find((offer) => offer.storeId === store.id)?.price,
);

const notFound = await get("/api/products/no-such-product", token);
check("404 на несуществующий товар", notFound.status === 404);

const category = meta.body.categories.find((item) => !item.parentId);
const byCategory = await get(
  `/api/products?category=${category.slug}&limit=5`,
  token,
);
check(
  "категория включает дочерние товары",
  byCategory.status === 200 && byCategory.body.total > 0,
);

const noAuth = await fetch(`${BASE}/api/reservations/mine`);
check("заявки без токена → 401", noAuth.status === 401);

const devReserve = await fetch(`${BASE}/api/reservations`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  },
  body: JSON.stringify({
    items: [{ productId: slug, quantity: 1 }],
    storeId: store.id,
    phone: "79001234567",
    comment: "",
    consent: true,
    consentTelegram: true,
  }),
});
check(
  "заявка в DEV_MODE отклоняется",
  devReserve.status === 400,
  `status=${devReserve.status}`,
);

const promos = await get("/api/promos", token);
check(
  "акции отвечают",
  promos.status === 200 && Array.isArray(promos.body.items),
  `items=${promos.body?.items?.length} source=${promos.body?.source}`,
);

const image = await fetch(`${BASE}/api/products/${slug}/image/0`);
check(
  "фото товара: 200 или аккуратный отказ",
  image.status === 200 || image.status === 404 || image.status === 502,
  `status=${image.status}`,
);

console.log(`\n${passed} ok, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
