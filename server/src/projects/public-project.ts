import type { Project } from "../project-store.js";
import type { ProjectRole } from "../collaboration/access-core.js";

/**
 * Project fields the panel actually uses. Everything else stays on the server:
 * `userId`, `node`, `snapshotKey`/`snapshotAt`, workspace mode/epoch/size and
 * the repository ref are internal. `snapshotKey` is a direct path to the full
 * workspace backup in Object Storage, and the browser has no use for it.
 */
export type ProjectMembership = {
  accessRole: ProjectRole;
  shared: boolean;
  ownerId: string;
  ownerEmail: string | null;
  organizationId: string | null;
  organizationName: string | null;
};

export type PublicProject = {
  id: string;
  name: string;
  icon?: string;
  createdAt: string;
  updatedAt: string;
  accessRole: ProjectRole;
  shared: boolean;
  ownerId: string;
  ownerEmail: string | null;
  organizationId: string | null;
  organizationName: string | null;
  /** Whether the workspace has a backup snapshot; the key itself stays on the server. */
  hasSnapshot: boolean;
};

export function publicProject(project: Project, membership: ProjectMembership): PublicProject {
  return {
    id: project.id,
    name: project.name,
    ...(project.icon ? { icon: project.icon } : {}),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...membership,
    hasSnapshot: Boolean(project.snapshotKey),
  };
}
