/*
 * Long Tail online — screens and input for the multiplayer page.
 * The server decides everything (js/online-session.js talks to it); this file
 * only shows the state it sends and passes on what the player types or clicks.
 */
(function () {
  'use strict';
  var LT = window.LongTail;
  var S = null;           // OnlineSession
  var state = null;       // last state from the server
  var shownKey = '';      // which screen instance is on show, e.g. "turn:2:3"
  var refreshing = null, refreshAgain = false;
  var heartbeat = null;
  var timer = null, finishTimer = null;
  var turn = null;        // { key, mine: [], over, pending }
  var settingsEdit = { at: 0, timer: null };
  var challengeCtx = null;
  var savedTiers = [];

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  function all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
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
  function tierInfo(tier) {
    var list = (state && state.tiers) || [];
    return list.filter(function (t) { return t.tier === tier; })[0] || { tier: tier, label: 'Tier ' + tier, points: 0 };
  }
  function tierBadge(tier, withPoints) {
    var t = tierInfo(tier);
    return el('span', { class: 'tier t' + tier, text: withPoints ? t.label + ' ' + t.points : t.label });
  }
  function show(id) {
    var changed = !$(id).classList.contains('active');
    all('.screen').forEach(function (s) { s.classList.toggle('active', s.id === id); });
    if (changed) window.scrollTo(0, 0);
  }
  function formatTime(secs) {
    if (secs < 60) return secs + ' s';
    var m = Math.floor(secs / 60), r = secs % 60;
    return m + ' min' + (r ? ' ' + r + ' s' : '');
  }
  function clockText(secs) { return secs < 60 ? String(secs) : Math.floor(secs / 60) + ':' + ('0' + (secs % 60)).slice(-2); }
  function name(id) { return (state && state.names[id]) || 'Someone'; }
  function roundLabel() { return 'Round ' + (state.round.idx + 1) + ' of ' + state.room.totalRounds; }
  function errText(e) { return (e && e.message) || 'Something went wrong. Try again.'; }

  function setError(id, e) { $(id).textContent = e ? errText(e) : ''; }

  // ---------- talking to the server ----------
  function refresh() {
    if (!S || !S.code) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = S.state().then(apply, onStateError).then(function () {
      refreshing = null;
      if (refreshAgain) { refreshAgain = false; return refresh(); }
    });
    return refreshing;
  }

  function onStateError(e) {
    if (e.code === 'not_in_room' || e.code === 'unknown_room') {
      var code = S.code;
      S.forget();
      state = null;
      goHome('You’re no longer in room ' + code + '. Join again or create a new room.');
    } else if (e.code === 'not_passed' || e.code === 'not_signed_in') {
      S.forget();
      state = null;
      showGate();
    } else if (e.code !== 'offline') {
      console.warn(e);
    }
  }

  /** Act on an action's reply: a full state, or an error shown in `errorBox`. */
  function act(promise, errorBox) {
    if (errorBox) setError(errorBox, null);
    return promise.then(function (s) { if (s && s.room) apply(s); return s; }, function (e) {
      if (e.code === 'not_in_room' || e.code === 'unknown_room' || e.code === 'not_passed') return onStateError(e);
      if (errorBox) setError(errorBox, e); else console.warn(e);
    });
  }

  /** Tell the server we're here and catch anything Realtime missed: every 10.5 s, or 3.5 s without Realtime. */
  function startHeartbeat() {
    var beats = 0;
    clearInterval(heartbeat);
    heartbeat = setInterval(function () {
      beats++;
      if (!S.live || beats % 3 === 0) refresh();
    }, 3500);
  }

  // ---------- the state machine ----------
  function apply(s) {
    if (!s || !s.room) return;
    state = s;
    document.body.classList.toggle('is-host', !!s.me.isHost);
    var host = s.players.filter(function (p) { return p.isHost; })[0];
    all('.host-name').forEach(function (n) { n.textContent = host ? host.name : 'the host'; });

    var key;
    if (s.room.status === 'lobby') key = 'lobby';
    else if (s.room.status === 'finished') key = 'final:' + s.room.gameNo;
    else if (s.round && s.round.status === 'open') key = 'turn:' + s.room.gameNo + ':' + s.round.idx;
    else if (s.round && s.round.status === 'scored') key = 'reveal:' + s.room.gameNo + ':' + s.round.idx;
    else key = 'wait';

    var fresh = key !== shownKey;
    // back in the lobby straight from a round: the host ended the game early
    if (fresh && key === 'lobby') endedNotice(/^(turn|reveal):/.test(shownKey || ''));
    shownKey = key;
    if (key === 'lobby') renderLobby(fresh);
    else if (key.indexOf('turn:') === 0) renderTurn(fresh);
    else if (key.indexOf('reveal:') === 0) renderReveal(fresh);
    else if (key.indexOf('final:') === 0) { renderFinal(); if (fresh) Sound.play('final'); }
    if (key.indexOf('turn:') !== 0) stopTurnTimers();
  }

  // ---------- gate and home ----------
  function showGate() {
    stopTurnTimers();
    $('gate-error').textContent = '';
    show('screen-gate');
    $('gate-password').focus();
  }

  function goHome(message) {
    stopTurnTimers();
    shownKey = '';
    document.body.classList.remove('is-host');
    $('home-name').value = $('home-name').value || S.savedName();
    var fromLink = new URLSearchParams(location.search).get('room');
    if (fromLink && !$('join-code').value) $('join-code').value = fromLink.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    $('home-error').textContent = message || '';
    show('screen-home');
    ($('home-name').value ? $('join-code') : $('home-name')).focus();
  }

  function homeName() {
    var n = $('home-name').value.trim();
    if (!n) { $('home-error').textContent = 'Enter your name first.'; $('home-name').focus(); return null; }
    return n;
  }

  function afterGate() {
    var fromLink = new URLSearchParams(location.search).get('room');
    var linkCode = fromLink ? fromLink.toUpperCase().replace(/[^A-Z]/g, '') : '';
    if (S.code && (!linkCode || linkCode === S.code)) {
      refresh().then(function () { if (!state) goHome(); });
    } else {
      goHome();
    }
  }

  // ---------- lobby ----------
  function maxRoundsFor(cats) {
    var n = 0;
    state.categories.forEach(function (c) { if (cats.indexOf(c.name) !== -1) n += c.count; });
    var lim = state.limits.rounds;
    return Math.max(lim.min, Math.min(lim.max, n));
  }

  function readSettings() {
    var cats = all('#category-list input').filter(function (i) { return i.checked; }).map(function (i) { return i.value; });
    var lim = state.limits;
    var rounds = Math.min(Number($('setting-rounds').value) || lim.rounds.standard, maxRoundsFor(cats));
    return { categories: cats, rounds: rounds, seconds: Number($('setting-seconds').value) || lim.seconds.standard };
  }

  function showSettings(st) {
    var isHost = state.me.isHost;
    var box = $('category-list');
    var wanted = state.categories.map(function (c) { return c.name; }).join('\n');
    if (box.getAttribute('data-cats') !== wanted) {
      clear(box);
      state.categories.forEach(function (c) {
        var input = el('input', { type: 'checkbox', value: c.name });
        input.addEventListener('change', onCategoryChange);
        box.appendChild(el('label', { class: 'cat-option' }, [input, el('span', { text: c.name })]));
      });
      box.setAttribute('data-cats', wanted);
    }
    all('#category-list input').forEach(function (i) { i.checked = st.categories.indexOf(i.value) !== -1; i.disabled = !isHost; });
    var n = st.categories.length, total = state.categories.length;
    $('cats-count').textContent = n === total ? '(all ' + total + ')' : '(' + n + ' of ' + total + ')';
    $('cats-all').hidden = n === total;

    var max = maxRoundsFor(st.categories);
    var lim = state.limits;
    $('setting-rounds').min = lim.rounds.min;
    $('setting-rounds').max = max;
    $('rounds-max-label').textContent = max;
    $('setting-seconds').min = lim.seconds.min;
    $('setting-seconds').max = lim.seconds.max;
    $('setting-rounds').value = st.rounds;
    $('setting-seconds').value = st.seconds;
    $('setting-rounds').disabled = !isHost;
    $('setting-seconds').disabled = !isHost;
    $('setting-rounds-value').textContent = st.rounds;
    $('setting-seconds-value').textContent = formatTime(st.seconds);
    $('reset-settings').textContent = 'Back to defaults (all categories, ' + lim.rounds.standard + ' rounds, ' + formatTime(lim.seconds.standard) + ')';

    var note = '';
    if (max < lim.rounds.max) note = (n === 1 ? 'This category has ' : 'These categories have ') + max + ' prompts, so up to ' + max + ' rounds. ';
    if (n === 1) note += 'Every round uses this category, with a different prompt each time.';
    else if (st.rounds <= n) note += 'Each round comes from a different category.';
    else note += 'With ' + n + ' categories, some come up more than once — never back to back, and never with the same prompt.';
    $('settings-note').textContent = note;

    // warn when chosen categories are close to running out of prompts the group hasn't played
    var left = state.stock || {};
    var low = st.categories.filter(function (c) { return left[c] != null && left[c] < state.lowStock; });
    $('stock-warning').hidden = !low.length;
    if (low.length) {
      $('stock-warning').textContent = 'Running low on new prompts: ' +
        low.map(function (c) { return c + ' (' + left[c] + ' unplayed)'; }).join(', ') +
        '. Played prompts will come round again until more are added.';
    }
    $('settings-who').textContent = isHost ? '' : '(chosen by the host)';
  }

  function onCategoryChange(ev) {
    if (!all('#category-list input').some(function (i) { return i.checked; })) {
      ev.target.checked = true;
      $('cats-error').textContent = 'Keep at least one category.';
      return;
    }
    $('cats-error').textContent = '';
    editSettings(readSettings());
  }

  /** The host changed a setting: show it now, send it after a short pause. */
  function editSettings(st) {
    showSettings(st);
    settingsEdit.at = Date.now();
    clearTimeout(settingsEdit.timer);
    settingsEdit.timer = setTimeout(function () {
      act(S.setSettings(st), 'lobby-error');
    }, 350);
  }

  function endedNotice(on) {
    var host = state.players.filter(function (p) { return p.isHost; })[0];
    $('lobby-notice').hidden = !on;
    $('lobby-notice').textContent = on ? (state.me.isHost ? 'You' : host ? host.name : 'The host') +
      ' ended the game. You\u2019re all still in room ' + state.room.code + ' \u2014 start again when you\u2019re ready.' : '';
  }

  function renderLobby(fresh) {
    $('lobby-code').textContent = state.room.code;
    var ol = $('lobby-players');
    clear(ol);
    state.players.forEach(function (p) {
      ol.appendChild(el('li', {}, [
        el('span', { text: p.name }),
        p.id === state.me.id ? el('span', { class: 'you', text: '(you)' }) : null,
        p.isHost ? el('span', { class: 'badge', text: 'Host' }) : null,
        p.connected ? null : el('span', { class: 'away', text: 'away' })
      ]));
    });
    $('lobby-count').textContent = '(' + state.players.length + ' of ' + state.limits.maxPlayers + ')';
    // don't overwrite the host's own edits while they are still being sent
    if (!(state.me.isHost && Date.now() - settingsEdit.at < 1500)) showSettings(state.room.settings);
    if (fresh) { $('lobby-error').textContent = ''; show('screen-lobby'); }
  }

  // ---------- a round ----------
  function stopTurnTimers() {
    clearInterval(timer); timer = null;
    clearTimeout(finishTimer); finishTimer = null;
    $('times-up').hidden = true;
  }

  function renderTurn(fresh) {
    var r = state.round;
    var iAmDone = r.doneIds.indexOf(state.me.id) !== -1;
    if (fresh) {
      turn = { key: shownKey, mine: r.mine || [], typed: [], over: false, pending: 0 };
      $('turn-round').textContent = roundLabel();
      setCategory('turn-category', r);
      $('turn-player').textContent = state.me.name;
      $('turn-prompt').textContent = r.text;
      $('answer-input').value = '';
      $('answer-input').disabled = false;
      flash('', '');
      renderMine();
      show('screen-turn');
      stopTurnTimers();
      timer = setInterval(tick, 100);
      tick();
    }
    showCounts({ g: state.room.gameNo, i: r.idx, c: r.counts || {} });
    if (iAmDone || turn.over) {
      $('answer-input').disabled = true;
      $('done-early').hidden = true;
      var here = state.players.filter(function (p) { return p.connected; }).length;
      $('turn-waiting').hidden = false;
      $('turn-waiting').textContent = (iAmDone ? 'You’re done. ' : 'Time’s up. ') + 'Waiting for results… (' + Math.min(r.doneIds.length, here) + ' of ' + here + ' done)';
    } else {
      $('done-early').hidden = false;
      $('turn-waiting').hidden = true;
    }
  }

  function tick() {
    if (!state || !state.round || !turn) return;
    var r = state.round;
    var now = S.now();
    var before = r.startsAt - now;
    $('countdown').hidden = before <= 0;
    $('turn-live').hidden = before > 0;
    if (before > 0) {
      $('countdown-num').textContent = Math.ceil(before / 1000);
      $('timer-bar').style.transform = 'scaleX(1)';
      turn.sawCountdown = true;
      return;
    }
    if (!turn.started) { // the round has just begun (not when rejoining one already under way)
      turn.started = true;
      if (turn.sawCountdown || now - r.startsAt < 1500) Sound.play('start');
    }
    if (!$('answer-input').disabled && document.activeElement !== $('answer-input') && !turn.focused) {
      turn.focused = true;
      $('answer-input').focus();
    }
    var total = r.endsAt - r.startsAt;
    var left = Math.max(0, r.endsAt - now);
    var secs = Math.ceil(left / 1000);
    $('clock').textContent = clockText(secs);
    $('clock').classList.toggle('low', secs <= 5);
    $('timer-bar').style.transform = 'scaleX(' + (left / total) + ')';
    $('timer-bar').classList.toggle('low', secs <= 5);
    if (secs >= 1 && secs <= 5 && secs !== turn.lastTick && !turn.over && r.doneIds.indexOf(state.me.id) === -1) {
      turn.lastTick = secs;
      Sound.play('tick', secs);
    }
    if (left <= 0 && !turn.over) timeUp();
  }

  function timeUp() {
    turn.over = true;
    var input = $('answer-input');
    if (input.value.trim() && !input.disabled) sendAnswer(input.value); // keep a half-typed answer (server allows a short grace)
    input.value = '';
    input.disabled = true;
    input.blur();
    $('times-up').hidden = false;
    setTimeout(function () { $('times-up').hidden = true; }, 1100);
    if (state.round.doneIds.indexOf(state.me.id) === -1) Sound.play('timeup');
    askForResults();
    renderTurn(false);
  }

  /** After time + a moment, ask the server to score; keep asking until it has. */
  function askForResults() {
    clearTimeout(finishTimer);
    var r = state.round;
    var wait = Math.max(300, r.endsAt + state.limits.finishAfterMs + 300 - S.now());
    finishTimer = setTimeout(function again() {
      if (!state || shownKey.indexOf('turn:') !== 0) return;
      act(S.score()).then(function () {
        if (shownKey.indexOf('turn:') === 0) finishTimer = setTimeout(again, 1500);
      });
    }, wait);
  }

  function sendAnswer(raw) {
    var text = raw.trim();
    if (!text) return Promise.resolve();
    var key = turn.key;
    if (turn.typed.indexOf(text) === -1) turn.typed.push(text);
    turn.pending++;
    return S.submit(text).then(function (res) {
      if (!turn || turn.key !== key) return;
      if (res.mine) { turn.mine = res.mine; renderMine(); }
      if (res.counts && state && state.round) showCounts({ g: state.room.gameNo, i: state.round.idx, c: res.counts });
      if (res.status === 'valid') { flash('', ''); Sound.play('correct', res.tier); }
      else if (res.status === 'repeat') { flash('Already got ' + res.name, 'repeat'); Sound.play('repeat'); }
      else if (res.status === 'invalid') { flash('“' + text + '” — invalid', 'invalid'); Sound.play('wrong'); }
    }, function (e) {
      if (!turn || turn.key !== key) return;
      if (e.code === 'time_up') { flash('Too late — time was up', 'invalid'); refresh(); }
      else if (e.code === 'done' || e.code === 'round_closed') refresh();
      else flash(errText(e), 'invalid');
    }).then(function () { if (turn && turn.key === key) turn.pending--; });
  }

  function flash(message, kind) {
    var box = $('answer-feedback');
    box.textContent = message;
    box.className = 'answer-feedback ' + kind;
    clearTimeout(flash.t);
    if (message) flash.t = setTimeout(function () { box.textContent = ''; }, 1800);
  }

  function renderMine() {
    var ul = $('my-answers');
    clear(ul);
    var total = 0;
    turn.mine.slice().reverse().forEach(function (a) {
      total += a.points;
      ul.appendChild(el('li', { class: 'scored' }, [
        el('span', { class: 'label', text: a.name }),
        tierBadge(a.tier),
        el('span', { class: 'points', text: '+' + a.points })
      ]));
    });
    $('turn-total').textContent = turn.mine.length
      ? turn.mine.length + ' valid · ' + total + ' points so far (split if someone else says the same)'
      : '';
  }

  /** Live count of correct words per player (counts only: the server never sends others' words mid-round). */
  var countsShown = { key: '', c: {} };
  function showCounts(live) {
    if (!state || !state.round || !live) return;
    var key = live.g + ':' + live.i;
    if (key !== state.room.gameNo + ':' + state.round.idx) return; // an old round's counts
    var c = live.c || {};
    // never go backwards because of a stale message
    if (countsShown.key === key) Object.keys(countsShown.c).forEach(function (id) { if ((c[id] || 0) < countsShown.c[id]) c[id] = countsShown.c[id]; });
    countsShown = { key: key, c: c };
    var ul = $('live-counts');
    clear(ul);
    var done = state.round.doneIds || [];
    state.players.forEach(function (p) {
      var n = c[p.id] || 0;
      ul.appendChild(el('li', { class: (p.id === state.me.id ? 'me' : '') + (done.indexOf(p.id) !== -1 ? ' done' : ''), title: p.name + ': ' + n + ' correct' }, [
        el('span', { class: 'who', text: p.id === state.me.id ? 'You' : p.name }),
        el('span', { class: 'n', text: String(n) })
      ]));
    });
  }

  /** Category chip, plus a "Hard" tag for short or obscure prompts (as in the local game). */
  function setCategory(id, round) {
    var chip = $(id);
    chip.textContent = round.category;
    if (round.hard) chip.appendChild(el('span', { class: 'hard-tag', text: 'Hard', title: 'A short or obscure list' }));
  }

  // ---------- results ----------
  function renderReveal(fresh) {
    var r = state.round, res = r.results;
    $('reveal-round').textContent = roundLabel();
    setCategory('reveal-category', r);
    $('reveal-prompt').textContent = r.text;

    var blocked = {};
    (r.challenges || []).forEach(function (c) { if (c.status === 'open' || c.status === 'accepted') blocked[c.text.toLowerCase()] = true; });

    var wrap = $('reveal-players');
    clear(wrap);
    res.players.forEach(function (pr) {
      var list = el('ul', { class: 'entries' });
      var mine = pr.playerId === state.me.id;
      if (!pr.entries.length) list.appendChild(el('li', { class: 'empty', text: mine ? 'No answers' : 'No points this round' }));
      pr.entries.forEach(function (e) { list.appendChild(entryRow(e, blocked, mine)); });
      wrap.appendChild(el('article', { class: 'player-card' }, [
        el('header', {}, [el('span', { class: 'name', text: name(pr.playerId) }), el('span', { class: 'pts', text: '+' + pr.total })]),
        list
      ]));
    });

    renderChallenges();

    var common = $('common-answer');
    clear(common);
    if (res.common) {
      common.appendChild(el('li', {}, [res.common.name, tierBadge(res.common.tier)]));
    }
    $('answer-count').textContent = 'The group found ' + res.found + ' of ' + res.answerCount + ' accepted answers' +
      (res.complete ? '' : ' (this list may not be complete — challenge anything you think is missing)') +
      '. Source: ' + res.source;

    var ol = $('standings');
    clear(ol);
    state.standings.forEach(function (row) {
      ol.appendChild(el('li', {}, [
        el('span', { class: 'rank', text: row.rank }),
        el('span', { class: 'who', text: name(row.playerId) }),
        el('span', { class: 'gain', text: '+' + (row.gain || 0) }),
        el('span', { class: 'total', text: row.total })
      ]));
    });
    $('next-round').textContent = r.idx + 1 < state.room.totalRounds ? 'Next round' : 'See final results';
    if (fresh) {
      $('reveal-error').textContent = '';
      if ($('challenge-dialog').open) $('challenge-dialog').close();
      show('screen-reveal');
    }
  }

  function entryRow(e, blocked, mine) {
    var label = el('span', { class: 'label' });
    if (e.status === 'valid') {
      label.appendChild(document.createTextNode(e.name));
      var notes = [];
      if (e.text && e.text.toLowerCase() !== e.name.toLowerCase()) notes.push((e.typo ? 'read from “' : 'typed “') + e.text + '”');
      if (e.sharedBy > 1) notes.push('split ' + e.sharedBy + ' ways');
      if (e.custom) notes.push('added by your group');
      if (notes.length) label.appendChild(el('span', { class: 'note', text: notes.join(' · ') }));
      return el('li', { class: 'ok' }, [label, tierBadge(e.tier), el('span', { class: 'points', text: '+' + e.points })]);
    }
    label.appendChild(document.createTextNode(e.text));
    if (e.status === 'repeat') {
      label.appendChild(el('span', { class: 'note', text: 'same as ' + e.name + ' — counted once' }));
      return el('li', { class: 'repeat' }, [label]);
    }
    var why = e.status === 'ambiguous' ? 'too close to call: ' + (e.candidates || []).join(' or ') : 'not on the list';
    label.appendChild(el('span', { class: 'note', text: why }));
    if (!mine) { // only reaches other players when its owner has challenged it
      label.lastChild.textContent = why + ' — put to a vote';
      return el('li', { class: 'bad' }, [label]);
    }
    var taken = blocked[e.text.toLowerCase()];
    return el('li', { class: 'bad' }, [
      label,
      el('button', { type: 'button', class: 'btn ghost challenge', text: taken ? 'Voting' : 'Challenge', disabled: !!taken,
        onclick: function () { openChallenge(e); } })
    ]);
  }

  function renderChallenges() {
    var list = state.round.challenges || [];
    $('challenges-card').hidden = !list.length;
    var ul = $('challenge-list');
    clear(ul);
    list.forEach(function (c) {
      var proposal = c.answerName ? 'as another name for ' + c.answerName : 'as a new answer (' + tierInfo(c.newTier).label + ' ' + tierInfo(c.newTier).points + ')';
      var right = [];
      if (c.status === 'open') {
        right.push(el('span', { class: 'tally', text: c.yes + ' yes · ' + c.no + ' no' }));
        right.push(el('button', { type: 'button', class: 'btn small ' + (c.myVote === true ? 'primary' : 'ghost'), 'aria-pressed': String(c.myVote === true), text: 'Yes',
          onclick: function () { act(S.vote(c.id, true), 'reveal-error'); } }));
        right.push(el('button', { type: 'button', class: 'btn small ghost', 'aria-pressed': String(c.myVote === false), text: 'No',
          onclick: function () { act(S.vote(c.id, false), 'reveal-error'); } }));
      } else {
        right.push(el('span', { class: 'result ' + c.status, text: { accepted: 'Counted ✓', rejected: 'Not counted', closed: 'Closed' }[c.status] }));
      }
      ul.appendChild(el('li', {}, [
        el('span', { class: 'what' }, [el('b', { text: '“' + c.text + '”' }), ' ' + proposal,
          el('br'), el('span', { class: 'muted small-text', text: 'proposed by ' + name(c.proposerId) })]),
        el('span', { class: 'vote' }, right)
      ]));
    });
  }

  // ---------- challenge dialog ----------
  function openChallenge(entry) {
    var res = state.round.results;
    challengeCtx = { text: entry.text, tier: 3 };
    $('challenge-text').textContent = '“' + entry.text + '”';
    $('challenge-prompt').textContent = state.round.text;
    $('challenge-error').textContent = '';
    var select = $('challenge-alias');
    clear(select);
    res.answers.forEach(function (n) { select.appendChild(el('option', { value: n, text: n })); });
    if (entry.status === 'ambiguous' && entry.candidates && entry.candidates.length) {
      select.value = entry.candidates[0];
      $('challenge-kind-alias').checked = true;
    } else {
      $('challenge-kind-new').checked = true;
    }
    renderTierPick();
    $('challenge-dialog').showModal();
  }

  function renderTierPick() {
    var box = $('challenge-tiers');
    clear(box);
    state.tiers.forEach(function (t) {
      box.appendChild(el('button', {
        type: 'button', role: 'radio', class: 'tier t' + t.tier, 'aria-checked': String(challengeCtx.tier === t.tier),
        text: t.label + ' ' + t.points,
        onclick: function () { challengeCtx.tier = t.tier; $('challenge-kind-new').checked = true; renderTierPick(); }
      }));
    });
    box.classList.toggle('disabled', $('challenge-kind-alias').checked);
  }

  function submitChallenge(ev) {
    ev.preventDefault();
    var asAlias = $('challenge-kind-alias').checked;
    $('challenge-accept').disabled = true;
    S.acceptChallenge(challengeCtx.text, asAlias ? $('challenge-alias').value : null, challengeCtx.tier).then(function (s) {
      $('challenge-dialog').close();
      apply(s);
    }, function (e) {
      $('challenge-error').textContent = errText(e);
      if (e.code === 'challenges_closed') refresh();
    }).then(function () { $('challenge-accept').disabled = false; });
  }

  // ---------- flagging a question ----------
  var flagKey = null;
  function openFlag() {
    if (!state || !state.round) return;
    flagKey = { gameNo: state.room.gameNo, idx: state.round.idx };
    $('flag-prompt').textContent = state.round.text;
    $('flag-error').textContent = '';
    $('flag-typed').value = '';
    $('flag-note').value = '';
    all('input[name="flag-reason"]').forEach(function (r) { r.checked = false; });
    // suggestions: only this player's own answers
    var own = [];
    if (state.round.results) {
      var me = state.round.results.players.filter(function (p) { return p.playerId === state.me.id; })[0];
      if (me) me.entries.forEach(function (e) { if (e.text) own.push(e.text); });
    } else if (turn && turn.key === shownKey) {
      own = turn.typed.slice();
      turn.mine.forEach(function (a) { if (own.indexOf(a.name) === -1) own.push(a.name); });
    }
    var dl = $('flag-typed-list');
    clear(dl);
    own.forEach(function (t) { dl.appendChild(el('option', { value: t })); });
    flagReasonChanged();
    $('flag-dialog').showModal();
  }
  function flagReason() {
    var r = all('input[name="flag-reason"]').filter(function (x) { return x.checked; })[0];
    return r ? r.value : '';
  }
  function flagReasonChanged() {
    var r = flagReason();
    $('flag-typed-field').hidden = r !== 'wrong_accepted' && r !== 'missing';
    $('flag-typed-label').textContent = r === 'missing' ? 'Which answer should count? (optional)' : 'Which answer was wrongly accepted? (optional)';
    $('flag-note-label').textContent = r === 'other' ? 'What\u2019s wrong?' : 'Note (optional)';
  }
  function submitFlag(ev) {
    ev.preventDefault();
    var reason = flagReason();
    if (!reason) { $('flag-error').textContent = 'Pick a reason.'; return; }
    $('flag-send').disabled = true;
    var typed = $('flag-typed-field').hidden ? '' : $('flag-typed').value;
    S.flag(flagKey, reason, typed, $('flag-note').value).then(function () {
      $('flag-dialog').close();
      all('.flag-question').forEach(function (b) {
        b.textContent = '\u2713 Flagged \u2014 thanks';
        setTimeout(function () { b.textContent = '\u2691 Flag this question'; }, 4000);
      });
    }, function (e) {
      $('flag-error').textContent = errText(e);
    }).then(function () { $('flag-send').disabled = false; });
  }

  // ---------- final ----------
  function renderFinal() {
    var ol = $('final-board');
    clear(ol);
    state.standings.forEach(function (row) {
      ol.appendChild(el('li', { class: row.rank === 1 ? 'first' : '' }, [
        el('span', { class: 'rank', text: row.rank }),
        el('span', { class: 'who', text: name(row.playerId) }),
        el('span', { class: 'total', text: row.total })
      ]));
    });
    var f = state.final || { bestFinds: [], rounds: [] };
    var ul = $('best-finds');
    clear(ul);
    if (!f.bestFinds.length) ul.appendChild(el('li', { class: 'muted', text: 'No valid answers this game.' }));
    f.bestFinds.forEach(function (x) {
      ul.appendChild(el('li', {}, [tierBadge(x.tier), el('b', { text: x.name }),
        el('span', { class: 'muted', text: '— ' + name(x.playerId) + ', +' + x.points + ' · ' + x.prompt })]));
    });
    var table = $('round-table');
    clear(table);
    var head = el('tr', {}, [el('th', { text: 'Player' })]);
    f.rounds.forEach(function (r) { head.appendChild(el('th', { title: r.text, text: 'R' + (r.idx + 1) })); });
    head.appendChild(el('th', { text: 'Total' }));
    table.appendChild(el('thead', {}, [head]));
    var body = el('tbody');
    state.standings.forEach(function (row) {
      var tr = el('tr', {}, [el('td', { text: name(row.playerId) })]);
      f.rounds.forEach(function (r) { tr.appendChild(el('td', { text: r.totals[row.playerId] || 0 })); });
      tr.appendChild(el('td', { text: row.total }));
      body.appendChild(tr);
    });
    table.appendChild(body);
    var cats = el('tr', {}, [el('td', { class: 'muted', text: 'Category' })]);
    f.rounds.forEach(function (r) { cats.appendChild(el('td', { class: 'muted', text: r.category })); });
    cats.appendChild(el('td'));
    table.appendChild(el('tfoot', {}, [cats]));
    show('screen-final');
  }

  // ---------- saved answers ----------
  function openSaved() {
    $('saved-error').textContent = '';
    var ul = $('saved-list');
    clear(ul);
    ul.appendChild(el('li', { class: 'muted', text: 'Loading…' }));
    if (!$('saved-dialog').open) $('saved-dialog').showModal();
    S.saved().then(renderSaved, function (e) { clear(ul); $('saved-error').textContent = errText(e); });
  }
  function renderSaved(reply) {
    if (reply.tiers) savedTiers = reply.tiers;
    var list = reply.saved;
    var ul = $('saved-list');
    clear(ul);
    if (!list.length) ul.appendChild(el('li', { class: 'muted', text: 'None yet. Challenge a rejected answer at the end of a round to add one.' }));
    list.forEach(function (acc) {
      ul.appendChild(el('li', {}, [
        el('span', { class: 'what' }, [
          el('b', { text: acc.text }),
          el('span', { class: 'muted', text: acc.answerName ? ' = ' + acc.answerName : ' (new answer)' }),
          el('br'),
          el('span', { class: 'muted small-text', text: acc.promptText })
        ]),
        acc.answerName ? null : el('span', { class: 'tier t' + acc.newTier, text: (savedTiers.filter(function (t) { return t.tier === acc.newTier; })[0] || { label: '' }).label }),
        el('button', { type: 'button', class: 'btn ghost small', text: 'Remove', onclick: function () {
          S.removeSaved(acc.id).then(renderSaved, function (e) { $('saved-error').textContent = errText(e); });
        } })
      ]));
    });
  }

  // ---------- wiring ----------
  function wire() {
    $('gate-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var pw = $('gate-password').value;
      if (!pw) return;
      $('gate-go').disabled = true;
      $('gate-error').textContent = '';
      S.unlock(pw).then(function () { $('gate-password').value = ''; afterGate(); }, function (e) {
        $('gate-error').textContent = errText(e);
        $('gate-password').select();
      }).then(function () { $('gate-go').disabled = false; });
    });

    $('create-room').addEventListener('click', function () {
      var n = homeName(); if (!n) return;
      $('create-room').disabled = true;
      act(S.create(n), 'home-error').then(function () { $('create-room').disabled = false; });
    });
    $('join-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var n = homeName(); if (!n) return;
      var code = $('join-code').value.toUpperCase().replace(/[^A-Z]/g, '');
      if (code.length !== 4) { $('home-error').textContent = 'Room codes have 4 letters.'; $('join-code').focus(); return; }
      act(S.join(code, n), 'home-error');
    });
    $('join-code').addEventListener('input', function () {
      var v = this.value.toUpperCase().replace(/[^A-Z]/g, '');
      if (v !== this.value) this.value = v;
    });

    $('setting-rounds').addEventListener('input', function () { if (state && state.me.isHost) editSettings(readSettings()); });
    $('setting-seconds').addEventListener('input', function () { if (state && state.me.isHost) editSettings(readSettings()); });
    $('cats-all').addEventListener('click', function () {
      $('cats-error').textContent = '';
      var st = readSettings();
      st.categories = state.categories.map(function (c) { return c.name; });
      editSettings(st);
    });
    $('reset-settings').addEventListener('click', function () {
      $('cats-error').textContent = '';
      var lim = state.limits;
      var cats = state.categories.map(function (c) { return c.name; });
      editSettings({ categories: cats, rounds: Math.min(lim.rounds.standard, maxRoundsFor(cats)), seconds: lim.seconds.standard });
    });
    $('start-game').addEventListener('click', function () {
      $('start-game').disabled = true;
      clearTimeout(settingsEdit.timer);
      var send = Date.now() - settingsEdit.at < 1500 ? S.setSettings(readSettings()) : Promise.resolve();
      act(send.then(function () { return S.begin(); }), 'lobby-error').then(function () { $('start-game').disabled = false; });
    });
    $('copy-link').addEventListener('click', function () {
      var link = location.origin + location.pathname + '?room=' + state.room.code;
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () {
        $('copy-done').hidden = false; setTimeout(function () { $('copy-done').hidden = true; }, 1500);
      }, function () { window.prompt('Copy this link:', link); });
    });

    $('answer-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var input = $('answer-input');
      if (input.disabled) return;
      sendAnswer(input.value);
      input.value = '';
      input.focus();
    });
    $('done-early').addEventListener('click', function () {
      var input = $('answer-input');
      var last = sendAnswer(input.value); // a half-typed answer goes in before "done"
      input.value = '';
      input.disabled = true;
      turn.over = true;
      renderTurn(false);
      last.then(function () { return act(S.done()); });
      askForResults();
    });

    $('next-round').addEventListener('click', function () {
      $('next-round').disabled = true;
      act(S.next(), 'reveal-error').then(function () { $('next-round').disabled = false; });
    });
    $('play-again').addEventListener('click', function () { act(S.begin(), 'final-error'); });
    $('change-settings').addEventListener('click', function () { act(S.toLobby(), 'final-error'); });
    all('.end-game').forEach(function (b) {
      b.addEventListener('click', function () {
        if (!window.confirm('End this game for everyone? Scores so far are dropped and everyone goes back to the room\u2019s lobby.')) return;
        all('.end-game').forEach(function (x) { x.disabled = true; });
        var where = shownKey && shownKey.indexOf('reveal:') === 0 ? 'reveal-error' : 'answer-feedback';
        act(S.endGame(), where).then(function () { all('.end-game').forEach(function (x) { x.disabled = false; }); });
      });
    });
    all('.leave-room').forEach(function (b) {
      b.addEventListener('click', function () {
        if (!window.confirm('Leave room ' + state.room.code + '?')) return;
        S.leave().catch(function () {}).then(function () { state = null; goHome(); });
      });
    });

    $('challenge-form').addEventListener('submit', submitChallenge);
    all('.flag-question').forEach(function (b) { b.addEventListener('click', openFlag); });
    all('input[name="flag-reason"]').forEach(function (r) { r.addEventListener('change', flagReasonChanged); });
    $('flag-form').addEventListener('submit', submitFlag);
    $('flag-cancel').addEventListener('click', function () { $('flag-dialog').close(); });
    $('challenge-cancel').addEventListener('click', function () { $('challenge-dialog').close(); });
    $('challenge-kind-alias').addEventListener('change', renderTierPick);
    $('challenge-kind-new').addEventListener('change', renderTierPick);
    $('challenge-alias').addEventListener('change', function () { $('challenge-kind-alias').checked = true; renderTierPick(); });
    all('.open-saved').forEach(function (b) { b.addEventListener('click', openSaved); });
    $('saved-close').addEventListener('click', function () { $('saved-dialog').close(); });

    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refresh(); });
    window.addEventListener('online', function () { refresh(); });
  }

  // ---------- sound ----------
  var Sound = window.LongTail.Sound;
  function wireSound() {
    Sound.init();
    function show(p) {
      $('toggle-sfx').setAttribute('aria-pressed', String(p.sfx));
      $('toggle-sfx').title = 'Sound effects: ' + (p.sfx ? 'on' : 'off');
      $('toggle-music').setAttribute('aria-pressed', String(p.music));
      $('toggle-music').title = 'Music: ' + (p.music ? 'on' : 'off');
    }
    Sound.onChange(show);
    show(Sound.prefs());
    $('toggle-sfx').addEventListener('click', function () { Sound.set('sfx', !Sound.prefs().sfx); });
    $('toggle-music').addEventListener('click', function () { Sound.set('music', !Sound.prefs().music); });
  }

  async function init() {
    try {
      S = new LT.OnlineSession(window.LONGTAIL_ONLINE);
    } catch (e) {
      $('screen-loading').querySelector('p').textContent = errText(e);
      return;
    }
    // A room change with the same rev is only a live word count: show it without asking the server.
    S.onChange = function (row) {
      if (row && state && row.rev === state.room.rev && row.live_counts) showCounts(row.live_counts);
      else refresh();
    };
    S.onConnection = function (ok) { $('net-banner').hidden = ok; };
    wire();
    wireSound();
    startHeartbeat();
    try {
      var passed = await S.start();
      if (passed) afterGate(); else showGate();
    } catch (e) {
      $('screen-loading').querySelector('p').textContent = errText(e) + ' Reload to try again.';
    }
  }

  init();
})();
