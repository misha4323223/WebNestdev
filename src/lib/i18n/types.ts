/** Параметры подстановки в строку перевода: `{name}` заменяется значением. */
export type MessageParams = Record<string, string | number>;

/**
 * Формы множественного числа. `one`/`few`/`many` — русские правила, `other` — обязательный
 * запасной вариант и единственная форма английского. Отсутствующая форма берётся из `other`.
 */
export type PluralForms = { one?: string; few?: string; many?: string; other: string };

export type PluralCatalog = Record<string, PluralForms>;
