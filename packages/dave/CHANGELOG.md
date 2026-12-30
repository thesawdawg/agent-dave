# DAVE Core

## [0.2.0-alpha.9]

- **guard:** add rules for one session with --guard-task

## [0.2.0-alpha.8]

- **skills:** install plan-with-questions with the pi-dave package
- **skills:** add plan-with-questions, a live plan page per task

## [0.2.0-alpha.7]

- Link the npm package to its source repository and build releases on GitHub from tagged commits. Commands and behavior are unchanged.

## [0.2.0-alpha.6]

- Group every task command under `/dave task`, including `check` and `config`. For example, `/dave start` is now `/dave task start`. The old forms are removed.
- `/dave` on its own lists the available commands. `/dave task` shows the board.

## [0.2.0-alpha.5]

- Group Guard under `/dave guard` and keep DAVE as the single root command.

## [0.2.0-alpha.4]

- Show up to five setup choices in the terminal, keep reports open and restore the selected row on return.
- Open Guard settings from the dashboard for existing project and user policies.

## [0.2.0-alpha.3]

- Add the `/dave setup` dashboard, a skippable guided tour and read-only status.
- Manage session models, skill visibility, task limits and optional integrations from Pi.
- Review Guard policy setup and create missing Node or Python check profiles with approval.

## [0.2.0-alpha.2]

- Include Guard as a separately selectable extension and add `/guard setup`.
- Restore model, skill and integration configuration through `/dave setup config`.

## [0.2.0-alpha.1]

- Preview the task board, handoffs and checks independently of the full DAVE installation.
- Review verification commands interactively before running them.
