import { describe, expect, it } from "vitest";
import { BLOG_POSTS } from "./blog-posts";
import { BLOG_POSTS_EN } from "./blog-posts.en";
import { blogDateIso } from "./blog-date";

function counts(values: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
  return map;
}

describe("даты статей", () => {
  it("разбирает русскую и английскую дату", () => {
    expect(blogDateIso("23 декабря 2026")).toBe("2026-12-23");
    expect(blogDateIso("December 23, 2026")).toBe("2026-12-23");
    expect(blogDateIso("не дата")).toBeNull();
  });

  it("у всех статей есть ISO-дата, а даты распределены по дням", () => {
    for (const post of [...BLOG_POSTS, ...BLOG_POSTS_EN]) {
      expect(blogDateIso(post.date), post.slug).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const days = counts(BLOG_POSTS.map(post => blogDateIso(post.date) ?? ""));
    const sizes = [...days.values()].sort((a, b) => a - b);
    expect(sizes.filter(size => size === 2)).toHaveLength(1);
    expect(sizes.filter(size => size === 3)).toHaveLength(1);
    expect(new Set(BLOG_POSTS.map(post => post.date)).size).toBe(8);
  });
});
