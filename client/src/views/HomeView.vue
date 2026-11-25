<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "@/api/client";
import type { ProductListItemDto, PromoDto } from "@/lib/types";
import { storeLines } from "@/lib/format";
import { useCatalog } from "@/composables/useCatalog";
import { useTelegram } from "@/composables/useTelegram";
import { useSelectionButton } from "@/composables/useSelectionButton";
import PromoCard from "@/components/PromoCard.vue";
import ProductCard from "@/components/ProductCard.vue";
import StorePickerSheet from "@/components/StorePickerSheet.vue";

const catalog = useCatalog();
const { haptic } = useTelegram();
const pickerOpen = ref(false);

// Нативная MainButton: «Список · N поз · ~сумма», пока товары выбраны.
useSelectionButton();

const promos = ref<PromoDto[] | null>(null);
const searchQuery = ref("");
/** Свежие поступления — витрина у входа, чтобы путь к товару начинался с главной. */
const newest = ref<ProductListItemDto[]>([]);

onMounted(async () => {
  await catalog.loadMeta();
  try {
    const response = await api<{ items: PromoDto[] }>("/api/promos");
    promos.value = response.items.slice(0, 8);
  } catch {
    promos.value = [];
  }
  try {
    const response = await api<{ items: ProductListItemDto[] }>(
      "/api/products?sort=newest&limit=10",
    );
    newest.value = response.items;
  } catch {
    newest.value = [];
  }
});

const topCategories = computed(() => catalog.topCategories.value.slice(0, 8));

function submitSearch(): void {
  const query = searchQuery.value.trim();
  if (!query) return;
  haptic("light");
  window.location.hash = `#/catalog?q=${encodeURIComponent(query)}`;
}
</script>

<template>
  <div>
    <section class="hero">
      <div class="hero-brand">
        <h1 class="hero-title">БУНКЕР</h1>
        <p class="hero-sub caption">
          {{
            catalog.meta.value
              ? `${catalog.stores.value.length} точек сети · 18+`
              : "справочный каталог сети · 18+"
          }}
        </p>
      </div>
      <form class="search" @submit.prevent="submitSearch">
        <input
          v-model="searchQuery"
          type="search"
          placeholder="Поиск: название, бренд, артикул…"
          enterkeyhint="search"
        />
      </form>
      <button class="store-line" type="button" @click="pickerOpen = true">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          class="store-pin"
        >
          <path
            d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"
            stroke="currentColor"
            stroke-width="2"
            stroke-linejoin="round"
          />
          <circle cx="12" cy="10" r="2.6" stroke="currentColor" stroke-width="2" />
        </svg>
        <template v-if="catalog.selectedStore.value">
          {{ catalog.selectedCity.value?.name }} ·
          <b>{{ storeLines(catalog.selectedStore.value).title }}</b>
        </template>
        <template v-else>Все магазины · минимальные цены сети</template>
      </button>
    </section>

    <template v-if="promos && promos.length > 0">
      <div class="section-title">
        <h2>Бонусы</h2>
      </div>
      <div class="promo-row">
        <PromoCard v-for="promo in promos" :key="promo.id" :promo="promo" />
      </div>
    </template>

    <template v-if="newest.length > 0">
      <div class="section-title">
        <h2>Новинки</h2>
        <RouterLink class="link" to="/catalog">Весь каталог →</RouterLink>
      </div>
      <div class="new-row">
        <ProductCard
          v-for="product in newest"
          :key="product.id"
          :product="product"
          class="new-card"
        />
      </div>
    </template>

    <div class="section-title">
      <h2>Каталог</h2>
      <RouterLink class="link" to="/catalog">Все категории →</RouterLink>
    </div>
    <div v-if="catalog.metaLoading.value" class="categories-skeleton">
      <span v-for="index in 6" :key="index" class="skeleton cat-skeleton" />
    </div>
    <div v-else class="categories">
      <RouterLink
        v-for="category in topCategories"
        :key="category.id"
        :to="`/catalog/${category.slug}`"
        class="category"
      >
        <span class="category-name">{{ category.name }}</span>
        <span class="category-count caption">{{
          category.productCount.toLocaleString("ru-RU")
        }}</span>
      </RouterLink>
    </div>
    <p v-if="catalog.metaError.value" class="hint-text">
      {{ catalog.metaError.value }}
    </p>

    <p class="legal caption">
      Справочный каталог сети «Бункер». Продажа, проверка возраста и оплата —
      только в магазинах; резерв — не онлайн-покупка.
    </p>

    <StorePickerSheet v-model:open="pickerOpen" />
  </div>
</template>

<style scoped>
.hero {
  position: relative;
  padding-top: var(--space-3);
  overflow: hidden;
  isolation: isolate;
}
/* Тёплая коралловая дымина у верхней кромки — фирменная атмосфера
   героя сайта, в мобильных пропорциях. */
.hero::before {
  content: "";
  position: absolute;
  inset: -45% -30% auto;
  height: 140%;
  background: radial-gradient(
    22rem 11rem at 80% 0%,
    rgb(255 92 92 / 15%),
    transparent 62%
  );
  z-index: -1;
  pointer-events: none;
}
.hero-brand {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.hero-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(1.7rem, 8vw, 2.1rem);
  font-weight: 900;
  line-height: 1;
  letter-spacing: 0.02em;
  text-shadow: 0 0 32px rgb(0 0 0 / 60%);
  white-space: nowrap;
}
.hero-sub {
  margin: 0;
  text-align: right;
  line-height: 1.35;
  min-width: 0;
}
.store-line {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-top: var(--space-2);
  background: none;
  border: none;
  padding: 0;
  color: var(--color-link);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  min-height: 32px;
}
.store-pin {
  flex-shrink: 0;
}
.store-line b {
  color: var(--color-text);
  font-weight: 700;
}
.promo-row {
  display: flex;
  gap: var(--space-3);
  overflow-x: auto;
  padding-bottom: var(--space-2);
  scrollbar-width: none;
}
.promo-row::-webkit-scrollbar {
  display: none;
}
/* Лента новинок: карточки каталога фиксированной ширины, горизонтальный
   свайп — тот же паттерн, что и лента бонусов. */
.new-row {
  display: flex;
  gap: var(--space-3);
  overflow-x: auto;
  padding-bottom: var(--space-2);
  scrollbar-width: none;
  scroll-snap-type: x proximity;
}
.new-row::-webkit-scrollbar {
  display: none;
}
.new-card {
  flex: 0 0 150px;
  scroll-snap-align: start;
}
.categories {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
}
.categories-skeleton {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
}
.cat-skeleton {
  height: 64px;
}
.category {
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card);
  padding: 12px 14px;
  color: inherit;
  text-decoration: none;
}
.category-name {
  font-weight: 700;
  font-size: 14px;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.legal {
  margin: var(--space-6) 0 0;
  line-height: 1.5;
}
</style>
