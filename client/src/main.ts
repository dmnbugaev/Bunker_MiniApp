import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import { initTelegram } from "./composables/useTelegram";
import "./assets/main.css";

// Сначала Telegram SDK (с таймаутом), затем монтирование приложения:
// компоненты читают состояние Telegram синхронно при создании.
await initTelegram();

createApp(App).use(router).mount("#app");
