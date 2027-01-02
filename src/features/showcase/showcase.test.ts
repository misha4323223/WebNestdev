import { describe, expect, it } from "vitest";
import { en, ru } from "../../lib/i18n/messages";
import { LANDING_PAGES } from "../landing-pages/landing-pages";
import {
  SHOWCASE_CATEGORIES,
  SHOWCASE_IDEAS,
  SHOWCASE_PROMPTS,
  SHOWCASE_PROJECTS,
  isShowcasePath,
  showcaseCategoryLabel,
  showcaseIdeas,
  showcaseProjects,
} from "./showcase";

// Сравнений с другими платформами на витрине быть не должно: пишем только о возможностях NestDev.
const COMPETITOR = /lovable|bolt\.new|bolt new|cursor|replit|v0\.dev|windsurf|alternativa/i;
const CYRILLIC = /[А-Яа-яЁё]/;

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
      expect(project.image, project.slug).toBe(`/showcase/shot-${project.slug}.webp`);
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

  it("английская версия витрины повторяет структуру русской и не содержит русского текста", () => {
    const projectsEn = showcaseProjects("all", "en");
    expect(projectsEn.map(project => project.slug)).toEqual(SHOWCASE_PROJECTS.map(project => project.slug));
    expect(projectsEn.map(project => project.category)).toEqual(SHOWCASE_PROJECTS.map(project => project.category));
    expect(projectsEn.map(project => project.address)).toEqual(SHOWCASE_PROJECTS.map(project => project.address));
    expect(projectsEn.map(project => project.image)).toEqual(SHOWCASE_PROJECTS.map(project => project.image));
    expect(projectsEn.map(project => project.landing)).toEqual(SHOWCASE_PROJECTS.map(project => project.landing));
    for (const project of projectsEn) {
      expect(project.summary.length, project.slug).toBeGreaterThan(40);
      expect(project.prompt.length, project.slug).toBeGreaterThan(40);
      expect(project.launchPrompt.length, project.slug).toBeGreaterThan(40);
      expect(project.result.length, project.slug).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(project), project.slug).not.toMatch(CYRILLIC);
      expect(JSON.stringify(project), project.slug).not.toMatch(COMPETITOR);
    }
    const ideasEn = showcaseIdeas("en");
    expect(ideasEn.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(ideasEn)).not.toMatch(CYRILLIC);
    expect(showcaseCategoryLabel("site", "en")).toBe("Website");
    expect(showcaseCategoryLabel("shop", "en")).toBe("Online store");
    expect(showcaseCategoryLabel("app", "en")).toBe("Web app");
    expect(showcaseCategoryLabel("game", "en")).toBe("Game");
    expect(showcaseProjects("game", "en").every(project => project.category === "game")).toBe(true);
  });

  it("английские подписи страницы витрины переведены в словаре", () => {
    const keys = Object.keys(ru).filter(key => key.startsWith("showcase.page."));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) expect(en[key as keyof typeof en], key).toBeTruthy();
  });
});
