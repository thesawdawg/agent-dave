#!/usr/bin/env node
// Draws the sprite sheet for `/dave world` (world/assets/sprites.png) and its index (world/atlas.js).
// All of it is original art made here, in the SWEETIE-16 palette (by GrafxKid, CC0). No dependencies: the PNG is written by hand.
// Run:  node scripts/make-world-sprites.mjs        (the output is committed; you only run this to change the art)
// To bring in a CC0 pack instead, replace sprites.png with a sheet of 16x16 cells and keep the names in atlas.js in step.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PALETTE = {
  K: '#1a1c2c', V: '#5d275d', R: '#b13e53', O: '#ef7d57', Y: '#ffcd75', L: '#a7f070', G: '#38b764', T: '#257179',
  N: '#29366f', B: '#3b5dc9', S: '#41a6f6', C: '#73eff7', W: '#f4f4f4', A: '#94b0c2', D: '#566c86', E: '#333c57',
  M: '#b5835a', m: '#7a4a2a',
};
const rgba = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
const CELL = 16, COLS = 16;

/** Small deterministic noise so tiles have texture and the sheet is the same every run. */
let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

const sprites = []; // { name, px: Uint8Array(CELL*CELL*4) }
function sprite(name, draw) {
  const px = new Uint8Array(CELL * CELL * 4);
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= CELL || y >= CELL || !c || c === '.') return; px.set(rgba(PALETTE[c]), (y * CELL + x) * 4); };
  const rect = (x, y, w, h, c) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) put(x + i, y + j, c); };
  const grid = (rows, ox = 0, oy = 0) => rows.forEach((row, j) => [...row].forEach((c, i) => put(ox + i, oy + j, c)));
  draw({ put, rect, grid });
  sprites.push({ name, px });
}

// ---------- town tiles ----------
const speckle = (put, base, spots, n) => { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) put(x, y, base); for (let i = 0; i < n; i++) put(Math.floor(rnd() * 16), Math.floor(rnd() * 16), spots[Math.floor(rnd() * spots.length)]); };
sprite('grass', ({ put }) => speckle(put, 'G', ['L', 'T', 'G'], 22));
sprite('flower', ({ put }) => { speckle(put, 'G', ['L', 'T'], 16); for (const [x, y, c] of [[3, 4, 'W'], [11, 9, 'Y'], [6, 12, 'R']]) { put(x, y, c); put(x - 1, y, c); put(x + 1, y, c); put(x, y - 1, c); put(x, y + 1, c); put(x, y, 'Y'); } });
sprite('path', ({ put }) => { speckle(put, 'M', ['m', 'Y', 'M'], 26); });
sprite('tree', ({ put, rect, grid }) => {
  speckle(put, 'G', ['L', 'T'], 14); rect(7, 10, 3, 5, 'm'); put(7, 10, 'M');
  grid(['....KKKKKK....', '..KKTTGGGGTKK.', '.KTGGGLLGGGTK.', '.KTGGLLLGGGGK.', 'KTGGGLLGGGTGGK', 'KTGGGGGGGGGGTK', '.KTGGGGGGGTTK.', '..KKTTTTTTKK..'].map((r) => r.padEnd(14, '.')), 1, 1);
});
sprite('sign', ({ put, rect }) => { speckle(put, 'G', ['L', 'T'], 14); rect(7, 7, 2, 8, 'm'); rect(1, 2, 14, 7, 'm'); rect(2, 3, 12, 5, 'M'); for (let x = 3; x < 13; x += 2) rect(x, 5, 1, 1, 'm'); });
const roof = (name, main, dark, left) => sprite(name, ({ rect, put }) => {
  rect(0, 0, 16, 16, main); for (let y = 3; y < 16; y += 4) rect(0, y, 16, 1, dark);
  for (let y = 0; y < 16; y++) for (let x = (y % 8 < 4 ? 3 : 7); x < 16; x += 8) put(x, y, dark);
  rect(0, 14, 16, 2, dark); rect(left ? 0 : 15, 0, 1, 16, 'K'); rect(0, 0, 16, 1, 'K');
});
for (const [tag, main, dark] of [['ok', 'G', 'T'], ['asked', 'Y', 'O'], ['blocked', 'R', 'V']]) { roof(`roof-${tag}-l`, main, dark, true); roof(`roof-${tag}-r`, main, dark, false); }
const wall = (name, left, extra) => sprite(name, ({ rect, put, grid }) => {
  rect(0, 0, 16, 16, 'W'); for (let y = 4; y < 16; y += 5) rect(0, y, 16, 1, 'A'); rect(left ? 0 : 15, 0, 1, 16, 'K'); rect(0, 15, 16, 1, 'K'); extra({ rect, put, grid });
});
wall('wall-window-l', true, ({ rect }) => { rect(4, 3, 8, 8, 'N'); rect(5, 4, 6, 6, 'S'); rect(5, 4, 6, 1, 'C'); rect(8, 4, 1, 6, 'N'); rect(5, 7, 6, 1, 'N'); });
wall('wall-door-r', false, ({ rect, put }) => { rect(3, 3, 9, 13, 'K'); rect(4, 4, 7, 12, 'm'); rect(4, 4, 7, 1, 'M'); rect(8, 4, 1, 12, 'K'); put(10, 10, 'Y'); });

// ---------- hall tiles ----------
sprite('floor', ({ put }) => { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) put(x, y, ((x >> 3) + (y >> 3)) % 2 ? 'E' : 'D'); put(3, 3, 'A'); put(12, 11, 'A'); });
sprite('carpet', ({ rect }) => { rect(0, 0, 16, 16, 'R'); rect(0, 0, 16, 2, 'Y'); rect(0, 14, 16, 2, 'Y'); for (let x = 2; x < 16; x += 4) rect(x, 7, 2, 2, 'V'); });
sprite('brick', ({ rect }) => { rect(0, 0, 16, 16, 'E'); for (const y of [0, 5, 10]) rect(0, y, 16, 1, 'K'); for (const [x, y] of [[3, 1], [11, 1], [7, 6], [0, 6], [14, 6], [3, 11], [11, 11]]) rect(x, y, 1, 4, 'K'); rect(1, 2, 3, 1, 'D'); rect(9, 7, 3, 1, 'D'); });
sprite('torch', ({ rect, put }) => { rect(0, 0, 16, 16, 'E'); rect(0, 0, 16, 1, 'K'); rect(7, 8, 2, 6, 'm'); rect(6, 7, 4, 2, 'D'); rect(7, 3, 2, 4, 'O'); put(7, 4, 'Y'); put(8, 5, 'Y'); put(7, 2, 'R'); });
sprite('exit-open', ({ rect }) => { rect(0, 0, 16, 16, 'E'); rect(2, 1, 12, 15, 'K'); rect(3, 2, 10, 14, 'S'); rect(3, 2, 10, 3, 'C'); rect(5, 10, 6, 6, 'L'); });
sprite('exit-shut', ({ rect }) => { rect(0, 0, 16, 16, 'E'); rect(2, 1, 12, 15, 'K'); rect(3, 2, 10, 14, 'V'); for (let x = 4; x < 13; x += 3) rect(x, 2, 1, 14, 'R'); rect(3, 7, 10, 2, 'R'); rect(3, 8, 10, 1, 'K'); });
sprite('panel', ({ rect }) => { rect(0, 0, 16, 16, 'K'); rect(1, 1, 14, 14, 'N'); rect(1, 1, 14, 1, 'B'); });

// ---------- characters (grids, 16 wide) ----------
const HERO_TOP_FRONT = [
  '................', '.....KKKKKK.....', '....KBBBBBBK....', '...KBBBBBBBBK...', '...KKKKKKKKKK...', '...KYYYYYYYYK...', '...KYKYYYYKYK...', '...KYYYYYYYYK...',
  '....KYYRRYYK....', '...KRRRRRRRRK...', '..KYKWWWWWWKYK..', '..KYKWWBBWWKYK..', '...KKWWBBWWKK...',
];
const HERO_TOP_BACK = [
  '................', '.....KKKKKK.....', '....KBBBBBBK....', '...KBBBBBBBBK...', '...KBBBBBBBBK...', '...KBBBBBBBBK...', '...KBBBBBBBBK...', '...KBBBBBBBBK...',
  '....KBBBBBBK....', '...KRRRRRRRRK...', '..KYKWWWWWWKYK..', '..KYKWWWWWWKYK..', '...KKWWWWWWKK...',
];
const HERO_TOP_SIDE = [
  '................', '.....KKKKKK.....', '....KBBBBBBK....', '...KBBBBBBBBK...', '...KKKKKKBBBK...', '...KYYYYYYYK....', '...KYYKYYYYK....', '...KYYYYYYYK....',
  '....KYYRRYK.....', '....KRRRRRRK....', '....KWWWWWWK....', '...KYKWWBBWK....', '....KKWWBBWK....',
];
const LEGS = {
  a: ['...KNNK..KNNK...', '...KEEK..KEEK...', '...KKKK..KKKK...'],
  b: ['....KNNKKNNK....', '....KEEKKEEK....', '....KKKKKKKK....'],
  side_a: ['.....KNNNNK.....', '.....KEEEEK.....', '.....KKKKKK.....'],
  side_b: ['....KNNKKNNK....', '....KEEK.KEEK...', '....KKKK.KKKK...'],
};
const hero = (name, top, legs) => sprite(name, ({ grid }) => { grid(top); grid(legs, 0, 13); });
hero('hero-down-0', HERO_TOP_FRONT, LEGS.a); hero('hero-down-1', HERO_TOP_FRONT, LEGS.b);
hero('hero-up-0', HERO_TOP_BACK, LEGS.a); hero('hero-up-1', HERO_TOP_BACK, LEGS.b);
hero('hero-left-0', HERO_TOP_SIDE, LEGS.side_a); hero('hero-left-1', HERO_TOP_SIDE, LEGS.side_b);

sprite('warden', ({ grid }) => grid([ // built-in protection: a grey knight with a shield
  '................', '.....KKKKKK.....', '....KAAAAAAK....', '...KAADDDDAAK...', '...KAAKKKKAAK...', '...KAADDDDAAK...', '....KAAAAAAK....', '...KDDDDDDDDK...',
  '..KDAAAAAADDDK..', '.KKDAAAKKAAADKK.', '.KAADAAKKAADAAK.', '.KAADAAAAAADAAK.', '.KKKDDDDDDDDKKK.', '....KDDKKDDK....', '....KEEKKEEK....', '....KKKKKKKK....',
]));
sprite('scribe', ({ grid }) => grid([ // the rulebook: a monk with a big book
  '................', '.....KKKKKK.....', '....KmmmmmmK....', '...KmMMMMMMmK...', '...KMYYYYYYMK...', '...KMKYYYYKMK...', '....KYYYYYYK....', '....KmYRRYmK....',
  '...KmmmmmmmmK...', '..KWWWWKKWWWWK..', '..KWAAAKKAAAWK..', '..KWWWWKKWWWWK..', '..KWAAAKKAAAWK..', '...KKKKKKKKKK...', '....KmmKKmmK....', '....KKKKKKKK....',
]));
sprite('clerk', ({ grid }) => grid([ // the pattern clerk: green visor, a scroll
  '................', '.....KKKKKK.....', '...KKGGGGGGKK...', '..KGGGGGGGGGGK..', '..KKKKKKKKKKKK..', '...KYYYYYYYYK...', '...KYKYYYYKYK...', '....KYYYYYYK....',
  '....KTTTTTTK....', '..KWKGGGGGGKWK..', '.KWWWKGGGGKWWWK.', '.KWAWKGGGGKWAWK.', '.KWWWKKKKKKWWWK.', '..KKK.KGGK.KKK..', '.....KTTKTTK....', '.....KKKKKKK....',
]));
sprite('robot', ({ grid }) => grid([ // the model checker: a robot with a lens
  '......KKKK......', '......KRRK......', '...KKKKDDKKKK...', '..KAAAAAAAAAAK..', '..KAKKKKKKKKAK..', '..KAKCCKKCCKAK..', '..KAKKKKKKKKAK..', '..KAAAAAAAAAAK..',
  '...KKKAAAAKKK...', '..KDDKAAAAKDDK..', '.KADDKADDAKDDAK.', '.KAAAKAAAAKAAAK.', '..KKKKAAAAKKKK..', '....KDDKKDDK....', '....KDDKKDDK....', '....KKKKKKKK....',
]));
sprite('judge', ({ grid }) => grid([ // the judge: powdered wig, black robe, gavel
  '....KKWWWWKK....', '...KWWWWWWWWK...', '..KWWAWWWWAWWK..', '..KWWWWWWWWWWK..', '...KWYYYYYYWK...', '...KWKYYYYKWK...', '...KWYYYYYYWK...', '....KKYYYYKK....',
  '..KKEEEWWEEEKK..', '.KEEEEEWWEEEEEK.', '.KEEEEEWWEEEEOK.', '.KEEEEEEEEEEmmK.', '.KEEEEEEEEEEmO..', '.KEEEEEEEEEEEK..', '.KKKKKKKKKKKKK..', '................',
]));
sprite('boss', ({ grid }) => grid([ // you: the person at the end, with a crown
  '....Y.Y..Y.Y....', '....YYYYYYYY....', '....YRYYYYRY....', '...KYYYYYYYYK...', '...KKKKKKKKKK...', '...KYYYYYYYYK...', '...KYKYYYYKYK...', '...KYYYYYYYYK...',
  '....KYYKKYYK....', '...KVVVVVVVVK...', '..KVVRVVVVRVVK..', '..KVVVVYYVVVVK..', '..KVVVVYYVVVVK..', '..KVVVVVVVVVVK..', '..KKKKKKKKKKKK..', '................',
]));
sprite('parcel', ({ rect, put }) => { rect(3, 5, 10, 8, 'M'); rect(3, 5, 10, 1, 'Y'); rect(7, 5, 2, 8, 'Y'); rect(3, 12, 10, 1, 'm'); rect(3, 5, 1, 8, 'm'); put(6, 3, 'Y'); put(9, 3, 'Y'); put(7, 4, 'Y'); put(8, 4, 'Y'); });
sprite('throne', ({ rect }) => { rect(2, 1, 12, 14, 'V'); rect(3, 2, 10, 10, 'R'); rect(3, 12, 10, 3, 'm'); rect(1, 8, 2, 7, 'Y'); rect(13, 8, 2, 7, 'Y'); rect(2, 1, 12, 1, 'Y'); });

// icons, 16x16 cells but drawn small
sprite('icon-ok', ({ rect, put }) => { rect(0, 0, 16, 16, 'K'); rect(1, 1, 14, 14, 'G'); for (const [x, y] of [[3, 8], [4, 9], [5, 10], [6, 11], [7, 10], [8, 9], [9, 8], [10, 7], [11, 6], [12, 5]]) { put(x, y, 'W'); put(x, y + 1, 'W'); } });
sprite('icon-no', ({ rect, put }) => { rect(0, 0, 16, 16, 'K'); rect(1, 1, 14, 14, 'R'); for (let i = 0; i < 8; i++) { put(4 + i, 4 + i, 'W'); put(5 + i, 4 + i, 'W'); put(11 - i, 4 + i, 'W'); put(10 - i, 4 + i, 'W'); } });
sprite('icon-ask', ({ rect, grid }) => { rect(0, 0, 16, 16, 'K'); rect(1, 1, 14, 14, 'Y'); grid(['..KKKK..', '.KK..KK.', '.....KK.', '....KK..', '...KK...', '........', '...KK...'], 4, 3); });
sprite('icon-dark', ({ rect }) => { rect(0, 0, 16, 16, 'K'); rect(1, 1, 14, 14, 'E'); rect(5, 7, 6, 2, 'D'); });

// ---------- write the sheet ----------
const rows = Math.ceil(sprites.length / COLS);
const W = COLS * CELL, H = rows * CELL;
const image = new Uint8Array(W * H * 4);
sprites.forEach(({ px }, index) => {
  const cx = (index % COLS) * CELL, cy = Math.floor(index / COLS) * CELL;
  for (let y = 0; y < CELL; y++) image.set(px.subarray(y * CELL * 4, (y + 1) * CELL * 4), ((cy + y) * W + cx) * 4);
});
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); Buffer.from(data).copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
const header = Buffer.alloc(13); header.writeUInt32BE(W, 0); header.writeUInt32BE(H, 4); header[8] = 8; header[9] = 6;
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) { raw[y * (W * 4 + 1)] = 0; Buffer.from(image.subarray(y * W * 4, (y + 1) * W * 4)).copy(raw, y * (W * 4 + 1) + 1); }
const encode = (w, h, data) => {
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  const lines = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { lines[y * (w * 4 + 1)] = 0; Buffer.from(data.subarray(y * w * 4, (y + 1) * w * 4)).copy(lines, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(lines)), chunk('IEND', Buffer.alloc(0))]);
};
const png = encode(W, H, image);
// PREVIEW=/some/file.png writes a 6x enlarged copy to look at.
if (process.env.PREVIEW) {
  const k = 6, big = new Uint8Array(W * k * H * k * 4);
  for (let y = 0; y < H * k; y++) for (let x = 0; x < W * k; x++) big.set(image.subarray(((Math.floor(y / k)) * W + Math.floor(x / k)) * 4, ((Math.floor(y / k)) * W + Math.floor(x / k)) * 4 + 4), (y * W * k + x) * 4);
  writeFileSync(process.env.PREVIEW, encode(W * k, H * k, big));
}

mkdirSync(path.join(ROOT, 'world/assets'), { recursive: true });
writeFileSync(path.join(ROOT, 'world/assets/sprites.png'), png);
const atlas = { size: CELL, cols: COLS, names: sprites.map((s) => s.name), palette: PALETTE };
writeFileSync(path.join(ROOT, 'world/atlas.js'), `// Written by scripts/make-world-sprites.mjs. Cell n of the sheet is names[n], read left to right, top to bottom.\nwindow.DAVE_ATLAS = ${JSON.stringify(atlas)};\n`);
console.log(`wrote world/assets/sprites.png (${W}x${H}, ${sprites.length} sprites) and world/atlas.js`);
