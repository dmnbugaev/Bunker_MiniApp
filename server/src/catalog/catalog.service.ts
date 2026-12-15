import {
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "../config/env";
import {
  matchesQuery,
  normalizeText,
  queryVariants,
  suggestQueries,
  type SuggestEntry,
} from "./search";
import type {
  Availability,
  CatalogMeta,
  CatalogQuery,
  CatalogSort,
  ProductDetail,
  ProductListItem,
  SeedCategory,
  SeedFile,
  SeedProduct,
  SeedStore,
} from "./catalog.types";

const SEED_PATH = resolve(process.cwd(), "data/catalog-seed.json");
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
/**
 * Сколько дней после первого появления в каталоге (firstSeenAt) товар
 * остаётся в разделе «Новинки». Дата первого появления замораживается
 * скриптом sync-catalog.mjs и не меняется при правках товара
 * в «МойСклад» — правки не двигают старые товары в «Новинках».
 */
const NEWNESS_WINDOW_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const AVAILABLE_SET: ReadonlySet<Availability> = new Set([
  "plenty",
  "available",
  "low",
] as Availability[]);

interface PreparedProduct {
  product: SeedProduct;
  haystack: string;
  minPrice: number | null;
  bestAvailability: Availability;
  availableStoresCount: number;
  /** Дата первого появления (замороженная); пустая — очень старый товар. */
  firstSeenAt: string;
}

interface WebsiteCatalogSnapshot {
  updatedAt?: string | number;
  products?: Array<{
    id: string;
    offers?: SeedProduct["offers"];
  }>;
}

/** Страница выдачи каталога; при нуле результатов — подсказки поиска. */
export interface ProductsPage {
  items: ProductListItem[];
  total: number;
  page: number;
  pageCount: number;
  suggestions?: string[];
}

/**
 * Каталог на основе снимка МойСклад, подготовленного скриптом
 * sync-catalog.mjs из данных сайта «Бункер» (юридическая классификация
 * и правила публикации уже применены на стороне сайта). Структура
 * загружается при старте, остатки обновляются из живого снимка сайта.
 */
@Injectable()
export class CatalogService implements OnModuleInit {
  private readonly logger = new Logger(CatalogService.name);
  private seed: SeedFile | null = null;
  private prepared: PreparedProduct[] = [];
  private readonly bySlug = new Map<string, PreparedProduct>();
  private readonly byId = new Map<string, PreparedProduct>();
  private readonly categoriesById = new Map<string, SeedCategory>();
  private readonly categoriesBySlug = new Map<string, SeedCategory>();
  private readonly childrenOf = new Map<string, string[]>();
  private readonly descendantsCache = new Map<string, Set<string>>();
  private readonly storeIds = new Set<string>();
  private readonly websiteSnapshotPath = resolve(
    process.cwd(),
    config.webroot,
    ".cache/moysklad/catalog.json",
  );
  private websiteSnapshotMtime: number | null = null;
  /** Словарь слов каталога для подсказок «возможно, вы имели в виду». */
  private searchVocabulary: SuggestEntry[] = [];

  onModuleInit(): void {
    if (!existsSync(SEED_PATH)) {
      this.logger.error(
        `Не найден ${SEED_PATH}. Выполните: npm run -w server sync:catalog`,
      );
      return;
    }
    const started = Date.now();
    this.seed = JSON.parse(readFileSync(SEED_PATH, "utf8")) as SeedFile;
    for (const category of this.seed.categories) {
      this.categoriesById.set(category.id, category);
      this.categoriesBySlug.set(category.slug, category);
      if (category.parentId) {
        const list = this.childrenOf.get(category.parentId) ?? [];
        list.push(category.id);
        this.childrenOf.set(category.parentId, list);
      }
    }
    for (const store of this.seed.stores) this.storeIds.add(store.id);
    this.prepared = this.seed.products.map((product) => {
      const offers = product.offers ?? [];
      const positive = offers.filter((offer) => offer.price > 0);
      const bestAvailability = bestOf(offers);
      const prepared: PreparedProduct = {
        product,
        firstSeenAt: product.firstSeenAt ?? product.publishedAt ?? "",
        haystack: normalizeText(
          [product.name, product.sku, product.categoryName ?? ""].join(" "),
        ),
        minPrice:
          positive.length > 0
            ? Math.min(...positive.map((offer) => offer.price))
            : null,
        bestAvailability,
        availableStoresCount: offers.filter((offer) =>
          AVAILABLE_SET.has(offer.availability),
        ).length,
      };
      this.bySlug.set(product.slug, prepared);
      this.byId.set(product.id, prepared);
      return prepared;
    });
    this.buildSearchVocabulary();
    this.refreshWebsiteAvailability();
    this.logger.log(
      `Каталог загружен: ${this.prepared.length} товаров, ` +
        `${this.seed.categories.length} категорий, ` +
        `${this.seed.stores.length} магазинов, ` +
        `словарь поиска ${this.searchVocabulary.length} слов ` +
        `(${Date.now() - started} мс)`,
    );
  }

  private refreshWebsiteAvailability(): void {
    if (!this.seed) return;
    let mtime: number;
    try {
      mtime = statSync(this.websiteSnapshotPath).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn(
          `Не удалось проверить живой снимок сайта: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
    if (mtime === this.websiteSnapshotMtime) return;
    this.websiteSnapshotMtime = mtime;
    try {
      const snapshot = JSON.parse(
        readFileSync(this.websiteSnapshotPath, "utf8"),
      ) as WebsiteCatalogSnapshot;
      applyWebsiteSnapshot(this.seed, snapshot);
      for (const prepared of this.prepared) {
        this.updatePreparedStock(prepared);
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось применить живой снимок сайта: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private updatePreparedStock(prepared: PreparedProduct): void {
    const offers = prepared.product.offers ?? [];
    const positive = offers.filter((offer) => offer.price > 0);
    prepared.minPrice =
      positive.length > 0
        ? Math.min(...positive.map((offer) => offer.price))
        : null;
    prepared.bestAvailability = bestOf(offers);
    prepared.availableStoresCount = offers.filter((offer) =>
      AVAILABLE_SET.has(offer.availability),
    ).length;
  }

  /** Слова названий (3+ буквы) с частотой — база нечёткого поиска. */
  private buildSearchVocabulary(): void {
    const counts = new Map<string, SuggestEntry>();
    for (const { product } of this.prepared) {
      for (const word of product.name.split(/[^\p{L}\p{N}]+/u)) {
        if (word.length < 3) continue;
        const normalized = normalizeText(word);
        if (!normalized) continue;
        const entry = counts.get(normalized);
        if (entry) entry.count += 1;
        else counts.set(normalized, { display: word, normalized, count: 1 });
      }
    }
    // Длинный хвост единичных слов не помогает искать — режем словарь.
    this.searchVocabulary = [...counts.values()]
      .filter((entry) => entry.count >= 2 || entry.normalized.length >= 4)
      .sort((a, b) => b.count - a.count)
      .slice(0, 20000);
  }

  meta(): CatalogMeta {
    this.refreshWebsiteAvailability();
    const emptyContent: CatalogMeta["content"] = {
      contacts: {
        phone: "",
        phoneHref: "",
        email: "",
        vk: "",
        telegram: "",
        instagram: "",
        hours: "",
      },
      seller: { legalName: "", shortName: "", inn: "", ogrnip: "" },
      vapeExpress: { name: "", vk: "", telegram: "", services: [] },
    };
    return {
      cities: this.seed?.cities ?? [],
      stores: this.seed?.stores ?? [],
      categories: this.seed?.categories ?? [],
      updatedAt: this.seed?.updatedAt ?? new Date(0).toISOString(),
      productsTotal: this.prepared.length,
      content: this.seed?.content ?? emptyContent,
    };
  }

  storeExists(storeId: string): boolean {
    this.refreshWebsiteAvailability();
    return this.storeIds.has(storeId);
  }

  findStore(storeId: string): SeedStore | null {
    this.refreshWebsiteAvailability();
    return this.seed?.stores.find((store) => store.id === storeId) ?? null;
  }

  findProductById(productId: string): SeedProduct | null {
    this.refreshWebsiteAvailability();
    return this.byId.get(productId)?.product ?? null;
  }

  async refreshProductFromWebsite(productId: string): Promise<SeedProduct | null> {
    this.refreshWebsiteAvailability();
    const prepared = this.byId.get(productId);
    if (!prepared) return null;
    const product = prepared.product;
    const managedByWebsite =
      product.availabilityManagedByWebsite ??
      product.offers.some((offer) => offer.availability !== "unknown");
    if (!managedByWebsite) return product;
    try {
      const response = await fetch(
        `${config.siteApiUrl}/api/products/${encodeURIComponent(product.slug)}`,
        {
          headers: { Cookie: "bunker-age-confirmed=true" },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (response.status === 404) {
        applyWebsiteSnapshot({ products: [product] } as SeedFile, { products: [] });
      } else {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const freshProduct = (await response.json()) as NonNullable<
          WebsiteCatalogSnapshot["products"]
        >[number];
        applyWebsiteSnapshot({ products: [product] } as SeedFile, {
          products: [freshProduct],
        });
      }
      this.updatePreparedStock(prepared);
      return product;
    } catch (error) {
      this.logger.warn(
        `Живая проверка наличия не удалась: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        "Не удалось проверить актуальное наличие. Попробуйте ещё раз",
      );
    }
  }

  /** Категория и все её потомки (родитель включает товары дочерних). */
  private descendants(categoryId: string): Set<string> {
    const cached = this.descendantsCache.get(categoryId);
    if (cached) return cached;
    const ids = new Set<string>([categoryId]);
    const queue = [categoryId];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      for (const child of this.childrenOf.get(current) ?? []) {
        if (!ids.has(child)) {
          ids.add(child);
          queue.push(child);
        }
      }
    }
    this.descendantsCache.set(categoryId, ids);
    return ids;
  }

  /** Цена товара: в конкретном магазине или минимальная по сети. */
  offerForStore(
    product: SeedProduct,
    storeId?: string,
  ): { price: number | null; availability: Availability } {
    if (storeId) {
      const offer = product.offers.find((item) => item.storeId === storeId);
      return {
        price: offer && offer.price > 0 ? offer.price : null,
        availability: offer?.availability ?? "unknown",
      };
    }
    const prepared = this.byId.get(product.id);
    return {
      price: prepared?.minPrice ?? null,
      availability: prepared?.bestAvailability ?? "unknown",
    };
  }

  query(query: CatalogQuery): ProductsPage {
    this.refreshWebsiteAvailability();
    const sort: CatalogSort = query.sort ?? "popular";
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.floor(query.limit ?? DEFAULT_LIMIT)),
    );

    let categoryIds: Set<string> | null = null;
    if (query.category) {
      const category = this.categoriesBySlug.get(query.category);
      if (!category) {
        return { items: [], total: 0, page, pageCount: 0 };
      }
      categoryIds = this.descendants(category.id);
    }

    const variants = queryVariants(query.q ?? "");
    let pool = this.prepared;

    if (categoryIds) {
      pool = pool.filter((item) => categoryIds?.has(item.product.categoryId));
    }
    if (query.q) {
      pool = pool.filter((item) => matchesQuery(item.haystack, variants));
    }
    if (query.availableOnly) {
      pool = pool.filter((item) => {
        if (query.storeId) {
          const offer = item.product.offers.find(
            (entry) => entry.storeId === query.storeId,
          );
          return offer !== undefined && AVAILABLE_SET.has(offer.availability);
        }
        return item.availableStoresCount > 0;
      });
    } else if (query.storeId) {
      // В выбранном магазине товар без оффера (цены) не показывается —
      // то же правило, что на сайте.
      pool = pool.filter((item) =>
        item.product.offers.some(
          (entry) => entry.storeId === query.storeId && entry.price > 0,
        ),
      );
    }

    // «Новинки» — только товары, впервые появившиеся в каталоге в пределах
    // окна новизны. Дата появления заморожена при синке, поэтому правка
    // старого товара в «МойСклад» не возвращает его в этот раздел.
    if (sort === "newest") {
      const horizon = Date.now() - NEWNESS_WINDOW_DAYS * DAY_MS;
      pool = pool.filter((item) => {
        const seenAt = Date.parse(item.firstSeenAt);
        return Number.isFinite(seenAt) && seenAt >= horizon;
      });
    }

    const sorted = [...pool].sort((a, b) => {
      switch (sort) {
        case "price-asc":
        case "price-desc": {
          const priceA = this.effectivePrice(a, query.storeId);
          const priceB = this.effectivePrice(b, query.storeId);
          if (priceA !== priceB) {
            return sort === "price-asc" ? priceA - priceB : priceB - priceA;
          }
          return a.product.id.localeCompare(b.product.id);
        }
        case "newest":
          return (
            b.firstSeenAt.localeCompare(a.firstSeenAt) ||
            a.product.id.localeCompare(b.product.id)
          );
        case "name":
          return a.product.name.localeCompare(b.product.name, "ru");
        case "popular":
        default:
          // Витринный приоритет сайта: вперёд товары с фото и достаточным
          // наличием, затем детерминированная перестановка (FNV-хеш id) —
          // каталог выглядит живым, порядок стабилен между страницами.
          return (
            stockRank(a, query.storeId) - stockRank(b, query.storeId) ||
            popularityRank(a.product.id) - popularityRank(b.product.id) ||
            a.product.name.localeCompare(b.product.name, "ru")
          );
      }
    });

    const total = sorted.length;
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, pageCount);
    const slice = sorted.slice((safePage - 1) * limit, safePage * limit);
    return {
      items: slice.map((item) => this.toListItem(item.product, query.storeId)),
      total,
      page: safePage,
      pageCount,
      // Ничего не нашлось — предлагаем близкие слова каталога.
      ...(total === 0 && query.q
        ? { suggestions: suggestQueries(query.q, this.searchVocabulary) }
        : {}),
    };
  }

  detail(slug: string, storeId?: string): ProductDetail | null {
    this.refreshWebsiteAvailability();
    const prepared = this.bySlug.get(slug);
    if (!prepared) return null;
    const product = prepared.product;
    const base = this.toListItem(product, storeId);
    return {
      ...base,
      description: product.description,
      attributes: product.attributes ?? [],
      offers: product.offers ?? [],
      availableStoresCount: prepared.availableStoresCount,
      imageCount: (product.images ?? []).length,
    };
  }

  async detailCurrent(slug: string, storeId?: string): Promise<ProductDetail | null> {
    const prepared = this.bySlug.get(slug);
    if (!prepared) return null;
    await this.refreshProductFromWebsite(prepared.product.id);
    return this.detail(slug, storeId);
  }

  /** Фотография товара по индексу — идентификатор из снимка МойСклад. */
  productImage(
    slug: string,
    index: number,
  ): { productId: string; imageAlt: string } | null {
    this.refreshWebsiteAvailability();
    const prepared = this.bySlug.get(slug);
    const image = prepared?.product.images?.[index];
    if (!prepared || !image) return null;
    return { productId: prepared.product.id, imageAlt: image.alt };
  }

  private effectivePrice(item: PreparedProduct, storeId?: string): number {
    if (storeId) {
      const offer = item.product.offers.find(
        (entry) => entry.storeId === storeId,
      );
      return offer && offer.price > 0 ? offer.price : Number.MAX_SAFE_INTEGER;
    }
    return item.minPrice ?? Number.MAX_SAFE_INTEGER;
  }

  private toListItem(
    product: SeedProduct,
    storeId?: string,
  ): ProductListItem {
    const offer = storeId ? this.offerForStore(product, storeId) : null;
    const prepared = this.byId.get(product.id);
    return {
      id: product.id,
      slug: product.slug,
      sku: product.sku,
      name: product.name,
      categoryName: product.categoryName,
      unit: product.unit,
      agePublic: product.agePublic,
      minPrice: prepared?.minPrice ?? null,
      offer,
      ...(storeId ? {} : { bestAvailability: prepared?.bestAvailability ?? "unknown" }),
      hasImage: (product.images ?? []).length > 0,
    };
  }
}

export function applyWebsiteSnapshot(
  seed: SeedFile,
  snapshot: WebsiteCatalogSnapshot,
): void {
  const freshProducts = new Map(
    (snapshot.products ?? []).map((product) => [product.id, product]),
  );
  for (const product of seed.products) {
    const freshProduct = freshProducts.get(product.id);
    const managedByWebsite =
      product.availabilityManagedByWebsite ??
      product.offers.some((offer) => offer.availability !== "unknown");
    if (!freshProduct || !Array.isArray(freshProduct.offers)) {
      if (managedByWebsite) {
        product.offers = product.offers.map((offer) =>
          offer.availability === "unknown"
            ? offer
            : { ...offer, availability: "unavailable" },
        );
      }
      continue;
    }
    const freshOffers = new Map(
      freshProduct.offers.map((offer) => [offer.storeId, offer]),
    );
    product.offers = product.offers.map((offer) => {
      const freshOffer = freshOffers.get(offer.storeId);
      return freshOffer
        ? {
            ...offer,
            price: freshOffer.price,
            availability: freshOffer.availability,
          }
        : offer;
    });
  }
  if (snapshot.updatedAt !== undefined) {
    try {
      seed.updatedAt = new Date(
        Number(snapshot.updatedAt) || snapshot.updatedAt,
      ).toISOString();
    } catch {
      // Некорректная дата источника не мешает применить остатки.
    }
  }
}

/** Лучшая доступность по всем точкам товара. */
function bestOf(offers: SeedProduct["offers"]): Availability {
  const rank: Record<Availability, number> = {
    plenty: 5,
    available: 4,
    low: 3,
    unknown: 2,
    unavailable: 1,
  };
  if (offers.length === 0) return "unknown";
  return offers.reduce<Availability>(
    (best, offer) => (rank[offer.availability] > rank[best] ? offer.availability : best),
    offers[0].availability,
  );
}

/** Витринный ранг сайта: фото + наличие поднимают товар в выдаче. */
function stockRank(item: PreparedProduct, storeId?: string): number {
  const offers = storeId
    ? item.product.offers.filter((offer) => offer.storeId === storeId)
    : item.product.offers;
  const plenty = offers.some(
    (offer) => offer.availability === "plenty" || offer.availability === "available",
  );
  const hasPhoto = (item.product.images ?? []).length > 0;
  if (hasPhoto && plenty) return 0;
  if (hasPhoto) return 1;
  if (plenty) return 2;
  return 3;
}

/** FNV-1a: детерминированная «перемешанная» популярность без метрики спроса. */
function popularityRank(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
