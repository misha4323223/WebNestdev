import { Bot, Briefcase, Folder, Gamepad2, Globe, LayoutDashboard, ShoppingBag, Smartphone } from "lucide-react";

/**
 * Иконка проекта — тип продукта, а не первая буква названия. Набор один для главной,
 * списка в колонке и рабочей области: человек выбирает его при переименовании проекта.
 */
export const PROJECT_ICONS = [
  { id: "globe", label: "projectIcon.globe", Icon: Globe },
  { id: "shopping-bag", label: "projectIcon.shop", Icon: ShoppingBag },
  { id: "briefcase", label: "projectIcon.briefcase", Icon: Briefcase },
  { id: "layout-dashboard", label: "projectIcon.saas", Icon: LayoutDashboard },
  { id: "smartphone", label: "projectIcon.mobile", Icon: Smartphone },
  { id: "gamepad-2", label: "projectIcon.game", Icon: Gamepad2 },
  { id: "bot", label: "projectIcon.ai", Icon: Bot },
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
