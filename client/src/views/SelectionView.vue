<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { api, ApiError } from "@/api/client";
import { useCatalog } from "@/composables/useCatalog";
import { useSelection, SELECTION_LIMITS } from "@/composables/useSelection";
import { useTelegram } from "@/composables/useTelegram";
import { rub, storeLines } from "@/lib/format";
import { track } from "@/lib/events";
import QuantityStepper from "@/components/QuantityStepper.vue";
import StorePickerSheet from "@/components/StorePickerSheet.vue";
import { randomUUID } from "@/lib/uuid";

const catalog = useCatalog();
const selection = useSelection();
const { tg, mainButton, haptic, hapticNotify, alert } = useTelegram();

const pickerOpen = ref(false);
const phone = ref("");
const comment = ref("");
const consent = ref(false);
const consentTelegram = ref(false);
const submitting = ref(false);
const createdId = ref<string | null>(null);
const formError = ref<string | null>(null);
// Ключ идемпотентности живёт от попытки к попытке: повторная отправка
// после обрыва сети не должна создавать дубликат заявки. Новый ключ —
// только после успешного создания (следующая заявка).
let idempotencyKey = randomUUID();

onMounted(async () => {
  await catalog.loadMeta();
});

onBeforeUnmount(() => {
  if (mainButton) mainButton.offClick(submit).hide();
});

const canSubmit = computed(
  () =>
    selection.items.value.length > 0 &&
    Boolean(catalog.storeId.value) &&
    /^7\d{10}$/.test(normalizedPhone()) &&
    consent.value &&
    consentTelegram.value &&
    !submitting.value,
);

const totalSum = computed(() => selection.totalSum.value);

// В Telegram вместо нижней навигации — MainButton.
if (tg?.MainButton) {
  onMounted(() => {
    mainButton
      ?.setParams({ color: "#ff5c5c", text_color: "#111111", is_active: true })
      .setText("Отправить запрос")
      .show()
      .onClick(submit);
  });
}

async function submit(): Promise<void> {
  if (!canSubmit.value) {
    const missing: string[] = [];
    if (selection.items.value.length === 0) missing.push("список товаров");
    if (!catalog.storeId.value) missing.push("магазин");
    if (!/^7\d{10}$/.test(normalizedPhone())) missing.push("телефон");
    if (!consent.value || !consentTelegram.value) missing.push("согласия");
    hapticNotify("error");
    void alert(`Заполните: ${missing.join(", ")}`);
    return;
  }
  submitting.value = true;
  formError.value = null;
  mainButton?.showProgress(false);
  try {
    const response = await api<{ ok: true; publicId: string }>(
      "/api/reservations",
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          items: selection.items.value.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
          })),
          storeId: catalog.storeId.value,
          phone: normalizedPhone(),
          comment: comment.value.trim(),
          consent: consent.value,
          consentTelegram: consentTelegram.value,
        }),
      },
    );
    createdId.value = response.publicId;
    idempotencyKey = randomUUID();
    selection.clear();
    hapticNotify("success");
    track("reservation_created", { public_id: response.publicId });
  } catch (caught) {
    formError.value =
      caught instanceof ApiError ? caught.message : "Не удалось отправить запрос";
    hapticNotify("error");
  } finally {
    submitting.value = false;
    mainButton?.hideProgress();
  }
}

function normalizedPhone(): string {
  const digits = phone.value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  if (digits.length === 10) return `7${digits}`;
  return digits;
}

/**
 * Маска на лету: +7 (999) 123-45-67. Ввод «8…» и «9…» нормализуется
 * к +7; посторонние префиксы не ломаем — валидация на отправке всё
 * равно требует российский номер.
 */
function onPhoneInput(event: Event): void {
  const target = event.target as HTMLInputElement;
  let digits = target.value.replace(/\D/g, "");
  if (digits.startsWith("8")) digits = `7${digits.slice(1)}`;
  if (digits.startsWith("9") && digits.length <= 10) digits = `7${digits}`;
  if (!digits.startsWith("7")) {
    phone.value = target.value;
    return;
  }
  digits = digits.slice(0, 11);
  const rest = digits.slice(1);
  let formatted = "+7";
  if (rest.length > 0) formatted += ` (${rest.slice(0, 3)}`;
  if (rest.length >= 3) formatted += ")";
  if (rest.length > 3) formatted += ` ${rest.slice(3, 6)}`;
  if (rest.length > 6) formatted += `-${rest.slice(6, 8)}`;
  if (rest.length > 8) formatted += `-${rest.slice(8, 10)}`;
  phone.value = formatted;
  // Курсор — в конец: маска перестраивает строку целиком.
  target.setSelectionRange(formatted.length, formatted.length);
}

function onQuantityChange(productId: string, quantity: number): void {
  haptic("light");
  selection.setQuantity(productId, quantity);
}
</script>

<template>
  <div>
    <!-- Успешно созданная заявка -->
    <div v-if="createdId" class="success card">
      <div class="success-icon">✅</div>
      <h1>Запрос {{ createdId }} принят</h1>
      <p>
        Мы отправили его в магазин. Бот напишет вам в этот чат, когда резерв
        будет готов, — статус можно проверить командой
        <b>/orders</b>.
      </p>
      <div class="success-actions">
        <RouterLink class="btn primary block" to="/catalog">
          Продолжить подбор
        </RouterLink>
      </div>
    </div>

    <template v-else>
      <h1 class="title">Список выбранных</h1>

      <div v-if="selection.items.value.length === 0" class="empty-state">
        <div class="icon">⌕</div>
        <p>
          Список пуст. Добавьте товары из каталога — и отправьте запрос на
          резерв в удобный магазин.
        </p>
        <RouterLink class="btn primary" to="/catalog">В каталог</RouterLink>
      </div>

      <template v-else>
        <div class="items">
          <div
            v-for="item in selection.items.value"
            :key="item.productId"
            class="item card"
          >
            <div class="item-info">
              <RouterLink :to="`/product/${item.slug}`" class="item-name">
                {{ item.name }}
              </RouterLink>
              <span class="item-meta">
                {{ rub(item.unitPrice) }}
                <template v-if="item.unit"> / {{ item.unit }}</template>
                · арт. {{ item.sku }}
              </span>
            </div>
            <div class="item-controls">
              <QuantityStepper
                :quantity="item.quantity"
                :max="SELECTION_LIMITS.maxItemQuantity"
                @change="(value) => onQuantityChange(item.productId, value)"
              />
              <button
                class="remove"
                type="button"
                aria-label="Убрать"
                @click="selection.remove(item.productId)"
              >
                ✕
              </button>
            </div>
          </div>
        </div>

        <div class="totals card">
          <span>Позиций: {{ selection.count.value }}</span>
          <span>Товаров: {{ selection.totalQuantity.value }} шт.</span>
          <span class="sum">Ориентировочно: {{ rub(totalSum) }}</span>
        </div>

        <div class="section-title">
          <h2>Магазин получения</h2>
        </div>
        <button class="store-select card" type="button" @click="pickerOpen = true">
          <template v-if="catalog.selectedStore.value">
            <span class="store-name">{{
              storeLines(catalog.selectedStore.value).title
            }}</span>
            <span
              v-if="storeLines(catalog.selectedStore.value).address"
              class="hint-text"
            >
              {{ storeLines(catalog.selectedStore.value).address }}
            </span>
          </template>
          <template v-else>
            <span class="store-name placeholder">Выберите магазин</span>
            <span class="hint-text">
              Сервер перепроверит наличие по данным склада
            </span>
          </template>
          <span class="caret">▾</span>
        </button>

        <div class="section-title">
          <h2>Контакты</h2>
        </div>
        <p class="hint-text account-line">
          Запрос оформляется на ваш аккаунт Telegram — имя подставится
          автоматически. Оставьте телефон для связи с магазином.
        </p>
        <form class="form" @submit.prevent="submit">
          <div class="field">
            <label for="res-phone">Телефон</label>
            <input
              id="res-phone"
              :value="phone"
              type="tel"
              autocomplete="tel"
              inputmode="tel"
              placeholder="+7 (900) 123-45-67"
              @input="onPhoneInput"
            />
          </div>
          <div class="field">
            <label for="res-comment">Комментарий (необязательно)</label>
            <textarea
              id="res-comment"
              v-model="comment"
              :maxlength="500"
              placeholder="Например, перезвонить после 18:00"
            />
          </div>

          <label class="consent">
            <input v-model="consent" type="checkbox" />
            <span>
              Согласен на обработку персональных данных
              ({{ catalog.meta.value?.content.seller.shortName || "ИП Матвеева А. А." }}).
            </span>
          </label>
          <label class="consent">
            <input v-model="consentTelegram" type="checkbox" />
            <span>
              Согласен на передачу запроса через Telegram и получение сообщений
              бота о статусе.
            </span>
          </label>

          <p v-if="formError" class="form-error">{{ formError }}</p>

          <button
            class="btn primary block submit"
            type="submit"
            :disabled="!canSubmit"
          >
            {{ submitting ? "Отправляю…" : "Отправить запрос" }}
          </button>
          <p class="hint-text submit-note">
            Запрос уходит сотрудникам магазина, а подтверждение и статус — вам
            в чат с ботом. Это не онлайн-покупка: продажа и проверка возраста —
            в магазине (18+).
          </p>
        </form>
      </template>
    </template>

    <StorePickerSheet v-model:open="pickerOpen" />
  </div>
</template>

<style scoped>
.title {
  font-size: 21px;
  font-weight: 900;
  margin: var(--space-2) 0 var(--space-3);
}
.items {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 12px 14px;
}
.item-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.item-name {
  font-weight: 600;
  font-size: 14px;
  color: inherit;
  text-decoration: none;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.item-meta {
  font-size: 12px;
  color: var(--color-text-muted);
}
.item-controls {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.remove {
  width: 32px;
  height: 32px;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 16px;
  cursor: pointer;
}
.totals {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  font-size: 14px;
  color: var(--color-text-muted);
  margin-top: var(--space-3);
}
.sum {
  margin-left: auto;
  font-weight: 800;
  color: var(--color-text);
}
.store-select {
  position: relative;
  width: 100%;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 40px;
}
.store-name {
  font-weight: 700;
}
.store-name.placeholder {
  color: var(--color-link);
}
.caret {
  position: absolute;
  right: 16px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--color-text-muted);
}
.account-line {
  margin: 0 0 var(--space-3);
}
.consent {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  font-size: 13px;
  line-height: 1.5;
  color: var(--color-text-muted);
  margin: var(--space-3) 0;
  cursor: pointer;
}
.consent input {
  width: 18px;
  height: 18px;
  margin-top: 2px;
  accent-color: var(--color-primary);
  flex-shrink: 0;
}
.form-error {
  color: var(--color-error);
  font-size: 14px;
  margin: var(--space-2) 0;
}
.submit {
  margin-top: var(--space-3);
}
.submit-note {
  margin-top: var(--space-3);
}
.success {
  text-align: center;
  padding: var(--space-8) var(--space-4);
  margin-top: var(--space-4);
}
.success-icon {
  font-size: 48px;
  margin-bottom: var(--space-3);
}
.success h1 {
  font-size: 20px;
  margin: 0 0 var(--space-3);
}
.success p {
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1.6;
  margin: 0 0 var(--space-4);
}
.success-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
</style>
