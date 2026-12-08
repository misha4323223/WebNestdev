/**
 * Вопросы знакомства: короткая серия экранов, из которой агент понимает, кто перед ним.
 *
 * `value` варианта — то, что уходит на сервер и в первый запрос агента. Значения оставлены
 * прежними (по-русски): по ним уже собрана аналитика в админке, и менять их вместе с языком
 * интерфейса нельзя. Переводится только то, что видит человек: `labelKey` и `noteKey`.
 */
import {
  BookOpen, Briefcase, Code2, Compass, GraduationCap, Heart, LayoutDashboard, Layers3,
  Megaphone, MessageCircle, Palette, Rocket, Search, Send, ShoppingBag, Smartphone, Sparkles,
  Users, type LucideIcon,
} from "lucide-react";
import type { MessageKey } from "../../lib/i18n/messages";

export type AnswerKey = "role" | "level" | "build" | "goal" | "source";

export type Option = { value: string; labelKey: MessageKey; noteKey: MessageKey; icon: LucideIcon };

export type Question = {
  key: AnswerKey;
  eyebrowKey: MessageKey;
  titleKey: MessageKey;
  hintKey: MessageKey;
  options: Option[];
};

export const questions: Question[] = [
  {
    key: "role",
    eyebrowKey: "onboarding.role.eyebrow",
    titleKey: "onboarding.role.title",
    hintKey: "onboarding.role.hint",
    options: [
      { value: "Разработчик", labelKey: "onboarding.role.developer.label", noteKey: "onboarding.role.developer.note", icon: Code2 },
      { value: "Основатель или предприниматель", labelKey: "onboarding.role.founder.label", noteKey: "onboarding.role.founder.note", icon: Rocket },
      { value: "Дизайнер", labelKey: "onboarding.role.designer.label", noteKey: "onboarding.role.designer.note", icon: Palette },
      { value: "Студент", labelKey: "onboarding.role.student.label", noteKey: "onboarding.role.student.note", icon: GraduationCap },
      { value: "Менеджер проекта", labelKey: "onboarding.role.manager.label", noteKey: "onboarding.role.manager.note", icon: Users },
      { value: "Другое", labelKey: "onboarding.role.other.label", noteKey: "onboarding.role.other.note", icon: Sparkles },
    ],
  },
  {
    key: "level",
    eyebrowKey: "onboarding.level.eyebrow",
    titleKey: "onboarding.level.title",
    hintKey: "onboarding.level.hint",
    options: [
      { value: "Первый проект", labelKey: "onboarding.level.first.label", noteKey: "onboarding.level.first.note", icon: BookOpen },
      { value: "Немного практики", labelKey: "onboarding.level.practice.label", noteKey: "onboarding.level.practice.note", icon: Compass },
      { value: "Уверенно", labelKey: "onboarding.level.confident.label", noteKey: "onboarding.level.confident.note", icon: Code2 },
    ],
  },
  {
    key: "build",
    eyebrowKey: "onboarding.build.eyebrow",
    titleKey: "onboarding.build.title",
    hintKey: "onboarding.build.hint",
    options: [
      { value: "Сайт или лендинг", labelKey: "onboarding.build.site.label", noteKey: "onboarding.build.site.note", icon: Compass },
      { value: "Интернет-магазин", labelKey: "onboarding.build.shop.label", noteKey: "onboarding.build.shop.note", icon: ShoppingBag },
      { value: "Веб-приложение или SaaS", labelKey: "onboarding.build.app.label", noteKey: "onboarding.build.app.note", icon: Layers3 },
      { value: "Дашборд или внутренний инструмент", labelKey: "onboarding.build.dashboard.label", noteKey: "onboarding.build.dashboard.note", icon: LayoutDashboard },
      { value: "Мобильное приложение", labelKey: "onboarding.build.mobile.label", noteKey: "onboarding.build.mobile.note", icon: Smartphone },
      { value: "Пока не решил", labelKey: "onboarding.build.undecided.label", noteKey: "onboarding.build.undecided.note", icon: Sparkles },
    ],
  },
  {
    key: "goal",
    eyebrowKey: "onboarding.goal.eyebrow",
    titleKey: "onboarding.goal.title",
    hintKey: "onboarding.goal.hint",
    options: [
      { value: "Для работы и клиентов", labelKey: "onboarding.goal.work.label", noteKey: "onboarding.goal.work.note", icon: Briefcase },
      { value: "Для своего бизнеса", labelKey: "onboarding.goal.business.label", noteKey: "onboarding.goal.business.note", icon: Rocket },
      { value: "Учёба и практика", labelKey: "onboarding.goal.study.label", noteKey: "onboarding.goal.study.note", icon: GraduationCap },
      { value: "Личный проект", labelKey: "onboarding.goal.personal.label", noteKey: "onboarding.goal.personal.note", icon: Heart },
    ],
  },
  {
    key: "source",
    eyebrowKey: "onboarding.source.eyebrow",
    titleKey: "onboarding.source.title",
    hintKey: "onboarding.source.hint",
    options: [
      { value: "ВКонтакте", labelKey: "onboarding.source.vk.label", noteKey: "onboarding.source.vk.note", icon: MessageCircle },
      { value: "Telegram", labelKey: "onboarding.source.telegram.label", noteKey: "onboarding.source.telegram.note", icon: Send },
      { value: "Одноклассники", labelKey: "onboarding.source.ok.label", noteKey: "onboarding.source.ok.note", icon: Users },
      { value: "Дзен", labelKey: "onboarding.source.zen.label", noteKey: "onboarding.source.zen.note", icon: Compass },
      { value: "Поиск в интернете", labelKey: "onboarding.source.search.label", noteKey: "onboarding.source.search.note", icon: Search },
      { value: "Реклама", labelKey: "onboarding.source.ads.label", noteKey: "onboarding.source.ads.note", icon: Megaphone },
      { value: "Совет друга", labelKey: "onboarding.source.friend.label", noteKey: "onboarding.source.friend.note", icon: Heart },
      { value: "Другое", labelKey: "onboarding.source.other.label", noteKey: "onboarding.source.other.note", icon: Sparkles },
    ],
  },
];

/** Идея подставляется в подсказку поля: пустой лист — плохой первый вопрос. */
export const ideaHintKeys: Record<string, MessageKey> = {
  "Сайт или лендинг": "onboarding.build.site.ideaHint",
  "Интернет-магазин": "onboarding.build.shop.ideaHint",
  "Веб-приложение или SaaS": "onboarding.build.app.ideaHint",
  "Дашборд или внутренний инструмент": "onboarding.build.dashboard.ideaHint",
  "Мобильное приложение": "onboarding.build.mobile.ideaHint",
  "Пока не решил": "onboarding.build.undecided.ideaHint",
};

const labelKeys = new Map<string, MessageKey>();
for (const question of questions) {
  for (const option of question.options) {
    if (!labelKeys.has(option.value)) labelKeys.set(option.value, option.labelKey);
  }
}

/** Подпись сохранённого ответа: сводка на последнем шаге показывает её на языке интерфейса. */
export function labelKeyForValue(value: string): MessageKey | null {
  return labelKeys.get(value) ?? null;
}
