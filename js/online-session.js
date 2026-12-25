/*
 * Long Tail online — OnlineSession: the browser side of the backend.
 *
 * It mirrors LocalSession (js/storage.js) where that fits, but every method is
 * async and the server owns the rules:
 *   LocalSession.prompt(round)          → state().round (text only; answers come after scoring)
 *   LocalSession.submit(round, id, [])  → submit(text), one answer at a time, checked on the server
 *   LocalSession.score(round)           → score(): asks the server to finish the round when time is up
 *   LocalSession.acceptChallenge(...)   → acceptChallenge(text, answerName, tier): proposes it; the room votes
 *   LocalSession.leaderboard()          → state().standings
 *
 * Uses supabase-js (js/vendor/supabase.js) for the anonymous sign-in and
 * Realtime, and plain fetch for the Edge Functions.
 */
(function (root) {
  'use strict';
  var ROOM_KEY = 'longtail.online.room';
  var NAME_KEY = 'longtail.online.name';

  function OnlineError(code, message, extra) {
    this.code = code; this.message = message; this.extra = extra || {};
  }
  OnlineError.prototype = Object.create(Error.prototype);

  function store(key, value) {
    try { if (value == null) root.localStorage.removeItem(key); else root.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }
  function load(key) { try { return root.localStorage.getItem(key); } catch (e) { return null; } }

  function OnlineSession(config) {
    if (!config || !config.supabaseUrl || !config.supabaseKey) throw new OnlineError('not_configured', 'This copy of the game has no server set up yet (js/online-config.js).');
    this.url = config.supabaseUrl.replace(/\/$/, '');
    this.key = config.supabaseKey;
    this.sb = root.supabase.createClient(this.url, this.key, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'longtail.online.auth' }
    });
    this.offset = 0;       // server clock minus this clock, in ms
    this.code = load(ROOM_KEY);
    this.channel = null;
    this.live = false;     // Realtime connected
    this.onChange = null;
    this.onConnection = null;
  }

  OnlineSession.prototype.savedName = function () { return load(NAME_KEY) || ''; };
  OnlineSession.prototype.now = function () { return Date.now() + this.offset; };

  /** Make sure there is a (anonymous) session. Returns whether it has passed the password. */
  OnlineSession.prototype.start = async function () {
    var got = await this.sb.auth.getSession();
    var session = got.data && got.data.session;
    if (!session) {
      var res = await this.sb.auth.signInAnonymously();
      if (res.error) throw new OnlineError('sign_in', 'Could not connect to the game server (' + res.error.message + ').');
      session = res.data.session;
    }
    return !!(session.user.app_metadata && session.user.app_metadata.long_tail_ok === true);
  };

  OnlineSession.prototype.token = async function () {
    var got = await this.sb.auth.getSession();
    if (!got.data.session) throw new OnlineError('not_signed_in', 'Your session has expired. Reload the page.');
    return got.data.session.access_token;
  };

  OnlineSession.prototype.call = async function (fn, body) {
    var sent = Date.now();
    var res;
    try {
      res = await fetch(this.url + '/functions/v1/' + fn, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: this.key, Authorization: 'Bearer ' + (await this.token()) },
        body: JSON.stringify(body || {})
      });
    } catch (e) {
      if (this.onConnection) this.onConnection(false);
      throw new OnlineError('offline', 'Can’t reach the game server. Check your connection.');
    }
    if (this.onConnection) this.onConnection(true);
    var data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok) {
      var err = (data && data.error) || { code: 'server_error', message: 'The server said ' + res.status + '.' };
      throw new OnlineError(err.code, err.message, err);
    }
    if (data && typeof data.serverNow === 'number') {
      var mid = (sent + Date.now()) / 2;
      var off = data.serverNow - mid;
      // smooth out network jitter, but jump if way off
      this.offset = Math.abs(off - this.offset) > 1000 ? off : this.offset * 0.7 + off * 0.3;
    }
    return data;
  };

  /** Check the shared password. On success the session is refreshed so the server and database see the pass. */
  OnlineSession.prototype.unlock = async function (password) {
    await this.call('gate', { password: password });
    var res = await this.sb.auth.refreshSession();
    if (res.error) throw new OnlineError('sign_in', 'Password accepted, but the session could not refresh. Reload the page.');
  };

  OnlineSession.prototype.game = function (action, params) {
    var body = Object.assign({ action: action, code: this.code }, params || {});
    return this.call('game', body);
  };

  OnlineSession.prototype.remember = function (state) {
    if (state && state.room) { this.code = state.room.code; store(ROOM_KEY, this.code); this.listen(state.room.id); }
    if (state && state.me) store(NAME_KEY, state.me.name);
    return state;
  };
  OnlineSession.prototype.forget = function () {
    this.code = null; store(ROOM_KEY, null);
    if (this.channel) { this.sb.removeChannel(this.channel); this.channel = null; this.roomId = null; }
  };

  OnlineSession.prototype.create = async function (name, settings) {
    return this.remember(await this.call('game', { action: 'create', name: name, settings: settings }));
  };
  OnlineSession.prototype.join = async function (code, name) {
    return this.remember(await this.call('game', { action: 'join', code: code, name: name }));
  };
  OnlineSession.prototype.state = async function () { return this.remember(await this.game('state')); };
  OnlineSession.prototype.setSettings = async function (settings) { return this.game('settings', { settings: settings }); };
  OnlineSession.prototype.begin = async function () { return this.game('start'); };
  OnlineSession.prototype.submit = async function (text) { return this.game('answer', { text: text }); };
  OnlineSession.prototype.done = async function () { return this.game('done'); };
  OnlineSession.prototype.score = async function () { return this.game('finish'); };
  OnlineSession.prototype.next = async function () { return this.game('next'); };
  OnlineSession.prototype.toLobby = async function () { return this.game('lobby'); };
  OnlineSession.prototype.endGame = async function () { return this.game('end'); };
  OnlineSession.prototype.flag = async function (round, reason, typed, note) {
    return this.game('flag', { gameNo: round.gameNo, roundIdx: round.idx, reason: reason, typed: typed, note: note });
  };
  OnlineSession.prototype.acceptChallenge = async function (text, answerName, tier) {
    return this.game('challenge', { text: text, answerName: answerName || null, tier: tier });
  };
  OnlineSession.prototype.vote = async function (challengeId, yes) { return this.game('vote', { challengeId: challengeId, yes: yes }); };
  OnlineSession.prototype.leave = async function () {
    try { await this.game('leave'); } finally { this.forget(); }
  };
  /** Saved challenge answers: { saved: [...], tiers: [...] } */
  OnlineSession.prototype.saved = function () { return this.call('game', { action: 'saved' }); };
  OnlineSession.prototype.removeSaved = function (id) { return this.call('game', { action: 'removeSaved', id: id }); };

  /** Hear about room changes through Realtime (the rooms row, protected by Row Level Security). */
  OnlineSession.prototype.listen = function (roomId) {
    var self = this;
    if (this.roomId === roomId && this.channel) return;
    if (this.channel) this.sb.removeChannel(this.channel);
    this.roomId = roomId;
    this.channel = this.sb.channel('room-' + roomId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms', filter: 'id=eq.' + roomId }, function (payload) {
        if (self.onChange) self.onChange(payload && payload.new);
      })
      .subscribe(function (status) {
        self.live = status === 'SUBSCRIBED';
        if (self.live && self.onChange) self.onChange();
      });
  };

  root.LongTail = root.LongTail || {};
  root.LongTail.OnlineSession = OnlineSession;
  root.LongTail.OnlineError = OnlineError;
})(window);
