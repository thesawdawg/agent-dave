# Docs-search pack

Two skills for the day an app's assistant or a user says "I could not find the documentation".

| Skill | Job |
|---|---|
| `docs-search-audit` | Gate first: are the shipped docs sectioned and do they cover the real surface? If not, stop and recommend `rdr`. If so, find why search missed (wrong corpus, word splitting, ranking, truncated excerpts, undocumented features), fix it, and end with a test and real queries to try. |
| `repo-docs-rectifier` (`rdr`) | Phase A, read-only: pick a layout for the repo type, inventory the real surface from code, report gaps, a proposed file tree, packaging and a drift guard. Phase B, after approval: write the missing docs (every fact sourced, no secrets, no overwrites), prove they ship, add a coverage test. |

Order: `docs-search-audit` step 0 -> `rdr` if the gate fails -> `docs-search-audit` from step 1.
`rdr` keeps its layouts, inventory how-to, search-ready rules and drift-guard template in files it
opens on demand, so only its short description costs prompt space.

Turn it on for a project: add `"../skill-packs/docs-search"` to that project's `.pi/settings.json`
`skills` list (see [../README.md](../README.md)), then `/reload`.
