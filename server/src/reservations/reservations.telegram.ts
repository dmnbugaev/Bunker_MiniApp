import type { InlineKeyboardButton } from "../telegram/telegram.service";
import { formatPhone, plain } from "../common/phone";
import {
  STATUS_LABELS,
  type StoredReservation,
} from "./reservations.types";

/** ₽ из копеек: 199000 → «1 990 ₽». */
export function rub(kopecks: number): string {
  const value = Math.round(kopecks / 100);
  return `${value.toLocaleString("ru-RU")} ₽`;
}

export function reservationTotal(reservation: StoredReservation): number {
  return reservation.items.reduce(
    (sum, item) => sum + item.unitPrice * item.quantity,
    0,
  );
}

function formatInTimeZone(
  iso: string,
  timeZone: string,
  withDate: boolean,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return plain(iso);
  return new Intl.DateTimeFormat("ru-RU", {
    day: withDate ? "2-digit" : undefined,
    month: withDate ? "2-digit" : undefined,
    year: withDate ? "numeric" : undefined,
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(date);
}

function formatMoscow(iso: string): string {
  return formatInTimeZone(iso, "Europe/Moscow", true);
}

function dailyIndexLine(
  reservation: StoredReservation,
  dailyIndex: number,
): string {
  return `Заявка №${dailyIndex} за день · Саратов ${formatInTimeZone(reservation.createdAt, "Europe/Saratov", true)} (МСК ${formatInTimeZone(reservation.createdAt, "Europe/Moscow", false)})`;
}

/** Сообщение сотрудникам: без parse_mode, пользовательские строки — plain(). */
export function buildStaffMessage(reservation: StoredReservation): string {
  const items = reservation.items
    .map(
      (item, index) =>
        `${index + 1}. ${plain(item.name)}\nКоличество: ${item.quantity} шт.`,
    )
    .join("\n\n");
  return [
    "🛍 Новый запрос на резерв",
    "",
    `Номер: ${reservation.publicId}`,
    "",
    "Магазин:",
    plain(reservation.storeName),
    ...(reservation.storeAddress
      ? [plain(reservation.storeAddress)]
      : []),
    "",
    "Клиент:",
    `Имя: ${plain(reservation.customerName)}`,
    `Телефон: ${formatPhone(reservation.phone)}`,
    "",
    "Товары:",
    "",
    items || "—",
    "",
    "Комментарий:",
    reservation.comment ? plain(reservation.comment) : "—",
    "",
    `Создан: ${formatMoscow(reservation.createdAt)} (МСК)`,
    "",
    "Статус:",
    STATUS_LABELS[reservation.status],
    ...(reservation.dailyIndex && reservation.dailyIndex > 0
      ? ["", dailyIndexLine(reservation, reservation.dailyIndex)]
      : []),
  ].join("\n");
}

export function staffKeyboard(publicId: string): InlineKeyboardButton[][] {
  return [
    [{ text: "✅ Готов к выдаче", callback_data: `res:${publicId}:ready` }],
    [
      { text: "🏁 Выдан", callback_data: `res:${publicId}:completed` },
      { text: "🚫 Отклонить", callback_data: `res:${publicId}:rejected` },
    ],
  ];
}

export function buildUserConfirmation(reservation: StoredReservation): string {
  const totalQuantity = reservation.items.reduce(
    (sum, item) => sum + item.quantity,
    0,
  );
  return [
    `✅ Заявка ${reservation.publicId} принята`,
    "",
    `Магазин: ${plain(reservation.storeName)}`,
    ...(reservation.storeAddress
      ? [plain(reservation.storeAddress)]
      : []),
    `Позиций: ${reservation.items.length} (${totalQuantity} шт.)`,
    `Ориентировочно: ${rub(reservationTotal(reservation))}`,
    "",
    "Мы напишем здесь, когда резерв будет готов.",
    "Проверка возраста и оплата — в магазине.",
  ].join("\n");
}

export function userCancelKeyboard(publicId: string): InlineKeyboardButton[][] {
  return [[{ text: "🗑 Отменить заявку", callback_data: `resu:${publicId}:cancel` }]];
}

export function buildUserStatusMessage(
  reservation: StoredReservation,
  networkPhone = "",
): string {
  const base = `Заявка ${reservation.publicId}`;
  const store = plain(reservation.storeName);
  switch (reservation.status) {
    case "READY":
      return [
        `🎉 ${base} готова к выдаче!`,
        "",
        `Магазин: ${store}`,
        ...(reservation.storeAddress
          ? [plain(reservation.storeAddress)]
          : []),
        "",
        "Оплата и проверка возраста — на кассе.",
      ].join("\n");
    case "COMPLETED":
      return `🏁 ${base} выдана. Спасибо, что вы с «Бункер»!`;
    case "REJECTED":
      return [
        `🚫 ${base} отклонена магазином.`,
        ...(networkPhone
          ? [`Приносим извинения — уточните детали по телефону сети ${formatPhone(networkPhone)}.`]
          : ["Приносим извинения — уточните детали по телефону сети."]),
      ].join("\n");
    case "CANCELLED":
      return `🗑 ${base} отменена.`;
    default:
      return `${base}: ${STATUS_LABELS[reservation.status]}`;
  }
}

export function buildUserOrdersList(
  reservations: StoredReservation[],
): string {
  if (reservations.length === 0) {
    return [
      "У вас пока нет заявок на резерв.",
      "",
      "Откройте мини-приложение, соберите список товаров и отправьте заявку — она появится здесь.",
    ].join("\n");
  }
  const statusIcon: Record<string, string> = {
    PENDING: "🕐",
    READY: "✅",
    COMPLETED: "🏁",
    REJECTED: "🚫",
    CANCELLED: "🗑",
  };
  const lines = reservations.map((reservation) => {
    const totalQuantity = reservation.items.reduce(
      (sum, item) => sum + item.quantity,
      0,
    );
    return [
      `${statusIcon[reservation.status] ?? "•"} ${reservation.publicId} — ${STATUS_LABELS[reservation.status]}`,
      `   ${plain(reservation.storeName)} · ${reservation.items.length} поз. / ${totalQuantity} шт. · ${rub(reservationTotal(reservation))}`,
    ].join("\n");
  });
  return [
    "🛍 Ваши заявки",
    "",
    ...lines,
    "",
    "🕐 ожидает · ✅ готова · 🏁 выдана · 🚫 отклонена · 🗑 отменена",
  ].join("\n");
}
