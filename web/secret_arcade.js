/* ============================================================================
   GameChronicle Secret Arcade Hall — 4 Hidden Built-In Mini-Games + 4 Easter Eggs
   1. 🎮 封面大猜想 & 时长大比拼 (Library Mosaic Quiz + Higher/Lower Playtime Duel)
   2. 🐍 热力图贪吃蛇 (Heatmap Neon Snake)
   3. 🧱 像素弹珠打砖块 (Cover-Reveal Breakout with Power-Ups)
   4. ⚡ 音游节拍抓拍手 (4-Lane Anime Rhythm Catcher D/F/J/K)
   ============================================================================ */
(() => {
  const UNLOCK_KEY = "gc_secret_arcade_unlocked_v1";
  const SCORES_KEY = "gc_secret_arcade_scores_v1";

  const GAMES_META = [
    { id: "quiz", icon: "🎮", title: "封面 & 时长猜想", sub: "马赛克识图 + 时长对决" },
    { id: "snake", icon: "🐍", title: "热力图贪吃蛇", sub: "吞噬高光星与白金杯" },
    { id: "breakout", icon: "🧱", title: "封面打砖块", sub: "击碎砖块揭晓隐藏封面" },
    { id: "rhythm", icon: "⚡", title: "音游节拍抓拍", sub: "D·F·J·K 四轨连击" },
  ];

  function loadBestScores() {
    try {
      const o = JSON.parse(localStorage.getItem(SCORES_KEY) || "{}");
      return (o && typeof o === "object") ? o : {};
    } catch { return {}; }
  }

  let _lastReportedArcadeBest = 0;

  function saveBestScore(gameId, score, opts = {}) {
    const s = Math.max(0, Math.floor(Number(score) || 0));
    const map = loadBestScores();
    if (s > (map[gameId] || 0)) {
      map[gameId] = s;
      try { localStorage.setItem(SCORES_KEY, JSON.stringify(map)); } catch { }
    }
    const crossedMaster = _lastReportedArcadeBest < 1000 && s >= 1000;
    if (s > _lastReportedArcadeBest && (opts.flush || crossedMaster) && window.gcRecordEvent) {
      _lastReportedArcadeBest = s;
      window.gcRecordEvent("arcade_best_score", s);
      if (crossedMaster) setTimeout(refreshArcadeAchPanel, 450);
    }
    return map[gameId] || s;
  }

  function isArcadeOpen() {
    const m = document.getElementById("secretArcadeModal");
    return Boolean(m && m.classList.contains("open"));
  }

  function _esc(s) {
    if (typeof esc === "function") return esc(s);
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function _gameCover(g) {
    if (!g) return "";
    if (typeof window.resolveGameCoverUrl === "function") return window.resolveGameCoverUrl(g);
    if (g.cover_path) {
      if (typeof coverUrl === "function") return coverUrl(g.cover_path);
      return `/media/covers/${encodeURIComponent(g.cover_path)}`;
    }
    if (g.online_cover_path) {
      return typeof coverUrl === "function" ? coverUrl(g.online_cover_path) : `/media/covers/${encodeURIComponent(g.online_cover_path)}`;
    }
    return "";
  }

  /* ---------- Lightweight Synth Audio for Mini-Games (100% WebAudio, zero files) ---------- */
  let _saAudioCtx = null;
  async function playTone(freq, dur = 0.09, type = "triangle", gainPeak = 0.14) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!_saAudioCtx) _saAudioCtx = new AC();
      if (_saAudioCtx.state === "suspended") await _saAudioCtx.resume();
      const now = _saAudioCtx.currentTime;
      const osc = _saAudioCtx.createOscillator();
      const g = _saAudioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(_saAudioCtx.destination);
      osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch { } };
      osc.start(now);
      osc.stop(now + dur + 0.02);
    } catch { }
  }

  /* ---------- Central Lifecycle Cleanup (Zero Leaked Timers / RAF / Listeners!) ---------- */
  const rt = {
    activeTab: "quiz",
    gamesPool: [],
    cleanups: [],
    mountSeq: 0,
  };

  function addCleanup(fn) { rt.cleanups.push(fn); }
  function stopActiveGame() {
    rt.mountSeq += 1;
    while (rt.cleanups.length) {
      const fn = rt.cleanups.pop();
      try { fn(); } catch { }
    }
    if (!isArcadeOpen() && _saAudioCtx && _saAudioCtx.state === "running") {
      try { _saAudioCtx.suspend(); } catch { }
    }
  }

  async function ensureGamesPool() {
    let list = (window.state && Array.isArray(window.state.games) && window.state.games.length)
      ? window.state.games
      : rt.gamesPool;
    if (!list.length && typeof api === "function") {
      try {
        list = await api("/api/games");
        if (window.state) window.state.games = list;
      } catch { list = []; }
    }
    if (typeof window.shouldHideDemoGames === "function" && window.shouldHideDemoGames()) {
      list = list.filter((g) => !/demo|trial|体验版|试玩/i.test(String(g.name || "")));
    }
    rt.gamesPool = list || [];
    return rt.gamesPool;
  }

  function revealArcadeShortcut() {
    try { localStorage.setItem(UNLOCK_KEY, "1"); } catch { }
    const gbtn = document.getElementById("btnGuildSecretArcade");
    if (gbtn) gbtn.style.display = "inline-flex";
    const sbBtn = document.getElementById("btnSidebarSecretArcade");
    if (sbBtn) sbBtn.style.display = "inline-flex";
    const row = document.getElementById("sidebarSecretRow");
    if (row) row.style.display = "flex";
  }
  window.revealSecretArcadeEntry = revealArcadeShortcut;

  function isTypingInField() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName || "";
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  let _saAchOpen = false;
  async function refreshArcadeAchPanel() {
    if (!isArcadeOpen()) return;
    const btn = document.getElementById("saAchToggleBtn");
    const box = document.getElementById("saAchDrawer");
    try {
      const data = await api("/api/guild/state");
      if (!isArcadeOpen()) return;
      const list = ((data && data.achievements) || []).filter((a) => a.category === "秘密街机厅");
      const unlocked = list.filter((a) => a.unlocked).length;
      if (btn) btn.textContent = `🏆 街机成就 (${unlocked}/${list.length})`;
      if (!box) return;
      if (!_saAchOpen) { box.style.display = "none"; return; }
      box.style.display = "grid";
      box.innerHTML = list.map((a) => {
        const rar = String(a.rarity || "R").toUpperCase();
        const rarStyle = rar === "UR"
          ? "background:linear-gradient(90deg,#f59e0b,#f472b6,#38bdf8);color:#1a0b00"
          : (rar === "SSR"
            ? "background:rgba(251,191,36,0.2);color:#fbbf24"
            : (rar === "SR"
              ? "background:rgba(192,132,252,0.2);color:#c084fc"
              : "background:rgba(56,189,248,0.18);color:#38bdf8"));
        const progTxt = !a.unlocked && Number(a.target || 0) > 1
          ? `<span style="font-size:10px;color:#94a3b8;margin-left:auto">${a.current}/${a.target}</span>`
          : "";
        return `
        <div style="padding:8px 10px;border-radius:10px;border:1px solid ${a.unlocked ? "rgba(250,204,21,0.45)" : "rgba(148,163,184,0.18)"};background:${a.unlocked ? "rgba(250,204,21,0.08)" : "rgba(15,23,42,0.55)"};opacity:${a.unlocked ? "1" : "0.78"};display:flex;align-items:flex-start;gap:8px">
          <span style="font-size:18px;line-height:1.1">${a.icon || "🏆"}</span>
          <div style="min-width:0;flex:1">
            <div style="font-size:12px;font-weight:800;color:${a.unlocked ? "#fde047" : "#e2e8f0"};display:flex;align-items:center;gap:5px;flex-wrap:wrap">
              <span>${_esc(a.name)}</span>
              <span style="font-size:10px;padding:1px 5px;border-radius:99px;font-weight:800;${rarStyle}">${_esc(rar)}</span>
              ${a.unlocked ? `<span style="font-size:10px;color:#4ade80">✓ 已解锁</span>` : progTxt}
            </div>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px;line-height:1.4">${_esc(a.desc)}</div>
          </div>
        </div>
      `;
      }).join("");
    } catch { }
  }

  function renderShell(activeTab) {
    const body = document.getElementById("secretArcadeBody");
    if (!body) return;
    rt.activeTab = activeTab;
    body.innerHTML = `
      <div class="sa-tabs">
        ${GAMES_META.map((g) => `
          <button type="button" class="sa-tab ${g.id === activeTab ? "active" : ""}" onclick="saSwitchGame('${g.id}')">
            <span class="sa-tab-title">${g.icon} ${g.title}</span>
            <span class="sa-tab-sub">${g.sub}</span>
          </button>
        `).join("")}
      </div>
      <div style="display:flex;justify-content:flex-end;margin:-4px 0 8px">
        <button type="button" class="sa-rh-chip" id="saAchToggleBtn" style="border-color:rgba(250,204,21,0.45);color:#fde047;font-weight:700">🏆 街机成就</button>
      </div>
      <div id="saAchDrawer" style="display:none;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px;margin-bottom:12px;max-height:230px;overflow-y:auto;padding:4px"></div>
      <div id="saStage"></div>
    `;
    const tbtn = document.getElementById("saAchToggleBtn");
    if (tbtn) {
      tbtn.addEventListener("click", () => {
        _saAchOpen = !_saAchOpen;
        refreshArcadeAchPanel();
      });
    }
    refreshArcadeAchPanel();
  }

  /* ============================================================================
     GAME 1: 封面大猜想 & 时长大比拼 (Quiz + Higher/Lower Duel)
     ============================================================================ */
  async function mountQuizGame() {
    const stage = document.getElementById("saStage");
    if (!stage) return;
    const myMountSeq = rt.mountSeq;
    const pool = await ensureGamesPool();
    if (myMountSeq !== rt.mountSeq || !isArcadeOpen() || rt.activeTab !== "quiz") return;
    const withCover = pool.filter((g) => Boolean(_gameCover(g)) && g.name);
    const withHours = pool.filter((g) => Number(g.total_seconds || 0) >= 600 && g.name);
    const withShots = pool.filter((g) => Number(g.fallback_shot_id || 0) > 0 && g.name);
    const withScore = pool.filter((g) => g.gc_score != null && Number(g.gc_score) > 0 && g.name);

    let subMode = withCover.length >= 4 ? "mosaic" : "duel";
    let score = 0;
    let streak = 0;
    let best = loadBestScores().quiz || 0;
    let mosaicTimer = null;
    let mosaicRoundToken = 0;
    let duelToken = 0;
    let activeAnswer = null;
    let duelLeft = null;
    let duelRight = null;
    let duelLocked = false;

    const clearQuizTimer = () => { if (mosaicTimer) { clearInterval(mosaicTimer); mosaicTimer = null; } };
    addCleanup(clearQuizTimer);

    // Keyboard shortcuts 1/2/3/4 for instant option picking & Enter/Space for next round!
    const onQuizKey = (e) => {
      if (!isArcadeOpen() || rt.activeTab !== "quiz" || isTypingInField() || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k >= "1" && k <= "4") {
        const opts = stage.querySelectorAll(".sa-quiz-opt:not(:disabled)");
        const idx = Number(k) - 1;
        if (opts[idx]) { e.preventDefault(); opts[idx].click(); }
      } else if (k === "ArrowUp" || k === "w" || k === "W") {
        const bh = document.getElementById("saDuelHigher");
        if (bh) { e.preventDefault(); bh.click(); }
      } else if (k === "ArrowDown" || k === "s" || k === "S") {
        const bl = document.getElementById("saDuelLower");
        if (bl) { e.preventDefault(); bl.click(); }
      } else if (k === "Enter" || k === " ") {
        const nb = document.getElementById("saQNextBtn");
        if (nb) { e.preventDefault(); nb.click(); }
      }
    };
    window.addEventListener("keydown", onQuizKey);
    addCleanup(() => window.removeEventListener("keydown", onQuizKey));

    const recordQuizProgress = () => {
      best = saveBestScore("quiz", score, { flush: true });
      if (streak > 0 && window.gcRecordEvent) {
        window.gcRecordEvent("quiz_best_streak", streak);
        if (streak === 5 || streak === 10) setTimeout(refreshArcadeAchPanel, 450);
      }
    };

    const renderHud = () => `
      <div class="sa-hud">
        <div class="sa-mode-switch">
          <button type="button" class="${subMode === "mosaic" ? "active" : ""}" id="saQModeMosaic">🖼 猜封面</button>
          <button type="button" class="${subMode === "shot" ? "active" : ""}" id="saQModeShot" title="从你的真实游戏截图中随机抽取考题">📸 猜截图${withShots.length >= 4 ? ` (${withShots.length})` : ""}</button>
          <button type="button" class="${subMode === "duel" ? "active" : ""}" id="saQModeDuel">⚔️ 比时长</button>
          <button type="button" class="${subMode === "score" ? "active" : ""}" id="saQModeScore" title="比拼两款游戏的综合口碑分">⭐ 比口碑</button>
        </div>
        <div class="sa-hud-stats">
          <div class="sa-stat"><span>SCORE</span><strong id="saQScore">${score}</strong></div>
          <div class="sa-stat"><span>STREAK</span><strong id="saQStreak" style="color:#f472b6">${streak} 🔥</strong></div>
          <div class="sa-stat"><span>BEST</span><strong id="saQBest" style="color:#fbbf24">${best}</strong></div>
        </div>
      </div>
      <div id="saQuizInner"></div>
    `;

    function drawPixelated(canvas, img, blockSize) {
      const ctx = canvas.getContext("2d");
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      if (!img || !img.naturalWidth) {
        ctx.fillStyle = "#162038";
        ctx.fillRect(0, 0, W, H);
        return;
      }
      if (blockSize <= 1) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, 0, 0, W, H);
        return;
      }
      const sw = Math.max(4, Math.floor(W / blockSize));
      const sh = Math.max(4, Math.floor(H / blockSize));
      const tmp = document.createElement("canvas");
      tmp.width = sw;
      tmp.height = sh;
      tmp.getContext("2d").drawImage(img, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, sw, sh, 0, 0, W, H);
    }

    function nextMosaicRound(retryCount = 0) {
      clearQuizTimer();
      const myRoundTok = ++mosaicRoundToken;
      const myMountSeq = rt.mountSeq;
      const box = document.getElementById("saQuizInner");
      if (!box) return;
      if (withCover.length < 4 || retryCount >= 6) {
        box.innerHTML = `<div style="padding:28px;text-align:center;color:#94a3b8">${retryCount >= 6 ? "连续几张封面加载失败，建议先切换「时长大比拼」或联网补全封面！" : "需要游戏库中至少 4 款有封面的游戏才能开启猜封面挑战！"}</div>`;
        return;
      }
      // Prefer games user has played or popular titles first, mixed with full library
      const playedCov = withCover.filter((g) => Number(g.total_seconds || 0) >= 1800);
      const srcPool = (playedCov.length >= 10 && Math.random() < 0.72) ? playedCov : withCover;
      const target = srcPool[Math.floor(Math.random() * srcPool.length)];
      const distractors = [];
      const usedIds = new Set([target.id]);
      let guard = 0;
      while (distractors.length < 3 && guard < 120) {
        guard++;
        const cand = withCover[Math.floor(Math.random() * withCover.length)];
        if (!usedIds.has(cand.id)) { usedIds.add(cand.id); distractors.push(cand); }
      }
      const opts = [target, ...distractors].sort(() => Math.random() - 0.5);
      activeAnswer = target;

      const steps = [26, 18, 12, 8, 5, 2, 1];
      let stepIdx = 0;
      let answered = false;

      box.innerHTML = `
        <div class="sa-quiz-grid">
          <div class="sa-quiz-cover-box">
            <canvas id="saMosaicCanvas" width="270" height="360"></canvas>
          </div>
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
              <span class="sa-unlock-chip" id="saMosaicHint">模糊度：像素级 · 越快答对分越高！</span>
              <span style="font-size:12px;color:#94a3b8" id="saMosaicBonus">当前分值：+300</span>
            </div>
            <div class="sa-quiz-opts" id="saMosaicOpts">
              ${opts.map((o, idx) => `
                <button type="button" class="sa-quiz-opt" data-gid="${o.id}">
                  <span><kbd style="opacity:0.6;font-size:10.5px;margin-right:6px">[${idx + 1}]</kbd>${_esc(o.name)}</span>
                  <span style="font-size:11px;color:#94a3b8">${_esc(o.sub_platform || o.platform || "")}</span>
                </button>
              `).join("")}
            </div>
            <div id="saMosaicFeedback" style="margin-top:12px;min-height:36px;display:flex;align-items:center;justify-content:space-between;gap:8px"></div>
          </div>
        </div>
      `;

      const canvas = document.getElementById("saMosaicCanvas");
      const img = new Image();
      img.onload = () => {
        if (!isArcadeOpen() || rt.activeTab !== "quiz" || subMode !== "mosaic" || myRoundTok !== mosaicRoundToken || myMountSeq !== rt.mountSeq) return;
        if (answered) { drawPixelated(canvas, img, 1); return; }
        drawPixelated(canvas, img, steps[0]);
        clearQuizTimer();
        mosaicTimer = setInterval(() => {
          if (answered || !isArcadeOpen() || rt.activeTab !== "quiz" || subMode !== "mosaic" || myRoundTok !== mosaicRoundToken || myMountSeq !== rt.mountSeq) { clearQuizTimer(); return; }
          stepIdx = Math.min(steps.length - 1, stepIdx + 1);
          drawPixelated(canvas, img, steps[stepIdx]);
          const bonusEl = document.getElementById("saMosaicBonus");
          const hintEl = document.getElementById("saMosaicHint");
          const pts = Math.max(100, 300 - stepIdx * 35);
          if (bonusEl) bonusEl.textContent = `当前分值：+${pts}`;
          if (hintEl) hintEl.textContent = stepIdx >= steps.length - 1 ? "已完全清晰 · 快来作答！" : `画面清晰化中 (${stepIdx + 1}/${steps.length})`;
          if (stepIdx >= steps.length - 1) clearQuizTimer();
        }, 1400);
      };
      img.onerror = () => {
        if (!isArcadeOpen() || rt.activeTab !== "quiz" || subMode !== "mosaic" || myRoundTok !== mosaicRoundToken || myMountSeq !== rt.mountSeq) return;
        nextMosaicRound(retryCount + 1);
      };
      img.src = _gameCover(target);

      box.querySelectorAll(".sa-quiz-opt").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (answered) return;
          answered = true;
          clearQuizTimer();
          drawPixelated(canvas, img, 1);
          const picked = Number(btn.dataset.gid);
          const ok = picked === activeAnswer.id;
          box.querySelectorAll(".sa-quiz-opt").forEach((b) => {
            b.disabled = true;
            if (Number(b.dataset.gid) === activeAnswer.id) b.classList.add("correct");
            else if (Number(b.dataset.gid) === picked && !ok) b.classList.add("wrong");
          });
          const fb = document.getElementById("saMosaicFeedback");
          if (ok) {
            streak += 1;
            const gained = Math.max(100, 300 - stepIdx * 35) + Math.min(200, (streak - 1) * 40);
            score += gained;
            playTone(587.3, 0.08, "triangle", 0.16);
            setTimeout(() => playTone(880, 0.14, "triangle", 0.16), 80);
            recordQuizProgress();
            if (fb) fb.innerHTML = `<span style="color:#4ade80;font-weight:800">✨ 答对了！+${gained} 分（连击 ×${streak}）</span><button type="button" class="sa-btn primary" id="saQNextBtn">下一题 →</button>`;
          } else {
            streak = 0;
            playTone(196, 0.22, "sawtooth", 0.12);
            if (fb) fb.innerHTML = `<span style="color:#f87171;font-weight:800">💥 差一点！正确答案是《${_esc(activeAnswer.name)}》</span><button type="button" class="sa-btn primary" id="saQNextBtn">再战一题 →</button>`;
          }
          const sEl = document.getElementById("saQScore");
          const stEl = document.getElementById("saQStreak");
          const bEl = document.getElementById("saQBest");
          if (sEl) sEl.textContent = String(score);
          if (stEl) stEl.textContent = `${streak} 🔥`;
          if (bEl) bEl.textContent = String(best);
          const nb = document.getElementById("saQNextBtn");
          if (nb) nb.addEventListener("click", () => nextMosaicRound(0));
        });
      });
    }

    function pickDistinctHoursGame(excludeId) {
      for (let i = 0; i < 60; i++) {
        const c = withHours[Math.floor(Math.random() * withHours.length)];
        if (c && c.id !== excludeId) return c;
      }
      return withHours[0] || null;
    }

    function renderDuelRound() {
      clearQuizTimer();
      duelLocked = false;
      const myToken = ++duelToken;
      const box = document.getElementById("saQuizInner");
      if (!box) return;
      if (withHours.length < 2) {
        box.innerHTML = `<div style="padding:28px;text-align:center;color:#94a3b8">需要至少 2 款有游玩时长的游戏才能开启时长大比拼！</div>`;
        return;
      }
      if (!duelLeft) duelLeft = pickDistinctHoursGame(null);
      duelRight = pickDistinctHoursGame(duelLeft.id);
      const lH = Number((duelLeft.total_seconds || 0) / 3600).toFixed(1);
      const rH = Number((duelRight.total_seconds || 0) / 3600).toFixed(1);

      box.innerHTML = `
        <div class="sa-duel-grid">
          <div class="sa-duel-card">
            ${_gameCover(duelLeft) ? `<img src="${_esc(_gameCover(duelLeft))}" loading="lazy" decoding="async" alt=""/>` : `<div style="width:148px;height:196px;border-radius:10px;background:#1e293b;display:grid;place-items:center;font-weight:900">${_esc(String(duelLeft.name || "").slice(0, 2))}</div>`}
            <div style="font-weight:800;font-size:14.5px">${_esc(duelLeft.name)}</div>
            <div style="font-size:11.5px;color:#94a3b8">${_esc(duelLeft.sub_platform || duelLeft.platform)}</div>
            <div style="font-size:26px;font-weight:900;color:#38bdf8">${lH} h</div>
          </div>
          <div class="sa-duel-vs">VS</div>
          <div class="sa-duel-card">
            ${_gameCover(duelRight) ? `<img src="${_esc(_gameCover(duelRight))}" loading="lazy" decoding="async" alt=""/>` : `<div style="width:148px;height:196px;border-radius:10px;background:#1e293b;display:grid;place-items:center;font-weight:900">${_esc(String(duelRight.name || "").slice(0, 2))}</div>`}
            <div style="font-weight:800;font-size:14.5px">${_esc(duelRight.name)}</div>
            <div style="font-size:11.5px;color:#94a3b8">${_esc(duelRight.sub_platform || duelRight.platform)}</div>
            <div id="saDuelRightVal" style="font-size:26px;font-weight:900;color:#fbbf24">??? h</div>
            <div class="row-inline" style="gap:8px;margin-top:4px" id="saDuelBtns">
              <button type="button" class="sa-btn primary" id="saDuelHigher">▲ 比左高</button>
              <button type="button" class="sa-btn" id="saDuelLower">▼ 比左低</button>
            </div>
          </div>
        </div>
        <div id="saDuelFb" style="text-align:center;margin-top:12px;min-height:26px;font-weight:800"></div>
      `;

      const guess = (pickHigher) => {
        if (duelLocked) return;
        duelLocked = true;
        const lSec = Number(duelLeft.total_seconds || 0);
        const rSec = Number(duelRight.total_seconds || 0);
        const ok = pickHigher ? (rSec >= lSec) : (rSec <= lSec);
        const rv = document.getElementById("saDuelRightVal");
        const fb = document.getElementById("saDuelFb");
        if (rv) rv.textContent = `${rH} h`;
        if (ok) {
          streak += 1;
          const gained = 180 + Math.min(240, (streak - 1) * 40);
          score += gained;
          playTone(659.3, 0.08, "triangle", 0.16);
          setTimeout(() => playTone(987.8, 0.14, "triangle", 0.16), 80);
          recordQuizProgress();
          if (fb) fb.innerHTML = `<span style="color:#4ade80">✨ 眼光太准了！+${gained} 分（连击 ×${streak}）</span>`;
        } else {
          streak = 0;
          score = 0;
          playTone(185, 0.24, "sawtooth", 0.12);
          if (fb) fb.innerHTML = `<span style="color:#f87171">💥 猜错啦！它实际是 ${rH}h，连击清零重来～</span>`;
        }
        const sEl = document.getElementById("saQScore");
        const stEl = document.getElementById("saQStreak");
        const bEl = document.getElementById("saQBest");
        if (sEl) sEl.textContent = String(score);
        if (stEl) stEl.textContent = `${streak} 🔥`;
        if (bEl) bEl.textContent = String(best);
        const tm = setTimeout(() => {
          if (!isArcadeOpen() || rt.activeTab !== "quiz" || subMode !== "duel" || myToken !== duelToken) return;
          duelLeft = duelRight;
          renderDuelRound();
        }, 1250);
        addCleanup(() => clearTimeout(tm));
      };

      const bh = document.getElementById("saDuelHigher");
      const bl = document.getElementById("saDuelLower");
      if (bh) bh.addEventListener("click", () => guess(true));
      if (bl) bl.addEventListener("click", () => guess(false));
    }

    function nextShotRound(retryCount = 0) {
      clearQuizTimer();
      const box = document.getElementById("saQuizInner");
      if (!box) return;
      if (withShots.length < 4 || retryCount >= 6) {
        box.innerHTML = `<div style="padding:28px;text-align:center;color:#94a3b8">${retryCount >= 6 ? "截图加载异常，请切换其它模式！" : "需要至少 4 款已存档游戏截图的作品才能开启「猜高光截图」模式！"}</div>`;
        return;
      }
      const target = withShots[Math.floor(Math.random() * withShots.length)];
      const distractors = [];
      const usedIds = new Set([target.id]);
      let guard = 0;
      const distPool = withShots.length >= 12 ? withShots : pool;
      while (distractors.length < 3 && guard < 120) {
        guard++;
        const cand = distPool[Math.floor(Math.random() * distPool.length)];
        if (cand && cand.name && !usedIds.has(cand.id)) { usedIds.add(cand.id); distractors.push(cand); }
      }
      const opts = [target, ...distractors].sort(() => Math.random() - 0.5);
      activeAnswer = target;
      let answered = false;
      const shotUrl = `/api/media/shot/${target.fallback_shot_id}?w=640`;

      box.innerHTML = `
        <div class="sa-quiz-grid" style="grid-template-columns:minmax(260px,1.25fr) 1fr">
          <div class="sa-quiz-cover-box" style="aspect-ratio:16/9;overflow:hidden;border-radius:12px;background:#090f1e;display:grid;place-items:center">
            <img id="saShotQuizImg" src="${_esc(shotUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block" />
          </div>
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
              <span class="sa-unlock-chip">📸 来自你的真实游玩截图 · 按 1~4 快速抢答</span>
            </div>
            <div class="sa-quiz-opts">
              ${opts.map((o, idx) => `
                <button type="button" class="sa-quiz-opt" data-gid="${o.id}">
                  <span><kbd style="opacity:0.6;font-size:10.5px;margin-right:6px">[${idx + 1}]</kbd>${_esc(o.name)}</span>
                  <span style="font-size:11px;color:#94a3b8">${_esc(o.sub_platform || o.platform || "")}</span>
                </button>
              `).join("")}
            </div>
            <div id="saShotFeedback" style="margin-top:12px;min-height:36px;display:flex;align-items:center;justify-content:space-between;gap:8px"></div>
          </div>
        </div>
      `;
      const imEl = document.getElementById("saShotQuizImg");
      if (imEl) imEl.onerror = () => { if (isArcadeOpen() && rt.activeTab === "quiz" && subMode === "shot") nextShotRound(retryCount + 1); };
      box.querySelectorAll(".sa-quiz-opt").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (answered) return;
          answered = true;
          const picked = Number(btn.dataset.gid);
          const ok = picked === activeAnswer.id;
          box.querySelectorAll(".sa-quiz-opt").forEach((b) => {
            b.disabled = true;
            if (Number(b.dataset.gid) === activeAnswer.id) b.classList.add("correct");
            else if (Number(b.dataset.gid) === picked && !ok) b.classList.add("wrong");
          });
          const fb = document.getElementById("saShotFeedback");
          if (ok) {
            streak += 1;
            const gained = 240 + Math.min(240, (streak - 1) * 45);
            score += gained;
            playTone(659.3, 0.08, "triangle", 0.16);
            setTimeout(() => playTone(987.8, 0.14, "triangle", 0.16), 80);
            recordQuizProgress();
            if (fb) fb.innerHTML = `<span style="color:#4ade80;font-weight:800">✨ 瞬间认出！+${gained} 分（连击 ×${streak}）</span><button type="button" class="sa-btn primary" id="saQNextBtn">下一题 →</button>`;
          } else {
            streak = 0;
            playTone(196, 0.22, "sawtooth", 0.12);
            if (fb) fb.innerHTML = `<span style="color:#f87171;font-weight:800">💥 这是你在《${_esc(activeAnswer.name)}》里的截图哦！</span><button type="button" class="sa-btn primary" id="saQNextBtn">再战一题 →</button>`;
          }
          const sEl = document.getElementById("saQScore"), stEl = document.getElementById("saQStreak"), bEl = document.getElementById("saQBest");
          if (sEl) sEl.textContent = String(score);
          if (stEl) stEl.textContent = `${streak} 🔥`;
          if (bEl) bEl.textContent = String(best);
          const nb = document.getElementById("saQNextBtn");
          if (nb) nb.addEventListener("click", () => nextShotRound(0));
        });
      });
    }

    function pickDistinctScoreGame(excludeId, excludeScore) {
      for (let i = 0; i < 80; i++) {
        const c = withScore[Math.floor(Math.random() * withScore.length)];
        if (c && c.id !== excludeId && (excludeScore == null || Math.abs(Number(c.gc_score) - Number(excludeScore)) >= 1.5)) return c;
      }
      return withScore.find((c) => c.id !== excludeId) || withScore[0] || null;
    }

    function renderScoreDuelRound() {
      clearQuizTimer();
      duelLocked = false;
      const myToken = ++duelToken;
      const box = document.getElementById("saQuizInner");
      if (!box) return;
      if (withScore.length < 2) {
        box.innerHTML = `<div style="padding:28px;text-align:center;color:#94a3b8">需要至少 2 款已有综合口碑分的游戏才能开启「口碑大比拼」！</div>`;
        return;
      }
      if (!duelLeft || duelLeft.gc_score == null) duelLeft = pickDistinctScoreGame(null, null);
      duelRight = pickDistinctScoreGame(duelLeft.id, duelLeft.gc_score);
      const lSc = Number(duelLeft.gc_score || 0).toFixed(1);
      const rSc = Number(duelRight.gc_score || 0).toFixed(1);

      box.innerHTML = `
        <div class="sa-duel-grid">
          <div class="sa-duel-card">
            ${_gameCover(duelLeft) ? `<img src="${_esc(_gameCover(duelLeft))}" loading="lazy" decoding="async" alt=""/>` : `<div style="width:148px;height:196px;border-radius:10px;background:#1e293b;display:grid;place-items:center;font-weight:900">${_esc(String(duelLeft.name || "").slice(0, 2))}</div>`}
            <div style="font-weight:800;font-size:14.5px">${_esc(duelLeft.name)}</div>
            <div style="font-size:11.5px;color:#94a3b8">${_esc(duelLeft.sub_platform || duelLeft.platform)}${duelLeft.release_year ? ` · ${duelLeft.release_year}` : ""}</div>
            <div style="font-size:26px;font-weight:900;color:#38bdf8">${_esc(duelLeft.gc_rarity || "")} ${lSc}</div>
          </div>
          <div class="sa-duel-vs">VS</div>
          <div class="sa-duel-card">
            ${_gameCover(duelRight) ? `<img src="${_esc(_gameCover(duelRight))}" loading="lazy" decoding="async" alt=""/>` : `<div style="width:148px;height:196px;border-radius:10px;background:#1e293b;display:grid;place-items:center;font-weight:900">${_esc(String(duelRight.name || "").slice(0, 2))}</div>`}
            <div style="font-weight:800;font-size:14.5px">${_esc(duelRight.name)}</div>
            <div style="font-size:11.5px;color:#94a3b8">${_esc(duelRight.sub_platform || duelRight.platform)}${duelRight.release_year ? ` · ${duelRight.release_year}` : ""}</div>
            <div id="saDuelRightVal" style="font-size:26px;font-weight:900;color:#fbbf24">??? 分</div>
            <div class="row-inline" style="gap:8px;margin-top:4px">
              <button type="button" class="sa-btn primary" id="saDuelHigher">▲ 口碑更高</button>
              <button type="button" class="sa-btn" id="saDuelLower">▼ 口碑更低</button>
            </div>
          </div>
        </div>
        <div id="saDuelFb" style="text-align:center;margin-top:12px;min-height:26px;font-weight:800"></div>
      `;

      const guess = (pickHigher) => {
        if (duelLocked) return;
        duelLocked = true;
        const ok = pickHigher ? (Number(rSc) >= Number(lSc)) : (Number(rSc) <= Number(lSc));
        const rv = document.getElementById("saDuelRightVal");
        const fb = document.getElementById("saDuelFb");
        if (rv) rv.textContent = `${duelRight.gc_rarity || ""} ${rSc}`;
        if (ok) {
          streak += 1;
          const gained = 190 + Math.min(240, (streak - 1) * 40);
          score += gained;
          playTone(659.3, 0.08, "triangle", 0.16);
          setTimeout(() => playTone(987.8, 0.14, "triangle", 0.16), 80);
          recordQuizProgress();
          if (fb) fb.innerHTML = `<span style="color:#4ade80">✨ 鉴赏眼光超神！+${gained} 分（连击 ×${streak}）</span>`;
        } else {
          streak = 0;
          score = 0;
          playTone(185, 0.24, "sawtooth", 0.12);
          if (fb) fb.innerHTML = `<span style="color:#f87171">💥 猜错啦！它综合分是 ${rSc}（${_esc(duelRight.gc_rarity || "")}），连击清零～</span>`;
        }
        const sEl = document.getElementById("saQScore"), stEl = document.getElementById("saQStreak"), bEl = document.getElementById("saQBest");
        if (sEl) sEl.textContent = String(score);
        if (stEl) stEl.textContent = `${streak} 🔥`;
        if (bEl) bEl.textContent = String(best);
        const tm = setTimeout(() => {
          if (!isArcadeOpen() || rt.activeTab !== "quiz" || subMode !== "score" || myToken !== duelToken) return;
          duelLeft = duelRight;
          renderScoreDuelRound();
        }, 1250);
        addCleanup(() => clearTimeout(tm));
      };
      const bh = document.getElementById("saDuelHigher"), bl = document.getElementById("saDuelLower");
      if (bh) bh.addEventListener("click", () => guess(true));
      if (bl) bl.addEventListener("click", () => guess(false));
    }

    function bootSubMode() {
      stage.innerHTML = renderHud();
      const bm = document.getElementById("saQModeMosaic");
      const bs = document.getElementById("saQModeShot");
      const bd = document.getElementById("saQModeDuel");
      const bsc = document.getElementById("saQModeScore");
      if (bm) bm.addEventListener("click", () => { subMode = "mosaic"; bootSubMode(); });
      if (bs) bs.addEventListener("click", () => { subMode = "shot"; bootSubMode(); });
      if (bd) bd.addEventListener("click", () => { subMode = "duel"; duelLeft = null; bootSubMode(); });
      if (bsc) bsc.addEventListener("click", () => { subMode = "score"; duelLeft = null; bootSubMode(); });
      if (subMode === "mosaic") nextMosaicRound();
      else if (subMode === "shot") nextShotRound();
      else if (subMode === "score") renderScoreDuelRound();
      else renderDuelRound();
    }

    bootSubMode();
  }

  /* ============================================================================
     GAME 2: 🐍 热力图贪吃蛇 (Heatmap Neon Snake)
     ============================================================================ */
  function mountSnakeGame() {
    const stage = document.getElementById("saStage");
    if (!stage) return;
    const COLS = 22, ROWS = 16, CELL = 25;
    let best = loadBestScores().snake || 0;
    let snake = [], prevSnake = [], dir = { x: 1, y: 0 }, dirQueue = [];
    let food = null, score = 0, running = false, paused = false, gameOver = false, deadAt = 0;
    let stepMs = 125, lastTick = 0, rafId = 0, turboOn = false;
    let snParticles = [];
    let heatmapGrid = new Uint8Array(COLS * ROWS);
    let repSn500 = false, repSn1500 = false, repSnLen28 = false;

    // Load user's real yearly play heatmap onto the Snake board backdrop (best-effort, non-blocking)
    if (typeof api === "function") {
      api(`/api/heatmap?year=${new Date().getFullYear()}`).then((res) => {
        const days = (res && (res.days || res.data)) || [];
        if (!Array.isArray(days) || !days.length) return;
        for (let i = 0; i < Math.min(days.length, COLS * ROWS); i++) {
          const d = days[days.length - 1 - i];
          const sec = Number((d && (d.seconds ?? d.total_seconds ?? d.value)) || 0);
          heatmapGrid[i] = sec >= 7200 ? 4 : (sec >= 3600 ? 3 : (sec >= 1200 ? 2 : (sec > 0 ? 1 : 0)));
        }
      }).catch(() => { });
    }

    stage.innerHTML = `
      <div class="sa-hud">
        <div class="sa-hud-stats">
          <div class="sa-stat"><span>SCORE</span><strong id="saSnScore">0</strong></div>
          <div class="sa-stat"><span>LENGTH</span><strong id="saSnLen" style="color:#4ade80">4</strong></div>
          <div class="sa-stat"><span>BEST</span><strong id="saSnBest" style="color:#fbbf24">${best}</strong></div>
        </div>
        <div class="row-inline" style="gap:8px">
          <button type="button" class="sa-btn primary" id="saSnStart">▶ 开始 / 重开</button>
          <button type="button" class="sa-btn" id="saSnPause">⏸ 暂停</button>
        </div>
      </div>
      <div class="sa-canvas-wrap">
        <canvas class="sa-canvas" id="saSnakeCanvas" width="${COLS * CELL}" height="${ROWS * CELL}"></canvas>
        <div class="sa-dpad">
          <div></div><button type="button" data-d="up">▲</button><div></div>
          <button type="button" data-d="left">◀</button><button type="button" data-d="down">▼</button><button type="button" data-d="right">▶</button>
        </div>
      </div>
    `;

    const canvas = document.getElementById("saSnakeCanvas");
    const ctx = canvas.getContext("2d");

    function spawnFood() {
      const occ = new Set(snake.map((p) => `${p.x},${p.y}`));
      const free = [];
      for (let x = 0; x < COLS; x++) for (let y = 0; y < ROWS; y++) if (!occ.has(`${x},${y}`)) free.push({ x, y });
      if (!free.length) return null;
      const pos = free[Math.floor(Math.random() * free.length)];
      const r = Math.random();
      const kind = r < 0.12 ? "trophy" : (r < 0.34 ? "star" : "normal");
      return { ...pos, kind };
    }

    function resetGame() {
      snake = [{ x: 8, y: 8 }, { x: 7, y: 8 }, { x: 6, y: 8 }, { x: 5, y: 8 }];
      prevSnake = snake.map((p) => ({ ...p }));
      dir = { x: 1, y: 0 };
      dirQueue = [];
      snParticles = [];
      turboOn = false;
      score = 0;
      stepMs = 125;
      paused = false;
      gameOver = false;
      running = true;
      repSn500 = false;
      repSn1500 = false;
      repSnLen28 = false;
      food = spawnFood();
      lastTick = performance.now();
      updateHud();
    }

    function updateHud() {
      const s = document.getElementById("saSnScore");
      const l = document.getElementById("saSnLen");
      const b = document.getElementById("saSnBest");
      if (s) s.textContent = String(score);
      if (l) l.textContent = String(snake.length);
      if (b) b.textContent = String(best);
    }

    function queueDir(nx, ny) {
      const ref = dirQueue.length ? dirQueue[dirQueue.length - 1] : dir;
      if (ref.x + nx === 0 && ref.y + ny === 0) return;
      if (ref.x === nx && ref.y === ny) return;
      if (dirQueue.length < 2) dirQueue.push({ x: nx, y: ny });
    }

    // Pre-render the static yearly heatmap grid once onto an offscreen canvas (avoids 300+ roundRect calls every frame)
    const HM_COLS = ["rgba(148,163,184,0.075)", "rgba(22,163,74,0.16)", "rgba(34,197,94,0.24)", "rgba(74,222,128,0.32)", "rgba(56,189,248,0.34)"];
    let bgCanvas = null;
    try {
      bgCanvas = document.createElement("canvas");
      bgCanvas.width = canvas.width;
      bgCanvas.height = canvas.height;
      const bctx = bgCanvas.getContext("2d");
      if (bctx) {
        bctx.fillStyle = "#060b14";
        bctx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
        for (let x = 0; x < COLS; x++) {
          for (let y = 0; y < ROWS; y++) {
            const lv = heatmapGrid[y * COLS + x] || 0;
            const px = x * CELL + 2, py = y * CELL + 2, sz = CELL - 4;
            bctx.fillStyle = HM_COLS[lv] || HM_COLS[0];
            bctx.beginPath();
            bctx.roundRect ? bctx.roundRect(px, py, sz, sz, 5) : bctx.fillRect(px, py, sz, sz);
            bctx.fill();
          }
        }
      }
    } catch { bgCanvas = null; }

    function drawTile(x, y, color, rad = 6) {
      const px = x * CELL + 2, py = y * CELL + 2, sz = CELL - 4;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(px, py, sz, sz, rad) : ctx.fillRect(px, py, sz, sz);
      ctx.fill();
    }

    function draw(nowTs = performance.now()) {
      if (bgCanvas) {
        ctx.drawImage(bgCanvas, 0, 0);
      } else {
        ctx.fillStyle = "#060b14";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (let x = 0; x < COLS; x++) {
          for (let y = 0; y < ROWS; y++) {
            const lv = heatmapGrid[y * COLS + x] || 0;
            drawTile(x, y, HM_COLS[lv] || HM_COLS[0], 5);
          }
        }
      }
      // Food with gentle breathing glow
      const pulse = 0.5 + 0.5 * Math.sin(nowTs * 0.008);
      if (food) {
        if (food.kind === "trophy") {
          drawTile(food.x, food.y, `rgba(250,204,21,${0.24 + pulse * 0.18})`, 6);
          ctx.font = "16px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText("🏆", food.x * CELL + CELL / 2, food.y * CELL + CELL / 2 + 1);
        } else if (food.kind === "star") {
          drawTile(food.x, food.y, `rgba(244,114,182,${0.26 + pulse * 0.18})`, 6);
          ctx.font = "16px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText("★", food.x * CELL + CELL / 2, food.y * CELL + CELL / 2 + 1);
        } else {
          drawTile(food.x, food.y, `rgba(74,222,128,${0.75 + pulse * 0.25})`, 6);
        }
      }
      // Smooth 60/144fps interpolated Snake glide!
      const effStep = turboOn ? Math.max(48, stepMs * 0.56) : stepMs;
      const alpha = (running && !paused && !gameOver) ? Math.max(0, Math.min(1, (nowTs - lastTick) / effStep)) : 1;
      for (let i = snake.length - 1; i >= 0; i--) {
        const cur = snake[i];
        const prev = prevSnake[Math.min(i, prevSnake.length - 1)] || cur;
        const ix = prev.x + (cur.x - prev.x) * alpha;
        const iy = prev.y + (cur.y - prev.y) * alpha;
        const t = 1 - i / Math.max(1, snake.length);
        const col = i === 0
          ? (turboOn ? "#fde047" : "#38bdf8")
          : (turboOn ? (t > 0.5 ? "#f472b6" : "#c084fc") : (t > 0.6 ? "#22c55e" : (t > 0.3 ? "#16a34a" : "#15803d")));
        const px = ix * CELL + 2, py = iy * CELL + 2, sz = CELL - 4;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(px, py, sz, sz, i === 0 ? 8 : 5) : ctx.fillRect(px, py, sz, sz);
        ctx.fill();
        if (i === 0) {
          // Cute neon eyes looking toward movement direction
          ctx.fillStyle = "#060b14";
          const cx = px + sz / 2 + dir.x * 4, cy = py + sz / 2 + dir.y * 4;
          const ox = dir.y !== 0 ? 4 : 0, oy = dir.x !== 0 ? 4 : 0;
          ctx.beginPath(); ctx.arc(cx - ox, cy - oy, 2.2, 0, Math.PI * 2); ctx.arc(cx + ox, cy + oy, 2.2, 0, Math.PI * 2); ctx.fill();
        }
      }
      // Eat burst particles
      for (let i = snParticles.length - 1; i >= 0; i--) {
        const p = snParticles[i];
        p.x += p.vx; p.y += p.vy; p.life -= 0.05;
        if (p.life <= 0) { snParticles.splice(i, 1); continue; }
        ctx.save(); ctx.globalAlpha = p.life; ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }
      if (turboOn && running && !paused && !gameOver) {
        ctx.save(); ctx.fillStyle = "#fde047"; ctx.font = "900 11px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "right"; ctx.fillText("⚡ SHIFT 冲刺 ×2 分", canvas.width - 10, 16); ctx.restore();
      }

      if (!running || paused || gameOver) {
        ctx.fillStyle = "rgba(6,11,20,0.68)";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "900 24px 'Microsoft YaHei', sans-serif";
        ctx.fillText(gameOver ? `GAME OVER · ${score} 分` : (paused ? "已暂停" : "热力图贪吃蛇"), canvas.width / 2, canvas.height / 2 - 14);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "600 13.5px 'Microsoft YaHei', sans-serif";
        ctx.fillText("方向键 / WASD 移动 · 按住 Shift 加速冲刺享双倍分 · ★(+150) 🏆(+300)", canvas.width / 2, canvas.height / 2 + 20);
      }
    }

    function tick(now) {
      if (!isArcadeOpen() || rt.activeTab !== "snake") return;
      rafId = requestAnimationFrame(tick);
      const effStep = turboOn ? Math.max(48, stepMs * 0.56) : stepMs;
      if (running && !paused && !gameOver && now - lastTick >= effStep) {
        lastTick = now;
        prevSnake = snake.map((p) => ({ ...p }));
        if (dirQueue.length) dir = dirQueue.shift();
        const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
        if (head.x < 0 || head.x >= COLS || head.y < 0 || head.y >= ROWS || snake.some((p) => p.x === head.x && p.y === head.y)) {
          gameOver = true;
          running = false;
          turboOn = false;
          deadAt = performance.now();
          best = saveBestScore("snake", score, { flush: true });
          if (window.gcRecordEvent) {
            if (score > 0) window.gcRecordEvent("snake_best_score", score);
            if (snake.length >= 4) window.gcRecordEvent("snake_best_len", snake.length);
          }
          setTimeout(refreshArcadeAchPanel, 450);
          updateHud();
          playTone(170, 0.25, "sawtooth", 0.14);
        } else {
          snake.unshift(head);
          if (food && head.x === food.x && head.y === food.y) {
            const basePts = food.kind === "trophy" ? 300 : (food.kind === "star" ? 150 : 50);
            const pts = turboOn ? basePts * 2 : basePts;
            score += pts;
            const fCol = food.kind === "trophy" ? "#fde047" : (food.kind === "star" ? "#f472b6" : "#4ade80");
            for (let k = 0; k < 12; k++) {
              const a = (Math.PI * 2 * k) / 12 + Math.random() * 0.3;
              const sp = 1.6 + Math.random() * 2.6;
              snParticles.push({ x: head.x * CELL + CELL / 2, y: head.y * CELL + CELL / 2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: fCol, r: 3.4, life: 1.0 });
            }
            best = saveBestScore("snake", score);
            if (window.gcRecordEvent) {
              let hitMilestone = false;
              if (!repSn500 && score >= 500) { repSn500 = true; window.gcRecordEvent("snake_best_score", score); hitMilestone = true; }
              if (!repSn1500 && score >= 1500) { repSn1500 = true; window.gcRecordEvent("snake_best_score", score); hitMilestone = true; }
              if (!repSnLen28 && snake.length >= 28) { repSnLen28 = true; window.gcRecordEvent("snake_best_len", snake.length); hitMilestone = true; }
              if (hitMilestone) setTimeout(refreshArcadeAchPanel, 450);
            }
            stepMs = Math.max(76, 125 - Math.floor(snake.length * 1.4));
            playTone(food.kind === "trophy" ? 988 : (food.kind === "star" ? 784 : 523), 0.09, "triangle", 0.15);
            food = spawnFood();
            updateHud();
          } else {
            snake.pop();
          }
        }
      }
      draw(now);
    }

    const onKey = (e) => {
      if (!isArcadeOpen() || rt.activeTab !== "snake" || isTypingInField()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Shift") { turboOn = true; return; }
      const k = (e.key || "").toLowerCase();
      const c = e.code || "";
      const isUp = k === "arrowup" || k === "w" || c === "ArrowUp" || c === "KeyW";
      const isDown = k === "arrowdown" || k === "s" || c === "ArrowDown" || c === "KeyS";
      const isLeft = k === "arrowleft" || k === "a" || c === "ArrowLeft" || c === "KeyA";
      const isRight = k === "arrowright" || k === "d" || c === "ArrowRight" || c === "KeyD";
      const isStartKey = k === " " || c === "Space" || k === "enter" || c === "Enter";
      if (isUp || isDown || isLeft || isRight || isStartKey) e.preventDefault();
      if (isStartKey) {
        if (!running || gameOver) resetGame();
        else { paused = !paused; if (!paused) lastTick = performance.now(); }
        return;
      }
      if (!(isUp || isDown || isLeft || isRight)) return;
      if (!running) {
        if (gameOver && performance.now() - deadAt < 280) return;
        resetGame();
      }
      if (paused) { paused = false; lastTick = performance.now(); }
      if (isUp) queueDir(0, -1);
      else if (isDown) queueDir(0, 1);
      else if (isLeft) queueDir(-1, 0);
      else if (isRight) queueDir(1, 0);
    };
    const onKeyUpSn = (e) => { if (e.key === "Shift") turboOn = false; };
    const onBlurSn = () => { turboOn = false; };
    const onVisChange = () => {
      if (document.hidden && running && !gameOver) { paused = true; turboOn = false; }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUpSn);
    window.addEventListener("blur", onBlurSn);
    document.addEventListener("visibilitychange", onVisChange);
    addCleanup(() => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUpSn);
      window.removeEventListener("blur", onBlurSn);
      document.removeEventListener("visibilitychange", onVisChange);
      cancelAnimationFrame(rafId);
    });

    document.getElementById("saSnStart").addEventListener("click", (ev) => { ev.currentTarget.blur(); resetGame(); });
    document.getElementById("saSnPause").addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      if (running) { paused = !paused; if (!paused) lastTick = performance.now(); }
    });
    stage.querySelectorAll(".sa-dpad button").forEach((b) => {
      b.addEventListener("click", () => {
        b.blur();
        if (!running) resetGame();
        if (paused) { paused = false; lastTick = performance.now(); }
        const d = b.dataset.d;
        if (d === "up") queueDir(0, -1);
        else if (d === "down") queueDir(0, 1);
        else if (d === "left") queueDir(-1, 0);
        else if (d === "right") queueDir(1, 0);
      });
    });

    resetGame();
    rafId = requestAnimationFrame(tick);
  }

  /* ============================================================================
     GAME 3: 🧱 像素弹珠打砖块 (Cover-Reveal Breakout!)
     ============================================================================ */
  async function mountBreakoutGame() {
    const stage = document.getElementById("saStage");
    if (!stage) return;
    const myMountSeq = rt.mountSeq;
    const pool = await ensureGamesPool();
    if (myMountSeq !== rt.mountSeq || !isArcadeOpen() || rt.activeTab !== "breakout") return;
    const covPool = pool.filter((g) => Boolean(_gameCover(g)) && g.name);

    const W = 560, H = 410;
    let best = loadBestScores().breakout || 0;
    let score = 0, lives = 3, level = 1, running = false, cleared = false, gameOver = false, stageLostLife = false;
    let speedFactor = Math.max(0.8, Math.min(3.2, Number(localStorage.getItem("gc_sa_br_spd_v2") || "1.6") || 1.6));
    const speedMeta = (v) => {
      if (v <= 1.15) return { icon: "🐢", label: "悠闲", color: "#4ade80" };
      if (v <= 1.65) return { icon: "🎯", label: "标准", color: "#38bdf8" };
      if (v <= 2.25) return { icon: "🔥", label: "疾风", color: "#fb923c" };
      if (v <= 2.75) return { icon: "⚡", label: "狂暴", color: "#f472b6" };
      return { icon: "💀", label: "极速", color: "#ef4444" };
    };
    const initMeta = speedMeta(speedFactor);
    let paddle = { x: W / 2 - 56, w: 112, h: 12 };
    let balls = [];
    let bricks = [];
    let drops = [];
    let brParticles = [];
    let brCombo = 0, fireUntil = 0, magnetCharges = 0;
    const BR_SCALE = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98];
    let mysteryGame = null, mysteryImg = null, stageToken = 0;
    let keys = { left: false, right: false };
    let rafId = 0, lastFrameTs = 0;

    stage.innerHTML = `
      <div class="sa-hud">
        <div class="sa-hud-stats">
          <div class="sa-stat"><span>SCORE</span><strong id="saBrScore">0</strong></div>
          <div class="sa-stat"><span>STAGE</span><strong id="saBrStage" style="color:#f472b6">1</strong></div>
          <div class="sa-stat"><span>LIVES</span><strong id="saBrLives" style="color:#4ade80">❤❤❤</strong></div>
          <div class="sa-stat"><span>BEST</span><strong id="saBrBest" style="color:#fbbf24">${best}</strong></div>
        </div>
        <div class="row-inline" style="gap:8px;flex-wrap:wrap">
          <div class="sa-br-speed-box" title="自由拖动调整球速：0.8x 悠闲 → 3.2x 极速（≥2.8x 极速 / ≥3.0x 零失误通关可解锁高难成就）">
            <span style="font-size:11.5px;color:#94a3b8;font-weight:700">球速</span>
            <input type="range" class="sa-br-speed-slider" id="saBrSpeed" min="0.8" max="3.2" step="0.1" value="${speedFactor.toFixed(1)}" />
            <span class="sa-br-speed-tag" id="saBrSpeedTag" style="color:${initMeta.color}">${initMeta.icon} ${initMeta.label} ${speedFactor.toFixed(1)}x</span>
          </div>
          <button type="button" class="sa-btn primary" id="saBrRestart">↻ 换新封面重开</button>
        </div>
      </div>
      <div class="sa-canvas-wrap">
        <canvas class="sa-canvas" id="saBreakoutCanvas" width="${W}" height="${H}" style="cursor:ew-resize"></canvas>
        <div style="font-size:12px;color:#94a3b8" id="saBrHint">移动鼠标或 ←/→ 控板，空格发射磁力球，击碎砖块揭晓游戏封面！（道具：↔宽板 / ⚡分裂 / 🔥穿透火球 / 🧲磁力板 / ❤生命）</div>
      </div>
    `;

    const canvas = document.getElementById("saBreakoutCanvas");
    const ctx = canvas.getContext("2d");

    function updateHud() {
      const s = document.getElementById("saBrScore");
      const st = document.getElementById("saBrStage");
      const l = document.getElementById("saBrLives");
      const b = document.getElementById("saBrBest");
      if (s) s.textContent = String(score);
      if (st) st.textContent = String(level);
      if (l) l.textContent = "❤".repeat(Math.max(0, lives)) || "0";
      if (b) b.textContent = String(best);
    }

    function _baseBallSpeed() {
      return Math.min(13.8, (3.85 + (level - 1) * 0.42) * speedFactor);
    }

    let stageMinSpeed = speedFactor;
    function initStage(newGame = false) {
      if (newGame) { score = 0; lives = 3; level = 1; }
      cleared = false; gameOver = false; running = true; stageLostLife = false;
      stageMinSpeed = speedFactor;
      lastFrameTs = performance.now();
      paddle = { x: W / 2 - 56, w: 112, h: 12 };
      const spd = _baseBallSpeed();
      balls = [{ x: W / 2, y: H - 56, vx: spd * (Math.random() < 0.5 ? -0.62 : 0.62), vy: -spd, r: 7, trail: [], stuck: false, stickOff: 0 }];
      drops = [];
      bricks = [];
      brParticles = [];
      brCombo = 0; fireUntil = 0; magnetCharges = 0;
      const rows = 5, cols = 8, bw = 60, bh = 24, gap = 6, ox = (W - (cols * bw + (cols - 1) * gap)) / 2, oy = 42;
      const rowCols = ["#f472b6", "#c084fc", "#38bdf8", "#34d399", "#fbbf24"];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          bricks.push({ x: ox + c * (bw + gap), y: oy + r * (bh + gap), w: bw, h: bh, alive: true, color: rowCols[r % rowCols.length], coverColor: rowCols[r % rowCols.length], r, c });
        }
      }
      mysteryImg = null;
      const myStageTok = ++stageToken;
      if (covPool.length) {
        mysteryGame = covPool[Math.floor(Math.random() * covPool.length)];
        const im = new Image();
        im.crossOrigin = "anonymous";
        im.onload = () => {
          if (myStageTok !== stageToken) return;
          mysteryImg = im;
          // Sample real pixel RGB from the hidden cover for each brick's shatter particles!
          try {
            const sc = document.createElement("canvas");
            sc.width = cols; sc.height = rows;
            const sctx = sc.getContext("2d");
            sctx.drawImage(im, 0, 0, cols, rows);
            const data = sctx.getImageData(0, 0, cols, rows).data;
            for (const br of bricks) {
              const idx = (br.r * cols + br.c) * 4;
              br.coverColor = `rgb(${data[idx]},${data[idx + 1]},${data[idx + 2]})`;
            }
          } catch { }
        };
        im.src = _gameCover(mysteryGame);
      } else {
        mysteryGame = null;
      }
      updateHud();
    }

    function releaseStuckBalls() {
      const spd = _baseBallSpeed();
      for (const b of balls) {
        if (b.stuck) {
          b.stuck = false;
          const rel = Math.max(-0.9, Math.min(0.9, (b.stickOff || 0) / Math.max(1, paddle.w / 2)));
          const angle = rel * 1.05;
          b.vx = Math.sin(angle) * spd;
          b.vy = -Math.abs(Math.cos(angle) * spd);
        }
      }
    }

    function step(now) {
      if (!isArcadeOpen() || rt.activeTab !== "breakout") return;
      rafId = requestAnimationFrame(step);
      const ts = typeof now === "number" ? now : performance.now();
      if (!lastFrameTs) lastFrameTs = ts;
      const dtScale = Math.max(0.2, Math.min(2.2, (ts - lastFrameTs) / (1000 / 60)));
      lastFrameTs = ts;
      const isFire = ts < fireUntil;

      if (running && !cleared && !gameOver) {
        const curBallSpd = _baseBallSpeed();
        const padSpd = Math.max(8.0, curBallSpd * (speedFactor >= 1.8 ? 1.85 : 1.45));
        if (keys.left) paddle.x = Math.max(8, paddle.x - padSpd * dtScale);
        if (keys.right) paddle.x = Math.min(W - paddle.w - 8, paddle.x + padSpd * dtScale);

        let maxBallStep = 0;
        for (const b of balls) {
          if (b.stuck) { b.x = paddle.x + paddle.w / 2 + (b.stickOff || 0); b.y = H - 30 - b.r - 1; continue; }
          maxBallStep = Math.max(maxBallStep, Math.hypot(b.vx, b.vy) * dtScale);
        }
        const subSteps = Math.max(1, Math.min(6, Math.ceil(maxBallStep / 4.2)));
        const subDt = dtScale / subSteps;

        for (let sIdx = 0; sIdx < subSteps; sIdx++) {
          for (let i = balls.length - 1; i >= 0; i--) {
            const b = balls[i];
            if (b.stuck) continue;
            b.x += b.vx * subDt; b.y += b.vy * subDt;
            if (b.x - b.r < 0) { b.x = b.r; b.vx = Math.abs(b.vx); }
            if (b.x + b.r > W) { b.x = W - b.r; b.vx = -Math.abs(b.vx); }
            if (b.y - b.r < 0) { b.y = b.r; b.vy = Math.abs(b.vy); }
            // Paddle collision
            const py = H - 30;
            if (b.vy > 0 && b.y + b.r >= py && b.y - b.r <= py + paddle.h && b.x >= paddle.x - 4 && b.x <= paddle.x + paddle.w + 4) {
              brCombo = 0;
              if (magnetCharges > 0) {
                magnetCharges -= 1;
                b.stuck = true;
                b.stickOff = Math.max(-paddle.w * 0.42, Math.min(paddle.w * 0.42, b.x - (paddle.x + paddle.w / 2)));
                b.y = py - b.r - 1;
                playTone(587.3, 0.06, "sine", 0.14);
              } else {
                const rel = (b.x - (paddle.x + paddle.w / 2)) / (paddle.w / 2);
                const speed = Math.hypot(b.vx, b.vy);
                const angle = Math.max(-1.18, Math.min(1.18, rel * 1.12));
                b.vx = Math.sin(angle) * speed;
                b.vy = -Math.abs(Math.cos(angle) * speed);
                b.y = py - b.r - 0.5;
                playTone(440, 0.05, "triangle", 0.12);
              }
            }
            // Brick collision
            for (const br of bricks) {
              if (!br.alive) continue;
              if (b.x + b.r > br.x && b.x - b.r < br.x + br.w && b.y + b.r > br.y && b.y - b.r < br.y + br.h) {
                br.alive = false;
                if (!isFire) {
                  const overlapL = (b.x + b.r) - br.x;
                  const overlapR = (br.x + br.w) - (b.x - b.r);
                  const overlapT = (b.y + b.r) - br.y;
                  const overlapB = (br.y + br.h) - (b.y - b.r);
                  if (Math.min(overlapL, overlapR) < Math.min(overlapT, overlapB)) b.vx = -b.vx;
                  else b.vy = -b.vy;
                }
                brCombo += 1;
                score += 40 + Math.min(80, (brCombo - 1) * 10);
                best = saveBestScore("breakout", score);
                // Spawn cover-pixel-sampled shatter particles!
                for (let k = 0; k < 10; k++) {
                  const ang = Math.random() * Math.PI * 2;
                  const pSpd = 1.4 + Math.random() * 3.4;
                  brParticles.push({
                    x: br.x + br.w * (0.2 + Math.random() * 0.6),
                    y: br.y + br.h * (0.2 + Math.random() * 0.6),
                    vx: Math.cos(ang) * pSpd,
                    vy: Math.sin(ang) * pSpd - 0.8,
                    color: k % 3 === 0 ? br.color : (br.coverColor || br.color),
                    sz: 3 + Math.random() * 3.2,
                    life: 1.0,
                  });
                }
                const chimeHz = BR_SCALE[Math.min(BR_SCALE.length - 1, brCombo - 1)];
                playTone(chimeHz, 0.065, isFire ? "triangle" : "sine", 0.13);
                if (Math.random() < 0.22) {
                  const kinds = ["wide", "multi", "fire", "magnet", "life"];
                  drops.push({ x: br.x + br.w / 2, y: br.y + br.h / 2, vy: 2.3 + Math.min(1.6, speedFactor * 0.45), kind: kinds[Math.floor(Math.random() * kinds.length)] });
                }
                updateHud();
                if (!isFire) break;
              }
            }
            if (b.y - b.r > H) balls.splice(i, 1);
          }
        }
        // Record ball motion trails
        for (const b of balls) {
          if (!b.trail) b.trail = [];
          b.trail.push({ x: b.x, y: b.y });
          if (b.trail.length > 7) b.trail.shift();
        }

        // Power-up drops
        for (let i = drops.length - 1; i >= 0; i--) {
          const d = drops[i];
          d.y += d.vy * dtScale;
          const py = H - 30;
          if (d.y + 10 >= py && d.y - 10 <= py + paddle.h && d.x >= paddle.x && d.x <= paddle.x + paddle.w) {
            if (d.kind === "wide") paddle.w = Math.min(168, paddle.w + 26);
            else if (d.kind === "life") lives = Math.min(5, lives + 1);
            else if (d.kind === "fire") fireUntil = ts + 7000;
            else if (d.kind === "magnet") magnetCharges = Math.min(5, magnetCharges + 3);
            else if (d.kind === "multi" && balls.length) {
              const ref = balls[0];
              balls.push({ ...ref, stuck: false, trail: [], vx: -ref.vx || 3.4, vy: -Math.abs(ref.vy) });
              balls.push({ ...ref, stuck: false, trail: [], vx: (ref.vx || 3.4) * 0.7, vy: -Math.abs(ref.vy) * 1.05 });
            }
            score += 80;
            best = saveBestScore("breakout", score);
            playTone(d.kind === "fire" ? 987.8 : 880, 0.1, "triangle", 0.15);
            updateHud();
            drops.splice(i, 1);
          } else if (d.y > H + 16) {
            drops.splice(i, 1);
          }
        }

        if (!balls.length) {
          lives -= 1;
          brCombo = 0;
          stageLostLife = true;
          updateHud();
          if (lives <= 0) {
            gameOver = true; running = false;
            best = saveBestScore("breakout", score, { flush: true });
            setTimeout(refreshArcadeAchPanel, 450);
            playTone(165, 0.28, "sawtooth", 0.14);
          } else {
            const spd = _baseBallSpeed();
            balls = [{ x: paddle.x + paddle.w / 2, y: H - 56, vx: spd * 0.62, vy: -spd, r: 7, trail: [], stuck: false, stickOff: 0 }];
          }
        }
        if (bricks.every((br) => !br.alive)) {
          cleared = true;
          score += 500;
          best = saveBestScore("breakout", score, { flush: true });
          if (window.gcRecordEvent) {
            window.gcRecordEvent("breakout_clears", 1);
            if (stageMinSpeed >= 2.799) window.gcRecordEvent("breakout_max_clears", 1);
            if (stageMinSpeed >= 2.999 && !stageLostLife) window.gcRecordEvent("breakout_max_flawless", 1);
          }
          setTimeout(refreshArcadeAchPanel, 450);
          updateHud();
          playTone(784, 0.1, "triangle", 0.16);
          setTimeout(() => playTone(1046.5, 0.2, "triangle", 0.16), 110);
        }
      }

      // Render stage (steady, shake-free canvas)
      ctx.fillStyle = "#060b16";
      ctx.fillRect(0, 0, W, H);

      // Draw revealed mystery cover behind brick zone!
      const rx = 20, ry = 42, rw = W - 40, rh = 5 * 30 - 6;
      if (mysteryImg) {
        ctx.save();
        ctx.globalAlpha = cleared ? 0.96 : 0.78;
        ctx.drawImage(mysteryImg, rx, ry, rw, rh);
        ctx.restore();
      }
      // Draw remaining bricks covering it
      for (const br of bricks) {
        if (!br.alive) continue;
        ctx.fillStyle = br.color;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(br.x, br.y, br.w, br.h, 5) : ctx.fillRect(br.x, br.y, br.w, br.h);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(br.x + 3, br.y + 2, br.w - 6, 4);
      }
      // Shattered cover-pixel particles
      for (let pi = brParticles.length - 1; pi >= 0; pi--) {
        const p = brParticles[pi];
        p.x += p.vx * dtScale; p.y += p.vy * dtScale; p.vy += 0.16 * dtScale; p.life -= 0.038 * dtScale;
        if (p.life <= 0) { brParticles.splice(pi, 1); continue; }
        ctx.save(); ctx.globalAlpha = p.life; ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.sz / 2, p.y - p.sz / 2, p.sz * p.life, p.sz * p.life);
        ctx.restore();
      }
      // Power-ups
      ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = "14px sans-serif";
      const DROP_STYLE = {
        life: { bg: "#ef4444", ico: "❤" },
        multi: { bg: "#f59e0b", ico: "⚡" },
        wide: { bg: "#38bdf8", ico: "↔" },
        fire: { bg: "#f97316", ico: "🔥" },
        magnet: { bg: "#a855f7", ico: "🧲" },
      };
      for (const d of drops) {
        const ds = DROP_STYLE[d.kind] || DROP_STYLE.wide;
        ctx.fillStyle = ds.bg;
        ctx.beginPath(); ctx.arc(d.x, d.y, 11, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.fillText(ds.ico, d.x, d.y + 1);
      }
      // Active power-up HUD strip at top of canvas
      if (isFire || magnetCharges > 0 || brCombo >= 3) {
        ctx.save(); ctx.font = "800 11.5px 'Microsoft YaHei', sans-serif"; ctx.textAlign = "left";
        let tx = 18;
        if (isFire) { ctx.fillStyle = "#fb923c"; const s = `🔥 火球 ${((fireUntil - ts) / 1000).toFixed(1)}s`; ctx.fillText(s, tx, 22); tx += 92; }
        if (magnetCharges > 0) { ctx.fillStyle = "#c084fc"; ctx.fillText(`🧲 磁力 ×${magnetCharges}`, tx, 22); tx += 84; }
        if (brCombo >= 3) { ctx.fillStyle = "#fde047"; ctx.fillText(`✦ COMBO ×${brCombo}`, tx, 22); }
        ctx.restore();
      }
      // Paddle
      const pg = ctx.createLinearGradient(paddle.x, 0, paddle.x + paddle.w, 0);
      if (magnetCharges > 0) { pg.addColorStop(0, "#c084fc"); pg.addColorStop(1, "#38bdf8"); }
      else { pg.addColorStop(0, "#38bdf8"); pg.addColorStop(1, "#f472b6"); }
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(paddle.x, H - 30, paddle.w, paddle.h, 6) : ctx.fillRect(paddle.x, H - 30, paddle.w, paddle.h);
      ctx.fill();
      // Balls + glowing motion trails
      for (const b of balls) {
        if (b.trail && b.trail.length > 1) {
          for (let ti = 0; ti < b.trail.length; ti++) {
            const tp = b.trail[ti];
            const frac = (ti + 1) / b.trail.length;
            ctx.save();
            ctx.globalAlpha = frac * (isFire ? 0.45 : 0.22);
            ctx.fillStyle = isFire ? "#fb923c" : "#38bdf8";
            ctx.beginPath(); ctx.arc(tp.x, tp.y, b.r * frac, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
          }
        }
        ctx.fillStyle = isFire ? "#fde047" : "#ffffff";
        ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill();
      }

      if (cleared || gameOver) {
        ctx.fillStyle = "rgba(6,11,22,0.78)";
        ctx.fillRect(0, H * 0.50, W, H * 0.50);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillStyle = cleared ? "#4ade80" : "#f87171";
        ctx.font = "900 20px 'Microsoft YaHei', sans-serif";
        ctx.fillText(cleared ? `🎉 揭晓封面：《${(mysteryGame && mysteryGame.name) || "神秘神作"}》` : `GAME OVER · ${score} 分`, W / 2, H * 0.63);
        if (cleared && mysteryGame) {
          const hrs = ((mysteryGame.total_seconds || 0) / 3600).toFixed(1);
          const scTxt = mysteryGame.gc_score != null ? ` · 口碑 ${mysteryGame.gc_rarity || ""} ${Math.round(mysteryGame.gc_score)}` : "";
          ctx.fillStyle = "#7dd3fc";
          ctx.font = "700 13px 'Microsoft YaHei', sans-serif";
          ctx.fillText(`平台：${mysteryGame.sub_platform || mysteryGame.platform || "—"} · 已玩 ${hrs}h${scTxt}`, W / 2, H * 0.73);
        }
        ctx.fillStyle = "#e2e8f0";
        ctx.font = "600 13.5px 'Microsoft YaHei', sans-serif";
        ctx.fillText(cleared ? "点击画布或按 空格 进入下一关 (+500 通关分！)" : "点击画布或按 空格 再来一局", W / 2, H * 0.84);
      }
    }

    const onMove = (e) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      const cx = ((e.clientX - rect.left) / rect.width) * W;
      paddle.x = Math.max(8, Math.min(W - paddle.w - 8, cx - paddle.w / 2));
    };
    const onClick = () => {
      if (cleared) { level += 1; initStage(false); }
      else if (gameOver) { initStage(true); }
      else releaseStuckBalls();
    };
    const onKeyDown = (e) => {
      if (!isArcadeOpen() || rt.activeTab !== "breakout" || isTypingInField()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "a") { e.preventDefault(); keys.left = true; }
      if (k === "arrowright" || k === "d") { e.preventDefault(); keys.right = true; }
      if (k === " ") {
        e.preventDefault();
        if (cleared) { level += 1; initStage(false); }
        else if (gameOver) initStage(true);
        else releaseStuckBalls();
      }
    };
    const onKeyUp = (e) => {
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "a") keys.left = false;
      if (k === "arrowright" || k === "d") keys.right = false;
    };
    const onBlur = () => { keys.left = false; keys.right = false; };
    const onVisChange = () => {
      if (document.hidden) { keys.left = false; keys.right = false; }
      else { lastFrameTs = performance.now(); }
    };

    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("click", onClick);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisChange);
    document.getElementById("saBrRestart").addEventListener("click", () => initStage(true));
    const spdInp = document.getElementById("saBrSpeed");
    const spdTag = document.getElementById("saBrSpeedTag");
    if (spdInp) {
      spdInp.addEventListener("input", () => {
        speedFactor = Math.max(0.8, Math.min(3.2, Number(spdInp.value || 1.6) || 1.6));
        stageMinSpeed = Math.min(stageMinSpeed, speedFactor);
        try { localStorage.setItem("gc_sa_br_spd_v2", speedFactor.toFixed(1)); } catch { }
        const m = speedMeta(speedFactor);
        if (spdTag) {
          spdTag.textContent = `${m.icon} ${m.label} ${speedFactor.toFixed(1)}x`;
          spdTag.style.color = m.color;
        }
        const targetSpd = _baseBallSpeed();
        for (const b of balls) {
          const cur = Math.hypot(b.vx, b.vy) || 1;
          b.vx = (b.vx / cur) * targetSpd;
          b.vy = (b.vy / cur) * targetSpd;
        }
      });
    }
    addCleanup(() => {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisChange);
      cancelAnimationFrame(rafId);
    });

    initStage(true);
    rafId = requestAnimationFrame(step);
  }

  /* ============================================================================
     GAME 4: ⚡ 音游节拍抓拍手 (4-Lane Anime Rhythm Catcher D / F / J / K + WebAudio Synth BGM)
     ============================================================================ */
  function mountRhythmGame() {
    const stage = document.getElementById("saStage");
    if (!stage) return;
    const W = 460, H = 368, JUDGE_Y = 310, LANES = 4;
    const LANE_KEYS = ["d", "f", "j", "k"];
    const LANE_COLS = ["#38bdf8", "#f472b6", "#c084fc", "#4ade80"];
    const LANE_FREQS = [523.25, 659.25, 783.99, 1046.5];

    const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

    // 3 Composed 8-bar (64 eighth-note steps) multi-instrument Web Audio tracks
    // Each step = 0.5 beat; 0 = rest. Lead + Bass + Chord Arp + Drum groove!
    const TRACKS = [
      {
        id: "waltz",
        name: "🌸 星璃圆舞曲 (116 BPM)",
        bpm: 116,
        speed: 270,
        duration: 40,
        leadType: "triangle",
        shimmer: true,
        // F Major dreamy anime box-music melody (64 eighth-note steps = 8 bars of 4/4)
        lead: [
          77, 0, 81, 0, 84, 0, 81, 79,   76, 0, 79, 0, 84, 0, 79, 0,
          74, 0, 77, 0, 81, 0, 79, 77,   76, 0, 72, 0, 76, 79, 81, 0,
          82, 0, 81, 0, 79, 0, 77, 0,    81, 0, 84, 0, 86, 0, 84, 81,
          79, 0, 81, 82, 81, 0, 79, 0,   77, 0, 76, 0, 79, 0, 77, 0,
        ],
        chords: [
          [65, 69, 72], [60, 64, 67], [62, 65, 69], [57, 60, 64],
          [58, 62, 65], [65, 69, 72], [55, 58, 62], [60, 64, 67],
        ],
        bass: [53, 48, 50, 45, 46, 53, 43, 48],
        drumStyle: "soft",
      },
      {
        id: "cyber",
        name: "⚡ 赛博霓虹冲刺 (136 BPM)",
        bpm: 136,
        speed: 335,
        duration: 42,
        leadType: "sawtooth",
        shimmer: false,
        // A Minor energetic arcade synthwave lead (64 eighth-note steps)
        lead: [
          81, 0, 84, 0, 88, 0, 86, 84,   81, 0, 79, 81, 84, 0, 79, 0,
          77, 0, 81, 0, 84, 86, 84, 81,  79, 0, 83, 0, 86, 0, 83, 0,
          81, 84, 88, 0, 91, 0, 88, 86,  84, 0, 81, 84, 86, 0, 84, 81,
          77, 0, 81, 84, 83, 0, 79, 83,  81, 0, 76, 79, 81, 0, 0, 0,
        ],
        chords: [
          [57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62],
          [57, 60, 64], [53, 57, 60], [50, 53, 57], [52, 56, 59],
        ],
        bass: [45, 41, 48, 43, 45, 41, 50, 40],
        drumStyle: "cyber",
      },
      {
        id: "boss",
        name: "👑 魔王城狂想曲 (156 BPM)",
        bpm: 156,
        speed: 390,
        duration: 44,
        leadType: "square",
        shimmer: false,
        // D Minor Baroque Castlevania / JRPG Boss chiptune (64 eighth-note steps)
        lead: [
          74, 77, 81, 77, 86, 0, 85, 86,   82, 79, 77, 79, 81, 0, 79, 77,
          79, 82, 86, 82, 85, 0, 81, 85,   86, 81, 77, 74, 81, 0, 0, 0,
          86, 0, 84, 82, 81, 79, 77, 79,   84, 0, 82, 81, 79, 77, 76, 79,
          82, 81, 79, 77, 76, 77, 79, 81,  85, 0, 81, 85, 86, 0, 86, 0,
        ],
        chords: [
          [62, 65, 69], [58, 62, 65], [55, 58, 62], [57, 61, 64],
          [62, 65, 69], [60, 64, 67], [58, 62, 65], [57, 61, 64],
        ],
        bass: [50, 46, 43, 45, 50, 48, 46, 45],
        drumStyle: "boss",
      },
    ];

    const GCV = window.GCVocaloid || {};
    let trackIdx = 0;
    let sourceMode = "synth"; // "synth" | "library" | "search" | "midi" | "local"
    let producerId = localStorage.getItem("gc_sa_rhythm_producer") || "mitchie_m";
    let leadInstId = localStorage.getItem("gc_sa_rhythm_midi_inst") || "auto";
    let difficulty = localStorage.getItem("gc_sa_rhythm_diff") || "normal"; // "easy" | "normal" | "hard"
    let customSong = null; // { title, artist, cover, coverImg, buffer, pureScore, duration, bpm, noteCount, isPureOnly, libraryId }
    let libraryItems = [];
    let libFilter = "";
    let libFavOnly = false;
    let editingLibId = null;
    let activeLibraryTrackId = null;
    let openDrawer = ""; // "" | "library" | "vocal"
    let activeLibTab = "library"; // "library" | "search" | "midi" | "builtin"
    let searchResults = [];
    let midiResults = [];
    let searching = false;
    let midiSearching = false;
    let decodingMsg = "";
    let best = loadBestScores().rhythm || 0;
    let notes = [], score = 0, combo = 0, maxCombo = 0, fever = 0;
    let reportedCombo100 = false;
    // 6-tier precision rhythm judgment counters + live hit-error tracker
    let hits = { max: 0, perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
    let hitErrors = []; // { ms, color, t }
    let errSumMs = 0, errCount = 0;
    let popups = [], laneFlash = [0, 0, 0, 0], sparks = [];
    let laneDown = [false, false, false, false];
    let activeHolds = [null, null, null, null];
    let started = false, finished = false, rafId = 0;
    let songStartAudioTime = 0, countInSec = 0, beatPulse = 0;
    let activeDuration = 40, activeBpm = 116, activeSpeed = 300, activePhaseOffset = 0;
    let activeBeats = [], activeBarPhase = 0, activeBarBeats = 4, activeSections = [];
    let aiComposing = false;
    let audioOffsetMs = Math.max(-180, Math.min(180, Number(localStorage.getItem("gc_sa_rhythm_offset_ms") || 0)));
    let scrollMul = Math.max(0.7, Math.min(2.2, Number(localStorage.getItem("gc_sa_rhythm_hispeed") || 1.0)));
    let runMinScrollMul = scrollMul;
    let noteScanHead = 0;
    let calibDebounceTimer = 0;
    let noteColorMode = localStorage.getItem("gc_sa_rhythm_color_mode") || "snap"; // "snap" | "lane"
    let metronomeOn = localStorage.getItem("gc_sa_rhythm_metro") === "1";
    let metroTimer = 0, metroNextIdx = 0;
    let previewMetroSrc = null, previewMetroTimer = 0, previewMetroActive = false;
    let calibWizard = null; // { timer, startT, beatSec, taps: [], totalBeats: 8, beatIdx: 0 }
    let schedTimer = 0, nextStepIdx = 0, nextCountInBeat = 0;
    let masterGain = null, bgmGain = null, runBgmGain = null, sfxGain = null, compNode = null, analyser = null, freqData = null, noiseBuf = null;
    let synthFxSend = null, synthDelay = null, synthDelayFb = null, synthDelayLp = null, synthDelayWet = null;
    let genStyleId = localStorage.getItem("gc_sa_rhythm_gen_style") || "random";
    let activeAudioSrc = null;
    let activePureScore = null;
    let isMounted = true, loadSeq = 0, playSeq = 0, searchSeq = 0, midiSearchSeq = 0, savingToLib = false;
    let lastFrameTs = 0, pausedByHidden = false;
    let genSongSeq = 0;
    let muted = false;
    let volume = Math.max(0, Math.min(1, Number(localStorage.getItem("gc_sa_rhythm_vol") || "0.75") || 0.75));

    const QUICK_SONG_QUERIES = ["晴天", "七里香", "灰色と青", "千本桜", "卡农 Canon in D", "天空之城", "YOASOBI", "Persona 5", "Bad Apple", "原神"];
    const QUICK_MIDI_QUERIES = ["Zelda", "Final Fantasy", "Persona", "Castlevania", "Pokemon", "Chrono Trigger", "Mario", "Sonic", "Metal Gear"];
    const QUICK_AI_PROMPTS = [
      { label: "🌧 雨夜涩谷爵士", prompt: "雨夜涩谷慵懒摇摆爵士电钢，带一点淡淡的忧伤" },
      { label: "🏰 古堡急促 Boss 战", prompt: "恶魔城风急促巴洛克大键琴 Boss 战，副歌升调爆发" },
      { label: "🍃 旷野微风钢琴", prompt: "旷野之息风稀疏治愈钢琴与木笛留白，3/4 华尔兹" },
      { label: "⚡ 疾走动漫 OP", prompt: "YOASOBI 疾走切分动漫 OP，预副歌停鼓蓄力后炸裂高潮" },
    ];
    const LEAD_INST_PROFILES = {
      auto: { name: "🎼 原曲配器", short: "原曲配器" },
      piano: { name: "🎹 钢琴", short: "钢琴" },
      rhodes: { name: "✨ 暖电钢", short: "暖电钢" },
      guitar: { name: "🎸 吉他", short: "吉他" },
      violin: { name: "🎻 小提琴", short: "小提琴" },
      flute: { name: "🪈 长笛", short: "长笛" },
      harpsichord: { name: "🏰 大键琴", short: "大键琴" },
      musicbox: { name: "🎵 八音盒", short: "八音盒" },
      synth: { name: "⚡ 合成器", short: "合成器" },
    };
    if (!LEAD_INST_PROFILES[leadInstId]) leadInstId = "auto";
    const DIFF_PRESETS = {
      easy:   { label: "🌱 简单", threshMul: 1.48, minGap: 0.28, laneGap: 0.34, speed: 270, chordMul: 99, maxNotesPerSec: 2.3 },
      normal: { label: "⚡ 标准", threshMul: 0.94, minGap: 0.155, laneGap: 0.22, speed: 340, chordMul: 2.35, maxNotesPerSec: 4.2 },
      hard:   { label: "🔥 困难", threshMul: 0.56, minGap: 0.095, laneGap: 0.15, speed: 410, chordMul: 1.75, maxNotesPerSec: 6.5 },
    };

    const PRODUCER_PROFILES = GCV.PRODUCERS || {
      mitchie_m: { name: "🎹 流行钢琴电音", short: "流行钢琴", desc: "明亮饱满流行钢琴和弦 + 轻快跳跃鼓组与贝斯" },
    };
    if (!PRODUCER_PROFILES[producerId]) producerId = "mitchie_m";

    function generateRandomAnimeTrack(styleOverride = null) {
      genSongSeq += 1;
      const styleReq = styleOverride != null ? styleOverride : genStyleId;
      if (GCV.composeAnimeTrack) {
        return GCV.composeAnimeTrack(styleReq, genSongSeq);
      }
      // Minimal fallback if vocaloid_engine failed to load
      return {
        id: `gen_${genSongSeq}`,
        name: `🎲 星河物语 #${genSongSeq} (128 BPM)`,
        removable: true,
        bpm: 128,
        speed: 310,
        duration: 42,
        totalSteps: 64,
        leadType: "triangle",
        shimmer: true,
        lead: TRACKS[0].lead.slice(),
        chords: TRACKS[0].chords.slice(),
        bass: TRACKS[0].bass.slice(),
        drumStyle: "soft",
      };
    }

    stage.innerHTML = `
      <div class="sa-hud">
        <div class="sa-hud-stats">
          <div class="sa-stat"><span>SCORE</span><strong id="saRhScore">0</strong></div>
          <div class="sa-stat"><span>COMBO</span><strong id="saRhCombo" style="color:#f472b6">0</strong></div>
          <div class="sa-stat"><span>ACC</span><strong id="saRhAcc" style="color:#38bdf8">100.0%</strong></div>
          <div class="sa-stat"><span>FEVER</span><strong id="saRhFever" style="color:#fbbf24">0%</strong></div>
          <div class="sa-stat"><span>BEST</span><strong id="saRhBest" style="color:#4ade80">${best}</strong></div>
        </div>
        <div class="row-inline" style="gap:6px;flex-wrap:wrap">
          <select id="saRhDiff" class="input input-sm" title="谱面难度（切换立即按节拍重新生谱）">
            <option value="easy" ${difficulty === "easy" ? "selected" : ""}>🌱 简单</option>
            <option value="normal" ${difficulty === "normal" ? "selected" : ""}>⚡ 标准</option>
            <option value="hard" ${difficulty === "hard" ? "selected" : ""}>🔥 困难</option>
          </select>
          <select id="saRhHiSpeed" class="input input-sm" title="音符下落流速倍率（独立调节下落速度，不影响节拍密度）">
            <option value="0.8" ${Math.abs(scrollMul - 0.8) < 0.05 ? "selected" : ""}>流速 0.8x</option>
            <option value="1" ${Math.abs(scrollMul - 1.0) < 0.05 ? "selected" : ""}>流速 1.0x</option>
            <option value="1.25" ${Math.abs(scrollMul - 1.25) < 0.05 ? "selected" : ""}>流速 1.25x</option>
            <option value="1.5" ${Math.abs(scrollMul - 1.5) < 0.05 ? "selected" : ""}>流速 1.5x</option>
            <option value="1.8" ${Math.abs(scrollMul - 1.8) < 0.05 ? "selected" : ""}>流速 1.8x</option>
            <option value="2.2" ${Math.abs(scrollMul - 2.2) < 0.05 ? "selected" : ""}>流速 2.2x</option>
          </select>
          <div class="sa-rh-audio-box" style="gap:4px;padding:3px 7px" title="音频延迟校准：若下方误差条总是偏晚 SLOW，点 +；若总是偏早 FAST，点 −；点中间归零，或点 🎯 敲 8 拍自动测延迟">
            <span style="font-size:11px;color:#94a3b8">⏱</span>
            <button type="button" class="sa-rh-mute" id="saRhOffDec" style="font-size:12px;padding:0 4px" title="提前 5ms">−</button>
            <button type="button" class="sa-rh-mute" id="saRhOffVal" style="font-size:11px;min-width:44px;color:#e2e8f0;font-weight:700" title="点击归零">${audioOffsetMs >= 0 ? "+" : ""}${audioOffsetMs}ms</button>
            <button type="button" class="sa-rh-mute" id="saRhOffInc" style="font-size:12px;padding:0 4px" title="延后 5ms">+</button>
            <button type="button" class="sa-rh-mute" id="saRhCalibWiz" style="font-size:11px;padding:1px 5px;border-left:1px solid rgba(148,163,184,0.25);color:#67e8f9" title="敲 8 下节拍器自动测量设备/蓝牙耳机音频延迟">🎯 校准</button>
          </div>
          <button type="button" class="sa-rh-toggle-btn" id="saRhColorMode" style="padding:4px 8px;font-size:11.5px" title="切换音符配色：拍色模式（1/4青 · 1/8粉 · 1/16橙 · 1/3紫）或四轨固定色">${noteColorMode === "snap" ? "🎨 拍色" : "🎨 轨色"}</button>
          <div class="sa-rh-audio-box" title="背景音乐音量">
            <span class="sa-rh-eq" id="saRhEq"><span></span><span></span><span></span></span>
            <button type="button" class="sa-rh-mute" id="saRhMute" title="静音 / 取消静音">🔊</button>
            <input type="range" class="sa-rh-vol" id="saRhVol" min="0" max="100" value="${Math.round(volume * 100)}" />
          </div>
          <button type="button" class="sa-btn primary" id="saRhStart">▶ 开始演奏</button>
          <button type="button" class="sa-btn" id="saRhStop" style="display:none">⏹ 停止</button>
        </div>
      </div>

      <!-- Compact Row 2: Active Track Pill + Collapsible Drawers Trigger -->
      <div class="sa-rh-deckbar">
        <div class="sa-rh-deck-now" id="saRhDeckNow">
          <span class="sa-rh-deck-title">🎵 ${_esc(TRACKS[0].name)}</span>
          <span class="sa-rh-deck-meta">内置合成器</span>
        </div>
        <div class="sa-rh-deck-actions">
          <button type="button" class="sa-rh-toggle-btn" id="saRhSaveCurrentBtn" style="display:none;border-color:rgba(74,222,128,0.5);color:#86efac" title="将当前曲谱永久保存到「我的曲库」">💾 存曲库</button>
          <button type="button" class="sa-rh-toggle-btn" id="saRhToggleLib" title="展开/收起我的曲库、免费完整 MIDI 曲库、在线试听与本地导入">📚 选歌 / 曲库 (<span id="saRhLibCount">0</span>)</button>
          <button type="button" class="sa-rh-toggle-btn" id="saRhToggleVocal" title="展开/收起 MIDI 与纯器乐演奏音色设置">🎹 乐器音色</button>
        </div>
      </div>

      <!-- Local-Audio Beat Calibration Strip -->
      <div class="sa-rh-calib-bar" id="saRhCalibBar" style="display:none">
        <span class="sa-rh-calib-badge" id="saRhCalibInfo">🎵 -- BPM</span>
        <div class="sa-rh-calib-group" title="感觉速度偏慢或偏快时，可一键切换倍速">
          <span class="sa-rh-calib-lbl">倍速</span>
          <button type="button" class="sa-rh-calib-btn" data-bmul="0.5">÷2</button>
          <button type="button" class="sa-rh-calib-btn active" data-bmul="1">1×</button>
          <button type="button" class="sa-rh-calib-btn" data-bmul="2">×2</button>
        </div>
        <div class="sa-rh-calib-group" title="微调该曲目的节拍对齐（自动记住）">
          <span class="sa-rh-calib-lbl">节拍微调</span>
          <button type="button" class="sa-rh-calib-btn" id="saRhGridDec">−10ms</button>
          <button type="button" class="sa-rh-calib-btn" id="saRhGridVal" title="点击归零">+0ms</button>
          <button type="button" class="sa-rh-calib-btn" id="saRhGridInc">+10ms</button>
        </div>
        <div class="sa-rh-calib-group" style="margin-left:auto">
          <button type="button" class="sa-rh-calib-btn ${metronomeOn ? "active" : ""}" id="saRhMetroToggle" title="演奏时叠加节拍器辅助踩点">🔔 节拍器${metronomeOn ? "开" : "关"}</button>
          <button type="button" class="sa-rh-calib-btn accent" id="saRhMetroAudition" title="试听副歌与节拍器是否对齐">🎧 试听踩点</button>
        </div>
      </div>
      <input type="file" id="saRhLocalFile" accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.mid,.midi" style="display:none" />

      <!-- Collapsible Drawer A: Pure Instrumental / MIDI Instrument Selector -->
      <div class="sa-rh-drawer" id="saRhVocalDrawer" style="display:none">
        <div class="sa-rh-vocal-bar">
          <div class="sa-rh-drawer-head">
            <div class="row-inline" style="gap:8px;flex-wrap:wrap">
              <div id="saRhInstControls" class="row-inline" style="gap:6px;flex-wrap:wrap">
                <span style="font-size:11.5px;color:#94a3b8">MIDI / 演奏音色:</span>
                <select id="saRhLeadInst" class="input input-sm" title="免费完整 MIDI 默认按原曲多乐器+鼓组全音轨复调还原，也可切换单乐器独奏重演">
                  ${Object.entries(LEAD_INST_PROFILES).map(([k, v]) => `<option value="${k}" ${leadInstId === k ? "selected" : ""}>${v.name}</option>`).join("")}
                </select>
                <button type="button" class="sa-btn" id="saRhPreviewVoice" style="padding:4px 10px;font-size:12px" title="试听当前乐器音色">♪ 试听乐器</button>
              </div>
            </div>
            <button type="button" class="sa-rh-ico-btn" id="saRhCloseVocal" title="收起抽屉">✕</button>
          </div>
          <span class="sa-rh-vocal-tip" id="saRhVocalTip">
            MIDI 与原创曲目可随时切换主奏乐器；本地音频与在线试听直接播放原曲。
          </span>
        </div>
      </div>

      <!-- Collapsible Drawer B: Unified Song Library / Free MIDI / Preview Search / Built-in -->
      <div class="sa-rh-drawer" id="saRhLibraryDrawer" style="display:none">
        <div class="sa-rh-drawer-head">
          <div class="sa-mode-switch" id="saRhLibTabs">
            <button type="button" class="active" data-ltab="library">🗂 我的曲库 (<span id="saRhLibTabCount">0</span>)</button>
            <button type="button" data-ltab="midi">🎼 免费完整MIDI库</button>
            <button type="button" data-ltab="search">🔍 在线搜试听</button>
            <button type="button" data-ltab="builtin">🎹 内置 & 创作</button>
            <button type="button" data-ltab="local">📂 本地音频/MIDI</button>
          </div>
          <button type="button" class="sa-rh-ico-btn" id="saRhCloseLib" title="收起曲库抽屉">✕ 收起</button>
        </div>

        <!-- Tab 1: Persisted My Music Library -->
        <div id="saRhPanelLibrary" class="sa-rh-search-box">
          <div class="sa-rh-lib-toolbar">
            <input type="text" id="saRhLibSearch" class="input input-sm" style="flex:1;min-width:170px" placeholder="筛选我的曲库（歌名 / 歌手 / 调性）..." />
            <button type="button" class="sa-rh-ico-btn" id="saRhLibFavOnly" title="仅显示收藏曲目">☆ 仅看收藏</button>
            <button type="button" class="sa-rh-ico-btn" id="saRhLibRefresh" title="刷新曲库列表">↻ 刷新</button>
            <button type="button" class="sa-btn" id="saRhLibGoMidi" style="padding:4px 10px;font-size:12px;border-color:rgba(57,197,187,0.55);color:#5eead4">+ 🎼 逛免费 MIDI 库</button>
          </div>
          <div class="sa-rh-lib-list" id="saRhLibList">
            <div class="sa-rh-empty">正在加载我的曲库...</div>
          </div>
        </div>

        <!-- Tab 2: Online 30s Original Audio Preview Search -->
        <div id="saRhPanelSearch" class="sa-rh-search-box" style="display:none">
          <div class="sa-rh-search-row">
            <input type="text" id="saRhSongQuery" class="input input-sm" style="flex:1;min-width:170px" placeholder="输入歌名搜索 30s 原曲试听（如：晴天、七里香、YOASOBI、Persona 5）..." />
            <button type="button" class="sa-btn primary" id="saRhSearchBtn">🔍 搜试听</button>
          </div>
          <div class="sa-rh-chips">
            ${QUICK_SONG_QUERIES.map((q) => `<button type="button" class="sa-rh-chip" data-sq="${_esc(q)}">${_esc(q)}</button>`).join("")}
          </div>
          <div id="saRhSearchStatus" style="font-size:12px;color:#94a3b8">点击搜索结果即可播放 30s 试听并打谱；完整曲目可逛「免费完整MIDI库」或导入本地音频。</div>
          <div class="sa-rh-results" id="saRhResults"></div>
        </div>

        <!-- Tab 3: Free Full-Length MIDI Library -->
        <div id="saRhPanelMidi" class="sa-rh-search-box" style="display:none">
          <div class="sa-rh-search-row">
            <input type="text" id="saRhMidiQuery" class="input input-sm" style="flex:1;min-width:190px" placeholder="搜免费完整版 MIDI 曲谱（VGMusic 游戏 OST + FreeMidi 流行/摇滚，如 Zelda / Final Fantasy / Persona）..." />
            <button type="button" class="sa-btn primary" id="saRhMidiSearchBtn">🎼 搜完整曲谱</button>
          </div>
          <div class="sa-rh-chips">
            ${QUICK_MIDI_QUERIES.map((q) => `<button type="button" class="sa-rh-chip sa-rh-midi-chip" data-mq="${_esc(q)}">${_esc(q)}</button>`).join("")}
          </div>
          <div id="saRhMidiStatus" style="font-size:12px;color:#94a3b8">免费公开的完整游戏 / 流行曲谱，选中即可直接演奏或存进「我的曲库」。</div>
          <div class="sa-rh-results" id="saRhMidiResults"></div>
        </div>

        <!-- Tab 4: Built-in & Music Creation -->
        <div id="saRhPanelBuiltin" class="sa-rh-search-box" style="display:none">
          <div class="sa-rh-lib-toolbar" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
            <span style="font-size:12px;color:#94a3b8">随手写一首原创曲，或让 AI 按你的想法谱曲</span>
            <div class="row-inline" style="gap:6px">
              <select id="saRhGenStyle" class="input input-sm" title="选择曲风或全部随机">
                <option value="random" ${genStyleId === "random" ? "selected" : ""}>🎲 随机曲风</option>
                ${Object.values(GCV.COMPOSE_STYLES || {}).map((s) => `<option value="${s.id}" ${genStyleId === s.id ? "selected" : ""}>${_esc(s.label)}</option>`).join("")}
              </select>
              <button type="button" class="sa-btn primary" id="saRhGenTrack">🎲 随机创作</button>
            </div>
          </div>
          <div class="sa-rh-ai-box" style="display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:10px;background:linear-gradient(135deg,rgba(192,132,252,0.12),rgba(56,189,248,0.10));border:1px solid rgba(192,132,252,0.32)">
            <div class="sa-rh-search-row" style="gap:6px">
              <input type="text" id="saRhAiPrompt" class="input input-sm" style="flex:1;min-width:190px" placeholder="写一句画面或心情，让 AI 为你谱曲（留空则自由发挥）..." />
              <button type="button" class="sa-btn primary" id="saRhAiGenBtn" style="background:linear-gradient(135deg,#a855f7,#ec4899);border-color:transparent">✨ AI 灵感作曲</button>
            </div>
            <div class="sa-rh-chips" style="gap:6px">
              ${QUICK_AI_PROMPTS.map((item) => `<button type="button" class="sa-rh-chip sa-rh-ai-chip" data-aip="${_esc(item.prompt)}" title="${_esc(item.prompt)}">${_esc(item.label)}</button>`).join("")}
            </div>
            <div id="saRhAiStatus" style="font-size:11.5px;color:#cbd5e1;display:none"></div>
          </div>
          <div class="sa-rh-results" id="saRhBuiltinList"></div>
        </div>
      </div>

      <div class="sa-canvas-wrap">
        <canvas class="sa-canvas" id="saRhythmCanvas" width="${W}" height="${H}"></canvas>
        <div class="sa-rhythm-keys">
          ${LANE_KEYS.map((k, i) => `<button type="button" class="sa-rhythm-key" data-lane="${i}" style="border-color:${LANE_COLS[i]}">${k.toUpperCase()}</button>`).join("")}
        </div>
      </div>
    `;

    const canvas = document.getElementById("saRhythmCanvas");
    const ctx = canvas.getContext("2d");

    async function ensureRhythmAudio() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!_saAudioCtx) _saAudioCtx = new AC();
      if (_saAudioCtx.state === "suspended") {
        try { await _saAudioCtx.resume(); } catch { }
      }
      if (!masterGain || masterGain.context !== _saAudioCtx) {
        const comp = _saAudioCtx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        compNode = comp;
        masterGain = _saAudioCtx.createGain();
        bgmGain = _saAudioCtx.createGain();
        sfxGain = _saAudioCtx.createGain();
        analyser = _saAudioCtx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.78;
        freqData = new Uint8Array(analyser.frequencyBinCount);
        bgmGain.gain.value = 0.85;
        sfxGain.gain.value = 0.95;
        bgmGain.connect(analyser);
        analyser.connect(comp);
        sfxGain.connect(comp);
        comp.connect(masterGain);
        masterGain.connect(_saAudioCtx.destination);

        // Gentle studio-room echo/reverb send strictly for synthesized/composed tracks (never touches raw MP3/WAV!)
        synthFxSend = _saAudioCtx.createGain();
        synthFxSend.gain.value = 0.22;
        synthDelay = _saAudioCtx.createDelay(0.6);
        synthDelay.delayTime.value = 0.23;
        synthDelayLp = _saAudioCtx.createBiquadFilter();
        synthDelayLp.type = "lowpass";
        synthDelayLp.frequency.value = 2400;
        synthDelayFb = _saAudioCtx.createGain();
        synthDelayFb.gain.value = 0.26;
        synthDelayWet = _saAudioCtx.createGain();
        synthDelayWet.gain.value = 0.65;
        synthFxSend.connect(synthDelay);
        synthDelay.connect(synthDelayLp);
        synthDelayLp.connect(synthDelayWet);
        synthDelayWet.connect(bgmGain);
        synthDelayLp.connect(synthDelayFb);
        synthDelayFb.connect(synthDelay);

        // Pre-build 0.25s filtered white noise buffer for snare & hi-hat percussion
        const sr = _saAudioCtx.sampleRate;
        noiseBuf = _saAudioCtx.createBuffer(1, Math.floor(sr * 0.25), sr);
        const ch = noiseBuf.getChannelData(0);
        for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
      }
      applyVolume();
      return _saAudioCtx;
    }

    /* ---------- Per-Track Beat-Grid Calibration Store & Web Worker DSP Engine ---------- */
    const TRACK_CALIB_LS = "gc_sa_rhythm_track_calib_v1";
    function _getTrackCalibKey(title, dur) {
      return `${String(title || "").trim().toLowerCase()}|${Math.round(Number(dur || 0))}`;
    }
    function _loadTrackCalib(key) {
      if (!key) return { bpmMul: 1, bpmFine: 0, phaseShiftMs: 0 };
      try {
        const all = JSON.parse(localStorage.getItem(TRACK_CALIB_LS) || "{}");
        const c = all && all[key];
        if (c && typeof c === "object") {
          return {
            bpmMul: (c.bpmMul === 0.5 || c.bpmMul === 2) ? c.bpmMul : 1,
            bpmFine: Number(c.bpmFine || 0) || 0,
            phaseShiftMs: Math.max(-500, Math.min(500, Number(c.phaseShiftMs || 0) || 0)),
          };
        }
      } catch { }
      return { bpmMul: 1, bpmFine: 0, phaseShiftMs: 0 };
    }
    function _saveTrackCalib(key, calib) {
      if (!key) return;
      try {
        const all = JSON.parse(localStorage.getItem(TRACK_CALIB_LS) || "{}");
        const safe = (all && typeof all === "object") ? all : {};
        safe[key] = {
          bpmMul: (calib.bpmMul === 0.5 || calib.bpmMul === 2) ? calib.bpmMul : 1,
          bpmFine: Number(calib.bpmFine || 0) || 0,
          phaseShiftMs: Math.max(-500, Math.min(500, Number(calib.phaseShiftMs || 0) || 0)),
        };
        const keys = Object.keys(safe);
        if (keys.length > 120) delete safe[keys[0]];
        localStorage.setItem(TRACK_CALIB_LS, JSON.stringify(safe));
      } catch { }
    }

    function schedMetronomeClick(ac, at, isDownbeat = false, vol = 0.22) {
      const dest = sfxGain || masterGain;
      if (!ac || !dest) return;
      try {
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(isDownbeat ? 1560 : 1040, at);
        osc.frequency.exponentialRampToValueAtTime(isDownbeat ? 780 : 520, at + 0.035);
        g.gain.setValueAtTime(0.0001, at);
        g.gain.linearRampToValueAtTime(vol, at + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
        osc.connect(g); g.connect(dest);
        osc.start(at); osc.stop(at + 0.052);
        osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch { } };
      } catch { }
    }

    function stopPreviewMetro() {
      previewMetroActive = false;
      if (previewMetroTimer) { clearInterval(previewMetroTimer); previewMetroTimer = 0; }
      if (previewMetroSrc) {
        try { previewMetroSrc.stop(); previewMetroSrc.disconnect(); } catch { }
        previewMetroSrc = null;
      }
      const btn = document.getElementById("saRhMetroAudition");
      if (btn) { btn.classList.remove("active"); btn.textContent = "🎧 试听踩点"; }
    }

    async function toggleMetroAudition() {
      if (previewMetroActive) { stopPreviewMetro(); return; }
      if (!customSong || !customSong.buffer || customSong.isPureOnly) return;
      stopTrack();
      stopCalibWizard();
      const ac = await ensureRhythmAudio();
      if (!ac || !isMounted) return;
      const chart = customSong.lastChart || await analyzeAudioChartAsync(customSong.buffer, difficulty, customSong.trackKey);
      if (!isMounted || !chart) return;
      const beats = chart.beats || [];
      const barPh = chart.barPhase || 0;
      const sections = chart.sections || [];
      // Pick the first Chorus section (or ~30% into the song) for instant beat-lock audition!
      const chSec = sections.find((s) => s.kind === "chorus");
      const offsetSec = chSec ? chSec.t0 : Math.max(0, Math.min(customSong.duration - 6, customSong.duration * 0.28));
      const clipDur = Math.min(6.5, Math.max(2.0, customSong.duration - offsetSec));
      const startAt = ac.currentTime + 0.08;

      const src = ac.createBufferSource();
      src.buffer = customSong.buffer;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.85, startAt);
      g.gain.setValueAtTime(0.85, startAt + Math.max(0.2, clipDur - 0.35));
      g.gain.linearRampToValueAtTime(0.001, startAt + clipDur);
      src.connect(g); g.connect(bgmGain || masterGain);
      src.start(startAt, offsetSec, clipDur);
      previewMetroSrc = src;
      previewMetroActive = true;
      src.onended = () => {
        try { g.disconnect(); } catch { }
        if (previewMetroSrc === src) stopPreviewMetro();
      };
      const btn = document.getElementById("saRhMetroAudition");
      if (btn) { btn.classList.add("active"); btn.textContent = "⏹ 停止试听"; }

      let nextIdx = beats.findIndex((b) => b >= offsetSec - 0.02);
      if (nextIdx < 0) nextIdx = beats.length;
      const tickAud = () => {
        if (!previewMetroActive || !_saAudioCtx) return;
        const now = _saAudioCtx.currentTime;
        while (nextIdx < beats.length) {
          const rel = beats[nextIdx] - offsetSec;
          if (rel > clipDur) break;
          const at = startAt + rel;
          if (at > now + 0.25) break;
          if (at >= now - 0.02) {
            const isDown = (((nextIdx - barPh) % 4) + 4) % 4 === 0;
            schedMetronomeClick(_saAudioCtx, Math.max(now, at), isDown, isDown ? 0.30 : 0.20);
          }
          nextIdx += 1;
        }
      };
      tickAud();
      previewMetroTimer = setInterval(tickAud, 30);
    }

    function startLiveMetronomeScheduler() {
      if (metroTimer) { clearInterval(metroTimer); metroTimer = 0; }
      if (!metronomeOn || !activeBeats.length) return;
      metroNextIdx = 0;
      const tick = () => {
        if (!started || finished || !metronomeOn || !_saAudioCtx || document.hidden || _saAudioCtx.state !== "running") return;
        const now = _saAudioCtx.currentTime;
        while (metroNextIdx < activeBeats.length) {
          const at = songStartAudioTime + activeBeats[metroNextIdx];
          if (at > now + 0.22) break;
          if (at >= now - 0.03) {
            const isDown = (((metroNextIdx - activeBarPhase) % 4) + 4) % 4 === 0;
            schedMetronomeClick(_saAudioCtx, Math.max(now, at), isDown, isDown ? 0.22 : 0.14);
          }
          metroNextIdx += 1;
        }
      };
      tick();
      metroTimer = setInterval(tick, 30);
    }

    function stopCalibWizard() {
      if (!calibWizard) return;
      if (calibWizard.timer) clearInterval(calibWizard.timer);
      calibWizard = null;
      const btn = document.getElementById("saRhCalibWiz");
      if (btn) btn.classList.remove("active");
    }

    async function startCalibWizard() {
      if (calibWizard) { stopCalibWizard(); return; }
      stopTrack();
      stopPreviewMetro();
      const ac = await ensureRhythmAudio();
      if (!ac || !isMounted) return;
      const beatSec = 0.5; // steady 120 BPM clicks
      const startT = ac.currentTime + 0.45;
      calibWizard = {
        startT,
        beatSec,
        totalBeats: 10, // 2 count-in + 8 measured taps
        scheduled: 0,
        taps: [],
        seenBeats: new Set(),
        lastErrMs: null,
        timer: 0,
      };
      const btn = document.getElementById("saRhCalibWiz");
      if (btn) btn.classList.add("active");

      const tickWiz = () => {
        if (!calibWizard || !_saAudioCtx || !isMounted) { stopCalibWizard(); return; }
        const now = _saAudioCtx.currentTime;
        while (calibWizard.scheduled < calibWizard.totalBeats) {
          const b = calibWizard.scheduled;
          const at = calibWizard.startT + b * calibWizard.beatSec;
          if (at > now + 0.22) break;
          schedMetronomeClick(_saAudioCtx, Math.max(now, at), b % 4 === 0, b < 2 ? 0.15 : 0.30);
          calibWizard.scheduled += 1;
        }
        if (now > calibWizard.startT + (calibWizard.totalBeats + 0.6) * calibWizard.beatSec) {
          finishCalibWizard();
        }
      };
      tickWiz();
      calibWizard.timer = setInterval(tickWiz, 25);
    }

    function finishCalibWizard() {
      if (!calibWizard) return;
      const taps = [...calibWizard.taps];
      stopCalibWizard();
      if (taps.length < 3) {
        if (typeof toast === "function") toast("校准已取消：至少跟着节拍敲击 3 下才能计算延迟");
        return;
      }
      taps.sort((a, b) => a - b);
      // Trimmed mean (drop highest & lowest outlier when >= 5 taps)
      const slice = taps.length >= 5 ? taps.slice(1, -1) : taps;
      const meanMs = Math.round(slice.reduce((a, b) => a + b, 0) / slice.length);
      audioOffsetMs = Math.max(-180, Math.min(180, Math.round(meanMs / 5) * 5));
      const el = document.getElementById("saRhOffVal");
      if (el) el.textContent = `${audioOffsetMs >= 0 ? "+" : ""}${audioOffsetMs}ms`;
      try { localStorage.setItem("gc_sa_rhythm_offset_ms", String(audioOffsetMs)); } catch { }
      if (typeof toast === "function") {
        toast(`🎯 延迟校准完成（采样 ${taps.length} 拍，均值 ${meanMs >= 0 ? "+" : ""}${meanMs}ms）→ 已自动设为 ${audioOffsetMs >= 0 ? "+" : ""}${audioOffsetMs}ms`);
      }
    }

    function recordCalibTap() {
      if (!calibWizard || !_saAudioCtx) return;
      const hwLat = Math.max(0, Math.min(0.12, Number(_saAudioCtx.outputLatency || _saAudioCtx.baseLatency || 0)));
      const rel = _saAudioCtx.currentTime - calibWizard.startT - hwLat;
      const nearestBeat = Math.round(rel / calibWizard.beatSec);
      if (nearestBeat < 2 || nearestBeat >= calibWizard.totalBeats) return;
      if (calibWizard.seenBeats && calibWizard.seenBeats.has(nearestBeat)) return;
      const errMs = (rel - nearestBeat * calibWizard.beatSec) * 1000;
      if (Math.abs(errMs) > 220) return;
      if (calibWizard.seenBeats) calibWizard.seenBeats.add(nearestBeat);
      calibWizard.taps.push(errMs);
      calibWizard.lastErrMs = Math.round(errMs);
      playHitSfx("perfect", 1);
      if (calibWizard.taps.length >= 8) {
        setTimeout(() => finishCalibWizard(), 120);
      }
    }

    function updateCalibBarUi() {
      const bar = document.getElementById("saRhCalibBar");
      if (!bar) return;
      const hasRawAudio = Boolean(customSong && customSong.buffer && !customSong.isPureOnly && (sourceMode === "search" || sourceMode === "local"));
      bar.style.display = hasRawAudio ? "flex" : "none";
      if (!hasRawAudio) { stopPreviewMetro(); return; }
      const calib = _loadTrackCalib(customSong.trackKey);
      const info = document.getElementById("saRhCalibInfo");
      const ch = customSong.lastChart;
      const holdN = (ch && ch.holdCount) || 0;
      if (info) {
        info.textContent = `🎵 ${Number(customSong.bpm || 120).toFixed(1)} BPM${holdN ? ` · ${holdN} 条长按` : ""}`;
      }
      bar.querySelectorAll("button[data-bmul]").forEach((b) => {
        b.classList.toggle("active", Number(b.dataset.bmul) === calib.bpmMul);
      });
      const gv = document.getElementById("saRhGridVal");
      if (gv) gv.textContent = `${calib.phaseShiftMs >= 0 ? "+" : ""}${calib.phaseShiftMs}ms`;
      const mt = document.getElementById("saRhMetroToggle");
      if (mt) {
        mt.classList.toggle("active", metronomeOn);
        mt.textContent = `🔔 节拍器${metronomeOn ? "开" : "关"}`;
      }
    }

    async function analyzeAudioChartAsync(audioBuffer, diffKey, trackKey = "") {
      const calib = _loadTrackCalib(trackKey);
      if (window.GCRhythmDSP && typeof window.GCRhythmDSP.analyzeAsync === "function") {
        return await window.GCRhythmDSP.analyzeAsync(audioBuffer, diffKey, calib);
      }
      const preset = DIFF_PRESETS[diffKey] || DIFF_PRESETS.normal;
      return { notes: [], beats: [], barPhase: 0, bpm: 120, rawBpm: 120, speed: preset.speed, phaseOffset: 0, sections: [] };
    }

    function applyTrackCalibChange(patch) {
      if (!customSong || !customSong.buffer || customSong.isPureOnly) return;
      stopPreviewMetro();
      const cur = _loadTrackCalib(customSong.trackKey);
      const next = { ...cur, ...patch };
      _saveTrackCalib(customSong.trackKey, next);
      updateCalibBarUi();
      if (calibDebounceTimer) clearTimeout(calibDebounceTimer);
      calibDebounceTimer = setTimeout(async () => {
        calibDebounceTimer = 0;
        if (!isMounted || !customSong || !customSong.buffer || customSong.isPureOnly) return;
        const mySeq = ++loadSeq;
        decodingMsg = "正在重新对齐节拍...";
        updateNowBar();
        const chart = await analyzeAudioChartAsync(customSong.buffer, difficulty, customSong.trackKey);
        if (!isMounted || mySeq !== loadSeq) return;
        decodingMsg = "";
        customSong.bpm = chart.bpm;
        customSong.noteCount = chart.notes.length;
        customSong.lastChart = chart;
        updateNowBar();
        updateCalibBarUi();
        if (started && !finished) startTrack();
      }, 150);
    }

    function ensureCustomPureScorePrepared() {
      if (!customSong) return null;
      if (customSong.pureScore) return customSong.pureScore;
      if (customSong.buffer && GCV.transcribeAudioToPureScore) {
        customSong.pureScore = GCV.transcribeAudioToPureScore(
          customSong.buffer,
          customSong.bpm || 120,
          customSong.title || "",
          customSong.artist || ""
        );
        return customSong.pureScore;
      }
      return null;
    }

    function setDrawer(which) {
      openDrawer = openDrawer === which ? "" : which;
      const libD = document.getElementById("saRhLibraryDrawer");
      const vocD = document.getElementById("saRhVocalDrawer");
      const libB = document.getElementById("saRhToggleLib");
      const vocB = document.getElementById("saRhToggleVocal");
      if (libD) libD.style.display = openDrawer === "library" ? "flex" : "none";
      if (vocD) vocD.style.display = openDrawer === "vocal" ? "flex" : "none";
      if (libB) libB.classList.toggle("open", openDrawer === "library");
      if (vocB) vocB.classList.toggle("open", openDrawer === "vocal");
      if (openDrawer === "library") {
        if (activeLibTab === "library") refreshMusicLibrary();
        else if (activeLibTab === "builtin") renderBuiltinList();
      }
    }

    function switchLibTab(tab) {
      if (tab === "local") {
        const lf = document.getElementById("saRhLocalFile");
        if (lf) { lf.value = ""; lf.click(); }
        return;
      }
      activeLibTab = tab || "library";
      const tabs = document.getElementById("saRhLibTabs");
      if (tabs) tabs.querySelectorAll("button[data-ltab]").forEach((b) => b.classList.toggle("active", b.dataset.ltab === activeLibTab));
      const panels = {
        library: document.getElementById("saRhPanelLibrary"),
        search: document.getElementById("saRhPanelSearch"),
        midi: document.getElementById("saRhPanelMidi"),
        builtin: document.getElementById("saRhPanelBuiltin"),
      };
      for (const [k, el] of Object.entries(panels)) {
        if (el) el.style.display = k === activeLibTab ? "flex" : "none";
      }
      if (activeLibTab === "library") renderLibraryList();
      else if (activeLibTab === "builtin") renderBuiltinList();
      else if (activeLibTab === "search") {
        const qi = document.getElementById("saRhSongQuery");
        if (qi) setTimeout(() => qi.focus(), 20);
      } else if (activeLibTab === "midi") {
        const mi = document.getElementById("saRhMidiQuery");
        if (mi) setTimeout(() => mi.focus(), 20);
      }
    }

    function refreshVocalBarLabels() {
      const tip = document.getElementById("saRhVocalTip");
      const instInfo = LEAD_INST_PROFILES[leadInstId] || LEAD_INST_PROFILES.auto;
      const hasRawAudio = Boolean(customSong && customSong.buffer && !customSong.isPureOnly && (sourceMode === "search" || sourceMode === "local"));
      if (tip) {
        if (hasRawAudio) {
          tip.textContent = "🎧 当前正在播放原曲音频并实时踩点；切到「免费完整 MIDI 库」、内置曲目或本地 .mid 时，上方「MIDI / 演奏音色」将即时生效。";
        } else if (sourceMode === "synth" || !customSong) {
          tip.textContent = leadInstId === "auto"
            ? "🎹 当前为内置合成器曲目（原曲自带主奏与鼓组）；在上方切换钢琴 / 吉他 / 小提琴 / 八音盒 / 合成器 / 长笛 / 8-Bit 即可实时更换主奏音色。"
            : `✨ 内置曲目已切换为「${instInfo.name}」主奏重演（选回「原曲多乐器」恢复内置合成器原音色）。`;
        } else if (leadInstId === "auto") {
          tip.textContent = "🎼 当前启用「原曲多乐器」全音轨复调还原：保留 MIDI 原曲全部乐器声部、和声与原版鼓组。";
        } else {
          tip.textContent = `✨ 当前已切换为「${instInfo.name}」独奏重演（保留原曲节奏与鼓组，选回「原曲多乐器」即可恢复原配多声部）。`;
        }
      }
    }

    function fmtDurSec(sec) {
      const s = Math.max(0, Math.round(Number(sec) || 0));
      const m = Math.floor(s / 60);
      const r = s % 60;
      return m > 0 ? `${m}:${String(r).padStart(2, "0")}` : `${r}s`;
    }

    function updateNowBar() {
      const bar = document.getElementById("saRhDeckNow");
      const saveBtn = document.getElementById("saRhSaveCurrentBtn");
      if (!bar) return;
      if (decodingMsg) {
        bar.innerHTML = `<span class="sa-rh-deck-title">⏳ ${_esc(decodingMsg)}</span><span class="sa-rh-deck-badge">处理中</span>`;
        if (saveBtn) saveBtn.style.display = "none";
        return;
      }
      const instInfo = LEAD_INST_PROFILES[leadInstId] || LEAD_INST_PROFILES.auto;

      if (sourceMode === "synth" || !customSong) {
        const tr = TRACKS[trackIdx] || TRACKS[0];
        const badge = leadInstId === "auto"
          ? `<span class="sa-rh-deck-badge inst">🎹 纯器乐</span>`
          : `<span class="sa-rh-deck-badge inst">${_esc(instInfo.name)}</span>`;
        bar.innerHTML = `
          <span class="sa-rh-deck-title" title="${_esc(tr.name)}">🎵 ${_esc(tr.name)}</span>
          ${badge}
          <span class="sa-rh-deck-meta">${tr.bpm} BPM · ${fmtDurSec(tr.duration)}</span>
        `;
        if (saveBtn) saveBtn.style.display = (tr.removable && !tr.savedLibId) ? "inline-flex" : "none";
      } else {
        const pScore = customSong.pureScore || null;
        const hasRawAudio = Boolean(customSong.buffer && !customSong.isPureOnly);
        const isPoly = Boolean(pScore && pScore.is_poly_midi && pScore.midi_events && pScore.midi_events.length);
        const badge = hasRawAudio
          ? `<span class="sa-rh-deck-badge orig">🎧 ${sourceMode === "local" ? "本地原曲" : "原曲试听"}</span>`
          : (isPoly && leadInstId === "auto"
            ? `<span class="sa-rh-deck-badge inst">🎼 全轨 MIDI (${Math.max(1, Number(pScore.track_count) || 1)}轨)</span>`
            : `<span class="sa-rh-deck-badge inst">${_esc(instInfo.name)}</span>`);
        const keyTxt = (pScore && pScore.key) ? ` · ${pScore.key}` : "";
        const metaTxt = `${customSong.bpm} BPM${keyTxt} · ${customSong.noteCount} 音符 · ${fmtDurSec(customSong.duration)}`;
        bar.innerHTML = `
          <span class="sa-rh-deck-title" title="${_esc(customSong.title)}${customSong.artist ? ` · ${_esc(customSong.artist)}` : ""}">
            🎵 ${_esc(customSong.title)}${customSong.artist ? ` · ${_esc(customSong.artist)}` : ""}
          </span>
          ${badge}
          <span class="sa-rh-deck-meta">${_esc(metaTxt)}</span>
        `;
        if (saveBtn) {
          const canSave = !activeLibraryTrackId && Boolean(customSong.pureScore || customSong.buffer);
          saveBtn.style.display = canSave ? "inline-flex" : "none";
        }
      }
      updateCalibBarUi();
    }

    function updateLibCountBadges() {
      const localUnsaved = TRACKS.filter((t) => !t.savedLibId).length;
      const n = libraryItems.length + localUnsaved;
      const c1 = document.getElementById("saRhLibCount");
      const c2 = document.getElementById("saRhLibTabCount");
      if (c1) c1.textContent = String(n);
      if (c2) c2.textContent = String(n);
    }

    function renderBuiltinList() {
      const box = document.getElementById("saRhBuiltinList");
      if (!box) return;
      box.innerHTML = TRACKS.map((t, i) => {
        const isAct = sourceMode === "synth" && trackIdx === i;
        return `
          <div class="sa-rh-song-card ${isAct ? "active" : ""}" data-bidx="${i}">
            <div class="sa-rh-song-cov" style="display:grid;place-items:center;font-size:18px;color:#38bdf8">${t.removable ? "🎲" : "🎹"}</div>
            <div class="sa-rh-song-meta">
              <div class="sa-rh-song-title">${_esc(t.name)}</div>
              <div class="sa-rh-song-sub">${t.bpm} BPM${t.musicalKey ? ` · ${_esc(t.musicalKey)}` : ""} · ${fmtDurSec(t.duration)}${t.removable ? ` · ${_esc(t.styleLabel || "随机创作")}` : " · 内置原创"}</div>
            </div>
            ${t.removable ? `<button type="button" class="sa-rh-ico-btn danger sa-rh-bdel" data-bdel="${i}" title="移除此临时曲目">🗑</button>` : ""}
          </div>
        `;
      }).join("");
      box.querySelectorAll(".sa-rh-bdel").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const idx = Number(btn.dataset.bdel);
          if (idx >= 3 && idx < TRACKS.length) {
            if (sourceMode === "synth" && trackIdx === idx) stopTrack();
            TRACKS.splice(idx, 1);
            if (idx < trackIdx) trackIdx -= 1;
            trackIdx = Math.max(0, Math.min(TRACKS.length - 1, trackIdx));
            if (sourceMode === "synth") {
              activeLibraryTrackId = (TRACKS[trackIdx] && TRACKS[trackIdx].savedLibId) || null;
            }
            updateLibCountBadges();
            renderBuiltinList();
            renderLibraryList();
            updateNowBar();
          }
        });
      });
      box.querySelectorAll(".sa-rh-song-card").forEach((card) => {
        card.addEventListener("click", () => {
          loadSeq += 1;
          decodingMsg = "";
          trackIdx = Number(card.dataset.bidx || 0);
          sourceMode = "synth";
          activeLibraryTrackId = null;
          setDrawer("");
          refreshVocalBarLabels();
          updateNowBar();
          startTrack();
        });
      });
    }

    function renderLibraryList() {
      const box = document.getElementById("saRhLibList");
      if (!box) return;
      const q = libFilter.trim().toLowerCase();
      const KIND_LABEL = { midi: "🎼 MIDI", generated: "🎲 创作", audio_pure: "🎵 音频", ai_arrange: "✨ AI 创作" };

      const filteredSaved = libraryItems.filter((it) => {
        if (libFavOnly && !it.is_favorite) return false;
        if (!q) return true;
        const kLbl = KIND_LABEL[it.kind] || "";
        const hay = `${it.title || ""} ${it.artist || ""} ${it.musical_key || ""} ${it.kind || ""} ${kLbl} 我的曲库 收藏`.toLowerCase();
        return hay.includes(q);
      });

      // Also include unsaved in-session created tracks & built-in originals so searching「我的曲库」NEVER misses them!
      const localRows = libFavOnly ? [] : TRACKS.map((tr, bidx) => ({ tr, bidx }))
        .filter(({ tr }) => !tr.savedLibId)
        .filter(({ tr }) => {
          if (!q) return true;
          const kindWords = tr.removable
            ? (tr.isAiComposed ? "ai 创作 灵感" : "随机 创作 原创 临时")
            : "内置 原创 默认";
          const hay = `${tr.name || ""} ${tr.styleLabel || ""} ${tr.musicalKey || ""} ${tr.bpm || ""} ${kindWords}`.toLowerCase();
          return hay.includes(q);
        });

      if (!filteredSaved.length && !localRows.length) {
        box.innerHTML = `<div class="sa-rh-empty">没有匹配「${_esc(libFilter || "收藏")}」的曲目</div>`;
        return;
      }

      const savedHtml = filteredSaved.map((it) => {
        const isAct = activeLibraryTrackId === it.id && sourceMode === "library";
        const isEditing = editingLibId === it.id;
        const instLabel = (LEAD_INST_PROFILES[it.lead_instrument] && LEAD_INST_PROFILES[it.lead_instrument].short) || "原曲配器";
        const modeTag = `<span class="sa-rh-lib-tag inst">🎹 ${_esc(instLabel)}</span>`;
        const kindTag = `<span class="sa-rh-lib-tag">${_esc(KIND_LABEL[it.kind] || it.kind)}</span>`;
        const subParts = [
          it.artist || "",
          `${it.bpm || 120} BPM`,
          it.musical_key || "",
          fmtDurSec(it.duration),
          it.best_score ? `最高 ${it.best_score}` : "",
          it.play_count ? `玩过 ${it.play_count} 次` : "",
        ].filter(Boolean);

        const titleHtml = isEditing
          ? `<div class="row-inline" style="gap:5px">
               <input type="text" class="input input-sm sa-rh-rename-inp" data-rid="${it.id}" value="${_esc(it.title)}" style="width:200px;padding:3px 7px;font-size:12px" />
               <button type="button" class="sa-rh-ico-btn play sa-rh-rename-save" data-rid="${it.id}">保存</button>
               <button type="button" class="sa-rh-ico-btn sa-rh-rename-cancel">取消</button>
             </div>`
          : `<div class="sa-rh-lib-title"><span>${_esc(it.title)}</span>${kindTag}${modeTag}</div>`;

        return `
          <div class="sa-rh-lib-row ${isAct ? "active" : ""}" data-lid="${it.id}">
            <div class="sa-rh-lib-top">
              <div class="sa-rh-lib-main">
                <button type="button" class="sa-rh-ico-btn ${it.is_favorite ? "fav" : ""} sa-rh-lib-fav" data-lid="${it.id}" title="${it.is_favorite ? "取消收藏" : "收藏此曲"}">${it.is_favorite ? "★" : "☆"}</button>
                <div class="sa-rh-lib-info">
                  ${titleHtml}
                  <div class="sa-rh-lib-sub">${_esc(subParts.join(" · "))}</div>
                </div>
              </div>
              <div class="sa-rh-lib-ops">
                <button type="button" class="sa-rh-ico-btn play sa-rh-lib-play" data-lid="${it.id}" title="加载并开始演奏">▶ 演奏</button>
                <button type="button" class="sa-rh-ico-btn sa-rh-lib-edit" data-lid="${it.id}" title="重命名">✎</button>
                <button type="button" class="sa-rh-ico-btn danger sa-rh-lib-del" data-lid="${it.id}" title="从我的曲库删除">🗑</button>
              </div>
            </div>
          </div>
        `;
      }).join("");

      // Put newly created unsaved tracks above built-in originals for quick access
      const unsavedCreated = localRows.filter((x) => x.tr.removable).reverse();
      const builtinOrig = localRows.filter((x) => !x.tr.removable);
      const localHtml = [...unsavedCreated, ...builtinOrig].map(({ tr, bidx }) => {
        const isAct = sourceMode === "synth" && trackIdx === bidx;
        const kindTag = tr.removable
          ? `<span class="sa-rh-lib-tag" style="border-color:rgba(244,114,182,0.45);color:#f9a8d4">${tr.isAiComposed ? "✨ AI 创作" : "🎲 本次创作"}</span>`
          : `<span class="sa-rh-lib-tag">🎹 内置原创</span>`;
        const subParts = [
          `${tr.bpm || 120} BPM`,
          tr.musicalKey || "",
          fmtDurSec(tr.duration),
          tr.removable ? (tr.styleLabel || "未存曲库") : "内置自带",
        ].filter(Boolean);
        return `
          <div class="sa-rh-lib-row ${isAct ? "active" : ""}" data-lbidx="${bidx}">
            <div class="sa-rh-lib-top">
              <div class="sa-rh-lib-main">
                <div class="sa-rh-lib-info">
                  <div class="sa-rh-lib-title"><span>${_esc(tr.name)}</span>${kindTag}</div>
                  <div class="sa-rh-lib-sub">${_esc(subParts.join(" · "))}</div>
                </div>
              </div>
              <div class="sa-rh-lib-ops">
                ${tr.removable ? `<button type="button" class="sa-rh-ico-btn sa-rh-lib-persist" data-bidx="${bidx}" style="border-color:rgba(74,222,128,0.45);color:#86efac" title="永久保存到我的曲库">💾 保存</button>` : ""}
                <button type="button" class="sa-rh-ico-btn play sa-rh-lib-playlocal" data-bidx="${bidx}" title="开始演奏">▶ 演奏</button>
              </div>
            </div>
          </div>
        `;
      }).join("");

      box.innerHTML = savedHtml + localHtml;

      box.querySelectorAll(".sa-rh-lib-playlocal").forEach((b) => {
        b.addEventListener("click", () => {
          loadSeq += 1;
          decodingMsg = "";
          trackIdx = Number(b.dataset.bidx || 0);
          sourceMode = "synth";
          activeLibraryTrackId = null;
          setDrawer("");
          refreshVocalBarLabels();
          updateNowBar();
          startTrack();
        });
      });
      box.querySelectorAll(".sa-rh-lib-persist").forEach((b) => {
        b.addEventListener("click", async () => {
          const idx = Number(b.dataset.bidx || -1);
          const tr = TRACKS[idx];
          if (!tr || tr.savedLibId) return;
          b.disabled = true;
          await saveSynthTrackToLibrary(tr, { silent: false });
        });
      });

      box.querySelectorAll(".sa-rh-lib-play").forEach((b) => {
        b.addEventListener("click", () => loadLibraryTrack(Number(b.dataset.lid), true));
      });
      box.querySelectorAll(".sa-rh-lib-fav").forEach((b) => {
        b.addEventListener("click", async () => {
          if (b.disabled) return;
          const id = Number(b.dataset.lid);
          const cur = libraryItems.find((x) => x.id === id);
          if (!cur) return;
          b.disabled = true;
          try {
            await api(`/api/arcade/music/library/${id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ is_favorite: !cur.is_favorite }),
            });
            if (isMounted) await refreshMusicLibrary();
          } catch (e) { if (typeof toast === "function") toast("更新收藏失败：" + e.message, true); }
          finally { b.disabled = false; }
        });
      });
      box.querySelectorAll(".sa-rh-lib-edit").forEach((b) => {
        b.addEventListener("click", () => {
          editingLibId = Number(b.dataset.lid);
          renderLibraryList();
          const inp = box.querySelector(`.sa-rh-rename-inp[data-rid="${editingLibId}"]`);
          if (inp) { inp.focus(); inp.select(); }
        });
      });
      box.querySelectorAll(".sa-rh-rename-cancel").forEach((b) => {
        b.addEventListener("click", () => { editingLibId = null; renderLibraryList(); });
      });
      const commitRename = async (id) => {
        const inp = box.querySelector(`.sa-rh-rename-inp[data-rid="${id}"]`);
        const nextTitle = (inp ? inp.value : "").trim();
        editingLibId = null;
        if (!nextTitle) { renderLibraryList(); return; }
        try {
          await api(`/api/arcade/music/library/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: nextTitle }),
          });
          if (activeLibraryTrackId === id && customSong) {
            customSong.title = nextTitle;
            if (customSong.pureScore) customSong.pureScore.title = nextTitle;
            updateNowBar();
          }
          const matchedSynth = TRACKS.find((t) => t.savedLibId === id);
          if (matchedSynth) {
            matchedSynth.name = nextTitle;
            if (matchedSynth.pureScore) matchedSynth.pureScore.title = nextTitle;
            renderBuiltinList();
            if (sourceMode === "synth" && TRACKS[trackIdx] === matchedSynth) updateNowBar();
          }
          await refreshMusicLibrary();
        } catch (e) { if (typeof toast === "function") toast("重命名失败：" + e.message, true); }
      };
      box.querySelectorAll(".sa-rh-rename-save").forEach((b) => {
        b.addEventListener("click", () => commitRename(Number(b.dataset.rid)));
      });
      box.querySelectorAll(".sa-rh-rename-inp").forEach((inp) => {
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); commitRename(Number(inp.dataset.rid)); }
          else if (e.key === "Escape") { editingLibId = null; renderLibraryList(); }
        });
      });
      box.querySelectorAll(".sa-rh-lib-del").forEach((b) => {
        b.addEventListener("click", async () => {
          if (b.disabled) return;
          const id = Number(b.dataset.lid);
          const cur = libraryItems.find((x) => x.id === id);
          b.disabled = true;
          try {
            await api(`/api/arcade/music/library/${id}`, { method: "DELETE" });
            if (!isMounted) return;
            for (let ti = TRACKS.length - 1; ti >= 3; ti--) {
              if (TRACKS[ti].savedLibId === id) {
                TRACKS.splice(ti, 1);
                if (ti < trackIdx) trackIdx -= 1;
                trackIdx = Math.max(0, Math.min(TRACKS.length - 1, trackIdx));
              }
            }
            if (activeLibraryTrackId === id) {
              loadSeq += 1;
              stopTrack();
              activeLibraryTrackId = null;
              customSong = null;
              sourceMode = "synth";
              updateNowBar();
            }
            renderBuiltinList();
            await refreshMusicLibrary();
            if (typeof toast === "function") toast(`已删除曲目：${(cur && cur.title) || id}`);
          } catch (e) {
            b.disabled = false;
            if (typeof toast === "function") toast("删除失败：" + e.message, true);
          }
        });
      });
    }

    async function refreshMusicLibrary(autoSelectTrackId = null) {
      try {
        const res = await api("/api/arcade/music/library");
        if (!isMounted) return;
        libraryItems = (res && res.items) || [];
        updateLibCountBadges();
        renderLibraryList();
        if (autoSelectTrackId) {
          const found = libraryItems.find((x) => x.id === Number(autoSelectTrackId));
          if (found && (!started || finished)) {
            await loadLibraryTrack(found.id, false);
            if (isMounted && typeof toast === "function") {
              toast(`🎵 《${found.title}》（🎹 纯器乐版）已自动装填，点击「▶ 开始演奏」即可开玩！`);
            }
          }
        }
      } catch {
        if (isMounted) updateLibCountBadges();
      }
    }

    async function loadLibraryTrack(trackId, autoStart = true) {
      const myLoadSeq = ++loadSeq;
      stopTrack();
      decodingMsg = "正在从「我的曲库」加载曲谱...";
      updateNowBar();
      try {
        const res = await api(`/api/arcade/music/library/${trackId}`);
        if (!isMounted || myLoadSeq !== loadSeq) return;
        const tr = res && res.track;
        if (!tr || !tr.score) throw new Error("曲谱数据为空");
        const pScore = {
          ...(tr.score || {}),
          title: tr.title || (tr.score && tr.score.title) || "未命名曲目",
          artist: tr.artist || (tr.score && tr.score.artist) || "",
          bpm: Number(tr.bpm || (tr.score && tr.score.bpm) || 120),
          key: tr.musical_key || (tr.score && tr.score.key) || "",
          duration: Number(tr.duration || (tr.score && tr.score.duration) || 60),
          is_instrumental: true,
          lead_instrument: tr.lead_instrument || (tr.score && tr.score.lead_instrument) || ((tr.score && tr.score.is_poly_midi) ? "auto" : "piano"),
          producer_style: tr.producer_style || (tr.score && tr.score.producer_style) || producerId,
          source_kind: tr.kind || ((tr.score && tr.score.is_poly_midi) ? "midi" : "audio_pure"),
        };
        if (pScore.lead_instrument && LEAD_INST_PROFILES[pScore.lead_instrument]) {
          leadInstId = pScore.lead_instrument;
          const liSel = document.getElementById("saRhLeadInst");
          if (liSel) liSel.value = leadInstId;
        }
        const chart = GCV.buildChartFromScore(pScore, difficulty);
        customSong = {
          title: pScore.title,
          artist: pScore.artist,
          cover: "", coverImg: null, previewUrl: "",
          buffer: null,
          pureScore: pScore,
          isPureOnly: true,
          duration: pScore.duration,
          bpm: pScore.bpm,
          noteCount: chart.notes.length,
          libraryId: tr.id,
        };
        activeLibraryTrackId = tr.id;
        sourceMode = "library";
        decodingMsg = "";
        setDrawer("");
        refreshVocalBarLabels();
        updateNowBar();
        renderLibraryList();
        if (autoStart) startTrack();
      } catch (e) {
        if (!isMounted || myLoadSeq !== loadSeq) return;
        decodingMsg = "";
        updateNowBar();
        if (typeof toast === "function") toast("加载曲库曲目失败：" + e.message, true);
      }
    }

    function _buildSynthTrackSavePayload(tr) {
      if (!tr) return null;
      if (tr.pureScore && tr.pureScore.schema === "v3_score") {
        const pScore = { ...tr.pureScore };
        const effInst = (leadInstId && leadInstId !== "auto") ? leadInstId : (pScore.lead_instrument || "piano");
        pScore.lead_instrument = effInst;
        return {
          title: tr.name,
          artist: pScore.artist || (tr.isAiComposed ? "AI 灵感作曲" : "随机创作"),
          kind: tr.isAiComposed ? "ai_arrange" : "generated",
          is_instrumental: true,
          lead_instrument: effInst,
          bpm: Math.round(pScore.bpm || tr.bpm || 120),
          musical_key: pScore.key || tr.musicalKey || "",
          duration: Number(pScore.duration || tr.duration || 45),
          producer_style: pScore.producer_style || producerId,
          voice_id: "",
          notes_count: (pScore.lead_events || pScore.vocal_notes || []).length,
          score: pScore,
        };
      }
      const stepSec = 60 / tr.bpm / 2;
      const cycleSteps = tr.totalSteps || (tr.lead && tr.lead.length) || 64;
      const cycleBars = Math.max(1, Math.floor(cycleSteps / 8));
      const totalBarsToSave = Math.max(cycleBars, Math.floor((tr.duration - 0.5) / (stepSec * 8)));
      const vNotes = [];
      const cBars = [];
      for (let b = 0; b < totalBarsToSave; b++) {
        const cb = b % cycleBars;
        const isCh = cycleBars >= 16 ? cb >= 8 : cb >= 4;
        cBars.push({ time: Number((b * 8 * stepSec).toFixed(3)), dur: Number((8 * stepSec).toFixed(3)), chord: tr.chords[cb], bass: tr.bass[cb], section: isCh ? "副歌" : "主歌" });
      }
      const totalStepsSave = totalBarsToSave * 8;
      for (let i = 0; i < totalStepsSave; i++) {
        const ms = i % cycleSteps;
        const m = tr.lead[ms];
        if (!m) continue;
        const dSteps = (tr.leadDur && tr.leadDur[ms]) ? tr.leadDur[ms] : (tr.lead[(ms + 1) % cycleSteps] === 0 ? 1.85 : 0.94);
        const barInCyc = Math.floor(ms / 8);
        const isCh = cycleBars >= 16 ? barInCyc >= 8 : barInCyc >= 4;
        vNotes.push({
          time: Number((i * stepSec).toFixed(3)),
          dur: Number((dSteps * stepSec * 0.96).toFixed(3)),
          midi: m,
          txt: "♪",
          section: isCh ? "副歌" : "主歌",
          art: "inst",
        });
      }
      const effInst = (leadInstId && leadInstId !== "auto") ? leadInstId : (tr.defaultLeadInst || "piano");
      const effProd = tr.producerKey || producerId;
      const scoreObj = {
        title: tr.name,
        artist: tr.styleLabel ? `随机创作 · ${tr.styleLabel}` : "随机创作",
        bpm: tr.bpm,
        key: tr.musicalKey || "",
        duration: tr.duration,
        bar_count: totalBarsToSave,
        is_instrumental: true,
        lead_instrument: effInst,
        vocal_notes: vNotes,
        chord_bars: cBars,
        source_kind: "generated",
      };
      return {
        title: tr.name,
        artist: scoreObj.artist,
        kind: "generated",
        is_instrumental: true,
        lead_instrument: effInst,
        bpm: tr.bpm,
        musical_key: tr.musicalKey || "",
        duration: tr.duration,
        producer_style: effProd,
        voice_id: "",
        notes_count: vNotes.length,
        score: scoreObj,
      };
    }

    async function saveSynthTrackToLibrary(tr, { silent = false } = {}) {
      if (!tr || tr.savedLibId) return null;
      const payload = _buildSynthTrackSavePayload(tr);
      if (!payload) return null;
      try {
        const res = await api("/api/arcade/music/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!isMounted) return null;
        if (res && res.track) {
          tr.savedLibId = res.track.id;
          if (TRACKS[trackIdx] === tr) activeLibraryTrackId = res.track.id;
          await refreshMusicLibrary();
          updateNowBar();
          if (!silent && typeof toast === "function") toast(`💾 《${res.track.title}》已存入「我的曲库」！`);
          return res.track;
        }
      } catch (e) {
        if (!silent && typeof toast === "function") toast("保存到曲库失败：" + e.message, true);
      }
      return null;
    }

    async function saveCurrentTrackToLibrary() {
      if (savingToLib) return;
      savingToLib = true;
      const saveBtn = document.getElementById("saRhSaveCurrentBtn");
      if (saveBtn) saveBtn.disabled = true;
      try {
        if (sourceMode === "synth" && TRACKS[trackIdx] && TRACKS[trackIdx].removable) {
          await saveSynthTrackToLibrary(TRACKS[trackIdx], { silent: false });
          return;
        }
        let payload = null;
        if (customSong) {
          const pScore = customSong.pureScore || ensureCustomPureScorePrepared();
          if (!pScore) {
            if (typeof toast === "function") toast("当前曲目无可保存的乐谱数据", true);
            return;
          }
          pScore.is_instrumental = true;
          pScore.lead_instrument = leadInstId;
          payload = {
            title: customSong.title || pScore.title || "未命名曲目",
            artist: customSong.artist || pScore.artist || "",
            kind: pScore.source_kind || (sourceMode === "midi" ? "midi" : "audio_pure"),
            is_instrumental: true,
            lead_instrument: leadInstId,
            bpm: Math.round(pScore.bpm || customSong.bpm || 120),
            musical_key: pScore.key || "",
            duration: Number(pScore.duration || customSong.duration || 60),
            producer_style: producerId,
            voice_id: "",
            notes_count: (pScore.vocal_notes || []).length,
            score: pScore,
          };
        }
        if (!payload) return;
        const res = await api("/api/arcade/music/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!isMounted) return;
        if (res && res.track) {
          activeLibraryTrackId = res.track.id;
          if (customSong) customSong.libraryId = res.track.id;
          await refreshMusicLibrary();
          updateNowBar();
          if (typeof toast === "function") toast(`💾 《${res.track.title}》已存入「我的曲库」！`);
        }
      } catch (e) {
        if (typeof toast === "function") toast("保存到曲库失败：" + e.message, true);
      } finally {
        savingToLib = false;
        const curSaveBtn = document.getElementById("saRhSaveCurrentBtn");
        if (curSaveBtn) curSaveBtn.disabled = false;
      }
    }

    function renderSearchResults() {
      const box = document.getElementById("saRhResults");
      if (!box) return;
      if (!searchResults.length) { box.innerHTML = ""; return; }
      box.innerHTML = searchResults.map((s, idx) => {
        const isAct = customSong && customSong.previewUrl && customSong.previewUrl === s.preview_url;
        return `
          <div class="sa-rh-song-card ${isAct ? "active" : ""}" data-sidx="${idx}" style="cursor:pointer">
            ${s.cover ? `<img class="sa-rh-song-cov" src="${_esc(s.cover)}" referrerpolicy="no-referrer" alt="" />` : `<div class="sa-rh-song-cov" style="display:grid;place-items:center">🎵</div>`}
            <div class="sa-rh-song-meta">
              <div class="sa-rh-song-title">${_esc(s.title)}</div>
              <div class="sa-rh-song-sub">${_esc(s.artist || "未知歌手")} · 30s 原曲试听</div>
            </div>
          </div>
        `;
      }).join("");
      box.querySelectorAll(".sa-rh-song-card").forEach((card) => {
        card.addEventListener("click", () => {
          const item = searchResults[Number(card.dataset.sidx)];
          if (item) loadAndPlayOnlineSong(item);
        });
      });
    }

    function renderMidiResults() {
      const box = document.getElementById("saRhMidiResults");
      if (!box) return;
      if (!midiResults.length) { box.innerHTML = ""; return; }
      box.innerHTML = midiResults.map((s, idx) => `
        <button type="button" class="sa-rh-song-card" data-midx="${idx}">
          <div class="sa-rh-song-cov" style="display:grid;place-items:center;font-size:18px;color:#39c5bb">🎼</div>
          <div class="sa-rh-song-meta">
            <div class="sa-rh-song-title">${_esc(s.title)}</div>
            <div class="sa-rh-song-sub">${_esc(s.artist || "")} · ${_esc(s.source || "完整 MIDI")}</div>
          </div>
        </button>
      `).join("");
      box.querySelectorAll(".sa-rh-song-card").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = midiResults[Number(btn.dataset.midx)];
          if (item) loadAndPlayMidiUrl(item);
        });
      });
    }

    async function runMidiSearch(qOverride) {
      const inp = document.getElementById("saRhMidiQuery");
      const st = document.getElementById("saRhMidiStatus");
      const q = (qOverride != null ? qOverride : (inp ? inp.value : "")).trim();
      if (!q) return;
      if (inp && qOverride != null) inp.value = q;
      const mySeq = ++midiSearchSeq;
      midiSearching = true;
      if (st) st.textContent = `🎼 正在检索免费完整版 MIDI 曲谱「${q}」（首次加载游戏曲谱库需数秒）...`;
      try {
        const res = await api(`/api/arcade/music/midi-search?q=${encodeURIComponent(q)}&limit=18`);
        if (!isMounted || mySeq !== midiSearchSeq) return;
        midiResults = (res && res.items) || [];
        if (st) {
          st.textContent = midiResults.length
            ? `找到 ${midiResults.length} 首完整版免费 MIDI 曲谱，点击即可全音轨复调演奏（点顶部「💾 存曲库」可永久收藏）！`
            : `免费 MIDI 库未收录「${q}」—— 可换英文关键词重试，或点击「📂 本地音频/MIDI」导入本地文件。`;
        }
        renderMidiResults();
      } catch (e) {
        if (isMounted && mySeq === midiSearchSeq && st) st.textContent = "检索曲谱失败：" + e.message;
      } finally {
        if (mySeq === midiSearchSeq) midiSearching = false;
      }
    }

    async function loadAndPlayMidiUrl(item) {
      const myLoadSeq = ++loadSeq;
      stopTrack();
      decodingMsg = `正在下载完整版 MIDI《${item.title}》...`;
      updateNowBar();
      try {
        const resp = await fetch(`/api/arcade/music/midi-file?url=${encodeURIComponent(item.url)}`);
        if (!isMounted || myLoadSeq !== loadSeq) return;
        if (!resp.ok) {
          let errTxt = `MIDI 下载失败 (${resp.status})`;
          try { const j = await resp.json(); if (j.detail) errTxt = j.detail; } catch { }
          throw new Error(errTxt);
        }
        const buf = await resp.arrayBuffer();
        if (!isMounted || myLoadSeq !== loadSeq) return;
        const pScore = GCV.parseMidiToScore(buf, item.title, item.artist || "");
        const chart = GCV.buildChartFromScore(pScore, difficulty);
        customSong = {
          title: pScore.title,
          artist: pScore.artist || "完整 MIDI 曲谱",
          cover: "", coverImg: null, previewUrl: "",
          buffer: null,
          pureScore: pScore,
          isPureOnly: true,
          duration: pScore.duration,
          bpm: pScore.bpm,
          noteCount: chart.notes.length,
        };
        activeLibraryTrackId = null;
        sourceMode = "midi";
        decodingMsg = "";
        setDrawer("");
        refreshVocalBarLabels();
        updateNowBar();
        startTrack();
      } catch (e) {
        if (!isMounted || myLoadSeq !== loadSeq) return;
        decodingMsg = "";
        updateNowBar();
        if (typeof toast === "function") toast("加载 MIDI 失败：" + e.message, true);
      }
    }

    async function runSongSearch(qOverride) {
      const inp = document.getElementById("saRhSongQuery");
      const st = document.getElementById("saRhSearchStatus");
      const q = (qOverride != null ? qOverride : (inp ? inp.value : "")).trim();
      if (!q) return;
      if (inp && qOverride != null) inp.value = q;
      const mySeq = ++searchSeq;
      searching = true;
      if (st) st.textContent = `🔍 正在全网搜索「${q}」...`;
      try {
        const res = await api(`/api/arcade/music/search?q=${encodeURIComponent(q)}&limit=12`);
        if (!isMounted || mySeq !== searchSeq) return;
        searchResults = (res && res.items) || [];
        if (st) {
          st.textContent = searchResults.length
            ? `找到 ${searchResults.length} 首，点击任意卡片即可直接播放 30s 原曲并开始打谱！`
            : `未找到「${q}」的试听片段 —— 可切到「🎼 免费完整MIDI库」或导入「📂 本地音频/MIDI」。`;
        }
        renderSearchResults();
      } catch (e) {
        if (isMounted && mySeq === searchSeq && st) st.textContent = "搜索失败：" + e.message;
      } finally {
        if (mySeq === searchSeq) searching = false;
      }
    }

    async function loadAndPlayOnlineSong(item) {
      const myLoadSeq = ++loadSeq;
      stopTrack();
      decodingMsg = `正在下载并分析《${item.title}》节拍生成谱面...`;
      updateNowBar();
      try {
        const ac = await ensureRhythmAudio();
        if (!isMounted || myLoadSeq !== loadSeq) return;
        const resp = await fetch(`/api/arcade/music/audio?url=${encodeURIComponent(item.preview_url)}`);
        if (!isMounted || myLoadSeq !== loadSeq) return;
        if (!resp.ok) throw new Error(`音频拉取失败 (${resp.status})`);
        const arrBuf = await resp.arrayBuffer();
        if (!isMounted || myLoadSeq !== loadSeq) return;
        const audioBuf = await ac.decodeAudioData(arrBuf.slice(0));
        if (!isMounted || myLoadSeq !== loadSeq) return;
        const tKey = _getTrackCalibKey(item.title, audioBuf.duration);
        const chart = await analyzeAudioChartAsync(audioBuf, difficulty, tKey);
        if (!isMounted || myLoadSeq !== loadSeq) return;
        let coverImg = null;
        if (item.cover) {
          const im = new Image();
          im.referrerPolicy = "no-referrer";
          im.onload = () => { if (isMounted && customSong && customSong.previewUrl === item.preview_url) customSong.coverImg = im; };
          im.src = item.cover;
          coverImg = im;
        }
        customSong = {
          title: item.title,
          artist: item.artist || "",
          cover: item.cover || "",
          coverImg,
          previewUrl: item.preview_url,
          buffer: audioBuf,
          pureScore: null,
          isPureOnly: false,
          duration: audioBuf.duration,
          bpm: chart.bpm,
          noteCount: chart.notes.length,
          trackKey: tKey,
          lastChart: chart,
        };
        activeLibraryTrackId = null;
        sourceMode = "search";
        decodingMsg = "";
        setDrawer("");
        renderSearchResults();
        refreshVocalBarLabels();
        updateNowBar();
        startTrack();
      } catch (e) {
        if (!isMounted || myLoadSeq !== loadSeq) return;
        decodingMsg = "";
        updateNowBar();
        if (typeof toast === "function") toast("加载歌曲失败：" + e.message, true);
      }
    }

    async function loadLocalAudioFile(file) {
      if (!file) return;
      const myLoadSeq = ++loadSeq;
      stopTrack();
      const baseTitle = file.name.replace(/\.[^.]+$/, "");
      const isMidiFile = /\.midi?$/i.test(file.name);
      decodingMsg = isMidiFile
        ? `正在解析完整版 MIDI《${baseTitle}》...`
        : `正在解码本地音频《${baseTitle}》并自动生成完整谱面...`;
      updateNowBar();
      try {
        const arrBuf = await file.arrayBuffer();
        if (!isMounted || myLoadSeq !== loadSeq) return;
        if (isMidiFile) {
          const pScore = GCV.parseMidiToScore(arrBuf, baseTitle, "本地完整 MIDI");
          const chart = GCV.buildChartFromScore(pScore, difficulty);
          customSong = {
            title: baseTitle,
            artist: "本地完整 MIDI",
            cover: "", coverImg: null, previewUrl: "",
            buffer: null,
            pureScore: pScore,
            isPureOnly: true,
            duration: pScore.duration,
            bpm: pScore.bpm,
            noteCount: chart.notes.length,
          };
          activeLibraryTrackId = null;
          sourceMode = "local";
          decodingMsg = "";
          setDrawer("");
          refreshVocalBarLabels();
          updateNowBar();
          startTrack();
          return;
        }
        const ac = await ensureRhythmAudio();
        if (!isMounted || myLoadSeq !== loadSeq) return;
        const audioBuf = await ac.decodeAudioData(arrBuf.slice(0));
        if (!isMounted || myLoadSeq !== loadSeq) return;
        decodingMsg = `正在分析节拍并生成谱面《${baseTitle}》...`;
        updateNowBar();
        const tKey = _getTrackCalibKey(baseTitle, audioBuf.duration);
        const chart = await analyzeAudioChartAsync(audioBuf, difficulty, tKey);
        if (!isMounted || myLoadSeq !== loadSeq) return;
        customSong = {
          title: baseTitle,
          artist: "本地完整曲目",
          cover: "",
          coverImg: null,
          previewUrl: "",
          buffer: audioBuf,
          pureScore: null,
          isPureOnly: false,
          duration: audioBuf.duration,
          bpm: chart.bpm,
          noteCount: chart.notes.length,
          trackKey: tKey,
          lastChart: chart,
        };
        activeLibraryTrackId = null;
        sourceMode = "local";
        decodingMsg = "";
        setDrawer("");
        refreshVocalBarLabels();
        updateNowBar();
        startTrack();
      } catch (e) {
        if (!isMounted || myLoadSeq !== loadSeq) return;
        decodingMsg = "";
        updateNowBar();
        if (typeof toast === "function") toast("解析本地文件失败：" + e.message, true);
      }
    }

    function applyVolume() {
      if (!masterGain || !_saAudioCtx) return;
      const v = muted ? 0.0001 : Math.max(0.0001, volume);
      try {
        masterGain.gain.setTargetAtTime(v, _saAudioCtx.currentTime, 0.015);
      } catch {
        masterGain.gain.value = v;
      }
      const mb = document.getElementById("saRhMute");
      if (mb) mb.textContent = (muted || volume <= 0.01) ? "🔇" : (volume < 0.45 ? "🔉" : "🔊");
    }

    function setEqPlaying(on) {
      const eq = document.getElementById("saRhEq");
      if (eq) eq.classList.toggle("playing", Boolean(on && !muted && volume > 0.01));
    }

    /* ---------- Pure Instrumental Preview ---------- */
    async function previewSelectedInstrument() {
      const ac = await ensureRhythmAudio();
      if (!ac) return;
      const now = ac.currentTime + 0.04;
      const phrase = [
        [74, 0.24],
        [76, 0.24],
        [79, 0.26],
        [81, 0.24],
        [86, 0.56],
      ];
      let t = now;
      const previewKind = (leadInstId && leadInstId !== "auto") ? leadInstId : "piano";
      // Subtle soft chord underneath so the audition sounds musical
      if (GCV.schedLeadInstrumentNote) {
        for (const cm of [50, 57, 62, 66]) {
          GCV.schedLeadInstrumentNote(ac, bgmGain, now, cm, 1.35, leadInstId === "auto" ? "piano" : previewKind);
        }
      }
      for (const [m, d] of phrase) {
        if (GCV.schedLeadInstrumentNote) {
          GCV.schedLeadInstrumentNote(ac, bgmGain, t, m, d, leadInstId === "auto" ? "violin" : previewKind);
        }
        t += d * 0.94;
      }
    }

    /* ---------- Real-time Multi-Instrument Web Audio Synthesizers ---------- */
    const _dc = (src, ...nodes) => {
      if (!src) return;
      src.onended = () => {
        for (const n of nodes) { try { if (n) n.disconnect(); } catch { } }
        try { src.disconnect(); } catch { }
      };
    };
    const _activeBgmDest = () => runBgmGain || bgmGain;

    function schedLead(ac, at, midi, dur, tr) {
      const dest = _activeBgmDest();
      if (!dest || !midi) return;
      const freq = midiToHz(midi);
      const osc = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      osc.type = tr.leadType || "triangle";
      osc.frequency.setValueAtTime(freq, at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(tr.id === "cyber" ? 3200 : (tr.id === "boss" ? 3800 : 4200), at);
      flt.frequency.exponentialRampToValueAtTime(tr.id === "cyber" ? 1100 : 1600, at + dur);
      const peak = tr.leadType === "sawtooth" ? 0.14 : (tr.leadType === "square" ? 0.11 : 0.20);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(flt); flt.connect(g); g.connect(dest);
      _dc(osc, flt, g);
      osc.start(at); osc.stop(at + dur + 0.03);

      if (tr.shimmer) {
        const sh = ac.createOscillator();
        const sg = ac.createGain();
        sh.type = "sine";
        sh.frequency.setValueAtTime(freq * 2, at);
        sg.gain.setValueAtTime(0.0001, at);
        sg.gain.linearRampToValueAtTime(0.055, at + 0.008);
        sg.gain.exponentialRampToValueAtTime(0.0001, at + dur * 0.72);
        sh.connect(sg); sg.connect(dest);
        _dc(sh, sg);
        sh.start(at); sh.stop(at + dur * 0.75 + 0.02);
      }
    }

    function schedArp(ac, at, midi, dur, tr) {
      const dest = _activeBgmDest();
      if (!dest || !midi) return;
      const osc = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      osc.type = tr.id === "waltz" ? "sine" : "triangle";
      osc.frequency.setValueAtTime(midiToHz(midi), at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(2200, at);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(tr.id === "waltz" ? 0.085 : 0.095, at + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(flt); flt.connect(g); g.connect(dest);
      _dc(osc, flt, g);
      osc.start(at); osc.stop(at + dur + 0.02);
    }

    function schedBass(ac, at, midi, dur, punchy) {
      const dest = _activeBgmDest();
      if (!dest || !midi) return;
      const osc = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      osc.type = punchy ? "sawtooth" : "triangle";
      osc.frequency.setValueAtTime(midiToHz(midi), at);
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(punchy ? 420 : 320, at);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(punchy ? 0.19 : 0.22, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(flt); flt.connect(g); g.connect(dest);
      _dc(osc, flt, g);
      osc.start(at); osc.stop(at + dur + 0.02);
    }

    function schedKick(ac, at, gainPeak = 0.34) {
      const dest = _activeBgmDest();
      if (!dest) return;
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(148, at);
      osc.frequency.exponentialRampToValueAtTime(42, at + 0.11);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(gainPeak, at + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(g); g.connect(dest);
      _dc(osc, g);
      osc.start(at); osc.stop(at + 0.18);
    }

    function schedSnare(ac, at, gainPeak = 0.16) {
      const dest = _activeBgmDest();
      if (!dest || !noiseBuf) return;
      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      const hp = ac.createBiquadFilter();
      hp.type = "bandpass";
      hp.frequency.setValueAtTime(1750, at);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(gainPeak, at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.11);
      src.connect(hp); hp.connect(g); g.connect(dest);
      _dc(src, hp, g);
      src.start(at); src.stop(at + 0.13);
    }

    function schedHat(ac, at, open = false, gainPeak = 0.07) {
      const dest = _activeBgmDest();
      if (!dest || !noiseBuf) return;
      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      const hp = ac.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(6800, at);
      const g = ac.createGain();
      const dur = open ? 0.12 : 0.04;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(gainPeak, at + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      src.connect(hp); hp.connect(g); g.connect(dest);
      _dc(src, hp, g);
      src.start(at); src.stop(at + dur + 0.02);
    }

    function playHitSfx(kind, lane) {
      if (!_saAudioCtx || !sfxGain) return;
      const now = _saAudioCtx.currentTime;
      const osc = _saAudioCtx.createOscillator();
      const g = _saAudioCtx.createGain();
      if (kind === "perfect") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(LANE_FREQS[lane] * 1.5, now);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.14, now + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
      } else if (kind === "great") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(LANE_FREQS[lane], now);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.11, now + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
      } else {
        osc.type = "sine";
        osc.frequency.setValueAtTime(185, now);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.06, now + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
      }
      osc.connect(g); g.connect(sfxGain);
      _dc(osc, g);
      osc.start(now); osc.stop(now + 0.09);
    }

    function scheduleMusicStep(ac, tr, stepIdx, at) {
      const stepSec = 60 / tr.bpm / 2; // 1 eighth note
      const cycleSteps = tr.totalSteps || (tr.lead && tr.lead.length) || 64;
      const modStep = stepIdx % cycleSteps;
      const bar = Math.floor(modStep / 8); // 0..15 (composed) or 0..7 (built-in)
      const inBar = modStep % 8; // 0..7
      const chord = tr.chords[bar % tr.chords.length];
      const bassMidi = tr.bass[bar % tr.bass.length];

      // Built-in 3 original synth tracks (100% preserved)
      const leadMidi = tr.lead[modStep];
      if (leadMidi) {
        const nextRest = tr.lead[(modStep + 1) % cycleSteps] === 0;
        const noteDur = nextRest ? stepSec * 1.88 : stepSec * 0.94;
        if (leadInstId && leadInstId !== "auto" && GCV.schedLeadInstrumentNote) {
          GCV.schedLeadInstrumentNote(ac, _activeBgmDest(), at, leadMidi, noteDur, leadInstId);
        } else {
          schedLead(ac, at, leadMidi, noteDur, tr);
        }
      }

      // 2. Chord arpeggio
      const arpNote = chord[inBar % chord.length] + (inBar >= 4 ? 12 : 0);
      if (tr.id === "waltz") {
        if (inBar % 2 === 0 || inBar === 5) schedArp(ac, at, arpNote, stepSec * 1.4, tr);
      } else {
        schedArp(ac, at, arpNote, stepSec * 0.78, tr);
      }

      // 3. Bassline
      if (tr.id === "waltz") {
        if (inBar === 0 || inBar === 4) schedBass(ac, at, bassMidi, stepSec * 3.2, false);
      } else if (tr.id === "cyber") {
        // Driving 8th octave synth bass
        schedBass(ac, at, inBar % 2 === 0 ? bassMidi : bassMidi + 12, stepSec * 0.85, true);
      } else {
        // Galloping boss bass
        if (inBar % 2 === 0 || inBar === 3 || inBar === 7) {
          schedBass(ac, at, inBar === 3 || inBar === 7 ? bassMidi + 7 : bassMidi, stepSec * 0.82, true);
        }
      }

      // 4. Drum groove
      if (tr.drumStyle === "soft") {
        if (inBar === 0 || inBar === 4) schedKick(ac, at, 0.22);
        if (inBar === 2 || inBar === 6) schedSnare(ac, at, 0.085);
        if (inBar % 2 === 0) schedHat(ac, at, false, 0.04);
      } else if (tr.drumStyle === "cyber") {
        if (inBar % 2 === 0) schedKick(ac, at, 0.36); // 4-on-the-floor
        if (inBar === 2 || inBar === 6) schedSnare(ac, at, 0.18);
        schedHat(ac, at, inBar === 7, inBar % 2 === 1 ? 0.085 : 0.045);
      } else {
        if (inBar === 0 || inBar === 3 || inBar === 4 || inBar === 6) schedKick(ac, at, 0.36);
        if (inBar === 2 || inBar === 6) schedSnare(ac, at, 0.20);
        schedHat(ac, at, inBar === 0, 0.075);
      }
    }

    function stopScheduler() {
      if (schedTimer) { clearInterval(schedTimer); schedTimer = 0; }
      if (metroTimer) { clearInterval(metroTimer); metroTimer = 0; }
      stopPreviewMetro();
      if (activeAudioSrc) {
        try { activeAudioSrc.stop(); activeAudioSrc.disconnect(); } catch { }
        activeAudioSrc = null;
      }
      if (runBgmGain) {
        const dying = runBgmGain;
        runBgmGain = null;
        try {
          if (_saAudioCtx) {
            const tNow = _saAudioCtx.currentTime;
            dying.gain.cancelScheduledValues(tNow);
            dying.gain.setValueAtTime(Math.max(0.0001, dying.gain.value), tNow);
            dying.gain.exponentialRampToValueAtTime(0.0001, tNow + 0.015);
            setTimeout(() => { try { dying.disconnect(); } catch { } }, 28);
          } else {
            dying.disconnect();
          }
        } catch {
          try { dying.disconnect(); } catch { }
        }
      }
      pausedByHidden = false;
      setEqPlaying(false);
    }

    function runAudioScheduler() {
      if (!started || finished || !_saAudioCtx || document.hidden || _saAudioCtx.state !== "running") return;
      const tr = TRACKS[trackIdx];
      const beatSec = 60 / tr.bpm;
      const stepSec = beatSec / 2;
      const lookahead = 0.14;
      const now = _saAudioCtx.currentTime;
      const dest = _activeBgmDest();

      // Schedule 4-beat count-in clicks before bar 0
      while (nextCountInBeat < 4) {
        const at = songStartAudioTime - (4 - nextCountInBeat) * beatSec;
        if (at > now + lookahead) break;
        if (at >= now - 0.04 && dest) {
          const tAt = Math.max(now, at);
          schedHat(_saAudioCtx, tAt, nextCountInBeat === 3, 0.11);
          const osc = _saAudioCtx.createOscillator();
          const g = _saAudioCtx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(nextCountInBeat === 3 ? 1046.5 : 698.46, tAt);
          g.gain.setValueAtTime(0.0001, tAt);
          g.gain.linearRampToValueAtTime(0.10, tAt + 0.005);
          g.gain.exponentialRampToValueAtTime(0.0001, tAt + 0.06);
          osc.connect(g); g.connect(dest);
          _dc(osc, g);
          osc.start(tAt); osc.stop(tAt + 0.08);
        }
        nextCountInBeat += 1;
      }

      // Schedule musical 8th-note steps locked to AudioContext clock
      const maxSteps = Math.floor((tr.duration - 0.6) / stepSec);
      while (nextStepIdx < maxSteps) {
        const at = songStartAudioTime + nextStepIdx * stepSec;
        if (at > now + lookahead) break;
        if (at >= now - 0.05) {
          scheduleMusicStep(_saAudioCtx, tr, nextStepIdx, Math.max(now, at));
        }
        nextStepIdx += 1;
      }
    }

    function computeRhythmAccuracy() {
      const total = hits.max + hits.perfect + hits.great + hits.good + hits.bad + hits.miss;
      if (!total) return 100.0;
      const weighted = hits.max * 300 + hits.perfect * 300 + hits.great * 200 + hits.good * 100 + hits.bad * 50;
      return (weighted / (total * 300)) * 100;
    }

    function updateHud() {
      const s = document.getElementById("saRhScore");
      const c = document.getElementById("saRhCombo");
      const a = document.getElementById("saRhAcc");
      const f = document.getElementById("saRhFever");
      const b = document.getElementById("saRhBest");
      if (s) s.textContent = String(score);
      if (c) c.textContent = String(combo);
      if (a) a.textContent = `${computeRhythmAccuracy().toFixed(1)}%`;
      if (f) f.textContent = fever >= 100 ? "MAX ×2!" : `${Math.round(fever)}%`;
      if (b) b.textContent = String(best);
    }

    function generateChart(tr, diffKey = "normal") {
      // Build strictly beat-locked note chart (with Hold/LN for singing sustained notes!)
      const stepSec = 60 / tr.bpm / 2;
      const cycleSteps = tr.totalSteps || (tr.lead && tr.lead.length) || 64;
      const out = [];
      const totalSteps = Math.floor((tr.duration - 1.2) / stepSec);
      let prevLane = 1;
      let prevMidi = 78;
      const laneBusyUntil = [-9, -9, -9, -9];
      const laneGap = diffKey === "easy" ? 0.34 : (diffKey === "hard" ? 0.14 : 0.22);

      for (let i = 0; i < totalSteps; i++) {
        const modStep = i % cycleSteps;
        const midi = tr.lead[modStep];
        const onBeat = i % 2 === 0;
        const onBarDown = modStep % 8 === 0;
        const isChorus = cycleSteps >= 128 && modStep >= 64;
        if (!midi) continue;
        // Easy: strict quarter beats only (zero awkward offbeat skips!)
        if (diffKey === "easy" && !onBeat) continue;
        // Normal: quarter beats + lyrical phrase-turn 8ths
        if (diffKey === "normal" && !onBeat && tr.id === "waltz" && modStep % 8 !== 7 && modStep % 8 !== 3) continue;

        const t = i * stepSec;
        let lane = prevLane;
        if (midi > prevMidi + 2) lane = Math.min(3, prevLane + 1);
        else if (midi < prevMidi - 2) lane = Math.max(0, prevLane - 1);
        else if (midi !== prevMidi) lane = (prevLane + (midi > prevMidi ? 1 : 3)) % LANES;
        else lane = (prevLane + (i % 4 === 0 ? 1 : 2)) % LANES;

        if (t < laneBusyUntil[lane]) {
          for (let tries = 1; tries <= 4; tries++) {
            const alt = (lane + tries) % LANES;
            if (t >= laneBusyUntil[alt]) { lane = alt; break; }
          }
        }

        const noteObj = { lane, time: Number(t.toFixed(4)), div: onBeat ? 4 : 8, judged: false };
        out.push(noteObj);

        prevLane = lane;
        prevMidi = midi;
        laneBusyUntil[lane] = t + laneGap;

        // Clean 2-note chord hit on strong bar downbeats / Chorus accents
        if ((diffKey === "hard" && onBarDown) || (diffKey === "normal" && ((isChorus && onBarDown) || (modStep % 16 === 0 && tr.id !== "waltz")))) {
          const pair = (lane + 2) % LANES;
          if (t >= laneBusyUntil[pair]) {
            out.push({ lane: pair, time: Number(t.toFixed(4)), div: 4, judged: false });
            laneBusyUntil[pair] = t + laneGap;
          }
        }
      }
      return out;
    }

    function getSongElapsed() {
      if (!_saAudioCtx) return 0;
      const hwLat = Math.max(0, Math.min(0.12, Number(_saAudioCtx.outputLatency || _saAudioCtx.baseLatency || 0)));
      return _saAudioCtx.currentTime - songStartAudioTime - hwLat - (audioOffsetMs / 1000);
    }

    function startPureScoreScheduler(ac, pScore) {
      activePureScore = pScore;
      const bpm = Math.max(58, Math.min(210, pScore.bpm || 120));
      const beatSec = 60 / bpm;
      const isPolyMidi = Boolean(pScore.is_poly_midi && Array.isArray(pScore.midi_events) && pScore.midi_events.length && GCV.schedMidiEvent);
      const isV3Score = Boolean(pScore.schema === "v3_score" && Array.isArray(pScore.lead_events) && GCV.schedV3BackingBar);
      let countInBeat = 0;

      if (isV3Score) {
        // Unified Stereo Multi-Track v3 Scheduler (Local Liberated Composer v3 + AI Inspiration Composer + Saved Library!)
        if (runBgmGain && synthFxSend) {
          try { runBgmGain.connect(synthFxSend); } catch { }
        }
        const bars = pScore.chord_bars || [];
        const leadEvs = pScore.lead_events || [];
        const counterEvs = pScore.counter_events || [];
        const instKind = (leadInstId && leadInstId !== "auto") ? leadInstId : (pScore.lead_instrument || "piano");
        const counterInst = pScore.counter_instrument || "musicbox";
        const bCtx = {
          bpm,
          timeSig: pScore.time_sig || "4/4",
          swing: Number(pScore.swing || 0),
          producerKey: pScore.producer_style || producerId,
          padVol: Number(pScore.pad_vol != null ? pScore.pad_vol : 0.044),
        };
        let nextBarIdx = 0, nextLeadIdx = 0, nextCounterIdx = 0;

        const tickV3 = () => {
          if (!started || finished || !_saAudioCtx || document.hidden || _saAudioCtx.state !== "running") return;
          const dest = _activeBgmDest();
          if (!dest) return;
          const now = _saAudioCtx.currentTime;
          const lookahead = 0.24;

          while (countInBeat < 4) {
            const at = songStartAudioTime - (4 - countInBeat) * beatSec;
            if (at > now + lookahead) break;
            if (at >= now - 0.04) schedHat(_saAudioCtx, Math.max(now, at), countInBeat === 3, 0.10);
            countInBeat += 1;
          }

          while (nextBarIdx < bars.length) {
            const bObj = bars[nextBarIdx];
            const at = songStartAudioTime + (bObj.t || 0);
            if (at > now + lookahead) break;
            if (at >= now - 0.08) {
              GCV.schedV3BackingBar(_saAudioCtx, dest, noiseBuf, Math.max(now, at), bObj, bCtx);
            }
            nextBarIdx += 1;
          }

          while (nextLeadIdx < leadEvs.length) {
            const ev = leadEvs[nextLeadIdx];
            const at = songStartAudioTime + ev.t;
            if (at > now + lookahead) break;
            if (at >= now - 0.05 && GCV.schedLeadInstrumentNote) {
              GCV.schedLeadInstrumentNote(_saAudioCtx, dest, Math.max(now, at), ev.midi, Math.max(0.08, ev.dur), instKind, ev.vel || 0.88, 0);
            }
            nextLeadIdx += 1;
          }

          while (nextCounterIdx < counterEvs.length) {
            const ev = counterEvs[nextCounterIdx];
            const at = songStartAudioTime + ev.t;
            if (at > now + lookahead) break;
            if (at >= now - 0.05 && GCV.schedLeadInstrumentNote) {
              GCV.schedLeadInstrumentNote(_saAudioCtx, dest, Math.max(now, at), ev.midi, Math.max(0.08, ev.dur), ev.inst || counterInst, ev.vel || 0.52, 0.34);
            }
            nextCounterIdx += 1;
          }
        };
        tickV3();
        schedTimer = setInterval(tickV3, 25);
        return;
      }

      if (isPolyMidi) {
        // True Full-Polyphony Multi-Track MIDI Scheduler (original instruments + original Channel 9 drums + exact tempo map!)
        const events = pScore.midi_events;
        const gainScale = Number(pScore.poly_gain_scale || 0.72);
        const overrideInst = leadInstId || "auto";
        let nextEvIdx = 0;

        const tickPoly = () => {
          if (!started || finished || !_saAudioCtx || document.hidden || _saAudioCtx.state !== "running") return;
          const dest = _activeBgmDest();
          if (!dest) return;
          const now = _saAudioCtx.currentTime;
          const lookahead = 0.22;

          // 4-beat count-in clicks
          while (countInBeat < 4) {
            const at = songStartAudioTime - (4 - countInBeat) * beatSec;
            if (at > now + lookahead) break;
            if (at >= now - 0.04) {
              schedHat(_saAudioCtx, Math.max(now, at), countInBeat === 3, 0.10);
            }
            countInBeat += 1;
          }

          // Schedule all polyphonic MIDI note & drum events at exact original timestamps
          let burst = 0;
          while (nextEvIdx < events.length) {
            const ev = events[nextEvIdx];
            const at = songStartAudioTime + ev.t;
            if (at > now + lookahead) break;
            if (at >= now - 0.06 && burst < 48) {
              GCV.schedMidiEvent(_saAudioCtx, dest, noiseBuf, Math.max(now, at), ev, {
                gainScale,
                overrideInst,
              });
              burst += 1;
            }
            nextEvIdx += 1;
          }
        };
        tickPoly();
        schedTimer = setInterval(tickPoly, 25);
        return;
      }

      const vNotes = pScore.vocal_notes || [];
      const cBars = pScore.chord_bars || [];
      const stepSec = beatSec / 2;
      const instKind = (leadInstId && leadInstId !== "auto") ? leadInstId : (pScore.lead_instrument && pScore.lead_instrument !== "auto" ? pScore.lead_instrument : "piano");
      const activeProd = (pScore.producer_style && PRODUCER_PROFILES[pScore.producer_style]) ? pScore.producer_style : producerId;
      if (runBgmGain && synthFxSend) {
        try { runBgmGain.connect(synthFxSend); } catch { }
      }
      let nextVIdx = 0;
      let nextBackStep = 0;

      const totalBackSteps = Math.max(8, Math.floor((pScore.duration || 40) / stepSec));
      const tick = () => {
        if (!started || finished || !_saAudioCtx || document.hidden || _saAudioCtx.state !== "running") return;
        const dest = _activeBgmDest();
        if (!dest) return;
        const now = _saAudioCtx.currentTime;
        const lookahead = 0.20;

        // 4-beat count-in clicks
        while (countInBeat < 4) {
          const at = songStartAudioTime - (4 - countInBeat) * beatSec;
          if (at > now + lookahead) break;
          if (at >= now - 0.04) {
            schedHat(_saAudioCtx, Math.max(now, at), countInBeat === 3, 0.10);
          }
          countInBeat += 1;
        }

        // Schedule multi-instrument backing arrangement (only for legacy/generated single-track scores)
        if (GCV.schedProducerBackingStep && cBars.length) {
          while (nextBackStep < totalBackSteps) {
            const tRel = nextBackStep * stepSec;
            const at = songStartAudioTime + tRel;
            if (at > now + lookahead) break;
            if (at >= now - 0.05) {
              const barIdx = Math.min(cBars.length - 1, Math.floor(nextBackStep / 8));
              const cb = cBars[barIdx] || cBars[0];
              GCV.schedProducerBackingStep(
                _saAudioCtx, dest, noiseBuf, Math.max(now, at),
                stepSec, nextBackStep % 8, cb.chord, cb.bass, activeProd,
                { section: cb.section === "副歌" ? "chorus" : "verse", isFill: (barIdx % 8) === 7, padVol: 0.042 }
              );
            }
            nextBackStep += 1;
          }
        }

        // Schedule Pure Lead Instrument melody notes
        while (nextVIdx < vNotes.length) {
          const vn = vNotes[nextVIdx];
          const at = songStartAudioTime + vn.time;
          if (at > now + lookahead) break;
          if (at >= now - 0.05 && GCV.schedLeadInstrumentNote) {
            GCV.schedLeadInstrumentNote(
              _saAudioCtx, dest, Math.max(now, at),
              vn.midi, Math.max(0.11, vn.dur), instKind
            );
          }
          nextVIdx += 1;
        }
      };
      tick();
      schedTimer = setInterval(tick, 28);
    }

    async function startTrack() {
      const myPlaySeq = ++playSeq;
      stopScheduler();
      activePureScore = null;
      const ac = await ensureRhythmAudio();
      if (!isMounted || myPlaySeq !== playSeq || !isArcadeOpen() || rt.activeTab !== "rhythm") return;
      if (ac && bgmGain) {
        runBgmGain = ac.createGain();
        runBgmGain.gain.value = 1.0;
        runBgmGain.connect(bgmGain);
      }
      score = 0; combo = 0; maxCombo = 0; fever = 0;
      reportedCombo100 = false;
      hits = { max: 0, perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
      hitErrors = [];
      errSumMs = 0; errCount = 0;
      popups = [];
      sparks = [];
      activeHolds = [null, null, null, null];
      laneDown = [false, false, false, false];
      activePhaseOffset = 0;
      activeBeats = [];
      activeBarPhase = 0;
      activeBarBeats = 4;
      activeSections = [];
      runMinScrollMul = scrollMul;
      noteScanHead = 0;
      stopCalibWizard();
      started = true; finished = false;

      const _cloneChartNotes = (list) => (list || []).map((n) => ({
        ...n,
        judged: false,
        holding: false,
        holdDone: false,
      }));

      const activeSynthTr = sourceMode === "synth" ? TRACKS[trackIdx] : null;
      if (activeSynthTr && activeSynthTr.pureScore && ac) {
        const pScore = activeSynthTr.pureScore;
        const chart = GCV.buildChartFromScore(pScore, difficulty);
        notes = _cloneChartNotes(chart.notes);
        activeBpm = pScore.bpm;
        activeSpeed = chart.speed;
        activePhaseOffset = chart.phaseOffset || 0;
        activeBeats = chart.beats || [];
        activeBarPhase = chart.barPhase || 0;
        activeBarBeats = chart.barBeats || 4;
        activeSections = chart.sections || [];
        activeDuration = pScore.duration;
        const beatSec = 60 / pScore.bpm;
        countInSec = beatSec * 4;
        songStartAudioTime = ac.currentTime + countInSec + 0.06;
        updateNowBar();
        startPureScoreScheduler(ac, pScore);
      } else if ((sourceMode === "library" || sourceMode === "midi" || sourceMode === "search" || sourceMode === "local") && customSong && ac) {
        const usePureEngine = Boolean(customSong.isPureOnly || !customSong.buffer);
        if (usePureEngine) {
          // Pure Instrumental Score Engine (MIDI / v3 Composed / AI Compose / Saved Library)
          const pScore = ensureCustomPureScorePrepared();
          if (pScore && ((pScore.lead_events && pScore.lead_events.length) || (pScore.vocal_notes && pScore.vocal_notes.length) || (pScore.midi_events && pScore.midi_events.length))) {
            const chart = GCV.buildChartFromScore(pScore, difficulty);
            customSong.bpm = pScore.bpm || chart.bpm;
            customSong.noteCount = chart.notes.length;
            notes = _cloneChartNotes(chart.notes);
            activeBpm = pScore.bpm || chart.bpm;
            activeSpeed = chart.speed;
            activePhaseOffset = chart.phaseOffset || 0;
            activeBeats = chart.beats || [];
            activeBarPhase = chart.barPhase || 0;
            activeBarBeats = chart.barBeats || 4;
            activeSections = chart.sections || [];
            activeDuration = pScore.duration || customSong.duration;
            const beatSec = 60 / activeBpm;
            countInSec = beatSec * 4;
            songStartAudioTime = ac.currentTime + countInSec + 0.06;
            updateNowBar();
            startPureScoreScheduler(ac, pScore);
          } else if (customSong.buffer) {
            const chart = customSong.lastChart || await analyzeAudioChartAsync(customSong.buffer, difficulty, customSong.trackKey);
            if (!isMounted || myPlaySeq !== playSeq) return;
            customSong.lastChart = chart;
            notes = _cloneChartNotes(chart.notes); activeBpm = chart.bpm; activeSpeed = chart.speed; activePhaseOffset = chart.phaseOffset || 0; activeDuration = customSong.duration;
            activeBeats = chart.beats || []; activeBarPhase = chart.barPhase || 0; activeSections = chart.sections || [];
            countInSec = 1.5; songStartAudioTime = ac.currentTime + 1.5;
            const src = ac.createBufferSource(); src.buffer = customSong.buffer; src.connect(_activeBgmDest()); src.start(songStartAudioTime);
            activeAudioSrc = src; updateNowBar();
            if (metronomeOn) startLiveMetronomeScheduler();
          }
        } else if (customSong.buffer) {
          // Original Master Audio Mode (🎧 原唱原曲) with WebWorker FFT + DP Beat-Tracked beatmap
          const chart = customSong.lastChart || await analyzeAudioChartAsync(customSong.buffer, difficulty, customSong.trackKey);
          if (!isMounted || myPlaySeq !== playSeq) return;
          customSong.lastChart = chart;
          customSong.bpm = chart.bpm;
          customSong.noteCount = chart.notes.length;
          notes = _cloneChartNotes(chart.notes);
          activeBpm = chart.bpm;
          activeSpeed = chart.speed;
          activePhaseOffset = chart.phaseOffset || 0;
          activeBeats = chart.beats || [];
          activeBarPhase = chart.barPhase || 0;
          activeSections = chart.sections || [];
          activeDuration = customSong.duration;
          const leadIn = 1.5;
          countInSec = leadIn;
          songStartAudioTime = ac.currentTime + leadIn;
          const src = ac.createBufferSource();
          src.buffer = customSong.buffer;
          src.connect(_activeBgmDest());
          src.start(songStartAudioTime);
          activeAudioSrc = src;
          updateNowBar();
          if (metronomeOn) startLiveMetronomeScheduler();
        }
      } else {
        sourceMode = "synth";
        const tr = TRACKS[trackIdx];
        // Route synthesized/composed tracks through the gentle room-echo send for richer studio warmth!
        if (runBgmGain && synthFxSend) {
          try { runBgmGain.connect(synthFxSend); } catch { }
        }
        const diffMul = difficulty === "easy" ? 0.88 : (difficulty === "hard" ? 1.18 : 1.0);
        notes = _cloneChartNotes(generateChart(tr, difficulty));
        activeBpm = tr.bpm;
        activeSpeed = Math.round(tr.speed * diffMul);
        activePhaseOffset = 0;
        activeDuration = tr.duration;
        const beatSec = 60 / tr.bpm;
        countInSec = beatSec * 4;
        songStartAudioTime = (ac ? ac.currentTime : 0) + countInSec + 0.06;
        nextStepIdx = 0;
        nextCountInBeat = 0;
        updateNowBar();
        runAudioScheduler();
        schedTimer = setInterval(runAudioScheduler, 25);
      }

      notes.sort((a, b) => a.time - b.time);
      updateHud();
      setEqPlaying(true);
      const startBtn = document.getElementById("saRhStart");
      const stopBtn = document.getElementById("saRhStop");
      if (startBtn) startBtn.textContent = "↻ 重新演奏";
      if (stopBtn) stopBtn.style.display = "inline-flex";
    }

    function stopTrack() {
      if (started && !finished) {
        if (score > 0) best = saveBestScore("rhythm", score, { flush: true });
        if (maxCombo > 0 && window.gcRecordEvent) window.gcRecordEvent("rhythm_best_combo", maxCombo);
      }
      playSeq += 1;
      stopScheduler();
      started = false;
      finished = false;
      const startBtn = document.getElementById("saRhStart");
      const stopBtn = document.getElementById("saRhStop");
      if (startBtn) startBtn.textContent = "▶ 开始演奏";
      if (stopBtn) stopBtn.style.display = "none";
    }

    /* ---------- Precision 6-Tier Judgment Engine (Earliest-Note + Hold LN) ---------- */
    const JUDGE_WIN = { max: 22, perfect: 48, great: 82, good: 115, bad: 148, earlyMiss: 188 };
    const BEAT_SNAP_COLS = { 4: "#38bdf8", 8: "#f472b6", 16: "#fbbf24", 12: "#c084fc" };
    function getNoteColor(n) {
      if (noteColorMode === "snap" && n && n.div && BEAT_SNAP_COLS[n.div]) {
        return BEAT_SNAP_COLS[n.div];
      }
      return LANE_COLS[n.lane] || "#38bdf8";
    }
    function spawnHitSparks(lane, color, count = 7) {
      const lw = W / LANES;
      const cx = lane * lw + lw / 2;
      for (let i = 0; i < count; i++) {
        const ang = -Math.PI * (0.12 + Math.random() * 0.76);
        const spd = 1.8 + Math.random() * 3.8;
        sparks.push({ x: cx + (Math.random() - 0.5) * (lw * 0.55), y: JUDGE_Y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, color, life: 1.0, r: 2 + Math.random() * 2.2 });
      }
      if (sparks.length > 90) sparks.splice(0, sparks.length - 90);
    }

    function releaseLane(lane) {
      laneDown[lane] = false;
      const btn = stage.querySelector(`.sa-rhythm-key[data-lane="${lane}"]`);
      if (btn) btn.classList.remove("hit");
      const hn = activeHolds[lane];
      if (!hn || hn.holdDone || !started || finished) { activeHolds[lane] = null; return; }
      activeHolds[lane] = null;
      hn.holding = false;
      hn.holdDone = true;
      const elapsed = getSongElapsed();
      const tailErrMs = (elapsed - hn.endTime) * 1000;
      const heldFrac = Math.max(0, Math.min(1, (elapsed - hn.time) / Math.max(0.1, hn.holdDur)));
      const mult = fever >= 100 ? 2 : 1;
      if (tailErrMs >= -160 && tailErrMs <= 190) {
        combo += 1; maxCombo = Math.max(maxCombo, combo);
        fever = Math.min(100, fever + 4);
        score += 180 * mult;
        best = saveBestScore("rhythm", score);
        spawnHitSparks(lane, "#38f9ff", 8);
        popups.push({ text: "HOLD OK", sub: "", color: "#38f9ff", lane, life: 1 });
        playHitSfx("perfect", lane);
      } else if (heldFrac >= 0.45) {
        score += 80 * mult;
        best = saveBestScore("rhythm", score);
        popups.push({ text: "HOLD GOOD", sub: "早松手", color: "#4ade80", lane, life: 1 });
      } else {
        combo = 0;
        hits.miss += 1;
        fever = Math.max(0, fever - 10);
        popups.push({ text: "HOLD BREAK", sub: "", color: "#fb923c", lane, life: 1 });
      }
      updateHud();
    }

    function hitLane(lane) {
      if (calibWizard) { recordCalibTap(); return; }
      laneDown[lane] = true;
      laneFlash[lane] = 1.0;
      const btn = stage.querySelector(`.sa-rhythm-key[data-lane="${lane}"]`);
      if (btn) { btn.classList.add("hit"); setTimeout(() => { if (!laneDown[lane]) btn.classList.remove("hit"); }, 95); }
      if (!started || finished) { playTone(LANE_FREQS[lane], 0.08, "sine", 0.12); return; }
      const elapsed = getSongElapsed();

      // Strict earliest-note rule: ALWAYS judge the EARLIEST unjudged note in this column within [-188ms, +148ms]
      let target = null;
      for (const n of notes) {
        if (n.judged || n.lane !== lane) continue;
        const errMs = (elapsed - n.time) * 1000; // <0 = EARLY/FAST, >0 = LATE/SLOW
        if (errMs < -JUDGE_WIN.earlyMiss) break; // notes are sorted by time; no earlier candidate
        if (errMs <= JUDGE_WIN.bad) {
          target = { note: n, errMs, absMs: Math.abs(errMs) };
          break;
        }
      }
      if (!target) {
        playHitSfx("empty", lane);
        return;
      }

      const { note, errMs, absMs } = target;
      note.judged = true;
      const mult = fever >= 100 ? 2 : 1;
      const dirTag = errMs < -12 ? `FAST ${Math.round(errMs)}ms` : (errMs > 12 ? `SLOW +${Math.round(errMs)}ms` : "");

      const recordErr = (col) => {
        hitErrors.push({ ms: errMs, color: col, life: 1.0 });
        if (hitErrors.length > 48) hitErrors.shift();
        errSumMs += errMs;
        errCount += 1;
      };

      const startHoldIfLN = () => {
        if (note.holdDur > 0 && !note.holdDone) {
          note.holding = true;
          note._lastTickT = elapsed;
          activeHolds[lane] = note;
        }
      };

      if (absMs <= JUDGE_WIN.max) {
        combo += 1; maxCombo = Math.max(maxCombo, combo);
        hits.max += 1;
        fever = Math.min(100, fever + 10);
        score += (320 + Math.min(80, combo * 2)) * mult;
        best = saveBestScore("rhythm", score);
        recordErr("#38f9ff");
        spawnHitSparks(lane, "#38f9ff", 9);
        popups.push({ text: fever >= 100 ? "MAX ×2!" : "MAX 300g", sub: "", color: "#38f9ff", lane, life: 1 });
        playHitSfx("perfect", lane);
        startHoldIfLN();
      } else if (absMs <= JUDGE_WIN.perfect) {
        combo += 1; maxCombo = Math.max(maxCombo, combo);
        hits.perfect += 1;
        fever = Math.min(100, fever + 7);
        score += (300 + Math.min(60, combo * 2)) * mult;
        best = saveBestScore("rhythm", score);
        recordErr("#fde047");
        spawnHitSparks(lane, getNoteColor(note), 7);
        popups.push({ text: "PERFECT", sub: dirTag, color: "#fde047", lane, life: 1 });
        playHitSfx("perfect", lane);
        startHoldIfLN();
      } else if (absMs <= JUDGE_WIN.great) {
        combo += 1; maxCombo = Math.max(maxCombo, combo);
        hits.great += 1;
        fever = Math.min(100, fever + 3);
        score += 200 * mult;
        best = saveBestScore("rhythm", score);
        recordErr("#60a5fa");
        spawnHitSparks(lane, "#60a5fa", 5);
        popups.push({ text: "GREAT", sub: dirTag, color: "#60a5fa", lane, life: 1 });
        playHitSfx("great", lane);
        startHoldIfLN();
      } else if (absMs <= JUDGE_WIN.good) {
        combo += 1; maxCombo = Math.max(maxCombo, combo);
        hits.good += 1;
        fever = Math.min(100, fever + 1);
        score += 100 * mult;
        best = saveBestScore("rhythm", score);
        recordErr("#4ade80");
        popups.push({ text: "GOOD", sub: dirTag, color: "#4ade80", lane, life: 1 });
        playHitSfx("great", lane);
        startHoldIfLN();
      } else if (absMs <= JUDGE_WIN.bad) {
        // 50/BAD preserves combo while reducing accuracy & fever
        combo += 1; maxCombo = Math.max(maxCombo, combo);
        hits.bad += 1;
        fever = Math.max(0, fever - 5);
        score += 50 * mult;
        best = saveBestScore("rhythm", score);
        recordErr("#fb923c");
        popups.push({ text: "BAD 50", sub: dirTag, color: "#fb923c", lane, life: 1 });
        playHitSfx("empty", lane);
        startHoldIfLN();
      } else {
        // Early anti-mash zone (-188ms .. -148ms)
        combo = 0;
        hits.miss += 1;
        fever = Math.max(0, fever - 15);
        if (note.holdDur > 0) note.holdDone = true;
        recordErr("#ef4444");
        popups.push({ text: "MISS", sub: dirTag, color: "#ef4444", lane, life: 1 });
        playHitSfx("empty", lane);
      }
      if (!reportedCombo100 && maxCombo >= 100 && window.gcRecordEvent) {
        reportedCombo100 = true;
        window.gcRecordEvent("rhythm_best_combo", maxCombo);
        setTimeout(refreshArcadeAchPanel, 450);
      }
      updateHud();
    }

    function frame(now) {
      if (!isMounted || !isArcadeOpen() || rt.activeTab !== "rhythm") return;
      rafId = requestAnimationFrame(frame);
      const ts = typeof now === "number" ? now : performance.now();
      const dtScale = lastFrameTs ? Math.max(0.25, Math.min(3.0, (ts - lastFrameTs) / (1000 / 60))) : 1;
      lastFrameTs = ts;
      const beatSec = 60 / Math.max(60, activeBpm || 120);
      const laneW = W / LANES;

      ctx.fillStyle = "#060916";
      ctx.fillRect(0, 0, W, H);

      // Subtle dimmed album cover backdrop when playing a searched song
      if ((sourceMode === "search" || sourceMode === "local") && customSong && customSong.coverImg && customSong.coverImg.complete && customSong.coverImg.naturalWidth > 0) {
        ctx.save();
        ctx.globalAlpha = 0.18;
        const iw = customSong.coverImg.naturalWidth, ih = customSong.coverImg.naturalHeight;
        const scale = Math.max(W / iw, H / ih);
        const dw = iw * scale, dh = ih * scale;
        ctx.drawImage(customSong.coverImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
        ctx.restore();
      }

      // Live real-time 16-bar frequency spectrum visualizer behind the 4 lanes!
      if (started && !finished && analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
        const bars = 16;
        const bw = W / bars;
        ctx.save();
        for (let b = 0; b < bars; b++) {
          const val = (freqData[b] || 0) / 255;
          const bh = val * 105;
          ctx.fillStyle = LANE_COLS[b % LANES];
          ctx.globalAlpha = 0.14 + val * 0.22;
          ctx.fillRect(b * bw + 3, JUDGE_Y - bh, bw - 6, bh);
        }
        ctx.restore();
      }

      const elapsed = started ? getSongElapsed() : 0;
      const effSpeed = activeSpeed * scrollMul;
      if (started && !finished) {
        const beatPhase = ((((elapsed - activePhaseOffset) % beatSec) + beatSec) % beatSec) / beatSec;
        beatPulse = Math.max(0, 1 - beatPhase * 4.5);
      } else {
        beatPulse = 0;
      }

      // Lanes & flashes
      for (let i = 0; i < LANES; i++) {
        ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.025)" : "rgba(255,255,255,0.045)";
        ctx.fillRect(i * laneW, 0, laneW, H);
        if (laneFlash[i] > 0) {
          ctx.fillStyle = LANE_COLS[i];
          ctx.globalAlpha = laneFlash[i] * 0.28;
          ctx.fillRect(i * laneW, 0, laneW, H);
          ctx.globalAlpha = 1;
          laneFlash[i] = Math.max(0, laneFlash[i] - 0.08 * dtScale);
        }
        ctx.strokeStyle = "rgba(148,163,184,0.14)";
        ctx.beginPath(); ctx.moveTo(i * laneW, 0); ctx.lineTo(i * laneW, H); ctx.stroke();
      }

      // Scrolling Measure Barlines & Beat Grid Lines locked to DP-tracked beats[] (or fixed BPM fallback)
      if (started && !finished && beatSec > 0.15) {
        const lookAheadSec = (JUDGE_Y + 30) / Math.max(120, effSpeed);
        ctx.save();
        if (activeBeats.length >= 2) {
          for (let b = 0; b < activeBeats.length; b++) {
            const bt = activeBeats[b];
            if (bt < elapsed - 0.12) continue;
            if (bt > elapsed + lookAheadSec) break;
            const by = JUDGE_Y - (bt - elapsed) * effSpeed;
            if (by < 4 || by > JUDGE_Y + 2) continue;
            const bMod = Math.max(2, activeBarBeats || 4);
            const isBar = (((b - activeBarPhase) % bMod) + bMod) % bMod === 0;
            ctx.strokeStyle = isBar ? "rgba(226,232,240,0.34)" : "rgba(148,163,184,0.10)";
            ctx.lineWidth = isBar ? 1.6 : 1;
            ctx.beginPath(); ctx.moveTo(0, by); ctx.lineTo(W, by); ctx.stroke();
          }
        } else {
          const firstBeat = Math.floor((elapsed - activePhaseOffset - 0.1) / beatSec);
          const lastBeat = Math.ceil((elapsed - activePhaseOffset + lookAheadSec) / beatSec);
          for (let b = firstBeat; b <= lastBeat; b++) {
            const bt = activePhaseOffset + b * beatSec;
            const by = JUDGE_Y - (bt - elapsed) * effSpeed;
            if (by < 4 || by > JUDGE_Y + 2) continue;
            const isBar = ((b % 4) + 4) % 4 === 0;
            ctx.strokeStyle = isBar ? "rgba(226,232,240,0.28)" : "rgba(148,163,184,0.09)";
            ctx.lineWidth = isBar ? 1.5 : 1;
            ctx.beginPath(); ctx.moveTo(0, by); ctx.lineTo(W, by); ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Beat-synced glowing judgment line
      const glowAlpha = (fever >= 100 ? 0.34 : 0.22) + beatPulse * 0.24;
      ctx.fillStyle = fever >= 100 ? `rgba(250,204,21,${glowAlpha})` : `rgba(56,189,248,${glowAlpha})`;
      ctx.fillRect(0, JUDGE_Y - 6 - beatPulse * 2, W, 12 + beatPulse * 4);
      ctx.strokeStyle = fever >= 100 ? "#fde047" : "#38bdf8";
      ctx.lineWidth = 2 + beatPulse * 1.2;
      ctx.beginPath(); ctx.moveTo(0, JUDGE_Y); ctx.lineTo(W, JUDGE_Y); ctx.stroke();
      ctx.lineWidth = 1;

      // Live Hit-Error Bar directly beneath the judgment line (FAST ◄──|──► SLOW)
      if (started && !finished) {
        const barW = 240, barH = 7, barX = (W - barW) / 2, barY = JUDGE_Y + 20;
        const maxSpan = JUDGE_WIN.bad; // +/-148ms
        const drawZone = (ms, col) => {
          const w = (ms / maxSpan) * barW;
          ctx.fillStyle = col;
          ctx.fillRect(W / 2 - w / 2, barY, w, barH);
        };
        ctx.save();
        ctx.globalAlpha = 0.42;
        drawZone(JUDGE_WIN.bad, "#fb923c");
        drawZone(JUDGE_WIN.good, "#4ade80");
        drawZone(JUDGE_WIN.great, "#60a5fa");
        drawZone(JUDGE_WIN.perfect, "#fde047");
        drawZone(JUDGE_WIN.max, "#38f9ff");
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(W / 2 - 1, barY - 4, 2, barH + 8);
        // Individual hit ticks
        for (const he of hitErrors) {
          const clamped = Math.max(-maxSpan, Math.min(maxSpan, he.ms));
          const tx = W / 2 + (clamped / maxSpan) * (barW / 2);
          ctx.globalAlpha = Math.max(0.18, he.life);
          ctx.fillStyle = he.color;
          ctx.fillRect(tx - 1, barY - 5, 2.2, barH + 10);
          he.life = Math.max(0.18, he.life - 0.005 * dtScale);
        }
        // Moving average error marker + labels
        if (errCount > 0) {
          const avg = Math.max(-maxSpan, Math.min(maxSpan, errSumMs / errCount));
          const ax = W / 2 + (avg / maxSpan) * (barW / 2);
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.moveTo(ax, barY - 4);
          ctx.lineTo(ax - 4, barY - 9);
          ctx.lineTo(ax + 4, barY - 9);
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = 0.65;
        ctx.fillStyle = "#94a3b8";
        ctx.font = "700 9.5px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText("FAST", barX - 6, barY + 6);
        ctx.textAlign = "left";
        ctx.fillText("SLOW", barX + barW + 6, barY + 6);
        ctx.restore();
      }

      if (started && !finished) {
        // Time progress bar
        ctx.fillStyle = activePureScore ? "#c084fc" : "#f472b6";
        ctx.fillRect(0, 0, W * Math.max(0, Math.min(1, elapsed / Math.max(1, activeDuration))), 4);

        // Live Pure-Instrumental / Poly-MIDI / v3 Composed Section Banner
        if (activePureScore && elapsed >= 0) {
          const isV3 = activePureScore.schema === "v3_score";
          const effInstKey = (leadInstId && leadInstId !== "auto") ? leadInstId : (activePureScore.lead_instrument || "auto");
          const instInfo = LEAD_INST_PROFILES[effInstKey] || LEAD_INST_PROFILES.auto;
          const isPoly = Boolean(activePureScore.is_poly_midi && activePureScore.midi_events && activePureScore.midi_events.length);
          let bannerText = "";
          let accentCol = "#c084fc";
          if (isV3) {
            const curSecObj = activeSections.find((s) => elapsed >= s.t0 && elapsed < s.t1);
            const secLbl = (curSecObj && curSecObj.label) || "VERSE · 主歌";
            const meterTxt = activePureScore.time_sig && activePureScore.time_sig !== "4/4"
              ? activePureScore.time_sig
              : (activePureScore.swing > 0.08 ? "Swing" : "4/4");
            const isAi = activePureScore.source_kind === "ai_arrange";
            bannerText = `${isAi ? "✨ " : ""}${secLbl} · ${meterTxt} · ${instInfo.short}`;
            accentCol = (curSecObj && curSecObj.kind === "chorus") ? "#f472b6" : (curSecObj && curSecObj.kind === "bridge" ? "#fbbf24" : (isAi ? "#e879f9" : "#38bdf8"));
          } else {
            let activeSec = "";
            if (!isPoly && activePureScore.vocal_notes && activePureScore.vocal_notes.length) {
              const vlist = activePureScore.vocal_notes;
              let curIdx = -1;
              for (let vi = 0; vi < vlist.length; vi++) {
                const vn = vlist[vi];
                if (elapsed >= vn.time && elapsed <= vn.time + vn.dur + 0.08) { curIdx = vi; break; }
                if (vn.time > elapsed) { curIdx = Math.max(0, vi - 1); break; }
              }
              const curVn = curIdx >= 0 ? vlist[curIdx] : null;
              if (curVn) activeSec = curVn.section || "";
            }
            const secPrefix = activeSec ? `[${activeSec}] ` : "";
            bannerText = isPoly
              ? (leadInstId === "auto"
                ? `🎼 全音轨复调 MIDI（${activePureScore.track_count || 1} 声部${activePureScore.drum_count ? " · 含原版鼓组" : ""}）♪`
                : `${instInfo.name} · 全音轨复调重演（${activePureScore.track_count || 1} 声部）♪`)
              : `${instInfo.name} · ${secPrefix}纯器乐演奏 ♪`;
            accentCol = isPoly ? "#38bdf8" : "#c084fc";
          }
          ctx.save();
          ctx.fillStyle = "rgba(6, 13, 28, 0.78)";
          ctx.strokeStyle = accentCol;
          ctx.lineWidth = 1.25;
          const bwPill = Math.min(W - 20, Math.max(190, bannerText.length * 9.5 + 30));
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(W / 2 - bwPill / 2, 7, bwPill, 22, 11) : ctx.fillRect(W / 2 - bwPill / 2, 7, bwPill, 22);
          ctx.fill(); ctx.stroke();
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillStyle = accentCol;
          ctx.font = "800 11px 'Microsoft YaHei', sans-serif";
          ctx.fillText(bannerText, W / 2, 18.5);
          ctx.restore();
        }

        // Count-in indicator ("READY · 3 · 2 · 1")
        if (elapsed < 0) {
          const beatsLeft = Math.ceil(-elapsed / beatSec);
          const lbl = beatsLeft >= 4 ? "READY" : String(Math.max(1, beatsLeft));
          ctx.save();
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "#fde047";
          ctx.font = "900 44px 'Microsoft YaHei', sans-serif";
          ctx.globalAlpha = 0.85;
          ctx.fillText(lbl, W / 2, H / 2 - 20);
          ctx.restore();
        }

        // Live Section Energy Tag for DSP Audio Tracks (INTRO / VERSE / CHORUS 🔥)
        if (!activePureScore && activeSections.length && elapsed >= 0) {
          const curSecObj = activeSections.find((s) => elapsed >= s.t0 && elapsed < s.t1);
          if (curSecObj) {
            const SEC_STYLE = {
              intro: { txt: "前奏", col: "#94a3b8" },
              quiet: { txt: "抒情段", col: "#67e8f9" },
              verse: { txt: "主歌", col: "#38bdf8" },
              chorus: { txt: "副歌 🔥", col: "#f472b6" },
            };
            const st = SEC_STYLE[curSecObj.kind] || SEC_STYLE.verse;
            ctx.save();
            ctx.fillStyle = "rgba(6, 13, 28, 0.72)";
            ctx.strokeStyle = st.col;
            ctx.lineWidth = 1.1;
            const pw = 122, ph = 20, px = (W - pw) / 2, py = 7;
            ctx.beginPath();
            ctx.roundRect ? ctx.roundRect(px, py, pw, ph, 10) : ctx.fillRect(px, py, pw, ph);
            ctx.fill(); ctx.stroke();
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillStyle = st.col;
            ctx.font = "800 10.5px 'Microsoft YaHei', sans-serif";
            ctx.fillText(st.txt, W / 2, py + ph / 2 + 0.5);
            ctx.restore();
          }
        }

        // Update active Hold Notes (continuous sparks + auto-complete at tail)
        for (let l = 0; l < LANES; l++) {
          const hn = activeHolds[l];
          if (!hn || hn.holdDone) continue;
          laneFlash[l] = Math.max(laneFlash[l], 0.55);
          if (elapsed - (hn._lastTickT || hn.time) >= 0.13) {
            hn._lastTickT = elapsed;
            score += 20 * (fever >= 100 ? 2 : 1);
            spawnHitSparks(l, getNoteColor(hn), 2);
            updateHud();
          }
          if (elapsed >= hn.endTime + 0.04) {
            hn.holding = false;
            hn.holdDone = true;
            activeHolds[l] = null;
            combo += 1; maxCombo = Math.max(maxCombo, combo);
            fever = Math.min(100, fever + 5);
            score += 200 * (fever >= 100 ? 2 : 1);
            best = saveBestScore("rhythm", score);
            spawnHitSparks(l, "#38f9ff", 10);
            popups.push({ text: "MAX HOLD", sub: "", color: "#38f9ff", lane: l, life: 1 });
            playHitSfx("perfect", l);
            updateHud();
          }
        }

        // Advance moving head pointer past completely finished notes to avoid full-array O(N) scans every frame
        while (noteScanHead < notes.length) {
          const hn0 = notes[noteScanHead];
          const isLN0 = hn0.holdDur > 0;
          if (hn0.judged && (!isLN0 || !hn0.holding || hn0.holdDone)) noteScanHead += 1;
          else break;
        }
        for (let ni = noteScanHead; ni < notes.length; ni++) {
          const n = notes[ni];
          const isLN = n.holdDur > 0;
          if (n.judged && (!isLN || !n.holding || n.holdDone)) continue;
          const dt = n.time - elapsed;
          if (!n.holding && dt * effSpeed > JUDGE_Y + 48) break;
          if (!n.judged && dt < -(JUDGE_WIN.bad / 1000)) {
            n.judged = true;
            if (isLN) n.holdDone = true;
            combo = 0;
            fever = Math.max(0, fever - 18);
            hits.miss += 1;
            popups.push({ text: "MISS", sub: "", color: "#ef4444", lane: n.lane, life: 1 });
            updateHud();
            continue;
          }
          const ny = n.holding ? JUDGE_Y : (JUDGE_Y - dt * effSpeed);
          const tailY = isLN ? (JUDGE_Y - (n.endTime - elapsed) * effSpeed) : ny;
          if (isLN) {
            if (tailY > H + 20 || ny < -24) continue;
          } else {
            if (ny < -24 || ny > H + 20) continue;
          }
          const col = getNoteColor(n);
          const nx = n.lane * laneW;

          // Draw Hold / Long Note Ribbon Body + Tail Cap
          if (isLN) {
            const topY = Math.max(-10, tailY);
            const botY = Math.min(H + 10, ny);
            const bodyH = Math.max(0, botY - topY);
            if (bodyH > 2) {
              ctx.save();
              ctx.fillStyle = col;
              ctx.globalAlpha = n.holding ? 0.56 : 0.34;
              ctx.beginPath();
              ctx.roundRect ? ctx.roundRect(nx + 22, topY, laneW - 44, bodyH, 7) : ctx.fillRect(nx + 22, topY, laneW - 44, bodyH);
              ctx.fill();
              // Glowing inner spine while held
              ctx.fillStyle = "#ffffff";
              ctx.globalAlpha = n.holding ? 0.72 : 0.25;
              ctx.fillRect(nx + laneW / 2 - 3, topY + 3, 6, Math.max(0, bodyH - 6));
              // Tail cap bar
              ctx.globalAlpha = 0.92;
              ctx.fillStyle = col;
              ctx.beginPath();
              ctx.roundRect ? ctx.roundRect(nx + 18, topY - 5, laneW - 36, 10, 5) : ctx.fillRect(nx + 18, topY - 5, laneW - 36, 10);
              ctx.fill();
              ctx.restore();
            }
          }

          // Note Head Bar (with crisp white crest + subtle beat-snap outline)
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(nx + 10, ny - 9, laneW - 20, 18, 7) : ctx.fillRect(nx + 10, ny - 9, laneW - 20, 18);
          ctx.fill();
          ctx.fillStyle = "rgba(255,255,255,0.72)";
          ctx.fillRect(nx + 16, ny - 5, laneW - 32, 4);
        }

        // Hit & Hold Spark Particles
        for (let si = sparks.length - 1; si >= 0; si--) {
          const sp = sparks[si];
          sp.x += sp.vx * dtScale;
          sp.y += sp.vy * dtScale;
          sp.vy += 0.14 * dtScale;
          sp.life -= 0.055 * dtScale;
          if (sp.life <= 0) { sparks.splice(si, 1); continue; }
          ctx.save();
          ctx.globalAlpha = sp.life;
          ctx.fillStyle = sp.color;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, sp.r * sp.life, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        if (elapsed >= activeDuration) {
          finished = true;
          stopScheduler();
          // Flush any trailing unjudged notes past song end as misses so accuracy & 0-MISS checks are exact
          for (const n of notes) {
            if (!n.judged && n.time <= elapsed) {
              n.judged = true;
              hits.miss += 1;
              combo = 0;
            }
          }
          const stopBtn = document.getElementById("saRhStop");
          if (stopBtn) stopBtn.style.display = "none";
          best = saveBestScore("rhythm", score, { flush: true });
          // Evaluate & persist Rhythm Game achievements across ALL play paths
          const totalJudged = hits.max + hits.perfect + hits.great + hits.good + hits.bad + hits.miss;
          const hasNotes = notes.length > 0 && totalJudged > 0;
          const finAcc = hasNotes ? computeRhythmAccuracy() : 0;
          const isLocalMidi = Boolean(
            sourceMode === "local" && (activePureScore || (customSong && (customSong.isPureOnly || !customSong.buffer)))
          );
          const isInstrumentalRun = Boolean(
            sourceMode === "synth"
            || sourceMode === "midi"
            || sourceMode === "library"
            || isLocalMidi
            || activePureScore
          );
          const scoreKind = (activePureScore && activePureScore.source_kind)
            || (customSong && customSong.pureScore && customSong.pureScore.source_kind)
            || "";
          const isFullScoreRun = Boolean(
            sourceMode === "midi"
            || sourceMode === "local"
            || scoreKind === "midi"
            || (scoreKind === "audio_pure" && activeDuration >= 55)
          );
          if (activeLibraryTrackId) {
            api(`/api/arcade/music/library/${activeLibraryTrackId}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ play_inc: 1, best_score: score }),
            }).then(() => refreshMusicLibrary()).catch(() => { });
          }
          if (window.gcRecordEvent && hasNotes) {
            window.gcRecordEvent("rhythm_clears", 1);
            if (maxCombo > 0) window.gcRecordEvent("rhythm_best_combo", maxCombo);
            if (isInstrumentalRun) {
              window.gcRecordEvent("rhythm_vocal_clears", 1);
              try {
                const rawInst = JSON.parse(localStorage.getItem("gc_sa_rh_instruments") || "[]");
                const used = new Set(Array.isArray(rawInst) ? rawInst : []);
                const effInst = (leadInstId && leadInstId !== "auto")
                  ? leadInstId
                  : ((activePureScore && activePureScore.lead_instrument) || "auto");
                used.add(effInst);
                localStorage.setItem("gc_sa_rh_instruments", JSON.stringify([...used]));
                window.gcRecordEvent("rhythm_producers_count", used.size);
              } catch {
                window.gcRecordEvent("rhythm_producers_count", 1);
              }
            }
            if (isFullScoreRun) window.gcRecordEvent("rhythm_full_clears", 1);
            if (hits.miss === 0 && notes.length >= 40) window.gcRecordEvent("rhythm_fc_clears", 1);
            if (difficulty === "hard" && finAcc >= 85) window.gcRecordEvent("rhythm_hard_clears", 1);
            if (difficulty === "hard" && runMinScrollMul >= 1.799 && finAcc >= 80) window.gcRecordEvent("rhythm_hard_hispeed", 1);
            if (difficulty === "hard" && finAcc >= 95 && hits.miss === 0) window.gcRecordEvent("rhythm_hard_s", 1);
            if (difficulty === "hard" && finAcc >= 99 && hits.miss === 0) window.gcRecordEvent("rhythm_hard_ss", 1);
          }
          setTimeout(refreshArcadeAchPanel, 450);
          updateHud();
          playTone(784, 0.12, "triangle", 0.16);
          setTimeout(() => playTone(1046.5, 0.24, "triangle", 0.16), 130);
        }
      }

      // Popups (with FAST / SLOW ms micro-readout)
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (let i = popups.length - 1; i >= 0; i--) {
        const p = popups[i];
        const px = p.lane * laneW + laneW / 2;
        const py = JUDGE_Y - 38 - (1 - p.life) * 28;
        ctx.globalAlpha = p.life;
        ctx.fillStyle = p.color;
        ctx.font = "900 15.5px 'Microsoft YaHei', sans-serif";
        ctx.fillText(p.text, px, py);
        if (p.sub) {
          ctx.font = "700 10.5px 'Microsoft YaHei', sans-serif";
          ctx.fillStyle = p.sub.startsWith("FAST") ? "#67e8f9" : "#fda4af";
          ctx.fillText(p.sub, px, py + 14);
        }
        ctx.globalAlpha = 1;
        p.life -= 0.04 * dtScale;
        if (p.life <= 0) popups.splice(i, 1);
      }

      if (!started || finished) {
        ctx.fillStyle = "rgba(6,9,22,0.82)";
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = "#ffffff";
        ctx.font = "900 24px 'Microsoft YaHei', sans-serif";
        if (calibWizard && _saAudioCtx) {
          const rel = _saAudioCtx.currentTime - calibWizard.startT;
          const beatNum = Math.floor(rel / calibWizard.beatSec);
          const frac = ((rel % calibWizard.beatSec) + calibWizard.beatSec) % calibWizard.beatSec / calibWizard.beatSec;
          const pulseR = 26 + (1 - frac) * 34;
          ctx.save();
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 3;
          ctx.globalAlpha = 0.85;
          ctx.beginPath(); ctx.arc(W / 2, H / 2 - 42, pulseR, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = "#fde047";
          ctx.font = "900 22px 'Microsoft YaHei', sans-serif";
          ctx.fillText(beatNum < 2 ? "预备听拍..." : `跟着敲击！${calibWizard.taps.length} / 8`, W / 2, H / 2 - 42);
          ctx.fillStyle = "#cbd5e1";
          ctx.font = "600 13px 'Microsoft YaHei', sans-serif";
          ctx.fillText("按 空格 或 D/F/J/K 跟着节拍器清脆木鱼声敲 8 下（自动测出本机/蓝牙耳机延迟）", W / 2, H / 2 + 24);
          if (calibWizard.lastErrMs !== null) {
            ctx.fillStyle = "#67e8f9";
            ctx.font = "800 14px 'Microsoft YaHei', sans-serif";
            ctx.fillText(`上一拍偏差：${calibWizard.lastErrMs >= 0 ? "+" : ""}${calibWizard.lastErrMs}ms`, W / 2, H / 2 + 52);
          }
          ctx.restore();
        } else if (decodingMsg) {
          ctx.fillText("🎵 正在分析歌曲节拍...", W / 2, H / 2 - 14);
          ctx.fillStyle = "#38bdf8";
          ctx.font = "600 13px 'Microsoft YaHei', sans-serif";
          ctx.fillText(decodingMsg, W / 2, H / 2 + 20);
        } else if (finished) {
          const acc = computeRhythmAccuracy();
          const rank = acc >= 99 && hits.miss === 0 ? "SS ✦"
            : (acc >= 95 && hits.miss === 0 ? "S ★"
              : (acc >= 90 ? "A" : (acc >= 80 ? "B" : (acc >= 70 ? "C" : "D"))));
          const avgErr = errCount > 0 ? Math.round(errSumMs / errCount) : 0;
          ctx.fillText(`演奏完成！评级 ${rank} · 准确率 ${acc.toFixed(2)}%`, W / 2, H / 2 - 64);
          ctx.fillStyle = "#fde047";
          ctx.font = "900 28px 'Microsoft YaHei', sans-serif";
          ctx.fillText(`${score.toLocaleString()} 分 · MAX COMBO ${maxCombo}`, W / 2, H / 2 - 24);
          ctx.fillStyle = "#cbd5e1";
          ctx.font = "700 12.5px 'Microsoft YaHei', sans-serif";
          ctx.fillText(`MAX ${hits.max} · 300 ${hits.perfect} · 200 ${hits.great} · 100 ${hits.good} · 50 ${hits.bad} · MISS ${hits.miss}`, W / 2, H / 2 + 12);
          ctx.fillStyle = "#94a3b8";
          ctx.font = "600 12px 'Microsoft YaHei', sans-serif";
          ctx.fillText(`手速体检：${avgErr >= 0 ? "+" : ""}${avgErr}ms（${Math.abs(avgErr) <= 10 ? "人形节拍器本器！" : (avgErr > 0 ? "偏晚 SLOW，上方微调 + 延迟或点 🎯 校准" : "抢拍 FAST，上方微调 − 延迟或点 🎯 校准")}）`, W / 2, H / 2 + 38);
          // Mini Early/Late Error Distribution Bar on Results Screen
          if (hitErrors.length >= 3) {
            const hbW = 260, hbX = (W - hbW) / 2, hbY = H / 2 + 64, hbH = 26;
            const bins = new Array(19).fill(0);
            for (const he of hitErrors) {
              const bi = Math.max(0, Math.min(18, Math.floor(((he.ms + 150) / 300) * 19)));
              bins[bi] += 1;
            }
            const mxB = Math.max(1, ...bins);
            ctx.save();
            ctx.fillStyle = "rgba(15,23,42,0.85)";
            ctx.fillRect(hbX - 6, hbY - 4, hbW + 12, hbH + 10);
            for (let i = 0; i < 19; i++) {
              const bh = (bins[i] / mxB) * hbH;
              ctx.fillStyle = Math.abs(i - 9) <= 1 ? "#38f9ff" : (Math.abs(i - 9) <= 3 ? "#fde047" : "#f472b6");
              ctx.fillRect(hbX + i * (hbW / 19) + 1, hbY + hbH - bh, hbW / 19 - 2, bh);
            }
            ctx.fillStyle = "rgba(255,255,255,0.75)";
            ctx.fillRect(W / 2 - 0.5, hbY - 4, 1, hbH + 8);
            ctx.restore();
          }
        } else {
          ctx.fillText("🎵 深夜四轨打歌房", W / 2, H / 2 - 34);
          ctx.fillStyle = "#cbd5e1";
          ctx.font = "600 13px 'Microsoft YaHei', sans-serif";
          ctx.fillText("支持本地歌曲、免费曲谱与灵感创作 ✨", W / 2, H / 2 + 4);
          ctx.fillStyle = "#94a3b8";
          ctx.font = "600 12.5px 'Microsoft YaHei', sans-serif";
          ctx.fillText("左手 D · F，右手 J · K（长条按住至尾端松手）", W / 2, H / 2 + 32);
        }
      }
    }

    const LANE_CODES = ["KeyD", "KeyF", "KeyJ", "KeyK"];
    const onKeyDown = (e) => {
      if (!isArcadeOpen() || rt.activeTab !== "rhythm" || isTypingInField()) return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (calibWizard && (e.code === "Space" || e.key === " ")) { e.preventDefault(); recordCalibTap(); return; }
      let idx = LANE_CODES.indexOf(e.code);
      if (idx < 0) idx = LANE_KEYS.indexOf((e.key || "").toLowerCase());
      if (idx >= 0) { e.preventDefault(); hitLane(idx); }
    };
    const onKeyUp = (e) => {
      if (!isArcadeOpen() || rt.activeTab !== "rhythm") return;
      let idx = LANE_CODES.indexOf(e.code);
      if (idx < 0) idx = LANE_KEYS.indexOf((e.key || "").toLowerCase());
      if (idx >= 0) releaseLane(idx);
    };
    const onBlurRhythm = () => {
      for (let i = 0; i < LANES; i++) if (laneDown[i] || activeHolds[i]) releaseLane(i);
    };
    const onVisChange = () => {
      if (!isMounted || !_saAudioCtx) return;
      if (document.hidden) {
        onBlurRhythm();
        if (started && !finished && _saAudioCtx.state === "running") {
          pausedByHidden = true;
          try { _saAudioCtx.suspend(); } catch { }
        }
      } else {
        lastFrameTs = performance.now();
        if (pausedByHidden && started && !finished && isArcadeOpen() && rt.activeTab === "rhythm") {
          pausedByHidden = false;
          try { _saAudioCtx.resume(); } catch { }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlurRhythm);
    document.addEventListener("visibilitychange", onVisChange);
    addCleanup(() => {
      isMounted = false;
      loadSeq += 1;
      playSeq += 1;
      if (calibDebounceTimer) { clearTimeout(calibDebounceTimer); calibDebounceTimer = 0; }
      stopCalibWizard();
      stopScheduler();
      for (const n of [bgmGain, sfxGain, analyser, compNode, masterGain, synthFxSend, synthDelay, synthDelayFb, synthDelayLp, synthDelayWet]) {
        if (n) { try { n.disconnect(); } catch { } }
      }
      bgmGain = sfxGain = analyser = compNode = masterGain = freqData = noiseBuf = null;
      synthFxSend = synthDelay = synthDelayFb = synthDelayLp = synthDelayWet = null;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlurRhythm);
      document.removeEventListener("visibilitychange", onVisChange);
      cancelAnimationFrame(rafId);
    });

    const togLibBtn = document.getElementById("saRhToggleLib");
    const togVocBtn = document.getElementById("saRhToggleVocal");
    const clsLibBtn = document.getElementById("saRhCloseLib");
    const clsVocBtn = document.getElementById("saRhCloseVocal");
    const saveCurBtn = document.getElementById("saRhSaveCurrentBtn");
    if (togLibBtn) togLibBtn.addEventListener("click", () => setDrawer("library"));
    if (togVocBtn) togVocBtn.addEventListener("click", () => setDrawer("vocal"));
    if (clsLibBtn) clsLibBtn.addEventListener("click", () => setDrawer(""));
    if (clsVocBtn) clsVocBtn.addEventListener("click", () => setDrawer(""));
    if (saveCurBtn) saveCurBtn.addEventListener("click", () => saveCurrentTrackToLibrary());

    const libTabsEl = document.getElementById("saRhLibTabs");
    if (libTabsEl) {
      libTabsEl.querySelectorAll("button[data-ltab]").forEach((b) => {
        b.addEventListener("click", () => switchLibTab(b.dataset.ltab));
      });
    }
    const libSearchInp = document.getElementById("saRhLibSearch");
    if (libSearchInp) libSearchInp.addEventListener("input", (e) => { libFilter = e.target.value || ""; renderLibraryList(); });
    const libFavBtn = document.getElementById("saRhLibFavOnly");
    if (libFavBtn) {
      libFavBtn.addEventListener("click", () => {
        libFavOnly = !libFavOnly;
        libFavBtn.classList.toggle("fav", libFavOnly);
        libFavBtn.textContent = libFavOnly ? "★ 仅看收藏" : "☆ 仅看收藏";
        renderLibraryList();
      });
    }
    const libRefBtn = document.getElementById("saRhLibRefresh");
    if (libRefBtn) libRefBtn.addEventListener("click", () => refreshMusicLibrary());
    const libGoMidiBtn = document.getElementById("saRhLibGoMidi");
    if (libGoMidiBtn) libGoMidiBtn.addEventListener("click", () => switchLibTab("midi"));

    const genStyleSel = document.getElementById("saRhGenStyle");
    if (genStyleSel) {
      genStyleSel.addEventListener("change", (e) => {
        genStyleId = e.target.value || "random";
        try { localStorage.setItem("gc_sa_rhythm_gen_style", genStyleId); } catch { }
        genStyleSel.blur();
      });
    }
    const genBtn = document.getElementById("saRhGenTrack");
    if (genBtn) genBtn.addEventListener("click", () => {
      const fresh = generateRandomAnimeTrack(genStyleId);
      TRACKS.push(fresh);
      trackIdx = TRACKS.length - 1;
      sourceMode = "synth";
      activeLibraryTrackId = null;
      updateLibCountBadges();
      renderBuiltinList();
      renderLibraryList();
      setDrawer("");
      refreshVocalBarLabels();
      updateNowBar();
      startTrack();
      if (typeof toast === "function") {
        toast(`已创作新曲：${fresh.name}，点「💾 存曲库」可永久保留`);
      }
    });

    function syncAiComposeBusyUi(activeTask = null) {
      const btn = document.getElementById("saRhAiGenBtn");
      const stEl = document.getElementById("saRhAiStatus");
      const running = activeTask || (
        window.state && Array.isArray(window.state.bgTasks)
          ? window.state.bgTasks.find((t) => t && t.kind === "arcade_ai_compose" && (t.status === "queued" || t.status === "running"))
          : null
      );
      aiComposing = Boolean(running);
      if (btn) {
        btn.disabled = aiComposing;
        btn.textContent = aiComposing ? "⏳ 后台谱曲中..." : "✨ AI 灵感作曲";
      }
      if (stEl) {
        if (aiComposing) {
          stEl.style.display = "block";
          stEl.style.color = "#c084fc";
          stEl.textContent = "✨ 已在后台谱曲，可在右下角查看进度，期间可先玩其他曲目";
        } else {
          stEl.style.display = "none";
        }
      }
    }

    const onAiComposeTaskDone = async (task) => {
      if (!isMounted) return;
      aiComposing = false;
      const btn = document.getElementById("saRhAiGenBtn");
      const stEl = document.getElementById("saRhAiStatus");
      if (btn) { btn.disabled = false; btn.textContent = "✨ AI 灵感作曲"; }
      await refreshMusicLibrary();
      if (!isMounted) return;
      const trackId = task && task.result && task.result.track_id;
      if (trackId && isArcadeOpen() && rt.activeTab === "rhythm" && (!started || finished)) {
        if (stEl) stEl.style.display = "none";
        await loadLibraryTrack(trackId, true);
      } else if (stEl) {
        stEl.style.display = "block";
        stEl.style.color = "#4ade80";
        const rTitle = (task && task.result && (task.result.raw_title || task.result.title)) || "新曲";
        stEl.textContent = `✓ 《${rTitle}》已创作完成并存入「我的曲库」`;
      }
    };

    const onAiComposeTaskEnd = (task) => {
      if (!isMounted) return;
      aiComposing = false;
      const btn = document.getElementById("saRhAiGenBtn");
      const stEl = document.getElementById("saRhAiStatus");
      if (btn) { btn.disabled = false; btn.textContent = "✨ AI 灵感作曲"; }
      if (stEl) {
        if (task && task.status === "error") {
          stEl.style.display = "block";
          stEl.style.color = "#f87171";
          stEl.textContent = "AI 作曲失败：" + (task.error || task.detail || "请稍后重试");
        } else {
          stEl.style.display = "none";
        }
      }
    };

    window.saOnAiComposeTaskDone = onAiComposeTaskDone;
    window.saOnAiComposeTaskEnd = onAiComposeTaskEnd;
    addCleanup(() => {
      if (window.saOnAiComposeTaskDone === onAiComposeTaskDone) window.saOnAiComposeTaskDone = null;
      if (window.saOnAiComposeTaskEnd === onAiComposeTaskEnd) window.saOnAiComposeTaskEnd = null;
    });

    async function runAiInspirationCompose(promptOverride = null) {
      if (aiComposing) return;
      const inp = document.getElementById("saRhAiPrompt");
      const btn = document.getElementById("saRhAiGenBtn");
      const stEl = document.getElementById("saRhAiStatus");
      const promptTxt = (promptOverride != null ? promptOverride : (inp ? inp.value : "")).trim();
      if (inp && promptOverride != null) inp.value = promptTxt;
      aiComposing = true;
      if (btn) { btn.disabled = true; btn.textContent = "⏳ 正在提交..."; }
      if (stEl) {
        stEl.style.display = "block";
        stEl.style.color = "#c084fc";
        stEl.textContent = "✨ 正在启动 AI 后台谱曲...";
      }
      try {
        const styleLabel = genStyleId && genStyleId !== "random" && GCV.COMPOSE_STYLES && GCV.COMPOSE_STYLES[genStyleId]
          ? GCV.COMPOSE_STYLES[genStyleId].label
          : "";
        const res = await api("/api/arcade/music/ai-compose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: promptTxt, style_hint: styleLabel }),
        });
        if (!isMounted) return;
        if (res && res.task) {
          if (typeof attachSubmittedTask === "function") attachSubmittedTask(res.task, true);
          syncAiComposeBusyUi(res.task);
          return;
        }
        throw new Error("未获取到后台任务信息");
      } catch (e) {
        if (!isMounted) return;
        aiComposing = false;
        if (btn) { btn.disabled = false; btn.textContent = "✨ AI 灵感作曲"; }
        if (stEl) {
          stEl.style.display = "block";
          stEl.style.color = "#f87171";
          stEl.textContent = "AI 作曲失败：" + (e.message || e);
        }
        if (typeof toast === "function") toast("AI 作曲失败：" + (e.message || e), true);
      }
    }

    const aiGenBtn = document.getElementById("saRhAiGenBtn");
    const aiPromptInp = document.getElementById("saRhAiPrompt");
    if (aiGenBtn) aiGenBtn.addEventListener("click", () => runAiInspirationCompose());
    if (aiPromptInp) aiPromptInp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runAiInspirationCompose(); } });
    stage.querySelectorAll(".sa-rh-ai-chip").forEach((c) => {
      c.addEventListener("click", () => runAiInspirationCompose(c.dataset.aip || ""));
    });

    const liSel = document.getElementById("saRhLeadInst");
    if (liSel) liSel.addEventListener("change", (e) => {
      leadInstId = LEAD_INST_PROFILES[e.target.value] ? e.target.value : "auto";
      try { localStorage.setItem("gc_sa_rhythm_midi_inst", leadInstId); } catch { }
      liSel.blur();
      refreshVocalBarLabels();
      updateNowBar();
      if (started && !finished && activePureScore) startTrack();
      else if (!started) previewSelectedInstrument();
    });
    const vPrevBtn = document.getElementById("saRhPreviewVoice");
    if (vPrevBtn) vPrevBtn.addEventListener("click", () => previewSelectedInstrument());
    const diffSel = document.getElementById("saRhDiff");
    if (diffSel) diffSel.addEventListener("change", async (e) => {
      difficulty = e.target.value || "normal";
      try { localStorage.setItem("gc_sa_rhythm_diff", difficulty); } catch { }
      diffSel.blur();
      if (customSong && sourceMode !== "synth") {
        const usePure = Boolean(customSong.isPureOnly || !customSong.buffer);
        if (usePure && customSong.pureScore && GCV.buildChartFromScore) {
          const ch = GCV.buildChartFromScore(customSong.pureScore, difficulty);
          customSong.noteCount = ch.notes.length;
        } else if (customSong.buffer) {
          const mySeq = ++loadSeq;
          decodingMsg = "正在按新难度重新编谱...";
          updateNowBar();
          const ch = await analyzeAudioChartAsync(customSong.buffer, difficulty, customSong.trackKey);
          if (!isMounted || mySeq !== loadSeq) return;
          decodingMsg = "";
          customSong.lastChart = ch;
          customSong.bpm = ch.bpm;
          customSong.noteCount = ch.notes.length;
        }
        updateNowBar();
      }
      if (started && !finished) startTrack();
    });
    const hiSpdSel = document.getElementById("saRhHiSpeed");
    if (hiSpdSel) hiSpdSel.addEventListener("change", (e) => {
      scrollMul = Math.max(0.7, Math.min(2.2, Number(e.target.value || 1.0)));
      runMinScrollMul = Math.min(runMinScrollMul, scrollMul);
      try { localStorage.setItem("gc_sa_rhythm_hispeed", String(scrollMul)); } catch { }
      hiSpdSel.blur();
    });
    const updateOffsetUi = () => {
      const el = document.getElementById("saRhOffVal");
      if (el) el.textContent = `${audioOffsetMs >= 0 ? "+" : ""}${audioOffsetMs}ms`;
      try { localStorage.setItem("gc_sa_rhythm_offset_ms", String(audioOffsetMs)); } catch { }
    };
    const offDec = document.getElementById("saRhOffDec");
    const offInc = document.getElementById("saRhOffInc");
    const offVal = document.getElementById("saRhOffVal");
    const wizBtn = document.getElementById("saRhCalibWiz");
    const colBtn = document.getElementById("saRhColorMode");
    if (offDec) offDec.addEventListener("click", (ev) => { ev.currentTarget.blur(); audioOffsetMs = Math.max(-180, audioOffsetMs - 5); updateOffsetUi(); });
    if (offInc) offInc.addEventListener("click", (ev) => { ev.currentTarget.blur(); audioOffsetMs = Math.min(180, audioOffsetMs + 5); updateOffsetUi(); });
    if (offVal) offVal.addEventListener("click", (ev) => { ev.currentTarget.blur(); audioOffsetMs = 0; updateOffsetUi(); });
    if (wizBtn) wizBtn.addEventListener("click", (ev) => { ev.currentTarget.blur(); startCalibWizard(); });
    if (colBtn) colBtn.addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      noteColorMode = noteColorMode === "snap" ? "lane" : "snap";
      try { localStorage.setItem("gc_sa_rhythm_color_mode", noteColorMode); } catch { }
      colBtn.textContent = noteColorMode === "snap" ? "🎨 拍色" : "🎨 轨色";
    });

    // Per-Track Beat-Grid Calibration Bar Handlers
    const calibBarEl = document.getElementById("saRhCalibBar");
    if (calibBarEl) {
      calibBarEl.querySelectorAll("button[data-bmul]").forEach((b) => {
        b.addEventListener("click", (ev) => {
          ev.currentTarget.blur();
          applyTrackCalibChange({ bpmMul: Number(b.dataset.bmul || 1) });
        });
      });
    }
    const gDec = document.getElementById("saRhGridDec");
    const gInc = document.getElementById("saRhGridInc");
    const gVal = document.getElementById("saRhGridVal");
    const mTog = document.getElementById("saRhMetroToggle");
    const mAud = document.getElementById("saRhMetroAudition");
    if (gDec) gDec.addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      if (!customSong) return;
      const c = _loadTrackCalib(customSong.trackKey);
      applyTrackCalibChange({ phaseShiftMs: Math.max(-500, c.phaseShiftMs - 10) });
    });
    if (gInc) gInc.addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      if (!customSong) return;
      const c = _loadTrackCalib(customSong.trackKey);
      applyTrackCalibChange({ phaseShiftMs: Math.min(500, c.phaseShiftMs + 10) });
    });
    if (gVal) gVal.addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      if (!customSong) return;
      applyTrackCalibChange({ phaseShiftMs: 0 });
    });
    if (mTog) mTog.addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      metronomeOn = !metronomeOn;
      try { localStorage.setItem("gc_sa_rhythm_metro", metronomeOn ? "1" : "0"); } catch { }
      updateCalibBarUi();
      if (started && !finished && activeBeats.length) {
        if (metronomeOn) startLiveMetronomeScheduler();
        else if (metroTimer) { clearInterval(metroTimer); metroTimer = 0; }
      }
    });
    if (mAud) mAud.addEventListener("click", (ev) => { ev.currentTarget.blur(); toggleMetroAudition(); });

    const localFileInp = document.getElementById("saRhLocalFile");
    if (localFileInp) {
      localFileInp.addEventListener("change", () => {
        const f = localFileInp.files && localFileInp.files[0];
        if (!f) return;
        loadLocalAudioFile(f);
      });
    }
    const qInp = document.getElementById("saRhSongQuery");
    const qBtn = document.getElementById("saRhSearchBtn");
    if (qBtn) qBtn.addEventListener("click", () => runSongSearch());
    if (qInp) qInp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runSongSearch(); } });
    stage.querySelectorAll(".sa-rh-chip[data-sq]").forEach((c) => {
      c.addEventListener("click", () => runSongSearch(c.dataset.sq || ""));
    });
    const mInp = document.getElementById("saRhMidiQuery");
    const mBtn = document.getElementById("saRhMidiSearchBtn");
    if (mBtn) mBtn.addEventListener("click", () => runMidiSearch());
    if (mInp) mInp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runMidiSearch(); } });
    stage.querySelectorAll(".sa-rh-midi-chip").forEach((c) => {
      c.addEventListener("click", () => runMidiSearch(c.dataset.mq || ""));
    });

    const volInp = document.getElementById("saRhVol");
    if (volInp) volInp.addEventListener("input", (e) => {
      volume = Math.max(0, Math.min(1, Number(e.target.value || 0) / 100));
      if (volume > 0.01) muted = false;
      try { localStorage.setItem("gc_sa_rhythm_vol", String(volume)); } catch { }
      applyVolume();
      setEqPlaying(started && !finished);
    });
    const muteBtn = document.getElementById("saRhMute");
    if (muteBtn) muteBtn.addEventListener("click", (ev) => {
      ev.currentTarget.blur();
      muted = !muted;
      applyVolume();
      setEqPlaying(started && !finished);
    });
    document.getElementById("saRhStart").addEventListener("click", (ev) => { ev.currentTarget.blur(); startTrack(); });
    document.getElementById("saRhStop").addEventListener("click", (ev) => { ev.currentTarget.blur(); stopTrack(); });
    stage.querySelectorAll(".sa-rhythm-key").forEach((b) => {
      const lane = Number(b.dataset.lane);
      b.addEventListener("pointerdown", () => hitLane(lane));
      b.addEventListener("pointerup", () => releaseLane(lane));
      b.addEventListener("pointercancel", () => { if (laneDown[lane]) releaseLane(lane); });
      b.addEventListener("pointerleave", () => { if (laneDown[lane]) releaseLane(lane); });
    });
    refreshVocalBarLabels();
    updateNowBar();
    renderBuiltinList();
    refreshMusicLibrary();
    syncAiComposeBusyUi();
    rafId = requestAnimationFrame(frame);
  }

  /* ---------- Public Arcade Opener & Switcher ---------- */
  window.saSwitchGame = (tabId) => {
    stopActiveGame();
    renderShell(tabId);
    if (tabId === "quiz") mountQuizGame();
    else if (tabId === "snake") mountSnakeGame();
    else if (tabId === "breakout") mountBreakoutGame();
    else if (tabId === "rhythm") mountRhythmGame();
  };

  window.openSecretArcade = (initialTab = "quiz", discoveryMsg = "") => {
    const firstTime = localStorage.getItem(UNLOCK_KEY) !== "1";
    revealArcadeShortcut();
    if (window.gcRecordEvent) {
      window.gcRecordEvent("arcade_plays", 1);
      setTimeout(refreshArcadeAchPanel, 450);
    }
    if (typeof window.openModal === "function") window.openModal("secretArcadeModal");
    const sub = document.getElementById("saHeaderSub");
    if (sub && discoveryMsg) sub.textContent = discoveryMsg;
    if (firstTime && window.triggerAchievementUnlock) {
      window.triggerAchievementUnlock("发现秘密街机厅！", discoveryMsg || "已永久解锁左侧栏与公会卡秘密街机入口 🕹", "🕹", "SECRET EASTER EGG");
    } else if (window.playAnimeSfx) {
      window.playAnimeSfx("gacha_tick");
    }
    window.saSwitchGame(initialTab);
  };

  /* ---------- Modal Close Observer + Standalone Easter-Egg Fallback ---------- */
  function bindEasterEggTriggers() {
    if (localStorage.getItem(UNLOCK_KEY) === "1") revealArcadeShortcut();

    // Always observe modal close so RAF/listeners stop cleanly (works even when lazy-loaded after DOMContentLoaded!)
    const modalEl = document.getElementById("secretArcadeModal");
    if (modalEl && typeof MutationObserver !== "undefined" && !modalEl.dataset.saObsBound) {
      modalEl.dataset.saObsBound = "1";
      const obs = new MutationObserver(() => {
        if (!modalEl.classList.contains("open")) stopActiveGame();
      });
      obs.observe(modalEl, { attributes: true, attributeFilter: ["class"] });
    }

    // Skip duplicating global Easter-egg listeners if secret_arcade_boot.js already bound them
    if (window.__saEasterEggsBound) return;
    window.__saEasterEggsBound = true;

    // Trigger 1: Konami Code (↑ ↑ ↓ ↓ ← → ← → B A) — ignored inside inputs/modals
    const KONAMI = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"];
    let kPos = 0;
    document.addEventListener("keydown", (e) => {
      if (isArcadeOpen() || isTypingInField() || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = (e.key || "").toLowerCase();
      if (k === KONAMI[kPos]) {
        kPos += 1;
        if (kPos === KONAMI.length) {
          kPos = 0;
          window.openSecretArcade("quiz", "经典科乐美秘籍 ↑↑↓↓←→←→BA 生效！");
        }
      } else {
        kPos = (k === KONAMI[0]) ? 1 : 0;
      }
    });

    // Trigger 2: Click top-left GC brand logo 5x rapidly
    const logo = document.querySelector(".brand-logo");
    if (logo) {
      let logoClicks = 0, logoTimer = null;
      logo.style.cursor = "pointer";
      logo.addEventListener("click", () => {
        logoClicks += 1;
        clearTimeout(logoTimer);
        if (logoClicks >= 3 && logoClicks < 5) {
          logo.style.transform = `scale(${1 + logoClicks * 0.04}) rotate(${(logoClicks % 2 ? 1 : -1) * 6}deg)`;
          setTimeout(() => { logo.style.transform = ""; }, 180);
        }
        if (logoClicks >= 5) {
          logoClicks = 0;
          window.openSecretArcade("quiz", "连点 Logo 5 次触发隐藏密室！");
          return;
        }
        logoTimer = setTimeout(() => { logoClicks = 0; }, 2200);
      });
    }

    // Trigger 3: Double-click Dashboard Heatmap heading → opens Heatmap Snake directly!
    document.addEventListener("dblclick", (e) => {
      const h3 = e.target && e.target.closest ? e.target.closest("#view-dashboard h3") : null;
      if (h3 && /热力图/.test(h3.textContent || "")) {
        window.openSecretArcade("snake", "双击年度热力图唤醒了隐藏的「热力图贪吃蛇」！");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindEasterEggTriggers);
  } else {
    bindEasterEggTriggers();
  }
})();
