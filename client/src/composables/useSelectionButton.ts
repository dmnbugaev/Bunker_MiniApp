import { onBeforeUnmount, onMounted, watch } from "vue";
import { useRouter } from "vue-router";
import { useTelegram } from "./useTelegram";
import { useSelection } from "./useSelection";
import { rub } from "@/lib/format";

/**
 * Нативная MainButton Telegram как сквозной CTA витринных экранов:
 * пока список выбранных пуст — кнопка скрыта; как только появились
 * товары — внизу появляется кнопка «Список · N поз · ~сумма» и ведёт
 * на экран отправки запроса. Паттерн мини-приложения: главный шаг
 * всегда под большим пальцем, в нативном стиле клиента.
 */
export function useSelectionButton(): void {
  const router = useRouter();
  const selection = useSelection();
  const { tg, mainButton } = useTelegram();

  function apply(): void {
    if (!tg?.MainButton || !mainButton) return;
    if (selection.count.value > 0) {
      mainButton
        .setParams({
          color: "#ff5c5c",
          text_color: "#111111",
          is_active: true,
          is_visible: true,
        })
        .setText(
          `Список · ${selection.count.value} поз · ~${rub(selection.totalSum.value)}`,
        )
        .show();
    } else {
      mainButton.hide();
    }
  }

  const onClick = (): void => {
    router.push({ name: "selection" });
  };

  watch(
    () => [selection.count.value, selection.totalSum.value],
    apply,
    { immediate: true },
  );

  onMounted(() => {
    apply();
    mainButton?.onClick(onClick);
  });

  onBeforeUnmount(() => {
    mainButton?.offClick(onClick).hide();
  });
}
