/** Per-user read grants. They never select, start or contact a model. */
import type { ModelRef } from "./guard-models.ts";
import { hostScope, type HostScope } from "./net-scope.ts";

export interface ReadGrant {
  provider: string;
  modelId: string;
  baseUrl: string;
  trustedModel: boolean;
  /** Set only by a second typed confirmation at grant time: the endpoint is a public address. */
  allowPublic?: boolean;
}

const validName = (s: unknown): s is string => typeof s === "string" && !!s && !/[\s\p{Cc}\p{Cf}]/u.test(s);

/** Keep distinct loopback hosts distinct. Reject credentials and query strings rather than displaying or saving them. */
function identity(model?: ModelRef): ReadGrant | undefined {
  if (!model || !validName(model.provider) || !validName(model.id) || !validName(model.baseUrl)) return;
  try {
    const url = new URL(model.baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || /[?#]/.test(model.baseUrl)) return;
    return { provider: model.provider, modelId: model.id, baseUrl: url.href, trustedModel: false };
  } catch { return; }
}

const key = (grant: ReadGrant) => JSON.stringify([grant.provider, grant.modelId, grant.baseUrl]);

/** Which network the endpoint's host is on; anything unparseable counts as public. */
const scopeOf = (baseUrl: string): HostScope => { try { return hostScope(new URL(baseUrl).hostname); } catch { return "public"; } };

/**
 * Reject the whole grant list on invalid or duplicate identities — and on a trusted grant to a
 * public endpoint without "allowPublic": true (only a typed TRUST at grant time sets that).
 * Returns either the grants or a problem saying why the list was rejected; it fails closed.
 */
export function parseGrants(raw: unknown): ReadGrant[] | { problem: string } {
  const bad = { problem: "Invalid or duplicate modelTrust entries. All trusted reads are disabled." };
  if (!Array.isArray(raw)) return bad;
  const seen = new Set<string>();
  const grants: ReadGrant[] = [];
  for (const row of raw as unknown[]) {
    if (!row || typeof row !== "object") return bad;
    const { provider, modelId, baseUrl, trustedModel, allowPublic } = row as Record<string, unknown>;
    if (!validName(provider) || !validName(modelId) || !validName(baseUrl) || typeof trustedModel !== "boolean" || (allowPublic !== undefined && allowPublic !== true)) return bad;
    const grant = identity({ provider, id: modelId, baseUrl });
    if (!grant || seen.has(key(grant))) return bad;
    if (trustedModel && allowPublic !== true && scopeOf(grant.baseUrl) === "public")
      return { problem: `${provider}/${modelId} @ ${baseUrl} is a public address: a trusted read grant to one needs "allowPublic": true, set by typing TRUST at grant time. All trusted reads are disabled.` };
    seen.add(key(grant));
    grants.push({ ...grant, trustedModel, ...(allowPublic === true ? { allowPublic: true } : {}) });
  }
  return grants;
}

export function trustsReads(grants: readonly ReadGrant[] | undefined, model?: ModelRef): boolean {
  const current = identity(model);
  return !!current && !!grants?.some(g => g.trustedModel && key(g) === key(current));
}

interface TrustUI {
  select(title: string, options: string[]): Promise<string | undefined>;
  confirm(title: string, message: string): Promise<boolean>;
  input(title: string, placeholder: string): Promise<string | undefined>;
}

/** What the scope of an endpoint's address is called in the select list. */
const SCOPE_LABEL: Record<HostScope, string> = { loopback: "this machine", private: "private network", public: "public" };

export async function editTrust(ui: TrustUI, models: readonly ModelRef[], saved: readonly ReadGrant[]): Promise<ReadGrant | undefined> {
  const choices = new Map<string, ReadGrant>();
  for (const model of models) {
    const grant = identity(model);
    if (grant) choices.set(key(grant), grant);
  }
  // Keep unavailable grants revocable without loading the model.
  for (const grant of saved) if (grant.trustedModel) choices.set(key(grant), grant);
  const rows = [...choices.values()];
  if (!rows.length) throw new Error("No models with an eligible HTTP(S) endpoint. Credentials, query strings and fragments are unsupported.");
  const labels = rows.map((g, i) => `${i + 1}. [${g.trustedModel ? "trusted" : "off"}] ${g.provider} / ${g.modelId} @ ${g.baseUrl} (${SCOPE_LABEL[scopeOf(g.baseUrl)]})`);
  const selected = await ui.select("Model read trust · select to change · Esc cancels", labels);
  if (!selected) return;
  const g = rows[labels.indexOf(selected)];
  if (!g) return;
  const ok = await ui.confirm(g.trustedModel ? "Revoke trusted reads?" : "Trust for reads across projects?",
    `${g.provider} / ${g.modelId}\n${g.baseUrl}\n\n` + (g.trustedModel
      ? "Restore normal read policy on the next call. Previously shared context stays in the session."
      : "This model may receive files outside the project without asking, in every project. Protected secrets and explicit rules still apply. Writes keep their normal policy. Only trust a server you control. Use a new session before switching providers."));
  if (!ok) return;
  // A public endpoint gets a second, typed confirmation: reads then go to whoever runs that server.
  if (!g.trustedModel && scopeOf(g.baseUrl) === "public") {
    const typed = await ui.input(`${new URL(g.baseUrl).hostname} is a public address: everything DAVE reads is sent to whoever runs that server. Type TRUST to grant anyway.`, "");
    if ((typed ?? "").trim() !== "TRUST") return;
    return { ...g, trustedModel: true, allowPublic: true };
  }
  return { ...g, trustedModel: !g.trustedModel };
}

export function updateGrants(saved: readonly ReadGrant[], change: ReadGrant): ReadGrant[] {
  const rest = saved.filter(g => key(g) !== key(change));
  return change.trustedModel ? [...rest, change] : rest;
}
