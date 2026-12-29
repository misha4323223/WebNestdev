import { describe, expect, it } from "vitest";
import { blogPosts } from "./blog-posts";

describe("обложки и изображения статей блога", () => {
  it.each(["ru", "en"] as const)("у каждой статьи на %s есть альтернативное описание обложки", locale => {
    const posts = blogPosts(locale);
    expect(posts.length).toBeGreaterThan(0);
    for (const post of posts) {
      expect(post.coverAlt?.trim(), post.slug).toBeTruthy();
      expect(post.cover.startsWith("/"), post.slug).toBe(true);
    }
  });

  it.each(["ru", "en"] as const)("у встроенных изображений на %s есть альтернативный текст", locale => {
    for (const post of blogPosts(locale)) {
      for (const block of post.blocks) {
        if ("image" in block) expect(block.alt.trim(), post.slug).toBeTruthy();
      }
    }
  });
});
