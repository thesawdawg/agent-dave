# Layout: library or package

Roles: README (what, install, minimal example) | guide (concepts, tasks) | API reference |
troubleshooting | changelog and versioning notes.

Reference must cover: every public name in `__all__` / exports with signature, parameters,
returns, raises; configuration objects and defaults; supported versions and platforms.
Examples: take from tests or `examples/`; each must run. Ships: docs link from package metadata;
API docs generated from docstrings stay generated (fix the docstring, not the output).
