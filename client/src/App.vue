<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTelegram } from "@/composables/useTelegram";
import { useAge } from "@/composables/useAge";
import { useSelection } from "@/composables/useSelection";
import { loadMeta } from "@/composables/useCatalog";
import { ensureLogin } from "@/api/client";
import { track } from "@/lib/events";
import AppHeader from "@/components/AppHeader.vue";
import BottomNav from "@/components/BottomNav.vue";
import AgeGate from "@/components/AgeGate.vue";

const route = useRoute();
const router = useRouter();
const { tg, state: telegramState, backButton, openLink, setClosingConfirmation } =
  useTelegram();
const { confirmed } = useAge();
const selection = useSelection();
const authFailed = ref(false);

// Приложение «Бункер» тёмное в любой теме Telegram — светлая тема
// брендом не предусмотрена (как на сайте). Нативные элементы Telegram
// (шапка, MainButton) остаются в теме клиента.

// Стартовая инициализация: авторизация и метаданные каталога.
void ensureLogin().catch(() => {
  authFailed.value = true;
});
void loadMeta();

const showChrome = computed(() => route.name !== undefined);

// Скроллер приложения — сам каркас (.app-shell), не документ: часть
// webview Telegram Desktop не листает документ целиком. Память позиций
// для «назад/вперёд» ведём сами — vue-router здесь окно не трогает.
const shellEl = ref<HTMLElement | null>(null);
const scrollMemory = new Map<string, number>();
let lastHistoryPosition: number | null = null;
/** Идёт восстановление позиции — не записываем скролл в память. */
let restoringScroll = false;

function historyPosition(): number | null {
  // Живой геттер vue-router: стейт {back, current, forward, position},
  // обновляется и на push/replace, и на popstate.
  const state = router.options.history.state as { position?: number } | null;
  return typeof state?.position === "number" ? state.position : null;
}

function onShellScroll(): void {
  if (restoringScroll || !shellEl.value) return;
  scrollMemory.set(route.fullPath, shellEl.value.scrollTop);
}

/**
 * Восстановление позиции «назад/вперёд». Одного кадра мало: экран
 * перемонтируется и сначала рисует скелет, данные подгружаются
 * асинхронно — позицию держим тиками, пока контент её не вместит.
 * setTimeout вместо rAF: rAF не тикает в свёрнутой webview, а таймер —
 * только замедляется.
 */
function restoreScroll(path: string): void {
  const target = scrollMemory.get(path) ?? 0;
  restoringScroll = true;
  let attempts = 0;
  const apply = () => {
    const shell = shellEl.value;
    if (!shell) {
      restoringScroll = false;
      return;
    }
    shell.scrollTop = target;
    attempts += 1;
    if (attempts < 30 && Math.abs(shell.scrollTop - target) > 2) {
      setTimeout(apply, 60);
    } else {
      restoringScroll = false;
    }
  };
  setTimeout(apply, 0);
}

watch(
  () => route.fullPath,
  async () => {
    const position = historyPosition();
    const isBack =
      position !== null &&
      lastHistoryPosition !== null &&
      position < lastHistoryPosition;
    lastHistoryPosition = position;
    // Накат заменяет DOM — позицию ставим после рендера нового экрана.
    await nextTick();
    if (!shellEl.value) return;
    if (isBack) restoreScroll(route.fullPath);
    else {
      restoringScroll = false;
      shellEl.value.scrollTop = 0;
      scrollMemory.delete(route.fullPath);
    }
  },
);

onMounted(() => {
  lastHistoryPosition = historyPosition();
  shellEl.value?.addEventListener("scroll", onShellScroll, { passive: true });
  track("app_open");
  // Прямая ссылка на товар (t.me/<bot>/app?startapp=p_<slug>) — из
  // «Поделиться» или кнопок бота: открываем карточку сразу.
  const startParam = (
    tg?.initDataUnsafe as { start_param?: string } | undefined
  )?.start_param;
  const deepLink = /^p[_-]([a-z0-9-]+)$/i.exec(String(startParam ?? "").trim());
  if (deepLink) router.replace(`/product/${deepLink[1]}`);
});

onBeforeUnmount(() => {
  shellEl.value?.removeEventListener("scroll", onShellScroll);
});

// Нативный BackButton: на внутренних экранах — назад, на главной скрыт.
const onBack = (): void => {
  if (window.history.length > 1) router.back();
  else router.replace("/");
};
watch(
  () => route.name,
  (name) => {
    if (!backButton) return;
    if (name === "home") backButton.hide();
    else backButton.show();
  },
  { immediate: true },
);
onMounted(() => backButton?.onClick(onBack));
onBeforeUnmount(() => backButton?.offClick(onBack).hide());

// Незакрытый список — повод спросить подтверждение перед выходом.
watch(
  () => selection.count.value > 0,
  (needs) => setClosingConfirmation(needs),
  { immediate: true },
);

function openBot(): void {
  openLink("https://t.me/bunker_app_bot");
}

function reload(): void {
  window.location.reload();
}
</script>

<template>
  <div ref="shellEl" class="app-shell">
    <AppHeader v-if="showChrome" />
    <main class="page">
      <!-- Мини-приложение работает только внутри Telegram: вне клиента
           авторизация initData невозможна (прод без DEV_MODE). -->
      <div v-if="authFailed && !telegramState.insideTelegram" class="telegram-only">
        <div class="card">
          <span class="brand-mark big" aria-hidden="true"></span>
          <h1>Приложение работает в Telegram</h1>
          <p>
            Каталог сети «Бункер» открывается внутри Telegram — по кнопке
            бота @bunker_app_bot.
          </p>
          <button class="btn primary block" type="button" @click="openBot">
            Открыть @bunker_app_bot
          </button>
        </div>
      </div>
      <!-- Внутри Telegram, но авторизация не прошла — предлагаем повтор. -->
      <div v-else-if="authFailed" class="telegram-only">
        <div class="card">
          <span class="brand-mark big" aria-hidden="true"></span>
          <h1>Не удалось войти</h1>
          <p>
            Telegram не передал данные сессии. Закройте и откройте
            приложение снова — обычно этого достаточно.
          </p>
          <button class="btn primary block" type="button" @click="reload">
            Попробовать снова
          </button>
        </div>
      </div>
      <RouterView v-else v-slot="{ Component }">
        <Transition name="page" mode="out-in">
          <component :is="Component" :key="route.path" />
        </Transition>
      </RouterView>
    </main>
    <BottomNav
      v-if="showChrome && !(authFailed && !telegramState.insideTelegram)"
      :selection-count="selection.count.value"
    />
    <AgeGate v-if="!confirmed" />
  </div>
</template>

<style scoped>
.app-shell {
  /* Скроллер приложения (см. script): фиксированная высота каркаса,
     контент листается внутри — надёжно и в браузере, и в webview
     Telegram Desktop, и на мобильных клиентах. */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overscroll-behavior-y: none;
  -webkit-overflow-scrolling: touch;
}
.telegram-only {
  display: flex;
  justify-content: center;
  padding-top: 10vh;
}
.telegram-only .card {
  max-width: 360px;
  width: 100%;
  text-align: center;
}
.telegram-only .big {
  width: 34px;
  height: 38px;
  margin-bottom: var(--space-4);
}
.telegram-only h1 {
  font-size: 20px;
  margin: 0 0 var(--space-2);
}
.telegram-only p {
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1.55;
  margin: 0 0 var(--space-4);
}

/* Нативный переход экранов мини-приложения: короткий, без инерции. */
.page-enter-active,
.page-leave-active {
  transition:
    opacity 170ms var(--easing-standard),
    transform 170ms var(--easing-standard);
}
.page-enter-from {
  opacity: 0;
  transform: translateX(14px);
}
.page-leave-to {
  opacity: 0;
  transform: translateX(-10px);
}
@media (prefers-reduced-motion: reduce) {
  .page-enter-active,
  .page-leave-active {
    transition: opacity 1ms;
  }
  .page-enter-from,
  .page-leave-to {
    transform: none;
  }
}
</style>
