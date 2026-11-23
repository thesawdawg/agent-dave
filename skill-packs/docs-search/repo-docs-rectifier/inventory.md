# Inventory: list the real surface

Ask the program itself first. Regex over source is the fallback; mark those results
`low confidence` in the REPORT.

| Surface | Best source | Fallback |
|---|---|---|
| CLI commands, flags | `--help` of each subcommand; the argparse / click / typer tree | grep `add_parser`, `@click.command`, `add_argument` |
| Config keys and defaults | dataclass or pydantic fields, a settings schema, the default config dump | grep the config module |
| Env vars | grep `os.environ`, `getenv`, `process.env`, `env(` (names only) | `.env.example` (never `.env`) |
| Views, screens, hotkeys | the UI framework's registry (`BINDINGS`, routes, menu table) | grep binding decorators |
| HTTP endpoints | OpenAPI spec or the framework's route table | grep route decorators |
| Public API | `__all__`, package exports, `index.ts` exports | grep `def` / `export` at top level |
| Files and dirs the app writes | path constants in the code | grep `Path(`, `open(` |
| Error messages users see | grep `raise`, `Error(`, user-facing `print`/log strings | the tests' expected messages |

Rules:
- Skip `_private`, hidden, deprecated and test-only names unless the ignore file says otherwise.
- Matching is case-sensitive and on word boundaries; mentions in code blocks, tables and
  headings count.
- Record each name with its `path:line`. Defaults: the code's literal, never a live value.
- New features: `git log <last-docs-commit>..HEAD --name-only`, then name the features.
- Usage and expected output: take from tests and examples, or run against a scratch state
  folder. Never run against the real one.
- Save the script in the repo (`scripts/doc_surface.*` or the test file); Phase B reuses it.
