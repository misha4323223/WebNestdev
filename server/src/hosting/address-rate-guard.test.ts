import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { HostingSite } from "./types.js";

function fakeSite(overrides: Partial<HostingSite> & { slug: string }): HostingSite {
  return {
    id: "site-test",
    userId: "user-test",
    projectId: "project-test",
    status: "live",
    activeReleaseId: "release-test",
    publishingReleaseId: null,
    nodeId: "node-1",
    lastError: "",
    suspendReason: "",
    routingMode: "auto",
    effectiveRoutingMode: "static",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    publishedAt: "2026-12-01T00:00:00.000Z",
    unpublishedAt: null,
    suspendedAt: null,
    ...overrides,
  };
}

const root = await mkdtemp(path.join(tmpdir(), "webnestdev-address-rate-"));
process.env.WEBNESTDEV_DATA_DIR = path.join(root, "data");
process.env.WEBNESTDEV_STORAGE = "json";
delete process.env.DATABASE_URL;

const {
  cancelReservedAddress,
  linkReservedAddressToRelease,
  releaseFailedFirstPublish,
  renameWithinAddressLimit,
  reserveNewAddress,
} = await import("./address-rate-guard.js");
const { listNewAddressEvents } = await import("./address-rate-store.js");
const { HostingError } = await import("./types.js");

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

test("первая публикация занимает адрес, повторная попытка сразу блокируется", async () => {
  const first = await reserveNewAddress({ userId: "user-1", siteId: "site-1", slug: "coffee", kind: "first-publish", nowMs: NOW });
  assert.ok(first.id);
  await linkReservedAddressToRelease(first.id, "release-1");
  const events = await listNewAddressEvents("user-1", "2026-12-19T00:00:00.000Z");
  assert.equal(events.length, 1);
  assert.equal(events[0]!.releaseId, "release-1");

  await assert.rejects(
    () => reserveNewAddress({ userId: "user-1", siteId: "site-2", slug: "second", kind: "first-publish", nowMs: NOW + 5 * 60_000 }),
    (error: unknown) => error instanceof HostingError
      && error.code === "NEW_ADDRESS_RATE_LIMIT"
      && error.statusCode === 429
      && /через 25 мин/.test(error.message),
  );
});

test("неудачная сборка освобождает резерв первой публикации", async () => {
  const reservation = await reserveNewAddress({ userId: "user-2", siteId: "site-3", slug: "broken", kind: "first-publish", nowMs: NOW });
  await linkReservedAddressToRelease(reservation.id, "release-broken");
  await releaseFailedFirstPublish("release-broken");
  assert.equal((await listNewAddressEvents("user-2", "2026-12-19T00:00:00.000Z")).length, 0);
  // После снятия резерва публикация снова разрешена.
  const next = await reserveNewAddress({ userId: "user-2", siteId: "site-3", slug: "broken", kind: "first-publish", nowMs: NOW + 60_000 });
  assert.ok(next.id);
});

test("отмена неудавшегося резерва не тратит лимит", async () => {
  const reservation = await reserveNewAddress({ userId: "user-3", siteId: "site-4", slug: "draft", kind: "first-publish", nowMs: NOW });
  await cancelReservedAddress(reservation);
  assert.equal((await listNewAddressEvents("user-3", "2026-12-19T00:00:00.000Z")).length, 0);
});

test("смена адреса опубликованного сайта расходует лимит, черновика — нет", async () => {
  const publishedSite = fakeSite({ id: "site-5", slug: "old" });
  const updated = await renameWithinAddressLimit({
    userId: "user-4",
    site: publishedSite,
    desiredSlug: "new",
    nowMs: NOW,
    run: async () => ({ ...publishedSite, slug: "new" }),
  });
  assert.equal(updated.slug, "new");
  const events = await listNewAddressEvents("user-4", "2026-12-19T00:00:00.000Z");
  assert.equal(events.length, 1);
  assert.equal(events[0]!.kind, "slug-change");
  assert.equal(events[0]!.slug, "new");

  await assert.rejects(
    () => renameWithinAddressLimit({
      userId: "user-4",
      site: { ...updated, slug: "new" },
      desiredSlug: "newer",
      nowMs: NOW + 60_000,
      run: async () => ({ ...updated, slug: "newer" }),
    }),
    (error: unknown) => error instanceof HostingError && error.code === "NEW_ADDRESS_RATE_LIMIT",
  );

  const draft = fakeSite({ id: "site-6", slug: "draft-old", status: "draft", activeReleaseId: null, publishedAt: null });
  const renamedDraft = await renameWithinAddressLimit({
    userId: "user-5",
    site: draft,
    desiredSlug: "draft-new",
    nowMs: NOW,
    run: async () => ({ ...draft, slug: "draft-new" }),
  });
  assert.equal(renamedDraft.slug, "draft-new");
  assert.equal((await listNewAddressEvents("user-5", "2026-12-19T00:00:00.000Z")).length, 0);
});

test("если переименование упало, резерв снимается", async () => {
  const publishedSite = fakeSite({ id: "site-7", slug: "alpha" });
  await assert.rejects(
    () => renameWithinAddressLimit({
      userId: "user-6",
      site: publishedSite,
      desiredSlug: "beta",
      nowMs: NOW,
      run: async () => { throw new Error("SLUG_TAKEN"); },
    }),
    /SLUG_TAKEN/,
  );
  assert.equal((await listNewAddressEvents("user-6", "2026-12-19T00:00:00.000Z")).length, 0);
});
