// Одноразовая миграция: дописывает sslmode в уже выданные строки клиентской базы.
// Пароль не меняется, поэтому подключения не рвутся: проект получит новую строку при
// следующем старте. Значения не печатаются — только идентификаторы проекта и результат.
const CA = "/workspace/.webnestdev-db-ca.crt";

async function main() {
  const fs = await import("node:fs/promises");
  const { createRequire } = await import("node:module");
  const { loadProjectSecretFiles, saveProjectSecrets } = await import(
    "/app/server/dist/secrets/project-secrets.js"
  );
  const { sandboxRootPath } = await import("/app/server/dist/sandbox/config.js");
  const storage = await import("/app/server/dist/storage/pg.js");
  const pg = createRequire("/app/server/package.json")("pg");
  // Хранилище секретов читает тот же пул, что и API: без инициализации он не создан.
  await storage.initializeStorage();

  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  const prefix = (process.env.PG_TABLE_PREFIX ?? "webnestdev").replace(/[^A-Za-z0-9_]/g, "_");
  const rows = (await admin.query("SELECT id FROM " + prefix + "_projects")).rows;
  await admin.end();

  let checked = 0;
  let changed = 0;
  let already = 0;
  const pending = [];
  for (const row of rows) {
    const projectId = String(row.id);
    const root = sandboxRootPath(projectId);
    const files = await loadProjectSecretFiles(projectId, root);
    for (const [file, vars] of Object.entries(files)) {
      const url = vars.DATABASE_URL;
      if (!url) continue;
      checked += 1;
      if (/[?&]sslmode=/.test(url)) {
        already += 1;
        pending.push({ projectId, url });
        continue;
      }
      const next = url + (url.includes("?") ? "&" : "?") + "sslmode=verify-full&sslrootcert=" + CA;
      await saveProjectSecrets(projectId, root, { DATABASE_URL: next }, file);
      changed += 1;
      pending.push({ projectId, url: next });
      console.log("migrated", projectId, file);
    }
  }
  console.log(JSON.stringify({ projects: rows.length, checked, changed, already }));

  const created = await fs.readFile("/var/lib/webnestdev/secrets/pg-ca.crt");
  console.log("ca_bytes=" + created.length);
  for (const item of pending) {
    const client = new pg.Client({ connectionString: item.url });
    try {
      await client.connect();
      const result = await client.query(
        "select (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as tls",
      );
      console.log("verified", item.projectId, "tls=" + result.rows[0].tls);
    } catch (error) {
      console.log("verify_failed", item.projectId, String(error.message).slice(0, 120));
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}

main().catch(error => {
  console.error("FAIL", error.message);
  process.exit(1);
});
