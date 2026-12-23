/** GitHub owner and repository names, checked before they reach a URL or a command line. Shared by Repo Atlas and the CVE tracker. */
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

export const validName = (name: string): boolean => REPO_RE.test(name) && name !== "." && name !== "..";
export const validOwner = (name: string): boolean => OWNER_RE.test(name);

/** An "OWNER/REPO" argument, strictly validated: one slash, GitHub-safe names, nothing else. */
export function parseRepoRef(input: string): {owner: string; name: string} | undefined {
  const parts = (input ?? "").split("/");
  if (parts.length !== 2) return undefined;
  const [owner, name] = parts;
  return validOwner(owner) && validName(name) ? {owner, name} : undefined;
}
