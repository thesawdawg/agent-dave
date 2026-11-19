/**
 * Checks the name grammar used by Pi's native MCP configuration.
 * @param {unknown} name Candidate server name.
 * @returns {name is string} Whether Pi accepts the name syntax.
 */
export function isPiMcpServerName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_-]+$/.test(name);
}
