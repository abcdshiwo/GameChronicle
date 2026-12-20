/* ==========================================================================
   GameChronicle vNext Features Controller (Self-Contained Modular Layer)
   1. Commemorative Ticket / 35mm Film Postcard Studio (Game Detail)
   2. Physical Case / Cartridge Collector Shelf View (Games Library)
   3. Rinne Passive Companion Reactions (100% Read-Only Global)
   4. Backlog Rescue & Weekly Flag with Snowflake Stamp & Guild XP
   5. Cross-Decades Game Galaxy (Dashboard Era Upgrade & Fullscreen Modal)
   ========================================================================== */
(() => {
  "use strict";

  const _esc = (s) =>
    String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const _escCssUrl = (s) =>
    _esc(String(s == null ? "" : s).replace(/[()'"\\]/g, (ch) => encodeURIComponent(ch)));

  const _toast = (msg, isErr = false) => {
    if (typeof window.toast === "function") window.toast(msg, isErr);
  };

  const _api = async (url, opts = {}) => {
    if (typeof window.api === "function") return window.api(url, opts);
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.detail || data.error || `HTTP ${r.status}`);
    return data;
  };

  const _lsGet = (k, fallback = "") => {
    try { const v = localStorage.getItem(k); return v === null ? fallback : v; } catch { return fallback; }
  };
  const _lsSet = (k, v) => {
    try { localStorage.setItem(k, String(v)); } catch { }
  };

  const _fmtH = (sec) => {
    const h = Number(sec || 0) / 3600;
    return h >= 100 ? Math.round(h).toString() : h.toFixed(1);
  };

  const _isReducedMotion = () => {
    try {
      const fx = window.state && window.state.settings && window.state.settings.fx_preset;
      if (fx === "off") return true;
      return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch { return false; }
  };

  function _closeModalById(id) {
    if (typeof window.closeModal === "function") {
      window.closeModal(id);
      return;
    }
    const bd = document.getElementById(id);
    if (bd) bd.classList.remove("open");
  }

  function _ensureModalRoot(id, modalClass, titleHtml, bodyHtml, footHtml = "") {
    let bd = document.getElementById(id);
    if (!bd) {
      bd = document.createElement("div");
      bd.className = "modal-backdrop";
      bd.id = id;
      bd.innerHTML = `
        <div class="modal ${modalClass}">
          <div class="modal-head">
            <h3 class="vnext-m-title"></h3>
            <button type="button" class="icon-btn" data-vnext-close="${id}">✕</button>
          </div>
          <div class="modal-body vnext-m-body"></div>
          ${footHtml !== null ? `<div class="modal-foot vnext-m-foot"></div>` : ""}
        </div>`;
      bd.addEventListener("click", (ev) => {
        if (ev.target === bd || ev.target.closest(`[data-vnext-close="${id}"]`)) {
          _closeModalById(id);
        }
      });
      document.body.appendChild(bd);
    }
    const tEl = bd.querySelector(".vnext-m-title");
    const bEl = bd.querySelector(".vnext-m-body");
    const fEl = bd.querySelector(".vnext-m-foot");
    if (tEl && titleHtml !== undefined) tEl.innerHTML = titleHtml;
    if (bEl && bodyHtml !== undefined) bEl.innerHTML = bodyHtml;
    if (fEl && footHtml !== undefined && footHtml !== null) fEl.innerHTML = footHtml;
    if (typeof window.openModal === "function") window.openModal(id);
    else bd.classList.add("open");
    return bd;
  }

  function _isRinneUnlockedSafe() {
    try {
      if (typeof window.gcIsRinneUnlocked === "function") return Boolean(window.gcIsRinneUnlocked());
      if (typeof window.gcIsRinneAvailable === "function") return Boolean(window.gcIsRinneAvailable());
      return Boolean(window.state && window.state.settings && window.state.settings.rinne_unlocked);
    } catch { return false; }
  }

  // =========================================================================
  // FEATURE 1: Commemorative Ticket / 35mm Film Postcard Studio
  // =========================================================================
  const _tkState = {
    data: null,
    style: "ukiyo",      // ukiyo | film | sakura | console
    ratio: "3:4",        // 3:4 | 16:9
    quote: "",
    shotId: null,        // null = cover only (100% spoiler-free)
    showRarity: true,
    showDates: true,
    showAch: true,
    spoilerFree: false,
    renderSeq: 0,
  };

  const _tkImgCache = new Map();
  let _tkQuoteTimer = 0;

  function _loadImage(src) {
    if (!src) return Promise.resolve(null);
    if (_tkImgCache.has(src)) return _tkImgCache.get(src);
    const prom = new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (!res) _tkImgCache.delete(src);
          resolve(res);
        }
      };
      const timer = setTimeout(() => finish(null), 4000);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      img.src = src;
    });
    if (_tkImgCache.size > 48) _tkImgCache.clear();
    _tkImgCache.set(src, prom);
    return prom;
  }

  function _drawRoundedRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function _drawCoverImage(ctx, img, x, y, w, h, r = 0) {
    if (!img) return;
    ctx.save();
    if (r > 0) { _drawRoundedRect(ctx, x, y, w, h, r); ctx.clip(); }
    else { ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); }
    const ir = img.width / Math.max(1, img.height);
    const br = w / Math.max(1, h);
    let dw = w, dh = h, dx = x, dy = y;
    if (ir > br) { dh = h; dw = h * ir; dx = x - (dw - w) / 2; }
    else { dw = w; dh = w / ir; dy = y - (dh - h) / 2; }
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();
  }

  function _wrapCjkLines(ctx, text, maxWidth, maxLines = 3) {
    const raw = String(text || "").trim();
    if (!raw) return [];
    const lines = [];
    let cur = "";
    for (const ch of raw) {
      if (ch === "\n") {
        lines.push(cur);
        cur = "";
        if (lines.length >= maxLines) break;
        continue;
      }
      const next = cur + ch;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) {
          lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + "…";
          return lines;
        }
      } else {
        cur = next;
      }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    return lines;
  }

  function _drawBarcode(ctx, x, y, w, h, seedStr, color) {
    let seed = 2166136261;
    for (let i = 0; i < seedStr.length; i++) {
      seed ^= seedStr.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }
    ctx.save();
    ctx.fillStyle = color;
    let cx = x;
    while (cx < x + w - 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const bw = ((seed >>> 28) % 3) + 1.5;
      const gap = ((seed >>> 24) % 3) + 1.5;
      if (cx + bw <= x + w) ctx.fillRect(cx, y, bw, h);
      cx += bw + gap;
    }
    ctx.restore();
  }

  function _drawFallbackPoster(ctx, x, y, w, h, title, platTag, year, accentColor) {
    ctx.save();
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, "#1c2b48");
    grad.addColorStop(1, "#0d1628");
    ctx.fillStyle = grad;
    _drawRoundedRect(ctx, x, y, w, h, 16);
    ctx.fill();
    ctx.strokeStyle = accentColor || "rgba(212,177,106,0.45)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = accentColor || "#d4b16a";
    ctx.font = "800 18px 'Consolas', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(platTag || "ARCHIVE").slice(0, 18), x + w / 2, y + 48);
    ctx.fillStyle = "#f4efe4";
    ctx.font = "900 32px 'Microsoft YaHei', sans-serif";
    const ls = _wrapCjkLines(ctx, title || "GAME", w - 44, 3);
    ls.forEach((ln, i) => ctx.fillText(ln, x + w / 2, y + h * 0.44 + i * 44));
    if (year) {
      ctx.fillStyle = "#9eb0cc";
      ctx.font = "700 22px 'Consolas', monospace";
      ctx.fillText(String(year), x + w / 2, y + h - 38);
    }
    ctx.textAlign = "left";
    ctx.restore();
  }

  function _platformThemeColor(plat, sub) {
    const p = `${plat || ""} ${sub || ""}`.toLowerCase();
    if (p.includes("ps5") || p.includes("ps4") || p.includes("playstation")) return { bg: "#1d4ed8", fg: "#ffffff", tag: sub || "PlayStation" };
    if (p.includes("ns2") || p.includes("switch")) return { bg: "#dc2626", fg: "#ffffff", tag: sub || "Nintendo Switch" };
    if (p.includes("xbox")) return { bg: "#15803d", fg: "#ffffff", tag: sub || "Xbox" };
    if (p.includes("模拟器")) return { bg: "#b45309", fg: "#ffffff", tag: sub || "Retro Console" };
    return { bg: "#334155", fg: "#f8fafc", tag: sub || plat || "PC" };
  }

  async function _renderTicketCanvas() {
    const canvas = document.getElementById("vnextTicketCanvas");
    if (!canvas || !_tkState.data) return;
    const seq = ++_tkState.renderSeq;
    const g = _tkState.data.game;
    const isWide = _tkState.ratio === "16:9";
    const W = isWide ? 1600 : 1080;
    const H = isWide ? 900 : 1440;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    const activeShot = !_tkState.spoilerFree && _tkState.shotId
      ? (_tkState.data.screenshots || []).find((s) => s.id === _tkState.shotId)
      : null;

    const [coverImg, shotImg] = await Promise.all([
      _loadImage(g.cover_url),
      activeShot ? _loadImage(activeShot.url) : Promise.resolve(null),
    ]);
    if (seq !== _tkState.renderSeq) return;

    const st = _tkState.style;
    const pal = st === "sakura"
      ? { bg1: "#fbf5ee", bg2: "#f1e3de", card: "#fffdf9", ink: "#291d22", muted: "#7c656d", accent: "#b84366", accent2: "#d49a6a", line: "rgba(184,67,102,0.22)" }
      : st === "film"
      ? { bg1: "#12100e", bg2: "#1d1915", card: "#1a1714", ink: "#f5efe6", muted: "#a69888", accent: "#e5a84b", accent2: "#d97706", line: "rgba(229,168,75,0.24)" }
      : st === "console"
      ? { bg1: "#0c1322", bg2: "#131e36", card: "#16223b", ink: "#f8fafc", muted: "#94a3b8", accent: _platformThemeColor(g.platform, g.sub_platform).bg, accent2: "#eab308", line: "rgba(255,255,255,0.14)" }
      : { bg1: "#0b1629", bg2: "#142646", card: "#0f1e38", ink: "#f4efe4", muted: "#9eb0cc", accent: "#d4b16a", accent2: "#7dd3fc", line: "rgba(212,177,106,0.34)" };

    // Background
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, pal.bg1);
    bgGrad.addColorStop(1, pal.bg2);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle atmospheric radial aura
    const aura = ctx.createRadialGradient(W * 0.22, H * 0.18, 20, W * 0.22, H * 0.18, W * 0.72);
    aura.addColorStop(0, st === "sakura" ? "rgba(226,125,156,0.18)" : "rgba(212,177,106,0.14)");
    aura.addColorStop(1, "transparent");
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, W, H);

    // Style-specific frame ornament
    const pad = isWide ? 54 : 60;
    const fx = pad, fy = pad, fw = W - pad * 2, fh = H - pad * 2;

    if (st === "film") {
      // 35mm film sprocket strip left & right
      ctx.fillStyle = "#080706";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#1a1714";
      _drawRoundedRect(ctx, 76, 36, W - 152, H - 72, 16);
      ctx.fill();
      ctx.fillStyle = "#080706";
      for (let sy = 56; sy < H - 56; sy += 58) {
        _drawRoundedRect(ctx, 22, sy, 32, 24, 5); ctx.fill();
        _drawRoundedRect(ctx, W - 54, sy, 32, 24, 5); ctx.fill();
      }
      ctx.fillStyle = "rgba(229,168,75,0.68)";
      ctx.font = "700 18px 'Consolas', monospace";
      ctx.fillText("GC-35  KODAK PORTRA 400  ▶  FRAME 24A", 104, 28);
      ctx.textAlign = "right";
      ctx.fillText(`GAMECHRONICLE ARCHIVE · #${String(g.id).padStart(4, "0")}`, W - 104, H - 14);
      ctx.textAlign = "left";
    } else {
      // Ticket card body with perforated notch
      ctx.save();
      ctx.fillStyle = pal.card;
      _drawRoundedRect(ctx, fx, fy, fw, fh, 26);
      ctx.fill();
      ctx.strokeStyle = pal.line;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Inner hairline foil border
      _drawRoundedRect(ctx, fx + 14, fy + 14, fw - 28, fh - 28, 18);
      ctx.strokeStyle = st === "ukiyo" ? "rgba(212,177,106,0.45)" : pal.line;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Console color top bar
      if (st === "console") {
        const ptc = _platformThemeColor(g.platform, g.sub_platform);
        ctx.save();
        _drawRoundedRect(ctx, fx, fy, fw, fh, 26);
        ctx.clip();
        ctx.fillStyle = ptc.bg;
        ctx.fillRect(fx, fy, fw, 68);
        ctx.fillStyle = ptc.fg;
        ctx.font = "800 26px 'Segoe UI', 'Microsoft YaHei', sans-serif";
        ctx.fillText(`COLLECTOR ARCHIVE  ·  ${ptc.tag.toUpperCase()}`, fx + 40, fy + 44);
        ctx.restore();
      }

      // Sakura petals decoration
      if (st === "sakura") {
        ctx.fillStyle = "rgba(219,112,147,0.18)";
        for (let i = 0; i < 12; i++) {
          const px = fx + 80 + ((i * 197) % (fw - 160));
          const py = fy + 60 + ((i * 131) % (fh - 120));
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate((i * 0.7) % Math.PI);
          ctx.beginPath();
          ctx.ellipse(0, 0, 14, 7, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    const innerX = st === "film" ? 112 : fx + 44;
    const innerY = st === "film" ? 72 : (st === "console" ? fy + 96 : fy + 44);
    const innerW = W - innerX * 2;
    const innerH = H - (st === "film" ? 136 : (st === "console" ? fy + 140 : fy + 88));

    // Status stamp text
    const stampTxt = g.is_platinum ? "白金全成就" : (g.is_cleared ? "旅途通关" : "光影收藏");
    const stampEn = g.is_platinum ? "PLATINUM" : (g.is_cleared ? "CLEARED" : "ARCHIVE");

    // Layout: Wide 16:9 vs Portrait 3:4
    const platTag = g.sub_platform ? `${g.platform} · ${g.sub_platform}` : (g.platform || "PC");
    const hrsTxt = `${_fmtH(g.total_seconds)}h`;
    const dateSpan = g.first_date && g.last_date
      ? (g.first_date === g.last_date ? g.first_date : `${g.first_date}  →  ${g.last_date}`)
      : (g.last_date || g.first_date || "时间封存中");

    if (isWide) {
      // Left side: Cover (or Hero Screenshot + Inset Cover)
      const visualW = shotImg ? 640 : 410;
      const visualH = innerH - 20;
      if (shotImg) {
        _drawCoverImage(ctx, shotImg, innerX, innerY, visualW, visualH - 36, 18);
        if (coverImg) {
          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.55)";
          ctx.shadowBlur = 24;
          _drawCoverImage(ctx, coverImg, innerX + 22, innerY + visualH - 260, 162, 214, 12);
          ctx.restore();
          ctx.strokeStyle = "rgba(255,255,255,0.55)";
          ctx.lineWidth = 2.5;
          _drawRoundedRect(ctx, innerX + 22, innerY + visualH - 260, 162, 214, 12);
          ctx.stroke();
        }
      } else if (coverImg) {
        const covH = Math.min(524, visualH - 12);
        const covY = innerY + Math.max(0, (visualH - covH) / 2);
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.45)";
        ctx.shadowBlur = 28;
        _drawCoverImage(ctx, coverImg, innerX + 14, covY, 386, covH, 18);
        ctx.restore();
      } else {
        const covH = Math.min(500, visualH - 16);
        const covY = innerY + Math.max(0, (visualH - covH) / 2);
        _drawFallbackPoster(ctx, innerX + 14, covY, 386, covH, g.name, platTag, g.release_year, pal.accent);
      }

      // Perforated vertical divider
      const divX = innerX + visualW + 34;
      ctx.save();
      ctx.setLineDash([8, 9]);
      ctx.strokeStyle = pal.line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(divX, innerY);
      ctx.lineTo(divX, innerY + innerH);
      ctx.stroke();
      ctx.restore();

      // Right info column
      const rx = divX + 38;
      const rw = innerX + innerW - rx;
      let cy = innerY + 18;

      ctx.fillStyle = pal.accent;
      ctx.font = "800 20px 'Segoe UI', 'Microsoft YaHei', sans-serif";
      ctx.fillText(`GAMECHRONICLE  ·  COMMEMORATIVE TICKET  ·  ${platTag}`, rx, cy + 16);
      cy += 48;

      ctx.fillStyle = pal.ink;
      ctx.font = "900 44px 'Segoe UI', 'Microsoft YaHei', sans-serif";
      const titleLines = _wrapCjkLines(ctx, g.name, rw - 110, 2);
      for (const ln of titleLines) {
        ctx.fillText(ln, rx, cy + 36);
        cy += 54;
      }
      if (g.en_name && g.en_name.toLowerCase() !== g.name.toLowerCase()) {
        ctx.fillStyle = pal.muted;
        ctx.font = "600 22px 'Segoe UI', sans-serif";
        ctx.fillText(g.en_name.slice(0, 48), rx, cy + 14);
        cy += 38;
      }

      // Seal stamp top-right
      _drawSealStamp(ctx, innerX + innerW - 56, innerY + 86, 48, stampTxt, stampEn, g.is_platinum ? "#eab308" : pal.accent);

      // Metric pills row
      cy += 18;
      const pills = [
        { k: "总游玩时长", v: hrsTxt },
        { k: "发行年份", v: g.release_year ? String(g.release_year) : "经典" },
      ];
      if (_tkState.showRarity && g.gc_score != null) {
        pills.push({ k: "综合口碑", v: `${g.gc_rarity || ""} ${Math.round(g.gc_score)}` });
      }
      if (_tkState.showAch && g.achievements_total > 0) {
        pills.push({ k: "成就 / 奖杯", v: `${g.achievements_unlocked}/${g.achievements_total}` });
      } else if (_tkState.showAch && g.rating) {
        pills.push({ k: "个人评分", v: `★ ${g.rating}/10` });
      }

      const pillW = Math.floor((rw - (pills.length - 1) * 14) / pills.length);
      pills.forEach((p, idx) => {
        const px = rx + idx * (pillW + 14);
        ctx.fillStyle = st === "sakura" ? "rgba(184,67,102,0.08)" : "rgba(255,255,255,0.06)";
        _drawRoundedRect(ctx, px, cy, pillW, 84, 12);
        ctx.fill();
        ctx.fillStyle = pal.muted;
        ctx.font = "600 17px 'Microsoft YaHei', sans-serif";
        ctx.fillText(p.k, px + 16, cy + 28);
        ctx.fillStyle = pal.ink;
        ctx.font = "800 28px 'Segoe UI', 'Microsoft YaHei', sans-serif";
        ctx.fillText(p.v, px + 16, cy + 64);
      });
      cy += 110;

      if (_tkState.showDates) {
        ctx.fillStyle = pal.muted;
        ctx.font = "600 20px 'Consolas', 'Microsoft YaHei', sans-serif";
        ctx.fillText(`📅 旅程印记  ${dateSpan}`, rx, cy + 16);
        cy += 44;
      }

      // Quote box
      const qTxt = (_tkState.quote || "").trim();
      if (qTxt) {
        ctx.fillStyle = st === "sakura" ? "rgba(184,67,102,0.06)" : "rgba(212,177,106,0.09)";
        _drawRoundedRect(ctx, rx, cy, rw, 132, 14);
        ctx.fill();
        ctx.fillStyle = pal.accent;
        ctx.fillRect(rx, cy + 16, 5, 100);
        ctx.fillStyle = pal.ink;
        ctx.font = "600 24px 'Microsoft YaHei', sans-serif";
        const qLines = _wrapCjkLines(ctx, `“${qTxt}”`, rw - 44, 3);
        qLines.forEach((ln, i) => ctx.fillText(ln, rx + 24, cy + 44 + i * 36));
      }

      // Barcode footer
      const by = innerY + innerH - 66;
      _drawBarcode(ctx, rx, by, 260, 44, `${g.id}-${g.name}`, pal.muted);
      ctx.fillStyle = pal.muted;
      ctx.font = "600 18px 'Consolas', monospace";
      ctx.textAlign = "right";
      ctx.fillText(`NO. GC-${String(g.id).padStart(5, "0")}  ·  SPOILER-FREE ARCHIVE`, innerX + innerW, by + 30);
      ctx.textAlign = "left";
    } else {
      // Portrait 3:4 layout (1080×1440)
      let cy = innerY + 14;
      ctx.fillStyle = pal.accent;
      ctx.font = "800 22px 'Segoe UI', 'Microsoft YaHei', sans-serif";
      ctx.fillText(`GAMECHRONICLE  ·  ${platTag}`, innerX, cy + 20);
      ctx.textAlign = "right";
      ctx.fillStyle = pal.muted;
      ctx.font = "700 20px 'Consolas', monospace";
      ctx.fillText(`#${String(g.id).padStart(5, "0")}`, innerX + innerW, cy + 20);
      ctx.textAlign = "left";
      cy += 48;

      if (shotImg) {
        // Hero screenshot banner + inset physical cover
        const shH = 400;
        _drawCoverImage(ctx, shotImg, innerX, cy, innerW, shH, 18);
        if (coverImg) {
          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.58)";
          ctx.shadowBlur = 24;
          _drawCoverImage(ctx, coverImg, innerX + 26, cy + shH - 184, 162, 216, 12);
          ctx.restore();
          ctx.strokeStyle = "rgba(255,255,255,0.65)";
          ctx.lineWidth = 3;
          _drawRoundedRect(ctx, innerX + 26, cy + shH - 184, 162, 216, 12);
          ctx.stroke();
        }
        cy += shH + 46;
      } else {
        // Cover-centric museum layout
        const covW = 356, covH = 472;
        const covX = innerX + (innerW - covW) / 2;
        if (coverImg) {
          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.48)";
          ctx.shadowBlur = 32;
          _drawCoverImage(ctx, coverImg, covX, cy + 4, covW, covH, 18);
          ctx.restore();
        } else {
          _drawFallbackPoster(ctx, covX, cy + 4, covW, covH, g.name, platTag, g.release_year, pal.accent);
        }
        cy += covH + 34;
      }

      // Title + Seal Stamp
      ctx.fillStyle = pal.ink;
      ctx.font = "900 46px 'Segoe UI', 'Microsoft YaHei', sans-serif";
      const tLines = _wrapCjkLines(ctx, g.name, innerW - 130, 2);
      const stampCenterY = cy + 44;
      for (const ln of tLines) {
        ctx.fillText(ln, innerX, cy + 40);
        cy += 58;
      }
      if (g.en_name && g.en_name.toLowerCase() !== g.name.toLowerCase()) {
        ctx.fillStyle = pal.muted;
        ctx.font = "600 22px 'Segoe UI', sans-serif";
        ctx.fillText(g.en_name.slice(0, 44), innerX, cy + 16);
        cy += 36;
      }
      _drawSealStamp(ctx, innerX + innerW - 56, stampCenterY, 50, stampTxt, stampEn, g.is_platinum ? "#eab308" : pal.accent);

      // Perforated horizontal tear-line with side ticket notches
      cy += 22;
      ctx.save();
      ctx.setLineDash([10, 10]);
      ctx.strokeStyle = pal.line;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(innerX, cy);
      ctx.lineTo(innerX + innerW, cy);
      ctx.stroke();
      ctx.restore();
      if (st !== "film") {
        ctx.fillStyle = pal.bg1;
        ctx.beginPath(); ctx.arc(fx, cy, 22, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(fx + fw, cy, 22, 0, Math.PI * 2); ctx.fill();
      }
      cy += 34;

      // Metrics row
      const pills = [
        { k: "累计游玩", v: hrsTxt },
        { k: "发售年份", v: g.release_year ? String(g.release_year) : "经典" },
      ];
      if (_tkState.showRarity && g.gc_score != null) {
        pills.push({ k: "综合口碑", v: `${g.gc_rarity || ""} ${Math.round(g.gc_score)}` });
      }
      if (_tkState.showAch && g.achievements_total > 0) {
        pills.push({ k: "成就 / 奖杯", v: `${g.achievements_unlocked}/${g.achievements_total}` });
      } else if (_tkState.showAch && g.rating) {
        pills.push({ k: "个人评分", v: `★ ${g.rating}/10` });
      }
      const pW = Math.floor((innerW - (pills.length - 1) * 16) / pills.length);
      pills.forEach((p, idx) => {
        const px = innerX + idx * (pW + 16);
        ctx.fillStyle = st === "sakura" ? "rgba(184,67,102,0.08)" : "rgba(255,255,255,0.06)";
        _drawRoundedRect(ctx, px, cy, pW, 92, 14);
        ctx.fill();
        ctx.fillStyle = pal.muted;
        ctx.font = "600 18px 'Microsoft YaHei', sans-serif";
        ctx.fillText(p.k, px + 18, cy + 32);
        ctx.fillStyle = pal.ink;
        ctx.font = "800 30px 'Segoe UI', 'Microsoft YaHei', sans-serif";
        ctx.fillText(p.v, px + 18, cy + 70);
      });
      cy += 120;

      if (_tkState.showDates) {
        ctx.fillStyle = pal.muted;
        ctx.font = "600 22px 'Consolas', 'Microsoft YaHei', sans-serif";
        ctx.fillText(`📅 游玩起止  ${dateSpan}`, innerX, cy + 16);
        cy += 48;
      }

      // Quote box
      const qTxt = (_tkState.quote || "").trim();
      if (qTxt) {
        ctx.fillStyle = st === "sakura" ? "rgba(184,67,102,0.07)" : "rgba(212,177,106,0.09)";
        _drawRoundedRect(ctx, innerX, cy, innerW, 134, 14);
        ctx.fill();
        ctx.fillStyle = pal.accent;
        ctx.fillRect(innerX, cy + 16, 6, 102);
        ctx.fillStyle = pal.ink;
        ctx.font = "600 25px 'Microsoft YaHei', sans-serif";
        const qLines = _wrapCjkLines(ctx, `“${qTxt}”`, innerW - 48, 3);
        qLines.forEach((ln, i) => ctx.fillText(ln, innerX + 26, cy + 46 + i * 38));
      }

      // Barcode footer
      const by = H - (st === "film" ? 116 : fy + 92);
      _drawBarcode(ctx, innerX, by, 300, 48, `${g.id}-${g.name}`, pal.muted);
      ctx.fillStyle = pal.muted;
      ctx.font = "600 19px 'Consolas', monospace";
      ctx.textAlign = "right";
      ctx.fillText("GAMECHRONICLE · SPOILER-FREE CARD", innerX + innerW, by + 32);
      ctx.textAlign = "left";
    }
  }

  function _drawSealStamp(ctx, cx, cy, r, cnText, enText, color) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.14);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(0, 0, r - 6, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.font = "900 17px 'Microsoft YaHei', sans-serif";
    ctx.fillText(cnText, 0, -2);
    ctx.font = "800 11px 'Consolas', sans-serif";
    ctx.fillText(enText, 0, 18);
    ctx.restore();
  }

  window.openTicketCardModal = async (gameId) => {
    const gid = Number(gameId || (window.state && window.state.activeGameId) || 0);
    if (!gid) { _toast("请先打开一款游戏详情页", true); return; }
    try {
      const data = await _api(`/api/vnext/games/${gid}/ticket`);
      _tkState.data = data;
      _tkState.quote = data.suggested_quote || "";
      _tkState.shotId = (data.screenshots && data.screenshots[0]) ? data.screenshots[0].id : null;
      _tkState.spoilerFree = false;

      const styles = [
        { id: "ukiyo", name: "蓝染金箔 · 浮世绘票根", sub: "靛青烫金 · 撕票齿孔" },
        { id: "film", name: "35mm 胶片明信片", sub: "柯达齿孔 · 电影感留念" },
        { id: "sakura", name: "京都夜樱 · 和风绘卷", sub: "和纸浅暖 · 落樱印章" },
        { id: "console", name: "经典主机实体收藏卡", sub: "平台配色 · 奖杯纪念" },
      ];
      const shots = data.screenshots || [];

      const bodyHtml = `
        <div class="vnext-ticket-layout">
          <div class="vnext-ticket-preview-stage">
            <canvas id="vnextTicketCanvas"></canvas>
          </div>
          <div class="vnext-ticket-controls">
            <div class="vnext-ctrl-group">
              <div class="vnext-ctrl-lbl">🎨 版式风格</div>
              <div class="vnext-style-grid" id="vnextTkStyles">
                ${styles.map((s) => `
                  <button type="button" class="vnext-style-btn ${_tkState.style === s.id ? "active" : ""}" data-tk-style="${s.id}">
                    <span class="s-name">${_esc(s.name)}</span>
                    <span class="s-sub">${_esc(s.sub)}</span>
                  </button>`).join("")}
              </div>
            </div>

            <div class="vnext-ctrl-group">
              <div class="vnext-ctrl-lbl">📐 画幅比例</div>
              <div class="seg-toggle" id="vnextTkRatio">
                <button type="button" class="seg-btn ${_tkState.ratio === "3:4" ? "active" : ""}" data-tk-ratio="3:4">📱 竖版 3:4（小红书 / 朋友圈）</button>
                <button type="button" class="seg-btn ${_tkState.ratio === "16:9" ? "active" : ""}" data-tk-ratio="16:9">🖥 横版 16:9（B站 / 桌面）</button>
              </div>
            </div>

            <div class="vnext-ctrl-group">
              <div class="vnext-ctrl-lbl">✍️ 一句话通关感言（支持实时编辑）</div>
              <textarea id="vnextTkQuote" class="input" rows="2" maxlength="80" placeholder="写一句属于你的无剧透留念...">${_esc(_tkState.quote)}</textarea>
            </div>

            <div class="vnext-ctrl-group">
              <div class="vnext-ctrl-lbl">🧩 展示选项</div>
              <div class="vnext-toggle-chips" id="vnextTkChips">
                <span class="vnext-toggle-chip ${_tkState.showRarity ? "active" : ""}" data-tk-flag="showRarity">✨ 口碑徽章</span>
                <span class="vnext-toggle-chip ${_tkState.showDates ? "active" : ""}" data-tk-flag="showDates">📅 起止日期</span>
                <span class="vnext-toggle-chip ${_tkState.showAch ? "active" : ""}" data-tk-flag="showAch">🏆 成就/评分</span>
                <span class="vnext-toggle-chip ${_tkState.spoilerFree ? "active" : ""}" data-tk-flag="spoilerFree">🛡 绝对无剧透（仅封面）</span>
              </div>
            </div>

            <div class="vnext-ctrl-group">
              <div class="vnext-ctrl-lbl">📷 精选高光截图（${shots.length} 张可选，点击切换）</div>
              <div class="vnext-shot-strip" id="vnextTkShots">
                <div class="vnext-shot-thumb ${!_tkState.shotId ? "active" : ""}" data-tk-shot="">仅盒绘封面</div>
                ${shots.map((sh) => `
                  <div class="vnext-shot-thumb ${_tkState.shotId === sh.id ? "active" : ""}" data-tk-shot="${sh.id}" title="${_esc(sh.captured_at)}">
                    <img src="${_esc(sh.thumb_url)}" loading="lazy" alt="" />
                    ${sh.is_highlight ? `<span class="hl-dot">高光</span>` : ""}
                  </div>`).join("")}
              </div>
            </div>
          </div>
        </div>
      `;

      const footHtml = `
        <span class="muted" style="font-size:12px">纯本地高清 Canvas 渲染，不上传任何截图或个人数据</span>
        <div class="spacer"></div>
        <button type="button" class="btn btn-outline" id="btnVnextTkCopy">📋 复制图片</button>
        <button type="button" class="btn btn-accent" id="btnVnextTkSave">💾 导出高清 PNG</button>
      `;

      const bd = _ensureModalRoot(
        "vnextTicketModal",
        "modal-lg vnext-ticket-modal",
        `🎟️ 通关纪念票根 / 胶片明信片 · <span style="color:var(--accent)">${_esc(data.game.name)}</span>`,
        bodyHtml,
        footHtml
      );

      bd.querySelectorAll("[data-tk-style]").forEach((btn) => {
        btn.addEventListener("click", () => {
          _tkState.style = btn.dataset.tkStyle;
          bd.querySelectorAll("[data-tk-style]").forEach((b) => b.classList.toggle("active", b === btn));
          _renderTicketCanvas();
        });
      });
      bd.querySelectorAll("[data-tk-ratio]").forEach((btn) => {
        btn.addEventListener("click", () => {
          _tkState.ratio = btn.dataset.tkRatio;
          bd.querySelectorAll("[data-tk-ratio]").forEach((b) => b.classList.toggle("active", b === btn));
          _renderTicketCanvas();
        });
      });
      const qInp = bd.querySelector("#vnextTkQuote");
      if (qInp) {
        const scheduleQuoteRender = () => {
          _tkState.quote = qInp.value;
          if (_tkQuoteTimer) clearTimeout(_tkQuoteTimer);
          _tkQuoteTimer = setTimeout(() => {
            _tkQuoteTimer = 0;
            _renderTicketCanvas();
          }, 120);
        };
        qInp.addEventListener("input", (ev) => {
          if (ev && ev.isComposing) return;
          scheduleQuoteRender();
        });
        qInp.addEventListener("compositionend", () => scheduleQuoteRender());
      }
      bd.querySelectorAll("[data-tk-flag]").forEach((chip) => {
        chip.addEventListener("click", () => {
          const k = chip.dataset.tkFlag;
          _tkState[k] = !_tkState[k];
          chip.classList.toggle("active", _tkState[k]);
          _renderTicketCanvas();
        });
      });
      bd.querySelectorAll("[data-tk-shot]").forEach((el) => {
        el.addEventListener("click", () => {
          _tkState.shotId = el.dataset.tkShot ? Number(el.dataset.tkShot) : null;
          _tkState.spoilerFree = false;
          const sf = bd.querySelector('[data-tk-flag="spoilerFree"]');
          if (sf) sf.classList.remove("active");
          bd.querySelectorAll("[data-tk-shot]").forEach((x) => x.classList.toggle("active", x === el));
          _renderTicketCanvas();
        });
      });

      const _onTicketExported = async () => {
        try {
          if (typeof window.gcRecordEvent === "function") {
            await window.gcRecordEvent("ticket_exports", 1);
          } else {
            await _api("/api/guild/event", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ event_key: "ticket_exports", inc: 1 }),
            });
            if (typeof window.gcCheckAchievements === "function") window.gcCheckAchievements();
          }
        } catch { }
      };

      const btnSave = bd.querySelector("#btnVnextTkSave");
      if (btnSave) {
        btnSave.addEventListener("click", () => {
          const cv = document.getElementById("vnextTicketCanvas");
          if (!cv) return;
          const safe = (data.game.name || "game").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40);
          const fname = `GameChronicle_${safe}_${_tkState.style}.png`;
          const _dl = (href, revokeAfter) => {
            const a = document.createElement("a");
            a.download = fname;
            a.href = href;
            a.click();
            if (revokeAfter) setTimeout(() => { try { URL.revokeObjectURL(href); } catch { } }, 10000);
            _toast("纪念票根高清 PNG 已导出！");
            _onTicketExported();
          };
          try {
            if (typeof cv.toBlob === "function") {
              cv.toBlob((blob) => {
                if (!blob) {
                  try { _dl(cv.toDataURL("image/png"), false); } catch (err) { _toast("导出失败：" + (err.message || err), true); }
                  return;
                }
                _dl(URL.createObjectURL(blob), true);
              }, "image/png");
            } else {
              _dl(cv.toDataURL("image/png"), false);
            }
          } catch (err) {
            _toast("导出失败：" + (err.message || err), true);
          }
        });
      }
      const btnCopy = bd.querySelector("#btnVnextTkCopy");
      if (btnCopy) {
        btnCopy.addEventListener("click", () => {
          const cv = document.getElementById("vnextTicketCanvas");
          if (!cv || !navigator.clipboard || typeof ClipboardItem === "undefined") {
            _toast("当前浏览器环境不支持直接复制图片，请点击「导出高清 PNG」", true);
            return;
          }
          try {
            cv.toBlob(async (blob) => {
              if (!blob) { _toast("生成图片失败，请点击「导出高清 PNG」", true); return; }
              try {
                await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
                _toast("已复制到剪贴板，可直接 Ctrl+V 粘贴分享！");
                _onTicketExported();
              } catch {
                _toast("复制失败，请使用「导出高清 PNG」", true);
              }
            }, "image/png");
          } catch {
            _toast("复制失败，请使用「导出高清 PNG」", true);
          }
        });
      }

      _renderTicketCanvas();
    } catch (e) {
      _toast("打开纪念票根失败：" + (e.message || e), true);
    }
  };


  // =========================================================================
  // FEATURE 2: Physical Case / Cartridge Collector Shelf View
  // =========================================================================
  const _shelfState = {
    mode: _lsGet("gc_lib_view_mode", "grid"),       // grid | shelf
    material: _lsGet("gc_shelf_mat", "indigo"),     // indigo | cedar | washi
    display: _lsGet("gc_shelf_disp", "front"),      // front | spine
    groupBy: _lsGet("gc_shelf_group", "platform"),  // platform | rarity | status
    collapsed: new Set(),
  };

  window.gcGetLibViewMode = () => _shelfState.mode;

  window.gcSetLibViewMode = (mode) => {
    _shelfState.mode = mode === "shelf" ? "shelf" : "grid";
    _lsSet("gc_lib_view_mode", _shelfState.mode);
    const tog = document.getElementById("libViewModeToggle");
    if (tog) {
      tog.querySelectorAll("button[data-vmode]").forEach((b) => b.classList.toggle("active", b.dataset.vmode === _shelfState.mode));
    }
    const bar = document.getElementById("vnextShelfBar");
    if (bar) bar.style.display = _shelfState.mode === "shelf" ? "flex" : "none";
    const grid = document.getElementById("gamesGrid");
    if (grid) {
      grid.classList.toggle("vnext-shelf-active", _shelfState.mode === "shelf");
      if (window.state) {
        window.state._lastGamesCardIds = [];
        window.state._lastGamesCardHtmls = [];
      }
    }
    if (typeof window.renderGamesGrid === "function") window.renderGamesGrid();
  };

  function _shelfCaseClass(plat, sub) {
    const p = String(plat || "");
    const s = String(sub || "").toUpperCase();
    if (s === "NS2") return { cls: "case-ns2", band: "SWITCH 2", color: "#dc2626" };
    if (p.includes("Switch") || s === "SWITCH") return { cls: "case-switch", band: "SWITCH", color: "#e11d48" };
    if (s === "PS5") return { cls: "case-ps5", band: "PS5", color: "#2563eb" };
    if (s === "PS4" || p === "PlayStation") return { cls: "case-ps4", band: s || "PS4", color: "#1d4ed8" };
    if (p.includes("Xbox")) return { cls: "case-xbox", band: s || "XBOX", color: "#15803d" };
    if (["PS1", "SS", "DC"].includes(s)) return { cls: "case-jewel", band: s, color: "#475569" };
    if (["GB / GBC", "GBA", "NDS", "3DS", "PSP", "PSV", "FC", "SFC", "MD", "PCE", "N64", "NGC", "街机 ARCADE"].includes(s) || p === "模拟器") {
      return { cls: "case-handheld", band: s || "RETRO", color: "#b45309" };
    }
    return { cls: "case-pc", band: p || "PC", color: "#334155" };
  }

  function _shelfGroupMeta(item, fPlat, fSub) {
    const g = item.primary;
    if (_shelfState.groupBy === "rarity") {
      const r = g.gc_rarity || "未定级";
      const colors = { UR: "#c026d3", SSR: "#d97706", SR: "#2563eb", R: "#0891b2", N: "#475569", C: "#64748b", D: "#991b1b" };
      const order = { UR: 0, SSR: 1, SR: 2, R: 3, N: 4, C: 5, D: 6, "未定级": 7 };
      return { key: r, label: r === "未定级" ? "未定级档案" : `${r} 级收藏`, color: colors[r] || "#475569", order: order[r] ?? 9 };
    }
    if (_shelfState.groupBy === "status") {
      const st = item.focusStatus || g.status || "playing";
      const map = {
        perfect: { label: "👑 白金 / 全成就殿堂", color: "#ca8a04", order: 0 },
        completed: { label: "🏆 已通关收藏", color: "#0284c7", order: 1 },
        playing: { label: "🎮 正在游玩", color: "#16a34a", order: 2 },
        paused: { label: "⏸ 暂时搁置", color: "#d97706", order: 3 },
        wishlist: { label: "📌 计划玩 / 待拆封", color: "#7c3aed", order: 4 },
        dropped: { label: "📦 搁置档案", color: "#64748b", order: 5 },
      };
      const m = map[st] || { label: st, color: "#475569", order: 5 };
      return { key: st, ...m };
    }
    const plat = item.focusPlatform || fPlat || g.platform || "其它";
    const sub = item.focusSub || fSub || g.sub_platform || "";
    const sc = _shelfCaseClass(plat, sub);
    const lbl = (plat === "模拟器" && sub) ? `复古 · ${sub}` : (sub && sub !== plat ? `${plat} · ${sub}` : plat);
    const orderMap = { "PlayStation · PS5": 1, "Switch / NS2 · NS2": 2, "Switch / NS2 · Switch": 3, "PlayStation · PS4": 4, "Steam": 5, "Xbox / XGP": 6 };
    return { key: lbl, label: lbl, color: sc.color, order: orderMap[lbl] ?? (plat === "模拟器" ? 30 : 15) };
  }

  function _ensureShelfToolbar() {
    let bar = document.getElementById("vnextShelfBar");
    const grid = document.getElementById("gamesGrid");
    if (!bar && grid && grid.parentElement) {
      bar = document.createElement("div");
      bar.id = "vnextShelfBar";
      bar.className = "vnext-shelf-bar";
      bar.style.display = _shelfState.mode === "shelf" ? "flex" : "none";
      bar.innerHTML = `
        <span style="font-size:12.5px;font-weight:700;color:var(--accent)">🗄️ 实体收藏展柜</span>
        <div class="seg-toggle" id="vnextShelfDispTog">
          <button type="button" class="seg-btn ${_shelfState.display === "front" ? "active" : ""}" data-sdisp="front">📦 正面盒绘</button>
          <button type="button" class="seg-btn ${_shelfState.display === "spine" ? "active" : ""}" data-sdisp="spine">📚 书脊侧列</button>
        </div>
        <div class="seg-toggle" id="vnextShelfMatTog">
          <button type="button" class="seg-btn ${_shelfState.material === "indigo" ? "active" : ""}" data-smat="indigo">蓝染深木</button>
          <button type="button" class="seg-btn ${_shelfState.material === "cedar" ? "active" : ""}" data-smat="cedar">樱木原色</button>
          <button type="button" class="seg-btn ${_shelfState.material === "washi" ? "active" : ""}" data-smat="washi">和纸素雅</button>
        </div>
        <div class="seg-toggle" id="vnextShelfGrpTog">
          <button type="button" class="seg-btn ${_shelfState.groupBy === "platform" ? "active" : ""}" data-sgrp="platform">按平台分柜</button>
          <button type="button" class="seg-btn ${_shelfState.groupBy === "rarity" ? "active" : ""}" data-sgrp="rarity">按口碑分柜</button>
          <button type="button" class="seg-btn ${_shelfState.groupBy === "status" ? "active" : ""}" data-sgrp="status">按通关分柜</button>
        </div>
        <span class="muted" style="font-size:11.5px;margin-left:auto">悬停盒绘抽出 · 银章=已通关 · 金箔=白金全成就</span>
      `;
      grid.parentElement.insertBefore(bar, grid);
      bar.querySelectorAll("[data-sdisp]").forEach((b) => b.addEventListener("click", () => {
        _shelfState.display = b.dataset.sdisp;
        _lsSet("gc_shelf_disp", _shelfState.display);
        bar.querySelectorAll("[data-sdisp]").forEach((x) => x.classList.toggle("active", x === b));
        if (typeof window.renderGamesGrid === "function") window.renderGamesGrid();
      }));
      bar.querySelectorAll("[data-smat]").forEach((b) => b.addEventListener("click", () => {
        _shelfState.material = b.dataset.smat;
        _lsSet("gc_shelf_mat", _shelfState.material);
        bar.querySelectorAll("[data-smat]").forEach((x) => x.classList.toggle("active", x === b));
        const root = document.querySelector(".vnext-shelf-root");
        if (root) root.className = `vnext-shelf-root mat-${_shelfState.material}`;
      }));
      bar.querySelectorAll("[data-sgrp]").forEach((b) => b.addEventListener("click", () => {
        _shelfState.groupBy = b.dataset.sgrp;
        _lsSet("gc_shelf_group", _shelfState.groupBy);
        bar.querySelectorAll("[data-sgrp]").forEach((x) => x.classList.toggle("active", x === b));
        if (typeof window.renderGamesGrid === "function") window.renderGamesGrid();
      }));
    }
    if (bar) bar.style.display = _shelfState.mode === "shelf" ? "flex" : "none";
  }

  window.gcRenderPhysicalShelf = (pageSlice, ctx = {}) => {
    _ensureShelfToolbar();
    const grid = document.getElementById("gamesGrid");
    if (!grid) return false;
    grid.classList.add("vnext-shelf-active");

    const { fPlat = "", fSub = "", libMergeMode = false, libMergeSelected = new Set() } = ctx;
    const groups = new Map();
    for (const item of pageSlice) {
      const gm = _shelfGroupMeta(item, fPlat, fSub);
      if (!groups.has(gm.key)) groups.set(gm.key, { ...gm, items: [], totalSec: 0, cleared: 0 });
      const bucket = groups.get(gm.key);
      bucket.items.push(item);
      bucket.totalSec += Number(item.displaySeconds || 0);
      const st = item.focusStatus || item.primary.status;
      if (st === "completed" || st === "perfect") bucket.cleared += 1;
    }

    const sortedGroups = [...groups.values()].sort((a, b) => a.order - b.order || b.items.length - a.items.length);
    const isSpine = _shelfState.display === "spine";

    const html = `
      <div class="vnext-shelf-root mat-${_shelfState.material}">
        ${sortedGroups.map((grp) => {
          const isCol = _shelfState.collapsed.has(grp.key);
          const cardsHtml = grp.items.map((item) => {
            const g = item.primary;
            const plat = item.focusPlatform || fPlat || g.platform;
            const sub = item.focusSub || fSub || g.sub_platform;
            const sc = _shelfCaseClass(plat, sub);
            const covSrc = typeof window.resolveGameCoverUrl === "function"
              ? window.resolveGameCoverUrl(item.coverGame || g, null, 360, fPlat, fSub)
              : "";
            const st = item.focusStatus || g.status;
            const achU = Number(g.achievements_unlocked || 0);
            const achT = Number(g.achievements_total || 0);
            const isGold = st === "perfect" || (achT >= 5 && achU >= achT);
            const isSilver = !isGold && st === "completed";
            const sealHtml = isGold
              ? `<div class="vnext-foil-seal seal-gold" title="全成就 / 白金金箔印章"><span>👑</span><span>白金</span></div>`
              : (isSilver ? `<div class="vnext-foil-seal seal-silver" title="已通关银章"><span>✓</span><span>通关</span></div>` : "");
            const onClick = libMergeMode ? `toggleLibMergeSelect(${g.id})` : `openGameDetail(${g.id})`;
            const isSel = Boolean(libMergeMode && libMergeSelected.has(g.id));
            const hrs = `${_fmtH(item.displaySeconds)}h`;

            if (isSpine) {
              const pip = isGold ? `<span class="vnext-spine-pip seal-gold">👑</span>` : (isSilver ? `<span class="vnext-spine-pip seal-silver">✓</span>` : "");
              return `
                <div class="vnext-spine ${sc.cls}${isSel ? " merge-selected" : ""}" data-gid="${g.id}" onclick="${onClick}" title="${_esc(g.name)} · ${hrs}${g.gc_score ? ` · ${g.gc_rarity || ""} ${Math.round(g.gc_score)}` : ""}">
                  <span class="vnext-spine-tag">${_esc(sc.band.slice(0, 6))}</span>
                  <span class="vnext-spine-title">${_esc(g.name)}</span>
                  ${pip}
                </div>`;
            }

            return `
              <div class="vnext-case ${sc.cls}${isSel ? " merge-selected" : ""}" data-gid="${g.id}" onclick="${onClick}" title="${_esc(g.name)} (${hrs})">
                <div class="vnext-case-shell">
                  <div class="vnext-case-band">
                    <span>${_esc(sc.band)}</span>
                    ${g.gc_rarity ? `<span>${_esc(g.gc_rarity)}</span>` : ""}
                  </div>
                  <div class="vnext-case-art">
                    ${covSrc
                      ? `<img src="${_esc(covSrc)}" loading="lazy" decoding="async" alt="${_esc(g.name)}" />`
                      : `<div class="vnext-case-fallback">${_esc(g.name.slice(0, 14))}</div>`}
                    ${sealHtml}
                  </div>
                </div>
                <div class="vnext-case-caption" title="${_esc(g.name)}">${_esc(g.name)}</div>
                <div class="vnext-case-sub">${hrs}${g.release_year ? ` · ${g.release_year}` : ""}</div>
              </div>`;
          }).join("");

          return `
            <div class="vnext-shelf-group ${isCol ? "collapsed" : ""}" data-shelf-key="${_esc(grp.key)}">
              <div class="vnext-shelf-head" onclick="gcToggleShelfGroup(this)">
                <span class="sh-badge" style="background:${grp.color}">${_esc(grp.label)}</span>
                <span class="sh-meta">${grp.items.length} 款实体藏品 · 合计 ${_fmtH(grp.totalSec)}h${grp.cleared ? ` · 已通关 ${grp.cleared} 款` : ""}</span>
                <span class="sh-chev">▾</span>
              </div>
              <div class="vnext-shelf-body">
                <div class="vnext-shelf-row-wrap">
                  <div class="vnext-shelf-items ${isSpine ? "mode-spine" : ""}">${cardsHtml}</div>
                  <div class="vnext-shelf-plank"></div>
                </div>
              </div>
            </div>`;
        }).join("")}
      </div>
    `;
    grid.innerHTML = html;
    return true;
  };

  window.gcToggleShelfGroup = (headEl) => {
    const grp = headEl.closest(".vnext-shelf-group");
    if (!grp) return;
    const key = grp.dataset.shelfKey || "";
    const willCollapse = !grp.classList.contains("collapsed");
    grp.classList.toggle("collapsed", willCollapse);
    if (willCollapse) _shelfState.collapsed.add(key);
    else _shelfState.collapsed.delete(key);
  };


  // =========================================================================
  // FEATURE 3: Rinne Passive Companion Reactions (100% Read-Only)
  // =========================================================================
  let _whisperTimer = null;

  window.gcIsRinnePassiveEnabled = () => _lsGet("gc_rinne_passive", "1") !== "0";
  window.gcSetRinnePassiveEnabled = (on) => {
    _lsSet("gc_rinne_passive", on ? "1" : "0");
    _toast(on ? "已开启「凛音 · 静默陪伴感应」" : "已关闭「凛音 · 静默陪伴感应」");
  };

  window.gcSpawnRinneSnowBurst = (goldMode = false) => {
    if (_isReducedMotion()) return;
    const wrap = document.createElement("div");
    wrap.className = "vnext-snow-burst";
    const glyphs = goldMode ? ["❄️", "✨", "✦", "❄️", "🌟"] : ["❄️", "❅", "✦", "❄️"];
    const count = goldMode ? 28 : 18;
    for (let i = 0; i < count; i++) {
      const f = document.createElement("span");
      f.className = "vnext-snow-flake";
      f.textContent = glyphs[i % glyphs.length];
      f.style.left = `${(Math.random() * 96 + 2).toFixed(1)}%`;
      f.style.setProperty("--dur", `${(2.4 + Math.random() * 2.0).toFixed(2)}s`);
      f.style.setProperty("--delay", `${(Math.random() * 0.9).toFixed(2)}s`);
      f.style.setProperty("--drift", `${((Math.random() - 0.5) * 110).toFixed(0)}px`);
      f.style.fontSize = `${12 + Math.floor(Math.random() * 10)}px`;
      wrap.appendChild(f);
    }
    document.body.appendChild(wrap);
    setTimeout(() => wrap.remove(), 5200);
  };

  function _showRinneWhisperCard(tag, text, opts = {}) {
    const old = document.getElementById("vnextRinneWhisper");
    if (old) old.remove();
    if (_whisperTimer) { clearTimeout(_whisperTimer); _whisperTimer = null; }

    const el = document.createElement("div");
    el.id = "vnextRinneWhisper";
    el.className = "vnext-rinne-whisper";
    el.innerHTML = `
      <div class="vnext-rw-avatar" aria-hidden="true">${opts.icon || "❄️"}</div>
      <div class="vnext-rw-body">
        <div class="vnext-rw-head">
          <span class="vnext-rw-name">凛音 · 雪窗轻语</span>
          <span class="vnext-rw-tag">${_esc(tag)}</span>
          <button type="button" class="vnext-rw-close" title="收起">✕</button>
        </div>
        <div class="vnext-rw-text">${_esc(text)}</div>
        <div class="vnext-rw-actions">
          ${typeof window.toggleSecret3DCompanion === "function"
            ? `<button type="button" class="btn btn-sm btn-outline" id="vnextRwOpenRinne" style="padding:3px 9px;font-size:11.5px">❄️ 推开雪窗</button>`
            : ""}
          ${opts.actionLabel ? `<button type="button" class="btn btn-sm btn-accent" id="vnextRwExtra" style="padding:3px 9px;font-size:11.5px">${_esc(opts.actionLabel)}</button>` : ""}
        </div>
      </div>
    `;
    const dismiss = () => {
      el.classList.add("leaving");
      setTimeout(() => el.remove(), 260);
    };
    el.querySelector(".vnext-rw-close")?.addEventListener("click", dismiss);
    el.querySelector("#vnextRwOpenRinne")?.addEventListener("click", () => {
      dismiss();
      if (typeof window.openSecret3DCompanion === "function") window.openSecret3DCompanion();
    });
    if (opts.onAction) {
      el.querySelector("#vnextRwExtra")?.addEventListener("click", () => { dismiss(); opts.onAction(); });
    }
    document.body.appendChild(el);
    _whisperTimer = setTimeout(dismiss, opts.durationMs || 9500);
  }

  window.gcRinnePassiveTrigger = ({ tag = "雪窗陪伴", text = "", mood = "gentle", icon = "❄️", snow = false, gold = false, actionLabel = "", onAction = null } = {}) => {
    if (!window.gcIsRinnePassiveEnabled() || !text) return;
    // Respect hidden Snow Window unlock/enable gate so fresh installs never spoil Rinne before unlock!
    if (typeof window.gcIsRinneAvailable === "function" && !window.gcIsRinneAvailable()) return;
    if (snow || gold) window.gcSpawnRinneSnowBurst(Boolean(gold));
    // If Rinne's snow window is currently open, drive her live 3D expression + subtitle directly!
    const handled = typeof window.gcRinneReact === "function" && window.gcRinneReact({ text, mood, speak: false });
    if (!handled) {
      _showRinneWhisperCard(tag, text, { icon, actionLabel, onAction });
    }
  };

  window.gcRinneOnMilestone = (gameName, kind = "completed", gameId = 0) => {
    if (!window.gcIsRinnePassiveEnabled()) return;
    if (kind === "perfect") {
      window.gcRinnePassiveTrigger({
        tag: "白金祝贺",
        mood: "happy",
        icon: "👑",
        gold: true,
        text: `太厉害了……《${gameName}》竟然达成全成就白金了！雪窗外的雪花都在替你闪光呢，要不要趁热生成一张纪念票根珍藏起来？`,
        actionLabel: gameId ? "🎟️ 生成票根" : "",
        onAction: gameId ? () => window.openTicketCardModal(gameId) : null,
      });
    } else if (kind === "completed") {
      window.gcRinnePassiveTrigger({
        tag: "通关留念",
        mood: "happy",
        icon: "🏆",
        snow: true,
        text: `恭喜通关《${gameName}》！这段旅途一定留下了很多难忘的瞬间吧，休息一下，也可以留一张无剧透纪念票根哦。`,
        actionLabel: gameId ? "🎟️ 生成票根" : "",
        onAction: gameId ? () => window.openTicketCardModal(gameId) : null,
      });
    } else if (kind === "weekly_flag") {
      window.gcRinnePassiveTrigger({
        tag: "雪窗之约达成",
        mood: "happy",
        icon: "❄️",
        gold: true,
        text: `本周 Flag《${gameName}》顺利达成！我帮你盖上专属雪花印章啦，公会经验 +150 也已经入账~`,
      });
    }
  };

  window.gcRinneCheckTrackerUpdate = (st) => {
    if (!st || st.active_game) return;
    const ended = st.last_ended_session;
    // Always refresh Dashboard Weekly Flag on ANY newly ended session (independent of Rinne unlock or 45m duration)
    if (ended && ended.session_id) {
      const flagSeenKey = "gc_flag_seen_end_sid";
      if (_lsGet(flagSeenKey, "") !== String(ended.session_id)) {
        _lsSet(flagSeenKey, String(ended.session_id));
        if (typeof window.gcRefreshDashboardWeeklyFlag === "function") window.gcRefreshDashboardWeeklyFlag();
      }
    }
    if (!window.gcIsRinnePassiveEnabled()) return;
    if (typeof window.gcIsRinneAvailable === "function" && !window.gcIsRinneAvailable()) return;
    if (ended && ended.session_id && Number(ended.duration_seconds || 0) >= 2700) {
      const seenKey = "gc_rinne_seen_end_sid";
      if (_lsGet(seenKey, "") !== String(ended.session_id)) {
        _lsSet(seenKey, String(ended.session_id));
        const mins = Math.round(Number(ended.duration_seconds) / 60);
        const isLong = mins >= 90;
        const hrsStr = mins >= 60 ? `${(mins / 60).toFixed(1)} 小时` : `${mins} 分钟`;
        window.gcRinnePassiveTrigger({
          tag: isLong ? "长局归来" : "结束小憩",
          mood: isLong ? "gentle" : "happy",
          icon: isLong ? "🍵" : "❄️",
          text: isLong
            ? `欢迎回来~ 刚才在《${ended.game_name}》里一口气投入了 ${hrsStr} 呢。快起身活动一下手腕、喝口温水，刚才那段打得顺手吗？`
            : `《${ended.game_name}》这局玩了 ${hrsStr}，历程已经稳稳记好啦。稍微歇口气吧~`,
        });
      }
    }
  };

  function _checkLateNightSleepNudge() {
    if (!window.gcIsRinnePassiveEnabled()) return;
    if (typeof window.gcIsRinneAvailable === "function" && !window.gcIsRinneAvailable()) return;
    if (window.state && window.state.status && window.state.status.active_game) return;
    const now = new Date();
    const h = now.getHours();
    if (h >= 1 && h <= 4) {
      const ymd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      if (_lsGet("gc_rinne_sleep_ymd", "") !== ymd) {
        _lsSet("gc_rinne_sleep_ymd", ymd);
        const hhmm = `${String(h).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        window.gcRinnePassiveTrigger({
          tag: "深夜轻催睡",
          mood: "sleepy",
          icon: "🌙",
          text: `呼啊……都凌晨 ${hhmm} 了呢。游戏库明天也还会安安静静等你的，看完这一页就早点盖好被子休息吧，晚安~`,
        });
      }
    }
  }


  // =========================================================================
  // FEATURE 4: Backlog Rescue (反电子阳痿 · 周末轻通关计划) & Weekly Flag
  // =========================================================================
  const _rescueState = {
    mood: "weekend",
    platform: "",
    seenIds: [],
    picks: [],
    flagState: null,
  };

  window.gcRefreshDashboardWeeklyFlag = async () => {
    const showcasePanel = document.getElementById("dashShowcasePanel");
    const bodyEl = document.getElementById("dashShowcaseBody");
    if (!showcasePanel || !bodyEl) return;
    try {
      const st = await _api("/api/vnext/weekly-flag");
      _rescueState.flagState = st;
      let strip = document.getElementById("vnextDashFlagStrip");
      if (!st || !st.active) {
        if (strip) strip.remove();
        return;
      }
      if (!strip) {
        strip = document.createElement("div");
        strip.id = "vnextDashFlagStrip";
        bodyEl.parentElement.insertBefore(strip, bodyEl);
      }
      const f = st.active;
      strip.className = "vnext-flag-strip";
      strip.innerHTML = `
        <div class="vnext-flag-cover" style="cursor:pointer" onclick="openGameDetail(${f.game_id})">
          ${f.cover_url ? `<img src="${_esc(f.cover_url)}" alt="" />` : `<div class="vnext-case-fallback">🎯</div>`}
        </div>
        <div class="vnext-flag-main">
          <div class="vnext-flag-title-row">
            <span class="vnext-flag-badge">❄️ 本周 Flag · ${_esc(f.week_label)}</span>
            <strong style="cursor:pointer" onclick="openGameDetail(${f.game_id})">${_esc(f.game_name)}</strong>
            <span class="muted" style="font-size:12px">目标：${_esc(f.goal_label)}</span>
          </div>
          <div class="vnext-flag-bar-track"><div class="vnext-flag-bar-fill" style="width:${Math.max(4, Number(f.progress_pct || 0))}%"></div></div>
          <div class="muted" style="font-size:11.5px">${_esc(f.progress_text)} · 累计已盖章 ${st.completed_total} 枚雪花印章</div>
        </div>
        <div class="row-inline" style="gap:6px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm btn-outline" onclick="openGameDetail(${f.game_id})">打开详情</button>
          <button type="button" class="btn btn-sm ${f.goal_met ? "btn-accent" : "btn-outline"}" onclick="gcCompleteWeeklyFlag()">❄️ ${f.goal_met ? "达成盖章 +150 XP" : "手动盖章完成"}</button>
          <button type="button" class="btn btn-sm btn-ghost" onclick="openBacklogRescueModal()">管理</button>
        </div>
      `;
    } catch { }
  };

  let _flagActionBusy = false;
  window.gcCompleteWeeklyFlag = async () => {
    if (_flagActionBusy) return;
    _flagActionBusy = true;
    try {
      const res = await _api("/api/vnext/weekly-flag/complete", { method: "POST" });
      _rescueState.flagState = res;
      const medal = res.stamped_medal;
      _toast(`❄️ 已为《${medal ? medal.game_name : "本周 Flag"}》盖上凛音雪花印章！公会经验 +150`);
      if (res.guild_newly_unlocked && typeof window.gcHandleNewlyUnlocked === "function") {
        window.gcHandleNewlyUnlocked(res.guild_newly_unlocked);
      }
      if (window.gcRinneOnMilestone && medal) window.gcRinneOnMilestone(medal.game_name, "weekly_flag", medal.game_id);
      if (typeof window.gcCheckAchievements === "function") window.gcCheckAchievements();
      window.gcRefreshDashboardWeeklyFlag();
      if (document.getElementById("vnextRescueModal")?.classList.contains("open")) {
        _renderRescueModalContent();
      }
    } catch (e) {
      _toast("完成 Flag 失败：" + (e.message || e), true);
    } finally {
      _flagActionBusy = false;
    }
  };

  window.gcAbandonWeeklyFlag = async () => {
    try {
      _rescueState.flagState = await _api("/api/vnext/weekly-flag/abandon", { method: "POST" });
      _toast("已取消当前本周 Flag，可以重新挑选一款轻松开玩");
      window.gcRefreshDashboardWeeklyFlag();
      if (document.getElementById("vnextRescueModal")?.classList.contains("open")) {
        _renderRescueModalContent();
      }
    } catch (e) {
      _toast(e.message || String(e), true);
    }
  };

  window.gcClaimWeeklyFlag = async (gameId, idx) => {
    const sel = document.getElementById(`vnextGoalSel_${idx}`);
    const goalType = sel ? sel.value : "play_2h";
    try {
      const res = await _api("/api/vnext/weekly-flag/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game_id: Number(gameId), goal_type: goalType }),
      });
      _rescueState.flagState = res;
      const nm = res.active ? res.active.game_name : "目标游戏";
      _toast(`❄️ 已认领《${nm}》为本周 Flag！`);
      window.gcRinnePassiveTrigger({
        tag: "雪窗之约",
        mood: "happy",
        icon: "🎯",
        text: `和《${nm}》定下本周之约啦！不用着急，周末轻松推进一点点就很棒，完成记得回来找我盖雪花章哦~`,
      });
      window.gcRefreshDashboardWeeklyFlag();
      _renderRescueModalContent();
    } catch (e) {
      _toast("认领失败：" + (e.message || e), true);
    }
  };

  async function _fetchRescuePicks(resetSeen = false) {
    if (resetSeen) _rescueState.seenIds = [];
    const data = await _api("/api/vnext/backlog-rescue/suggest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mood: _rescueState.mood,
        platform: _rescueState.platform,
        exclude_ids: _rescueState.seenIds.slice(-18),
        count: 3,
      }),
    });
    _rescueState.picks = data.picks || [];
    for (const p of _rescueState.picks) {
      if (!_rescueState.seenIds.includes(p.id)) _rescueState.seenIds.push(p.id);
    }
    return data;
  }

  function _renderRescueModalContent() {
    const bd = document.getElementById("vnextRescueModal");
    if (!bd) return;
    const body = bd.querySelector(".vnext-m-body");
    if (!body) return;
    const fs = _rescueState.flagState || {};
    const active = fs.active;
    const history = fs.history || [];

    const moods = [
      { id: "weekend", label: "🍃 周末轻通关（5–12h 高分）" },
      { id: "retro_night", label: "🕹️ 一晚复古短篇（1–4h）" },
      { id: "hidden_gems", label: "💎 高分冷门遗珠（≥82分）" },
      { id: "finish_soon", label: "🏁 临门一脚（收尾半途佳作）" },
    ];

    const presetPlats = (window.state && window.state.presets && window.state.presets.platforms) || [];
    const gamePlats = [...new Set(((window.state && window.state.games) || []).map((g) => g.platform).filter(Boolean))].sort();
    const plats = gamePlats.length ? gamePlats : presetPlats;

    const rinneUnlocked = _isRinneUnlockedSafe();
    const activeHtml = active ? `
      <div class="vnext-flag-strip" style="margin-bottom:16px">
        <div class="vnext-flag-cover" style="cursor:pointer" onclick="closeModal('vnextRescueModal');openGameDetail(${active.game_id})">
          ${active.cover_url ? `<img src="${_esc(active.cover_url)}" alt="" />` : `<div class="vnext-case-fallback">🎯</div>`}
        </div>
        <div class="vnext-flag-main">
          <div class="vnext-flag-title-row">
            <span class="vnext-flag-badge">${rinneUnlocked ? "❄️" : "🎯"} 进行中 · ${_esc(active.week_label)}</span>
            <strong>${_esc(active.game_name)}</strong>
            <span class="muted" style="font-size:12px">目标：${_esc(active.goal_label)}</span>
          </div>
          <div class="vnext-flag-bar-track"><div class="vnext-flag-bar-fill" style="width:${Math.max(4, Number(active.progress_pct || 0))}%"></div></div>
          <div class="muted" style="font-size:12px">${_esc(active.progress_text)}</div>
        </div>
        <div class="row-inline" style="gap:6px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm btn-accent" onclick="gcCompleteWeeklyFlag()">${rinneUnlocked ? "❄️ 盖雪花章完成" : "🏅 打卡完成 Flag"}</button>
          <button type="button" class="btn btn-sm btn-ghost" onclick="gcAbandonWeeklyFlag()">换一款</button>
        </div>
      </div>` : "";

    const picksHtml = _rescueState.picks.length
      ? `<div class="vnext-rescue-grid">
          ${_rescueState.picks.map((p, idx) => {
            const pTag = p.sub_platform ? `${p.platform} · ${p.sub_platform}` : p.platform;
            return `
              <div class="vnext-rescue-card">
                <div class="vnext-rc-head">
                  <div class="vnext-rc-cov" onclick="closeModal('vnextRescueModal');openGameDetail(${p.id})">
                    ${p.cover_url ? `<div class="vnext-era-card-bg" style="background-image:url('${_escCssUrl(p.cover_url)}')"></div><img src="${_esc(p.cover_url)}" alt="" />` : `<div class="vnext-case-fallback">${_esc(p.name.slice(0, 8))}</div>`}
                  </div>
                  <div style="flex:1;min-width:0">
                    <div style="font-weight:800;font-size:13.5px;line-height:1.35;margin-bottom:4px;cursor:pointer" onclick="closeModal('vnextRescueModal');openGameDetail(${p.id})">${_esc(p.name)}</div>
                    <div class="muted" style="font-size:11.5px;margin-bottom:5px">${_esc(pTag)}${p.release_year ? ` · ${p.release_year}` : ""}</div>
                    <div class="row-inline" style="gap:5px;flex-wrap:wrap">
                      ${p.gc_score != null ? `<span class="badge badge-gold" style="font-size:10.5px">${_esc(p.gc_rarity || "评分")} ${Math.round(p.gc_score)}</span>` : ""}
                      <span class="badge badge-cyan" style="font-size:10.5px">${_esc(p.est_hours_label.split("（")[0])}</span>
                    </div>
                  </div>
                </div>
                <div class="vnext-rc-pitch">
                  <strong class="vnext-rc-pitch-lbl">${rinneUnlocked ? "❄️ 凛音安利：" : "✨ 精选推荐："}</strong>${_esc(p.rinne_pitch)}
                </div>
                <div class="vnext-rc-foot">
                  <select id="vnextGoalSel_${idx}" class="input input-sm" style="width:100%">
                    <option value="play_2h">🎯 本周推进 2 小时</option>
                    <option value="play_5h">🔥 本周推进 5 小时</option>
                    <option value="complete">🏆 本周直接通关</option>
                    <option value="ach_3">✨ 解锁 3 个新成就</option>
                  </select>
                  <button type="button" class="btn btn-sm btn-accent" style="width:100%" onclick="gcClaimWeeklyFlag(${p.id}, ${idx})">${rinneUnlocked ? "❄️ 认领为本周 Flag" : "🎯 认领为本周 Flag"}</button>
                </div>
              </div>`;
          }).join("")}
        </div>`
      : `<div class="empty-state">当前筛选条件下没有更多待玩候选，试试切换上方情绪模式或放宽平台筛选~</div>`;

    const medalsHtml = `
      <div class="vnext-medal-wall">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <strong style="font-size:13px">${rinneUnlocked ? "❄️ 凛音雪花印章纪念墙" : "🏅 每周 Flag 成就印章墙"}（累计达成 ${fs.completed_total || 0} 次 · 跨越 ${fs.completed_weeks || 0} 周）</strong>
          <span class="muted" style="font-size:11.5px">每次达成盖专属纪念章并奖励 +150 公会经验</span>
        </div>
        <div class="vnext-medal-list">
          ${history.length
            ? history.slice(0, 12).map((m) => `
                <div class="vnext-medal-chip" onclick="closeModal('vnextRescueModal');openGameDetail(${m.game_id})" title="完成于 ${_esc(m.completed_at)}">
                  <span class="vnext-medal-stamp">${_esc(m.stamp || (rinneUnlocked ? "❄️" : "🏅"))}</span>
                  <span><strong>${_esc(m.game_name)}</strong> · ${_esc(m.week_label)} · ${_esc(m.goal_label)}</span>
                </div>`).join("")
            : `<span class="muted" style="font-size:12px">还没有盖过纪念章，认领你的第一个轻松周末 Flag 吧！</span>`}
        </div>
      </div>
    `;

    body.innerHTML = `
      ${activeHtml}
      <div class="vnext-rescue-moods">
        ${moods.map((m) => `<button type="button" class="vnext-mood-pill ${_rescueState.mood === m.id ? "active" : ""}" data-rmood="${m.id}">${m.label}</button>`).join("")}
        <select id="vnextRescuePlat" class="input input-sm" style="width:136px;margin-left:auto">
          <option value="">全部平台</option>
          ${plats.map((p) => `<option value="${_esc(p)}" ${_rescueState.platform === p ? "selected" : ""}>${_esc(p)}</option>`).join("")}
        </select>
        <button type="button" class="btn btn-sm btn-outline" id="btnVnextRescueRefresh">🎲 换一批 3 款</button>
      </div>
      ${picksHtml}
      ${medalsHtml}
    `;

    body.querySelectorAll("[data-rmood]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        _rescueState.mood = btn.dataset.rmood;
        await _fetchRescuePicks(true);
        _renderRescueModalContent();
      });
    });
    body.querySelector("#vnextRescuePlat")?.addEventListener("change", async (ev) => {
      _rescueState.platform = ev.target.value;
      await _fetchRescuePicks(true);
      _renderRescueModalContent();
    });
    body.querySelector("#btnVnextRescueRefresh")?.addEventListener("click", async () => {
      await _fetchRescuePicks(false);
      _renderRescueModalContent();
    });
  }

  window.openBacklogRescueModal = async (initialMood = "") => {
    if (initialMood) _rescueState.mood = initialMood;
    const rinneUnlocked = _isRinneUnlockedSafe();
    _ensureModalRoot(
      "vnextRescueModal",
      "modal-lg vnext-rescue-modal",
      "🎯 反电子阳痿 · 周末轻通关计划（Backlog Rescue）",
      `<div class="empty-state">${rinneUnlocked ? "凛音正在翻看你的游戏库挑选轻快高分佳作..." : "正在翻看你的游戏库挑选轻快高分佳作..."}</div>`,
      `<span class="muted" style="font-size:12px">告别选择瘫痪：挑一款无负担的佳作，轻松享受通关正反馈</span><div class="spacer"></div><button type="button" class="btn btn-ghost" data-vnext-close="vnextRescueModal">关闭</button>`
    );
    try {
      const [wf] = await Promise.all([
        _api("/api/vnext/weekly-flag"),
        _fetchRescuePicks(true),
      ]);
      _rescueState.flagState = wf;
      _renderRescueModalContent();
    } catch (e) {
      _toast("加载轻通关推荐失败：" + (e.message || e), true);
    }
  };


  // =========================================================================
  // FEATURE 5: Cross-Decades Game Galaxy (跨年代游戏人生星河)
  // =========================================================================
  let _galaxyPlayedOnly = false;
  let _galaxyReqSeq = 0;

  function _buildPlatformEvolutionSvg(evo) {
    const rows = evo.platforms || [];
    const camps = evo.camps || [];
    const colors = {
      "任天堂阵营": "#ef4444",
      "索尼阵营": "#3b82f6",
      "PC / Steam": "#10b981",
      "Xbox 阵营": "#22c55e",
      "复古模拟器": "#f59e0b",
    };
    const W = 500, H = 200, padL = 36, padR = 16, padT = 18, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const barW = Math.min(54, plotW / Math.max(1, rows.length) - 20);

    let bars = "";
    rows.forEach((r, idx) => {
      const cx = padL + (idx + 0.5) * (plotW / Math.max(1, rows.length));
      const x = cx - barW / 2;
      let accY = padT + plotH;
      camps.forEach((c) => {
        const pct = Number((r.shares && r.shares[c]) || 0);
        if (pct <= 0) return;
        const bh = (pct / 100) * plotH;
        accY -= bh;
        bars += `<rect x="${x.toFixed(1)}" y="${accY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, bh).toFixed(1)}" fill="${colors[c] || "#64748b"}" rx="2"><title>${_esc(r.decade)} · ${_esc(c)}: ${pct}%</title></rect>`;
      });
      bars += `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="var(--text-muted, #9fb0cc)" font-size="11.5" font-weight="700">${_esc(r.decade)}</text>`;
      bars += `<text x="${cx.toFixed(1)}" y="${padT - 5}" text-anchor="middle" fill="var(--text, #cbd5e1)" font-size="10">${r.total}款</text>`;
    });

    const legend = camps.map((c) => `<span><span class="vnext-evo-dot" style="background:${colors[c] || "#64748b"}"></span>${_esc(c)}</span>`).join("");
    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--border-strong, rgba(148,163,184,0.32))" />
        ${bars}
      </svg>
      <div class="vnext-evo-legend">${legend}</div>
    `;
  }

  function _buildGenreEvolutionSvg(evo) {
    const rows = evo.genres || [];
    const genres = (evo.top_genres || []).slice(0, 6);
    if (!rows.length || !genres.length) {
      return `<div class="muted" style="font-size:12px;padding:24px 0;text-align:center">暂无足够的类型数据生成演变曲线</div>`;
    }
    const palette = ["#f59e0b", "#ec4899", "#38bdf8", "#a855f7", "#22c55e", "#f97316"];
    const W = 500, H = 200, padL = 36, padR = 18, padT = 18, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    let maxShare = 10;
    for (const r of rows) {
      for (const g of genres) maxShare = Math.max(maxShare, Number((r.shares && r.shares[g]) || 0));
    }
    maxShare = Math.ceil(maxShare / 10) * 10;

    let gridSvg = "";
    for (let i = 0; i <= 4; i++) {
      const y = padT + plotH - (i / 4) * plotH;
      const val = Math.round((i / 4) * maxShare);
      gridSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border, rgba(148,163,184,0.18))" />`;
      gridSvg += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-muted, #64748b)" font-size="9.5">${val}%</text>`;
    }

    let linesSvg = "";
    genres.forEach((gn, gi) => {
      const col = palette[gi % palette.length];
      const pts = rows.map((r, ri) => {
        const x = padL + (ri / Math.max(1, rows.length - 1)) * plotW;
        const sh = Number((r.shares && r.shares[gn]) || 0);
        const y = padT + plotH - (sh / Math.max(1, maxShare)) * plotH;
        return { x, y, sh, dec: r.decade };
      });
      const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      linesSvg += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" opacity="0.92" />`;
      pts.forEach((p) => {
        linesSvg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.4" fill="${col}"><title>${_esc(p.dec)} · ${_esc(gn)}: ${p.sh}%</title></circle>`;
      });
    });

    rows.forEach((r, ri) => {
      const x = padL + (ri / Math.max(1, rows.length - 1)) * plotW;
      linesSvg += `<text x="${x.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="var(--text-muted, #9fb0cc)" font-size="11.5" font-weight="700">${_esc(r.decade)}</text>`;
    });

    const legend = genres.map((gn, gi) => `<span><span class="vnext-evo-dot" style="background:${palette[gi % palette.length]}"></span>${_esc(gn)}</span>`).join("");
    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
        ${gridSvg}${linesSvg}
      </svg>
      <div class="vnext-evo-legend">${legend}</div>
    `;
  }

  window.openDecadesGalaxyModal = async (playedOnly = false) => {
    _galaxyPlayedOnly = Boolean(playedOnly);
    const reqSeq = ++_galaxyReqSeq;
    const bd = _ensureModalRoot(
      "vnextGalaxyModal",
      "modal-lg vnext-galaxy-modal",
      "🌌 跨年代游戏人生星河（Chronicle Across Decades）",
      `<div class="empty-state">正在编织横跨数十年的游戏史星河...</div>`,
      `<span class="muted" style="font-size:12px">点击任意游戏盒绘即可跳转至该作品详情页</span><div class="spacer"></div><button type="button" class="btn btn-ghost" data-vnext-close="vnextGalaxyModal">关闭</button>`
    );

    try {
      const data = await _api(`/api/vnext/decades-galaxy?played_only=${_galaxyPlayedOnly ? "true" : "false"}`);
      if (reqSeq !== _galaxyReqSeq) return;
      const sum = data.summary || {};
      const eras = data.eras || [];
      const tts = data.time_travel_gems || [];
      const evo = data.taste_evolution || {};

      const bodyHtml = `
        <div class="row-inline" style="justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:10px">
          <div class="seg-toggle">
            <button type="button" class="seg-btn ${!_galaxyPlayedOnly ? "active" : ""}" onclick="openDecadesGalaxyModal(false)">🌌 全库藏品（含吃灰与复古库）</button>
            <button type="button" class="seg-btn ${_galaxyPlayedOnly ? "active" : ""}" onclick="openDecadesGalaxyModal(true)">🎮 仅看已游玩作品</button>
          </div>
          <span class="muted" style="font-size:12px">
            ${sum.oldest_game ? `最早藏品：《${_esc(sum.oldest_game.name)}》(${sum.oldest_game.year})` : ""}
            ${sum.newest_game ? ` · 最新：《${_esc(sum.newest_game.name)}》(${sum.newest_game.year})` : ""}
            ${sum.unknown_year_count ? ` · 另有 ${sum.unknown_year_count} 款未标年份未入轴` : ""}
          </span>
        </div>

        <div class="vnext-galaxy-hero">
          <div class="vnext-gh-stat">
            <span class="vnext-gh-val">${sum.span_years || 0} 年</span>
            <span class="vnext-gh-lbl">横跨游戏史（${sum.min_year || "—"} → ${sum.max_year || "—"}）</span>
          </div>
          <div class="vnext-gh-stat">
            <span class="vnext-gh-val">${sum.total_games || 0} 款</span>
            <span class="vnext-gh-lbl">星河收录 · 累计 ${sum.total_hours || 0} 小时</span>
          </div>
          <div class="vnext-gh-stat">
            <span class="vnext-gh-val">${sum.time_travel_count || 0} 款</span>
            <span class="vnext-gh-lbl">跨时空补课（晚于发售 ≥10 年游玩）</span>
          </div>
          <div class="vnext-gh-stat">
            <span class="vnext-gh-val">${_esc(sum.favorite_decade || "—")}</span>
            <span class="vnext-gh-lbl">最偏爱时代 · ${_esc(sum.favorite_decade_title || "")}</span>
          </div>
        </div>

        <h4 style="margin:6px 0 10px;font-size:14.5px">✨ 游戏史星河纵轴（1980s → 2020s）</h4>
        <div class="vnext-galaxy-timeline">
          ${eras.map((e) => `
            <div class="vnext-era-chapter">
              <span class="vnext-era-dot" style="background:${e.accent};color:${e.accent}"></span>
              <div class="vnext-era-head">
                <div>
                  <span class="vnext-era-title" style="color:${e.accent}">${_esc(e.label)} · ${_esc(e.title)}</span>
                  <span class="muted" style="font-size:12px;margin-left:8px">${_esc(e.subtitle)}</span>
                </div>
                <div class="muted" style="font-size:12px">
                  <strong>${e.game_count}</strong> 款 · <strong>${e.total_hours}h</strong> · 通关 ${e.completed_count} 款${e.avg_score != null ? ` · 均分 ${e.avg_score}` : ""}
                </div>
              </div>
              <div class="row-inline" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">
                ${(e.top_platforms || []).map((p) => `<span class="badge" style="font-size:11px">${_esc(p.name)} (${p.count})</span>`).join("")}
                ${(e.top_genres || []).map((gn) => `<span class="badge badge-cyan" style="font-size:11px">#${_esc(gn.name)}</span>`).join("")}
              </div>
              <div class="vnext-era-covers">
                ${(e.featured_games || []).length
                  ? e.featured_games.map((g) => `
                      <div class="vnext-era-card" onclick="closeModal('vnextGalaxyModal');openGameDetail(${g.id})" title="${_esc(g.name)} (${g.hours}h)">
                        <div class="vnext-era-card-img">
                          ${g.cover_url ? `<div class="vnext-era-card-bg" style="background-image:url('${_escCssUrl(g.cover_url)}')"></div><img src="${_esc(g.cover_url)}" loading="lazy" alt="" />` : `<div class="vnext-case-fallback">${_esc(g.name.slice(0, 6))}</div>`}
                          ${g.release_year ? `<span class="vnext-era-yr">${g.release_year}</span>` : ""}
                        </div>
                        <div class="vnext-case-caption" style="font-size:11px" title="${_esc(g.name)}">${_esc(g.name)}</div>
                        <div class="vnext-case-sub">${g.hours}h${g.gc_rarity ? ` · ${g.gc_rarity}` : ""}</div>
                      </div>`).join("")
                  : `<span class="muted" style="font-size:12px">该年代暂无收录作品</span>`}
              </div>
            </div>`).join("")}
        </div>

        ${tts.length ? `
          <h4 style="margin:22px 0 6px;font-size:14.5px">⏳ 跨时空补课高光（跨越十年以上的经典重逢）</h4>
          <div class="muted" style="font-size:12px;margin-bottom:8px">你在当下重新拾起并沉迷其中的跨时代名作，共发掘 ${sum.time_travel_count} 款</div>
          <div class="vnext-tt-grid">
            ${tts.slice(0, 12).map((t) => `
              <div class="vnext-tt-card" onclick="closeModal('vnextGalaxyModal');openGameDetail(${t.id})">
                <div class="vnext-tt-cov">
                  ${t.cover_url ? `<div class="vnext-era-card-bg" style="background-image:url('${_escCssUrl(t.cover_url)}')"></div><img src="${_esc(t.cover_url)}" loading="lazy" alt="" />` : `<div class="vnext-case-fallback">⏳</div>`}
                </div>
                <div style="flex:1;min-width:0">
                  <span class="vnext-tt-span">跨越 ${t.span_years} 年 · ${t.release_year} → ${t.played_year}</span>
                  <div style="font-weight:700;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_esc(t.name)}</div>
                  <div class="muted" style="font-size:11.5px;margin-top:3px">${_esc(t.sub_platform || t.platform)} · ${t.hours}h${t.gc_score ? ` · ${t.gc_rarity || ""} ${Math.round(t.gc_score)}` : ""}</div>
                </div>
              </div>`).join("")}
          </div>` : ""}

        <h4 style="margin:22px 0 6px;font-size:14.5px">📈 跨年代品味演变曲线</h4>
        <div class="vnext-evo-grid">
          <div class="vnext-evo-card">
            <div style="font-size:13px;font-weight:700;margin-bottom:8px">🎮 主机与平台阵营占比变迁</div>
            ${_buildPlatformEvolutionSvg(evo)}
          </div>
          <div class="vnext-evo-card">
            <div style="font-size:13px;font-weight:700;margin-bottom:8px">🧬 核心类型偏好流派演变</div>
            ${_buildGenreEvolutionSvg(evo)}
          </div>
        </div>
      `;
      bd.querySelector(".vnext-m-body").innerHTML = bodyHtml;
    } catch (e) {
      if (reqSeq !== _galaxyReqSeq) return;
      bd.querySelector(".vnext-m-body").innerHTML = `<div class="empty-state">加载失败：${_esc(e.message || e)}</div>`;
    }
  };


  // =========================================================================
  // Bootstrap & Safe Non-Invasive UI Wiring
  // =========================================================================
  function _wireStaticEntryPoints() {
    // 1. Sync Library Grid/Shelf toggle initial state
    const tog = document.getElementById("libViewModeToggle");
    if (tog) {
      tog.querySelectorAll("button[data-vmode]").forEach((b) => {
        b.classList.toggle("active", b.dataset.vmode === _shelfState.mode);
        b.addEventListener("click", () => window.gcSetLibViewMode(b.dataset.vmode));
      });
    }
    if (_shelfState.mode === "shelf") _ensureShelfToolbar();

    // 2. Wire Rinne Passive Companion toggle inside Settings if present
    const chkPassive = document.getElementById("setRinnePassive");
    if (chkPassive) {
      chkPassive.checked = window.gcIsRinnePassiveEnabled();
      chkPassive.addEventListener("change", () => window.gcSetRinnePassiveEnabled(chkPassive.checked));
    }

    // 3. Load Dashboard Weekly Flag strip once DOM & API are ready
    setTimeout(() => {
      window.gcRefreshDashboardWeeklyFlag();
      _checkLateNightSleepNudge();
    }, 1400);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", _wireStaticEntryPoints);
  } else {
    _wireStaticEntryPoints();
  }
})();
