/* ============================================================================
   GameChronicle · 智能整理（统一 AI 入口）+ 新手引导
   - 一个入口：平台数据（评分 + Steam/Bangumi 投票标签，免 AI）→ AI 精修分类 → AI 补全评分 → AI 多平台合并
   - 首次使用时的分步引导，强烈建议配置 AI 后一键整理
   ============================================================================ */
(() => {
  const _e = (s) => (typeof esc === "function"
    ? esc(s)
    : String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const ONBOARD_KEY = "gc_onboard_v1";
  let hadAiPrev = null;
  let lastTotalGames = null;
  let organizeSubmitting = false;
  let ringTimer = null;

  function ensureModal() {
    let m = document.getElementById("smartOrganizeModal");
    if (m) return m;
    m = document.createElement("div");
    m.className = "modal-backdrop";
    m.id = "smartOrganizeModal";
    m.innerHTML = `
      <div class="modal" style="max-width:560px">
        <div class="modal-head">
          <h3>✨ 智能整理</h3>
          <button class="icon-btn" type="button" data-so-close>✕</button>
        </div>
        <div class="modal-body so-body">
          <div class="so-stats" id="soStats">统计中...</div>
          <div class="so-ai-warn" id="soEmptyWarn" style="display:none">
            <b>游戏库还是空的</b>：请先在「游戏库 → 导入」扫描本机游戏或同步多平台库后再运行智能整理。
            <button type="button" class="btn btn-sm btn-accent" data-so-goto-import>去导入游戏</button>
          </div>
          <div class="so-ai-warn" id="soAiWarn" style="display:none">
            <b>未配置 AI</b>：目前只能用平台标签分类，部分游戏会缺标签。配置后分类更准，还能补全评分。
            <button type="button" class="btn btn-sm btn-accent" data-so-goto-ai>去配置</button>
          </div>
          <label class="so-opt">
            <input type="checkbox" id="soPlatform" checked />
            <div><b>平台数据</b><span>免费多路并发直连拉取 Steam / Metacritic / OpenCritic / Wikipedia（IGN·GameSpot·Fami通·Edge）/ Bangumi / Backloggd / Xbox 等公开口碑与玩家标签（0 Token）</span></div>
          </label>
          <label class="so-opt so-ai">
            <input type="checkbox" id="soAiTags" checked />
            <div><b>AI 精修分类 <em>推荐</em></b><span>全量多路并发：在平台标签基础上精修、合并同义、补齐缺失，每批 30 款</span></div>
          </label>
          <label class="so-opt so-ai">
            <input type="checkbox" id="soAiRatings" checked />
            <div><b>AI 补全评分与口碑短评</b><span>优先复用上方本地免费抓取结果，仅对缺失评分的冷门/复古作补分，并以 30 款/批极低成本生成中文口碑一句话点评，评定 UR~D 7 档</span></div>
          </label>
          <label class="so-opt so-ai">
            <input type="checkbox" id="soAiAliases" checked />
            <div><b>AI 跨语言搜索索引 <em>推荐</em></b><span>多路并发为全库游戏建立中/英/日译名与常见简称索引，搜中文秒找英文/日文游戏</span></div>
          </label>
          <label class="so-opt so-ai">
            <input type="checkbox" id="soAiDescriptions" checked />
            <div><b>AI 补全游戏简介 <em>推荐</em></b><span>多路并发拉取官方商店介绍并生成精炼无剧透的中文导读，展示在游戏详情页顶部</span></div>
          </label>
          <label class="so-opt">
            <input type="checkbox" id="soAutoLaunch" checked />
            <div><b>自动配置启动路径（启发式 + AI）</b><span>匹配本机 PC 平台库、天马启动器、独立模拟器快捷方式与目录，自动跳过非 PC 主机平台</span></div>
          </label>
          <label class="so-opt so-ai">
            <input type="checkbox" id="soAiMerge" />
            <div><b>AI 多平台合并</b><span>多路并发识别同一游戏的多平台版本，分析完由你确认后才合并</span></div>
          </label>
          <label class="so-opt so-ai" style="background:rgba(16,185,129,0.06);border-color:rgba(16,185,129,0.24)">
            <input type="checkbox" id="soBatchWebSearch" />
            <div><b>批量补分时开启联网搜索 <em style="background:rgba(16,185,129,0.18);color:#34d399">关闭可省 70%~90%</em></b><span>默认关闭（省钱模式）：使用极简思考 + 12 款/批，不产生高价联网搜索费；仅需实时联网核查最新冷门作时再勾选</span></div>
          </label>
          <div class="so-scope">
            <span class="muted">范围</span>
            <label><input type="radio" name="soScope" value="pending" checked /> 仅未整理的</label>
            <label><input type="radio" name="soScope" value="all" /> 全部重跑</label>
            <span class="spacer"></span>
            <label class="so-workers-lbl"><span class="muted">并发</span>
              <select id="soWorkers" class="input input-sm" style="width:auto;padding:3px 8px">
                <option value="4">4 路</option>
                <option value="8" selected>8 路（推荐）</option>
                <option value="12">12 路（高速）</option>
              </select>
            </label>
          </div>
          <div class="field-hint">手动编辑过的标签和手动录入的评分不会被覆盖。全库首次整理较久，可在右下角随时撤销。</div>
        </div>
        <div class="modal-head modal-foot">
          <button type="button" class="btn btn-sm btn-ghost" id="soOpenMerge">查看合并建议</button>
          <div class="spacer"></div>
          <button type="button" class="btn btn-sm btn-ghost" data-so-close>取消</button>
          <button type="button" class="btn btn-sm btn-accent" id="soStart">开始整理</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener("click", (e) => {
      if (e.target === m || e.target.closest("[data-so-close]")) {
        closeModal("smartOrganizeModal");
        resumeOnboardingIfPaused();
      }
      if (e.target.closest("[data-so-goto-ai]")) {
        closeModal("smartOrganizeModal");
        pausedForOrganize = false;
        gotoAiSettings();
      }
      if (e.target.closest("[data-so-goto-import]")) {
        closeModal("smartOrganizeModal");
        pausedForOrganize = false;
        if (typeof switchView === "function") switchView("games");
        if (typeof openSteamModal === "function") openSteamModal();
      }
    });
    m.querySelector("#soStart").addEventListener("click", start);
    m.querySelector("#soOpenMerge").addEventListener("click", () => {
      closeModal("smartOrganizeModal");
      pausedForOrganize = false;
      if (typeof openAiMergeModal === "function") openAiMergeModal();
    });
    return m;
  }

  function gotoAiSettings(highlight = false) {
    if (typeof switchView === "function") switchView("settings");
    setTimeout(() => {
      const el = document.getElementById("setApiKey");
      if (el) {
        const panel = el.closest(".panel");
        if (highlight && panel) panel.classList.add("gc-onboard-ring");
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus();
      }
    }, 220);
  }

  async function refreshStats() {
    const box = document.getElementById("soStats");
    if (!box) return;
    try {
      const s = await api("/api/smart-organize/stats");
      const t = s.tags || {};
      box.innerHTML = `
        <div><b>${Number(s.total || 0)}</b><span>游戏</span></div>
        <div><b>${Number(t.ai || 0)}${Number(t.manual || 0) ? `+${Number(t.manual)}` : ""}</b><span>AI${Number(t.manual || 0) ? "/手动" : ""}分类</span></div>
        <div><b>${Number(t.auto || 0)}</b><span>平台标签</span></div>
        <div><b>${Number(s.rated || 0)}</b><span>已评分</span></div>
        <div><b>${Number(s.aliased || 0)}</b><span>搜索索引</span></div>
        <div><b>${Number(s.described || 0)}</b><span>游戏简介</span></div>`;
      const totalGames = Number(s.total || 0);
      lastTotalGames = totalGames;
      const emptyWarn = document.getElementById("soEmptyWarn");
      if (emptyWarn) emptyWarn.style.display = totalGames === 0 ? "" : "none";
      const startBtn = document.getElementById("soStart");
      if (startBtn) startBtn.disabled = totalGames === 0;
      const hasAi = Boolean(s.has_ai);
      const warn = document.getElementById("soAiWarn");
      if (warn) warn.style.display = hasAi ? "none" : "";
      const defaultChecked = new Set(["soAiTags", "soAiRatings", "soAiAliases", "soAiDescriptions"]);
      ["soAiTags", "soAiRatings", "soAiAliases", "soAiDescriptions", "soAiMerge", "soBatchWebSearch"].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = !hasAi;
        if (!hasAi) el.checked = false;
        else if (id === "soBatchWebSearch") el.checked = Boolean(s.batch_web_search);
        else if (hadAiPrev === false && defaultChecked.has(id)) el.checked = true;
        const wrap = el.closest(".so-opt");
        if (wrap) wrap.classList.toggle("so-disabled", !hasAi);
      });
      hadAiPrev = hasAi;
    } catch (e) {
      box.textContent = "统计失败：" + (e.message || e);
    }
  }

  window.openSmartOrganize = () => {
    ensureModal();
    openModal("smartOrganizeModal");
    refreshStats();
  };

  async function start() {
    if (organizeSubmitting) return;
    if (lastTotalGames === 0) {
      toast("游戏库还是空的，请先在「游戏库 → 导入」扫描或添加游戏", true);
      return;
    }
    const platform = Boolean(document.getElementById("soPlatform")?.checked);
    const aiTags = Boolean(document.getElementById("soAiTags")?.checked);
    const aiRatings = Boolean(document.getElementById("soAiRatings")?.checked);
    const aiAliases = Boolean(document.getElementById("soAiAliases")?.checked);
    const aiDescriptions = Boolean(document.getElementById("soAiDescriptions")?.checked);
    const autoLaunch = Boolean(document.getElementById("soAutoLaunch")?.checked);
    const aiMerge = Boolean(document.getElementById("soAiMerge")?.checked);
    const batchWebSearch = Boolean(document.getElementById("soBatchWebSearch")?.checked);
    const scope = (document.querySelector('input[name="soScope"]:checked') || {}).value || "pending";
    const workers = Number(document.getElementById("soWorkers")?.value || 8);
    if (!platform && !aiTags && !aiRatings && !aiAliases && !aiDescriptions && !autoLaunch && !aiMerge) { toast("请至少勾选一项", true); return; }
    organizeSubmitting = true;
    closeModal("smartOrganizeModal");
    resumeOnboardingIfPaused(true);
    try {
      const hasMainOrganize = platform || aiTags || aiRatings || aiAliases || aiDescriptions || autoLaunch;
      if (hasMainOrganize) {
        const res = await api("/api/smart-organize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            platform_data: platform,
            ai_tags: aiTags,
            ai_ratings: aiRatings,
            ai_aliases: aiAliases,
            ai_descriptions: aiDescriptions,
            auto_launch: autoLaunch,
            scope,
            workers,
            batch_web_search: batchWebSearch,
          }),
        });
        if (res && res.task && attachSubmittedTask(res.task, true)) {
          toast(
            aiMerge
              ? `智能整理（${workers}路并发）已在后台开始；为避免并发写入冲突，请在整理完成后点「查看合并建议」运行 AI 多平台合并`
              : `智能整理（${workers}路并发）已在后台开始`
          );
        }
      } else if (aiMerge && typeof runAiMergeAnalysis === "function") {
        await runAiMergeAnalysis();
      }
    } catch (e) {
      toast("启动失败：" + (e.message || e), true);
    } finally {
      organizeSubmitting = false;
    }
  }

  /* ---------------- 新手引导（未解锁时为官方向导，解锁雪窗后由凛音主持） ---------------- */
  let stepIdx = 0;
  let aiSetupOpened = false;
  let pausedForOrganize = false;
  const AI_STEP_INDEX = 3;

  function resumeOnboardingIfPaused(advance = false) {
    if (!pausedForOrganize) return;
    pausedForOrganize = false;
    const ov = document.getElementById("gcOnboard");
    if (!ov) return;
    ov.style.display = "";
    if (advance) stepIdx = Math.min(getSteps().length - 1, stepIdx + 1);
    renderStep();
  }
  window.gcOnSmartOrganizeClosed = () => resumeOnboardingIfPaused(false);

  function hasAiKeyConfigured() {
    const s = (window.state && window.state.settings) || {};
    const prov = String(document.getElementById("setAiProvider")?.value || s.ai_provider_type || "").trim().toLowerCase();
    const wprov = String(document.getElementById("setWriterProvider")?.value || s.ai_writer_provider_type || "").trim().toLowerCase();
    if (prov === "ollama" || wprov === "ollama") return true;
    const inp = document.getElementById("setApiKey");
    if (inp && inp.value.trim()) return true;
    const winp = document.getElementById("setWriterKey");
    if (winp && winp.value.trim()) return true;
    return Boolean((s.ai_api_key || "").trim() || (s.ai_writer_api_key || "").trim());
  }

  function isRinneUnlocked() {
    if (typeof window.gcIsRinneUnlocked === "function") return Boolean(window.gcIsRinneUnlocked());
    return Boolean(window.state && window.state.settings && window.state.settings.rinne_unlocked);
  }

  function getGuideHost(unlocked) {
    if (unlocked) {
      return {
        name: "凛音",
        badge: "凛音 · 专属向导",
        html: `<img src="/static/mascots/rinne_face_gentle_smile.webp?v=3" alt="凛音" draggable="false" />`,
      };
    }
    return {
      name: "GameChronicle",
      badge: "GameChronicle · 官方导览",
      html: `<div class="gco-avatar-brand" aria-hidden="true">GC</div>`,
    };
  }

  function getSteps() {
    const rinneUnlocked = isRinneUnlocked();
    const onSettings = window.state && window.state.activeView === "settings";
    const inAiStep = aiSetupOpened && onSettings;
    const hasKey = hasAiKeyConfigured();
    return [
      {
        icon: rinneUnlocked ? "❄️" : "✦",
        title: rinneUnlocked ? "你好呀！我是凛音，欢迎回到 GameChronicle" : "欢迎来到 GameChronicle · 游戏编年史",
        body: `${rinneUnlocked ? "很高兴继续陪你书写专属游戏编年史！花 1 分钟快速温习整套系统的核心能力：" : "花 1 分钟带你熟悉整套个人游戏历程与 AI 评测系统的核心能力："}
          <div class="gco-chips">
            <div class="gco-chip"><b>⏱ 自动 / 手动双模式追踪</b>PC / 主机 / 模拟器全平台汇总，纯窗口免注入定时截屏 + 热键抓高光</div>
            <div class="gco-chip"><b>🧠 多模型 AI 历程与长评</b>支持 13 家主流大模型与在线拉取选型，自动写冒险日志、深度长评与 LOL 复盘</div>
            <div class="gco-chip"><b>🗂 智能整理 & 实体盒绘</b>多路并发补全 17 源 UR~D 七档口碑、AI 标签、简介、搜索别名与同世代盒绘</div>
            <div class="gco-chip"><b>✨ 阶段回顾 & 博物绘卷主题</b>年度热力图、3×3 神作殿堂、RPG 公会卡、命运扭蛋与 4 套原创手绘博物主题</div>
          </div>`,
      },
      {
        icon: "📐", title: "总览面板 · 自由拖拽布局与历程分页",
        target: "#btnToggleDashLayoutEdit", view: "dashboard",
        body: `「总览面板」聚合了各平台（含细分机型）时长占比、年度游玩热力图、人生必玩 3×3 九宫格和分页展示的「最近游玩历程」。
          <div class="gco-sub">💡 点击右上角 <b>「🎛 自定义布局」</b> 时，所有卡片会自动折叠成精简拖拽条，方便你轻松跨屏拖排序、切换整行/半宽或隐藏不需要的模块！</div>`,
      },
      {
        icon: "📥", title: "导入全平台游戏 & AI 模拟器中心",
        target: "#btnGamesImportMenu", fallbackTarget: "#view-games .gc-menu-wrap .gc-menu-trigger", view: "games",
        body: `在「游戏库」点 <b>「导入」</b>，一键扫描 Steam / Epic / GOG / Xbox / Ubisoft / EA / 战网本机游戏，同步 PlayStation (PS5/PS4/PSV) / Switch (NS2) / Xbox 云端库与成就，并扫描 FC / SFC / GBA / PS1 / PS2 / SS / DC 等复古模拟器 ROM。
          <div class="gco-sub">🕹 缺模拟器或想换更好的版本？直接在「导入」里打开 <b>「AI 推荐/安装模拟器」</b>，自动识别机种并绿色解压到你指定的目录。</div>`,
      },
      {
        icon: "🤖", title: "多模型 AI 配置（解锁全部灵魂功能）",
        dockCorner: inAiStep,
        action: inAiStep
          ? { label: "定位 API Key", secondary: true, fn: () => gotoAiSettings(true) }
          : {
              label: "去配置 AI",
              fn: () => {
                aiSetupOpened = true;
                gotoAiSettings(true);
                renderStep();
              },
            },
        body: inAiStep
          ? (hasKey
              ? `已检测到可用 AI 配置 ✓！你可以在上方随时切换 13 家厂商、用 <b>「▾ / ↻ 拉取列表」</b> 搜索筛选全部在线模型，保存后点「下一步」继续导览。`
              : `请在上方选择 AI 厂商、填入 API Key 并用 <b>「↻ 拉取列表」</b> 挑选模型（本地 Ollama 免 Key），再点底部 <b>「保存全部设置」</b>；配好后点「下一步」继续！`)
          : `支持 Gemini / OpenAI / Claude / DeepSeek / 通义千问 / Kimi / 硅基流动 / OpenRouter / 本地 Ollama 等 13 家厂商，内置搜索式在线模型选择器，可自由混搭「视觉识图模型」与「旗舰写作模型」：
            <div class="gco-chips">
              <div class="gco-chip"><b>⭐ 17 源口碑 & UR~D 评级</b>聚合 MC / OpenCritic / IGN / GameSpot / Fami通 / Edge / Steam / Backloggd / Bangumi 等 17 源，严格双校验评定 UR~D 七档</div>
              <div class="gco-chip"><b>📖 官方简介 & 跨语言搜索</b>自动拉取官方商店介绍并生成导读，补全中/英/日别名，搜简称也能秒出</div>
            </div>`,
        strong: true,
      },
      {
        icon: "✨", title: "统一「智能整理」& 实体盒绘刷新",
        target: "#btnSmartOrganize", view: "games", menu: true,
        action: {
          label: "立即打开智能整理",
          fn: () => {
            const ov = document.getElementById("gcOnboard");
            if (ov) {
              clearRing();
              pausedForOrganize = true;
              ov.style.display = "none";
            }
            openSmartOrganize();
          },
        },
        body: `在「整理」菜单里点击 <b>「✨ 智能整理」</b>，支持多路并发一次性全量执行：17 源 UR~D 权威口碑补全、AI 精修分类、官方商店介绍 + 中文简介、中/英/日搜索索引、自动匹配 PC/模拟器启动路径，以及多平台合并（自动区分移植复刻与完全重制版）。
          <div class="gco-sub">🖼 同菜单的 <b>「🖼 补全 / 刷新封面」</b> 支持为全库按当前世代批量补全或全量刷新高清实体盒绘，并自动保留你的手动封面。</div>`,
      },
      {
        icon: "🎛", title: "自动 / 手动追踪切换 & 4 套博物绘卷主题",
        target: "#sbTrackModeSwitch",
        body: `左侧栏底部可一键切换 <b>「🤖 自动」</b> 与 <b>「🖐 手动」</b> 追踪模式：日常 PC 游戏全自动启停截屏；遇到窗口化模拟器、OBS 采集卡或多开启动器时切「手动」完全由你控停，绝不误录。
          <div class="gco-sub">🎨 点击左侧栏 <b>「🎨 主题皮肤」</b>，可在 <b>4 套原创手绘博物主题</b>（京都夜樱 · 绘卷 / 冬窗星盘 · 水彩 / 森境图鉴 · 手账 / 蓝染金箔 · 浮世绘）与 6 套经典光影间一键换装，还支持叠加自定义壁纸！</div>`,
      },
      {
        icon: "✦", title: "阶段回顾工作室 & LOL 战绩复盘",
        target: "#rsStyleBar", fallbackTarget: "#btnToggleRecapAppearance", view: "recap",
        body: `在「阶段回顾」里可按年 / 月 / 自定义区间生成游戏报告，支持 <b>4 种排版布局</b>、<b>5 种视觉画风</b> 与 <b>4 种 AI 锐评口吻</b>，也能开启「拖拽排版」自由调整卡片并导出高清海报。
          <div class="gco-sub">⚔️ 玩《英雄联盟》的玩家可在详情页点击 <b>「拉取近期 LOL 战绩」</b> 或导入本地 <b>.rofl</b> 回放文件（纯官方只读/离线解析，绝不注入内存、反作弊 100% 安全），一键查看符文、出装、对位经济差曲线与 AI 深度复盘！</div>`,
      },
      rinneUnlocked
        ? {
            icon: "❄️", title: "随时陪伴你的雪窗伙伴「凛音」",
            target: "#btnSidebarSecret3D", fallbackTarget: "#btnSidebarOnboarding",
            action: { label: "🪟 推开雪窗", secondary: true, fn: () => { finish(); if (typeof window.openSecret3DCompanion === "function") window.openSecret3DCompanion(); } },
            body: `以后我就会在左侧栏的 <b>「❄️ 雪窗」</b> 里随时等你啦！你可以切换桌面透明挂件、开启极简单行聊天框，或用原声语音 / AI 实时通话边打游戏边闲聊。
              <div class="gco-sub">💡 随时可以点击左侧栏 <b>「🧭 新人导览教程」</b> 重看这份导览，也可以在「设置与 AI」里管理雪窗开关与静默陪伴感应。</div>`,
          }
        : {
            icon: "🏆", title: "RPG 冒险者公会、命运扭蛋与隐藏彩蛋",
            target: "#btnSidebarGuild", fallbackTarget: "#btnSidebarOnboarding",
            action: { label: "🪪 打开公会卡", secondary: true, fn: () => { finish(); if (typeof window.openGuildCardModal === "function") window.openGuildCardModal(); } },
            body: `在左侧栏随时可以打开 <b>「🪪 公会卡」</b> 查看你的 RPG 等级、六维雷达图与 200+ 称号成就图鉴，也能用 <b>「🎰 命运扭蛋」</b> 随机挑出今晚的开坑游戏。
              <div class="gco-sub">✨ 随着游玩历程与站内探索不断累积，系统里还埋藏着数个神秘隐藏彩蛋与隐藏成就等待发掘……以后随时可点 <b>「🧭 新人导览教程」</b> 重看这份导览。</div>`,
          },
    ];
  }

  function clearRing() {
    if (ringTimer) { clearTimeout(ringTimer); ringTimer = null; }
    document.querySelectorAll(".gc-onboard-ring").forEach((el) => el.classList.remove("gc-onboard-ring"));
    document.querySelectorAll(".gc-menu-wrap.gc-onboard-open").forEach((el) => el.classList.remove("gc-onboard-open"));
  }

  function _isVisibleEl(el) {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  }

  window.gcRefreshOnboardingAiState = () => {
    const ov = document.getElementById("gcOnboard");
    if (!ov || ov.style.display === "none" || stepIdx !== AI_STEP_INDEX) return;
    const bEl = ov.querySelector(".gco-body");
    if (bEl) bEl.innerHTML = getSteps()[AI_STEP_INDEX].body;
  };

  window.gcOnViewChanged = (view) => {
    const ov = document.getElementById("gcOnboard");
    if (!ov || ov.style.display === "none") return;
    if (stepIdx === AI_STEP_INDEX && aiSetupOpened) {
      renderStep();
    }
  };

  function renderStep() {
    const ov = document.getElementById("gcOnboard");
    if (!ov) return;
    const steps = getSteps();
    stepIdx = Math.max(0, Math.min(steps.length - 1, stepIdx));
    const st = steps[stepIdx];
    const host = getGuideHost(isRinneUnlocked());
    clearRing();
    ov.classList.toggle("gco-dock-corner", Boolean(st.dockCorner));
    if (st.view && typeof switchView === "function" && (!window.state || window.state.activeView !== st.view)) switchView(st.view);
    if (st.dockCorner) {
      ringTimer = setTimeout(() => {
        ringTimer = null;
        const panel = document.getElementById("setApiKey")?.closest(".panel");
        if (panel) panel.classList.add("gc-onboard-ring");
      }, 80);
    } else {
      ringTimer = setTimeout(() => {
        ringTimer = null;
        let t = st.target ? document.querySelector(st.target) : null;
        if (st.menu && t) {
          const w = t.closest(".gc-menu-wrap");
          if (w) w.classList.add("gc-onboard-open");
        }
        if ((!t || !_isVisibleEl(t)) && st.fallbackTarget) {
          t = document.querySelector(st.fallbackTarget);
        }
        if (t && _isVisibleEl(t)) {
          t.classList.add("gc-onboard-ring");
          const pos = window.getComputedStyle(t).position;
          if (pos !== "fixed" && typeof t.scrollIntoView === "function") {
            t.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }
      }, 120);
    }
    const last = stepIdx === steps.length - 1;
    const actionPrimary = st.action && !st.action.secondary && !last;
    const nextIsPrimary = last ? !st.action : !actionPrimary;
    ov.querySelector(".gco-card").innerHTML = `
      <div class="gco-host-row">
        <div class="gco-avatar">${host.html}</div>
        <div class="gco-host-meta">
          <div class="gco-host-top">
            <span class="gco-host-name">${_e(host.badge)}</span>
            <span class="gco-step-num">第 ${stepIdx + 1} / ${steps.length} 步</span>
          </div>
          <div class="gco-title"><span>${st.icon}</span><span>${_e(st.title)}</span>${st.strong ? ` <span class="gco-badge">推荐</span>` : ""}</div>
        </div>
      </div>
      <div class="gco-body">${st.body}</div>
      <div class="gco-dots">${steps.map((s, i) => `<button type="button" class="${i === stepIdx ? "on" : ""}" data-gco-jump="${i}" title="${_e(s.title)}"></button>`).join("")}</div>
      <div class="gco-acts">
        <button type="button" class="btn btn-sm btn-ghost" data-gco="skip">跳过导览</button>
        <div class="spacer"></div>
        ${stepIdx > 0 ? `<button type="button" class="btn btn-sm btn-ghost" data-gco="prev">上一步</button>` : ""}
        ${st.action ? `<button type="button" class="btn btn-sm ${st.action.secondary ? "btn-ghost" : (last || actionPrimary ? "btn-accent" : "btn-outline")}" data-gco="action">${_e(st.action.label)}</button>` : ""}
        <button type="button" class="btn btn-sm ${nextIsPrimary ? "btn-accent" : "btn-outline"}" data-gco="next">${last ? "开始探索！" : "下一步"}</button>
      </div>`;
  }

  function finish() {
    clearRing();
    aiSetupOpened = false;
    pausedForOrganize = false;
    const ov = document.getElementById("gcOnboard");
    if (ov) ov.remove();
    try { localStorage.setItem(ONBOARD_KEY, "1"); } catch { /* ignore */ }
    api("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ onboarding_done: true }) }).catch(() => { });
    if (window.state && window.state.settings) window.state.settings.onboarding_done = true;
  }

  window.startOnboarding = () => {
    document.getElementById("gcOnboard")?.remove();
    stepIdx = 0;
    aiSetupOpened = false;
    pausedForOrganize = false;
    const ov = document.createElement("div");
    ov.id = "gcOnboard";
    ov.className = "gco-wrap";
    ov.innerHTML = `<div class="gco-card" role="dialog" aria-label="新手引导"></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => {
      const jump = e.target.closest("[data-gco-jump]");
      if (jump) {
        stepIdx = Number(jump.dataset.gcoJump) || 0;
        renderStep();
        return;
      }
      const b = e.target.closest("[data-gco]");
      if (!b) return;
      const k = b.dataset.gco;
      const steps = getSteps();
      if (k === "skip") finish();
      else if (k === "prev") { stepIdx = Math.max(0, stepIdx - 1); renderStep(); }
      else if (k === "next") { if (stepIdx >= steps.length - 1) finish(); else { stepIdx += 1; renderStep(); } }
      else if (k === "action" && steps[stepIdx] && steps[stepIdx].action) steps[stepIdx].action.fn();
    });
    renderStep();
  };

  function maybeAutoOnboard(tries = 0) {
    let seen = false;
    try { seen = localStorage.getItem(ONBOARD_KEY) === "1"; } catch { /* ignore */ }
    if (seen) return;
    const stSettings = window.state && window.state.settings;
    if (!stSettings || !Object.keys(stSettings).length) {
      if (tries < 20) setTimeout(() => maybeAutoOnboard(tries + 1), 500);
      return;
    }
    if (stSettings.onboarding_done) { try { localStorage.setItem(ONBOARD_KEY, "1"); } catch { /* ignore */ } return; }
    startOnboarding();
  }

  document.addEventListener("DOMContentLoaded", () => {
    const b = document.getElementById("btnSmartOrganize");
    if (b) b.addEventListener("click", () => openSmartOrganize());
    const r = document.getElementById("btnReplayOnboarding");
    if (r) r.addEventListener("click", () => startOnboarding());
    let prevHas = null;
    const onAiFieldChange = () => {
      if (!document.getElementById("gcOnboard") || stepIdx !== AI_STEP_INDEX || !aiSetupOpened) return;
      const cur = hasAiKeyConfigured();
      if (cur !== prevHas) {
        prevHas = cur;
        window.gcRefreshOnboardingAiState();
      }
    };
    ["setApiKey", "setWriterKey"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", onAiFieldChange);
    });
    ["setAiProvider", "setWriterProvider"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", onAiFieldChange);
    });
    setTimeout(() => maybeAutoOnboard(), 1200);
  });
})();
