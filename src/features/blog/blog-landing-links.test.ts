import { describe, expect, it } from "vitest";
import { BLOG_POSTS } from "./blog-posts";
import { allLandingLinks, blogLandingLinks, relatedBlogPosts } from "./blog-landing-links";
import { LANDING_PAGES, landingPage } from "../landing-pages/landing-pages";

describe("ссылки из блога на посадочные страницы", () => {
  it("у каждой статьи есть ссылки только на существующие страницы", () => {
    for (const post of BLOG_POSTS) {
      const links = blogLandingLinks(post.slug, "ru");
      expect(links.length, post.slug).toBeGreaterThanOrEqual(2);
      expect(links.length, post.slug).toBeLessThanOrEqual(4);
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

  it("у каждой статьи есть две тематически связанные публикации", () => {
    for (const post of BLOG_POSTS) {
      const related = relatedBlogPosts(post.slug, BLOG_POSTS);
      expect(related, post.slug).toHaveLength(2);
      expect(related.some(item => item.slug === post.slug), post.slug).toBe(false);
      expect(new Set(related.map(item => item.slug)).size, post.slug).toBe(2);
    }
  });

  it("неизвестная статья не получает ссылок", () => {
    expect(blogLandingLinks("net-takoj-stati", "ru")).toEqual([]);
  });

  it("каждая посадочная страница связана хотя бы с одной статьёй и есть в списке блога", () => {
    const fromPosts = new Set(BLOG_POSTS.flatMap(post => blogLandingLinks(post.slug, "ru").map(link => link.href)));
    const fromHub = allLandingLinks("ru").map(link => link.href);
    expect(fromHub).toEqual(LANDING_PAGES.map(page => page.path));
    for (const page of LANDING_PAGES) {
      expect(fromPosts.has(page.path), page.path).toBe(true);
      expect(fromHub, page.path).toContain(page.path);
    }
    const en = allLandingLinks("en");
    expect(en.map(link => link.href)).toEqual(fromHub);
    for (const link of en) expect(link.label).not.toMatch(/[а-яё]/i);
  });
});
