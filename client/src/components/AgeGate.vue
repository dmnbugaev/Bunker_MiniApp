<script setup lang="ts">
import { ref } from "vue";
import { useAge } from "@/composables/useAge";
import { useTelegram } from "@/composables/useTelegram";

const { confirm } = useAge();
const { haptic } = useTelegram();
const declined = ref(false);

function accept(): void {
  haptic("medium");
  confirm();
}
</script>

<template>
  <div class="gate">
    <div class="panel">
      <span class="brand-mark" aria-hidden="true"></span>
      <div class="brand-name">БУНКЕР</div>
      <p class="lead">
        Материалы предназначены для совершеннолетних. Ассортимент сети
        включает табачную и никотинсодержащую продукцию.
      </p>
      <template v-if="!declined">
        <p class="question">Вам уже исполнилось 18 лет?</p>
        <div class="actions">
          <button class="btn primary block" type="button" @click="accept">
            Мне 18 лет или больше
          </button>
          <button class="btn ghost block" type="button" @click="declined = true">
            Мне нет 18 лет
          </button>
        </div>
      </template>
      <div v-else class="declined">
        <p>
          Доступ к каталогу разрешён только посетителям от 18 лет.
          Приходите, когда исполнится 18.
        </p>
        <button class="btn quiet block" type="button" @click="declined = false">
          Вернуться к подтверждению
        </button>
      </div>
      <p class="footnote">
        Справочный каталог: продажа, проверка возраста и оплата — только в
        магазинах сети. Дистанционная продажа не осуществляется.
      </p>
    </div>
  </div>
</template>

<style scoped>
.gate {
  position: fixed;
  inset: 0;
  z-index: 100;
  background:
    radial-gradient(58rem 34rem at 82% -12%, rgb(255 92 92 / 13%), transparent 62%),
    var(--color-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
}
.panel {
  max-width: 400px;
  width: 100%;
  text-align: center;
}
.brand-mark {
  width: 40px;
  height: 44px;
}
.brand-name {
  font-family: var(--font-display);
  font-size: 30px;
  font-weight: 900;
  letter-spacing: 0.04em;
  margin: var(--space-3) 0 var(--space-4);
}
.lead {
  color: var(--color-text-secondary);
  font-size: 14px;
  line-height: 1.55;
}
.question {
  font-size: 20px;
  font-weight: 700;
  margin: var(--space-6) 0 var(--space-3);
}
.actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.declined p {
  font-size: 15px;
  line-height: 1.55;
  margin: var(--space-6) 0 var(--space-3);
}
.footnote {
  margin-top: var(--space-6);
  font-size: 12px;
  color: var(--color-text-muted);
}
</style>
