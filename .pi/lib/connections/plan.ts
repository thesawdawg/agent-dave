import { canChat, classify, nameFor, type Facts, type Purpose } from "./purposes.ts";

export interface ModelEntry { id: string; name?: string; reasoning?: boolean; input?: string[]; contextWindow?: number; [key: string]: unknown }
export interface Provider { baseUrl?: string; apiKey?: string; api?: string; models?: ModelEntry[]; [key: string]: unknown }
export interface ModelsFile { providers: Record<string, Provider>; [key: string]: unknown }
export interface Settings { defaultProvider?: string; defaultModel?: string; [key: string]: unknown }

/** What a provider's server reported, or why nothing could be read. */
export interface ServerView { reachable: boolean; note?: string; facts: Facts[] }

export interface Change { provider: string; model?: string; text: string; /** False for notes about providers DAVE may not edit. */ applied: boolean }

export interface Plan {
  models: ModelsFile;
  settings: Settings;
  changes: Change[];
  modelsChanged: boolean;
  settingsChanged: boolean;
}

export interface PlanInput {
  models: ModelsFile;
  settings: Settings;
  servers: Record<string, ServerView>;
  /** Providers DAVE may edit. Every other provider is only reported on. */
  writable: ReadonlySet<string>;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Brings one editable provider in line with its server: drops models that are gone or can't chat, adds new ones, fixes capabilities, tags names. */
function syncProvider(id: string, provider: Provider, view: ServerView, changes: Change[], purposesOf: Map<string, Purpose[]>): void {
  const existing = new Map((provider.models ?? []).map((m) => [m.id, m]));
  const onServer = new Set(view.facts.map((f) => f.id));
  const kept = new Map<string, ModelEntry>();
  for (const entry of provider.models ?? []) {
    if (!onServer.has(entry.id)) changes.push({ provider: id, model: entry.id, text: "removed: no longer on the server", applied: true });
  }
  const added: ModelEntry[] = [];
  for (const facts of view.facts) {
    const verdict = classify(facts);
    purposesOf.set(`${id}/${facts.id}`, verdict.purposes);
    const old = existing.get(facts.id);
    if (verdict.drop) { if (old) changes.push({ provider: id, model: facts.id, text: `removed: ${verdict.drop}`, applied: true }); continue; }
    const entry: ModelEntry = old ? { ...old } : { id: facts.id };
    const did: string[] = [];
    if (verdict.purposes.includes("reasoning") && entry.reasoning !== true) { entry.reasoning = true; did.push("reasoning"); }
    if (verdict.purposes.includes("vision") && !entry.input?.includes("image")) { entry.input = ["text", "image"]; did.push("image input"); }
    if (facts.contextWindow && !entry.contextWindow) { entry.contextWindow = facts.contextWindow; did.push("context size"); }
    const name = nameFor(entry.name, facts.id, verdict.purposes);
    if (name !== entry.name) { entry.name = name; did.push("name"); }
    if (verdict.warn) changes.push({ provider: id, model: facts.id, text: `warning: ${verdict.warn}`, applied: false });
    if (!old) { added.push(entry); changes.push({ provider: id, model: facts.id, text: `added as ${name}`, applied: true }); }
    else { kept.set(entry.id, entry); if (did.length) changes.push({ provider: id, model: facts.id, text: `updated ${did.join(", ")}`, applied: true }); }
  }
  // Models already in the file keep their order; new ones follow, sorted.
  provider.models = [...(provider.models ?? []).flatMap((m) => (kept.has(m.id) ? [kept.get(m.id)!] : [])), ...added.sort((a, b) => a.id.localeCompare(b.id))];
}

/** The default model when the current one is missing, or is a decision model. Prefers the same provider, then agents, then chat models. */
function pickDefault(models: ModelsFile, settings: Settings, purposesOf: Map<string, Purpose[]>): { provider: string; id: string } | undefined {
  const rank = (p: Purpose[]): number => (p.includes("agent") ? 0 : 1);
  const all = Object.entries(models.providers).flatMap(([provider, p]) =>
    (p.models ?? []).map((m) => ({ provider, id: m.id, purposes: purposesOf.get(`${provider}/${m.id}`) ?? classify({ id: m.id, caps: [] }).purposes })));
  const usable = all.filter((m) => canChat(m.purposes));
  const sameProvider = usable.filter((m) => m.provider === settings.defaultProvider);
  const pool = sameProvider.length ? sameProvider : usable;
  return [...pool].sort((a, b) => rank(a.purposes) - rank(b.purposes))[0];
}

/**
 * Computes what to change, without touching anything. Providers outside `writable` are only reported on.
 * Fields DAVE didn't write (keys it doesn't know, a name you typed, a reasoning flag you set) are kept.
 */
export function planUpdate(input: PlanInput): Plan {
  const models = clone(input.models);
  const settings = clone(input.settings);
  const changes: Change[] = [];
  const purposesOf = new Map<string, Purpose[]>();

  for (const [id, provider] of Object.entries(models.providers)) {
    const view = input.servers[id];
    if (!view) continue;
    if (!view.reachable) { changes.push({ provider: id, text: `not checked: ${view.note ?? "the server didn't answer"}`, applied: false }); continue; }
    if (input.writable.has(id)) { syncProvider(id, provider, view, changes, purposesOf); continue; }
    // Read-only: say what an update would do, change nothing.
    const have = new Set((provider.models ?? []).map((m) => m.id));
    for (const f of view.facts) purposesOf.set(`${id}/${f.id}`, classify(f).purposes);
    const gone = [...have].filter((m) => !view.facts.some((f) => f.id === m));
    for (const m of gone) changes.push({ provider: id, model: m, text: "no longer on the server (not changed: DAVE may not edit this provider)", applied: false });
    const decision = view.facts.filter((f) => have.has(f.id) && !canChat(classify(f).purposes) && classify(f).purposes.length);
    for (const f of decision) changes.push({ provider: id, model: f.id, text: "is a decision model in a chat list (not changed: DAVE may not edit this provider)", applied: false });
  }

  const modelsChanged = JSON.stringify(models) !== JSON.stringify(input.models);
  const current = settings.defaultModel;
  const owner = models.providers[settings.defaultProvider ?? ""];
  // A default on a provider that models.json doesn't list (a built-in one) is not DAVE's to judge.
  const listed = !!owner && Array.isArray(owner.models) && owner.models.length > 0;
  const purposesFor = (pid: string, id: string): Purpose[] => purposesOf.get(`${pid}/${id}`) ?? classify({ id, caps: [] }).purposes;
  const missing = !!current && listed && !owner.models!.some((m) => m.id === current);
  const isDecision = !!current && !missing && listed && !canChat(purposesFor(settings.defaultProvider!, current));
  const hasDecision = Object.entries(models.providers).some(([pid, p]) => (p.models ?? []).some((m) => { const ps = purposesFor(pid, m.id); return ps.length > 0 && !canChat(ps); }));
  const bad = current ? missing || isDecision : hasDecision;
  if (bad) {
    const pick = pickDefault(models, settings, purposesOf);
    if (pick && (pick.id !== current || pick.provider !== settings.defaultProvider)) {
      changes.push({ provider: pick.provider, model: pick.id, text: `default model set (was ${current ? `${settings.defaultProvider}/${current}` : "unset"})`, applied: true });
      settings.defaultProvider = pick.provider;
      settings.defaultModel = pick.id;
    }
  }
  return { models, settings, changes, modelsChanged, settingsChanged: JSON.stringify(settings) !== JSON.stringify(input.settings) };
}

/**
 * Tags a freshly built model list from what the server said about each model (used by setup, where there is no old file to compare with).
 * Returns the models, with embedding models dropped, and the ids that can chat, in order: the only candidates for a default.
 */
export function tagModels(models: ModelEntry[], facts: Facts[]): { models: ModelEntry[]; chat: string[] } {
  const provider: Provider = { models };
  const purposesOf = new Map<string, Purpose[]>();
  syncProvider("setup", provider, { reachable: true, facts }, [], purposesOf);
  const tagged = provider.models ?? [];
  return { models: tagged, chat: tagged.filter((m) => canChat(purposesOf.get(`setup/${m.id}`) ?? [])).map((m) => m.id) };
}
