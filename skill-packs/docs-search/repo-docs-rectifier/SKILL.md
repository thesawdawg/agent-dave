---
name: repo-docs-rectifier
description: Make a repo's docs complete, shipped and searchable (rdr): list the real surface from code, report gaps, and only after approval write missing docs plus a coverage test. Use when docs-search-audit's gate fails.
---

# Repo docs rectifier (rdr)

Two phases. **Phase A is read-only** and ends with a fixed REPORT. **Phase B runs only after the
person approves** (all of it, or the parts they name). Work on one package or deployable per run;
in a monorepo, ask which one first. Write big outputs (inventory, `git log`) to a scratch file and
read only counts and gaps.

## Rules that never bend

1. **Every fact you write has a source from this run**: a `path:line`, or captured `--help` /
   command output. Copy defaults from code. Do not infer. Unclear behaviour: write the name and
   `<!-- rdr: unverified -->`, never a guess. Prefer tables built from the inventory over prose.
2. **No secrets.** Inventory names and code defaults only. Never open `.env`, user config dirs,
   credential stores or real state dirs. Show any default that looks like a token, password, key
   or URL with credentials as `<set me>`; keep internal hostnames out.
3. **Never overwrite prose.** New files, or appended sections. Rewording, moving or deleting an
   existing file needs a diff the person approved.
4. **Generated docs** (mkdocs, sphinx, click/typer autodoc, OpenAPI, an `llms.txt` generator):
   fix the source and re-run the generator. Never hand-edit the output.
5. Write in the docs' existing language. List translated files as stale; do not translate.

## Phase A: read-only

1. **Pick the layout.** Look at the repo (manifest, entry points, folders) and open exactly one:

| Repo is mostly | Open |
|---|---|
| CLI or TUI app | [layouts/cli-tui.md](layouts/cli-tui.md) |
| Library or package | [layouts/library.md](layouts/library.md) |
| Service, API or gateway | [layouts/service.md](layouts/service.md) |
| Agent, skill or plugin repo | [layouts/agent-plugin.md](layouts/agent-plugin.md) |
| Web app (front and back end) | [layouts/webapp.md](layouts/webapp.md) |
| Mixed or unclear | the closest one; say which and why, and ask |

2. **Map existing docs onto roles**: entry, guide, reference, troubleshooting, agent reference,
   `llms.txt` (the last two only if the app has an agent or serves agents). Create only missing
   roles; the layout file gives default names.
3. **Find where docs must ship** (inside the package, image or site folder the app reads at
   runtime). That decides where you write. Plan to prove it in Phase B by building the artifact
   and listing its contents.
4. **Inventory the surface** with [inventory.md](inventory.md), asking the program itself first.
5. **Compare**: for each inventory name, does it appear **as written** in the shipped docs?
   Names on the ignore list (`docs/.doc-coverage-ignore`, one `name  # reason` per line) are
   out of the denominator. Also list features added since the docs last changed.
6. **Reply with this REPORT, then stop:**

```
REPORT (phase A)
LAYOUT: <type> (+ why)            SCOPE: <package/deployable>
GATE: H1 <y/n> H2 <y/n> H3 <y/n> H4 <y/n>
COVERAGE: <found>/<total> = <pct>%   (ignore list: <n> names)
GAPS: <name - where it lives in code (path:line)>   one per line
TREE: <file - create | append | move>   one per line
PACKAGING: <ships? what to change>
DRIFT GUARD: <test file and framework; ignore file; AGENTS.md rule text>
UNKNOWN: <anything you could not verify>
```

## Phase B: only after approval

1. Write the approved files, one per step, following [search-ready.md](search-ready.md).
2. Add the drift guard from [drift-guard.md](drift-guard.md). Its script is the Phase A inventory
   script, so there is one source of truth. The AGENTS.md (or similar) rule is a change to project
   instructions: it was in the REPORT, and goes in only if approved.
3. Verify and show output: the doc build (for example `mkdocs build --strict`) if the repo has
   one; the drift test passing; the wheel, image or site folder listed with the docs inside.
4. **Done means:** H1-H4 pass and 100% of the non-ignored surface is mentioned. 70% in
   `docs-search-audit` is only the triage line for "patch it yourself" vs "call rdr".
5. Hand back: tell the person to run `docs-search-audit` from its step 1.
