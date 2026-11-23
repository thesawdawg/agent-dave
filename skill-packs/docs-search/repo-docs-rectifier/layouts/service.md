# Layout: service, API or gateway

Roles: README | operations guide (install, run, deploy, upgrade) | API reference |
configuration reference | troubleshooting | runbook (health checks, logs, metrics).

Reference must cover: every endpoint (method, path, auth, request, response, errors), every
config key and env var with default and restart behaviour, ports, auth modes, metrics and log
locations, data and state directories. OpenAPI is the source for endpoints; do not hand-edit
generated output. Never put real hostnames, keys or tokens in examples.
