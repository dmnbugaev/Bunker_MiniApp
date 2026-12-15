#!/usr/bin/env node
/**
 * Готовит данные мини-приложения из проекта сайта «Бункер»
 * (BUNKER_WEBROOT):
 *  - data/catalog-seed.json  — каталог из снимка МойСклад
 *    (.cache/moysklad/catalog.json): юридическая классификация и правила
 *    публикации уже применены сайтом, здесь они только сохраняются;
 *  - полное дерево категорий: снимок содержит папки с товарами, мини-
 *    приложение дополнительно добирает пустые подпапки из API МойСклад
 *    (productfolder) — только в пределах корней, уже опубликованных
 *    сайтом (неопубликованные корни остаются скрытыми);
 *  - data/promos-seed.json   — активные акции из промо-хранилища сайта
 *  - data/promos-media/      — изображения акций (snapshot: <promoId>.<ext>)
 *
 * У каждого товара записывается firstSeenAt — дата первого появления
 * в приложении: для известных товаров переносится из прошлого сида
 * (замораживается), для новых — момент синка. «МойСклад» не отдаёт дату
 * создания товара, а его «updated» меняется при любой правке, поэтому
 * раздел «Новинки» сортируется именно по firstSeenAt: правка старого
 * товара не двигает его в новинках.
 *
 * Магазины: публикуются точки реальных городов; группа «Магазины»
 * (cityId "stores" — склады без группы в «МойСклад») не публикуется:
 * это внутренние склады, скрытые и с сайта (MOYSKLAD_INTERNAL_STORES).
 *
 * Ветки «Шайбы», «Пластинки» и «ICE FOX» (жидкости) публикуются только
 * в мини-приложении по решению владелицы 11.11.2026 — сайт их не
 * показывает; товары берутся прямо из МойСклад, наличие по точкам не
 * публикуется (availability "unknown"). Точка «Шевченко, 30» —
 * справочная: учётного склада в МойСклад нет, цены сетевые, наличие
 * «уточняется» (EXTRA_STORES ниже).
 */
import {
  existsSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from "node:fs";
import { resolve, extname } from "node:path";
import { loadEnvFile } from "./lib.mjs";

loadEnvFile();

const WEBROOT = resolve(
  process.cwd(),
  process.env.BUNKER_WEBROOT?.trim() || "../../Bunker_WebSite",
);
const SNAPSHOT = resolve(WEBROOT, ".cache/moysklad/catalog.json");
const PROMOS_FILE = resolve(WEBROOT, ".data/promos/promos.json");
const PROMOS_MEDIA = resolve(WEBROOT, ".data/promos/media");
const OUT_DIR = resolve(process.cwd(), "data");
const MS_API = "https://api.moysklad.ru/api/remap/1.2";

// Публикуемые классы — как в shared/legal/classification.ts сайта.
// Снимок сайта уже отфильтрован по ним; фильтр остаётся страховкой.
const PUBLISHABLE = new Set([
  "UNREGULATED",
  "ACCESSORY",
  "REGULATED_NICOTINE",
  "REGULATED_TOBACCO",
  "REGULATED_DEVICE",
  "REGULATED_POUCH",
  "REGULATED_HOOKAH",
]);

// Скрытые владельцем подпапки (shared/legal/classification.ts →
// HIDDEN_SUBCATEGORY_IDS): пустые подпапки этих веток не публикуются.
const HIDDEN_SUBTREE_IDS = new Set([
  "7dfeb8f0-d55f-11f1-0a80-1d67002e42e8", // «РЕМОНТ с магазинов» (Vape Express)
]);

// Ветки, публикуемые ТОЛЬКО в мини-приложении по решению владелицы
// 11.11.2026 (сайт их не показывает — классификация сайта скрыла эти
// корни/подпапки 31.10 и 04.11.2026). Товары берутся прямо из МойСклад,
// юридический класс назначается здесь. Наличие по точкам у таких
// товаров не публикуется (availability "unknown" — «Наличие
// уточняется»): их можно добавлять в список и резервировать, но
// фактических пометок «в каком магазине есть» не даём.
const EXTRA_CATEGORIES = [
  {
    id: "bf9c3f5a-3688-11f0-0a80-159700015f68",
    name: "Шайбы",
    parentId: undefined,
    // Никотиновые шайбы-паучи — класс как у «Жевательного табака» сайта.
    legalClass: "REGULATED_POUCH",
  },
  {
    id: "06c77f94-3689-11f0-0a80-098d00017826",
    name: "Пластинки",
    parentId: undefined,
    // Никотиновые пластинки (Velo, Loop и т.п.) — тот же класс паучей.
    legalClass: "REGULATED_POUCH",
  },
  {
    id: "a73f8c59-aaac-11f1-0a80-144000238a99",
    name: "ICE FOX",
    // Подпапка «Жидкостей» в МойСклад; parentId переносится, только
    // если родитель уже опубликован, иначе ветка уходит корнем.
    parentId: "1235af7b-367f-11f0-0a80-03030000eedd",
    legalClass: "REGULATED_NICOTINE",
  },
];

// Жидкости «ICE FOX», лежащие в МойСклад мимо своей папки (сайт скрывает
// их префиксом имени — HIDDEN_PRODUCT_NAME_PREFIXES): в мини-апп
// публикуем вместе с папкой.
const EXTRA_NAME_PREFIXES = ["Жидкость ICE FOX"];

// Точки без учётного склада в МойСклад: публикуются справочно — в
// каталоге и списке магазинов; цены сетевые, наличие «уточняется».
const EXTRA_STORES = [
  {
    id: "bunker-store-saratov-shevchenko-30",
    cityId: "saratov",
    name: "Шевченко, 30",
    address: "ул. Шевченко, 30",
  },
];

// Дубли корневых групп МойСклад («и»/«/» — одна и та же полка на витрине):
// товары и подпапки переклеиваются в каноничную категорию, дубль не
// публикуется. Ключ — имя дубля, значение — каноничное имя.
const CATEGORY_ALIASES = new Map([
  ["Картриджи и Испарители", "Картриджи / Испарители"],
]);

// Контакты сети, реквизиты и комиссионный сервис — из
// shared/content/bunker.ts / shared/content/legal.ts сайта
// (предоставлены владелицей 24–26.10.2026).
const NETWORK_HOURS = "Ежедневно, 8:00–01:00";
const CONTENT = {
  contacts: {
    phone: "+7 (8452) 99-15-59",
    phoneHref: "tel:+78452991559",
    email: "info@bunker.example",
    vk: "https://vk.ru/bunker_vape",
    telegram: "https://t.me/bunker_store",
    instagram: "https://www.instagram.com/bunker_srtv/",
    hours: NETWORK_HOURS,
  },
  seller: {
    legalName: "Индивидуальный предприниматель Матвеева Алина Александровна",
    shortName: "ИП Матвеева А. А.",
    inn: "645332157743",
    ogrnip: "326645700028020",
  },
  vapeExpress: {
    name: "Vape Express",
    vk: "https://vk.ru/vape.express",
    telegram: "https://t.me/VapeExpress",
    services: ["Трейд-ин", "Срочный выкуп", "Продажа б/у", "Ремонт устройств"],
  },
};

async function main() {
  if (!existsSync(SNAPSHOT)) {
    console.error(`Снимок не найден: ${SNAPSHOT}`);
    console.error("Сначала обновите каталог сайта: npm run catalog:sync (в Bunker_WebSite)");
    process.exit(1);
  }
  console.log("Читаю снимок:", SNAPSHOT);
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, "utf8"));

  // Города и магазины: только реальные города сети. Группа «Магазины»
  // (cityId "stores") — внутренние склады без группы, сайт их скрывает.
  const keptStores = snapshot.meta.stores.filter(
    (store) => store.cityId !== "stores",
  );
  const keptStoreIds = new Set(keptStores.map((store) => store.id));
  const cityIds = [...new Set(keptStores.map((store) => store.cityId))];
  const cities = snapshot.meta.cities.filter((city) => cityIds.includes(city.id));
  const dropped = snapshot.meta.stores.length - keptStores.length;
  const stores = keptStores.map((store) => ({
    id: store.id,
    cityId: store.cityId,
    name: store.name,
    address: store.address ?? undefined,
    // Индивидуальных часов у точек сети нет — общий режим сети.
    hours: NETWORK_HOURS,
  }));
  if (dropped > 0) {
    console.log(`Скрыто складов без группы («Магазины»): ${dropped}`);
  }
  // Справочные точки без учётного склада (см. EXTRA_STORES) — в список
  // магазинов и в адресаты заявок; офферы им строятся ниже по сетевым
  // ценам с availability "unknown".
  const allStores = [
    ...stores,
    ...EXTRA_STORES.map((store) => ({
      ...store,
      hours: NETWORK_HOURS,
    })),
  ];
  const offerStoreIds = [
    ...keptStores.map((store) => store.id),
    ...EXTRA_STORES.map((store) => store.id),
  ];

  // Идентификаторы дублей категорий → каноничные (по именам из снимка).
  const snapshotCategoryByName = new Map(
    snapshot.meta.categories.map((category) => [category.name, category]),
  );
  const aliasIdToTarget = new Map();
  for (const [aliasName, targetName] of CATEGORY_ALIASES) {
    const alias = snapshotCategoryByName.get(aliasName);
    const target = snapshotCategoryByName.get(targetName);
    if (alias && target && alias.id !== target.id) {
      aliasIdToTarget.set(alias.id, target.id);
    } else {
      console.warn(
        `CATEGORY_ALIASES: не найдено соответствие «${aliasName}» → «${targetName}» в снимке`,
      );
    }
  }

  // Даты первого появления из прошлого сида: переносятся как есть
  // (заморожены). Для товаров прошлого сида без firstSeenAt (сид
  // создан до появления механизма) берётся его publishedAt — миграция
  // один раз, дальше дата уже заморожена.
  const PREV_SEED = resolve(OUT_DIR, "catalog-seed.json");
  const prevFirstSeen = new Map();
  if (existsSync(PREV_SEED)) {
    try {
      const prev = JSON.parse(readFileSync(PREV_SEED, "utf8"));
      for (const product of prev.products ?? []) {
        prevFirstSeen.set(
          product.id,
          product.firstSeenAt ?? product.publishedAt ?? "",
        );
      }
    } catch {
      console.warn("Прошлый catalog-seed.json повреждён — даты появления не переносятся");
    }
  }
  const syncedAt = new Date().toISOString();

  const products = [];
  for (const product of snapshot.products) {
    if (!PUBLISHABLE.has(product.legalClass)) continue;
    const offers = (product.offers ?? []).filter(
      (offer) => offer.price > 0 && keptStoreIds.has(offer.storeId),
    );
    if (offers.length === 0) continue;
    // Товар из папки-дубля относится к каноничной категории.
    const categoryId =
      aliasIdToTarget.get(product.categoryId) ?? product.categoryId;
    const rawCategoryName = product.categoryName ?? "";
    const categoryName = CATEGORY_ALIASES.has(rawCategoryName)
      ? CATEGORY_ALIASES.get(rawCategoryName)
      : rawCategoryName;
    products.push({
      id: product.id,
      slug: product.slug,
      sku: product.sku,
      name: product.name,
      categoryId,
      categoryName: categoryName || undefined,
      unit: product.unit ?? undefined,
      agePublic: Boolean(product.agePublic),
      legalClass: product.legalClass,
      // Сайт публикует описания всех классов (решение владельца
      // 10.10.2026, docs/COMPLIANCE.md).
      ...(product.description
        ? { description: String(product.description).slice(0, 2000) }
        : {}),
      // Идентификаторы фотографий МойСклад: бинарные данные отдаёт
      // images-эндпоинт сервера по запросу (токен — только на сервере).
      images: (product.images ?? []).slice(0, 5).map((image) => ({
        id: String(image.id ?? ""),
        alt: String(image.alt ?? product.name),
      })),
      attributes: (product.attributes ?? [])
        .filter((attribute) => attribute.value)
        .slice(0, 12)
        .map((attribute) => ({
          code: String(attribute.code ?? ""),
          name: String(attribute.name ?? ""),
          value: String(attribute.value ?? ""),
        })),
      offers: [
        ...offers.map((offer) => ({
          storeId: offer.storeId,
          price: offer.price,
          availability: offer.availability,
        })),
        // Справочные точки: сетевая цена, наличие не помечаем —
        // остатков МойСклад по ним нет.
        ...EXTRA_STORES.map((store) => ({
          storeId: store.id,
          price: Math.min(...offers.map((offer) => offer.price)),
          availability: "unknown",
        })),
      ],
      publishedAt: product.publishedAt,
      // Замороженная дата первого появления в приложении (см. шапку).
      firstSeenAt: prevFirstSeen.get(product.id) ?? syncedAt,
      availabilityManagedByWebsite: true,
    });
  }

  // Ветки, публикуемые только в мини-приложении (EXTRA_CATEGORIES):
  // товары берутся прямо из МойСклад, офферы — сетевая цена во всех
  // точках с availability "unknown" (наличие по этим веткам не
  // помечается, см. шапку файла).
  const snapshotProductIds = new Set(snapshot.products.map((item) => item.id));
  const extraCategoriesById = new Map(
    EXTRA_CATEGORIES.map((category) => [category.id, category]),
  );
  const liquidCategory = EXTRA_CATEGORIES.find(
    (category) => category.name === "ICE FOX",
  );
  const msProducts = await fetchAllProducts();
  // Товары этих веток лежат не только в самих корнях, но и в подпапках
  // (например, «KASTA» внутри «Шайб»/«Пластинок» — одноразки KASTA
  // CLASSIC 101/PHOBIA, решение владелицы 25.11.2026). Категорию ищем
  // по всей цепочке родителей папки товара.
  // Страховка: пустая выборка при живом токене означает сбой API —
  // продолжать нельзя, иначе сид перезапишется без сотен товаров
  // мини-апп-веток (пропускаем только законный офлайн-режим без токена).
  if (msProducts.length === 0 && moySkladToken()) {
    throw new Error(
      "API МойСклад не отдал товары — синк прерван, прошлый seed сохранён",
    );
  }
  const extraFolderById = await fetchAllFolders();
  const resolveExtraCategory = (folderId) => {
    let id = folderId;
    for (let depth = 0; id && depth < 16; depth += 1) {
      const category = extraCategoriesById.get(id);
      if (category) return category;
      id = extraFolderById.get(id)?.parentId;
    }
    return undefined;
  };
  let extraCount = 0;
  for (const item of msProducts) {
    const folderId = idOfFolder(item.productFolder);
    let category = resolveExtraCategory(folderId);
    // Жидкости бренда, лежащие в МойСклад мимо своей папки, — в ветку
    // «ICE FOX» (сайт их скрывает префиксом имени).
    if (
      !category &&
      liquidCategory &&
      EXTRA_NAME_PREFIXES.some((prefix) =>
        String(item.name ?? "").startsWith(prefix),
      )
    ) {
      category = liquidCategory;
    }
    if (!category) continue;
    if (snapshotProductIds.has(item.id)) continue; // уже в снимке сайта
    const price = (item.salePrices ?? []).find((entry) => entry.value > 0);
    if (!price) continue; // «товар без цены не виден» — общее правило
    products.push({
      id: item.id,
      slug: item.id,
      sku: item.article || item.code || item.id,
      name: item.name,
      categoryId: category.id,
      categoryName: category.name,
      unit: "1 шт",
      agePublic: false,
      legalClass: category.legalClass,
      ...(item.description?.trim()
        ? { description: String(item.description).trim().slice(0, 2000) }
        : {}),
      images: Array.from(
        { length: Math.min(5, item.images?.meta?.size ?? 0) },
        (_, index) => ({ id: `${item.id}-${index}`, alt: item.name }),
      ),
      attributes: (item.attributes ?? [])
        .filter((attribute) => typeof attribute.value === "string" && attribute.value)
        .slice(0, 12)
        .map((attribute) => ({
          code: String(attribute.id ?? attribute.name ?? ""),
          name: String(attribute.name ?? "Характеристика"),
          value: String(attribute.value),
        })),
      offers: offerStoreIds.map((storeId) => ({
        storeId,
        price: Math.round(price.value),
        availability: "unknown",
      })),
      publishedAt: item.updated
        ? String(item.updated).replace(" ", "T") + "Z"
        : syncedAt,
      firstSeenAt: prevFirstSeen.get(item.id) ?? syncedAt,
      availabilityManagedByWebsite: false,
    });
    extraCount += 1;
  }
  if (EXTRA_CATEGORIES.length > 0) {
    console.log(
      `Мини-апп ветки (${EXTRA_CATEGORIES.map((category) => category.name).join("/")}): ` +
        `${extraCount} товаров, наличие — «уточняется»`,
    );
  }

  // Категории: снимок сайта (папки с товарами) + пустые подпапки из
  // полного дерева МойСклад. Корень подпапки обязан быть опубликован
  // сайтом — неопубликованные корни (юридическая классификация, решение
  // владельца) остаются скрытыми вместе со всей веткой.
  const snapshotCategories = snapshot.meta.categories;
  const publishableRootIds = new Set(
    snapshotCategories
      .filter((category) => !category.parentId)
      .map((category) => category.id),
  );
  const snapshotById = new Map(
    snapshotCategories.map((category) => [category.id, category]),
  );

  const folderById = extraFolderById; // дерево папок уже загружено выше
  const categories = [];
  const seen = new Set();
  // Сначала категории снимка — их имена и slug уже согласованы сайтом.
  for (const category of snapshotCategories) {
    if (seen.has(category.id)) continue;
    if (aliasIdToTarget.has(category.id)) continue; // папка-дубль
    seen.add(category.id);
    categories.push({
      id: category.id,
      slug: category.slug,
      name: category.name,
      parentId: aliasIdToTarget.get(category.parentId) ?? category.parentId ?? undefined,
      productCount: 0,
    });
  }
  // Ветки мини-приложения (Шайбы/Пластинки/ICE FOX): slug = id папки
  // МойСклад, как у пустых подпапок ниже. Регистрируются до обхода
  // дерева, чтобы «ICE FOX» не дублировалась пустой подпапкой.
  for (const category of EXTRA_CATEGORIES) {
    if (seen.has(category.id)) continue;
    seen.add(category.id);
    categories.push({
      id: category.id,
      slug: category.id,
      name: category.name,
      // Родитель переносится, только если он опубликован в сидe.
      parentId:
        category.parentId && seen.has(category.parentId)
          ? category.parentId
          : undefined,
      productCount: 0,
    });
  }
  // Затем пустые подпапки из полного дерева (не из снимка).
  let emptyFolders = 0;
  const rootOf = (folder) => {
    let current = folder;
    const guard = new Set();
    while (current?.parentId) {
      if (guard.has(current.id)) return null;
      guard.add(current.id);
      current = folderById.get(current.parentId);
    }
    return current ?? null;
  };
  const isUnderHidden = (folder) => {
    let current = folder;
    const guard = new Set();
    while (current) {
      if (guard.has(current.id)) return true;
      guard.add(current.id);
      if (HIDDEN_SUBTREE_IDS.has(current.id)) return true;
      current = current.parentId ? folderById.get(current.parentId) : null;
    }
    return false;
  };
  for (const folder of folderById.values()) {
    if (seen.has(folder.id)) continue;
    if (aliasIdToTarget.has(folder.id)) continue; // папка-дубль
    const root = rootOf(folder);
    if (!root || !publishableRootIds.has(root.id)) continue;
    if (isUnderHidden(folder)) continue;
    seen.add(folder.id);
    categories.push({
      id: folder.id,
      slug: folder.id,
      name: folder.name,
      parentId: aliasIdToTarget.get(folder.parentId) ?? folder.parentId ?? undefined,
      productCount: 0,
    });
    emptyFolders += 1;
  }

  // Счётчики товаров: собственные + все потомки (родитель включает
  // товары дочерних папок) — то же правило, что в каталоге.
  const ownCount = new Map();
  for (const product of products) {
    ownCount.set(product.categoryId, (ownCount.get(product.categoryId) ?? 0) + 1);
  }
  const childrenOf = new Map();
  for (const category of categories) {
    if (!category.parentId || !seen.has(category.parentId)) {
      if (category.parentId && !seen.has(category.parentId)) {
        category.parentId = undefined;
      }
      if (!category.parentId) continue;
    }
    const list = childrenOf.get(category.parentId) ?? [];
    list.push(category.id);
    childrenOf.set(category.parentId, list);
  }
  const totalCount = (id, guard = new Set()) => {
    if (guard.has(id)) return 0;
    guard.add(id);
    let sum = ownCount.get(id) ?? 0;
    for (const child of childrenOf.get(id) ?? []) sum += totalCount(child, guard);
    return sum;
  };
  const kept = categories.map((category) => ({
    ...category,
    productCount: totalCount(category.id),
  }));

  mkdirSync(OUT_DIR, { recursive: true });
  const seed = {
    version: 1,
    source: "moysklad-snapshot via Bunker_WebSite",
    updatedAt: snapshot.updatedAt
      ? new Date(Number(snapshot.updatedAt) || snapshot.updatedAt).toISOString()
      : new Date().toISOString(),
    cities,
    stores: allStores,
    categories: kept,
    products,
    content: CONTENT,
  };
  const seedPath = resolve(OUT_DIR, "catalog-seed.json");
  writeFileSync(seedPath, JSON.stringify(seed));
  const freshCount = products.filter((p) => p.firstSeenAt === syncedAt).length;
  console.log(`Впервые в каталоге: ${freshCount} товаров — попадут в «Новинки»`);
  console.log(
    `Каталог: ${products.length} товаров (из ${snapshot.products.length} снимка + мини-апп ветки), ` +
      `${kept.length} категорий (+${emptyFolders} пустых подпапок), ` +
      `${allStores.length} магазинов, города: ${cities.map((c) => c.name).join(", ")}`,
  );
  console.log("Файл:", seedPath);

  // Акции: снимок активных карточек сайта + их изображения.
  if (existsSync(PROMOS_FILE)) {
    const promosStore = JSON.parse(readFileSync(PROMOS_FILE, "utf8"));
    const active = (promosStore.promos ?? []).filter(
      (promo) => promo.status === "active",
    );
    const seedPromos = {
      version: 1,
      promos: active.map((promo) => ({
        id: promo.id,
        title: promo.title,
        text: promo.text ?? "",
        badge: promo.badge ?? null,
        accent: promo.accent ?? null,
        ctaLabel: promo.ctaLabel ?? null,
        ctaHref: promo.ctaHref ?? null,
        mediaFile: promo.mediaFile ?? null,
        status: promo.status,
        order: promo.order ?? 0,
        createdAt: promo.createdAt,
      })),
    };
    writeFileSync(
      resolve(OUT_DIR, "promos-seed.json"),
      JSON.stringify(seedPromos, null, 2),
    );
    const mediaOut = resolve(OUT_DIR, "promos-media");
    rmSync(mediaOut, { recursive: true, force: true });
    mkdirSync(mediaOut, { recursive: true });
    let copied = 0;
    if (existsSync(PROMOS_MEDIA)) {
      for (const promo of active) {
        if (!promo.mediaFile) continue;
        const source = resolve(PROMOS_MEDIA, promo.mediaFile);
        if (!existsSync(source)) continue;
        const ext = extname(promo.mediaFile) || ".jpg";
        copyFileSync(source, resolve(mediaOut, `${promo.id}${ext}`));
        copied += 1;
      }
    }
    console.log(`Акции: ${active.length} активных, ${copied} изображений скопировано`);
  } else {
    console.log("Акции сайта не найдены — data/promos-seed.json не обновлялся");
  }
  // Если промо-снимок ещё не создан — создаём пустой, чтобы приложение
  // не падало.
  if (!existsSync(resolve(OUT_DIR, "promos-seed.json"))) {
    writeFileSync(
      resolve(OUT_DIR, "promos-seed.json"),
      JSON.stringify({ version: 1, promos: [] }, null, 2),
    );
    console.log("Создан пустой data/promos-seed.json");
  }
}

/** Идентификатор из meta-ссылки МойСклад. */
function idOfFolder(ref) {
  return ref?.meta?.href?.split("?")[0]?.split("/").pop();
}

/** Токен МойСклад: MOYSKLAD_TOKEN, затем NUXT_MOYSKLAD_TOKEN из .env сайта. */
function moySkladToken() {
  let token = process.env.MOYSKLAD_TOKEN?.trim() ?? "";
  if (token) return token;
  const envPath = resolve(WEBROOT, ".env");
  if (!existsSync(envPath)) return "";
  const match = readFileSync(envPath, "utf8").match(/^NUXT_MOYSKLAD_TOKEN=(.+)$/m);
  return match ? match[1].trim().replace(/^"|"$/g, "") : "";
}

/** Постраничная выборка сущности МойСклад; [] при недоступности API. */
async function fetchAllMsRows(entityPath) {
  const token = moySkladToken();
  if (!token) return [];
  const rows = [];
  try {
    let offset = 0;
    let total = Infinity;
    while (offset < total) {
      const separator = entityPath.includes("?") ? "&" : "?";
      const response = await fetch(
        `${MS_API}/entity/${entityPath}${separator}limit=100&offset=${offset}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json;charset=utf-8",
          },
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const page = await response.json();
      total = page.meta?.size ?? 0;
      rows.push(...(page.rows ?? []));
      offset += 100;
    }
  } catch (error) {
    console.warn(`API МойСклад недоступен (${error.message}) — выборка ${entityPath} пропущена`);
    return [];
  }
  return rows;
}

/**
 * Полное дерево папок товаров из API МойСклад (токен — из .env сайта,
 * NUXT_MOYSKLAD_TOKEN; переопределение — MOYSKLAD_TOKEN). Возвращает
 * Map<id, {id, name, parentId?}>; при недоступности API — пустую карту
 * (категории ограничиваются снимком сайта).
 */
async function fetchAllFolders() {
  const token = moySkladToken();
  if (!token) {
    console.log("Токен МойСклад не найден — категории берутся из снимка сайта");
    return new Map();
  }
  const rows = await fetchAllMsRows("productfolder");
  const result = new Map();
  for (const row of rows) {
    if (row.archived) continue;
    const id = String(row.meta.href).split("/").pop();
    const parentHref = row.productFolder?.meta?.href;
    result.set(id, {
      id,
      name: String(row.name ?? id),
      parentId: parentHref ? String(parentHref).split("/").pop() : undefined,
    });
  }
  console.log(`МойСклад productfolder: ${result.size} активных папок`);
  return result;
}

/**
 * Активные товары МойСклад — источник веток мини-приложения
 * (EXTRA_CATEGORIES); при недоступности API [] — ветка просто не
 * пополняется, остальной каталог собирается из снимка сайта.
 */
async function fetchAllProducts() {
  const rows = await fetchAllMsRows("product?filter=archived=false");
  console.log(`МойСклад product: ${rows.length} активных товаров`);
  return rows;
}

main();
