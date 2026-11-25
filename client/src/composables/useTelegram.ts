import { computed, reactive } from "vue";

/**
 * Обёртка над Telegram WebApp SDK. SDK грузится асинхронно с таймаутом
 * (main.ts ждёт завершения до создания приложения): синхронный
 * <script> в head блокировал бы загрузку в сетях, где telegram.org
 * недоступен. Вне Telegram (браузерная отладка) все вызовы — no-op,
 * приложение продолжает работать с dev-авторизацией.
 */

const state = reactive({
  /** true, когда приложение открыто внутри Telegram. */
  insideTelegram: false,
  user: null as TgWebAppUser | null,
  colorScheme: "light" as "light" | "dark",
  platform: "unknown",
  version: "0",
});

let tg: TgWebApp | undefined;

// Исходный hash фиксируется при загрузке модуля — до монтирования
// роутера, который нормализует location.hash.
const initialHash = typeof window !== "undefined" ? window.location.hash : "";
/** Полный исходный URL webview — диагностика входа (не логируется при успехе). */
const initialHref = typeof window !== "undefined" ? window.location.href : "";

/**
 * tgWebAppData прямо из URL-hash, без декодирования через SDK:
 * urlSafeDecode в SDK заменяет '+' на пробел, из-за чего base64-
 * signature части клиентов приходит искажённой и подпись initData
 * не сходится. Здесь декодируются только %XX — плюсы сохраняются.
 */
function extractRawInitData(hash: string): string | null {
  const match = /(?:^|[?&#])tgWebAppData=([^&]*)/.exec(hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** user из initData без искажения '+' (SDK-вариант портит имена с плюсами). */
function parseInitDataUser(initData: string): TgWebAppUser | null {
  for (const pair of initData.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0 || pair.slice(0, eq) !== "user") continue;
    const raw = pair.slice(eq + 1);
    for (const candidate of [raw, safeDecode(raw)]) {
      try {
        const parsed = JSON.parse(candidate) as TgWebAppUser;
        if (typeof parsed?.id === "number") return parsed;
      } catch {
        // следующий вариант декодирования
      }
    }
  }
  return null;
}

/** decodeURIComponent без замены '+' на пробел; мусор не бросает. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const rawInitData = extractRawInitData(initialHash);

const SDK_TIMEOUT_MS = 5000;
/**
 * SDK грузится с нашего домена (client/public) — в сетях, где
 * telegram.org заблокирован, CDN-скрипт в webview не загружается и
 * приложение «не видит» Telegram. Официальный CDN — запасной путь.
 */
const SDK_SOURCES = [
  `${import.meta.env.BASE_URL}telegram-web-app.js`,
  "https://telegram.org/js/telegram-web-app.js",
];

/** Загружает SDK Telegram; null при недоступности (браузерный режим). */
function loadSdk(): Promise<TgWebApp | null> {
  return new Promise((resolve) => {
    // Канонический путь: синхронный <script> в <head> (index.html).
    if (window.Telegram?.WebApp) {
      resolve(window.Telegram.WebApp);
      return;
    }
    // Запасной: асинхронная догрузка (если синхронный тег не сработал).
    let index = 0;
    const finish = () => {
      clearTimeout(timer);
      resolve(window.Telegram?.WebApp ?? null);
    };
    const timer = setTimeout(
      () => resolve(window.Telegram?.WebApp ?? null),
      SDK_TIMEOUT_MS * SDK_SOURCES.length,
    );
    const tryNext = () => {
      if (index >= SDK_SOURCES.length) {
        finish();
        return;
      }
      const src = SDK_SOURCES[index++];
      const script = document.querySelector<HTMLScriptElement>(
        `script[data-tg-sdk="${src}"]`,
      );
      if (script) {
        // Уже загружался — ждём событие от существующего тега.
        script.addEventListener("load", finish, { once: true });
        script.addEventListener("error", tryNext, { once: true });
        return;
      }
      const element = document.createElement("script");
      element.src = src;
      element.dataset.tgSdk = src;
      element.addEventListener("load", finish, { once: true });
      element.addEventListener("error", tryNext, { once: true });
      document.head.appendChild(element);
    };
    tryNext();
  });
}

/** Вызывается один раз из main.ts до монтирования приложения. */
export async function initTelegram(): Promise<void> {
  tg = (await loadSdk()) ?? undefined;
  // Предпочитаем свой разбор hash: SDK-строка могла потерять плюсы.
  const sdkInitData = tg?.initData || "";
  state.insideTelegram = Boolean(rawInitData || sdkInitData);
  state.user =
    (rawInitData ? parseInitDataUser(rawInitData) : null) ??
    tg?.initDataUnsafe?.user ??
    null;
  state.colorScheme = tg?.colorScheme ?? "light";
  state.platform = tg?.platform ?? "unknown";
  state.version = tg?.version ?? "0";
  if (tg) {
    tg.ready();
    tg.expand();
    // Нативное окружение под стиль «Бункера»: шапка и фон клиента
    // сливаются с тёмным приложением, вертикальный свайп не закрывает
    // приложение при прокрутке каталога (методы newer API отсутствуют
    // в старых клиентах — вызовы под защитой).
    tg.disableVerticalSwipes?.();
    try {
      tg.setHeaderColor("#1b1b1b");
      tg.setBackgroundColor("#1b1b1b");
    } catch {
      // старые клиенты игнорируют — не критично
    }
    tg.onEvent("theme_changed", () => {
      state.colorScheme = tg?.colorScheme ?? "light";
      syncThemeMeta();
    });
  }
  syncThemeMeta();
}

function syncThemeMeta(): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", "#1b1b1b");
  }
}

export function useTelegram() {
  return {
    tg,
    state,
    isTelegram: computed(() => state.insideTelegram),
    user: computed(() => state.user),
    /**
     * initData для обмена на JWT: свой разбор hash (плюсы не искажены),
     * fallback — строка SDK. Пустая строка = открыто вне Telegram.
     */
    initData(): string {
      return rawInitData ?? tg?.initData ?? "";
    },
    /** Строка initData от SDK — второй кандидат на проверку сервером. */
    sdkInitData(): string {
      return tg?.initData ?? "";
    },
    /** Диагностика входа: исходный URL webview и платформа клиента. */
    authDiagnostics(): { href: string; platform: string } {
      return { href: initialHref, platform: state.platform };
    },

    haptic(style: "light" | "medium" | "heavy" | "rigid" | "soft" = "light"): void {
      tg?.HapticFeedback?.impactOccurred?.(style);
    },
    hapticNotify(type: "error" | "success" | "warning"): void {
      tg?.HapticFeedback?.notificationOccurred?.(type);
    },
    hapticSelect(): void {
      tg?.HapticFeedback?.selectionChanged?.();
    },

    openLink(url: string): void {
      if (tg && url.startsWith("https://t.me/")) {
        tg.openTelegramLink(url);
      } else if (tg) {
        tg.openLink(url);
      } else {
        window.open(url, "_blank", "noopener");
      }
    },

    alert(message: string): Promise<void> {
      return new Promise((resolve) => {
        if (tg?.showAlert) tg.showAlert(message, () => resolve());
        else {
          window.alert(message);
          resolve();
        }
      });
    },

    confirm(message: string): Promise<boolean> {
      return new Promise((resolve) => {
        if (tg?.showConfirm) tg.showConfirm(message, (value) => resolve(Boolean(value)));
        else resolve(window.confirm(message));
      });
    },

    /** SDK инициализируется до монтирования компонентов (main.ts). */
    get mainButton() {
      return tg?.MainButton;
    },
    get backButton() {
      return tg?.BackButton;
    },

    /** Нативный диалог «точно закрыть?» — когда есть несохранённое. */
    setClosingConfirmation(needs: boolean): void {
      try {
        if (needs) tg?.enableClosingConfirmation?.();
        else tg?.disableClosingConfirmation?.();
      } catch {
        // старые клиенты — без подтверждения
      }
    },
  };
}
