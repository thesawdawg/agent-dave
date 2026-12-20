// Trusted reads belong to the model they were granted to: a result read under a grant for model A
// is withheld from every other model's context until the person shares it. guard.ts logs each
// trusted read's toolCallId under the granting model's identity key; the "context" hook calls
// withhold() before every LLM call so a resumed session or a model switch stays isolated.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ModelRef } from "./guard-models.ts";
import { identity, key } from "./guard-model-trust.ts";

/** toolCallId → identity key of the model the read was trusted to. */
export type TrustedReadLog = ReadonlyMap<string, string>;
/** "<toolCallId> <identityKey>" — pairs the person approved sharing. */
export type SharedWith = ReadonlySet<string>;

/** The identity key for the current model, or "" when there is none or it has no usable endpoint. */
export function currentKey(model: ModelRef | undefined): string {
  const grant = identity(model);
  return grant ? key(grant) : "";
}

/** "provider/modelId" for the card text, decoded from a stored identity key. */
export function keyLabel(identityKey: string): string {
  try { const [provider, modelId] = JSON.parse(identityKey) as [string, string, string]; return `${provider}/${modelId}`; } catch { return identityKey || "an unknown model"; }
}

const note = (granted: string, current: string) =>
  `[guard: this result was read under trusted reads for ${granted} and is withheld from ${current}. Ask the user to share it (/guard share) or re-read it.]`;

/**
 * The messages for the next LLM call: every tool result logged under another model's key is replaced
 * by a note, unless that pair was shared. Messages that need no change keep their object identity.
 */
export function withhold(messages: AgentMessage[], log: TrustedReadLog, current: string, shared: SharedWith): { messages: AgentMessage[]; withheld: number } {
  let withheld = 0;
  const out = messages.map((m) => {
    if (m?.role !== "toolResult") return m;
    const grantKey = log.get(m.toolCallId);
    if (!grantKey || grantKey === current || shared.has(`${m.toolCallId} ${current}`)) return m;
    withheld++;
    return { ...m, content: [{ type: "text" as const, text: note(keyLabel(grantKey), keyLabel(current)) }] };
  });
  return { messages: withheld ? out : messages, withheld };
}
