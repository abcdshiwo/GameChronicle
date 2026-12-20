/* ============================================================================
   GameChronicle · PrettySelect (Global Theme-Aware Custom Dropdowns)
   Upgrades native <select> elements into sleek theme-matched dropdowns with:
   - Real brand SVG icons for Platforms (Steam / PS / Switch / Xbox / Epic / ...)
   - Colored Rarity chips (UR / SSR / SR / R / N / C / D)
   - Status dots & icons, smart Tag category icons + right-aligned count pills
   - Built-in live filter search for long option lists (>= 10 options)
   - Two-way sync with native <select> (.value setter + MutationObserver)
   ============================================================================ */
(() => {
  const _e = (s) => (typeof esc === "function" ? esc(s) : String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));

  const STATUS_META = {
    playing:   { color: "#22c55e", icon: "▶" },
    completed: { color: "#38bdf8", icon: "✓" },
    perfect:   { color: "#f59e0b", icon: "🏆" },
    wishlist:  { color: "#a78bfa", icon: "📌" },
    paused:    { color: "#fb923c", icon: "⏸" },
    dropped:   { color: "#ef4444", icon: "✕" },
  };

  const SORT_ICONS = { "": "🕒", time: "⏱️", score: "⭐", year: "📅", ach: "🏆", shots: "📷", name: "🔤" };

  const TAG_ICON_RULES = [
    [/魂系|类魂|高难度|boss/i, "💀"],
    [/恐怖|丧尸|克苏鲁|惊吓/i, "👻"],
    [/开放世界|探索|沙盒/i, "🗺️"],
    [/银河|恶魔城|平台|跳跃|跑酷/i, "🏃"],
    [/肉鸽|卡牌|卡组/i, "🃏"],
    [/射击|fps|tps|弹幕|大逃杀|枪|刷宝/i, "🎯"],
    [/策略|战棋|战略|塔防|4x|rts|大战略/i, "♟️"],
    [/解谜|推理|侦探|悬疑|密室/i, "🧩"],
    [/种田|治愈|休闲|生活|可爱/i, "🌱"],
    [/经营|建造|模拟|城市|殖民|自动化/i, "🏗️"],
    [/竞速|体育|驾驶|足球|篮球|赛车/i, "🏎️"],
    [/格斗|竞技|moba|pvp|电竞/i, "🥊"],
    [/音游|音乐/i, "🎵"],
    [/二次元|视觉小说|恋爱|乙女|百合/i, "🌸"],
    [/科幻|赛博|太空|机甲|未来|机器人/i, "🚀"],
    [/像素|复古|经典|卡带|街机/i, "👾"],
    [/潜行|犯罪|抢劫|黑色/i, "🕶️"],
    [/联机|合作|多人|mmo/i, "🤝"],
    [/剧情|叙事|选择|多结局|小说/i, "📖"],
    [/生存|末世/i, "🔥"],
    [/角色扮演|rpg|奇幻|魔法|中世纪|神话|武侠|仙侠|武士|忍者/i, "⚔️"],
    [/动作|砍杀|无双|清版|冒险|狩猎/i, "⚡"],
    [/怪物|收集|养成/i, "🐉"],
    [/重制|复刻/i, "💎"],
    [/独立/i, "✨"],
  ];

  const HAS_EMOJI_RE = /^[\u2600-\u27BF\u{1F300}-\u{1FAFF}▶✓✕★✦⚡]/u;
  const _registry = new Map(); // selectEl -> ctx
  let _openCtx = null;

  function _tagIcon(label) {
    for (const [re, ico] of TAG_ICON_RULES) {
      if (re.test(label)) return ico;
    }
    return "🏷️";
  }

  function _detectKind(sel) {
    const id = sel.id || "";
    if (/platform/i.test(id) && !/sub/i.test(id)) return "platform";
    if (/subplatform/i.test(id)) return "subplatform";
    if (/status/i.test(id)) return "status";
    if (id === "gameFilterRarity" || /rarity/i.test(id)) return "rarity";
    if (id === "gameFilterInstalled") return "installed";
    if (id === "gameFilterTag") return "tag";
    if (id === "gameSortKey") return "sort";
    if (/pagesize/i.test(id) || sel.classList.contains("lib-pager-size") || sel.classList.contains("pager-size-select")) return "pagesize";
    if (/workers/i.test(id)) return "workers";
    if (/thinking/i.test(id)) return "thinking";
    if (/provider/i.test(id)) return "provider";
    if (id === "heatmapYear") return "year";
    if (id === "setCoverPriority") return "cover";
    // Infer from option values (for dynamic selects like edition status)
    const vals = Array.from(sel.options).map((o) => o.value);
    if (vals.includes("playing") && vals.includes("completed")) return "status";
    if (vals.includes("Steam") && vals.includes("PlayStation")) return "platform";
    return "generic";
  }

  function _renderOptionInner(kind, opt, inTrigger = false) {
    const val = String(opt.value ?? "");
    const rawText = String(opt.textContent || "").trim();

    if (kind === "platform") {
      if (!val) {
        return `<span class="ps-ico ps-ico-em">🌐</span><span class="ps-lbl">${_e(rawText || "全部平台")}</span>`;
      }
      if (typeof window.getPlatformMeta === "function") {
        const meta = window.getPlatformMeta(val);
        if (meta && meta.svg) {
          return `<span class="ps-plat-ico" style="color:${meta.color}">${meta.svg}</span><span class="ps-lbl">${_e(rawText)}</span>`;
        }
      }
      return `<span class="ps-ico ps-ico-em">🎮</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }

    if (kind === "subplatform") {
      const ico = val ? "🕹️" : "📂";
      return `<span class="ps-ico ps-ico-em">${ico}</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }

    if (kind === "status") {
      if (!val) return `<span class="ps-ico ps-ico-em">📋</span><span class="ps-lbl">${_e(rawText || "全部状态")}</span>`;
      const sm = STATUS_META[val];
      if (sm) {
        return `<span class="ps-dot" style="background:${sm.color}"></span><span class="ps-lbl">${_e(rawText)}</span>`;
      }
      return `<span class="ps-lbl">${_e(rawText)}</span>`;
    }

    if (kind === "installed") {
      const INST_ICONS = { "": "💽", local: "💾", pc: "💻", rom: "🕹️", cloud: "☁️" };
      const ico = INST_ICONS[val] || "💽";
      return `<span class="ps-ico ps-ico-em">${ico}</span><span class="ps-lbl">${_e(rawText || "本机与云端")}</span>`;
    }

    if (kind === "rarity") {
      if (!val) return `<span class="ps-ico ps-ico-em">✨</span><span class="ps-lbl">${_e(rawText || "全部稀有度")}</span>`;
      if (val === "none") return `<span class="ps-rar-mini rar-none">—</span><span class="ps-lbl">${_e(rawText)}</span>`;
      const tier = val.split(",")[0].replace(/\+$/, "");
      const chipLbl = val.includes(",") ? `${tier}+` : tier;
      return `<span class="ps-rar-mini rar-${_e(tier)}">${_e(chipLbl)}</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }

    if (kind === "tag") {
      if (!val) return `<span class="ps-ico ps-ico-em">🏷️</span><span class="ps-lbl">${_e(rawText || "全部标签")}</span>`;
      // Parse "#生存恐怖 (5)" into clean label + right-aligned count badge
      const m = /^#?\s*(.+?)\s*\((\d+)\)\s*$/.exec(rawText);
      const name = m ? m[1] : rawText.replace(/^#/, "");
      const cnt = m ? m[2] : "";
      const ico = _tagIcon(name);
      return `<span class="ps-ico ps-ico-em">${ico}</span><span class="ps-lbl">${_e(name)}</span>${cnt && !inTrigger ? `<span class="ps-cnt">${cnt}</span>` : (cnt ? `<span class="ps-cnt-mini">${cnt}</span>` : "")}`;
    }

    if (kind === "sort") {
      const ico = SORT_ICONS[val] || "⇅";
      return `<span class="ps-ico ps-ico-em">${ico}</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }

    if (kind === "pagesize") {
      return `<span class="ps-ico ps-ico-em">📄</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }
    if (kind === "workers") {
      return `<span class="ps-ico ps-ico-em">⚡</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }
    if (kind === "thinking") {
      return `<span class="ps-ico ps-ico-em">🧠</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }
    if (kind === "provider") {
      return `<span class="ps-ico ps-ico-em">🤖</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }
    if (kind === "year") {
      return `<span class="ps-ico ps-ico-em">📅</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }
    if (kind === "cover") {
      return `<span class="ps-ico ps-ico-em">🖼️</span><span class="ps-lbl">${_e(rawText)}</span>`;
    }

    if (HAS_EMOJI_RE.test(rawText)) {
      return `<span class="ps-lbl">${_e(rawText)}</span>`;
    }
    return `<span class="ps-lbl">${_e(rawText)}</span>`;
  }

  function _closeOpen(restoreFocus = false) {
    if (!_openCtx) return;
    const ctx = _openCtx;
    _openCtx = null;
    ctx.wrap.classList.remove("open");
    ctx.menu.classList.remove("open");
    ctx.trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) ctx.trigger.focus();
  }

  function _positionMenu(ctx) {
    const rect = ctx.trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minW = Math.max(rect.width, ctx.kind === "tag" ? 210 : (ctx.kind === "platform" ? 190 : 148));
    const maxW = Math.min(Math.max(minW, 340), vw - 20);
    ctx.menu.style.minWidth = `${Math.round(minW)}px`;
    ctx.menu.style.maxWidth = `${Math.round(maxW)}px`;

    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 240 && spaceAbove > spaceBelow;
    const availH = Math.max(150, Math.min(360, (openUp ? spaceAbove : spaceBelow) - 6));
    ctx.list.style.maxHeight = `${Math.round(availH - (ctx.hasSearch ? 44 : 0))}px`;

    // Measure actual width after setting constraints
    const mw = ctx.menu.offsetWidth || minW;
    let left = rect.left;
    if (left + mw > vw - 10) left = Math.max(10, rect.right - mw);
    ctx.menu.style.left = `${Math.round(left)}px`;
    if (openUp) {
      ctx.menu.style.top = "auto";
      ctx.menu.style.bottom = `${Math.round(vh - rect.top + 6)}px`;
      ctx.menu.classList.add("flip-up");
    } else {
      ctx.menu.style.bottom = "auto";
      ctx.menu.style.top = `${Math.round(rect.bottom + 6)}px`;
      ctx.menu.classList.remove("flip-up");
    }
  }

  function _renderTrigger(ctx) {
    const sel = ctx.sel;
    ctx.kind = _detectKind(sel);
    const opt = sel.options[sel.selectedIndex] || sel.options[0];
    ctx.trigger.disabled = Boolean(sel.disabled);
    ctx.trigger.classList.toggle("is-filtered", Boolean(opt && opt.value !== "" && ["platform", "status", "rarity", "tag", "sort", "installed"].includes(ctx.kind)));
    if (opt) {
      ctx.valBox.innerHTML = _renderOptionInner(ctx.kind, opt, true);
      ctx.trigger.title = sel.title || opt.textContent || "";
    } else {
      ctx.valBox.innerHTML = `<span class="ps-lbl muted">请选择</span>`;
    }
  }

  function _renderList(ctx, filterText = "") {
    const q = filterText.trim().toLowerCase();
    const sel = ctx.sel;
    const curVal = sel.value;
    const opts = Array.from(sel.options);
    ctx.hasSearch = opts.length >= 10;
    ctx.searchWrap.style.display = ctx.hasSearch ? "flex" : "none";
    if (sel.dataset.psPlaceholder) {
      ctx.searchInp.placeholder = sel.dataset.psPlaceholder;
    }

    const filtered = opts.filter((o) => {
      if (!q) return true;
      const hay = (o.dataset && o.dataset.search) ? o.dataset.search : "";
      return (o.textContent || "").toLowerCase().includes(q)
        || (o.value || "").toLowerCase().includes(q)
        || (hay && hay.includes(q));
    });
    if (!filtered.length) {
      ctx.list.innerHTML = `<div class="ps-empty">无匹配选项</div>`;
      ctx.hiIdx = -1;
      return;
    }
    const MAX_RENDER = 120;
    let shown = filtered.length > MAX_RENDER ? filtered.slice(0, MAX_RENDER) : filtered;
    if (!q && filtered.length > MAX_RENDER && curVal && !shown.some((o) => o.value === curVal)) {
      const curOpt = filtered.find((o) => o.value === curVal);
      if (curOpt) shown = [curOpt, ...shown.slice(0, MAX_RENDER - 1)];
    }
    const overflowHtml = filtered.length > MAX_RENDER
      ? `<div class="ps-empty" style="font-size:11px;padding:6px 10px">仅展示前 ${MAX_RENDER} 项（共 ${filtered.length} 项），输入关键词可快速检索全库</div>`
      : "";
    ctx.list.innerHTML = shown.map((o, idx) => {
      const isSel = o.value === curVal;
      const isDis = o.disabled;
      return `<button type="button" class="ps-opt${isSel ? " selected" : ""}${isDis ? " disabled" : ""}" data-ps-idx="${idx}" data-ps-val="${_e(o.value)}" ${isDis ? "disabled" : ""}>${_renderOptionInner(ctx.kind, o, false)}<span class="ps-chk">${isSel ? "✓" : ""}</span></button>`;
    }).join("") + overflowHtml;
    ctx.hiIdx = shown.findIndex((o) => o.value === curVal);
  }

  function _openMenu(ctx) {
    if (ctx.sel.disabled) return;
    if (_openCtx === ctx) { _closeOpen(false); return; }
    _closeOpen(false);
    ctx.kind = _detectKind(ctx.sel);
    ctx.searchInp.value = "";
    _renderList(ctx, "");
    ctx.menu.classList.add("open");
    ctx.wrap.classList.add("open");
    ctx.trigger.setAttribute("aria-expanded", "true");
    _openCtx = ctx;
    _positionMenu(ctx);
    const selEl = ctx.list.querySelector(".ps-opt.selected");
    if (selEl) selEl.scrollIntoView({ block: "nearest" });
    if (ctx.hasSearch) setTimeout(() => ctx.searchInp.focus(), 20);
  }

  function _selectValue(ctx, val) {
    const changed = ctx.sel.value !== val;
    ctx.nativeSetValue.call(ctx.sel, val);
    _renderTrigger(ctx);
    _closeOpen(true);
    if (changed) {
      ctx.sel.dispatchEvent(new Event("change", { bubbles: true }));
      ctx.sel.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function _shouldSkip(sel) {
    if (!sel || sel.tagName !== "SELECT") return true;
    if (_registry.has(sel)) return true;
    if (sel.multiple || (sel.size && sel.size > 1)) return true;
    if (sel.hasAttribute("data-native-select") || sel.dataset.psEnhanced) return true;
    if (sel.closest(".sselect")) return true;
    if (sel.style.display === "none") return true;
    return false;
  }

  function enhanceSelect(sel) {
    if (_shouldSkip(sel) || !sel.parentNode) return;
    sel.dataset.psEnhanced = "1";

    const wrap = document.createElement("div");
    wrap.className = "ps-wrap";
    // Preserve explicit widths; compact inline selects keep auto width; form controls stretch 100%
    if (sel.style.width) {
      wrap.style.width = sel.style.width;
    } else if (sel.classList.contains("pager-size-select") || sel.closest(".edition-row, .lib-pager, .row-inline, .lol-persp-row")) {
      wrap.style.width = "auto";
    } else {
      wrap.style.width = "100%";
    }
    if (sel.style.minWidth) wrap.style.minWidth = sel.style.minWidth;
    if (sel.style.maxWidth) wrap.style.maxWidth = sel.style.maxWidth;
    if (sel.style.flex) wrap.style.flex = sel.style.flex;
    if (sel.style.marginLeft) wrap.style.marginLeft = sel.style.marginLeft;
    if (sel.style.marginRight) wrap.style.marginRight = sel.style.marginRight;
    if (sel.classList.contains("input-sm")) wrap.classList.add("ps-sm");

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "ps-trigger input" + (sel.classList.contains("input-sm") ? " input-sm" : "");
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");

    const valBox = document.createElement("span");
    valBox.className = "ps-val";
    const arrow = document.createElement("span");
    arrow.className = "ps-arrow";
    arrow.innerHTML = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    trigger.append(valBox, arrow);

    // Floating menu attached to body so modals / overflow:hidden never clip it
    const menu = document.createElement("div");
    menu.className = "ps-menu";
    menu.setAttribute("role", "listbox");
    const searchWrap = document.createElement("div");
    searchWrap.className = "ps-search-wrap";
    const searchInp = document.createElement("input");
    searchInp.type = "text";
    searchInp.className = "ps-search";
    searchInp.placeholder = "🔍 筛选选项...";
    searchInp.autocomplete = "off";
    searchWrap.appendChild(searchInp);
    const list = document.createElement("div");
    list.className = "ps-list";
    menu.append(searchWrap, list);

    sel.parentNode.insertBefore(wrap, sel);
    wrap.append(sel, trigger);
    sel.classList.add("ps-native-hidden");
    document.body.appendChild(menu);

    const protoDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    const ctx = {
      sel, wrap, trigger, valBox, menu, searchWrap, searchInp, list,
      kind: _detectKind(sel), hasSearch: false, hiIdx: -1,
      nativeGetValue: protoDesc.get,
      nativeSetValue: protoDesc.set,
    };
    _registry.set(sel, ctx);

    // Intercept programmatic `sel.value = ...` so UI always reflects JS updates immediately
    Object.defineProperty(sel, "value", {
      configurable: true,
      get() { return ctx.nativeGetValue.call(sel); },
      set(v) {
        ctx.nativeSetValue.call(sel, v);
        _renderTrigger(ctx);
      },
    });

    sel.addEventListener("change", () => _renderTrigger(ctx));
    trigger.addEventListener("click", (e) => { e.stopPropagation(); _openMenu(ctx); });
    searchInp.addEventListener("input", () => { _renderList(ctx, searchInp.value); _positionMenu(ctx); });
    searchInp.addEventListener("keydown", (e) => _handleKey(ctx, e));
    trigger.addEventListener("keydown", (e) => _handleKey(ctx, e));

    list.addEventListener("click", (e) => {
      const btn = e.target.closest(".ps-opt");
      if (!btn || btn.disabled) return;
      e.stopPropagation();
      _selectValue(ctx, btn.dataset.psVal);
    });

    // Observe dynamic option changes (e.g. populateDropdowns, refreshLibraryTagDropdown)
    const mo = new MutationObserver(() => {
      _renderTrigger(ctx);
      if (_openCtx === ctx) { _renderList(ctx, ctx.searchInp.value); _positionMenu(ctx); }
    });
    mo.observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["disabled", "selected"] });
    ctx.mo = mo;

    _renderTrigger(ctx);
  }

  function _handleKey(ctx, e) {
    if (e.key === "Escape") {
      if (_openCtx === ctx) {
        _closeOpen(true);
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (_openCtx !== ctx) { _openMenu(ctx); return; }
      const btns = Array.from(ctx.list.querySelectorAll(".ps-opt:not(:disabled)"));
      if (!btns.length) return;
      if (ctx.hiIdx < 0) {
        ctx.hiIdx = e.key === "ArrowDown" ? 0 : btns.length - 1;
      } else {
        ctx.hiIdx = (ctx.hiIdx + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length;
      }
      btns.forEach((b, i) => b.classList.toggle("hi", i === ctx.hiIdx));
      btns[ctx.hiIdx].scrollIntoView({ block: "nearest" });
      return;
    }
    if (e.key === "Enter" && _openCtx === ctx) {
      e.preventDefault();
      const btns = Array.from(ctx.list.querySelectorAll(".ps-opt:not(:disabled)"));
      const target = btns[ctx.hiIdx] || btns[0];
      if (target) _selectValue(ctx, target.dataset.psVal);
    }
  }

  function _cleanupDetached() {
    for (const [sel, ctx] of _registry.entries()) {
      if (!document.body.contains(sel)) {
        if (_openCtx === ctx) _closeOpen(false);
        if (ctx.mo) ctx.mo.disconnect();
        ctx.menu.remove();
        _registry.delete(sel);
      }
    }
  }

  function enhanceAll(root = document) {
    root.querySelectorAll("select").forEach(enhanceSelect);
  }

  document.addEventListener("click", (e) => {
    if (!_openCtx) return;
    if (_openCtx.menu.contains(e.target) || _openCtx.wrap.contains(e.target)) return;
    _closeOpen(false);
  });
  window.addEventListener("resize", () => { if (_openCtx) _positionMenu(_openCtx); });
  window.addEventListener("scroll", (e) => {
    if (_openCtx && !_openCtx.menu.contains(e.target)) _closeOpen(false);
  }, true);

  document.addEventListener("DOMContentLoaded", () => {
    // Wait a tick so app.js `enhanceSearchSelect` runs first on its 5 selects
    setTimeout(() => {
      enhanceAll(document);
      let _cleanTimer = null;
      const bodyObs = new MutationObserver((muts) => {
        let sawRemove = false;
        for (const m of muts) {
          if (m.removedNodes.length) {
            for (const rn of m.removedNodes) {
              if (rn.nodeType === 1 && (rn.tagName === "SELECT" || (rn.classList && rn.classList.contains("ps-wrap")) || (rn.childElementCount && rn.querySelector && rn.querySelector("select")))) {
                sawRemove = true;
                break;
              }
            }
          }
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue;
            if (n.tagName === "SELECT") enhanceSelect(n);
            else if (n.childElementCount && n.querySelectorAll) n.querySelectorAll("select").forEach(enhanceSelect);
          }
        }
        if (sawRemove && !_cleanTimer) {
          _cleanTimer = setTimeout(() => { _cleanTimer = null; _cleanupDetached(); }, 120);
        }
      });
      bodyObs.observe(document.body, { childList: true, subtree: true });
    }, 60);
  });

  window.gcRefreshPrettySelects = () => {
    enhanceAll(document);
    for (const ctx of _registry.values()) _renderTrigger(ctx);
  };
})();
