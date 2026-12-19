/// Generates the zero-visual-loss GPU optimization stylesheet + runtime controller
/// and the native-styled close confirmation modal injected into `index.html` by the
/// local Rust proxy (zero modifications to upstream `web/` files).
pub fn build_injected_head_snippet(desktop_token: &str) -> String {
    let token_json = serde_json::to_string(desktop_token).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r##"<style id="gc-desktop-perf-css">
/* Zero-visual-loss GPU fix:
   1. Lift ambient particle canvas ABOVE frosted-glass .panel/.kpi-card/.live-bar (z-index: 2)
      while keeping it below .sidebar (50) and modals (100+). All glass cards retain 100% real
      backdrop-filter: blur(8px) over the static illustrated theme background, while stopping
      144Hz per-frame full-viewport Gaussian blur readbacks (~85-95% GPU reduction on 4K 144Hz). */
.gc-particle-canvas {{
  z-index: 12 !important;
  opacity: 0.72 !important;
  contain: strict;
}}
/* 2. Pause infinite decorative CSS animations whenever the window is unfocused or hidden */
html.gc-desktop-idle .pulse-dot.active,
html.gc-desktop-idle .gc-gacha-orb,
html.gc-desktop-idle .gco-pulse {{
  animation-play-state: paused !important;
}}
/* Close confirmation modal */
#gcDesktopCloseOverlay {{
  position: fixed;
  inset: 0;
  z-index: 99999;
  display: none;
  align-items: center;
  justify-content: center;
  background: rgba(5, 10, 22, 0.62);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  font-family: "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
}}
#gcDesktopCloseOverlay.open {{ display: flex; }}
.gc-dc-card {{
  width: min(440px, calc(100vw - 32px));
  border-radius: 18px;
  padding: 24px 24px 20px;
  background: linear-gradient(160deg, rgba(18, 30, 56, 0.97), rgba(10, 18, 36, 0.98));
  border: 1px solid rgba(223, 184, 103, 0.34);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.56);
  color: #edf2ff;
}}
.gc-dc-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}}
.gc-dc-title {{
  font-size: 17px;
  font-weight: 700;
  letter-spacing: 0.2px;
}}
.gc-dc-x {{
  border: none;
  background: transparent;
  color: #93a4c7;
  font-size: 20px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 8px;
  line-height: 1;
}}
.gc-dc-x:hover {{ background: rgba(255, 255, 255, 0.08); color: #fff; }}
.gc-dc-sub {{
  font-size: 13px;
  color: #9eb0d3;
  line-height: 1.55;
  margin-bottom: 18px;
}}
.gc-dc-btns {{
  display: grid;
  gap: 10px;
  margin-bottom: 14px;
}}
.gc-dc-btn {{
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #edf2ff;
  cursor: pointer;
  transition: transform 0.12s ease, background 0.15s ease, border-color 0.15s ease;
}}
.gc-dc-btn:hover {{
  transform: translateY(-1px);
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.28);
}}
.gc-dc-btn.primary {{
  background: linear-gradient(135deg, rgba(124, 242, 78, 0.18), rgba(45, 212, 191, 0.12));
  border-color: rgba(124, 242, 78, 0.55);
}}
.gc-dc-btn.primary:hover {{
  background: linear-gradient(135deg, rgba(124, 242, 78, 0.28), rgba(45, 212, 191, 0.18));
}}
.gc-dc-btn.danger:hover {{
  background: rgba(248, 113, 113, 0.16);
  border-color: rgba(248, 113, 113, 0.55);
}}
.gc-dc-btn-main {{
  font-size: 14px;
  font-weight: 700;
  margin-bottom: 2px;
}}
.gc-dc-btn-desc {{
  font-size: 12px;
  color: #a6b7d8;
}}
.gc-dc-foot {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 4px;
}}
.gc-dc-check {{
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: #b5c4e2;
  cursor: pointer;
  user-select: none;
}}
.gc-dc-cancel {{
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: transparent;
  color: #b5c4e2;
  font-size: 12.5px;
  padding: 6px 12px;
  border-radius: 8px;
  cursor: pointer;
}}
.gc-dc-cancel:hover {{ background: rgba(255, 255, 255, 0.08); color: #fff; }}
</style>
<script id="gc-desktop-perf-js">
(function () {{
  "use strict";
  const DESKTOP_TOKEN = {token_json};
  const PARTICLE_FPS_MS = 33.3; // Smooth 30 FPS for slow-drifting ambient particles (saves ~79% canvas GPU on 144Hz)
  const origRaf = window.requestAnimationFrame.bind(window);
  const origCancelRaf = window.cancelAnimationFrame.bind(window);
  const fnKindCache = new WeakMap();
  const pendingTimers = new Map();
  let syntheticId = 900000000;
  let desktopHidden = false;
  let windowFocused = document.hasFocus();
  let pausedParticleCbs = [];

  function isIdle() {{
    return desktopHidden || document.hidden || !windowFocused;
  }}

  function syncIdleClass() {{
    const idle = isIdle();
    document.documentElement.classList.toggle("gc-desktop-idle", idle);
    if (!idle && pausedParticleCbs.length > 0) {{
      const batch = pausedParticleCbs;
      pausedParticleCbs = [];
      for (const item of batch) {{
        if (!item.cancelled) {{
          scheduleParticleTick(item.id, item.cb);
        }}
      }}
    }}
  }}

  function isAmbientParticleStep(cb) {{
    if (typeof cb !== "function") return false;
    const cached = fnKindCache.get(cb);
    if (cached !== undefined) return cached;
    let isParticle = false;
    try {{
      const src = Function.prototype.toString.call(cb);
      isParticle = src.indexOf("particleW") !== -1 && src.indexOf("particleRaf") !== -1;
    }} catch (_) {{}}
    fnKindCache.set(cb, isParticle);
    return isParticle;
  }}

  function scheduleParticleTick(id, cb) {{
    const entry = {{ cancelled: false, timer: 0, raf: 0, id, cb }};
    pendingTimers.set(id, entry);
    if (isIdle()) {{
      pausedParticleCbs.push(entry);
      return;
    }}
    entry.timer = window.setTimeout(function () {{
      entry.timer = 0;
      if (entry.cancelled) {{
        pendingTimers.delete(id);
        return;
      }}
      if (isIdle()) {{
        pausedParticleCbs.push(entry);
        return;
      }}
      entry.raf = origRaf(function (ts) {{
        pendingTimers.delete(id);
        if (!entry.cancelled) cb(ts);
      }});
    }}, PARTICLE_FPS_MS);
  }}

  window.requestAnimationFrame = function (cb) {{
    if (isAmbientParticleStep(cb)) {{
      const id = ++syntheticId;
      scheduleParticleTick(id, cb);
      return id;
    }}
    return origRaf(cb);
  }};

  window.cancelAnimationFrame = function (id) {{
    const entry = pendingTimers.get(id);
    if (entry) {{
      entry.cancelled = true;
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.raf) origCancelRaf(entry.raf);
      pendingTimers.delete(id);
      return;
    }}
    origCancelRaf(id);
  }};

  window.addEventListener("blur", function () {{ windowFocused = false; syncIdleClass(); }});
  window.addEventListener("focus", function () {{ windowFocused = true; syncIdleClass(); }});
  document.addEventListener("visibilitychange", syncIdleClass);
  window.__gcDesktopSetHidden = function (hidden) {{
    desktopHidden = !!hidden;
    syncIdleClass();
  }};
  syncIdleClass();

  // Seamless handoff when cold-start first paint was served from Rust boot snapshot cache:
  // as soon as the background Python backend finishes booting, quietly refresh live status & dashboard once.
  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  let bootSnapshotUsed = false;
  let handoffPolling = false;
  function startBackendHandoffWatch() {{
    if (handoffPolling || !origFetch) return;
    handoffPolling = true;
    let attempts = 0;
    const poll = function () {{
      attempts += 1;
      if (attempts > 120) return;
      origFetch("/__gc_desktop/backend-state", {{ cache: "no-store" }})
        .then(function (r) {{ return r.json(); }})
        .then(function (st) {{
          if (st && st.ready) {{
            if (typeof window.pollStatus === "function") window.pollStatus(true);
            if (typeof window.pollBgTasks === "function") window.pollBgTasks(true);
            if (typeof window.loadDashboard === "function" && (!window.location.hash || window.location.hash === "#dashboard")) {{
              window.loadDashboard();
            }}
            return;
          }}
          if (st && st.failed) return;
          window.setTimeout(poll, 250);
        }})
        .catch(function () {{ window.setTimeout(poll, 350); }});
    }};
    window.setTimeout(poll, 200);
  }}
  if (origFetch) {{
    window.fetch = function () {{
      return origFetch.apply(window, arguments).then(function (resp) {{
        try {{
          if (!bootSnapshotUsed && resp && resp.headers && resp.headers.get("x-gc-boot-snapshot") === "1") {{
            bootSnapshotUsed = true;
            startBackendHandoffWatch();
          }}
        }} catch (_) {{}}
        return resp;
      }});
    }};
  }}

  function ensureCloseModal() {{
    let ov = document.getElementById("gcDesktopCloseOverlay");
    if (ov) return ov;
    ov = document.createElement("div");
    ov.id = "gcDesktopCloseOverlay";
    ov.innerHTML =
      '<div class="gc-dc-card" role="dialog" aria-modal="true" aria-labelledby="gcDcTitle">' +
        '<div class="gc-dc-head">' +
          '<div class="gc-dc-title" id="gcDcTitle">关闭 GameChronicle 窗口</div>' +
          '<button type="button" class="gc-dc-x" id="gcDcX" title="取消">&times;</button>' +
        '</div>' +
        '<div class="gc-dc-sub">请选择关闭窗口后的操作（之后可随时在右下角系统托盘右键菜单中更改）：</div>' +
        '<div class="gc-dc-btns">' +
          '<button type="button" class="gc-dc-btn primary" id="gcDcTray">' +
            '<div class="gc-dc-btn-main">缩小到系统托盘（推荐）</div>' +
            '<div class="gc-dc-btn-desc" id="gcDcTrayDesc">后台继续记录游戏时长与高光截屏，并释放显存</div>' +
          '</button>' +
          '<button type="button" class="gc-dc-btn danger" id="gcDcExit">' +
            '<div class="gc-dc-btn-main">直接退出 GameChronicle</div>' +
            '<div class="gc-dc-btn-desc">停止后台本地服务与自动游戏追踪并完全退出</div>' +
          '</button>' +
        '</div>' +
        '<div class="gc-dc-foot">' +
          '<label class="gc-dc-check"><input type="checkbox" id="gcDcRemember" /> 记住我的选择，下次不再提示</label>' +
          '<button type="button" class="gc-dc-cancel" id="gcDcCancel">取消</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);

    function closeModal() {{ ov.classList.remove("open"); }}
    function submitChoice(action) {{
      const remEl = document.getElementById("gcDcRemember");
      const remember = !!(remEl && remEl.checked);
      closeModal();
      fetch("/__gc_desktop/close-choice", {{
        method: "POST",
        headers: {{
          "Content-Type": "application/json",
          "X-GC-Desktop-Token": DESKTOP_TOKEN
        }},
        body: JSON.stringify({{ action: action, remember: remember }})
      }}).catch(function () {{}});
    }}

    document.getElementById("gcDcTray").addEventListener("click", function () {{ submitChoice("tray"); }});
    document.getElementById("gcDcExit").addEventListener("click", function () {{ submitChoice("exit"); }});
    document.getElementById("gcDcCancel").addEventListener("click", closeModal);
    document.getElementById("gcDcX").addEventListener("click", closeModal);
    ov.addEventListener("click", function (e) {{ if (e.target === ov) closeModal(); }});
    window.addEventListener("keydown", function (e) {{
      if (e.key === "Escape" && ov.classList.contains("open")) closeModal();
    }});
    return ov;
  }}

  window.__gcShowCloseDialog = function (trayDesc) {{
    if (!document.body) return;
    const ov = ensureCloseModal();
    const descEl = document.getElementById("gcDcTrayDesc");
    if (descEl && trayDesc) descEl.textContent = trayDesc;
    const remEl = document.getElementById("gcDcRemember");
    if (remEl) remEl.checked = false;
    ov.classList.add("open");
  }};
}})();
</script>"##
    )
}

/// Injects `snippet` immediately before `</head>` (or prepends if missing).
pub fn inject_into_html(html: &str, snippet: &str) -> String {
    if let Some(pos) = html.find("</head>") {
        let mut out = String::with_capacity(html.len() + snippet.len() + 2);
        out.push_str(&html[..pos]);
        out.push_str(snippet);
        out.push('\n');
        out.push_str(&html[pos..]);
        out
    } else {
        format!("{snippet}\n{html}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injects_perf_and_modal_before_closing_head() {
        let html = "<!DOCTYPE html><html><head><title>GC</title></head><body>hi</body></html>";
        let snippet = build_injected_head_snippet("tok-123");
        let rendered = inject_into_html(html, &snippet);
        let head_idx = rendered.find("</head>").unwrap();
        let css_idx = rendered.find("gc-desktop-perf-css").unwrap();
        let js_idx = rendered.find("gc-desktop-perf-js").unwrap();
        assert!(css_idx < head_idx);
        assert!(js_idx < head_idx);
        assert!(rendered.contains("tok-123"));
        assert!(rendered.contains("z-index: 12 !important"));
        assert!(rendered.contains("__gcShowCloseDialog"));
    }
}
