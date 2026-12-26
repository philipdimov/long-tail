/*
 * Long Tail online — sound. Everything is synthesised with Web Audio; there are no audio files.
 *
 *   effects  short, quiet cues: correct answer (brighter for rarer tiers), wrong, repeat,
 *            round start, the last five seconds, time up, final results
 *   music    optional, off by default: chilled instrumental tech house at 122 BPM
 *            (soft four-on-the-floor kick, offbeat hats, light claps, rolling bass,
 *            filtered chord stabs). A composer arranges it in 8-bar phrases that change
 *            section, chords, bass line and stab rhythm, with slow filter drift, so it
 *            doesn't sound like a short loop. It ducks under the effects.
 *
 * Nothing plays until the player taps or types (browsers require that, phones especially).
 * The two on/off choices are remembered on the device.
 *
 * The composer is plain logic with no audio, so the tests can run it in Node.
 */
(function (root) {
  'use strict';

  var BPM = 122;
  var STEP = 60 / BPM / 4;            // one sixteenth note, in seconds
  var STEPS = 16;                     // per bar
  var PHRASE = 8;                     // bars per phrase

  // ---------- the composer (no audio) ----------

  function seeded(seed) {             // mulberry32
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Chords in A minor. bass: MIDI root for the bass line (A1–G2); notes: stab voicing around middle C.
  var CHORDS = {
    Am9: { bass: 33, notes: [57, 60, 64, 67, 71] },
    Fmaj7: { bass: 41, notes: [57, 60, 64, 65] },
    Dm9: { bass: 38, notes: [57, 60, 62, 65, 64] },
    Em7: { bass: 40, notes: [55, 59, 62, 64] },
    Cmaj7: { bass: 36, notes: [55, 59, 60, 64] },
    G6: { bass: 43, notes: [55, 59, 62, 64] },
    Bbmaj7: { bass: 34, notes: [57, 58, 62, 65] }
  };
  // Four chords per phrase, two bars each.
  var PROGRESSIONS = [
    ['Am9', 'Fmaj7', 'Dm9', 'Em7'],
    ['Am9', 'Dm9', 'G6', 'Cmaj7'],
    ['Dm9', 'Em7', 'Fmaj7', 'Em7'],
    ['Fmaj7', 'Em7', 'Am9', 'Am9'],
    ['Am9', 'Am9', 'Bbmaj7', 'Am9'],
    ['Cmaj7', 'G6', 'Dm9', 'Am9']
  ];
  // Rolling bass lines: per sixteenth, null or [semitones above the root, velocity]. They keep off the kick.
  var R = [0, 1], r = [0, 0.7], O = [12, 0.8], F = [7, 0.75], m = [10, 0.7], _ = null;
  var BASS = [
    [_, R, r, _, _, R, r, _, _, R, r, _, _, R, O, _],
    [_, R, _, r, _, R, _, O, _, R, _, r, _, F, _, R],
    [_, _, R, r, _, _, R, r, _, _, R, O, _, _, R, r],
    [_, R, r, R, _, R, r, O, _, R, r, R, _, m, F, r],
    [_, _, R, _, _, _, R, _, _, _, R, _, _, _, R, _]   // sparse: offbeat eighths
  ];
  // Chord stab rhythms: which sixteenths get a stab in a bar.
  var STABS = [[3, 10], [2, 7], [6, 14], [3, 6, 11], [3, 11, 14], [7]];

  // Sections: which parts play, and how open the stab filter is (0–1).
  var SECTIONS = {
    intro: { kick: 1, hats: 0.6, ghosts: 0, claps: 0, bass: 0, stabs: 0.0, open: 0.15 },
    groove: { kick: 1, hats: 1, ghosts: 0.5, claps: 1, bass: 1, stabs: 0, open: 0.3 },
    stabs: { kick: 1, hats: 1, ghosts: 0.7, claps: 1, bass: 1, stabs: 1, open: 0.45 },
    deep: { kick: 1, hats: 0.8, ghosts: 0.3, claps: 0.6, bass: 1, stabs: 0.7, open: 0.25 },
    lift: { kick: 1, hats: 1, ghosts: 1, claps: 1, bass: 1, stabs: 1, open: 0.7 },
    breakdown: { kick: 0, hats: 0.5, ghosts: 0, claps: 0, bass: 0.4, stabs: 1, open: 0.2 }
  };
  // What may follow each section (weights). The start is always intro → groove → stabs.
  var NEXT = {
    stabs: { deep: 2, lift: 3, breakdown: 1, groove: 1 },
    deep: { stabs: 3, lift: 1, groove: 1 },
    lift: { breakdown: 3, deep: 2, stabs: 1 },
    breakdown: { lift: 3, stabs: 1 },
    groove: { stabs: 3, deep: 1 },
    intro: { groove: 1 }
  };

  function pickWeighted(weights, rng) {
    var keys = Object.keys(weights), total = 0;
    keys.forEach(function (k) { total += weights[k]; });
    var x = rng() * total;
    for (var i = 0; i < keys.length; i++) { x -= weights[keys[i]]; if (x < 0) return keys[i]; }
    return keys[keys.length - 1];
  }
  function pickOther(n, current, rng) {
    if (n < 2) return 0;
    var k = Math.floor(rng() * (n - 1));
    return k >= current ? k + 1 : k;
  }

  /**
   * createComposer(seed) → { phrase(p), bar(n) }.
   * bar(n) returns { section, chord, events } where events are
   *   { step, type: 'kick'|'hat'|'clap'|'bass'|'stab', vel, ... } for that bar.
   */
  function createComposer(seed) {
    var rng = seeded(seed == null ? 1 : seed);
    var phrases = [];

    function makePhrase(p) {
      var prev = phrases[p - 1];
      var section = p === 0 ? 'intro' : p === 1 ? 'groove' : p === 2 ? 'stabs' : pickWeighted(NEXT[prev.section], rng);
      if (prev && prev.section === 'breakdown' && section === 'breakdown') section = 'lift';
      // chords change every two phrases (or after a breakdown); bass and stab rhythms change more often
      var prog = !prev ? 0 : (p % 2 === 0 || prev.section === 'breakdown') ? pickOther(PROGRESSIONS.length, prev.prog, rng) : prev.prog;
      var bass = !prev ? 4 : section === 'breakdown' ? 4 : (rng() < 0.6 ? pickOther(BASS.length - 1, Math.min(prev.bass, BASS.length - 2), rng) : Math.min(prev.bass, BASS.length - 2));
      var stab = !prev ? 0 : rng() < 0.65 ? pickOther(STABS.length, prev.stab, rng) : prev.stab;
      return { section: section, prog: prog, bass: bass, stab: stab, fill: rng() < 0.5, swing: rng() < 0.3 };
    }

    function phrase(p) {
      while (phrases.length <= p) phrases.push(makePhrase(phrases.length));
      return phrases[p];
    }

    function bar(n) {
      var p = phrase(Math.floor(n / PHRASE));
      var inPhrase = n % PHRASE;
      var S = SECTIONS[p.section];
      var chordName = PROGRESSIONS[p.prog][Math.floor(inPhrase / 2)];
      var chord = CHORDS[chordName];
      var last = inPhrase === PHRASE - 1;
      // slow filter drift over ~48 bars, plus a rise through a breakdown
      var drift = 0.5 + 0.5 * Math.sin(n / 48 * Math.PI * 2);
      var open = Math.min(1, S.open + 0.25 * drift + (p.section === 'breakdown' ? inPhrase / PHRASE * 0.45 : 0));
      var b = seeded((seed || 1) * 7919 + n * 104729);   // per-bar detail, the same every time bar n is asked for
      var ev = [];

      for (var s = 0; s < STEPS; s++) {
        var onBeat = s % 4 === 0;
        // kick: soft four on the floor; the last beat of a phrase sometimes drops out (fill)
        if (S.kick && onBeat && !(last && p.fill && s === 12)) ev.push({ step: s, type: 'kick', vel: s === 0 ? 0.95 : 0.85 });
        // hats: open on the offbeat eighth, ghost sixteenths in fuller sections
        if (S.hats && s % 4 === 2) ev.push({ step: s, type: 'hat', open: true, vel: S.hats * (0.75 + 0.2 * b()) });
        else if (S.ghosts && s % 2 === 1 && b() < S.ghosts) ev.push({ step: s, type: 'hat', open: false, vel: 0.25 + 0.25 * b() });
        // claps on 2 and 4, a ghost before the next phrase
        if (S.claps && (s === 4 || s === 12)) ev.push({ step: s, type: 'clap', vel: S.claps * (0.8 + 0.15 * b()) });
        if (S.claps && last && p.fill && s === 15) ev.push({ step: s, type: 'clap', vel: 0.4 });
        // bass
        var cell = BASS[p.bass][s];
        if (cell && S.bass && b() < (S.bass >= 1 ? 1 : S.bass + 0.2)) {
          ev.push({ step: s, type: 'bass', midi: chord.bass + cell[0], vel: cell[1] * (0.9 + 0.1 * b()), len: 1 });
        }
      }
      // stabs: the phrase's rhythm, an occasional bar left out, voicing thinned at random
      if (S.stabs && b() < (S.stabs >= 1 ? 0.92 : S.stabs)) {
        STABS[p.stab].forEach(function (s) {
          var notes = chord.notes.filter(function (x, i) { return i < 3 || b() < 0.6; });
          ev.push({ step: s, type: 'stab', notes: notes, vel: 0.8 + 0.2 * b(), open: open, len: p.section === 'breakdown' ? 3 : 1 });
        });
      }
      ev.sort(function (x, y) { return x.step - y.step; });
      return { n: n, section: p.section, chord: chordName, prog: p.prog, bass: p.bass, stab: p.stab, open: open, swing: p.swing, events: ev };
    }

    return { phrase: phrase, bar: bar };
  }

  var api = { BPM: BPM, STEP: STEP, STEPS: STEPS, PHRASE: PHRASE, createComposer: createComposer, SECTIONS: SECTIONS, PROGRESSIONS: PROGRESSIONS, CHORDS: CHORDS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (!root || !root.document) return;   // Node: the composer only

  // ---------- the synthesiser ----------

  var mtof = function (m) { return 440 * Math.pow(2, (m - 69) / 12); };
  var LEVEL = { music: 0.15, sfx: 0.5 };   // quiet overall; the compressor only catches peaks

  /** Build the audio graph on a context (live or offline). */
  function createSynth(ctx) {
    var out = ctx.createDynamicsCompressor();
    out.threshold.value = -16; out.knee.value = 12; out.ratio.value = 4; out.attack.value = 0.004; out.release.value = 0.2;
    out.connect(ctx.destination);

    var sfx = ctx.createGain(); sfx.gain.value = LEVEL.sfx; sfx.connect(out);
    var musicVol = ctx.createGain(); musicVol.gain.value = 0; musicVol.connect(out);
    var duck = ctx.createGain(); duck.gain.value = 1; duck.connect(musicVol);
    var music = ctx.createGain(); music.gain.value = 1; music.connect(duck);

    // a dotted-eighth echo for the stabs
    var send = ctx.createGain(); send.gain.value = 0.22;
    var delay = ctx.createDelay(1); delay.delayTime.value = STEP * 3;
    var fb = ctx.createGain(); fb.gain.value = 0.32;
    var damp = ctx.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 2200;
    send.connect(delay); delay.connect(damp); damp.connect(fb); fb.connect(delay); damp.connect(music);

    var noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1), ctx.sampleRate);
    var data = noise.getChannelData(0);
    var ns = seeded(99);
    for (var i = 0; i < data.length; i++) data[i] = ns() * 2 - 1;

    function env(g, t, peak, attack, decay) {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    }
    function noiseSrc(t, dur) {
      var s = ctx.createBufferSource(); s.buffer = noise;
      s.start(t, ns() * 0.5); s.stop(t + dur + 0.05);
      return s;
    }
    function osc(type, freq, t, dur) {
      var o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
      o.start(t); o.stop(t + dur + 0.05);
      return o;
    }

    // --- music voices ---
    var voice = {
      kick: function (t, e) {
        var o = osc('sine', 130, t, 0.45);
        o.frequency.exponentialRampToValueAtTime(47, t + 0.09);
        var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700;
        var g = ctx.createGain(); env(g, t, 0.75 * e.vel, 0.003, 0.38);
        o.connect(lp); lp.connect(g); g.connect(music);
      },
      hat: function (t, e, open) {
        var s = noiseSrc(t, 0.2);
        var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000 + 2000 * (open || 0.5);
        var g = ctx.createGain(); env(g, t, (e.open ? 0.11 : 0.05) * e.vel, 0.002, e.open ? 0.09 : 0.035);
        s.connect(hp); hp.connect(g); g.connect(music);
      },
      clap: function (t, e) {
        var s = noiseSrc(t, 0.3);
        var bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 1.1;
        var g = ctx.createGain();
        var v = 0.16 * e.vel;
        g.gain.setValueAtTime(0.0001, t);
        [0, 0.011, 0.022].forEach(function (d) {
          g.gain.exponentialRampToValueAtTime(v, t + d + 0.002);
          g.gain.exponentialRampToValueAtTime(v * 0.25, t + d + 0.009);
        });
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        s.connect(bp); bp.connect(g); g.connect(music);
      },
      bass: function (t, e) {
        var dur = STEP * e.len * 0.92;
        var f = mtof(e.midi);
        var o1 = osc('sawtooth', f, t, dur);
        var o2 = osc('sine', f, t, dur);
        var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 5;
        lp.frequency.setValueAtTime(260 + 520 * e.vel, t);
        lp.frequency.exponentialRampToValueAtTime(160, t + dur);
        var mix = ctx.createGain(); mix.gain.value = 0.5;
        var g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.34 * e.vel, t + 0.006);
        g.gain.setTargetAtTime(0.0001, t + dur * 0.6, dur * 0.25);
        o1.connect(lp); o2.connect(mix); mix.connect(lp); lp.connect(g); g.connect(music);
      },
      stab: function (t, e) {
        var dur = 0.16 + 0.12 * (e.len - 1);
        var cut = 450 + 3200 * e.open * e.open;
        var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
        lp.frequency.setValueAtTime(cut * 1.8, t);
        lp.frequency.exponentialRampToValueAtTime(cut, t + 0.12);
        var g = ctx.createGain(); env(g, t, 0.05 * e.vel, 0.004, dur + 0.12);
        e.notes.forEach(function (n) {
          [-7, 7].forEach(function (cents) {
            var o = osc('sawtooth', mtof(n), t, dur + 0.2);
            o.detune.value = cents;
            o.connect(lp);
          });
        });
        lp.connect(g); g.connect(music); g.connect(send);
      }
    };

    function playBar(barInfo, t0) {
      barInfo.events.forEach(function (e) {
        var t = t0 + e.step * STEP + (barInfo.swing && e.step % 2 === 1 ? STEP * 0.12 : 0);
        if (e.type === 'hat') voice.hat(t, e, barInfo.open); else voice[e.type](t, e);
      });
    }

    // --- effects ---
    function bell(t, midi, peak, bright, dur) {
      var f = mtof(midi);
      var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800 + 7000 * bright;
      var g = ctx.createGain(); env(g, t, peak, 0.004, dur);
      var o = osc(bright > 0.45 ? 'triangle' : 'sine', f, t, dur);
      o.connect(lp);
      if (bright > 0.7) { // a soft partial an octave up adds sparkle
        var o2 = osc('sine', f * 2, t, dur * 0.6);
        var g2 = ctx.createGain(); g2.gain.value = 0.35; o2.connect(g2); g2.connect(lp);
      }
      lp.connect(g); g.connect(sfx);
    }
    var CORRECT = { // tier → notes (A minor pentatonic, rising), spacing, brightness
      1: { notes: [76, 81], gap: 0.07, bright: 0.1, peak: 0.22 },
      2: { notes: [76, 81, 84], gap: 0.06, bright: 0.3, peak: 0.23 },
      3: { notes: [81, 84, 88], gap: 0.055, bright: 0.5, peak: 0.24 },
      4: { notes: [81, 84, 88, 93], gap: 0.05, bright: 0.75, peak: 0.25 },
      5: { notes: [84, 88, 91, 93, 96], gap: 0.045, bright: 1, peak: 0.26 }
    };
    var effects = {
      correct: function (t, tier) {
        var c = CORRECT[tier] || CORRECT[1];
        c.notes.forEach(function (n, i) { bell(t + i * c.gap, n, c.peak * (i === c.notes.length - 1 ? 1 : 0.8), c.bright, 0.35 + 0.1 * c.bright); });
        if (tier >= 5) { // a faint shimmer of high noise for the rarest finds
          var s = noiseSrc(t, 0.6);
          var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 9000;
          var g = ctx.createGain(); env(g, t + 0.05, 0.05, 0.08, 0.45);
          s.connect(hp); hp.connect(g); g.connect(sfx);
        }
      },
      wrong: function (t) {
        var o = osc('triangle', 300, t, 0.22);
        o.frequency.exponentialRampToValueAtTime(190, t + 0.18);
        var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
        var g = ctx.createGain(); env(g, t, 0.22, 0.005, 0.2);
        o.connect(lp); lp.connect(g); g.connect(sfx);
      },
      repeat: function (t) {
        [0, 0.09].forEach(function (d) {
          var o = osc('sine', 587, t + d, 0.08);
          var g = ctx.createGain(); env(g, t + d, 0.12, 0.003, 0.06);
          o.connect(g); g.connect(sfx);
        });
      },
      start: function (t) {
        var s = noiseSrc(t, 0.5);
        var bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
        bp.frequency.setValueAtTime(400, t); bp.frequency.exponentialRampToValueAtTime(4000, t + 0.35);
        var g = ctx.createGain(); env(g, t, 0.06, 0.25, 0.15);
        s.connect(bp); bp.connect(g); g.connect(sfx);
        [69, 72, 76, 83].forEach(function (n, i) { bell(t + 0.3 + i * 0.012, n, 0.11, 0.4, 0.5); });
      },
      tick: function (t, secs) {
        var f = [0, 1109, 1047, 988, 932, 880][secs] || 880;
        var o = osc('sine', f, t, 0.06);
        var g = ctx.createGain(); env(g, t, 0.1 + 0.025 * (5 - secs), 0.002, 0.05);
        o.connect(g); g.connect(sfx);
      },
      timeup: function (t) {
        [57, 64].forEach(function (n) { bell(t, n, 0.13, 0.1, 0.8); });
      },
      final: function (t) {
        [69, 73, 76, 81].forEach(function (n, i) { bell(t + i * 0.11, n, 0.18, 0.5, 0.5); });
        [69, 73, 76, 80, 83].forEach(function (n) { bell(t + 0.5, n, 0.08, 0.6, 1.4); });
        var s = noiseSrc(t + 0.45, 1.2);
        var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 8000;
        var g = ctx.createGain(); env(g, t + 0.45, 0.04, 0.1, 1);
        s.connect(hp); hp.connect(g); g.connect(sfx);
      }
    };
    var LENGTH = { correct: 0.6, wrong: 0.25, repeat: 0.2, start: 0.8, tick: 0.08, timeup: 0.8, final: 2 };

    /** Dip the music under an effect, then bring it back. */
    function duckFor(t, seconds) {
      duck.gain.cancelScheduledValues(t);
      duck.gain.setTargetAtTime(0.3, t, 0.015);
      duck.gain.setTargetAtTime(1, t + Math.max(0.12, seconds), 0.25);
    }

    return {
      ctx: ctx, music: music, musicVol: musicVol, duck: duck,
      playBar: playBar,
      effect: function (name, t, arg) {
        if (!effects[name]) return;
        effects[name](t, arg);
        duckFor(t, LENGTH[name] || 0.4);
      },
      musicLevel: function (on, t, fade) {
        musicVol.gain.cancelScheduledValues(t);
        musicVol.gain.setValueAtTime(musicVol.gain.value, t);
        musicVol.gain.linearRampToValueAtTime(on ? LEVEL.music : 0, t + fade);
      }
    };
  }

  /** Render n bars of music (and optional effects) offline; for tests. Resolves to the AudioBuffer. */
  function renderOffline(opts) {
    var bars = opts.bars || 8, sr = opts.sampleRate || 22050;
    var seconds = bars * STEPS * STEP + 1.5;
    var Offline = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    var ctx = new Offline(1, Math.ceil(seconds * sr), sr);
    var synth = createSynth(ctx);
    if (opts.music !== false) {
      synth.musicLevel(true, 0, 0.01);
      var comp = createComposer(opts.seed || 1);
      for (var n = 0; n < bars; n++) synth.playBar(comp.bar(n), n * STEPS * STEP);
    }
    (opts.effects || []).forEach(function (e) { synth.effect(e.name, e.t, e.arg); });
    return ctx.startRendering();
  }

  // ---------- the player in the page ----------

  var KEYS = { sfx: 'longtail.online.sfx', music: 'longtail.online.music' };
  function load(k, dflt) { try { var v = root.localStorage.getItem(k); return v == null ? dflt : v === 'on'; } catch (e) { return dflt; } }
  function save(k, on) { try { root.localStorage.setItem(k, on ? 'on' : 'off'); } catch (e) { /* private mode */ } }

  var prefs = { sfx: load(KEYS.sfx, true), music: load(KEYS.music, false) };
  var ctx = null, synth = null, unlocked = false;
  var seq = { timer: null, bar: 0, next: 0, comp: null };
  var listeners = [];
  var log = [];   // what played, for tests

  function AC() { return root.AudioContext || root.webkitAudioContext; }

  /** Create or wake the audio context. Only called from a tap or key press. */
  function unlock() {
    if (!AC()) return;
    if (!ctx) {
      ctx = new (AC())({ latencyHint: 'interactive' });
      synth = createSynth(ctx);
    }
    if (ctx.state !== 'running') {
      var p = ctx.resume();
      if (p && p.then) p.then(function () { afterUnlock(); }, function () {}); else afterUnlock();
    } else afterUnlock();
  }
  function afterUnlock() {
    if (!ctx || ctx.state !== 'running') return;
    if (!unlocked) {
      unlocked = true;
      // a silent blip: iOS needs something to play inside the first gesture
      var o = ctx.createOscillator(), g = ctx.createGain(); g.gain.value = 0;
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.01);
    }
    if (prefs.music && !seq.timer) startMusic();
  }

  function startMusic() {
    if (!ctx || ctx.state !== 'running' || seq.timer) return;
    seq.comp = createComposer((Date.now() % 100000) + 1);   // a different piece each time
    seq.bar = 0;
    seq.next = ctx.currentTime + 0.12;
    synth.musicLevel(true, ctx.currentTime, 2.5);           // fade in
    schedule();
    seq.timer = setInterval(schedule, 50);
  }
  function schedule() {
    if (!ctx) return;
    // keep about a bar and a half queued, so short timer hiccups don't stutter
    while (seq.next < ctx.currentTime + STEPS * STEP * 1.5) {
      synth.playBar(seq.comp.bar(seq.bar), seq.next);
      seq.bar++;
      seq.next += STEPS * STEP;
    }
  }
  function stopMusic() {
    if (!seq.timer) return;
    clearInterval(seq.timer); seq.timer = null;
    if (ctx) synth.musicLevel(false, ctx.currentTime, 0.6);   // the few notes already queued fade out with it
  }

  function play(name, arg) {
    log.push(name + (arg != null ? ':' + arg : ''));
    if (log.length > 200) log.shift();
    if (!prefs.sfx || !ctx || ctx.state !== 'running') return;
    synth.effect(name, ctx.currentTime + 0.01, arg);
  }

  function set(kind, on) {
    prefs[kind] = !!on;
    save(KEYS[kind], prefs[kind]);
    if (kind === 'music') { if (on) { unlock(); startMusic(); } else stopMusic(); }
    if (kind === 'sfx' && on) unlock();
    listeners.forEach(function (fn) { fn(prefs); });
  }

  function init() {
    // the first tap or key press anywhere wakes audio (and keeps waking it after a phone interruption)
    ['pointerdown', 'touchend', 'keydown', 'click'].forEach(function (ev) {
      root.document.addEventListener(ev, function () { if (prefs.sfx || prefs.music) unlock(); }, { capture: true, passive: true });
    });
    // save the battery: nothing runs while the page is hidden
    root.document.addEventListener('visibilitychange', function () {
      if (!ctx) return;
      if (root.document.visibilityState === 'hidden') { if (seq.timer) { clearInterval(seq.timer); seq.timer = 'paused'; } ctx.suspend(); }
      else ctx.resume().then(function () {
        if (seq.timer === 'paused') { seq.timer = null; seq.next = ctx.currentTime + 0.12; seq.timer = setInterval(schedule, 50); }
      }, function () {});
    });
  }

  root.LongTail = root.LongTail || {};
  root.LongTail.Sound = {
    init: init,
    play: play,
    set: set,
    prefs: function () { return { sfx: prefs.sfx, music: prefs.music }; },
    onChange: function (fn) { listeners.push(fn); },
    state: function () { return { context: ctx ? ctx.state : 'none', unlocked: unlocked, music: !!seq.timer, bar: seq.bar }; },
    log: log,
    renderOffline: renderOffline,
    createComposer: createComposer,
    BPM: BPM
  };
})(typeof window !== 'undefined' ? window : null);
