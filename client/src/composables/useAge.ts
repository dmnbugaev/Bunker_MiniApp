import { ref } from "vue";

/** Возрастное подтверждение 18+ (юридический ассортимент сети). */
const KEY = "bunker-mini-age-18";
const confirmed = ref(localStorage.getItem(KEY) === "1");

export function useAge() {
  function confirm(): void {
    confirmed.value = true;
    localStorage.setItem(KEY, "1");
  }
  function reset(): void {
    confirmed.value = false;
    localStorage.removeItem(KEY);
  }
  return { confirmed, confirm, reset };
}
