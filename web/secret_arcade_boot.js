/* ============================================================================
   GameChronicle Secret Arcade Lightweight Boot & On-Demand Lazy Loader
   - Keeps initial page load ~409 KB lighter (defers vocaloid_engine, rhythm_dsp,
     secret_arcade.js & secret_arcade.css until the user actually opens the Arcade!)
   - Preserves all 3 hidden Easter-egg triggers (Konami, 5x Logo click, Heatmap dblclick)
     plus sidebar/guild-card shortcuts immediately at startup.
   ============================================================================ */
(() => {
  const UNLOCK_KEY = "gc_secret_arcade_unlocked_v1";
  let _loadPromise = null;

  function revealArcadeShortcut() {
    try { localStorage.setItem(UNLOCK_KEY, "1"); } catch { }
    const sb = document.getElementById("btnSidebarSecretArcade");
    if (sb) sb.style.display = "";
    const gb = document.getElementById("btnGuildSecretArcade");
    if (gb) gb.style.display = "";
  }
  window.revealSecretArcadeEntry = revealArcadeShortcut;

  function _loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-sa-src="${src}"]`);
      if (existing && existing.dataset.saLoaded === "1") {
        resolve();
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = false;
      s.dataset.saSrc = src;
      s.onload = () => { s.dataset.saLoaded = "1"; resolve(); };
      s.onerror = () => reject(new Error(`加载失败: ${src}`));
      document.body.appendChild(s);
    });
  }

  function _loadStylesheet(href) {
    const existing = document.querySelector(`link[data-sa-href="${href}"]`);
    if (existing) return Promise.resolve();
    return new Promise((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.dataset.saHref = href;
      const done = () => resolve();
      link.onload = done;
      link.onerror = done;
      setTimeout(done, 1500);
      document.head.appendChild(link);
    });
  }

  function _loadArcadeBundle() {
    if (window.__saBundleReady) return Promise.resolve();
    if (!_loadPromise) {
      const cssP = _loadStylesheet("/static/secret_arcade.css");
      _loadPromise = (async () => {
        await _loadScript("/static/vocaloid_engine.js");
        await _loadScript("/static/rhythm_dsp_engine.js");
        await _loadScript("/static/secret_arcade.js");
        await cssP;
        window.__saBundleReady = true;
      })().catch((err) => {
        _loadPromise = null;
        if (typeof window.toast === "function") {
          window.toast("秘密街机加载失败：" + (err && err.message ? err.message : err), true);
        }
        throw err;
      });
    }
    return _loadPromise;
  }

  const _stubOpen = async (initialTab = "quiz", discoveryMsg = "") => {
    await _loadArcadeBundle();
    if (typeof window.openSecretArcade === "function" && window.openSecretArcade !== _stubOpen) {
      return window.openSecretArcade(initialTab, discoveryMsg);
    }
  };
  const _stubSwitch = async (tabId) => {
    await _loadArcadeBundle();
    if (typeof window.saSwitchGame === "function" && window.saSwitchGame !== _stubSwitch) {
      return window.saSwitchGame(tabId);
    }
  };

  window.openSecretArcade = _stubOpen;
  window.saSwitchGame = _stubSwitch;

  function _isArcadeOpen() {
    const m = document.getElementById("secretArcadeModal");
    return Boolean(m && m.classList.contains("open"));
  }
  function _isTypingInField() {
    const a = document.activeElement;
    if (!a) return false;
    const tag = (a.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || a.isContentEditable;
  }

  function _bindBootTriggers() {
    if (window.__saEasterEggsBound) return;
    window.__saEasterEggsBound = true;
    try {
      if (localStorage.getItem(UNLOCK_KEY) === "1") revealArcadeShortcut();
    } catch { }

    // Trigger 1: Konami Code (↑ ↑ ↓ ↓ ← → ← → B A)
    const KONAMI = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"];
    let kPos = 0;
    document.addEventListener("keydown", (e) => {
      if (_isArcadeOpen() || _isTypingInField() || e.ctrlKey || e.metaKey || e.altKey) return;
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
    document.addEventListener("DOMContentLoaded", _bindBootTriggers);
  } else {
    _bindBootTriggers();
  }
})();
