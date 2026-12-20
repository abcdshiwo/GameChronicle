/* ============================================================================
   GameChronicle · Pure Instrumental Synthesizer & Full-Song MIDI Engine
   - 5 Expressive Lead Instruments (Piano / Guitar / Violin / Music Box / Anime Synth)
   - 6 Multi-Instrument Backing Arrangement Styles (Pop / Rock / Electro / Piano Rock / Future / Ballad)
   - Pure-JS Standard MIDI File (SMF Format 0 & 1) Full-Song Parser
   - Chroma Key + Scale-Snapped YIN Melody Audio Transcriber (Instrumental)
   ============================================================================ */
(() => {
  const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const _safeFreq = (ac, f) => Math.max(20, Math.min(Number(f) || 440, ((ac && ac.sampleRate) || 48000) * 0.48));
  const _autoDisconnect = (src, ...nodes) => {
    if (!src) return;
    src.onended = () => {
      for (const n of nodes) {
        if (n && typeof n.disconnect === "function") {
          try { n.disconnect(); } catch { }
        }
      }
      try { src.disconnect(); } catch { }
    };
  };

  // 6 Multi-Instrument Backing Arrangement Presets (keys kept for saved-preference compatibility)
  const PRODUCERS = {
    mitchie_m: {
      name: "🎹 流行钢琴电音",
      short: "流行钢琴",
      backing: "pop", desc: "明亮饱满流行钢琴和弦 + 轻快跳跃鼓组与贝斯",
    },
    ryo: {
      name: "🎸 疾走摇滚乐队",
      short: "疾走摇滚",
      backing: "rock", desc: "高能量摇滚钢琴 + 爆发力强贝斯与摇滚鼓组",
    },
    deco27: {
      name: "⚡ 流行电音节拍",
      short: "流行电音",
      backing: "electro", desc: "爽脆电音和弦 + 4/4 电音贝斯与节拍鼓组",
    },
    wowaka: {
      name: "🔥 疾走钢琴摇滚",
      short: "钢琴摇滚",
      backing: "piano_rock", desc: "高速密集高音区钢琴切分 + 疾走双踩鼓组",
    },
    kz: {
      name: "💎 透明 Future-Pop",
      short: "Future-Pop",
      backing: "future", desc: "梦幻星光铺底和弦 + 通透电子琶音与清脆节奏",
    },
    "40mp": {
      name: "☁ 温暖治愈抒情",
      short: "温暖抒情",
      backing: "ballad", desc: "柔和电钢铺底 + 温暖木吉他分解与轻柔鼓点",
    },
  };

  function _routeWithPan(ac, node, dest, pan = 0) {
    if (ac && typeof ac.createStereoPanner === "function" && Math.abs(Number(pan) || 0) > 0.01) {
      const pn = ac.createStereoPanner();
      pn.pan.value = Math.max(-0.95, Math.min(0.95, Number(pan) || 0));
      node.connect(pn);
      pn.connect(dest);
      return pn;
    }
    node.connect(dest);
    return null;
  }

  /* =========================================================================
     1B. Expressive 8-Instrument Stereo & Velocity Synthesizer
         (Piano / Rhodes / Guitar / Violin / Musicbox / Harpsichord / Flute / Synth)
     ========================================================================= */
  function schedLeadInstrumentNote(ac, dest, at, midi, dur, instKind = "piano", vel = 0.85, pan = 0) {
    if (!ac || !dest || !midi || dur <= 0.02) return;
    at = Math.max(ac.currentTime, Number(at) || 0);
    const freq = _safeFreq(ac, midiToHz(midi));
    const kind = String(instKind || "piano").toLowerCase();
    const v = Math.max(0.18, Math.min(1.15, Number(vel) || 0.85));
    const brScale = 0.62 + 0.50 * v;

    if (kind === "violin") {
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "sawtooth"; o2.type = "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 1.0035), at);
      const lfo = ac.createOscillator(), lg = ac.createGain();
      lfo.frequency.setValueAtTime(5.4, at);
      lg.gain.setValueAtTime(0.0001, at);
      lg.gain.linearRampToValueAtTime(10, at + Math.min(0.18, dur * 0.5));
      lfo.connect(lg); lg.connect(o1.detune); lg.connect(o2.detune);
      const flt = ac.createBiquadFilter(); flt.type = "lowpass"; flt.frequency.setValueAtTime(2400 * brScale, at);
      const g = ac.createGain();
      const atk = Math.min(0.075, dur * 0.30);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.16 * v, at + atk);
      g.gain.setValueAtTime(0.135 * v, Math.max(at + atk + 0.01, at + dur * 0.8));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.08);
      o1.connect(flt); o2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, lfo, lg, flt, g, pn);
      o1.start(at); o2.start(at); lfo.start(at);
      o1.stop(at + dur + 0.1); o2.stop(at + dur + 0.1); lfo.stop(at + dur + 0.1);
    } else if (kind === "rhodes") {
      // Warm Fender Rhodes electric piano: velvet sine body + subtle metallic bell tine + soft tremolo
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "sine"; o2.type = "triangle";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 3.0), at);
      const g2 = ac.createGain();
      g2.gain.setValueAtTime(0.13 * v, at);
      g2.gain.exponentialRampToValueAtTime(0.0001, at + Math.min(0.14, dur * 0.6));
      const flt = ac.createBiquadFilter(); flt.type = "lowpass";
      flt.frequency.setValueAtTime(2400 * brScale, at);
      flt.frequency.exponentialRampToValueAtTime(750, at + Math.max(0.25, dur * 1.1));
      const g = ac.createGain();
      const ring = Math.max(0.35, dur * 1.45);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.24 * v, at + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, g2, flt, g, pn);
      o1.start(at); o2.start(at);
      o1.stop(at + ring + 0.04); o2.stop(at + ring + 0.04);
    } else if (kind === "harpsichord") {
      // Crisp baroque plucked harpsichord (octave-coupled sawtooth+triangle, bright rapid decay)
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "sawtooth"; o2.type = "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2.001), at);
      const g2 = ac.createGain(); g2.gain.value = 0.36;
      const flt = ac.createBiquadFilter(); flt.type = "bandpass"; flt.Q.value = 0.85;
      flt.frequency.setValueAtTime(Math.min(5400, freq * 4.5 * brScale), at);
      const g = ac.createGain();
      const ring = Math.max(0.24, Math.min(1.1, dur * 1.25));
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.18 * v, at + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, g2, flt, g, pn);
      o1.start(at); o2.start(at);
      o1.stop(at + ring + 0.03); o2.stop(at + ring + 0.03);
    } else if (kind === "flute") {
      // Gentle expressive woodwind flute / ocarina (warm fundamental + delayed vibrato)
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "sine"; o2.type = "triangle";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2), at);
      const g2 = ac.createGain(); g2.gain.value = 0.14;
      const lfo = ac.createOscillator(), lg = ac.createGain();
      lfo.frequency.setValueAtTime(4.8, at);
      lg.gain.setValueAtTime(0.0001, at);
      lg.gain.linearRampToValueAtTime(7.5, at + Math.min(0.22, dur * 0.55));
      lfo.connect(lg); lg.connect(o1.detune);
      const flt = ac.createBiquadFilter(); flt.type = "lowpass"; flt.frequency.setValueAtTime(3200 * brScale, at);
      const g = ac.createGain();
      const atk = Math.min(0.055, dur * 0.28);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.21 * v, at + atk);
      g.gain.setValueAtTime(0.18 * v, Math.max(at + atk + 0.01, at + dur * 0.78));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.07);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, g2, lfo, lg, flt, g, pn);
      o1.start(at); o2.start(at); lfo.start(at);
      o1.stop(at + dur + 0.09); o2.stop(at + dur + 0.09); lfo.stop(at + dur + 0.09);
    } else if (kind === "guitar") {
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "triangle"; o2.type = "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2), at);
      const g2 = ac.createGain(); g2.gain.value = 0.22;
      const flt = ac.createBiquadFilter(); flt.type = "lowpass";
      flt.frequency.setValueAtTime(4400 * brScale, at);
      flt.frequency.exponentialRampToValueAtTime(680, at + Math.max(0.18, dur * 1.1));
      const g = ac.createGain();
      const ring = Math.max(0.28, dur * 1.35);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.24 * v, at + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, g2, flt, g, pn);
      o1.start(at); o2.start(at);
      o1.stop(at + ring + 0.03); o2.stop(at + ring + 0.03);
    } else if (kind === "musicbox") {
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "sine"; o2.type = "sine";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2.998), at);
      const g1 = ac.createGain(), g2 = ac.createGain();
      const ring = Math.max(0.36, dur * 1.55);
      g1.gain.setValueAtTime(0.0001, at);
      g1.gain.linearRampToValueAtTime(0.20 * v, at + 0.004);
      g1.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      g2.gain.setValueAtTime(0.0001, at);
      g2.gain.linearRampToValueAtTime(0.07 * v, at + 0.003);
      g2.gain.exponentialRampToValueAtTime(0.0001, at + ring * 0.45);
      const sum = ac.createGain(); sum.gain.value = 1;
      o1.connect(g1); g1.connect(sum);
      o2.connect(g2); g2.connect(sum);
      const pn = _routeWithPan(ac, sum, dest, pan);
      _autoDisconnect(o1, o2, g1, g2, sum, pn);
      o1.start(at); o2.start(at);
      o1.stop(at + ring + 0.03); o2.stop(at + ring + 0.03);
    } else if (kind === "synth") {
      // Lush detuned anime supersaw lead
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      o1.type = "sawtooth"; o2.type = "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 1.0042), at);
      const flt = ac.createBiquadFilter(); flt.type = "lowpass";
      flt.frequency.setValueAtTime(3800 * brScale, at);
      flt.frequency.exponentialRampToValueAtTime(1150, at + Math.max(0.12, dur));
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.145 * v, at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.05);
      o1.connect(flt); o2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, flt, g, pn);
      o1.start(at); o2.start(at);
      o1.stop(at + dur + 0.07); o2.stop(at + dur + 0.07);
    } else {
      // Concert Grand Piano (rich layered fundamental + 2nd/3rd harmonics + velocity hammer brightness)
      const o1 = ac.createOscillator(), o2 = ac.createOscillator(), o3 = ac.createOscillator();
      o1.type = "triangle"; o2.type = "sine"; o3.type = "sine";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2), at);
      o3.frequency.setValueAtTime(_safeFreq(ac, freq * 3), at);
      const g2 = ac.createGain(); g2.gain.value = 0.30 * brScale;
      const g3 = ac.createGain(); g3.gain.value = 0.09 * brScale;
      const flt = ac.createBiquadFilter(); flt.type = "lowpass";
      flt.frequency.setValueAtTime(4200 * brScale, at);
      flt.frequency.exponentialRampToValueAtTime(880, at + Math.max(0.25, dur * 1.25));
      const g = ac.createGain();
      const ring = Math.max(0.32, dur * 1.42);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.23 * v, at + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); o3.connect(g3); g3.connect(flt);
      flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, pan);
      _autoDisconnect(o1, o2, o3, g2, g3, flt, g, pn);
      o1.start(at); o2.start(at); o3.start(at);
      o1.stop(at + ring + 0.04); o2.stop(at + ring + 0.04); o3.stop(at + ring + 0.04);
    }
  }

  /* =========================================================================
     2. P-Producer Multi-Instrument Re-Arrangement Backing Synthesizers
     ========================================================================= */
  function _schedPianoNote(ac, dest, at, midi, dur, gainPeak = 0.09, bright = 2600, pan = 0) {
    at = Math.max(ac.currentTime, Number(at) || 0);
    dur = Math.max(0.03, Number(dur) || 0.2);
    const osc = ac.createOscillator();
    const osc2 = ac.createOscillator();
    const flt = ac.createBiquadFilter();
    const g = ac.createGain();
    const f = _safeFreq(ac, midiToHz(midi));
    osc.type = "triangle";
    osc2.type = "sine";
    osc.frequency.setValueAtTime(f, at);
    osc2.frequency.setValueAtTime(_safeFreq(ac, f * 2), at);
    flt.type = "lowpass";
    flt.frequency.setValueAtTime(bright, at);
    flt.frequency.exponentialRampToValueAtTime(Math.max(480, bright * 0.32), at + dur);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gainPeak), at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    const g2 = ac.createGain(); g2.gain.value = 0.25;
    osc.connect(flt); osc2.connect(g2); g2.connect(flt);
    flt.connect(g);
    const pn = _routeWithPan(ac, g, dest, pan);
    _autoDisconnect(osc, osc2, g2, flt, g, pn);
    osc.start(at); osc2.start(at);
    osc.stop(at + dur + 0.03); osc2.stop(at + dur + 0.03);
  }

  function _schedPadChord(ac, dest, at, chord, dur, gainPeak = 0.055) {
    at = Math.max(ac.currentTime, Number(at) || 0);
    dur = Math.max(0.05, Number(dur) || 0.4);
    const notes = (chord || []).slice(0, 4);
    notes.forEach((m, idx) => {
      const o1 = ac.createOscillator();
      const o2 = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      const f = _safeFreq(ac, midiToHz(m));
      o1.type = "sawtooth"; o2.type = "sawtooth";
      o1.frequency.setValueAtTime(f * 0.996, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, f * 1.004), at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(1450, at);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, gainPeak), at + Math.min(0.22, dur * 0.32));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o1.connect(flt); o2.connect(flt); flt.connect(g);
      const pn = _routeWithPan(ac, g, dest, idx % 2 === 0 ? -0.42 : 0.42);
      _autoDisconnect(o1, o2, flt, g, pn);
      o1.start(at); o2.start(at);
      o1.stop(at + dur + 0.04); o2.stop(at + dur + 0.04);
    });
  }

  function _schedBass(ac, dest, at, midi, dur, punchy = true, gainPeak = 0.17) {
    at = Math.max(ac.currentTime, Number(at) || 0);
    dur = Math.max(0.03, Number(dur) || 0.2);
    const osc = ac.createOscillator();
    const flt = ac.createBiquadFilter();
    const g = ac.createGain();
    osc.type = punchy ? "sawtooth" : "triangle";
    osc.frequency.setValueAtTime(_safeFreq(ac, midiToHz(midi)), at);
    flt.type = "lowpass";
    flt.frequency.setValueAtTime(punchy ? 460 : 300, at);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gainPeak), at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(flt); flt.connect(g); g.connect(dest);
    _autoDisconnect(osc, flt, g);
    osc.start(at); osc.stop(at + dur + 0.03);
  }

  function _schedKick(ac, dest, at, gainPeak = 0.30) {
    at = Math.max(ac.currentTime, Number(at) || 0);
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(145, at);
    osc.frequency.exponentialRampToValueAtTime(42, at + 0.11);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gainPeak), at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
    osc.connect(g); g.connect(dest);
    _autoDisconnect(osc, g);
    osc.start(at); osc.stop(at + 0.17);
  }

  function _schedSnare(ac, dest, noiseBuf, at, gainPeak = 0.14) {
    if (!noiseBuf) return;
    at = Math.max(ac.currentTime, Number(at) || 0);
    const src = ac.createBufferSource();
    src.buffer = noiseBuf;
    const bp = ac.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(1850, at);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gainPeak), at + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.11);
    src.connect(bp); bp.connect(g); g.connect(dest);
    _autoDisconnect(src, bp, g);
    src.start(at); src.stop(at + 0.13);
  }

  function _schedHat(ac, dest, noiseBuf, at, open = false, gainPeak = 0.055) {
    if (!noiseBuf) return;
    at = Math.max(ac.currentTime, Number(at) || 0);
    const src = ac.createBufferSource();
    src.buffer = noiseBuf;
    const hp = ac.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(7200, at);
    const g = ac.createGain();
    const d = open ? 0.11 : 0.038;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gainPeak), at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + d);
    src.connect(hp); hp.connect(g); g.connect(dest);
    _autoDisconnect(src, hp, g);
    src.start(at); src.stop(at + d + 0.02);
  }

  function schedProducerBackingStep(ac, dest, noiseBuf, at, stepSec, inBar, chord, bassMidi, producerKey, opts = null) {
    if (!dest) return;
    const pp = PRODUCERS[producerKey] || PRODUCERS.mitchie_m;
    const bk = pp.backing || "pop";
    const ch = (chord && chord.length) ? chord : [60, 64, 67];
    const bs = bassMidi || (ch[0] - 12);
    const softVerse = Boolean(opts && opts.section === "verse");
    const isFill = Boolean(opts && opts.isFill);
    const vScale = softVerse ? 0.72 : 1.0;

    // Exciting end-of-section drum fill (bar 7 & bar 15 last 2 eighths)
    if (isFill && (inBar === 6 || inBar === 7)) {
      _schedSnare(ac, dest, noiseBuf, at, (inBar === 7 ? 0.16 : 0.12) * vScale);
      if (inBar === 7) _schedSnare(ac, dest, noiseBuf, at + stepSec * 0.5, 0.15 * vScale);
    }
    // Lush warm string pad swelling on Chorus bar downbeats!
    if (opts && opts.section === "chorus" && inBar === 0 && opts.padVol > 0) {
      _schedPadChord(ac, dest, at, ch.slice(0, 4), stepSec * 7.8, opts.padVol);
    }

    if (bk === "rock" || bk === "piano_rock") {
      // Driving piano chords (ryo / wowaka signature!)
      const pianoHit = softVerse
        ? (inBar === 0 || inBar === 4)
        : (bk === "piano_rock" ? (inBar % 2 === 0 || inBar === 3 || inBar === 7) : (inBar === 0 || inBar === 3 || inBar === 4 || inBar === 6));
      if (pianoHit) {
        const octUp = (bk === "piano_rock" && !softVerse) ? 12 : 0;
        for (const m of ch.slice(0, 3)) {
          _schedPianoNote(ac, dest, at, m + octUp, stepSec * (softVerse ? 2.4 : (bk === "piano_rock" ? 0.95 : 1.55)), 0.068 * vScale, softVerse ? 2400 : 3600);
        }
      }
      // Power-guitar sustain on bar beat 0 for ryo
      if (bk === "rock" && !softVerse && (inBar === 0 || inBar === 4)) {
        _schedPadChord(ac, dest, at, [bs + 12, bs + 19], stepSec * 3.5, 0.044);
      }
      if (!softVerse || inBar % 2 === 0) {
        _schedBass(ac, dest, at, inBar % 2 === 0 ? bs : bs + (inBar === 7 ? 7 : 0), stepSec * (softVerse ? 1.5 : 0.85), !softVerse, 0.15 * vScale);
      }
      if (softVerse) {
        if (inBar === 0 || inBar === 4) _schedKick(ac, dest, at, 0.22);
        if (!isFill && (inBar === 2 || inBar === 6)) _schedSnare(ac, dest, noiseBuf, at, 0.10);
        if (inBar % 2 === 0) _schedHat(ac, dest, noiseBuf, at, false, 0.036);
      } else {
        if (inBar === 0 || inBar === 3 || inBar === 4 || (bk === "piano_rock" && inBar === 6)) _schedKick(ac, dest, at, 0.30);
        if (!isFill && (inBar === 2 || inBar === 6)) _schedSnare(ac, dest, noiseBuf, at, 0.16);
        _schedHat(ac, dest, noiseBuf, at, inBar === 0, inBar % 2 === 0 ? 0.055 : 0.038);
      }
    } else if (bk === "electro" || bk === "future") {
      // 4-on-the-floor electro groove (DECO*27 / kz)
      if (bk === "future" && inBar === 0 && !(opts && opts.section === "chorus" && opts.padVol > 0)) {
        _schedPadChord(ac, dest, at, ch.slice(0, 4), stepSec * 7.6, 0.046 * vScale);
      }
      const arpNote = ch[inBar % ch.length] + (inBar >= 4 ? 12 : 0);
      if (!softVerse || inBar % 2 === 0 || inBar === 5) {
        _schedPianoNote(ac, dest, at, arpNote + (bk === "future" ? 12 : 0), stepSec * (softVerse ? 1.25 : 0.72), (bk === "future" ? 0.062 : 0.072) * vScale, softVerse ? 2800 : 4000);
      }
      if (bk === "electro" && !softVerse && (inBar === 0 || inBar === 3 || inBar === 6)) {
        for (const m of ch.slice(0, 3)) _schedPianoNote(ac, dest, at, m, stepSec * 0.7, 0.05, 3400);
      }
      if (!softVerse || inBar === 0 || inBar === 4) {
        _schedBass(ac, dest, at, inBar % 2 === 0 ? bs : bs + 12, stepSec * (softVerse ? 2.6 : 0.82), !softVerse, 0.15 * vScale);
      }
      if (softVerse ? (inBar === 0 || inBar === 4) : (inBar % 2 === 0)) _schedKick(ac, dest, at, 0.30 * vScale);
      if (!isFill && (inBar === 2 || inBar === 6)) _schedSnare(ac, dest, noiseBuf, at, 0.14 * vScale);
      if (!softVerse || inBar % 2 === 1) _schedHat(ac, dest, noiseBuf, at, !softVerse && inBar % 2 === 1, (inBar % 2 === 1 ? 0.058 : 0.030) * vScale);
    } else if (bk === "ballad") {
      // Warm Rhodes / Grand Piano + delicate arp (40mP / Shinkai)
      if (inBar === 0 || inBar === 4) {
        for (const m of ch.slice(0, 4)) _schedPianoNote(ac, dest, at, m, stepSec * 3.8, 0.056 * vScale, softVerse ? 1450 : 1850);
      }
      if (inBar % 2 === 0 || inBar === 3 || inBar === 5) {
        _schedPianoNote(ac, dest, at, ch[inBar % ch.length] + 12, stepSec * 1.5, 0.048 * vScale, 2200);
      }
      if (inBar === 0 || inBar === 4) _schedBass(ac, dest, at, bs, stepSec * 3.5, false, 0.145 * vScale);
      if (!softVerse && (inBar === 0 || inBar === 4)) _schedKick(ac, dest, at, 0.21);
      if (!softVerse && !isFill && (inBar === 2 || inBar === 6)) _schedSnare(ac, dest, noiseBuf, at, 0.08);
      if (!softVerse && inBar % 2 === 0) _schedHat(ac, dest, noiseBuf, at, false, 0.030);
    } else {
      // Pop (Mitchie M): bouncy anime piano + crisp sparkle arp + upbeat groove
      const pHit = softVerse ? (inBar === 0 || inBar === 4) : (inBar === 0 || inBar === 3 || inBar === 4);
      if (pHit) {
        for (const m of ch.slice(0, 3)) _schedPianoNote(ac, dest, at, m, stepSec * (softVerse ? 2.6 : 1.65), 0.064 * vScale, softVerse ? 2200 : 3000);
      }
      if (!softVerse || inBar % 2 === 0 || inBar === 5) {
        _schedPianoNote(ac, dest, at, ch[inBar % ch.length] + 12, stepSec * (softVerse ? 1.2 : 0.78), 0.048 * vScale, 3400);
      }
      if (softVerse ? (inBar === 0 || inBar === 4) : (inBar % 2 === 0 || inBar === 7)) {
        _schedBass(ac, dest, at, inBar === 7 ? bs + 12 : bs, stepSec * (softVerse ? 2.6 : 0.9), !softVerse, 0.148 * vScale);
      }
      if (softVerse ? (inBar === 0 || inBar === 4) : (inBar === 0 || inBar === 4 || inBar === 5)) _schedKick(ac, dest, at, 0.27 * vScale);
      if (!isFill && (inBar === 2 || inBar === 6)) _schedSnare(ac, dest, noiseBuf, at, 0.125 * vScale);
      if (!softVerse || inBar % 2 === 0) _schedHat(ac, dest, noiseBuf, at, !softVerse && inBar === 7, (inBar % 2 === 1 ? 0.052 : 0.030) * vScale);
    }
  }

  /* =========================================================================
     2B. Full Polyphonic General MIDI Synthesizer (Multi-Track + Channel 9 Drums)
     ========================================================================= */
  function _gmProgramToKind(prog) {
    if (prog < 0) return "drum";
    if (prog <= 7) return "piano";
    if (prog <= 15) return "bell";
    if (prog <= 23) return "organ";
    if (prog <= 31) return "guitar";
    if (prog <= 39) return "bass";
    if (prog <= 55) return "strings";
    if (prog <= 79) return "brass";
    if (prog <= 111) return "synth";
    return "bell";
  }

  function _schedGmDrum(ac, dest, noiseBuf, at, note, vel, scale = 1.0) {
    at = Math.max(ac.currentTime, Number(at) || 0);
    const v = Math.max(0.08, Math.min(1.0, vel || 0.7)) * Math.max(0.05, scale);
    if (note === 35 || note === 36) {
      // Acoustic / Electric Bass Drum
      _schedKick(ac, dest, at, 0.34 * v);
      return;
    }
    if (note === 38 || note === 40) {
      // Acoustic / Electric Snare (body tone + noise)
      _schedSnare(ac, dest, noiseBuf, at, 0.19 * v);
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = "triangle";
      o.frequency.setValueAtTime(195, at);
      o.frequency.exponentialRampToValueAtTime(115, at + 0.06);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, 0.11 * v), at + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.08);
      o.connect(g); g.connect(dest);
      _autoDisconnect(o, g);
      o.start(at); o.stop(at + 0.09);
      return;
    }
    if (note === 37 || note === 39) {
      // Side Stick / Hand Clap
      _schedSnare(ac, dest, noiseBuf, at, 0.13 * v);
      return;
    }
    if (note === 42 || note === 44) {
      // Closed / Pedal Hi-Hat
      _schedHat(ac, dest, noiseBuf, at, false, 0.085 * v);
      return;
    }
    if (note === 46) {
      // Open Hi-Hat
      _schedHat(ac, dest, noiseBuf, at, true, 0.095 * v);
      return;
    }
    if (note === 49 || note === 51 || note === 52 || note === 55 || note === 57 || note === 59) {
      // Crash / Ride Cymbal
      if (!noiseBuf) return;
      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      const hp = ac.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(note === 51 || note === 59 ? 6200 : 4800, at);
      const g = ac.createGain();
      const dur = (note === 51 || note === 59) ? 0.20 : 0.42;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, 0.095 * v), at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      src.connect(hp); hp.connect(g); g.connect(dest);
      _autoDisconnect(src, hp, g);
      src.start(at); src.stop(at + dur + 0.03);
      return;
    }
    if (note === 41 || note === 43 || note === 45 || note === 47 || note === 48 || note === 50) {
      // Low -> High Toms
      const tomHz = { 41: 82, 43: 98, 45: 118, 47: 142, 48: 168, 50: 198 }[note] || 130;
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(tomHz * 1.25, at);
      o.frequency.exponentialRampToValueAtTime(tomHz * 0.72, at + 0.14);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, 0.22 * v), at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
      o.connect(g); g.connect(dest);
      _autoDisconnect(o, g);
      o.start(at); o.stop(at + 0.20);
      return;
    }
    // Aux percussion (tambourine / shaker / cowbell / bongo)
    _schedHat(ac, dest, noiseBuf, at, false, 0.06 * v);
  }

  function schedMidiEvent(ac, dest, noiseBuf, at, ev, opts = {}) {
    if (!ac || !dest || !ev) return;
    at = Math.max(ac.currentTime, Number(at) || 0);
    const scale = Math.max(0.05, Number(opts.gainScale || 0.72));
    const kindRaw = ev.k || _gmProgramToKind(ev.p ?? 0);
    if (kindRaw === "drum" || ev.p === -1) {
      _schedGmDrum(ac, dest, noiseBuf, at, ev.m, ev.v ?? 0.75, scale * 1.15);
      return;
    }
    const midi = Number(ev.m || 0);
    if (midi < 21 || midi > 112) return;
    const dur = Math.max(0.045, Math.min(4.2, Number(ev.d || 0.25)));
    const vel = Math.max(0.08, Math.min(1.0, Number(ev.v || 0.7)));
    const override = opts.overrideInst && opts.overrideInst !== "auto" ? opts.overrideInst : "";
    const kind = (override && kindRaw !== "bass") ? override : kindRaw;
    const freq = _safeFreq(ac, midiToHz(midi));

    if (kind === "bass") {
      const peak = Math.max(0.0002, 0.16 * vel * scale);
      const o1 = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      o1.type = (ev.p >= 38) ? "sawtooth" : "triangle";
      o1.frequency.setValueAtTime(freq, at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(Math.min(720, Math.max(240, freq * 3.4)), at);
      flt.frequency.exponentialRampToValueAtTime(Math.max(180, freq * 1.6), at + dur);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.008);
      g.gain.setValueAtTime(peak * 0.82, at + Math.max(0.015, dur * 0.72));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.04);
      o1.connect(flt); flt.connect(g); g.connect(dest);
      _autoDisconnect(o1, flt, g);
      o1.start(at); o1.stop(at + dur + 0.06);
      return;
    }

    if (kind === "strings" || kind === "violin") {
      const peak = Math.max(0.0002, 0.085 * vel * scale);
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      o1.type = "sawtooth"; o2.type = "triangle";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 1.003), at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(Math.min(2800, Math.max(900, freq * 3.2)), at);
      const atk = Math.min(0.055, dur * 0.28);
      const rel = Math.min(0.14, Math.max(0.05, dur * 0.25));
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + atk);
      g.gain.setValueAtTime(peak * 0.85, at + Math.max(atk + 0.01, dur));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + rel);
      o1.connect(flt); o2.connect(flt); flt.connect(g); g.connect(dest);
      _autoDisconnect(o1, o2, flt, g);
      o1.start(at); o2.start(at);
      o1.stop(at + dur + rel + 0.03); o2.stop(at + dur + rel + 0.03);
      return;
    }

    if (kind === "brass") {
      const peak = Math.max(0.0002, 0.11 * vel * scale);
      const o1 = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      o1.type = "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      flt.type = "lowpass";
      const fHi = Math.min(3600, Math.max(1100, freq * 4.2));
      flt.frequency.setValueAtTime(Math.max(420, fHi * 0.35), at);
      flt.frequency.linearRampToValueAtTime(fHi, at + Math.min(0.045, dur * 0.25));
      flt.frequency.exponentialRampToValueAtTime(Math.max(550, fHi * 0.55), at + dur);
      const atk = Math.min(0.028, dur * 0.2);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + atk);
      g.gain.setValueAtTime(peak * 0.84, at + Math.max(atk + 0.01, dur * 0.85));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.07);
      o1.connect(flt); flt.connect(g); g.connect(dest);
      _autoDisconnect(o1, flt, g);
      o1.start(at); o1.stop(at + dur + 0.09);
      return;
    }

    if (kind === "organ") {
      const peak = Math.max(0.0002, 0.095 * vel * scale);
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      const g2 = ac.createGain(), flt = ac.createBiquadFilter(), g = ac.createGain();
      o1.type = "triangle"; o2.type = "sine";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2), at);
      g2.gain.value = 0.38;
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(2600, at);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.012);
      g.gain.setValueAtTime(peak * 0.9, at + Math.max(0.02, dur));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.06);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g); g.connect(dest);
      _autoDisconnect(o1, o2, g2, flt, g);
      o1.start(at); o2.start(at);
      o1.stop(at + dur + 0.08); o2.stop(at + dur + 0.08);
      return;
    }

    if (kind === "guitar") {
      const peak = Math.max(0.0002, 0.13 * vel * scale);
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      const g2 = ac.createGain(), flt = ac.createBiquadFilter(), g = ac.createGain();
      o1.type = "triangle"; o2.type = "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(freq, at);
      g2.gain.value = 0.24;
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(Math.min(4200, freq * 5.2), at);
      flt.frequency.exponentialRampToValueAtTime(Math.max(460, freq * 1.5), at + Math.min(0.45, dur + 0.15));
      const ring = Math.max(dur, 0.20) + 0.10;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.005);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.22), at + Math.min(ring * 0.6, dur + 0.05));
      g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g); g.connect(dest);
      _autoDisconnect(o1, o2, g2, flt, g);
      o1.start(at); o2.start(at);
      o1.stop(at + ring + 0.03); o2.stop(at + ring + 0.03);
      return;
    }

    if (kind === "bell" || kind === "musicbox") {
      const peak = Math.max(0.0002, 0.11 * vel * scale);
      const o1 = ac.createOscillator(), o2 = ac.createOscillator();
      const g2 = ac.createGain(), g = ac.createGain();
      o1.type = "sine"; o2.type = "sine";
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(_safeFreq(ac, freq * 3.0), at);
      g2.gain.value = 0.22;
      const ring = Math.max(dur, 0.34) + 0.18;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(dest);
      _autoDisconnect(o1, o2, g2, g);
      o1.start(at); o2.start(at);
      o1.stop(at + ring + 0.03); o2.stop(at + ring + 0.03);
      return;
    }

    if (kind === "synth") {
      const peak = Math.max(0.0002, 0.105 * vel * scale);
      const o1 = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      o1.type = (ev.p === 80) ? "square" : "sawtooth";
      o1.frequency.setValueAtTime(freq, at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(Math.min(3800, freq * 4.5), at);
      flt.frequency.exponentialRampToValueAtTime(Math.max(650, freq * 1.8), at + dur);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.008);
      g.gain.setValueAtTime(peak * 0.82, at + Math.max(0.015, dur * 0.82));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.06);
      o1.connect(flt); flt.connect(g); g.connect(dest);
      _autoDisconnect(o1, flt, g);
      o1.start(at); o1.stop(at + dur + 0.08);
      return;
    }

    // Default: Expressive Polyphonic Piano
    const peak = Math.max(0.0002, 0.135 * vel * scale);
    const o1 = ac.createOscillator(), o2 = ac.createOscillator();
    const g2 = ac.createGain(), flt = ac.createBiquadFilter(), g = ac.createGain();
    o1.type = "triangle"; o2.type = "sine";
    o1.frequency.setValueAtTime(freq, at);
    o2.frequency.setValueAtTime(_safeFreq(ac, freq * 2), at);
    g2.gain.value = 0.28;
    flt.type = "lowpass";
    flt.frequency.setValueAtTime(Math.min(4800, Math.max(1200, freq * 5.2)), at);
    flt.frequency.exponentialRampToValueAtTime(Math.max(520, freq * 1.6), at + Math.min(0.6, dur + 0.15));
    const ring = Math.max(dur, 0.16) + 0.12;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + 0.005);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.28), at + Math.min(ring * 0.72, dur + 0.04));
    g.gain.exponentialRampToValueAtTime(0.0001, at + ring);
    o1.connect(flt); o2.connect(g2); g2.connect(flt); flt.connect(g); g.connect(dest);
    _autoDisconnect(o1, o2, g2, flt, g);
    o1.start(at); o2.start(at);
    o1.stop(at + ring + 0.03); o2.stop(at + ring + 0.03);
  }

  /* =========================================================================
     3. Pure-JS Standard MIDI File (SMF Format 0 & 1) Full-Polyphony Parser
     ========================================================================= */
  function parseMidiToScore(arrayBuffer, title = "MIDI 曲目", artist = "") {
    const dv = new DataView(arrayBuffer);
    const len = dv.byteLength;
    if (len < 22 || dv.getUint32(0) !== 0x4D546864) { // 'MThd'
      throw new Error("不是有效的标准 MIDI (.mid) 文件");
    }
    const headerLen = dv.getUint32(4);
    if (headerLen < 6 || 8 + headerLen > len) {
      throw new Error("MIDI 文件头长度损坏");
    }
    const nTracks = dv.getUint16(10);
    const division = dv.getUint16(12);
    if (division & 0x8000) throw new Error("暂不支持 SMPTE 时间码 MIDI");
    const ppq = Math.max(24, division);

    let offset = 8 + headerLen;
    const tempoEvents = [{ tick: 0, usPerBeat: 500000 }]; // default 120 BPM
    // Group notes by logical voice `(trackIdx, channel)` so SMF Format 0 & 1 both separate instruments cleanly!
    const voiceBuckets = new Map();
    const drumRaw = [];

    const readVLQ = (bound = len) => {
      let val = 0;
      for (let i = 0; i < 4 && offset < bound; i++) {
        const b = dv.getUint8(offset++);
        val = (val << 7) | (b & 0x7F);
        if ((b & 0x80) === 0) break;
      }
      return val;
    };

    for (let t = 0; t < nTracks && offset + 8 <= len; t++) {
      if (dv.getUint32(offset) !== 0x4D54726B) { // 'MTrk'
        const sk = dv.getUint32(offset + 4);
        offset += 8 + sk;
        continue;
      }
      const trkLen = dv.getUint32(offset + 4);
      offset += 8;
      const trkEnd = Math.min(len, offset + trkLen);
      let tick = 0;
      let runStatus = 0;
      const active = new Map();
      const chProg = new Array(16).fill(0);
      const chVol = new Array(16).fill(100);
      const chExpr = new Array(16).fill(127);

      const pushFinishedNote = (st, endTick) => {
        if (endTick < st.startTick) return;
        const safeEnd = st.ch === 9 ? Math.max(st.startTick, endTick) : Math.max(st.startTick + 1, endTick);
        const item = { ...st, endTick: safeEnd };
        if (st.ch === 9) {
          drumRaw.push(item);
        } else {
          const bk = `${t}:${st.ch}`;
          if (!voiceBuckets.has(bk)) voiceBuckets.set(bk, []);
          voiceBuckets.get(bk).push(item);
        }
      };

      while (offset < trkEnd) {
        tick += readVLQ(trkEnd);
        if (offset >= trkEnd) break;
        let status = dv.getUint8(offset);
        if (status < 0x80) {
          status = runStatus;
        } else {
          offset++;
          if (status < 0xF0) runStatus = status;
        }
        const type = status & 0xF0;
        const ch = status & 0x0F;

        if (status === 0xFF) {
          if (offset >= trkEnd) break;
          const metaType = dv.getUint8(offset++);
          const mLen = readVLQ(trkEnd);
          if (metaType === 0x51 && mLen === 3 && offset + 3 <= trkEnd) {
            const us = (dv.getUint8(offset) << 16) | (dv.getUint8(offset + 1) << 8) | dv.getUint8(offset + 2);
            if (us > 100000 && us < 2000000) tempoEvents.push({ tick, usPerBeat: us });
          }
          offset = Math.min(trkEnd, offset + mLen);
        } else if (status === 0xF0 || status === 0xF7) {
          const sLen = readVLQ(trkEnd);
          offset = Math.min(trkEnd, offset + sLen);
        } else if (type === 0x90 || type === 0x80) {
          if (offset + 2 > trkEnd) break;
          const note = dv.getUint8(offset++);
          const vel = dv.getUint8(offset++);
          const key = (ch << 8) | note;
          if (type === 0x90 && vel > 0) {
            if (active.has(key)) {
              pushFinishedNote(active.get(key), tick);
            }
            const effVel = Math.max(0.08, Math.min(1.0, (vel / 127) * (chVol[ch] / 127) * (chExpr[ch] / 127)));
            active.set(key, {
              startTick: tick,
              midi: note,
              vel: effVel,
              ch,
              prog: ch === 9 ? -1 : chProg[ch],
            });
          } else {
            const st = active.get(key);
            if (st) {
              active.delete(key);
              pushFinishedNote(st, tick);
            }
          }
        } else if (type === 0xC0) {
          if (offset < trkEnd) chProg[ch] = dv.getUint8(offset++) & 0x7F;
        } else if (type === 0xD0) {
          offset = Math.min(trkEnd, offset + 1);
        } else if (type === 0xB0) {
          if (offset + 2 > trkEnd) break;
          const ctrl = dv.getUint8(offset++);
          const val = dv.getUint8(offset++);
          if (ctrl === 7) chVol[ch] = val;
          else if (ctrl === 11) chExpr[ch] = val;
        } else if (type === 0xA0 || type === 0xE0) {
          offset = Math.min(trkEnd, offset + 2);
        } else {
          break;
        }
      }
      // Close any hanging notes cleanly at end of track
      for (const st of active.values()) {
        pushFinishedNote(st, Math.max(tick, st.startTick + ppq));
      }
      offset = trkEnd;
    }

    const rawVoices = [...voiceBuckets.values()].filter((arr) => arr.length >= 4);
    if (!rawVoices.length && !drumRaw.length) throw new Error("此 MIDI 文件中未解析到可用音轨");

    // Sort tempo map & convert ticks -> seconds accurately across ALL tempo changes
    tempoEvents.sort((a, b) => a.tick - b.tick);
    const dedupTempos = [];
    for (const te of tempoEvents) {
      if (dedupTempos.length && dedupTempos[dedupTempos.length - 1].tick === te.tick) {
        dedupTempos[dedupTempos.length - 1] = te;
      } else {
        dedupTempos.push(te);
      }
    }
    // Precompute cumulative seconds for O(log T) binary search across large rubato tempo maps
    let accSec = 0;
    for (let i = 0; i < dedupTempos.length; i++) {
      if (i > 0) {
        accSec += ((dedupTempos[i].tick - dedupTempos[i - 1].tick) / ppq) * (dedupTempos[i - 1].usPerBeat / 1e6);
      }
      dedupTempos[i].baseSec = accSec;
    }
    const tickToSec = (tk) => {
      let lo = 0, hi = dedupTempos.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (dedupTempos[mid].tick <= tk) lo = mid;
        else hi = mid - 1;
      }
      const cur = dedupTempos[lo];
      if (tk <= cur.tick) return cur.baseSec;
      return cur.baseSec + ((tk - cur.tick) / ppq) * (cur.usPerBeat / 1e6);
    };

    const timedVoices = rawVoices.map((tr) =>
      tr.map((n) => {
        const t0 = tickToSec(n.startTick);
        const t1 = tickToSec(n.endTick);
        return {
          t: Number(t0.toFixed(4)),
          d: Number(Math.max(0.045, Math.min(4.2, t1 - t0)).toFixed(4)),
          m: n.midi,
          v: Number(n.vel.toFixed(3)),
          p: n.prog,
          k: _gmProgramToKind(n.prog),
        };
      }).sort((a, b) => a.t - b.t)
    );

    const timedDrums = drumRaw.map((n) => ({
      t: Number(tickToSec(n.startTick).toFixed(4)),
      d: 0.08,
      m: n.midi,
      v: Number(n.vel.toFixed(3)),
      p: -1,
      k: "drum",
    })).sort((a, b) => a.t - b.t);

    // Combine ALL tracks (melody + harmony + bass + drums) into a single faithful polyphonic event timeline!
    let allEvents = timedVoices.flat().concat(timedDrums);
    allEvents.sort((a, b) => a.t - b.t || a.p - b.p);
    // Cap extreme black-MIDI files safely without dropping musical structure
    if (allEvents.length > 16000) {
      const stride = Math.ceil(allEvents.length / 16000);
      allEvents = allEvents.filter((_, idx) => idx % stride === 0);
    }

    const maxEnd = allEvents.reduce((mx, e) => Math.max(mx, e.t + e.d), 10);
    const songDur = Math.min(360, maxEnd + 1.5);
    if (maxEnd + 1.5 > 360) {
      allEvents = allEvents.filter((e) => e.t <= songDur - 0.1);
    }

    // Compute duration-weighted dominant BPM across the entire tempo map (not just tick 0!)
    let domUs = dedupTempos[0].usPerBeat || 500000;
    let bestSpanSec = -1;
    const maxTick = [...rawVoices.flat(), ...drumRaw].reduce((mx, n) => Math.max(mx, n.endTick), ppq * 16);
    for (let i = 0; i < dedupTempos.length; i++) {
      const tStart = dedupTempos[i].tick;
      const tEnd = (i + 1 < dedupTempos.length) ? Math.min(maxTick, dedupTempos[i + 1].tick) : maxTick;
      if (tEnd <= tStart) continue;
      const spanSec = ((tEnd - tStart) / ppq) * (dedupTempos[i].usPerBeat / 1e6);
      if (spanSec > bestSpanSec) {
        bestSpanSec = spanSec;
        domUs = dedupTempos[i].usPerBeat;
      }
    }
    const mainBpm = Math.round(Math.max(60, Math.min(210, 60e6 / (domUs || 500000))));

    // Estimate average polyphony density to set a clean non-clipping mix gain scale
    const avgNotesPerSec = allEvents.length / Math.max(10, maxEnd);
    const polyGainScale = Number(Math.max(0.42, Math.min(0.95, 1.35 / Math.pow(Math.max(2.5, avgNotesPerSec), 0.34))).toFixed(3));

    // Pick the BEST Lead Melody voice ONLY for generating the 4-lane rhythm game chart (playback uses ALL tracks!)
    let chartSource = timedVoices[0] || timedDrums || [];
    let bestChartScore = -1;
    for (const tr of timedVoices) {
      if (tr.length < 12) continue;
      let sumM = 0, monoHits = 0;
      const pitchSet = new Set();
      let bassCount = 0;
      for (let i = 0; i < tr.length; i++) {
        sumM += tr[i].m;
        pitchSet.add(tr[i].m);
        if (tr[i].k === "bass") bassCount += 1;
        if (i === 0 || tr[i].t - tr[i - 1].t > 0.045) monoHits += 1;
      }
      if (bassCount > tr.length * 0.5) continue;
      const avgMidi = sumM / tr.length;
      if (avgMidi < 50) continue;
      const span = Math.max(1, tr[tr.length - 1].t - tr[0].t);
      const coverage = Math.min(1, span / Math.max(1, maxEnd * 0.75));
      const nps = monoHits / span;
      // Sweet spot for playable lead melody: 1.0 ~ 6.0 hits/sec
      const densityScore = (nps >= 1.0 && nps <= 6.0) ? 1.35 : (nps > 6.0 ? Math.max(0.35, 6.0 / nps) : Math.max(0.25, nps));
      const regScore = (avgMidi >= 60 && avgMidi <= 84) ? 1.5 : (avgMidi >= 54 ? 1.05 : 0.6);
      const pitchVar = Math.min(1.6, pitchSet.size / 10);
      const monoRatio = monoHits / tr.length;
      const sc = coverage * densityScore * regScore * pitchVar * (0.5 + 0.5 * monoRatio) * Math.min(260, monoHits);
      if (sc > bestChartScore) {
        bestChartScore = sc;
        chartSource = tr;
      }
    }

    // Build clean chart-reference melody hits from best lead track (for 4-lane note generation)
    const chartNotes = [];
    for (let i = 0; i < chartSource.length; i++) {
      const n = chartSource[i];
      if (n.t > songDur - 0.3) break;
      if (chartNotes.length && Math.abs(n.t - chartNotes[chartNotes.length - 1].time) < 0.045) {
        if (n.m > chartNotes[chartNotes.length - 1].midi) chartNotes[chartNotes.length - 1].midi = n.m;
        continue;
      }
      chartNotes.push({ time: n.t, dur: n.d, midi: n.m, art: "inst", txt: "♪" });
    }

    return {
      title,
      artist,
      is_instrumental: true,
      is_poly_midi: true,
      lead_instrument: "auto",
      bpm: mainBpm,
      duration: Number(songDur.toFixed(2)),
      bar_count: Math.max(4, Math.ceil(maxEnd / ((60 / mainBpm) * 4))),
      track_count: timedVoices.length + (timedDrums.length ? 1 : 0),
      drum_count: timedDrums.length,
      poly_gain_scale: polyGainScale,
      midi_events: allEvents,
      vocal_notes: chartNotes,
      chord_bars: [],
      source_kind: "midi",
    };
  }

  /* =========================================================================
     4. Pure Instrumental Audio Transcriber (Key-Snapped Melody + Chroma Chords)
     ========================================================================= */
  const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
  const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];
  const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

  function _computeChromaForSlice(sig, sr, start, count) {
    const chroma = new Float32Array(12);
    const step = Math.max(1, Math.floor(count / 1024));
    const nUsed = Math.floor(count / step);
    if (nUsed < 32) return chroma;
    const effSr = sr / step;
    // Goertzel energy across 2 octaves (C3=130.8Hz .. B4=493.9Hz) for clean harmonic chroma
    for (let pc = 0; pc < 12; pc++) {
      let tot = 0;
      for (let oct = 3; oct <= 4; oct++) {
        const hz = midiToHz(12 * (oct + 1) + pc);
        const w = (2 * Math.PI * hz) / effSr;
        const coeff = 2 * Math.cos(w);
        let s0 = 0, s1 = 0, s2 = 0;
        for (let i = 0; i < nUsed; i++) {
          s0 = sig[start + i * step] + coeff * s1 - s2;
          s2 = s1; s1 = s0;
        }
        tot += Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
      }
      chroma[pc] = Math.sqrt(tot) / nUsed;
    }
    return chroma;
  }

  function transcribeAudioToPureScore(audioBuffer, bpm, title = "", artist = "") {
    const sr = audioBuffer.sampleRate;
    const len = audioBuffer.length;
    const nCh = audioBuffer.numberOfChannels;
    const dec = Math.max(1, Math.round(sr / 11025));
    const dsr = sr / dec;
    const dLen = Math.floor(len / dec);
    if (dLen < 512) return { title, artist, bpm: bpm || 120, duration: audioBuffer.duration, vocal_notes: [], chord_bars: [], source_kind: "audio_pure" };

    // 1. Mix mono for harmonic chroma + vocal-band filtered copy for YIN melody tracking
    const rawMono = new Float32Array(dLen);
    if (nCh >= 2) {
      const c0 = audioBuffer.getChannelData(0), c1 = audioBuffer.getChannelData(1);
      for (let i = 0; i < dLen; i++) rawMono[i] = (c0[i * dec] + c1[i * dec]) * 0.5;
    } else {
      const c0 = audioBuffer.getChannelData(0);
      for (let i = 0; i < dLen; i++) rawMono[i] = c0[i * dec];
    }

    // 2. Global 12-bin Chroma -> Detect Musical Key & Scale (Major / Minor)
    const globalChroma = new Float32Array(12);
    const segSamples = Math.min(dLen, Math.round(dsr * 2.0));
    const numSegs = Math.min(14, Math.max(1, Math.floor(dLen / segSamples)));
    for (let s = 0; s < numSegs; s++) {
      const ch = _computeChromaForSlice(rawMono, dsr, s * segSamples, segSamples);
      for (let pc = 0; pc < 12; pc++) globalChroma[pc] += ch[pc];
    }
    let bestRoot = 0, bestMode = "major", bestKeyScore = -1;
    for (let r = 0; r < 12; r++) {
      for (const [mName, ivs] of [["major", MAJOR_INTERVALS], ["minor", MINOR_INTERVALS]]) {
        let sc = 0;
        for (const iv of ivs) sc += globalChroma[(r + iv) % 12] * (iv === 0 || iv === 7 ? 1.35 : 1.0);
        if (sc > bestKeyScore) { bestKeyScore = sc; bestRoot = r; bestMode = mName; }
      }
    }
    const scaleSet = new Set((bestMode === "major" ? MAJOR_INTERVALS : MINOR_INTERVALS).map((iv) => (bestRoot + iv) % 12));
    const snapToScale = (midi) => {
      if (scaleSet.has(midi % 12)) return midi;
      if (scaleSet.has((midi + 1) % 12)) return midi + 1;
      if (scaleSet.has((midi - 1 + 12) % 12)) return midi - 1;
      return midi;
    };

    // 3. Per-Bar Chroma Chord Recognition (24 triads biased to detected key!)
    const safeBpm = Math.max(70, Math.min(188, bpm || 120));
    const barDur = (60 / safeBpm) * 4;
    const totalBars = Math.max(2, Math.ceil(audioBuffer.duration / barDur));
    const chordBars = [];
    for (let b = 0; b < totalBars; b++) {
      const s0 = Math.min(dLen - 64, Math.floor(b * barDur * dsr));
      const cnt = Math.max(64, Math.min(dLen - s0, Math.floor(barDur * dsr)));
      const bc = _computeChromaForSlice(rawMono, dsr, s0, cnt);
      let bRoot = bestRoot, bMinor = (bestMode === "minor"), bBest = -1;
      for (let r = 0; r < 12; r++) {
        for (const isMin of [false, true]) {
          const tri = [r, (r + (isMin ? 3 : 4)) % 12, (r + 7) % 12];
          const inKey = tri.every((p) => scaleSet.has(p)) ? 1.28 : 0.86;
          const sc = (bc[tri[0]] * 1.35 + bc[tri[1]] + bc[tri[2]] * 1.1) * inKey;
          if (sc > bBest) { bBest = sc; bRoot = r; bMinor = isMin; }
        }
      }
      const chord = [60 + bRoot, 60 + ((bRoot + (bMinor ? 3 : 4)) % 12), 60 + ((bRoot + 7) % 12)];
      let bass = 48 + bRoot;
      if (bass > 53) bass -= 12;
      chordBars.push({ time: b * barDur, dur: barDur, chord, bass });
    }

    // 4. Center-Focused Vocal Band + YIN + In-Key Goertzel Harmonic Fallback (works even under loud guitars/drums!)
    const sig = new Float32Array(dLen);
    const aHp = Math.exp(-2 * Math.PI * 200 / dsr);
    const aLp = Math.exp(-2 * Math.PI * 1950 / dsr);
    let prevX = 0, hpY = 0, lpY = 0, rmsSum = 0;
    for (let i = 0; i < dLen; i++) {
      const x = rawMono[i];
      hpY = aHp * (hpY + x - prevX); prevX = x;
      lpY = aLp * lpY + (1 - aLp) * hpY;
      sig[i] = lpY; rmsSum += lpY * lpY;
    }
    const globalRms = Math.sqrt(rmsSum / dLen);
    const stepSec = Math.max(0.11, Math.min(0.24, (60 / safeBpm) / 2));
    const hop = Math.max(256, Math.round(dsr * stepSec));
    const win = 256;
    const minTau = Math.max(8, Math.floor(dsr / 980));
    const maxTau = Math.min(win - 2, Math.ceil(dsr / 175));
    const diff = new Float32Array(maxTau + 1);
    const frames = [];

    // Pre-build in-key candidate vocal MIDI notes (C4..G5) for robust Goertzel fallback on guitar/drum-heavy mixes
    const inKeyMidis = [];
    for (let m = 60; m <= 79; m++) {
      if (scaleSet.has(m % 12)) inKeyMidis.push(m);
    }
    const goertzelCoeffs = inKeyMidis.map((m) => ({
      midi: m,
      c1: 2 * Math.cos((2 * Math.PI * midiToHz(m)) / dsr),
      c2: 2 * Math.cos((2 * Math.PI * midiToHz(m) * 2) / dsr),
    }));

    for (let pos = 0; pos + win + maxTau < dLen; pos += hop) {
      let e = 0, zcr = 0;
      for (let j = 0; j < win; j++) {
        const v = sig[pos + j];
        e += v * v;
        if (j > 0 && ((v >= 0) !== (sig[pos + j - 1] >= 0))) zcr += 1;
      }
      const frameRms = Math.sqrt(e / win);
      if (frameRms < globalRms * 0.26) {
        frames.push({ t: pos / dsr, midi: 0, bright: 0 });
        continue;
      }
      diff[0] = 0;
      let runSum = 0, bestTau = 0, bestVal = 1.0;
      for (let tau = 1; tau <= maxTau; tau++) {
        let sum = 0;
        for (let j = 0; j < win; j++) {
          const d = sig[pos + j] - sig[pos + j + tau];
          sum += d * d;
        }
        runSum += sum;
        const cmnd = runSum > 1e-9 ? (sum * tau) / runSum : 1.0;
        diff[tau] = cmnd;
        if (tau >= minTau) {
          if (cmnd < 0.34 && cmnd < bestVal) {
            bestVal = cmnd; bestTau = tau;
            if (tau > minTau && diff[tau] > diff[tau - 1]) { bestTau = tau - 1; break; }
          } else if (!bestTau && cmnd < bestVal) {
            bestVal = cmnd; bestTau = tau;
          }
        }
      }
      if (bestTau >= minTau && bestVal < 0.56) {
        let rTau = bestTau;
        if (bestTau > minTau && bestTau < maxTau) {
          const s0 = diff[bestTau - 1], s1 = diff[bestTau], s2 = diff[bestTau + 1];
          const den = 2 * (2 * s1 - s2 - s0);
          if (Math.abs(den) > 1e-6) rTau += (s2 - s0) / den;
        }
        let midi = Math.round(69 + 12 * Math.log2((dsr / Math.max(minTau, rTau)) / 440));
        while (midi < 60) midi += 12;
        while (midi > 84) midi -= 12;
        frames.push({ t: pos / dsr, midi: snapToScale(midi), bright: zcr / win });
      } else {
        // Harmonic-sum Goertzel fallback on active vocal-band frames (resilient to acoustic guitar & snare!)
        let bestM = 0, bestPow = 0;
        for (const gc of goertzelCoeffs) {
          let s1 = 0, s2 = 0, t1 = 0, t2 = 0;
          for (let j = 0; j < win; j++) {
            const x = sig[pos + j];
            const n1 = x + gc.c1 * s1 - s2; s2 = s1; s1 = n1;
            const n2 = x + gc.c2 * t1 - t2; t2 = t1; t1 = n2;
          }
          const p1 = Math.max(0, s1 * s1 + s2 * s2 - gc.c1 * s1 * s2);
          const p2 = Math.max(0, t1 * t1 + t2 * t2 - gc.c2 * t1 * t2);
          const tot = p1 + p2 * 0.65;
          if (tot > bestPow) { bestPow = tot; bestM = gc.midi; }
        }
        frames.push({ t: pos / dsr, midi: bestM, bright: zcr / win });
      }
    }

    // 5-frame median filter for silky in-tune vocal contour
    const smooth = frames.map((f, i) => {
      if (!f.midi) return 0;
      const winVals = [];
      for (let k = Math.max(0, i - 2); k <= Math.min(frames.length - 1, i + 2); k++) {
        if (frames[k].midi) winVals.push(frames[k].midi);
      }
      winVals.sort((a, b) => a - b);
      return winVals[Math.floor(winVals.length / 2)] || f.midi;
    });

    const vocalNotes = [];
    let cur = null;
    for (let i = 0; i < frames.length; i++) {
      const m = smooth[i], t = frames[i].t;
      if (!m) { if (cur) { vocalNotes.push(cur); cur = null; } continue; }
      if (cur && cur.midi === m && (t - cur.time) < 1.25) {
        cur.dur = Math.min(1.4, (t - cur.time) + stepSec * 0.92);
      } else {
        if (cur) vocalNotes.push(cur);
        cur = { time: t, dur: stepSec * 0.92, midi: m, art: "inst", txt: "♪" };
      }
    }
    if (cur) vocalNotes.push(cur);

    const guessedInst = /music box|orgel|八音盒/i.test(title) ? "musicbox"
      : (/violin|小提琴|弦乐/i.test(title) ? "violin"
        : (/guitar|吉他/i.test(title) ? "guitar"
          : (/synth|electro|电音|合成/i.test(title) ? "synth" : "piano")));
    return {
      title,
      artist,
      is_instrumental: true,
      lead_instrument: guessedInst,
      bpm: safeBpm,
      key: `${NOTE_NAMES[bestRoot]} ${bestMode === "major" ? "Major" : "Minor"}`,
      duration: audioBuffer.duration,
      bar_count: totalBars,
      vocal_notes: vocalNotes,
      chord_bars: chordBars,
      source_kind: "audio_pure",
    };
  }

  /* =========================================================================
     5. Build Beat-Locked 4-Lane Rhythm Game Chart from Any Unified Score
     ========================================================================= */
  function buildChartFromScore(score, diffKey = "normal") {
    // Fast native path for unified v3_score (Local Liberated Composer v3 & AI Inspiration Composer!)
    if (score && score.schema === "v3_score" && Array.isArray(score.lead_events) && score.lead_events.length) {
      const bpm = Math.max(58, Math.min(208, Number(score.bpm) || 124));
      const beatSec = 60 / bpm;
      const sixteenth = beatSec / 4;
      const speed = diffKey === "easy" ? 285 : (diffKey === "hard" ? 420 : 350);
      const minGap = diffKey === "easy" ? Math.max(0.28, beatSec * 0.52) : (diffKey === "hard" ? Math.max(0.085, sixteenth * 0.85) : Math.max(0.14, sixteenth * 1.65));
      const laneMinGap = diffKey === "easy" ? 0.34 : (diffKey === "hard" ? 0.135 : 0.21);
      const dur = Number(score.duration || 45);
      const bpb = Number(score.beats_per_bar || 4);

      const evs = [...score.lead_events].filter((e) => e && e.midi > 0 && e.t >= 0 && e.t < dur - 0.3).sort((a, b) => a.t - b.t);
      const kept = [];
      for (const ev of evs) {
        if (diffKey === "easy" && ev.div === 16) continue;
        if (!kept.length) { kept.push(ev); continue; }
        const prev = kept[kept.length - 1];
        if (ev.t - prev.t < minGap) {
          if ((ev.isStrong && !prev.isStrong) || (ev.vel || 0.8) > (prev.vel || 0.8) + 0.12) {
            kept[kept.length - 1] = ev;
          }
          continue;
        }
        kept.push(ev);
      }

      const out = [];
      const laneBusyUntil = [-9, -9, -9, -9];
      let prevLane = 1, prevMidi = 72;
      for (let i = 0; i < kept.length; i++) {
        const c = kept[i];
        const t = Number(c.t.toFixed(4));
        let lane = prevLane;
        if (c.midi > prevMidi + 2) lane = Math.min(3, prevLane + 1);
        else if (c.midi < prevMidi - 2) lane = Math.max(0, prevLane - 1);
        else if (c.midi !== prevMidi) lane = (prevLane + (c.midi > prevMidi ? 1 : 3)) % 4;
        else lane = (prevLane + (i % 2 === 0 ? 1 : 2)) % 4;

        if (t < laneBusyUntil[lane]) {
          for (let tries = 1; tries <= 4; tries++) {
            const alt = (lane + tries) % 4;
            if (t >= laneBusyUntil[alt]) { lane = alt; break; }
          }
        }
        if (t < laneBusyUntil[lane] - 0.02) continue;

        let holdDur = 0;
        const nextT = i + 1 < kept.length ? kept[i + 1].t : dur - 0.35;
        const maxRoom = diffKey === "easy" ? (nextT - t - 0.06) : (dur - 0.35 - t);
        if ((c.dur || 0) >= beatSec * 1.15 && maxRoom >= beatSec * 0.9) {
          holdDur = Number(Math.min(maxRoom, Math.max(beatSec * 0.85, c.dur * 0.86)).toFixed(3));
        }

        const noteObj = { lane, time: t, div: c.div || 4, judged: false };
        if (holdDur > 0) {
          noteObj.holdDur = holdDur;
          noteObj.endTime = Number((t + holdDur).toFixed(4));
          noteObj.holding = false;
          noteObj.holdDone = false;
        }
        out.push(noteObj);
        laneBusyUntil[lane] = t + holdDur + laneMinGap;

        // Clean 2-note chord accent strictly on Chorus/Bridge strong downbeats (never stacked on Hold head)
        if (!holdDur && diffKey !== "easy" && c.isDownbeat && (c.section === "chorus" || diffKey === "hard")) {
          const pair = lane < 2 ? (lane === 0 ? 2 : 3) : (lane === 2 ? 0 : 1);
          if (t >= laneBusyUntil[pair]) {
            out.push({ lane: pair, time: t, div: 4, judged: false });
            laneBusyUntil[pair] = t + laneMinGap;
          }
        }
        prevLane = lane;
        prevMidi = c.midi;
      }

      // Build exact beat grid for visual barlines (supports 4/4, 3/4 waltz, 6/8 compound!)
      const beats = [];
      const beatStep = score.time_sig === "6/8" ? beatSec * 1.5 : beatSec;
      const barBeats = score.time_sig === "6/8" ? 2 : bpb;
      for (let bt = 0; bt < dur - 0.1; bt += beatStep) beats.push(Number(bt.toFixed(4)));
      const sections = (score.sections || []).map((s) => ({
        t0: Number(s.t0 || 0),
        t1: Number(s.t1 || dur),
        kind: s.name || s.kind || "verse",
        label: s.label || "",
      }));

      return {
        notes: out,
        beats,
        barPhase: 0,
        barBeats,
        bpm,
        speed,
        phaseOffset: 0,
        sections,
        holdCount: out.filter((n) => n.holdDur > 0).length,
      };
    }

    const vNotes = (score && score.vocal_notes) || [];
    const bpm = Math.max(58, Math.min(204, Number(score && score.bpm) || 126));
    const beatSec = 60 / bpm;
    const sixteenth = beatSec / 4;
    const speed = diffKey === "easy" ? 290 : (diffKey === "hard" ? 425 : 355);
    const minGap = diffKey === "easy" ? Math.max(0.26, beatSec * 0.48) : (diffKey === "hard" ? Math.max(0.105, sixteenth * 0.92) : Math.max(0.165, sixteenth * 1.75));
    const laneMinGap = diffKey === "easy" ? 0.34 : (diffKey === "hard" ? 0.14 : 0.22);

    // Estimate natural phase offset from vocal note starts against beat grid
    let phaseOffset = 0;
    if (vNotes.length >= 6) {
      let bestPhi = 0, bestSc = -1;
      for (let p = 0; p < 24; p++) {
        const phi = (p / 24) * beatSec;
        let sc = 0;
        for (let i = 0; i < Math.min(80, vNotes.length); i++) {
          const pos = (vNotes[i].time - phi) / (beatSec / 2);
          const dist = Math.abs(pos - Math.round(pos));
          if (dist < 0.16) sc += (1 - dist / 0.16) * (Math.round(pos) % 2 === 0 ? 1.5 : 1.0);
        }
        if (sc > bestSc) { bestSc = sc; bestPhi = phi; }
      }
      phaseOffset = bestPhi;
    }

    // Score each vocal note by beat-grid hierarchy so strong beats are NEVER dropped for weak grace notes!
    const candidates = [];
    const maxTime = Number(score.duration || 0) > 1 ? (Number(score.duration) - 0.3) : Infinity;
    for (let i = 0; i < vNotes.length; i++) {
      const vn = vNotes[i];
      let t = Number(vn.time || 0);
      if (t < 0 || t > maxTime) continue;
      // Softly tighten tiny MIDI humanization jitter (<= 18ms) onto the 1/16 beat grid
      const qIdx = Math.round((t - phaseOffset) / sixteenth);
      const qTime = phaseOffset + qIdx * sixteenth;
      if (Math.abs(qTime - t) <= 0.018 && qTime >= 0) t = qTime;

      const mod16 = ((qIdx % 16) + 16) % 16;
      const isDownbeat = mod16 === 0 || mod16 === 8;
      const isBeat = mod16 % 4 === 0;
      const isEighth = mod16 % 2 === 0;
      const isPhraseStart = i === 0 || (vn.time - (vNotes[i - 1].time + (vNotes[i - 1].dur || 0.15))) > 0.25;
      const strength = (isDownbeat ? 3.2 : (isBeat ? 2.4 : (isEighth ? 1.5 : 0.75)))
        + (isPhraseStart ? 0.9 : 0)
        + Math.min(0.6, (vn.dur || 0.15) * 0.5);
      candidates.push({ time: t, midi: vn.midi || 72, strength, isDownbeat, isBeat, isEighth, isPhraseStart });
    }

    // Beat-priority selection: ensure chronological order after grid snapping, then replace weaker notes within minGap!
    candidates.sort((a, b) => a.time - b.time);
    const kept = [];
    for (const c of candidates) {
      if (!kept.length) {
        kept.push(c);
        continue;
      }
      const prev = kept[kept.length - 1];
      if (c.time - prev.time < minGap) {
        if (c.strength > prev.strength + 0.15) {
          kept[kept.length - 1] = c;
        }
        continue;
      }
      kept.push(c);
    }

    const out = [];
    const laneLastT = [-9, -9, -9, -9];
    let prevLane = 1, prevMidi = 72;
    for (let i = 0; i < kept.length; i++) {
      const c = kept[i];
      let lane = prevLane;
      if (c.midi > prevMidi + 2) lane = Math.min(3, prevLane + 1);
      else if (c.midi < prevMidi - 2) lane = Math.max(0, prevLane - 1);
      else if (c.midi !== prevMidi) lane = (prevLane + (c.midi > prevMidi ? 1 : 3)) % 4;
      else lane = (prevLane + (i % 2 === 0 ? 1 : 2)) % 4;

      if (c.time - laneLastT[lane] < laneMinGap) {
        for (let tries = 1; tries <= 4; tries++) {
          const alt = (lane + tries) % 4;
          if (c.time - laneLastT[alt] >= laneMinGap) { lane = alt; break; }
        }
      }

      const div = c.isBeat ? 4 : (c.isEighth ? 8 : 16);
      out.push({ lane, time: c.time, div, judged: false });
      laneLastT[lane] = c.time;

      // Musical 2-note chord accent strictly on strong bar downbeats / phrase climaxes
      if (diffKey !== "easy" && c.isDownbeat && c.isPhraseStart) {
        const pair = (lane + 2) % 4;
        if (c.time - laneLastT[pair] >= laneMinGap) {
          out.push({ lane: pair, time: c.time, div: 4, judged: false });
          laneLastT[pair] = c.time;
        }
      }
      prevLane = lane;
      prevMidi = c.midi;
    }
    return { notes: out, bpm, speed, phaseOffset };
  }

  /* =========================================================================
     6. Stereo Multi-Meter Backing Engine + Liberated Local Composer v3
        - Supports 4/4 Straight, 4/4 Swing, 3/4 Waltz, 6/8 Compound Epic
        - 5 Dynamic Song Forms (Intro, Hook-First, Pre-Chorus Breakdown, Modulating Bridge, Waltz Rondo)
        - Functional Harmony Graph + Borrowed Color Chords (ivm7, III7->vi, bVI-bVII-I, #IVdim7) + Half-Bar Turnarounds
        - Unique Melodic Seed Hooks + Across-Barline Anacrusis + 16th-Note Flourishes + Asymmetrical Phrasing
        - Call & Response Stereo Counter-Melody + Velocity Dynamics + Humanize
     ========================================================================= */
  const _KEY_PC_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

  // Extended Major & Minor Chord Dictionaries (including rich 7th/9th & Borrowed Color Chords!)
  const _MAJ_CHORDS = {
    I:       { notes: [60, 64, 67],     bass: 48 },
    Imaj7:   { notes: [60, 64, 67, 71], bass: 48 },
    Imaj9:   { notes: [60, 64, 67, 74], bass: 48 },
    ii:      { notes: [62, 65, 69],     bass: 50 },
    iim7:    { notes: [62, 65, 69, 72], bass: 50 },
    iii:     { notes: [64, 67, 71],     bass: 52 },
    iiim7:   { notes: [64, 67, 71, 74], bass: 52 },
    III7:    { notes: [64, 68, 71, 74], bass: 52 }, // Secondary dominant -> vi (anime/Ghibli goosebumps!)
    IV:      { notes: [65, 69, 72],     bass: 53 },
    IVmaj7:  { notes: [65, 69, 72, 76], bass: 53 },
    ivm7:    { notes: [65, 68, 72, 75], bass: 53 }, // Borrowed minor IV -> I (bittersweet magic!)
    "#IVdim7":{ notes: [66, 69, 72, 75], bass: 54 }, // Chromatic jazz/anime passing diminished
    V:       { notes: [67, 71, 74],     bass: 55 },
    V9:      { notes: [67, 71, 74, 69], bass: 55 },
    Vsus4:   { notes: [67, 72, 74],     bass: 55 },
    vi:      { notes: [57, 60, 64],     bass: 45 },
    vim7:    { notes: [57, 60, 64, 67], bass: 45 },
    VI7:     { notes: [57, 61, 64, 67], bass: 45 }, // Secondary dominant -> ii (City-Pop/Jazz turnaround)
    bVI:     { notes: [68, 72, 75],     bass: 44 }, // Borrowed Mario/JRPG triumphant cadence
    bVII:    { notes: [70, 74, 77],     bass: 46 }, // Borrowed Mixolydian rock/anime lift
  };
  const _MIN_CHORDS = {
    i:       { notes: [57, 60, 64],     bass: 45 },
    im7:     { notes: [57, 60, 64, 67], bass: 45 },
    im9:     { notes: [57, 60, 64, 71], bass: 45 },
    ii0:     { notes: [59, 62, 65, 69], bass: 47 },
    bIII:    { notes: [60, 64, 67],     bass: 48 },
    bIIImaj7:{ notes: [60, 64, 67, 71], bass: 48 },
    iv:      { notes: [62, 65, 69],     bass: 50 },
    ivm7:    { notes: [62, 65, 69, 72], bass: 50 },
    IVmaj:   { notes: [62, 66, 69],     bass: 50 }, // Dorian heroic lift!
    v:       { notes: [64, 67, 71],     bass: 52 },
    V:       { notes: [64, 68, 71],     bass: 52 },
    V7:      { notes: [64, 68, 71, 74], bass: 52 },
    bVI:     { notes: [65, 69, 72],     bass: 53 },
    bVImaj7: { notes: [65, 69, 72, 76], bass: 53 },
    bVII:    { notes: [67, 71, 74],     bass: 55 },
  };

  function _pickRand(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }
  function _buildNotesInRange(pcs, lo, hi) {
    const out = [];
    for (let m = lo; m <= hi; m++) {
      if (pcs.has(((m % 12) + 12) % 12)) out.push(m);
    }
    return out;
  }
  function _nearestInList(list, target, avoidMidi = -1) {
    if (!list.length) return Math.round(target);
    let best = list[0], bestD = 999;
    for (const m of list) {
      let d = Math.abs(m - target);
      if (m === avoidMidi) d += 1.35;
      if (d < bestD) { bestD = d; best = m; }
    }
    return best;
  }

  // Convert 16th-note grid position within a bar to real time offset (applying Swing!)
  function _swingOffsetSec(step16, step16Sec, swing, timeSig) {
    let t = step16 * step16Sec;
    if (timeSig === "4/4" && swing > 0.01) {
      // Classic 8th-note jazz/City-Pop swing: delay every offbeat 8th (steps 2, 6, 10, 14)
      if (step16 % 4 === 2) t += swing * (step16Sec * 2);
      else if (step16 % 4 === 3) t += swing * step16Sec;
    }
    return t;
  }

  /* ---------- Dynamic Multi-Meter Stereo Backing Renderer (Plays Both Local v3 & AI Scores!) ---------- */
  function schedV3BackingBar(ac, dest, noiseBuf, barStartAt, barObj, ctx) {
    if (!ac || !dest || !barObj) return;
    const bpm = Math.max(58, Math.min(208, Number(ctx.bpm) || 120));
    const beatSec = 60 / bpm;
    const step16Sec = beatSec / 4;
    const step8Sec = beatSec / 2;
    const timeSig = ctx.timeSig || "4/4";
    const swing = Number(ctx.swing || 0);
    const rawProdKey = ctx.producerKey || "mitchie_m";
    const producerKey = rawProdKey === "piano_rock" ? "wowaka" : rawProdKey;
    const pp = PRODUCERS[producerKey] || PRODUCERS.mitchie_m;
    const bk = pp.backing || "pop";
    const texture = barObj.texture || (barObj.section === "chorus" ? "full" : (barObj.section === "intro" || barObj.section === "outro" ? "sparse" : "groove"));
    const isChorus = barObj.section === "chorus";
    const isBreakdown = texture === "breakdown" || barObj.section === "pre";
    const isSparse = texture === "sparse";
    const isFill = Boolean(barObj.isFill || texture === "fill");
    const padVol = Number(ctx.padVol || 0.042);

    const ch1 = (barObj.chord && barObj.chord.length) ? barObj.chord : [60, 64, 67];
    const bs1 = Number(barObj.bass || (ch1[0] - 12));
    const ch2 = (barObj.halfChord && barObj.halfChord.length) ? barObj.halfChord : ch1;
    const bs2 = Number(barObj.halfBass || bs1);
    const nextBs = Number(barObj.nextBass || bs2);
    const vScale = isSparse ? 0.62 : (isChorus ? 1.0 : (isBreakdown ? 0.78 : 0.84));
    const compInst = (bk === "ballad" && swing > 0.08) ? "rhodes" : null;

    const playCompChord = (at, chordNotes, dur, gain, bright, pan) => {
      for (const m of chordNotes.slice(0, 4)) {
        if (compInst === "rhodes") schedLeadInstrumentNote(ac, dest, at, m, dur, "rhodes", gain * 3.1, pan);
        else _schedPianoNote(ac, dest, at, m, dur, gain, bright, pan);
      }
    };

    // Stereo string pad swelling on Chorus, Bridge, or Pre-Chorus Breakdown
    if ((isChorus || isBreakdown || barObj.section === "bridge") && padVol > 0) {
      const halfDur = (barObj.dur || (beatSec * 4)) * 0.5;
      if (ch2 !== ch1) {
        _schedPadChord(ac, dest, barStartAt, ch1, halfDur * 0.98, padVol * (isChorus ? 1.0 : 0.82));
        _schedPadChord(ac, dest, barStartAt + halfDur, ch2, halfDur * 0.98, padVol * (isChorus ? 1.0 : 0.82));
      } else {
        _schedPadChord(ac, dest, barStartAt, ch1, (barObj.dur || beatSec * 4) * 0.98, padVol * (isChorus ? 1.0 : 0.82));
      }
    }

    // ---- Meter 1: 3/4 Waltz (Oom - Pah - Pah + flowing harp/piano arpeggios) ----
    if (timeSig === "3/4") {
      // Beat 1: warm low bass; Beats 2 & 3: gentle left-panned chord comping
      _schedBass(ac, dest, barStartAt, bs1, beatSec * 2.4, false, 0.16 * vScale);
      if (!isSparse) {
        playCompChord(barStartAt + beatSec, ch1, beatSec * 0.85, 0.055 * vScale, 2100, -0.26);
        playCompChord(barStartAt + beatSec * 2, ch2, beatSec * 0.85, 0.050 * vScale, 1950, -0.26);
      }
      // Flowing 6 eighth-note right-panned arpeggio
      for (let e = 0; e < 6; e++) {
        if (isSparse && e % 2 === 1) continue;
        const cNow = e >= 4 ? ch2 : ch1;
        const note = cNow[e % cNow.length] + (e >= 3 ? 12 : 0);
        _schedPianoNote(ac, dest, barStartAt + e * step8Sec, note, step8Sec * 1.45, 0.044 * vScale, 2500, 0.28);
      }
      if (!isSparse && !isBreakdown) {
        _schedKick(ac, dest, barStartAt, 0.20 * vScale);
        _schedHat(ac, dest, noiseBuf, barStartAt + beatSec, false, 0.032 * vScale);
        _schedHat(ac, dest, noiseBuf, barStartAt + beatSec * 2, isChorus, 0.038 * vScale);
      }
      if (isFill) {
        _schedSnare(ac, dest, noiseBuf, barStartAt + beatSec * 2, 0.10);
        _schedSnare(ac, dest, noiseBuf, barStartAt + beatSec * 2.5, 0.13);
      }
      return;
    }

    // ---- Meter 2: 6/8 Compound Epic (2 dotted-quarter pulses = 6 flowing eighths!) ----
    if (timeSig === "6/8") {
      // Rolling 6 eighth-note harp/piano arpeggio (0,1,2,3,4,5)
      for (let e = 0; e < 6; e++) {
        const cNow = e >= 3 ? ch2 : ch1;
        const idxMap = [0, 1, 2, 1, 2, 0];
        const note = cNow[idxMap[e] % cNow.length] + (e >= 3 ? 12 : 0);
        _schedPianoNote(ac, dest, barStartAt + e * step8Sec, note, step8Sec * 1.35, (e === 0 || e === 3 ? 0.056 : 0.042) * vScale, isChorus ? 3200 : 2400, 0.28);
      }
      // Compound bass on dotted-quarter pulses 0 and 3 (+ walking pickup on 5)
      _schedBass(ac, dest, barStartAt, bs1, step8Sec * 2.8, isChorus && bk === "rock", 0.16 * vScale);
      _schedBass(ac, dest, barStartAt + step8Sec * 3, bs2, step8Sec * 2.4, isChorus && bk === "rock", 0.145 * vScale);
      if (!isSparse) {
        playCompChord(barStartAt, ch1, step8Sec * 2.6, 0.052 * vScale, 2500, -0.28);
        playCompChord(barStartAt + step8Sec * 3, ch2, step8Sec * 2.6, 0.048 * vScale, 2400, -0.28);
      }
      if (!isSparse && !isBreakdown) {
        _schedKick(ac, dest, barStartAt, 0.28 * vScale);
        if (isChorus) _schedKick(ac, dest, barStartAt + step8Sec * 2, 0.18 * vScale);
        _schedSnare(ac, dest, noiseBuf, barStartAt + step8Sec * 3, 0.14 * vScale);
        for (let e = 0; e < 6; e++) {
          _schedHat(ac, dest, noiseBuf, barStartAt + e * step8Sec, e === 0 || e === 3, (e === 0 || e === 3 ? 0.05 : 0.028) * vScale);
        }
      }
      if (isFill || isBreakdown) {
        _schedSnare(ac, dest, noiseBuf, barStartAt + step8Sec * 4, 0.11);
        _schedSnare(ac, dest, noiseBuf, barStartAt + step8Sec * 5, 0.14);
        _schedSnare(ac, dest, noiseBuf, barStartAt + step8Sec * 5.5, 0.16);
      }
      return;
    }

    // ---- Meter 3: 4/4 Straight OR 4/4 Swing (with Half-Bar Chords, Breakdown & Walking Bass!) ----
    const at16 = (s) => barStartAt + _swingOffsetSec(s, step16Sec, swing, "4/4");

    // 1. Left-panned Chord Comping (adapts to sparse / breakdown / swing / rock / pop)
    if (isSparse) {
      playCompChord(at16(0), ch1, beatSec * 2.1, 0.048, 1750, -0.24);
      if (ch2 !== ch1) playCompChord(at16(8), ch2, beatSec * 1.9, 0.046, 1700, -0.24);
    } else if (isBreakdown) {
      // Pre-Chorus suspended airy comping (no kick, rising tension!)
      playCompChord(at16(0), ch1, beatSec * 1.8, 0.056, 2200, -0.26);
      playCompChord(at16(8), ch2, beatSec * 1.8, 0.060, 2600, -0.26);
    } else if (swing > 0.08) {
      // Jazzy / City-Pop syncopated comping on 1, 2-and, 3, 4-and
      playCompChord(at16(0), ch1, beatSec * 1.35, 0.054 * vScale, 1850, -0.28);
      playCompChord(at16(6), ch1, beatSec * 0.75, 0.040 * vScale, 1700, -0.28);
      playCompChord(at16(8), ch2, beatSec * 1.35, 0.052 * vScale, 1900, -0.28);
      if (isChorus) playCompChord(at16(14), ch2, beatSec * 0.55, 0.042 * vScale, 2000, -0.28);
    } else if (bk === "rock" || bk === "piano_rock") {
      const hits = isChorus ? [0, 6, 8, 12] : [0, 8];
      for (const s of hits) {
        const cNow = s >= 8 ? ch2 : ch1;
        playCompChord(at16(s), cNow, beatSec * (isChorus ? 0.75 : 1.5), 0.062 * vScale, isChorus ? 3400 : 2400, -0.28);
      }
    } else {
      playCompChord(at16(0), ch1, beatSec * 1.65, 0.058 * vScale, isChorus ? 3000 : 2200, -0.26);
      playCompChord(at16(8), ch2, beatSec * 1.65, 0.056 * vScale, isChorus ? 3000 : 2200, -0.26);
      if (isChorus && bk !== "ballad") playCompChord(at16(6), ch1, beatSec * 0.65, 0.042, 2800, -0.26);
    }

    // 2. Right-panned Sparkle Arpeggio (gives width without muddying lead!)
    const arpSteps = isSparse ? [0, 4, 8, 12] : (isChorus ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 4, 6, 8, 12, 14]);
    for (let ai = 0; ai < arpSteps.length; ai++) {
      const s = arpSteps[ai];
      const cNow = s >= 8 ? ch2 : ch1;
      const note = cNow[ai % cNow.length] + (s >= 8 ? 12 : 0);
      _schedPianoNote(ac, dest, at16(s), note, step8Sec * (isChorus ? 0.85 : 1.25), 0.042 * vScale, isChorus ? 3400 : 2500, 0.30);
    }

    // 3. Musical Bassline (Walking / Chromatic Approach to Next Bar!)
    const punchyBass = isChorus && (bk === "rock" || bk === "piano_rock" || bk === "electro" || bk === "future");
    if (isSparse) {
      _schedBass(ac, dest, at16(0), bs1, beatSec * 3.2, false, 0.13);
    } else if (swing > 0.08) {
      // Smooth Walking Bass on beats 1, 2, 3, 4 leading into nextBs!
      const walk2 = bs1 + (bs2 >= bs1 ? 4 : -2);
      const walk4 = nextBs > bs2 ? nextBs - 1 : nextBs + 1;
      _schedBass(ac, dest, at16(0),  bs1,   beatSec * 0.92, false, 0.15 * vScale);
      _schedBass(ac, dest, at16(4),  walk2, beatSec * 0.88, false, 0.13 * vScale);
      _schedBass(ac, dest, at16(8),  bs2,   beatSec * 0.92, false, 0.15 * vScale);
      _schedBass(ac, dest, at16(12), walk4, beatSec * 0.88, false, 0.135 * vScale);
    } else if (punchyBass) {
      for (let e = 0; e < 8; e++) {
        const bNow = e >= 4 ? bs2 : bs1;
        const note = e === 7 ? (nextBs > bNow ? nextBs - 1 : bNow + 7) : (e % 2 === 1 && bk === "future" ? bNow + 12 : bNow);
        _schedBass(ac, dest, at16(e * 2), note, step8Sec * 0.84, true, 0.145 * vScale);
      }
    } else {
      _schedBass(ac, dest, at16(0), bs1, beatSec * 1.75, false, 0.15 * vScale);
      _schedBass(ac, dest, at16(8), bs2, beatSec * 1.45, false, 0.145 * vScale);
      if (isChorus) _schedBass(ac, dest, at16(14), nextBs > bs2 ? nextBs - 1 : bs2 + 7, step8Sec * 0.9, false, 0.12);
    }

    // 4. Dynamic Drums (Sparse = silent; Breakdown = kick dropout + rising snare roll!; Chorus = full groove + fills!)
    if (isSparse) return;
    if (isBreakdown) {
      // Exciting Pre-Chorus dropout & crescendo snare build on last bar!
      _schedHat(ac, dest, noiseBuf, at16(0), false, 0.036);
      _schedHat(ac, dest, noiseBuf, at16(4), false, 0.042);
      _schedHat(ac, dest, noiseBuf, at16(8), false, 0.048);
      if (isFill) {
        for (let k = 0; k < 6; k++) {
          _schedSnare(ac, dest, noiseBuf, at16(8 + k) + (k >= 4 ? step16Sec * 0.5 : 0), 0.075 + k * 0.022);
        }
      } else {
        _schedSnare(ac, dest, noiseBuf, at16(12), 0.10);
      }
      return;
    }

    // Standard Groove / Chorus Drums
    if (bk === "electro" || bk === "future") {
      for (const ks of (isChorus ? [0, 4, 8, 12] : [0, 8])) _schedKick(ac, dest, at16(ks), 0.29 * vScale);
    } else if (bk === "rock" || bk === "piano_rock") {
      for (const ks of (isChorus ? [0, 6, 8, 12] : [0, 8, 10])) _schedKick(ac, dest, at16(ks), 0.28 * vScale);
    } else {
      for (const ks of (isChorus ? [0, 8, 10] : [0, 8])) _schedKick(ac, dest, at16(ks), 0.24 * vScale);
    }
    if (!isFill) {
      _schedSnare(ac, dest, noiseBuf, at16(4), (bk === "ballad" ? 0.085 : 0.14) * vScale);
      _schedSnare(ac, dest, noiseBuf, at16(12), (bk === "ballad" ? 0.090 : 0.145) * vScale);
    } else {
      // Crisp 16th-note end-of-section Drum Fill!
      _schedSnare(ac, dest, noiseBuf, at16(4), 0.13 * vScale);
      _schedSnare(ac, dest, noiseBuf, at16(11), 0.10 * vScale);
      _schedSnare(ac, dest, noiseBuf, at16(12), 0.13 * vScale);
      _schedSnare(ac, dest, noiseBuf, at16(14), 0.15 * vScale);
      _schedSnare(ac, dest, noiseBuf, at16(15), 0.17 * vScale);
    }
    if (swing > 0.08) {
      // Classic swing ride/hat pattern (1, 2, 2-and, 3, 4, 4-and)
      for (const hs of [0, 4, 6, 8, 12, 14]) {
        _schedHat(ac, dest, noiseBuf, at16(hs), hs === 6 || hs === 14, (hs % 4 === 0 ? 0.044 : 0.032) * vScale);
      }
    } else {
      for (let e = 0; e < 8; e++) {
        if (!isChorus && bk === "ballad" && e % 2 === 1) continue;
        _schedHat(ac, dest, noiseBuf, at16(e * 2), isChorus && e === 7, (e % 2 === 1 ? 0.048 : 0.028) * vScale);
      }
    }
  }

  /* ---------- Liberated v3 Local Generative Composer ---------- */
  const COMPOSE_STYLES = {
    anime: {
      id: "anime",
      label: "🎹 日系动漫",
      titles: ["星河物语", "晴空回响", "青春疾走", "夏日告白", "苍穹序曲", "流光约定"],
      personas: [
        { sub: "疾走切分", mode: "major", timeSig: "4/4", swing: 0, bpmMin: 138, bpmMax: 154, leadInsts: ["piano", "synth"], counterInst: "musicbox", prod: "wowaka", padVol: 0.042, hooks: ["synco_repeat", "run16_sparkle", "pickup_climb"] },
        { sub: "王道剧场", mode: "major", timeSig: "4/4", swing: 0, bpmMin: 126, bpmMax: 140, leadInsts: ["piano", "violin"], counterInst: "flute", prod: "mitchie_m", padVol: 0.046, hooks: ["leap_hook", "pickup_climb", "synco_repeat"] },
      ],
      transposes: [-3, -2, 0, 2, 4, 5],
    },
    shinkai: {
      id: "shinkai",
      label: "🌸 治愈新海诚",
      titles: ["樱色微风", "云端之信", "黄昏微光", "雨后晴空", "星尘来信", "遥远夏末"],
      personas: [
        { sub: "抒情钢琴", mode: "major", timeSig: "4/4", swing: 0, bpmMin: 96, bpmMax: 114, leadInsts: ["piano", "musicbox"], counterInst: "flute", prod: "40mp", padVol: 0.052, hooks: ["sparse_breathe", "leap_hook", "pickup_climb"] },
        { sub: "3/4 圆舞曲", mode: "major", timeSig: "3/4", swing: 0, bpmMin: 112, bpmMax: 132, leadInsts: ["piano", "flute", "musicbox"], counterInst: "violin", prod: "40mp", padVol: 0.048, hooks: ["leap_hook", "sparse_breathe"] },
      ],
      transposes: [-5, -3, 0, 2, 5],
    },
    future: {
      id: "future",
      label: "💎 透明电音",
      titles: ["霓虹星屑", "透明电波", "银河脉冲", "水晶天际", "光年共振", "星云航线"],
      personas: [
        { sub: "水晶电音", mode: "major", timeSig: "4/4", swing: 0, bpmMin: 124, bpmMax: 138, leadInsts: ["musicbox", "synth", "piano"], counterInst: "musicbox", prod: "kz", padVol: 0.048, hooks: ["synco_repeat", "run16_sparkle", "leap_hook"] },
        { sub: "律动电子", mode: "major", timeSig: "4/4", swing: 0.12, bpmMin: 118, bpmMax: 128, leadInsts: ["rhodes", "synth"], counterInst: "musicbox", prod: "deco27", padVol: 0.044, hooks: ["synco_repeat", "pickup_climb"] },
      ],
      transposes: [-4, -2, 0, 3, 5],
    },
    jrpg: {
      id: "jrpg",
      label: "⚔️ JRPG 冒险",
      titles: ["苍炎圣歌", "王城远征", "星刃决意", "风之彼端", "绯红幻想", "古堡挽歌"],
      personas: [
        { sub: "6/8 史诗远征", mode: "minor", timeSig: "6/8", swing: 0, bpmMin: 108, bpmMax: 126, leadInsts: ["violin", "flute", "piano"], counterInst: "piano", prod: "ryo", padVol: 0.050, hooks: ["leap_hook", "pickup_climb"] },
        { sub: "巴洛克 Boss", mode: "minor", timeSig: "4/4", swing: 0, bpmMin: 142, bpmMax: 158, leadInsts: ["harpsichord", "violin"], counterInst: "piano", prod: "ryo", padVol: 0.044, hooks: ["run16_sparkle", "synco_repeat"] },
      ],
      transposes: [-3, -2, 0, 2, 3, 5],
    },
    lofi: {
      id: "lofi",
      label: "🌙 深夜爵士",
      titles: ["午夜霓虹", "雨夜电台", "星夜咖啡馆", "城市漫步", "霓虹余温", "涩谷微醺"],
      personas: [
        { sub: "摇摆爵士电钢", mode: "major", timeSig: "4/4", swing: 0.24, bpmMin: 88, bpmMax: 106, leadInsts: ["rhodes", "guitar"], counterInst: "flute", prod: "40mp", padVol: 0.044, hooks: ["sparse_breathe", "synco_repeat", "pickup_climb"] },
        { sub: "都会微风", mode: "major", timeSig: "4/4", swing: 0.18, bpmMin: 104, bpmMax: 118, leadInsts: ["rhodes", "piano"], counterInst: "guitar", prod: "mitchie_m", padVol: 0.042, hooks: ["synco_repeat", "run16_sparkle"] },
      ],
      transposes: [-4, -2, 0, 3, 5],
    },
    town: {
      id: "town",
      label: "🕹 游戏城镇",
      titles: ["晨曦村落", "风车小镇", "勇者旅馆", "晴朗港湾", "碧草微风", "秘境森林"],
      personas: [
        { sub: "木笛凯尔特", mode: "pentatonic", timeSig: "6/8", swing: 0, bpmMin: 104, bpmMax: 120, leadInsts: ["flute", "guitar", "musicbox"], counterInst: "musicbox", prod: "mitchie_m", padVol: 0.036, hooks: ["leap_hook", "pickup_climb"] },
        { sub: "明快村庄", mode: "pentatonic", timeSig: "4/4", swing: 0.15, bpmMin: 116, bpmMax: 132, leadInsts: ["musicbox", "guitar", "flute"], counterInst: "piano", prod: "mitchie_m", padVol: 0.034, hooks: ["synco_repeat", "sparse_breathe"] },
      ],
      transposes: [-2, 0, 2, 5, 7],
    },
  };

  let _lastComposedStyleId = "";
  let _lastComposedFormId = "";
  let _composeSeq = 0;

  // Dynamic Functional Harmony Progression Generator (breaks fixed 2-progression sameness!)
  function _generateSectionChords(mode, secKind, numBars, allowBorrowed) {
    const isMin = mode === "minor";
    // Rich functional transition graph (Tonic <-> Predominant <-> Dominant + Color Borrowed Chords!)
    const majGraph = {
      Imaj7:  ["V", "vim7", "IVmaj7", "iiim7", "III7", "iim7"],
      I:      ["V", "vi", "IV", "ii", "III7", "bVII"],
      iim7:   ["V9", "V", "iiim7", "IVmaj7"],
      ii:     ["V", "V9", "IV"],
      iiim7:  ["vim7", "IVmaj7", "VI7"],
      iii:    ["vi", "IV", "VI7"],
      III7:   ["vim7", "vi", "IVmaj7"],
      IVmaj7: ["V", "V9", "iiim7", "ivm7", "Imaj7", "#IVdim7"],
      IV:     ["V", "I", "ivm7", "ii", "iii", "#IVdim7"],
      ivm7:   ["Imaj7", "I", "iiim7"],
      "#IVdim7": ["V", "V9", "Imaj7"],
      V:      ["Imaj7", "vim7", "iiim7", "IVmaj7"],
      V9:     ["Imaj7", "vim7", "IVmaj7"],
      vim7:   ["IVmaj7", "iim7", "V", "iiim7", "bVI"],
      vi:     ["IV", "ii", "V", "III7"],
      VI7:    ["iim7", "ii"],
      bVI:    ["bVII", "V"],
      bVII:   ["I", "Imaj7", "IV"],
    };
    const minGraph = {
      i:       ["bVII", "bVI", "iv", "bIII", "V7"],
      im7:     ["bVII", "bVImaj7", "ivm7", "bIIImaj7", "V7"],
      bIII:    ["bVI", "bVII", "iv", "i"],
      bIIImaj7:["bVImaj7", "bVII", "ivm7"],
      iv:      ["bVII", "V", "V7", "bVI", "i"],
      ivm7:    ["bVII", "V7", "bVImaj7"],
      IVmaj:   ["bVI", "bVII", "i"],
      v:       ["bVI", "iv", "i"],
      V:       ["i", "bVI"],
      V7:      ["i", "im7", "bVImaj7"],
      bVI:     ["bVII", "V7", "iv", "bIII"],
      bVImaj7: ["bVII", "V7", "ivm7"],
      bVII:    ["i", "bIII", "bVI", "V"],
    };
    const graph = isMin ? minGraph : majGraph;
    const isRich = mode === "major" && Math.random() < 0.72;
    const starts = isMin
      ? (secKind === "chorus" ? ["bVI", "bVImaj7", "i"] : (secKind === "bridge" ? ["iv", "bIII", "IVmaj"] : ["i", "im7"]))
      : (secKind === "chorus"
        ? (isRich ? ["IVmaj7", "Imaj7", "vim7"] : ["IV", "I", "vi"])
        : (secKind === "bridge" ? ["iim7", "ivm7", "bVI", "vi"] : (isRich ? ["Imaj7", "iim7", "IVmaj7", "vim7"] : ["I", "vi", "IV"])));

    const out = [];
    let cur = _pickRand(starts);
    for (let b = 0; b < numBars; b++) {
      // Force strong cadence on final 2 bars of a section!
      if (b === numBars - 2) {
        if (secKind === "pre") cur = isMin ? "bVI" : (isRich ? "IVmaj7" : "IV");
        else if (secKind === "chorus") cur = isMin ? "bVII" : (Math.random() < 0.25 && allowBorrowed ? "ivm7" : (isRich ? "V9" : "V"));
        else if (secKind === "bridge") cur = isMin ? "bVI" : (allowBorrowed ? "bVI" : "iim7");
      } else if (b === numBars - 1) {
        if (secKind === "pre" || secKind === "bridge") cur = isMin ? "V7" : (Math.random() < 0.35 && allowBorrowed ? "bVII" : "V");
        else if (secKind === "chorus" || secKind === "outro") cur = isMin ? "i" : (isRich ? "Imaj7" : "I");
        else cur = isMin ? (Math.random() < 0.5 ? "V7" : "bVII") : "V";
      } else if (b > 0) {
        let nexts = (graph[cur] || (isMin ? ["i", "bVI", "bVII"] : ["I", "IV", "V"]));
        if (!allowBorrowed) nexts = nexts.filter((s) => !["III7", "ivm7", "#IVdim7", "VI7", "bVI", "bVII", "IVmaj"].includes(s));
        // Avoid repeating same root back-to-back unless deliberate
        const diff = nexts.filter((s) => s !== cur);
        cur = _pickRand(diff.length ? diff : nexts);
      }
      // Optional exciting half-bar turnaround on bar 3 or bar 7!
      let halfSym = null;
      if (b === numBars - 1 && (secKind === "verse" || secKind === "intro") && Math.random() < 0.55) {
        halfSym = isMin ? "V7" : "V";
        cur = isMin ? "bVI" : (isRich ? "iim7" : "IV");
      } else if (b === 3 && numBars >= 8 && Math.random() < 0.45) {
        halfSym = isMin ? "V" : (allowBorrowed && Math.random() < 0.4 ? "III7" : "V");
      }
      out.push({ sym: cur, halfSym });
    }
    return out;
  }

  // Generate a unique 16th-note Phrase Event Skeleton (breaks rigid 2+2 [0..12] symmetry!)
  function _buildSectionEvents(barsArr, sec, persona, transpose, hookType, seedIntervals, prevMidiRef) {
    const isMin = persona.mode === "minor";
    const isPenta = persona.mode === "pentatonic";
    const timeSig = persona.timeSig;
    const spb = timeSig === "4/4" ? 16 : 12; // 16ths per bar
    const swing = persona.swing || 0;
    const modShift = sec.modulate || 0;
    const tonicBase = (isMin ? 57 : 60) + transpose + modShift;
    const tonicPc = ((tonicBase % 12) + 12) % 12;
    const scaleOff = isMin ? [0, 2, 3, 5, 7, 8, 10] : (isPenta ? [0, 2, 4, 7, 9] : [0, 2, 4, 5, 7, 9, 11]);
    const scalePcs = new Set(scaleOff.map((o) => (tonicPc + o) % 12));

    const isChorus = sec.name === "chorus";
    const isBridge = sec.name === "bridge";
    const isSparse = sec.name === "intro" || sec.name === "outro" || hookType === "sparse_breathe";
    const lo = tonicBase + (isChorus ? 12 : (isBridge ? 10 : 8));
    const hi = tonicBase + (isChorus ? 29 : (isBridge ? 26 : 23));

    const getChordAt = (barObj, stepInBar) => (stepInBar >= spb / 2 && barObj.halfChord) ? barObj.halfChord : barObj.chord;
    const chordTonesAt = (barObj, stepInBar) => {
      const c = getChordAt(barObj, stepInBar);
      const pcs = new Set(c.map((m) => ((m % 12) + 12) % 12));
      return _buildNotesInRange(pcs, lo, hi);
    };
    const safeScaleAt = (barObj, stepInBar) => {
      const c = getChordAt(barObj, stepInBar);
      const cPcs = new Set(c.map((m) => ((m % 12) + 12) % 12));
      const safe = new Set(cPcs);
      for (const pc of scalePcs) {
        if (!cPcs.has((pc + 11) % 12)) safe.add(pc); // Zero harsh avoid-note minor-2nd clashes!
      }
      return _buildNotesInRange(safe, lo, hi);
    };

    // Choose an ASYMMETRICAL phrase grouping plan for this section! (Not always 2+2+2+2!)
    const nBars = barsArr.length;
    const planOptions = nBars === 4
      ? [[1, 1, 2], [2, 2], [3, 1], [4]]
      : [[1, 1, 2, 2, 2], [2, 2, 1, 1, 2], [3, 1, 2, 2], [2, 2, 4], [1, 1, 2, 3, 1]];
    const phraseLens = _pickRand(planOptions);

    // Build 16th-note onset pattern for a phrase of `pBars` bars according to `hookType` & meter!
    const makePhraseSlots = (pBars, phraseIdx, isLastPhrase) => {
      const total16 = pBars * spb;
      const slots = []; // { step, dur16, isHook, isAnacrusis, isStrong, div }

      // Optional across-the-barline Anacrusis (pickup) starting 2-4 sixteenths before phrase beat 1!
      const usePickup = (hookType === "pickup_climb" || Math.random() < 0.34) && phraseIdx > 0;
      if (usePickup && !isSparse) {
        slots.push({ step: -4, dur16: 2, isAnacrusis: true, isStrong: false, div: 8 });
        slots.push({ step: -2, dur16: 2, isAnacrusis: true, isStrong: false, div: 8 });
      }

      // Rhythmic cell generator per bar (true 16th-note, dotted, syncopated, 3/4, 6/8 & breathing rests!)
      let cursor = 0;
      // Sometimes start slightly AFTER beat 1 (beat 1.5 or beat 2 syncopated entry — breaks metronome predictability!)
      if (!usePickup && phraseIdx % 2 === 1 && timeSig === "4/4" && Math.random() < 0.36) {
        cursor = Math.random() < 0.5 ? 2 : 4;
      }

      const endGuard = isLastPhrase ? Math.max(4, total16 - (timeSig === "4/4" ? 6 : 4)) : total16 - 2;
      let noteIdx = 0;
      while (cursor < endGuard) {
        const inBar = ((cursor % spb) + spb) % spb;
        const isBeat = timeSig === "6/8" ? (inBar === 0 || inBar === 6) : (inBar % 4 === 0);
        const isEighth = inBar % 2 === 0;
        let dur16 = 4;

        if (isSparse) {
          dur16 = _pickRand(timeSig === "4/4" ? [4, 6, 8, 6] : [4, 6, 6]);
        } else if (hookType === "run16_sparkle" && noteIdx % 4 === 1 && timeSig === "4/4" && cursor + 4 <= endGuard) {
          // Crisp 3-note 16th-note flourish leading directly into the next strong beat!
          slots.push({ step: cursor,     dur16: 1, isStrong: false, div: 16 });
          slots.push({ step: cursor + 1, dur16: 1, isStrong: false, div: 16 });
          slots.push({ step: cursor + 2, dur16: 2, isStrong: false, div: 8 });
          cursor += 4;
          noteIdx += 3;
          continue;
        } else if (hookType === "synco_repeat" && timeSig === "4/4") {
          dur16 = _pickRand([2, 2, 3, 3, 4, 6]);
        } else if (timeSig === "3/4") {
          dur16 = _pickRand([2, 4, 4, 6]);
        } else if (timeSig === "6/8") {
          dur16 = _pickRand([2, 2, 4, 6]);
        } else {
          dur16 = _pickRand(isChorus ? [2, 2, 3, 4, 4, 6] : [2, 4, 4, 6, 8]);
        }

        // Occasionally insert a genuine 2-4 sixteenth breathing REST mid-phrase!
        const insertRest = (!isBeat && noteIdx > 1 && Math.random() < (isSparse ? 0.35 : 0.16));
        const safeDur = Math.min(dur16, total16 - cursor);
        slots.push({
          step: cursor,
          dur16: insertRest ? Math.max(2, safeDur - 2) : safeDur,
          isStrong: isBeat || safeDur >= 6,
          isDownbeat: inBar === 0,
          div: isBeat ? 4 : (isEighth ? 8 : (timeSig === "6/8" ? 12 : 16)),
        });
        cursor += safeDur + (insertRest ? 2 : 0);
        noteIdx += 1;
      }

      // Final phrase landing note (breathing hold OR clean resolve!)
      if (cursor < total16 - 1) {
        const rem = total16 - cursor;
        const hold16 = isLastPhrase ? Math.max(4, Math.min(8, rem)) : Math.max(2, Math.min(6, rem - (Math.random() < 0.45 ? 2 : 0)));
        const inBar = ((cursor % spb) + spb) % spb;
        slots.push({
          step: cursor,
          dur16: hold16,
          isStrong: true,
          isLast: true,
          isDownbeat: inBar === 0,
          div: inBar % 4 === 0 ? 4 : 8,
        });
      }
      return slots;
    };

    const events = [];
    let barCursor = 0;
    let curPitch = prevMidiRef.val || Math.round((lo + hi) * 0.48);

    for (let pi = 0; pi < phraseLens.length && barCursor < nBars; pi++) {
      const pBars = Math.min(phraseLens[pi], nBars - barCursor);
      const isLastPhrase = (barCursor + pBars >= nBars);
      const slots = makePhraseSlots(pBars, pi, isLastPhrase);

      // Anchor pitches using the song's unique Seed Hook Intervals (evolved per phrase: transpose / invert / sequence!)
      const invertHook = (isBridge || pi === 2) && Math.random() < 0.45;
      const centerLift = isChorus ? (pi === 1 ? 3.5 : 1.8) : (pi * 0.8);

      for (let si = 0; si < slots.length; si++) {
        const sl = slots[si];
        const absStepInSec = barCursor * spb + sl.step;
        if (absStepInSec < 0 || absStepInSec >= nBars * spb) continue;
        const barLocal = Math.floor(absStepInSec / spb);
        const stepInBar = absStepInSec % spb;
        const barObj = barsArr[barLocal];
        const cTones = chordTonesAt(barObj, stepInBar);
        const sTones = safeScaleAt(barObj, stepInBar);

        let target = curPitch;
        if (sl.isLast && isLastPhrase) {
          // Authentic cadence to Tonic at Chorus/Outro end, Dominant half-cadence at Verse/Pre/Bridge end
          const goalPc = (sec.name === "chorus" || sec.name === "outro") ? tonicPc : (tonicPc + 7) % 12;
          const cad = cTones.filter((m) => (((m % 12) + 12) % 12) === goalPc);
          target = _nearestInList(cad.length ? cad : cTones, tonicBase + (isChorus ? 12 : 12) + (sec.name === "pre" ? 5 : 0));
        } else if (si === 0 && hookType === "leap_hook" && (isChorus || pi === 0)) {
          // Iconic expressive 6th/octave upward leap at phrase opening!
          target = _nearestInList(cTones, Math.min(hi - 2, curPitch + (Math.random() < 0.5 ? 7 : 9)));
        } else if (si < seedIntervals.length) {
          // Apply the song's signature Hook interval sequence (with optional inversion/variation)!
          const iv = (invertHook ? -1 : 1) * seedIntervals[si];
          const pool = sl.isStrong ? cTones : sTones;
          const avoid = (hookType === "synco_repeat" && si < 2) ? -1 : curPitch;
          target = _nearestInList(pool, curPitch + iv + (si === 0 ? centerLift * 0.35 : 0), avoid);
        } else {
          // Smooth voice-leading toward phrase arc & chord tones
          const u = si / Math.max(1, slots.length - 1);
          const arcTarget = ((lo + hi) * 0.48) + centerLift + Math.sin(u * Math.PI) * (isChorus ? 5.5 : 4.2);
          const pool = sl.isStrong ? cTones : sTones;
          const nearby = pool.filter((m) => Math.abs(m - curPitch) <= (sl.isStrong ? 7 : 4));
          target = _nearestInList(nearby.length ? nearby : pool, curPitch * 0.55 + arcTarget * 0.45, curPitch);
        }

        curPitch = target;
        const step16Sec = (60 / persona.bpm) / 4;
        const rawT = barObj.t + _swingOffsetSec(stepInBar, step16Sec, swing, timeSig);
        // Subtle musician humanization (±5ms micro-feel, strictly 0ms on bar 0 beat 0!)
        const hum = (barObj.bar === 0 && stepInBar === 0) ? 0 : ((Math.random() - 0.5) * 0.010);
        const t = Math.max(0, Number((rawT + hum).toFixed(4)));
        const durSec = Math.max(0.08, Number((sl.dur16 * step16Sec * 0.94).toFixed(4)));
        const vel = Number(Math.max(0.50, Math.min(1.0,
          (sl.isDownbeat ? 0.94 : (sl.isStrong ? 0.86 : (sl.div === 16 ? 0.66 : 0.76)))
          + (isChorus ? 0.06 : -0.04)
          + (Math.random() - 0.5) * 0.08
        )).toFixed(2));

        events.push({
          t,
          dur: durSec,
          midi: target,
          vel,
          div: sl.div,
          isStrong: Boolean(sl.isStrong),
          isDownbeat: Boolean(sl.isDownbeat),
          section: sec.name,
          bar: barObj.bar,
        });
      }
      barCursor += pBars;
    }

    prevMidiRef.val = curPitch;
    // Prevent overlapping notes on the same lead voice (trim previous note cleanly)
    events.sort((a, b) => a.t - b.t);
    for (let i = 0; i < events.length - 1; i++) {
      const gap = events[i + 1].t - events[i].t;
      if (gap < 0.04) { events.splice(i + 1, 1); i -= 1; continue; }
      if (events[i].dur > gap * 0.96) events[i].dur = Number(Math.max(0.06, gap * 0.94).toFixed(4));
    }
    return events;
  }

  // Call & Response Counter-Melody Generator (fills melody holds & breathing gaps with stereo answering riffs!)
  function _generateCounterMelody(leadEvents, chordBars, bpm, counterInst) {
    const beatSec = 60 / bpm;
    const out = [];
    if (!leadEvents.length || !chordBars.length) return out;
    const findBar = (t) => {
      for (let i = chordBars.length - 1; i >= 0; i--) {
        if (t >= chordBars[i].t - 0.01) return chordBars[i];
      }
      return chordBars[0];
    };
    for (let i = 0; i < leadEvents.length; i++) {
      const ev = leadEvents[i];
      const nextT = i + 1 < leadEvents.length ? leadEvents[i + 1].t : (ev.t + ev.dur + beatSec * 2);
      const span = nextT - ev.t;
      // Trigger a delicate 2-3 note answering riff whenever the lead holds or rests >= 1.45 beats!
      if (span >= beatSec * 1.45) {
        const startAt = ev.t + beatSec * 0.5;
        const barObj = findBar(startAt);
        const ch = (barObj && barObj.chord) || [60, 64, 67];
        const pcs = new Set(ch.map((m) => ((m % 12) + 12) % 12));
        // Answer in complementary register (slightly above lead if musicbox/flute, slightly below if piano/guitar)
        const answerHi = counterInst === "musicbox" || counterInst === "flute";
        const pool = _buildNotesInRange(pcs, answerHi ? 74 : 58, answerHi ? 90 : 74);
        if (!pool.length) continue;
        const nNotes = span >= beatSec * 2.5 ? 3 : 2;
        const step = beatSec * 0.5;
        let idx = Math.floor(pool.length * 0.5);
        const dir = Math.random() < 0.5 ? 1 : -1;
        for (let k = 0; k < nNotes; k++) {
          const ct = startAt + k * step;
          if (ct + step * 0.45 >= nextT) break;
          idx = Math.max(0, Math.min(pool.length - 1, idx + (k === 0 ? 0 : dir)));
          out.push({
            t: Number(ct.toFixed(4)),
            dur: Number((step * (k === nNotes - 1 ? 1.35 : 0.88)).toFixed(4)),
            midi: pool[idx],
            vel: Number((0.46 + (k === nNotes - 1 ? 0.08 : 0)).toFixed(2)),
            inst: counterInst,
          });
        }
      }
    }
    return out;
  }

  function composeAnimeTrack(styleReq = "random", seqNum = null) {
    const styleKeys = Object.keys(COMPOSE_STYLES);
    let chosenId = styleReq && COMPOSE_STYLES[styleReq] ? styleReq : "";
    if (!chosenId) {
      const pool = styleKeys.filter((k) => k !== _lastComposedStyleId);
      chosenId = _pickRand(pool.length ? pool : styleKeys);
    }
    _lastComposedStyleId = chosenId;
    const st = COMPOSE_STYLES[chosenId];
    const personaBase = _pickRand(st.personas);
    const seq = seqNum != null ? seqNum : (++_composeSeq);
    const bpm = personaBase.bpmMin + Math.floor(Math.random() * (personaBase.bpmMax - personaBase.bpmMin + 1));
    const persona = { ...personaBase, bpm };
    const transpose = _pickRand(st.transposes);
    const tbl = persona.mode === "minor" ? _MIN_CHORDS : _MAJ_CHORDS;

    // Pick a varied Song Form (never repeating the last form back-to-back!)
    const FORMS = persona.timeSig !== "4/4"
      ? [
        { id: "waltz_rondo", label: "主题→插部→华丽再现", parts: [{ name: "intro", bars: 4, tex: "sparse" }, { name: "verse", bars: 8, tex: "groove" }, { name: "chorus", bars: 8, tex: "full" }, { name: "outro", bars: 4, tex: "sparse" }] },
        { id: "epic_journey", label: "主歌→高潮→转调终章", parts: [{ name: "verse", bars: 8, tex: "groove" }, { name: "chorus", bars: 8, tex: "full" }, { name: "bridge", bars: 4, tex: "breakdown" }, { name: "chorus", bars: 8, tex: "full", modulate: 2 }] },
      ]
      : [
        { id: "intro_v_c",  label: "前奏→主歌→双副歌", parts: [{ name: "intro", bars: 4, tex: "sparse" }, { name: "verse", bars: 8, tex: "groove" }, { name: "chorus", bars: 8, tex: "full" }, { name: "chorus", bars: 8, tex: "full" }] },
        { id: "hook_first", label: "副歌开场→抽离→爆发", parts: [{ name: "chorus", bars: 8, tex: "full" }, { name: "verse", bars: 8, tex: "groove" }, { name: "pre", bars: 4, tex: "breakdown" }, { name: "chorus", bars: 8, tex: "full" }] },
        { id: "build_drop", label: "主歌→停鼓蓄力→高潮", parts: [{ name: "verse", bars: 8, tex: "groove" }, { name: "pre", bars: 4, tex: "breakdown" }, { name: "chorus", bars: 8, tex: "full" }, { name: "outro", bars: 4, tex: "sparse" }] },
        { id: "bridge_mod", label: "主歌→副歌→离调桥段→升调终局", parts: [{ name: "verse", bars: 8, tex: "groove" }, { name: "chorus", bars: 8, tex: "full" }, { name: "bridge", bars: 4, tex: "breakdown" }, { name: "chorus", bars: 8, tex: "full", modulate: 2 }] },
      ];
    const formPool = FORMS.filter((f) => f.id !== _lastComposedFormId);
    const form = _pickRand(formPool.length ? formPool : FORMS);
    _lastComposedFormId = form.id;

    const beatSec = 60 / bpm;
    const barBeats = persona.timeSig === "4/4" ? 4 : 3;
    const barSec = beatSec * barBeats;

    // Build dynamic chord timeline across all sections (reusing Chorus harmony cleanly when Chorus returns!)
    const allowBorrowed = persona.mode !== "pentatonic";
    const secChordsCache = {};
    const chordBars = [];
    const sections = [];
    let barIdx = 0;

    for (const part of form.parts) {
      const mod = part.modulate || 0;
      const cacheKey = `${part.name}_${part.bars}`;
      if (!secChordsCache[cacheKey]) {
        secChordsCache[cacheKey] = _generateSectionChords(persona.mode, part.name, part.bars, allowBorrowed);
      }
      const prog = secChordsCache[cacheKey];
      const t0 = Number((barIdx * barSec).toFixed(4));
      const secBars = [];
      for (let i = 0; i < part.bars; i++) {
        const entry = prog[i];
        const def1 = tbl[entry.sym] || tbl.I || tbl.i;
        const def2 = entry.halfSym ? (tbl[entry.halfSym] || def1) : null;
        const bObj = {
          bar: barIdx,
          t: Number((barIdx * barSec).toFixed(4)),
          dur: Number(barSec.toFixed(4)),
          chord: def1.notes.map((n) => n + transpose + mod),
          bass: def1.bass + transpose + mod,
          sym: entry.sym,
          halfChord: def2 ? def2.notes.map((n) => n + transpose + mod) : null,
          halfBass: def2 ? def2.bass + transpose + mod : null,
          section: part.name,
          texture: part.tex,
          isFill: i === part.bars - 1 && (part.name === "verse" || part.name === "pre" || part.name === "bridge" || part.name === "chorus"),
        };
        chordBars.push(bObj);
        secBars.push(bObj);
        barIdx += 1;
      }
      const t1 = Number((barIdx * barSec).toFixed(4));
      const SEC_LABELS = { intro: "前奏", verse: "主歌", pre: "蓄力", chorus: mod ? "终局高潮 🔥" : "副歌 🔥", bridge: "桥段", outro: "尾声" };
      sections.push({ name: part.name, t0, t1, bar0: barIdx - part.bars, bar1: barIdx, modulate: mod, label: SEC_LABELS[part.name] || part.name, bars: secBars });
    }
    for (let i = 0; i < chordBars.length; i++) {
      chordBars[i].nextBass = chordBars[(i + 1) % chordBars.length].bass;
    }

    const duration = Number((barIdx * barSec).toFixed(2));
    const hookType = _pickRand(persona.hooks);
    const defaultLeadInst = _pickRand(persona.leadInsts);
    const counterInst = persona.counterInst || "musicbox";

    // Best-of-8 Liberated Candidate Selection (~3ms): rewards harmony + melodic freshness + rhythmic variety + chorus lift!
    let bestLead = null, bestScore = -1e9;
    for (let cand = 0; cand < 8; cand++) {
      // Unique 4-interval Seed Hook signature per candidate!
      const seedIntervals = [
        _pickRand([-5, -3, -2, 0, 2, 3, 5, 7]),
        _pickRand([-3, -2, -1, 2, 3, 4]),
        _pickRand([-4, -2, 2, 3, 5]),
        _pickRand([-3, -2, -1, 1, 2]),
      ];
      const prevMidiRef = { val: 0 };
      const allEvs = [];
      for (const sec of sections) {
        if (sec.name === "intro" && Math.random() < 0.35) {
          // Occasional pure-instrumental atmospheric intro with sparse bell/piano melody on last 2 bars!
          const tailBars = sec.bars.slice(-2);
          allEvs.push(..._buildSectionEvents(tailBars, sec, persona, transpose, "sparse_breathe", seedIntervals, prevMidiRef));
        } else {
          allEvs.push(..._buildSectionEvents(sec.bars, sec, persona, transpose, hookType, seedIntervals, prevMidiRef));
        }
      }
      // Score harmonic consonance, rhythmic variety, melodic range, and Chorus lift
      let sc = 0, vMax = 0, cMax = 0, loM = 127, hiM = 0, stepOk = 0, prevM = 0, holds = 0;
      const divSet = new Set();
      for (const ev of allEvs) {
        loM = Math.min(loM, ev.midi); hiM = Math.max(hiM, ev.midi);
        if (ev.section === "chorus") cMax = Math.max(cMax, ev.midi);
        else if (ev.section === "verse") vMax = Math.max(vMax, ev.midi);
        if (ev.dur >= beatSec * 1.15) holds += 1;
        divSet.add(ev.div);
        if (ev.isDownbeat) {
          const bObj = chordBars[ev.bar];
          if (bObj) {
            const pcs = new Set(bObj.chord.map((x) => ((x % 12) + 12) % 12));
            sc += pcs.has(((ev.midi % 12) + 12) % 12) ? 3.5 : -6.0;
          }
        }
        if (prevM) {
          const iv = Math.abs(ev.midi - prevM);
          if (iv >= 1 && iv <= 4) stepOk += 1;
          else if (iv > 10) sc -= 2.0;
        }
        prevM = ev.midi;
      }
      const stepRatio = allEvs.length > 1 ? stepOk / (allEvs.length - 1) : 0;
      if (stepRatio >= 0.42 && stepRatio <= 0.84) sc += 20;
      if (hiM - loM >= 11 && hiM - loM <= 22) sc += 14;
      if (cMax >= vMax + 2) sc += 18;
      if (holds >= 6) sc += 10;
      sc += divSet.size * 5; // Reward rhythmic subdivision richness!
      if (sc > bestScore) { bestScore = sc; bestLead = allEvs; }
    }

    const counterEvents = _generateCounterMelody(bestLead, chordBars, bpm, counterInst);
    const tonicBase = (persona.mode === "minor" ? 57 : 60) + transpose;
    const keyLabel = `${_KEY_PC_NAMES[((tonicBase % 12) + 12) % 12]}${persona.mode === "minor" ? "m" : ""}`;
    const titleWord = _pickRand(st.titles);
    const meterBadge = (persona.timeSig !== "4/4" && !persona.sub.includes(persona.timeSig))
      ? `${persona.timeSig} `
      : (persona.swing > 0.1 && !/swing/i.test(persona.sub) ? "Swing " : "");
    const titleFull = `🎲 ${titleWord} · ${meterBadge}${persona.sub} #${seq}`;

    // Strip internal helper `.bars` before building clean serializable v3_score!
    const cleanSections = sections.map(({ bars, ...rest }) => rest);
    const v3Score = {
      schema: "v3_score",
      title: titleFull,
      artist: `${st.label} · ${form.label}`,
      bpm,
      key: keyLabel,
      time_sig: persona.timeSig,
      beats_per_bar: barBeats,
      swing: persona.swing || 0,
      duration,
      bar_count: barIdx,
      is_instrumental: true,
      lead_instrument: defaultLeadInst,
      counter_instrument: counterInst,
      producer_style: persona.prod || "mitchie_m",
      pad_vol: persona.padVol || 0.044,
      form_id: form.id,
      form_label: form.label,
      hook_type: hookType,
      sections: cleanSections,
      chord_bars: chordBars,
      lead_events: bestLead,
      counter_events: counterEvents,
      // Backwards-compatible vocal_notes mirror
      vocal_notes: bestLead.map((e) => ({ time: e.t, dur: e.dur, midi: e.midi, txt: "♪", section: e.section === "chorus" ? "副歌" : "主歌", art: "inst" })),
      source_kind: "generated",
    };

    return {
      id: `gen_${seq}`,
      composed: true,
      styleId: st.id,
      styleLabel: `${meterBadge}${persona.sub}`,
      musicalKey: keyLabel,
      name: `${titleFull} (${bpm} BPM · ${keyLabel})`,
      removable: true,
      bpm,
      speed: Math.round(255 + (bpm - 105) * 2.3),
      duration,
      pureScore: v3Score,
      qualityScore: Math.round(bestScore),
    };
  }

  window.GCVocaloid = {
    PRODUCERS,
    COMPOSE_STYLES,
    composeAnimeTrack,
    schedLeadInstrumentNote,
    schedProducerBackingStep,
    schedV3BackingBar,
    schedMidiEvent,
    parseMidiToScore,
    transcribeAudioToPureScore,
    buildChartFromScore,
  };
})();
