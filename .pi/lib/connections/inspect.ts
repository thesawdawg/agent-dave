import { capsOf, type Facts } from "./purposes.ts";
import type { Provider, ServerView } from "./plan.ts";

export interface InspectOptions {
  /** Also send each model a one-token chat request, and test decision models for /v1/systemone. */
  probe: boolean;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

const TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = 60_000;
const MAX_MODELS = 60;

/** The key to use, or why it can't be used. DAVE never runs a "!command" key: that is pi's job, not a check's. */
function resolveKey(apiKey: string | undefined, env: NodeJS.ProcessEnv): { key: string } | { problem: string } {
  if (!apiKey) return { key: "" };
  if (apiKey.startsWith("!")) return { problem: "its key comes from a command, which DAVE doesn't run" };
  if (apiKey.startsWith("$")) {
    const value = env[apiKey.slice(1)];
    return value ? { key: value } : { problem: `environment variable ${apiKey} is not set here` };
  }
  return { key: apiKey };
}

const headers = (key: string): Record<string, string> => ({ "content-type": "application/json", accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) });

/** The address roots a server's model list might live under, the way setup tries them. */
function roots(baseUrl: string): string[] {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return /\/(api|v1)$/.test(base) ? [base] : [base, `${base}/v1`, `${base}/api`];
}

/** Asks Ollama-style /api/show what a model can do. Servers without it just answer nothing. */
async function show(origin: string, id: string, key: string, f: typeof fetch): Promise<{ caps: string[]; contextWindow?: number }> {
  try {
    const res = await f(`${origin}/api/show`, { method: "POST", headers: headers(key), body: JSON.stringify({ model: id }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { caps: [] };
    const info = (await res.json()) as { capabilities?: unknown; parameters?: unknown };
    const ctx = Number(/^num_ctx\s+(\d+)/m.exec(String(info.parameters ?? ""))?.[1] ?? 0);
    return { caps: capsOf({ capabilities: info.capabilities }), ...(ctx > 0 ? { contextWindow: ctx } : {}) };
  } catch { return { caps: [] }; }
}

async function chats(root: string, id: string, key: string, f: typeof fetch): Promise<boolean> {
  try {
    const res = await f(`${root}/chat/completions`, { method: "POST", headers: headers(key), body: JSON.stringify({ model: id, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok;
  } catch { return false; }
}

async function systemOne(origin: string, id: string, key: string, f: typeof fetch): Promise<boolean> {
  try {
    const res = await f(`${origin}/v1/systemone`, { method: "POST", headers: headers(key), body: JSON.stringify({ model: id, state: { text: "ping" }, questions: { ok: { type: "choice", instructions: "Pick one.", criteria: { yes: "Always", no: "Never" } } } }), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok && !!((await res.json()) as { answers?: { ok?: { choice?: unknown } } })?.answers?.ok?.choice;
  } catch { return false; }
}

/** Runs `task` over `items`, `width` at a time, keeping the order of the results. */
async function pool<T, R>(items: T[], width: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await task(items[i]!); }
  }));
  return out;
}

/** Reads what a provider's server says it has. Never throws: a server that can't be read comes back as `reachable: false` with a reason. */
export async function inspectProvider(provider: Provider, options: InspectOptions): Promise<ServerView> {
  const f = options.fetchImpl ?? fetch;
  if (!provider.baseUrl || !/^https?:\/\//i.test(provider.baseUrl)) return { reachable: false, note: "it has no http(s) address to check", facts: [] };
  const resolved = resolveKey(provider.apiKey, options.env ?? process.env);
  if ("problem" in resolved) return { reachable: false, note: resolved.problem, facts: [] };
  const { key } = resolved;
  let listed: unknown[] | undefined;
  let root = "";
  let last = "no answer";
  for (const candidate of roots(provider.baseUrl)) {
    try {
      const res = await f(`${candidate}/models`, { headers: headers(key), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status === 401 || res.status === 403) return { reachable: false, note: "the server didn't accept the saved key", facts: [] };
      if (!res.ok) { last = `${candidate}/models answered ${res.status}`; continue; }
      const body = (await res.json()) as unknown;
      const list = Array.isArray(body) ? body : (body as { data?: unknown })?.data;
      if (Array.isArray(list)) { listed = list; root = candidate; break; }
      last = `${candidate}/models didn't return a model list`;
    } catch (error) { last = `couldn't reach ${candidate} (${(error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name})`; }
  }
  if (!listed) return { reachable: false, note: last, facts: [] };

  const origin = root.replace(/\/(api|v1)$/, "");
  const entries = listed.filter((m): m is Record<string, unknown> => !!m && typeof (m as { id?: unknown }).id === "string" && !(m as { arena?: unknown }).arena).slice(0, MAX_MODELS);
  const facts = await pool(entries, 4, async (entry): Promise<Facts> => {
    const id = entry.id as string;
    const caps = new Set(capsOf(entry));
    const extra = await show(origin, id, key, f);
    extra.caps.forEach((c) => caps.add(c));
    const ctx = Number((entry.info as { params?: { num_ctx?: unknown } } | undefined)?.params?.num_ctx);
    const fact: Facts = { id, caps: [...caps], ...(extra.contextWindow ? { contextWindow: extra.contextWindow } : Number.isFinite(ctx) && ctx > 0 ? { contextWindow: ctx } : {}) };
    if (options.probe) {
      const decisionLike = caps.has("decision") || caps.has("classification") || /clef|jev|decision/i.test(id);
      if (decisionLike) fact.s1 = await systemOne(origin, id, key, f);
      else fact.chats = await chats(root, id, key, f);
    }
    return fact;
  });
  return { reachable: true, facts };
}
