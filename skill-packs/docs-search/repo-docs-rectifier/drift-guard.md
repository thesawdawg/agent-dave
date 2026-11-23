# Drift guard: fail when docs fall behind

Add one test in the repo's own framework (pytest, vitest, go test, cargo test). No new
dependencies. It reuses the Phase A inventory script and:

1. builds the surface list (commands, config keys, views, endpoints),
2. loads the shipped docs the same way the app reads them,
3. drops names in `docs/.doc-coverage-ignore` (`name  # reason`, reason required),
4. fails listing every name with no as-written mention.

It enforces 100% of the non-ignored surface, not 70%.

Python sketch (adapt, do not paste blindly):

```python
def test_every_setting_is_documented():
    docs = shipped_docs_text()                 # same loader the app uses
    ignore = read_ignore("docs/.doc-coverage-ignore")
    missing = [n for n in surface_names() if n not in ignore and not mentioned(n, docs)]
    assert not missing, f"undocumented: {missing}"
```

Also propose (in the REPORT, applied only if approved) one line for the repo's agent notes:
"A change that adds a command, setting, view or endpoint must update the docs; the doc coverage
test enforces it."
