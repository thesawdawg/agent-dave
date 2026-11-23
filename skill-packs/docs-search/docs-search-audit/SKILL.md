---
name: docs-search-audit
description: Audit doc search so users and an app's agent can find things; first checks the docs are fit to search, else recommends repo-docs-rectifier (rdr). Use when docs are not found, or to review, index or fix doc search.
---

# Docs and doc-search audit

Use when a person or the app's own assistant cannot find documentation that should exist. Work from
evidence: reproduce the miss first, fix the cheapest cause first, and prove each fix with the same
query that failed. Step 0 decides whether to start here at all.

## 0. Gate: are the docs fit to search? (do this first)

Search can only find what is written down and sectioned. Before touching search, run this check
on the **shipped** docs (what a user or the app's agent can actually reach, not the source tree).
Use a throwaway script or `grep`; record each result.

Hard checks. Any "no" fails the gate:

| # | Check | Pass when |
|---|---|---|
| H1 | A user doc set ships with the app | Build the wheel/image into a scratch directory outside the repo (or list the site folder) and see a user-facing doc inside, not only design notes |
| H2 | Docs are sectioned | Most documents have headings (more than one per ~100 lines); not a single wall of text |
| H3 | Reference exists for the surface | There is a page for CLI/commands and one for configuration (or a clear equivalent) |
| H4 | One obvious entry point | A README or index links to the rest, so nothing is orphaned |

Coverage check. Script a list of the real surface (config keys, CLI subcommands, views and
hotkeys added since the docs were last touched) and count how many appear anywhere in the
shipped docs. Names must appear **as written** (case-sensitive). The denominator leaves out names on the repo's ignore list (`docs/.doc-coverage-ignore`) if one exists. **Fail when fewer than 70% appear**, or when a whole feature has no mention at all. 70% is only the triage line between "patch it yourself" and "call rdr"; rdr itself aims for 100%.
Newly added features are the usual hole, so check `git log` for them by name.

**If the gate fails: stop.** Do not change the search code yet. Report which checks failed and
the gap list, then recommend invoking the **`repo-docs-rectifier`** skill (**`rdr`**). It supplies
the required structure and the app / tool / repo coverage. Wait for the person. After rdr has
run, restart here at step 1 so the search work sits on a sound structure. If the `rdr` skill is
not installed, say so, and offer only the gap list; do not improvise a restructure.

If the gate passes, say so in one line (checks run, coverage %) and go on.

## 1. Reproduce the miss

- Find the failed query. If a saved chat or log exists, read it; if the run died before saving,
  say so and ask for the question. Never guess what was asked.
- Run that exact query through the app's own search (CLI or tool). Record what comes back.

## 2. Check the four usual causes, in this order

1. **Wrong corpus.** What files does the search read? Compare with what actually ships. Design
   notes, specs and todo lists are the wrong corpus for users. The shipped user docs (and the
   README, only where it ships) are the right one. A package install may not contain
   `README.md` or `docs/`; check the built wheel or image, not the source tree.
2. **Tokenising.** Hyphens, underscores and dots must split words (`agent-stack` finds "agent" and
   "stack") while the whole token, as written, still counts (`gateway.models_max`). Fold plurals.
3. **Ranking.** Split at headings, not blank lines. A heading match must outweigh body counts.
   Reward sections that cover more of the query's words over one word repeated. Skip archives.
4. **Excerpt.** A long section (a config table) must be cut around the best line, not the start,
   or the answer is truncated away. When nothing matches, return the doc names and say to try
   other words, so the caller can retry.

## 3. Check coverage against the code, mechanically

Do not eyeball it. If rdr left an inventory script or a doc-coverage test, run that; otherwise write a throwaway script that lists the real surface and greps the shipped docs:

- every config key / settings field (from the schema or dataclass fields),
- every CLI subcommand and flag,
- every view, screen, hotkey and mode added since the docs were last touched (read `git log`).

Report the gaps as a list. Small gaps (a few undocumented keys): list them, get the person's approval, then fill them in the shipped docs first, README second, under rdr's rule that every fact you write cites its source (a `path:line` or captured output) and unknowns get `<!-- rdr: unverified -->`; if the gap is wide, you should have stopped at step 0 and recommended `rdr`. Add a
"not to be confused with" line where two features share a name.

## 4. Prove it

- Add one test: the failing query now returns its section; two or three more real queries
  (a key as written, a hyphenated name, an error message) return the right heading.
- Re-run the failed query by hand and show the output.
- Run the full suite before committing. Update every page that counts things ("six views").

## 5. Report

Say what was wrong (corpus, tokens, ranking, excerpt, coverage), what changed, and which queries
you tried. List real queries the user should try. Admit the limit: keyword search does not match
by meaning; offer synonyms only if real misses show up.
