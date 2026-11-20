// The inventory contract shared by the CVE tracker and the inventory skill (skill 2): one file per
// account, `<agentDir>/cve/<account>/inventory.json`. Skill 2 fills `components` and `images`; until it
// exists, `/dave cve app` writes records with only exposure and environment. See docs/cve-review/spec.md.
import type { Environment, Exposure } from "./cve-model.ts";

export interface DeployProfile {
  method: string;
  testPaths: ("local" | "staging" | "ci")[];
  prodTargets: string[];
  stagingTargets: string[];
}

export interface Component {
  ecosystem: string; name: string; version: string;
  dependency: "direct" | "transitive"; manifest: string;
}

export interface AppRecord {
  appId: string;
  repo: string;
  /** Folder inside the repo for a monorepo app; absent = the whole repo. */
  path?: string;
  exposure: Exposure;
  environment: Environment;
  deploy?: DeployProfile;
  components: Component[];
  images: { ref: string; digest?: string; source: string }[];
}

export interface Inventory { version: 1; apps: AppRecord[] }

export const emptyInventory = (): Inventory => ({ version: 1, apps: [] });

const str = (v: unknown): v is string => typeof v === "string";
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const EXPOSURE = ["public", "internal", "unknown"];
const ENVIRONMENT = ["prod", "staging", "dev", "unknown"];

function isDeploy(v: unknown): v is DeployProfile {
  return obj(v) && str(v.method) && strs(v.prodTargets) && strs(v.stagingTargets)
    && Array.isArray(v.testPaths) && v.testPaths.every(t => t === "local" || t === "staging" || t === "ci");
}

function isApp(v: unknown): v is AppRecord {
  return obj(v) && str(v.appId) && str(v.repo) && (v.path === undefined || str(v.path))
    && EXPOSURE.includes(v.exposure as string) && ENVIRONMENT.includes(v.environment as string)
    && (v.deploy === undefined || isDeploy(v.deploy))
    && Array.isArray(v.components) && v.components.every(c => obj(c) && str(c.ecosystem) && str(c.name) && str(c.version) && str(c.manifest) && (c.dependency === "direct" || c.dependency === "transitive"))
    && Array.isArray(v.images) && v.images.every(i => obj(i) && str(i.ref) && str(i.source) && (i.digest === undefined || str(i.digest)));
}

/** Validate parsed JSON as an inventory; throws on anything else so a bad file is never half-used. */
export function parseInventory(data: unknown): Inventory {
  if (!obj(data) || data.version !== 1 || !Array.isArray(data.apps) || !data.apps.every(isApp))
    throw new Error("inventory.json is not a valid inventory");
  return data as unknown as Inventory;
}

/**
 * The app a manifest belongs to: the record for that repo whose `path` is the longest prefix of the
 * manifest path, else the whole-repo record, else a placeholder with unknown exposure.
 */
export function appFor(inventory: Inventory, repo: string, manifest: string): Pick<AppRecord, "appId" | "path" | "exposure" | "environment"> {
  const lower = repo.toLowerCase();
  const matches = inventory.apps
    .filter(a => a.repo.toLowerCase() === lower && (!a.path || manifest === a.path || manifest.startsWith(`${a.path.replace(/\/$/, "")}/`)))
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0));
  const app = matches[0];
  return app ? { appId: app.appId, path: app.path, exposure: app.exposure, environment: app.environment }
    : { appId: repo, exposure: "unknown", environment: "unknown" };
}

/** Set exposure/environment for a repo (or one of its folders), creating a minimal record if needed. */
export function tagApp(inventory: Inventory, repo: string, tags: { exposure?: Exposure; environment?: Environment; path?: string }): Inventory {
  const appId = tags.path ? `${repo}/${tags.path}` : repo;
  const existing = inventory.apps.find(a => a.appId === appId);
  const updated: AppRecord = existing
    ? { ...existing, ...(tags.exposure ? { exposure: tags.exposure } : {}), ...(tags.environment ? { environment: tags.environment } : {}) }
    : { appId, repo, ...(tags.path ? { path: tags.path } : {}), exposure: tags.exposure ?? "unknown", environment: tags.environment ?? "unknown", components: [], images: [] };
  return { ...inventory, apps: [...inventory.apps.filter(a => a.appId !== appId), updated] };
}
