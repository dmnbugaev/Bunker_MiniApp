<script setup lang="ts">
import { useRoute } from "vue-router";

defineProps<{ selectionCount: number }>();

const route = useRoute();

interface Tab {
  name: string;
  match: string[];
  to: string;
  label: string;
  /** Пути иконок: fill — заливка, stroke — контур. */
  paths: { d: string; stroke?: boolean }[];
}

const tabs: Tab[] = [
  {
    name: "home",
    match: ["home"],
    to: "/",
    label: "Главная",
    paths: [
      { d: "M4 11.2 12 4l8 7.2V20a1 1 0 0 1-1 1h-4.6v-5.4H9.6V21H5a1 1 0 0 1-1-1v-8.8Z" },
    ],
  },
  {
    name: "catalog",
    match: ["catalog", "catalog-category"],
    to: "/catalog",
    label: "Каталог",
    paths: [{ d: "M4 4h6v6H4V4Zm10 0h6v6h-6V4ZM4 14h6v6H4v-6Zm10 0h6v6h-6v-6Z" }],
  },
  {
    name: "selection",
    match: ["selection"],
    to: "/selection",
    label: "Список",
    paths: [
      {
        d: "M5 5h2l.8 3M8 8h11l-1.7 6.4a1.8 1.8 0 0 1-1.7 1.4h-6a1.8 1.8 0 0 1-1.8-1.4L8 8Zm3 3.4v2.6m3.2-2.6v2.6",
        stroke: true,
      },
    ],
  },
  {
    name: "orders",
    match: ["orders"],
    to: "/orders",
    label: "Заявки",
    paths: [
      {
        d: "M7 3h10v18l-2.5-1.5L12 21l-2.5-1.5L7 21V3Z",
        stroke: true,
      },
      { d: "M9.5 8h5M9.5 12h5", stroke: true },
    ],
  },
  {
    name: "stores",
    match: ["stores"],
    to: "/stores",
    label: "Магазины",
    paths: [
      { d: "M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z", stroke: true },
      { d: "M12 7.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2Z", stroke: true },
    ],
  },
];
</script>

<template>
  <nav class="bottom-nav">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.name"
      :to="tab.to"
      class="tab"
      :class="{ active: tab.match.includes(String(route.name)) }"
    >
      <span class="icon">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
          <path
            v-for="(path, index) in tab.paths"
            :key="index"
            :d="path.d"
            :fill="path.stroke ? 'none' : 'currentColor'"
            :stroke="path.stroke ? 'currentColor' : undefined"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span
          v-if="tab.name === 'selection' && selectionCount > 0"
          class="counter"
        >
          {{ selectionCount }}
        </span>
      </span>
      <span class="label">{{ tab.label }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.bottom-nav {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  z-index: 20;
  display: flex;
  justify-content: space-around;
  background: var(--color-bg);
  border-top: 1px solid var(--color-border);
  padding-bottom: env(safe-area-inset-bottom);
}
.tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 9px 0 7px;
  color: var(--color-text-muted);
  font-size: 10px;
  font-weight: 600;
  text-decoration: none;
  min-height: 52px;
}
.tab.active {
  color: var(--color-primary);
}
.icon {
  position: relative;
  display: inline-flex;
  line-height: 1;
}
.counter {
  position: absolute;
  top: -7px;
  right: -13px;
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  min-width: 17px;
  height: 17px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
}
</style>
