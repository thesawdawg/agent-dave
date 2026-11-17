# Playbook: find

The job is to answer the question in GOAL. You change no files.

1. Write the question as one sentence. If GOAL is a topic and not a question ("look at the login
   code"), pick the one or two questions the DONE-WHEN lines need answered and work on those.
2. Decide where to look before you open anything. Begin with START-AT. If there is none, search for
   the exact words in GOAL with `git grep -n "<word>"`.
3. Follow the real path. Open the file, find the function, then find who calls it with
   `git grep -n "<function name>"`. A name can be wrong about what the code does, so read the body.
4. For each thing you learn, note the file and line where you saw it.
5. Stop when the question is answered. You are not writing a tour of the code.

## What goes in RESULT

```
RESULT:
Answer: <the answer, in one to three sentences>
Saw:
- <fact> - <path:line>
Think, but did not see:
- <guess> - <what it rests on>
Did not look at: <places you skipped>
```

Keep "Saw" and "Think, but did not see" apart. The caller builds on what you report, and a guess
reported as a fact becomes a bug later.

"There is no test for this" and "nothing calls this function" are findings. Report them under "Saw"
with the search command that came back empty.
