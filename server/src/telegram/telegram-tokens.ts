/** DI-токены двух Telegram-клиентов: бот приложения и бот заявок сайта. */
export const USER_TELEGRAM = Symbol("USER_TELEGRAM");
export const STAFF_TELEGRAM = Symbol("STAFF_TELEGRAM");

export type TelegramClient = import("./telegram.service").TelegramService;
