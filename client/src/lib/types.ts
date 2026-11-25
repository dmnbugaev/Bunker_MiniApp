import type { Availability, ReservationStatus } from "./format";

/** DTO как в server/src/catalog/catalog.types.ts. */
export interface ProductListItemDto {
  id: string;
  slug: string;
  sku: string;
  name: string;
  categoryName?: string;
  unit?: string;
  agePublic: boolean;
  minPrice: number | null;
  offer?: { price: number | null; availability: Availability } | null;
  /** Лучшая доступность по сети (когда магазин не выбран). */
  bestAvailability?: Availability;
  hasImage: boolean;
}

export interface ProductDetailDto extends ProductListItemDto {
  description?: string;
  attributes: { code: string; name: string; value: string }[];
  offers: { storeId: string; price: number; availability: Availability }[];
  availableStoresCount: number;
  imageCount: number;
}

export interface ProductsPageDto {
  items: ProductListItemDto[];
  total: number;
  page: number;
  pageCount: number;
  /** Нечёткие подсказки, когда по запросу ничего не нашлось. */
  suggestions?: string[];
}

export interface ReservationItemDto {
  productId: string;
  name: string;
  sku: string;
  unit?: string;
  /** Копейки на момент заявки. */
  unitPrice: number;
  quantity: number;
}

/** Заявка на резерв (как StoredReservation сервера, без лишних полей). */
export interface ReservationDto {
  publicId: string;
  storeName: string;
  storeAddress?: string;
  comment: string;
  items: ReservationItemDto[];
  status: ReservationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PromoDto {
  id: string;
  title: string;
  text: string;
  badge: string | null;
  accent: string | null;
  ctaLabel: string | null;
  ctaHref: string | null;
  hasImage: boolean;
  createdAt: string;
}
