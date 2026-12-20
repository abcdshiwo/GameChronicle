/* ============================================================================
   GameChronicle · Open-Source Software Updater UI (GitHub Releases + Git)
   ============================================================================ */
(() => {
  const _e = (s) => (typeof esc === "function" ? esc(s) : String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));

  const up = {
    meta: null,
    latestCheck: null,
    checking: false,
    applying: false,
    restoring: false,
    restarting: false,
    releases: [],
    backups: [],
    loadingReleases: false,
    releasesLoadedOnce: false,
    voicePack: null,
    vpBusy: false,
    vpImporting: false,
  };

  function _safeHttpUrl(u, fallback) {
    const s = String(u || "").trim();
    return /^https?:\/\//i.test(s) ? s : fallback;
  }

  function _fmtMdInline(escapedText) {
    const codeTokens = [];
    let s = String(escapedText || "").replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => (
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
    ));
    s = s.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || "");
    return s;
  }

  function _splitMdTableRow(rawLine) {
    let trimmed = rawLine.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((c) => c.trim());
  }

  function _isMdTableSep(rawLine) {
    const cells = _splitMdTableRow(rawLine);
    return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function _renderReleaseMarkdown(md) {
    const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let listTag = "";
    let quoteLines = [];
    let inCode = false;
    let codeLines = [];

    const flushList = () => {
      if (listTag) {
        out.push(`</${listTag}>`);
        listTag = "";
      }
    };
    const flushQuote = () => {
      if (!quoteLines.length) return;
      out.push(`<blockquote class="gc-upd-md-quote">${_renderReleaseMarkdown(quoteLines.join("\n"))}</blockquote>`);
      quoteLines = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();

      if (inCode) {
        if (trimmed.startsWith("```")) {
          out.push(`<pre class="gc-upd-md-code"><code>${_e(codeLines.join("\n"))}</code></pre>`);
          inCode = false;
          codeLines = [];
        } else {
          codeLines.push(raw);
        }
        continue;
      }

      if (trimmed.startsWith("```")) {
        flushList();
        flushQuote();
        inCode = true;
        codeLines = [];
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        flushList();
        quoteLines.push(trimmed.replace(/^>\s?/, ""));
        continue;
      }
      flushQuote();

      if (!trimmed) {
        flushList();
        continue;
      }

      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        flushList();
        out.push(`<hr class="gc-upd-md-hr" />`);
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        flushList();
        const lvl = Math.min(4, Math.max(2, hMatch[1].length));
        out.push(`<h${lvl} class="gc-upd-md-h${lvl}">${_fmtMdInline(_e(hMatch[2]))}</h${lvl}>`);
        continue;
      }

      // GitHub Flavored Markdown table
      if (trimmed.includes("|") && i + 1 < lines.length && _isMdTableSep(lines[i + 1])) {
        flushList();
        const headers = _splitMdTableRow(trimmed);
        i += 1; // skip separator row
        const bodyRows = [];
        while (i + 1 < lines.length && lines[i + 1].trim().includes("|") && !/^#{1,4}\s/.test(lines[i + 1].trim())) {
          i += 1;
          bodyRows.push(_splitMdTableRow(lines[i]));
        }
        const thHtml = headers.map((h) => `<th>${_fmtMdInline(_e(h))}</th>`).join("");
        const trHtml = bodyRows.map((row) => (
          `<tr>${headers.map((_, ci) => `<td>${_fmtMdInline(_e(row[ci] ?? ""))}</td>`).join("")}</tr>`
        )).join("");
        out.push(`<div class="gc-upd-md-table-wrap"><table class="gc-upd-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
        continue;
      }

      const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
      if (ulMatch) {
        if (listTag !== "ul") {
          flushList();
          out.push(`<ul class="gc-upd-md-list">`);
          listTag = "ul";
        }
        out.push(`<li>${_fmtMdInline(_e(ulMatch[1]))}</li>`);
        continue;
      }

      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (listTag !== "ol") {
          flushList();
          out.push(`<ol class="gc-upd-md-list">`);
          listTag = "ol";
        }
        out.push(`<li>${_fmtMdInline(_e(olMatch[1]))}</li>`);
        continue;
      }

      flushList();
      out.push(`<p>${_fmtMdInline(_e(trimmed))}</p>`);
    }

    if (inCode && codeLines.length) {
      out.push(`<pre class="gc-upd-md-code"><code>${_e(codeLines.join("\n"))}</code></pre>`);
    }
    flushQuote();
    flushList();
    return out.join("");
  }

  function _stripMarkdownSummary(md) {
    return String(md || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^#{1,6}\s*/gm, "")
      .replace(/^>\s?/gm, "")
      .replace(/^[-*+]\s+/gm, "")
      .replace(/^---+$/gm, " ")
      .replace(/[*_`~|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function _formatUpdateErr(rawErr) {
    const msg = String(rawErr || "检查更新失败");
    if (/403|rate limit/i.test(msg)) {
      return `${msg}（GitHub 匿名查询频率受限，可稍后重试、在上方配置 HTTP 代理，或点击「GitHub Releases ↗」手动查看）`;
    }
    return msg;
  }

  async function _confirmDialog(message, opts = {}) {
    if (typeof showConfirm === "function") {
      return Boolean(await showConfirm(message, opts));
    }
    return window.confirm(message);
  }

  const UPD_DISMISS_KEY = "gc_upd_dismissed_ver_v1";

  function _dismissKeyForCheck(chk) {
    if (!chk) return "";
    return `${chk.update_kind || ""}:${chk.latest_version || ""}:${chk.latest_commit || ""}`;
  }

  function _hideUpdateBanner() {
    const el = document.getElementById("gcUpdateBanner");
    if (el) el.remove();
  }

  function _showUpdateBanner(chk, forceShow = false) {
    if (!chk || !chk.ok || !chk.has_update) {
      _hideUpdateBanner();
      return;
    }
    const key = _dismissKeyForCheck(chk);
    if (!forceShow) {
      try {
        if (key && localStorage.getItem(UPD_DISMISS_KEY) === key) return;
      } catch { }
    }
    _hideUpdateBanner();
    const banner = document.createElement("div");
    banner.id = "gcUpdateBanner";
    banner.className = "gc-upd-banner";
    const headline = `发现新稳定发行版 v${chk.latest_version}`;
    const subTxt = _stripMarkdownSummary(chk.release_notes || chk.message || "点击查看更新内容并一键安全备份升级")
      .slice(0, 72);
    banner.innerHTML = `
      <div class="gc-upd-banner-ico">🎉</div>
      <div class="gc-upd-banner-body">
        <div class="gc-upd-banner-title">${_e(headline)}</div>
        <div class="gc-upd-banner-sub">${_e(subTxt)}</div>
      </div>
      <div class="gc-upd-banner-ops">
        <button type="button" class="btn btn-xs btn-accent" id="gcUpdGoBtn">立即查看</button>
        <button type="button" class="btn btn-xs btn-ghost" id="gcUpdSkipBtn" title="本次版本不再提示">忽略</button>
      </div>
    `;
    document.body.appendChild(banner);
    banner.querySelector("#gcUpdGoBtn").addEventListener("click", () => {
      _hideUpdateBanner();
      if (typeof switchView === "function") switchView("settings");
      setTimeout(() => {
        const panel = document.getElementById("settingsUpdatePanel");
        if (panel) panel.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 160);
    });
    banner.querySelector("#gcUpdSkipBtn").addEventListener("click", () => {
      try { if (key) localStorage.setItem(UPD_DISMISS_KEY, key); } catch { }
      _hideUpdateBanner();
    });
  }

  window.previewUpdateBanner = (mockVer = "1.2.0") => {
    _showUpdateBanner({
      ok: true,
      has_update: true,
      update_kind: "release",
      latest_version: mockVer,
      release_notes: "新增雪窗双语声优演播、模拟器启动防误捕强化与后台异常一键重试。",
    }, true);
  };

  function _setSidebarBadge(show) {
    const navBtn = document.querySelector('#mainNav .nav-item[data-view="settings"]');
    if (!navBtn) return;
    let dot = navBtn.querySelector(".gc-upd-dot");
    if (show) {
      if (!dot) {
        dot = document.createElement("span");
        dot.className = "gc-upd-dot";
        dot.title = "发现新版本可更新";
        navBtn.appendChild(dot);
      }
    } else if (dot) {
      dot.remove();
    }
  }

  function _renderCard() {
    _renderVoicePackCard();
    const verEl = document.getElementById("updCurrentBadge");
    const statusEl = document.getElementById("updStatusBox");
    const notesEl = document.getElementById("updNotesBox");
    const applyBtn = document.getElementById("btnApplyUpdate");
    const relLink = document.getElementById("updReleaseLink");
    if (!verEl || !statusEl) return;

    const cur = (up.meta && up.meta.current) || {};
    const modeLbl = cur.install_mode === "git" ? "Git 源码模式" : "发行版模式";
    const shaTxt = cur.commit_short ? ` · ${cur.commit_short}` : "";
    verEl.innerHTML = `<span class="badge badge-cyan">v${_e(cur.version || "1.1.2")}${_e(shaTxt)}</span><span class="badge">${modeLbl}</span>`;

    const chk = up.latestCheck;
    if (relLink) {
      const fallbackUrl = "https://github.com/ZeldaBreath/GameChronicle/releases";
      const href = (chk && chk.release_url) || (up.meta && up.meta.releases_url) || fallbackUrl;
      relLink.href = _safeHttpUrl(href, fallbackUrl);
    }

    const chkBtn = document.getElementById("btnCheckUpdate");
    if (chkBtn) chkBtn.disabled = Boolean(up.checking);

    if (up.checking) {
      statusEl.className = "gc-upd-status";
      statusEl.textContent = "正在连接 GitHub 检查最新版本...";
      if (applyBtn) applyBtn.style.display = "none";
      if (notesEl) notesEl.style.display = "none";
      return;
    }

    if (!chk) {
      statusEl.className = "gc-upd-status";
      statusEl.textContent = "点击右侧「🔍 检查更新」获取 GitHub 最新发布版（更新前会自动备份本地数据库，绝不覆盖 data/ 数据）。";
      if (applyBtn) applyBtn.style.display = "none";
      if (notesEl) notesEl.style.display = "none";
      return;
    }

    if (!chk.ok) {
      _setSidebarBadge(false);
      if (chk._silentOffline) {
        statusEl.className = "gc-upd-status";
        statusEl.textContent = "暂未连接 GitHub 自动检查更新（当前离线或网络受限），随时可手动点击「🔍 检查更新」或配置 HTTP 代理。";
      } else {
        statusEl.className = "gc-upd-status is-err";
        statusEl.textContent = _formatUpdateErr(chk.error);
      }
      if (applyBtn) applyBtn.style.display = "none";
      if (notesEl) notesEl.style.display = "none";
      return;
    }

    _setSidebarBadge(Boolean(chk.has_update));

    if (chk.has_update) {
      statusEl.className = "gc-upd-status is-new";
      const pub = chk.published_at ? ` · 发布于 ${chk.published_at}` : "";
      const vpNote = (up.voicePack && up.voicePack.installed) ? " · 将同步校验更新本地语音包" : "";
      statusEl.innerHTML = `<strong>🎉 ${_e(chk.message)}</strong><span class="muted" style="margin-left:6px;font-size:12px">${_e(pub)}${_e(vpNote)}</span>`;
      if (applyBtn) {
        applyBtn.style.display = "";
        applyBtn.textContent = `⬇ 一键更新至 v${chk.latest_version}`;
      }
      if (notesEl) {
        if (chk.release_notes) {
          notesEl.style.display = "";
          notesEl.innerHTML = `<div class="gc-upd-notes-head">${_e(chk.release_name || "更新日志")}</div><div class="gc-upd-notes-md">${_renderReleaseMarkdown(chk.release_notes)}</div>`;
        } else {
          notesEl.style.display = "none";
        }
      }
    } else {
      statusEl.className = "gc-upd-status is-ok";
      statusEl.textContent = `✓ ${chk.message || "当前已是最新版本"}（检查于 ${chk.checked_at || "刚刚"}）`;
      if (applyBtn) applyBtn.style.display = "none";
      if (notesEl) notesEl.style.display = "none";
    }
  }

  function _mergeVoicePackState(nextVp) {
    if (!nextVp || typeof nextVp !== "object") return;
    const prevRemote = up.voicePack && up.voicePack.remote ? up.voicePack.remote : null;
    const hasRemoteField = Object.prototype.hasOwnProperty.call(nextVp, "remote") && nextVp.remote;
    up.voicePack = {
      ...(up.voicePack || {}),
      ...nextVp,
      remote: hasRemoteField ? nextVp.remote : (nextVp.remote === null && nextVp.can_download === false && prevRemote ? prevRemote : (nextVp.remote || prevRemote)),
    };
  }

  function _renderVoicePackCard() {
    const badgeEl = document.getElementById("setVpStatusBadge");
    const descEl = document.getElementById("setVpStatusDesc");
    const dlBtn = document.getElementById("btnSettingsDownloadVoicePack");
    const impBtn = document.getElementById("btnSettingsImportVoicePack");
    if (!badgeEl || !descEl || !dlBtn) return;

    const vp = up.voicePack;
    if (!vp) {
      badgeEl.className = "badge";
      badgeEl.textContent = "检测中...";
      descEl.textContent = "正在检测本地语音包状态...";
      return;
    }

    const installed = Boolean(vp.installed);
    const complete = Boolean(vp.complete);
    const zh = Number(vp.static_zh_baked || 0);
    const ja = Number(vp.static_ja_baked || 0);
    const tot = Number(vp.static_total || 1000);
    const clips = Number(vp.installed_clips ?? (zh + ja));
    const totalClips = Number(vp.total_clips || (tot * 2));
    const localVer = String(vp.installed_version || "").trim();
    const remote = vp.remote || null;
    const remoteTag = remote && remote.release_tag ? String(remote.release_tag) : "";
    const remoteSize = remote && Number(remote.size_mb || 0) > 0 ? `${Number(remote.size_mb).toFixed(1)} MB` : "约 74 MB";
    const hasVpUpdate = Boolean(installed && vp.has_update && remote);

    if (!installed) {
      badgeEl.className = "badge";
      badgeEl.textContent = "未安装";
      if (vp.local_zip_available && vp.local_zip_name) {
        descEl.textContent = `检测到本地目录已有语音压缩包「${vp.local_zip_name}」，点击右侧按钮可直接秒速解压安装（2,000 句中/日双语离线语音）。`;
        dlBtn.textContent = "📥 解压本地语音包";
      } else {
        descEl.textContent = `尚未下载离线语音包（${remoteTag ? `${remoteTag} · ` : ""}${remoteSize}，含 2,000 句中/日双语静态语音，免显卡即装即用）。`;
        dlBtn.textContent = "📥 一键下载语音包";
      }
      dlBtn.classList.add("btn-accent");
      dlBtn.classList.remove("btn-outline");
    } else if (!complete) {
      badgeEl.className = "badge badge-gold";
      badgeEl.textContent = `待补全 (${clips}/${totalClips})`;
      descEl.textContent = `当前已就绪 中 ${zh}/${tot} · 日 ${ja}/${tot} 句${localVer ? `（${localVer}）` : ""}，点击右侧一键补全缺失语音。`;
      dlBtn.textContent = "📥 一键补全语音包";
      dlBtn.classList.add("btn-accent");
      dlBtn.classList.remove("btn-outline");
    } else if (hasVpUpdate) {
      badgeEl.className = "badge badge-green";
      badgeEl.textContent = `有新版 ${remoteTag}`;
      descEl.textContent = `本地已就绪 ${clips.toLocaleString()}/${totalClips.toLocaleString()} 句${localVer ? `（当前 ${localVer}）` : ""} · 发现新版语音包 ${remoteTag}（${remoteSize}），支持增量仅更新变更句。`;
      dlBtn.textContent = `⬇ 一键更新语音包 (${remoteTag})`;
      dlBtn.classList.add("btn-accent");
      dlBtn.classList.remove("btn-outline");
    } else {
      badgeEl.className = "badge badge-green";
      badgeEl.textContent = `✓ 已就绪${localVer ? ` · ${localVer}` : ""}`;
      const remoteHint = remoteTag ? ` · 远程最新 ${remoteTag}` : "";
      descEl.textContent = `本地已就绪 ${clips.toLocaleString()} / ${totalClips.toLocaleString()} 句（中 ${zh} · 日 ${ja}）${remoteHint}，后续更新应用时将自动同步新版语音包。`;
      dlBtn.textContent = "↻ 检查 / 更新语音包";
      dlBtn.classList.remove("btn-accent");
      dlBtn.classList.add("btn-outline");
    }

    dlBtn.disabled = Boolean(up.vpBusy || up.vpImporting);
    if (impBtn) {
      impBtn.disabled = Boolean(up.vpBusy || up.vpImporting);
      if (up.vpImporting) impBtn.textContent = "⏳ 解压中...";
      else impBtn.textContent = "📂 导入本地 ZIP";
    }
  }

  window.refreshSettingsVoicePackCard = async (checkRemote = false) => {
    try {
      const repo = (document.getElementById("setUpdateRepo")?.value || "").trim();
      const qs = new URLSearchParams();
      if (checkRemote) qs.set("check_remote", "true");
      if (repo) qs.set("repo", repo);
      const res = await api(`/api/system/voice-pack${qs.toString() ? `?${qs.toString()}` : ""}`);
      if (res && res.ok) {
        _mergeVoicePackState(res);
        _renderVoicePackCard();
      }
    } catch { }
  };

  async function _persistUpdateRepoIfChanged() {
    const repoInp = document.getElementById("setUpdateRepo");
    const repo = (repoInp ? repoInp.value : "").trim();
    const savedRepo = String(
      (up.meta && up.meta.repo)
      || (window.state && window.state.settings && window.state.settings.update_repo)
      || ""
    ).trim();
    if (repo && repo !== savedRepo) {
      await api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update_repo: repo }),
      });
      if (up.meta) up.meta.repo = repo;
      if (window.state && window.state.settings) window.state.settings.update_repo = repo;
    }
    return repo;
  }

  window.downloadOrUpdateVoicePackFromSettings = async () => {
    if (up.vpBusy || up.vpImporting) return;
    up.vpBusy = true;
    _renderVoicePackCard();
    try {
      await _persistUpdateRepoIfChanged();
      const vp = up.voicePack || {};
      const isCompleteInstalled = Boolean(vp.installed && vp.complete);
      const payload = {
        prefer_local: !isCompleteInstalled,
        force_remote: isCompleteInstalled,
        skip_if_up_to_date: isCompleteInstalled,
      };
      const res = await api("/api/rinne/voice-pack/install-static", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res && res.task && typeof attachSubmittedTask === "function") {
        const attached = attachSubmittedTask(res.task, true);
        if (typeof toast === "function") {
          toast(
            isCompleteInstalled
              ? (attached ? "已开始后台检查并同步最新离线语音包，可在右下角查看进度" : "离线语音包更新任务已在后台运行中")
              : (attached ? "已开始一键下载并安装 2,000 句离线语音包，可在右下角查看进度" : "离线语音包下载任务已在后台运行中")
          );
        }
      } else if (typeof toast === "function") {
        toast("已提交离线语音包处理任务");
      }
    } catch (e) {
      if (typeof toast === "function") toast("启动语音包下载失败：" + e.message, true);
    } finally {
      up.vpBusy = false;
      _renderVoicePackCard();
    }
  };

  window.importVoicePackZipFromSettings = async (file) => {
    if (!file || up.vpImporting) return;
    up.vpImporting = true;
    _renderVoicePackCard();
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/rinne/voice-pack/import-zip", { method: "POST", body: fd });
      const res = await r.json().catch(() => ({}));
      if (r.ok && res && res.ok) {
        if (res.voice_pack_summary) _mergeVoicePackState(res.voice_pack_summary);
        else await window.refreshSettingsVoicePackCard(false);
        if (typeof window.gcRefreshRinneVoicePack === "function") window.gcRefreshRinneVoicePack();
        if (typeof toast === "function") toast(res.summary_text || "离线语音包导入解压完成");
      } else {
        throw new Error((res && res.detail) || `导入解压失败 (HTTP ${r.status})`);
      }
    } catch (e) {
      if (typeof toast === "function") toast("导入语音包失败：" + e.message, true);
    } finally {
      up.vpImporting = false;
      _renderVoicePackCard();
    }
  };

  window.loadUpdateCard = async (silentAutoCheck = false) => {
    try {
      const meta = await api("/api/system/version");
      up.meta = meta;
      if (meta && meta.voice_pack) _mergeVoicePackState(meta.voice_pack);
      if (meta && meta.cached_check) {
        up.latestCheck = meta.cached_check;
        if (meta.cached_check.voice_pack) _mergeVoicePackState(meta.cached_check.voice_pack);
      }
      const autoChk = document.getElementById("setUpdateAutoCheck");
      const repoInp = document.getElementById("setUpdateRepo");
      const chanSel = document.getElementById("setUpdateChannel");
      if (autoChk) autoChk.checked = meta.auto_check !== false;
      if (repoInp) repoInp.value = meta.repo || "ZeldaBreath/GameChronicle";
      if (chanSel) chanSel.value = "release";
      _renderCard();
      if (meta && meta.cached_check && meta.cached_check.has_update && meta.auto_check !== false) {
        _showUpdateBanner(meta.cached_check, false);
      }
      if (silentAutoCheck && meta.auto_check !== false && !meta.cached_check) {
        window.checkAppUpdates(false, true);
      }
    } catch {
      up.meta = up.meta || { current: { version: "1.1.2", install_mode: "release" } };
      _renderCard();
    }
  };

  window.checkAppUpdates = async (force = true, silent = false) => {
    if (up.checking) {
      if (!silent) _renderCard();
      return;
    }
    up.checking = true;
    if (!silent) _renderCard();
    try {
      const repo = (document.getElementById("setUpdateRepo")?.value || "").trim();
      const channel = "release";
      const res = await api("/api/system/check-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force, repo, channel }),
      });
      up.latestCheck = (silent && res && !res.ok) ? { ...res, _silentOffline: true } : res;
      if (res && res.voice_pack) _mergeVoicePackState(res.voice_pack);
      const hasUpd = Boolean(res && res.ok && res.has_update);
      _setSidebarBadge(hasUpd);
      if (hasUpd) _showUpdateBanner(res, !silent);
      if (!silent && typeof toast === "function") {
        if (!res.ok) toast(_formatUpdateErr(res.error), true);
        else if (res.has_update) toast(`🎉 ${res.message}`);
        else toast(res.message || "当前已是最新版本");
      }
    } catch (e) {
      up.latestCheck = { ok: false, error: e.message, _silentOffline: Boolean(silent) };
      _setSidebarBadge(false);
      if (!silent && typeof toast === "function") toast("检查更新失败：" + e.message, true);
    } finally {
      up.checking = false;
      _renderCard();
    }
  };

  window.applyAppUpdateNow = async () => {
    if (up.applying) return;
    up.applying = true;
    const btn = document.getElementById("btnApplyUpdate");
    if (btn) btn.disabled = true;
    try {
      await _persistUpdateRepoIfChanged();
      const res = await api("/api/system/apply-update", { method: "POST" });
      if (res && res.task && typeof attachSubmittedTask === "function") {
        if (attachSubmittedTask(res.task, true) && typeof toast === "function") {
          const withVp = Boolean(up.voicePack && up.voicePack.installed);
          toast(
            withVp
              ? "已开始后台安全更新（自动备份数据库，并同步更新本地语音包），完成后点击「重启后台服务」即可生效"
              : "已开始后台安全更新（自动备份数据库），完成后点击「重启后台服务」即可生效"
          );
        }
      }
    } catch (e) {
      if (typeof toast === "function") toast("启动更新失败：" + e.message, true);
    } finally {
      up.applying = false;
      if (btn) btn.disabled = false;
    }
  };

  window.restartAppBackendNow = async (opts = {}) => {
    const elevate = Boolean(opts && opts.elevate);
    if (up.restarting) return;
    up.restarting = true;
    const btn = (opts && opts.triggerBtn) || document.getElementById("btnRestartBackend");
    const oldTxt = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = elevate ? "等待系统授权..." : "正在重启..."; }
    try {
      let prevBootId = "";
      try {
        const curSt = await fetch("/api/status", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
        if (curSt && curSt.boot_id) prevBootId = String(curSt.boot_id);
      } catch { }
      if (elevate && typeof toast === "function") {
        toast("请在 Windows 弹窗中点击「是」授权管理员启动（仅用于只读连接国服 WeGame 大厅，绝不注入游戏）");
      }
      await api(elevate ? "/api/system/restart?elevate=true" : "/api/system/restart", { method: "POST" });
      if (typeof toast === "function") {
        toast(elevate ? "管理员授权成功，正在无缝重连后台服务..." : "后台服务正在重启，等待自动重连...");
      }
      // Wait for old server to drop OR new server boot_id to appear, then reload UI cleanly
      const start = Date.now();
      let sawDrop = false;
      await new Promise((r) => setTimeout(r, 1200));
      while (Date.now() - start < 24000) {
        try {
          const r = await fetch("/api/status", { cache: "no-store" });
          if (r.ok) {
            const st = await r.json().catch(() => null);
            const newBootId = st && st.boot_id ? String(st.boot_id) : "";
            if (sawDrop || (prevBootId && newBootId && newBootId !== prevBootId) || (!prevBootId && Date.now() - start > 3500)) {
              location.reload();
              return;
            }
          } else {
            sawDrop = true;
          }
        } catch {
          sawDrop = true;
        }
        await new Promise((r) => setTimeout(r, 600));
      }
      if (typeof toast === "function") toast("服务重启耗时较长，请稍后手动刷新页面", true);
    } catch (e) {
      if (typeof toast === "function") toast((elevate ? "" : "重启失败：") + e.message, true);
    } finally {
      up.restarting = false;
      if (btn) { btn.disabled = false; btn.textContent = oldTxt || "🔄 重启后台服务"; }
    }
  };

  function _renderBackups() {
    const box = document.getElementById("updBackupsList");
    if (!box) return;
    if (!up.backups.length) {
      box.innerHTML = `<span class="muted">暂无快照（首次执行在线更新或版本切换时将自动生成 WAL 安全快照）。</span>`;
      return;
    }
    box.innerHTML = up.backups.map((b) => `
      <div class="row-inline" style="justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px dashed var(--border)">
        <div style="min-width:0">
          <span class="badge" style="margin-right:6px">${_e(b.kind || "快照")}</span>
          <code style="font-size:11.5px">${_e(b.filename)}</code>
          <span class="muted" style="margin-left:6px;font-size:11px">${_e(b.created_at)} · ${Number(b.size_mb || 0).toFixed(2)} MB</span>
        </div>
        <button type="button" class="btn btn-xs btn-outline gc-upd-restore-btn" data-bk="${_e(b.filename)}" ${up.restoring ? "disabled" : ""}>♻ 恢复此快照</button>
      </div>
    `).join("");
    box.querySelectorAll(".gc-upd-restore-btn").forEach((btn) => {
      btn.addEventListener("click", () => window.restoreDbBackupNow(btn.dataset.bk || ""));
    });
  }

  function _syncRollbackBtnState() {
    const sel = document.getElementById("updReleaseSelect");
    const rbBtn = document.getElementById("btnRollbackVersion");
    if (!rbBtn) return;
    if (!sel || !up.releases.length || sel.value === "") {
      rbBtn.disabled = true;
      rbBtn.textContent = "⏪ 切换至此版本";
      return;
    }
    const item = up.releases[Number(sel.value)];
    if (!item) {
      rbBtn.disabled = true;
      rbBtn.textContent = "⏪ 切换至此版本";
    } else if (item.is_current) {
      rbBtn.disabled = true;
      rbBtn.textContent = "✓ 当前已在此版本";
    } else {
      rbBtn.disabled = false;
      rbBtn.textContent = "⏪ 切换至此版本";
    }
  }

  function _renderReleasesSelect(noteText = "") {
    const sel = document.getElementById("updReleaseSelect");
    const noteEl = document.getElementById("updReleasesNote");
    if (!sel) return;
    if (!up.releases.length) {
      sel.innerHTML = `<option value="">暂无已发布的稳定 Release（可在 GitHub 创建 Tag / Release 后拉取）</option>`;
      if (noteEl && noteText) noteEl.textContent = noteText;
      _syncRollbackBtnState();
      return;
    }
    sel.innerHTML = up.releases.map((r, i) => {
      const curTag = r.is_current ? " [当前版本]" : "";
      const titlePart = (r.name && r.name !== r.tag_name) ? ` — ${r.name}` : "";
      const dt = r.published_at ? ` · ${r.published_at}` : "";
      return `<option value="${i}" ${r.is_current ? "selected" : ""}>${_e(r.tag_name)}${_e(curTag)}${_e(titlePart)}${_e(dt)}</option>`;
    }).join("");
    if (noteEl) {
      if (up.releases.length === 1 && up.releases[0].is_current) {
        noteEl.textContent = `${noteText ? `${noteText} · ` : ""}当前仅有 1 个已发布版本（即正在运行的 ${up.releases[0].tag_name}），后续发布新版本后可在此一键跨版本切换或回退。`;
      } else if (noteText) {
        noteEl.textContent = noteText;
      }
    }
    _syncRollbackBtnState();
  }

  window.loadStableReleases = async (silent = false) => {
    if (up.loadingReleases) return;
    up.loadingReleases = true;
    const fetchBtn = document.getElementById("btnFetchReleases");
    if (fetchBtn) fetchBtn.disabled = true;
    const noteEl = document.getElementById("updReleasesNote");
    if (noteEl && !silent) noteEl.textContent = "正在拉取 GitHub 历史稳定版本列表与本地快照...";
    try {
      const repo = (document.getElementById("setUpdateRepo")?.value || "").trim();
      const res = await api(`/api/system/releases?repo=${encodeURIComponent(repo)}`);
      up.releases = (res && res.releases) || [];
      up.backups = (res && res.backups) || [];
      up.releasesLoadedOnce = true;
      _renderReleasesSelect((res && res.source_note) || "");
      _renderBackups();
    } catch (e) {
      if (noteEl) noteEl.textContent = "拉取版本列表失败：" + e.message;
      if (!silent && typeof toast === "function") toast("拉取版本列表失败：" + e.message, true);
    } finally {
      up.loadingReleases = false;
      if (fetchBtn) fetchBtn.disabled = false;
    }
  };

  window.refreshDbBackups = async () => {
    try {
      const res = await api("/api/system/backups");
      up.backups = (res && res.backups) || [];
      _renderBackups();
    } catch { }
  };

  window.rollbackToSelectedVersion = async () => {
    const sel = document.getElementById("updReleaseSelect");
    const idx = sel && sel.value !== "" ? Number(sel.value) : -1;
    const item = up.releases[idx];
    if (!item || item.is_current) return;
    const vpHint = (up.voicePack && up.voicePack.installed) ? "\n本地已安装离线语音包，切换时也将自动同步对应版本语音包。" : "";
    const ok = await _confirmDialog(
      `确认将程序安全切换至版本 ${item.tag_name}？\n\n切换前会自动备份当前数据库快照，不会删除你的游戏记录、截图与封面。${vpHint}`,
      { title: "切换 / 回退软件版本", okText: `切换至 ${item.tag_name}`, danger: false }
    );
    if (!ok) return;
    const btn = document.getElementById("btnRollbackVersion");
    if (btn) btn.disabled = true;
    try {
      await _persistUpdateRepoIfChanged();
      const res = await api("/api/system/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_tag: item.tag_name, download_url: item.download_url || "" }),
      });
      if (res && res.task && typeof attachSubmittedTask === "function") {
        if (attachSubmittedTask(res.task, true) && typeof toast === "function") {
          toast(`已开始切换至 ${item.tag_name}（已自动留存数据库快照），完成后重启后台服务即可生效`);
        }
      }
    } catch (e) {
      if (typeof toast === "function") toast("切换版本失败：" + e.message, true);
    } finally {
      _syncRollbackBtnState();
    }
  };

  window.restoreDbBackupNow = async (filename) => {
    if (!filename || up.restoring) return;
    const ok = await _confirmDialog(
      `确认将本地数据库恢复为快照 ${filename}？\n\n（恢复前会先为当前数据库自动留存一份保护快照，绝不丢失数据）`,
      { title: "恢复数据库快照", okText: "确认恢复快照", danger: true }
    );
    if (!ok) return;
    up.restoring = true;
    _renderBackups();
    try {
      const res = await api("/api/system/restore-backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename }),
      });
      if (typeof toast === "function") toast(res.message || "数据库快照已恢复");
      await window.refreshDbBackups();
      if (res && res.restart_required) {
        const doRestart = await _confirmDialog(
          "数据库快照已恢复成功！建议立即重启后台服务以刷新内存缓存并加载恢复后的数据。",
          { title: "重启后台服务", okText: "立即重启", danger: false }
        );
        if (doRestart) window.restartAppBackendNow();
      }
    } catch (e) {
      if (typeof toast === "function") toast("恢复快照失败：" + e.message, true);
    } finally {
      up.restoring = false;
      _renderBackups();
    }
  };

  document.addEventListener("DOMContentLoaded", () => {
    const bChk = document.getElementById("btnCheckUpdate");
    if (bChk) bChk.addEventListener("click", () => window.checkAppUpdates(true, false));
    const bApp = document.getElementById("btnApplyUpdate");
    if (bApp) bApp.addEventListener("click", () => window.applyAppUpdateNow());
    const bRst = document.getElementById("btnRestartBackend");
    if (bRst) bRst.addEventListener("click", () => window.restartAppBackendNow());
    const bFetchRel = document.getElementById("btnFetchReleases");
    if (bFetchRel) bFetchRel.addEventListener("click", () => window.loadStableReleases(false));
    const bRb = document.getElementById("btnRollbackVersion");
    if (bRb) bRb.addEventListener("click", () => window.rollbackToSelectedVersion());
    const bRefBk = document.getElementById("btnRefreshBackups");
    if (bRefBk) bRefBk.addEventListener("click", () => window.refreshDbBackups());
    const bVpDl = document.getElementById("btnSettingsDownloadVoicePack");
    if (bVpDl) bVpDl.addEventListener("click", () => window.downloadOrUpdateVoicePackFromSettings());
    const bVpImp = document.getElementById("btnSettingsImportVoicePack");
    const inpVpZip = document.getElementById("setVoicePackZipInput");
    if (bVpImp && inpVpZip) {
      bVpImp.addEventListener("click", () => inpVpZip.click());
      inpVpZip.addEventListener("change", () => {
        const f = inpVpZip.files && inpVpZip.files[0];
        inpVpZip.value = "";
        if (f) window.importVoicePackZipFromSettings(f);
      });
    }
    const autoChk = document.getElementById("setUpdateAutoCheck");
    if (autoChk) {
      autoChk.addEventListener("change", () => {
        const nextVal = autoChk.checked;
        if (window.state && window.state.settings) window.state.settings.update_auto_check = nextVal;
        api("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ update_auto_check: nextVal }),
        }).catch(() => {
          autoChk.checked = !nextVal;
          if (window.state && window.state.settings) window.state.settings.update_auto_check = !nextVal;
        });
        if (!nextVal) _hideUpdateBanner();
      });
    }
    const relSel = document.getElementById("updReleaseSelect");
    if (relSel) relSel.addEventListener("change", _syncRollbackBtnState);
    const drawer = document.getElementById("updRollbackDrawer");
    if (drawer) {
      drawer.addEventListener("toggle", () => {
        if (drawer.open && !up.releasesLoadedOnce) {
          window.loadStableReleases(true);
        }
      });
    }

    // Handle tray link /#settings-update
    if (location.hash === "#settings-update") {
      setTimeout(async () => {
        if (typeof switchView === "function") switchView("settings");
        const panel = document.getElementById("settingsUpdatePanel");
        if (panel) panel.scrollIntoView({ behavior: "smooth", block: "center" });
        await window.loadUpdateCard(false);
        window.checkAppUpdates(true, false);
      }, 450);
    } else {
      setTimeout(() => window.loadUpdateCard(true), 1200);
    }
  });
})();
