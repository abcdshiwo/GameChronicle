/* ============================================================================
   GameChronicle · 游戏口碑评分 & 稀有度
   - 详情页评分面板（综合分 / 稀有度 / 可信度 / 各来源 + 获取时间）
   - 每款游戏手动更新、每个来源手动录入（手动值永不被自动刷新覆盖）
   - 游戏库稀有度角标 / 排序 / 筛选，批量刷新
   ============================================================================ */
(() => {
  const RARITY = {
    UR: { label: "UR", name: "传世神作" },
    SSR: { label: "SSR", name: "必玩神作" },
    SR: { label: "SR", name: "精品佳作" },
    R: { label: "R", name: "合格良作" },
    N: { label: "N", name: "平庸之作" },
    C: { label: "C", name: "褒贬不一" },
    D: { label: "D", name: "避雷雷作" },
  };
  const CONF_TXT = { high: "可信度高", medium: "可信度中", low: "可信度低" };
  const METHOD_TXT = { scrape: "抓取", ai: "AI 检索", manual: "手动" };
  const SRC_ORDER = [
    "mc_critic", "opencritic", "steam", "ign", "gamespot", "famitsu", "edge", "igdb_critic",
    "mc_user", "backloggd", "bangumi",
    "nintendo", "ps_store", "xbox_store", "launchbox", "igdb_user", "ai_web",
  ];
  const SCALE = {
    steam: { hint: "好评率 %（0-100）", min: 0, max: 100, step: 0.1, cnt: "评测总数", allowZero: true },
    mc_critic: { hint: "Metascore（1-100）", min: 1, max: 100, step: 1, cnt: "媒体评测数" },
    opencritic: { hint: "Top Critic（1-100）", min: 1, max: 100, step: 1, cnt: "媒体评测数" },
    igdb_critic: { hint: "媒体分（1-100）", min: 1, max: 100, step: 1, cnt: "媒体数" },
    ign: { hint: "IGN 评分（0.5-10）", min: 0.5, max: 10, step: 0.5, cnt: "评测数" },
    gamespot: { hint: "GameSpot 评分（0.5-10）", min: 0.5, max: 10, step: 0.5, cnt: "评测数" },
    famitsu: { hint: "Fami通总分（1-40）", min: 1, max: 40, step: 1, cnt: "评测数" },
    edge: { hint: "Edge 评分（1-10）", min: 1, max: 10, step: 1, cnt: "评测数" },
    mc_user: { hint: "Metacritic 玩家分（0.1-10）", min: 0.1, max: 10, step: 0.1, cnt: "评分人数" },
    bangumi: { hint: "Bangumi 评分（0.1-10）", min: 0.1, max: 10, step: 0.1, cnt: "评分人数" },
    ps_store: { hint: "PS 商店星级（0.1-5）", min: 0.01, max: 5, step: 0.01, cnt: "评分人数" },
    xbox_store: { hint: "Xbox 商店星级（0.1-5）", min: 0.1, max: 5, step: 0.1, cnt: "评分人数" },
    nintendo: { hint: "Nintendo 玩家星级（0.1-5）", min: 0.1, max: 5, step: 0.1, cnt: "评分人数" },
    backloggd: { hint: "Backloggd 星级（0.1-5）", min: 0.01, max: 5, step: 0.01, cnt: "玩家评分数" },
    launchbox: { hint: "复古社区星级（0.1-5）", min: 0.01, max: 5, step: 0.01, cnt: "评分人数" },
    igdb_user: { hint: "玩家分（1-100）", min: 1, max: 100, step: 1, cnt: "评分人数" },
  };
  const STALE_DAYS = 180;
  const rs = { gameId: null, data: null, game: null, showAllMissing: false };

  const _e = (s) => (typeof esc === "function"
    ? esc(s)
    : String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));

  function _safeHref(url) {
    const s = String(url || "").trim();
    return /^https?:\/\//i.test(s) ? s : "";
  }

  function _ageDays(ts) {
    if (!ts) return null;
    const t = Date.parse(String(ts).replace(" ", "T"));
    return Number.isFinite(t) ? Math.floor((Date.now() - t) / 86400000) : null;
  }

  function _fmtDate(ts) {
    if (!ts) return "";
    const s = String(ts);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return s.slice(0, 10) === today ? `今天 ${s.slice(11, 16)}` : s.slice(0, 10);
  }

  window.gcRarityChip = (rarity, score, opts = {}) => {
    const rarKey = String(rarity || "").trim();
    if (!rarKey) return opts.showUnrated ? `<span class="rt-chip rt-none">未定级</span>` : "";
    const rarCls = /^[A-Za-z0-9_-]+$/.test(rarKey) ? rarKey : "none";
    const numScore = score != null && score !== "" ? Number(score) : NaN;
    const hasScore = Number.isFinite(numScore);
    const sc = hasScore ? `<i>${Math.round(numScore)}</i>` : "";
    return `<span class="rt-chip rar-${rarCls}" title="${_e(RARITY[rarKey]?.name || "")} · 综合口碑 ${hasScore ? numScore.toFixed(1) : "-"}">${_e(rarKey)}${opts.noScore ? "" : sc}</span>`;
  };

  function _mcCls(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "";
    return n >= 75 ? "mc-good" : n >= 50 ? "mc-mixed" : "mc-bad";
  }

  function _valueHtml(r) {
    if (["mc_critic", "opencritic", "igdb_critic", "ign", "gamespot", "famitsu", "edge"].includes(r.source)) {
      return `<span class="rt-mc ${_mcCls(r.score100)}">${_e(r.raw || Math.round(r.score100))}</span>`;
    }
    if (r.source === "steam") {
      const pct = parseFloat(r.raw);
      const cls = pct >= 80 ? "st-good" : pct >= 40 ? "st-mixed" : "st-bad";
      return `<span class="rt-steam ${cls}">${_e(r.raw)}</span>`;
    }
    return `<span class="rt-plain">${_e(r.raw || r.score100)}</span>`;
  }

  function _subText(r) {
    const cnt = Number(r.count || 0);
    if (r.source === "steam") return `${_e(r.label || "")}${cnt ? ` · ${cnt.toLocaleString()} 篇` : ""}`;
    if (r.source === "opencritic") {
      const parts = [];
      if (cnt) parts.push(`${cnt} 家媒体`);
      if (r.label) parts.push(_e(r.label));
      return parts.join(" · ");
    }
    if (["mc_critic", "igdb_critic"].includes(r.source)) {
      return cnt ? `${cnt} 家媒体` : _e(r.label || "");
    }
    if (["ign", "gamespot", "famitsu", "edge"].includes(r.source)) {
      return _e(r.label || "");
    }
    return _e(r.label || (cnt ? `${cnt.toLocaleString()} 人评分` : ""));
  }

  function _sourceCard(r, part, meta) {
    const days = _ageDays(r.fetched_at);
    const stale = days != null && days > STALE_DAYS;
    const method = r.is_manual ? "manual" : (r.method || "api");
    const tag = METHOD_TXT[method] ? `<span class="rt-tag rt-tag-${method}">${METHOD_TXT[method]}</span>` : "";
    const wTitle = part ? `计入权重 ${part.weight}（基础 ${meta?.weight ?? "-"}）` : (r.source === "ai_web" ? "已有官方数据，AI 补充分不计入" : "未计入");
    const safeUrl = _safeHref(r.url);
    return `
      <div class="rt-src${part ? "" : " rt-src-off"}" title="${_e(wTitle)}">
        <div class="rt-src-top"><span class="rt-src-name">${_e(meta?.label || r.source)}</span>${tag}</div>
        <div class="rt-src-val">${_valueHtml(r)}</div>
        <div class="rt-src-sub">${_subText(r)}</div>
        <div class="rt-src-foot">
          <span class="${stale ? "rt-stale" : ""}" title="获取时间 ${_e(r.fetched_at || "")}">${stale ? "⚠ " : ""}${_e(_fmtDate(r.fetched_at))}</span>
          <span class="spacer"></span>
          ${safeUrl ? `<a href="${_e(safeUrl)}" target="_blank" rel="noopener noreferrer" title="打开来源">↗</a>` : ""}
          ${r.source !== "ai_web" ? `<button type="button" class="rt-icon" title="手动修改" data-rt-src="${_e(r.source)}" onclick="gcEditRating(this.dataset.rtSrc)">✎</button>` : ""}
        </div>
      </div>`;
  }

  function _relevantMissing(g, have) {
    const plats = new Set([g.platform, ...(g.all_platforms || [])]);
    const out = ["mc_critic", "opencritic", "ign", "gamespot", "famitsu", "edge"];
    if (g.steam_appid || plats.has("Steam")) out.push("steam");
    if (plats.has("PlayStation")) out.push("ps_store");
    if (plats.has("Xbox / XGP") || plats.has("Xbox 主机")) out.push("xbox_store");
    if (plats.has("Switch / NS2")) out.push("nintendo");
    if (plats.has("模拟器") || plats.has("掌机实机")) out.push("launchbox");
    out.push("mc_user", "backloggd", "bangumi");
    const primary = SRC_ORDER.filter((s) => out.includes(s) && !have.has(s));
    const extra = SRC_ORDER.filter((s) => s !== "ai_web" && !have.has(s) && !out.includes(s));
    return { primary, extra };
  }

  window.gcToggleAllMissingRatings = () => {
    rs.showAllMissing = !rs.showAllMissing;
    renderPanel();
  };

  function renderPanel() {
    const box = document.getElementById("detailRatingPanel");
    if (!box || !rs.data) return;
    const d = rs.data;
    const g = rs.game || {};
    const comp = d.composite || {};
    const parts = new Map((comp.parts || []).map((p) => [p.source, p]));
    const srcIdx = (s) => { const i = SRC_ORDER.indexOf(s); return i < 0 ? 999 : i; };
    const list = [...(d.ratings || [])].sort((a, b) => srcIdx(a.source) - srcIdx(b.source));
    const have = new Set(list.map((r) => r.source));
    const { primary: missingPrimary, extra: missingExtra } = _relevantMissing(g, have);
    const visibleMissing = rs.showAllMissing ? [...missingPrimary, ...missingExtra] : missingPrimary;
    const days = _ageDays(d.rating_updated_at);
    const bgTasks = (window.state && window.state.bgTasks) || [];
    const expectedDedupKey = `ratings_one_${rs.gameId}`;
    const running = Boolean(rs.gameId) && bgTasks.some((t) =>
      t.kind === "ratings_one"
      && (t.status === "running" || t.status === "queued")
      && (t.dedup_key ? t.dedup_key === expectedDedupKey : (String(g.name || "").slice(0, 20) && String(t.title || "").includes(String(g.name || "").slice(0, 20))))
    );
    const rar = comp.rarity || "";
    const rarCls = /^[A-Za-z0-9_-]+$/.test(rar) ? rar : "none";
    const scoreBox = comp.score != null && Number.isFinite(Number(comp.score))
      ? `<div class="rt-score rar-${rarCls}"><b>${Math.round(Number(comp.score))}</b><span>${_e(rar) || "—"}</span></div>`
      : `<div class="rt-score rar-none"><b>—</b><span>未定级</span></div>`;
    const adj = Number(comp.ai_adjust || 0);
    box.innerHTML = `
      <div class="rt-head">
        ${scoreBox}
        <div class="rt-meta">
          <div class="rt-title">综合口碑${rar ? ` · ${_e(RARITY[rar]?.name || "")}` : ""}
            ${comp.confidence ? `<span class="rt-conf rt-conf-${_e(comp.confidence)}">${_e(CONF_TXT[comp.confidence] || "")}</span>` : ""}
            ${adj ? `<span class="rt-conf" title="AI 依据口碑反转 / 评论轰炸等修正">AI ${adj > 0 ? "+" : ""}${adj}</span>` : ""}
          </div>
          ${d.note ? `<div class="rt-note">${_e(d.note)}</div>` : (comp.score == null ? `<div class="rt-note muted">暂无评分，点「更新评分」自动获取，或手动录入。</div>` : "")}
          <div class="muted rt-time">${d.rating_updated_at ? `更新于 ${_e(String(d.rating_updated_at).slice(0, 16))}${days != null && days > STALE_DAYS ? ` · <span class="rt-stale">已超 ${days} 天</span>` : ""}` : "尚未获取"}${d.en_name ? ` · ${_e(d.en_name)}` : ""}</div>
        </div>
        <div class="spacer"></div>
        <button type="button" class="btn btn-sm btn-outline" ${running ? "disabled" : ""} onclick="gcRefreshGameRatings(${Number(rs.gameId) || 0})">${running ? "更新中..." : "↻ 更新评分"}</button>
      </div>
      ${list.length ? `<div class="rt-grid">${list.map((r) => _sourceCard(r, parts.get(r.source), (d.sources || {})[r.source])).join("")}</div>` : ""}
      ${(visibleMissing.length || missingExtra.length) ? `<div class="rt-missing"><span class="muted">手动录入：</span>${visibleMissing.map((s) => `<button type="button" class="rt-add" data-rt-src="${_e(s)}" onclick="gcEditRating(this.dataset.rtSrc)">+ ${_e((d.sources || {})[s]?.label || s)}</button>`).join("")}${missingExtra.length ? `<button type="button" class="rt-add" onclick="gcToggleAllMissingRatings()">${rs.showAllMissing ? "收起其它来源 ▴" : `更多来源 (+${missingExtra.length}) ▾`}</button>` : ""}</div>` : ""}
    `;
  }

  window.loadGameRatingsPanel = async (gameId, game = null) => {
    const box = document.getElementById("detailRatingPanel");
    if (!box) return;
    if (rs.gameId !== gameId) {
      rs.showAllMissing = false;
      box.innerHTML = `<div class="muted">加载评分中...</div>`;
    }
    rs.gameId = gameId;
    rs.game = game
      || ((window.state && window.state.games) || []).find((x) => x.id === gameId)
      || (window.state && window.state.activeGame && window.state.activeGame.id === gameId ? window.state.activeGame : {})
      || {};
    try {
      const d = await api(`/api/games/${gameId}/ratings`);
      if (rs.gameId !== gameId) return;
      rs.data = d;
      renderPanel();
    } catch (e) {
      if (rs.gameId !== gameId) return;
      box.innerHTML = `<div class="muted">评分加载失败：${_e(e.message)}</div>`;
    }
  };

  window.gcRefreshGameRatings = async (gameId) => {
    try {
      const res = await api(`/api/games/${gameId}/ratings/refresh?use_ai=true`, { method: "POST" });
      if (res && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("评分更新已转入后台");
        renderPanel();
        // Re-render once the button state can flip back (task completion also reloads the detail view)
        setTimeout(renderPanel, 1500);
      }
    } catch (e) { toast("更新评分失败：" + e.message, true); }
  };

  window.gcBatchRefreshRatings = async (opts = {}) => {
    try {
      const res = await api("/api/ratings/batch-refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          game_ids: opts.gameIds || null,
          stale_days: opts.staleDays ?? 30,
          use_ai: opts.useAi !== false,
          workers: opts.workers ?? 10,
        }),
      });
      if (res && res.task && attachSubmittedTask(res.task, true)) toast("批量刷新评分（多路并发）已转入后台，可随时撤销");
    } catch (e) { toast("批量刷新失败：" + e.message, true); }
  };

  /* ---------- 手动录入弹窗 ---------- */
  function ensureModal() {
    let m = document.getElementById("ratingEditModal");
    if (m) return m;
    m = document.createElement("div");
    m.className = "modal-backdrop";
    m.id = "ratingEditModal";
    m.innerHTML = `
      <div class="modal" style="max-width:440px">
        <div class="modal-head">
          <h3 id="rtEditTitle">手动录入评分</h3>
          <button class="icon-btn" type="button" data-rt-close>✕</button>
        </div>
        <div class="modal-body">
          <input type="hidden" id="rtEditSource" />
          <label class="field-label" id="rtEditValLbl">评分</label>
          <input type="number" id="rtEditValue" class="input" />
          <label class="field-label" id="rtEditCntLbl" style="margin-top:10px">样本数（可选）</label>
          <input type="number" id="rtEditCount" class="input" min="0" step="1" placeholder="不填按半权重计" />
          <label class="field-label" style="margin-top:10px">来源链接（可选）</label>
          <input type="text" id="rtEditUrl" class="input" placeholder="https://" />
          <div class="field-hint" style="margin-top:8px">手动值优先，自动更新不会覆盖；清除后恢复自动获取。</div>
        </div>
        <div class="modal-head modal-foot">
          <button type="button" class="btn btn-sm btn-ghost" id="rtEditClear">清除</button>
          <div class="spacer"></div>
          <button type="button" class="btn btn-sm btn-ghost" data-rt-close>取消</button>
          <button type="button" class="btn btn-sm btn-accent" id="rtEditSave">保存</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-rt-close]")) closeModal("ratingEditModal"); });
    m.querySelector("#rtEditSave").addEventListener("click", saveManual);
    m.querySelector("#rtEditClear").addEventListener("click", clearManual);
    m.querySelector("#rtEditValue").addEventListener("keydown", (e) => { if (e.key === "Enter") saveManual(); });
    return m;
  }

  window.gcEditRating = (source) => {
    if (!rs.gameId) return;
    ensureModal();
    const sc = SCALE[source] || SCALE.mc_critic;
    const cur = ((rs.data && rs.data.ratings) || []).find((r) => r.source === source);
    const label = ((rs.data && rs.data.sources) || {})[source]?.label || source;
    document.getElementById("rtEditTitle").textContent = `手动录入 · ${label}`;
    document.getElementById("rtEditSource").value = source;
    document.getElementById("rtEditValLbl").textContent = sc.hint;
    const v = document.getElementById("rtEditValue");
    v.min = sc.min; v.max = sc.max; v.step = sc.step;
    let curVal = "";
    if (cur) {
      const raw = String(cur.raw || "").replace(/[★%]/g, "").split("/")[0];
      curVal = Number.isFinite(parseFloat(raw)) ? parseFloat(raw) : "";
    }
    v.value = curVal;
    document.getElementById("rtEditCntLbl").textContent = `${sc.cnt}（可选）`;
    document.getElementById("rtEditCount").value = cur && Number(cur.count) ? cur.count : "";
    document.getElementById("rtEditUrl").value = cur ? (cur.url || "") : "";
    document.getElementById("rtEditClear").style.display = cur ? "" : "none";
    openModal("ratingEditModal");
    setTimeout(() => v.focus(), 50);
  };

  let _savingManual = false;

  async function saveManual() {
    if (_savingManual || !rs.gameId) return;
    const gid = rs.gameId;
    const source = document.getElementById("rtEditSource").value;
    const sc = SCALE[source] || SCALE.mc_critic;
    const value = parseFloat(document.getElementById("rtEditValue").value);
    if (!Number.isFinite(value)) { toast("请填写评分", true); return; }
    if ((!sc.allowZero && value <= 0) || value < sc.min || value > sc.max) {
      toast(`评分范围应为 ${sc.allowZero ? `0 - ${sc.max}` : `${sc.min} - ${sc.max}（需大于 0）`}`, true);
      return;
    }
    const count = Math.max(0, parseInt(document.getElementById("rtEditCount").value || "0", 10) || 0);
    const rawUrl = document.getElementById("rtEditUrl").value.trim();
    if (rawUrl && !_safeHref(rawUrl)) {
      toast("来源链接需以 http:// 或 https:// 开头", true);
      return;
    }
    const saveBtn = document.getElementById("rtEditSave");
    _savingManual = true;
    if (saveBtn) saveBtn.disabled = true;
    try {
      const updated = await api(`/api/games/${gid}/ratings/${encodeURIComponent(source)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value, count, url: rawUrl }),
      });
      closeModal("ratingEditModal");
      if (rs.gameId === gid) {
        rs.data = updated;
        renderPanel();
      }
      syncGameRow(gid, updated);
      toast("已保存");
    } catch (e) {
      toast(e.message, true);
    } finally {
      _savingManual = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async function clearManual() {
    if (_savingManual || !rs.gameId) return;
    const gid = rs.gameId;
    const source = document.getElementById("rtEditSource").value;
    const clrBtn = document.getElementById("rtEditClear");
    _savingManual = true;
    if (clrBtn) clrBtn.disabled = true;
    try {
      const updated = await api(`/api/games/${gid}/ratings/${encodeURIComponent(source)}`, { method: "DELETE" });
      closeModal("ratingEditModal");
      if (rs.gameId === gid) {
        rs.data = updated;
        renderPanel();
      }
      syncGameRow(gid, updated);
      toast("已清除手动评分");
    } catch (e) {
      toast(e.message, true);
    } finally {
      _savingManual = false;
      if (clrBtn) clrBtn.disabled = false;
    }
  }

  function syncGameRow(gameId = rs.gameId, dataObj = rs.data) {
    const comp = (dataObj && dataObj.composite) || {};
    const applyTo = (g) => {
      if (!g) return;
      g.gc_score = comp.score;
      g.gc_rarity = comp.rarity || "";
      g.gc_confidence = comp.confidence || "";
    };
    const g = ((window.state && window.state.games) || []).find((x) => x.id === gameId);
    applyTo(g);
    if (window.state && window.state.activeGame && window.state.activeGame.id === gameId) {
      applyTo(window.state.activeGame);
    }
    if (window.state) window.state._gamesCardSyncNeeded = true;
    if (typeof window.renderCollectionsBar === "function") window.renderCollectionsBar();
  }

  /* ---------- 游戏库：多条件极简排序 & 稀有度筛选 ---------- */
  const RANK = { UR: 7, SSR: 6, SR: 5, R: 4, N: 3, C: 2, D: 1 };
  window.gcRarityRank = (r) => RANK[r] || 0;

  const SORT_FIELDS = [
    { key: "recent",       label: "最近游玩", short: "最近", ico: "🕒", defDir: "desc" },
    { key: "time",         label: "游玩时长", short: "时长", ico: "⏱️", defDir: "desc" },
    { key: "score",        label: "综合评分", short: "评分", ico: "⭐", defDir: "desc" },
    { key: "rating",       label: "个人打分", short: "打分", ico: "❤️", defDir: "desc" },
    { key: "year",         label: "发售年份", short: "年份", ico: "📅", defDir: "desc" },
    { key: "ach",          label: "成就进度", short: "成就%", ico: "🏆", defDir: "desc" },
    { key: "ach_count",    label: "成就解锁", short: "成就数", ico: "🏅", defDir: "desc" },
    { key: "rare_ach",     label: "稀有成就", short: "稀有", ico: "💎", defDir: "desc" },
    { key: "sessions",     label: "游玩次数", short: "次数", ico: "🎮", defDir: "desc" },
    { key: "shots",        label: "截图数量", short: "截图", ico: "📷", defDir: "desc" },
    { key: "added",        label: "入库时间", short: "入库", ico: "📥", defDir: "desc" },
    { key: "first_played", label: "首次游玩", short: "首玩", ico: "🌱", defDir: "desc" },
    { key: "platform",     label: "平台归类", short: "平台", ico: "🕹️", defDir: "asc"  },
    { key: "name",         label: "名称",     short: "名称", ico: "🔤", defDir: "asc"  },
    { key: "random",       label: "随机漫游", short: "随机", ico: "🎲", defDir: "desc" },
  ];
  const SORT_FIELD_MAP = new Map(SORT_FIELDS.map((f) => [f.key, f]));
  const SORT_PRESETS = [
    { label: "⏱ 时长 → 评分", rules: [{ key: "time", dir: "desc" }, { key: "score", dir: "desc" }] },
    { label: "⭐ 评分 → 年份", rules: [{ key: "score", dir: "desc" }, { key: "year", dir: "desc" }] },
    { label: "📅 年份 → 评分", rules: [{ key: "year", dir: "desc" }, { key: "score", dir: "desc" }] },
    { label: "📌 未玩高分",    rules: [{ key: "time", dir: "asc" },  { key: "score", dir: "desc" }] },
  ];
  const DEFAULT_SORT_RULES = [{ key: "recent", dir: "desc" }];
  const _lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const _lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { } };
  const _lsDel = (k) => { try { localStorage.removeItem(k); } catch { } };

  let _sortRules = [...DEFAULT_SORT_RULES];
  let _randomSeed = ((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0) || 1337;
  let _sortPopEl = null;

  function _normKey(k) {
    const raw = String(k || "").trim();
    if (!raw) return "recent";
    return SORT_FIELD_MAP.has(raw) ? raw : "recent";
  }

  function _normalizeRules(arr) {
    const out = [];
    const seen = new Set();
    for (const item of (Array.isArray(arr) ? arr : [])) {
      if (!item || typeof item !== "object") continue;
      const key = _normKey(item.key);
      if (seen.has(key)) continue;
      seen.add(key);
      const meta = SORT_FIELD_MAP.get(key);
      const dir = item.dir === "asc" ? "asc" : (item.dir === "desc" ? "desc" : meta.defDir);
      out.push({ key, dir });
      if (key === "random" || out.length >= 3) break;
    }
    return out.length ? out : [{ key: "recent", dir: "desc" }];
  }

  function _loadSortRules() {
    const rawJson = _lsGet("gc_gameSortRules");
    if (rawJson) {
      try {
        _sortRules = _normalizeRules(JSON.parse(rawJson));
        return;
      } catch { }
    }
    // Migrate legacy single-key preference cleanly
    const oldK = _lsGet("gc_gameSortKey");
    const oldD = _lsGet("gc_gameSortDir");
    if (oldK || oldD) {
      const k = _normKey(oldK);
      const meta = SORT_FIELD_MAP.get(k);
      const d = oldD === "asc" || oldD === "desc" ? oldD : meta.defDir;
      _sortRules = [{ key: k, dir: d }];
    } else {
      _sortRules = [{ key: "recent", dir: "desc" }];
    }
  }

  function _saveSortRules() {
    _lsSet("gc_gameSortRules", JSON.stringify(_sortRules));
    const p = _sortRules[0] || DEFAULT_SORT_RULES[0];
    _lsSet("gc_gameSortKey", p.key === "recent" ? "" : p.key);
    _lsSet("gc_gameSortDir", p.dir);
  }
  _loadSortRules();

  window.gcHasCustomSort = () => {
    if (_sortRules.length !== 1) return true;
    const r0 = _sortRules[0];
    return r0.key !== "recent" || r0.dir !== "desc";
  };

  function _syncSortTriggerUi() {
    const trig = document.getElementById("btnGameSortMenu");
    const valBox = document.getElementById("gameSortTriggerVal");
    const dirBtn = document.getElementById("btnGameSortDir");
    const r0 = _sortRules[0] || DEFAULT_SORT_RULES[0];
    const m0 = SORT_FIELD_MAP.get(r0.key) || SORT_FIELDS[0];
    const isMulti = _sortRules.length > 1;
    const isCustom = window.gcHasCustomSort();

    if (valBox) {
      if (!isMulti) {
        valBox.innerHTML = `<span class="ps-ico ps-ico-em">${m0.ico}</span><span class="ps-lbl">${_e(m0.label)}</span>`;
      } else {
        const chain = _sortRules.map((r) => (SORT_FIELD_MAP.get(r.key) || SORT_FIELDS[0]).short).join(" → ");
        valBox.innerHTML = `<span class="ps-ico ps-ico-em">${m0.ico}</span><span class="ps-lbl">${_e(chain)}</span><span class="gc-sort-badge">${_sortRules.length}</span>`;
      }
    }
    if (trig) {
      trig.classList.toggle("is-filtered", isCustom);
      trig.classList.toggle("is-multi", isMulti);
      const desc = _sortRules.map((r, i) => {
        const fm = SORT_FIELD_MAP.get(r.key) || SORT_FIELDS[0];
        const arrow = r.key === "random" ? "🎲" : (r.dir === "asc" ? "↑" : "↓");
        return `${i + 1}. ${fm.label} ${arrow}`;
      }).join("  →  ");
      trig.title = `排序规则：${desc}（点击调整或添加多条件排序）`;
    }
    if (dirBtn) {
      if (r0.key === "random") {
        dirBtn.dataset.dir = "desc";
        dirBtn.textContent = "🎲";
        dirBtn.title = "点击重新随机洗牌";
      } else {
        dirBtn.dataset.dir = r0.dir;
        dirBtn.textContent = r0.dir === "asc" ? "↑" : "↓";
        dirBtn.title = r0.dir === "asc"
          ? `主排序「${m0.label}」：升序（点击切换降序）`
          : `主排序「${m0.label}」：降序（点击切换升序）`;
      }
    }
  }

  function _applySortChange(reRender = true) {
    _saveSortRules();
    _syncSortTriggerUi();
    if (_sortPopEl && _sortPopEl.classList.contains("open")) _renderSortPopover();
    if (reRender) {
      if (window.state) window.state.gamesPage = 1;
      if (typeof renderGamesGrid === "function") renderGamesGrid();
    }
  }

  window.gcResetLibrarySort = (reRender = false) => {
    _sortRules = [{ key: "recent", dir: "desc" }];
    _lsDel("gc_gameSortRules");
    _lsDel("gc_gameSortKey");
    _lsSet("gc_gameSortDir", "desc");
    _syncSortTriggerUi();
    if (_sortPopEl && _sortPopEl.classList.contains("open")) _renderSortPopover();
    if (reRender) {
      if (window.state) window.state.gamesPage = 1;
      if (typeof renderGamesGrid === "function") renderGamesGrid();
    }
  };

  function _presetsEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i].key !== b[i].key || a[i].dir !== b[i].dir) return false;
    }
    return true;
  }

  function _ensureSortPopover() {
    if (_sortPopEl) return _sortPopEl;
    const pop = document.createElement("div");
    pop.className = "gc-sort-pop";
    pop.id = "gcSortPopover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "游戏库排序选项");
    document.body.appendChild(pop);
    _sortPopEl = pop;
    return pop;
  }

  function _positionSortPopover() {
    const trig = document.getElementById("btnGameSortMenu");
    if (!trig || !_sortPopEl) return;
    const rect = trig.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = _sortPopEl.offsetWidth || 332;
    const ph = _sortPopEl.offsetHeight || 280;
    let left = rect.left;
    if (left + pw > vw - 10) left = Math.max(10, rect.right - pw);
    _sortPopEl.style.left = `${Math.round(left)}px`;
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    if (spaceBelow < ph && spaceAbove > spaceBelow) {
      _sortPopEl.style.top = "auto";
      _sortPopEl.style.bottom = `${Math.round(vh - rect.top + 6)}px`;
    } else {
      _sortPopEl.style.bottom = "auto";
      _sortPopEl.style.top = `${Math.round(rect.bottom + 6)}px`;
    }
  }

  function _closeSortPopover() {
    if (!_sortPopEl) return;
    _sortPopEl.classList.remove("open");
    const trig = document.getElementById("btnGameSortMenu");
    if (trig) trig.setAttribute("aria-expanded", "false");
  }

  function _renderSortPopover() {
    const pop = _ensureSortPopover();
    const r0 = _sortRules[0] || DEFAULT_SORT_RULES[0];
    const usedKeys = new Set(_sortRules.map((r) => r.key));
    const canAddMore = _sortRules.length < 3 && r0.key !== "random";

    const presetsHtml = SORT_PRESETS.map((p, idx) => {
      const act = _presetsEqual(_sortRules, p.rules) ? " active" : "";
      return `<button type="button" class="gc-sort-preset-btn${act}" data-sp-preset="${idx}">${_e(p.label)}</button>`;
    }).join("");

    const gridHtml = SORT_FIELDS.map((f) => {
      const act = r0.key === f.key ? " active" : "";
      return `<button type="button" class="gc-sort-chip${act}" data-sp-primary="${f.key}" title="按${_e(f.label)}排序"><span>${f.ico}</span><span>${_e(f.label)}</span></button>`;
    }).join("");

    let secHtml = "";
    if (_sortRules.length > 1) {
      const rows = _sortRules.slice(1).map((rule, i) => {
        const idx = i + 1;
        const opts = SORT_FIELDS.filter((f) => f.key !== "random" && (f.key === rule.key || !usedKeys.has(f.key)))
          .map((f) => `<option value="${f.key}"${f.key === rule.key ? " selected" : ""}>${f.ico} ${_e(f.label)}</option>`)
          .join("");
        return `
          <div class="gc-sort-sec-row" data-sp-row="${idx}">
            <span class="gc-sort-sec-tag">第 ${idx + 1} 级</span>
            <select class="gc-sort-sec-sel" data-native-select="1" data-sp-sec-key="${idx}">${opts}</select>
            <button type="button" class="gc-sort-mini-btn" data-sp-sec-dir="${idx}" title="切换升降序">${rule.dir === "asc" ? "↑" : "↓"}</button>
            <button type="button" class="gc-sort-mini-btn" data-sp-sec-del="${idx}" title="移除该级排序">×</button>
          </div>`;
      }).join("");
      secHtml = `<div class="gc-sort-sep"></div><div class="gc-sort-sec-lbl"><span>次级排序（同值时生效）</span></div><div class="gc-sort-sec-list">${rows}</div>`;
    }

    const addBtn = canAddMore
      ? `<button type="button" class="gc-sort-link-btn" data-sp-add="1">+ 添加${_sortRules.length === 1 ? "次级排序" : "第 3 级排序"}</button>`
      : `<span class="muted" style="font-size:11px">${r0.key === "random" ? "随机模式可点 🎲 重新洗牌" : "已达 3 级组合上限"}</span>`;
    const resetBtn = window.gcHasCustomSort()
      ? `<button type="button" class="gc-sort-link-btn muted" data-sp-reset="1">恢复默认</button>`
      : "";

    pop.innerHTML = `
      <div class="gc-sort-sec-lbl"><span>常用组合</span></div>
      <div class="gc-sort-presets">${presetsHtml}</div>
      <div class="gc-sort-sep"></div>
      <div class="gc-sort-sec-lbl"><span>主排序</span><span class="muted" style="font-weight:400">同值自动按次级排</span></div>
      <div class="gc-sort-grid">${gridHtml}</div>
      ${secHtml}
      <div class="gc-sort-sep"></div>
      <div class="gc-sort-foot">${addBtn}${resetBtn}</div>
    `;

    pop.querySelectorAll("[data-sp-preset]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const preset = SORT_PRESETS[Number(btn.dataset.spPreset)];
        if (!preset) return;
        _sortRules = preset.rules.map((r) => ({ ...r }));
        _applySortChange(true);
        _closeSortPopover();
      });
    });

    pop.querySelectorAll("[data-sp-primary]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const k = btn.dataset.spPrimary;
        const meta = SORT_FIELD_MAP.get(k);
        if (!meta) return;
        if (k === "random") {
          _randomSeed = ((_randomSeed * 1664525 + 1013904223 + Date.now()) >>> 0) || 1;
          _sortRules = [{ key: "random", dir: "desc" }];
          _applySortChange(true);
          _closeSortPopover();
          return;
        }
        if (_sortRules[0] && _sortRules[0].key === k) {
          _sortRules[0].dir = _sortRules[0].dir === "asc" ? "desc" : "asc";
        } else {
          const rest = _sortRules.slice(1).filter((r) => r.key !== k && r.key !== "random");
          _sortRules = [{ key: k, dir: meta.defDir }, ...rest].slice(0, 3);
        }
        _applySortChange(true);
        if (_sortRules.length === 1) _closeSortPopover();
      });
    });

    pop.querySelectorAll("[data-sp-sec-key]").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        e.stopPropagation();
        const idx = Number(sel.dataset.spSecKey);
        const k = _normKey(sel.value);
        const meta = SORT_FIELD_MAP.get(k);
        if (_sortRules[idx] && meta) {
          _sortRules[idx] = { key: k, dir: meta.defDir };
          _sortRules = _normalizeRules(_sortRules);
          _applySortChange(true);
        }
      });
    });

    pop.querySelectorAll("[data-sp-sec-dir]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.spSecDir);
        if (_sortRules[idx]) {
          _sortRules[idx].dir = _sortRules[idx].dir === "asc" ? "desc" : "asc";
          _applySortChange(true);
        }
      });
    });

    pop.querySelectorAll("[data-sp-sec-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.spSecDel);
        _sortRules.splice(idx, 1);
        _sortRules = _normalizeRules(_sortRules);
        _applySortChange(true);
        _positionSortPopover();
      });
    });

    const addEl = pop.querySelector("[data-sp-add]");
    if (addEl) {
      addEl.addEventListener("click", (e) => {
        e.stopPropagation();
        if (_sortRules.length >= 3) return;
        const used = new Set(_sortRules.map((r) => r.key));
        const preferred = ["score", "year", "time", "recent", "rating", "ach", "name"];
        const nextKey = preferred.find((k) => !used.has(k)) || SORT_FIELDS.find((f) => f.key !== "random" && !used.has(f.key))?.key;
        if (!nextKey) return;
        const meta = SORT_FIELD_MAP.get(nextKey);
        _sortRules.push({ key: nextKey, dir: meta ? meta.defDir : "desc" });
        _applySortChange(true);
        _positionSortPopover();
      });
    }

    const resEl = pop.querySelector("[data-sp-reset]");
    if (resEl) {
      resEl.addEventListener("click", (e) => {
        e.stopPropagation();
        window.gcResetLibrarySort(true);
        _closeSortPopover();
      });
    }
  }

  window.gcLibRarityPass = (g) => {
    const sel = document.getElementById("gameFilterRarity");
    const f = sel ? sel.value : "";
    if (!f) return true;
    if (f === "none") return !g.gc_rarity;
    if (f.endsWith("+")) return (RANK[g.gc_rarity] || 0) >= (RANK[f.slice(0, -1)] || 0);
    return g.gc_rarity === f;
  };

  window.gcSortDisplayList = (list) => {
    const rules = _sortRules.length ? _sortRules : DEFAULT_SORT_RULES;

    const bestScore = (it) => (it.members || []).reduce((acc, m) => Math.max(acc, m.gc_score == null ? -1 : Number(m.gc_score)), -1);
    const bestRating = (it) => (it.members || []).reduce((acc, m) => Math.max(acc, (m.rating != null && Number(m.rating) > 0) ? Number(m.rating) : -1), -1);
    const bestYear = (it) => (it.members || []).reduce((acc, m) => Math.max(acc, Number(m.release_year || 0)), 0);
    const bestAchPct = (it) => (it.members || []).reduce((acc, m) => {
      const t = Number(m.achievements_total || 0);
      const u = Number(m.achievements_unlocked || 0);
      return t > 0 ? Math.max(acc, u / t + u * 1e-6) : acc;
    }, -1);
    const bestAchCount = (it) => (it.members || []).reduce((acc, m) => {
      const t = Number(m.achievements_total || 0);
      const u = Number(m.achievements_unlocked || 0);
      return (t > 0 || u > 0) ? Math.max(acc, u) : acc;
    }, -1);
    const bestRareAch = (it) => (it.members || []).reduce((acc, m) => {
      const r = Number(m.rare_achievements || 0);
      return r > 0 ? Math.max(acc, r) : acc;
    }, -1);
    const maxCreated = (it) => (it.members || []).reduce((acc, m) => {
      const s = String(m.created_at || "");
      return s > acc ? s : acc;
    }, "");
    const firstPlayed = (it) => {
      let best = "";
      for (const m of (it.members || [])) {
        const candidates = [m.first_played_at, m.platform_first_played];
        for (const ed of (m.editions || [])) candidates.push(ed.first_played);
        for (const c of candidates) {
          const s = String(c || "").trim();
          if (s && (!best || s < best)) best = s;
        }
      }
      return best;
    };
    const platKey = (it) => {
      const p = String(it.focusPlatform || (it.primary && it.primary.platform) || "");
      const sub = String(it.focusSub || (it.primary && it.primary.sub_platform) || "");
      return sub ? `${p}/${sub}` : p;
    };
    const randHash = (it) => {
      const id = Number((it.primary && it.primary.id) || 0) ^ _randomSeed;
      return Math.imul(id ^ (id >>> 16), 2246822519) >>> 0;
    };
    const cmpNumMissingLast = (va, vb, missing, mul) => {
      const aMiss = va === missing;
      const bMiss = vb === missing;
      if (aMiss && bMiss) return 0;
      if (aMiss) return 1;
      if (bMiss) return -1;
      return (vb - va) * mul;
    };
    const cmpStrMissingLast = (sa, sb, mul) => {
      const aMiss = !sa;
      const bMiss = !sb;
      if (aMiss && bMiss) return 0;
      if (aMiss) return 1;
      if (bMiss) return -1;
      return sb.localeCompare(sa) * mul;
    };

    const cmpRule = (a, b, rule) => {
      const mul = rule.dir === "asc" ? -1 : 1;
      switch (rule.key) {
        case "time":
          return ((b.displaySeconds || 0) - (a.displaySeconds || 0)) * mul;
        case "score":
          return cmpNumMissingLast(bestScore(a), bestScore(b), -1, mul);
        case "rating":
          return cmpNumMissingLast(bestRating(a), bestRating(b), -1, mul);
        case "year":
          return cmpNumMissingLast(bestYear(a), bestYear(b), 0, mul);
        case "ach":
          return cmpNumMissingLast(bestAchPct(a), bestAchPct(b), -1, mul);
        case "ach_count":
          return cmpNumMissingLast(bestAchCount(a), bestAchCount(b), -1, mul);
        case "rare_ach":
          return cmpNumMissingLast(bestRareAch(a), bestRareAch(b), -1, mul);
        case "sessions":
          return ((b.displaySessions || 0) - (a.displaySessions || 0)) * mul;
        case "shots":
          return ((b.displayScreenshots || 0) - (a.displayScreenshots || 0)) * mul;
        case "added":
          return cmpStrMissingLast(maxCreated(a), maxCreated(b), mul);
        case "first_played":
          return cmpStrMissingLast(firstPlayed(a), firstPlayed(b), mul);
        case "platform":
          return platKey(a).localeCompare(platKey(b), "zh") * (rule.dir === "asc" ? 1 : -1);
        case "name":
          return String((a.primary && a.primary.name) || "").localeCompare(String((b.primary && b.primary.name) || ""), "zh") * (rule.dir === "asc" ? 1 : -1);
        case "random":
          return randHash(a) - randHash(b);
        case "recent":
        default:
          return String(b.sortKey || "").localeCompare(String(a.sortKey || "")) * mul;
      }
    };

    const hasRecent = rules.some((r) => r.key === "recent");
    list.sort((a, b) => {
      for (let i = 0; i < rules.length; i++) {
        const d = cmpRule(a, b, rules[i]);
        if (d !== 0) return d;
      }
      if (!hasRecent) {
        const rd = String(b.sortKey || "").localeCompare(String(a.sortKey || ""));
        if (rd !== 0) return rd;
      }
      const sd = cmpNumMissingLast(bestScore(a), bestScore(b), -1, 1);
      if (sd !== 0) return sd;
      return String((a.primary && a.primary.name) || "").localeCompare(String((b.primary && b.primary.name) || ""), "zh");
    });
    return list;
  };

  window.gcBestRarityOf = (members) => {
    let best = null;
    for (const m of members || []) {
      if (m.gc_score == null || !m.gc_rarity) continue;
      if (!best || Number(m.gc_score) > Number(best.gc_score)) best = m;
    }
    return best;
  };

  document.addEventListener("DOMContentLoaded", () => {
    _loadSortRules();
    _syncSortTriggerUi();

    const rarityEl = document.getElementById("gameFilterRarity");
    if (rarityEl) {
      let saved = _lsGet("gc_gameFilterRarity");
      if (saved && saved.endsWith("+")) {
        saved = saved.slice(0, -1);
        _lsSet("gc_gameFilterRarity", saved);
      }
      if (saved != null && [...rarityEl.options].some((o) => o.value === saved)) rarityEl.value = saved;
      rarityEl.addEventListener("change", () => {
        _lsSet("gc_gameFilterRarity", rarityEl.value);
        if (window.state) window.state.gamesPage = 1;
        if (typeof renderGamesGrid === "function") renderGamesGrid();
      });
    }

    const trig = document.getElementById("btnGameSortMenu");
    if (trig) {
      trig.addEventListener("click", (e) => {
        e.stopPropagation();
        const pop = _ensureSortPopover();
        if (pop.classList.contains("open")) {
          _closeSortPopover();
        } else {
          _renderSortPopover();
          pop.classList.add("open");
          trig.setAttribute("aria-expanded", "true");
          _positionSortPopover();
        }
      });
    }

    const dirBtn = document.getElementById("btnGameSortDir");
    if (dirBtn) {
      dirBtn.addEventListener("click", () => {
        const r0 = _sortRules[0] || DEFAULT_SORT_RULES[0];
        if (r0.key === "random") {
          _randomSeed = ((_randomSeed * 1664525 + 1013904223 + Date.now()) >>> 0) || 1;
          _applySortChange(true);
          if (typeof toast === "function") toast("🎲 已重新随机排序");
          return;
        }
        r0.dir = r0.dir === "asc" ? "desc" : "asc";
        _applySortChange(true);
      });
    }

    document.addEventListener("click", (e) => {
      if (!_sortPopEl || !_sortPopEl.classList.contains("open")) return;
      const t = document.getElementById("btnGameSortMenu");
      if (_sortPopEl.contains(e.target) || (t && t.contains(e.target))) return;
      _closeSortPopover();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && _sortPopEl && _sortPopEl.classList.contains("open")) {
        _closeSortPopover();
      }
    });
    window.addEventListener("resize", () => {
      if (_sortPopEl && _sortPopEl.classList.contains("open")) _positionSortPopover();
    });
    window.addEventListener("scroll", (e) => {
      if (!_sortPopEl || !_sortPopEl.classList.contains("open")) return;
      if (e.target && _sortPopEl.contains(e.target)) return;
      const trigEl = document.getElementById("btnGameSortMenu");
      if (!trigEl) { _closeSortPopover(); return; }
      const r = trigEl.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || r.width === 0) {
        _closeSortPopover();
      } else {
        _positionSortPopover();
      }
    }, true);

    const b = document.getElementById("btnBatchRatings");
    if (b) b.addEventListener("click", () => gcBatchRefreshRatings());
    const s = document.getElementById("btnSettingsBatchRatings");
    if (s) s.addEventListener("click", () => gcBatchRefreshRatings());
  });
})();
