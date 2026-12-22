/* =====================================================================
   GameChronicle · Anime FX, Sound Synth, Gacha, RPG Guild Card,
   3x3 Hall of Fame & Cross-Era Museum Engine
   ===================================================================== */
(function () {
  "use strict";

  const FX_PRESETS = {
    off: {
      fx_preset: "off",
      fx_particles: false,
      fx_particle_density: "low",
      fx_card_holo: false,
      fx_click_sparkle: false,
      fx_confetti: false,
      fx_countup: false,
      fx_sound: false,
    },
    light: {
      fx_preset: "light",
      fx_particles: true,
      fx_particle_density: "medium",
      fx_card_holo: true,
      fx_click_sparkle: true,
      fx_confetti: true,
      fx_countup: true,
      fx_sound: false,
    },
    full: {
      fx_preset: "full",
      fx_particles: true,
      fx_particle_density: "high",
      fx_card_holo: true,
      fx_click_sparkle: true,
      fx_confetti: true,
      fx_countup: true,
      fx_sound: true,
    },
  };

  const fxRuntime = {
    showcaseTab: "hof",
    showcaseFolded: (() => {
      try { return localStorage.getItem("gc_showcase_folded") === "1"; } catch { return false; }
    })(),
    hofPickSlot: 0,
    kpiAnimatedOnce: false,
    audioCtx: null,
    particleRaf: null,
    particleTimer: 0,
    particleScrollPauseUntil: 0,
    windowFocused: true,
    particles: [],
    particleLastTs: 0,
    particleW: window.innerWidth || 1280,
    particleH: window.innerHeight || 720,
    sparklePalette: null,
    confettiRaf: null,
    confettiLastTs: 0,
    confettiPieces: [],
    gachaBusy: false,
    guildData: null,
    guildTab: "profile",
    guildTitleCat: "ALL",
    guildTitleOnlyUnlocked: true,
    guildTitleQuery: "",
    guildAchCat: "ALL",
    guildAiLoading: false,
    guildAiStyleHint: "",
  };

  function _s() {
    return (window.state && window.state.settings) || {};
  }

  function _fxFlag(key, fallback = true) {
    const s = _s();
    return s[key] === undefined ? fallback : Boolean(s[key]);
  }

  function _visGames() {
    const games = (window.state && window.state.games) || [];
    const hideDemos = typeof window.shouldHideDemoGames === "function" ? window.shouldHideDemoGames() : true;
    return games.filter((g) => !hideDemos || typeof window.isDemoOrTrialGame !== "function" || !window.isDemoOrTrialGame(g.name));
  }

  function _isRetroGame(g) {
    if (!g) return false;
    if (g.platform === "模拟器" || g.platform === "掌机实机") return true;
    if (Array.isArray(g.all_platforms) && g.all_platforms.some((p) => p === "模拟器" || p === "掌机实机")) return true;
    if (Array.isArray(g.platform_breakdown) && g.platform_breakdown.some((b) => b && (b.platform === "模拟器" || b.platform === "掌机实机"))) return true;
    return false;
  }

  function _esc(v) {
    return typeof window.esc === "function"
      ? window.esc(v)
      : String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function _fmtH(sec) {
    return (Math.max(0, Number(sec || 0)) / 3600).toFixed(1);
  }

  async function _patchSettings(patch) {
    try {
      const updated = await window.api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (window.state) window.state.settings = updated;
      window.applyAnimeFxConfig(updated);
      return updated;
    } catch (e) {
      if (typeof window.toast === "function") window.toast("保存特效设置失败：" + e.message, true);
      return null;
    }
  }

  /* =====================================================================
     1. WEB AUDIO SYNTH SOUND PACK (Switch Crisp / Anime Bell / 8-bit Retro)
     ===================================================================== */
  async function _getReadyAudioCtx() {
    if (!fxRuntime.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) fxRuntime.audioCtx = new Ctx();
    }
    if (!fxRuntime.audioCtx) return null;
    if (fxRuntime.audioCtx.state === "suspended") {
      try { await fxRuntime.audioCtx.resume(); } catch { }
    }
    return fxRuntime.audioCtx.state === "running" ? fxRuntime.audioCtx : null;
  }

  function _tone(ctx, freq, startOffset, dur, type = "sine", vol = 0.16, endFreq = null) {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(vol, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.025);
  }

  function _bellNote(ctx, freq, startOffset, dur, vol = 0.14) {
    // Shimmering celesta / anime bell: fundamental + soft octave harmonic
    _tone(ctx, freq, startOffset, dur, "sine", vol);
    _tone(ctx, freq * 2, startOffset, dur * 0.65, "sine", vol * 0.32);
  }

  function _filteredNoise(ctx, startOffset, dur, freq = 1400, q = 1.6, vol = 0.08, endFreq = null) {
    const safeDur = Math.max(0.01, Number(dur) || 0.05);
    const safeVol = Math.max(0.0002, Number(vol) || 0.05);
    const safeFreq = Math.max(40, Number(freq) || 1400);
    const sampleRate = ctx.sampleRate || 44100;
    const len = Math.max(256, Math.floor(sampleRate * safeDur));
    const buf = ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.42));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const flt = ctx.createBiquadFilter();
    flt.type = "bandpass";
    const now = ctx.currentTime + Math.max(0, Number(startOffset) || 0);
    flt.frequency.setValueAtTime(safeFreq, now);
    if (endFreq && endFreq > 0) flt.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + safeDur);
    flt.Q.setValueAtTime(Math.max(0.1, Number(q) || 1.6), now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(safeVol, now + Math.min(0.012, safeDur * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + safeDur);
    src.connect(flt);
    flt.connect(gain);
    gain.connect(ctx.destination);
    src.onended = () => {
      try { src.disconnect(); flt.disconnect(); gain.disconnect(); } catch { }
    };
    src.start(now);
    src.stop(now + safeDur + 0.02);
  }

  window.playAnimeSfx = async (kind = "click", force = false, packOverride = "") => {
    if (!force && !_fxFlag("fx_sound", false)) return;
    try {
      const ctx = await _getReadyAudioCtx();
      if (!ctx) return;
      const selEl = document.getElementById("setFxSoundPack");
      const pack = packOverride || _s().fx_sound_pack || (selEl ? selEl.value : "") || "switch";

      if (kind === "transition") {
        // Silky PS5 / Switch screen glide whoosh
        _filteredNoise(ctx, 0, 0.16, 420, 1.4, 0.09, 1380);
        _tone(ctx, 260, 0, 0.12, "sine", 0.06, 420);
        return;
      }
      if (kind === "flip") {
        // Crisp physical box / card flip air flick
        _filteredNoise(ctx, 0, 0.11, 950, 2.2, 0.11, 2100);
        _tone(ctx, 340, 0.01, 0.065, "triangle", 0.09, 620);
        return;
      }
      if (kind === "stamp") {
        // Weighted physical collector stamp thump + crisp ink latch
        _tone(ctx, 135, 0, 0.09, "sine", 0.22, 58);
        _filteredNoise(ctx, 0.008, 0.055, 1650, 1.8, 0.11, 680);
        _tone(ctx, 740, 0.045, 0.12, "triangle", 0.09, 980);
        return;
      }

      if (kind === "click") {
        if (pack === "console") {
          // Warm damped PS5 glass/ceramic tap
          _tone(ctx, 320, 0, 0.045, "sine", 0.14, 190);
          _filteredNoise(ctx, 0, 0.032, 2200, 3.0, 0.06);
        } else if (pack === "anime") {
          _bellNote(ctx, 1174.66, 0, 0.14, 0.12);
          _bellNote(ctx, 1567.98, 0.035, 0.16, 0.09);
        } else if (pack === "retro") {
          _tone(ctx, 880, 0, 0.055, "square", 0.09, 1320);
        } else {
          // Crisp Switch tactile snap
          _tone(ctx, 480, 0, 0.04, "triangle", 0.19, 1080);
          _tone(ctx, 180, 0, 0.028, "sine", 0.14, 95);
        }
      } else if (kind === "nav") {
        if (pack === "console") {
          // Soft airy PS5 menu glide tick
          _tone(ctx, 440, 0, 0.065, "sine", 0.11, 587.33);
          _filteredNoise(ctx, 0, 0.04, 1800, 2.6, 0.045, 2400);
        } else if (pack === "anime") {
          _bellNote(ctx, 880, 0, 0.18, 0.12);
          _bellNote(ctx, 1318.5, 0.06, 0.22, 0.13);
        } else if (pack === "retro") {
          _tone(ctx, 660, 0, 0.06, "square", 0.09);
          _tone(ctx, 990, 0.055, 0.08, "square", 0.09);
        } else {
          _tone(ctx, 520, 0, 0.045, "triangle", 0.18, 760);
          _tone(ctx, 920, 0.04, 0.06, "triangle", 0.15, 1140);
        }
      } else if (kind === "gacha_tick") {
        _tone(ctx, 740, 0, 0.06, pack === "retro" ? "square" : "triangle", 0.14, 1180);
      } else if (kind === "gacha_ssr" || kind === "ach") {
        if (pack === "console") {
          // Resonant PlayStation-inspired glass fifth chord
          [392.0, 587.33, 783.99, 1174.66].forEach((f, idx) =>
            _bellNote(ctx, f, idx * 0.065, 0.42, 0.11)
          );
        } else if (pack === "anime") {
          [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98].forEach((f, idx) =>
            _bellNote(ctx, f, idx * 0.07, 0.34, 0.13)
          );
        } else if (pack === "retro") {
          [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5].forEach((f, idx) =>
            _tone(ctx, f, idx * 0.075, 0.11, "square", 0.1)
          );
        } else {
          // Iconic Switch snap + warm triad chime
          _tone(ctx, 480, 0, 0.04, "triangle", 0.2, 1080);
          [587.33, 880, 1174.66].forEach((f, idx) =>
            _tone(ctx, f, 0.07 + idx * 0.085, 0.26, "triangle", 0.16)
          );
        }
      } else if (kind === "mascot") {
        if (pack === "console") {
          _bellNote(ctx, 587.33, 0, 0.18, 0.10);
          _bellNote(ctx, 880.0, 0.06, 0.24, 0.10);
        } else if (pack === "anime") {
          _bellNote(ctx, 987.77, 0, 0.16, 0.12);
          _bellNote(ctx, 1479.98, 0.07, 0.22, 0.12);
        } else if (pack === "retro") {
          _tone(ctx, 784, 0, 0.06, "square", 0.09);
          _tone(ctx, 1175, 0.06, 0.09, "square", 0.09);
        } else {
          _tone(ctx, 680, 0, 0.06, "triangle", 0.16, 1020);
          _tone(ctx, 1120, 0.055, 0.1, "triangle", 0.14);
        }
      }
    } catch { }
  };

  /* =====================================================================
     2. THEME-REACTIVE AMBIENT PARTICLE ENGINE (Auto-pauses when hidden/gaming)
     ===================================================================== */
  function _shouldParticlesRun() {
    if (document.documentElement.dataset.themeCraft === "1") return false;
    if (!_fxFlag("fx_particles", true)) return false;
    if (document.hidden || !fxRuntime.windowFocused) return false;
    if (window.state && window.state.status && (window.state.status.active_game || window.state.status.active_session_id)) return false;
    return true;
  }

  function _pauseParticlesSoft() {
    if (fxRuntime.particleTimer) {
      clearTimeout(fxRuntime.particleTimer);
      fxRuntime.particleTimer = 0;
    }
    if (fxRuntime.particleRaf) {
      cancelAnimationFrame(fxRuntime.particleRaf);
      fxRuntime.particleRaf = null;
    }
    fxRuntime.particleLastTs = 0;
  }

  function _syncWindowIdleState() {
    const idle = Boolean(document.hidden || !fxRuntime.windowFocused);
    document.documentElement.classList.toggle("gc-window-idle", idle);
    if (document.hidden) {
      _stopConfetti();
      _stopParticles();
    } else if (!fxRuntime.windowFocused) {
      // Soft-pause when window loses focus so petals freeze gently without flickering away
      _pauseParticlesSoft();
    } else {
      _syncParticles(false);
    }
  }

  function _particleCountForDensity() {
    const d = _s().fx_particle_density || "medium";
    if (d === "low") return 18;
    if (d === "high") return 58;
    return 34;
  }

  function _currentParticleStyle() {
    const th = document.documentElement.dataset.theme || ((window.state && window.state.settings && window.state.settings.ui_theme) || "aizome-ukiyoe");
    const mode = document.documentElement.dataset.themeMode || "dark";
    if (th === "sakura-dark" || th === "sakura-anime" || th === "kyoto-sakura") return "sakura";
    if (th === "winter-atelier") return "snow";
    if (th === "botanical-journal") return "botanical";
    if (th === "aizome-ukiyoe") return "goldleaf";
    if (th === "peach-cream") return "peach";
    if (th === "blue-archive") return "starlight";
    if (th === "cyber-neon") return "cyber";
    if (th === "moonlight-violet") return "moon";
    return mode === "light" ? "starlight" : "firefly";
  }

  function _spawnParticle(w, h, style, randomY = true) {
    const base = {
      x: Math.random() * w,
      y: randomY ? Math.random() * h : -20,
      size: 2.5 + Math.random() * 5.5,
      alpha: 0.25 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.025,
      vx: (Math.random() - 0.5) * 0.45,
      vy: 0.35 + Math.random() * 0.85,
      isMeteor: false,
    };
    if (style === "sakura") {
      base.size = 5 + Math.random() * 6;
      base.vx = -0.35 - Math.random() * 0.65;
      base.vy = 0.55 + Math.random() * 0.85;
      base.color = Math.random() > 0.35 ? "#ff9ec8" : "#ffd1e6";
    } else if (style === "snow") {
      base.size = 2.0 + Math.random() * 3.8;
      base.vx = -0.18 - Math.random() * 0.32;
      base.vy = 0.42 + Math.random() * 0.72;
      base.color = Math.random() > 0.25 ? "#e6f0ff" : "#cbdcf7";
      base.alpha = 0.28 + Math.random() * 0.48;
    } else if (style === "botanical") {
      base.size = 2.4 + Math.random() * 4.0;
      base.vx = (Math.random() - 0.5) * 0.28;
      base.vy = -0.16 - Math.random() * 0.36;
      if (!randomY) base.y = h + 12;
      base.color = Math.random() > 0.45 ? "#6ea681" : "#c89b4b";
      base.alpha = 0.22 + Math.random() * 0.36;
    } else if (style === "goldleaf") {
      base.size = 3.2 + Math.random() * 4.4;
      base.vx = (Math.random() - 0.5) * 0.34;
      base.vy = -0.22 - Math.random() * 0.44;
      if (!randomY) base.y = h + 12;
      base.color = Math.random() > 0.3 ? "#e5c171" : "#89bce8";
      base.alpha = 0.24 + Math.random() * 0.42;
    } else if (style === "peach") {
      base.size = 4.5 + Math.random() * 6.5;
      base.vx = (Math.random() - 0.5) * 0.4;
      base.vy = -0.25 - Math.random() * 0.55;
      if (!randomY) base.y = h + 16;
      base.color = Math.random() > 0.4 ? "#ff8fab" : "#ffb58a";
      base.alpha = 0.24 + Math.random() * 0.38;
    } else if (style === "starlight") {
      const meteor = Math.random() < 0.08;
      base.isMeteor = meteor;
      base.size = meteor ? 2.2 : (2.2 + Math.random() * 3.8);
      base.vx = meteor ? -5.5 - Math.random() * 3.5 : (Math.random() - 0.5) * 0.25;
      base.vy = meteor ? 2.8 + Math.random() * 1.8 : -0.18 - Math.random() * 0.35;
      if (!randomY && !meteor) base.y = h + 10;
      base.color = Math.random() > 0.4 ? "#38bdf8" : "#60a5fa";
      base.alpha = meteor ? 0.72 : (0.22 + Math.random() * 0.42);
    } else if (style === "cyber") {
      base.size = 2 + Math.random() * 3.2;
      base.vx = 0;
      base.vy = -0.7 - Math.random() * 1.4;
      if (!randomY) base.y = h + 12;
      base.color = Math.random() > 0.5 ? "#ff4fd8" : "#38f2ff";
    } else if (style === "moon") {
      base.size = 2 + Math.random() * 3.6;
      base.vx = (Math.random() - 0.5) * 0.3;
      base.vy = -0.15 - Math.random() * 0.35;
      if (!randomY) base.y = h + 10;
      base.color = Math.random() > 0.45 ? "#c4b5fd" : "#fde68a";
    } else {
      base.size = 2 + Math.random() * 3.6;
      base.vx = (Math.random() - 0.5) * 0.35;
      base.vy = -0.2 - Math.random() * 0.45;
      if (!randomY) base.y = h + 10;
      base.color = Math.random() > 0.35 ? "#6df78f" : "#5be9ff";
    }
    return base;
  }

  function _isHeavyOverlayOpen() {
    const sa = document.getElementById("secretArcadeModal");
    if (sa && sa.classList.contains("open")) return true;
    const rf = document.getElementById("rfOverlay");
    if (rf && (rf.classList.contains("show") || rf.classList.contains("open"))) return true;
    if (document.getElementById("rwCinematicOverlay")) return true;
    return false;
  }

  function _resizeParticleCanvas(cv) {
    // Ambient translucent particles look identical at 1x CSS pixels while saving >55% VRAM & fill-rate on HiDPI screens
    const dpr = 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    fxRuntime.particleW = w;
    fxRuntime.particleH = h;
    if (cv.width !== Math.floor(w * dpr) || cv.height !== Math.floor(h * dpr)) {
      cv.width = Math.floor(w * dpr);
      cv.height = Math.floor(h * dpr);
      const ctx = cv.getContext("2d");
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return { w, h };
  }

  function _stopParticles() {
    if (fxRuntime.particleTimer) {
      clearTimeout(fxRuntime.particleTimer);
      fxRuntime.particleTimer = 0;
    }
    if (fxRuntime.particleRaf) {
      cancelAnimationFrame(fxRuntime.particleRaf);
      fxRuntime.particleRaf = null;
    }
    fxRuntime.particleLastTs = 0;
    const cv = document.getElementById("gcParticleCanvas");
    if (cv) {
      const ctx = cv.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
    }
  }

  function _syncParticles(rebuild = false) {
    const cv = document.getElementById("gcParticleCanvas");
    if (!cv) return;
    if (!_shouldParticlesRun()) {
      _stopParticles();
      return;
    }
    const { w, h } = _resizeParticleCanvas(cv);
    const style = _currentParticleStyle();
    const targetCnt = _particleCountForDensity();
    if (rebuild || fxRuntime.particles.length !== targetCnt || fxRuntime.particleStyle !== style) {
      fxRuntime.particleStyle = style;
      fxRuntime.particles = Array.from({ length: targetCnt }, () => _spawnParticle(w, h, style, true));
    }
    if (fxRuntime.particleRaf || fxRuntime.particleTimer) return;

    const ctx = cv.getContext("2d");
    const scheduleNext = (delayMs) => {
      if (fxRuntime.particleTimer || fxRuntime.particleRaf) return;
      fxRuntime.particleTimer = setTimeout(() => {
        fxRuntime.particleTimer = 0;
        if (!_shouldParticlesRun()) {
          _stopParticles();
          return;
        }
        fxRuntime.particleRaf = requestAnimationFrame(step);
      }, delayMs);
    };

    const step = (ts) => {
      fxRuntime.particleRaf = null;
      if (!_shouldParticlesRun()) {
        _stopParticles();
        return;
      }
      // Pause ambient particle repaints during full-screen overlays (Arcade / Recap Film / Awakening) or fast scrolling
      if (_isHeavyOverlayOpen()) {
        fxRuntime.particleLastTs = 0;
        scheduleNext(320);
        return;
      }
      if (fxRuntime.particleScrollPauseUntil && ts < fxRuntime.particleScrollPauseUntil) {
        fxRuntime.particleLastTs = ts;
        scheduleNext(80);
        return;
      }
      const dt = fxRuntime.particleLastTs ? Math.min(3.6, (ts - fxRuntime.particleLastTs) / 16.67) : 1;
      fxRuntime.particleLastTs = ts;
      const cw = fxRuntime.particleW;
      const ch = fxRuntime.particleH;
      ctx.clearRect(0, 0, cw, ch);

      const curStyle = fxRuntime.particleStyle;
      const swayStyle = curStyle === "sakura" || curStyle === "snow" || curStyle === "firefly" || curStyle === "moon" || curStyle === "botanical" || curStyle === "goldleaf";
      for (let i = 0; i < fxRuntime.particles.length; i++) {
        const p = fxRuntime.particles[i];
        p.phase += 0.025 * dt;
        p.rot += p.vrot * dt;
        p.x += (p.vx + (swayStyle ? Math.sin(p.phase) * 0.28 : 0)) * dt;
        p.y += p.vy * dt;

        const out = p.x < -60 || p.x > cw + 60 || p.y < -60 || p.y > ch + 60;
        if (out) {
          fxRuntime.particles[i] = _spawnParticle(cw, ch, curStyle, false);
          if (curStyle === "starlight" && fxRuntime.particles[i].isMeteor) {
            fxRuntime.particles[i].x = cw * (0.4 + Math.random() * 0.65);
            fxRuntime.particles[i].y = Math.random() * ch * 0.35;
          }
          continue;
        }

        const twinkle = 0.65 + 0.35 * Math.sin(p.phase * 1.4);
        ctx.save();
        ctx.globalAlpha = p.alpha * twinkle;
        ctx.fillStyle = p.color;
        if (curStyle === "sakura") {
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size, p.size * 0.56, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (curStyle === "goldleaf") {
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillRect(-p.size * 0.45, -p.size * 0.28, p.size * 0.9, p.size * 0.56);
        } else if (curStyle === "starlight" && p.isMeteor) {
          const grad = ctx.createLinearGradient(p.x, p.y, p.x - p.vx * 9, p.y - p.vy * 9);
          grad.addColorStop(0, p.color);
          grad.addColorStop(1, "transparent");
          ctx.strokeStyle = grad;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 9, p.y - p.vy * 9);
          ctx.stroke();
        } else if (curStyle === "cyber") {
          ctx.fillRect(p.x, p.y, p.size * 0.7, p.size * 3.4);
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * 0.65, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      // Pace ambient drift to ~25fps via timer+rAF so 60/120/240Hz screens avoid continuous backdrop-filter re-blur storms
      scheduleNext(38);
    };
    fxRuntime.particleLastTs = 0;
    fxRuntime.particleRaf = requestAnimationFrame(step);
  }

  /* =====================================================================
     3. CONFETTI CANNON + ACHIEVEMENT UNLOCK BANNER
     ===================================================================== */
  function _stopConfetti() {
    if (fxRuntime.confettiRaf) {
      cancelAnimationFrame(fxRuntime.confettiRaf);
      fxRuntime.confettiRaf = null;
    }
    fxRuntime.confettiLastTs = 0;
    fxRuntime.confettiPieces = [];
    const cv = document.getElementById("gcConfettiCanvas");
    if (cv) {
      const ctx = cv.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
    }
  }

  function _fireConfetti(count = 75) {
    if (!_fxFlag("fx_confetti", true) || document.hidden) return;
    const cv = document.getElementById("gcConfettiCanvas");
    if (!cv) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const cw = window.innerWidth;
    const ch = window.innerHeight;
    cv.width = Math.floor(cw * dpr);
    cv.height = Math.floor(ch * dpr);
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = ["#fbbf24", "#38bdf8", "#f472b6", "#4ade80", "#a78bfa", "#fb7185"];
    const cx = cw * 0.5;
    const cy = Math.min(200, ch * 0.25);
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 3 + Math.random() * 8.5;
      fxRuntime.confettiPieces.push({
        x: cx + (Math.random() - 0.5) * 140,
        y: cy + (Math.random() - 0.5) * 30,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 3.5,
        w: 5 + Math.random() * 6,
        h: 3 + Math.random() * 4,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.24,
        color: colors[i % colors.length],
        life: 1,
      });
    }
    if (fxRuntime.confettiRaf) return;
    fxRuntime.confettiLastTs = 0;
    const tick = (ts) => {
      if (document.hidden || !_fxFlag("fx_confetti", true)) {
        _stopConfetti();
        return;
      }
      const dt = fxRuntime.confettiLastTs ? Math.min(2.2, (ts - fxRuntime.confettiLastTs) / 16.67) : 1;
      fxRuntime.confettiLastTs = ts;
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);
      const next = [];
      const drag = Math.pow(0.985, dt);
      for (const p of fxRuntime.confettiPieces) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 0.18 * dt;
        p.vx *= drag;
        p.rot += p.vrot * dt;
        p.life -= 0.013 * dt;
        if (p.life > 0 && p.y < h + 40) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
          next.push(p);
        }
      }
      fxRuntime.confettiPieces = next;
      if (next.length) {
        fxRuntime.confettiRaf = requestAnimationFrame(tick);
      } else {
        fxRuntime.confettiRaf = null;
        fxRuntime.confettiLastTs = 0;
        ctx.clearRect(0, 0, w, h);
      }
    };
    fxRuntime.confettiRaf = requestAnimationFrame(tick);
  }

  window.triggerAchievementUnlock = (title, subtitle = "", icon = "🏆", kicker = "ACHIEVEMENT UNLOCKED") => {
    if (!_fxFlag("fx_confetti", true)) return;
    const host = document.getElementById("gcAchBannerHost");
    if (!host) return;
    window.playAnimeSfx("ach");
    _fireConfetti(72);

    const el = document.createElement("div");
    el.className = "gc-ach-banner";
    el.innerHTML = `
      <div class="gc-ach-ico">${_esc(icon)}</div>
      <div class="gc-ach-body">
        <div class="gc-ach-kicker">${_esc(kicker)}</div>
        <div class="gc-ach-title">${_esc(title)}</div>
        ${subtitle ? `<div class="gc-ach-sub">${_esc(subtitle)}</div>` : ""}
      </div>
    `;
    host.appendChild(el);
    setTimeout(() => {
      el.classList.add("leaving");
      setTimeout(() => el.remove(), 360);
    }, 3800);
  };

  window.previewAchievementBanner = () => {
    const prev = _fxFlag("fx_confetti", true);
    if (!prev) {
      if (typeof window.toast === "function") window.toast("请先勾选「成就解锁横幅 & 礼花彩带」后再预览");
      return;
    }
    window.triggerAchievementUnlock("全世代游戏旅人", "恭喜激活二次元成就横幅与礼花特效 ✨", "🏆", "GAMECHRONICLE MILESTONE");
  };

  /* =====================================================================
     4. CLICK SPARKLE BURST & 3D CARD HOLO TILT & KPI COUNT-UP
     ===================================================================== */
  function _getSparklePalette() {
    if (!fxRuntime.sparklePalette) {
      const style = getComputedStyle(document.documentElement);
      fxRuntime.sparklePalette = [
        style.getPropertyValue("--accent").trim() || "#38bdf8",
        style.getPropertyValue("--cyan").trim() || "#7dd3fc",
        style.getPropertyValue("--gold").trim() || "#fbbf24",
      ];
    }
    return fxRuntime.sparklePalette;
  }

  function _bindClickSparkle() {
    document.addEventListener("click", (ev) => {
      if (window.gcIsRecapFilmOpen && window.gcIsRecapFilmOpen()) return;
      // Optional subtle click SFX on buttons / nav
      const btn = ev.target && ev.target.closest ? ev.target.closest("button, .nav-item, .seg-btn, .pill") : null;
      if (btn && _fxFlag("fx_sound", false)) {
        if (btn.classList.contains("nav-item")) window.playAnimeSfx("nav");
        else window.playAnimeSfx("click");
      }
      if (document.documentElement.dataset.themeCraft === "1") return;
      if (!_fxFlag("fx_click_sparkle", true)) return;
      if (ev.clientX <= 0 && ev.clientY <= 0) return;

      const palette = _getSparklePalette();
      const shapes = ["✦", "✧", "★", "·"];
      for (let i = 0; i < 6; i++) {
        const dot = document.createElement("span");
        dot.className = "gc-sparkle-dot";
        const ang = (Math.PI * 2 * i) / 6 + (Math.random() - 0.5) * 0.5;
        const dist = 16 + Math.random() * 24;
        dot.style.left = `${ev.clientX}px`;
        dot.style.top = `${ev.clientY}px`;
        dot.style.color = palette[i % palette.length];
        dot.style.fontSize = `${9 + Math.floor(Math.random() * 5)}px`;
        dot.style.setProperty("--tx", `${(Math.cos(ang) * dist).toFixed(1)}px`);
        dot.style.setProperty("--ty", `${(Math.sin(ang) * dist - 6).toFixed(1)}px`);
        dot.style.setProperty("--rot", `${Math.floor((Math.random() - 0.5) * 180)}deg`);
        dot.textContent = shapes[i % shapes.length];
        document.body.appendChild(dot);
        setTimeout(() => dot.remove(), 580);
      }
    }, { passive: true });
  }

  function _bind3dCardTilt() {
    let activeCard = null;
    let activeRect = null;
    let tiltRaf = 0;
    let pendingX = 0;
    let pendingY = 0;

    const resetCard = () => {
      if (tiltRaf) { cancelAnimationFrame(tiltRaf); tiltRaf = 0; }
      if (activeCard) {
        activeCard.style.transform = "";
        activeCard = null;
        activeRect = null;
      }
    };

    const applyTilt = () => {
      tiltRaf = 0;
      if (!activeCard || document.hidden || document.documentElement.dataset.themeCraft === "1" || !_fxFlag("fx_card_holo", true)) return;
      const r = activeRect || activeCard.getBoundingClientRect();
      activeRect = r;
      if (!r.width || !r.height) return;
      const px = Math.max(0, Math.min(1, (pendingX - r.left) / r.width));
      const py = Math.max(0, Math.min(1, (pendingY - r.top) / r.height));
      const rx = ((0.5 - py) * 7.5).toFixed(2);
      const ry = ((px - 0.5) * 7.5).toFixed(2);
      activeCard.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
      activeCard.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
      activeCard.style.transform = `perspective(720px) rotateX(${rx}deg) rotateY(${ry}deg) translateY(-2px)`;
    };

    document.addEventListener("pointermove", (ev) => {
      if (document.hidden) return;
      if (document.documentElement.dataset.themeCraft === "1" || !_fxFlag("fx_card_holo", true)) {
        resetCard();
        return;
      }
      const card = ev.target && ev.target.closest ? ev.target.closest(".game-card, .hof-slot.filled, .gacha-card") : null;
      if (activeCard && activeCard !== card) {
        resetCard();
      }
      if (!card) return;
      if (activeCard !== card) {
        activeCard = card;
        activeRect = card.getBoundingClientRect();
      }
      pendingX = ev.clientX;
      pendingY = ev.clientY;
      if (!tiltRaf) tiltRaf = requestAnimationFrame(applyTilt);
    }, { passive: true });

    window.addEventListener("scroll", () => { activeRect = null; }, { passive: true, capture: true });
    window.addEventListener("resize", () => { activeRect = null; }, { passive: true });
    document.addEventListener("pointerleave", resetCard, { passive: true });
  }

  window.gcDecorateGameCards = () => {
    const grid = document.getElementById("gamesGrid");
    if (!grid || !window.state || !window.state.games) return;
    const byId = new Map(window.state.games.map((g) => [Number(g.id), g]));
    grid.querySelectorAll(".game-card").forEach((el) => {
      const gid = Number(el.dataset.gid || 0);
      const g = byId.get(gid);
      if (!g) return;
      el.classList.remove("card-ur", "card-ssr", "card-sr");
      const rar = String(g.gc_rarity || "").toUpperCase();
      if (rar === "UR") {
        el.classList.add("card-ur");
      } else if (rar === "SSR") {
        el.classList.add("card-ssr");
      } else if (rar === "SR") {
        el.classList.add("card-sr");
      } else if (!rar) {
        if (g.status === "perfect" || Number(g.rating || 0) >= 9.5) {
          el.classList.add("card-ssr");
        } else if (g.status === "completed") {
          el.classList.add("card-sr");
        }
      }
    });
  };

  window.gcAnimateKpis = () => {
    if (!_fxFlag("fx_countup", true) || fxRuntime.kpiAnimatedOnce) return;
    const nodes = document.querySelectorAll("#dashKpis .kpi-val");
    if (!nodes.length) return;
    fxRuntime.kpiAnimatedOnce = true;
    nodes.forEach((el) => {
      const raw = (el.textContent || "").trim();
      const match = raw.match(/^([^0-9]*)([0-9][0-9,]*(?:\.[0-9]+)?)(.*)$/);
      if (!match) return;
      const prefix = match[1];
      const numStr = match[2];
      const suffix = match[3];
      const target = parseFloat(numStr.replace(/,/g, ""));
      if (!Number.isFinite(target) || target <= 0) return;
      const decimals = (numStr.split(".")[1] || "").length;
      const hasComma = numStr.includes(",");
      const dur = 520;
      const t0 = performance.now();
      const frame = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        const eased = 1 - Math.pow(1 - p, 3);
        const cur = target * eased;
        const formatted = decimals > 0
          ? cur.toFixed(decimals)
          : (hasComma ? Math.round(cur).toLocaleString() : String(Math.round(cur)));
        el.textContent = `${prefix}${formatted}${suffix}`;
        if (p < 1) requestAnimationFrame(frame);
        else el.textContent = raw;
      };
      requestAnimationFrame(frame);
    });
  };

  /* =====================================================================
     5. 🎰 GACHA MACHINE ("今日命运扭蛋机 / 吃灰救星")
     ===================================================================== */
  const GACHA_QUOTES_UR = [
    "🌈 虹光破空！殿堂级传世神作降临，今晚什么都别想，直接开启史诗之旅！",
    "👑 满格欧气爆发！这部公认天花板级的传奇神作，注定照亮你的整个夜晚！",
  ];
  const GACHA_QUOTES_SSR = [
    "✨ 金光降临！命运的指针已经指向它了，今晚就开启这段难忘冒险吧！",
    "🌟 传说级出货！它在游戏库里等了你这么久，绝对是今晚最对味的选择！",
    "💫 金色扭蛋裂开啦！泡杯热饮，戴上耳机，今晚完全沉浸在这个世界里！",
  ];
  const GACHA_QUOTES_SR = [
    "🎲 命运共振！非常适合今晚轻松推进一两章的宝藏作品。",
    "🕹 手柄已就绪！不如趁现在打开它试玩 30 分钟，说不定一玩就停不下来～",
    "⚡ 吃灰拯救计划启动！今晚给它一次惊艳你的机会吧！",
  ];
  const GACHA_QUOTES_LOW = [
    "⚠️ 勇者试炼！口碑争议颇大的作品，敢不敢今晚亲自排雷一探究竟？",
    "🧪 鉴屎官时刻！有时评分不高的冷门作反而藏着意想不到的乐子～",
  ];

  function _getGachaCandidates() {
    const vis = _visGames();
    const mode = (document.getElementById("gachaPoolMode") || {}).value || "backlog";
    const plat = (document.getElementById("gachaPoolPlatform") || {}).value || "";
    return vis.filter((g) => {
      if (plat) {
        const plats = g.all_platforms && g.all_platforms.length ? g.all_platforms : [g.platform];
        if (!plats.includes(plat)) return false;
      }
      if (mode === "backlog") return g.status === "wishlist" || Number(g.total_seconds || 0) < 600;
      if (mode === "unfinished") return g.status !== "completed" && g.status !== "perfect" && g.status !== "dropped";
      if (mode === "retro") return _isRetroGame(g);
      return true;
    });
  }

  function _updateGachaPoolCount() {
    const el = document.getElementById("gachaPoolCount");
    if (!el) return;
    const pool = _getGachaCandidates();
    el.textContent = `当前卡池：${pool.length} 款候选游戏`;
  }

  window.openGachaModal = async () => {
    const sel = document.getElementById("gachaPoolPlatform");
    if (sel && sel.options.length <= 1) {
      const plats = (window.state && window.state.presets && window.state.presets.platforms) || [];
      sel.innerHTML = `<option value="">全部平台</option>` + plats.map((p) => `<option value="${_esc(p)}">${_esc(p)}</option>`).join("");
    }
    if (typeof window.openModal === "function") window.openModal("gachaModal");
    if (!(window.state && Array.isArray(window.state.games) && window.state.games.length)) {
      const el = document.getElementById("gachaPoolCount");
      if (el) el.textContent = "卡池加载中...";
      if (typeof window.gcEnsureGamesLoaded === "function") {
        await window.gcEnsureGamesLoaded();
      } else {
        try {
          const rows = await fetch("/api/games?slim=1").then((r) => r.json());
          if (Array.isArray(rows) && window.state) window.state.games = rows;
        } catch { }
      }
    }
    _updateGachaPoolCount();
  };

  window.triggerGachaPull = (count = 1) => {
    if (fxRuntime.gachaBusy) return;
    const pool = _getGachaCandidates();
    const stage = document.getElementById("gachaStage");
    if (!stage) return;
    if (!pool.length) {
      if (typeof window.toast === "function") window.toast("当前筛选卡池为空，换个平台或范围试试吧！", true);
      return;
    }

    fxRuntime.gachaBusy = true;
    // Fisher-Yates pick unique items up-front so the summon animation can foreshadow the real rarity
    const copy = [...pool];
    const picks = [];
    const n = Math.min(count, copy.length);
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(Math.random() * (copy.length - i));
      [copy[i], copy[j]] = [copy[j], copy[i]];
      picks.push(copy[i]);
    }
    const hasUr = picks.some((g) => g.gc_rarity === "UR");
    const hasTop = hasUr || picks.some((g) => g.gc_rarity === "SSR");
    window.playAnimeSfx("gacha_tick");
    stage.innerHTML = `
      <div class="gacha-summon-anim">
        <div class="gacha-capsule" id="gachaLiveCap"></div>
        <div class="muted" id="gachaSummonTxt" style="font-weight:700">扭蛋旋转蓄力中... 蓝光跃动 ✨</div>
      </div>
    `;

    // Pre-fetch real launch readiness in parallel with the 1s gacha animation
    let launchMap = {};
    const launchStatusProm = (typeof window.api === "function")
      ? window.api("/api/games/launch-status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ game_ids: picks.map((g) => g.id) }),
        }).then((r) => { launchMap = (r && r.statuses) || {}; }).catch(() => { launchMap = {}; })
      : Promise.resolve();

    setTimeout(() => {
      const cap = document.getElementById("gachaLiveCap");
      const txt = document.getElementById("gachaSummonTxt");
      if (cap) cap.classList.add("stage-sr");
      if (txt) txt.textContent = "紫光升腾！命运星轨正在锁定...";
      window.playAnimeSfx("gacha_tick");
    }, 340);

    setTimeout(() => {
      const cap = document.getElementById("gachaLiveCap");
      const txt = document.getElementById("gachaSummonTxt");
      if (cap && hasUr) cap.classList.add("stage-ur");
      else if (cap && hasTop) cap.classList.add("stage-ssr");
      if (txt) {
        txt.textContent = hasUr
          ? "🌈 虹光破空！！传世 UR 命运之作降临！！"
          : (hasTop ? "🌟 金光迸发！！必玩 SSR 命运之作降临！！" : "✨ 命运星轨已锁定！");
      }
    }, 680);

    setTimeout(async () => {
      try { await Promise.race([launchStatusProm, new Promise((r) => setTimeout(r, 450))]); } catch { }
      fxRuntime.gachaBusy = false;
      const RAR_TAG = {
        UR: "UR ★ 传世神作",
        SSR: "SSR ★ 必玩神作",
        SR: "SR ✦ 精品佳作",
        R: "R 合格良作",
        N: "N 平庸之作",
        C: "C 褒贬不一",
        D: "D 避雷雷作",
      };
      window.playAnimeSfx(hasTop ? "gacha_ssr" : "gacha_tick");
      _fireConfetti(hasUr ? (picks.length > 1 ? 105 : 75) : (hasTop ? (picks.length > 1 ? 85 : 55) : 24));
      if (window.gcRecordEvent) {
        window.gcRecordEvent("gacha_pulls", picks.length);
        if (hasTop) window.gcRecordEvent("gacha_ssr", 1);
      }

      stage.innerHTML = `<div class="gacha-results-grid${picks.length === 1 ? " is-single" : ""}">${picks.map((g, idx) => {
        // Real rarity from the calibrated 7-tier reputation score (unrated games show 未定级)
        const rarity = String(g.gc_rarity || "").toUpperCase();
        const isLow = rarity === "C" || rarity === "D";
        const rCls = rarity === "UR" ? "rarity-ur"
          : (rarity === "SSR" ? "rarity-ssr"
            : (rarity === "SR" ? "rarity-sr"
              : (rarity === "C" ? "rarity-c"
                : (rarity === "D" ? "rarity-d" : ""))));
        const tagCls = rarity ? rarity.toLowerCase() : "unrated";
        const tagTxt = rarity ? `${RAR_TAG[rarity] || rarity}${g.gc_score != null ? ` · ${Math.round(Number(g.gc_score))}` : ""}` : "未定级";
        const cov = typeof window.resolveGameCoverUrl === "function" ? window.resolveGameCoverUrl(g, null, 480) : "";
        const covCssUrl = cov ? cov.replace(/["'()\\\r\n]/g, (c) => encodeURIComponent(c)) : "";
        const covHtml = cov
          ? `<div class="gacha-cov-bg" style="background-image:url(&quot;${_esc(covCssUrl)}&quot;)"></div><img class="gacha-cov-img" src="${_esc(cov)}" alt="" />`
          : `<span>${_esc((g.name || "?").slice(0, 2))}</span>`;
        const platHtml = typeof window.renderPlatformBadgeHtml === "function"
          ? window.renderPlatformBadgeHtml({ platform: g.platform, sub_platform: g.sub_platform || "", seconds: g.total_seconds || 0 }, { showName: true, useFullLabel: true, compact: true })
          : `<span class="badge">${_esc(g.platform)}</span>`;
        const quotes = rarity === "UR" ? GACHA_QUOTES_UR : (rarity === "SSR" ? GACHA_QUOTES_SSR : (isLow ? GACHA_QUOTES_LOW : GACHA_QUOTES_SR));
        const quote = quotes[(g.id + idx) % quotes.length];
        const retryBtn = picks.length === 1
          ? `<button type="button" class="btn btn-sm btn-ghost" onclick="triggerGachaPull(1)">🎲 再抽</button>`
          : "";
        const ls = launchMap[g.id] || launchMap[String(g.id)] || {};
        // Only show Launch when this PC/Emulator/PC XGP game is platform-launchable AND has a locally verified launch path!
        const canLaunch = ls.platform_launchable !== false && Boolean(ls.can_launch);
        const actsHtml = canLaunch
          ? `<button type="button" class="btn btn-sm btn-accent" style="flex:1" title="${_esc(ls.launch_label || "启动开玩")}" onclick="gachaLaunchGame(${g.id})">🚀 启动开玩</button>
             <button type="button" class="btn btn-sm btn-outline" onclick="closeModal('gachaModal');openGameDetail(${g.id})">详情</button>
             ${retryBtn}`
          : `<button type="button" class="btn btn-sm btn-outline" style="flex:1" onclick="closeModal('gachaModal');openGameDetail(${g.id})">查看详情</button>
             ${retryBtn}`;
        return `
          <div class="gacha-card ${rCls}" style="animation-delay:${idx * 0.11}s">
            <div class="gacha-card-cov">
              ${covHtml}
              <span class="gacha-rarity-tag ${tagCls}">${tagTxt}</span>
            </div>
            <div class="gacha-card-body">
              <div class="gacha-card-name" title="${_esc(g.name)}">${_esc(g.name)}</div>
              <div class="row-inline" style="gap:6px;flex-wrap:wrap">
                ${platHtml}
                <span class="muted" style="font-size:11.5px">⏱ ${_fmtH(g.total_seconds)}h${g.release_year ? ` · ${g.release_year}` : ""}</span>
              </div>
              <div class="gacha-card-quote">${quote}</div>
              <div class="gacha-card-acts">${actsHtml}</div>
            </div>
          </div>
        `;
      }).join("")}</div>`;
    }, 1020);
  };

  window.gachaLaunchGame = async (gameId) => {
    try {
      const res = await window.api(`/api/games/${gameId}/launch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: "", auto_track: true }),
      });
      if (typeof window.closeModal === "function") window.closeModal("gachaModal");
      if (typeof window.toast === "function") window.toast(res.message || "已启动游戏！");
      window.playAnimeSfx("nav");
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message, true);
    }
  };

  /* =====================================================================
     6. 🪪 RPG ADVENTURER GUILD CARD, 200-TITLE CODEX, AI TITLES & 75 ACHIEVEMENTS
     ===================================================================== */
  const _shownAchBannerIds = new Set();
  let _achBannerBusyUntil = 0;
  let _eventSerialChain = Promise.resolve();

  function _enqueueUnlockedBanners(list) {
    if (!Array.isArray(list) || !list.length) return;
    const fresh = list.filter((a) => {
      if (!a || !a.id) return false;
      if (a.id === "ach_rinne_window" && window.__rinneCinematicActive) return false;
      if (_shownAchBannerIds.has(a.id)) return false;
      _shownAchBannerIds.add(a.id);
      return true;
    });
    if (!fresh.length) return;
    const now = Date.now();
    let baseDelay = Math.max(0, _achBannerBusyUntil - now);
    fresh.forEach((a, idx) => {
      const delay = baseDelay + idx * 1450;
      setTimeout(() => {
        window.triggerAchievementUnlock(
          `${a.name} (+${a.exp || 100} EXP)`,
          a.desc || "",
          a.icon || "🏆",
          `SOFTWARE ACHIEVEMENT · ${a.rarity || "SR"}`
        );
      }, delay);
    });
    _achBannerBusyUntil = now + baseDelay + fresh.length * 1450;
  }
  window.gcHandleNewlyUnlocked = (list) => _enqueueUnlockedBanners(list);

  function _checkRinneSecretUnlockFromGuild(data) {
    if (!data || !data.ok) return;
    if (Array.isArray(data.achievements) && data.achievements.some((a) => a.id === "ach_secret_arcade" && a.unlocked)) {
      if (typeof window.revealSecretArcadeEntry === "function") window.revealSecretArcadeEntry();
    }
    if (data.rinne_trial_met && !data.rinne_unlocked && !window.__rinneUnlockTriggered) {
      window.__rinneUnlockTriggered = true;
      if (typeof window.unlockAndAwakenRinne === "function") {
        setTimeout(() => window.unlockAndAwakenRinne(), 550);
      }
    }
  }

  window.gcCheckAchievements = async () => {
    try {
      const data = await window.api("/api/guild/state");
      if (data && data.ok) {
        fxRuntime.guildData = data;
        _enqueueUnlockedBanners(data.newly_unlocked);
        _checkRinneSecretUnlockFromGuild(data);
        const modal = document.getElementById("guildCardModal");
        if (modal && modal.classList.contains("open")) _renderGuildCardModal();
      }
      return data;
    } catch {
      return null;
    }
  };

  window.gcRecordEvent = (eventKey, inc = 1) => {
    // Strictly serialize event calls so simultaneous triggers (e.g. gacha_pulls + gacha_ssr) never race!
    const run = async () => {
      try {
        const data = await window.api("/api/guild/event", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event_key: eventKey, inc }),
        });
        if (data && data.ok) {
          fxRuntime.guildData = data;
          _enqueueUnlockedBanners(data.newly_unlocked);
          _checkRinneSecretUnlockFromGuild(data);
        }
        return data;
      } catch {
        return null;
      }
    };
    _eventSerialChain = _eventSerialChain.then(run, run);
    return _eventSerialChain;
  };

  function _computeGuildProfile() {
    const vis = _visGames();
    let totalSec = 0, completed = 0, perfect = 0, achU = 0, achT = 0, rare = 0, reviews = 0, retroCnt = 0;
    const platSet = new Set();
    const genreSec = {};

    for (const g of vis) {
      const sec = Number(g.total_seconds || 0);
      totalSec += sec;
      if (g.status === "completed") completed += 1;
      if (g.status === "perfect") { completed += 1; perfect += 1; }
      achU += Number(g.achievements_unlocked || 0);
      achT += Number(g.achievements_total || 0);
      rare += Number(g.rare_achievements || 0);
      reviews += Number(g.review_count || 0);
      if (_isRetroGame(g)) retroCnt += 1;
      const bd = typeof window._getGameBreakdown === "function" ? window._getGameBreakdown(g) : [{ platform: g.platform, seconds: sec }];
      for (const b of bd) {
        if (b.platform && (b.seconds > 0 || vis.length < 30)) platSet.add(b.platform);
      }
      for (const gn of (g.genres || [])) {
        genreSec[gn] = (genreSec[gn] || 0) + Math.max(sec, 600);
      }
    }

    const totalHrs = totalSec / 3600;
    const gd = fxRuntime.guildData;
    const fallbackFlagExp = Array.isArray(_s().gc_weekly_flag_history)
      ? _s().gc_weekly_flag_history.reduce((acc, h) => acc + Number((h && (h.exp_awarded || h.exp_reward)) || 150), 0)
      : 0;
    const swAchExp = gd ? Number(gd.achievements_exp || 0) : fallbackFlagExp;
    const xp = Math.round(totalHrs * 10 + completed * 120 + perfect * 300 + achU * 2 + reviews * 150 + swAchExp);
    const level = Math.max(1, Math.floor(Math.sqrt(xp / 18)) + 1);
    const curLvXp = 18 * Math.pow(level - 1, 2);
    const nextLvXp = 18 * Math.pow(level, 2);
    const lvPct = Math.max(4, Math.min(100, Math.round(((xp - curLvXp) / Math.max(1, nextLvXp - curLvXp)) * 100)));

    const gScore = (keys, divisorHrs) => {
      const sumH = keys.reduce((a, k) => a + (genreSec[k] || 0), 0) / 3600;
      return Math.round(Math.min(100, 18 + Math.sqrt(Math.max(0, sumH) / divisorHrs) * 82));
    };
    const axes = [
      { label: "动作魂", val: gScore(["动作冒险", "格斗竞技", "刷宝射击"], 1800) },
      { label: "角色扮演", val: gScore(["角色扮演", "策略战棋"], 1200) },
      { label: "探索世界", val: gScore(["开放世界", "独立解谜", "模拟经营"], 900) },
      { label: "复古考古", val: Math.round(Math.min(100, 18 + Math.sqrt(retroCnt / 220) * 82)) },
      { label: "全平台制霸", val: Math.round(Math.min(100, 18 + (Math.min(platSet.size, 9) / 9) * 82)) },
      { label: "成就猎人", val: Math.round(Math.min(100, 18 + Math.sqrt((achU + perfect * 80) / 2500) * 82)) },
    ];

    // Pick quick showcase titles from backend 200-title evaluation + AI + custom
    const quickTitles = [];
    if (gd) {
      for (const t of (gd.custom_titles || []).slice(0, 4)) quickTitles.push(t);
      for (const t of (gd.ai_titles || []).slice(0, 6)) quickTitles.push(t);
      const rareRank = { UR: 0, SSR: 1, SR: 2, R: 3 };
      const topBuiltins = (gd.builtin_titles || [])
        .filter((t) => t.unlocked)
        .sort((a, b) => (rareRank[a.rarity] ?? 9) - (rareRank[b.rarity] ?? 9))
        .slice(0, 10);
      for (const t of topBuiltins) quickTitles.push(t);
    }
    if (!quickTitles.length) {
      quickTitles.push({ label: "🌱 初出茅庐的游戏旅人", tip: "初始冒险称号", rarity: "R", source: "builtin" });
    }

    const savedTitle = _s().guild_title || (gd && gd.active_title) || "";
    const activeTitle = savedTitle || quickTitles[0].label;
    const nickname = _s().user_nickname || "玩家";

    return {
      nickname,
      level,
      xp,
      nextLvXp,
      lvPct,
      totalHrs,
      totalGames: vis.length,
      platCount: platSet.size,
      completed,
      perfect,
      achU,
      rare,
      reviews,
      axes,
      quickTitles,
      activeTitle,
    };
  }

  function _renderRadarSvg(axes) {
    const cx = 165, cy = 114, R = 68;
    const n = axes.length;
    const pt = (idx, frac) => {
      const ang = -Math.PI / 2 + (Math.PI * 2 * idx) / n;
      return [cx + Math.cos(ang) * R * frac, cy + Math.sin(ang) * R * frac];
    };
    const rings = [0.33, 0.66, 1].map((f) => {
      const pts = axes.map((_, i) => pt(i, f).map((x) => x.toFixed(1)).join(",")).join(" ");
      return `<polygon points="${pts}" fill="none" stroke="var(--border-strong)" stroke-opacity="0.45" stroke-width="1"/>`;
    }).join("");
    const spokes = axes.map((_, i) => {
      const [x, y] = pt(i, 1);
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1"/>`;
    }).join("");
    const dataPts = axes.map((a, i) => pt(i, Math.max(0.12, a.val / 100)).map((x) => x.toFixed(1)).join(",")).join(" ");
    const dots = axes.map((a, i) => {
      const [x, y] = pt(i, Math.max(0.12, a.val / 100));
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="var(--accent)"/>`;
    }).join("");
    const labels = axes.map((a, i) => {
      const isTopOrBot = i === 0 || i === 3;
      const [x, y] = pt(i, isTopOrBot ? 1.24 : 1.18);
      const anchor = Math.abs(x - cx) < 10 ? "middle" : (x < cx ? "end" : "start");
      const dy = i === 0 ? -2 : (i === 3 ? 10 : 4);
      return `<text x="${x.toFixed(1)}" y="${(y + dy).toFixed(1)}" text-anchor="${anchor}" fill="var(--text)" font-size="11.5" font-weight="700">${_esc(a.label)} ${a.val}</text>`;
    }).join("");
    return `
      <svg class="guild-radar-svg" viewBox="0 0 330 228">
        ${rings}
        ${spokes}
        <polygon points="${dataPts}" fill="var(--accent)" fill-opacity="0.24" stroke="var(--accent)" stroke-width="2.2"/>
        ${dots}
        ${labels}
      </svg>
    `;
  }

  function _renderGuildCardModal() {
    const body = document.getElementById("guildCardBody");
    if (!body) return;
    const p = _computeGuildProfile();
    const gd = fxRuntime.guildData;
    const av = _s().user_avatar ? `<img src="/media/covers/${encodeURIComponent(_s().user_avatar)}" alt="" />` : _esc(p.nickname.slice(0, 1).toUpperCase());
    const tab = fxRuntime.guildTab || "profile";
    const builtUnl = gd ? gd.builtin_unlocked : 0;
    const builtTot = gd ? gd.builtin_total : 200;
    const aiCnt = gd ? (gd.ai_titles || []).length : 0;
    const swUnl = gd ? gd.achievements_unlocked : 0;
    const swTot = gd ? gd.achievements_total : 75;

    const tabsHtml = `
      <div class="guild-tabs-bar">
        <button type="button" class="guild-tab-btn${tab === "profile" ? " active" : ""}" onclick="setGuildTab('profile')">🪪 冒险档案</button>
        <button type="button" class="guild-tab-btn${tab === "titles" ? " active" : ""}" onclick="setGuildTab('titles')">🏅 称号图鉴 <span class="gt-cnt">${builtUnl}/${builtTot}${aiCnt ? ` +${aiCnt}AI` : ""}</span></button>
        <button type="button" class="guild-tab-btn${tab === "achievements" ? " active" : ""}" onclick="setGuildTab('achievements')">🏆 软件成就馆 <span class="gt-cnt">${swUnl}/${swTot}</span></button>
      </div>
    `;

    let innerHtml = "";
    if (tab === "profile") {
      innerHtml = `
        <div class="guild-card-shell">
          <div class="guild-top-row">
            <div class="guild-avatar">${av}</div>
            <div class="guild-id-block">
              <div class="guild-name-row">
                <span class="guild-player-name">${_esc(p.nickname)}</span>
                <span class="guild-lv-pill">LV.${p.level}</span>
              </div>
              <div class="guild-active-title">${_esc(p.activeTitle)}</div>
              <div class="guild-xp-wrap">
                <div class="guild-xp-bar"><div class="guild-xp-fill" style="width:${p.lvPct}%"></div></div>
                <div class="guild-xp-meta">
                  <span>冒险经验 EXP ${p.xp.toLocaleString()}${gd ? `（含软件成就 +${Number(gd.achievements_exp || 0).toLocaleString()}）` : ""}</span>
                  <span>距离 LV.${p.level + 1} 还需 ${(Math.max(0, p.nextLvXp - p.xp)).toLocaleString()} EXP</span>
                </div>
              </div>
            </div>
          </div>

          <div class="guild-main-grid">
            <div class="guild-radar-box">
              <div class="muted" style="font-size:11.5px;font-weight:700;margin-bottom:4px">⚔ 六维游戏人格雷达</div>
              ${_renderRadarSvg(p.axes)}
            </div>
            <div class="guild-stats-cols">
              <div class="guild-mini-kpis">
                <div class="guild-mini-kpi"><strong>${p.totalHrs.toFixed(1)}h</strong><span>全平台总时长</span></div>
                <div class="guild-mini-kpi"><strong>${p.totalGames.toLocaleString()}</strong><span>收录游戏数</span></div>
                <div class="guild-mini-kpi"><strong>${p.platCount}</strong><span>制霸平台数</span></div>
                <div class="guild-mini-kpi"><strong>${p.achU.toLocaleString()}</strong><span>平台奖杯成就</span></div>
                <div class="guild-mini-kpi kpi-clickable" onclick="setGuildTab('achievements')" title="点击进入软件成就陈列馆"><strong>🏆 ${swUnl}/${swTot}</strong><span>软件专属成就</span></div>
                <div class="guild-mini-kpi kpi-clickable" onclick="setGuildTab('titles')" title="点击浏览 200 个内置称号与 AI 生成"><strong>🏅 ${builtUnl}/${builtTot}</strong><span>已解锁称号</span></div>
              </div>
              <div>
                <div class="row-inline" style="justify-content:space-between;margin-bottom:7px">
                  <span class="muted" style="font-size:11.5px;font-weight:700">🏅 精选佩戴称号（悬停看条件）</span>
                  <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 8px;font-size:11px" onclick="setGuildTab('titles')">查看全部 200+ / AI 生成 →</button>
                </div>
                <div class="guild-titles-wrap">
                  ${p.quickTitles.map((t) => `<button type="button" class="guild-title-chip rar-${(t.rarity || "R").toLowerCase()}${t.label === p.activeTitle ? " active" : ""}" data-guild-title="${_esc(t.label)}" onclick="selectGuildTitle(this.dataset.guildTitle)" title="${_esc(t.tip || "")}">${_esc(t.label)}</button>`).join("")}
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    } else if (tab === "titles") {
      if (!gd) {
        innerHtml = `<div class="empty-state">正在加载 200 个内置称号图鉴...</div>`;
      } else {
        const aiList = gd.ai_titles || [];
        const customList = gd.custom_titles || [];
        const allBuilt = gd.builtin_titles || [];
        const cats = ["ALL", "AI_CUSTOM", "时长里程碑", "平台制霸", "复古考古", "系列本命", "类型专精", "收藏与成就", "互动彩蛋"];
        const catNames = { ALL: `全部 (${builtTot + aiList.length + customList.length})`, AI_CUSTOM: `✨ AI & 自定义 (${aiList.length + customList.length})` };
        const q = (fxRuntime.guildTitleQuery || "").trim().toLowerCase();
        const curCat = fxRuntime.guildTitleCat || "ALL";
        const onlyUnl = Boolean(fxRuntime.guildTitleOnlyUnlocked);

        let items = [];
        if (curCat === "ALL" || curCat === "AI_CUSTOM") {
          for (const t of customList) items.push({ ...t, unlocked: true, category: "自定义", source: "custom" });
          for (const t of aiList) items.push({ ...t, unlocked: true, category: "AI 专属", source: "ai" });
        }
        if (curCat !== "AI_CUSTOM") {
          for (const t of allBuilt) {
            if (curCat !== "ALL" && t.category !== curCat) continue;
            if (onlyUnl && !t.unlocked) continue;
            items.push(t);
          }
        }
        if (q) {
          items = items.filter((t) => (t.label || "").toLowerCase().includes(q) || (t.tip || "").toLowerCase().includes(q) || (t.category || "").toLowerCase().includes(q));
        }

        innerHtml = `
          <div class="guild-ai-box">
            <div class="row-inline" style="gap:8px;flex-wrap:wrap;width:100%">
              <input type="text" id="guildAiStyleInput" class="input input-sm" style="flex:1;min-width:180px" value="${_esc(fxRuntime.guildAiStyleHint || "")}" oninput="window._setGuildAiStyleHint && window._setGuildAiStyleHint(this.value)" placeholder="可选风格提示（如：中二动漫风 / 毒舌梗王 / 史诗奇幻，留空自由发挥）..." />
              <button type="button" class="btn btn-sm btn-accent" id="btnGenAiTitles" onclick="generateAiGuildTitles()" ${fxRuntime.guildAiLoading ? "disabled" : ""}>
                ${fxRuntime.guildAiLoading ? "✨ AI 构思中..." : "✨ AI 生成专属称号（与200内置零重复）"}
              </button>
            </div>
            <div class="row-inline" style="gap:8px;flex-wrap:wrap;width:100%;margin-top:8px">
              <input type="text" id="guildCustomTitleInput" class="input input-sm" style="flex:1;min-width:180px" placeholder="或直接手写你的自定义称号（支持带 Emoji，如：🌸 摸鱼大魔王）..." onkeydown="if(event.key==='Enter')addCustomGuildTitle()" />
              <button type="button" class="btn btn-sm btn-outline" onclick="addCustomGuildTitle()">＋ 添加并佩戴</button>
            </div>
          </div>

          <div class="guild-filter-bar">
            <div class="guild-cat-pills">
              ${cats.map((c) => `<button type="button" class="guild-cat-pill${curCat === c ? " active" : ""}" onclick="setGuildTitleCat('${c}')">${_esc(catNames[c] || c)}</button>`).join("")}
            </div>
            <div class="row-inline" style="gap:8px;margin-top:8px;flex-wrap:wrap">
              <input type="text" id="guildTitleSearch" class="input input-sm" style="width:220px" value="${_esc(fxRuntime.guildTitleQuery || "")}" placeholder="搜索称号名或解锁条件..." oninput="setGuildTitleQuery(this.value)" />
              <label class="checkbox-label" style="font-size:12px">
                <input type="checkbox" ${onlyUnl ? "checked" : ""} onchange="toggleGuildTitleUnlockedOnly(this.checked)" /> 仅看已解锁 (${builtUnl}/${builtTot})
              </label>
              <span class="muted" id="guildTitleCountLbl" style="font-size:11.5px;margin-left:auto">当前展示 ${items.length} 个 · 点击已解锁称号即可佩戴</span>
            </div>
          </div>

          <div class="guild-codex-grid" id="guildCodexGrid">
            ${_renderGuildTitleGridItems(items, p.activeTitle)}
          </div>
        `;
      }
    } else {
      // Achievements Tab
      if (!gd) {
        innerHtml = `<div class="empty-state">正在加载软件成就陈列馆...</div>`;
      } else {
        const achs = gd.achievements || [];
        const acats = ["ALL", "时光行者", "全平台制霸", "收藏与通关", "影像与创作", "二次元互动", "秘密街机厅"];
        if (gd.rinne_unlocked) acats.push("凛音雪窗");
        const curACat = fxRuntime.guildAchCat || "ALL";
        const filtered = achs
          .filter((a) => curACat === "ALL" || a.category === curACat)
          .sort((a, b) => (a.unlocked === b.unlocked ? 0 : (a.unlocked ? -1 : 1)));
        const pctAll = Math.round((swUnl / Math.max(1, swTot)) * 100);
        innerHtml = `
          <div class="guild-ach-summary">
            <div class="row-inline" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px">
              <strong>🏆 GameChronicle 软件专属成就系统：已解锁 ${swUnl} / ${swTot}（${pctAll}%）</strong>
              <span class="muted" style="font-size:12px">已获冒险经验 +${Number(gd.achievements_exp || 0).toLocaleString()} EXP · 每次新达成会自动弹出金色横幅 + 礼花</span>
            </div>
            <div class="guild-xp-bar"><div class="guild-xp-fill" style="width:${pctAll}%"></div></div>
            <div class="guild-cat-pills" style="margin-top:10px">
              ${acats.map((c) => `<button type="button" class="guild-cat-pill${curACat === c ? " active" : ""}" onclick="setGuildAchCat('${c}')">${c === "ALL" ? `全部 (${swTot})` : _esc(c)}</button>`).join("")}
            </div>
          </div>

          <div class="guild-ach-grid">
            ${filtered.map((a) => {
              const rarCls = `rar-${(a.rarity || "R").toLowerCase()}`;
              const isSecretLocked = Boolean(a.secret && !a.unlocked);
              const footTxt = a.unlocked
                ? `✓ ${String(a.unlocked_at || "").slice(0, 10) || "已解锁"}`
                : (isSecretLocked ? "隐藏试炼 · 未揭晓" : `${a.current} / ${a.target}`);
              return `
                <div class="guild-ach-card ${rarCls}${a.unlocked ? " unlocked" : " locked"}${isSecretLocked ? " secret-locked" : ""}">
                  <div class="gac-ico">${_esc(a.icon || "🏆")}</div>
                  <div class="gac-body">
                    <div class="gac-head">
                      <strong>${_esc(a.name)}</strong>
                      <span class="gcx-rar ${rarCls}">${_esc(a.rarity)} · +${a.exp} EXP</span>
                    </div>
                    <div class="gac-desc">${_esc(a.desc)}</div>
                    <div class="gac-foot">
                      <div class="gac-bar"><div class="gac-fill" style="width:${isSecretLocked ? 0 : a.progress_pct}%"></div></div>
                      <span class="muted">${_esc(footTxt)}</span>
                    </div>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        `;
      }
    }

    body.innerHTML = tabsHtml + innerHtml;
  }

  window.setGuildTab = (tab) => {
    fxRuntime.guildTab = tab || "profile";
    _renderGuildCardModal();
  };
  window.setGuildTitleCat = (cat) => {
    fxRuntime.guildTitleCat = cat || "ALL";
    _renderGuildCardModal();
  };
  function _renderGuildTitleGridItems(items, activeTitle) {
    return items.length ? items.map((t) => {
      const isAct = t.label === activeTitle;
      const isAiOrCustom = t.source === "ai" || t.source === "custom";
      const rarCls = `rar-${(t.rarity || "R").toLowerCase()}`;
      return `
        <div class="guild-codex-item ${rarCls}${t.unlocked ? " unlocked" : " locked"}${isAct ? " active" : ""}"
             data-guild-title="${_esc(t.label)}"
             onclick="${t.unlocked ? "selectGuildTitle(this.dataset.guildTitle)" : ""}"
             title="${_esc(t.tip || "")}">
          <div class="gcx-top">
            <span class="gcx-rar ${rarCls}">${t.source === "ai" ? "AI " : ""}${_esc(t.rarity || "R")}</span>
            <span class="gcx-cat">${_esc(t.category || "")}</span>
            ${isAiOrCustom ? `<button type="button" class="gcx-del" data-guild-title="${_esc(t.label)}" onclick="event.stopPropagation();deleteGuildTitleItem(this.dataset.guildTitle)" title="删除此称号">×</button>` : (t.unlocked ? (isAct ? `<span class="gcx-eq">佩戴中</span>` : "") : `<span class="gcx-lock">🔒</span>`)}
          </div>
          <div class="gcx-label">${_esc(t.label)}</div>
          <div class="gcx-tip">${_esc(t.tip || "")}${!t.unlocked && t.target > 1 ? `（进度 ${t.current}/${t.target}）` : ""}</div>
        </div>
      `;
    }).join("") : `<div class="empty-state">没有匹配的称号，换个关键词或取消「仅看已解锁」试试</div>`;
  }

  function _filterGuildTitlesForRender(gd) {
    const aiList = gd.ai_titles || [];
    const customList = gd.custom_titles || [];
    const allBuilt = gd.builtin_titles || [];
    const q = (fxRuntime.guildTitleQuery || "").trim().toLowerCase();
    const curCat = fxRuntime.guildTitleCat || "ALL";
    const onlyUnl = Boolean(fxRuntime.guildTitleOnlyUnlocked);
    let items = [];
    if (curCat === "ALL" || curCat === "AI_CUSTOM") {
      for (const t of customList) items.push({ ...t, unlocked: true, category: "自定义", source: "custom" });
      for (const t of aiList) items.push({ ...t, unlocked: true, category: "AI 专属", source: "ai" });
    }
    if (curCat !== "AI_CUSTOM") {
      for (const t of allBuilt) {
        if (curCat !== "ALL" && t.category !== curCat) continue;
        if (onlyUnl && !t.unlocked) continue;
        items.push(t);
      }
    }
    if (q) {
      items = items.filter((t) => (t.label || "").toLowerCase().includes(q) || (t.tip || "").toLowerCase().includes(q) || (t.category || "").toLowerCase().includes(q));
    }
    return items;
  }

  window.setGuildTitleQuery = (val) => {
    fxRuntime.guildTitleQuery = val || "";
    const gridEl = document.getElementById("guildCodexGrid");
    const gd = fxRuntime.guildData;
    if (gridEl && gd) {
      const p = _computeGuildProfile();
      const items = _filterGuildTitlesForRender(gd);
      gridEl.innerHTML = _renderGuildTitleGridItems(items, p.activeTitle);
      const cntEl = document.getElementById("guildTitleCountLbl");
      if (cntEl) cntEl.textContent = `当前展示 ${items.length} 个 · 点击已解锁称号即可佩戴`;
      return;
    }
    _renderGuildCardModal();
  };
  window.toggleGuildTitleUnlockedOnly = (checked) => {
    fxRuntime.guildTitleOnlyUnlocked = Boolean(checked);
    _renderGuildCardModal();
  };
  window.setGuildAchCat = (cat) => {
    fxRuntime.guildAchCat = cat || "ALL";
    _renderGuildCardModal();
  };

  window._setGuildAiStyleHint = (v) => {
    fxRuntime.guildAiStyleHint = v || "";
  };

  window.generateAiGuildTitles = async () => {
    if (fxRuntime.guildAiLoading) return;
    const styleEl = document.getElementById("guildAiStyleInput");
    const styleHint = styleEl ? styleEl.value.trim() : (fxRuntime.guildAiStyleHint || "").trim();
    fxRuntime.guildAiStyleHint = styleHint;
    fxRuntime.guildAiLoading = true;
    _renderGuildCardModal();
    try {
      const res = await window.api("/api/guild/ai-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ style_hint: styleHint }),
      });
      if (res && res.guild) {
        fxRuntime.guildData = res.guild;
        _enqueueUnlockedBanners(res.guild.newly_unlocked);
        _checkRinneSecretUnlockFromGuild(res.guild);
      }
      fxRuntime.guildTitleCat = "AI_CUSTOM";
      const cnt = (res && res.added && res.added.length) || 0;
      const dupTxt = res && res.skipped_duplicates ? `（已自动过滤 ${res.skipped_duplicates} 个与内置/已有重复项）` : "";
      if (typeof window.toast === "function") window.toast(`✨ AI 为你原创了 ${cnt} 个专属称号！${dupTxt}`);
      window.playAnimeSfx("gacha_ssr");
    } catch (e) {
      if (typeof window.toast === "function") window.toast("AI 生成称号失败：" + e.message, true);
    } finally {
      fxRuntime.guildAiLoading = false;
      _renderGuildCardModal();
    }
  };

  window.addCustomGuildTitle = async () => {
    const inp = document.getElementById("guildCustomTitleInput");
    const val = inp ? inp.value.trim() : "";
    if (!val) return;
    try {
      const res = await window.api("/api/guild/custom-title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: val }),
      });
      if (res && res.guild) fxRuntime.guildData = res.guild;
      if (window.state && window.state.settings) window.state.settings.guild_title = val;
      if (typeof window.toast === "function") window.toast(`已添加并佩戴自定义称号：${val}`);
      _renderGuildCardModal();
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message, true);
    }
  };

  window.deleteGuildTitleItem = async (label) => {
    try {
      const res = await window.api(`/api/guild/custom-title?label=${encodeURIComponent(label)}`, { method: "DELETE" });
      if (res && res.guild) {
        fxRuntime.guildData = res.guild;
        if (window.state && window.state.settings) window.state.settings.guild_title = res.guild.active_title || "";
      }
      _renderGuildCardModal();
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message, true);
    }
  };

  window.openGuildCardModal = async (initialTab = "profile") => {
    fxRuntime.guildTab = initialTab || "profile";
    if (!(window.state && Array.isArray(window.state.games) && window.state.games.length) && typeof window.gcEnsureGamesLoaded === "function") {
      await window.gcEnsureGamesLoaded();
    }
    _renderGuildCardModal();
    if (typeof window.openModal === "function") window.openModal("guildCardModal");
    await window.gcCheckAchievements();
  };

  window.selectGuildTitle = async (title) => {
    await _patchSettings({ guild_title: title });
    if (fxRuntime.guildData) fxRuntime.guildData.active_title = title;
    _renderGuildCardModal();
    if (typeof window.toast === "function") window.toast(`已佩戴称号：${title}`);
  };

  function _accentRgba(cs, alpha) {
    const rgb = (cs.getPropertyValue("--accent-rgb") || "").trim();
    if (rgb && /^\d+\s*,\s*\d+\s*,\s*\d+$/.test(rgb)) return `rgba(${rgb}, ${alpha})`;
    const hex = (cs.getPropertyValue("--accent") || "#0099ff").trim();
    if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
      const a = Math.max(0, Math.min(255, Math.round(alpha * 255))).toString(16).padStart(2, "0");
      return hex + a;
    }
    return `rgba(0, 153, 255, ${alpha})`;
  }

  window.exportGuildCardPng = () => {
    const p = _computeGuildProfile();
    const w = 1080, h = 640;
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d");
    const isLight = document.documentElement.dataset.themeMode === "light";
    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue("--accent").trim() || "#0099ff";
    const cyan = cs.getPropertyValue("--cyan").trim() || "#38bdf8";
    const textCol = isLight ? "#102036" : "#f1f5f9";
    const mutedCol = isLight ? "#4b627d" : "#94a3b8";

    const bg = ctx.createLinearGradient(0, 0, w, h);
    if (isLight) {
      bg.addColorStop(0, "#eef6ff");
      bg.addColorStop(1, "#ffffff");
    } else {
      bg.addColorStop(0, "#0b1220");
      bg.addColorStop(1, "#162138");
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Decorative glow
    const rad = ctx.createRadialGradient(160, 120, 20, 160, 120, 340);
    rad.addColorStop(0, _accentRgba(cs, 0.2));
    rad.addColorStop(1, "transparent");
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, w, h);

    // Border frame
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.strokeRect(24, 24, w - 48, h - 48);

    // Header text
    ctx.fillStyle = textCol;
    ctx.font = "900 38px 'Microsoft YaHei', sans-serif";
    ctx.fillText(p.nickname, 64, 102);

    ctx.fillStyle = accent;
    ctx.font = "800 22px 'Microsoft YaHei', sans-serif";
    ctx.fillText(`LV.${p.level}  ·  ${p.activeTitle}`, 64, 144);

    // XP Bar
    ctx.fillStyle = isLight ? "rgba(15,35,65,0.12)" : "rgba(255,255,255,0.12)";
    ctx.fillRect(64, 164, 520, 12);
    const xg = ctx.createLinearGradient(64, 0, 584, 0);
    xg.addColorStop(0, accent);
    xg.addColorStop(1, cyan);
    ctx.fillStyle = xg;
    ctx.fillRect(64, 164, Math.max(16, (520 * p.lvPct) / 100), 12);

    // Stats grid on left
    const boxes = [
      ["全平台总时长", `${p.totalHrs.toFixed(1)}h`],
      ["收录游戏", `${p.totalGames.toLocaleString()} 款`],
      ["制霸平台", `${p.platCount} 个`],
      ["解锁成就", `${p.achU.toLocaleString()} 项`],
      ["通关 / 白金", `${p.completed} 款`],
      ["AI 评测文", `${p.reviews} 篇`],
    ];
    boxes.forEach(([lbl, val], idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const bx = 64 + col * 265;
      const by = 218 + row * 108;
      ctx.fillStyle = isLight ? "rgba(255,255,255,0.88)" : "rgba(255,255,255,0.05)";
      ctx.fillRect(bx, by, 245, 90);
      ctx.strokeStyle = isLight ? "rgba(15,35,65,0.12)" : "rgba(255,255,255,0.1)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, by, 245, 90);
      ctx.fillStyle = mutedCol;
      ctx.font = "600 16px 'Microsoft YaHei', sans-serif";
      ctx.fillText(lbl, bx + 18, by + 32);
      ctx.fillStyle = textCol;
      ctx.font = "900 28px 'Microsoft YaHei', sans-serif";
      ctx.fillText(val, bx + 18, by + 70);
    });

    // Radar chart on right
    const rcx = 815, rcy = 340, R = 148, n = p.axes.length;
    const rpt = (i, frac) => {
      const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
      return [rcx + Math.cos(a) * R * frac, rcy + Math.sin(a) * R * frac];
    };
    [0.33, 0.66, 1].forEach((f) => {
      ctx.beginPath();
      p.axes.forEach((_, i) => {
        const [x, y] = rpt(i, f);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.strokeStyle = isLight ? "rgba(15,35,65,0.18)" : "rgba(255,255,255,0.18)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
    ctx.beginPath();
    p.axes.forEach((ax, i) => {
      const [x, y] = rpt(i, Math.max(0.15, ax.val / 100));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = _accentRgba(cs, 0.27);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = textCol;
    ctx.font = "700 17px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    p.axes.forEach((ax, i) => {
      const [x, y] = rpt(i, 1.24);
      ctx.fillText(`${ax.label} ${ax.val}`, x, y + 5);
    });
    ctx.textAlign = "left";

    // Watermark footer
    ctx.fillStyle = mutedCol;
    ctx.font = "600 15px 'Microsoft YaHei', sans-serif";
    ctx.fillText(`GameChronicle · 冒险者公会卡 · ${new Date().toISOString().slice(0, 10)}`, 64, h - 46);

    const safeNick = String(p.nickname || "player").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 32) || "player";
    const fname = `GameChronicle_GuildCard_${safeNick}.png`;
    const _triggerDl = (href, revokeAfter) => {
      const a = document.createElement("a");
      a.href = href;
      a.download = fname;
      a.click();
      if (revokeAfter) setTimeout(() => { try { URL.revokeObjectURL(href); } catch { } }, 10000);
      if (typeof window.toast === "function") window.toast("高清冒险者公会卡 PNG 已导出！");
      if (window.gcRecordEvent) window.gcRecordEvent("exports", 1);
    };
    try {
      if (typeof cv.toBlob === "function") {
        cv.toBlob((blob) => {
          if (!blob) {
            try { _triggerDl(cv.toDataURL("image/png"), false); } catch (e) { if (window.toast) window.toast("导出失败：" + (e.message || e), true); }
            return;
          }
          _triggerDl(URL.createObjectURL(blob), true);
        }, "image/png");
      } else {
        _triggerDl(cv.toDataURL("image/png"), false);
      }
    } catch (e) {
      if (typeof window.toast === "function") window.toast("导出失败：" + (e.message || e), true);
    }
  };

  /* =====================================================================
     7. 🖼 3x3 HALL OF FAME + 🕰 CROSS-ERA GAME MUSEUM (Dashboard Showcase)
     ===================================================================== */
  function _inferEraDecade(g) {
    const yr = Number(g.release_year || 0);
    if (yr >= 1975 && yr <= 2035) return Math.floor(yr / 10) * 10;
    const sub = String(g.sub_platform || "").toUpperCase();
    if (sub === "FC" || sub === "NES" || sub === "ATARI / 其它") return 1980;
    if (["SFC", "SNES", "MD", "PS1", "N64", "SS", "GB", "GBC", "GB / GBC", "PCE", "街机 ARCADE"].includes(sub)) return 1990;
    if (["PS2", "DC", "NGC", "GBA", "NDS", "PSP", "WII", "XBOX / 360"].includes(sub)) return 2000;
    if (["3DS", "WII U", "PSV", "PS3", "PS4", "XBOX ONE", "XBOX 360"].includes(sub)) return 2010;
    if (["PS5", "XSX", "NS2", "SWITCH", "SWITCH 模拟", "PC XGP"].includes(sub)) return 2020;
    if (g.platform === "Switch / NS2") return 2020;
    return 0;
  }

  function _getHofSlots() {
    const raw = Array.isArray(_s().hall_of_fame_ids) ? _s().hall_of_fame_ids : [];
    const out = [];
    for (let i = 0; i < 9; i++) {
      const id = raw[i] ? Number(raw[i]) : null;
      out.push(id && Number.isFinite(id) ? id : null);
    }
    return out;
  }

  window.toggleDashShowcaseFold = () => {
    fxRuntime.showcaseFolded = !fxRuntime.showcaseFolded;
    try { localStorage.setItem("gc_showcase_folded", fxRuntime.showcaseFolded ? "1" : "0"); } catch { }
    window.renderDashShowcase();
  };

  window.renderDashShowcase = () => {
    const body = document.getElementById("dashShowcaseBody");
    const titleEl = document.getElementById("dashShowcaseTitle");
    const foldBtn = document.getElementById("btnToggleShowcaseFold");
    if (!body) return;

    if (foldBtn) foldBtn.textContent = fxRuntime.showcaseFolded ? "展开 ▾" : "收起 ▴";
    if (fxRuntime.showcaseFolded) {
      body.style.display = "none";
      return;
    }
    body.style.display = "block";

    const vis = _visGames();
    const byId = new Map(vis.map((g) => [Number(g.id), g]));

    if (fxRuntime.showcaseTab === "hof") {
      if (titleEl) titleEl.textContent = "🖼 人生必玩 3×3 生涯九宫格";
      const slots = _getHofSlots();
      const filledCount = slots.filter((id) => id && byId.has(id)).length;
      body.innerHTML = `
        <div class="hof-toolbar">
          <span class="muted" style="font-size:12px">已陈列 <strong>${filledCount} / 9</strong> 款生涯神作 · 点击格位挑选更换，支持直接拖动卡片交换位置</span>
          <div class="row-inline" style="gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-sm btn-outline" onclick="autoFillHof()">✨ 智能推荐填充</button>
            <button type="button" class="btn btn-sm btn-accent" onclick="exportHofPng()" ${filledCount === 0 ? "disabled" : ""}>📸 导出 3×3 分享图</button>
          </div>
        </div>
        <div class="hof-grid" id="gcHofGrid">
          ${slots.map((gid, idx) => {
            const g = gid ? byId.get(gid) : null;
            if (!g) {
              return `
                <div class="hof-slot" data-hof-idx="${idx}" onclick="openHofPicker(${idx})" title="点击选择第 ${idx + 1} 格神作，或将已有卡片拖到此格">
                  <span class="hof-slot-idx">${idx + 1}</span>
                  <div class="hof-slot-empty"><span>＋</span><span>挑选神作</span></div>
                </div>
              `;
            }
            const cov = typeof window.resolveGameCoverUrl === "function" ? window.resolveGameCoverUrl(g, null, 480) : "";
            const covHtml = cov
              ? `<img class="hof-slot-img" src="${_esc(cov)}" loading="lazy" decoding="async" draggable="false" alt="" />`
              : `<div class="hof-slot-fallback">${_esc(String(g.name || "?").slice(0, 2))}</div>`;
            return `
              <div class="hof-slot filled" data-hof-idx="${idx}" draggable="true" onclick="openGameDetail(${g.id})" title="${_esc(g.name)} · 点击查看详情，按住拖动可交换格位">
                <span class="hof-slot-idx">${idx + 1}</span>
                <button type="button" class="hof-slot-edit" onclick="event.stopPropagation();openHofPicker(${idx})">更换</button>
                ${covHtml}
                <div class="hof-slot-overlay">
                  <span class="hof-slot-title">${_esc(g.name)}</span>
                  <span class="hof-slot-hrs">${_fmtH(g.total_seconds)}h</span>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
      // Bind smooth direct drag-to-swap on all 9 Hall-of-Fame slots
      let hofDragFrom = -1;
      body.querySelectorAll("#gcHofGrid .hof-slot").forEach((slotEl) => {
        const sIdx = Number(slotEl.dataset.hofIdx);
        slotEl.addEventListener("dragstart", (ev) => {
          // Avoid triggering outer Dashboard layout card drag when dragging a 3x3 slot
          ev.stopPropagation();
          hofDragFrom = sIdx;
          slotEl.classList.add("gc-hof-dragging");
          try { ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", `hof:${sIdx}`); } catch { }
        });
        slotEl.addEventListener("dragend", (ev) => {
          ev.stopPropagation();
          hofDragFrom = -1;
          slotEl.classList.remove("gc-hof-dragging");
          body.querySelectorAll("#gcHofGrid .hof-slot.gc-hof-over").forEach((x) => x.classList.remove("gc-hof-over"));
        });
        slotEl.addEventListener("dragover", (ev) => {
          if (hofDragFrom < 0 || hofDragFrom === sIdx) return;
          ev.preventDefault();
          ev.stopPropagation();
          slotEl.classList.add("gc-hof-over");
        });
        slotEl.addEventListener("dragleave", () => slotEl.classList.remove("gc-hof-over"));
        slotEl.addEventListener("drop", async (ev) => {
          if (hofDragFrom < 0 || hofDragFrom === sIdx) return;
          ev.preventDefault();
          ev.stopPropagation();
          slotEl.classList.remove("gc-hof-over");
          const from = hofDragFrom;
          hofDragFrom = -1;
          const cur = _getHofSlots();
          const tmp = cur[from];
          cur[from] = cur[sIdx];
          cur[sIdx] = tmp;
          await _patchSettings({ hall_of_fame_ids: cur });
          if (window.playAnimeSfx) window.playAnimeSfx("click");
          if (typeof toast === "function") toast(`已交换第 ${from + 1} 格与第 ${sIdx + 1} 格神作位置`);
          renderDashShowcase();
        });
      });
    } else {
      if (titleEl) titleEl.textContent = "🕰 跨世代个人游戏编年史博物馆";
      const ERA_META = [
        { dec: 1980, name: "1980s", sub: "红白机与黄金启蒙时代" },
        { dec: 1990, name: "1990s", sub: "SFC / PS1 / N64 / 街机爆发" },
        { dec: 2000, name: "2000s", sub: "PS2 / GBA / Wii / 3D 浪潮" },
        { dec: 2010, name: "2010s", sub: "高清开放世界与 3DS/Switch" },
        { dec: 2020, name: "2020s", sub: "次世代主机与 Switch 2 纪元" },
      ];
      const buckets = new Map(ERA_META.map((e) => [e.dec, []]));
      for (const g of vis) {
        const d = _inferEraDecade(g);
        if (buckets.has(d)) buckets.get(d).push(g);
      }
      const cards = ERA_META.map((e) => {
        const list = (buckets.get(e.dec) || []).sort((a, b) => (Number(b.total_seconds || 0) - Number(a.total_seconds || 0)) || (Number(b.screenshot_count || 0) - Number(a.screenshot_count || 0)));
        const sumSec = list.reduce((acc, x) => acc + Number(x.total_seconds || 0), 0);
        const top4 = list.slice(0, 4);
        return `
          <div class="era-card">
            <div class="era-card-head">
              <span class="era-decade">${e.name}</span>
              <span class="era-subtitle">${e.sub}</span>
            </div>
            <div class="era-stats">
              <span>收录 <strong>${list.length}</strong> 款</span>
              <span>累计 <strong>${_fmtH(sumSec)}h</strong></span>
            </div>
            ${top4.length ? `
              <div class="era-games-grid">
                ${top4.map((g) => {
                  const cov = typeof window.resolveGameCoverUrl === "function" ? window.resolveGameCoverUrl(g, null, 240) : "";
                  return `
                    <div class="era-mini-game" onclick="openGameDetail(${g.id})" title="${_esc(g.name)} (${_fmtH(g.total_seconds)}h)">
                      <div class="era-mini-cov">${cov ? `<img src="${_esc(cov)}" loading="lazy" decoding="async" alt="" />` : `<span>${_esc(String(g.name || "?").slice(0, 2))}</span>`}</div>
                      <div class="era-mini-name">${_esc(g.name)}</div>
                    </div>
                  `;
                }).join("")}
              </div>
            ` : `<div class="muted" style="font-size:12px;padding:12px 0">暂未收录该年代作品</div>`}
          </div>
        `;
      }).join("");
      body.innerHTML = `
        <div class="hof-toolbar" style="margin-bottom:10px">
          <span class="muted" style="font-size:12px">按发售年代串联跨越 40 年的游戏足迹 · 查看「跨时空补课」重逢记录与平台/类型品味演变曲线</span>
          <button type="button" class="btn btn-sm btn-accent" onclick="openDecadesGalaxyModal()">🌌 展开跨年代游戏人生星河</button>
        </div>
        <div class="era-timeline-scroll">${cards}</div>`;
    }
  };

  window.openHofPicker = (slotIdx) => {
    fxRuntime.hofPickSlot = slotIdx;
    const t = document.getElementById("hofPickTitle");
    if (t) t.textContent = `🖼 选择第 ${slotIdx + 1} 格人生必玩神作`;
    const q = document.getElementById("hofPickSearch");
    if (q) q.value = "";
    _renderHofPickList();
    if (typeof window.openModal === "function") window.openModal("hofPickModal");
    if (q) setTimeout(() => q.focus(), 60);
  };

  function _renderHofPickList() {
    const listEl = document.getElementById("hofPickList");
    if (!listEl) return;
    const q = ((document.getElementById("hofPickSearch") || {}).value || "").trim().toLowerCase();
    const vis = _visGames();
    const filtered = vis
      .filter((g) => !q || (window.gcMatchGameQuery ? window.gcMatchGameQuery(g, q) : ((g.name || "").toLowerCase().includes(q) || (g.platform || "").toLowerCase().includes(q) || (g.sub_platform || "").toLowerCase().includes(q))))
      .sort((a, b) => (Number(b.total_seconds || 0) - Number(a.total_seconds || 0)) || (Number(b.rating || 0) - Number(a.rating || 0)))
      .slice(0, 50);

    listEl.innerHTML = filtered.length
      ? filtered.map((g) => {
          const cov = typeof window.resolveGameCoverUrl === "function" ? window.resolveGameCoverUrl(g, null, 240) : "";
          return `
            <div class="hof-pick-row" onclick="pickHofGame(${g.id})">
              <div class="hof-pick-cov">${cov ? `<img src="${_esc(cov)}" loading="lazy" alt="" />` : `<span>${_esc(String(g.name || "?").slice(0, 2))}</span>`}</div>
              <div style="flex:1;min-width:0">
                <div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_esc(g.name)}</div>
                <div class="muted" style="font-size:11.5px">${_esc(g.platform)}${g.sub_platform ? ` · ${_esc(g.sub_platform)}` : ""} · ⏱ ${_fmtH(g.total_seconds)}h</div>
              </div>
            </div>
          `;
        }).join("")
      : `<div class="empty-state">没有找到匹配的游戏</div>`;
  }

  window.pickHofGame = async (gameId) => {
    const slots = _getHofSlots();
    if (gameId) {
      // Avoid duplicates by clearing old slot if already placed elsewhere
      const prevIdx = slots.indexOf(Number(gameId));
      if (prevIdx >= 0 && prevIdx !== fxRuntime.hofPickSlot) slots[prevIdx] = null;
      slots[fxRuntime.hofPickSlot] = Number(gameId);
    } else {
      slots[fxRuntime.hofPickSlot] = null;
    }
    await _patchSettings({ hall_of_fame_ids: slots });
    if (typeof window.closeModal === "function") window.closeModal("hofPickModal");
    window.renderDashShowcase();
    if (window.gcCheckAchievements) window.gcCheckAchievements();
  };

  window.autoFillHof = async () => {
    const vis = _visGames();
    const ranked = [...vis]
      .sort((a, b) => {
        const sa = Number(a.rating || 0) * 12000 + Number(a.total_seconds || 0) + (a.status === "perfect" ? 50000 : a.status === "completed" ? 20000 : 0);
        const sb = Number(b.rating || 0) * 12000 + Number(b.total_seconds || 0) + (b.status === "perfect" ? 50000 : b.status === "completed" ? 20000 : 0);
        return sb - sa;
      })
      .slice(0, 9)
      .map((g) => Number(g.id));
    await _patchSettings({ hall_of_fame_ids: ranked });
    window.renderDashShowcase();
    if (typeof window.toast === "function") window.toast("已按游玩时长与评分智能填入 9 款代表作，可随时点击更换！");
    if (window.gcCheckAchievements) window.gcCheckAchievements();
  };

  window.exportHofPng = async () => {
    const vis = _visGames();
    const byId = new Map(vis.map((g) => [Number(g.id), g]));
    const slots = _getHofSlots();
    const W = 1200, H = 960;
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");
    const isLight = document.documentElement.dataset.themeMode === "light";
    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue("--accent").trim() || "#0099ff";
    const textCol = isLight ? "#102036" : "#f8fafc";
    const mutedCol = isLight ? "#4b627d" : "#94a3b8";

    ctx.fillStyle = isLight ? "#f0f7ff" : "#0b111e";
    ctx.fillRect(0, 0, W, H);
    const p = _computeGuildProfile();
    ctx.fillStyle = textCol;
    ctx.font = "900 34px 'Microsoft YaHei', sans-serif";
    ctx.fillText(`${p.nickname} 的人生必玩 3×3 游戏殿堂`, 44, 68);
    ctx.fillStyle = accent;
    ctx.font = "700 18px 'Microsoft YaHei', sans-serif";
    ctx.fillText(`LV.${p.level} · ${p.activeTitle} · 累计 ${p.totalHrs.toFixed(1)} 小时`, 44, 102);

    const loadImg = (url) => new Promise((resolve) => {
      if (!url) return resolve(null);
      let done = false;
      const finish = (res) => { if (!done) { done = true; clearTimeout(t); resolve(res); } };
      const t = setTimeout(() => finish(null), 4000);
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => finish(im);
      im.onerror = () => finish(null);
      im.src = url;
    });

    const cellW = 356, cellH = 236, gap = 22, startX = 44, startY = 132;
    const loadedImgs = await Promise.all(slots.map((sid) => {
      const g = sid ? byId.get(sid) : null;
      if (!g) return Promise.resolve(null);
      const url = typeof window.resolveGameCoverUrl === "function" ? window.resolveGameCoverUrl(g, null, 480) : "";
      return loadImg(url);
    }));
    for (let i = 0; i < 9; i++) {
      const col = i % 3, row = Math.floor(i / 3);
      const x = startX + col * (cellW + gap);
      const y = startY + row * (cellH + gap);
      const g = slots[i] ? byId.get(slots[i]) : null;
      ctx.fillStyle = isLight ? "#ffffff" : "#151f33";
      ctx.fillRect(x, y, cellW, cellH);
      if (g) {
        const im = loadedImgs[i];
        if (im) {
          const sr = im.width / im.height;
          const dr = cellW / cellH;
          let sx = 0, sy = 0, sw = im.width, sh = im.height;
          if (sr > dr) { sw = im.height * dr; sx = (im.width - sw) / 2; }
          else { sh = im.width / dr; sy = (im.height - sh) / 2; }
          ctx.drawImage(im, sx, sy, sw, sh, x, y, cellW, cellH);
        } else {
          ctx.fillStyle = _accentRgba(cs, 0.16);
          ctx.fillRect(x, y, cellW, cellH);
          ctx.fillStyle = textCol;
          ctx.font = "900 44px 'Microsoft YaHei', sans-serif";
          ctx.fillText(String(g.name || "?").slice(0, 2), x + 22, y + 128);
        }
        const grad = ctx.createLinearGradient(0, y + cellH - 86, 0, y + cellH);
        grad.addColorStop(0, "transparent");
        grad.addColorStop(1, "rgba(5,10,18,0.9)");
        ctx.fillStyle = grad;
        ctx.fillRect(x, y + cellH - 86, cellW, 86);
        ctx.fillStyle = "#ffffff";
        ctx.font = "800 18px 'Microsoft YaHei', sans-serif";
        const gName = String(g.name || "");
        const nm = gName.length > 18 ? gName.slice(0, 17) + "…" : gName;
        ctx.fillText(nm, x + 14, y + cellH - 18);
        ctx.fillStyle = "#fde047";
        ctx.font = "700 15px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(`${_fmtH(g.total_seconds)}h`, x + cellW - 14, y + cellH - 18);
        ctx.textAlign = "left";
      }
      ctx.strokeStyle = _accentRgba(cs, 0.53);
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, cellW, cellH);
    }

    ctx.fillStyle = mutedCol;
    ctx.font = "600 15px 'Microsoft YaHei', sans-serif";
    ctx.fillText(`Generated by GameChronicle · ${new Date().toISOString().slice(0, 10)}`, 44, H - 24);

    const safeNick = String(p.nickname || "player").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 32) || "player";
    const fname = `GameChronicle_3x3_${safeNick}.png`;
    const _dlHof = (href, revokeAfter) => {
      const a = document.createElement("a");
      a.href = href;
      a.download = fname;
      a.click();
      if (revokeAfter) setTimeout(() => { try { URL.revokeObjectURL(href); } catch { } }, 10000);
      if (typeof window.toast === "function") window.toast("人生必玩 3×3 九宫格分享图已导出！");
      if (window.gcRecordEvent) window.gcRecordEvent("exports", 1);
    };
    try {
      if (typeof cv.toBlob === "function") {
        cv.toBlob((blob) => {
          if (!blob) {
            try { _dlHof(cv.toDataURL("image/png"), false); } catch (e) { if (window.toast) window.toast("导出失败：" + (e.message || e), true); }
            return;
          }
          _dlHof(URL.createObjectURL(blob), true);
        }, "image/png");
      } else {
        _dlHof(cv.toDataURL("image/png"), false);
      }
    } catch (e) {
      if (typeof window.toast === "function") window.toast("导出失败：" + (e.message || e), true);
    }
  };

  /* =====================================================================
     8. UNIFIED FX CONFIG SYNC & SETTINGS UI
     ===================================================================== */
  window.applyAnimeFxConfig = (settingsObj) => {
    const s = settingsObj || _s();
    document.documentElement.classList.toggle("gc-fx-holo", s.fx_card_holo !== false);
    document.documentElement.classList.toggle("gc-fx-anim", s.fx_countup !== false);
    if (typeof window.gcSyncKineticConfig === "function") window.gcSyncKineticConfig();
    _syncParticles(true);
    window.fillFxSettingsForm(s);
  };

  window.fillFxSettingsForm = (settingsObj) => {
    const s = settingsObj || _s();
    const setChk = (id, key, def) => {
      const el = document.getElementById(id);
      if (el) el.checked = s[key] === undefined ? def : Boolean(s[key]);
    };
    setChk("setFxParticles", "fx_particles", true);
    setChk("setFxCardHolo", "fx_card_holo", true);
    setChk("setFxClickSparkle", "fx_click_sparkle", true);
    setChk("setFxConfetti", "fx_confetti", true);
    setChk("setFxCountup", "fx_countup", true);
    setChk("setFxSound", "fx_sound", false);

    const den = document.getElementById("setFxParticleDensity");
    if (den) den.value = s.fx_particle_density || "medium";
    const sp = document.getElementById("setFxSoundPack");
    if (sp) sp.value = s.fx_sound_pack || "switch";

    const preset = s.fx_preset || "light";
    document.querySelectorAll("#fxPresetRow .fx-preset-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.fxpreset === preset);
    });
  };

  window.applyFxPreset = async (presetKey) => {
    const cfg = FX_PRESETS[presetKey];
    if (!cfg) return;
    await _patchSettings(cfg);
    if (presetKey === "full") window.playAnimeSfx("ach");
    if (typeof window.toast === "function") {
      const names = { off: "⚡ 已切换为「极速零特效」模式", light: "✨ 已切换为「轻盈动感」模式", full: "🌸 已切换为「满血二次元」模式" };
      window.toast(names[presetKey] || "特效预设已更新");
    }
  };

  function _bindFxEvents() {
    // Showcase tabs
    document.querySelectorAll("#dashShowcaseTabToggle .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#dashShowcaseTabToggle .seg-btn").forEach((x) => x.classList.remove("active"));
        btn.classList.add("active");
        fxRuntime.showcaseTab = btn.dataset.sctab || "hof";
        if (fxRuntime.showcaseFolded) {
          fxRuntime.showcaseFolded = false;
          try { localStorage.setItem("gc_showcase_folded", "0"); } catch { }
        }
        window.renderDashShowcase();
      });
    });

    // HoF Picker search
    const hofSearch = document.getElementById("hofPickSearch");
    if (hofSearch) hofSearch.addEventListener("input", _renderHofPickList);

    // Gacha pool selectors
    ["gachaPoolMode", "gachaPoolPlatform"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", _updateGachaPoolCount);
    });

    // Settings FX live-save controls
    const liveToggleMap = [
      ["setFxParticles", "fx_particles"],
      ["setFxCardHolo", "fx_card_holo"],
      ["setFxClickSparkle", "fx_click_sparkle"],
      ["setFxConfetti", "fx_confetti"],
      ["setFxCountup", "fx_countup"],
      ["setFxSound", "fx_sound"],
    ];
    liveToggleMap.forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("change", async () => {
        if (window.state && window.state.settings) window.state.settings[key] = el.checked;
        await _patchSettings({ [key]: el.checked, fx_preset: "custom" });
        if (key === "fx_sound" && el.checked) window.playAnimeSfx("nav", true);
      });
    });

    const den = document.getElementById("setFxParticleDensity");
    if (den) den.addEventListener("change", async () => {
      if (window.state && window.state.settings) window.state.settings.fx_particle_density = den.value;
      await _patchSettings({ fx_particle_density: den.value });
      if (typeof window.toast === "function") window.toast("粒子密度已更新");
    });
    const sp = document.getElementById("setFxSoundPack");
    if (sp) sp.addEventListener("change", async () => {
      const val = sp.value;
      if (window.state && window.state.settings) window.state.settings.fx_sound_pack = val;
      window.playAnimeSfx("ach", true, val);
      await _patchSettings({ fx_sound_pack: val });
      const labels = { switch: "Switch 清脆咔哒", console: "PS5 主机拟物音", anime: "日系治愈星铃", retro: "复古 8-bit 像素" };
      if (typeof window.toast === "function") window.toast(`音效风格已切换为：${labels[val] || val}`);
    });

    // Pause particles, confetti & decorative CSS pulses cleanly when tab hidden or window unfocused
    document.addEventListener("visibilitychange", () => {
      _syncWindowIdleState();
    });
    window.addEventListener("blur", () => {
      fxRuntime.windowFocused = false;
      _syncWindowIdleState();
    });
    window.addEventListener("focus", () => {
      fxRuntime.windowFocused = true;
      _syncWindowIdleState();
    });
    window.addEventListener("pointermove", () => {
      if (!fxRuntime.windowFocused && !document.hidden) {
        fxRuntime.windowFocused = true;
        _syncWindowIdleState();
      }
    }, { passive: true });
    window.addEventListener("resize", () => {
      const cv = document.getElementById("gcParticleCanvas");
      if (cv && _shouldParticlesRun()) _resizeParticleCanvas(cv);
    });
    window.addEventListener("scroll", () => {
      fxRuntime.particleScrollPauseUntil = performance.now() + 180;
    }, { passive: true });

    // React to theme attribute changes (when user previews/switches themes in Theme Studio!)
    const mo = new MutationObserver(() => {
      fxRuntime.sparklePalette = null;
      _syncParticles(true);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-theme-mode", "data-theme-craft"] });
  }

  // Expose live tracking pause & theme switch sync hooks
  window.gcSyncThemeParticles = () => {
    fxRuntime.sparklePalette = null;
    _syncParticles(true);
  };
  window.gcOnTrackerStatusUpdate = () => {
    _syncParticles(false);
    if (typeof window.renderMascot === "function") window.renderMascot();
  };

  /* =====================================================================
     BOOTSTRAP
     ===================================================================== */
  function _initAnimeFx() {
    _bindClickSparkle();
    _bind3dCardTilt();
    _bindFxEvents();
    // Apply once settings arrive (poll lightly if bootstrap hasn't resolved yet)
    const waitBoot = setInterval(() => {
      if (window.state && window.state.settings && Object.keys(window.state.settings).length) {
        clearInterval(waitBoot);
        window.applyAnimeFxConfig(window.state.settings);
        if (window.state.games && window.state.games.length) {
          window.renderDashShowcase();
          window.gcDecorateGameCards();
        }
        if (window.gcCheckAchievements) window.gcCheckAchievements();
      }
    }, 150);
    setTimeout(() => clearInterval(waitBoot), 8000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", _initAnimeFx);
  } else {
    _initAnimeFx();
  }
})();
