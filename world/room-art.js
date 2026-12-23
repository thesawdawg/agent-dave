/** Everything DAVE World draws. Pictures only: where people are and what they do is decided in room.js. */
export const WIDTH = 480;
export const HEIGHT = 270;
export const HALL_TOP = 156;
const P = {K: '#1a1c2c', V: '#5d275d', R: '#b13e53', O: '#ef7d57', Y: '#ffcd75', L: '#a7f070', G: '#38b764', T: '#257179', N: '#29366f', B: '#3b5dc9', S: '#41a6f6', C: '#73eff7', W: '#f4f4f4', A: '#94b0c2', D: '#566c86', E: '#333c57'};
const PAINTS = [['#4a6b57', '#5b8067', '#b98a5e', '#a97a50'], ['#44507f', '#5564a0', '#8b93ad', '#7b839d'], ['#70466b', '#8a5a84', '#b77f62', '#a87055'], ['#7a5a3a', '#94714b', '#9aa384', '#8a9375']];
const VACANT = ['#35394f', '#3d425b', '#565b70', '#4e5368'];
const KITS = {claude: {h: 'O', d: 'R', b: '#c65a3c'}, pi: {h: 'T', d: 'N', b: 'S'}, codex: {h: 'A', d: 'D', b: 'W'}, devin: {h: 'V', d: 'K', b: 'G'}, you: {h: 'N', d: 'K', b: 'B'}};
export const TONES = {working: 'L', waiting: 'Y', error: 'O', idle: 'A', unsure: 'A'};

let X;
const r = (x, y, w, h, k) => { X.fillStyle = P[k] ?? k; X.fillRect(Math.round(x), Math.round(y), w, h); };
function t(text, x, y, k = 'W', align = 'left', shadow = true) {
  X.font = "8px 'Press Start'";
  X.textBaseline = 'top';
  X.textAlign = align;
  if (shadow) { X.fillStyle = P.K; X.fillText(text, x + 1, y + 1); }
  X.fillStyle = P[k] ?? k;
  X.fillText(text, x, y);
}

const PAD = 8;
const stamps = new Map();
/** Draw something once, with a dark outline round it, and copy the finished picture from then on. */
function stamp(key, x, y, w, h, paint, {outline = true, flip = false} = {}) {
  let done = stamps.get(key);
  if (!done) {
    if (stamps.size > 400) stamps.clear();
    const before = X;
    const canvas = () => new OffscreenCanvas(w + 2 * PAD, h + 2 * PAD);
    const plain = canvas();
    X = plain.getContext('2d');
    X.translate(PAD, PAD);
    paint();
    done = plain;
    if (outline) {
      const shape = canvas();
      const ink = shape.getContext('2d');
      ink.drawImage(plain, 0, 0);
      ink.globalCompositeOperation = 'source-in';
      ink.fillStyle = P.K;
      ink.fillRect(0, 0, shape.width, shape.height);
      done = canvas();
      const both = done.getContext('2d');
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) both.drawImage(shape, a, b);
      both.drawImage(plain, 0, 0);
    }
    X = before;
    stamps.set(key, done);
  }
  const left = Math.round(x) - PAD;
  const top = Math.round(y) - PAD;
  if (!flip) { X.drawImage(done, left, top); return; }
  X.save();
  X.translate(left + done.width, top);
  X.scale(-1, 1);
  X.drawImage(done, 0, 0);
  X.restore();
}

/** One person, 14 by 20. dir is down, up, left or right. step 1 and 2 are the walking frames. */
function person(x, y, kind, {dir = 'down', arms = false, dim = false, step = 0} = {}) {
  const kit = KITS[kind] ?? KITS.codex;
  const side = dir === 'left' || dir === 'right';
  const view = side ? 'side' : dir;
  r(x - 1, y + 19, 16, 3, '#00000044');
  stamp(`person:${kind}:${view}:${arms}:${dim}:${step}`, x, y, 14, 20, () => {
    r(3, 16, 3, step === 1 ? 2 : 4, 'K'); r(8, 16, 3, step === 2 ? 2 : 4, 'K');
    r(2, 9, 10, 8, kit.b); r(2, 14, 10, 2, kit.d);
    if (kind === 'pi') {
      r(2, 1, 10, 8, 'A'); r(2, 7, 10, 2, 'D'); r(6, -3, 2, 4, 'D'); r(6, -4, 2, 2, dim ? 'D' : 'C');
      if (view === 'down') { r(3, 3, 8, 3, 'K'); r(4, 4, 2, 1, 'C'); r(8, 4, 2, 1, 'C'); }
      else if (side) { r(6, 3, 6, 3, 'K'); r(9, 4, 2, 1, 'C'); }
      else r(4, 3, 6, 3, 'D');
    } else {
      r(2, 0, 10, 9, kit.h); r(1, 3, 12, 3, kit.h); r(2, 0, 10, 2, kind === 'claude' ? 'Y' : kit.d);
      if (view === 'down') { r(3, 4, 8, 5, '#f2c9a0'); r(4, 5, 2, 2, 'K'); r(8, 5, 2, 2, 'K'); }
      else if (side) { r(7, 4, 5, 5, '#f2c9a0'); r(9, 5, 2, 2, 'K'); }
      else r(3, 5, 8, 3, kit.d);
    }
    if (arms) { r(0, 4, 2, 7, kit.b); r(12, 4, 2, 7, kit.b); }
    else if (side) r(8, 11, 7, 3, kit.b);
    else { r(0, 9, 2, 6, kit.b); r(12, 9, 2, 6, kit.b); }
  }, {flip: dir === 'left'});
}

function bubble(x, y, text, k = 'W') {
  const w = text.length * 8 + 7;
  stamp(`bubble:${w}:${k}`, x, y, w, 17, () => { r(0, 0, w, 13, k); r(w / 2 - 2, 13, 4, 2, k); r(w / 2 - 1, 15, 2, 2, k); });
  t(text, x + 4, y + 3, 'K', 'left', false);
}

function tag(name, under, x, y, k) {
  const w = name.length * 8 + 4;
  r(x - w / 2, y, w, 11, '#1a1c2ccc');
  t(name, x, y + 2, 'W', 'center', false);
  if (under) t(under, x, y + 13, k, 'center');
}

const SCREENS = {waiting: '#7a5c1e', error: 'R', idle: 'E', unsure: 'E'};
function desk(x, y, state, beat) {
  r(x + 1, y + 24, 60, 3, '#00000044');
  stamp('desk', x, y, 62, 31, () => {
    r(0, 14, 62, 8, '#a8704a'); r(0, 14, 62, 2, '#cf9566'); r(2, 22, 5, 9, '#6b4433'); r(55, 22, 5, 9, '#6b4433');
    r(5, 10, 6, 5, 'W'); r(50, 7, 7, 8, 'R'); r(51, 8, 5, 1, 'Y');
  });
  stamp(`screen:${state}`, x + 18, y - 5, 26, 20, () => { r(0, 0, 26, 17, 'E'); r(2, 2, 22, 12, SCREENS[state] ?? 'K'); r(10, 17, 6, 3, 'D'); });
  // Lines of code move up while someone is working.
  if (state === 'working') for (let i = 0; i < 3; i++) {
    const n = i + beat;
    r(x + 22 + (n * 3) % 5, y - 1 + i * 3, 6 + (n * 5) % 9, 1, 'LCY'[n % 3]);
  }
  if (state === 'waiting') for (let i = 0; i < 3; i++) r(x + 26 + i * 5, y + 2, 3, 3, 'Y');
  if (state === 'error') for (let i = 0; i < 3; i++) r(x + 24 + i * 6, y + 2, 3, 3, 'W');
  if (state === 'idle' || state === 'unsure') r(x + 26, y + 3, 12, 1, 'D');
}

function roomBackground(room, x) {
  const paint = room.vacant ? VACANT : PAINTS[room.paint % PAINTS.length];
  const w = room.width;
  stamp(`room:${paint[0]}:${w}`, x, 22, w, 140, () => {
    r(0, 2, w, 36, paint[0]);
    for (let a = 0; a < w; a += 12) r(a, 2, Math.min(6, w - a), 36, paint[1]);
    r(0, 34, w, 4, 'K');
    for (let y = 38; y < 130; y += 8) {
      for (let a = 0; a < w; a += 22) r(a, y, Math.min(22, w - a), 8, (a / 22 + (y - 38) / 8) & 1 ? paint[2] : paint[3]);
      r(0, y, w, 1, '#00000018');
    }
    r(-2, 0, 2, 134, 'K'); r(w, 0, 2, 134, 'K'); r(0, 130, w, 4, 'K');
    const door = w / 2 - 19;
    r(door, 130, 38, 8, paint[2]); r(door - 2, 128, 2, 10, 'K'); r(door + 38, 128, 2, 10, 'K');
  }, {outline: false});
  if (room.vacant) return;
  for (const px of [4, w - 14]) stamp('plant', x + px, 42, 12, 18, () => { r(2, 9, 8, 7, '#a35436'); r(0, 2, 5, 7, 'G'); r(6, 0, 5, 9, 'G'); r(3, -2, 4, 9, 'L'); });
}

/** Things in the hall. box is what blocks your feet, spot is where a click or a visit counts. */
export const PLACES = [
  {id: 'tasks', name: 'TASKS', href: '/journal', x: 360, y: 220, box: [326, 198, 68, 20], spot: [328, 180, 64, 48]},
  {id: 'gate', name: 'GATEHOUSE', href: '/journal#journal-heading', x: 427, y: 240, box: [404, 204, 46, 34], spot: [404, 184, 46, 64]},
  {id: 'log', name: 'LOG', href: '/journal#journal-heading', x: 31, y: 240, box: [16, 214, 30, 24], spot: [18, 194, 28, 54]},
];
export const BLOCKS = [[190, 228, 102, 26], [50, 224, 50, 14], ...PLACES.map(place => place.box)];

function hallBackground() {
  stamp('hall', 0, HALL_TOP, WIDTH, HEIGHT - HALL_TOP, () => {
    for (let y = 0; y < 114; y += 10) for (let x = 0; x < WIDTH; x += 20) r(x, y, 20, 10, (x + 2 * y) / 20 & 1 ? '#5c6480' : '#535b76');
    for (let y = 6; y < 114; y++) r(170, y, 140, 1, y % 6 < 3 ? '#7a2f45' : '#8a3850');
    r(170, 6, 140, 2, 'Y'); r(170, 110, 140, 2, 'Y');
  }, {outline: false});
}

const FURNITURE = [
  [250, () => {
    r(196, 250, 90, 4, '#00000055');
    stamp('yours', 196, 226, 90, 24, () => { r(0, 0, 90, 12, '#c98d58'); r(0, 0, 90, 3, '#e8b27c'); r(2, 12, 86, 12, '#8a5a3c'); r(18, 15, 54, 7, '#6b4433'); });
    stamp('yours-top', 202, 215, 70, 14, () => { r(0, 6, 12, 7, 'W'); r(2, 8, 8, 1, 'D'); r(2, 10, 6, 1, 'D'); r(60, 3, 3, 10, 'D'); r(54, 0, 14, 5, 'Y'); });
  }],
  [216, () => stamp('tasks', 330, 182, 60, 34, () => {
    r(0, 0, 60, 34, '#6b4433'); r(2, 2, 56, 30, '#d6b88a');
    for (const [a, b, k] of [[6, 5, 'Y'], [20, 5, 'C'], [34, 5, 'W'], [10, 17, 'W'], [26, 17, 'L'], [42, 18, 'O']]) r(a, b, 10, 9, k);
  })],
  [236, () => stamp('gate', 406, 186, 42, 50, () => { r(4, 4, 34, 46, '#8a5a3c'); r(7, 7, 28, 43, '#5a3a2c'); r(28, 28, 3, 3, 'Y'); r(0, 0, 42, 5, 'D'); })],
  [236, () => stamp('log', 20, 196, 22, 40, () => { r(0, 0, 22, 40, 'S'); r(2, 2, 18, 16, 'C'); r(4, 22, 6, 8, 'K'); })],
  [234, () => stamp('sofa', 54, 214, 44, 20, () => { r(2, 8, 40, 12, 'V'); r(0, 0, 44, 10, '#7d3a7d'); })],
];

const lightSheet = new OffscreenCanvas(WIDTH, HEIGHT);
/** Everything goes dark except pools of light round lamps and busy screens. */
function nightfall(lights) {
  const z = lightSheet.getContext('2d');
  z.globalCompositeOperation = 'source-over';
  z.clearRect(0, 0, WIDTH, HEIGHT);
  z.fillStyle = '#0b1038c8';
  z.fillRect(0, 19, WIDTH, HEIGHT - 19);
  z.globalCompositeOperation = 'destination-out';
  const pool = (c, x, y, size, colour) => {
    const g = c.createRadialGradient(x, y, 2, x, y, size);
    g.addColorStop(0, colour);
    g.addColorStop(1, `${colour.slice(0, 7)}00`);
    c.fillStyle = g;
    c.fillRect(x - size, y - size, 2 * size, 2 * size);
  };
  for (const [x, y, size] of lights) pool(z, x, y, size, '#000000ff');
  X.drawImage(lightSheet, 0, 0);
  for (const [x, y, size, colour] of lights) if (colour) pool(X, x, y, size * .65, colour);
}

const GLOW = {working: '#73eff744', waiting: '#ffcd7533', error: '#ff405566'};

/**
 * Draw one frame.
 * scene: {rooms, cam, people, you, night, beat, hint, counts}. people carry screen positions already.
 */
export function drawScene(context, scene) {
  X = context;
  X.imageSmoothingEnabled = false;
  const {rooms, cam, people, you, night, beat} = scene;
  r(0, 0, WIDTH, HEIGHT, '#2a2438');
  hallBackground();
  const seen = rooms.filter(room => room.x - cam < WIDTH && room.x + room.width - cam > 0);
  for (const room of seen) roomBackground(room, room.x - cam);

  const things = FURNITURE.map(([base, paint]) => [base, paint]);
  const lights = [[241, 222, 72, '#ffcd7544'], [360, 198, 30], [31, 206, 24], [427, 210, 24]];
  for (const room of seen) room.seats.forEach((agent, i) => {
    const x = room.x - cam + 8 + i * 74;
    things.push([97, () => {
      desk(x, 66, agent?.state, beat);
      if (agent?.state === 'idle') stamp('beanbag', x + 4, 98, 45, 18, () => { r(2, 4, 40, 8, 'B'); r(0, 0, 5, 14, 'N'); r(40, 0, 5, 14, 'N'); });
      else stamp('chair', x + 25, 99, 16, 12, () => { r(0, 0, 16, 8, 'V'); r(6, 8, 4, 4, 'D'); });
    }]);
    if (agent) lights.push([x + 31, 78, agent.state === 'idle' || agent.state === 'unsure' ? 22 : 48, GLOW[agent.state]]);
  });
  for (const one of people) {
    things.push([one.y + 20, () => person(one.x, one.y, one.harness, {dir: one.dir, step: one.step, arms: one.state === 'error' && !one.moving, dim: one.state === 'idle'})]);
    if (one.state === 'waiting') lights.push([one.x + 7, one.y + 8, 40]);
  }
  things.push([you.y + 20, () => person(you.x, you.y, 'you', {dir: you.dir, step: you.step})]);
  lights.push([you.x + 7, you.y + 8, 26]);
  things.sort((a, b) => a[0] - b[0]).forEach(([, paint]) => paint());
  if (night) nightfall(lights);

  // Words go on last, so they stay readable at night.
  for (const room of seen) {
    const letters = Math.max(4, Math.floor(room.width / 8) - 4);
    const name = room.vacant ? 'FREE' : room.name.length > letters ? `${room.name.slice(0, letters - 1)}…` : room.name;
    const w = name.length * 8 + 10;
    const x = Math.round(room.x - cam + room.width / 2);
    r(x - w / 2 - 1, 26, w + 2, 15, 'K'); r(x - w / 2, 27, w, 13, '#6b4433'); r(x - w / 2 + 1, 28, w - 2, 11, '#8a5a3c');
    t(name, x, 30, room.vacant ? 'A' : 'W', 'center');
  }
  t('YOU', 241, 241, 'Y', 'center');
  for (const place of PLACES) t(place.name, place.x, place.y, 'W', 'center');
  for (const one of people) {
    const x = one.x + 7;
    if (one.x < -30 || one.x > WIDTH + 16) continue;
    if (one.seated) tag(one.nick, one.label, one.state === 'idle' ? x + 15 : x, one.state === 'idle' ? 117 : 113, TONES[one.state]);
    else tag(one.nick, '', x, one.y + 22, 'W');
    if (one.state === 'waiting') bubble(x - 8, one.y - 20 - (beat % 4 === 0 ? 1 : 0), '!', 'Y');
    if (one.state === 'error' && one.seated) bubble(x - 12, 60, '?!', 'O');
    if (one.state === 'unsure' && one.seated) bubble(x - 8, 62, '?', 'A');
    if (one.state === 'idle' && one.seated) { t('z', x + 12, 80 - beat % 3, 'W'); t('Z', x + 19, 71 - beat % 3, 'W'); }
    if (one.chosen) { const y = one.y - (one.state === 'working' || one.state === 'idle' ? 12 : 27); r(x - 3, y, 7, 2, 'W'); r(x - 2, y + 2, 5, 2, 'W'); r(x - 1, y + 4, 3, 2, 'W'); }
  }
  if (scene.hint) {
    const w = scene.hint.length * 8 + 6;
    const x = Math.min(WIDTH - w - 2, Math.max(2, you.x + 7 - w / 2));
    r(x, you.y - 16, w, 12, 'Y');
    t(scene.hint, x + 3, you.y - 14, 'K', 'left', false);
  }
  r(0, 0, WIDTH, 18, 'K'); r(0, 18, WIDTH, 1, 'E');
  let x = 6;
  for (const [text, k] of scene.counts) { r(x, 6, 6, 6, k); t(text, x + 9, 5, k); x += text.length * 8 + 17; }
}

/** The close-up in the dialogue box. */
export function drawFace(canvas, harness, state) {
  X = canvas.getContext('2d');
  X.imageSmoothingEnabled = false;
  X.clearRect(0, 0, canvas.width, canvas.height);
  person(5, 6, harness, {arms: state === 'error', dim: state === 'idle'});
}
