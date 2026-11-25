/** Нормализация телефонного номера в 7XXXXXXXXXX; null, если разобрать нельзя. */
export function normalizePhone(input: string): string | null {
  const digits = String(input ?? "").replace(/\D/g, "");
  let normalized = digits;
  if (normalized.length === 11 && normalized.startsWith("8")) {
    normalized = `7${normalized.slice(1)}`;
  } else if (normalized.length === 10) {
    normalized = `7${normalized}`;
  }
  return /^7\d{10}$/.test(normalized) ? normalized : null;
}

/** +7 (900) 123-45-67 из 79001234567. */
export function formatPhone(phone: string): string {
  if (!/^7\d{10}$/.test(phone)) return phone;
  const a = phone.slice(1, 4);
  const b = phone.slice(4, 7);
  const c = phone.slice(7, 9);
  const d = phone.slice(9, 11);
  return `+7 (${a}) ${b}-${c}-${d}`;
}

/** Одна строка без управляющих символов — защита от подделки строк в Telegram. */
export function plain(value: string): string {
  const stripped = Array.from(String(value ?? ""))
    .map((char) =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char,
    )
    .join("");
  return stripped.replace(/\s+/g, " ").trim();
}
