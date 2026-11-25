import { createRouter, createWebHashHistory } from "vue-router";

const routes = [
  { path: "/", name: "home", component: () => import("./views/HomeView.vue") },
  {
    path: "/catalog",
    name: "catalog",
    component: () => import("./views/CatalogView.vue"),
  },
  {
    path: "/catalog/:categorySlug",
    name: "catalog-category",
    component: () => import("./views/CatalogView.vue"),
    props: true,
  },
  {
    path: "/product/:slug",
    name: "product",
    component: () => import("./views/ProductView.vue"),
    props: true,
  },
  {
    path: "/selection",
    name: "selection",
    component: () => import("./views/SelectionView.vue"),
  },
  {
    path: "/orders",
    name: "orders",
    component: () => import("./views/OrdersView.vue"),
  },
  {
    path: "/stores",
    name: "stores",
    component: () => import("./views/StoresView.vue"),
  },
  { path: "/profile", redirect: "/" },
  { path: "/:pathMatch(.*)*", redirect: "/" },
];

// Hash-history: приложение живёт по любому пути без серверного fallback.
export const router = createRouter({
  history: createWebHashHistory(),
  routes,
  // Скроллер — контейнер .app-shell, не окно (см. App.vue): vue-router
  // окно не трогает, «назад/вперёд» восстанавливает App.vue по своей
  // памяти позиций.
  scrollBehavior() {
    return false;
  },
});
