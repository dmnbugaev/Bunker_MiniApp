import { computed, ref } from "vue";
import { availabilityCap, type Availability } from "@/lib/format";

/**
 * Список выбранных товаров — как подбор на сайте «Бункер»: не покупка
 * онлайн, а список для запроса на резерв. Хранится в localStorage
 * (30 дней).
 */

export interface SelectionItem {
  productId: string;
  slug: string;
  name: string;
  sku: string;
  unit?: string;
  /** Копейки — цена на момент добавления (ориентир, сервер проверит сам). */
  unitPrice: number;
  quantity: number;
}

export const SELECTION_LIMITS = {
  maxItems: 20,
  maxItemQuantity: 10,
  maxTotalQuantity: 40,
} as const;

const KEY = "bunker-mini-selection";
const EXPIRY_MS = 30 * 24 * 3600_000;

interface StoredSelection {
  savedAt: number;
  items: SelectionItem[];
}

function restore(): SelectionItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "") as StoredSelection;
    if (!parsed || !Array.isArray(parsed.items)) return [];
    if (Date.now() - (parsed.savedAt ?? 0) > EXPIRY_MS) return [];
    return parsed.items.slice(0, SELECTION_LIMITS.maxItems);
  } catch {
    return [];
  }
}

const items = ref<SelectionItem[]>(restore());

function persist(): void {
  localStorage.setItem(
    KEY,
    JSON.stringify({ savedAt: Date.now(), items: items.value } satisfies StoredSelection),
  );
}

export function useSelection() {
  const count = computed(() => items.value.length);
  const totalQuantity = computed(() =>
    items.value.reduce((sum, item) => sum + item.quantity, 0),
  );
  const totalSum = computed(() =>
    items.value.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
  );

  function quantityOf(productId: string): number {
    return items.value.find((item) => item.productId === productId)?.quantity ?? 0;
  }

  function add(
    product: {
      id: string;
      slug: string;
      name: string;
      sku: string;
      unit?: string;
      price: number | null;
    },
    quantity: number,
    availability: Availability = "available",
  ): { ok: boolean; reason?: string } {
    const cap = availabilityCap(availability);
    if (cap === 0) return { ok: false, reason: "Нет в наличии" };
    const existing = items.value.find((item) => item.productId === product.id);
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (nextQuantity > Math.min(cap, SELECTION_LIMITS.maxItemQuantity)) {
      return { ok: false, reason: `Доступно не больше ${Math.min(cap, SELECTION_LIMITS.maxItemQuantity)} шт.` };
    }
    if (!existing && items.value.length >= SELECTION_LIMITS.maxItems) {
      return { ok: false, reason: `Не больше ${SELECTION_LIMITS.maxItems} позиций` };
    }
    if (totalQuantity.value + quantity > SELECTION_LIMITS.maxTotalQuantity) {
      return { ok: false, reason: `Всего — не больше ${SELECTION_LIMITS.maxTotalQuantity} шт.` };
    }
    if (existing) {
      existing.quantity = nextQuantity;
    } else {
      items.value.push({
        productId: product.id,
        slug: product.slug,
        name: product.name,
        sku: product.sku,
        unit: product.unit,
        unitPrice: product.price ?? 0,
        quantity,
      });
    }
    persist();
    return { ok: true };
  }

  function setQuantity(productId: string, quantity: number): void {
    const index = items.value.findIndex((item) => item.productId === productId);
    if (index < 0) return;
    if (quantity <= 0) {
      items.value.splice(index, 1);
    } else {
      items.value[index].quantity = Math.min(quantity, SELECTION_LIMITS.maxItemQuantity);
    }
    persist();
  }

  function remove(productId: string): void {
    setQuantity(productId, 0);
  }

  function clear(): void {
    items.value = [];
    persist();
  }

  return {
    items,
    count,
    totalQuantity,
    totalSum,
    quantityOf,
    add,
    setQuantity,
    remove,
    clear,
  };
}
