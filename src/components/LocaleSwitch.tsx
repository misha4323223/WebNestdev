import { useI18n } from "../lib/i18n/use-i18n";
import { localeOptions, type Locale } from "../lib/i18n/locale";

/**
 * Переключатель языка — одна и та же деталь на экране входа и в настройках, как в GitHub:
 * два коротких варианта вместо выпадающего списка, выбор видно сразу, текущий подсвечен.
 * Названия языков не переводятся: человек ищет свой язык на самом языке.
 */
export function LocaleSwitch({ value, onChange, disabled }: { value: Locale; onChange: (locale: Locale) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return <div className="auth-mode-toggle locale-switch" role="group" aria-label={t("common.languageAria")}>
    {localeOptions.map(option => <button
      key={option.id}
      type="button"
      className={value === option.id ? "active" : ""}
      aria-pressed={value === option.id}
      lang={option.id}
      disabled={disabled}
      onClick={() => onChange(option.id)}
    >{option.label}</button>)}
  </div>;
}
