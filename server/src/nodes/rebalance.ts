import { stat } from "node:fs/promises";
import { countProjectsByNode, listNodes, listProjectsOnNode, type ProjectOnNode, type SandboxNode } from "./node-store.js";
import { isNodeFresh, nodeStaleMs } from "./placement.js";
import { nodeId } from "./identity.js";
import { sandboxMemoryMb, sandboxRootPath, workspaceDiskMb } from "../sandbox/config.js";
import { isLocalWorkspace, workspaceMode, type WorkspaceMode } from "../sandbox/workspace-mode.js";
import { hydratePreview } from "../preview/preview-store.js";
import { listSandboxJobs } from "../sandbox/jobs.js";
import { getProject, reassignProjectNode } from "../project-store.js";
import { isRunActiveAnywhere } from "../agent/run-activity.js";
import { migrateProjectWorkspace, type MigrationResult } from "../storage/workspace-migration.js";

/**
 * Rebalancing moves a project from a crowded node to a freer one. It is deliberately narrow,
 * because a wrong move costs a user their running preview:
 *
 * - the target must have room for the project *plus a margin*, and must beat the crowded node by
 *   at least that margin — without hysteresis, two equal nodes would trade projects forever;
 * - only projects without a live preview and without a running job move, since those own
 *   containers on the old node;
 * - one project per tick;
 * - in the shared mode the workspace is one directory for every node, so changing the pin is
 *   the whole move; `WEBNESTDEV_SHARED_SANDBOX=1` is mandatory there;
 * - in the local mode the files live on the owner's disk only, so the project is moved through
 *   `migrateProjectWorkspace` (snapshot → restore on the target → pin). The migration must run
 *   on the owner, so each node drains only its own projects;
 * - off by default (`WEBNESTDEV_REBALANCE_PROJECTS=1` enables it). Placement already sends new
 *   projects to the roomiest node; this only drains projects that landed on a node before it got
 *   busy, or returns them after a bigger machine comes back.
 */
export type RebalancePlan = {
  from: string;
  to: string;
  fromFreeMb: number;
  toFreeMb: number;
};

export type RebalanceDeps = {
  migrateProject?: (projectId: string, userId: string, targetNode: string) => Promise<MigrationResult>;
  reassignProject?: (projectId: string, userId: string, node: string) => Promise<unknown>;
  listProjects?: (node: string, limit?: number) => Promise<ProjectOnNode[]>;
};

export function rebalanceEnabled(): boolean {
  return (process.env.WEBNESTDEV_REBALANCE_PROJECTS ?? "").trim() === "1";
}

export function rebalanceMarginMb(): number {
  const raw = Number(process.env.WEBNESTDEV_REBALANCE_MARGIN_MB);
  return Number.isFinite(raw) && raw >= 128 ? Math.round(raw) : 512;
}

const DEFAULT_INTERVAL_MS = 10 * 60_000;
const MIN_INTERVAL_MS = 60_000;

export function rebalanceIntervalMs(): number {
  const raw = Number(process.env.WEBNESTDEV_REBALANCE_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= MIN_INTERVAL_MS ? raw : DEFAULT_INTERVAL_MS;
}

/**
 * Pure decision: which node should give a project away, and to whom. Free memory is measured
 * after the project's own requirement, because that is what placement uses; `fromFreeMb` may be
 * negative, which is exactly the "this node has no room" case worth draining. When
 * `workspaceMode` is given, only nodes in that storage mode take part: a local project can only
 * move to another local node, because its files must be restored there.
 */
export function planRebalance(
  nodes: SandboxNode[],
  projectsByNode: Map<string, number>,
  options: { requiredMemoryMb: number; marginMb?: number; now?: number; staleMs?: number; workspaceMode?: WorkspaceMode },
): RebalancePlan | null {
  const now = options.now ?? Date.now();
  const staleMs = options.staleMs ?? nodeStaleMs();
  const required = Math.max(0, Math.round(options.requiredMemoryMb));
  const margin = Math.max(0, Math.round(options.marginMb ?? rebalanceMarginMb()));
  const healthy = nodes
    .filter(node => node.status === "online" && node.memoryTotalMb > 0 && isNodeFresh(node, now, staleMs))
    .filter(node => !options.workspaceMode || node.workspaceMode === options.workspaceMode)
    .map(node => ({
      id: node.id,
      freeAfterProjectMb: Math.max(0, node.memoryTotalMb - node.memoryUsedMb) - required,
      projects: projectsByNode.get(node.id) ?? 0,
    }))
    .sort((left, right) => right.freeAfterProjectMb - left.freeAfterProjectMb || left.id.localeCompare(right.id));
  const target = healthy[0];
  if (!target || target.freeAfterProjectMb < margin) return null;
  const source = healthy
    .filter(item => item.id !== target.id && item.projects > 0)
    .sort((left, right) => left.freeAfterProjectMb - right.freeAfterProjectMb || left.id.localeCompare(right.id))[0];
  if (!source) return null;
  if (target.freeAfterProjectMb - source.freeAfterProjectMb < margin) return null;
  return { from: source.id, to: target.id, fromFreeMb: source.freeAfterProjectMb, toFreeMb: target.freeAfterProjectMb };
}

export type RebalanceResult = RebalancePlan & { projectId: string };

/** One tick. Exported for tests and for an operator who wants a single conservative pass. */
export async function rebalanceOnce(
  log: (message: string) => void = message => console.log("[rebalance] " + message),
  deps: RebalanceDeps = {},
): Promise<RebalanceResult | null> {
  if (!rebalanceEnabled()) return null;
  const local = workspaceMode() === "local";
  if (!local && (process.env.WEBNESTDEV_SHARED_SANDBOX ?? "").trim() !== "1") return null;
  const [nodes, counts] = await Promise.all([listNodes(), countProjectsByNode()]);
  const plan = planRebalance(nodes, counts, {
    requiredMemoryMb: sandboxMemoryMb(),
    marginMb: rebalanceMarginMb(),
    ...(local ? { workspaceMode: "local" as const } : {}),
  });
  if (!plan) return null;
  const target = nodes.find(node => node.id === plan.to);
  if (local) {
    // Миграция выполняется только на ноде-владельце: каждая нода вывозит свои проекты сама.
    if (plan.from !== nodeId()) return null;
    if (!target || target.workspaceMode !== "local" || target.status !== "online" || !isNodeFresh(target)) return null;
  }
  // Берём весь список узла (до 200), а не первые 10: старые холодные проекты без папки
  // иначе навсегда заслоняли бы активные и ребалансировка молча ничего бы не делала.
  for (const project of await (deps.listProjects ?? listProjectsOnNode)(plan.from, 200)) {
    // A live preview or job owns a container on the old node; changing the pin would orphan it.
    if (await hydratePreview(project.id) || listSandboxJobs(project.id).length) continue;
    // A run on another replica is writing files right now; moving the pin would split it.
    if (await isRunActiveAnywhere(project.id)) continue;
    const full = await getProject(project.id);
    if (!full || full.userId !== project.userId) continue;
    const projectLocal = full.workspaceMode === "local" || isLocalWorkspace(project.id);
    if (projectLocal !== local) continue;
    if (local) {
      if ((full.node?.trim() || nodeId()) !== nodeId()) continue;
      // Цель должна вместить снимок целиком сверх обычного резерва под workspace.
      const workspaceBytesMb = Math.max(0, Math.ceil((full.workspaceBytes ?? 0) / (1024 * 1024)));
      const neededMb = workspaceDiskMb() + workspaceBytesMb;
      if (target && target.diskTotalMb > 0 && target.diskFreeMb < neededMb) {
        log(
          "проект " + project.id + " не перенесён: на " + plan.to + " свободно " + target.diskFreeMb +
            " МБ, нужно " + neededMb + " МБ",
        );
        return null;
      }
      // Холодный проект лежит только в архиве: снимать snapshot не с чего.
      if (!(await stat(sandboxRootPath(project.id)).catch(() => null))?.isDirectory()) continue;
      try {
        await (deps.migrateProject ?? migrateProjectWorkspace)(project.id, project.userId, plan.to);
      } catch (error) {
        log("проект " + project.id + " не перенесён: " + (error instanceof Error ? error.message : String(error)));
        continue;
      }
    } else {
      const moved = await (deps.reassignProject ?? reassignProjectNode)(project.id, project.userId, plan.to);
      if (!moved) continue;
    }
    log(
      "проект " + project.id + " перенесён с " + plan.from + " на " + plan.to +
        " (свободно после проекта: " + plan.fromFreeMb + " → " + plan.toFreeMb + " МБ)",
    );
    return { ...plan, projectId: project.id };
  }
  return null;
}

let timer: NodeJS.Timeout | null = null;

export function startProjectRebalance() {
  if (!rebalanceEnabled() || timer) return;
  timer = setInterval(() => {
    void rebalanceOnce().catch(error => {
      console.warn("[rebalance] проход не удался: " + (error instanceof Error ? error.message : String(error)));
    });
  }, rebalanceIntervalMs());
  timer.unref?.();
}

export function stopProjectRebalance() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Boot log line: operators must see whether projects can move between machines. */
export function describeProjectRebalance(): string {
  if (!rebalanceEnabled()) return "ребалансировка выключена (WEBNESTDEV_REBALANCE_PROJECTS=1 включает)";
  return (
    "ребалансировка каждые " + Math.round(rebalanceIntervalMs() / 1000) + " с, порог " +
    rebalanceMarginMb() + " МБ; проекты с живым preview/job не переносятся"
  );
}
