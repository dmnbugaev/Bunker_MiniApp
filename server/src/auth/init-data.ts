import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as ed25519Verify,
} from "node:crypto";

export interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
}

export interface ParsedInitData {
  user: TelegramWebAppUser | null;
  authDate: number;
  queryId: string | null;
}

const EMPTY_DEBUG = { keys: [] as string[], authDate: 0, ageSec: 0 };

/** Почему initData отвергнут — для журнала (без секретов). */
export type InitDataReject =
  | "empty"
  | "parse"
  | "no-hash"
  | "hash-mismatch"
  | "bad-auth-date"
  | "expired";

export interface InitDataResult {
  data: ParsedInitData | null;
  reject?: InitDataReject;
  /** Ключи полей (не значения) и auth_date — только для диагностики. */
  debug: { keys: string[]; authDate: number; ageSec: number };
}

/**
 * Проверка подписи initData из Telegram WebApp по официальному алгоритму:
 * secret = HMAC_SHA256(botToken, "WebAppData"),
 * hash  = HMAC_SHA256(secret, dataCheckString), где dataCheckString —
 * все поля, кроме hash, отсортированные по ключу и склеенные через \n.
 * На практике встречаются варианты кодирования и без signature —
 * принимаются оба, каждый остаётся полноценной HMAC-проверкой секрета
 * бота.
 */
export function parseInitData(
  initData: string,
  botToken: string,
  maxAgeHours: number,
): InitDataResult {
  if (!initData || !botToken) return { data: null, reject: "empty", debug: EMPTY_DEBUG };
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return { data: null, reject: "parse", debug: EMPTY_DEBUG };
  }
  const receivedHash = params.get("hash");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    return { data: null, reject: "no-hash", debug: EMPTY_DEBUG };
  }

  const fields = [...params.entries()];
  const debug: InitDataResult["debug"] = {
    keys: fields.map(([key]) => key).sort(),
    authDate: Number(params.get("auth_date") ?? 0) || 0,
    ageSec: 0,
  };

  // Второй способ декодирования: '+' — литеральный символ (base64
  // signature содержит плюсы; часть клиентов шлёт их без кодирования,
  // а form-декодер превращает их в пробелы и ломает подпись).
  const literalFields: [string, string][] = [];
  for (const pair of initData.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = safeDecode(pair.slice(0, eq));
    if (key === "hash") continue;
    literalFields.push([key, safeDecode(pair.slice(eq + 1))]);
  }

  const sortFields = (list: [string, string][]) =>
    [...list]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");

  const secret = createHmac("sha256", botToken).update("WebAppData").digest();
  const verify = (checkString: string): boolean => {
    const computed = createHmac("sha256", secret)
      .update(checkString)
      .digest("hex");
    const a = Buffer.from(computed, "hex");
    const b = Buffer.from(receivedHash.toLowerCase(), "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const formFields = fields.filter(([key]) => key !== "hash");
  // SDK Telegram декодирует #tgWebAppData с заменой '+' на пробел
  // (urlSafeDecode), поэтому base64-signature с литеральными плюсами
  // приходит с пробелами вместо них — и подпись не сходится, хотя
  // клиент подлинный. Восстанавливаем плюсы и проверяем ещё раз:
  // в signature (base64 — пробелов там быть не может), а на крайний
  // случай и во всех полях. Каждый вариант — полноценная HMAC-проверка,
  // количества вариантов она не ослабляет.
  const restorePlus = (list: [string, string][], onlySignature: boolean) =>
    list.map(([key, value]) => [
      key,
      !onlySignature || key === "signature" ? value.replace(/ /g, "+") : value,
    ]) as [string, string][];

  const fieldSets = [formFields, literalFields];
  const verified = [
    ...fieldSets.map((list) => sortFields(list)),
    ...fieldSets.map((list) => sortFields(list.filter(([key]) => key !== "signature"))),
    ...fieldSets.map((list) => sortFields(restorePlus(list, true))),
    ...fieldSets.map((list) => sortFields(restorePlus(list, false))),
  ].some(verify);
  if (!verified) {
    return { data: null, reject: "hash-mismatch", debug };
  }

  return finishParse(literalFields, debug, maxAgeHours);
}

/**
 * Резервная проверка полем signature по официальной схеме сторонней
 * проверки (без токена бота): Ed25519-подпись данных
 * "<bot_id>:WebAppData\n<data-check-string>" публичным ключом Telegram.
 * Спасает клиентов, у которых hash приходит повреждённым, но подпись
 * Telegram цела: подделать её закрытым ключом Telegram нельзя.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function parseInitDataBySignature(
  initData: string,
  botId: string,
  maxAgeHours: number,
): InitDataResult {
  if (!initData) return { data: null, reject: "empty", debug: EMPTY_DEBUG };
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return { data: null, reject: "parse", debug: EMPTY_DEBUG };
  }
  const signature = params.get("signature");
  if (!signature || !/^[A-Za-z0-9_-]{80,90}$/.test(signature)) {
    return { data: null, reject: "no-hash", debug: EMPTY_DEBUG };
  }

  const literalFields: [string, string][] = [];
  for (const pair of initData.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = safeDecode(pair.slice(0, eq));
    if (key === "hash" || key === "signature") continue;
    literalFields.push([key, safeDecode(pair.slice(eq + 1))]);
  }
  const debug: InitDataResult["debug"] = {
    keys: literalFields.map(([key]) => key).sort(),
    authDate: Number(params.get("auth_date") ?? 0) || 0,
    ageSec: 0,
  };

  const checkString = [...literalFields]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const message = Buffer.from(`${botId}:WebAppData\n${checkString}`, "utf8");
  let signatureBytes: Buffer;
  try {
    signatureBytes = Buffer.from(
      signature.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    );
  } catch {
    return { data: null, reject: "hash-mismatch", debug };
  }

  let valid = false;
  for (const keyHex of TELEGRAM_ED25519_PUBLIC_KEYS) {
    const publicKey = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(keyHex, "hex"),
      ]),
      format: "der",
      type: "spki",
    });
    if (
      signatureBytes.length === 64 &&
      ed25519Verify(null, message, publicKey, signatureBytes)
    ) {
      valid = true;
      break;
    }
  }
  if (!valid) return { data: null, reject: "hash-mismatch", debug };

  return finishParse(literalFields, debug, maxAgeHours);
}

/** Общая часть после сходимости подписи: свежесть и разбор user. */
function finishParse(
  literalFields: [string, string][],
  debug: InitDataResult["debug"],
  maxAgeHours: number,
): InitDataResult {
  const authDate = Number(
    literalFields.find(([key]) => key === "auth_date")?.[1] ?? 0,
  );
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { data: null, reject: "bad-auth-date", debug };
  }
  const ageMs = Date.now() - authDate * 1000;
  debug.ageSec = Math.round(ageMs / 1000);
  if (ageMs < -60 * 60_000 || ageMs > maxAgeHours * 3600_000) {
    return { data: null, reject: "expired", debug };
  }

  let user: TelegramWebAppUser | null = null;
  const rawUser = literalFields.find(([key]) => key === "user")?.[1];
  if (rawUser) {
    try {
      const parsed = JSON.parse(rawUser) as TelegramWebAppUser;
      if (typeof parsed?.id === "number" && parsed.id > 0) user = parsed;
    } catch {
      user = null;
    }
  }
  return {
    data: {
      user,
      authDate,
      queryId: literalFields.find(([key]) => key === "query_id")?.[1] ?? null,
    },
    debug,
  };
}

/** Публичные ключи Telegram для проверки Ed25519-signature initData. */
const TELEGRAM_ED25519_PUBLIC_KEYS = [
  // production
  "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d",
  // test-окружение
  "40055058a4ee38156a06562e52eece92a771bcd8346a8c4615cb7376eddf72ec",
];

/** decodeURIComponent без превращения '+' в пробел; мусор не бросает. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
