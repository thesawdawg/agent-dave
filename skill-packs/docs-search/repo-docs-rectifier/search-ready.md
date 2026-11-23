# Write docs that search can find

- One topic per section. A heading says what the section answers ("Configuration keys",
  not "Misc"). Roughly one heading per 100 lines at most.
- Write keys, flags and commands exactly as used: `gateway.models_max`, `--no-browser`.
  Put them in tables or code spans, in the section for that topic.
- Two features with similar names get a "not to be confused with" line in both places.
- Troubleshooting is a table: symptom (the real error text, quoted) | cause | fix.
- Every page is reachable from the entry doc. Long tables are fine; keep a header row.
- State unit and default beside each setting. Say what restarts or reloads.
- Newer feature? Put it in the guide, the reference and, if present, the agent reference and
  `llms.txt`.
- Keep screenshots' meaning in text too; search cannot read images.
