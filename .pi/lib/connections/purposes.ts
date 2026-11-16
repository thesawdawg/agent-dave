// What a model is for, and how that shows in its display name. pi sends a model's `id` to the API as written,
// so tags go in `name` only ("[agent·vision] qwen3-27b"); pi also matches `name` in --model patterns.

export type Purpose = "agent" | "chat" | "vision" | "reasoning" | "decision" | "decision-s1";

/** What is known about one model on a server. */
export interface Facts {
  id: string;
  /** Normalised capability words: tools, vision, thinking, completion, embedding, decision, classification. */
  caps: string[];
  contextWindow?: number;
  /** True or false once /v1/systemone was probed; undefined when it wasn't. */
  s1?: boolean;
  /** False when a chat probe failed; undefined when none ran. */
  chats?: boolean;
}

export interface Verdict {
  purposes: Purpose[];
  /** Why this model should not be in a chat model list at all (an embedding model). */
  drop?: string;
  /** Something to tell the user that doesn't change the list. */
  warn?: string;
}

const CLEF = /(^|[/:@_-])clef([-_:.@]|$)/i;
const OTHER_DECISION = /(^|[/:@_-])(jev|decision)([-_:.@\d]|$)/i;
const EMBEDDING = /(^|[/:@_-])embed(ding)?s?([-_:.@\d]|$)/i;

const ALIASES: Record<string, string> = {
  tool_use: "tools", tool_calling: "tools", function_calling: "tools", tools: "tools",
  image: "vision", images: "vision", vision: "vision",
  reasoning: "thinking", thinking: "thinking",
};

/** Capability words from whatever shape a server lists: an array, a {word: true} object, OpenRouter's fields, or Open WebUI's info.meta. */
export function capsOf(entry: unknown): string[] {
  const found = new Set<string>();
  const add = (word: unknown): void => { if (typeof word === "string" && word) found.add(ALIASES[word.toLowerCase()] ?? word.toLowerCase()); };
  const take = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (v === true) add(k);
  };
  const e = (entry ?? {}) as Record<string, unknown>;
  take(e.capabilities);
  take(((e.info as Record<string, unknown> | undefined)?.meta as Record<string, unknown> | undefined)?.capabilities);
  if (Array.isArray(e.supported_parameters) && e.supported_parameters.includes("tools")) found.add("tools");
  const modalities = (e.architecture as Record<string, unknown> | undefined)?.input_modalities;
  if (Array.isArray(modalities) && modalities.includes("image")) found.add("vision");
  return [...found];
}

/** The purposes of a model. A decision model is never also a chat model. */
export function classify(facts: Facts): Verdict {
  const caps = new Set(facts.caps);
  const decision = caps.has("decision") || caps.has("classification") || facts.s1 === true || CLEF.test(facts.id) || OTHER_DECISION.test(facts.id);
  if (decision) {
    const s1 = facts.s1 ?? (caps.has("decision") || CLEF.test(facts.id));
    return { purposes: [s1 ? "decision-s1" : "decision"] };
  }
  if (caps.has("embedding") || (caps.size === 0 && EMBEDDING.test(facts.id))) return { purposes: [], drop: "an embedding model can't chat" };
  const purposes: Purpose[] = [caps.has("tools") ? "agent" : "chat"];
  if (caps.has("vision")) purposes.push("vision");
  if (caps.has("thinking")) purposes.push("reasoning");
  return { purposes, ...(facts.chats === false ? { warn: "it didn't answer a chat request" } : {}) };
}

/** True for a model that can drive pi: not a decision model. */
export const canChat = (purposes: readonly Purpose[]): boolean => purposes.length > 0 && !purposes.some((p) => p.startsWith("decision"));

/** "[agent·vision]" for chat models, "[decision-s1]" for a decision model. */
export function tagFor(purposes: readonly Purpose[]): string {
  return `[${purposes.some((p) => p.startsWith("decision")) ? purposes.find((p) => p.startsWith("decision")) : purposes.join("·")}]`;
}

/** A tag DAVE wrote at the start of a name. */
const OUR_TAG = /^\[(?:decision-s1|decision|(?:agent|chat|vision|reasoning)(?:·(?:agent|chat|vision|reasoning))*)\]\s*/;

/**
 * The name a model should have. No name, or one DAVE tagged before, gets the current tag in front of the base name.
 * A name the user wrote is theirs and is kept.
 */
export function nameFor(current: string | undefined, id: string, purposes: readonly Purpose[]): string {
  if (current && !OUR_TAG.test(current)) return current;
  return `${tagFor(purposes)} ${(current ?? id).replace(OUR_TAG, "")}`;
}
