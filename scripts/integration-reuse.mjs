/**
 * Generic helpers for consent-based reuse of already-present MCP servers.
 * A server is reusable when its name is a safe ID, it exists, is not disabled, and is launchable
 * (has a command or a URL). Selection itself is always the user's — nothing here picks a server.
 */
import {isPiMcpServerName} from '../.pi/lib/mcp-server-name.mjs';

/** True when `servers[name]` exists, is enabled, and can be launched (command or url). */
export function isReusableMcpServer(servers, name) {
  if (!isPiMcpServerName(name) || !Object.hasOwn(servers ?? {}, name)) return false;
  const server = servers[name];
  return !!server && typeof server === 'object' && !Array.isArray(server) && server.enabled !== false &&
    [server.command, server.url].some(value => typeof value === 'string' && value.trim());
}

/** All reusable server names — the only thing a picker may ever display (never args, env or URLs). */
export function reusableMcpServerNames(servers) {
  return Object.keys(servers ?? {}).filter(name => isReusableMcpServer(servers, name));
}
