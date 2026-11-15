#!/usr/bin/env node
// The commit-msg hook's check: node scripts/check-commit-msg.mjs <message file>
// Exit 0 when the message is a Conventional Commit (or one git wrote itself, like a merge), 1 with the reason when not.
import { readFileSync } from 'node:fs';
import { TYPES, commitProblem } from '../.pi/lib/version.ts';

const file = process.argv[2];
if (!file) { console.error('usage: check-commit-msg.mjs <message file>'); process.exit(2); }
const problem = commitProblem(readFileSync(file, 'utf8'));
if (problem) {
  console.error(`\n  ✗ Commit message rejected: ${problem}.\n    Format: type(scope): description     types: ${TYPES.join(', ')}\n    Examples: feat(guard): add /guard models   fix(setup): keep a saved key   feat!: drop the old settings file\n`);
  process.exit(1);
}
