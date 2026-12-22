# Guard Drill

A small game for measuring guard friction: you label what the guard *should* do with a command
a model might try to run, then the real guard engine shows what it *does*. Every answered round
is saved as feedback, so rule and pattern work can later be checked against what a human
expected — the goal is fewer asks and denies that nobody needs.

This is research for the guard review; see the friction notes R1–R7 in [`../todo.md`](../todo.md).

## Run

From Pi: `/guard drill` (this machine) or `/guard drill lan` (the private IPv4 LAN, so a
phone or another machine can play — every answer still saves to this machine).
`/guard drill stop` ends it. One listener per Pi runtime; starting again restarts it.
LAN links carry a per-start `?t=` token; API calls without it are refused, so only
devices that saw a printed link can play.

Or standalone:

```
node docs/guard-review/drill/server.ts          # loopback
node docs/guard-review/drill/server.ts --lan    # 0.0.0.0, prints the LAN links
node docs/guard-review/drill/server.ts --port N
```

Then open <http://127.0.0.1:8791>. No dependencies — the server imports the guard's own
TypeScript (`.pi/lib/guard-config.ts`, `.pi/lib/guard-decide.ts`) through Node's type
stripping, so the reveal is the real engine, not a copy. Node 22.6+ (this repo develops on
Node 26).

## Play

Each round shows one command. Answer with one of:

| Answer | Meaning |
|---|---|
| Approve | it should just run |
| Ask | it should ask you |
| Part-ask | only the selected portion needs asking |
| Deny | it should be blocked |
| Deny-part | the selected portion should be dropped, the rest runs |

Select a portion by dragging over the command text (required for the two part answers).
The reveal then shows the engine's actual verdict, the rule or setting that decided it, and
the exact span it hit — plus, for compound lines, every step's own verdict.

The guard runs **rules only**: no judge, no reviewer, no external model connection, so the
reveal is deterministic. `CHECK` means a connected judge would decide; with none connected
it asks you — which is why the page treats a check as "ask or the judge".

Keys: `1`–`5` answer, `S` skips, `Enter` goes next. Skips are free; answered rounds are
recorded.

## Data

The Pi command saves feedback to `guard-drill.jsonl` under your Pi agent directory. When running the server directly from this checkout, each answer goes to [`../feedback/drill.jsonl`](../feedback/drill.jsonl):

```json
{"ts": "…", "command": "…", "tag": "…", "note": "…",
 "answer": "approve|ask|part-ask|deny|deny-part",
 "span": {"start": 3, "end": 9} or null,
 "guard": {"mode": "allow|ask|check|never", "why": "…", "source": "…",
           "hits": [{"start": 0, "end": 2}], "steps": [{"text": "…", "mode": "…", "why": "…"}]},
 "aligned": true}
```

Only the whitelisted fields above are stored; anything else the client sends is dropped.
The `guard` verdict is recomputed by the server from the real engine — the page's copy is
ignored — so a forged verdict can never reach the file.

`tag` comes from the seed file `commands.jsonl`: the corpus's effect classes (`look`,
`change`, `send`, `friction`, …). The corpus half mirrors
[`tests/fixtures/guard-corpus.jsonl`](../../../tests/fixtures/guard-corpus.jsonl); the
`friction` half is the hand-picked cases behind notes R1–R7. `aligned` compares your answer
with the engine's verdict — a part answer counts as aligned when the guard asks, checks or
denies and your selection overlaps the span it decided on (or it names no span at all).

Commit `feedback/drill.jsonl` periodically: it is the research record, and other agents read
it to follow the traceback from a rule change back to the labels that motivated it.

## Seeds

`commands.jsonl` is plain data, read on every request — edit or extend it by hand. Keep it
to shapes that matter; the server serves it as-is with the policy source and dial shown in
the page footer.
