import { agentDir, applyPlan, readConsent, writeConsent } from "./files.ts";
import { planUpdate } from "./plan.ts";
import { gather, renderCheck, renderPlan, writableProviders } from "./run.ts";

/** The part of pi's UI the command needs. */
export interface CommandUi {
  notify(message: string, level: "info" | "warning"): void;
  confirm(title: string, message: string): Promise<boolean>;
}

const USAGE = "/dave models check [--probe] | update [--probe] | allow | revoke";

/**
 * `/dave models ...`: the in-pi side of scripts/connections.mjs. `check` only reads. `update` needs the permission given in
 * setup (or by `allow`), shows every change, and asks before writing; it edits only providers DAVE created.
 */
export async function modelsCommand(words: string[], ui: CommandUi, dir: string = agentDir()): Promise<void> {
  const [sub = "check", ...rest] = words;
  const probe = rest.includes("--probe");
  if (sub === "allow" || sub === "revoke") {
    writeConsent({ ...readConsent(dir), asked: true, mayModify: sub === "allow" }, dir);
    ui.notify(sub === "allow" ? "DAVE may edit settings.json and models.json (backed up first). Run /dave models update." : "DAVE will no longer edit settings.json or models.json.", "info");
    return;
  }
  if (sub === "check") {
    const g = await gather(dir, { probe });
    ui.notify(Object.keys(g.models.providers).length ? renderCheck(g).join("\n") : "No model providers in models.json yet. See /dave setup config.", "info");
    return;
  }
  if (sub !== "update") { ui.notify(`Usage: ${USAGE}`, "warning"); return; }
  const consent = readConsent(dir);
  if (!consent.mayModify) { ui.notify("DAVE hasn't been allowed to edit your model files. Run /dave models allow first.", "warning"); return; }
  const g = await gather(dir, { probe });
  const plan = planUpdate({ models: g.models, settings: g.settings, servers: g.servers, writable: writableProviders(consent, g.models) });
  const lines = renderPlan(plan);
  if (!plan.modelsChanged && !plan.settingsChanged) { ui.notify(lines.length ? `Nothing to change.\n${lines.join("\n")}` : "Nothing to change.", "info"); return; }
  const yes = await ui.confirm("Update model connections?", `${lines.join("\n")}\n\nBoth files are backed up first. Providers DAVE didn't create are only reported; use scripts/connections.mjs to include them.`);
  if (!yes) { ui.notify("Left everything as it was.", "info"); return; }
  const backups = applyPlan(plan, true, dir);
  ui.notify(`Model connections updated. Backups: ${backups.join(", ")}\nRestart pi (or /reload) to use the new names.`, "info");
}
