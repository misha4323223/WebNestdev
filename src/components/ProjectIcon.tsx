import { Bot, Briefcase, Folder, Gamepad2, Globe, LayoutDashboard, ShoppingBag, Smartphone } from "lucide-react";

/**
 * Иконка проекта — тип продукта, а не первая буква названия. Набор один для главной,
 * списка в колонке и рабочей области: человек выбирает его при переименовании проекта.
 */
export const PROJECT_ICONS = [
  { id: "globe", label: "Сайт и лендинг", Icon: Globe },
  { id: "shopping-bag", label: "Магазин и маркетплейс", Icon: ShoppingBag },
  { id: "briefcase", label: "B2B и внутренний сервис", Icon: Briefcase },
  { id: "layout-dashboard", label: "SaaS и личный кабинет", Icon: LayoutDashboard },
  { id: "smartphone", label: "Приложение и Mini App", Icon: Smartphone },
  { id: "gamepad-2", label: "Игра и 3D", Icon: Gamepad2 },
  { id: "bot", label: "AI и боты", Icon: Bot },
] as const;

export type ProjectIconId = (typeof PROJECT_ICONS)[number]["id"];

/** Пока иконку не выбрали, проект показывает нейтральную папку, а не чужой тип продукта. */
const FALLBACK_ICON = Folder;

function iconOf(icon?: string) {
  return PROJECT_ICONS.find(item => item.id === icon)?.Icon ?? FALLBACK_ICON;
}

export function ProjectIcon({ icon, size = 13 }: { icon?: string; size?: number }) {
  const Icon = iconOf(icon);
  return <Icon size={size} aria-hidden="true" />;
}
