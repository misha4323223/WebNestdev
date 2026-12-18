import type { Project } from "../../lib/project-api";
import type { AccountHosts } from "../../lib/hosting-api";

/**
 * Демо-проекты для локального предпросмотра главной: показываются только в dev-сборке,
 * когда список проектов не загрузился (например, нет входа или API). В production не попадают.
 */
export const demoProjects: Project[] = [
  { id: "demo-coffee", name: "Кофейня «Зерно»", icon: "globe", createdAt: "2026-12-10T09:00:00.000Z", updatedAt: "2026-12-15T12:30:00.000Z" },
  { id: "demo-ceramics", name: "Магазин керамики", icon: "shopping-bag", createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-14T16:10:00.000Z" },
  { id: "demo-portfolio", name: "Портфолио фотографа", icon: "briefcase", createdAt: "2026-12-05T11:00:00.000Z", updatedAt: "2026-12-12T08:45:00.000Z" },
  { id: "demo-game", name: "2D-игра «Лис»", icon: "gamepad-2", createdAt: "2026-12-01T13:00:00.000Z", updatedAt: "2026-12-09T19:20:00.000Z" },
];

/** Демо-публикации для тех же проектов: статусы и адреса сайтов в предпросмотре. */
export const demoHosts: AccountHosts = {
  domain: "nestdev.ru",
  hosts: [
    {
      projectId: "demo-coffee",
      projectName: "Кофейня «Зерно»",
      siteId: "demo-site-coffee",
      slug: "zerno",
      status: "live",
      url: "https://zerno.nestdev.ru",
      customDomains: [{ hostname: "zerno-coffee.ru", status: "active", isCanonical: true }],
    },
    {
      projectId: "demo-ceramics",
      projectName: "Магазин керамики",
      siteId: "demo-site-ceramics",
      slug: "ceramics",
      status: "live",
      url: "https://ceramics.nestdev.ru",
      customDomains: [],
    },
    {
      projectId: "demo-portfolio",
      projectName: "Портфолио фотографа",
      siteId: "demo-site-portfolio",
      slug: "portfolio",
      status: "draft",
      url: null,
      customDomains: [],
    },
  ],
};
