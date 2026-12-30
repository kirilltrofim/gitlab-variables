/** Язык страницы: русский или английский. Вне браузера, то есть в тестах, русский. */
const chosen = () => {
  if (typeof document === "undefined") return globalThis.LANG ?? "ru";
  let saved;
  try {
    saved = localStorage.lang;
  } catch {}
  // хранилище у каждого порта своё, а cookie общая
  saved ??= document.cookie.match(/(?:^|; )lang=(ru|en)/)?.[1];
  return saved === "ru" || saved === "en" ? saved : /^(ru|be|uk|kk)\b/i.test(navigator.language) ? "ru" : "en";
};
export const lang = chosen();
/** Тексты стоят парами рядом, чтобы не разойтись: t("Отменить", "Undo") */
export const t = (ru, en) => (lang === "en" ? en : ru);
export const locale = lang === "en" ? "en-GB" : "ru";
/** Число со словом: count(5, ["место", "места", "мест"], ["place", "places"]) */
export const count = (n, ru, en) => {
  if (lang === "en") return `${n} ${en[n === 1 ? 0 : 1]}`;
  const a = n % 100,
    b = n % 10;
  return `${n} ${ru[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b > 1 && b < 5 ? 1 : 2]}`;
};
