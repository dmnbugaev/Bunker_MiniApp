import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config } from "../config/env";

interface DailyCounterFile {
  version: 1;
  days: Record<string, number>;
}

interface WebsiteReservationSeed {
  createdAt: string;
  dailyIndex?: number;
  monitorProbe?: boolean;
  customerName?: string;
  phone?: string;
}

interface MiniAppReservationSeed {
  createdAt: string;
  dailyIndex?: number;
}

function lockTimeoutMs(): number {
  const configured = Number(process.env.RESERVATION_COUNTER_LOCK_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 10_000;
}

function saratovDayKey(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Saratov",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

async function readCounter(): Promise<DailyCounterFile | null> {
  try {
    const parsed = JSON.parse(
      await readFile(config.reservationDailyCounterPath, "utf8"),
    ) as DailyCounterFile;
    if (parsed.version !== 1 || typeof parsed.days !== "object") {
      throw new Error("Некорректный формат daily-counter.json");
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function initialCount(day: string): Promise<number> {
  const websiteFile = resolve(
    dirname(config.reservationDailyCounterPath),
    "reservations.json",
  );
  const miniAppFile = resolve(
    process.cwd(),
    config.reservationsDataDir,
    "reservations.json",
  );
  const [websiteRaw, miniAppRaw] = await Promise.all(
    [websiteFile, miniAppFile].map(async (path) => {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    }),
  );
  const website = websiteRaw
    ? (JSON.parse(websiteRaw) as { requests?: WebsiteReservationSeed[] })
    : {};
  const miniApp = miniAppRaw
    ? (JSON.parse(miniAppRaw) as { reservations?: MiniAppReservationSeed[] })
    : {};
  let websiteCount = 0;
  let highestAssigned = 0;
  for (const item of website.requests ?? []) {
    const monitorProbe =
      item.monitorProbe === true ||
      (item.customerName === "ТЕСТ Мониторинг" && item.phone === "79990000000");
    if (monitorProbe || saratovDayKey(item.createdAt) !== day) continue;
    websiteCount++;
    highestAssigned = Math.max(highestAssigned, item.dailyIndex ?? 0);
  }
  for (const item of miniApp.reservations ?? []) {
    if (saratovDayKey(item.createdAt) === day) {
      highestAssigned = Math.max(highestAssigned, item.dailyIndex ?? 0);
    }
  }
  return Math.max(websiteCount, highestAssigned);
}

async function writeCounter(counter: DailyCounterFile): Promise<void> {
  const target = config.reservationDailyCounterPath;
  const temp = `${target}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(counter), { mode: 0o600 });
  await rename(temp, target);
}

async function withLock<T>(run: () => Promise<T>): Promise<T> {
  const target = config.reservationDailyCounterPath;
  const lockFile = `${target}.lock`;
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  const maxAttempts = Math.max(1, Math.ceil(lockTimeoutMs() / 20));
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      handle = await open(lockFile, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await delay(20);
    }
  }
  if (!handle) throw new Error("Не удалось заблокировать счётчик заявок");
  try {
    return await run();
  } finally {
    await handle.close();
    await rm(lockFile, { force: true });
  }
}

/** Общий с сайтом номер внутри саратовского календарного дня. */
export async function allocateReservationDailyIndex(
  createdAt: string,
): Promise<number> {
  const day = saratovDayKey(createdAt);
  if (!day) throw new Error("Некорректная дата создания заявки");
  return withLock(async () => {
    const counter = (await readCounter()) ?? { version: 1, days: {} };
    const stored = counter.days[day];
    const current =
      typeof stored === "number" && Number.isFinite(stored)
        ? stored
        : await initialCount(day);
    const next = current + 1;
    counter.days[day] = next;
    await writeCounter(counter);
    return next;
  });
}
