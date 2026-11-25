<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, apiUrl } from "@/api/client";
import type { ProductDetailDto } from "@/lib/types";
import {
  AVAILABILITY_LABELS,
  availabilityCap,
  availabilityStatus,
  rub,
  storeLines,
  type Availability,
} from "@/lib/format";
import { useCatalog } from "@/composables/useCatalog";
import { useSelection } from "@/composables/useSelection";
import { useTelegram } from "@/composables/useTelegram";
import { track } from "@/lib/events";
import QuantityStepper from "@/components/QuantityStepper.vue";

const props = defineProps<{ slug: string }>();

const route = useRoute();
const router = useRouter();
const catalog = useCatalog();
const selection = useSelection();
const { tg, mainButton, haptic, hapticNotify, alert, openLink } = useTelegram();

const product = ref<ProductDetailDto | null>(null);
const error = ref<string | null>(null);
const loading = ref(true);
const quantity = ref(1);
/** Текущий кадр галереи (1-based) — обновляется при прокрутке. */
const galleryIndex = ref(1);
const galleryEl = ref<HTMLElement | null>(null);

const availability = computed<Availability>(
  () => product.value?.offer?.availability ?? "unknown",
);
const hasOffer = computed(() => Boolean(product.value?.offer));
const status = computed(() => availabilityStatus(availability.value, true));
const price = computed<number | null>(
  () => product.value?.offer?.price ?? product.value?.minPrice ?? null,
);
const priceFrom = computed(() => !product.value?.offer);
const maxQuantity = computed(() =>
  Math.min(
    availabilityCap(availability.value),
    selection.quantityOf(props.slug) > 0 ? 99 : 10,
  ),
);
const inList = computed(() =>
  product.value ? selection.quantityOf(product.value.id) : 0,
);

const monogram = computed(() => {
  const letter = product.value?.name.trim().match(/[a-zа-яё]/i);
  return (letter?.[0] ?? "?").toLocaleUpperCase("ru");
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    const params = new URLSearchParams();
    if (catalog.storeId.value) params.set("storeId", catalog.storeId.value);
    product.value = await api<ProductDetailDto>(
      `/api/products/${props.slug}${params.size ? `?${params}` : ""}`,
    );
    galleryIndex.value = 1;
    track("product_view", { slug: props.slug.slice(0, 64) });
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : "Товар не найден";
  } finally {
    loading.value = false;
  }
}

/** Индекс видимого кадра при горизонтальной прокрутке галереи. */
function onGalleryScroll(): void {
  const element = galleryEl.value;
  if (!element) return;
  const index = Math.round(element.scrollLeft / element.clientWidth) + 1;
  if (index !== galleryIndex.value) {
    galleryIndex.value = index;
    haptic("light");
  }
}

/** Битое фото не ломает прокрутку: кадр скрывается, ширина сохраняется. */
function hideGalleryImage(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target) target.style.visibility = "hidden";
}

/** Прямая ссылка мини-приложения на товар: t.me/<bot>/app?startapp=p_<slug>. */
const BOT_APP_LINK = "https://t.me/bunker_app_bot/app";

function shareProduct(): void {
  if (!product.value) return;
  haptic("light");
  const url = `${BOT_APP_LINK}?startapp=${encodeURIComponent(`p_${product.value.slug}`)}`;
  const text = `${product.value.name} — каталог «Бункер»`;
  openLink(
    `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`,
  );
}

onMounted(async () => {
  await catalog.loadMeta();
  await load();
  if (mainButton) {
    mainButton
      .setParams({ color: "#ff5c5c", text_color: "#111111", is_active: true })
      .setText(mainButtonText())
      .show()
      .onClick(onMainButton);
  }
});

onBeforeUnmount(() => {
  if (mainButton) {
    mainButton.offClick(onMainButton).hide();
    mainButton.setParams({ is_visible: false });
  }
});

watch(
  () => [props.slug, catalog.storeId.value],
  () => void load(),
);

function mainButtonText(): string {
  return `Добавить в список · ${quantity.value} шт.`;
}

watch(quantity, () => {
  mainButton?.setText(mainButtonText());
});

function onMainButton(): void {
  if (!product.value || maxQuantity.value === 0) return;
  const result = selection.add(
    {
      id: product.value.id,
      slug: product.value.slug,
      name: product.value.name,
      sku: product.value.sku,
      unit: product.value.unit,
      price: price.value,
    },
    quantity.value,
    availability.value,
  );
  if (result.ok) {
    haptic("medium");
    hapticNotify("success");
    track("add_to_list", { slug: props.slug.slice(0, 64) });
    router.push({ name: "selection" });
  } else {
    hapticNotify("error");
    void alert(result.reason ?? "Не удалось добавить");
  }
}

const routeStoreHint = computed(() =>
  catalog.selectedStore.value
    ? `в «${storeLines(catalog.selectedStore.value).title}»`
    : "в сети магазинов",
);
</script>

<template>
  <div>
    <div v-if="loading" class="loading">
      <span class="skeleton gallery-skeleton" />
      <span class="skeleton title-skeleton" />
      <span class="skeleton" />
      <span class="skeleton" />
    </div>

    <div v-else-if="error" class="empty-state">
      <div class="icon">∅</div>
      <p>{{ error }}</p>
      <RouterLink class="btn quiet small" to="/catalog">В каталог</RouterLink>
    </div>

    <article v-else-if="product">
      <nav class="crumbs">
        <RouterLink to="/catalog">Каталог</RouterLink>
        <template v-if="product.categoryName">
          <span class="crumb-sep">/</span>
          <span>{{ product.categoryName }}</span>
        </template>
      </nav>

      <div
        v-if="product.imageCount > 0"
        ref="galleryEl"
        class="gallery"
        @scroll.passive="onGalleryScroll"
      >
        <div class="gallery-track">
          <img
            v-for="index in product.imageCount"
            :key="index"
            :src="apiUrl(`api/products/${product.slug}/image/${index - 1}`)"
            :alt="`${product.name} — фото ${index}`"
            class="gallery-image"
            loading="lazy"
            @error="hideGalleryImage"
          />
        </div>
        <span v-if="product.imageCount > 1" class="gallery-count">
          {{ galleryIndex }} / {{ product.imageCount }}
        </span>
      </div>
      <div v-else class="gallery gallery--glyph" aria-hidden="true">
        <span class="glyph">{{ monogram }}</span>
      </div>

      <h1 class="title">{{ product.name }}</h1>
      <p v-if="product.sku" class="sku">Артикул: {{ product.sku }}</p>

      <div class="price-card">
        <div class="price-row">
          <span class="price">
            <template v-if="priceFrom && price">от </template>{{ rub(price) }}
            <template v-if="product.unit"> / {{ product.unit }}</template>
          </span>
          <span class="availability" :data-status="status">
            {{ AVAILABILITY_LABELS[availability] }} {{ routeStoreHint }}
          </span>
        </div>
        <p v-if="!catalog.storeId.value" class="hint-text">
          Выберите магазин, чтобы увидеть точную цену и наличие.
        </p>
        <p v-if="product.availableStoresCount > 0" class="hint-text">
          Доступно в {{ product.availableStoresCount }} магазинах сети.
        </p>

        <div
          v-if="maxQuantity > 0"
          class="buy-row"
          :class="{ compact: inList > 0 }"
        >
          <QuantityStepper
            :quantity="quantity"
            :max="maxQuantity"
            size="large"
            @change="(value) => (quantity = value)"
          />
          <button class="btn primary grow" type="button" @click="onMainButton">
            В список
          </button>
        </div>
        <p v-if="inList > 0" class="in-list">
          Уже в списке: {{ inList }} шт.
          <RouterLink to="/selection">Открыть список →</RouterLink>
        </p>
        <p v-if="maxQuantity === 0" class="hint-text">
          Товара сейчас нет в наличии — оставьте заявку позже или выберите
          другую точку.
        </p>
        <button class="share-btn" type="button" @click="shareProduct">
          ↗ Поделиться товаром
        </button>
      </div>

      <div v-if="product.description" class="section-title">
        <h2>Описание</h2>
      </div>
      <p v-if="product.description" class="description">
        {{ product.description }}
      </p>

      <div v-if="product.attributes.length > 0" class="section-title">
        <h2>Характеристики</h2>
      </div>
      <dl v-if="product.attributes.length > 0" class="specs">
        <template v-for="attribute in product.attributes" :key="attribute.code">
          <dt>{{ attribute.name }}</dt>
          <dd>{{ attribute.value }}</dd>
        </template>
      </dl>

      <!-- Таблицу адресов с пометками показываем только при фактических
           данных остатков. Товары, наличие которых не помечается
           (unknown по всем точкам), адреса магазинов не получают —
           заказать можно, наличие подтвердят в магазине. -->
      <template v-if="product.availableStoresCount > 0">
        <div class="section-title">
          <h2>Наличие по магазинам</h2>
        </div>
        <ul class="offers">
          <li
            v-for="offer in product.offers"
            :key="offer.storeId"
            class="offer"
            :class="{
              current: offer.storeId === catalog.storeId.value,
              absent: availabilityCap(offer.availability) === 0,
            }"
          >
            <span class="offer-store">
              {{
                catalog.stores.value.find((store) => store.id === offer.storeId)
                  ?.name ?? offer.storeId
              }}
            </span>
            <span class="offer-price">{{ rub(offer.price) }}</span>
            <span
              class="availability"
              :data-status="availabilityStatus(offer.availability, true)"
            >
              {{ AVAILABILITY_LABELS[offer.availability] }}
            </span>
          </li>
        </ul>
      </template>
      <p v-else-if="availability === 'unknown'" class="hint-text availability-note">
        Наличие по точкам не помечается — добавьте товар в список, наличие
        подтвердим в магазине при выдаче резерва.
      </p>

      <p class="legal-note hint-text">
        Справочный каталог: продажа, проверка возраста и оплата — только в
        магазине. Запрос на резерв не является онлайн-покупкой. 18+
      </p>
    </article>
  </div>
</template>

<style scoped>
.loading {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-4);
}
.gallery-skeleton {
  aspect-ratio: 4 / 3;
}
.title-skeleton {
  height: 32px;
}
.gallery {
  position: relative;
  margin: var(--space-2) 0 var(--space-3);
  border-radius: var(--radius-card);
  overflow-x: auto;
  overflow-y: hidden;
  background: var(--product-plate);
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
}
.gallery::-webkit-scrollbar {
  display: none;
}
.gallery-track {
  display: flex;
}
.gallery-image {
  flex: 0 0 100%;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: contain;
  display: block;
  scroll-snap-align: center;
}
.gallery--glyph {
  aspect-ratio: 4 / 3;
  display: flex;
  align-items: center;
  justify-content: center;
}
.glyph {
  font-family: var(--font-display);
  font-size: clamp(3rem, 24vw, 6rem);
  font-weight: 900;
  color: var(--neutral-400);
  line-height: 1;
  user-select: none;
}
.gallery-count {
  position: absolute;
  right: 10px;
  bottom: 10px;
  background: var(--neutral-1000);
  color: var(--color-text);
  font-size: 11px;
  font-weight: 700;
  border-radius: 999px;
  padding: 3px 9px;
}
.crumbs {
  font-size: 13px;
  color: var(--color-text-muted);
  margin: var(--space-2) 0 6px;
}
.crumb-sep {
  margin: 0 6px;
}
.title {
  font-size: 21px;
  font-weight: 800;
  line-height: 1.25;
  margin: 0 0 4px;
}
.sku {
  font-size: 13px;
  color: var(--color-text-muted);
  margin: 0 0 var(--space-3);
}
.price-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card);
  padding: var(--space-4);
  margin-bottom: var(--space-3);
}
.price-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.price {
  font-size: 24px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}
.buy-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-4);
}
.buy-row.compact {
  margin-top: var(--space-3);
}
.grow {
  flex: 1;
}
.in-list {
  margin: var(--space-3) 0 0;
  font-size: 14px;
  color: var(--color-text-muted);
}
.share-btn {
  margin-top: var(--space-3);
  background: none;
  border: none;
  padding: 0;
  color: var(--color-link);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  min-height: 32px;
}
.description {
  font-size: 15px;
  line-height: 1.6;
  color: var(--color-text);
  margin: 0;
  white-space: pre-line;
}
.specs {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px var(--space-3);
  margin: 0;
  font-size: 14px;
}
.specs dt {
  color: var(--color-text-muted);
}
.specs dd {
  margin: 0;
  font-weight: 600;
  text-align: right;
}
.offers {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.offer {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
  padding: 10px 12px;
  font-size: 14px;
}
.offer.current {
  border-color: var(--color-primary);
  box-shadow: inset 0 0 0 1.5px var(--color-primary);
}
.offer.absent {
  opacity: 0.55;
}
.offer-store {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.offer-price {
  font-weight: 700;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.offer .availability {
  white-space: nowrap;
}
.legal-note {
  margin-top: var(--space-6);
}
.availability-note {
  margin-top: var(--space-2);
}
</style>
