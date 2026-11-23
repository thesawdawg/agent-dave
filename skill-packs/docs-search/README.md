# Docs-search pack

One skill, `docs-search-audit`, for the day an app's assistant or a user says "I could not find
the documentation". It first checks that the docs are fit to search (shipped, sectioned, covering the real surface) and, if not, stops and recommends the `repo-docs-rectifier` (`rdr`) skill, which is not written yet. Then it walks the causes in the order they actually occurred (wrong corpus,
word splitting, ranking, truncated excerpts, undocumented features), and ends with a test and
real queries to try by hand.

Turn it on for a project: add `"../skill-packs/docs-search"` to that project's `.pi/settings.json`
`skills` list (see [../README.md](../README.md)), then `/reload`.
