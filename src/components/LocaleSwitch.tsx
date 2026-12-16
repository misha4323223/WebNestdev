import { useI18n } from "../lib/i18n/use-i18n";
import { localeOptions, type Locale } from "../lib/i18n/locale";

/**
 * Переключатель языка — одна и та же деталь на экране входа и в настройках, как в GitHub:
 * два коротких варианта вместо выпадающего списка, выбор видно сразу, текущий подсвечен.
 * На кнопках стоят короткие метки RU и EN, а полное название языка — в подсказке и для
 * экранного диктора.
 */
export function LocaleSwitch({ value, onChange, disabled }: { value: Locale; onChange: (locale: Locale) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return <div className="auth-mode-toggle locale-switch" role="group" aria-label={t("common.languageAria")}>
    {localeOptions.map(option => <button
      key={option.id}
      type="button"
      className={value === option.id ? "active" : ""}
      aria-pressed={value === option.id}
      aria-label={option.label}
      title={option.label}
      lang={option.id}
      disabled={disabled}
      onClick={() => onChange(option.id)}
    >{option.short}</button>)}
  </div>;
}
