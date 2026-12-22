/* ============================================================================
   GameChronicle · Kinetic Motion & Tactile Engine
   Powers:
   1. Native View Transitions API Hero Cover Morph (Shelf <-> Game Detail)
   2. Cinema Parallax Hero Backdrop + Crossfade on Game Detail
   3. Spring-Sliding Pill Indicators (#mainNav & #detailSubtabs)
   4. Proximity Display-Case Border Spotlight (GPU-only, zero full-DOM scans)
   5. Tactile Click Ripple & 18ms Stagger Card Entrance
   6. 3D Interactive Physical Game Case / Cartridge Inspector
   7. Archive Completion Stamp Ritual & Live Time-of-Day Atmosphere
   ============================================================================ */
(() => {
  "use strict";

  const reducedMotionMq = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");

  function _kineticEnabled() {
    if (reducedMotionMq && reducedMotionMq.matches) return false;
    const s = (window.state && window.state.settings) || {};
    return s.fx_countup !== false;
  }

  function _syncKineticRootClass() {
    const on = _kineticEnabled();
    document.documentElement.classList.toggle("gc-kinetic-on", on);
    document.documentElement.classList.toggle("gc-tod-on", on);
  }
  window.gcSyncKineticConfig = () => {
    _syncKineticRootClass();
    _syncTimeOfDayAtmosphere();
  };

  /* ==========================================================================
     1. SPRING-SLIDING PILL INDICATORS (#mainNav & #detailSubtabs)
     ========================================================================== */
  let _navSliderEl = null;
  let _subtabSliderEl = null;

  function syncNavSlider(immediate = false) {
    const nav = document.getElementById("mainNav");
    if (!nav) return;
    const active = nav.querySelector(".nav-item.active");
    if (!active) return;
    if (!_navSliderEl || !_navSliderEl.isConnected) {
      _navSliderEl = document.createElement("div");
      _navSliderEl.className = "gc-nav-slider";
      nav.prepend(_navSliderEl);
    }
    nav.classList.add("gc-has-slider");
    const y = active.offsetTop;
    const h = active.offsetHeight;
    if (immediate) _navSliderEl.style.transition = "none";
    _navSliderEl.style.transform = `translate3d(0, ${y}px, 0)`;
    _navSliderEl.style.height = `${h}px`;
    _navSliderEl.classList.add("ready");
    if (immediate) {
      void _navSliderEl.offsetHeight;
      _navSliderEl.style.transition = "";
    }
  }

  function syncSubtabSlider(immediate = false) {
    const bar = document.getElementById("detailSubtabs");
    if (!bar) return;
    const active = bar.querySelector(".subtab.active");
    if (!active || !active.offsetWidth) return;
    if (!_subtabSliderEl || !_subtabSliderEl.isConnected) {
      _subtabSliderEl = document.createElement("div");
      _subtabSliderEl.className = "gc-subtab-slider";
      bar.appendChild(_subtabSliderEl);
    }
    const x = active.offsetLeft;
    const w = active.offsetWidth;
    if (immediate) _subtabSliderEl.style.transition = "none";
    _subtabSliderEl.style.transform = `translate3d(${x}px, 0, 0)`;
    _subtabSliderEl.style.width = `${w}px`;
    _subtabSliderEl.classList.add("ready");
    if (immediate) {
      void _subtabSliderEl.offsetHeight;
      _subtabSliderEl.style.transition = "";
    }
  }

  window.gcSyncNavSlider = syncNavSlider;
  window.gcSyncSubtabSlider = syncSubtabSlider;

  /* ==========================================================================
     2. PROXIMITY DISPLAY-CASE BORDER SPOTLIGHT (Zero Full-DOM Scans!)
     ========================================================================== */
  function _initBorderSpotlight() {
    let litCards = new Set();
    let rafId = 0;
    let lastX = 0;
    let lastY = 0;
    let lastTarget = null;

    const clearLit = () => {
      for (const el of litCards) {
        el.style.setProperty("--gc-spot-o", "0");
      }
      litCards.clear();
    };

    const update = () => {
      rafId = 0;
      if (!_kineticEnabled() || document.hidden || !lastTarget || !lastTarget.closest) {
        clearLit();
        return;
      }
      const container = lastTarget.closest(".game-grid:not(.vnext-shelf-active), .kpi-grid, .gc-dash-grid");
      if (!container) {
        clearLit();
        return;
      }
      const nextLit = new Set();
      const candidates = new Set();
      if (container.classList.contains("kpi-grid") || container.classList.contains("gc-dash-grid")) {
        container.querySelectorAll(".kpi-card, .dash-bento-card").forEach((c) => candidates.add(c));
      } else {
        const hitCard = lastTarget.closest(".game-card");
        if (hitCard) {
          candidates.add(hitCard);
          let prev = hitCard.previousElementSibling;
          let next = hitCard.nextElementSibling;
          for (let i = 0; i < 6 && prev; i++, prev = prev.previousElementSibling) {
            if (prev.matches && prev.matches(".game-card")) candidates.add(prev);
          }
          for (let i = 0; i < 6 && next; i++, next = next.nextElementSibling) {
            if (next.matches && next.matches(".game-card")) candidates.add(next);
          }
        }
      }

      for (const el of candidates) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const dx = lastX < r.left ? r.left - lastX : (lastX > r.right ? lastX - r.right : 0);
        const dy = lastY < r.top ? r.top - lastY : (lastY > r.bottom ? lastY - r.bottom : 0);
        const dist = Math.hypot(dx, dy);
        if (dist < 150) {
          el.style.setProperty("--gc-spot-x", `${(lastX - r.left).toFixed(1)}px`);
          el.style.setProperty("--gc-spot-y", `${(lastY - r.top).toFixed(1)}px`);
          el.style.setProperty("--gc-spot-o", String(Math.max(0.18, 1 - dist / 160).toFixed(2)));
          nextLit.add(el);
        }
      }

      for (const old of litCards) {
        if (!nextLit.has(old)) old.style.setProperty("--gc-spot-o", "0");
      }
      litCards = nextLit;
    };

    document.addEventListener("pointermove", (ev) => {
      if (document.hidden || !_kineticEnabled()) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      lastTarget = ev.target;
      if (!rafId) rafId = requestAnimationFrame(update);
    }, { passive: true });

    document.addEventListener("pointerleave", clearLit, { passive: true });
    window.addEventListener("scroll", clearLit, { passive: true });
  }

  /* ==========================================================================
     3. TACTILE POINTER RIPPLE (Replaces chaotic sparkles on Craft themes)
     ========================================================================== */
  function _initClickRipple() {
    document.addEventListener("click", (ev) => {
      if (!_kineticEnabled()) return;
      const s = (window.state && window.state.settings) || {};
      if (s.fx_click_sparkle === false || document.documentElement.dataset.themeCraft !== "1") return;
      if (window.gcIsRecapFilmOpen && window.gcIsRecapFilmOpen()) return;
      if (ev.clientX <= 0 && ev.clientY <= 0) return;
      const target = ev.target && ev.target.closest
        ? ev.target.closest("button, .nav-item, .subtab, .seg-btn, .pill, .game-card, .theme-swatch-card")
        : null;
      if (!target) return;
      const wave = document.createElement("span");
      wave.className = "gc-ripple-wave";
      wave.style.left = `${ev.clientX}px`;
      wave.style.top = `${ev.clientY}px`;
      document.body.appendChild(wave);
      setTimeout(() => wave.remove(), 440);
    }, { passive: true });
  }

  /* ==========================================================================
     4. CINEMA PARALLAX HERO BACKDROP ON GAME DETAIL
     ========================================================================== */
  let _heroParallaxRaf = 0;

  function _updateHeroParallax() {
    _heroParallaxRaf = 0;
    const hero = document.getElementById("detailHero");
    if (!hero || !window.state || window.state.activeView !== "game-detail") return;
    const bg = hero.querySelector(".gc-hero-cinema-bg");
    if (!bg) return;
    const y = Math.min(260, Math.max(0, window.scrollY || 0));
    bg.style.setProperty("--gc-hero-py", `${(y * 0.24).toFixed(1)}px`);
  }

  window.addEventListener("scroll", () => {
    if (!_kineticEnabled()) return;
    if (!window.state || window.state.activeView !== "game-detail") return;
    if (!_heroParallaxRaf) _heroParallaxRaf = requestAnimationFrame(_updateHeroParallax);
  }, { passive: true });

  let _cinemaSeq = 0;

  window.gcApplyDetailCinemaBackdrop = (heroEl, imgSrc, isCoverFallback = false) => {
    const seq = ++_cinemaSeq;
    if (!heroEl) return;
    let bg = heroEl.querySelector(".gc-hero-cinema-bg");
    if (!bg) {
      bg = document.createElement("div");
      bg.className = "gc-hero-cinema-bg";
      bg.innerHTML = `<img class="gc-hero-cinema-img" alt="" decoding="async" /><div class="gc-hero-cinema-scrim"></div>`;
      heroEl.prepend(bg);
    }
    const img = bg.querySelector(".gc-hero-cinema-img");
    if (!img) return;
    if (!imgSrc) {
      img.onload = null;
      img.onerror = null;
      img.removeAttribute("src");
      img.classList.remove("visible");
      return;
    }
    img.classList.toggle("is-cover-fallback", Boolean(isCoverFallback));
    const reveal = () => {
      requestAnimationFrame(() => {
        if (seq !== _cinemaSeq || !img.isConnected) return;
        img.classList.add("visible");
      });
    };
    if (img.getAttribute("src") === imgSrc && img.complete && img.naturalWidth > 0) {
      reveal();
    } else {
      img.classList.remove("visible");
      img.onload = () => {
        if (seq === _cinemaSeq && img.isConnected) reveal();
      };
      img.onerror = () => {
        if (seq === _cinemaSeq && img.isConnected) img.classList.remove("visible");
      };
      img.src = imgSrc;
    }
    _updateHeroParallax();
  };

  /* ==========================================================================
     5. GPU FLIP HERO COVER FLIGHT (Shelf <-> Detail)
     ========================================================================== */
  let _activeFlyCleanup = null;

  function _cancelActiveFly() {
    if (typeof _activeFlyCleanup === "function") {
      const fn = _activeFlyCleanup;
      _activeFlyCleanup = null;
      fn(false);
    }
  }

  function _isVisibleInViewport(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    return r.width > 12 && r.height > 12 && r.bottom > 0 && r.top < window.innerHeight;
  }

  function _findShelfCoverWrap(gameId) {
    return document.querySelector(
      `#gamesGrid .game-card[data-gid="${gameId}"] .game-cover-wrap, #gamesGrid .vnext-case[data-gid="${gameId}"] .vnext-case-art`
    );
  }

  function _computeHeroCoverRect(wrapEl, natW, natH) {
    const boxRect = wrapEl.getBoundingClientRect();
    let renderW = boxRect.width;
    let renderH = (natW > 0 && natH > 0) ? (renderW * (natH / natW)) : boxRect.height;
    if (renderH > 340 && natW > 0 && natH > 0) {
      renderH = 340;
      renderW = renderH * (natW / natH);
    }
    const containerH = Math.max(boxRect.height, renderH, 110);
    return {
      left: boxRect.left + (boxRect.width - renderW) / 2,
      top: boxRect.top + (containerH - renderH) / 2,
      width: renderW,
      height: renderH,
    };
  }

  window.gcRunHeroCoverTransition = (direction, gameId, domMutateFn) => {
    _cancelActiveFly();
    if (!_kineticEnabled()) {
      domMutateFn();
      return;
    }

    let srcWrap = null;
    if (direction === "to-detail") {
      srcWrap = _findShelfCoverWrap(gameId);
    } else if (direction === "from-detail") {
      srcWrap = document.querySelector("#detailHero .game-hero-cover");
    }
    const srcImg = srcWrap ? srcWrap.querySelector("img") : null;
    const imgUrl = srcImg ? (srcImg.currentSrc || srcImg.getAttribute("src") || "") : "";
    if (!srcWrap || !srcImg || !_isVisibleInViewport(srcWrap) || !imgUrl || !srcImg.complete || srcImg.naturalWidth <= 0) {
      domMutateFn();
      return;
    }

    const natW = srcImg.naturalWidth;
    const natH = srcImg.naturalHeight;
    const srcRect = direction === "from-detail"
      ? _computeHeroCoverRect(srcWrap, natW, natH)
      : srcWrap.getBoundingClientRect();
    const srcRadius = getComputedStyle(srcWrap).borderRadius || "10px";

    if (srcRect.width < 12 || srcRect.height < 12) {
      domMutateFn();
      return;
    }

    // Mutate view DOM & scroll synchronously so destination geometry is immediately readable
    domMutateFn();

    const dstWrap = direction === "to-detail"
      ? document.querySelector("#detailHero .game-hero-cover")
      : _findShelfCoverWrap(gameId);
    if (!dstWrap || !_isVisibleInViewport(dstWrap)) return;

    const dstRect = direction === "to-detail"
      ? _computeHeroCoverRect(dstWrap, natW, natH)
      : dstWrap.getBoundingClientRect();
    const dstRadius = getComputedStyle(dstWrap).borderRadius || "10px";

    if (dstRect.width < 12 || dstRect.height < 12) return;
    if (
      Math.abs(dstRect.left - srcRect.left) < 4
      && Math.abs(dstRect.top - srcRect.top) < 4
      && Math.abs(dstRect.width - srcRect.width) < 4
      && Math.abs(dstRect.height - srcRect.height) < 4
    ) {
      return;
    }

    const isToDetail = direction === "to-detail";
    if (isToDetail) {
      document.documentElement.classList.add("gc-cover-flying-detail");
    } else {
      dstWrap.classList.add("gc-fly-target-hidden");
    }

    const fly = document.createElement("div");
    fly.className = "gc-fly-cover";
    const flyImg = document.createElement("img");
    flyImg.src = imgUrl;
    flyImg.alt = "";
    flyImg.decoding = "sync";
    fly.appendChild(flyImg);
    fly.style.width = `${srcRect.width}px`;
    fly.style.height = `${srcRect.height}px`;
    fly.style.borderRadius = srcRadius;
    fly.style.transform = `translate3d(${srcRect.left}px, ${srcRect.top}px, 0)`;
    document.body.appendChild(fly);

    if (window.playAnimeSfx) window.playAnimeSfx("transition");

    const duration = isToDetail ? 420 : 360;
    let anim = null;
    let safetyTimer = 0;
    let cleaned = false;

    const cleanup = (pulseLand) => {
      if (cleaned) return;
      cleaned = true;
      if (safetyTimer) clearTimeout(safetyTimer);
      if (anim) {
        try { anim.cancel(); } catch { }
        anim = null;
      }
      if (fly.isConnected) fly.remove();
      if (isToDetail) {
        document.documentElement.classList.remove("gc-cover-flying-detail");
      } else if (dstWrap.isConnected) {
        dstWrap.classList.remove("gc-fly-target-hidden");
        if (pulseLand) {
          const pulseEl = dstWrap.closest(".game-card, .vnext-case") || dstWrap;
          pulseEl.classList.remove("gc-fly-landed");
          void pulseEl.offsetWidth;
          pulseEl.classList.add("gc-fly-landed");
          setTimeout(() => {
            if (pulseEl.isConnected) pulseEl.classList.remove("gc-fly-landed");
          }, 340);
        }
      }
      if (_activeFlyCleanup === cleanup) _activeFlyCleanup = null;
    };
    _activeFlyCleanup = cleanup;

    try {
      if (typeof fly.animate !== "function") {
        cleanup(false);
        return;
      }
      anim = fly.animate(
        [
          {
            offset: 0,
            transform: `translate3d(${srcRect.left}px, ${srcRect.top}px, 0) scale(1)`,
            width: `${srcRect.width}px`,
            height: `${srcRect.height}px`,
            borderRadius: srcRadius,
            boxShadow: "0 8px 22px rgba(0, 0, 0, 0.30), 0 0 0 1px rgba(255, 255, 255, 0.12)",
          },
          {
            offset: 0.42,
            boxShadow: "0 30px 72px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(255, 255, 255, 0.26)",
          },
          {
            offset: 1,
            transform: `translate3d(${dstRect.left}px, ${dstRect.top}px, 0) scale(1)`,
            width: `${dstRect.width}px`,
            height: `${dstRect.height}px`,
            borderRadius: dstRadius,
            boxShadow: "0 12px 28px rgba(0, 0, 0, 0.34), 0 0 0 1px rgba(255, 255, 255, 0.08)",
          },
        ],
        {
          duration,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "forwards",
        }
      );
      anim.onfinish = () => cleanup(true);
      anim.oncancel = () => cleanup(false);
      safetyTimer = setTimeout(() => cleanup(true), duration + 180);
    } catch {
      cleanup(false);
    }
  };

  /* ==========================================================================
     6. 3D PHYSICAL GAME CASE / CARTRIDGE INSPECTOR MODAL (120fps Spring Physics)
     ========================================================================== */
  let _caseModalEl = null;
  let _caseGameId = null;
  let _caseRaf = 0;
  let _caseLastTs = 0;
  let _caseState = {
    rx: 0, ry: 0,           // live rendered angles
    trx: 0, try_: 0,        // target angles (when springing to a preset / flip)
    vx: 0, vy: 0,           // throw angular velocity (deg/s)
    dragging: false,
    downOnBackdrop: false,  // captured BEFORE setPointerCapture retargets pointerup ev.target
    movedPx: 0,
    lastX: 0, lastY: 0, lastMoveTs: 0,
    springing: false,
  };

  function _detectCaseShell(g) {
    const p = String((g && g.platform) || "").toLowerCase();
    const sp = String((g && g.sub_platform) || "").toLowerCase();
    const all = `${p} ${sp}`;
    if (/switch|ns2|nintendo\s*switch/.test(all)) return { cls: "shell-switch", topLeft: /ns2/.test(all) ? "NINTENDO SWITCH 2" : "NINTENDO SWITCH", topRight: "HAC" };
    if (/ps5|ps4|ps3|ps2|ps1|playstation|psn/.test(all)) {
      const isPs5 = /ps5/.test(all);
      const gen = isPs5 ? "PS5" : (/ps4/.test(all) ? "PS4" : (/ps3/.test(all) ? "PS3" : "PlayStation"));
      return { cls: isPs5 ? "shell-ps5" : "shell-ps4", topLeft: gen, topRight: "BLU-RAY" };
    }
    if (/xbox|xsx|xgp/.test(all)) {
      const gen = /xsx|series/.test(all) ? "XBOX SERIES X" : (/360/.test(all) ? "XBOX 360" : "XBOX");
      return { cls: "shell-xbox", topLeft: gen, topRight: "SMART DELIVERY" };
    }
    if (/模拟器|emu|gba|gbc|gb|nes|fc|snes|sfc|n64|nds|3ds|psp|psv|arcade|街机|ngc|wii|md|pce|psx|dc/.test(all)) {
      return { cls: "shell-retro", topLeft: (g.sub_platform || "CARTRIDGE").toUpperCase(), topRight: "ROM EDITION" };
    }
    return { cls: "shell-steelbook", topLeft: (g.platform || "PC").toUpperCase(), topRight: "COLLECTOR EDITION" };
  }

  function _statusStampText(status) {
    if (status === "perfect") return "PERFECT · 白金";
    if (status === "completed") return "CLEARED · 通关";
    if (status === "playing") return "PLAYING · 攻略中";
    if (status === "wishlist") return "WISHLIST · 心愿";
    return "ARCHIVED · 典藏";
  }

  function _isCaseBackFacing(ryDeg) {
    const rad = (ryDeg * Math.PI) / 180;
    return Math.cos(rad) < 0;
  }

  function _renderCaseNow() {
    if (!_caseModalEl) return;
    const box = _caseModalEl.querySelector("#gcCaseBox");
    if (!box) return;
    box.style.transform = `rotateX(${_caseState.rx.toFixed(2)}deg) rotateY(${_caseState.ry.toFixed(2)}deg)`;
    const gloss = box.querySelector(".gc-case-gloss");
    if (gloss) {
      const normY = Math.sin((_caseState.ry * Math.PI) / 180);
      const gx = Math.max(8, Math.min(92, 50 - normY * 42));
      const gy = Math.max(8, Math.min(92, 42 + _caseState.rx * 1.1));
      gloss.style.setProperty("--gx", `${gx.toFixed(1)}%`);
      gloss.style.setProperty("--gy", `${gy.toFixed(1)}%`);
    }
    const flipBtn = _caseModalEl.querySelector("#gcCaseFlipBtn");
    if (flipBtn) {
      const nextLbl = _isCaseBackFacing(_caseState.ry) ? "↻ 正面" : "↻ 背面";
      if (flipBtn.textContent !== nextLbl) flipBtn.textContent = nextLbl;
    }
  }

  function _stopCaseLoop() {
    if (_caseRaf) {
      cancelAnimationFrame(_caseRaf);
      _caseRaf = 0;
    }
    _caseLastTs = 0;
  }

  function _stepCasePhysics(ts) {
    _caseRaf = 0;
    if (!_caseModalEl || !_caseModalEl.classList.contains("open")) {
      _caseLastTs = 0;
      return;
    }
    const dt = _caseLastTs ? Math.min(0.05, Math.max(0.004, (ts - _caseLastTs) / 1000)) : 0.016;
    _caseLastTs = ts;

    let keepGoing = false;
    if (_caseState.dragging) {
      const alpha = 1 - Math.exp(-26 * dt);
      _caseState.rx += (_caseState.trx - _caseState.rx) * alpha;
      _caseState.ry += (_caseState.try_ - _caseState.ry) * alpha;
      keepGoing = true;
    } else if (_caseState.springing) {
      const alpha = 1 - Math.exp(-11 * dt);
      _caseState.rx += (_caseState.trx - _caseState.rx) * alpha;
      _caseState.ry += (_caseState.try_ - _caseState.ry) * alpha;
      if (Math.abs(_caseState.trx - _caseState.rx) > 0.08 || Math.abs(_caseState.try_ - _caseState.ry) > 0.08) {
        keepGoing = true;
      } else {
        _caseState.rx = _caseState.trx;
        _caseState.ry = _caseState.try_;
        _caseState.springing = false;
      }
    } else if (Math.abs(_caseState.vx) > 0.6 || Math.abs(_caseState.vy) > 0.6) {
      _caseState.ry += _caseState.vy * dt;
      _caseState.rx = Math.max(-52, Math.min(52, _caseState.rx + _caseState.vx * dt));
      const damp = Math.exp(-4.8 * dt);
      _caseState.vx *= damp;
      _caseState.vy *= damp;
      _caseState.trx = _caseState.rx;
      _caseState.try_ = _caseState.ry;
      keepGoing = true;
    } else {
      _caseState.vx = 0;
      _caseState.vy = 0;
    }

    _renderCaseNow();
    if (keepGoing) {
      _caseRaf = requestAnimationFrame(_stepCasePhysics);
    } else {
      _caseLastTs = 0;
    }
  }

  function _kickCaseLoop() {
    if (!_caseRaf) {
      _caseLastTs = 0;
      _caseRaf = requestAnimationFrame(_stepCasePhysics);
    }
  }

  function _normalizeDeg(deg) {
    return (((deg + 180) % 360) + 360) % 360 - 180;
  }

  function _flipCaseSmooth() {
    const backNow = _isCaseBackFacing(_caseState.ry);
    _caseState.ry = _normalizeDeg(_caseState.ry);
    _caseState.vx = 0;
    _caseState.vy = 0;
    _caseState.trx = 0;
    _caseState.try_ = backNow ? 0 : (_caseState.ry >= 0 ? 180 : -180);
    _caseState.springing = true;
    _kickCaseLoop();
    if (window.playAnimeSfx) window.playAnimeSfx("flip");
  }

  function _ensureCaseModal() {
    if (_caseModalEl) return _caseModalEl;
    _caseModalEl = document.createElement("div");
    _caseModalEl.id = "gcCaseModal";
    _caseModalEl.className = "gc-case-backdrop";
    _caseModalEl.setAttribute("aria-hidden", "true");
    _caseModalEl.innerHTML = `
      <div class="gc-case-stage" id="gcCaseStage">
        <div class="gc-case-box" id="gcCaseBox">
          <div class="gc-case-face gc-case-front">
            <div class="gc-case-top-strip"><span id="gcCaseTopL"></span><span id="gcCaseTopR"></span></div>
            <div class="gc-case-art" id="gcCaseArt"></div>
          </div>
          <div class="gc-case-spine"><span class="gc-case-spine-title" id="gcCaseSpineTitle"></span></div>
          <div class="gc-case-right"></div>
          <div class="gc-case-top"></div>
          <div class="gc-case-bottom"></div>
          <div class="gc-case-face gc-case-back" id="gcCaseBack"></div>
        </div>
      </div>
      <div class="gc-case-controls">
        <button type="button" class="btn btn-sm" id="gcCaseFlipBtn">↻ 背面</button>
        <button type="button" class="btn btn-sm" id="gcCaseResetBtn">↺ 归正</button>
        <button type="button" class="btn btn-sm" id="gcCaseTicketBtn">🎟️ 票根</button>
        <button type="button" class="btn btn-sm" id="gcCaseCloseBtn">✕ 关闭</button>
      </div>
      <div class="gc-case-hint">拖动旋转 · 双击翻面</div>
    `;
    document.body.appendChild(_caseModalEl);

    _caseModalEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 && ev.pointerType === "mouse") return;
      if (ev.target && ev.target.closest && ev.target.closest(".gc-case-controls")) return;
      _caseState.downOnBackdrop = (ev.target === _caseModalEl);
      _caseState.dragging = true;
      _caseState.springing = false;
      _caseState.vx = 0;
      _caseState.vy = 0;
      _caseState.trx = _caseState.rx;
      _caseState.try_ = _caseState.ry;
      _caseState.movedPx = 0;
      _caseState.lastX = ev.clientX;
      _caseState.lastY = ev.clientY;
      _caseState.lastMoveTs = performance.now();
      _caseModalEl.classList.add("is-dragging");
      try { _caseModalEl.setPointerCapture(ev.pointerId); } catch { }
      _kickCaseLoop();
    });

    _caseModalEl.addEventListener("pointermove", (ev) => {
      if (_caseState.dragging) {
        const now = performance.now();
        const dx = ev.clientX - _caseState.lastX;
        const dy = ev.clientY - _caseState.lastY;
        const dt = Math.max(0.008, (now - _caseState.lastMoveTs) / 1000);
        _caseState.movedPx += Math.hypot(dx, dy);
        _caseState.lastX = ev.clientX;
        _caseState.lastY = ev.clientY;
        _caseState.lastMoveTs = now;

        const dRy = dx * 0.58;
        const dRx = -dy * 0.42;
        _caseState.try_ += dRy;
        _caseState.trx = Math.max(-52, Math.min(52, _caseState.trx + dRx));
        _caseState.vy = _caseState.vy * 0.45 + Math.max(-540, Math.min(540, dRy / dt)) * 0.55;
        _caseState.vx = _caseState.vx * 0.45 + Math.max(-240, Math.min(240, dRx / dt)) * 0.55;
        _kickCaseLoop();
      }
    });

    const endDrag = (ev) => {
      if (!_caseState.dragging) return;
      _caseState.dragging = false;
      _caseModalEl.classList.remove("is-dragging");
      if (ev && ev.pointerId != null) {
        try { _caseModalEl.releasePointerCapture(ev.pointerId); } catch { }
      }
      if (performance.now() - _caseState.lastMoveTs > 90) {
        _caseState.vx = 0;
        _caseState.vy = 0;
      }
      if (_caseState.movedPx < 5 && _caseState.downOnBackdrop) {
        closePhysicalCaseModal();
        return;
      }
      _kickCaseLoop();
    };
    _caseModalEl.addEventListener("pointerup", endDrag);
    _caseModalEl.addEventListener("pointercancel", endDrag);

    _caseModalEl.addEventListener("dblclick", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest(".gc-case-controls")) return;
      _flipCaseSmooth();
    });

    _caseModalEl.querySelector("#gcCaseFlipBtn").addEventListener("click", _flipCaseSmooth);
    _caseModalEl.querySelector("#gcCaseResetBtn").addEventListener("click", () => {
      _caseState.ry = _normalizeDeg(_caseState.ry);
      _caseState.vx = 0;
      _caseState.vy = 0;
      _caseState.dragging = false;
      _caseState.trx = 0;
      _caseState.try_ = 0;
      _caseState.springing = true;
      _kickCaseLoop();
    });
    _caseModalEl.querySelector("#gcCaseTicketBtn").addEventListener("click", () => {
      const targetId = _caseGameId;
      closePhysicalCaseModal();
      if (typeof window.openTicketCardModal === "function") window.openTicketCardModal(targetId);
    });
    _caseModalEl.querySelector("#gcCaseCloseBtn").addEventListener("click", closePhysicalCaseModal);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && _caseModalEl && _caseModalEl.classList.contains("open")) {
        ev.stopPropagation();
        closePhysicalCaseModal();
      }
    });
    return _caseModalEl;
  }

  function closePhysicalCaseModal() {
    _stopCaseLoop();
    _caseState.dragging = false;
    _caseState.vx = 0;
    _caseState.vy = 0;
    if (_caseModalEl) {
      if (document.activeElement && _caseModalEl.contains(document.activeElement)) {
        try { document.activeElement.blur(); } catch { }
      }
      _caseModalEl.classList.remove("open", "is-dragging");
      _caseModalEl.setAttribute("aria-hidden", "true");
    }
  }

  window.openPhysicalCaseModal = (gameOverride = null) => {
    const g = gameOverride || (window.state && window.state.activeGame);
    if (!g) return;
    _caseGameId = g.id || null;
    const modal = _ensureCaseModal();
    const esc = window.esc || ((s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c])));
    const fmtHours = window.fmtHours || ((sec) => (Number(sec || 0) / 3600).toFixed(1));
    const shell = _detectCaseShell(g);
    const box = modal.querySelector("#gcCaseBox");
    box.className = `gc-case-box ${shell.cls}`;
    modal.querySelector("#gcCaseTopL").textContent = shell.topLeft;
    modal.querySelector("#gcCaseTopR").textContent = shell.topRight;
    modal.querySelector("#gcCaseSpineTitle").textContent = g.name || "";

    let covSrc = typeof window.resolveGameCoverUrl === "function" ? window.resolveGameCoverUrl(g, null, 640) : "";
    if (!covSrc && !gameOverride) {
      const heroImg = document.querySelector("#detailHero .game-hero-cover img");
      if (heroImg && heroImg.getAttribute("src")) covSrc = heroImg.getAttribute("src");
    }
    const artEl = modal.querySelector("#gcCaseArt");
    artEl.innerHTML = covSrc
      ? `<img src="${esc(covSrc)}" alt="${esc(g.name)}" draggable="false" /><div class="gc-case-gloss"></div>`
      : `<div class="gc-case-art-fallback">${esc(g.name)}</div><div class="gc-case-gloss"></div>`;

    // Inherit extracted cover ambient RGB if present
    const amb = document.documentElement.style.getPropertyValue("--gc-ambient-rgb");
    if (amb) modal.style.setProperty("--gc-case-rgb", amb);
    else modal.style.removeProperty("--gc-case-rgb");

    const backEl = modal.querySelector("#gcCaseBack");
    const hrs = fmtHours(g.total_seconds || 0);
    const achTxt = g.achievements_total ? `${g.achievements_unlocked || 0}/${g.achievements_total}` : "—";
    const scoreTxt = g.rating != null ? `★ ${g.rating}/10` : (g.gc_score ? `${g.gc_score} 分` : "—");
    const syn = (g.description || g.official_intro || g.notes || "你的私人游戏档案典藏记录。").trim();
    const platText = [g.platform, g.sub_platform, g.release_year ? `${g.release_year}` : ""].filter(Boolean).join(" · ");
    backEl.innerHTML = `
      <div class="gc-case-back-head">
        <div>
          <div class="gc-case-back-title">${esc(g.name)}</div>
          <div class="gc-case-back-sub">${esc(platText || "GameChronicle Archive")}</div>
        </div>
        <span class="gc-case-stamp">${esc(_statusStampText(g.status))}</span>
      </div>
      <div class="gc-case-stats">
        <div class="gc-case-stat"><div class="gc-case-stat-k">累计时长</div><div class="gc-case-stat-v">${esc(hrs)} h</div></div>
        <div class="gc-case-stat"><div class="gc-case-stat-k">评分 / 口碑</div><div class="gc-case-stat-v">${esc(scoreTxt)}</div></div>
        <div class="gc-case-stat"><div class="gc-case-stat-k">记录会话</div><div class="gc-case-stat-v">${Number(g.session_count || 0)} 次</div></div>
        <div class="gc-case-stat"><div class="gc-case-stat-k">成就进度</div><div class="gc-case-stat-v">${esc(achTxt)}</div></div>
      </div>
      <div class="gc-case-back-desc">${esc(syn)}</div>
      <div class="gc-case-barcode">
        <span>GC-${String(g.id || 0).padStart(5, "0")}</span>
        <span class="gc-case-bars"></span>
      </div>
    `;

    _caseState = {
      rx: 2, ry: 14,
      trx: 0, try_: 0,
      vx: 0, vy: 0,
      dragging: false, downOnBackdrop: false, movedPx: 0,
      lastX: 0, lastY: 0, lastMoveTs: 0,
      springing: true,
    };
    _renderCaseNow();
    modal.setAttribute("aria-hidden", "false");
    modal.classList.add("open");
    _kickCaseLoop();
    if (window.playAnimeSfx) window.playAnimeSfx("flip");
  };
  window.closePhysicalCaseModal = closePhysicalCaseModal;

  /* ==========================================================================
     7. ARCHIVE SEAL STAMP RITUAL & LIVING TIME-OF-DAY ATMOSPHERE
     ========================================================================== */
  let _stampEl = null;
  let _stampTimer = 0;

  window.gcPlayArchiveStamp = (title = "已归档", seal = "ARCHIVED") => {
    if (!_kineticEnabled()) return;
    if (_stampTimer) clearTimeout(_stampTimer);
    if (_stampEl) _stampEl.remove();
    const el = document.createElement("div");
    el.className = "gc-archive-stamp";
    const esc = window.esc || ((s) => String(s || ""));
    el.innerHTML = `<span class="gc-archive-seal">${esc(seal)}</span><span style="font-size:12.5px;font-weight:700">${esc(title)}</span>`;
    document.body.appendChild(el);
    _stampEl = el;
    if (window.playAnimeSfx) window.playAnimeSfx("stamp");
    _stampTimer = setTimeout(() => {
      el.classList.add("out");
      setTimeout(() => { if (el.isConnected) el.remove(); }, 300);
    }, 2100);
  };

  function _syncTimeOfDayAtmosphere() {
    const h = new Date().getHours();
    const tod = (h >= 6 && h < 11) ? "morning" : ((h >= 11 && h < 17) ? "afternoon" : ((h >= 17 && h < 20) ? "dusk" : "night"));
    document.documentElement.dataset.tod = tod;
    document.documentElement.classList.toggle("gc-tod-on", _kineticEnabled());
    if (!document.getElementById("gcTodAura")) {
      const aura = document.createElement("div");
      aura.id = "gcTodAura";
      aura.className = "gc-tod-aura";
      aura.setAttribute("aria-hidden", "true");
      document.body.prepend(aura);
    }
  }

  /* ==========================================================================
     BOOTSTRAP
     ========================================================================== */
  function _boot() {
    _syncKineticRootClass();
    _syncTimeOfDayAtmosphere();
    _initBorderSpotlight();
    _initClickRipple();
    syncNavSlider(true);

    // Sync sliders on resize and subtab clicks
    window.addEventListener("resize", () => {
      syncNavSlider(true);
      syncSubtabSlider(true);
    }, { passive: true });

    document.addEventListener("click", (ev) => {
      const st = ev.target && ev.target.closest ? ev.target.closest("#detailSubtabs .subtab") : null;
      if (st) requestAnimationFrame(() => syncSubtabSlider(false));
    }, { passive: true });

    // Close 3D case modal cleanly on browser Back navigation
    window.addEventListener("popstate", closePhysicalCaseModal);
    if (reducedMotionMq && typeof reducedMotionMq.addEventListener === "function") {
      reducedMotionMq.addEventListener("change", () => window.gcSyncKineticConfig());
    }

    // Keep nav & subtab sliders aligned across async badge updates and hidden-view resizes
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => {
        requestAnimationFrame(() => {
          syncNavSlider(true);
          syncSubtabSlider(true);
        });
      });
      const navEl = document.getElementById("mainNav");
      const subEl = document.getElementById("detailSubtabs");
      if (navEl) ro.observe(navEl);
      if (subEl) ro.observe(subEl);
    }

    // Watch settings / theme changes cleanly
    const mo = new MutationObserver(() => {
      window.gcSyncKineticConfig();
      requestAnimationFrame(() => {
        syncNavSlider(true);
        syncSubtabSlider(true);
      });
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-theme-mode", "data-theme-craft", "class"] });

    // Refresh time-of-day glow every 10 minutes
    setInterval(_syncTimeOfDayAtmosphere, 600000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", _boot);
  } else {
    _boot();
  }
})();
