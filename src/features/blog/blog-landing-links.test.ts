import { describe, expect, it } from "vitest";
import { BLOG_POSTS } from "./blog-posts";
import { blogLandingLinks } from "./blog-landing-links";
import { landingPage } from "../landing-pages/landing-pages";

describe("ссылки из блога на посадочные страницы", () => {
  it("у каждой статьи есть ссылки только на существующие страницы", () => {
    for (const post of BLOG_POSTS) {
      const links = blogLandingLinks(post.slug, "ru");
      expect(links.length, post.slug).toBeGreaterThanOrEqual(2);
      expect(new Set(links.map(link => link.href)).size, post.slug).toBe(links.length);
      for (const link of links) {
        expect(landingPage(link.href), link.href).toBeDefined();
        expect(link.label.length, link.href).toBeGreaterThan(0);
      }
    }
  });

  it("русская подпись совпадает с названием страницы, английская — не пустая", () => {
    const links = blogLandingLinks("what-you-can-build", "ru");
    expect(links[0].label).toBe(landingPage(links[0].href)?.crumb);
    const en = blogLandingLinks("what-you-can-build", "en");
    expect(en.map(link => link.href)).toEqual(links.map(link => link.href));
    for (const link of en) {
      expect(link.label.length, link.href).toBeGreaterThan(0);
      expect(link.label).not.toMatch(/[а-яё]/i);
    }
  });

  it("неизвестная статья не получает ссылок", () => {
    expect(blogLandingLinks("net-takoj-stati", "ru")).toEqual([]);
  });
});
