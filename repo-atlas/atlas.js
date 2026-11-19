/* Repo Atlas page: renders window.DAVE_ATLAS as text only (textContent everywhere — no repository
 * string ever becomes HTML). No network, no injected markup, no way to change anything but the view. */
'use strict';
(function () {
  var data = window.DAVE_ATLAS || {owner: '', repos: [], lab: []};
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  document.title = 'Repo Atlas — ' + (data.owner || 'repos');
  $('atlas-title').textContent = 'Repo Atlas — ' + (data.owner || 'repositories');
  var meta = (data.scope === 'private' ? 'public + private scope' : 'public scope') +
    ' · ' + (data.generatedAt ? 'generated ' + data.generatedAt : 'a local snapshot') +
    ' · descriptions, README text and file names are untrusted data';
  $('atlas-meta').textContent = meta;

  var notices = [];
  if (data.placeholder) notices.push(data.placeholder);
  if (data.truncated) notices.push('This snapshot is capped at ' + data.repos.length + ' repositories — GitHub returned more, so the list is not exhaustive.');
  if (notices.length) { $('atlas-notice').hidden = false; $('atlas-notice').textContent = notices.join(' '); }

  var repos = Array.isArray(data.repos) ? data.repos : [];
  var clusters = [], langs = [];
  repos.forEach(function (r) {
    if (r.kind && clusters.indexOf(r.kind.label) < 0) clusters.push(r.kind.label);
    if (r.language && langs.indexOf(r.language) < 0) langs.push(r.language);
  });
  clusters.sort(); langs.sort();
  clusters.forEach(function (c) { $('cluster').appendChild(el('option', '', c)); });
  langs.forEach(function (l) { $('language').appendChild(el('option', '', l)); });

  function copyFallback(text, near) {
    // Always-visible fallback when the clipboard is unavailable or denied: show the command, select it.
    var bar = $('copier'), input = $('copier-text');
    // While the detail dialog is modal, the page body is inert — the fallback must live inside it.
    var dlg = $('detail');
    if (dlg && dlg.open && near && near.parentElement) near.parentElement.appendChild(bar);
    input.value = text;
    bar.hidden = false;
    input.focus();
    input.select();
  }
  function restoreCopier() {
    var bar = $('copier');
    if (bar && bar.parentElement !== document.body) document.body.appendChild(bar);
    if (bar) bar.hidden = true;
  }
  function copy(text, btn) {
    var done = function () { btn.textContent = 'copied'; setTimeout(function () { btn.textContent = 'copy'; }, 1200); };
    var failed = function () { copyFallback(text, btn); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, failed);
    else {
      var t = el('textarea'); t.value = text; document.body.appendChild(t); t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(t);
      if (ok) done(); else failed();
    }
  }

  function badge(text, cls) { return el('span', 'badge ' + cls, text); }

  function card(r) {
    var b = el('button', 'card' + (data.highlight === r.nameWithOwner ? ' marked' : ''));
    b.type = 'button';
    b.setAttribute('aria-label', 'Details for ' + r.nameWithOwner);
    b.appendChild(el('h3', '', r.name));
    var badges = el('p', 'badges');
    badges.appendChild(badge(r.kind.label, 'cluster'));
    if (r.language) badges.appendChild(badge(r.language, ''));
    if (r.visibility === 'private') badges.appendChild(badge('private', 'private'));
    if (r.isArchived) badges.appendChild(badge('archived', 'warn'));
    if (r.isFork) badges.appendChild(badge('fork', ''));
    b.appendChild(badges);
    b.appendChild(el('p', 'desc', r.description || '—'));
    var dates = el('p', 'dates');
    dates.appendChild(el('span', '', 'pushed ' + (r.pushedAt ? r.pushedAt.slice(0, 10) : '—')));
    dates.appendChild(el('span', '', 'updated ' + (r.updatedAt ? r.updatedAt.slice(0, 10) : '—')));
    b.appendChild(dates);
    b.appendChild(el('p', 'basis', r.kind.basis || ''));
    if (!r.detail) b.appendChild(el('span', 'mapcmd', '/dave repos map ' + r.nameWithOwner + ' — enrich this card'));
    b.addEventListener('click', function () { openDetail(r); });
    return b;
  }

  var state = {q: '', cluster: '', language: '', sort: 'pushedAt'};
  function render() {
    var grid = $('grid');
    grid.textContent = '';
    var q = state.q.toLowerCase();
    var shown = repos.filter(function (r) {
      if (state.cluster && r.kind.label !== state.cluster) return false;
      if (state.language && r.language !== state.language) return false;
      if (q && (r.name + ' ' + r.description + ' ' + r.topics.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return (b[state.sort] || '').localeCompare(a[state.sort] || ''); });
    shown.forEach(function (r) { grid.appendChild(card(r)); });
    $('count').textContent = shown.length + ' of ' + repos.length + ' repositories';
    $('empty').hidden = shown.length > 0;
  }
  $('search').addEventListener('input', function (e) { state.q = e.target.value; render(); });
  $('cluster').addEventListener('change', function (e) { state.cluster = e.target.value; render(); });
  $('language').addEventListener('change', function (e) { state.language = e.target.value; render(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });

  var lastFocus = null;
  function openDetail(r) {
    lastFocus = document.activeElement;
    $('detail-title').textContent = r.nameWithOwner;
    var badges = $('detail-badges'); badges.textContent = '';
    badges.appendChild(badge(r.kind.label + ' — ' + (r.kind.basis || ''), 'cluster'));
    if (r.visibility === 'private') badges.appendChild(badge('private', 'private'));
    if (r.isArchived) badges.appendChild(badge('archived', 'warn'));
    if (r.isFork) badges.appendChild(badge('fork', ''));
    $('detail-desc').textContent = r.description || '';
    var readme = r.detail ? (r.detail.readme || '(README unavailable or empty)') : '(not enriched — copy the map command below, run it, reopen)';
    if (r.detail && r.detail.readmePartial) readme += '\n\n… (README truncated or unavailable in full)';
    $('detail-readme').textContent = readme;
    var entries = $('detail-entries'); entries.textContent = '';
    (r.detail && r.detail.entries && r.detail.entries.length ? r.detail.entries : ['(no top-level map — enrich first)']).forEach(function (n) { entries.appendChild(el('li', '', n)); });
    if (r.detail && r.detail.entriesPartial) entries.appendChild(el('li', '', '… (list partial or capped at 60)'));
    var commands = $('detail-commands'); commands.textContent = '';
    var cmds = ['/dave repos explain ' + r.nameWithOwner];
    if (r.detail) r.detail.entries.forEach(function (n) {
      if (n.slice(-1) === '/') cmds.push('/dave repos explain ' + r.nameWithOwner + ' ' + encodeURIComponent(n.slice(0, -1)));
    });
    if (!r.detail) cmds.push('/dave repos map ' + r.nameWithOwner);
    cmds.forEach(function (c) {
      var li = el('li'); li.appendChild(el('code', 'cmd', c));
      var btn = el('button', 'copy', 'copy'); btn.type = 'button';
      btn.setAttribute('aria-label', 'Copy ' + c);
      btn.addEventListener('click', function () { copy(c, btn); });
      li.appendChild(btn); commands.appendChild(li);
    });
    var dlg = $('detail');
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    $('detail-close').focus();
  }
  function closeDetail() {
    var dlg = $('detail');
    if (dlg.open) dlg.close(); else dlg.removeAttribute('open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $('detail-close').addEventListener('click', closeDetail);
  $('detail').addEventListener('close', function () { restoreCopier(); if (lastFocus && lastFocus.focus) lastFocus.focus(); });
  $('detail').addEventListener('click', function (e) { if (e.target === $('detail')) closeDetail(); });

  var lab = $('lab-list');
  (Array.isArray(data.lab) ? data.lab : []).forEach(function (s) {
    var li = el('li');
    li.appendChild(el('span', 'who', s.name + ' — ' + s.note));
    li.appendChild(el('code', 'cmd', s.command));
    var btn = el('button', 'copy', 'copy'); btn.type = 'button';
    btn.setAttribute('aria-label', 'Copy ' + s.command);
    btn.addEventListener('click', function () { copy(s.command, btn); });
    li.appendChild(btn);
    lab.appendChild(li);
  });

  render();
  if (data.highlight) {
    var marked = document.querySelector('.card.marked');
    if (marked) marked.focus();
  }
})();
