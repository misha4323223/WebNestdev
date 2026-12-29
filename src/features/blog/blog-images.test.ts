import { existsSync } from "node:fs";
import { resolve } from "node:path";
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

  it.each(["ru", "en"] as const)("все локальные изображения и видео на %s существуют", locale => {
    const assets = new Set<string>();
    for (const post of blogPosts(locale)) {
      assets.add(post.cover);
      for (const block of post.blocks) {
        if ("image" in block) assets.add(block.image);
        if ("video" in block) {
          assets.add(block.video.src);
          assets.add(block.video.poster);
        }
      }
    }
    for (const asset of assets) {
      expect(existsSync(resolve(process.cwd(), "public", asset.startsWith("/") ? asset.slice(1) : asset)), asset).toBe(true);
    }
  });
});
