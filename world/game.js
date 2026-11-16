/*
 * DAVE WORLD: an 8-bit walk through your sessions and how the guard decided each call.
 * Scenes: title -> town (a street of houses, one per session) -> hall (the gates a call passes, one keeper each).
 * Reads window.DAVE_WORLD (data.js, written by `/dave world`) or window.DAVE_DEMO (demo-data.js). Nothing is fetched or sent.
 * Text from your sessions only ever goes to the canvas or to the page with textContent, never as HTML.
 */
(function () {
  'use strict';
  var Story = window.DaveStory, ATLAS = window.DAVE_ATLAS;
  var W = 384, H = 216, T = 16, FONT = '8px "Press Start 2P", monospace';
  var canvas = document.getElementById('screen'), ctx = canvas.getContext('2d');
  var report = document.getElementById('report'), index = document.getElementById('index'), live = document.getElementById('live');
  ctx.imageSmoothingEnabled = false;

  // ---------- sprites and text ----------
  var sheet = new Image(); sheet.src = 'assets/sprites.png';
  var cell = {}; ATLAS.names.forEach(function (n, i) { cell[n] = i; });
  var PAL = ATLAS.palette;
  function spr(name, x, y, o) {
    var i = cell[name]; if (i === undefined || !sheet.complete) return;
    o = o || {}; var s = o.scale || 1, size = T * s, sx = (i % ATLAS.cols) * T, sy = Math.floor(i / ATLAS.cols) * T;
    ctx.save(); if (o.alpha !== undefined) ctx.globalAlpha = o.alpha;
    if (o.flip) { ctx.translate(Math.round(x) + size, Math.round(y)); ctx.scale(-1, 1); ctx.drawImage(sheet, sx, sy, T, T, 0, 0, size, size); }
    else ctx.drawImage(sheet, sx, sy, T, T, Math.round(x), Math.round(y), size, size);
    ctx.restore();
  }
  function rect(x, y, w, h, c) { ctx.fillStyle = PAL[c] || c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }
  function txt(s, x, y, c, o) { ctx.font = FONT; ctx.textBaseline = 'top'; ctx.textAlign = (o && o.align) || 'left'; ctx.fillStyle = PAL[c] || c || PAL.W; if (o && o.shadow !== false) { ctx.fillStyle = PAL.K; ctx.fillText(s, Math.round(x) + 1, Math.round(y) + 1); ctx.fillStyle = PAL[c] || c || PAL.W; } ctx.fillText(s, Math.round(x), Math.round(y)); }
  function box(x, y, w, h) { rect(x, y, w, h, 'K'); rect(x + 1, y + 1, w - 2, h - 2, 'W'); rect(x + 2, y + 2, w - 4, h - 4, 'N'); }
  var clip = function (s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  /** What a call is called on screen: its text, with the tool in front unless the text already starts with it. */
  var label = function (c) { return c.text.indexOf(c.tool + ' ') === 0 ? c.text : c.tool + ' ' + c.text; };
  var hhmm = function (iso) { var d = new Date(iso); return isNaN(d) ? '--:--' : ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };

  // ---------- input ----------
  var held = {}, pressed = [];
  var KEYS = { ArrowUp: 'up', w: 'up', ArrowDown: 'down', s: 'down', ArrowLeft: 'left', a: 'left', ArrowRight: 'right', d: 'right', Enter: 'ok', ' ': 'skip', e: 'ok', Escape: 'back', Backspace: 'back', q: 'back', PageUp: 'pgup', PageDown: 'pgdn', v: 'demo' };
  window.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var k = KEYS[e.key] || KEYS[e.key.toLowerCase()]; if (!k) return;
    e.preventDefault(); if (!held[k]) pressed.push(k); held[k] = true;
  });
  window.addEventListener('keyup', function (e) { var k = KEYS[e.key] || KEYS[e.key.toLowerCase()]; if (k) held[k] = false; });
  Array.prototype.forEach.call(document.querySelectorAll('[data-key]'), function (b) {
    var k = b.getAttribute('data-key');
    b.addEventListener('pointerdown', function (e) { e.preventDefault(); held[k] = true; pressed.push(k); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (n) { b.addEventListener(n, function () { held[k] = false; }); });
  });

  // ---------- page text (a report that mirrors the screen, for reading and for screen readers) ----------
  function el(tag, text, cls) { var n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; }
  function setReport(nodes) { report.textContent = ''; nodes.forEach(function (n) { report.appendChild(n); }); }
  function say(s) { live.textContent = s; }

  // ---------- world data ----------
  var world = null, demoOn = false;
  function useWorld(w, isDemo) {
    world = w; demoOn = !!isDemo; town = null; lastDoor = null; buildIndex(); scene = scenes.title; scene.enter();
  }
  function sessionsOf(w) { var out = []; w.districts.forEach(function (d) { d.sessions.forEach(function (s) { out.push({ d: d, s: s }); }); }); return out; }
  function buildIndex() {
    index.textContent = '';
    if (!world || !world.districts.length) return;
    index.appendChild(el('h2', 'All sessions'));
    world.districts.forEach(function (d) {
      index.appendChild(el('h3', d.name + ' (' + d.cwd + ')'));
      var list = el('ul'); d.sessions.forEach(function (s) {
        var li = el('li'), b = el('button', Story.when(s.start) + ' · ' + clip(s.title, 60) + ' · ' + s.calls.length + ' calls' + (s.blocked ? ', ' + s.blocked + ' blocked' : ''));
        b.type = 'button'; b.addEventListener('click', function () { goHall(d, s, null); canvas.focus(); }); li.appendChild(b); list.appendChild(li);
      }); index.appendChild(list);
    });
  }

  // ---------- scene: title ----------
  var scenes = {}, scene = null;
  scenes.title = {
    enter: function () {
      var n = world ? world.calls : 0, s = world ? sessionsOf(world).length : 0;
      setReport([el('h2', 'DAVE WORLD'), el('p', n ? (demoOn ? 'A made-up town, so you can see how it works. ' : '') + n + ' guard decisions in ' + s + ' sessions. Press Enter to walk in.' : 'No guard decisions are logged yet. The guard writes one line for every call from now on; use DAVE for a while and open this again. Press V to visit a demo town in the meantime.'),
        el('p', 'Keys: arrows or WASD to walk, Enter to open or play, Space to skip ahead, Esc to go back, Page Up and Page Down to scroll lists. On a phone, use the buttons under the picture.')]);
    },
    update: function () {
      pressed.splice(0).forEach(function (k) {
        if (k === 'ok' && world && world.districts.length) { scene = scenes.town; scene.enter(); }
        if (k === 'demo' && window.DAVE_DEMO) useWorld(window.DAVE_DEMO, true);
      });
    },
    draw: function (t) {
      for (var y = 0; y < H; y += T) for (var x = 0; x < W; x += T) spr(((x * 7 + y * 13) % 11 === 0) ? 'flower' : 'grass', x, y);
      for (var i = 0; i < 24; i++) { spr('tree', i * T, 0); spr('tree', i * T, H - T); }
      box(40, 40, 304, 136);
      txt('DAVE WORLD', W / 2, 56, 'Y', { align: 'center' });
      txt('where every call is judged', W / 2, 74, 'C', { align: 'center' });
      var n = world ? world.calls : 0;
      if (n) {
        txt((demoOn ? 'DEMO TOWN · ' : '') + n + ' decisions · ' + sessionsOf(world).length + ' sessions', W / 2, 100, 'W', { align: 'center' });
        if (Math.floor(t / 500) % 2 === 0) txt('PRESS ENTER', W / 2, 128, 'L', { align: 'center' });
      } else {
        txt('Nothing is logged yet.', W / 2, 98, 'W', { align: 'center' });
        txt('Use DAVE for a while,', W / 2, 110, 'A', { align: 'center' });
        txt('then open this again.', W / 2, 120, 'A', { align: 'center' });
      }
      if (window.DAVE_DEMO && !demoOn) txt('V · visit a demo town', W / 2, 148, 'S', { align: 'center' });
      spr('hero-down-0', 24, 140, { scale: 1 });
    },
  };

  // ---------- scene: town ----------
  var COLS = 24, town = null, hero = { x: 0, y: 0, dir: 'down', frame: 0, clock: 0 }, cam = 0, near = null, lastDoor = null;
  function buildTown() {
    var y = 2, houses = [], signs = [], blocked = {};
    var block = function (tx, ty) { blocked[tx + ',' + ty] = true; };
    world.districts.forEach(function (d) {
      signs.push({ x: 1, y: y, d: d }); block(1, y); y += 2;
      for (var i = 0; i < d.sessions.length; i += 5) {
        for (var j = 0; j < 5 && i + j < d.sessions.length; j++) {
          var h = { x: 2 + 4 * j, y: y, s: d.sessions[i + j], d: d }; houses.push(h);
          block(h.x, h.y); block(h.x + 1, h.y); block(h.x, h.y + 1); block(h.x + 1, h.y + 1);
        }
        y += 4;
      }
      y += 1;
    });
    var rows = y + 2;
    for (var ty = 0; ty < rows; ty++) { block(0, ty); block(COLS - 1, ty); }
    for (var tx = 0; tx < COLS; tx++) { block(tx, 0); block(tx, rows - 1); }
    town = { houses: houses, signs: signs, blocked: blocked, rows: rows };
  }
  var isBlocked = function (px, py) { var tx = Math.floor(px / T), ty = Math.floor(py / T); return !!town.blocked[tx + ',' + ty] || tx < 0 || tx >= COLS || ty < 0 || ty >= town.rows; };
  function canStand(x, y) { return !isBlocked(x + 4, y + 10) && !isBlocked(x + 11, y + 10) && !isBlocked(x + 4, y + 15) && !isBlocked(x + 11, y + 15); }
  scenes.town = {
    enter: function () {
      buildTown();
      var door = lastDoor; hero.x = door ? door.x * T + 8 : 11 * T; hero.y = door ? (door.y + 2) * T - 2 : 1 * T; hero.dir = 'down'; near = null;
      this.describe();
    },
    describe: function () {
      if (near) {
        var s = near.s, rows = [el('h2', s.title), el('p', Story.when(s.start) + ' → ' + Story.when(s.end) + (s.model ? ' · ' + s.model : '') + ' · in ' + near.d.cwd),
          el('p', s.calls.length + ' calls · ' + s.allowed + ' allowed · ' + s.blocked + ' blocked · you were asked on ' + (s.by.you || 0) + '. Press Enter to go in.')];
        setReport(rows); say(s.title + ', ' + s.calls.length + ' calls');
      } else setReport([el('h2', 'The town of ' + world.districts.length + ' project' + (world.districts.length === 1 ? '' : 's')), el('p', 'Each house is one session. Green roof: everything was allowed without a problem. Yellow: you were asked at least once. Red: something was blocked. Walk to a door and press Enter, or pick a session in the list below.')]);
    },
    update: function (dt) {
      var dx = (held.right ? 1 : 0) - (held.left ? 1 : 0), dy = (held.down ? 1 : 0) - (held.up ? 1 : 0), speed = 70 * dt / 1000;
      if (dx || dy) {
        if (dx) hero.dir = dx > 0 ? 'right' : 'left'; else hero.dir = dy > 0 ? 'down' : 'up';
        var nx = hero.x + dx * speed, ny = hero.y + dy * speed;
        if (canStand(nx, hero.y)) hero.x = nx; if (canStand(hero.x, ny)) hero.y = ny;
        hero.clock += dt; if (hero.clock > 160) { hero.clock = 0; hero.frame ^= 1; }
      } else hero.frame = 0;
      var cx = hero.x + 8, cy = hero.y + 14, found = null;
      town.houses.forEach(function (h) { if (cx > h.x * T - 4 && cx < (h.x + 2) * T + 4 && cy > (h.y + 2) * T - 4 && cy < (h.y + 3) * T + 2) found = h; });
      if (found !== near) { near = found; this.describe(); }
      cam = Math.max(0, Math.min(town.rows * T - H, hero.y - H / 2));
      pressed.splice(0).forEach(function (k) {
        if (k === 'ok' && near) { lastDoor = near; goHall(near.d, near.s, null); }
        if (k === 'back') { scene = scenes.title; scene.enter(); }
      });
    },
    draw: function () {
      var y0 = Math.floor(cam / T), y1 = Math.min(town.rows, y0 + Math.ceil(H / T) + 1);
      for (var ty = y0; ty < y1; ty++) for (var tx = 0; tx < COLS; tx++) {
        var edge = tx === 0 || tx === COLS - 1 || ty === 0 || ty === town.rows - 1;
        spr(edge ? 'tree' : ((tx * 7 + ty * 13) % 9 === 0 ? 'flower' : 'grass'), tx * T, ty * T - cam);
      }
      town.signs.forEach(function (s) { spr('sign', s.x * T, s.y * T - cam); txt(clip(s.d.name, 24), (s.x + 1) * T + 4, s.y * T - cam + 1, 'Y'); txt(s.d.sessions.length + ' session' + (s.d.sessions.length === 1 ? '' : 's'), (s.x + 1) * T + 4, s.y * T - cam + 9, 'A'); });
      var seen = {}; town.houses.forEach(function (h) { var row = h.y; if (!seen[row]) { seen[row] = true; for (var px = 1; px < COLS - 1; px++) spr('path', px * T, (row + 2) * T - cam); } });
      town.houses.forEach(function (h) {
        var r = Story.roofOf(h.s), px = h.x * T, py = h.y * T - cam;
        spr('roof-' + r + '-l', px, py); spr('roof-' + r + '-r', px + T, py); spr('wall-window-l', px, py + T); spr('wall-door-r', px + T, py + T);
        txt(String(h.s.calls.length), px + 16, py - 7, near === h ? 'Y' : 'W', { align: 'center' });
      });
      spr('hero-' + (hero.dir === 'right' ? 'left' : hero.dir) + '-' + hero.frame, hero.x, hero.y - cam, { flip: hero.dir === 'right' });
      if (near) {
        box(24, H - 52, W - 48, 44);
        var s = near.s; txt(clip(s.title, 42), 32, H - 44, 'W');
        txt(clip(Story.when(s.start) + (s.model ? ' · ' + s.model : ''), 42), 32, H - 32, 'A');
        txt(s.calls.length + ' calls · ' + s.allowed + ' ok · ' + s.blocked + ' blocked', 32, H - 20, s.blocked ? 'O' : 'L');
        txt('ENTER', W - 36, H - 20, 'Y', { align: 'right' });
      }
    },
  };

  // ---------- scene: hall ----------
  var GX = function (i) { return 40 + 52 * i; }, ROAD_Y = 84, EXIT_X = 350, SPEED = 80, TYPE_CPS = 45;
  var hall = null;
  function goHall(d, s, startAt) { if (!town) buildTown(); hall = { d: d, s: s, sel: startAt || 0, top: 0 }; scene = scenes.hall; scene.enter(); }
  scenes.hall = {
    enter: function () { this.pick(hall.sel); },
    pick: function (i) {
      var h = hall; h.sel = Math.max(0, Math.min(h.s.calls.length - 1, i)); h.top = Math.max(0, Math.min(h.sel - 1, Math.max(0, h.s.calls.length - 4)));
      h.walk = Story.walkCall(h.s.calls[h.sel]); h.phase = 'idle'; h.heroX = 12; h.revealed = []; h.plan = null; h.step = 0; h.lines = []; h.typed = 0; h.focus = -1; h.doorOpen = false; h.bump = 0;
      this.describe(true);
    },
    describe: function () {
      var h = hall, c = h.s.calls[h.sel], w = h.walk, nodes = [el('h2', clip(h.s.title, 90)), el('p', h.d.name + ' · call ' + (h.sel + 1) + ' of ' + h.s.calls.length + ' · ' + Story.when(c.ts) + ' · dial ' + (c.dial || '?'))];
      var code = el('pre', label(c)); nodes.push(code);
      nodes.push(el('p', w.headline, c.final === 'block' ? 'bad' : 'good'));
      var ol = el('ol'); w.stops.forEach(function (s) {
        var li = el('li', null, s.state); li.appendChild(el('strong', s.gate.name + ' (' + s.gate.job + '): ' + (Story.SAYS[s.says] || 'not asked') + '. '));
        li.appendChild(document.createTextNode(s.lines.join(' '))); ol.appendChild(li);
      }); nodes.push(ol); setReport(nodes); say(w.headline + ': ' + clip(label(c), 80));
    },
    /** The route the hero walks: each gate that spoke, then the exit if the call got through. */
    makePlan: function () {
      var h = hall, plan = [];
      h.walk.stops.forEach(function (s, i) { if (s.state !== 'dark') plan.push({ x: GX(i) - 14, stop: i }); });
      if (h.walk.final === 'allow') plan.push({ x: EXIT_X - 22, exit: true });
      h.plan = plan; h.step = 0; h.phase = 'walk'; h.revealed = []; h.doorOpen = false; h.bump = 0; h.focus = -1;
    },
    reveal: function (upTo) { for (var i = 0; i <= upTo; i++) hall.revealed[i] = true; },
    talk: function (stopIndex) {
      var h = hall, s = h.walk.stops[stopIndex]; h.phase = 'talk'; h.focus = stopIndex; h.revealed[stopIndex] = true;
      h.lines = Story.wrap(s.gate.name.toUpperCase() + ': ' + s.lines.join(' '), 46, 4); h.typed = 0; h.talkStop = stopIndex;
      say(s.gate.name + ': ' + s.lines.join(' '));
    },
    finish: function () {
      var h = hall; h.phase = 'done'; h.revealed = h.walk.stops.map(function () { return true; }); h.doorOpen = h.walk.final === 'allow'; h.focus = -1;
      var stopAt = h.walk.stops.map(function (x) { return x.state === 'decided'; }).indexOf(true);
      h.heroX = h.doorOpen ? EXIT_X - 22 : GX(Math.max(0, stopAt)) - 14;
      h.lines = Story.wrap(h.walk.headline, 46, 4); h.typed = 999; say(h.walk.headline);
    },
    update: function (dt) {
      var h = hall, self = this, ev = pressed.splice(0), calls = h.s.calls;
      ev.forEach(function (k) {
        if (k === 'back') { lastDoor = town.houses.filter(function (x) { return x.s === h.s; })[0] || lastDoor; scene = scenes.town; scene.enter(); return; }
        if (h.phase === 'idle' || h.phase === 'done') {
          if (k === 'up') self.pick(h.sel - 1); else if (k === 'down') self.pick(h.sel + 1);
          else if (k === 'pgup') self.pick(h.sel - 4); else if (k === 'pgdn') self.pick(h.sel + 4);
          else if (k === 'ok') self.makePlan();
          else if (h.phase === 'done' && (k === 'left' || k === 'right')) {
            var f = h.focus < 0 ? (k === 'right' ? 0 : 5) : Math.max(0, Math.min(5, h.focus + (k === 'right' ? 1 : -1)));
            self.talk(f); h.phase = 'done'; h.typed = 999;
          }
          else if (k === 'skip' && h.phase === 'idle') self.finish();
        } else if (h.phase === 'talk') {
          var full = h.lines.join(' ').length;
          if (k === 'skip') self.finish();
          else if (k === 'ok') { if (h.typed < full) h.typed = full; else { h.phase = 'walk'; h.step++; } }
        } else if (h.phase === 'walk' && k === 'skip') self.finish();
      });
      if (h.phase === 'walk') {
        var target = h.plan[h.step];
        if (!target) return self.finish();
        var move = SPEED * dt / 1000;
        if (h.heroX < target.x) h.heroX = Math.min(target.x, h.heroX + move);
        h.walk.stops.forEach(function (s, i) { if (GX(i) - 14 < h.heroX - 4 && s.state === 'dark') h.revealed[i] = true; });
        if (h.heroX >= target.x) {
          if (target.exit) { h.doorOpen = true; return self.finish(); }
          self.talk(target.stop);
        }
      } else if (h.phase === 'talk') {
        h.typed += TYPE_CPS * dt / 1000;
      }
    },
    draw: function (t) {
      var h = hall, call = h.s.calls[h.sel];
      // room: header, wall, floor, road
      for (var x = 0; x < W; x += T) {
        spr('panel', x, 0);
        spr('brick', x, 16); spr('brick', x, 32);
        for (var y = 48; y < 120; y += T) spr('floor', x, y);
        spr('carpet', x, ROAD_Y); spr('carpet', x, ROAD_Y + T);
      }
      txt(clip('SESSION · ' + h.s.title, 46), 6, 5, 'Y');
      for (var i = 0; i < 5; i++) spr('torch', GX(i) + 26 - 8, 16);
      var gates = Story.GATES;
      gates.forEach(function (g, gi) {
        var cx = GX(gi), stop = h.walk.stops[gi], shown = h.revealed[gi], dark = shown && stop.state === 'dark';
        spr(g.sprite, cx - 16, 20, { scale: 2, alpha: dark ? 0.35 : 1 });
        txt(g.short, cx, 54, h.focus === gi ? 'Y' : (dark ? 'D' : 'W'), { align: 'center' });
        if (shown) spr(dark ? 'icon-dark' : (stop.says === 'pass' ? 'icon-ok' : ({ allow: 'icon-ok', yes: 'icon-ok', never: 'icon-no', no: 'icon-no' }[stop.says] || 'icon-ask')), cx - 8, 64, { alpha: stop.says === 'pass' ? 0.55 : 1 });
        // the gate arch over the road
        rect(cx - 2, ROAD_Y - 6, 4, 2, 'Y');
      });
      spr(h.doorOpen ? 'exit-open' : 'exit-shut', EXIT_X, ROAD_Y, { scale: 2 });
      // the hero, carrying the call
      var moving = h.phase === 'walk', frame = moving ? Math.floor(t / 150) % 2 : 0;
      spr('hero-left-' + frame, h.heroX, ROAD_Y - 4, { scale: 2, flip: true });
      spr('parcel', h.heroX + 18, ROAD_Y - 10, { scale: 1 });
      // the call list
      rect(0, 120, W, H - 120, 'E');
      var n = h.s.calls.length;
      for (var r = 0; r < 4 && h.top + r < n; r++) {
        var idx = h.top + r, c = h.s.calls[idx], y2 = 123 + r * 10, on = idx === h.sel;
        if (on) rect(2, y2 - 1, W - 4, 10, 'B');
        rect(6, y2 + 1, 6, 6, c.final === 'block' ? 'R' : (c.by === 'you' ? 'Y' : 'G'));
        txt(clip(hhmm(c.ts) + ' ' + label(c), 44), 18, y2, on ? 'W' : 'A', { shadow: false });
      }
      txt((h.sel + 1) + '/' + n + (n > 4 ? '  ↑↓ choose' : ''), W - 6, 163, 'D', { align: 'right', shadow: false });
      // the dialogue box
      box(2, 172, W - 4, 42);
      var lines, count;
      if (h.phase === 'idle') { lines = Story.wrap(label(call), 46, 3); lines.push('ENTER: send it through the gates'); count = 9999; }
      else { lines = h.lines; count = Math.floor(h.typed); }
      var used = 0; lines.forEach(function (ln, li) { var part = ln.slice(0, Math.max(0, count - used)); used += ln.length + 1; txt(part, 8, 177 + li * 9, li === lines.length - 1 && h.phase === 'idle' ? 'L' : (h.phase === 'done' ? (call.final === 'block' ? 'O' : 'L') : 'W'), { shadow: false }); });
      if ((h.phase === 'talk' && h.typed >= h.lines.join(' ').length) && Math.floor(t / 400) % 2 === 0) txt('▼', W - 12, 203, 'Y', { shadow: false });
      if (h.phase === 'done') txt('←→ read each gate · ENTER again', W - 8, 203, 'S', { align: 'right', shadow: false });
    },
  };

  // ---------- loop and sizing ----------
  var last = 0;
  function frame(now) {
    var dt = Math.min(64, now - (last || now)); last = now;
    if (scene) { scene.update(dt); ctx.fillStyle = PAL.K; ctx.fillRect(0, 0, W, H); scene.draw(now); }
    requestAnimationFrame(frame);
  }
  function fit() {
    var avail = Math.min(window.innerWidth - 24, 1152), top = canvas.getBoundingClientRect().top || 0;
    var k = Math.max(1, Math.floor(Math.min(avail / W, (window.innerHeight * 0.82) / H) * 100) / 100); k = k >= 2 ? Math.floor(k) : k;
    canvas.style.width = W * k + 'px'; canvas.style.height = H * k + 'px';
  }
  window.addEventListener('resize', fit); fit();

  function start() {
    var data = window.DAVE_WORLD && window.DAVE_WORLD.districts ? window.DAVE_WORLD : { generated: '', districts: [], calls: 0 };
    useWorld(data, false); requestAnimationFrame(frame);
  }
  var ready = function () { return sheet.complete && sheet.naturalWidth ? Promise.resolve() : new Promise(function (r) { sheet.onload = sheet.onerror = r; }); };
  var fontReady = document.fonts && document.fonts.load ? document.fonts.load(FONT).catch(function () {}) : Promise.resolve();
  Promise.all([ready(), fontReady]).then(start);
  canvas.addEventListener('click', function () { canvas.focus(); });
})();
