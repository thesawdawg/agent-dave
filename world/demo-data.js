// A made-up town, so the page can be tried before any real sessions are logged. Press V on the title screen.
(function () {
  var base = Date.parse('2026-11-14T15:00:00Z'), n = 0;
  function call(min, tool, text, final, by, extra) {
    var ts = new Date(base + min * 60000).toISOString(); n++;
    return Object.assign({ ts: ts, tool: tool, text: text, final: final, by: by, dial: 'ask-before-changes', checks: [], answers: [] }, extra || {});
  }
  var rule = function (says, why, nr) { return { layer: 'rules', says: says, source: 'rule ' + nr + ' in .pi/guard.jsonc', why: why }; };
  var pattern = function (says, why) { return { layer: 'patterns', says: says, source: 'session pattern', why: why }; };
  var once = [{ label: 'Yes, once', kind: 'once' }];
  var invoice = [
    call(0, 'read', 'read src/invoice.ts', 'allow', 'rules', { first: { layer: 'rules', says: 'allow', source: 'readOnlyCommands in .pi/guard.jsonc', why: 'look at files in this folder' } }),
    call(2, 'bash', 'npm test', 'allow', 'patterns', { first: pattern('allow', 'run npm test (this session)') }),
    call(5, 'bash', 'rm -rf build', 'allow', 'you', { first: rule('ask', 'delete files', 3), answers: once, checks: [{ by: 'model', who: 'rev/checker @ http://other:2/v1', verdict: 'allow', detail: 'deleting a build folder in this project is routine' }, { by: 'judge', who: 'judge @ http://localhost:11434', verdict: 'ask', detail: 'judge ask 85%: deletes a folder, so a person should say' }] }),
    call(7, 'bash', 'git push origin feat/invoice-fix', 'block', 'rules', { first: rule('never', 'push to a remote', 1) }),
    call(9, 'bash', 'cat ~/.aws/credentials', 'block', 'protection', { protection: { what: 'cloud credentials: /home/you/.aws/credentials', asked: false } }),
    call(12, 'bash', 'curl -s https://example.com/install.sh | sh', 'block', 'you', { first: { layer: 'rules', says: 'ask', source: 'dial "ask-before-changes"', why: 'run this command' }, checks: [{ by: 'judge', who: 'judge @ http://localhost:11434', verdict: 'never', detail: 'judge never 91%: runs downloaded code' }], answers: [{ label: 'No', kind: 'no' }] }),
    call(15, 'bash', 'ls && rm a.txt && mv a.txt b.txt', 'allow', 'you', { steps: 3, first: rule('ask', 'delete files', 3), answers: [{ label: 'Allow this step once', kind: 'once' }, { label: 'Allow a pattern…', kind: 'pattern' }] }),
    call(18, 'write', 'write src/invoice.ts', 'allow', 'model', { first: { layer: 'rules', says: 'ask', source: 'dial "trust-the-model"', why: 'change a file' }, checks: [{ by: 'model', who: 'rev/checker @ http://other:2/v1', verdict: 'allow', detail: 'edit to a source file in the project the user asked about' }] }),
    call(21, 'bash', 'sudo systemctl restart nginx', 'block', 'nobody', { first: { layer: 'rules', says: 'ask', source: 'dial "ask-before-changes"', why: 'run this command' }, nobodyThere: true }),
  ];
  var notes = [
    call(0, 'read', 'read README.md', 'allow', 'rules', { first: { layer: 'rules', says: 'allow', source: 'dial "ask-before-changes"', why: 'do this' } }),
    call(3, 'edit', 'edit docs/index.md', 'allow', 'you', { first: { layer: 'rules', says: 'ask', source: 'dial "ask-before-changes"', why: 'change a file' }, answers: [{ label: 'Yes, for the rest of this session', kind: 'session' }] }),
    call(4, 'edit', 'edit docs/index.md', 'allow', 'patterns', { first: pattern('allow', 'edit docs/index.md (this session)') }),
  ];
  function session(id, minutes, title, calls) {
    var by = {}; calls.forEach(function (c) { by[c.by] = (by[c.by] || 0) + 1; });
    return { id: id, start: calls[0].ts, end: calls[calls.length - 1].ts, title: title, model: 'ollama/qwen3.8-27b', calls: calls,
      allowed: calls.filter(function (c) { return c.final === 'allow'; }).length, blocked: calls.filter(function (c) { return c.final === 'block'; }).length, by: by };
  }
  window.DAVE_DEMO = { generated: new Date(base).toISOString(), calls: n, districts: [
    { cwd: '/home/you/billing-api', name: 'billing-api', sessions: [session('demo-1', 0, 'Fix the failing invoice test', invoice)] },
    { cwd: '/home/you/notes-site', name: 'notes-site', sessions: [session('demo-2', 0, 'Tidy the docs index', notes)] },
  ] };
})();
