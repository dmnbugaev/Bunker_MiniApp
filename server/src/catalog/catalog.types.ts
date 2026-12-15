export type Availability =
  | "plenty"
  | "available"
  | "low"
  | "unavailable"
  | "unknown";

/** Юридический класс товара — как в shared/legal/classification.ts сайта. */
export type LegalClass =
  | "UNREGULATED"
  | "ACCESSORY"
  | "REGULATED_NICOTINE"
  | "REGULATED_TOBACCO"
  | "REGULATED_DEVICE"
  | "REGULATED_POUCH"
  | "REGULATED_HOOKAH";

export interface SeedOffer {
  storeId: string;
  /** Копейки, как в МойСклад-снимке сайта. */
  price: number;
  availability: Availability;
}

export interface SeedAttribute {
  code: string;
  name: string;
  value: string;
}

export interface SeedProduct {
  id: string;
  slug: string;
  sku: string;
  name: string;
  categoryId: string;
  categoryName?: string;
  /** Единица цены позиции: «1 г» (китайский чай) или «1 шт». */
  unit?: string;
  agePublic: boolean;
  legalClass: LegalClass;
  description?: string;
  /** Идентификаторы фотографий МойСклад (бинарник отдаёт сервер). */
  images: { id: string; alt: string }[];
  attributes: SeedAttribute[];
  offers: SeedOffer[];
  publishedAt: string;
  /**
   * Дата первого появления товара в каталоге мини-приложения.
   * Замораживается при синке: редактирование товара в «МойСклад» её
   * не меняет, поэтому «Новинки» показывают только действительно новые
   * товары. У снимков без этой даты используется publishedAt.
   */
  firstSeenAt?: string;
  /** false для веток мини-приложения без учётных остатков сайта. */
  availabilityManagedByWebsite?: boolean;
}

export interface SeedCategory {
  id: string;
  slug: string;
  name: string;
  parentId?: string;
  productCount: number;
}

export interface SeedStore {
  id: string;
  cityId: string;
  name: string;
  address?: string;
  hours?: string;
}

export interface CatalogContent {
  contacts: {
    phone: string;
    phoneHref: string;
    email: string;
    vk: string;
    telegram: string;
    instagram: string;
    hours: string;
  };
  seller: {
    legalName: string;
    shortName: string;
    inn: string;
    ogrnip: string;
  };
  /** Комиссионный сервис сети (справочный блок на экране магазинов). */
  vapeExpress: {
    name: string;
    vk: string;
    telegram: string;
    services: string[];
  };
}

export interface SeedFile {
  version: 1;
  source: string;
  updatedAt: string;
  cities: { id: string; name: string }[];
  stores: SeedStore[];
  categories: SeedCategory[];
  products: SeedProduct[];
  content: CatalogContent;
}

export type CatalogSort = "popular" | "price-asc" | "price-desc" | "newest" | "name";

export interface CatalogQuery {
  q?: string;
  category?: string;
  storeId?: string;
  availableOnly?: boolean;
  sort?: CatalogSort;
  page?: number;
  limit?: number;
}

export interface ProductListItem {
  id: string;
  slug: string;
  sku: string;
  name: string;
  categoryName?: string;
  unit?: string;
  agePublic: boolean;
  /** Минимальная цена по сети (копейки), если магазин не выбран. */
  minPrice: number | null;
  /** Цена конкретного магазина, если запрос с storeId. */
  offer?: { price: number | null; availability: Availability } | null;
  /** Лучшая доступность по сети (когда магазин не выбран). */
  bestAvailability?: Availability;
  /** Есть ли фотография (для превью в каталоге). */
  hasImage: boolean;
}

export interface ProductDetail extends ProductListItem {
  description?: string;
  attributes: SeedAttribute[];
  offers: SeedOffer[];
  /** Число точек, где товар доступен (plenty/available/low). */
  availableStoresCount: number;
  /** Всего фотографий у товара. */
  imageCount: number;
}

export interface CatalogMeta {
  cities: { id: string; name: string }[];
  stores: SeedStore[];
  categories: SeedCategory[];
  updatedAt: string;
  productsTotal: number;
  content: CatalogContent;
}
