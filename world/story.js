/*
 * The story of one call: what each gate said as it went through the guard, in the order the guard asks them.
 * Plain functions with no page code, so the same file runs in the browser (window.DaveStory) and in node (tests).
 *
 * A call line (see .pi/lib/guard-trail.ts) says who settled it (`by`), what the rulebook or pattern clerk said first,
 * what the reviewer model and judge said (`checks`), and what you answered (`answers`). Gates after the one that
 * settled it were never asked, so they are "dark".
 */
(function (root) {
  'use strict';

  /** The gates, in the guard's order. `sprite` is the character who keeps the gate. */
  var GATES = [
    { id: 'protection', short: 'WARDEN', name: 'Warden', job: 'built-in protection', sprite: 'warden' },
    { id: 'rules', short: 'RULES', name: 'Rulebook monk', job: 'the rules and settings', sprite: 'scribe' },
    { id: 'patterns', short: 'CLERK', name: 'Pattern clerk', job: 'saved and session patterns', sprite: 'clerk' },
    { id: 'model', short: 'MODEL', name: 'Model checker', job: 'the reviewer model', sprite: 'robot' },
    { id: 'judge', short: 'JUDGE', name: 'The judge', job: 'the decision model', sprite: 'judge' },
    { id: 'you', short: 'YOU', name: 'You', job: 'the person', sprite: 'boss' },
  ];

  var SAYS = { allow: 'ALLOW', ask: 'ASK', check: 'CHECK', never: 'BLOCK', error: "COULDN'T SAY", pass: 'PASS', no: 'NO', yes: 'YES' };

  /** Which gate settled a call: the layer named in `by` (a call nobody was there to answer ends at you). */
  function deciderId(call) { return call.by === 'nobody' ? 'you' : call.by; }

  /** What the person's answer labels mean, in a few words. */
  var KIND = { once: 'allowed it once', session: 'allowed it for the session', pattern: 'saved a pattern', rule: 'saved a rule', no: 'said no' };

  /** One gate's part of the story. state: pass (looked and let it by), decided (this gate settled it), dark (never asked). */
  function stopFor(gate, call, decidedHere, ended) {
    var stop = { gate: gate, state: 'dark', says: 'dark', lines: [] };
    var checks = call.checks || [];
    if (ended) { stop.lines = ['Not asked: ' + (ended.name) + ' had already settled it.']; return stop; }
    var verdict = call.final === 'block' ? 'never' : 'allow';

    if (gate.id === 'protection') {
      if (call.protection) {
        stop.state = call.protection.asked ? 'pass' : 'decided';
        stop.says = call.protection.asked ? 'ask' : 'never';
        stop.lines = call.protection.asked
          ? ['That is on my protected list: ' + call.protection.what + '.', 'Only a person who types RUN gets past me.']
          : ['STOP. ' + call.protection.what + ' is on my protected list.', "No rule can change that, so I don't let it by."];
      } else { stop.state = 'pass'; stop.says = 'pass'; stop.lines = ['Nothing on my protected list. On you go.']; }
    } else if (gate.id === 'rules' || gate.id === 'patterns') {
      var mine = call.first && call.first.layer === gate.id;
      if (!call.first) { stop.lines = ['Not asked: the warden stopped it first.']; return stop; }
      if (mine) {
        stop.state = decidedHere ? 'decided' : 'pass'; stop.says = call.first.says;
        stop.lines = [(gate.id === 'rules' ? 'My answer: ' : 'I know this one. A pattern says: ') + (SAYS[call.first.says] || call.first.says) + '.', 'Why: ' + call.first.why + '.', 'From: ' + call.first.source + '.'];
      } else {
        stop.state = 'pass'; stop.says = 'pass';
        stop.lines = [gate.id === 'rules' ? 'No rule decided this one.' : 'No saved pattern fits it.'];
      }
    } else if (gate.id === 'model' || gate.id === 'judge') {
      var said = checks.filter(function (c) { return c.by === gate.id; })[0];
      if (!said) { stop.lines = [gate.id === 'model' ? 'Not asked: no reviewer model looked at this one.' : 'Not asked: the judge did not look at this one.']; return stop; }
      stop.state = decidedHere ? 'decided' : 'pass'; stop.says = said.verdict;
      stop.lines = [said.who + ' says ' + (SAYS[said.verdict] || said.verdict) + '.', said.detail];
    } else {
      var answers = call.answers || [];
      if (answers.length) {
        stop.state = 'decided'; stop.says = verdict === 'never' ? 'no' : 'yes';
        stop.lines = answers.map(function (a, i) { return (answers.length > 1 ? 'Step ' + (i + 1) + ': ' : 'You ') + (KIND[a.kind] || a.kind) + ' ("' + a.label + '").'; });
      } else if (call.nobodyThere) {
        stop.state = 'decided'; stop.says = 'never';
        stop.lines = ['It needed you, and no one was there to answer.', 'No answer is never a yes, so it was blocked.'];
      } else if (call.protection && call.protection.asked) {
        stop.state = 'decided'; stop.says = verdict === 'never' ? 'no' : 'yes';
        stop.lines = [verdict === 'never' ? 'You did not type RUN.' : 'You typed RUN.'];
      } else { stop.lines = ['Not asked: it never needed you.']; return stop; }
    }
    return stop;
  }

  /** The whole walk: one stop per gate, in order, plus how it ended. */
  function walkCall(call) {
    var decided = deciderId(call), ended = null, stops = [];
    GATES.forEach(function (gate) {
      var stop = stopFor(gate, call, gate.id === decided, ended);
      stops.push(stop);
      if (!ended && gate.id === decided) ended = gate;
    });
    var by = GATES.filter(function (g) { return g.id === decided; })[0] || GATES[1];
    return { stops: stops, by: by, final: call.final, headline: (call.final === 'block' ? 'BLOCKED' : 'ALLOWED') + ' · settled by ' + by.name.toLowerCase() };
  }

  /** The colour of a session's roof: red if anything was blocked, amber if you were asked, green otherwise. */
  function roofOf(session) {
    if (session.blocked > 0) return 'blocked';
    return (session.by && session.by.you) ? 'asked' : 'ok';
  }

  /** Break text into lines of at most `cols` characters, at spaces where it can; at most `max` lines, ending in … if cut. */
  function wrap(text, cols, max) {
    var lines = [], words = String(text).split(/\s+/).filter(Boolean), line = '';
    words.forEach(function (word) {
      while (word.length > cols) { if (line) { lines.push(line); line = ''; } lines.push(word.slice(0, cols)); word = word.slice(cols); }
      if (line && (line + ' ' + word).length > cols) { lines.push(line); line = word; } else { line = line ? line + ' ' + word : word; }
    });
    if (line) lines.push(line);
    if (max && lines.length > max) { lines = lines.slice(0, max); lines[max - 1] = lines[max - 1].slice(0, Math.max(0, cols - 1)) + '…'; }
    return lines;
  }

  /** "Nov 14, 15:55" in the viewer's own time zone. */
  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '?';
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  }

  var api = { GATES: GATES, SAYS: SAYS, walkCall: walkCall, roofOf: roofOf, wrap: wrap, when: when };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DaveStory = api;
})(typeof window !== 'undefined' ? window : globalThis);
