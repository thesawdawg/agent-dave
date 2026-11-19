# Redmine

Use the Redmine capabilities the host makes available. Pi manages MCP loading
and tool exposure natively; DAVE does not install or require a discovery adapter.

If Redmine is unavailable, say so and continue with local records. Do not
fabricate tickets or guess issue numbers from an earlier session. Use the
[REST path](redmine-rest.md) only if no existing-server binding is configured
and the user explicitly authorizes that transport.

### Bound to an existing MCP server

The session's integration settings may name `redmineExistingServer` — an MCP
server the user consented to reuse (the server ID only; its command, URL and
credentials stay opaque). When it is set:

- Use **only** the selected server. A server name alone does not identify the
  endpoint: a trusted Pi project can override a user-level entry with the same
  name. If the intended instance or project is uncertain, ask the user before
  using it.
- If the server or a matching read capability cannot be verified in this
  session, report the gap and continue locally. Do **not** fall back to another
  server, to REST, or to the bundled connector — the binding is a consent
  decision, not a suggestion. The same applies if `redmineReuseConfigured`
  is set but the saved server ID is invalid or missing.
- This is session guidance, not transport-level enforcement: it does not grant
  permission to contact an external service or to write. All existing approval
  rules and `AGENTS.md` apply unchanged.

## Reading

Use read-only operations and follow the host's rules for contacting external services. Pull assigned open issues at intake, and pull a single
issue whenever the user references one by number.

Cache what you read into `priorities.md` rather than re-querying — the list is the
working copy. Re-query at intake, when the user asks, or when about to write.

Bring back only what ranking needs: id, subject, status, priority, assignee,
due date, and the last update. Full descriptions and comment threads are for when
the user opens a specific ticket, not for a list refresh — pulling forty full
tickets to rank them is exactly the kind of context burn that makes D.A.V.E.
forget what you were doing.

## Writing

Configured authority is `redmine.authority` in config. The default, and what this
setup assumes, is **`propose-writes`**: D.A.V.E. actively looks for writes worth
making and drafts them — but **every outward write is shown in full and requires
an explicit yes for that specific write.** Not a standing yes, not a yes inherited
from earlier in the session, and never a yes assumed from silence.

An outward write is anything the user's team can see: status transitions, comment
posts, time logs, assignee changes, field edits, new issues.

### The approval gate

Show the exact payload before asking. Every field that will change, with its
before and after:

```
Redmine write — RM-4471
  status:    In Progress  →  Resolved
  time:      +2.5h "traced the double-fire to the retry middleware"
  comment:   "Root cause was the retry wrapper re-entering on 5xx. Fixed in
              a3f9c21; added a regression test."

Send it? (yes / edit / skip)
```

Rules that do not bend:

- **One approval, one write.** Approving a status change is not approval to also
  log time.
- **Batches are itemized.** Five ticket updates means five payloads shown; the
  user may approve all at once, but they must see all five first.
- **Never invent time.** Log only hours grounded in the session log or that the
  user stated. If the log is thin, ask rather than estimate — a fabricated time
  entry is a false record in the team's system of record.
- **Never write to a ticket the user hasn't touched this session** without saying
  why it came up.
- **Never close anything on inference.** "Looks done" is a proposal for the user,
  never a reason to transition.

If a write fails, report the failure and the ticket's actual current state. Never
retry silently, and never report success you didn't observe.

## Drafting good writes

The Scribe agent drafts these well — delegate when there are several, or when a
comment needs to reconstruct a day's work from the log. A ticket comment should
say what changed, why, and what a reader needs to know next; it should not narrate
the debugging journey.

Time logs come from `dave.sh standup` — the day's log is the evidence. Present it
alongside the draft so the user can check the hours against what actually happened.
