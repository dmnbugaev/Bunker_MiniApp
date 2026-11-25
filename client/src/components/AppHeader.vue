<script setup lang="ts">
import { ref } from "vue";
import { useCatalog } from "@/composables/useCatalog";
import StorePickerSheet from "@/components/StorePickerSheet.vue";

const catalog = useCatalog();
const pickerOpen = ref(false);
</script>

<template>
  <header class="header">
    <RouterLink to="/" class="brand" aria-label="Бункер — главная">
      <span class="brand-mark" aria-hidden="true"></span>
      <span class="brand-name">БУНКЕР</span>
    </RouterLink>
    <button class="city" type="button" @click="pickerOpen = true">
      <span class="city-name">{{
        catalog.selectedStore.value?.name ??
        catalog.selectedCity.value?.name ??
        "Выбрать магазин"
      }}</span>
      <svg
        class="city-caret"
        width="12"
        height="12"
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="m3 5 4 4 4-4"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
  </header>
  <StorePickerSheet v-model:open="pickerOpen" />
</template>

<style scoped>
.header {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: calc(var(--space-2) + env(safe-area-inset-top)) var(--space-4)
    var(--space-2);
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  color: var(--color-text);
  text-decoration: none;
}
.brand-name {
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 900;
  letter-spacing: 0.03em;
  line-height: 1;
}
.city {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 60%;
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
  font-size: 13px;
  font-weight: 600;
  padding: 6px 10px;
  min-height: 32px;
  cursor: pointer;
}
.city-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.city-caret {
  color: var(--color-text-muted);
  flex-shrink: 0;
}
</style>
