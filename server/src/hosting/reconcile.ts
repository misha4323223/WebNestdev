import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { hostingConfig } from "./config.js";
import { ensureSiteLayout, hostingManifestsDir, hostingReleaseDir, hostingReleasesDir, hostingTmpDir, readCurrentReleaseId, removeCurrent, removeSiteDirectory, switchCurrent } from "./paths.js";
import { getRelease, getSite, listReleases, listSites, markStaleBuilds } from "./site-store.js";
import { hostingReleaseStoreSafe } from "./release-store.js";
import { localReleaseIds } from "./cache.js";
import { pruneOldReleases } from "./publisher.js";
import { withSiteLock } from "./site-lock.js";
import { recordReconcileResult } from "./reconcile-health.js";
import { reconcileCloudDeployments, removeSiteCloudFunction } from "../functions/cloud/deploy.js";

/**
 * Startup/periodic reconciliation. Файловая система — источник истины для `current`, БД —
 * для active_release_id. При падении между rename и транзакцией они расходятся; здесь
 * ссылка приводится к БД, а каталоги без строк релизов удаляются.
 *
 * На нескольких ВМ без общего SITES_DIR узел видит только свои каталоги. Поэтому сайты,
 * закреплённые за другим узлом, не «исправляются» и не удаляются: решение принимает узел,
 * которому принадлежат файлы.
 */

export type ReconcileResult = {
  staleBuilds: number;
  sitesChecked: number;
  currentRepaired: number;
  orphanDirectoriesRemoved: number;
  errors: number;
};

async function safely(action: () => Promise<void>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    console.warn("[hosting] reconcile step failed:", error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function removeDirectoryIfExists(dir: string) {
  const info = await lstat(dir).catch(() => null);
  if (info) await rm(dir, { recursive: true, force: true });
}

export async function reconcileHosting(): Promise<ReconcileResult> {
  const config = hostingConfig();
  if (!config.enabled) {
    return { staleBuilds: 0, sitesChecked: 0, currentRepaired: 0, orphanDirectoriesRemoved: 0, errors: 0 };
  }
  const result: ReconcileResult = { staleBuilds: 0, sitesChecked: 0, currentRepaired: 0, orphanDirectoriesRemoved: 0, errors: 0 };
  result.staleBuilds = await markStaleBuilds(Math.max(config.limits.maxReleaseSeconds * 2_000, 60_000)).catch(error => {
    result.errors++;
    console.warn("[hosting] markStaleBuilds failed:", error instanceof Error ? error.message : String(error));
    return 0;
  });
  // Незавершённые облачные развёртывания (creating/deleting старше 10 минут) доводит
  // уборка: при выключенном облаке шаг ничего не делает и в базу не ходит.
  result.errors += await reconcileCloudDeployments()
    .then(done => done.errors)
    .catch(error => {
      console.warn("[hosting] cloud deployments reconcile failed:", error instanceof Error ? error.message : String(error));
      return 1;
    });

  const sites = await listSites({ limit: 1_000 });
  const store = hostingReleaseStoreSafe();
  for (const site of sites) {
    // Файлы удалённого сайта остаются, если сервер упал между tombstone и очисткой.
    // Удаляем их только на узле, которому принадлежат; на общем SITES_DIR — на любом.
    if (site.status === "deleted") {
      // Бакет общий для обеих нод, поэтому его можно чистить с любой машины. Раньше выход
      // по `nodeId` оставлял объекты сайта навсегда, если нода-владелец была выключена:
      // локальные файлы принадлежат ей, а S3 — нет. Локальный каталог по-прежнему трогает
      // только владелец (или узел с общим SITES_DIR).
      const ownsLocalFiles = !site.nodeId || site.nodeId === config.nodeId || config.sharedStorage;
      await safely(async () => {
        if (!ownsLocalFiles) return;
        await removeCurrent(site.slug, config.sitesDir);
        await removeSiteDirectory(site.slug, config.sitesDir);
        result.orphanDirectoriesRemoved++;
      }).then(ok => { if (!ok) result.errors++; });
      await safely(async () => {
        if (store) await store.removeSite(site);
      }).then(ok => { if (!ok) result.errors++; });
      // Облачная функция удалённого сайта не должна остаться в Yandex: без этой
      // уборки квота функций исчерпывалась бы удалёнными сайтами.
      await safely(async () => {
        await removeSiteCloudFunction(site.id);
      }).then(ok => { if (!ok) result.errors++; });
      continue;
    }
    if (site.nodeId && site.nodeId !== config.nodeId && !config.sharedStorage) continue;
    result.sitesChecked++;
    await safely(async () => {
      await ensureSiteLayout(site.slug, config.sitesDir);
      const releases = await listReleases(site.id, 100);
      const releaseById = new Map(releases.map(release => [release.id, release]));
      const active = site.activeReleaseId;
      // Активный релиз читаем отдельно: он может быть старше окна истории в 100 строк
      // после отката, и тогда `releaseById` ошибочно снял бы работающий `current`.
      const activeRelease = active ? await getRelease(active) : null;
      const current = await readCurrentReleaseId(site.slug, config.sitesDir).catch(() => null);

      if (site.status === "live" && active) {
        if (!activeRelease || activeRelease.siteId !== site.id || activeRelease.status !== "ready") {
          // Строка активного релиза потеряна или больше не готова. Не оставляем Caddy
          // отдавать неизвестный/неудачный каталог: снимаем current до следующей публикации.
          if (await removeCurrent(site.slug, config.sitesDir)) result.currentRepaired++;
        } else {
          const dir = hostingReleaseDir(site.slug, active, config.sitesDir);
          const exists = await lstat(dir).catch(() => null);
          if (!exists?.isDirectory()) {
            // Горячий кэш потерян (диск, ручная очистка). Если релиз есть в бакете, он
            // возвращается без пересборки; иначе снимаем current, чтобы не отдавать 404
            // вместо сайта и не оставлять ссылку на несуществующий каталог.
            let restored = false;
            if (store && activeRelease.storageKey) {
              try {
                await store.restore({ site, release: activeRelease, dir });
                restored = true;
              } catch (error) {
                console.warn(
                  "[hosting] не удалось восстановить активный релиз " + active + ": " +
                    (error instanceof Error ? error.message : String(error)),
                );
              }
            }
            if (restored) {
              await switchCurrent(site.slug, active, config.sitesDir);
              result.currentRepaired++;
            } else if (await removeCurrent(site.slug, config.sitesDir)) {
              result.currentRepaired++;
            }
          } else if (current !== active) {
            await switchCurrent(site.slug, active, config.sitesDir);
            result.currentRepaired++;
          }
        }
      } else if (current) {
        await removeCurrent(site.slug, config.sitesDir);
        result.currentRepaired++;
      }

      // Оборванная публикация могла успеть загрузить архив до записи в БД. После
      // markStaleBuilds строка становится failed, и объект уже не нужен ни откату, ни
      // истории; ready/building не трогаем.
      if (store) {
        for (const release of releases) {
          if (release.status === "ready" || release.status === "building") continue;
          await store.remove({ site, release }).catch(error => {
            // Ошибка S3 раньше оставалась только в логе: health показывал «всё хорошо».
            result.errors++;
            console.warn(
              "[hosting] не удалось удалить объект релиза " + release.id + ": " +
                (error instanceof Error ? error.message : String(error)),
            );
          });
        }
      }

      // Каталог релиза без строки в БД — остаток упавшего rename/старой версии. Не трогаем
      // `building`: его может писать живой build-процесс на этом же узле.
      const building = new Set(releases.filter(release => release.status === "building").map(release => release.id));
      const localKeep = localReleaseIds(releases, active, config.limits.keepLocalReleases);
      // Локальный кэш можно чистить только у архивов S3: без storageKey это единственная
      // копия релиза. И только под site-lock, иначе откат мог бы активировать релиз между
      // проверкой active и удалением каталога.
      await withSiteLock(site.id, async () => {
        const fresh = await getSite(site.id);
        if (!fresh || fresh.activeReleaseId !== active) return;

        const releaseEntries = await readdir(hostingReleasesDir(site.slug, config.sitesDir), { withFileTypes: true }).catch(() => []);
        for (const entry of releaseEntries) {
          if (!entry.isDirectory() || building.has(entry.name)) continue;
          const release = releaseById.get(entry.name);
          // Активный и последние релизы локального кэша не трогаем. Релиз без архива в S3
          // тоже остаётся: иначе откат на него стал бы невозможен.
          if (release?.status === "ready" && (!store || !release.storageKey || localKeep.has(release.id))) continue;
          await removeDirectoryIfExists(path.join(hostingReleasesDir(site.slug, config.sitesDir), entry.name));
          result.orphanDirectoriesRemoved++;
        }

        const manifestEntries = await readdir(hostingManifestsDir(site.slug, config.sitesDir), { withFileTypes: true }).catch(() => []);
        for (const entry of manifestEntries) {
          const id = entry.name.replace(/\.json$/, "");
          if (!entry.isFile()) continue;
          const release = releaseById.get(id);
          if (release?.status === "ready" && (!store || !release.storageKey || localKeep.has(release.id))) continue;
          await rm(path.join(hostingManifestsDir(site.slug, config.sitesDir), entry.name), { force: true });
        }

        const tmpEntries = await readdir(hostingTmpDir(site.slug, config.sitesDir), { withFileTypes: true }).catch(() => []);
        for (const entry of tmpEntries) {
          if (!entry.isDirectory() || building.has(entry.name)) continue;
          await removeDirectoryIfExists(path.join(hostingTmpDir(site.slug, config.sitesDir), entry.name));
          result.orphanDirectoriesRemoved++;
        }
      });
      // Уборка шлейфа старых релизов: сверх двух последних строки истории, файлы и
      // объекты бакета удаляются и здесь, не дожидаясь следующей публикации.
      await pruneOldReleases(site, active, config.limits.keepReleases, config.sitesDir);
    }).then(ok => {
      if (!ok) result.errors++;
    });
  }
  recordReconcileResult(result);
  if (result.sitesChecked) {
    console.log(
      "[hosting] reconcile sites=" + result.sitesChecked +
        " staleBuilds=" + result.staleBuilds +
        " currentRepaired=" + result.currentRepaired +
        " orphans=" + result.orphanDirectoriesRemoved +
        " errors=" + result.errors,
    );
  }
  return result;
}

/** Очистка одного сайта используется при удалении проекта, когда БД уже помечена deleted. */
export async function reconcileSite(siteId: string): Promise<void> {
  const config = hostingConfig();
  const site = await getSite(siteId);
  if (!site) return;
  const ownsLocalFiles = !site.nodeId || site.nodeId === config.nodeId || config.sharedStorage;
  if (ownsLocalFiles) {
    await removeCurrent(site.slug, config.sitesDir).catch(() => undefined);
    await removeSiteDirectory(site.slug, config.sitesDir).catch(() => undefined);
  }
  // Удаляем префикс, а не только релизы из последних 100 строк: если строку релиза уже
  // потеряли, объект всё равно должен исчезнуть. Ошибку не глотаем — вызывающий логирует её,
  // а следующий reconcile повторит уборку.
  const store = hostingReleaseStoreSafe();
  if (store) await store.removeSite(site);
  await removeSiteCloudFunction(siteId).catch(error => {
    console.warn("[hosting] cloud function cleanup failed:", error instanceof Error ? error.message : String(error));
  });
}
