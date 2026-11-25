import { computed, ref } from "vue";
import { api } from "@/api/client";

export interface MetaStore {
  id: string;
  cityId: string;
  name: string;
  address?: string;
  hours?: string;
}

export interface MetaCategory {
  id: string;
  slug: string;
  name: string;
  parentId?: string;
  productCount: number;
}

export interface CatalogMeta {
  cities: { id: string; name: string }[];
  stores: MetaStore[];
  categories: MetaCategory[];
  updatedAt: string;
  productsTotal: number;
  content: {
    contacts: {
      phone: string;
      phoneHref: string;
      email: string;
      vk: string;
      telegram: string;
      instagram: string;
      hours: string;
    };
    seller: { legalName: string; shortName: string; inn: string; ogrnip: string };
    vapeExpress: { name: string; vk: string; telegram: string; services: string[] };
  };
}

const STORE_KEY = "bunker-mini-store";

const meta = ref<CatalogMeta | null>(null);
const metaError = ref<string | null>(null);
const metaLoading = ref(false);
const storeId = ref<string | null>(localStorage.getItem(STORE_KEY));

export async function loadMeta(): Promise<void> {
  if (meta.value || metaLoading.value) return;
  metaLoading.value = true;
  metaError.value = null;
  try {
    meta.value = await api<CatalogMeta>("/api/catalog/meta");
    if (storeId.value && !meta.value.stores.some((store) => store.id === storeId.value)) {
      storeId.value = null;
      localStorage.removeItem(STORE_KEY);
    }
  } catch (error) {
    metaError.value = error instanceof Error ? error.message : "Не удалось загрузить каталог";
  } finally {
    metaLoading.value = false;
  }
}

export function setStore(id: string | null): void {
  storeId.value = id;
  if (id) localStorage.setItem(STORE_KEY, id);
  else localStorage.removeItem(STORE_KEY);
}

export function useCatalog() {
  const stores = computed(() => meta.value?.stores ?? []);
  const cities = computed(() => meta.value?.cities ?? []);
  const selectedStore = computed(
    () => stores.value.find((store) => store.id === storeId.value) ?? null,
  );
  const selectedCity = computed(
    () =>
      cities.value.find((city) => city.id === selectedStore.value?.cityId) ?? null,
  );

  /** Категории верхнего уровня, отсортированные по количеству товаров. */
  const topCategories = computed(() =>
    (meta.value?.categories ?? [])
      .filter((category) => !category.parentId)
      .sort((a, b) => b.productCount - a.productCount),
  );

  const childrenByParent = computed(() => {
    const map = new Map<string, MetaCategory[]>();
    for (const category of meta.value?.categories ?? []) {
      if (!category.parentId) continue;
      const list = map.get(category.parentId) ?? [];
      list.push(category);
      map.set(category.parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => b.productCount - a.productCount);
    }
    return map;
  });

  return {
    meta,
    metaError,
    metaLoading,
    loadMeta,
    stores,
    cities,
    storeId,
    selectedStore,
    selectedCity,
    setStore,
    topCategories,
    childrenByParent,
  };
}
