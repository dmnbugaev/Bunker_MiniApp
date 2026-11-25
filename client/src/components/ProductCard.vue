<script setup lang="ts">
import { computed } from "vue";
import {
  AVAILABILITY_LABELS,
  availabilityCap,
  availabilityStatus,
  rub,
  type Availability,
} from "@/lib/format";
import type { ProductListItemDto } from "@/lib/types";
import { useSelection } from "@/composables/useSelection";
import { apiUrl } from "@/api/client";
import { useTelegram } from "@/composables/useTelegram";
import { track } from "@/lib/events";

/**
 * Карточка товара каталога — безрамочная, как на сайте: светлое
 * фото-окно строит сетку, текст ниже без коробки; коралл остаётся
 * действию. Товар без фото получает монограмму — первую букву
 * названия наборным шрифтом на светлой плашке.
 */
const props = defineProps<{ product: ProductListItemDto }>();

const selection = useSelection();
const { haptic, hapticNotify } = useTelegram();

const price = computed(() => props.product.offer?.price ?? props.product.minPrice);
const priceFrom = computed(() => !props.product.offer);
/** Наличие конкретного магазина или лучшее по сети. */
const availability = computed<Availability>(
  () =>
    props.product.offer?.availability ??
    props.product.bestAvailability ??
    "unknown",
);
const hasOffer = computed(() => Boolean(props.product.offer));

/** Нулевой остаток: позиция остаётся в каталоге с меткой «Скоро в наличии». */
const soldOut = computed(() => availabilityCap(availability.value) === 0);

const inList = computed(() => selection.quantityOf(props.product.id));

const monogram = computed(() => {
  const letter = props.product.name.trim().match(/[a-zа-яё]/i);
  return (letter?.[0] ?? "?").toLocaleUpperCase("ru");
});

const status = computed(() => availabilityStatus(availability.value, true));

function addToSelection(): void {
  const result = selection.add(
    {
      id: props.product.id,
      slug: props.product.slug,
      name: props.product.name,
      sku: props.product.sku,
      unit: props.product.unit,
      price: price.value,
    },
    1,
    availability.value,
  );
  if (result.ok) {
    haptic("medium");
    hapticNotify("success");
    track("add_to_list", { slug: props.product.slug.slice(0, 64) });
  }
}

function hideImage(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target) target.style.display = "none";
}
</script>

<template>
  <article class="product" :class="{ 'product--soon': soldOut }">
    <RouterLink :to="`/product/${product.slug}`" class="visual">
      <span class="plate" aria-hidden="true">
        <span v-if="!product.hasImage" class="glyph">{{ monogram }}</span>
      </span>
      <img
        v-if="product.hasImage"
        :src="apiUrl(`api/products/${product.slug}/image/0`)"
        :alt="product.name"
        class="photo"
        loading="lazy"
        @error="hideImage"
      />
      <span v-if="soldOut" class="soon">Скоро в наличии</span>
    </RouterLink>
    <div class="body">
      <!-- Строка категории выводится всегда (с запасом высоты), чтобы
           карточки без категории не были ниже соседних. -->
      <p class="category caption">
        {{ product.categoryName || "\u00A0" }}
      </p>
      <h3 class="name">
        <RouterLink :to="`/product/${product.slug}`">{{ product.name }}</RouterLink>
      </h3>
      <p class="availability" :data-status="status">
        <span class="availability-label">{{ AVAILABILITY_LABELS[availability] }}</span>
      </p>
      <p class="price">
        <template v-if="priceFrom && price">от </template>{{ rub(price)
        }}<span v-if="product.unit" class="caption price-unit"> / {{ product.unit }}</span>
      </p>
      <RouterLink
        v-if="inList > 0"
        to="/selection"
        class="select select--active"
      >
        В списке<template v-if="inList > 1"> · {{ inList }}</template>
      </RouterLink>
      <button
        v-else-if="!soldOut"
        type="button"
        class="select"
        @click.stop="addToSelection"
      >
        + В список
      </button>
      <span v-else class="select select--disabled" aria-hidden="true">
        Нет в наличии
      </span>
    </div>
  </article>
</template>

<style scoped>
.product {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.visual {
  position: relative;
  display: block;
  aspect-ratio: 1;
  border-radius: var(--radius-card);
  overflow: hidden;
  background: var(--product-plate);
}
.photo {
  position: relative;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.plate {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.glyph {
  font-family: var(--font-display);
  font-size: clamp(2rem, 30cqw, 3.4rem);
  font-weight: 900;
  color: var(--neutral-400);
  line-height: 1;
  user-select: none;
}
.visual {
  container-type: inline-size;
}
.soon {
  position: absolute;
  left: 8px;
  bottom: 8px;
  background: var(--neutral-1000);
  color: var(--color-text);
  font-size: 11px;
  font-weight: 700;
  border-radius: var(--radius-control);
  padding: 3px 8px;
}
.product--soon .visual {
  opacity: 0.82;
}
.body {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: var(--space-3);
  flex: 1;
}
/* Все строки тела карточки резервруют фиксированную высоту, поэтому
   карточки в сетке всегда одинаковы по размеру. */
.category {
  min-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  min-height: 2.7em; /* две строки: 14px × 1.35 × 2 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.name a {
  color: inherit;
}
.availability {
  min-width: 0;
}
.availability-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.price {
  margin: 0;
  font-size: 16px;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.price-unit {
  font-weight: 400;
}
.select {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  border: 1px solid var(--color-primary);
  border-radius: var(--radius-control);
  background: var(--color-primary);
  color: var(--color-on-primary);
  font-size: 14px;
  font-weight: 700;
  padding: 0 12px;
  cursor: pointer;
  margin-top: auto; /* кнопка прижата к низу карточки */
  text-decoration: none;
}
.select:active {
  transform: translateY(1px);
}
.select--active {
  background: var(--color-primary-subtle);
  border-color: var(--color-primary);
  color: var(--color-link);
}
.select--disabled {
  background: transparent;
  border-color: var(--color-border);
  color: var(--color-text-muted);
  cursor: default;
}
</style>
