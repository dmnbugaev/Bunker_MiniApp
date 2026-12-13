export type ReservationStatus =
  | "PENDING"
  | "READY"
  | "REJECTED"
  | "CANCELLED"
  | "COMPLETED";

export interface ReservationItemInput {
  productId: string;
  quantity: number;
}

export interface StoredReservationItem {
  productId: string;
  name: string;
  sku: string;
  unit?: string;
  /** Копейки на момент заявки. */
  unitPrice: number;
  quantity: number;
}

export interface StoredReservation {
  id: string;
  publicId: string;
  telegramId: number;
  telegramUsername?: string;
  customerName: string;
  /** 7XXXXXXXXXX */
  phone: string;
  storeId: string;
  storeName: string;
  storeAddress?: string;
  comment: string;
  items: StoredReservationItem[];
  status: ReservationStatus;
  createdAt: string;
  updatedAt: string;
  /** Номер в дне Саратова, общий с сайтом. */
  dailyIndex?: number;
  /** Техническая проба мониторинга — без номера и уведомлений. */
  monitorProbe?: boolean;
  /** Кто сменил статус: «staff» или «user». */
  statusBy?: string;
  deliveredTo?: string[];
}

/** Лимиты как на сайте «Бункер» (shared/utils/reservation.ts). */
export const RESERVATION_LIMITS = {
  maxItems: 20,
  maxItemQuantity: 10,
  maxTotalQuantity: 40,
  maxCommentLength: 500,
  maxNameLength: 80,
} as const;

export interface CreateReservationInput {
  items: ReservationItemInput[];
  storeId: string;
  name: string;
  phone: string;
  comment: string;
  consent: boolean;
  consentTelegram: boolean;
}

export type StaffAction = "ready" | "completed" | "rejected";

export const STATUS_LABELS: Record<ReservationStatus, string> = {
  PENDING: "Ожидает обработки",
  READY: "Готова к выдаче",
  REJECTED: "Отклонена магазином",
  CANCELLED: "Отменена клиентом",
  COMPLETED: "Выдана",
};
