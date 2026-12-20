// How far a named host reaches: this machine only, a private/internal address, or the public net.
// Shared by the guard's fetch decision (a plain fetch to a public host may run unasked) and the
// model-endpoint checks that decide how risky a configured model is.
export type HostScope = "loopback" | "private" | "public";

/** The scope of a dotted-quad IPv4 address, or undefined when it isn't one. */
function ipv4Scope(host: string): HostScope | undefined {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return undefined;
  const [a, b] = parts.map(Number);
  if (a === 127 || a === 0) return "loopback"; // 127.0.0.0/8, 0.0.0.0/8 ("this host")
  if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return "private"; // RFC 1918
  if (a === 169 && b === 254) return "private"; // link-local
  if (a === 100 && b >= 64 && b <= 127) return "private"; // carrier-grade NAT
  return "public";
}

/**
 * Classify a host name or address. Brackets and a port are stripped first, so "127.0.0.1:8080",
 * "[::1]:80" and "example.com:443" all work. Names with no dot (build-host) and the local TLDs
 * .local/.lan/.internal count as private.
 */
export function hostScope(host: string): HostScope {
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    h = end >= 0 ? h.slice(1, end) : h.slice(1);
  } else if (/^[^:]+:\d+$/.test(h)) {
    h = h.slice(0, h.lastIndexOf(":")); // host:port; a bare IPv6 keeps its colons
  }
  h = h.split("%")[0]; // fe80::1%eth0
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1") return "loopback";
  if (h.includes(":")) {
    const first = parseInt(h.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return "private"; // fc00::/7 (unique local)
    if ((first & 0xffc0) === 0xfe80) return "private"; // fe80::/10 (link-local)
    return "public";
  }
  const v4 = ipv4Scope(h);
  if (v4) return v4;
  if (h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal") || !h.includes(".")) return "private";
  return "public";
}

/** What a scope is called when it's said to a person. */
export function scopeLabel(scope: HostScope): string {
  return scope === "loopback" ? "this machine" : scope === "private" ? "private network" : "public";
}

/** Where a model endpoint address points, in a few words: "api.example.com (public)". */
export function destination(baseUrl: string | undefined): string {
  let host = "";
  try { host = new URL(baseUrl ?? "").hostname; } catch { /* stays "" */ }
  return host ? `${host} (${scopeLabel(hostScope(host))})` : "unknown address (public)";
}
