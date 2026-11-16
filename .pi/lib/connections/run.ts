import { inspectProvider, type InspectOptions } from "./inspect.ts";
import { loadModels, loadSettings, readConsent, type Consent } from "./files.ts";
import type { ModelsFile, Plan, ServerView, Settings } from "./plan.ts";
import { canChat, classify, tagFor } from "./purposes.ts";

export interface Gathered { models: ModelsFile; settings: Settings; consent: Consent; servers: Record<string, ServerView> }

/** Reads the config files and asks every provider's server what it has. Nothing is written. */
export async function gather(dir: string, options: InspectOptions): Promise<Gathered> {
  const models = loadModels(dir);
  const entries = await Promise.all(Object.entries(models.providers).map(async ([id, p]) => [id, await inspectProvider(p, options)] as const));
  return { models, settings: loadSettings(dir), consent: readConsent(dir), servers: Object.fromEntries(entries) };
}

/** The providers an update may edit: the managed ones that exist, plus any the user approved just now. Empty without consent. */
export function writableProviders(consent: Consent, models: ModelsFile, approvedNow: readonly string[] = []): Set<string> {
  if (!consent.mayModify) return new Set();
  return new Set([...consent.managed, ...approvedNow].filter((id) => id in models.providers));
}

/** A readable report of every provider and model, for `check`. */
export function renderCheck(g: Gathered): string[] {
  const lines: string[] = [];
  for (const [id, view] of Object.entries(g.servers)) {
    const listed = new Set((g.models.providers[id]?.models ?? []).map((m) => m.id));
    if (!view.reachable) { lines.push(`${id}: not checked (${view.note ?? "no answer"})`); continue; }
    lines.push(`${id}: ${view.facts.length} model(s) on the server, ${listed.size} in models.json`);
    for (const f of view.facts) {
      const v = classify(f);
      const tag = v.drop ? `[dropped: ${v.drop}]` : tagFor(v.purposes);
      lines.push(`  ${tag.padEnd(26)} ${f.id}${listed.has(f.id) ? "" : "  (not in models.json)"}${v.warn ? `  ! ${v.warn}` : ""}`);
    }
    for (const m of listed) if (!view.facts.some((f) => f.id === m)) lines.push(`  ${"[missing]".padEnd(26)} ${m}  (in models.json, not on the server)`);
  }
  const current = g.settings.defaultModel;
  lines.push(current ? `default model: ${g.settings.defaultProvider}/${current}` : "default model: not set");
  if (current && g.settings.defaultProvider) {
    const owner = g.models.providers[g.settings.defaultProvider];
    if (owner?.models?.length && !owner.models.some((m) => m.id === current)) lines.push("  ! that default is not in models.json");
    else if (owner?.models?.some((m) => m.id === current) && !canChat(classify({ id: current, caps: [] }).purposes)) lines.push("  ! that default is a decision model");
  }
  return lines;
}

/** The changes of a plan, one per line; notes about providers DAVE may not edit start with "·". */
export function renderPlan(plan: Plan): string[] {
  return plan.changes.map((c) => `${c.applied ? " " : "·"} ${c.provider}${c.model ? `/${c.model}` : ""}: ${c.text}`);
}
