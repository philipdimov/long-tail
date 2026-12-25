/*
 * Long Tail online — the admin page.
 *
 * Unlocked with the admin password, checked on the server (function `admin`).
 * Everything shown here, answers included, comes from the server after that;
 * this file holds no question data.
 */
(function () {
  'use strict';

  var TIERS = [null, 'Obvious', 'Solid', 'Sharp', 'Deep cut', 'Long tail'];
  var S = null;
  var view = 'open';     // open | dismissed | hidden
  var data = null;       // last list from the server
  var selected = {};     // flag id -> true
  var busy = false;

  function $(id) { return document.getElementById(id); }
  function all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) { if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function show(id) { all('.screen').forEach(function (s) { s.classList.toggle('active', s.id === id); }); }
  function tier(t) { return el('span', { class: 'tier t' + t, text: TIERS[t] || ('Tier ' + t) }); }
  function when(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function status(text) { $('admin-status').textContent = text || ''; }
  function error(e) { $('admin-error').textContent = e ? (e.message || String(e)) : ''; }

  function call(action, body) {
    return S.call('admin', Object.assign({ action: action }, body || {})).catch(function (e) {
      if (e.code === 'not_admin') { showGate(); }
      throw e;
    });
  }

  /** How the game read what the player typed, in words. */
  function readAs(r) {
    if (!r) return '';
    if (r.status === 'exact') return 'the game accepts it as ' + r.name + ' (' + (TIERS[r.tier] || r.tier) + ')';
    if (r.status === 'typo') return 'the game reads it as a typo of ' + r.name + ' (' + (TIERS[r.tier] || r.tier) + ')';
    if (r.status === 'ambiguous') return 'the game finds it ambiguous (not accepted)';
    return 'the game does not accept it';
  }

  // ---------- gate ----------
  function showGate(message) {
    $('gate-error').textContent = message || '';
    $('gate-password').value = '';
    show('screen-gate');
    setTimeout(function () { $('gate-password').focus(); }, 50);
  }
  function unlock(ev) {
    ev.preventDefault();
    var pw = $('gate-password').value;
    $('gate-go').disabled = true;
    $('gate-error').textContent = '';
    S.call('admin', { action: 'unlock', password: pw }).then(function () {
      return S.sb.auth.refreshSession(); // a fresh token, so the server sees the unlock straight away
    }).then(function () {
      $('gate-password').value = '';
      show('screen-admin');
      return load();
    }, function (e) {
      $('gate-error').textContent = e.message;
    }).then(function () { $('gate-go').disabled = false; });
  }
  function lock() {
    call('lock').then(function () { return S.sb.auth.refreshSession(); }).then(function () {
      data = null; selected = {}; clear($('question-list'));
      showGate('Locked.');
    }, error);
  }

  // ---------- list ----------
  function load() {
    error(null);
    var status_ = view === 'hidden' ? 'all' : view;
    return call('list', { status: status_ }).then(function (d) {
      data = d;
      var ids = {};
      d.flags.forEach(function (f) { ids[f.id] = true; });
      Object.keys(selected).forEach(function (id) { if (!ids[id]) delete selected[id]; });
      if (view === 'open') $('count-open').textContent = d.flags.length || '';
      $('count-hidden').textContent = d.hidden.length || '';
      render();
    }, error);
  }

  function groups() {
    var byPrompt = {};
    var order = [];
    var flags = data.flags.filter(function (f) { return view !== 'hidden' || (data.prompts[f.promptId] && data.prompts[f.promptId].hidden); });
    flags.forEach(function (f) {
      if (!byPrompt[f.promptId]) { byPrompt[f.promptId] = []; order.push(f.promptId); }
      byPrompt[f.promptId].push(f);
    });
    if (view === 'hidden') data.hidden.forEach(function (id) { if (!byPrompt[id]) { byPrompt[id] = []; order.push(id); } });
    // most flagged first
    order.sort(function (a, b) { return byPrompt[b].length - byPrompt[a].length; });
    return order.map(function (id) { return { id: id, prompt: data.prompts[id] || null, flags: byPrompt[id] }; });
  }

  function shownFlags() {
    var out = [];
    groups().forEach(function (g) { g.flags.forEach(function (f) { out.push(f); }); });
    return out;
  }

  function render() {
    var list = $('question-list');
    clear(list);
    var gs = groups();
    if (!gs.length) {
      list.appendChild(el('p', { class: 'empty-state', text: view === 'open' ? 'No open flags. Nothing to fix.' : view === 'hidden' ? 'No hidden questions.' : 'No dismissed flags.' }));
    }
    gs.forEach(function (g) { list.appendChild(card(g)); });
    updateToolbar();
  }

  function card(g) {
    var p = g.prompt || { id: g.id, text: '(question no longer on the server)', category: '', answers: [], knownWrong: [], saved: [] };
    var reasons = {};
    g.flags.forEach(function (f) { reasons[f.reason] = (reasons[f.reason] || 0) + 1; });
    var hits = {};
    g.flags.forEach(function (f) { if (f.typedRead && f.typedRead.name) hits[f.typedRead.name] = true; });

    var actions = el('div', { class: 'q-actions' }, [
      g.prompt ? (p.hidden
        ? el('button', { type: 'button', class: 'btn ghost small', text: 'Restore', title: 'Put it back into new games', onclick: function () { act('restore', { promptId: p.id }, 'Restored: it can come up in new games again.'); } })
        : el('button', { type: 'button', class: 'btn ghost small', text: 'Hide', title: 'Leave it out of new games (can be restored)', onclick: function () { act('hide', { promptId: p.id }, 'Hidden: it won\u2019t come up in new games.'); } })) : null,
      g.prompt ? el('button', { type: 'button', class: 'btn ghost small danger', text: 'Delete', onclick: function () { del(p, g.flags.length); } }) : null
    ]);

    var flagList = el('ul', { class: 'flag-list' });
    g.flags.forEach(function (f) { flagList.appendChild(flagRow(f)); });

    var answers = el('details', { class: 'answers' }, [
      el('summary', { text: 'Answers (' + p.answers.length + ')' + (p.knownWrong.length ? ', known wrong answers (' + p.knownWrong.length + ')' : '') + (p.saved.length ? ', saved by your group (' + p.saved.length + ')' : '') }),
      el('ul', { class: 'answer-list' }, p.answers.map(function (a) {
        return el('li', { class: hits[a.name] ? 'hit' : '' }, [a.name, a.aliases.length ? el('span', { class: 'aka', text: '(' + a.aliases.join(', ') + ')' }) : null, tier(a.tier)]);
      })),
      p.knownWrong.length ? el('p', { class: 'small-text' }, [el('b', { text: 'Known wrong: ' }), p.knownWrong.join(', ')]) : null,
      p.saved.length ? el('p', { class: 'small-text' }, [el('b', { text: 'Saved by your group: ' }), p.saved.map(function (s) { return s.text + (s.answerName ? ' (= ' + s.answerName + ')' : ' (' + (TIERS[s.newTier] || 'new') + ')'); }).join(', ')]) : null,
      p.source ? el('p', { class: 'small-text muted', text: 'Source: ' + p.source + (p.complete ? '' : ' (list may be incomplete)') }) : null
    ]);

    var summary = Object.keys(reasons).map(function (r) { return reasons[r] + '× ' + (data.reasons[r] || r); }).join(' · ');
    return el('article', { class: 'card q-card' }, [
      el('div', { class: 'q-head' }, [
        el('div', {}, [
          el('h3', { text: p.text }),
          el('div', { class: 'q-meta' }, [
            p.category ? el('span', { class: 'category-chip', text: p.category }) : null,
            p.hidden ? el('span', { class: 'pill hidden-pill', text: 'Hidden' }) : null,
            p.hard ? el('span', { class: 'pill', text: 'Hard' }) : null,
            el('code', { text: p.id })
          ]),
          summary ? el('p', { class: 'small-text muted', text: summary }) : null
        ]),
        actions
      ]),
      g.flags.length ? flagList : null,
      answers
    ]);
  }

  function flagRow(f) {
    var box = el('input', { type: 'checkbox', 'aria-label': 'Select this flag' });
    box.checked = !!selected[f.id];
    box.addEventListener('change', function () { if (box.checked) selected[f.id] = true; else delete selected[f.id]; updateToolbar(); });
    var btn = f.status === 'open'
      ? el('button', { type: 'button', class: 'btn ghost small', text: 'Dismiss', onclick: function () { act('dismiss', { ids: [f.id] }, 'Dismissed.'); } })
      : el('button', { type: 'button', class: 'btn ghost small', text: 'Reopen', onclick: function () { act('reopen', { ids: [f.id] }, 'Reopened.'); } });
    return el('li', { class: f.status }, [
      box,
      el('div', {}, [
        el('div', { class: 'flag-reason', text: data.reasons[f.reason] || f.reason }),
        f.typed ? el('div', { class: 'flag-typed' }, ['Typed \u201c', el('b', { text: f.typed }), '\u201d: ' + readAs(f.typedRead)]) : null,
        f.note ? el('div', { class: 'flag-note', text: '\u201c' + f.note + '\u201d' }) : null,
        el('div', { class: 'flag-by', text: f.playerName + ' \u00b7 room ' + (f.roomCode || '?') + ', round ' + ((f.roundIdx || 0) + 1) + ' \u00b7 ' + when(f.createdAt) + (f.status === 'dismissed' ? ' \u00b7 dismissed ' + when(f.resolvedAt) : '') })
      ]),
      el('div', { class: 'flag-actions' }, [btn])
    ]);
  }

  function updateToolbar() {
    var n = Object.keys(selected).length;
    var shown = shownFlags();
    $('copy-summary').disabled = n === 0;
    $('copy-summary').textContent = n ? 'Copy summary of ' + n + ' for Claude Code' : 'Copy summary for Claude Code';
    $('dismiss-selected').disabled = n === 0 || !shown.some(function (f) { return selected[f.id] && f.status === 'open'; });
    $('select-all').checked = shown.length > 0 && shown.every(function (f) { return selected[f.id]; });
    $('select-all').disabled = shown.length === 0;
  }

  // ---------- actions ----------
  function act(action, body, done) {
    if (busy) return Promise.resolve();
    busy = true; error(null); status('Working…');
    return call(action, body).then(function () { status(done); return load(); }, function (e) { status(''); error(e); })
      .then(function () { busy = false; });
  }

  function del(p, nFlags) {
    var saved = p.saved.length;
    var msg = 'Delete this question from the server for good?\n\n\u201c' + p.text + '\u201d\n(' + p.id + ')\n\n' +
      'Its ' + nFlags + ' flag' + (nFlags === 1 ? '' : 's') + (saved ? ' and ' + saved + ' saved answer' + (saved === 1 ? '' : 's') : '') + ' go with it. ' +
      'The normal question upload won\u2019t add it back. To keep it out of games but undoable, use Hide instead.';
    if (!window.confirm(msg)) return;
    act('delete', { promptId: p.id, confirm: p.id }, 'Deleted ' + p.id + '.');
  }

  /** A plain-text summary of the selected flags, to paste into Claude Code. */
  function summaryText() {
    var picked = shownFlags().filter(function (f) { return selected[f.id]; });
    var by = {}, order = [];
    picked.forEach(function (f) { if (!by[f.promptId]) { by[f.promptId] = []; order.push(f.promptId); } by[f.promptId].push(f); });
    var lines = [
      'Long Tail: ' + picked.length + ' player flag' + (picked.length === 1 ? '' : 's') + ' on ' + order.length + ' question' + (order.length === 1 ? '' : 's') + ', copied from the admin page on ' + new Date().toISOString().slice(0, 10) + '.',
      'Please check each one against the question data (data/questions.js, made by the question generator) and fix what is really wrong; say which flags you think need no change.',
      'After fixing, the server copy is updated with: node server/tools/update-prompts.js --changed',
      ''
    ];
    order.forEach(function (id, i) {
      var p = data.prompts[id] || { text: '(no longer on the server)', category: '', answers: [] };
      lines.push((i + 1) + '. ' + id + ': \u201c' + p.text + '\u201d' + (p.category ? ' [' + p.category + ']' : '') + (p.hidden ? ' (hidden)' : '') +
        (p.answers.length ? ' (' + p.answers.length + ' answers on the server)' : ''));
      by[id].forEach(function (f) {
        var bits = ['   - ' + (data.reasons[f.reason] || f.reason)];
        if (f.typed) bits.push(': \u201c' + f.typed + '\u201d (' + readAs(f.typedRead) + ')');
        if (f.note) bits.push('. Note: \u201c' + f.note + '\u201d');
        bits.push(' (' + f.playerName + ', ' + when(f.createdAt) + ')');
        lines.push(bits.join(''));
      });
      var named = by[id].filter(function (f) { return f.typedRead && f.typedRead.name; }).map(function (f) { return f.typedRead.name; });
      named.filter(function (n, k) { return named.indexOf(n) === k; }).forEach(function (n) {
        var a = p.answers.filter(function (x) { return x.name === n; })[0];
        if (a) lines.push('     Answer entry now: ' + a.name + ', ' + (TIERS[a.tier] || a.tier) + (a.aliases.length ? ', aliases: ' + a.aliases.join(', ') : ''));
      });
    });
    return lines.join('\n');
  }

  function copySummary() {
    var text = summaryText();
    var fallback = function () { $('copy-text').value = text; $('copy-dialog').showModal(); $('copy-text').select(); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () {
        status('Copied a summary of ' + Object.keys(selected).length + ' flag' + (Object.keys(selected).length === 1 ? '' : 's') + '. Paste it into Claude Code.');
      }, fallback);
    } else fallback();
  }

  function setView(v) {
    view = v;
    all('.tab').forEach(function (t) { t.setAttribute('aria-selected', String(t.getAttribute('data-view') === v)); });
    selected = {};
    status('');
    load();
  }

  // ---------- start ----------
  function init() {
    $('gate-form').addEventListener('submit', unlock);
    $('lock').addEventListener('click', lock);
    $('refresh').addEventListener('click', function () { status(''); load(); });
    all('.tab').forEach(function (t) { t.addEventListener('click', function () { setView(t.getAttribute('data-view')); }); });
    $('select-all').addEventListener('change', function () {
      var on = $('select-all').checked;
      shownFlags().forEach(function (f) { if (on) selected[f.id] = true; else delete selected[f.id]; });
      render();
    });
    $('copy-summary').addEventListener('click', copySummary);
    $('dismiss-selected').addEventListener('click', function () {
      var ids = shownFlags().filter(function (f) { return selected[f.id] && f.status === 'open'; }).map(function (f) { return f.id; });
      act('dismiss', { ids: ids }, 'Dismissed ' + ids.length + '.').then(function () { selected = {}; updateToolbar(); render(); });
    });
    $('copy-close').addEventListener('click', function () { $('copy-dialog').close(); });

    try { S = new window.LongTail.OnlineSession(window.LONGTAIL_ONLINE); } catch (e) {
      show('screen-gate'); $('gate-error').textContent = e.message; return;
    }
    S.start().then(function () {
      return S.call('admin', { action: 'status' }).then(function () { show('screen-admin'); return load(); }, function () { showGate(); });
    }, function (e) { showGate(e.message); });
  }

  init();
})();
