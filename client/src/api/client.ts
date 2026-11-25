import { useTelegram } from "@/composables/useTelegram";

/**
 * HTTP-клиент API мини-приложения. Авторизация: стартовый логин
 * обменивает initData на JWT, дальше — Bearer-токен (localStorage).
 * Пути задаются относительно BASE_URL: приложение живёт и в корне
 * (dev), и на подпути за реверс-прокси (production).
 */
const BASE = import.meta.env.BASE_URL;

export function apiUrl(path: string): string {
  return `${BASE}${path.replace(/^\//, "")}`;
}

const TOKEN_KEY = "bunker-mini-token";

let token = localStorage.getItem(TOKEN_KEY);
let loginPromise: Promise<void> | null = null;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function login(): Promise<void> {
  const { initData, sdkInitData, authDiagnostics } = useTelegram();
  const diag = authDiagnostics();
  const response = await fetch(apiUrl("api/auth/telegram"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      initData: initData(),
      // Второй кандидат и диагностика: сервер пробует оба варианта и
      // при отказе пишет в журнал исходный URL webview — так видно,
      // что именно исказил клиент Telegram до отправки.
      sdkInitData: sdkInitData(),
      href: diag.href,
      platform: diag.platform,
    }),
  });
  if (!response.ok) {
    throw new ApiError(response.status, "Не удалось авторизоваться в Telegram");
  }
  const data = (await response.json()) as { token: string };
  token = data.token;
  localStorage.setItem(TOKEN_KEY, token);
}

export function ensureLogin(): Promise<void> {
  if (token) return Promise.resolve();
  loginPromise ??= login().finally(() => {
    loginPromise = null;
  });
  return loginPromise;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!token) await ensureLogin();
  const url = apiUrl(path);
  let response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (response.status === 401) {
    // Сессия истекла — перелогин и один повтор.
    token = null;
    localStorage.removeItem(TOKEN_KEY);
    await ensureLogin();
    response = await fetch(url, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
        ...(options.headers ?? {}),
      },
    });
  }
  if (!response.ok) {
    let message = `Ошибка ${response.status}`;
    try {
      const body = (await response.json()) as { message?: string };
      if (body?.message) message = body.message;
    } catch {
      // без JSON-тела остаётся стандартный текст
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T;
}
