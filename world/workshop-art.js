// Decoration only. Every action and result also appears as HTML outside the canvases.
const atlas = window.DAVE_ATLAS;
const sheet = new Image();
sheet.src = '/assets/sprites.png';

function sprite(ctx, name, x, y, size = 16) {
  const index = atlas?.names.indexOf(name) ?? -1;
  if (!sheet.complete || !sheet.naturalWidth || index < 0) return;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(sheet, index % atlas.cols * atlas.size, Math.floor(index / atlas.cols) * atlas.size, atlas.size, atlas.size, x, y, size, size);
}

export function onSpritesReady(render) {
  if (sheet.complete) render();
  else sheet.addEventListener('load', render, {once: true});
}

export function drawBench(canvas, occupied) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rect = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
  rect(0, 0, 320, 170, '#171b2c');
  for (let x = 8; x < 320; x += 24) rect(x, 0, 1, 117, '#20253a');
  rect(0, 113, 320, 57, '#24243a');
  rect(0, 113, 320, 4, '#363346');
  for (const y of [133, 151, 166]) rect(0, y, 320, 1, '#363346');
  for (const [x, y] of [[45, 117], [155, 117], [250, 117], [84, 134], [200, 134], [275, 134], [28, 152], [140, 152], [228, 152]]) rect(x, y, 1, 16, '#363346');
  rect(27, 23, 86, 63, '#393748');
  rect(32, 28, 76, 53, '#151f38');
  for (const [x, y] of [[37, 38], [48, 56], [54, 37], [71, 48], [83, 63], [98, 57], [65, 67]]) rect(x, y, 1, 1, '#bcd4dc');
  rect(87, 36, 10, 10, '#dcd6af');
  rect(84, 33, 10, 10, '#151f38');
  for (const [x, top] of [[35, 69], [43, 66], [51, 72], [65, 64], [78, 69], [93, 65], [103, 70]]) {
    rect(x, top, 4, 80 - top, '#29344b');
    rect(x + 1, top - 3, 2, 3, '#29344b');
  }
  rect(69, 29, 2, 53, '#393748');
  rect(32, 54, 76, 2, '#393748');
  rect(24, 81, 91, 5, '#514554');
  rect(233, 42, 54, 4, '#514554');
  rect(237, 46, 3, 6, '#393748');
  rect(280, 46, 3, 6, '#393748');
  for (const [x, y, color] of [[240, 29, '#567f82'], [246, 26, '#b28481'], [252, 31, '#75768e'], [266, 31, '#898476']]) rect(x, y, 4, 42 - y, color);
  rect(197, 109, 93, 7, '#343147');
  rect(81, 143, 226, 11, '#1c1c31');
  rect(113, 95, 184, 9, '#7b5960');
  rect(113, 95, 184, 3, '#a1786e');
  rect(121, 104, 10, 43, '#513f51');
  rect(277, 104, 11, 43, '#513f51');
  rect(126, 122, 159, 5, '#513f51');
  rect(181, 91, 30, 4, '#c5a08a');
  rect(185, 89, 26, 3, '#e7c5a0');
  rect(190, 90, 16, 1, '#8f6e70');
  rect(249, 91, 18, 4, '#6d6177');
  rect(256, 68, 4, 23, '#827184');
  rect(242, 65, 18, 4, '#827184');
  rect(234, 66, 13, 6, '#b99679');
  rect(231, 72, 18, 4, occupied ? '#ffd184' : '#696177');
  if (occupied) {
    ctx.fillStyle = '#ffd18428';
    ctx.beginPath();
    ctx.moveTo(232, 76); ctx.lineTo(249, 76); ctx.lineTo(266, 95); ctx.lineTo(203, 95);
    ctx.closePath(); ctx.fill();
  }
  rect(52, 137, 39, 8, '#302d45');
  sprite(ctx, 'robot', 54, 101, 38);
  sprite(ctx, 'parcel', 147, 69, 28);
}

export function drawGates(canvas, walk, step) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rect = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
  rect(0, 0, 312, 57, '#171b2c');
  rect(0, 45, 312, 12, '#34374e');
  walk.stops.forEach((stop, index) => {
    const x = index * 52;
    const active = index === step;
    rect(x + 8, 8, 36, 36, active ? '#8d664e' : '#3e4862');
    rect(x + 11, 11, 30, 34, '#252b41');
    rect(x + 13, 13, 26, 32, '#1c2235');
    rect(x + 10, 45, 32, 3, active ? '#ffd184' : '#59637b');
    if (stop.state === 'pass' || stop.state === 'decided') sprite(ctx, stop.gate.sprite, x + 15, 16, 22);
    if (active) sprite(ctx, 'parcel', x + 34, 35);
    if (stop.state === 'decided') rect(x + 24, 5, 4, 3, walk.final === 'block' ? '#ffb9ad' : '#b8efac');
  });
}
