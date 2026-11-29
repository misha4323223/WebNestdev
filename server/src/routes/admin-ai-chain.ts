import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "./admin.js";
import { applyNoStoreToReply } from "./cache-headers.js";
import { recordAudit } from "../security/audit-journal.js";
import { savePlatformEnv } from "../platform/platform-env.js";
import {
  MODEL_CHAIN_ENV,
  MODEL_CHAIN_MAX,
  listModelChainCandidates,
  readModelChain,
  type ModelChainEntry,
} from "../provider/model-chain.js";

/**
 * Резервная цепочка моделей платформы для внешней админки.
 *
 * `GET` отдаёт действующий порядок и список моделей, из которых можно выбирать; `POST` заменяет
 * порядок целиком. Пустой массив выключает обход — это не «удалить настройку», а явное «резерва
 * нет», поэтому в хранилище пишется `[]`, а не пустая строка (иначе вернулось бы значение из
 * окружения, и выключить цепочку из админки было бы нельзя).
 */
const chainSchema = z.object({
  ids: z.array(z.string().trim().min(1, "id модели не может быть пустым").max(64))
    .max(MODEL_CHAIN_MAX, "В цепочке не больше " + MODEL_CHAIN_MAX + " моделей"),
});

export type AdminAiChainRouteDeps = {
  /** В тестах подменяется готовым списком, чтобы не читать каталог с диска. */
  candidates: () => Promise<ModelChainEntry[]>;
  read: typeof readModelChain;
  save: typeof savePlatformEnv;
};

function chainView(ids: string[], candidates: ModelChainEntry[]) {
  const known = new Map(candidates.map(entry => [entry.id, entry]));
  return {
    ids,
    max: MODEL_CHAIN_MAX,
    /** id в цепочке, которых нет в каталоге или которые выключены: их работа не ждёт. */
    missing: ids.filter(id => !known.get(id)?.enabled),
    available: candidates.map(entry => ({
      id: entry.id,
      name: entry.name,
      builtin: entry.builtin,
      enabled: entry.enabled,
    })),
  };
}

export async function registerAdminAiChainRoutes(
  app: FastifyInstance,
  overrides: Partial<AdminAiChainRouteDeps> = {},
) {
  const deps: AdminAiChainRouteDeps = {
    candidates: listModelChainCandidates,
    read: readModelChain,
    save: savePlatformEnv,
    ...overrides,
  };

  app.get("/api/admin/ai/chain", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const stored = deps.read();
    const candidates = await deps.candidates();
    return { chain: { ...chainView(stored.ids, candidates), problem: stored.problem } };
  });

  app.post("/api/admin/ai/chain", async (request, reply) => {
    const auth = await requireAdmin(request, reply);
    if (!auth) return;
    applyNoStoreToReply(reply);
    const parsed = chainSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте список моделей" });
    }

    const ids: string[] = [];
    for (const id of parsed.data.ids) {
      if (ids.includes(id)) {
        return reply.code(400).send({ error: "Модель «" + id + "» указана в цепочке дважды" });
      }
      ids.push(id);
    }

    const candidates = await deps.candidates();
    const known = new Map(candidates.map(entry => [entry.id, entry]));
    for (const id of ids) {
      const entry = known.get(id);
      if (!entry) {
        return reply.code(400).send({ error: "Модель «" + id + "» не найдена в каталоге платформы" });
      }
      if (!entry.enabled) {
        return reply.code(400).send({ error: "Модель «" + id + "» выключена: включите её или уберите из цепочки" });
      }
    }

    const result = await deps.save({ [MODEL_CHAIN_ENV]: JSON.stringify(ids) });
    const skipped = result.skipped.find(item => item.name === MODEL_CHAIN_ENV);
    if (skipped) return reply.code(400).send({ error: MODEL_CHAIN_ENV + " — " + skipped.message });

    await recordAudit({
      action: "platform.keys.updated",
      actorType: "admin",
      actorId: auth.admin.id,
      actorLabel: auth.admin.email,
      ip: request.ip,
      details: { chain: ids.join(",") || "(выключена)" },
    });

    return { chain: chainView(ids, candidates) };
  });
}
