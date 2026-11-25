/** Нормализация поискового текста: регистр, ё→е, только буквы/цифры. */
export function normalizeText(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^0-9a-zа-я]+/gi, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Раскладка: «vjynbhjdfnm» → «монтировать» и обратно. */
const RU = "йцукенгшщзхъфывапролджэячсмитьбю.";
const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,./";

function switchLayout(value: string): string {
  let result = "";
  for (const char of value.toLowerCase()) {
    const ru = RU.indexOf(char);
    if (ru >= 0) {
      result += EN[ru];
      continue;
    }
    const en = EN.indexOf(char);
    if (en >= 0) {
      result += RU[en];
      continue;
    }
    result += char;
  }
  return result;
}

/** Простая транслитерация латиницы в кириллицу: darkside → дарксайд. */
const TRANSLIT: Record<string, string> = {
  a: "а",
  b: "б",
  v: "в",
  g: "г",
  d: "д",
  e: "е",
  yo: "ё",
  zh: "ж",
  z: "з",
  i: "и",
  j: "й",
  k: "к",
  l: "л",
  m: "м",
  n: "н",
  o: "о",
  p: "п",
  r: "р",
  s: "с",
  t: "т",
  u: "у",
  f: "ф",
  h: "х",
  c: "ц",
  ch: "ч",
  sh: "ш",
  sch: "щ",
  y: "ы",
  yu: "ю",
  ya: "я",
  x: "кс",
  w: "в",
  q: "к",
};

function translitToCyrillic(value: string): string {
  let result = "";
  let rest = value.toLowerCase();
  while (rest.length > 0) {
    let matched = false;
    for (const len of [3, 2, 1]) {
      if (rest.length < len) continue;
      const chunk = rest.slice(0, len);
      const replacement = TRANSLIT[chunk];
      if (replacement !== undefined && (len === 1 || /[a-z]{3}/.test(chunk))) {
        result += replacement;
        rest = rest.slice(len);
        matched = true;
        break;
      }
    }
    if (!matched) {
      result += rest[0];
      rest = rest.slice(1);
    }
  }
  return result;
}

/**
 * Варианты запроса: как введён, со переключённой раскладкой и в
 * транслите. Поиск проходит, если любой вариант целиком найден в
 * нормализованном «стоге сена» (название + артикул + категория).
 */
export function queryVariants(raw: string): string[] {
  const base = normalizeText(raw);
  if (!base) return [];
  const variants = new Set<string>([base]);
  const switched = normalizeText(switchLayout(base));
  if (switched && switched !== base) variants.add(switched);
  const translit = normalizeText(translitToCyrillic(base));
  if (translit && translit !== base && translit !== switched) {
    variants.add(translit);
  }
  return [...variants];
}

export function matchesQuery(haystack: string, variants: string[]): boolean {
  if (variants.length === 0) return true;
  return variants.some((variant) => {
    const tokens = variant.split(" ").filter(Boolean);
    return tokens.every((token) => haystack.includes(token));
  });
}

/**
 * Расстояние Левенштейна с верхней границей: считает только пока
 * результат не заведомо хуже limit (ранний выход — словарь большой).
 */
export function levenshteinWithin(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost,
      );
      best = Math.min(best, current[j]);
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

export interface SuggestEntry {
  /** Слово как в каталоге (для показа пользователю). */
  display: string;
  /** Нормализованная форма для сравнения. */
  normalized: string;
  /** Встречаемость в каталоге — ранжирование подсказок. */
  count: number;
}

/**
 * Подсказки «возможно, вы имели в виду» для запроса без результатов:
 * каждый токен сравнивается со словарём каталога расстоянием Левенштейна
 * (1–2 опечатки), подсказка — исходный запрос с заменённым токеном.
 */
export function suggestQueries(
  raw: string,
  vocabulary: SuggestEntry[],
  max = 3,
): string[] {
  const base = normalizeText(raw);
  if (!base) return [];
  const results: { query: string; score: number; count: number }[] = [];
  for (const token of base.split(" ").filter(Boolean)) {
    if (token.length < 3) continue;
    const limit = token.length >= 5 ? 2 : 1;
    const matches: { entry: SuggestEntry; distance: number }[] = [];
    for (const entry of vocabulary) {
      if (Math.abs(entry.normalized.length - token.length) > limit) continue;
      const distance = levenshteinWithin(token, entry.normalized, limit);
      if (distance <= limit) matches.push({ entry, distance });
    }
    matches.sort(
      (a, b) => a.distance - b.distance || b.entry.count - a.entry.count,
    );
    for (const match of matches.slice(0, max)) {
      const query = base.replace(token, match.entry.display);
      results.push({
        query,
        score: match.distance,
        count: match.entry.count,
      });
    }
  }
  const seen = new Set<string>([base]);
  return results
    .sort((a, b) => a.score - b.score || b.count - a.count)
    .filter((item) => {
      if (seen.has(item.query.toLowerCase())) return false;
      seen.add(item.query.toLowerCase());
      return true;
    })
    .slice(0, max)
    .map((item) => item.query);
}
