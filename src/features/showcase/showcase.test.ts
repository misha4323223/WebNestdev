import { describe, expect, it } from "vitest";
import { LANDING_PAGES } from "../landing-pages/landing-pages";
import {
  SHOWCASE_CATEGORIES,
  SHOWCASE_IDEAS,
  SHOWCASE_PROMPTS,
  SHOWCASE_PROJECTS,
  isShowcasePath,
  showcaseCategoryLabel,
  showcaseProjects,
} from "./showcase";

// Сравнений с другими платформами на витрине быть не должно: пишем только о возможностях NestDev.
const COMPETITOR = /lovable|bolt\.new|bolt new|cursor|replit|v0\.dev|windsurf|alternativa/i;

describe("витрина NestDev", () => {
  it("шесть примеров с уникальными адресами, заголовками и запросами", () => {
    expect(SHOWCASE_PROJECTS.length).toBe(6);
    expect(new Set(SHOWCASE_PROJECTS.map(project => project.slug)).size).toBe(6);
    expect(new Set(SHOWCASE_PROJECTS.map(project => project.title)).size).toBe(6);
    expect(new Set(SHOWCASE_PROJECTS.map(project => project.prompt)).size).toBe(6);
    for (const project of SHOWCASE_PROJECTS) {
      expect(project.summary.length, project.slug).toBeGreaterThan(40);
      expect(project.prompt.length, project.slug).toBeGreaterThan(40);
      expect(project.launchPrompt.length, project.slug).toBeGreaterThan(40);
      expect(project.result.length, project.slug).toBeGreaterThanOrEqual(3);
      expect(project.address, project.slug).toMatch(/^[a-z0-9-]+\.nestdev\.ru$/);
      expect(project.prompt, project.slug).toBe(project.prompt.trim());
      expect(project.image, project.slug).toBe(`/showcase/shot-${project.slug}.jpg`);
    }
  });

  it("ссылки ведут на существующие посадочные страницы, в текстах нет других платформ", () => {
    const landingPaths = new Set(LANDING_PAGES.map(page => page.path));
    for (const project of SHOWCASE_PROJECTS) {
      expect(landingPaths.has(project.landing), project.slug).toBe(true);
      expect(project.landingLabel.trim().length, project.slug).toBeGreaterThan(0);
    }
    expect(JSON.stringify(SHOWCASE_PROJECTS)).not.toMatch(COMPETITOR);
  });

  it("в каждой категории есть пример, фильтр возвращает только её проекты", () => {
    for (const category of SHOWCASE_CATEGORIES) {
      const list = showcaseProjects(category.id);
      expect(list.length, category.id).toBeGreaterThan(0);
      if (category.id !== "all") {
        expect(list.every(project => project.category === category.id)).toBe(true);
        expect(showcaseCategoryLabel(category.id)).toBe(category.label);
      }
    }
    expect(showcaseProjects("all")).toHaveLength(SHOWCASE_PROJECTS.length);
  });

  it("примеры для виджета не пустые, адрес понимает косую черту на конце", () => {
    expect(SHOWCASE_IDEAS.length).toBeGreaterThanOrEqual(4);
    expect(SHOWCASE_PROMPTS.every(item => item.trim().length > 0)).toBe(true);
    expect(isShowcasePath("/showcase")).toBe(true);
    expect(isShowcasePath("/showcase/")).toBe(true);
    expect(isShowcasePath("/showcase/zerno")).toBe(false);
  });
});
