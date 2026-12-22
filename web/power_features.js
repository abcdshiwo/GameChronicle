/* ============================================================================
   GameChronicle Power Features:
   1. 🏆 Steam / PlayStation / Xbox Achievements & Trophies Browser
   2. 🚀 Game Direct Launch & Windows Explorer Directory Locator
   3. 🧩 MOD Scanner, Manager & Safe ZIP/File Importer
   4. 🏷️ Steam-Style Dynamic Collections & AI Auto-Tagging
   ============================================================================ */
(() => {
  const pf = {
    collections: [],
    activeColId: null,
    activeTagFilter: "",
    achState: { gameId: null, items: [], filter: "all", plat: "", q: "" },
    modsState: { gameId: null, mods: [], modDirs: [], installDir: "", workshopDir: "" },
    launchInfo: null,
    launchReqSeq: 0,
    achReqSeq: 0,
    gachReqSeq: 0,
    modsReqSeq: 0,
    busy: {},
    _achSearchTimer: null,
  };

  function _esc(s) {
    if (typeof esc === "function") return esc(s);
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function _fmtBytes(b) {
    const n = Number(b || 0);
    if (n <= 0) return "0 B";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  /* ============================================================================
     1. 🚀 DIRECT GAME LAUNCH, MULTI-SERVER / PLATFORM PICKER & EXPLORER LOCATOR
     ============================================================================ */
  function _closeLaunchPop() {
    const pop = document.getElementById("detailLaunchPop");
    if (pop) pop.style.display = "none";
  }

  document.addEventListener("click", (e) => {
    const tgt = e.target;
    if (!tgt || !tgt.closest) return;

    const grp = document.getElementById("detailLaunchGroup");
    if (grp && !grp.contains(tgt)) _closeLaunchPop();

    const dirProfBtn = tgt.closest("[data-pf-dir-profile]");
    if (dirProfBtn) {
      e.stopPropagation();
      window.openActiveGameDir("", dirProfBtn.dataset.pfDirProfile || "");
      return;
    }
    const launchRow = tgt.closest("[data-pf-launch-id]");
    if (launchRow) {
      window.launchActiveGame(launchRow.dataset.pfLaunchId || "");
      return;
    }
    const defBtn = tgt.closest("[data-pf-default-launch]");
    if (defBtn) {
      window.pfPickDefaultLaunch(defBtn.dataset.pfDefaultLaunch || "");
      return;
    }
    const quickBtn = tgt.closest("[data-pf-quick-launcher]");
    if (quickBtn) {
      window.pfQuickAddLauncher(quickBtn.dataset.pfQuickLauncher || "");
      return;
    }
    const openPathBtn = tgt.closest("[data-pf-open-path]");
    if (openPathBtn) {
      window.openActiveGameDir(openPathBtn.dataset.pfOpenPath || "");
      return;
    }
    const delModBtn = tgt.closest("[data-pf-del-mod-id]");
    if (delModBtn) {
      window.pfDeleteMod(Number(delModBtn.dataset.pfDelModId), delModBtn.dataset.pfDelModName || "");
      return;
    }
    const delColBtn = tgt.closest("[data-pf-del-col-id]");
    if (delColBtn) {
      e.stopPropagation();
      window.pfDeleteCollection(Number(delColBtn.dataset.pfDelColId), delColBtn.dataset.pfDelColName || "");
      return;
    }
  });

  const _NON_PC_CONSOLE_PLATFORMS = new Set([
    "PlayStation", "Switch / NS2", "Xbox 主机", "掌机实机",
    "PS5", "PS4", "PS3", "PS2", "PS1", "PSV", "PSP",
    "Xbox 360", "Xbox One", "Xbox Series", "XSX",
    "Switch", "NS2", "3DS", "NDS", "GBA", "GBC", "GB", "Wii", "Wii U",
  ]);
  const _XBOX_CONSOLE_SUBS = new Set(["XSX", "Xbox Series", "Xbox Series X/S", "Xbox One", "Xbox 360", "Xbox"]);
  const _PC_ONLY_PLATFORMS = new Set([
    "Steam", "Epic Games", "GOG", "Ubisoft", "EA App", "Battle.net", "WeGame", "Windows", "模拟器", "PC",
  ]);
  const _MODERN_CONSOLE_SUBS = new Set(["PS5", "PS4", "XSX", "Xbox One", "NS2", "Switch", "Switch 模拟", "PC XGP"]);
  const _RARITY_RANK = { UR: 7, SSR: 6, SR: 5, R: 4, N: 3, C: 2, D: 1 };

  function _getGameObjById(gameId) {
    const gid = Number(gameId || 0);
    if (!gid) return null;
    const list = (window.state && window.state.games) || [];
    const hit = list.find((x) => Number(x.id) === gid);
    if (hit) return hit;
    if (window.state && window.state.activeGame && Number(window.state.activeGame.id) === gid) {
      return window.state.activeGame;
    }
    return null;
  }

  function _isGamePlatformLaunchable(g, info) {
    if (info && info.platform_launchable === false) return false;
    if (!g) return info ? info.platform_launchable !== false : false;
    if (String(g.launch_cmd || "").trim()) return true;
    if (info && Array.isArray(info.custom_profiles) && info.custom_profiles.length > 0) return true;
    if (info && info.can_open_dir) return true;
    const slots = [];
    if (g.platform) slots.push([String(g.platform).trim(), String(g.sub_platform || "").trim()]);
    for (const b of (g.platform_breakdown || [])) {
      if (b && b.platform) slots.push([String(b.platform).trim(), String(b.sub_platform || "").trim()]);
    }
    for (const e of (g.editions || [])) {
      if (e && e.platform) slots.push([String(e.platform).trim(), String(e.sub_platform || "").trim()]);
    }
    if (!slots.length) return info ? info.platform_launchable !== false : true;
    const hasPcSlot = slots.some(([plat, sub]) => (
      _PC_ONLY_PLATFORMS.has(plat) || (plat === "Xbox / XGP" && !_XBOX_CONSOLE_SUBS.has(sub))
    ));
    if (hasPcSlot) return true;
    const allNonPcConsole = slots.every(([plat, sub]) => (
      _NON_PC_CONSOLE_PLATFORMS.has(plat) || (plat === "Xbox / XGP" && _XBOX_CONSOLE_SUBS.has(sub))
    ));
    if (allNonPcConsole) return false;
    return info ? info.platform_launchable !== false : true;
  }

  function _applyLaunchInfoUI(info, gameObj = null) {
    pf.launchInfo = info;
    const g = gameObj || _getGameObjById((info && info.game_id) || (window.state && window.state.activeGameId));
    const grp = document.getElementById("detailLaunchGroup");
    const btnL = document.getElementById("btnDetailLaunchGame");
    const btnP = document.getElementById("btnDetailLaunchPicker");
    const btnD = document.getElementById("btnDetailOpenDir");
    const opts = (info && info.options) || [];
    const launchablePlat = info ? _isGamePlatformLaunchable(g, info) : false;
    const canLaunch = Boolean(info && launchablePlat && info.can_launch);

    if (grp) {
      // Hide launch controls completely for pure non-PC console platforms (PlayStation / Switch / NS2 / Xbox console / handhelds)
      grp.style.display = launchablePlat ? "inline-flex" : "none";
    }
    if (btnL && launchablePlat) {
      btnL.classList.toggle("btn-accent", canLaunch);
      btnL.classList.toggle("btn-outline", !canLaunch);
      btnL.textContent = canLaunch ? (info.launch_label || "🚀 启动游戏") : "⚙ 配置启动";
      const actOpt = info.active_option || {};
      const viaHint = actOpt.server ? ` [${actOpt.server}]` : "";
      btnL.title = canLaunch
        ? `启动方式：${info.launch_target}${viaHint}${opts.length > 1 ? `（共 ${opts.length} 个启动项，点右侧 ▾ 切换）` : ""}`
        : "尚未配置可用的本机启动路径，点击可管理启动项或用「智能整理」自动匹配";
    }
    if (btnP && launchablePlat) {
      btnP.classList.toggle("btn-accent", canLaunch);
      btnP.classList.toggle("btn-outline", !canLaunch);
      btnP.innerHTML = opts.length > 1 ? `<span class="gc-launch-cnt">${opts.length}</span>▾` : "▾";
      btnP.title = opts.length > 1
        ? `共 ${opts.length} 个分服 / 平台启动项，点击切换或管理`
        : "配置平台 / 分服启动项";
    }
    if (btnD) {
      const canDir = Boolean(info && info.can_open_dir);
      // Hide directory locator button when pure non-PC console has no local install/ROM folder
      btnD.style.display = (!launchablePlat && !canDir) ? "none" : "";
      btnD.disabled = !canDir;
      btnD.title = canDir
        ? `打开位置：${info.open_dir_target}`
        : "暂未定位到此游戏的本机安装目录或 ROM 文件";
    }
  }

  window.refreshDetailLaunchButtons = async (gameId, gameObj = null) => {
    _closeLaunchPop();
    const reqSeq = ++pf.launchReqSeq;
    const grp = document.getElementById("detailLaunchGroup");
    const btnL = document.getElementById("btnDetailLaunchGame");
    const btnD = document.getElementById("btnDetailOpenDir");
    if (grp) grp.style.display = "none";
    if (btnL) { btnL.textContent = "🚀 检测启动..."; btnL.disabled = false; }
    if (btnD) { btnD.style.display = "none"; btnD.disabled = true; }
    try {
      const info = await api(`/api/games/${gameId}/launch-info`);
      if (reqSeq !== pf.launchReqSeq || (window.state && window.state.activeGameId !== gameId)) return;
      _applyLaunchInfoUI(info, gameObj);
    } catch {
      if (reqSeq !== pf.launchReqSeq || (window.state && window.state.activeGameId !== gameId)) return;
      pf.launchInfo = null;
      if (grp) grp.style.display = "none";
      if (btnD) btnD.style.display = "none";
    }
  };

  window.toggleLaunchPopover = (ev) => {
    if (ev) ev.stopPropagation();
    const pop = document.getElementById("detailLaunchPop");
    if (!pop) return;
    if (pop.style.display !== "none") { _closeLaunchPop(); return; }
    const info = pf.launchInfo || {};
    const opts = info.options || [];
    const activeId = info.active_option_id || "";
    const rowsHtml = opts.length
      ? opts.map((o) => {
          const isAct = o.id === activeId;
          const sub = [o.server, o.platform, o.auto ? "自动检测" : "自定义"].filter(Boolean).join(" · ");
          const dirBtn = (o.install_dir || o.rom_path)
            ? `<button type="button" class="gc-lp-dir" title="打开此分服/版本目录：${_esc(o.rom_path || o.install_dir)}" data-pf-dir-profile="${_esc(o.id)}">📂</button>`
            : "";
          return `
            <div class="gc-lp-row ${isAct ? "active" : ""}" data-pf-launch-id="${_esc(o.id)}">
              <div class="gc-lp-main">
                <div class="gc-lp-lbl">${isAct ? '<span class="gc-lp-check">✓</span>' : ""}${_esc(o.label)}</div>
                <div class="gc-lp-sub">${_esc(sub || o.target)}</div>
              </div>
              ${dirBtn}
            </div>`;
        }).join("")
      : `<div class="gc-lp-empty">未自动检测到本机启动项，可在下方手动添加平台 / 分服配置</div>`;
    const activeGame = _getGameObjById(window.state && window.state.activeGameId);
    const isEmuGame = Boolean(activeGame && (activeGame.platform === "模拟器" || activeGame.platform === "掌机实机" || (activeGame.editions || []).some((e) => e.platform === "模拟器" || e.platform === "掌机实机")));
    const hasPegasusInstalled = Boolean((info.installed_launchers || []).some((l) => l.id === "pegasus"));
    pop.innerHTML = `
      <div class="gc-lp-head">选择区服 / 平台启动</div>
      <div class="gc-lp-list">${rowsHtml}</div>
      <div class="gc-lp-foot" style="display:flex;flex-direction:column;gap:5px">
        ${(isEmuGame || hasPegasusInstalled) ? `<button type="button" class="gc-lp-manage" onclick="pfLinkPegasusLauncher()">🐴 扫描并关联天马启动器</button>` : ""}
        ${isEmuGame ? `<button type="button" class="gc-lp-manage" onclick="pfOpenEmuCenterForActiveGame()">🤖 AI 推荐 / 安装或更换模拟器</button>` : ""}
        <button type="button" class="gc-lp-manage" onclick="openLaunchProfileManager()">⚙ 管理分服 / 平台启动项</button>
      </div>`;
    pop.style.display = "block";
  };

  window.pfLinkPegasusLauncher = async () => {
    _closeLaunchPop();
    const gid = window.state && window.state.activeGameId;
    if (pf.busy.pegasusLink) return;
    pf.busy.pegasusLink = true;
    try {
      const res = await api("/api/emulators/link-pegasus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefer_pegasus_default: false }),
      });
      toast(res.summary_text || `已完成天马启动器关联（共 ${res.total_pegasus_ready || 0} 款就绪）`);
      if (gid) {
        await window.refreshDetailLaunchButtons(gid);
        if (document.getElementById("launchProfileModal")?.classList.contains("open")) {
          _lpmDefaultId = (pf.launchInfo && pf.launchInfo.active_option_id) || "";
          _renderLaunchProfileModal();
        }
      }
      if (typeof loadGames === "function") loadGames();
    } catch (e) {
      toast("关联天马启动器失败：" + e.message, true);
    } finally {
      pf.busy.pegasusLink = false;
    }
  };

  window.pfOpenEmuCenterForActiveGame = () => {
    _closeLaunchPop();
    if (typeof closeModal === "function") closeModal("launchProfileModal");
    const gid = window.state && window.state.activeGameId;
    const g = _getGameObjById(gid) || {};
    const emuEd = (g.editions || []).find((e) => (e.platform === "模拟器" || e.platform === "掌机实机") && e.sub_platform);
    const ownEmuSub = (g.platform === "模拟器" || g.platform === "掌机实机") ? (g.sub_platform || "") : "";
    const sub = ownEmuSub || (emuEd ? emuEd.sub_platform : "");
    if (typeof window.openEmulatorCenter === "function") {
      window.openEmulatorCenter({ subPlatform: sub, gameId: gid, gameName: g.name || "", autoRecommend: true });
    }
  };

  window.launchActiveGame = async (profileId = "") => {
    _closeLaunchPop();
    const gid = window.state && window.state.activeGameId;
    if (!gid || pf.busy.launch) return;
    if (!profileId && pf.launchInfo && pf.launchInfo.game_id === gid && !pf.launchInfo.can_launch) {
      openLaunchProfileManager();
      return;
    }
    pf.busy.launch = true;
    const btn = document.getElementById("btnDetailLaunchGame");
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "启动中..."; }
    try {
      const res = await api(`/api/games/${gid}/launch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: profileId || "", auto_track: true }),
      });
      if (res && res.info && window.state && window.state.activeGameId === gid) _applyLaunchInfoUI(res.info);
      toast(res.message || "已启动游戏！");
      if (window.playAnimeSfx) window.playAnimeSfx("nav");
    } catch (e) {
      toast(e.message, true);
    } finally {
      pf.busy.launch = false;
      const curBtn = document.getElementById("btnDetailLaunchGame");
      if (curBtn && window.state && window.state.activeGameId === gid) {
        curBtn.disabled = false;
        curBtn.textContent = (pf.launchInfo && pf.launchInfo.game_id === gid && pf.launchInfo.can_launch && pf.launchInfo.launch_label) || old || "🚀 启动游戏";
      }
    }
  };

  window.openActiveGameDir = async (explicitPath = "", profileId = "") => {
    _closeLaunchPop();
    const gid = window.state && window.state.activeGameId;
    if (!gid) return;
    const pid = profileId || (pf.launchInfo && pf.launchInfo.game_id === gid ? (pf.launchInfo.active_option_id || "") : "");
    try {
      const res = await api(`/api/games/${gid}/open-dir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: explicitPath || "", profile_id: explicitPath ? "" : pid }),
      });
      toast(`已在资源管理器打开：${res.opened || "游戏目录"}`);
    } catch (e) {
      toast(e.message, true);
    }
  };

  /* --- Launch Profiles / Multi-Server Manager Modal --- */
  function _ensureLaunchProfileModal() {
    let m = document.getElementById("launchProfileModal");
    if (m) return m;
    m = document.createElement("div");
    m.className = "modal-backdrop";
    m.id = "launchProfileModal";
    m.innerHTML = `
      <div class="modal modal-lg" style="max-width:680px">
        <div class="modal-head">
          <h3>🚀 平台与分服启动项管理</h3>
          <button class="icon-btn" type="button" onclick="closeModal('launchProfileModal')">✕</button>
        </div>
        <div class="modal-body" id="launchProfileBody"></div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm btn-ghost" onclick="closeModal('launchProfileModal')">取消</button>
          <button type="button" class="btn btn-sm btn-accent" id="btnSaveLaunchProfiles">💾 保存启动配置</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener("click", (e) => { if (e.target === m) closeModal("launchProfileModal"); });
    m.querySelector("#btnSaveLaunchProfiles").addEventListener("click", _saveLaunchProfiles);
    return m;
  }

  let _lpmDraft = [];
  let _lpmDefaultId = "";

  function _renderLaunchProfileModal() {
    const body = document.getElementById("launchProfileBody");
    if (!body) return;
    const info = pf.launchInfo || {};
    const autoOpts = (info.options || []).filter((o) => o.auto);
    const launchers = info.installed_launchers || [];

    const autoHtml = autoOpts.length
      ? `<div class="gc-lpm-sec">
          <div class="gc-lpm-title">已自动识别的启动项</div>
          <div class="gc-lpm-auto-list">
            ${autoOpts.map((o) => `
              <div class="gc-lpm-auto-item ${_lpmDefaultId === o.id ? "active" : ""}">
                <div style="min-width:0;flex:1">
                  <strong>${_esc(o.label)}</strong>
                  <div class="muted" style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_esc(o.target)}${o.args && o.args.length ? " " + _esc(o.args.join(" ")) : ""}</div>
                </div>
                <button type="button" class="btn btn-sm ${_lpmDefaultId === o.id ? "btn-accent" : "btn-outline"}" data-pf-default-launch="${_esc(o.id)}">${_lpmDefaultId === o.id ? "✓ 默认" : "设为默认"}</button>
              </div>`).join("")}
          </div>
        </div>`
      : "";

    const quickHtml = launchers.length
      ? `<div class="gc-lpm-quick">
          <span class="muted" style="font-size:11.5px">快捷填入本机平台：</span>
          ${launchers.map((l) => `<button type="button" class="chip-btn" data-pf-quick-launcher="${_esc(l.id)}">+ ${_esc(l.label)}</button>`).join("")}
        </div>`
      : "";

    const customHtml = _lpmDraft.length
      ? _lpmDraft.map((p, i) => `
          <div class="gc-lpm-card" data-idx="${i}">
            <div class="gc-lpm-row2">
              <input type="text" class="input input-sm" value="${_esc(p.label || "")}" placeholder="名称（如：国服 · WeGame / 台服 · Riot）" oninput="pfEditLaunchDraft(${i},'label',this.value)" />
              <input type="text" class="input input-sm" value="${_esc(p.server || "")}" placeholder="区服标签（如：国服/亚服/国际服）" style="max-width:160px" oninput="pfEditLaunchDraft(${i},'server',this.value)" />
              <select class="input input-sm" style="max-width:120px" onchange="pfEditLaunchDraft(${i},'kind',this.value)">
                <option value="launcher" ${p.kind === "launcher" ? "selected" : ""}>平台启动器</option>
                <option value="uri" ${p.kind === "uri" ? "selected" : ""}>URI 协议</option>
                <option value="exe" ${p.kind === "exe" ? "selected" : ""}>游戏 EXE</option>
                <option value="custom" ${p.kind === "custom" ? "selected" : ""}>自定义命令</option>
              </select>
            </div>
            <div class="gc-lpm-row2">
              <input type="text" class="input input-sm" value="${_esc(p.target || "")}" placeholder="启动器 EXE 路径或协议（如 E:\\WeGame\\wegame.exe / steam://...）" oninput="pfEditLaunchDraft(${i},'target',this.value)" />
              <button type="button" class="btn btn-sm btn-outline" onclick="pfBrowseLaunchExe(${i})">📄 选程序</button>
            </div>
            <div class="gc-lpm-row2">
              <input type="text" class="input input-sm" value="${_esc(Array.isArray(p.args) ? p.args.join(" ") : (p.args || ""))}" placeholder="可选启动参数（如 --launch-product=league_of_legends --launch-patchline=live）" oninput="pfEditLaunchDraft(${i},'args',this.value)" />
            </div>
            <div class="gc-lpm-row2">
              <input type="text" class="input input-sm" value="${_esc(p.install_dir || "")}" placeholder="对应游戏安装目录（点击「定位目录」时打开此文件夹）" oninput="pfEditLaunchDraft(${i},'install_dir',this.value)" />
              <button type="button" class="btn btn-sm btn-outline" onclick="pfBrowseLaunchDir(${i})">📂 选目录</button>
              <button type="button" class="btn btn-sm ${_lpmDefaultId === p.id ? "btn-accent" : "btn-ghost"}" data-pf-default-launch="${_esc(p.id)}">${_lpmDefaultId === p.id ? "✓ 默认" : "设默认"}</button>
              <button type="button" class="btn btn-sm btn-ghost" style="color:var(--danger,#ef4444)" onclick="pfRemoveLaunchDraft(${i})">删除</button>
            </div>
          </div>`).join("")
      : `<div class="muted" style="font-size:12px;padding:8px 0">暂无自定义分服/平台启动项，可点下方快捷填入或新增。</div>`;

    const activeGame = _getGameObjById(window.state && window.state.activeGameId);
    const isEmuGame = Boolean(activeGame && (activeGame.platform === "模拟器" || activeGame.platform === "掌机实机" || (activeGame.editions || []).some((e) => e.platform === "模拟器" || e.platform === "掌机实机")));
    const emuBanner = isEmuGame
      ? `<div class="gc-lpm-sec" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:10px;background:rgba(var(--accent-rgb),0.09);border:1px solid rgba(var(--accent-rgb),0.28);margin-bottom:12px">
          <div style="font-size:12.5px"><strong>🕹 天马启动器 & 独立模拟器管理</strong><div class="muted" style="font-size:11.5px">自动读取天马 G (Pegasus) 启动配置，或让 AI 按平台推荐并一键安装新模拟器</div></div>
          <div class="row-inline" style="gap:6px;flex-wrap:wrap">
            <button type="button" class="btn btn-sm btn-outline" onclick="pfLinkPegasusLauncher()">🐴 扫描关联天马启动器</button>
            <button type="button" class="btn btn-sm btn-accent" onclick="pfOpenEmuCenterForActiveGame()">🤖 AI 推荐 / 安装模拟器</button>
          </div>
        </div>`
      : "";

    body.innerHTML = `
      ${emuBanner}
      ${autoHtml}
      <div class="gc-lpm-sec">
        <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
          <div class="gc-lpm-title" style="margin:0">自定义分服 / 平台启动项</div>
          <button type="button" class="btn btn-sm btn-outline" onclick="pfAddBlankLaunchDraft()">+ 新增分服启动项</button>
        </div>
        ${quickHtml}
        <div class="gc-lpm-list">${customHtml}</div>
      </div>`;
  }

  window.openLaunchProfileManager = async () => {
    _closeLaunchPop();
    const gid = window.state && window.state.activeGameId;
    if (!gid) return;
    _ensureLaunchProfileModal();
    if (!pf.launchInfo || pf.launchInfo.game_id !== gid) {
      try {
        const fetched = await api(`/api/games/${gid}/launch-info`);
        if (window.state && window.state.activeGameId !== gid) return;
        pf.launchInfo = fetched;
      } catch { }
    }
    const info = pf.launchInfo || {};
    _lpmDraft = JSON.parse(JSON.stringify(info.custom_profiles || [])).map((p, idx) => ({
      id: p.id || `custom:${Date.now()}_${idx}`,
      label: p.label || "",
      server: p.server || "",
      platform: p.platform || "",
      kind: p.kind || "launcher",
      target: p.target || "",
      args: Array.isArray(p.args) ? p.args.join(" ") : (p.args || ""),
      install_dir: p.install_dir || "",
    }));
    _lpmDefaultId = info.active_option_id || "";
    _renderLaunchProfileModal();
    openModal("launchProfileModal");
  };

  window.pfPickDefaultLaunch = (id) => { _lpmDefaultId = id; _renderLaunchProfileModal(); };
  window.pfEditLaunchDraft = (idx, key, val) => { if (_lpmDraft[idx]) _lpmDraft[idx][key] = val; };
  window.pfRemoveLaunchDraft = (idx) => { _lpmDraft.splice(idx, 1); _renderLaunchProfileModal(); };
  window.pfAddBlankLaunchDraft = () => {
    const id = `custom:${Date.now()}`;
    _lpmDraft.push({ id, label: "", server: "", platform: "", kind: "launcher", target: "", args: "", install_dir: "" });
    _renderLaunchProfileModal();
  };
  window.pfQuickAddLauncher = (lid) => {
    const l = ((pf.launchInfo && pf.launchInfo.installed_launchers) || []).find((x) => x.id === lid);
    if (!l) return;
    const id = `custom:${lid}_${Date.now()}`;
    const srv = lid === "wegame" || lid === "hoyoplay_cn" ? "国服" : (lid === "riot" || lid === "hoyoplay_global" ? "国际服" : "");
    _lpmDraft.push({
      id,
      label: srv ? `${srv} · ${l.label}` : `${l.label} 启动`,
      server: srv,
      platform: l.label,
      kind: "launcher",
      target: l.exe,
      args: "",
      install_dir: (pf.launchInfo && pf.launchInfo.install_dir) || "",
    });
    _lpmDefaultId = id;
    _renderLaunchProfileModal();
  };
  window.pfBrowseLaunchExe = async (idx) => {
    try {
      const r = await api("/api/system/browse-exe", { method: "POST" });
      if (r && r.ok && r.path && _lpmDraft[idx]) {
        _lpmDraft[idx].target = r.path;
        _renderLaunchProfileModal();
      }
    } catch (e) { toast(e.message, true); }
  };
  window.pfBrowseLaunchDir = async (idx) => {
    try {
      const r = await api("/api/sources/browse", { method: "POST" });
      if (r && r.ok && r.path && _lpmDraft[idx]) {
        _lpmDraft[idx].install_dir = r.path;
        _renderLaunchProfileModal();
      }
    } catch (e) { toast(e.message, true); }
  };

  async function _saveLaunchProfiles() {
    const gid = window.state && window.state.activeGameId;
    if (!gid || pf.busy.saveLaunch) return;
    pf.busy.saveLaunch = true;
    const btn = document.getElementById("btnSaveLaunchProfiles");
    const oldTxt = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "保存中..."; }
    const clean = _lpmDraft.filter((p) => (p.target || "").trim());
    try {
      const res = await api(`/api/games/${gid}/launch-profiles`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ launch_profiles: clean, default_launch_id: _lpmDefaultId }),
      });
      if (res && res.info && window.state && window.state.activeGameId === gid) _applyLaunchInfoUI(res.info);
      closeModal("launchProfileModal");
      toast("启动与分服配置已保存");
    } catch (e) { toast(e.message, true); }
    finally {
      pf.busy.saveLaunch = false;
      if (btn) { btn.disabled = false; btn.textContent = oldTxt || "💾 保存启动配置"; }
    }
  }

  /* ============================================================================
     2. 🏆 ACHIEVEMENTS / TROPHIES DETAIL BROWSER (Game Tab + Global Overview)
     ============================================================================ */
  function _trophyBadgeHtml(a) {
    const t = String(a.trophy_type || "").toLowerCase();
    if (t === "platinum") return `<span class="pf-trophy-badge platinum">🏆 白金杯</span>`;
    if (t === "gold") return `<span class="pf-trophy-badge gold">🥇 金杯</span>`;
    if (t === "silver") return `<span class="pf-trophy-badge silver">🥈 银杯</span>`;
    if (t === "bronze") return `<span class="pf-trophy-badge bronze">🥉 铜杯</span>`;
    if (t === "xbox" && a.gamerscore > 0) return `<span class="pf-trophy-badge xbox">🟢 ${a.gamerscore}G</span>`;
    return "";
  }

  function renderGameAchievementsUI() {
    const root = document.getElementById("detailAchievementsRoot");
    if (!root) return;
    const { gameId, items, filter, plat, q } = pf.achState;
    const badge = document.getElementById("detailAchTabBadge");
    const unlockedCnt = items.filter((a) => a.unlocked).length;
    if (badge) {
      if (items.length > 0) {
        badge.style.display = "inline-flex";
        badge.textContent = `${unlockedCnt}/${items.length}`;
      } else {
        badge.style.display = "none";
      }
    }

    const plats = [...new Set(items.map((a) => a.platform).filter(Boolean))];
    const qLow = (q || "").trim().toLowerCase();
    const filtered = items.filter((a) => {
      if (plat && a.platform !== plat) return false;
      if (filter === "unlocked" && !a.unlocked) return false;
      if (filter === "locked" && a.unlocked) return false;
      if (filter === "rare" && !(a.rarity_pct != null && a.rarity_pct <= 10 || ["gold", "platinum"].includes(String(a.trophy_type || "").toLowerCase()))) return false;
      if (qLow && !`${a.title} ${a.description}`.toLowerCase().includes(qLow)) return false;
      return true;
    });

    const pct = items.length ? Math.round((unlockedCnt / items.length) * 100) : 0;
    const rareCnt = items.filter((a) => a.unlocked && ((a.rarity_pct != null && a.rarity_pct <= 10) || ["gold", "platinum"].includes(String(a.trophy_type || "").toLowerCase()))).length;

    const cardsHtml = filtered.map((a) => {
      const isRare = (a.rarity_pct != null && a.rarity_pct <= 10) || ["gold", "platinum"].includes(String(a.trophy_type || "").toLowerCase());
      const icoUrl = a.unlocked ? (a.icon_url || a.icon_gray_url) : (a.icon_gray_url || a.icon_url);
      const icoHtml = icoUrl
        ? `<img class="pf-ach-icon" src="${_esc(icoUrl)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="" />`
        : `<div class="pf-ach-icon">${a.unlocked ? "🏆" : "🔒"}</div>`;
      const descTxt = (!a.unlocked && a.hidden && !a.description) ? "隐藏成就（解锁后揭晓详情）" : (a.description || "暂无描述");
      return `
        <div class="pf-ach-card ${a.unlocked ? "" : "locked"} ${a.unlocked && isRare ? "rare" : ""}">
          ${icoHtml}
          <div style="min-width:0">
            <div class="pf-ach-title">
              <span>${_esc(a.title)}</span>
              ${_trophyBadgeHtml(a)}
            </div>
            <div class="pf-ach-desc">${_esc(descTxt)}</div>
            <div class="pf-ach-meta">
              <span>${a.unlocked ? `✅ ${_esc(a.unlocked_at ? a.unlocked_at.slice(0, 16) : "已解锁")}` : "🔒 未解锁"}</span>
              ${a.rarity_pct != null ? `<span>全球解锁率 ${_esc(a.rarity_pct)}%</span>` : ""}
              <span class="badge" style="font-size:10px;padding:1px 6px">${_esc(a.platform)}</span>
            </div>
          </div>
        </div>
      `;
    }).join("") || `<div class="empty-state" style="grid-column:1/-1">没有符合筛选条件的成就 / 奖杯</div>`;

    const existingGrid = items.length ? root.querySelector("#pfAchGrid") : null;
    if (existingGrid && root.dataset.achGameId === String(gameId) && root.dataset.achCount === String(items.length)) {
      existingGrid.innerHTML = cardsHtml;
      root.querySelectorAll("[data-ach-flt]").forEach((b) => b.classList.toggle("active", b.dataset.achFlt === filter));
      const pSel = root.querySelector("#pfAchPlatSel");
      if (pSel && pSel.value !== plat) pSel.value = plat;
      return;
    }

    root.dataset.achGameId = String(gameId || "");
    root.dataset.achCount = String(items.length);
    root.innerHTML = `
      <div class="panel">
        <div class="pf-ach-header">
          <div>
            <h3 style="margin:0">🏆 成就 / 奖杯进度明细</h3>
            <div class="muted" style="font-size:12px;margin-top:2px">
              ${items.length ? `已解锁 <strong>${unlockedCnt}</strong> / ${items.length} 项（${pct}%）${rareCnt ? ` · 稀有/金白金 ${rareCnt} 项` : ""}` : "支持实时同步 Steam 成就、PlayStation 奖杯（铜/银/金/白金）、Xbox 成就及本机 GOG Galaxy 缓存"}
            </div>
          </div>
          <div class="row-inline" style="gap:8px">
            <button type="button" class="btn btn-sm btn-accent" id="btnSyncGameAch" onclick="syncGameAchievementsNow(${Number(gameId) || 0})">↻ 同步此游戏成就 / 奖杯</button>
          </div>
        </div>
        ${items.length ? `
          <div class="pf-ach-progress-bar"><div class="pf-ach-progress-fill" style="width:${pct}%"></div></div>
          <div class="pf-ach-filters">
            <div class="period-pills">
              <button type="button" class="pill ${filter === "all" ? "active" : ""}" data-ach-flt="all" onclick="pfSetAchFilter('all')">全部 (${items.length})</button>
              <button type="button" class="pill ${filter === "unlocked" ? "active" : ""}" data-ach-flt="unlocked" onclick="pfSetAchFilter('unlocked')">已解锁 (${unlockedCnt})</button>
              <button type="button" class="pill ${filter === "locked" ? "active" : ""}" data-ach-flt="locked" onclick="pfSetAchFilter('locked')">未解锁 (${items.length - unlockedCnt})</button>
              <button type="button" class="pill ${filter === "rare" ? "active" : ""}" data-ach-flt="rare" onclick="pfSetAchFilter('rare')">✨ 稀有 / 金白金</button>
            </div>
            ${plats.length > 1 ? `
              <select class="input input-sm" id="pfAchPlatSel" style="width:130px" onchange="pfSetAchPlat(this.value)">
                <option value="">全部平台</option>
                ${plats.map((p) => `<option value="${_esc(p)}" ${plat === p ? "selected" : ""}>${_esc(p)}</option>`).join("")}
              </select>
            ` : ""}
            <input type="text" id="pfAchSearchInp" class="input input-sm" style="flex:1;min-width:170px;max-width:280px" placeholder="搜索成就名称或解锁条件..." value="${_esc(q)}" oninput="pfSetAchSearch(this.value)" />
          </div>
          <div class="pf-ach-grid" id="pfAchGrid">${cardsHtml}</div>
        ` : `<div class="empty-state">暂未缓存该游戏的逐条成就明细。点击上方「↻ 同步此游戏成就 / 奖杯」即可从 Steam / PlayStation / Xbox / 本机 GOG Galaxy 拉取完整列表！</div>`}
      </div>
    `;
  }

  window.pfSetAchFilter = (f) => { pf.achState.filter = f; renderGameAchievementsUI(); };
  window.pfSetAchPlat = (p) => { pf.achState.plat = p; renderGameAchievementsUI(); };
  window.pfSetAchSearch = (q) => {
    pf.achState.q = q;
    if (pf._achSearchTimer) clearTimeout(pf._achSearchTimer);
    pf._achSearchTimer = setTimeout(() => { pf._achSearchTimer = null; renderGameAchievementsUI(); }, q ? 90 : 0);
  };

  window.loadGameAchievementsTab = async (gameId) => {
    const reqSeq = ++pf.achReqSeq;
    pf.achState.gameId = gameId;
    pf.achState.filter = "all";
    pf.achState.plat = "";
    pf.achState.q = "";
    const root = document.getElementById("detailAchievementsRoot");
    if (root) {
      root.dataset.achGameId = "";
      root.innerHTML = `<div class="panel"><div class="empty-state">正在加载成就与奖杯记录...</div></div>`;
    }
    try {
      const res = await api(`/api/games/${gameId}/achievements`);
      if (reqSeq !== pf.achReqSeq || pf.achState.gameId !== gameId) return;
      pf.achState.items = res.achievements || [];
      renderGameAchievementsUI();
    } catch (e) {
      if (reqSeq !== pf.achReqSeq || pf.achState.gameId !== gameId) return;
      if (root) root.innerHTML = `<div class="panel"><div class="empty-state">加载失败：${_esc(e.message)}</div></div>`;
    }
  };

  window.syncGameAchievementsNow = async (gameId) => {
    if (!gameId || pf.busy.syncAch) return;
    pf.busy.syncAch = true;
    const reqSeq = ++pf.achReqSeq;
    const btn = document.getElementById("btnSyncGameAch");
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "同步中..."; }
    try {
      const res = await api(`/api/games/${gameId}/achievements/sync`, { method: "POST" });
      if (res.game && typeof syncCachedGame === "function") syncCachedGame(res.game);
      if (reqSeq === pf.achReqSeq && pf.achState.gameId === gameId) {
        const root = document.getElementById("detailAchievementsRoot");
        if (root) root.dataset.achGameId = "";
        pf.achState.items = res.achievements || [];
        renderGameAchievementsUI();
      }
      const msg = (res.messages || []).join("；") || `已同步 ${res.synced_count || 0} 项成就`;
      toast(msg, res.synced_count === 0 && !(res.achievements && res.achievements.length));
    } catch (e) {
      toast("同步失败：" + e.message, true);
    } finally {
      pf.busy.syncAch = false;
      const curBtn = document.getElementById("btnSyncGameAch");
      if (curBtn) { curBtn.disabled = false; curBtn.textContent = old || "↻ 同步此游戏成就 / 奖杯"; }
    }
  };

  window.batchSyncAllAchievements = async (onlyMissing = true, scope = "played", workers = 8) => {
    try {
      const res = await api("/api/achievements/batch-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ only_missing: onlyMissing, scope, workers }),
      });
      if (res && res.task && typeof attachSubmittedTask === "function") {
        if (attachSubmittedTask(res.task, true)) {
          toast(`全库成就/奖杯同步（${workers}路并发）已转入后台，完成后自动刷新！`);
        }
      }
    } catch (e) { toast("启动成就同步失败：" + e.message, true); }
  };

  window.openGlobalAchievementsModal = async () => {
    if (typeof openModal === "function") openModal("globalAchModal");
    const body = document.getElementById("globalAchBody");
    if (!body) return;
    const reqSeq = ++pf.gachReqSeq;
    body.innerHTML = `<div class="empty-state">正在汇总全平台成就与奖杯档案...</div>`;
    try {
      const d = await api("/api/achievements/overview");
      if (reqSeq !== pf.gachReqSeq) return;
      const pct = d.total_available > 0 ? ((d.total_unlocked / d.total_available) * 100).toFixed(1) : "0.0";
      body.innerHTML = `
        <div class="pf-gach-kpis">
          <div class="pf-gach-kpi"><strong>${Number(d.total_unlocked || 0).toLocaleString()}</strong><span>全平台已解锁成就 / 奖杯</span></div>
          <div class="pf-gach-kpi"><strong>${Number(d.total_rare || 0).toLocaleString()}</strong><span>稀有 / 金白金奖杯</span></div>
          <div class="pf-gach-kpi"><strong>${Number(d.perfect_games || 0)}</strong><span>完美白金 / 全成就游戏</span></div>
          <div class="pf-gach-kpi"><strong>${pct}%</strong><span>平均收集完成度 (${d.detailed_cached_games || 0} 款已缓存明细)</span></div>
        </div>
        ${(d.recent_unlocked || []).length ? `
          <div style="margin-bottom:14px">
            <h4 style="margin:0 0 8px">✨ 最近解锁的成就 / 奖杯明细</h4>
            <div class="pf-ach-grid">
              ${d.recent_unlocked.slice(0, 12).map((a) => `
                <div class="pf-ach-card" style="cursor:pointer" onclick="closeModal('globalAchModal'); openGameDetailToTab(${Number(a.game_id) || 0}, 'achievements')">
                  ${a.icon_url ? `<img class="pf-ach-icon" src="${_esc(a.icon_url)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt=""/>` : `<div class="pf-ach-icon">🏆</div>`}
                  <div style="min-width:0">
                    <div class="pf-ach-title">${_esc(a.title)} ${_trophyBadgeHtml(a)}</div>
                    <div class="pf-ach-desc">${_esc(a.game_name)} · ${_esc(a.description || "")}</div>
                    <div class="pf-ach-meta"><span>${_esc((a.unlocked_at || "").slice(0, 16) || "已解锁")}</span>${a.rarity_pct != null ? `<span>${_esc(a.rarity_pct)}%</span>` : ""}</div>
                  </div>
                </div>
              `).join("")}
            </div>
          </div>
        ` : ""}
        <div>
          <h4 style="margin:0 0 8px">🎮 成就 / 奖杯大户榜（点击任意游戏直达成就明细与同步）</h4>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:8px;max-height:42vh;overflow-y:auto">
            ${(d.top_games || []).length ? (d.top_games || []).map((g) => {
              const cov = (typeof resolveGameCoverUrl === "function") ? resolveGameCoverUrl(g, null, 240) : "";
              const gp = g.achievements_total > 0 ? Math.round((Number(g.achievements_unlocked || 0) / Number(g.achievements_total)) * 100) : 0;
              return `
                <div class="pf-gach-game-row" onclick="closeModal('globalAchModal'); openGameDetailToTab(${Number(g.id) || 0}, 'achievements')">
                  ${cov ? `<img src="${_esc(cov)}" loading="lazy" decoding="async" alt=""/>` : `<div style="width:44px;height:56px;border-radius:7px;background:var(--bg-soft);display:grid;place-items:center;font-weight:900">${_esc(String(g.name || "").slice(0, 2))}</div>`}
                  <div style="min-width:0">
                    <div style="font-weight:800;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_esc(g.name)}</div>
                    <div class="muted" style="font-size:11px">${_esc(g.platform)}${g.rare_achievements ? ` · 稀有 ${Number(g.rare_achievements)}` : ""}</div>
                  </div>
                  <strong style="color:var(--accent);font-size:13px">${Number(g.achievements_unlocked || 0)}/${Number(g.achievements_total || 0)}</strong>
                  <span class="badge ${gp >= 100 ? "badge-gold" : ""}">${gp}%</span>
                </div>
              `;
            }).join("") : `<div class="empty-state" style="grid-column:1/-1">暂无已同步成就或奖杯的游戏。在「游戏库 → 导入 → 数据校准」中绑定 Steam / PlayStation / Xbox / GOG 并运行校准即可自动汇总！</div>`}
          </div>
        </div>
      `;
    } catch (e) {
      if (reqSeq !== pf.gachReqSeq) return;
      body.innerHTML = `<div class="empty-state">加载失败：${_esc(e.message)}</div>`;
    }
  };

  window.openGameDetailToTab = async (gameId, tabName) => {
    await openGameDetail(gameId);
    const btn = document.querySelector(`#detailSubtabs .subtab[data-sub="${tabName}"]`);
    if (btn) btn.click();
  };

  /* ============================================================================
     3. 🧩 MOD SCANNER, MANAGER & SAFE IMPORTER
     ============================================================================ */
  function renderGameModsUI() {
    const root = document.getElementById("detailModsRoot");
    if (!root) return;
    const { gameId, mods, modDirs, installDir, workshopDir } = pf.modsState;
    const badge = document.getElementById("detailModTabBadge");
    if (badge) {
      if (mods.length > 0) {
        badge.style.display = "inline-flex";
        badge.textContent = String(mods.length);
      } else {
        badge.style.display = "none";
      }
      if (typeof window.gcSyncSubtabSlider === "function") window.gcSyncSubtabSlider(true);
    }

    const srcLabels = { workshop: "Steam 创意工坊", local: "游戏目录 MOD", imported: "手动导入", managed: "托管目录" };

    root.innerHTML = `
      <div class="panel">
        <div class="pf-ach-header">
          <div>
            <h3 style="margin:0">🧩 MOD 展示与一键管理</h3>
            <div class="muted" style="font-size:12px;margin-top:2px">
              自动扫描 Steam 创意工坊与常见 MOD 目录（Mods / BepInEx / UE4SS / Paks/~mods / nativePC / REFramework），支持导入 ZIP / 单文件与无损启停
            </div>
          </div>
          <div class="row-inline" style="gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-sm btn-outline" onclick="loadGameModsTab(${gameId}, true)">↻ 重新扫描 MOD</button>
            <button type="button" class="btn btn-sm btn-accent" onclick="triggerImportModPicker(${gameId})">⬆ 导入 MOD (ZIP / 文件)</button>
          </div>
        </div>

        <div class="pf-mod-dirs">
          ${installDir ? `<button type="button" class="btn btn-sm btn-ghost" data-pf-open-path="${_esc(installDir)}">📂 游戏根目录</button>` : `<span class="badge">未检测到本机安装目录（可在编辑设置中手动指定）</span>`}
          ${workshopDir ? `<button type="button" class="btn btn-sm btn-ghost" data-pf-open-path="${_esc(workshopDir)}">🛠️ 创意工坊目录</button>` : ""}
          ${modDirs.map((d, i) => `<button type="button" class="btn btn-sm btn-ghost" data-pf-open-path="${_esc(d)}">📁 MOD 目录 #${i + 1}</button>`).join("")}
        </div>

        <input type="file" id="pfModFileInput" style="display:none" accept=".zip,.pak,.dll,.asi,.esp,.esm,.esl,.bsa,.ba2,.lua,.jar,.vpk,.mod,.scs,.package,.ips,.bps,.xdelta" />

        ${mods.length ? `
          <div class="pf-mod-list">
            ${mods.map((m) => `
              <div class="pf-mod-row ${m.enabled ? "" : "disabled"}">
                <label class="checkbox-label" title="${m.source === "workshop" ? "创意工坊 MOD 由 Steam 客户端托管" : "切换启用或无损禁用"}">
                  <input type="checkbox" ${m.enabled ? "checked" : ""} ${m.source === "workshop" ? "disabled" : ""} onchange="pfToggleMod(${Number(m.id) || 0}, this.checked)" />
                </label>
                <div style="min-width:0">
                  <div class="pf-mod-title">
                    <span>${_esc(m.name)}</span>
                    <span class="badge ${m.source === "workshop" ? "badge-cyan" : "badge-green"}" style="font-size:10.5px">${_esc(srcLabels[m.source] || m.source)}</span>
                    ${m.version ? `<span class="badge" style="font-size:10.5px">v${_esc(m.version)}</span>` : ""}
                    ${!m.enabled ? `<span class="badge badge-gold" style="font-size:10.5px">已禁用</span>` : ""}
                  </div>
                  <div class="pf-mod-meta">
                    ${m.author ? `作者：${_esc(m.author)} · ` : ""}大小：${_fmtBytes(m.size_bytes)}${m.description ? ` · ${_esc(m.description)}` : ""}
                  </div>
                  <div class="pf-mod-meta" style="opacity:0.75">${_esc(m.enabled ? m.mod_path : (m.disabled_path || m.mod_path))}</div>
                </div>
                <div class="row-inline" style="gap:6px">
                  <button type="button" class="btn btn-sm btn-ghost" data-pf-open-path="${_esc(m.enabled ? m.mod_path : (m.disabled_path || m.mod_path))}" title="在资源管理器中定位此 MOD">📂</button>
                  ${m.source !== "workshop" ? `<button type="button" class="btn btn-sm btn-danger" data-pf-del-mod-id="${Number(m.id) || 0}" data-pf-del-mod-name="${_esc(m.name)}" title="移除或卸载此 MOD">✕</button>` : ""}
                </div>
              </div>
            `).join("")}
          </div>
        ` : `<div class="empty-state">暂未扫描到已安装的 MOD。你可以点击上方「⬆ 导入 MOD」直接上传 .zip 压缩包或 .pak / .dll / .esp 等单文件 MOD！</div>`}
      </div>
    `;

    const fileIn = document.getElementById("pfModFileInput");
    if (fileIn) {
      fileIn.addEventListener("change", async (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f || pf.busy.importMod) return;
        pf.busy.importMod = true;
        const fd = new FormData();
        fd.append("file", f);
        toast(`正在导入并安装 MOD「${f.name}」...`);
        try {
          const res = await api(`/api/games/${gameId}/mods/import`, { method: "POST", body: fd });
          toast(`MOD「${res.mod.name}」已安装到 ${res.target_dir}`);
          if (pf.modsState.gameId === gameId) await window.loadGameModsTab(gameId, true);
        } catch (err) {
          toast("MOD 导入失败：" + err.message, true);
        } finally {
          pf.busy.importMod = false;
          fileIn.value = "";
        }
      });
    }
  }

  window.triggerImportModPicker = () => {
    const inp = document.getElementById("pfModFileInput");
    if (inp) inp.click();
  };

  window.loadGameModsTab = async (gameId, scan = true) => {
    const reqSeq = ++pf.modsReqSeq;
    pf.modsState.gameId = gameId;
    const root = document.getElementById("detailModsRoot");
    if (root) root.innerHTML = `<div class="panel"><div class="empty-state">正在扫描游戏目录与 Steam 创意工坊 MOD...</div></div>`;
    try {
      const res = await api(`/api/games/${gameId}/mods?scan=${scan ? "true" : "false"}`);
      if (reqSeq !== pf.modsReqSeq || pf.modsState.gameId !== gameId) return;
      const prevDirs = pf.modsState.gameId === gameId ? pf.modsState : {};
      pf.modsState = {
        gameId,
        mods: res.mods || [],
        modDirs: (scan || (Array.isArray(res.mod_dirs) && res.mod_dirs.length)) ? (res.mod_dirs || []) : (prevDirs.modDirs || []),
        installDir: res.install_dir || prevDirs.installDir || "",
        workshopDir: res.workshop_dir || prevDirs.workshopDir || "",
      };
      renderGameModsUI();
    } catch (e) {
      if (reqSeq !== pf.modsReqSeq || pf.modsState.gameId !== gameId) return;
      if (root) root.innerHTML = `<div class="panel"><div class="empty-state">扫描失败：${_esc(e.message)}</div></div>`;
    }
  };

  window.pfToggleMod = async (modId, enabled) => {
    try {
      await api(`/api/mods/${modId}/toggle`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      toast(enabled ? "已启用 MOD" : "已无损禁用 MOD（随时可重新开启）");
      if (pf.modsState.gameId) await window.loadGameModsTab(pf.modsState.gameId, false);
    } catch (e) {
      toast(e.message, true);
      if (pf.modsState.gameId) await window.loadGameModsTab(pf.modsState.gameId, false);
    }
  };

  window.pfDeleteMod = async (modId, name) => {
    const ok = await showConfirm(`确定移除 MOD「${name}」并删除其本地文件吗？（创意工坊 MOD 不会被删除）`, {
      title: "卸载 MOD",
      okText: "确认卸载并清理文件",
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/mods/${modId}?delete_files=true`, { method: "DELETE" });
      toast(`已卸载 MOD「${name}」`);
      if (pf.modsState.gameId) await window.loadGameModsTab(pf.modsState.gameId, true);
    } catch (e) {
      toast(e.message, true);
    }
  };

  /* ============================================================================
     4. 🏷️ STEAM-STYLE DYNAMIC COLLECTIONS & AI AUTO-TAGGING
     ============================================================================ */
  function _describeColRules(col) {
    if (!col) return "动态分类规则";
    if (col.kind === "manual") return `手动合集（${(col.game_ids || []).length} 款）`;
    const r = col.rules || {};
    const parts = [];
    if (col.is_builtin && col.name === "待补评测佳作") {
      return "尚未撰写评测：游玩 ≥ 10h，或已玩/通关的 UR 传世神作，或已通关/白金的 SSR 必玩神作";
    }
    if (r.min_hours != null && r.min_hours !== "") parts.push(`时长 ≥ ${r.min_hours}h`);
    if (r.max_hours != null && r.max_hours !== "") parts.push(`时长 ≤ ${r.max_hours}h`);
    if (Array.isArray(r.status) && r.status.length) parts.push(`状态：${r.status.join("/")}`);
    if (Array.isArray(r.platforms) && r.platforms.length) parts.push(`平台：${r.platforms.join("/")}`);
    if (Array.isArray(r.rarities) && r.rarities.length) parts.push(`口碑：${r.rarities.map((x) => (x === "none" ? "未定级" : x)).join("/")}`);
    if (r.min_rarity) parts.push(`口碑 ≥ ${r.min_rarity}`);
    if (r.retro_or_year_max != null) parts.push(`复古模拟器/掌机实机，或 ${r.retro_or_year_max} 年及以前经典作品`);
    if (r.year_min != null && r.year_min !== "") parts.push(`年份 ≥ ${r.year_min}`);
    if (r.year_max != null && r.year_max !== "") parts.push(`年份 ≤ ${r.year_max}`);
    if (r.no_review) parts.push("尚未撰写评测");
    if (r.only_multiplatform) parts.push("多平台拥有");
    if (Array.isArray(r.tags) && r.tags.length) parts.push(`标签：${r.tags.join("、")}`);
    if (r.keyword) parts.push(`关键词：${r.keyword}`);
    return parts.length ? parts.join(" · ") : "动态分类规则";
  }

  function _gameMatchesRules(g, col) {
    if (!col) return true;
    if (col.kind === "manual") {
      return (col.game_ids || []).map(Number).includes(Number(g.id));
    }
    const r = col.rules || {};
    const hrs = Number(g.total_seconds || 0) / 3600;
    const isUnrevMasterpieceBuiltin = Boolean(col.is_builtin && col.name === "待补评测佳作" && r.no_review);
    if (isUnrevMasterpieceBuiltin) {
      if (Number(g.review_count || 0) > 0) return false;
      const minH = r.min_hours != null && r.min_hours !== "" ? Number(r.min_hours) : 10;
      const rar = String(g.gc_rarity || "");
      const beaten = g.status === "completed" || g.status === "perfect";
      const qualifies = hrs >= minH || (rar === "UR" && (hrs >= 1 || beaten)) || (rar === "SSR" && beaten);
      if (!qualifies) return false;
    } else {
      if (r.min_hours != null && r.min_hours !== "" && hrs < Number(r.min_hours)) return false;
      if (r.no_review && Number(g.review_count || 0) > 0) return false;
    }
    if (r.max_hours != null && r.max_hours !== "" && hrs > Number(r.max_hours)) return false;
    if (Array.isArray(r.status) && r.status.length && !r.status.includes(g.status)) return false;
    if (Array.isArray(r.platforms) && r.platforms.length) {
      const gps = (g.all_platforms && g.all_platforms.length) ? g.all_platforms : [g.platform];
      if (!r.platforms.some((p) => gps.includes(p))) return false;
    }
    if (Array.isArray(r.rarities) && r.rarities.length) {
      const gr = String(g.gc_rarity || "");
      const matchedRar = r.rarities.some((t) => (t === "none" ? !gr : gr === t));
      if (!matchedRar) return false;
    }
    if (r.min_rarity) {
      const needRank = _RARITY_RANK[String(r.min_rarity)] || 0;
      const gotRank = _RARITY_RANK[String(g.gc_rarity || "")] || 0;
      if (needRank > 0 && gotRank < needRank) return false;
    }
    if (r.min_score != null && r.min_score !== "" && !(g.gc_score != null && Number(g.gc_score) >= Number(r.min_score))) return false;
    if (r.retro_or_year_max != null) {
      const sub = String(g.sub_platform || "").trim();
      const isRetro = (g.platform === "模拟器" && !_MODERN_CONSOLE_SUBS.has(sub)) || g.platform === "掌机实机";
      const yr = Number(g.release_year || 0);
      if (!isRetro && !(yr > 0 && yr <= Number(r.retro_or_year_max))) return false;
    }
    if (r.year_min != null && r.year_min !== "" && !(Number(g.release_year || 0) >= Number(r.year_min))) return false;
    if (r.year_max != null && r.year_max !== "" && !(Number(g.release_year || 0) > 0 && Number(g.release_year || 0) <= Number(r.year_max))) return false;
    if (r.only_multiplatform) {
      const bd = typeof window._getGameBreakdown === "function" ? window._getGameBreakdown(g) : [];
      const uniqP = new Set(bd.map((x) => x.platform));
      const allP = new Set(g.all_platforms || []);
      if (uniqP.size < 2 && allP.size < 2 && Number(g.edition_count || 0) < 2) return false;
    }
    if (Array.isArray(r.tags) && r.tags.length) {
      const hay = [...(g.custom_tags || []), ...(g.genres || [])].map((x) => String(x).toLowerCase());
      if (!r.tags.some((t) => hay.some((h) => h.includes(String(t).toLowerCase())))) return false;
    }
    if (r.keyword) {
      const kw = String(r.keyword).toLowerCase();
      const hay = `${g.name} ${(g.genres || []).join(" ")} ${(g.custom_tags || []).join(" ")} ${g.notes || ""}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  }

  window.matchGameAgainstActiveTagOnly = (g) => {
    if (!pf.activeTagFilter) return true;
    const tf = pf.activeTagFilter.toLowerCase();
    const hay = [...(g.custom_tags || []), ...(g.genres || [])].map((x) => String(x).toLowerCase());
    return hay.includes(tf);
  };

  window.matchGameAgainstActiveCollectionOnly = (g) => {
    if (!pf.activeColId) return true;
    const col = pf.collections.find((c) => c.id === pf.activeColId);
    return col ? _gameMatchesRules(g, col) : true;
  };

  window.matchGameAgainstActiveCollection = (g) => {
    if (!window.matchGameAgainstActiveTagOnly(g)) return false;
    return window.matchGameAgainstActiveCollectionOnly(g);
  };

  window.refreshLibraryTagDropdown = (scopedGames = null) => {
    const sel = document.getElementById("gameFilterTag");
    if (!sel) return;
    const games = Array.isArray(scopedGames)
      ? scopedGames
      : (typeof window.gcGetFilteredLibraryBaseGames === "function"
        ? window.gcGetFilteredLibraryBaseGames({ includeTag: false })
        : ((window.state && window.state.games) || []));
    const counts = new Map();
    for (const g of games) {
      const seen = new Set();
      for (const t of [...(g.custom_tags || []), ...(g.genres || [])]) {
        const s = String(t || "").trim();
        if (!s || seen.has(s)) continue;
        seen.add(s);
        counts.set(s, (counts.get(s) || 0) + 1);
      }
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60);
    const cur = pf.activeTagFilter || sel.value || "";
    if (cur && !sorted.some(([t]) => t === cur)) {
      sorted.unshift([cur, counts.get(cur) || 0]);
    }
    const nextHtml = `<option value="">全部标签 (${counts.size})</option>` +
      sorted.map(([t, cnt]) => `<option value="${_esc(t)}" ${cur === t ? "selected" : ""}>#${_esc(t)} (${cnt})</option>`).join("");
    if (sel.dataset._lastTagHtml !== nextHtml) {
      sel.innerHTML = nextHtml;
      sel.dataset._lastTagHtml = nextHtml;
      if (typeof window.gcRefreshPrettySelects === "function") window.gcRefreshPrettySelects();
    }
  };

  window.renderCollectionsBar = (scopedGames = null, scopedGamesNoTag = null) => {
    const bar = document.getElementById("libCollectionsBar");
    if (!bar) return;
    let games;
    if (Array.isArray(scopedGames)) {
      games = scopedGames;
    } else if (typeof window.gcGetFilteredLibraryBaseGames === "function") {
      games = window.gcGetFilteredLibraryBaseGames({ includeTag: true });
    } else {
      const hideDemos = typeof window.shouldHideDemoGames === "function" && window.shouldHideDemoGames();
      const isDemoFn = typeof window.isDemoOrTrialGame === "function"
        ? window.isDemoOrTrialGame
        : (nm) => /demo|trial|体验版|试玩/i.test(String(nm || ""));
      games = ((window.state && window.state.games) || []).filter((g) => !hideDemos || !isDemoFn(g.name));
    }

    const nextHtml = [
      `<button type="button" class="col-chip ${!pf.activeColId ? "active" : ""}" onclick="pfSelectCollection(null)">📚 全部游戏 <span class="col-cnt">${games.length}</span></button>`,
      ...pf.collections.map((c) => {
        const cnt = games.filter((g) => _gameMatchesRules(g, c)).length;
        return `
          <button type="button" class="col-chip ${pf.activeColId === c.id ? "active" : ""}" onclick="pfSelectCollection(${c.id})" title="${_esc(_describeColRules(c))}">
            <span>${_esc(c.icon || "🏷️")} ${_esc(c.name)}</span>
            <span class="col-cnt">${cnt}</span>
            ${!c.is_builtin ? `<span class="col-chip-del" data-pf-del-col-id="${Number(c.id) || 0}" data-pf-del-col-name="${_esc(c.name)}" title="删除此自定义分类">×</span>` : ""}
          </button>
        `;
      }),
      `<button type="button" class="col-chip" style="border-style:dashed" onclick="openCreateCollectionModal()">+ 新建动态分类</button>`,
    ].join("");
    if (bar.dataset._lastHtml !== nextHtml) {
      bar.innerHTML = nextHtml;
      bar.dataset._lastHtml = nextHtml;
    }
    window.refreshLibraryTagDropdown(Array.isArray(scopedGamesNoTag) ? scopedGamesNoTag : null);
  };

  window.loadCollections = async () => {
    try {
      pf.collections = await api("/api/collections");
      window.renderCollectionsBar();
    } catch { }
  };

  window.pfHasActiveCollectionOrTag = () => Boolean(pf.activeTagFilter || pf.activeColId);

  window.pfResetCollectionAndTagFilter = () => {
    pf.activeTagFilter = "";
    pf.activeColId = null;
    const tagSel = document.getElementById("gameFilterTag");
    if (tagSel) tagSel.value = "";
    window.renderCollectionsBar();
  };

  window.pfSelectCollection = (colId) => {
    pf.activeColId = pf.activeColId === colId ? null : colId;
    if (window.state) window.state.gamesPage = 1;
    window.renderCollectionsBar();
    if (typeof renderGamesGrid === "function") renderGamesGrid();
  };

  window.pfDeleteCollection = async (colId, name) => {
    const ok = await showConfirm(`确定删除动态分类「${name}」吗？（不会影响任何游戏数据）`, {
      title: "删除分类",
      okText: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/collections/${colId}`, { method: "DELETE" });
      if (pf.activeColId === colId) pf.activeColId = null;
      await window.loadCollections();
      if (typeof renderGamesGrid === "function") renderGamesGrid();
      toast(`已删除分类「${name}」`);
    } catch (e) { toast(e.message, true); }
  };

  /* --- Create Dynamic Collection Modal --- */
  function _collectModalRules() {
    const rules = {};
    const minH = document.getElementById("colRuleMinHours")?.value;
    const maxH = document.getElementById("colRuleMaxHours")?.value;
    const plat = document.getElementById("colRulePlatform")?.value;
    const status = document.getElementById("colRuleStatus")?.value;
    const rarityRaw = (document.getElementById("colRuleRarity")?.value || "").trim();
    const tagsRaw = (document.getElementById("colRuleTags")?.value || "").trim();
    const yrMin = document.getElementById("colRuleYearMin")?.value;
    const yrMax = document.getElementById("colRuleYearMax")?.value;
    const kw = (document.getElementById("colRuleKeyword")?.value || "").trim();
    if (minH !== "" && minH != null) rules.min_hours = Number(minH);
    if (maxH !== "" && maxH != null) rules.max_hours = Number(maxH);
    if (plat) rules.platforms = [plat];
    if (status) rules.status = [status];
    if (rarityRaw) rules.rarities = rarityRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (tagsRaw) rules.tags = tagsRaw.split(/[,，、\s]+/).map((s) => s.trim().replace(/^#/, "")).filter(Boolean);
    if (yrMin !== "" && yrMin != null) rules.year_min = Number(yrMin);
    if (yrMax !== "" && yrMax != null) rules.year_max = Number(yrMax);
    if (kw) rules.keyword = kw;
    if (document.getElementById("colRuleMulti")?.checked) rules.only_multiplatform = true;
    if (document.getElementById("colRuleNoRev")?.checked) rules.no_review = true;
    return rules;
  }

  window.updateCollectionRulePreview = () => {
    const pv = document.getElementById("colRulePreview");
    if (!pv) return;
    const rules = _collectModalRules();
    const hideDemos = typeof window.shouldHideDemoGames === "function" && window.shouldHideDemoGames();
    const isDemoFn = typeof window.isDemoOrTrialGame === "function"
      ? window.isDemoOrTrialGame
      : (nm) => /demo|trial|体验版|试玩/i.test(String(nm || ""));
    const games = ((window.state && window.state.games) || []).filter((g) => !hideDemos || !isDemoFn(g.name));
    const hits = games.filter((g) => _gameMatchesRules(g, { kind: "dynamic", rules }));
    const sample = hits.slice(0, 4).map((g) => `《${g.name}》`).join("、");
    pv.textContent = `实时匹配：共 ${hits.length} 款游戏${sample ? `（含 ${sample}${hits.length > 4 ? " 等" : ""}）` : ""}`;
  };

  window.openCreateCollectionModal = () => {
    const pSel = document.getElementById("colRulePlatform");
    if (pSel && pSel.options.length <= 1) {
      const plats = (window.state && window.state.presets && window.state.presets.platforms) || [];
      pSel.innerHTML = `<option value="">不限平台</option>` + plats.map((p) => `<option value="${_esc(p)}">${_esc(p)}</option>`).join("");
    }
    const sSel = document.getElementById("colRuleStatus");
    if (sSel && sSel.options.length <= 1) {
      const sts = Object.entries((window.state && window.state.presets && window.state.presets.status_labels) || {});
      sSel.innerHTML = `<option value="">不限状态</option>` + sts.map(([k, v]) => `<option value="${_esc(k)}">${_esc(v)}</option>`).join("");
    }
    ["colName", "colRuleMinHours", "colRuleMaxHours", "colRuleTags", "colRuleYearMin", "colRuleYearMax", "colRuleKeyword"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    if (document.getElementById("colIcon")) document.getElementById("colIcon").value = "🏷️";
    if (pSel) pSel.value = "";
    if (sSel) sSel.value = "";
    const rSel = document.getElementById("colRuleRarity");
    if (rSel) rSel.value = "";
    if (document.getElementById("colRuleMulti")) document.getElementById("colRuleMulti").checked = false;
    if (document.getElementById("colRuleNoRev")) document.getElementById("colRuleNoRev").checked = false;
    window.updateCollectionRulePreview();
    if (typeof openModal === "function") openModal("collectionModal");
  };

  window.saveNewCollection = async () => {
    if (pf.busy.saveCol) return;
    const name = (document.getElementById("colName")?.value || "").trim();
    if (!name) return toast("请输入动态分类名称", true);
    const icon = (document.getElementById("colIcon")?.value || "🏷️").trim();
    const rules = _collectModalRules();
    pf.busy.saveCol = true;
    try {
      const created = await api("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, icon, kind: "dynamic", rules }),
      });
      if (typeof closeModal === "function") closeModal("collectionModal");
      await window.loadCollections();
      window.pfSelectCollection(created.id);
      toast(`已创建动态分类「${created.name}」！`);
    } catch (e) { toast(e.message, true); }
    finally { pf.busy.saveCol = false; }
  };

  /* --- AI Batch Auto-Tagging Modal --- */
  window.openAiTagModal = () => {
    const games = (window.state && window.state.games) || [];
    const untagged = games.filter((g) => !(g.custom_tags && g.custom_tags.length)).length;
    const hint = document.getElementById("aiTagStatsHint");
    if (hint) hint.textContent = `当前游戏库共 ${games.length} 款游戏，其中 ${untagged} 款尚未打上动态标签（将按游玩时长从高到低优先识别）。`;
    if (typeof openModal === "function") openModal("aiTagModal");
  };

  window.runAiBatchTagging = async () => {
    if (pf.busy.aiBatchTag) return;
    const allGames = (window.state && window.state.games) || [];
    if (!allGames.length) {
      toast("当前游戏库还是空的，请先扫描或添加游戏再运行 AI 标签识别", true);
      return;
    }
    const rawMax = document.getElementById("aiTagMaxCount")?.value;
    const maxG = rawMax === undefined || rawMax === "" ? 0 : Number(rawMax);
    const workers = Number(document.getElementById("aiTagWorkers")?.value || 6);
    const onlyUn = document.getElementById("aiTagOnlyUntagged")?.checked !== false;
    pf.busy.aiBatchTag = true;
    try {
      const res = await api("/api/games/ai-tag?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ only_untagged: onlyUn, max_games: maxG, workers }),
      });
      if (typeof closeModal === "function") closeModal("aiTagModal");
      if (res && res.async && res.task && typeof attachSubmittedTask === "function") {
        if (attachSubmittedTask(res.task, true)) toast(`AI 批量标签识别（${workers}路并发）已转入后台运行，可随时撤销！`);
      }
    } catch (e) { toast("启动失败：" + e.message, true); }
    finally { pf.busy.aiBatchTag = false; }
  };

  /* --- Single-Game Tag Editor Modal --- */
  window.openGameTagsEditor = () => {
    const gid = window.state && window.state.activeGameId;
    const g = _getGameObjById(gid);
    if (!g) return;
    const inp = document.getElementById("gameTagsInput");
    if (inp) inp.value = (g.custom_tags || []).join("，");
    const ttl = document.getElementById("gameTagsTitle");
    if (ttl) ttl.textContent = `🏷️ 编辑《${g.name}》动态标签`;
    if (typeof openModal === "function") openModal("gameTagsModal");
  };

  window.saveGameTagsEditor = async () => {
    const gid = window.state && window.state.activeGameId;
    if (!gid || pf.busy.saveTags) return;
    const raw = (document.getElementById("gameTagsInput")?.value || "").trim();
    const tags = raw.split(/[,，、;\n]+/).map((s) => s.trim().replace(/^#/, "")).filter(Boolean);
    pf.busy.saveTags = true;
    try {
      const updated = await api(`/api/games/${gid}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ custom_tags: tags, tag_source: tags.length ? "manual" : "" }),
      });
      if (typeof syncCachedGame === "function") syncCachedGame(updated);
      if (typeof closeModal === "function") closeModal("gameTagsModal");
      toast("标签已更新！");
      window.renderCollectionsBar();
      if (window.state && window.state.activeGameId === gid) openGameDetail(gid, { skipHistory: true });
    } catch (e) { toast(e.message, true); }
    finally { pf.busy.saveTags = false; }
  };

  window.aiTagSingleGame = async () => {
    const gid = window.state && window.state.activeGameId;
    if (!gid || pf.busy.aiSingleTag) return;
    pf.busy.aiSingleTag = true;
    toast("正在调用 AI 识别该游戏的精准标签...");
    try {
      await api("/api/games/ai-tag?async_mode=false", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game_ids: [gid], only_untagged: false, max_games: 1 }),
      });
      const fresh = await api(`/api/games/${gid}`);
      if (typeof syncCachedGame === "function") syncCachedGame(fresh);
      if (window.state && window.state.activeGameId === gid) {
        const inp = document.getElementById("gameTagsInput");
        if (inp) inp.value = (fresh.custom_tags || []).join("，");
      }
      toast(`AI 已识别标签：${(fresh.custom_tags || []).map((t) => `#${t}`).join(" ")}`);
      window.renderCollectionsBar();
    } catch (e) { toast("AI 识别失败：" + e.message, true); }
    finally { pf.busy.aiSingleTag = false; }
  };

  document.addEventListener("DOMContentLoaded", () => {
    const tagSel = document.getElementById("gameFilterTag");
    if (tagSel) {
      tagSel.addEventListener("change", () => {
        pf.activeTagFilter = tagSel.value || "";
        if (window.state) window.state.gamesPage = 1;
        if (typeof renderGamesGrid === "function") renderGamesGrid();
      });
    }
    window.loadCollections();
  });
})();
