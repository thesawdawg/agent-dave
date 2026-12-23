/** The live room: asks for the agents every few seconds, moves people about, and opens what you click. */
import {act, readData} from './key.js';
import {BLOCKS, HALL_TOP, PLACES, WIDTH, drawFace, drawScene} from './room-art.js';

const POLL_MS = 3000;
const FRAME_MS = 60;
const WALK = 70;
const byId = id => document.getElementById(id);
const canvas = byId('scene');
const context = canvas.getContext('2d');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const NAMES = {claude: 'Claude Code', pi: 'Pi', codex: 'Codex', devin: 'Devin'};
const STATES = {working: 'Working', waiting: 'Needs you', idle: 'Idle', error: 'Hit an error', unsure: 'Not sure'};

let data;
let rooms = [];
let cam = 0;
let chosen;
let detailed;
let hover;
let polling = false;
let missed = 0;
/** People by session id: where they stand, and the steps still to walk. area says whether x counts from the rooms or the hall. */
const people = new Map();
const you = {x: 233, y: 206, dir: 'down', step: 0};
const held = new Set();

const roomsWidth = () => Math.max(WIDTH, (rooms.at(-1)?.x ?? 0) + (rooms.at(-1)?.width ?? 0) + 4);
const screenX = person => person.area === 'room' ? person.x - cam : person.x;
const agentById = id => data?.agents.find(agent => agent.id === id);
const seatOf = id => {
  for (const room of rooms) {
    const seat = room.seats.findIndex(agent => agent?.id === id);
    if (seat >= 0) return {room, x: room.x + 34 + seat * 74};
  }
};

/** Give every project a room and every agent a desk. People keep their desk while they stay. */
function layRooms() {
  const kept = new Map(rooms.filter(room => !room.vacant).map(room => [room.id, room]));
  const projects = [...data.projects].sort((a, b) => Number(b.home) - Number(a.home) || (kept.has(b.id) - kept.has(a.id)));
  let x = 4;
  rooms = projects.map(project => {
    const old = kept.get(project.id);
    const here = data.agents.filter(agent => agent.project === project.id);
    const seats = (old?.seats ?? []).map(agent => here.find(one => one.id === agent?.id) ?? null);
    for (const agent of here) if (!seats.some(one => one?.id === agent.id)) {
      const free = seats.indexOf(null);
      if (free < 0) seats.push(agent); else seats[free] = agent;
    }
    while (seats.length > 2 && !seats.at(-1)) seats.pop();
    while (seats.length < 2) seats.push(null);
    // The colour comes from the project, so it stays the same however many rooms there are.
    const room = {id: project.id, name: project.name, paint: parseInt(project.id.slice(0, 6), 16), seats, x, width: seats.length * 74 + 6};
    x += room.width + 4;
    return room;
  });
  while (WIDTH - x >= 150) { rooms.push({vacant: true, seats: [], x, width: 154}); x += 158; }
  if (x < WIDTH) rooms.at(-1).width += WIDTH - x;
  // Two neighbours never share a colour.
  rooms.forEach((room, i) => { if (i && !room.vacant && room.paint % 4 === rooms[i - 1].paint % 4) room.paint++; });
  scrollTo(cam);
}

/** Places to stand at your desk, nearest first. */
const slot = i => ({x: 180 - (i % 4) * 26 - (i > 3 ? 10 : 0), y: i > 3 ? 226 : 186});

/** Send everyone to where their state puts them: your desk when they need you, their own desk otherwise. */
function placePeople(first) {
  for (const id of people.keys()) if (!agentById(id)) people.delete(id);
  const queue = [...people.values()].filter(person => person.slot !== undefined && agentById(person.id).state === 'waiting');
  for (const agent of data.agents) {
    const seat = seatOf(agent.id);
    let person = people.get(agent.id);
    if (!person) {
      person = {id: agent.id, x: 233, y: 262, area: 'hall', dir: 'up', step: 0, path: [], goal: ''};
      people.set(agent.id, person);
    }
    if (agent.state !== 'waiting') person.slot = undefined;
    else if (person.slot === undefined) {
      const taken = new Set(queue.map(one => one.slot));
      const free = [0, 1, 2, 3, 4, 5, 6, 7].find(i => !taken.has(i));
      if (free !== undefined) { person.slot = free; queue.push(person); }
    }
    const goal = person.slot !== undefined ? `slot:${person.slot}` : `seat:${seat.x}`;
    if (goal === person.goal) continue;
    person.goal = goal;
    const {room} = seat;
    const door = room.x + room.width / 2 - 7;
    if (person.slot !== undefined) {
      const at = slot(person.slot);
      person.path = [
        ...(person.area === 'room' ? [{x: person.x, y: 110}, {x: door, y: 124}, {x: door, y: 138, into: 'hall'}] : []),
        {x: at.x, y: 146}, {...at, dir: 'right'},
      ];
    } else {
      const sit = {x: seat.x, y: 84, dir: 'up'};
      person.path = person.area === 'room' ? [{x: seat.x, y: person.y}, sit]
        : [{x: person.x, y: 146}, {door, y: 146}, {door, y: 138, into: 'room'}, {x: door, y: 124}, {x: seat.x, y: 110}, sit];
    }
    if (first || still.matches) arrive(person);
  }
}

function arrive(person) {
  const last = person.path.at(-1);
  if (last) Object.assign(person, {x: last.x, y: last.y, dir: last.dir, step: 0, area: person.slot === undefined ? 'room' : 'hall'});
  person.path = [];
}

function walk(person, seconds, frame) {
  const next = person.path[0];
  if (!next) { person.step = 0; return; }
  // A door is part of the rooms, which scroll, while the hall stays put.
  const goalX = next.x ?? next.door - cam;
  const dx = goalX - person.x;
  const dy = next.y - person.y;
  const distance = Math.hypot(dx, dy);
  const reach = WALK * seconds;
  if (Math.abs(dx) > Math.abs(dy)) person.dir = dx < 0 ? 'left' : 'right';
  else if (dy) person.dir = dy < 0 ? 'up' : 'down';
  person.step = 1 + (frame >> 1) % 2;
  if (distance > reach) { person.x += dx / distance * reach; person.y += dy / distance * reach; return; }
  Object.assign(person, {x: goalX, y: next.y});
  if (next.dir) person.dir = next.dir;
  if (next.into && next.into !== person.area) { person.x += next.into === 'hall' ? -cam : cam; person.area = next.into; }
  person.path.shift();
}

/** Can your feet stand here? x is a screen position. Rooms are entered through their doors. */
function canStand(x, y) {
  if (x < 6 || x > WIDTH - 6 || y > 264 || y < 116) return false;
  if (y > HALL_TOP + 4) return !BLOCKS.some(([bx, by, w, h]) => x > bx && x < bx + w && y > by && y < by + h);
  const room = rooms.find(one => x + cam > one.x + 7 && x + cam < one.x + one.width - 7);
  if (!room) return false;
  return y < 149 || Math.abs(x + cam - room.x - room.width / 2) < 14;
}

function moveYou(seconds, frame) {
  const dx = Number(held.has('ArrowRight')) - Number(held.has('ArrowLeft'));
  const dy = Number(held.has('ArrowDown')) - Number(held.has('ArrowUp'));
  if (!dx && !dy) { you.step = 0; return; }
  you.dir = dx ? dx < 0 ? 'left' : 'right' : dy < 0 ? 'up' : 'down';
  you.step = 1 + (frame >> 1) % 2;
  const reach = 90 * seconds;
  // Near the edge the rooms scroll. Inside a room you move with them; in the hall you walk on the spot.
  const edge = dx < 0 ? you.x < 50 : you.x > WIDTH - 64;
  if (dx && edge) {
    const before = cam;
    scrollTo(cam + dx * reach);
    if (cam !== before) { if (!canStand(you.x + 7, you.y + 20)) scrollTo(before); return; }
  }
  if (dx && canStand(you.x + 7 + dx * reach, you.y + 20)) you.x += dx * reach;
  if (dy && canStand(you.x + 7, you.y + 20 + dy * reach)) you.y += dy * reach;
}

function scrollTo(x) {
  const most = roomsWidth() - WIDTH;
  cam = Math.max(0, Math.min(most, x));
  byId('left').hidden = cam <= 0;
  byId('right').hidden = cam >= most;
}
/** Scroll with the buttons or wheel. If you are inside a room, you walk back to the hall so no wall lands on you. */
function lookAlong(distance) {
  const before = cam;
  scrollTo(cam + distance);
  if (cam !== before && you.y + 20 <= HALL_TOP + 4) Object.assign(you, {x: 233, y: 206});
}

/** The person or place at a point of the picture, or the nearest one to your feet. */
function whatIsAt(x, y) {
  for (const person of [...people.values()].sort((a, b) => b.y - a.y)) {
    const left = screenX(person);
    if (x > left - 12 && x < left + 26 && y > person.y - 18 && y < person.y + 44) return {agent: person.id};
  }
  const place = PLACES.find(({spot: [px, py, w, h]}) => x > px && x < px + w && y > py && y < py + h);
  return place && {place};
}
function whoIsNear() {
  let best = 30;
  let found;
  const near = (x, y, thing) => { const far = Math.hypot(x - you.x, y - you.y); if (far < best) { best = far; found = thing; } };
  for (const person of people.values()) if ((person.area === 'room') === (you.y + 20 <= HALL_TOP + 4)) near(screenX(person), person.y + (person.area === 'room' ? 16 : 0), {agent: person.id});
  for (const place of PLACES) near(place.x - 7, place.box[1] + place.box[3] - 16, {place});
  return found;
}
function use(thing) {
  if (thing?.agent) openTalk(thing.agent);
  else if (thing?.place) location.href = thing.place.href;
}

const ago = iso => {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 0)) return '';
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `for ${minutes} min` : minutes < 1440 ? `for ${Math.floor(minutes / 60)} h` : `for ${Math.floor(minutes / 1440)} d`;
};
const harnessName = agent => NAMES[agent.harness] ?? agent.harness;
const projectOf = agent => data.projects.find(project => project.id === agent.project);
const stateText = agent => [STATES[agent.state], agent.since && ago(agent.since)].filter(Boolean).join(', ');

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

const LINES = {
  waiting: () => 'I need your answer before I can go on.',
  working: agent => `I'm ${agent.doing || 'working'} in ${projectOf(agent).name}.`,
  idle: agent => `Nothing to do right now. ${agent.attach ? 'Send me a message.' : 'Give me something in my terminal.'}`,
  error: () => 'Something went wrong. Please take a look at my terminal.',
  unsure: () => "I've gone quiet, so World can't tell what I'm doing.",
};

/** Which request the buttons belong to, when it appeared here, and whether an action is on its way. */
let shown = {id: '', ref: '', at: 0};
let busy = false;
const SETTLE_MS = 1200;

/** Change text only when it differs, so a selection or scroll position survives the regular updates. */
function setText(id, text) {
  if (byId(id).textContent !== text) byId(id).textContent = text;
}

function renderTalk() {
  const agent = agentById(chosen);
  byId('talk').hidden = !agent;
  if (!agent) { chosen = undefined; shown = {id: '', ref: '', at: 0}; return; }
  const {prompt} = agent;
  const ref = prompt?.ref ?? '';
  if (shown.id !== agent.id) {
    showMessageBox(false);
    byId('line').value = '';
    setText('result', '');
    shown = {id: agent.id, ref, at: 0};
  } else if (shown.ref !== ref) {
    // The request changed under your hands. Pause the buttons so a click meant for the old one does nothing.
    if (ref) {
      setText('result', 'This is a new request.');
      setTimeout(renderButtons, SETTLE_MS + 50);
    }
    shown = {id: agent.id, ref, at: Date.now()};
    byId('action').scrollTop = 0;
  }
  setText('talk-name', agent.nick.toUpperCase());
  setText('says', LINES[agent.state](agent));
  const request = prompt?.text || agent.action;
  byId('action').hidden = !request;
  setText('action', request);
  drawFace(byId('face'), agent.harness, agent.state);
  renderButtons();
}

function renderButtons() {
  const agent = agentById(chosen);
  if (!agent) return;
  const {prompt, state} = agent;
  const code = byId('action');
  const unread = code.scrollTop + code.clientHeight < code.scrollHeight - 4;
  const settling = Date.now() - shown.at < SETTLE_MS;
  byId('allow').hidden = !prompt?.allow;
  byId('allow').disabled = busy || settling || unread;
  byId('deny').hidden = !prompt?.deny;
  byId('deny').disabled = busy || settling;
  byId('open').hidden = !agent.attach;
  byId('open').disabled = busy;
  byId('write').hidden = !agent.attach || state === 'waiting';
  if (state === 'waiting' && !byId('message').hidden) showMessageBox(false);
  byId('message').querySelector('button').disabled = busy;
  setText('help', !agent.attach ? 'World can only watch this one, because it was not started by manager-dave.'
    : prompt?.allow && unread ? 'Scroll to the end of the request to allow it.'
    : prompt?.why ?? '');
}

function showMessageBox(open) {
  byId('message').hidden = !open;
  byId('write').setAttribute('aria-expanded', String(open));
}

/** Do one thing to the agent in the dialogue, for the request that is on screen now. */
async function doIt(request, before) {
  const agent = agentById(chosen);
  if (!agent || busy) return false;
  busy = true;
  setText('result', before);
  renderButtons();
  const {ok, message} = await act({...request, session: agent.id});
  busy = false;
  if (chosen === agent.id) {
    setText('result', message);
    renderButtons();
    // The button just used may be gone or disabled, which would drop the keyboard back to the top of the page.
    if (document.activeElement === document.body) byId('talk-name').focus();
  }
  setTimeout(poll, 400);
  return ok;
}

function renderFacts() {
  const agent = agentById(detailed);
  byId('panel').hidden = !agent;
  if (!agent) { detailed = undefined; return; }
  byId('panel-name').textContent = agent.nick.toUpperCase();
  const project = projectOf(agent);
  const facts = [['State', stateText(agent)], ['Agent', harnessName(agent)], ['Session', agent.title], ['Project', project.name], ['Branch', project.branch], ['Doing', agent.doing]];
  byId('facts').replaceChildren(...facts.filter(([, value]) => value).flatMap(([name, value]) => [element('dt', name), element('dd', value)]));
}

/** The task and Guard log come from the journal's own data, which covers the project World was opened from. */
async function renderRecords(agent) {
  const box = byId('records');
  if (!projectOf(agent).home) {
    box.replaceChildren(element('p', 'The task and Guard log are only available for the project of the Pi session running World.'));
    return;
  }
  box.replaceChildren(element('p', 'Reading the task and log…'));
  try {
    const {checkpoint, sessions} = await readData('workshop');
    if (detailed !== agent.id) return;
    const calls = sessions.find(session => session.id === agent.id)?.calls.slice(-5).reverse() ?? [];
    const list = element('ul');
    list.append(...calls.map(call => element('li', `${call.final === 'allow' ? 'Allowed' : 'Blocked'}: ${call.text || call.tool}`)));
    const more = element('a', 'Open the save point and log');
    more.href = '/journal';
    box.replaceChildren(
      element('h3', 'Task on this project'), element('p', checkpoint.task || 'No active task'),
      element('h3', 'Last Guard decisions'), calls.length ? list : element('p', 'None recorded for this session.'), more,
    );
  } catch { if (detailed === agent.id) box.replaceChildren(element('p', 'The task and log could not be read.')); }
}

let returnTo;
function openTalk(id) {
  if (!agentById(id)) return;
  if (!chosen) returnTo = document.activeElement;
  if (detailed && detailed !== id) { detailed = undefined; renderFacts(); }
  chosen = id;
  held.clear();
  const seat = seatOf(id);
  if (people.get(id)?.area === 'room' && (seat.x - cam < 30 || seat.x - cam > WIDTH - 44)) lookAlong(seat.x - cam - WIDTH / 2);
  renderTalk();
  byId('talk-name').focus();
}
function closeTalk() {
  chosen = undefined;
  detailed = undefined;
  renderTalk();
  renderFacts();
  // The list may have been redrawn since, so find the same button again.
  const id = returnTo?.dataset?.id;
  (id ? [...byId('list').querySelectorAll('button')].find(button => button.dataset.id === id) : returnTo?.isConnected && returnTo !== document.body ? returnTo : canvas)?.focus();
}

let listed = '';
function renderList() {
  const groups = data.projects.map(project => [project, data.agents.filter(agent => agent.project === project.id)]).filter(([, agents]) => agents.length);
  const shape = JSON.stringify(groups.map(([project, agents]) => [project.name, project.branch, agents.map(agent => [agent.id, stateText(agent), agent.doing, agent.title])]));
  if (shape === listed) return;
  listed = shape;
  const focused = document.activeElement?.dataset?.id;
  byId('list').replaceChildren(...groups.map(([project, agents]) => {
    const group = element('section');
    const items = element('ul');
    items.append(...agents.map(agent => {
      const button = element('button');
      button.type = 'button';
      button.dataset.id = agent.id;
      button.append(
        element('span', `${agent.nick} · ${harnessName(agent)}`),
        element('span', stateText(agent) + (agent.doing ? `, ${agent.doing}` : ''), `state ${agent.state}`),
        element('small', agent.title),
      );
      button.addEventListener('click', () => openTalk(agent.id));
      const item = element('li');
      item.append(button);
      return item;
    }));
    group.append(element('h3', project.branch ? `${project.name} (${project.branch})` : project.name), items);
    return group;
  }));
  if (focused) [...byId('list').querySelectorAll('button')].find(button => button.dataset.id === focused)?.focus();
}

async function poll() {
  if (polling || document.hidden) return;
  polling = true;
  const status = byId('status');
  try {
    const first = !data;
    data = await readData('room');
    missed = 0;
    layRooms();
    placePeople(first);
    renderList();
    renderTalk();
    renderFacts();
    const waiting = data.agents.filter(agent => agent.state === 'waiting');
    document.title = waiting.length ? `(${waiting.length}) DAVE World` : 'DAVE World';
    byId('note').textContent = data.note;
    // Read out only when it changes, so a screen reader is not interrupted every few seconds.
    const news = waiting.length ? `${waiting.map(agent => agent.nick).join(', ')} ${waiting.length === 1 ? 'needs' : 'need'} you.` : '';
    if (status.textContent !== news) status.textContent = news;
  } catch (error) {
    status.textContent = error.status === 401 ? 'This link has expired. Run /dave world in Pi for a new one.'
      : error.status ? 'World could not read the agents. Trying again.'
      // Another Pi session may be taking over, which takes a few seconds.
      : ++missed < 6 ? 'Lost touch with World. Trying again…'
      : 'World has closed, so this picture is no longer live. It closes when the last Pi session ends, or after an hour without work. Run /dave world in Pi to open it again.';
  } finally { polling = false; }
}

const LIGHT = 'dave-world-light';
function isNight() {
  const choice = byId('light').value;
  const hour = new Date().getHours();
  return choice === 'clock' ? hour < 7 || hour >= 18 : choice === 'night';
}
function counts() {
  const many = state => data.agents.filter(agent => agent.state === state).length;
  return [
    [many('waiting'), `NEED${many('waiting') === 1 ? 'S' : ''} YOU`, 'Y'], [many('working'), 'WORKING', 'L'],
    [many('error'), many('error') === 1 ? 'ERROR' : 'ERRORS', 'O'], [many('idle'), 'IDLE', 'A'], [many('unsure'), 'UNSURE', 'A'],
  ].filter(([count]) => count).map(([count, word, tone]) => [`${count} ${word}`, {Y: '#ffcd75', L: '#a7f070', O: '#ef7d57', A: '#94b0c2'}[tone]]);
}

let last = 0;
let frame = 0;
function tick(now) {
  requestAnimationFrame(tick);
  if (!data || now - last < FRAME_MS) return;
  const seconds = Math.min(.1, (now - last) / 1000);
  last = now;
  frame++;
  for (const person of people.values()) walk(person, seconds, frame);
  moveYou(seconds, frame);
  const near = held.size || document.activeElement === canvas ? whoIsNear() : undefined;
  const pointed = hover?.agent ?? chosen;
  drawScene(context, {
    rooms, cam, you: {...you, step: still.matches ? 0 : you.step}, night: isNight(), beat: still.matches ? 1 : frame >> 3, counts: counts(),
    hint: near ? near.agent ? 'ENTER: TALK' : 'ENTER: OPEN' : '',
    people: [...people.values()].map(person => {
      const agent = agentById(person.id);
      const seated = person.area === 'room' && !person.path.length;
      return {
        nick: agent.nick, harness: agent.harness, state: agent.state, label: agent.state === 'working' ? agent.doing : {error: 'error', idle: 'idle', unsure: 'unsure', waiting: 'waiting'}[agent.state],
        x: screenX(person) + (seated && agent.state === 'idle' ? -15 : 0), y: person.y + (seated && agent.state === 'idle' ? 2 : 0),
        dir: seated && agent.state !== 'working' ? 'down' : person.dir, step: person.step, moving: person.path.length > 0, seated, chosen: person.id === pointed,
      };
    }),
  });
}

const pointAt = event => {
  const box = canvas.getBoundingClientRect();
  return whatIsAt((event.clientX - box.left) * canvas.width / box.width, (event.clientY - box.top) * canvas.height / box.height);
};
canvas.addEventListener('pointermove', event => { hover = pointAt(event); canvas.classList.toggle('over', Boolean(hover)); });
canvas.addEventListener('pointerleave', () => { hover = undefined; });
canvas.addEventListener('click', event => use(pointAt(event)));
canvas.addEventListener('wheel', event => {
  if (roomsWidth() > WIDTH && event.deltaX) { event.preventDefault(); lookAlong(event.deltaX / 3); }
}, {passive: false});
canvas.addEventListener('keydown', event => {
  if (event.key.startsWith('Arrow')) { event.preventDefault(); held.add(event.key); }
  else if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); use(whoIsNear()); }
});
canvas.addEventListener('keyup', event => held.delete(event.key));
canvas.addEventListener('blur', () => held.clear());
document.addEventListener('keydown', event => { if (event.key === 'Escape' && (chosen || detailed)) closeTalk(); });
byId('left').addEventListener('click', () => lookAlong(-158));
byId('right').addEventListener('click', () => lookAlong(158));
byId('bye').addEventListener('click', closeTalk);
byId('allow').addEventListener('click', () => { void doIt({action: 'answer', choice: 'once', ref: shown.ref}, 'Allowing…'); });
byId('deny').addEventListener('click', () => { void doIt({action: 'answer', choice: 'deny', ref: shown.ref}, 'Denying…'); });
byId('open').addEventListener('click', () => { void doIt({action: 'terminal'}, 'Opening its terminal…'); });
byId('write').addEventListener('click', () => {
  showMessageBox(byId('message').hidden);
  if (!byId('message').hidden) byId('line').focus();
});
byId('message').addEventListener('submit', async event => {
  event.preventDefault();
  if (await doIt({action: 'message', text: byId('line').value}, 'Sending…')) byId('line').value = '';
});
byId('action').addEventListener('scroll', renderButtons);
addEventListener('resize', renderButtons);
byId('more').addEventListener('click', () => {
  const agent = agentById(chosen);
  if (!agent) return;
  detailed = agent.id;
  renderFacts();
  byId('panel-name').focus();
  void renderRecords(agent);
});
byId('panel-close').addEventListener('click', () => { detailed = undefined; renderFacts(); if (chosen) byId('more').focus(); });
byId('light').value = localStorage.getItem(LIGHT) ?? 'clock';
byId('light').addEventListener('change', event => localStorage.setItem(LIGHT, event.target.value));
document.addEventListener('visibilitychange', () => { void poll(); });
setInterval(poll, POLL_MS);
await document.fonts.load("8px 'Press Start'").catch(() => undefined);
await poll();
requestAnimationFrame(tick);
