/**
 * Adds a named block to pi's system prompt from a before_agent_start handler. Pi 1.5.2 hands handlers a `sections` map to
 * edit in place; that keeps pi's own structured prompt (so later edits to the skills list still apply). Other versions may
 * not have it, so then the block is appended to the returned prompt.
 */
export function addSection(
  event: { systemPrompt: string; systemPromptOptions?: { sections?: Record<string, string> } },
  name: string,
  text: string,
): { systemPrompt: string } | undefined {
  const sections = event.systemPromptOptions?.sections;
  if (sections && typeof sections === "object") {
    sections[name] = text;
    return undefined;
  }
  return { systemPrompt: `${event.systemPrompt}\n\n<${name}>\n${text}\n</${name}>` };
}
