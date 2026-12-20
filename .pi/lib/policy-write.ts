// The write half of a policy upgrade, shared by /guard policy update and scripts/policy-update.mjs:
// a dated backup beside the policy first, then the merged text, then the base the next upgrade
// diffs against.

import { copyFileSync, writeFileSync } from "node:fs";

/** Replace the user policy with the merged text. Returns the backup path. */
export function writeUpgrade(policyFile: string, merged: string, baseFile: string, base: string): string {
  const backup = `${policyFile}.bak-${new Date().toISOString().replace(/:/g, "-")}`;
  copyFileSync(policyFile, backup);
  writeFileSync(policyFile, merged);
  writeFileSync(baseFile, base);
  return backup;
}
