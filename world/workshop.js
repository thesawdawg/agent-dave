import {drawBench, drawGates, onSpritesReady} from './workshop-art.js';

const byId = id => document.getElementById(id);
const token = location.hash.slice(1);
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const story = window.DaveStory;
let workshop;
let journal;
let call;
let walk;
let step = 0;
let playing;
let refreshing = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, activate, pressed) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', activate);
  node.setAttribute('aria-pressed', String(pressed));
  return node;
}

const timeFormat = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
const fullTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const date = (iso, format = timeFormat) => iso ? format.format(new Date(iso)) : '';
const journalName = session => session.title || (session.current ? 'Current Pi session' : date(session.started) || 'Session from Guard audit');
const countLabel = session => `${session.total} Guard decision${session.total === 1 ? '' : 's'}`;
const callKey = value => value && JSON.stringify(value);

function renderCheckpoint() {
  const checkpoint = workshop.checkpoint;
  const notes = element('dl', '', 'notes');
  function note(label, values) {
    if (!values.length) return;
    const content = element('dd');
    if (values.length === 1) content.textContent = values[0];
    else {
      const list = element('ul');
      values.forEach(value => list.append(element('li', value)));
      content.append(list);
    }
    notes.append(element('dt', label), content);
  }
  if (checkpoint.savedAt) note('Last saved', [date(checkpoint.savedAt, fullTime)]);
  if (checkpoint.decision) note('Last decision', [checkpoint.decision]);
  note('Recorded plan', checkpoint.plan);
  note('Recorded questions', checkpoint.questions);
  if (checkpoint.queued) note('Next in queue', [checkpoint.queued]);
  note('Verification', [checkpoint.evidenceStatus]);
  const checkpointNode = byId('checkpoint');
  checkpointNode.replaceChildren(element('h3', checkpoint.task || 'No active task', 'task'), notes);
  if (!checkpoint.evidence.length) return;
  const receipt = element('details', '', 'receipts');
  receipt.open = true;
  receipt.append(element('summary', `Evidence receipts (${checkpoint.evidence.length})`));
  const list = element('ul');
  checkpoint.evidence.forEach(evidence => {
    const item = element('li');
    item.append(element('span', evidence.source === 'ran' ? 'DAVE check' : 'Recorded note'), document.createTextNode(evidence.text));
    list.append(item);
  });
  receipt.append(list);
  checkpointNode.append(receipt);
}

function renderSessions() {
  const list = byId('sessions');
  list.replaceChildren();
  for (const session of workshop.sessions) {
    const item = element('li');
    const choose = button(journalName(session), () => {
      list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      choose.setAttribute('aria-pressed', 'true');
      selectJournal(session);
    }, session.id === journal?.id);
    const when = date(session.updated);
    choose.append(element('span', [session.current ? 'Current' : '', when, countLabel(session)].filter(Boolean).join(' · '), 'subtext'));
    item.append(choose);
    list.append(item);
  }
}

function selectJournal(session, selectedCallKey) {
  journal = session;
  const root = byId('session-detail');
  root.replaceChildren();
  clearReplay();
  if (!session) {
    root.append(element('p', 'No project sessions have been recorded.', 'empty'));
    return;
  }
  const heading = element('div', '', 'session-head');
  heading.append(element('h3', journalName(session)), element('p', session.started ? `Started ${date(session.started, fullTime)}` : 'Start time unavailable', 'session-time'));
  root.append(heading);
  if (!session.calls.length) {
    root.append(element('p', 'No Guard decisions are available for this session.', 'empty'));
    return;
  }
  if (session.calls.length < session.total) {
    root.append(element('p', `Showing the latest ${workshop.callsPerSession} available decisions for this session.`, 'subtext'));
  }
  const list = element('ul', '', 'calls');
  list.setAttribute('aria-label', 'Guard decisions, newest first');
  let selected;
  for (const candidate of [...session.calls].reverse()) {
    const item = element('li');
    const isSelected = selectedCallKey !== undefined && callKey(candidate) === selectedCallKey && !selected;
    const choose = button('', () => {
      list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      choose.setAttribute('aria-pressed', 'true');
      selectCall(candidate);
      byId('gatehouse-heading').focus();
    }, isSelected);
    const description = candidate.text.startsWith(candidate.tool + ' ') ? candidate.text : [candidate.tool, candidate.text].filter(Boolean).join(' ');
    const blocked = candidate.final === 'block';
    choose.append(element('code', description), element('span', `${blocked ? 'Blocked' : 'Allowed'} · ${date(candidate.ts)}`, `outcome ${blocked ? 'blocked' : 'allowed'}`));
    item.append(choose);
    list.append(item);
    if (isSelected) selected = candidate;
  }
  root.append(list);
  if (selected) selectCall(selected);
}

function stopPlayback() {
  clearInterval(playing);
  playing = undefined;
  byId('play').textContent = 'Play replay';
}

function clearReplay() {
  stopPlayback();
  call = undefined;
  walk = undefined;
  byId('gatehouse').hidden = true;
}

function selectCall(candidate) {
  stopPlayback();
  call = candidate;
  walk = story.walkCall(call);
  const verdict = byId('verdict');
  verdict.textContent = walk.headline;
  verdict.className = call.final === 'block' ? 'blocked' : 'allowed';
  const list = byId('gate-list');
  const stateLabel = {dark: 'Skipped', decided: 'Decided', pass: 'Consulted', unknown: 'No record'};
  list.replaceChildren(...walk.stops.map((stop, index) => {
    const item = element('li');
    const choose = button(stop.gate.name, () => { stopPlayback(); selectStep(index); }, false);
    choose.append(element('small', stateLabel[stop.state]));
    item.append(choose);
    return item;
  }));
  byId('gatehouse').hidden = false;
  selectStep(0);
}

function selectStep(index) {
  step = index;
  const stop = walk.stops[index];
  const detail = byId('gate-detail');
  detail.replaceChildren(element('h4', stop.gate.name), ...stop.lines.filter(Boolean).map(line => element('p', line)));
  byId('gate-list').querySelectorAll('button').forEach((node, i) => node.setAttribute('aria-pressed', String(i === index)));
  byId('previous').disabled = index === 0;
  byId('next').disabled = index === walk.stops.length - 1;
  drawGates(byId('gate-art'), walk, step);
}

function playReplay() {
  if (!walk) return;
  if (playing) {
    stopPlayback();
    return;
  }
  const stops = walk.stops.flatMap((stop, index) => stop.state === 'pass' || stop.state === 'decided' ? [index] : []);
  if (!stops.length) return;
  let position = 0;
  selectStep(stops[position]);
  if (stops.length < 2) return;
  byId('play').textContent = 'Pause replay';
  playing = setInterval(() => {
    position++;
    selectStep(stops[position]);
    if (position === stops.length - 1) stopPlayback();
  }, 850);
}

function render(value) {
  const selectedSession = journal?.id;
  const selectedCall = callKey(call);
  workshop = value;
  byId('project').textContent = workshop.project;
  const branch = byId('branch');
  branch.textContent = workshop.branch;
  branch.hidden = !workshop.branch;
  byId('snapshot-time').textContent = `Snapshot ${date(workshop.generated)}`;
  byId('history-note').textContent = workshop.historyLimited
    ? 'Recent sessions and calls shown. Some history falls outside this snapshot.'
    : 'History is based on available local sessions and Guard logs.';
  renderCheckpoint();
  drawBench(byId('bench-art'), Boolean(workshop.checkpoint.task));
  selectJournal(workshop.sessions.find(session => session.id === selectedSession) ?? workshop.sessions[0], selectedCall);
  renderSessions();
  byId('workshop').hidden = false;
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const status = byId('workshop-status');
  try {
    status.textContent = 'Reading the workbench…';
    if (!token) {
      status.textContent = 'Use the complete private link shown by /dave-world in Pi.';
      return;
    }
    const response = await fetch('/api/workshop', {headers: {Authorization: `Bearer ${token}`}, cache: 'no-store'});
    if (response.status === 401) {
      status.textContent = 'This link has expired. Open the current private link from Pi.';
      return;
    }
    if (!response.ok) throw new Error('Snapshot unavailable');
    render(await response.json());
    status.textContent = '';
  } catch {
    status.textContent = 'Could not refresh. Check that DAVE World is still open in Pi.';
  } finally {
    refreshing = false;
  }
}

function syncMotion() {
  if (motion.matches) stopPlayback();
  byId('play').hidden = motion.matches;
}

byId('previous').addEventListener('click', () => { stopPlayback(); selectStep(step - 1); });
byId('next').addEventListener('click', () => { stopPlayback(); selectStep(step + 1); });
byId('play').addEventListener('click', playReplay);
byId('refresh').addEventListener('click', refresh);
motion.addEventListener('change', syncMotion);
onSpritesReady(() => {
  if (workshop) drawBench(byId('bench-art'), Boolean(workshop.checkpoint.task));
  if (walk) drawGates(byId('gate-art'), walk, step);
});
syncMotion();
void refresh();
