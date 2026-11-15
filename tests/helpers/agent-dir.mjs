// A scratch ~/.pi/agent for guard tests, so they never read or write the real one (judge connection, model settings, audit log).
// Import this BEFORE the guard: the guard reads PI_CODING_AGENT_DIR once, when it loads.
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

export const agentDir = mkdtempSync(path.join(tmpdir(), 'dave-agent-'));
process.env.PI_CODING_AGENT_DIR = agentDir;
const file = name => path.join(agentDir, name);
const put = (name, value) => value ? writeFileSync(file(name), JSON.stringify(value)) : rmSync(file(name), {force: true});

export const auditFile = file('guard-audit.jsonl');
export const setJudge = link => put('guard-judge.json', link);
export const setModels = settings => put('guard-models.json', settings);
export const setUserPolicyText = text => writeFileSync(file('guard.jsonc'), text);
export const setUserPolicy = policy => put('guard.jsonc', policy);
export const resetAgentDir = () => { setJudge(undefined); setModels(undefined); setUserPolicy(undefined); rmSync(auditFile, {force: true}); };
