/* GameChronicle Frontend Controller */
const state = {
  settings: {},
  presets: { genres: [], platforms: [], status_labels: {}, review_styles: {} },
  status: null,
  games: [],
  activeGameId: null,
  activeView: "dashboard",
  viewScroll: {},
  detailScroll: {},
  dashGroupMode: "grouped",
  dashSelectedPlatform: "",
  dashPlatSort: "hours",
  dashRightTab: "top",
  dashSessions: [],
  dashSessionsPage: 1,
  dashSessionsPageSize: Number(localStorage.getItem("gc_dash_sessions_ps") || "10") || 10,
  gameGroupsMap: {},
  expandedGameGroups: {},
  groupFilters: {},
  groupLimits: {},
  dashMergeMode: false,
  dashMergeSelected: new Set(),
  dashMergeQuery: "",
  libMergeMode: false,
  libMergeSelected: new Set(),
  mergeModalSelected: new Set(),
  mergeModalTargetId: null,
  bgTasks: [],
  taskDockCollapsed: false,
  taskSeenDone: new Set(),
  taskPollTimer: null,
  taskAutoHideTimer: null,
  taskFadeTimer: null,
  taskDockHovered: false,
  reviewStyle: "deep",
  hubRevMode: "folder",
  hubRevStyle: "deep",
  recapPeriod: "year",
  recapStart: "",
  recapEnd: "",
  recapData: null,
  recapAiSummary: "",
  lightboxShot: null,
  lightboxList: [],
  lightboxIdx: -1,
  shotMap: {},
  sessionShotsMap: {},
  sessionVideosMap: {},
  sessionActiveClip: {},
  sessionNoteMap: {},
  sessionStartedMap: {},
  discoverSources: [],
  steamScanItems: [],
  libFilterPlatform: "",
  libFilterSubPlatform: "",
  libMergePlatforms: (() => {
    try {
      const saved = localStorage.getItem("gc_lib_merge_platforms");
      return saved === null ? true : saved === "1";
    } catch { return true; }
  })(),
  aiMergeData: null,
  aiMergeTab: "merge",
  aiMergeMergedCount: 0,
  aiMergeSelectedIds: new Set(),
  aiMergeTargetMap: {},
  gamesPage: 1,
  gamesPageSize: (() => {
    try {
      const saved = Number(localStorage.getItem("gc_games_page_size"));
      return [0, 20, 30, 50, 100, 200].includes(saved) && localStorage.getItem("gc_games_page_size") !== null ? saved : 30;
    } catch { return 30; }
  })(),
  emuRoots: [],
  emuCatSub: "",
  emuCatPage: 1,
  emuCatPageSize: 48,
  emuCatTotalPages: 1,
  emuCatSearchTimer: null,
  unmatchedEmuDismissedHwnd: 0,
  unmatchedEmuCurrent: null,
  sources: [],
  recapSourcesExpanded: false,
  allReviewsCache: [],
  hubComposerCollapsed: false,
  reviewExpandedMap: {},
  reviewSelectedIds: new Set(),
  platformCatalog: null,
  pcFilterPlatform: "",
  pcPage: 1,
  pcPageSize: 60,
  pcSelectedKeys: new Set(),
  switchImportItems: [],
  themeDraft: {
    ui_theme: "aizome-ukiyoe",
    ui_theme_custom: { mode: "dark", accent: "#dfb867", cyan: "#7cb3e8", bg: "#0a1224", card_alpha: 0.84 },
    ui_theme_bg_image: "",
    ui_theme_bg_opacity: 0.28,
    ui_theme_bg_blur: 4,
  },
  pickedHwnd: 0,
};
window.state = state;

let _ensureGamesProm = null;
window.gcEnsureGamesLoaded = async () => {
  if (Array.isArray(state.games) && state.games.length > 0) return state.games;
  if (_ensureGamesProm) return _ensureGamesProm;
  _ensureGamesProm = api("/api/games?slim=1")
    .then((rows) => {
      if (Array.isArray(rows)) state.games = rows;
      return state.games;
    })
    .catch(() => state.games || [])
    .finally(() => { _ensureGamesProm = null; });
  return _ensureGamesProm;
};

const THEME_PRESETS = [
  {
    id: "ambient-console",
    name: "主机原生",
    mode: "dark",
    craft: true,
    craftHero: true,
    ambient: true,
    accent: "#e5ebf5",
    cyan: "#6cb4ff",
    bg: "#090a0d",
    desc: "详情页随封面取色",
    dots: ["#e5ebf5", "#6cb4ff", "#090a0d"],
  },
  {
    id: "curator-archive",
    name: "深夜藏书阁",
    mode: "dark",
    craft: true,
    ambient: true,
    accent: "#d8a962",
    cyan: "#8ab4a6",
    bg: "#12100e",
    desc: "胡桃暗房 · 黄铜边",
    dots: ["#d8a962", "#8ab4a6", "#181512"],
  },
  {
    id: "editorial-print",
    name: "电玩纸本",
    mode: "light",
    craft: true,
    accent: "#c73b27",
    cyan: "#1f4fb8",
    bg: "#f4efe6",
    desc: "纸本杂志 · 朱红印章",
    dots: ["#c73b27", "#1f4fb8", "#171614"],
  },
  {
    id: "tactile-hardware",
    name: "工业掌机",
    mode: "light",
    craft: true,
    accent: "#e54d1a",
    cyan: "#167a69",
    bg: "#e3e1db",
    desc: "钛灰机身 · 实体键帽",
    dots: ["#e54d1a", "#167a69", "#1b1d20"],
  },
  {
    id: "retro-bios",
    name: "记忆卡",
    mode: "dark",
    craft: true,
    accent: "#4ee2a6",
    cyan: "#f2b749",
    bg: "#0a1113",
    desc: "复古荧幕 · 像素框",
    dots: ["#4ee2a6", "#f2b749", "#0e181b"],
  },
  {
    id: "kyoto-sakura",
    name: "京都夜樱 · 绘卷",
    mode: "dark",
    accent: "#f0a3b9",
    cyan: "#f6d0b1",
    bg: "#16101c",
    desc: "和纸水彩夜樱、金箔微光与京都古塔画卷",
    bgImage: "/static/themes/kyoto_sakura.webp",
    grad: "linear-gradient(135deg, #3c2235, #16101c)",
    dots: ["#f0a3b9", "#f6d0b1", "#d9a66c"],
  },
  {
    id: "winter-atelier",
    name: "冬窗星盘 · 水彩",
    mode: "dark",
    accent: "#9cc4f4",
    cyan: "#e6cf98",
    bg: "#0e1526",
    desc: "雪松格子窗、月牙银星盘与冬夜书斋水彩",
    bgImage: "/static/themes/winter_atelier.webp",
    grad: "linear-gradient(135deg, #1b2c4a, #0e1526)",
    dots: ["#9cc4f4", "#e6cf98", "#7da3c9"],
  },
  {
    id: "botanical-journal",
    name: "森境图鉴 · 手账",
    mode: "light",
    accent: "#3b7a57",
    cyan: "#b8863b",
    bg: "#f4f1e6",
    desc: "棉纸手绘蕨叶、金银杏与博物图鉴水彩",
    bgImage: "/static/themes/botanical_journal.webp",
    grad: "linear-gradient(135deg, #e7eee0, #f4f1e6)",
    dots: ["#3b7a57", "#b8863b", "#1e2c22"],
  },
  {
    id: "aizome-ukiyoe",
    name: "蓝染金箔 · 浮世绘",
    mode: "dark",
    accent: "#dfb867",
    cyan: "#7cb3e8",
    bg: "#0a1224",
    desc: "江户蓝染海浪、流云与古金箔屏风画卷",
    bgImage: "/static/themes/aizome_ukiyoe.webp",
    grad: "linear-gradient(135deg, #162b52, #0a1224)",
    dots: ["#dfb867", "#7cb3e8", "#f6f1e6"],
  },
  {
    id: "emerald-dark",
    name: "翡翠暗夜",
    mode: "dark",
    accent: "#7cf24e",
    cyan: "#4ad8f4",
    bg: "#08120c",
    desc: "经典 Steam Replay 暗绿霓虹",
    grad: "linear-gradient(135deg, #153620, #050b08)",
    dots: ["#7cf24e", "#4ad8f4", "#f2ca4e"],
  },
  {
    id: "sakura-anime",
    name: "樱花物语",
    mode: "dark",
    accent: "#ff7eb6",
    cyan: "#ffb8d9",
    bg: "#160e18",
    desc: "二次元夜樱紫粉柔光",
    grad: "linear-gradient(135deg, #4b1d3d, #160e18)",
    dots: ["#ff7eb6", "#ffb8d9", "#ffd166"],
  },
  {
    id: "blue-archive",
    name: "蔚蓝星穹",
    mode: "light",
    accent: "#0099ff",
    cyan: "#00b8d9",
    bg: "#eef5fc",
    desc: "清透学院浅蓝二次元风",
    grad: "linear-gradient(135deg, #d4ecff, #f6faff)",
    dots: ["#0099ff", "#00b8d9", "#15253c"],
  },
  {
    id: "cyber-neon",
    name: "赛博夜霓",
    mode: "dark",
    accent: "#ff4fd8",
    cyan: "#38f2ff",
    bg: "#0b0817",
    desc: "电光品红 × 霓虹青夜之城",
    grad: "linear-gradient(135deg, #34135c, #070512)",
    dots: ["#ff4fd8", "#38f2ff", "#ffe45e"],
  },
  {
    id: "peach-cream",
    name: "蜜桃奶油",
    mode: "light",
    accent: "#ff6b8b",
    cyan: "#ff9a62",
    bg: "#fff6f2",
    desc: "萌系暖白草莓奶油手账",
    grad: "linear-gradient(135deg, #ffe0d6, #fff8f5)",
    dots: ["#ff6b8b", "#ff9a62", "#3a2328"],
  },
  {
    id: "moonlight-violet",
    name: "幻夜月咏",
    mode: "dark",
    accent: "#a78bfa",
    cyan: "#7dd3fc",
    bg: "#0b0f1f",
    desc: "蓝紫星空物语柔光暗夜",
    grad: "linear-gradient(135deg, #272462, #080b18)",
    dots: ["#a78bfa", "#7dd3fc", "#fcd34d"],
  },
];

function tintBgForMode(accentHex, mode) {
  const m = String(accentHex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  const n = m ? parseInt(m[1], 16) : 0xff7eb6;
  const ar = (n >> 16) & 255;
  const ag = (n >> 8) & 255;
  const ab = n & 255;
  if (mode === "light") {
    // Mix 93% pure white + 7% accent for an airy, cohesive anime light tint
    const r = Math.round(255 * 0.93 + ar * 0.07);
    const g = Math.round(255 * 0.93 + ag * 0.07);
    const b = Math.round(255 * 0.93 + ab * 0.07);
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
  }
  // Mix 92% deep obsidian + 8% accent for a rich cohesive dark backdrop
  const r = Math.round(12 * 0.92 + ar * 0.08);
  const g = Math.round(14 * 0.92 + ag * 0.08);
  const b = Math.round(20 * 0.92 + ab * 0.08);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function hexToRgbTriplet(hex) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return "124, 242, 78";
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

function darkenHex(hex, factor = 0.78) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return "#4bb83a";
  const n = parseInt(m[1], 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function isLightHex(hex) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 155;
}

const _CUSTOM_CSS_VARS = [
  "--bg", "--bg-elev", "--bg-card", "--bg-card-2", "--sidebar-bg", "--bg-grad",
  "--accent", "--accent-dim", "--accent-rgb", "--accent-ink",
  "--cyan", "--cyan-rgb", "--border", "--border-strong",
  "--text", "--text-muted", "--text-dim", "--shadow",
];

let _ambientExtractSeq = 0;

function _clearDetailAmbientColor() {
  _ambientExtractSeq += 1;
  document.documentElement.classList.remove("gc-has-ambient");
  document.documentElement.style.removeProperty("--gc-ambient-rgb");
}

function _extractCoverAmbientRgb(imgEl) {
  try {
    const w = 24;
    const h = 24;
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(imgEl, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumW = 0;
    let fallR = 0;
    let fallG = 0;
    let fallB = 0;
    let fallW = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 140) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const sat = max > 0 ? (max - min) / max : 0;
      fallR += r;
      fallG += g;
      fallB += b;
      fallW += 1;
      if (lum < 0.10 || lum > 0.92) continue;
      // Favor rich mid-tone cover colors over washed highlights or near-black borders
      const lumBell = 1 - Math.abs(lum - 0.52) * 1.4;
      const weight = (0.18 + sat * sat * 2.8) * Math.max(0.12, lumBell);
      sumR += r * weight;
      sumG += g * weight;
      sumB += b * weight;
      sumW += weight;
    }
    let r = sumW > 0 ? sumR / sumW : (fallW > 0 ? fallR / fallW : 108);
    let g = sumW > 0 ? sumG / sumW : (fallW > 0 ? fallG / fallW : 180);
    let b = sumW > 0 ? sumB / sumW : (fallW > 0 ? fallB / fallW : 255);
    // Lift overly dark ambient tints so radial glow remains refined and perceptible
    const maxC = Math.max(r, g, b);
    if (maxC < 120 && maxC > 1) {
      const boost = 128 / maxC;
      r = Math.min(235, r * boost);
      g = Math.min(235, g * boost);
      b = Math.min(235, b * boost);
    }
    return `${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}`;
  } catch {
    return null;
  }
}

function _applyDetailAmbientColor(imgEl) {
  const seq = ++_ambientExtractSeq;
  const curId = document.documentElement.dataset.theme || "";
  const preset = THEME_PRESETS.find((p) => p.id === curId);
  if (!preset || !preset.ambient || !imgEl) {
    document.documentElement.classList.remove("gc-has-ambient");
    document.documentElement.style.removeProperty("--gc-ambient-rgb");
    return;
  }
  const run = () => {
    if (seq !== _ambientExtractSeq || state.activeView !== "game-detail") return;
    if (!imgEl.naturalWidth) {
      document.documentElement.classList.remove("gc-has-ambient");
      document.documentElement.style.removeProperty("--gc-ambient-rgb");
      return;
    }
    const rgb = _extractCoverAmbientRgb(imgEl);
    if (rgb) {
      document.documentElement.style.setProperty("--gc-ambient-rgb", rgb);
      document.documentElement.classList.add("gc-has-ambient");
    } else {
      document.documentElement.classList.remove("gc-has-ambient");
      document.documentElement.style.removeProperty("--gc-ambient-rgb");
    }
  };
  if (imgEl.complete && imgEl.naturalWidth > 0) {
    run();
  } else {
    imgEl.addEventListener("load", run, { once: true });
    imgEl.addEventListener("error", () => {
      if (seq === _ambientExtractSeq) {
        document.documentElement.classList.remove("gc-has-ambient");
        document.documentElement.style.removeProperty("--gc-ambient-rgb");
      }
    }, { once: true });
  }
}

function applyThemeConfig(cfg) {
  const root = document.documentElement;
  const themeId = cfg.ui_theme || "aizome-ukiyoe";
  const custom = cfg.ui_theme_custom || {};

  // Clear previous inline custom overrides first
  for (const v of _CUSTOM_CSS_VARS) root.style.removeProperty(v);

  let activePreset = null;
  if (themeId === "custom") {
    const isLight = custom.mode === "light";
    const acc = custom.accent || "#ff7eb6";
    const cya = custom.cyan || "#7dd3fc";
    // Safety net: guarantee background luminance always matches light/dark text mode (no black bg + dark text!)
    let bg = custom.bg || tintBgForMode(acc, isLight ? "light" : "dark");
    if (isLight !== isLightHex(bg)) {
      bg = tintBgForMode(acc, isLight ? "light" : "dark");
    }
    const accRgb = hexToRgbTriplet(acc);
    const cyaRgb = hexToRgbTriplet(cya);
    const bgRgb = hexToRgbTriplet(bg);
    root.dataset.theme = "custom";
    root.dataset.themeMode = isLight ? "light" : "dark";
    delete root.dataset.themeIllustrated;
    delete root.dataset.themeCraft;
    root.style.setProperty("--bg", bg);
    root.style.setProperty("--bg-elev", isLight ? "#ffffff" : darkenHex(bg, 1.35));
    root.style.setProperty("--bg-card", isLight ? "rgba(255, 255, 255, 0.88)" : `rgba(${bgRgb}, 0.86)`);
    root.style.setProperty("--bg-card-2", isLight ? "rgba(255, 255, 255, 0.95)" : `rgba(${bgRgb}, 0.92)`);
    root.style.setProperty("--sidebar-bg", isLight ? "rgba(255, 255, 255, 0.95)" : `rgba(${bgRgb}, 0.95)`);
    root.style.setProperty("--bg-grad", `radial-gradient(circle at 16% 10%, rgba(${accRgb}, ${isLight ? 0.14 : 0.24}) 0%, ${bg} 50%, ${darkenHex(bg, isLight ? 0.96 : 0.72)} 100%)`);
    root.style.setProperty("--accent", acc);
    root.style.setProperty("--accent-dim", darkenHex(acc, 0.78));
    root.style.setProperty("--accent-rgb", accRgb);
    root.style.setProperty("--accent-ink", isLightHex(acc) ? "#101820" : "#ffffff");
    root.style.setProperty("--cyan", cya);
    root.style.setProperty("--cyan-rgb", cyaRgb);
    root.style.setProperty("--border", `rgba(${accRgb}, ${isLight ? 0.2 : 0.22})`);
    root.style.setProperty("--border-strong", `rgba(${accRgb}, 0.48)`);
    if (isLight) {
      root.style.setProperty("--text", "#15253c");
      root.style.setProperty("--text-muted", "#506682");
      root.style.setProperty("--text-dim", "#7f95b0");
      root.style.setProperty("--shadow", "0 10px 28px rgba(20, 40, 80, 0.08)");
    } else {
      root.style.setProperty("--text", "#eef4f8");
      root.style.setProperty("--text-muted", "#a8b6c4");
      root.style.setProperty("--text-dim", "#718090");
    }
  } else {
    const preset = THEME_PRESETS.find((p) => p.id === themeId)
      || THEME_PRESETS.find((p) => p.id === "aizome-ukiyoe")
      || THEME_PRESETS[0];
    activePreset = preset;
    if (preset.id === "emerald-dark") {
      delete root.dataset.theme;
      root.dataset.themeMode = "dark";
    } else {
      root.dataset.theme = preset.id;
      root.dataset.themeMode = preset.mode;
    }
    if (preset.bgImage) {
      root.dataset.themeIllustrated = "1";
    } else {
      delete root.dataset.themeIllustrated;
    }
    if (preset.craft) {
      root.dataset.themeCraft = "1";
    } else {
      delete root.dataset.themeCraft;
    }
  }

  // Sync particle engine cleanly: Craft themes stay crisp, legacy themes keep all original particles
  if (typeof window.gcSyncThemeParticles === "function") {
    window.gcSyncThemeParticles();
  }
  // Sync dynamic Game Detail cover spotlight if switching themes while on Game Detail
  if (state.activeView === "game-detail" && activePreset && activePreset.ambient) {
    _applyDetailAmbientColor(document.querySelector("#detailHero .game-hero-cover img"));
  } else {
    _clearDetailAmbientColor();
  }

  // Apply optional uploaded wallpaper (when empty, illustrated presets render razor-sharp on body::before)
  const bgEl = document.getElementById("themeBgLayer");
  const bgFile = (cfg.ui_theme_bg_image || "").trim();
  root.classList.toggle("has-custom-bg", Boolean(bgFile));
  if (bgEl) {
    const opa = Math.max(0.05, Math.min(0.85, Number(cfg.ui_theme_bg_opacity ?? 0.28)));
    const blur = Math.max(0, Math.min(24, Number(cfg.ui_theme_bg_blur ?? 4)));
    bgEl.style.setProperty("--theme-bg-opacity", String(opa));
    bgEl.style.setProperty("--theme-bg-blur", `${blur}px`);
    if (bgFile) {
      const safeBgUrl = coverUrl(bgFile).replace(/["'()\\\r\n]/g, encodeURIComponent);
      bgEl.style.backgroundImage = `url("${safeBgUrl}")`;
      bgEl.classList.add("active");
    } else {
      bgEl.style.backgroundImage = "";
      bgEl.classList.remove("active");
    }
  }

  const lbl = document.getElementById("sbThemeName");
  if (lbl) {
    const found = THEME_PRESETS.find((p) => p.id === themeId);
    lbl.textContent = themeId === "custom" ? "自定义" : (found ? found.name : "蓝染金箔 · 浮世绘");
  }
  try { localStorage.setItem("gc_theme_cache", JSON.stringify(cfg)); } catch { }
}

function _defaultAvatarDataUri() {
  const cs = getComputedStyle(document.documentElement);
  const bg = (cs.getPropertyValue("--bg-elev") || "#111c36").trim() || "#111c36";
  const acc = (cs.getPropertyValue("--accent") || "#dfb867").trim() || "#dfb867";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='72' height='72'><rect width='72' height='72' fill='${bg}'/><text x='36' y='44' font-size='26' font-weight='800' text-anchor='middle' fill='${acc}' font-family='sans-serif'>GC</text></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

function syncBrandAvatar(avatarFile = null) {
  const av = (avatarFile !== null ? avatarFile : (state.settings && state.settings.user_avatar)) || "";
  const cleanAv = String(av).trim();
  const logo = document.querySelector(".brand-logo");
  if (logo) {
    if (cleanAv) {
      const url = coverUrl(cleanAv);
      const curImg = logo.querySelector("img");
      if (!curImg || curImg.getAttribute("src") !== url) {
        logo.classList.add("has-avatar");
        logo.innerHTML = "";
        const img = document.createElement("img");
        img.src = url;
        img.alt = "头像";
        img.decoding = "async";
        img.onerror = () => {
          logo.classList.remove("has-avatar");
          logo.textContent = "GC";
        };
        logo.appendChild(img);
      }
    } else {
      logo.classList.remove("has-avatar");
      if (logo.textContent !== "GC" || logo.querySelector("img")) logo.textContent = "GC";
    }
  }
  const prev = document.getElementById("setAvatarPreview");
  if (prev) {
    prev.src = cleanAv ? coverUrl(cleanAv) : _defaultAvatarDataUri();
  }
  try {
    if (cleanAv) localStorage.setItem("gc_avatar_cache", cleanAv);
    else localStorage.removeItem("gc_avatar_cache");
  } catch { }
}

// Instant pre-bootstrap theme & avatar restore from localStorage to prevent flash on reload
try {
  const cachedTheme = JSON.parse(localStorage.getItem("gc_theme_cache") || "null");
  if (cachedTheme && cachedTheme.ui_theme) applyThemeConfig(cachedTheme);
  else applyThemeConfig({ ui_theme: "aizome-ukiyoe" });
} catch { }
try {
  const cachedAv = localStorage.getItem("gc_avatar_cache");
  if (cachedAv) syncBrandAvatar(cachedAv);
} catch { }

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escJsStr(s) {
  return esc(
    String(s ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
  );
}

function debounce(fn, wait = 140) {
  let tm = null;
  return function (...args) {
    if (tm) clearTimeout(tm);
    tm = setTimeout(() => { tm = null; fn.apply(this, args); }, wait);
  };
}

function toast(msg, isErr = false) {
  const stack = $("#toastStack");
  const el = document.createElement("div");
  el.className = "toast" + (isErr ? " err" : "");
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), isErr ? 6800 : 4200);
}

let _confirmResolve = null;
function showConfirm(message, { title = "确认操作", okText = "确认", danger = true } = {}) {
  return new Promise((resolve) => {
    if (_confirmResolve) {
      const prev = _confirmResolve;
      _confirmResolve = null;
      prev(false);
    }
    _confirmResolve = resolve;
    $("#confirmTitle").textContent = title;
    $("#confirmMessage").textContent = message;
    const okBtn = $("#confirmOkBtn");
    okBtn.textContent = okText;
    okBtn.className = danger ? "btn btn-danger" : "btn btn-accent";
    openModal("confirmModal");
  });
}
function _finishConfirm(val) {
  const fn = _confirmResolve;
  _confirmResolve = null;
  closeModal("confirmModal");
  if (fn) fn(val);
}

/* --- Collapsible Bottom-Right Floating Task Dock (Auto-Fades when all done) --- */
function cancelTaskDockAutoHide() {
  if (state.taskAutoHideTimer) {
    clearTimeout(state.taskAutoHideTimer);
    state.taskAutoHideTimer = null;
  }
  if (state.taskFadeTimer) {
    clearTimeout(state.taskFadeTimer);
    state.taskFadeTimer = null;
  }
  const dock = $("#taskDock");
  if (dock) dock.classList.remove("fading-out");
}

function scheduleTaskDockAutoHide() {
  if (state.taskAutoHideTimer || state.taskFadeTimer || state.taskDockHovered) return;
  state.taskAutoHideTimer = setTimeout(() => {
    state.taskAutoHideTimer = null;
    if (state.taskDockHovered) return;
    const tasks = state.bgTasks || [];
    const stillActive = tasks.some((t) => t.status === "queued" || t.status === "running");
    const hasErr = tasks.some((t) => t.status === "error");
    const hasWarn = tasks.some((t) => Number(t.warning_count || 0) > 0 || _taskWarnOpenIds.has(t.id));
    if (stillActive || hasErr || hasWarn || !tasks.length) return;
    const dock = $("#taskDock");
    if (!dock) return;
    dock.classList.add("fading-out");
    state.taskFadeTimer = setTimeout(async () => {
      state.taskFadeTimer = null;
      const cur = state.bgTasks || [];
      const curActive = cur.some((t) => t.status === "queued" || t.status === "running");
      const curErr = cur.some((t) => t.status === "error");
      const curWarn = cur.some((t) => Number(t.warning_count || 0) > 0 || _taskWarnOpenIds.has(t.id));
      if (state.taskDockHovered || curActive || curErr || curWarn) {
        dock.classList.remove("fading-out");
        return;
      }
      try { await api("/api/tasks/clear", { method: "POST" }); } catch { }
      state.bgTasks = (state.bgTasks || []).filter((t) => t.status === "queued" || t.status === "running" || t.status === "error" || Number(t.warning_count || 0) > 0);
      dock.classList.remove("fading-out");
      renderTaskDock();
    }, 460);
  }, 5200);
}

const _taskWarnOpenIds = new Set();
const _taskSeenWarnCnt = new Map();

function _hasSelectionInside(el) {
  try {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    const node = sel.anchorNode;
    return Boolean(node && el && el.contains(node));
  } catch {
    return false;
  }
}

window.copyTaskWarnings = async (tid) => {
  const t = (state.bgTasks || []).find((x) => x.id === tid);
  const ws = (t && Array.isArray(t.warnings)) ? t.warnings : [];
  if (!ws.length) return;
  try {
    await navigator.clipboard.writeText(ws.join("\n"));
    toast(`已复制 ${ws.length} 条异常记录到剪贴板`);
  } catch {
    toast("复制失败，请手动框选文字后按 Ctrl+C", true);
  }
};

window.retryFailedTaskItems = async (tid) => {
  try {
    const res = await api(`/api/tasks/${encodeURIComponent(tid)}/retry-failed`, { method: "POST" });
    if (res && res.task) {
      attachSubmittedTask(res.task, true);
      toast(`已启动重试：重新处理上次异常的 ${res.count || ""} 款游戏`);
    }
  } catch (e) {
    toast("启动重试失败：" + e.message, true);
  }
};

function _fmtTokenCount(n) {
  const v = Math.max(0, Number(n || 0));
  if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
  if (v >= 10000) return `${(v / 1000).toFixed(1)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(2)}k`;
  return String(Math.round(v));
}

function _formatAiUsageLine(u) {
  if (!u || !Number(u.calls || 0)) return "";
  const ti = Number(u.tokens_in || 0);
  const to = Number(u.tokens_out || 0);
  const tt = Number(u.tokens_thought || 0);
  const sc = Number(u.search_calls || 0);
  const calls = Number(u.calls || 0);
  const thoughtBit = tt > 0 ? `（含思考 ${_fmtTokenCount(tt)}）` : "";
  const searchBit = sc > 0 ? ` · 🌐 联网 ${sc}次` : "";
  return `🪙 输入 ${_fmtTokenCount(ti)} · 输出 ${_fmtTokenCount(to)}${thoughtBit} · ${calls}次调用${searchBit}`;
}

function _buildTaskItemEl(t) {
  const card = document.createElement("div");
  card.className = "task-item";
  card.dataset.taskId = t.id;
  card.innerHTML = `
    <div class="task-item-top">
      <span class="task-status-ico"></span>
      <span class="task-item-name"></span>
      <span class="task-elapsed-tag" style="display:none"></span>
      <span class="task-item-pct"></span>
      <span class="task-action-slot"></span>
    </div>
    <div class="task-item-detail"></div>
    <div class="task-token-bar" style="display:none"></div>
    <div class="task-bar-track" style="display:none"><div class="task-bar-fill"></div></div>
    <div class="task-stall-alert" style="display:none"></div>
    <details class="task-warn-details" style="display:none">
      <summary class="task-warn-summary"></summary>
      <div class="task-warn-ops">
        <button type="button" class="task-warn-mini-btn task-warn-auth-btn" style="display:none;background:rgba(245,158,11,0.2);font-weight:800">🔑 立即重新授权</button>
        <button type="button" class="task-warn-mini-btn task-warn-copy-btn">📋 复制日志</button>
        <button type="button" class="task-warn-mini-btn task-warn-retry-btn" style="display:none">🔁 重试失败项</button>
        <span class="muted task-warn-hint" style="font-size:10px">超时项可随时重跑或点击重试</span>
      </div>
      <div class="task-warn-log"></div>
    </details>
  `;
  const det = card.querySelector(".task-warn-details");
  det.addEventListener("toggle", () => {
    if (det.open) _taskWarnOpenIds.add(t.id);
    else _taskWarnOpenIds.delete(t.id);
  });
  card.querySelector(".task-warn-auth-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    if (typeof window.openAuthAlertFix === "function") window.openAuthAlertFix();
  });
  card.querySelector(".task-warn-copy-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    window.copyTaskWarnings(t.id);
  });
  card.querySelector(".task-warn-retry-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    window.retryFailedTaskItems(t.id);
  });
  return card;
}

function _patchTaskItemEl(card, t) {
  const isRun = t.status === "queued" || t.status === "running";
  const isCancelling = isRun && Boolean(t.cancel_requested);
  const isCancelled = t.status === "cancelled";
  const stalledSec = isRun ? Number(t.stalled_seconds || 0) : 0;
  const elapsedSec = isRun ? Number(t.elapsed_seconds || 0) : 0;
  const stallThreshold = Math.max(15, Number(t.stall_threshold || 25));
  const isStalled = isRun && !isCancelling && stalledSec >= stallThreshold;
  const warnCnt = Number(t.warning_count || 0);
  const warnings = Array.isArray(t.warnings) ? t.warnings : [];
  const failedIds = Array.isArray(t.failed_ids)
    ? t.failed_ids
    : (t.result && Array.isArray(t.result.failed_ids) ? t.result.failed_ids : []);
  const selecting = _hasSelectionInside(card);

  const cls = `task-item ${t.status}${isCancelling ? " cancelling" : ""}${isStalled ? " stalled" : ""}${state.taskFlashId === t.id ? " dedup-flash" : ""}`;
  if (card.className !== cls) card.className = cls;

  const icoKey = isRun ? "run" : (t.status === "done" ? "done" : (isCancelled ? "cancel" : "err"));
  const icoSlot = card.querySelector(".task-status-ico");
  if (icoSlot.dataset.state !== icoKey) {
    icoSlot.dataset.state = icoKey;
    icoSlot.innerHTML = isRun
      ? `<span class="task-spinner"></span>`
      : (t.status === "done"
        ? `<span class="task-icon-done">✓</span>`
        : (isCancelled ? `<span class="task-icon-cancel">⊘</span>` : `<span class="task-icon-err">!</span>`));
  }

  const nameEl = card.querySelector(".task-item-name");
  if (nameEl.textContent !== (t.title || "")) {
    nameEl.textContent = t.title || "";
    nameEl.title = t.title || "";
  }

  const elapEl = card.querySelector(".task-elapsed-tag");
  if (isRun && elapsedSec >= 3) {
    const elapTxt = `${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, "0")}`;
    elapEl.style.display = "";
    if (elapEl.textContent !== elapTxt) elapEl.textContent = elapTxt;
  } else {
    elapEl.style.display = "none";
  }

  const pctEl = card.querySelector(".task-item-pct");
  const pctTxt = isRun
    ? (isCancelling ? "撤销中" : (t.indeterminate ? "处理中..." : `${t.progress}%`))
    : (t.status === "done" ? "100%" : (isCancelled ? "已撤销" : "失败"));
  if (pctEl.textContent !== pctTxt) pctEl.textContent = pctTxt;

  const actKey = isRun ? (isCancelling ? "cancelling" : "cancel") : "dismiss";
  const actSlot = card.querySelector(".task-action-slot");
  if (actSlot.dataset.state !== actKey) {
    actSlot.dataset.state = actKey;
    actSlot.innerHTML = isRun
      ? `<button type="button" class="task-cancel-btn" onclick="cancelBgTask('${escJsStr(t.id)}')" ${isCancelling ? "disabled" : ""} title="撤销该后台任务">${isCancelling ? "撤销中..." : "撤销"}</button>`
      : `<button type="button" class="task-dismiss" onclick="dismissBgTask('${escJsStr(t.id)}')" title="隐藏">×</button>`;
  }

  const detTxtEl = card.querySelector(".task-item-detail");
  const detVal = t.detail || "";
  if (!selecting && detTxtEl.textContent !== detVal) {
    detTxtEl.textContent = detVal;
    detTxtEl.title = detVal;
  }

  const tokEl = card.querySelector(".task-token-bar");
  if (tokEl) {
    const u = t.ai_usage;
    const tokLine = _formatAiUsageLine(u);
    if (tokLine) {
      tokEl.style.display = "";
      if (tokEl.textContent !== tokLine) {
        tokEl.textContent = tokLine;
        const modelsTxt = Array.isArray(u.models) && u.models.length ? ` | 模型：${u.models.join(", ")}` : "";
        tokEl.title = `本次任务累计：输入 ${Number(u.tokens_in || 0).toLocaleString()} / 输出 ${Number(u.tokens_out || 0).toLocaleString()}（含思考 ${Number(u.tokens_thought || 0).toLocaleString()}） / 调用 ${Number(u.calls || 0)} 次 / 联网 ${Number(u.search_calls || 0)} 次${modelsTxt}`;
      }
    } else {
      tokEl.style.display = "none";
    }
  }

  const barTrack = card.querySelector(".task-bar-track");
  const barFill = card.querySelector(".task-bar-fill");
  if (isRun) {
    barTrack.style.display = "";
    const fillCls = `task-bar-fill${t.indeterminate ? " indet" : ""}${isStalled ? " stalled" : ""}`;
    if (barFill.className !== fillCls) barFill.className = fillCls;
    barFill.style.width = `${t.indeterminate ? 38 : Math.max(4, t.progress || 0)}%`;
  } else {
    barTrack.style.display = "none";
  }

  const stallEl = card.querySelector(".task-stall-alert");
  if (isStalled) {
    stallEl.style.display = "";
    const sTxt = `⚠ 已等待 ${stalledSec}s 暂无新进度（接口响应较慢或仍在深度思考，可继续等待或点「撤销」中止）`;
    if (stallEl.textContent !== sTxt) stallEl.textContent = sTxt;
  } else {
    stallEl.style.display = "none";
  }

  // Warnings panel: NEVER overwrite <details open> or already-rendered log lines!
  const warnDet = card.querySelector(".task-warn-details");
  if (warnCnt > 0 && warnings.length) {
    warnDet.style.display = "";
    if (_taskWarnOpenIds.has(t.id) && !warnDet.open) warnDet.open = true;
    const sumEl = card.querySelector(".task-warn-summary");
    const sumTxt = `⚠ ${warnCnt} 条异常记录${warnings.length < warnCnt ? `（显示最近 ${warnings.length} 条）` : ""}（点击查看原因）`;
    if (sumEl.textContent !== sumTxt) sumEl.textContent = sumTxt;

    const retryBtn = card.querySelector(".task-warn-retry-btn");
    if (!isRun && failedIds.length > 0) {
      retryBtn.style.display = "";
      const rTxt = `🔁 重试失败项 (${failedIds.length})`;
      if (retryBtn.textContent !== rTxt) retryBtn.textContent = rTxt;
    } else {
      retryBtn.style.display = "none";
    }

    const authBtn = card.querySelector(".task-warn-auth-btn");
    const warnHint = card.querySelector(".task-warn-hint");
    const hasAuthWarn = (t.kind === "platform_sync" || t.kind === "platform_catalog") && (
      warnings.some((w) => /凭证|授权|过期|失效|npsso|401|403/i.test(String(w))) ||
      (t.result && Array.isArray(t.result.auth_alerts) && t.result.auth_alerts.length > 0)
    );
    if (authBtn) authBtn.style.display = hasAuthWarn ? "" : "none";
    if (warnHint) {
      const hTxt = hasAuthWarn ? "凭证失效不会自动隐藏，点击左侧按钮立即修复" : "超时项可随时重跑或点击重试";
      if (warnHint.textContent !== hTxt) warnHint.textContent = hTxt;
    }

    const logEl = card.querySelector(".task-warn-log");
    const prevCnt = Number(logEl.dataset.renderedCount || 0);
    // Append ONLY newly arrived lines so existing lines and user text selection stay 100% intact!
    if (warnings.length > prevCnt) {
      const frag = document.createDocumentFragment();
      for (let i = prevCnt; i < warnings.length; i++) {
        const line = document.createElement("div");
        line.textContent = warnings[i];
        frag.appendChild(line);
      }
      logEl.appendChild(frag);
      logEl.dataset.renderedCount = String(warnings.length);
    } else if (warnings.length < prevCnt && !selecting) {
      logEl.innerHTML = "";
      const frag = document.createDocumentFragment();
      for (const w of warnings) {
        const line = document.createElement("div");
        line.textContent = w;
        frag.appendChild(line);
      }
      logEl.appendChild(frag);
      logEl.dataset.renderedCount = String(warnings.length);
    }
  } else {
    warnDet.style.display = "none";
  }
}

function renderTaskDock() {
  const dock = $("#taskDock");
  if (!dock) return;
  const tasks = state.bgTasks || [];
  if (!tasks.length) {
    cancelTaskDockAutoHide();
    dock.classList.remove("visible", "has-active");
    const body = $("#taskDockBody");
    if (body) body.innerHTML = "";
    return;
  }
  const active = tasks.filter((t) => t.status === "queued" || t.status === "running");
  const doneCnt = tasks.filter((t) => t.status === "done").length;
  const errCnt = tasks.filter((t) => t.status === "error").length;
  const cancelCnt = tasks.filter((t) => t.status === "cancelled").length;
  const hasWarnItems = tasks.some((t) => Number(t.warning_count || 0) > 0);

  dock.classList.add("visible");
  dock.classList.toggle("has-active", active.length > 0);
  dock.classList.toggle("collapsed", Boolean(state.taskDockCollapsed));

  // Don't auto-hide the dock if the user expanded warning logs or a finished task still has warnings to inspect/retry!
  const anyWarnOpen = tasks.some((t) => _taskWarnOpenIds.has(t.id));
  if (active.length > 0 || errCnt > 0 || anyWarnOpen || hasWarnItems) {
    cancelTaskDockAutoHide();
  } else if (doneCnt > 0 || cancelCnt > 0) {
    scheduleTaskDockAutoHide();
  }

  const dot = $("#taskDockDot");
  dot.className = active.length > 0
    ? "pulse-dot active"
    : (errCnt > 0 ? "pulse-dot paused" : "pulse-dot idle");

  const running = tasks.filter((t) => t.status === "running");
  const lead = running[0] || active[0];
  let titleTxt = "后台任务";
  if (active.length > 0) {
    const avgPct = running.length
      ? Math.round(running.reduce((acc, x) => acc + (x.indeterminate ? 0 : (x.progress || 0)), 0) / running.length)
      : (lead ? lead.progress : 0);
    const hasDet = running.some((x) => !x.indeterminate);
    const pctStr = hasDet ? ` · ${avgPct}%` : "";
    titleTxt = active.length === 1
      ? `进行中${pctStr} · ${lead.title}`
      : `后台任务 · ${active.length} 个进行中${pctStr}`;
  } else if (errCnt > 0) {
    titleTxt = `后台任务 · ${doneCnt} 完成 / ${errCnt} 失败`;
  } else if (doneCnt === 0 && cancelCnt > 0) {
    titleTxt = `后台任务 · ${cancelCnt} 个已撤销`;
  } else {
    titleTxt = `后台任务 · ${doneCnt} 个已完成`;
  }
  if ($("#taskDockTitle").textContent !== titleTxt) $("#taskDockTitle").textContent = titleTxt;
  const clearBtn = $("#btnClearTasks");
  if (clearBtn) clearBtn.style.display = (doneCnt + errCnt + cancelCnt) > 0 ? "" : "none";

  // Incremental in-place DOM reconciliation (preserves <details open> and active text selections!)
  const body = $("#taskDockBody");
  const keepIds = new Set(tasks.map((t) => t.id));
  const existingMap = new Map();
  Array.from(body.children).forEach((el) => {
    const tid = el.dataset && el.dataset.taskId;
    if (!tid || !keepIds.has(tid)) {
      el.remove();
      if (tid) _taskWarnOpenIds.delete(tid);
    } else {
      existingMap.set(tid, el);
    }
  });

  tasks.forEach((t, idx) => {
    let card = existingMap.get(t.id);
    if (!card) {
      card = _buildTaskItemEl(t);
    }
    _patchTaskItemEl(card, t);
    const currentAtIdx = body.children[idx];
    if (currentAtIdx !== card) {
      body.insertBefore(card, currentAtIdx || null);
    }
  });
}

function handleTaskCompletion(task) {
  const isSyncKind = task.kind === "platform_sync" || task.kind === "platform_catalog";
  const hasWarnings = Number(task.warning_count || 0) > 0;
  const authAlerts = (task.result && Array.isArray(task.result.auth_alerts)) ? task.result.auth_alerts : [];
  if (isSyncKind && typeof window.refreshPlatformAuthAlerts === "function") {
    window.refreshPlatformAuthAlerts();
  }
  if (task.status === "done") {
    if (authAlerts.length > 0 || (isSyncKind && hasWarnings)) {
      _taskWarnOpenIds.add(task.id);
      state.taskDockCollapsed = false;
      cancelTaskDockAutoHide();
      const alertBrief = authAlerts.length
        ? authAlerts.map((a) => `${a.label} 凭证已过期`).join("、")
        : "部分平台同步异常";
      toast(`⚠ ${task.title}完成，但 ${alertBrief}（已固定在顶部横幅与右下角详情）`, true);
    } else {
      toast(`✓ ${task.title}${task.detail ? `（${task.detail}）` : ""}`);
    }
    if ((task.kind === "review" || task.refresh_hint === "reviews") && window.triggerAchievementUnlock) {
      window.triggerAchievementUnlock("深度评测完成！", task.title || "你的游戏历程已沉淀为一篇评测文章", "✍", "REVIEW COMPLETED");
    }
  } else if (task.status === "cancelled") {
    toast(`已撤销任务：${task.title}`);
  } else if (task.status === "error") {
    toast(`${task.title} 失败：${task.error || task.detail}`, true);
  }
  if (task.ai_usage && Number(task.ai_usage.calls || 0) > 0 && typeof window.loadAiUsageSummary === "function") {
    window.loadAiUsageSummary();
  }
  // Auto-refresh active view smoothly
  if (task.kind === "ai_merge_analyze" && task.status === "done") {
    api("/api/settings").then((s) => { if (s) state.settings = s; }).catch(() => { });
    loadAiMergeCached(true).then(() => {
      const m = $("#aiMergeModal");
      if (m && !m.classList.contains("open")) openModal("aiMergeModal");
    });
  } else if ((task.kind === "ai_merge_apply" || task.kind === "ai_merge_reset") && task.status === "done") {
    loadAiMergeCached(false).catch(() => { });
  } else if ((task.kind === "ach_batch_sync" || task.kind === "platform_sync") && task.status === "done") {
    const gm = $("#globalAchModal");
    if (gm && gm.classList.contains("open") && window.openGlobalAchievementsModal) window.openGlobalAchievementsModal();
  } else if (
    task.kind === "rinne_model_dl"
    || task.kind === "rinne_asr_install"
    || task.kind === "rinne_voice_bake"
    || task.kind === "rinne_dynamic_bake"
    || task.kind === "rinne_voice_pack_install"
  ) {
    if (typeof window.gcRefreshRinneVoicePack === "function") window.gcRefreshRinneVoicePack();
    if (typeof window.refreshSettingsVoicePackCard === "function") window.refreshSettingsVoicePackCard(false);
    return;
  } else if (task.kind === "arcade_ai_compose") {
    if (task.status === "done" && typeof window.saOnAiComposeTaskDone === "function") {
      window.saOnAiComposeTaskDone(task);
    } else if (typeof window.saOnAiComposeTaskEnd === "function") {
      window.saOnAiComposeTaskEnd(task);
    }
    return;
  } else if ((task.kind === "app_update" || task.kind === "app_rollback") && task.status === "done") {
    if (typeof window.refreshDbBackups === "function") window.refreshDbBackups();
    if (typeof window.refreshSettingsVoicePackCard === "function") window.refreshSettingsVoicePackCard(false);
    if (typeof window.gcRefreshRinneVoicePack === "function") window.gcRefreshRinneVoicePack();
  }
  if (task.status === "done" && typeof window.gcPlayArchiveStamp === "function") {
    if ((task.kind === "ai_review" && task.refresh_hint === "reviews") || task.kind === "review" || task.kind === "batch_review") {
      window.gcPlayArchiveStamp("游戏评测已归档", "REVIEWED");
    } else if (task.kind === "ai_summarize" || task.kind === "summarize" || task.kind === "ai_review") {
      window.gcPlayArchiveStamp(task.kind === "ai_review" ? "对局复盘已归档" : "历程总结已归档", "ARCHIVED");
    }
  }
  if (typeof _markViewsDirty === "function") _markViewsDirty("dashboard", "games", "recap", "reviews");
  if (state.activeView === "dashboard") loadDashboard();
  else if (state.activeView === "games") loadGames();
  else if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
  else if (state.activeView === "recap") loadRecap();
  else if (state.activeView === "reviews") loadAllReviews();
}

let _pollTasksInFlight = false;
async function pollBgTasks(initial = false) {
  if (_pollTasksInFlight && !initial) return;
  _pollTasksInFlight = true;
  try {
    const res = await api("/api/tasks");
    const tasks = res.tasks || [];
    state.bgTasks = tasks;
    const activeIds = new Set(tasks.map((t) => t.id));
    for (const k of _taskSeenWarnCnt.keys()) {
      if (!activeIds.has(k)) _taskSeenWarnCnt.delete(k);
    }

    if (initial) {
      // Mark already-finished tasks as seen so reload doesn't re-toast old tasks
      for (const t of tasks) {
        _taskSeenWarnCnt.set(t.id, Number(t.warning_count || 0));
        if (t.status === "done" || t.status === "error" || t.status === "cancelled") state.taskSeenDone.add(t.id);
      }
    } else {
      for (const t of tasks) {
        const wCnt = Number(t.warning_count || 0);
        const prevW = _taskSeenWarnCnt.get(t.id) || 0;
        if (wCnt > prevW) {
          _taskSeenWarnCnt.set(t.id, wCnt);
          if (t.kind === "platform_sync" || t.kind === "platform_catalog") {
            _taskWarnOpenIds.add(t.id);
            state.taskDockCollapsed = false;
            cancelTaskDockAutoHide();
            if (typeof window.refreshPlatformAuthAlerts === "function") window.refreshPlatformAuthAlerts();
            const ws = Array.isArray(t.warnings) ? t.warnings : [];
            const latestW = ws[ws.length - 1] || "";
            if (/凭证|授权|过期|失效|npsso|401|403/i.test(latestW)) {
              toast(latestW.replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, ""), true);
            }
          }
        }
        if ((t.status === "done" || t.status === "error" || t.status === "cancelled") && !state.taskSeenDone.has(t.id)) {
          state.taskSeenDone.add(t.id);
          handleTaskCompletion(t);
        }
      }
    }
    renderTaskDock();

    const hasActive = tasks.some((t) => t.status === "queued" || t.status === "running");
    if (hasActive && !state.taskPollTimer) {
      state.taskPollTimer = setInterval(() => { if (!document.hidden) pollBgTasks(false); }, 1200);
    } else if (!hasActive && state.taskPollTimer) {
      clearInterval(state.taskPollTimer);
      state.taskPollTimer = null;
    }
  } catch { }
  finally { _pollTasksInFlight = false; }
}

function attachSubmittedTask(task, expandDock = true) {
  if (!task) return false;
  if (expandDock || task.deduplicated) state.taskDockCollapsed = false;
  state.bgTasks = [task, ...(state.bgTasks || []).filter((x) => x.id !== task.id)];
  if (task.deduplicated) {
    state.taskFlashId = task.id;
    setTimeout(() => {
      if (state.taskFlashId === task.id) {
        state.taskFlashId = null;
        renderTaskDock();
      }
    }, 1100);
  }
  renderTaskDock();
  if (!state.taskPollTimer) {
    state.taskPollTimer = setInterval(() => { if (!document.hidden) pollBgTasks(false); }, 1200);
  }
  if (task.deduplicated) {
    toast(`「${task.title}」已在后台运行中，已自动去重`);
    return false;
  }
  return true;
}

window.cancelBgTask = async (tid) => {
  try {
    // Immediate optimistic UI update so user sees instant feedback
    state.bgTasks = (state.bgTasks || []).map((t) =>
      t.id === tid ? { ...t, cancel_requested: true, detail: "正在撤销当前步骤..." } : t
    );
    renderTaskDock();
    const res = await api(`/api/tasks/${tid}/cancel`, { method: "POST" });
    if (res && res.task) {
      state.bgTasks = (state.bgTasks || []).map((t) => (t.id === tid ? res.task : t));
      if (res.task.status === "cancelled") {
        state.taskSeenDone.add(tid);
        toast(`已撤销任务：${res.task.title}`);
        if (res.task.kind === "arcade_ai_compose" && typeof window.saOnAiComposeTaskEnd === "function") {
          window.saOnAiComposeTaskEnd(res.task);
        }
      }
      renderTaskDock();
    }
  } catch (e) {
    toast("撤销失败：" + e.message, true);
  }
};

window.dismissBgTask = async (tid) => {
  try {
    await api(`/api/tasks/${tid}`, { method: "DELETE" });
    state.bgTasks = (state.bgTasks || []).filter((t) => t.id !== tid);
    renderTaskDock();
  } catch { }
};

function toggleTaskDockCollapsed() {
  state.taskDockCollapsed = !state.taskDockCollapsed;
  renderTaskDock();
}

/* --- Reusable Searchable Combobox (enhances native <select> with live search) --- */
const _sselectRegistry = new Map();
let _openSearchSelectId = null;

function _closeAllSearchSelects(exceptId = null) {
  if (!_openSearchSelectId && exceptId === null) return;
  for (const [id, ctx] of _sselectRegistry.entries()) {
    if (id !== exceptId) {
      ctx.wrap.classList.remove("open");
      ctx.menu.classList.remove("open");
    }
  }
  _openSearchSelectId = exceptId;
}

function enhanceSearchSelect(selectId, placeholder = "输入关键词搜索或下拉选择...") {
  const sel = $(`#${selectId}`);
  if (!sel || _sselectRegistry.has(selectId)) return;

  const wrap = document.createElement("div");
  wrap.className = "sselect";
  sel.parentNode.insertBefore(wrap, sel);
  sel.style.display = "none";
  wrap.appendChild(sel);

  const ctrl = document.createElement("div");
  ctrl.className = "sselect-control";
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "sselect-input";
  inp.placeholder = placeholder;
  inp.autocomplete = "off";
  const arrow = document.createElement("span");
  arrow.className = "sselect-arrow";
  arrow.textContent = "▾";
  ctrl.appendChild(inp);
  ctrl.appendChild(arrow);
  wrap.appendChild(ctrl);

  // Append menu to body with fixed positioning so modals never clip it!
  const menu = document.createElement("div");
  menu.className = "sselect-menu";
  document.body.appendChild(menu);

  const ctx = { sel, wrap, inp, menu, hiIdx: -1, visibleOpts: [] };
  _sselectRegistry.set(selectId, ctx);

  function getSelectedLabel() {
    const opt = sel.options[sel.selectedIndex];
    return opt ? opt.textContent : "";
  }

  function positionMenu() {
    const rect = inp.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    menu.style.width = `${rect.width}px`;
    menu.style.left = `${rect.left}px`;
    if (spaceBelow >= 180 || spaceBelow >= spaceAbove) {
      menu.style.top = `${rect.bottom + 4}px`;
      menu.style.bottom = "";
      menu.style.maxHeight = `${Math.min(260, Math.max(120, spaceBelow))}px`;
    } else {
      menu.style.top = "";
      menu.style.bottom = `${window.innerHeight - rect.top + 4}px`;
      menu.style.maxHeight = `${Math.min(260, Math.max(120, spaceAbove))}px`;
    }
  }

  function renderOptions(filterText = "") {
    const q = filterText.trim();
    const opts = Array.from(sel.options).filter((o) => !q || (window.gcMatchTextQuery ? window.gcMatchTextQuery(o.textContent, q) : o.textContent.toLowerCase().includes(q.toLowerCase())));
    ctx.visibleOpts = opts;
    ctx.hiIdx = opts.findIndex((o) => o.value === sel.value);
    if (!opts.length) {
      menu.innerHTML = `<div class="sselect-empty">未找到匹配项，试试换个关键词</div>`;
      return;
    }
    menu.innerHTML = opts.map((o, idx) => `
      <div class="sselect-opt ${o.value === sel.value ? "selected" : ""} ${idx === ctx.hiIdx ? "hi" : ""}" data-idx="${idx}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.textContent)}</span>
        ${o.value === sel.value ? `<span style="font-size:11px;flex-shrink:0">✓</span>` : ""}
      </div>
    `).join("");
  }

  menu.addEventListener("mousedown", (e) => {
    const el = e.target && e.target.closest ? e.target.closest(".sselect-opt") : null;
    if (!el) return;
    e.preventDefault();
    const chosen = ctx.visibleOpts[Number(el.dataset.idx)];
    if (chosen) {
      sel.value = chosen.value;
      inp.value = chosen.textContent;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
    _closeAllSearchSelects();
  });

  function openMenu(clearQuery = false) {
    _closeAllSearchSelects(selectId);
    _openSearchSelectId = selectId;
    wrap.classList.add("open");
    menu.classList.add("open");
    positionMenu();
    renderOptions(clearQuery ? "" : inp.value);
  }

  inp.addEventListener("focus", () => {
    inp.select();
    openMenu(true);
  });
  inp.addEventListener("click", () => {
    if (!menu.classList.contains("open")) openMenu(true);
  });
  inp.addEventListener("input", () => {
    if (!menu.classList.contains("open")) openMenu(false);
    else {
      positionMenu();
      renderOptions(inp.value);
    }
  });
  inp.addEventListener("keydown", (e) => {
    if (!menu.classList.contains("open")) {
      if (e.key === "ArrowDown" || e.key === "Enter") {
        e.preventDefault();
        openMenu(true);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (ctx.visibleOpts.length) {
        ctx.hiIdx = (ctx.hiIdx + 1) % ctx.visibleOpts.length;
        menu.querySelectorAll(".sselect-opt").forEach((el, i) => el.classList.toggle("hi", i === ctx.hiIdx));
        const activeEl = menu.querySelector(".sselect-opt.hi");
        if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (ctx.visibleOpts.length) {
        ctx.hiIdx = (ctx.hiIdx - 1 + ctx.visibleOpts.length) % ctx.visibleOpts.length;
        menu.querySelectorAll(".sselect-opt").forEach((el, i) => el.classList.toggle("hi", i === ctx.hiIdx));
        const activeEl = menu.querySelector(".sselect-opt.hi");
        if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = ctx.visibleOpts[ctx.hiIdx >= 0 ? ctx.hiIdx : 0];
      if (chosen) {
        sel.value = chosen.value;
        inp.value = chosen.textContent;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      _closeAllSearchSelects();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      inp.value = getSelectedLabel();
      _closeAllSearchSelects();
    }
  });
  inp.addEventListener("blur", () => {
    setTimeout(() => {
      if (!menu.classList.contains("open")) return;
      inp.value = getSelectedLabel();
      _closeAllSearchSelects();
    }, 150);
  });

  ctx.sync = () => {
    inp.value = getSelectedLabel();
  };
  ctx.sync();
}

function syncSearchSelect(selectId) {
  const ctx = _sselectRegistry.get(selectId);
  if (ctx) ctx.sync();
}

document.addEventListener("click", (e) => {
  if (!e.target.closest || (!e.target.closest(".sselect") && !e.target.closest(".sselect-menu"))) {
    _closeAllSearchSelects();
  }
});
window.addEventListener("scroll", (e) => {
  // Zero work on scroll unless a searchable dropdown is actually open!
  if (!_openSearchSelectId) return;
  if (e.target && e.target.closest && e.target.closest(".sselect-menu")) return;
  _closeAllSearchSelects();
}, { capture: true, passive: true });

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  let data = null;
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    data = await res.json();
  } else {
    data = await res.text();
  }
  if (!res.ok) {
    const detail = (data && data.detail) ? data.detail : (typeof data === "string" ? data : res.statusText);
    throw new Error(detail || "请求失败");
  }
  return data;
}

function fmtDuration(sec) {
  sec = Math.max(0, Number(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function fmtHours(sec) {
  return (Number(sec || 0) / 3600).toFixed(1);
}

function formatSourceCountBadge(src) {
  if (!src) return "0 图";
  const imgC = Number(src.image_count || 0);
  const vidC = Number(src.video_count || 0);
  const totF = Number(src.file_count || 0);
  if (vidC > 0) {
    if (imgC > 0) return `${imgC} 图 · ${vidC} 录像 (${totF} 帧)`;
    return `${vidC} 录像 (${totF} 帧)`;
  }
  return `${totF} 图`;
}

function renderPerfPillsHtml(perf, label = "") {
  if (!perf || typeof perf !== "object") return "";
  const pills = [];
  if (perf.gpu_name) pills.push(`<span class="perf-pill">${esc(perf.gpu_name.replace(/^NVIDIA\s+GeForce\s+/i, ""))}</span>`);
  if (perf.fps_avg) {
    const low1 = perf.fps_1low ? ` · 1% Low ${perf.fps_1low}` : "";
    pills.push(`<span class="perf-pill fps">⚡ ${perf.fps_avg} FPS${low1}</span>`);
  }
  if (perf.stutter_count > 0) {
    pills.push(`<span class="perf-pill warn">卡顿 ${perf.stutter_count} 次</span>`);
  }
  if (perf.gpu_util_avg != null) {
    const temp = perf.gpu_temp_max != null ? ` · ${perf.gpu_temp_max}℃` : "";
    const pwr = perf.gpu_power_avg_w != null ? ` · ${perf.gpu_power_avg_w}W` : "";
    pills.push(`<span class="perf-pill">GPU ${perf.gpu_util_avg}%${temp}${pwr}</span>`);
  }
  if (perf.gpu_vram_max_mb != null) {
    const gb = (perf.gpu_vram_max_mb / 1024).toFixed(1);
    const tot = perf.gpu_vram_total_mb ? `/${Math.round(perf.gpu_vram_total_mb / 1024)}G` : "G";
    pills.push(`<span class="perf-pill">显存 ${gb}${tot}</span>`);
  }
  if (perf.cpu_avg_pct != null) {
    pills.push(`<span class="perf-pill">CPU ${perf.cpu_avg_pct}%</span>`);
  }
  if (perf.ram_max_gb != null) {
    pills.push(`<span class="perf-pill">内存 ${perf.ram_max_gb}G</span>`);
  }
  if (!pills.length) return "";
  const prefix = label ? `<span class="muted" style="font-size:11px;margin-right:2px">${esc(label)}</span>` : "";
  return `<div class="perf-pill-bar">${prefix}${pills.join("")}</div>`;
}

window.copyTextInline = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    toast("命令已复制到剪贴板！");
  } catch {
    toast("复制失败，请手动选中复制", true);
  }
};

function coverUrl(path) {
  if (!path) return "";
  if (path.startsWith("http")) return path;
  return `/media/covers/${encodeURIComponent(path)}`;
}

function _findEditionCoverForPlatform(g, preferredPlatform, preferredSub = "") {
  if (!g || !preferredPlatform) return "";
  const wantP = String(preferredPlatform).trim();
  const wantS = String(preferredSub || "").trim().toLowerCase();
  const pickFrom = (arr) => {
    if (!Array.isArray(arr) || !arr.length) return "";
    if (wantS) {
      const exact = arr.find((e) => e && e.platform === wantP && String(e.sub_platform || "").trim().toLowerCase() === wantS && e.cover_path && !/^[A-Za-z]:[\\/]/.test(e.cover_path));
      if (exact) return exact.cover_path;
    }
    const byPlat = arr.find((e) => e && e.platform === wantP && e.cover_path && !/^[A-Za-z]:[\\/]/.test(e.cover_path));
    return byPlat ? byPlat.cover_path : "";
  };
  return pickFrom(g.editions) || pickFrom(g.platform_breakdown) || "";
}

function resolveGameCoverUrl(g, extraFallbackShot = null, thumbWidth = 360, preferredPlatform = "", preferredSub = "") {
  if (!g) return extraFallbackShot ? shotThumbUrl(extraFallbackShot, thumbWidth) : "";
  // Explicit user-uploaded or user-picked cover always wins
  if (g.cover_source === "manual" && g.cover_path && !/^[A-Za-z]:[\\/]/.test(g.cover_path)) {
    return coverUrl(g.cover_path);
  }
  // When viewing a specific platform filter, prefer that platform's own edition cover over another console's boxart
  if (preferredPlatform) {
    const edCov = _findEditionCoverForPlatform(g, preferredPlatform, preferredSub);
    if (edCov) return coverUrl(edCov);
  }
  const prio = Array.isArray(state.settings.cover_priority) && state.settings.cover_priority.length
    ? state.settings.cover_priority
    : ["local", "online", "screenshot"];
  for (const slot of prio) {
    if (slot === "local" && g.cover_path && g.cover_source !== "online" && !/^[A-Za-z]:[\\/]/.test(g.cover_path)) {
      return coverUrl(g.cover_path);
    }
    if (slot === "online" && g.online_cover_path) {
      return coverUrl(g.online_cover_path);
    }
    if (slot === "screenshot") {
      if (g.fallback_shot_id) return `/api/media/shot/${g.fallback_shot_id}?w=${thumbWidth}`;
      if (extraFallbackShot) return shotThumbUrl(extraFallbackShot, thumbWidth);
    }
  }
  return "";
}

function shotUrl(shotOrPath) {
  if (shotOrPath && typeof shotOrPath === "object") {
    if (shotOrPath.id) return `/api/media/shot/${shotOrPath.id}`;
    shotOrPath = shotOrPath.file_path || "";
  }
  return `/media/screenshots/${String(shotOrPath).split("/").map(encodeURIComponent).join("/")}`;
}

function shotThumbUrl(shotOrPath, w = 360) {
  if (shotOrPath && typeof shotOrPath === "object" && shotOrPath.id) {
    return `/api/media/shot/${shotOrPath.id}?w=${w}`;
  }
  return shotUrl(shotOrPath);
}

function topGameCoverUrl(g) {
  if (!g) return "";
  if (g.cover_shot_id) return `/api/media/shot/${g.cover_shot_id}?w=640`;
  if (g.cover_path && !/^[A-Za-z]:[\\/]/.test(g.cover_path)) return coverUrl(g.cover_path);
  return "";
}

function renderMarkdown(md) {
  const safe = esc(md || "");
  const lines = safe.split(/\r?\n/);
  let html = "";
  let inList = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (inList) { html += "</ul>"; inList = false; }
      continue;
    }
    const fmt = (t) => t
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
    if (line.startsWith("### ")) {
      if (inList) { html += "</ul>"; inList = false; }
      html += `<h3>${fmt(line.slice(4))}</h3>`;
    } else if (line.startsWith("## ")) {
      if (inList) { html += "</ul>"; inList = false; }
      html += `<h2>${fmt(line.slice(3))}</h2>`;
    } else if (line.startsWith("# ")) {
      if (inList) { html += "</ul>"; inList = false; }
      html += `<h1>${fmt(line.slice(2))}</h1>`;
    } else if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${fmt(line.slice(2))}</li>`;
    } else if (line.startsWith("&gt; ")) {
      if (inList) { html += "</ul>"; inList = false; }
      html += `<blockquote class="session-summary">${fmt(line.slice(5))}</blockquote>`;
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      html += `<p>${fmt(line)}</p>`;
    }
  }
  if (inList) html += "</ul>";
  return html;
}

/* --- Navigation --- */
function pauseAllPageVideos(root = document) {
  root.querySelectorAll("video").forEach((v) => {
    try { if (!v.paused) v.pause(); } catch { }
  });
}

const VIEW_LABELS = {
  dashboard: "总览面板",
  games: "游戏库",
  recap: "阶段回顾",
  reviews: "评测文集",
  settings: "设置与 AI",
};

function _updateBackBtnLabel() {
  const btn = $("#btnBackGames");
  if (!btn) return;
  const prev = state.prevView && state.prevView !== "game-detail" ? state.prevView : "games";
  btn.textContent = `← 返回${VIEW_LABELS[prev] || "上一页"}`;
}

if (typeof window !== "undefined" && window.history && "scrollRestoration" in window.history) {
  try { window.history.scrollRestoration = "manual"; } catch { }
}

let _scrollRestoreSeq = 0;
let _userScrolledToken = 0;
let _isRestoringScroll = false;

(() => {
  const markUserScroll = () => { _userScrolledToken += 1; };
  window.addEventListener("wheel", markUserScroll, { passive: true });
  window.addEventListener("touchstart", markUserScroll, { passive: true });
  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) {
      markUserScroll();
    }
  }, { passive: true });

  // Continuously persist current scroll position (debounced) so browser/mouse Back & Forward
  // ALWAYS know the exact scrollY of the outgoing view even before popstate fires!
  let scrollSaveTimer = null;
  window.addEventListener("scroll", () => {
    if (_isRestoringScroll) return;
    if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => {
      scrollSaveTimer = null;
      if (!_isRestoringScroll) _saveCurrentViewScroll(false);
    }, 110);
  }, { passive: true });
})();

function _getScrollY() {
  return Math.max(window.scrollY || 0, document.documentElement?.scrollTop || 0, document.body?.scrollTop || 0);
}

function _setScrollY(y) {
  const top = Math.max(0, Math.round(Number(y) || 0));
  try {
    window.scrollTo({ top, left: 0, behavior: "instant" });
  } catch {
    window.scrollTo(0, top);
  }
}

function _saveCurrentViewScroll(skipHistoryReplace = false) {
  const view = state.activeView;
  if (!view) return;
  const y = _getScrollY();
  if (!state.viewScroll) state.viewScroll = {};
  if (!state.detailScroll) state.detailScroll = {};
  state.viewScroll[view] = y;
  if (view === "game-detail" && state.activeGameId) {
    state.detailScroll[String(state.activeGameId)] = y;
  }
  if (skipHistoryReplace) return;
  try {
    const cur = window.history.state && typeof window.history.state === "object"
      ? window.history.state
      : { view, gameId: view === "game-detail" ? state.activeGameId : null, prevView: state.prevView || "games" };
    window.history.replaceState({ ...cur, scrollY: y }, "");
  } catch { }
}

function _markViewsDirty(...views) {
  if (!state._viewDirty) state._viewDirty = {};
  for (const v of views) state._viewDirty[v] = true;
}

function _viewHasCachedDom(view) {
  if (view === "games") return Boolean($("#gamesGrid")?.children.length > 0 && (state.games || []).length > 0);
  if (view === "dashboard") return Boolean($("#dashKpis")?.children.length > 0 && (state.games || []).length > 0);
  if (view === "reviews") return Boolean($("#allReviewsList")?.children.length > 0 && Array.isArray(state.allReviewsCache));
  if (view === "recap") return Boolean(state.recapData);
  return false;
}

function _restoreScrollReliable(targetY, asyncWork = null) {
  const y = Math.max(0, Math.round(Number(targetY) || 0));
  const seq = ++_scrollRestoreSeq;
  const uTok = _userScrolledToken;
  _isRestoringScroll = true;

  const applyIfDrifted = (force = false) => {
    if (_scrollRestoreSeq !== seq || _userScrolledToken !== uTok) return false;
    if (force || Math.abs(_getScrollY() - y) > 2) _setScrollY(y);
    return true;
  };

  // Frame 0 synchronous scroll BEFORE browser paint -> zero flash at top!
  applyIfDrifted(true);
  requestAnimationFrame(() => {
    applyIfDrifted(false);
    if (!asyncWork && _scrollRestoreSeq === seq) _isRestoringScroll = false;
  });

  if (asyncWork && typeof asyncWork.finally === "function") {
    asyncWork.finally(() => {
      requestAnimationFrame(() => {
        applyIfDrifted(false);
        if (_scrollRestoreSeq === seq) _isRestoringScroll = false;
      });
    });
  }
}

function switchView(view, opts = {}) {
  pauseAllPageVideos(document);
  const oldView = state.activeView;

  // Clicking the already-active sidebar nav item smoothly scrolls back to top
  if (oldView === view && opts.fromNavClick) {
    _scrollRestoreSeq += 1;
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }

  // Snapshot exact scroll position of the view we are leaving BEFORE hiding it
  // (When fromPopState is true, window.history.state already points to the destination entry — don't overwrite it!)
  if (oldView && oldView !== view) {
    _saveCurrentViewScroll(Boolean(opts.fromPopState));
  }

  if (view === "game-detail" && oldView && oldView !== "game-detail") {
    state.prevView = oldView;
  }
  if (view !== "game-detail") {
    _clearDetailAmbientColor();
  }

  const hasCachedDom = _viewHasCachedDom(view);
  const isReturningCached = Boolean(hasCachedDom && oldView !== view && !opts.resetScroll && view !== "game-detail");

  // Compute activeView & pendingSavedY synchronously so async View Transition callbacks cannot race load/scroll restore!
  state.activeView = view;
  let pendingSavedY = null;
  let targetScrollAction = "keep";
  if (!opts.keepScroll) {
    if (opts.resetScroll) {
      targetScrollAction = "zero";
    } else if (view === "game-detail") {
      if (!opts.fromPopState && !opts.restoreScroll && oldView !== view) targetScrollAction = "zero";
    } else if (oldView !== view) {
      const savedY = typeof opts.savedScrollY === "number"
        ? opts.savedScrollY
        : Number((state.viewScroll && state.viewScroll[view]) || 0);
      if (savedY > 0) {
        pendingSavedY = savedY;
        targetScrollAction = "restore";
      } else {
        targetScrollAction = "zero";
      }
    }
  }

  const swapSeq = (state._viewSwapSeq = (state._viewSwapSeq || 0) + 1);
  const applyViewDomSwap = () => {
    if (swapSeq !== state._viewSwapSeq) return;
    $$(".view").forEach((v) => {
      v.classList.remove("active");
      v.classList.remove("no-anim");
    });
    const target = $(`#view-${view}`);
    if (target) {
      if (isReturningCached) target.classList.add("no-anim");
      target.classList.add("active");
    }

    // Restore target scroll IMMEDIATELY in the exact same frame as showing target (eliminates visible snap/stutter!)
    if (targetScrollAction === "zero") {
      _scrollRestoreSeq += 1;
      _isRestoringScroll = false;
      _setScrollY(0);
    } else if (targetScrollAction === "restore" && pendingSavedY !== null) {
      _setScrollY(pendingSavedY);
    }
  };

  // Native Hero Cover Morph View Transition when flying between Games shelf and Game Detail
  if (typeof window.gcRunHeroCoverTransition === "function" && !opts.skipViewTransition) {
    if (oldView === "games" && view === "game-detail" && opts.heroTransitionGameId) {
      window.gcRunHeroCoverTransition("to-detail", opts.heroTransitionGameId, applyViewDomSwap);
    } else if (oldView === "game-detail" && view === "games" && state.activeGameId && isReturningCached) {
      window.gcRunHeroCoverTransition("from-detail", state.activeGameId, applyViewDomSwap);
    } else {
      applyViewDomSwap();
    }
  } else {
    applyViewDomSwap();
  }

  $$("#mainNav .nav-item").forEach((btn) => {
    const active = btn.dataset.view === view || (view === "game-detail" && btn.dataset.view === "games");
    btn.classList.toggle("active", active);
  });
  if (typeof window.gcSyncNavSlider === "function") window.gcSyncNavSlider(false);
  _updateBackBtnLabel();

  if (!opts.fromPopState && !opts.skipHistory) {
    const gid = view === "game-detail" ? state.activeGameId : null;
    const hash = view === "game-detail" && gid ? `#game/${gid}` : `#${view}`;
    const curSt = window.history.state || {};
    const same = curSt.view === view && curSt.gameId === gid && window.location.hash === hash;
    if (!same) {
      state._histIdx = (state._histIdx || 0) + 1;
      state._histDepth = state._histIdx;
      try {
        window.history.pushState({ view, gameId: gid, prevView: state.prevView || "games", scrollY: 0, histIdx: state._histIdx }, "", hash);
      } catch { }
    }
  }

  // Smart freshness check: when returning to an already-rendered, non-dirty, recently fetched view,
  // skip redundant full API fetch & DOM rebuild so Back navigation is 0ms instant with zero stutter!
  const loadedAt = (state._viewLoadedAt && state._viewLoadedAt[view]) || 0;
  const isDirty = Boolean(state._viewDirty && state._viewDirty[view]);
  const isFresh = hasCachedDom && !isDirty && !opts.forceReload && (Date.now() - loadedAt) < 45000;

  let loadPromise = null;
  if (view === "dashboard") {
    if (!isFresh) loadPromise = loadDashboard();
  } else if (view === "games") {
    if (isFresh) {
      // Zero network, zero DOM rebuild — if only an in-memory card sync happened, patch that single card!
      if (state._gamesCardSyncNeeded) {
        state._gamesCardSyncNeeded = false;
        renderGamesGrid();
      }
    } else {
      loadPromise = loadGames();
    }
  } else if (view === "recap") {
    if (!isFresh) loadPromise = loadRecap();
  } else if (view === "reviews") {
    if (!isFresh) loadPromise = loadAllReviews();
  } else if (view === "settings") {
    fillSettingsForm();
  }

  if (pendingSavedY !== null) {
    _restoreScrollReliable(pendingSavedY, loadPromise);
  }
  if (typeof window.gcOnViewChanged === "function") {
    window.gcOnViewChanged(view);
  }
}

window.addEventListener("popstate", (ev) => {
  // Close open modals cleanly on mouse back button navigation
  $$(".modal-backdrop.open").forEach((m) => (m.id ? closeModal(m.id) : m.classList.remove("open")));
  const st = ev.state;
  if (st && typeof st.histIdx === "number") {
    state._histIdx = st.histIdx;
    state._histDepth = st.histIdx;
  } else {
    state._histIdx = 0;
    state._histDepth = 0;
  }
  const savedScrollY = (st && typeof st.scrollY === "number") ? st.scrollY : undefined;
  if (st && st.view) {
    if (st.prevView) state.prevView = st.prevView;
    if (st.view === "game-detail" && st.gameId) {
      openGameDetail(st.gameId, { fromPopState: true, savedScrollY });
    } else {
      switchView(st.view, { fromPopState: true, savedScrollY });
    }
    return;
  }
  const h = (window.location.hash || "").replace(/^#/, "");
  const mGame = /^game\/(\d+)$/.exec(h);
  if (mGame) {
    openGameDetail(Number(mGame[1]), { fromPopState: true, savedScrollY });
  } else if (h === "settings-update") {
    switchView("settings", { fromPopState: true, savedScrollY });
  } else if (["dashboard", "games", "recap", "reviews", "settings"].includes(h)) {
    switchView(h, { fromPopState: true, savedScrollY });
  } else {
    switchView("dashboard", { fromPopState: true, savedScrollY });
  }
});

const _modalStack = [];
function _restackOpenModals() {
  for (let i = _modalStack.length - 1; i >= 0; i--) {
    const el = document.getElementById(_modalStack[i]);
    if (!el || !el.classList.contains("open")) _modalStack.splice(i, 1);
  }
  _modalStack.forEach((mid, idx) => {
    const el = document.getElementById(mid);
    if (!el) return;
    if (mid === "confirmModal") el.style.zIndex = "";
    else el.style.zIndex = _modalStack.length > 1 ? String(1800 + idx * 10) : "";
  });
}
function openModal(id) {
  const el = id ? document.getElementById(id) : null;
  if (!el) return;
  el.classList.add("open");
  const pos = _modalStack.indexOf(id);
  if (pos !== -1) _modalStack.splice(pos, 1);
  _modalStack.push(id);
  _restackOpenModals();
}
function closeModal(id) {
  const el = id ? document.getElementById(id) : null;
  if (!el) return;
  el.classList.remove("open");
  el.style.zIndex = "";
  const pos = _modalStack.indexOf(id);
  if (pos !== -1) _modalStack.splice(pos, 1);
  _restackOpenModals();
  if (id === "confirmModal" && _confirmResolve) {
    const fn = _confirmResolve;
    _confirmResolve = null;
    fn(false);
  } else if (id === "videoPlayerModal") {
    const vp = $("#vpPlayer");
    if (vp) { vp.pause(); vp.removeAttribute("src"); vp.load(); }
  } else if (id === "themeModal") {
    applyThemeConfig(state.settings);
    syncBrandAvatar(state.settings.user_avatar || "");
  } else if (id === "aiMergeModal") {
    _stopAiMergePolling();
  } else if (id === "platformCatalogModal") {
    _stopPcPolling();
  } else if (id === "smartOrganizeModal") {
    if (typeof window.gcOnSmartOrganizeClosed === "function") window.gcOnSmartOrganizeClosed();
  }
}

function setLiveRightHtml(sig, html) {
  if (state._lastLiveRightSig === sig) return;
  state._lastLiveRightSig = sig;
  $("#liveRight").innerHTML = html;
}

/* --- Live Tracker Status --- */
function renderStatus(st) {
  state.status = st;
  if (window.gcOnTrackerStatusUpdate) window.gcOnTrackerStatusUpdate();
  if (window.gcRinneOnTrackerStatus) window.gcRinneOnTrackerStatus(st);
  if (window.gcRinneCheckTrackerUpdate) window.gcRinneCheckTrackerUpdate(st);
  const dot = $("#sbDot");
  const lDot = $("#liveDot");
  const lBar = $("#liveBar");
  const sbPause = $("#sbPauseBtn");
  const sbManStart = $("#sbManualStartBtn");
  const modeSw = $("#sbTrackModeSwitch");
  const tMode = (st.tracking_mode === "manual") ? "manual" : "auto";
  if (modeSw) {
    modeSw.querySelectorAll("button[data-tmode]").forEach((b) => b.classList.toggle("active", b.dataset.tmode === tMode));
  }
  const cfgHk = state.settings.highlight_hotkey || "Ctrl+Alt+S";
  const hk = st.hotkey_registered ? `热键 ${st.hotkey_registered}` : `热键 ${cfgHk} 冲突(未生效)`;

  if (sbPause) sbPause.dataset.action = "pause";
  if (st.paused && !st.active_game) {
    dot.className = "pulse-dot paused";
    lDot.className = "pulse-dot paused";
    lBar.classList.remove("recording");
    $("#sbStateText").textContent = "追踪已暂停";
    $("#sbMeta").textContent = "可恢复自动监控，或切换为手动模式";
    sbPause.style.display = "";
    sbPause.textContent = "恢复";
    if (sbManStart) sbManStart.style.display = "block";
    $("#liveTitle").textContent = "自动游戏追踪已暂停";
    $("#liveSub").textContent = st.last_event || "已暂停进程监听与自动截屏";
    setLiveRightHtml("paused", `
      <button class="btn btn-accent" onclick="toggleTrackerPause()">▶ 恢复自动追踪</button>
      <button class="btn btn-outline" onclick="setTrackingMode('manual')">🖐 切为手动模式</button>
    `);
    renderUnmatchedEmuBanner(st);
    return;
  }

  if (st.active_game) {
    dot.className = "pulse-dot active";
    lDot.className = "pulse-dot active";
    lBar.classList.add("recording");
    const g = st.active_game;
    const edTag = st.active_edition_label ? ` [${st.active_edition_label}]` : "";
    const modeTag = st.manual_session ? "🖐 手动记录" : "🤖 自动追踪";
    const winTag = st.bound_window_title ? ` · 绑定窗口「${st.bound_window_title}」` : "";
    $("#sbStateText").textContent = `${st.manual_session ? "手动" : "记录"}中：${g.name}${edTag}`;
    $("#sbMeta").textContent = `每 ${st.effective_interval}s 截屏 · 已拍 ${st.session_captures} 张 (高光 ${st.session_highlights})`;
    sbPause.style.display = "";
    sbPause.textContent = st.manual_session ? "⏹ 结束" : "暂停";
    sbPause.dataset.action = st.manual_session ? "stop" : "pause";
    if (sbManStart) sbManStart.style.display = "none";
    $("#liveTitle").textContent = `${modeTag}《${g.name}》${edTag} · ${fmtDuration(st.elapsed_seconds)}`;
    const pf = st.perf_stats || {};
    const pfBits = [];
    if (pf.fps_avg) pfBits.push(`${pf.fps_avg} FPS`);
    if (pf.gpu_util_avg != null) pfBits.push(`GPU ${pf.gpu_util_avg}%${pf.gpu_temp_max != null ? ` ${pf.gpu_temp_max}℃` : ""}`);
    const pfTxt = pfBits.length ? ` · 性能 ${pfBits.join(" / ")}` : "";
    $("#liveSub").textContent = `截屏频率：每 ${st.effective_interval} 秒 · 本次已留存 ${st.session_captures} 帧（去重跳过 ${st.session_dedup_skipped} 帧）${winTag} · ${hk}${pfTxt}`;
    const takeoverBtn = !st.manual_session
      ? `<button class="btn btn-outline" onclick="takeoverManualSession()" title="转为手动控制：不再因窗口变动自动结束，由你手动点结束">🖐 转手动接管</button>`
      : "";
    setLiveRightHtml(`active:${g.id}:${st.manual_session ? "m" : "a"}`, `
      <button class="btn btn-accent" onclick="triggerHighlight()">📷 抓拍高光</button>
      <button class="btn btn-outline" onclick="openGameDetail(${g.id})">查看历程</button>
      ${takeoverBtn}
      <button class="btn btn-ghost" onclick="stopActiveSession(false)">⏹ 结束本次</button>
      <button class="btn btn-ghost" onclick="stopActiveSession(true)" title="丢弃本次误录的会话与临时截图，不计入时长" style="color:var(--danger,#f87171)">🗑 丢弃</button>
    `);
  } else if (tMode === "manual") {
    dot.className = "pulse-dot manual";
    lDot.className = "pulse-dot manual";
    lBar.classList.remove("recording");
    const defIv = state.settings.default_capture_interval || 20;
    $("#sbStateText").textContent = "🖐 手动模式待命";
    $("#sbMeta").textContent = `已关闭自动监听 · 按需手动启停`;
    sbPause.style.display = "none";
    if (sbManStart) sbManStart.style.display = "block";
    $("#liveTitle").textContent = "🖐 手动追踪模式 · 不自动启停，完全由你控制";
    $("#liveSub").textContent = `${st.last_event || "绝不误录模拟器主界面或启动器"} · 随时点右侧「▶ 手动开始记录」或在任意游戏详情页点「▶ 手动记录」（默认每 ${defIv}s 截屏）`;
    setLiveRightHtml("manual_idle", `
      <button class="btn btn-accent" onclick="openManualTrackModal()">▶ 手动开始记录</button>
      <button class="btn btn-outline" onclick="setTrackingMode('auto')">🤖 切回自动追踪</button>
    `);
  } else if (st.pending_game) {
    dot.className = "pulse-dot idle";
    lDot.className = "pulse-dot idle";
    lBar.classList.remove("recording");
    sbPause.style.display = "";
    sbPause.textContent = "暂停";
    if (sbManStart) sbManStart.style.display = "none";
    const pg = st.pending_game;
    const edTag = pg.edition_label ? ` [${pg.edition_label}]` : "";
    $("#sbStateText").textContent = `确认启动：${pg.name}`;
    $("#sbMeta").textContent = `启动预热确认中 (${pg.elapsed}/${pg.warmup_total}s)`;
    $("#liveTitle").textContent = `⏳ 检测到《${pg.name}》${edTag} 正在启动 (${pg.elapsed}/${pg.warmup_total}s)`;
    $("#liveSub").textContent = `确认成功进入游戏画面且无报错弹窗后再自动开始记录，避免误录空历程 · ${hk}`;
    setLiveRightHtml(`pending:${pg.id}`, `
      <button class="btn btn-outline" onclick="openGameDetail(${pg.id})">查看档案</button>
      <button class="btn btn-ghost" onclick="setTrackingMode('manual')">🖐 切手动模式</button>
    `);
  } else {
    dot.className = "pulse-dot idle";
    lDot.className = "pulse-dot idle";
    lBar.classList.remove("recording");
    sbPause.style.display = "";
    sbPause.textContent = "暂停";
    if (sbManStart) sbManStart.style.display = "none";
    const defIv = state.settings.default_capture_interval || 20;
    $("#sbStateText").textContent = "自动监控待命";
    $("#sbMeta").textContent = `默认每 ${defIv}s 截屏 · ${hk}`;
    $("#liveTitle").textContent = "自动追踪运行中 · 等待已登记的游戏启动";
    $("#liveSub").textContent = `${st.last_event || "纯窗口截图模式（无注入/反作弊安全）"} · 默认每 ${defIv} 秒截屏 + 智能画面去重`;
    setLiveRightHtml("idle", `
      <button class="btn btn-accent" onclick="openAddGameModal()">+ 添加游戏</button>
      <button class="btn btn-outline" onclick="openManualTrackModal()" title="兜底方案：直接选择游戏与窗口手动开始记录">🖐 手动记录</button>
      <button class="btn btn-outline" onclick="openSteamModal()">扫描全平台 PC 游戏</button>
    `);
  }
  renderUnmatchedEmuBanner(st);
}

function _buildGameSearchKey(g) {
  return `${g.name || ""} ${g.en_name || ""} ${g.platform || ""} ${g.sub_platform || ""} ${(g.sub_platforms || []).join(" ")} ${(g.aliases || []).join(" ")}`.toLowerCase();
}

function populateEmuBindOptions() {
  const sel = $("#emuBindSelect");
  if (!sel) return;
  const emu = state.unmatchedEmuCurrent || {};
  const wantSub = (emu.sub_platform || "").toLowerCase();
  const opts = [];
  const sortedGames = [...(state.games || [])].sort((a, b) => {
    const aMatch = (a.platform === "模拟器" || (wantSub && (a.sub_platforms || []).some((s) => s.toLowerCase() === wantSub))) ? 0 : 1;
    const bMatch = (b.platform === "模拟器" || (wantSub && (b.sub_platforms || []).some((s) => s.toLowerCase() === wantSub))) ? 0 : 1;
    return aMatch - bMatch;
  });
  for (const g of sortedGames) {
    const sk = esc(_buildGameSearchKey(g));
    const eds = g.editions || [];
    if (eds.length > 0) {
      for (const ed of eds) {
        opts.push(`<option value="${g.id}:${ed.id}" data-search="${sk}">${esc(g.name)} · [${esc(ed.edition_label || ed.sub_platform || ed.platform)}]</option>`);
      }
    } else {
      opts.push(`<option value="${g.id}:" data-search="${sk}">${esc(g.name)} (${esc(g.sub_platform || g.platform)})</option>`);
    }
  }
  sel.innerHTML = opts.length ? opts.join("") : `<option value="">游戏库暂无可绑定游戏</option>`;
  state._emuBindGamesCount = (state.games || []).length;
}

function renderUnmatchedEmuBanner(st) {
  const banner = $("#emuBindBanner");
  if (!banner) return;
  const emu = (!st.paused && !st.active_game && st.unmatched_emulator) ? st.unmatched_emulator : null;
  if (!emu || emu.hwnd === state.unmatchedEmuDismissedHwnd) {
    banner.style.display = "none";
    state.unmatchedEmuCurrent = null;
    return;
  }
  const changed = !state.unmatchedEmuCurrent || state.unmatchedEmuCurrent.hwnd !== emu.hwnd;
  const gamesLoadedCount = (state.games || []).length;
  const needsRepop = gamesLoadedCount > 0 && state._emuBindGamesCount !== gamesLoadedCount;
  state.unmatchedEmuCurrent = emu;
  banner.style.display = "flex";
  const subTxt = emu.sub_platform ? ` · ${emu.sub_platform}` : "";
  $("#emuBindTitle").textContent = `检测到 ${emu.emulator_label}${subTxt}（${(emu.title || "").slice(0, 42)}）正在窗口运行，自动识别未命中，可直接绑定记录：`;
  if (changed || needsRepop) {
    populateEmuBindOptions();
    if (gamesLoadedCount === 0 && typeof window.gcEnsureGamesLoaded === "function") {
      window.gcEnsureGamesLoaded().then(() => {
        if (state.unmatchedEmuCurrent) populateEmuBindOptions();
      }).catch(() => { });
    }
  }
}

let _pollStatusInFlight = false;
async function pollStatus(force = false) {
  if (_pollStatusInFlight || (!force && document.hidden)) return;
  _pollStatusInFlight = true;
  try {
    const st = await api("/api/status");
    renderStatus(st);
    if (st && Number(st.active_bg_tasks || 0) > 0 && !state.taskPollTimer) {
      pollBgTasks(false);
    }
  } catch { }
  finally { _pollStatusInFlight = false; }
}

window.toggleTrackerPause = async () => {
  try {
    const st = await api("/api/tracker/toggle", { method: "POST" });
    renderStatus(st);
    toast(st.paused ? "已暂停自动追踪" : "已恢复自动追踪");
  } catch (e) { toast(e.message, true); }
};

window.setTrackingMode = async (mode) => {
  try {
    const st = await api("/api/tracker/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    if (state.settings) state.settings.tracking_mode = st.tracking_mode || mode;
    renderStatus(st);
    toast(mode === "manual" ? "🖐 已切换为手动追踪模式（不自动启停）" : "🤖 已切换为自动追踪模式");
  } catch (e) { toast(e.message, true); }
};

window.takeoverManualSession = async () => {
  try {
    const st = await api("/api/tracker/takeover-manual", { method: "POST" });
    renderStatus(st);
    toast("🖐 已转为手动接管！本次会话由你手动点击「结束本次」");
  } catch (e) { toast(e.message, true); }
};

function _populateManualTrackGames(preferGameId = null) {
  const sel = $("#mtGameSelect");
  if (!sel) return;
  const list = state.games || [];
  sel.innerHTML = list.map((g) => {
    const plat = g.sub_platform ? `${g.platform}/${g.sub_platform}` : (g.platform || "");
    const sk = esc(_buildGameSearchKey(g));
    return `<option value="${g.id}" data-search="${sk}">${esc(g.name)} (${esc(plat)})</option>`;
  }).join("") || `<option value="">游戏库暂无游戏</option>`;
  const targetId = preferGameId || (state.activeView === "game-detail" ? state.activeGameId : null);
  if (targetId && list.some((g) => Number(g.id) === Number(targetId))) {
    sel.value = String(targetId);
  }
  _syncManualTrackEditions();
}

function _syncManualTrackEditions() {
  const sel = $("#mtGameSelect");
  const row = $("#mtEditionRow");
  const edSel = $("#mtEditionSelect");
  if (!sel || !row || !edSel) return;
  const gid = Number(sel.value || 0);
  const g = (state.games || []).find((x) => Number(x.id) === gid);
  const eds = (g && g.editions) || [];
  if (eds.length > 1) {
    row.style.display = "";
    edSel.innerHTML = `<option value="">默认主条目</option>` + eds.map((e) => `<option value="${e.id}">${esc(e.edition_label || e.sub_platform || e.platform)}</option>`).join("");
  } else {
    row.style.display = "none";
    edSel.innerHTML = "";
  }
}

window.refreshManualTrackWindows = async () => {
  const sel = $("#mtWindowSelect");
  if (!sel) return;
  try {
    const wins = await api("/api/windows");
    const opts = [`<option value="">✨ 自动跟随游戏前台窗口（自动跳过模拟器主界面与本页面）</option>`];
    for (const w of (wins || [])) {
      const title = String(w.title || "").trim();
      const exe = String(w.exe_name || "").trim();
      if (!title || /gamechronicle/i.test(title)) continue;
      opts.push(`<option value="${w.hwnd}">[${esc(exe)}] ${esc(title.slice(0, 68))}</option>`);
    }
    sel.innerHTML = opts.join("");
  } catch { }
};

window.openManualTrackModal = async (preferGameId = null) => {
  if (!(state.games || []).length) {
    try { state.games = await api("/api/games"); } catch { }
  }
  const sel = $("#mtGameSelect");
  if (sel && !sel.dataset.bound) {
    sel.dataset.bound = "1";
    sel.addEventListener("change", _syncManualTrackEditions);
  }
  _populateManualTrackGames(preferGameId);
  openModal("manualTrackModal");
  refreshManualTrackWindows();
};

let _manualStartBusy = false;
window.confirmManualTrackStart = async () => {
  if (_manualStartBusy) return;
  const gid = Number($("#mtGameSelect")?.value || 0);
  if (!gid) { toast("请先选择一款要记录的游戏", true); return; }
  const edId = $("#mtEditionSelect")?.value || "";
  const hwnd = $("#mtWindowSelect")?.value || "";
  const qs = new URLSearchParams();
  if (edId) qs.set("edition_id", edId);
  if (hwnd) qs.set("hwnd", hwnd);
  const qstr = qs.toString() ? `?${qs.toString()}` : "";
  _manualStartBusy = true;
  try {
    const st = await api(`/api/tracker/start/${gid}${qstr}`, { method: "POST" });
    closeModal("manualTrackModal");
    renderStatus(st);
    toast("🖐 已开始手动记录本次游玩！");
  } catch (e) { toast(e.message, true); }
  finally { _manualStartBusy = false; }
};

window.triggerHighlight = async (gameId = null) => {
  try {
    const q = gameId ? `?game_id=${gameId}` : "";
    await api(`/api/tracker/capture${q}`, { method: "POST" });
    toast("已抓拍高光瞬间！");
    pollStatus();
    if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
  } catch (e) { toast(e.message, true); }
};

window.stopActiveSession = async (discard = false) => {
  try {
    const q = discard ? "?trigger_ai=false&discard=true" : "";
    const st = await api(`/api/tracker/stop${q}`, { method: "POST" });
    renderStatus(st);
    toast(discard ? "已丢弃本次会话与临时截图" : "本次游玩会话已结束");
    if (state.activeView === "dashboard") loadDashboard();
    if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
  } catch (e) { toast(e.message, true); }
};

function syncCachedGame(updated) {
  if (!updated || !updated.id) return;
  if (state.activeGame && Number(state.activeGame.id) === Number(updated.id)) {
    state.activeGame = { ...state.activeGame, ...updated };
  }
  const idx = state.games.findIndex((x) => x.id === updated.id);
  if (idx >= 0) {
    const prev = state.games[idx];
    const next = { ...prev, ...updated };
    const sig = (g) => `${g.name}|${g.status}|${g.platform}|${g.sub_platform || ""}|${g.cover_path || ""}|${g.online_cover_path || ""}|${g.cover_source || ""}|${g.total_seconds || 0}|${g.session_count || 0}|${g.screenshot_count || 0}|${g.rating ?? ""}|${g.gc_rarity || ""}|${g.gc_score ?? ""}|${(g.custom_tags || []).join(",")}|${g.achievements_unlocked || 0}/${g.achievements_total || 0}|${g.edition_count || 0}|${g.release_year || ""}|${g.installed_local ? 1 : 0}|${g.installed_pc ? 1 : 0}|${g.installed_rom ? 1 : 0}`;
    const changed = sig(prev) !== sig(next);
    state.games[idx] = next;
    if (changed) {
      state._gamesCardSyncNeeded = true;
      _markViewsDirty("dashboard", "recap");
    }
  }
}

/* --- Dashboard --- */
window.selectDashPlatform = (plat) => {
  const next = state.dashSelectedPlatform === plat ? "" : (plat || "");
  state.dashSelectedPlatform = next;
  renderDashboardOverview();
};

window.focusDashRightTab = (tab) => {
  state.dashRightTab = tab || "top";
  $$("#dashRightTabToggle .seg-btn").forEach((x) => {
    x.classList.toggle("active", (x.dataset.tab || "top") === state.dashRightTab);
  });
  renderDashboardOverview();
  const panel = $("#dashTopGamesPanel");
  if (panel) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
};

window.jumpToGamesByPlatform = (plat, sub = "") => {
  const sel = $("#gameFilterPlatform");
  if (sel) sel.value = plat || "";
  state.libFilterSubPlatform = (plat === "模拟器" || _MODERN_SUB_PRESETS[plat]) ? (sub || "") : "";
  const stSel = $("#gameFilterStatus");
  if (stSel) stSel.value = "";
  const qEl = $("#gameSearch");
  if (qEl) qEl.value = "";
  state.gamesPage = 1;
  state._gamesCardSyncNeeded = true;
  if (window.gcRefreshPrettySelects) window.gcRefreshPrettySelects();
  switchView("games", { resetScroll: true });
};

window.jumpToGamesByStatus = (statusVal) => {
  const stSel = $("#gameFilterStatus");
  if (stSel) stSel.value = statusVal || "";
  const pSel = $("#gameFilterPlatform");
  if (pSel) pSel.value = state.dashSelectedPlatform || "";
  state.libFilterSubPlatform = "";
  state.gamesPage = 1;
  state._gamesCardSyncNeeded = true;
  if (window.gcRefreshPrettySelects) window.gcRefreshPrettySelects();
  switchView("games", { resetScroll: true });
};

function _computeDashPlatformStats(visGames) {
  const byPlat = new Map();
  const subByPlat = new Map();
  let totalSecAll = 0;

  for (const g of visGames) {
    const bd = _getGameBreakdown(g);
    const seenPlatOnGame = new Set();
    const seenPlayedPlatOnGame = new Set();
    for (const b of bd) {
      const p = b.platform || "Windows";
      const sec = Math.max(0, Number(b.seconds || 0));
      totalSecAll += sec;
      let cur = byPlat.get(p);
      if (!cur) {
        cur = { platform: p, seconds: 0, games: 0, playedGames: 0 };
        byPlat.set(p, cur);
      }
      cur.seconds += sec;
      if (!seenPlatOnGame.has(p)) {
        seenPlatOnGame.add(p);
        cur.games += 1;
      }
      if (sec > 0 && !seenPlayedPlatOnGame.has(p)) {
        seenPlayedPlatOnGame.add(p);
        cur.playedGames += 1;
      }
      if ((p === "模拟器" || _MODERN_SUB_PRESETS[p]) && b.sub_platform) {
        let pSubs = subByPlat.get(p);
        if (!pSubs) { pSubs = new Map(); subByPlat.set(p, pSubs); }
        const sc = pSubs.get(b.sub_platform) || { sub: b.sub_platform, seconds: 0, games: 0 };
        sc.seconds += sec;
        sc.games += 1;
        pSubs.set(b.sub_platform, sc);
      }
    }
  }

  const platRows = Array.from(byPlat.values());
  const subRowsByPlat = new Map();
  for (const [p, m] of subByPlat.entries()) {
    subRowsByPlat.set(p, Array.from(m.values()).sort((a, b) => (b.seconds - a.seconds) || (b.games - a.games)));
  }
  return { platRows, subRowsByPlat, totalSecAll };
}

function renderDashboardOverview() {
  const hideDemos = shouldHideDemoGames();
  const visGames = (state.games || []).filter((g) => !hideDemos || !isDemoOrTrialGame(g.name));
  const sessions = state.dashSessions || [];

  const { platRows, subRowsByPlat, totalSecAll } = _computeDashPlatformStats(visGames);
  const byHoursDesc = [...platRows].sort((a, b) => (b.seconds - a.seconds) || (b.games - a.games));
  const selPlat = state.dashSelectedPlatform || "";

  // Scope top 4 KPI cards dynamically when user clicks a specific platform!
  const scopedGames = selPlat
    ? visGames.filter((g) => _getGameBreakdown(g).some((b) => b.platform === selPlat))
    : visGames;
  const scopedGameIds = new Set(scopedGames.map((g) => g.id));
  const scopedSessions = selPlat ? sessions.filter((s) => scopedGameIds.has(s.game_id)) : sessions;
  const selPlatStat = selPlat ? platRows.find((p) => p.platform === selPlat) : null;
  const kpiSec = selPlat ? (selPlatStat ? selPlatStat.seconds : 0) : totalSecAll;
  const kpiSharePct = selPlat && totalSecAll > 0 ? ((kpiSec / totalSecAll) * 100).toFixed(1) : "100.0";

  const recSec = scopedGames.reduce((a, g) => a + Number(g.recorded_seconds || 0), 0);
  const totalShots = scopedGames.reduce((a, g) => a + Number(g.screenshot_count || 0), 0);
  const totalHL = scopedGames.reduce((a, g) => a + Number(g.highlight_count || 0), 0);
  const totalReviews = scopedGames.reduce((a, g) => a + Number(g.review_count || 0), 0);
  const totalAchUnlocked = scopedGames.reduce((a, g) => a + Number(g.achievements_unlocked || 0), 0);
  const totalAchAll = scopedGames.reduce((a, g) => a + Number(g.achievements_total || 0), 0);
  const totalRareAch = scopedGames.reduce((a, g) => a + Number(g.rare_achievements || 0), 0);
  const completed = scopedGames.filter((g) => g.status === "completed" || g.status === "perfect").length;
  const perfect = scopedGames.filter((g) => g.status === "perfect").length;
  const playing = scopedGames.filter((g) => g.status === "playing").length;
  const activePlatCount = platRows.filter((p) => p.seconds > 0).length || platRows.length;
  const videoSessCnt = scopedSessions.filter((s) => Boolean((s.videos && s.videos.length) || s.video_path)).length;

  const top3PlatsTxt = byHoursDesc
    .filter((p) => p.seconds >= 360)
    .slice(0, 3)
    .map((p) => `${getPlatformMeta(p.platform).short} ${fmtHours(p.seconds)}h`)
    .join(" · ");
  const kpiTimeLabel = selPlat
    ? `${esc(selPlat)} 累计时长 <button type="button" class="kpi-reset-chip" onclick="event.stopPropagation();selectDashPlatform('')" title="点击恢复全平台总览">× 返回全平台</button>`
    : "全平台累计时长";
  const kpiTimeSub = selPlat
    ? `占全平台 ${kpiSharePct}%（总计 ${fmtHours(totalSecAll)}h · 本机实录 ${fmtHours(recSec)}h）`
    : (top3PlatsTxt
      ? `${top3PlatsTxt}（跨 ${activePlatCount} 平台 · 本机实录 ${fmtHours(recSec)}h）`
      : `跨 ${visGames.length} 款游戏（本机实录 ${fmtHours(recSec)}h）`);

  $("#dashKpis").innerHTML = `
    <div class="kpi-card ${selPlat ? "kpi-scoped" : ""}">
      <div class="kpi-val">${fmtHours(kpiSec)}h</div>
      <div class="kpi-label">${kpiTimeLabel}</div>
      <div class="kpi-sub">${esc(kpiTimeSub)}</div>
    </div>
    <div class="kpi-card kpi-clickable ${selPlat ? "kpi-scoped" : ""}" onclick="${selPlat ? `jumpToGamesByPlatform('${escJsStr(selPlat)}')` : "switchView('games')"}" title="点击进入游戏库">
      <div class="kpi-val">${scopedGames.length.toLocaleString()}</div>
      <div class="kpi-label">${selPlat ? `${esc(selPlat)} 收录游戏` : "游戏库收录"}</div>
      <div class="kpi-sub">在玩 ${playing} · 通关/白金 ${completed}${perfect ? `（🏆${perfect}）` : ""}</div>
    </div>
    <div class="kpi-card ${selPlat ? "kpi-scoped" : ""}">
      <div class="kpi-val">${totalShots.toLocaleString()}</div>
      <div class="kpi-label">${selPlat ? `${esc(selPlat)} 记录画面` : "已记录游戏画面"}</div>
      <div class="kpi-sub">${scopedSessions.length} 次历程${videoSessCnt ? ` · ${videoSessCnt} 段录像` : ""}${totalHL ? ` · ★ ${totalHL} 高光` : ""}</div>
    </div>
    <div class="kpi-card kpi-clickable ${selPlat ? "kpi-scoped" : ""}" onclick="${totalAchUnlocked > 0 ? "openGlobalAchievementsModal()" : "switchView('reviews')"}" title="${totalAchUnlocked > 0 ? "点击打开成就 / 奖杯总览浏览器" : "点击查看评测文集"}">
      <div class="kpi-val">${totalAchUnlocked > 0 ? `🏆 ${totalAchUnlocked.toLocaleString()}` : totalReviews}</div>
      <div class="kpi-label">${totalAchUnlocked > 0 ? (selPlat ? `${esc(selPlat)} 成就 / 奖杯` : "已解锁成就 / 奖杯") : "AI 评测小作文"}</div>
      <div class="kpi-sub">${totalAchUnlocked > 0 ? `共 ${totalAchAll.toLocaleString()} 项${totalRareAch ? ` · 稀有 ${totalRareAch}` : ""} · <span class="kpi-inline-link" onclick="event.stopPropagation();switchView('reviews')" title="点击进入评测文集">评测 ${totalReviews} 篇 →</span>` : "随时把历程沉淀成深度文章"}</div>
    </div>
  `;

  // --- Left Bento Panel: Per-Platform Playtime Distribution ---
  if (selPlat && !platRows.some((p) => p.platform === selPlat)) {
    state.dashSelectedPlatform = "";
  }
  const activePlat = state.dashSelectedPlatform || "";
  const sortByCount = state.dashPlatSort === "count";
  const sortedPlats = [...platRows].sort((a, b) =>
    sortByCount
      ? ((b.games - a.games) || (b.seconds - a.seconds))
      : ((b.seconds - a.seconds) || (b.games - a.games))
  );
  const stackBase = sortByCount
    ? sortedPlats.reduce((acc, x) => acc + x.games, 0)
    : totalSecAll;
  const maxVal = sortedPlats.length
    ? Math.max(1, ...sortedPlats.map((x) => (sortByCount ? x.games : x.seconds)))
    : 1;

  const stackEl = $("#dashPlatStackbar");
  if (stackEl) {
    const segs = sortedPlats
      .filter((p) => (sortByCount ? p.games : p.seconds) > 0)
      .map((p) => {
        const val = sortByCount ? p.games : p.seconds;
        const pct = stackBase > 0 ? (val / stackBase) * 100 : 0;
        const meta = getPlatformMeta(p.platform);
        const isAct = activePlat === p.platform;
        const isDim = Boolean(activePlat) && !isAct;
        const tip = `${p.platform}：${fmtHours(p.seconds)}h（${totalSecAll > 0 ? ((p.seconds / totalSecAll) * 100).toFixed(1) : "0.0"}%）· 共 ${p.games} 款（已玩 ${p.playedGames} 款）· 点击筛选`;
        return `<div class="dash-stack-seg${isAct ? " active" : ""}${isDim ? " dim" : ""}" style="width:${Math.max(1.2, pct).toFixed(2)}%;background:${meta.color}" title="${esc(tip)}" onclick="selectDashPlatform('${escJsStr(p.platform)}')"></div>`;
      })
      .join("");
    stackEl.innerHTML = segs || `<div class="muted" style="padding:4px 0">暂无平台游玩数据</div>`;
  }

  const listEl = $("#dashPlatList");
  if (listEl) {
    if (!sortedPlats.length) {
      listEl.innerHTML = `<div class="empty-state">暂未收录任何平台游戏</div>`;
    } else {
      listEl.innerHTML = sortedPlats.map((p) => {
        const meta = getPlatformMeta(p.platform);
        const hrs = fmtHours(p.seconds);
        const pctShare = totalSecAll > 0 ? ((p.seconds / totalSecAll) * 100) : 0;
        const barPct = Math.max(p.seconds > 0 || (sortByCount && p.games > 0) ? 3 : 0, ((sortByCount ? p.games : p.seconds) / maxVal) * 100);
        const isAct = activePlat === p.platform;
        const isDim = Boolean(activePlat) && !isAct;
        return `
          <div class="dash-plat-row${isAct ? " active" : ""}${isDim ? " dim" : ""}" onclick="selectDashPlatform('${escJsStr(p.platform)}')" title="点击筛选「${esc(p.platform)}」独立时长榜单（共 ${p.games} 款 · 已玩 ${p.playedGames} 款）">
            <div class="dash-plat-left">
              <span class="dash-plat-ico" style="--plat-c:${meta.color}">${meta.svg}</span>
              <span class="dash-plat-name">${esc(p.platform)}</span>
            </div>
            <div class="dash-plat-bar-wrap">
              <div class="dash-plat-bar-fill" style="width:${barPct.toFixed(1)}%;background:${meta.color}"></div>
            </div>
            <div class="dash-plat-nums">
              <strong class="dash-plat-hrs">${hrs}h</strong>
              <span class="dash-plat-pct">${pctShare >= 0.1 ? `${pctShare.toFixed(1)}%` : (p.seconds > 0 ? "<0.1%" : "0%")}</span>
              <span class="dash-plat-cnt">${p.games}款</span>
            </div>
            <button type="button" class="dash-plat-go" onclick="event.stopPropagation();jumpToGamesByPlatform('${escJsStr(p.platform)}')" title="在游戏库中查看 ${esc(p.platform)}">→</button>
          </div>
        `;
      }).join("");
    }
  }

  const emuRowEl = $("#dashEmuSubrow");
  if (emuRowEl) {
    const activeSubs = activePlat ? (subRowsByPlat.get(activePlat) || []) : [];
    if (activeSubs.length) {
      const subLbl = activePlat === "模拟器" ? "模拟器子机种：" : `${activePlat} 细分机型：`;
      emuRowEl.style.display = "flex";
      emuRowEl.innerHTML = `<span class="muted" style="font-size:11.5px;margin-right:4px">${esc(subLbl)}</span>` + activeSubs.slice(0, 12).map((s) =>
        `<button type="button" class="emu-sub-pill" style="padding:3px 9px;font-size:11px" onclick="jumpToGamesByPlatform('${escJsStr(activePlat)}','${escJsStr(s.sub)}')">${esc(s.sub)} <span class="sub-cnt">${s.seconds > 0 ? `${fmtHours(s.seconds)}h · ` : ""}${s.games}款</span></button>`
      ).join("");
    } else {
      emuRowEl.style.display = "none";
    }
  }

  // --- Right Bento Panel: Top Games / Recent Active / Collection Profile (Cross-Filtered by activePlat!) ---
  const rightTitleEl = $("#dashRightTitle");
  const rightBadgeEl = $("#dashRightFilterBadge");
  const rightSubEl = $("#dashRightSub");
  const rightBodyEl = $("#dashRightBody");
  if (!rightBodyEl) return;

  // Build scoped game items with STRICT independent playtime when activePlat is chosen
  const scopedItems = [];
  for (const g of visGames) {
    const bd = _getGameBreakdown(g);
    if (activePlat) {
      const matched = bd.filter((b) => b.platform === activePlat);
      if (!matched.length) continue;
      const platSec = matched.reduce((acc, b) => acc + b.seconds, 0);
      const matchedEd = (g.editions || []).find((e) => e.platform === activePlat);
      scopedItems.push({
        game: g,
        seconds: platSec,
        breakdown: bd,
        lastPlayed: (matchedEd && matchedEd.last_played) || g.last_played_at || "",
        status: (matchedEd && matchedEd.status) || g.status,
      });
    } else {
      scopedItems.push({
        game: g,
        seconds: Number(g.total_seconds || 0),
        breakdown: bd,
        lastPlayed: g.last_played_at || "",
        status: g.status,
      });
    }
  }

  if (rightBadgeEl) {
    if (activePlat) {
      const pm = getPlatformMeta(activePlat);
      rightBadgeEl.innerHTML = `
        <span class="plat-ico-pill active clickable" style="--plat-c:${pm.color}" onclick="selectDashPlatform('')" title="点击取消筛选，回到全平台视图">${pm.svg}<span>${esc(activePlat)}</span><span style="opacity:0.75;margin-left:2px">×</span></span>
        <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 8px;font-size:11px" onclick="jumpToGamesByPlatform('${escJsStr(activePlat)}')">进入游戏库 →</button>
      `;
    } else {
      rightBadgeEl.innerHTML = "";
    }
  }

  const tab = state.dashRightTab || "top";
  if (tab === "top") {
    if (rightTitleEl) rightTitleEl.textContent = activePlat ? `🏆 ${activePlat} 时长 TOP 榜` : "🏆 全平台时长风云榜";
    if (rightSubEl) rightSubEl.textContent = activePlat ? `仅统计 ${activePlat} 独立时长 · 点击直达游戏详情` : "跨平台独立时长合并排行 · 点击游戏直达详情";
    const ranked = [...scopedItems].filter((x) => x.seconds > 0).sort((a, b) => b.seconds - a.seconds).slice(0, 8);
    if (!ranked.length) {
      rightBodyEl.innerHTML = `<div class="empty-state">${activePlat ? `${esc(activePlat)} 暂无大于 0h 的游玩记录` : "暂无游玩时长记录，启动游戏或同步平台数据后即可展示排行榜"}</div>`;
    } else {
      const topMax = Math.max(1, ranked[0].seconds);
      rightBodyEl.innerHTML = `<div class="dash-rank-list">${ranked.map((it, idx) => {
        const g = it.game;
        const cov = resolveGameCoverUrl(g, null, 240, activePlat);
        const covHtml = cov ? `<img src="${esc(cov)}" loading="lazy" decoding="async" alt="" />` : `<span>${esc(g.name.slice(0, 2))}</span>`;
        const barW = Math.max(4, (it.seconds / topMax) * 100);
        const rankCls = idx === 0 ? "r1" : idx === 1 ? "r2" : idx === 2 ? "r3" : "";
        const platStrip = renderPlatformStripHtml(it.breakdown, { compact: true, activePlatform: activePlat });
        return `
          <div class="dash-rank-row" onclick="openGameDetail(${g.id})">
            <span class="dash-rank-num ${rankCls}">${idx + 1}</span>
            <div class="dash-rank-cov">${covHtml}</div>
            <div class="dash-rank-info">
              <div class="dash-rank-top">
                <span class="dash-rank-name" title="${esc(g.name)}">${esc(g.name)}</span>
                <strong class="dash-rank-hrs">${fmtHours(it.seconds)}h</strong>
              </div>
              <div class="dash-rank-sub">
                ${platStrip}
                <div class="dash-rank-bar"><div class="dash-rank-bar-fill" style="width:${barW.toFixed(1)}%"></div></div>
              </div>
            </div>
          </div>
        `;
      }).join("")}</div>`;
    }
  } else if (tab === "recent") {
    if (rightTitleEl) rightTitleEl.textContent = activePlat ? `🕒 ${activePlat} 最近活跃` : "🕒 全平台最近活跃";
    if (rightSubEl) rightSubEl.textContent = "按最近游玩时间倒序 · 涵盖实录与云端同步记录";
    const recent = [...scopedItems]
      .filter((x) => Boolean(x.lastPlayed) && (x.seconds >= 60 || Number(x.game.session_count || 0) > 0))
      .sort((a, b) => (b.lastPlayed || "").localeCompare(a.lastPlayed || ""))
      .slice(0, 8);
    if (!recent.length) {
      rightBodyEl.innerHTML = `<div class="empty-state">暂无近期游玩时间记录</div>`;
    } else {
      rightBodyEl.innerHTML = `<div class="dash-rank-list">${recent.map((it) => {
        const g = it.game;
        const cov = resolveGameCoverUrl(g, null, 240, activePlat);
        const covHtml = cov ? `<img src="${esc(cov)}" loading="lazy" decoding="async" alt="" />` : `<span>${esc(g.name.slice(0, 2))}</span>`;
        const platStrip = renderPlatformStripHtml(it.breakdown, { compact: true, activePlatform: activePlat });
        const dTxt = (it.lastPlayed || "").slice(0, 10);
        return `
          <div class="dash-rank-row" onclick="openGameDetail(${g.id})">
            <div class="dash-rank-cov">${covHtml}</div>
            <div class="dash-rank-info">
              <div class="dash-rank-top">
                <span class="dash-rank-name" title="${esc(g.name)}">${esc(g.name)}</span>
                <span class="muted" style="font-variant-numeric:tabular-nums;flex-shrink:0">${esc(dTxt)}</span>
              </div>
              <div class="dash-rank-sub">
                ${platStrip}
                <span class="muted" style="margin-left:auto;font-variant-numeric:tabular-nums">⏱ ${fmtHours(it.seconds)}h</span>
              </div>
            </div>
          </div>
        `;
      }).join("")}</div>`;
    }
  } else {
    if (rightTitleEl) rightTitleEl.textContent = activePlat ? `🏅 ${activePlat} 收藏与游玩画像` : "🏅 全库收藏与游玩画像";
    if (rightSubEl) rightSubEl.textContent = "游玩状态分布 · 成就完成度 · 偏爱游戏类型";
    const stLabels = state.presets.status_labels || { playing: "在玩", completed: "已通关", perfect: "全成就 / 白金", wishlist: "计划玩", dropped: "搁置 / 弃坑" };
    const stOrder = ["playing", "completed", "perfect", "wishlist", "dropped"];
    const stCounts = {};
    let scAchU = 0, scAchT = 0, scRare = 0, scMulti = 0;
    const genreMap = new Map();
    for (const it of scopedItems) {
      stCounts[it.status] = (stCounts[it.status] || 0) + 1;
      scAchU += Number(it.game.achievements_unlocked || 0);
      scAchT += Number(it.game.achievements_total || 0);
      scRare += Number(it.game.rare_achievements || 0);
      if (it.breakdown.length > 1) scMulti += 1;
      for (const gn of (it.game.genres || [])) {
        const cur = genreMap.get(gn) || { genre: gn, seconds: 0, games: 0 };
        cur.seconds += it.seconds;
        cur.games += 1;
        genreMap.set(gn, cur);
      }
    }
    const topGenres = Array.from(genreMap.values()).sort((a, b) => (b.seconds - a.seconds) || (b.games - a.games)).slice(0, 8);
    const achRate = scAchT > 0 ? ((scAchU / scAchT) * 100).toFixed(1) : "0.0";
    const stColors = { playing: "var(--accent)", completed: "var(--cyan)", perfect: "var(--gold)", wishlist: "#94a3b8", dropped: "#ef4444" };
    const totalScope = Math.max(1, scopedItems.length);

    rightBodyEl.innerHTML = `
      <div class="dash-profile-wrap">
        <div class="dash-prof-sec">
          <div class="dash-prof-label">游玩状态分布（共 ${scopedItems.length} 款 · 其中跨平台 ${scMulti} 款）</div>
          <div class="dash-status-grid">
            ${stOrder.map((k) => {
              const c = stCounts[k] || 0;
              const pct = ((c / totalScope) * 100).toFixed(0);
              return `
                <button type="button" class="dash-status-card" onclick="jumpToGamesByStatus('${k}')" title="点击在游戏库筛选「${esc(stLabels[k] || k)}」">
                  <span class="dash-st-dot" style="background:${stColors[k] || "var(--accent)"}"></span>
                  <div class="dash-st-meta">
                    <span class="dash-st-name">${esc(stLabels[k] || k)}</span>
                    <strong>${c} <span class="muted" style="font-weight:500">(${pct}%)</span></strong>
                  </div>
                </button>
              `;
            }).join("")}
          </div>
        </div>
        ${scAchT > 0 ? `
          <div class="dash-prof-sec">
            <div class="dash-prof-label">🏆 成就 / 奖杯完成率</div>
            <div class="dash-ach-box">
              <div class="dash-ach-nums">
                <strong>${scAchU.toLocaleString()}</strong> <span class="muted">/ ${scAchT.toLocaleString()} 项（${achRate}%）${scRare ? ` · ✨ 稀有成就 ${scRare} 项` : ""}</span>
              </div>
              <div class="dash-ach-bar"><div class="dash-ach-fill" style="width:${Math.min(100, Number(achRate))}%"></div></div>
            </div>
          </div>
        ` : ""}
        <div class="dash-prof-sec">
          <div class="dash-prof-label">🎯 最爱游玩类型 TOP</div>
          ${topGenres.length ? `
            <div class="dash-genre-pills">
              ${topGenres.map((gn) => `
                <span class="dash-genre-pill">
                  <span>${esc(gn.genre)}</span>
                  <strong>${fmtHours(gn.seconds)}h</strong>
                  <span class="muted">${gn.games}款</span>
                </span>
              `).join("")}
            </div>
          ` : `<div class="muted">同步 Steam / 平台元数据后将自动展示类型分布</div>`}
        </div>
      </div>
    `;
  }
}

async function loadDashboard() {
  const reqSeq = (state._dashReqSeq = (state._dashReqSeq || 0) + 1);
  try {
    const [games, sessions] = await Promise.all([
      api("/api/games"),
      api("/api/sessions?limit=1000"),
    ]);
    if (reqSeq !== state._dashReqSeq) return;
    state.games = games;
    state.dashSessions = sessions;

    renderDashboardOverview();
    if (window.gcAnimateKpis) window.gcAnimateKpis();
    if (window.renderDashShowcase) window.renderDashShowcase();
    renderHeatmap(Number($("#heatmapYear").value || new Date().getFullYear()));
    renderDashboardSessions();
    if (!state._viewLoadedAt) state._viewLoadedAt = {};
    if (!state._viewDirty) state._viewDirty = {};
    state._viewLoadedAt.dashboard = Date.now();
    state._viewDirty.dashboard = false;
  } catch (e) {
    if (reqSeq !== state._dashReqSeq) return;
    toast("加载总览失败：" + e.message, true);
  }
}

function renderFilmstripHtml(innerHtml, stripId = "") {
  const idAttr = stripId ? `id="${stripId}"` : "";
  return `
    <div class="filmstrip-wrap">
      <button type="button" class="fs-nav-btn prev" onclick="scrollFilmstrip(this, -1)" aria-label="向左滚动">‹</button>
      <div class="filmstrip" ${idAttr} onscroll="updateFilmstripNav(this)">${innerHtml}</div>
      <button type="button" class="fs-nav-btn next" onclick="scrollFilmstrip(this, 1)" aria-label="向右滚动">›</button>
    </div>
  `;
}

window.scrollFilmstrip = (btn, dir) => {
  const wrap = btn.closest(".filmstrip-wrap");
  const strip = wrap && wrap.querySelector(".filmstrip");
  if (!strip) return;
  const step = Math.max(320, Math.round(strip.clientWidth * 0.72));
  strip.scrollBy({ left: dir * step, behavior: "smooth" });
};

window.updateFilmstripNav = (strip) => {
  if (!strip) return;
  const wrap = strip.closest(".filmstrip-wrap");
  if (!wrap) return;
  const prev = wrap.querySelector(".fs-nav-btn.prev");
  const next = wrap.querySelector(".fs-nav-btn.next");
  const maxScroll = strip.scrollWidth - strip.clientWidth;
  if (prev) prev.classList.toggle("visible", strip.scrollLeft > 8);
  if (next) next.classList.toggle("visible", maxScroll > 8 && strip.scrollLeft < maxScroll - 8);
};

function _onFilmstripWheel(e) {
  const strip = e.currentTarget;
  if (!strip || strip.scrollWidth <= strip.clientWidth + 4) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault();
    strip.scrollLeft += e.deltaY * 1.15;
  }
}

function refreshAllFilmstrips(root = document) {
  requestAnimationFrame(() => {
    root.querySelectorAll(".filmstrip").forEach((s) => {
      if (!s.dataset.wheelBound) {
        s.dataset.wheelBound = "1";
        s.addEventListener("wheel", _onFilmstripWheel, { passive: false });
      }
      window.updateFilmstripNav(s);
    });
  });
}

function getGameCoverThumb(gameId, fallbackShot) {
  const g = state.games.find((x) => x.id === gameId);
  if (g) return resolveGameCoverUrl(g, fallbackShot);
  if (fallbackShot) return shotUrl(fallbackShot);
  return "";
}

function renderGroupDrawerContent(gid) {
  const grp = state.gameGroupsMap[gid];
  const toolbar = $(`#grp-toolbar-${gid}`);
  const childrenEl = $(`#grp-children-${gid}`);
  if (!grp || !childrenEl) return;

  const filter = state.groupFilters[gid] || "all";
  const limit = state.groupLimits[gid] || 8;
  const filtered = grp.sessions.filter((s) => {
    if (filter === "video") return Boolean((s.videos && s.videos.length) || s.video_path);
    if (filter === "ai") return s.ai_status === "done";
    return true;
  });

  if (toolbar) {
    toolbar.innerHTML = `
      <div class="gg-filter-pills">
        <button type="button" class="gg-fpill ${filter === "all" ? "active" : ""}" onclick="setGroupFilter(${gid}, 'all')">全部 (${grp.sessions.length})</button>
        ${grp.video_count ? `<button type="button" class="gg-fpill ${filter === "video" ? "active" : ""}" onclick="setGroupFilter(${gid}, 'video')">仅录像 (${grp.video_count})</button>` : ""}
        ${grp.ai_done_count ? `<button type="button" class="gg-fpill ${filter === "ai" ? "active" : ""}" onclick="setGroupFilter(${gid}, 'ai')">AI 已总结 (${grp.ai_done_count})</button>` : ""}
      </div>
      <div class="row-inline" style="gap:8px">
        <span class="muted">按时间倒序</span>
        <button type="button" class="btn btn-sm btn-ghost" onclick="toggleGameGroup(${gid})">收起</button>
      </div>
    `;
  }

  const visible = filtered.slice(0, limit);
  renderSessionCards(`#grp-children-${gid}`, visible, false);
  if (filtered.length > visible.length) {
    const rest = filtered.length - visible.length;
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "btn btn-sm btn-outline gg-load-more";
    moreBtn.textContent = `展开更多（还有 ${rest} 条历程）`;
    moreBtn.onclick = () => {
      state.groupLimits[gid] = limit + 12;
      renderGroupDrawerContent(gid);
    };
    childrenEl.appendChild(moreBtn);
  }
  refreshAllFilmstrips(childrenEl);
}

window.setGroupFilter = (gid, filter) => {
  state.groupFilters[gid] = filter;
  state.groupLimits[gid] = 8;
  renderGroupDrawerContent(gid);
};

function renderDashMergeBar() {
  const bar = $("#dashMergeBar");
  const btnMode = $("#btnDashMergeMode");
  if (!bar) return;
  bar.classList.toggle("open", state.dashMergeMode);
  if (btnMode) {
    btnMode.className = "gc-menu-item";
    btnMode.textContent = state.dashMergeMode ? "🔀 退出合并" : "🔀 合并重复游戏";
  }
  if (!state.dashMergeMode) return;

  const ids = Array.from(state.dashMergeSelected);
  const confirmBtn = $("#btnDashConfirmMerge");
  confirmBtn.disabled = ids.length < 2;
  confirmBtn.textContent = `合并已选 (${ids.length})`;
  $("#dashMergeHint").textContent = ids.length < 2
    ? "勾选左侧复选框选择至少 2 款要合并的游戏（可输入关键词跨库搜索）"
    : `已选 ${ids.length} 款游戏，点击右侧「合并已选」即可选择主保留条目并一键合并`;

  const chipsEl = $("#dashMergeChips");
  chipsEl.innerHTML = ids.map((gid) => {
    const g = state.gameGroupsMap[gid] || state.games.find((x) => x.id === gid);
    const name = g ? (g.game_name || g.name) : `#${gid}`;
    return `<span class="merge-chip"><span>${esc(name)}</span><button type="button" onclick="toggleDashMergeSelect(${gid})" title="取消勾选">×</button></span>`;
  }).join("");
}

window.toggleDashMergeSelect = (gid) => {
  if (state.dashMergeSelected.has(gid)) state.dashMergeSelected.delete(gid);
  else state.dashMergeSelected.add(gid);
  renderDashMergeBar();
  const card = document.querySelector(`.game-group-card[data-gid="${gid}"]`);
  if (card) {
    const sel = state.dashMergeSelected.has(gid);
    card.classList.toggle("merge-selected", sel);
    const chk = card.querySelector(".merge-chk");
    if (chk) chk.checked = sel;
  }
};

function setDashMergeMode(active) {
  state.dashMergeMode = active;
  if (!active) {
    state.dashMergeSelected.clear();
    state.dashMergeQuery = "";
    if ($("#dashMergeSearch")) $("#dashMergeSearch").value = "";
  } else if (state.dashGroupMode !== "grouped") {
    state.dashGroupMode = "grouped";
    $$("#dashGroupToggle .seg-btn").forEach((x) => x.classList.toggle("active", x.dataset.mode === "grouped"));
  }
  renderDashMergeBar();
  renderDashboardSessions();
  if (active && $("#dashMergeSearch")) setTimeout(() => $("#dashMergeSearch").focus(), 40);
}

function renderDashSessionsPagers(totalItems, pageSize, curPage, totalPages, unitLabel = "款游戏") {
  const topEl = $("#dashSessionsPagerTop");
  const botEl = $("#dashSessionsPagerBottom");
  if (!topEl && !botEl) return;
  if (!totalItems) {
    if (topEl) topEl.innerHTML = "";
    if (botEl) botEl.innerHTML = "";
    return;
  }
  const startN = (curPage - 1) * pageSize + 1;
  const endN = Math.min(totalItems, curPage * pageSize);
  const sizeOpts = [5, 10, 20, 50].map((n) => `<option value="${n}" ${n === pageSize ? "selected" : ""}>${n} / 页</option>`).join("");
  const buildHtml = (scrollToPanel) => `
    <span class="muted">共 <strong>${totalItems}</strong> ${unitLabel} · 显示第 ${startN}–${endN} 条（第 ${curPage}/${totalPages} 页）</span>
    <div class="row-inline" style="gap:6px;flex-wrap:wrap">
      <select class="input input-sm" style="width:94px" onchange="setDashSessionsPageSize(Number(this.value))" title="每页显示数量">${sizeOpts}</select>
      ${totalPages > 1 ? `
        <button type="button" class="btn btn-sm btn-ghost" ${curPage <= 1 ? "disabled" : ""} onclick="setDashSessionsPage(${curPage - 1}, ${scrollToPanel})">‹ 上一页</button>
        <span class="muted" style="padding:0 4px">${curPage} / ${totalPages}</span>
        <button type="button" class="btn btn-sm btn-ghost" ${curPage >= totalPages ? "disabled" : ""} onclick="setDashSessionsPage(${curPage + 1}, ${scrollToPanel})">下一页 ›</button>
      ` : ""}
    </div>
  `;
  if (topEl) topEl.innerHTML = buildHtml(false);
  if (botEl) botEl.innerHTML = totalPages > 1 ? buildHtml(true) : "";
}

window.setDashSessionsPage = (p, scrollToPanel = false) => {
  state.dashSessionsPage = Math.max(1, Number(p) || 1);
  renderDashboardSessions();
  if (scrollToPanel) {
    const panel = document.getElementById("dashSessionsPanel");
    if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
};

window.setDashSessionsPageSize = (ps) => {
  const n = Math.max(5, Math.min(50, Number(ps) || 10));
  state.dashSessionsPageSize = n;
  state.dashSessionsPage = 1;
  try { localStorage.setItem("gc_dash_sessions_ps", String(n)); } catch { }
  renderDashboardSessions();
};

function renderDashboardSessions() {
  const sessions = state.dashSessions || [];
  const pageSize = Math.max(5, Number(state.dashSessionsPageSize || 10));
  if (state.dashGroupMode === "flat") {
    if (state._dashObs) { state._dashObs.disconnect(); state._dashObs = null; }
    const total = sessions.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (state.dashSessionsPage > totalPages) state.dashSessionsPage = totalPages;
    if (state.dashSessionsPage < 1) state.dashSessionsPage = 1;
    const s0 = (state.dashSessionsPage - 1) * pageSize;
    renderDashSessionsPagers(total, pageSize, state.dashSessionsPage, totalPages, "条历程");
    renderSessionCards("#dashSessions", sessions.slice(s0, s0 + pageSize), true);
    refreshAllFilmstrips($("#dashSessions"));
    return;
  }
  const box = $("#dashSessions");
  if (!sessions.length && !state.dashMergeMode) {
    renderDashSessionsPagers(0, pageSize, 1, 1, "款游戏");
    box.innerHTML = `<div class="empty-state">暂无游玩记录。添加一款游戏并启动它，或点右上角「自动扫描平台截图」「扫描/解析录像」。</div>`;
    return;
  }

  // Group sessions by game_id, keeping most recently played game at top
  const groups = new Map();
  for (const s of sessions) {
    if (!groups.has(s.game_id)) {
      groups.set(s.game_id, {
        game_id: s.game_id,
        game_name: s.game_name || "未命名游戏",
        game_platform: s.game_platform || "",
        sessions: [],
        total_seconds: 0,
        total_shots: 0,
        video_count: 0,
        ai_done_count: 0,
        preview_shots: [],
      });
    }
    const g = groups.get(s.game_id);
    g.sessions.push(s);
    g.total_seconds += Number(s.duration_seconds || 0);
    const shs = s.screenshots || [];
    const sVids = Array.isArray(s.videos) && s.videos.length
      ? s.videos
      : (s.video_path ? [{ path: s.video_path, name: s.video_path.split(/[\\/]/).pop(), started_at: s.started_at, duration_seconds: s.duration_seconds }] : []);
    g.total_shots += shs.length;
    g.video_count += sVids.length;
    if (s.ai_status === "done") g.ai_done_count += 1;
    state.sessionShotsMap[s.id] = shs;
    state.sessionVideosMap[s.id] = sVids;
    state.sessionNoteMap[s.id] = s.user_note || "";
    state.sessionStartedMap[s.id] = s.started_at || "";
    if (g.preview_shots.length < 14) {
      if (sVids.length && shs.length) {
        sVids.forEach((vc, ci) => {
          if (g.preview_shots.length >= 14) return;
          const vkey = (vc.path || "").toLowerCase();
          const clipShots = shs.filter((x) => x.capture_type === "video" && (!x.video_path || x.video_path.toLowerCase() === vkey));
          const rep = clipShots[Math.min(1, Math.max(0, clipShots.length - 1))] || shs[0];
          if (rep) g.preview_shots.push({ sh: rep, sid: s.id, isVideo: true, dur: Number(vc.duration_seconds || s.duration_seconds || 0), clipIdx: ci });
        });
        for (const sh of shs) {
          if (g.preview_shots.length >= 14) break;
          if (sh.capture_type !== "video") g.preview_shots.push({ sh, sid: s.id, isVideo: false, dur: 0, clipIdx: 0 });
        }
      } else {
        for (const sh of shs) {
          if (g.preview_shots.length < 14) g.preview_shots.push({ sh, sid: s.id, isVideo: false, dur: 0, clipIdx: 0 });
        }
      }
    }
  }

  // In merge mode with search query, also include matching 0-session library games so users can merge into them!
  const q = state.dashMergeMode ? (state.dashMergeQuery || "").trim().toLowerCase() : "";
  const hideDemos = shouldHideDemoGames();
  let list = Array.from(groups.values()).filter((grp) => !hideDemos || !isDemoOrTrialGame(grp.game_name));
  if (q) {
    list = list.filter((grp) => `${grp.game_name} ${grp.game_platform}`.toLowerCase().includes(q));
    for (const lg of state.games) {
      if (groups.has(lg.id)) continue;
      if (hideDemos && isDemoOrTrialGame(lg.name)) continue;
      if (`${lg.name} ${lg.platform}`.toLowerCase().includes(q)) {
        list.push({
          game_id: lg.id,
          game_name: lg.name,
          game_platform: lg.platform || "",
          sessions: [],
          total_seconds: lg.total_seconds || 0,
          total_shots: lg.screenshot_count || 0,
          video_count: 0,
          ai_done_count: 0,
          preview_shots: [],
        });
      }
    }
  }

  state.gameGroupsMap = {};
  for (const grp of list) state.gameGroupsMap[grp.game_id] = grp;

  if (!list.length) {
    if (state._dashObs) { state._dashObs.disconnect(); state._dashObs = null; }
    renderDashSessionsPagers(0, pageSize, 1, 1, "款游戏");
    box.innerHTML = `<div class="empty-state">没有找到匹配「${esc(state.dashMergeQuery)}」的游戏</div>`;
    return;
  }

  const renderGroupCardHtml = (grp) => {
    const isExp = !state.dashMergeMode && Boolean(state.expandedGameGroups[grp.game_id]);
    const isSel = state.dashMergeMode && state.dashMergeSelected.has(grp.game_id);
    const latest = (grp.sessions[0]?.started_at || "").slice(0, 10);
    const earliest = (grp.sessions[grp.sessions.length - 1]?.started_at || "").slice(0, 10);
    const spanTxt = earliest && latest && earliest !== latest ? `${earliest} ~ ${latest}` : latest;
    const thumbs = grp.preview_shots.map((it) =>
      it.isVideo ? renderVideoPreviewThumbHtml(it.sh, it.sid, it.dur, it.clipIdx || 0) : renderShotThumbHtml(it.sh, it.sid)
    ).join("");
    const firstShot = grp.preview_shots[0]?.sh || null;
    const covSrc = getGameCoverThumb(grp.game_id, firstShot);
    const covHtml = covSrc
      ? `<img src="${esc(covSrc)}" loading="lazy" decoding="async" alt="" />`
      : `<span>${esc(grp.game_name.slice(0, 2))}</span>`;
    const headerClick = state.dashMergeMode
      ? `toggleDashMergeSelect(${grp.game_id})`
      : `toggleGameGroup(${grp.game_id})`;

    const ggGame = state.games.find((x) => x.id === grp.game_id);
    const ggPlatHtml = ggGame
      ? renderPlatformStripHtml(_getGameBreakdown(ggGame), { compact: true })
      : (grp.game_platform ? renderPlatformBadgeHtml({ platform: grp.game_platform, sub_platform: "" }, { compact: true }) : "");
    return `
      <div class="game-group-card ${isExp ? "expanded" : ""} ${isSel ? "merge-selected" : ""}" data-gid="${grp.game_id}">
        <div class="gg-header" onclick="${headerClick}">
          <div class="gg-left">
            ${state.dashMergeMode ? `
              <label class="gg-check-wrap" onclick="event.stopPropagation()">
                <input type="checkbox" class="merge-chk" ${isSel ? "checked" : ""} onchange="toggleDashMergeSelect(${grp.game_id})" />
              </label>
            ` : ""}
            <div class="gg-cover">${covHtml}</div>
            <div class="gg-info">
              <div class="gg-title-row">
                <a href="javascript:void(0)" class="gg-title" onclick="event.stopPropagation();${state.dashMergeMode ? `toggleDashMergeSelect(${grp.game_id})` : `openGameDetail(${grp.game_id})`}">${esc(grp.game_name)}</a>
                ${ggPlatHtml}
              </div>
              <div class="gg-stats">
                <span class="gg-stat-hi">${grp.sessions.length} 次历程</span>
                ${grp.video_count ? `<span class="gg-stat-dot">·</span><span class="gg-stat-cyan">${grp.video_count} 段录像</span>` : ""}
                ${grp.ai_done_count ? `<span class="gg-stat-dot">·</span><span class="gg-stat-gold">AI 总结 ${grp.ai_done_count}</span>` : ""}
                <span class="gg-stat-dot">·</span>
                <span>共 ${fmtHours(grp.total_seconds)}h</span>
                <span class="gg-stat-dot">·</span>
                <span>${grp.total_shots} 帧</span>
                ${spanTxt ? `<span class="gg-stat-dot">·</span><span>${spanTxt}</span>` : ""}
              </div>
            </div>
          </div>
          <div class="gg-actions" onclick="event.stopPropagation()">
            <button type="button" class="btn btn-sm btn-ghost" onclick="openGameDetail(${grp.game_id})">详情 / 评测</button>
            ${grp.sessions.length ? `
              <button type="button" class="gg-chevron-btn" onclick="toggleGameGroup(${grp.game_id})">
                <span class="gg-toggle-lbl">${isExp ? "收起" : `展开 ${grp.sessions.length} 条`}</span>
                <span class="gg-chevron-icon">▾</span>
              </button>
            ` : `<span class="muted">库中游戏</span>`}
          </div>
        </div>
        ${thumbs ? `<div class="gg-preview-strip">${renderFilmstripHtml(thumbs)}</div>` : ""}
        <div class="gg-drawer">
          <div class="gg-drawer-inner">
            <div class="gg-toolbar" id="grp-toolbar-${grp.game_id}"></div>
            <div class="game-group-children" id="grp-children-${grp.game_id}"></div>
          </div>
        </div>
      </div>
    `;
  };

  if (state._dashObs) { state._dashObs.disconnect(); state._dashObs = null; }
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  if (state.dashSessionsPage > totalPages) state.dashSessionsPage = totalPages;
  if (state.dashSessionsPage < 1) state.dashSessionsPage = 1;
  const s0 = (state.dashSessionsPage - 1) * pageSize;
  const pageSlice = list.slice(s0, s0 + pageSize);
  renderDashSessionsPagers(list.length, pageSize, state.dashSessionsPage, totalPages, "款游戏");

  box.innerHTML = pageSlice.map(renderGroupCardHtml).join("");
  if (!state.dashMergeMode) {
    for (const grp of pageSlice) {
      if (state.expandedGameGroups[grp.game_id] && grp.sessions.length) {
        renderGroupDrawerContent(grp.game_id);
      }
    }
  }
  refreshAllFilmstrips(box);
}

window.toggleGameGroup = (gid) => {
  const next = !state.expandedGameGroups[gid];
  state.expandedGameGroups[gid] = next;
  const card = document.querySelector(`.game-group-card[data-gid="${gid}"]`);
  if (!card) {
    renderDashboardSessions();
    return;
  }
  const grp = state.gameGroupsMap[gid];
  if (next) {
    renderGroupDrawerContent(gid);
  } else {
    pauseAllPageVideos(card);
  }
  card.classList.toggle("expanded", next);
  const lbl = card.querySelector(".gg-toggle-lbl");
  if (lbl && grp) lbl.textContent = next ? "收起" : `展开 ${grp.sessions.length} 条`;
  refreshAllFilmstrips(card);
};

let _heatmapSeq = 0;
async function renderHeatmap(year) {
  const seq = ++_heatmapSeq;
  try {
    const data = await api(`/api/heatmap?year=${year}`);
    if (seq !== _heatmapSeq) return;
    const sel = $("#heatmapYear");
    if (sel && Array.isArray(data.years) && data.years.length) {
      const curVal = String(data.year);
      sel.innerHTML = data.years.map((y) => `<option value="${y}">${y} 年</option>`).join("");
      sel.value = curVal;
    }
    const start = new Date(year, 0, 1);
    const end = new Date(year, 11, 31);
    let cells = "";
    const pad = start.getDay();
    for (let i = 0; i < pad; i++) cells += `<div class="hm-cell hm-pad"></div>`;

    let curStreak = 0, maxStreak = 0, peakDay = "", peakSec = 0;
    const monthCols = [];
    let dayIdx = pad;
    let lastMonth = -1;

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const m = d.getMonth();
      if (m !== lastMonth) {
        monthCols.push({ col: Math.floor(dayIdx / 7), label: `${m + 1}月` });
        lastMonth = m;
      }
      const iso = `${d.getFullYear()}-${String(m + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const info = data.days[iso];
      let cls = "";
      let tip = `${iso} · 无记录`;
      if (info && info.seconds > 0) {
        curStreak += 1;
        if (curStreak > maxStreak) maxStreak = curStreak;
        if (info.seconds > peakSec) { peakSec = info.seconds; peakDay = iso; }
        const hrs = info.seconds / 3600;
        cls = hrs >= 4 ? "hm-l4" : hrs >= 2 ? "hm-l3" : hrs >= 0.7 ? "hm-l2" : "hm-l1";
        tip = `${iso} · ${hrs.toFixed(1)} 小时（${info.sessions} 次会话）`;
      } else {
        curStreak = 0;
      }
      cells += `<div class="hm-cell ${cls}" title="${esc(tip)}"></div>`;
      dayIdx += 1;
    }

    const totalCols = Math.ceil(dayIdx / 7);
    const streakTxt = maxStreak > 1 ? ` · 最长连续 ${maxStreak} 天` : "";
    const peakTxt = peakDay ? ` · 最肝单日 ${peakDay.slice(5)} (${(peakSec / 3600).toFixed(1)}h)` : "";
    $("#heatmapSummary").textContent = `${data.year} 年共活跃 ${data.active_days} 天 · 累计 ${data.total_hours} 小时${streakTxt}${peakTxt}`;

    const monthLabelsHtml = monthCols.map((mc) =>
      `<span class="hm-month-lbl" style="left:${mc.col * 16}px">${mc.label}</span>`
    ).join("");

    $("#heatmapWrap").innerHTML = `
      <div class="heatmap-inner" style="width:${totalCols * 16}px">
        <div class="hm-months">${monthLabelsHtml}</div>
        <div class="heatmap-grid">${cells}</div>
      </div>
    `;
  } catch { }
}

function renderShotThumbHtml(sh, sid) {
  state.shotMap[sh.id] = sh;
  return `
    <div class="shot-thumb ${sh.is_highlight ? "hl" : ""}" onclick="openLightboxById(${sh.id}, ${sid})">
      <img src="${esc(shotThumbUrl(sh, 360))}" loading="lazy" decoding="async" alt="" />
      ${sh.is_highlight ? `<span class="shot-tag">★ 高光</span>` : (sh.is_ai_picked ? `<span class="shot-tag">AI精选</span>` : "")}
      <span class="shot-time">${esc((sh.captured_at || "").slice(11, 16))}</span>
    </div>
  `;
}

function renderVideoPreviewThumbHtml(sh, sid, durSec, clipIdx = 0) {
  state.shotMap[sh.id] = sh;
  return `
    <div class="shot-thumb is-video-thumb" data-vsid="${sid}"
         onmouseenter="startHoverVideo(this, ${sid}, ${clipIdx})" onmouseleave="stopHoverVideo(this)"
         onclick="openVideoPlayer(${sid}, ${clipIdx})" title="悬停静音预览 · 点击大屏播放视频">
      <img src="${esc(shotThumbUrl(sh, 360))}" loading="lazy" decoding="async" alt="" />
      <span class="shot-vid-badge">▶ 录像</span>
      <span class="shot-play-pill">▶</span>
      <span class="shot-time">${fmtDuration(durSec)}</span>
    </div>
  `;
}

function renderVideoKeyframeThumbHtml(sh, sid, seekSec, clipIdx = 0, showClipNum = false) {
  state.shotMap[sh.id] = sh;
  const clipTag = showClipNum ? `#${clipIdx + 1} · ` : "";
  return `
    <div class="shot-thumb ${sh.is_highlight ? "hl" : ""}" onclick="playInlineVideo(${sid}, ${seekSec}, ${clipIdx})" title="点击跳转到片段 ${clipIdx + 1} 约 ${fmtDuration(seekSec)} 处播放">
      <img src="${esc(shotThumbUrl(sh, 360))}" loading="lazy" decoding="async" alt="" />
      <button type="button" class="shot-zoom-btn" onclick="event.stopPropagation();openLightboxById(${sh.id}, ${sid})" title="放大查看此帧原图">⤢</button>
      <span class="shot-time">▶ ${clipTag}${fmtDuration(seekSec)}</span>
    </div>
  `;
}

function resolveShotClipIdx(sh, videos) {
  if (!videos || !videos.length) return 0;
  const vp = (sh.video_path || "").toLowerCase();
  if (vp) {
    const found = videos.findIndex((v) => (v.path || "").toLowerCase() === vp);
    if (found >= 0) return found;
  }
  return 0;
}

function renderMixedShotThumbHtml(sh, sid, videos, idx, totalShots, fallbackDur) {
  if (videos && videos.length > 0 && sh.capture_type === "video") {
    const ci = resolveShotClipIdx(sh, videos);
    let seek = Math.round(Number(sh.video_offset || 0));
    if (seek === 0 && !sh.video_path && idx > 0 && fallbackDur > 0) {
      seek = Math.round((idx / Math.max(1, totalShots)) * fallbackDur);
    }
    return renderVideoKeyframeThumbHtml(sh, sid, seek, ci, videos.length > 1);
  }
  return renderShotThumbHtml(sh, sid);
}

const _hoverVidTimers = new WeakMap();
window.startHoverVideo = (el, sid, clipIdx = 0) => {
  // Don't start muted hover preview if user is actively watching a real video on the page
  const activeRealVid = Array.from(document.querySelectorAll("video:not(.hover-vid)")).some((v) => !v.paused);
  if (activeRealVid) return;
  const prev = _hoverVidTimers.get(el);
  if (prev) clearTimeout(prev);
  const tid = setTimeout(() => {
    if (!el.matches(":hover") || el.querySelector("video.hover-vid")) return;
    const v = document.createElement("video");
    v.className = "hover-vid";
    v.src = `/api/media/video/${sid}?clip=${clipIdx}`;
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = "metadata";
    el.appendChild(v);
    v.play().catch(() => { });
  }, 200);
  _hoverVidTimers.set(el, tid);
};

window.stopHoverVideo = (el) => {
  const prev = _hoverVidTimers.get(el);
  if (prev) clearTimeout(prev);
  const v = el.querySelector("video.hover-vid");
  if (v) {
    v.pause();
    v.removeAttribute("src");
    v.load();
    v.remove();
  }
};

window.playInlineVideo = (sid, seekSec = 0, clipIdx = null) => {
  const targetClip = clipIdx != null ? Number(clipIdx) : Number(state.sessionActiveClip[sid] || 0);
  state.sessionActiveClip[sid] = targetClip;
  const clipsBar = $(`#iv-clips-${sid}`);
  if (clipsBar) {
    clipsBar.querySelectorAll(".iv-clip-pill").forEach((b, i) => b.classList.toggle("active", i === targetClip));
  }

  const stage = $(`#iv-stage-${sid}`);
  if (!stage) {
    openVideoPlayer(sid, targetClip);
    return;
  }
  let v = stage.querySelector("video");
  const needSwitch = !v || Number(v.dataset.clip ?? -1) !== targetClip;
  if (!v) {
    stage.innerHTML = "";
    stage.style.cursor = "default";
    v = document.createElement("video");
    v.controls = true;
    v.playsInline = true;
    v.preload = "auto";
    stage.appendChild(v);
  }
  if (needSwitch) {
    v.dataset.clip = String(targetClip);
    v.src = `/api/media/video/${sid}?clip=${targetClip}`;
    if (seekSec > 0) {
      v.addEventListener("loadedmetadata", () => {
        try { v.currentTime = Math.min(seekSec, Math.max(0, (v.duration || seekSec) - 0.5)); } catch { }
      }, { once: true });
    }
    v.play().catch(() => { });
  } else {
    if (seekSec >= 0) {
      try { v.currentTime = Math.min(seekSec, Math.max(0, (v.duration || seekSec) - 0.5)); } catch { }
    }
    v.play().catch(() => { });
  }
};

window.expandSessionShots = (sid) => {
  const shots = state.sessionShotsMap[sid] || [];
  const videos = state.sessionVideosMap[sid] || [];
  const strip = $(`#filmstrip-${sid}`);
  if (!strip) return;
  const card = strip.closest(".session-card");
  const dur = Number((card && card.dataset.dur) || 0);
  strip.innerHTML = shots.map((sh, i) => renderMixedShotThumbHtml(sh, sid, videos, i, shots.length, dur)).join("");
  window.updateFilmstripNav(strip);
};

function renderSessionCards(containerSel, sessions, showGameName = false) {
  const box = $(containerSel);
  if (!sessions.length) {
    box.innerHTML = `<div class="empty-state">暂无游玩记录。添加一款游戏并启动它，或在游戏详情页点击「手动开始记录 / 补录时长 / 解析本地录像」。</div>`;
    return;
  }
  box.innerHTML = sessions.map((s) => {
    const videos = Array.isArray(s.videos) && s.videos.length
      ? s.videos
      : (s.video_path ? [{ path: s.video_path, name: s.video_path.split(/[\\/]/).pop(), started_at: s.started_at, duration_seconds: s.duration_seconds }] : []);
    const isVid = videos.length > 0;
    const rawShots = s.screenshots || [];
    // Keep mixed video+screenshot sessions in clean chronological order along the timeline
    const shots = isVid
      ? [...rawShots].sort((a, b) => (a.captured_at || "").localeCompare(b.captured_at || "") || (a.id - b.id))
      : rawShots;
    state.sessionShotsMap[s.id] = shots;
    state.sessionVideosMap[s.id] = videos;
    state.sessionActiveClip[s.id] = 0;
    state.sessionNoteMap[s.id] = s.user_note || "";
    state.sessionStartedMap[s.id] = s.started_at || "";

    const durSec = Number(s.duration_seconds || 0);
    const firstClipDur = Number((videos[0] && videos[0].duration_seconds) || durSec);
    const imgOnlyCount = shots.filter((x) => x.capture_type !== "video").length;
    const previewLimit = 14;
    const thumbs = shots.slice(0, previewLimit).map((sh, idx) =>
      renderMixedShotThumbHtml(sh, s.id, videos, idx, shots.length, firstClipDur)
    ).join("")
      + (shots.length > previewLimit
        ? `<button class="btn btn-outline" style="flex-shrink:0;height:90px;min-width:110px" onclick="expandSessionShots(${s.id})">+ 全部 ${shots.length} 帧</button>`
        : "");

    const firstClipShots = isVid
      ? shots.filter((x) => x.capture_type === "video" && (!x.video_path || x.video_path.toLowerCase() === (videos[0].path || "").toLowerCase()))
      : [];
    const posterShot = firstClipShots[Math.min(1, Math.max(0, firstClipShots.length - 1))]
      || shots[Math.min(1, Math.max(0, shots.length - 1))]
      || null;

    const clipsBarHtml = videos.length > 1
      ? `<div class="iv-clips-bar" id="iv-clips-${s.id}">${videos.map((vc, ci) => {
        const t = (vc.started_at || "").slice(11, 16);
        const d = vc.duration_seconds ? fmtDuration(vc.duration_seconds) : "";
        return `<button type="button" class="iv-clip-pill ${ci === 0 ? "active" : ""}" onclick="playInlineVideo(${s.id}, 0, ${ci})" title="${esc(vc.name || "")}">▶ 片段 ${ci + 1}${t ? ` · ${t}` : ""}${d ? ` (${d})` : ""}</button>`;
      }).join("")}</div>`
      : "";

    const kfHeadText = imgOnlyCount > 0
      ? `混合时间轴（${imgOnlyCount} 张截图 + ${videos.length} 段录像帧 · 点录像帧跳转播放，点截图看大图）`
      : `关键帧时间轴（点击任意帧直接跳转播放，点 ⤢ 看原图）`;

    const mediaHtml = isVid
      ? `
        <div class="inline-video-layout">
          <div class="iv-left-col">
            <div class="inline-video-stage" id="iv-stage-${s.id}" onclick="playInlineVideo(${s.id}, 0, state.sessionActiveClip[${s.id}] || 0)">
              ${posterShot ? `<img class="iv-poster" src="${esc(shotThumbUrl(posterShot, 640))}" loading="lazy" decoding="async" alt="" />` : ""}
              <div class="iv-overlay">
                <div class="iv-play-circle">▶</div>
                <div class="iv-overlay-label">${videos.length > 1 ? `点击播放（共 ${videos.length} 段录像）` : "点击直接在页内播放"}</div>
              </div>
              <span class="iv-dur-pill">${fmtDuration(firstClipDur)}</span>
            </div>
            ${clipsBarHtml}
          </div>
          <div class="iv-keyframes-col">
            <div class="iv-kf-head">
              <span>${kfHeadText}</span>
              <span>${shots.length} 帧</span>
            </div>
            ${shots.length ? renderFilmstripHtml(thumbs, `filmstrip-${s.id}`) : `<div class="muted">暂无抽帧缩略图</div>`}
          </div>
        </div>
      `
      : (shots.length ? renderFilmstripHtml(thumbs, `filmstrip-${s.id}`) : "");

    const vidBadge = videos.length > 1
      ? `<span class="badge badge-cyan">${videos.length} 段录像</span>`
      : (videos.length === 1 ? `<span class="badge badge-cyan">录像</span>` : "");
    const mediaMetaText = isVid && imgOnlyCount > 0
      ? `${imgOnlyCount} 图 + ${videos.length} 录像 (${shots.length} 帧)`
      : `${shots.length} 帧`;

    const eventsArr = Array.isArray(s.ai_events) ? s.ai_events : [];
    const eventsHtml = eventsArr.length
      ? `<div class="event-list">${eventsArr.map((ev) => `<div><span class="event-time">${esc(ev.time || "•")}</span>${esc(ev.text || "")}</div>`).join("")}</div>`
      : "";

    const aiBadge = s.ai_status === "done"
      ? `<span class="badge badge-green">AI 已总结${s.ai_model ? ` · ${esc(s.ai_model)}` : ""}</span>`
      : s.ai_status === "running"
        ? `<span class="badge badge-cyan">AI 总结中...</span>`
        : s.ai_status === "error"
          ? `<span class="badge badge-danger" title="${esc(s.ai_error)}">AI 总结失败</span>`
          : ``;

    const hasAi = s.ai_status === "done" || s.ai_status === "error" || Boolean(s.ai_summary) || Boolean(s.ai_title);
    const sumBtnTxt = s.ai_status === "done" ? "↻ 重新总结" : "✦ AI 总结";
    const durMetaText = (durSec <= 0 && s.source === "folder") ? "单帧截图" : fmtDuration(s.duration_seconds);
    const rv = s.ai_review_data || {};
    const hasReview = s.ai_review_status === "done" && (rv.one_liner || (rv.mistakes || []).length);
    const reviewBtnHtml = s.is_esports
      ? `<button class="btn btn-sm ${hasReview ? "btn-outline" : "btn-accent"}" onclick="reviewSession(${s.id}, this)" title="自动从大厅匹配本局官方战绩（若已开大厅）并调用旗舰写作模型做教练式赛后复盘">${hasReview ? "↻ 重新复盘" : (s.ai_review_status === "running" ? "复盘中..." : "🎯 AI 复盘")}</button>`
      : "";
    const reviewHtml = hasReview ? renderMatchReviewHtml(s) : "";
    const matchStripHtml = (s.matches || []).length
      ? (s.matches || []).slice(0, 3).map((m) => {
          const me = m.me || {};
          const resCls = m.result === "Win" ? "win" : (m.result === "Lose" ? "lose" : "");
          const resTxt = m.result === "Win" ? "胜利" : (m.result === "Lose" ? "失败" : (m.result === "Remake" ? "重开" : "对局"));
          const mins = Math.max(1, (Number(m.duration_sec || 0) || 60) / 60);
          const csPerMin = me.cs != null ? (Number(me.cs) / mins).toFixed(1) : "";
          const dmgTxt = me.damage_to_champions ? ` · 伤害 ${(Number(me.damage_to_champions) / 1000).toFixed(1)}k${me.damage_share ? `(${me.damage_share}%)` : ""}` : "";
          const kpTxt = me.kill_participation ? ` · 参团 ${me.kill_participation}%` : "";
          const srcTag = m.source === "lcu+rofl" ? "LCU+ROFL" : (m.source === "lcu" ? "LCU" : (m.source === "rofl" ? "ROFL回放" : "2999实时"));
          const ksChip = (me.runes && me.runes.keystone) ? `<span class="badge" style="font-size:10px">${esc(me.runes.keystone)}</span>` : "";
          return `
            <div class="session-match-strip ${resCls}">
              <span class="mr-result ${resCls}">${resTxt}</span>
              <strong>${esc(me.champion || "英雄")}</strong>
              ${me.position ? `<span class="badge" style="font-size:10.5px">${esc(me.position)}</span>` : ""}
              ${ksChip}
              <span class="muted">${esc(m.game_mode || "")}</span>
              <span><strong>${me.kills ?? 0}/${me.deaths ?? 0}/${me.assists ?? 0}</strong></span>
              ${csPerMin ? `<span>补刀 ${me.cs} (${csPerMin}/分)</span>` : ""}
              ${dmgTxt ? `<span>${dmgTxt.slice(3)}</span>` : ""}
              ${kpTxt ? `<span>${kpTxt.slice(3)}</span>` : ""}
              ${me.ward_score ? `<span>视野 ${me.ward_score}</span>` : ""}
              <span class="badge badge-cyan" style="margin-left:auto;font-size:10px">${srcTag}</span>
            </div>`;
        }).join("")
      : "";
    const fallbackSessTitle = (() => {
      if (s.ai_title) return s.ai_title;
      const m0 = (s.matches || [])[0];
      if (m0 && m0.me && m0.me.champion) {
        const rLbl = m0.result === "Win" ? "胜利" : (m0.result === "Lose" ? "失败" : "对局");
        return `${rLbl} · ${m0.me.champion} (${m0.me.kills ?? 0}/${m0.me.deaths ?? 0}/${m0.me.assists ?? 0}) · ${m0.game_mode || "LOL"}`;
      }
      return isVid && !imgOnlyCount ? "录像游玩片段" : "游玩历程记录";
    })();

    return `
      <div class="session-card ${isVid ? "is-video" : ""}" data-sid="${s.id}" data-dur="${durSec}">
        <div class="session-head">
          <div class="session-meta-row">
            ${showGameName ? `<a href="javascript:void(0)" onclick="openGameDetail(${s.game_id})" style="color:var(--accent);font-weight:800;text-decoration:none">《${esc(s.game_name)}》</a>` : ""}
            ${vidBadge}
            <span class="session-title">${esc(fallbackSessTitle)}</span>
            <span class="muted" style="font-variant-numeric:tabular-nums">${esc((s.started_at || "").slice(0, 16))} · ${durMetaText} · ${mediaMetaText}</span>
            ${aiBadge}
          </div>
          <div class="session-actions">
            ${isVid ? `<button class="btn btn-sm btn-accent" onclick="openVideoPlayer(${s.id}, state.sessionActiveClip[${s.id}] || 0)">⛶ 剧场大屏</button>` : ""}
            ${reviewBtnHtml}
            <button class="btn btn-sm btn-outline" onclick="summarizeSession(${s.id}, this)">${sumBtnTxt}</button>
            ${hasAi ? `<button class="btn btn-sm btn-ghost" onclick="clearSessionAI(${s.id})" title="仅清空 AI 标题/总结/事件，保留全部截图和笔记">清空AI</button>` : ""}
            <button class="btn btn-sm btn-ghost" onclick="editSessionNoteById(${s.id})" title="修改游玩时间或添加个人笔记">时间/笔记</button>
            <button class="btn btn-sm btn-danger" onclick="deleteSession(${s.id})">删除</button>
          </div>
        </div>
        ${matchStripHtml}
        ${renderPerfPillsHtml(s.perf_stats, "📊 性能实测")}
        ${s.ai_summary && !hasReview ? `<div class="session-summary">${esc(s.ai_summary)}</div>` : ""}
        ${reviewHtml}
        ${eventsHtml}
        ${s.user_note ? `<div class="session-note-line"><span>✎</span><span>${esc(s.user_note)}</span></div>` : ""}
        ${mediaHtml}
      </div>
    `;
  }).join("");
  refreshAllFilmstrips(box);
}

window.summarizeSession = async (sid, btn) => {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "已入队...";
  try {
    const res = await api(`/api/sessions/${sid}/summarize?async_mode=true`, { method: "POST" });
    if (res.async && res.task) {
      if (attachSubmittedTask(res.task, false)) toast("已加入后台队列进行 AI 看图总结，可在右下角浮窗查看进度");
    } else {
      toast(`AI 总结完成！共分析 ${res.frames_sent} 帧`);
      if (typeof window.gcPlayArchiveStamp === "function") window.gcPlayArchiveStamp("历程总结已归档", "ARCHIVED");
      if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
      else loadDashboard();
    }
  } catch (e) {
    toast("AI 总结失败：" + e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
};

window.reviewSession = async (sid, btn) => {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "已入队...";
  try {
    const res = await api(`/api/sessions/${sid}/review?async_mode=true`, { method: "POST" });
    if (res.async && res.task) {
      if (attachSubmittedTask(res.task, false)) toast("已开始 AI 赛后复盘，完成后自动显示在该条历程下方");
    }
  } catch (e) {
    toast("AI 复盘失败：" + e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
};

function _mrShotToken(idStr, sid, validShotIds) {
  const num = Number(idStr);
  if (num > 0 && (validShotIds.has(num) || (state.shotMap && state.shotMap[num]))) {
    return `<button type="button" class="mr-shot-link" onclick="event.stopPropagation();openLightboxById(${num}, ${Number(sid) || "null"})" title="点击查看 #${num} 局内截图">#${num}</button>`;
  }
  return `<span class="mr-shot-tag">#${num}</span>`;
}

function _mrLinkShots(rawText, sid, validShotIds) {
  const escaped = esc(rawText || "");
  // Single-pass replacement; attach any immediate trailing CJK/ASCII punctuation to avoid orphaned '。' on a new line
  return escaped.replace(/\(\s*(#\d{1,8}(?:\s*[-–~,，、]\s*#?\d{1,8})*)\s*\)([。，、；！？.,;!?]?)|#(\d{1,8})([。，、；！？.,;!?]?)/g, (full, groupInner, groupPunct, singleId, singlePunct) => {
    if (groupInner) {
      const linked = groupInner.replace(/#(\d{1,8})/g, (__, idStr) => _mrShotToken(idStr, sid, validShotIds));
      return `<span class="mr-shot-group">(${linked})${groupPunct || ""}</span>`;
    }
    return singlePunct
      ? `<span class="mr-shot-group">${_mrShotToken(singleId, sid, validShotIds)}${singlePunct}</span>`
      : _mrShotToken(singleId, sid, validShotIds);
  });
}

function _mrFormatKda(kdaStr) {
  const raw = String(kdaStr || "").trim();
  const m = /^(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)$/.exec(raw);
  if (!m) return esc(raw);
  return `<span class="mr-kda"><span class="k">${m[1]}</span><span class="sep">/</span><span class="d">${m[2]}</span><span class="sep">/</span><span class="a">${m[3]}</span></span>`;
}

function _mrRenderTimeMeta(rawTime, sid, validShotIds) {
  const t = String(rawTime || "").trim();
  if (!t) return "";
  const shots = [];
  const label = t
    .replace(/\(\s*(?:#\d+(?:\s*[-–~,，、]\s*#?\d+)*)\s*\)/g, (grp) => {
      for (const sm of grp.matchAll(/#?(\d{1,8})/g)) shots.push(Number(sm[1]));
      return "";
    })
    .replace(/#(\d{1,8})/g, (_, idStr) => {
      shots.push(Number(idStr));
      return "";
    })
    .replace(/[\s,，、()（）]+$/g, "")
    .trim();
  const uniqShots = [...new Set(shots.filter((n) => n > 0))];
  const shotsHtml = uniqShots.map((num) => {
    if (validShotIds.has(num) || (state.shotMap && state.shotMap[num])) {
      return `<button type="button" class="mr-shot-link" onclick="event.stopPropagation();openLightboxById(${num}, ${Number(sid) || "null"})" title="点击查看 #${num} 局内截图">#${num}</button>`;
    }
    return `<span class="mr-shot-tag">#${num}</span>`;
  }).join("");
  const labelHtml = label ? `<span class="mr-time">${esc(label)}</span>` : "";
  return (labelHtml || shotsHtml) ? `<div class="mr-mistake-meta">${labelHtml}${shotsHtml}</div>` : "";
}

function _mrRenderActionItem(rawItem, idx, sid, validShotIds) {
  const txt = String(rawItem || "").trim();
  const numStr = String(idx + 1).padStart(2, "0");
  const colonIdx = (() => {
    const cn = txt.indexOf("：");
    const en = txt.indexOf(": ");
    if (cn > 0 && cn <= 24) return cn;
    if (en > 0 && en <= 28) return en;
    return -1;
  })();
  let contentHtml;
  if (colonIdx > 0) {
    const head = txt.slice(0, colonIdx).trim();
    const rest = txt.slice(colonIdx + (txt[colonIdx] === "：" ? 1 : 2)).trim();
    contentHtml = `<div class="mr-act-content"><strong class="mr-act-lead">${_mrLinkShots(head, sid, validShotIds)}</strong>${rest ? `<span class="mr-act-desc">${_mrLinkShots(rest, sid, validShotIds)}</span>` : ""}</div>`;
  } else {
    contentHtml = `<div class="mr-act-content"><span class="mr-act-desc">${_mrLinkShots(txt, sid, validShotIds)}</span></div>`;
  }
  return `<li class="mr-act-item"><span class="mr-act-num">${numStr}</span>${contentHtml}</li>`;
}

function renderMatchReviewHtml(s) {
  const rv = s.ai_review_data || {};
  const sid = Number(s.id) || 0;
  const validShotIds = new Set((state.sessionShotsMap[sid] || s.shots || []).map((sh) => Number(sh.id)).filter((n) => n > 0));
  const grade = rv.grade || "";
  const safeGradeCls = String(grade).replace(/[^A-Za-z0-9_-]/g, "");
  const resCls = /胜/.test(rv.result || "") ? "win" : (/败/.test(rv.result || "") ? "lose" : "");
  const phaseMeta = {
    early: { num: "01", label: "前期 · 对线", cls: "p-early" },
    mid: { num: "02", label: "中期 · 资源", cls: "p-mid" },
    teamfight: { num: "03", label: "团战 · 关键对拼", cls: "p-tf" },
    macro: { num: "04", label: "运营 · 决策", cls: "p-macro" },
  };
  const phases = Object.entries(rv.phases || {}).filter(([, v]) => v);
  const matchesHtml = (rv.matches || []).map((m) => {
    const mResCls = /胜/.test(m.result || "") ? "win" : (/败/.test(m.result || "") ? "lose" : "");
    return `
      <div class="mr-match ${mResCls}" title="${esc(m.note || "")}">
        <span class="mr-match-champ">${esc(m.champion || "?")}</span>
        ${m.role ? `<span class="mr-match-role">${esc(m.role)}</span>` : ""}
        ${m.kda ? _mrFormatKda(m.kda) : ""}
        ${m.result ? `<span class="mr-result ${mResCls}">${esc(m.result)}</span>` : ""}
        ${m.note ? `<span class="mr-match-note">${esc(m.note)}</span>` : ""}
      </div>`;
  }).join("");

  const strengths = rv.strengths || [];
  const mistakes = rv.mistakes || [];
  const actions = rv.action_items || [];
  const stackLeft = mistakes.length > 0 && (strengths.length > 0 || actions.length > 0);
  const hasAnyShotRef = validShotIds.size > 0;

  const strengthsHtml = strengths.length ? `
    <div class="mr-block good">
      <div class="mr-block-h">
        <span class="mr-block-dot good"></span>
        <span>做得好</span>
        <span class="mr-count">${strengths.length}</span>
      </div>
      <ul class="mr-good-list">
        ${strengths.map((x) => `<li class="mr-good-item"><span class="mr-good-mark">✓</span><span class="mr-good-text">${_mrLinkShots(x, sid, validShotIds)}</span></li>`).join("")}
      </ul>
    </div>` : "";

  const actionsHtml = actions.length ? `
    <div class="mr-block act">
      <div class="mr-block-h">
        <span class="mr-block-dot act"></span>
        <span>下一局重点改进</span>
        <span class="mr-count">${actions.length}</span>
      </div>
      <ol class="mr-act-list">
        ${actions.map((x, idx) => _mrRenderActionItem(x, idx, sid, validShotIds)).join("")}
      </ol>
    </div>` : "";

  const mistakesHtml = mistakes.length ? `
    <div class="mr-block bad">
      <div class="mr-block-h">
        <span class="mr-block-dot bad"></span>
        <span>问题与改法</span>
        <span class="mr-count">${mistakes.length}</span>
      </div>
      <div class="mr-mistake-list">
        ${mistakes.map((m) => `
          <div class="mr-mistake-item">
            ${_mrRenderTimeMeta(m.time, sid, validShotIds)}
            <div class="mr-issue">${_mrLinkShots(m.issue, sid, validShotIds)}</div>
            ${m.fix ? `<div class="mr-fix"><span class="mr-fix-tag">改法</span><span>${_mrLinkShots(m.fix, sid, validShotIds)}</span></div>` : ""}
          </div>`).join("")}
      </div>
    </div>` : "";

  return `
    <details class="match-review ${resCls}">
      <summary class="mr-head">
        ${grade ? `<span class="mr-grade g-${safeGradeCls}" title="本局综合评级 ${esc(grade)}">${esc(grade)}</span>` : ""}
        <div class="mr-head-main">
          <div class="mr-head-top">
            <span class="mr-title">赛后复盘</span>
            ${rv.result ? `<span class="mr-result ${resCls}">${esc(rv.result)}</span>` : ""}
            <span class="mr-src">${rv.has_match_data ? "含对局数据" : "基于截图"}</span>
          </div>
          ${rv.one_liner ? `<div class="mr-oneliner">${_mrLinkShots(rv.one_liner, sid, validShotIds)}</div>` : ""}
        </div>
      </summary>
      <div class="mr-body">
        ${matchesHtml ? `<div class="mr-matches">${matchesHtml}</div>` : ""}
        ${stackLeft ? `
          <div class="mr-cols has-both">
            <div class="mr-left-stack">${strengthsHtml}${actionsHtml}</div>
            ${mistakesHtml}
          </div>` : `
          ${strengthsHtml}${mistakesHtml}${actionsHtml}`}
        ${phases.length ? `
          <div class="mr-phases">
            ${phases.map(([k, v], idx) => {
              const pm = phaseMeta[k] || { num: String(idx + 1).padStart(2, "0"), label: k, cls: "p-early" };
              return `
                <div class="mr-phase ${pm.cls}">
                  <div class="mr-phase-h">
                    <span class="mr-phase-num">${esc(pm.num)}</span>
                    <strong>${esc(pm.label)}</strong>
                  </div>
                  <p class="mr-phase-body">${_mrLinkShots(v, sid, validShotIds)}</p>
                </div>`;
            }).join("")}
          </div>` : ""}
        <div class="mr-foot muted">
          <span class="mr-foot-tip">${hasAnyShotRef ? "点击 #编号 可直达对应局内截图" : ""}</span>
          <span class="mr-foot-meta">${esc((s.ai_review_at || "").slice(0, 16))}${s.ai_review_model ? ` · ${esc(s.ai_review_model)}` : ""}</span>
        </div>
      </div>
    </details>
  `;
}

window.editSessionNoteById = (sid) => {
  $("#noteSessionId").value = String(sid);
  $("#noteTextarea").value = state.sessionNoteMap[sid] || "";
  const rawStart = state.sessionStartedMap[sid] || "";
  $("#noteStartedAt").value = rawStart ? rawStart.replace(" ", "T").slice(0, 16) : "";
  openModal("noteModal");
  setTimeout(() => $("#noteTextarea").focus(), 40);
};

async function saveSessionNoteModal() {
  const sid = Number($("#noteSessionId").value);
  if (!sid) return;
  const note = $("#noteTextarea").value.trim();
  const dtVal = ($("#noteStartedAt").value || "").trim();
  const payload = { user_note: note };
  if (dtVal) {
    const norm = dtVal.replace("T", " ");
    payload.started_at = norm.length === 16 ? `${norm}:00` : norm;
  }
  try {
    await api(`/api/sessions/${sid}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    state.sessionNoteMap[sid] = note;
    if (payload.started_at) state.sessionStartedMap[sid] = payload.started_at;
    closeModal("noteModal");
    _markViewsDirty("dashboard", "games", "recap");
    toast("历程时间与笔记已保存");
    if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
    else loadDashboard();
  } catch (e) { toast(e.message, true); }
}

window.clearSessionAI = async (sid) => {
  const ok = await showConfirm("确定清空本次游玩的 AI 总结内容吗？不会删除截图、时长和你的个人笔记。", {
    title: "清空 AI 总结",
    okText: "确认清空",
    danger: false,
  });
  if (!ok) return;
  try {
    await api(`/api/sessions/${sid}/clear-ai`, { method: "POST" });
    _markViewsDirty("dashboard", "games", "recap");
    toast("已清空 AI 总结，可随时重新生成");
    if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
    else loadDashboard();
  } catch (e) { toast(e.message, true); }
};

window.openVideoPlayer = (sid, clipIdx = null) => {
  const videos = state.sessionVideosMap[sid] || [];
  const ci = clipIdx != null ? Number(clipIdx) : Number(state.sessionActiveClip[sid] || 0);
  const activeClip = videos[ci] || null;
  const vp = $("#vpPlayer");
  $("#vpTitle").textContent = activeClip
    ? `片段 ${ci + 1}/${Math.max(1, videos.length)} · ${activeClip.name || ""}${activeClip.started_at ? ` (${activeClip.started_at.slice(0, 16)})` : ""}`
    : `会话 #${sid} 关联游戏录像`;
  const bar = $("#vpClipsBar");
  if (bar) {
    if (videos.length > 1) {
      bar.style.display = "flex";
      bar.innerHTML = videos.map((vc, idx) => {
        const t = (vc.started_at || "").slice(11, 16);
        const d = vc.duration_seconds ? fmtDuration(vc.duration_seconds) : "";
        return `<button type="button" class="iv-clip-pill ${idx === ci ? "active" : ""}" onclick="openVideoPlayer(${sid}, ${idx})">▶ 片段 ${idx + 1}${t ? ` · ${t}` : ""}${d ? ` (${d})` : ""}</button>`;
      }).join("");
    } else {
      bar.style.display = "none";
      bar.innerHTML = "";
    }
  }
  vp.src = `/api/media/video/${sid}?clip=${ci}`;
  openModal("videoPlayerModal");
  vp.play().catch(() => { });
};

window.deleteSession = async (sid) => {
  const ok = await showConfirm("确定删除这次游玩记录及其关联索引吗？（不会删除你本地历史目录中的原图/原视频）", {
    title: "删除游玩记录",
    okText: "删除记录",
    danger: true,
  });
  if (!ok) return;
  try {
    const prevY = _getScrollY();
    const wasActive = Boolean(state.status && state.status.active_session_id === sid);
    await api(`/api/sessions/${sid}`, { method: "DELETE" });
    if (state._viewDirty) {
      state._viewDirty.games = true;
      state._viewDirty.recap = true;
      state._viewDirty.dashboard = true;
    }
    toast("已删除记录");
    if (wasActive && typeof pollStatus === "function") pollStatus(true);
    if (state.activeView === "game-detail" && state.activeGameId) {
      await openGameDetail(state.activeGameId, { skipHistory: true, restoreScroll: true, savedScrollY: prevY });
    } else {
      await loadDashboard();
      requestAnimationFrame(() => _setScrollY(prevY));
    }
  } catch (e) { toast(e.message, true); }
};

const _DEMO_TRIAL_PATTERNS_JS = [
  /(?:^|[\s\-_:：(\[【（/·"'’])demo(?:$|[\s\-_:：)\]】）/·.,!"'’v\d])/i,
  /\b(?:free\s+trial|trial\s+(?:version|edition|ver\.?)|game\s+trial|playable\s+teaser|teaser\s+demo|tech\s+demo|benchmark(?:\s+tool)?)\b/i,
  /\b(?:(?:open|closed|public|network|online|server|multiplayer|technical|early)?\s*beta(?:\s+(?:test|version|ver\.?|weekend|demo|build))?|beta\s+test|network\s+test|stress\s+test|playtest|test\s+server|public\s+test(?:\s+server)?|closed\s+alpha|open\s+alpha|alpha\s+test)\b/i,
  /[:：\-(\[【（]\s*prologue\s*(?:[\)\]】）]|$)/i,
  /(?:试玩版|試玩版|体验版|體驗版|体验会|體驗會|免费试玩|免費試玩|先行体验|先行體驗|测试版|測試版|公测版|内测版|封测版|网络测试|網路測試|测试服|測試服|体验服|體驗服|试玩|試玩|序章试玩|基准测试|跑分工具)/,
  /(?:体験版|体験会|試遊版|お試し版|おためし版|先行体験|無料体験|ベータ版|ベータテスト|βテスト|ネットワークテスト|テストサーバー|ベンチマーク|プロローグ版)/,
  /(?:체험판|데모|시연판|무료\s*체험|베타\s*테스트|베타\s*버전|네트워크\s*테스트|테스트\s*서버)/,
  /\b(?:d[eé]mo|demoversion|testversion|probeversion|demonstra[cç][aã]o)\b/i,
  /(?:version\s+d['’]essai|essai\s+gratuit|b[eê]ta\s+(?:ouverte|ferm[eé]e)|versi[oó]n\s+de\s+prueba|vers[aã]o\s+de\s+(?:teste|avalia[cç][aã]o)|prueba\s+gratuita|teste\s+gratuito|versione\s+di\s+prova|prova\s+gratuita|wersja\s+(?:demonstracyjna|pr[oó]bna))/i,
  /(?:демо(?:-?версия)?|пробная\s+версия|бета-?тест|тестовый\s+сервер)/i,
];

function isDemoOrTrialGame(name) {
  const s = String(name || "").trim();
  if (!s) return false;
  if (/[A-Z0-9]Demo$/.test(s) || /[A-Za-z0-9]Beta$/.test(s)) return true;
  return _DEMO_TRIAL_PATTERNS_JS.some((re) => re.test(s));
}

function shouldHideDemoGames() {
  return state.settings.hide_demo_games !== false;
}

/* --- Platform Colored SVG Icons & Multi-Platform Playtime Model --- */
const PLATFORM_META = {
  "Steam": {
    short: "Steam",
    color: "#66c0f4",
    svg: `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="10.4" cy="6.1" r="2.1"/><circle cx="5.2" cy="10.3" r="1.55"/><path d="M5.9 9.5 9.2 7.1" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M1.4 8.7 4.4 10" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  },
  "PlayStation": {
    short: "PS",
    color: "#3b82f6",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 10.6 6.2H5.4Z"/><circle cx="12.2" cy="10.5" r="1.9"/><path d="M2.3 8.8 5.3 11.8M5.3 8.8 2.3 11.8"/><rect x="6.5" y="9.1" width="2.8" height="2.8" rx="0.4"/></svg>`,
  },
  "Switch / NS2": {
    short: "NS",
    color: "#ef4444",
    svg: `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6.8 2.2H4.7A2.5 2.5 0 0 0 2.2 4.7v6.6a2.5 2.5 0 0 0 2.5 2.5h2.1V2.2Zm-2.1 4.4a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2Z"/><path d="M9.2 2.2v11.6h2.1a2.5 2.5 0 0 0 2.5-2.5V4.7a2.5 2.5 0 0 0-2.5-2.5H9.2Zm2.1 7.6a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2Z"/></svg>`,
  },
  "Xbox / XGP": {
    short: "Xbox",
    color: "#22c55e",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><path d="M4.2 4.1c2.4 1.5 5.2 4.4 7.3 7.8M11.8 4.1C9.4 5.6 6.6 8.5 4.5 11.9"/></svg>`,
  },
  "Xbox 主机": {
    short: "Xbox",
    color: "#22c55e",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><path d="M4.2 4.1c2.4 1.5 5.2 4.4 7.3 7.8M11.8 4.1C9.4 5.6 6.6 8.5 4.5 11.9"/></svg>`,
  },
  "Epic Games": {
    short: "Epic",
    color: "#cbd5e1",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.2h10v8.4L8 14 3 10.6Z"/><path d="M6 5.5h4M6 8h3.2M6 10.4h4M6 5.5v4.9"/></svg>`,
  },
  "GOG": {
    short: "GOG",
    color: "#a855f7",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="3"/><circle cx="5.7" cy="8" r="1.7"/><circle cx="10.3" cy="8" r="1.7"/></svg>`,
  },
  "Ubisoft": {
    short: "Ubi",
    color: "#38bdf8",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M12.8 7.5A5.2 5.2 0 1 0 8 13.2a3.3 3.3 0 1 0-2.5-5.4 1.8 1.8 0 1 0 2.7 2.2"/></svg>`,
  },
  "EA App": {
    short: "EA",
    color: "#fb923c",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 11 4.2 5h3.5M3.2 8h3.2M2.2 11h4M8.5 11l2.7-6 2.6 6M9.5 9.2h3.3"/></svg>`,
  },
  "Battle.net": {
    short: "战网",
    color: "#60a5fa",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><ellipse cx="8" cy="8" rx="6.4" ry="2.6" transform="rotate(30 8 8)"/><ellipse cx="8" cy="8" rx="6.4" ry="2.6" transform="rotate(-30 8 8)"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></svg>`,
  },
  "WeGame": {
    short: "WeGame",
    color: "#facc15",
    svg: `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.2 2.4 13 8 4.2 13.6V9.8L7.6 8 4.2 6.2Z"/></svg>`,
  },
  "模拟器": {
    short: "模拟器",
    color: "#f59e0b",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><rect x="1.6" y="4.2" width="12.8" height="7.6" rx="3.4"/><path d="M5.4 6.4v3.2M3.8 8h3.2" stroke-linecap="round"/><circle cx="10.4" cy="7.3" r="0.8" fill="currentColor" stroke="none"/><circle cx="12" cy="8.7" r="0.8" fill="currentColor" stroke="none"/></svg>`,
  },
  "掌机实机": {
    short: "掌机",
    color: "#ec4899",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><rect x="1.5" y="3.5" width="13" height="9" rx="2.6"/><rect x="4.8" y="5.3" width="6.4" height="5.4" rx="0.8"/><circle cx="3.2" cy="8" r="0.7" fill="currentColor" stroke="none"/><circle cx="12.8" cy="7.2" r="0.65" fill="currentColor" stroke="none"/><circle cx="12.8" cy="9" r="0.65" fill="currentColor" stroke="none"/></svg>`,
  },
  "Windows": {
    short: "PC",
    color: "#38bdf8",
    svg: `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2 3.4 7.4 2.6v4.9H2V3.4Zm6.3-.9L14 1.7v5.8H8.3V2.5ZM2 8.5h5.4v4.9L2 12.6V8.5Zm6.3 0H14v5.8l-5.7-.8V8.5Z"/></svg>`,
  },
  "其它": {
    short: "其它",
    color: "#94a3b8",
    svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1"/><rect x="9" y="2.2" width="4.8" height="4.8" rx="1"/><rect x="2.2" y="9" width="4.8" height="4.8" rx="1"/><rect x="9" y="9" width="4.8" height="4.8" rx="1"/></svg>`,
  },
};

function getPlatformMeta(platform, subPlatform = "") {
  const p = String(platform || "Windows").trim() || "Windows";
  const sub = String(subPlatform || "").trim();
  const base = PLATFORM_META[p] || {
    short: p.slice(0, 6),
    color: "#94a3b8",
    svg: PLATFORM_META["Windows"].svg,
  };
  return {
    platform: p,
    sub_platform: sub,
    short: sub ? sub.replace(/^街机\s*/i, "街机") : base.short,
    fullLabel: sub ? `${p} · ${sub}` : p,
    color: base.color,
    svg: base.svg,
  };
}

function renderPlatformBadgeHtml(entry, opts = {}) {
  const meta = getPlatformMeta(entry.platform, entry.sub_platform || "");
  const sec = Number(entry.seconds || 0);
  const showHours = Boolean(opts.showHours) && sec > 0;
  const showName = opts.showName !== undefined ? Boolean(opts.showName) : true;
  const active = Boolean(opts.active);
  const dim = Boolean(opts.dim);
  const compact = Boolean(opts.compact);
  const clickable = Boolean(opts.onclick);
  const hrsTxt = `${fmtHours(sec)}h`;
  const srcHint = entry.source ? ` · ${entry.source}` : "";
  const tip = opts.title || `${meta.fullLabel}${sec > 0 ? ` · ${hrsTxt}` : ""}${srcHint}`;
  const cls = [
    "plat-ico-pill",
    compact ? "compact" : "",
    active ? "active" : "",
    dim ? "dim" : "",
    clickable ? "clickable" : "",
  ].filter(Boolean).join(" ");
  const clickAttr = clickable ? ` onclick="event.stopPropagation();${opts.onclick}"` : "";
  return `<span class="${cls}" style="--plat-c:${meta.color}" title="${esc(tip)}"${clickAttr}>${meta.svg}${showName ? `<span class="plat-ico-lbl">${esc(opts.useFullLabel ? meta.fullLabel : meta.short)}</span>` : ""}${showHours ? `<span class="plat-ico-hrs">${hrsTxt}</span>` : ""}</span>`;
}

function renderPlatformStripHtml(breakdown, opts = {}) {
  const list = Array.isArray(breakdown) && breakdown.length
    ? breakdown
    : [{ platform: "Windows", sub_platform: "", seconds: 0, source: "" }];
  const activePlat = String(opts.activePlatform || "");
  const activeSub = String(opts.activeSub || "");
  const isMulti = list.length > 1;
  const compact = Boolean(opts.compact);
  return `<span class="plat-icon-strip${isMulti ? " is-multi" : ""}">${list.map((b) => {
    const isMatch = activePlat
      ? (b.platform === activePlat && (!activeSub || (b.sub_platform || "") === activeSub))
      : false;
    const isDim = Boolean(activePlat) && !isMatch;
    const showHrs = !compact && isMulti && list.length <= 3 && Number(b.seconds || 0) > 0;
    const showName = !isMulti || list.length <= 2 || Boolean(b.sub_platform) || (!showHrs && list.length <= 3);
    return renderPlatformBadgeHtml(b, {
      compact,
      active: isMatch,
      dim: isDim,
      showHours: showHrs,
      showName,
      useFullLabel: !isMulti && !compact,
    });
  }).join("")}</span>`;
}

function _canonTitleForGroup(name) {
  let s = String(name || "").trim().toLowerCase();
  s = s.replace(/[™®©]/g, "");
  s = s.replace(/\s*(ps4\s*[&和/+]\s*ps5|ps4\s*版|ps5\s*版|for\s+ps[45]|nintendo\s+switch\s+ver\.?|switch\s*版)\s*$/i, "");
  s = s.replace(/[\s_\-:：·'’".,!?()\[\]【】（）/\\《》]+/g, "");
  return s;
}

const _AUTO_GROUP_SKIP_KEYS = new Set(["", "其他", "其它", "未命名游戏", "other", "unknown"]);
const _REMAKE_TITLE_RE = /(?:重制版?|remake|reimagined|reload(?:ed)?|kiwami|\b极\b)/i;

function _isRetroRow(g) {
  const p = String(g.platform || "");
  return p === "模拟器" || p === "掌机实机";
}

function _buildAiExclusionSet() {
  const set = new Set();
  const list = state.settings && Array.isArray(state.settings.ai_merge_exclusions)
    ? state.settings.ai_merge_exclusions
    : [];
  for (const item of list) {
    if (!item) continue;
    const a = Number(item.a || (Array.isArray(item) ? item[0] : 0));
    const b = Number(item.b || (Array.isArray(item) ? item[1] : 0));
    if (a > 0 && b > 0 && a !== b) {
      set.add(`${Math.min(a, b)}:${Math.max(a, b)}`);
    }
  }
  return set;
}

function _areGamesExcluded(idA, idB, exclSet) {
  if (!exclSet || !exclSet.size || idA === idB) return false;
  return exclSet.has(`${Math.min(idA, idB)}:${Math.max(idA, idB)}`);
}

function _canSafeAutoGroupPair(a, b, exclSet) {
  if (!a || !b || a.id === b.id) return false;
  if (_areGamesExcluded(a.id, b.id, exclSet)) return false;
  // Never blindly auto-group retro emulator/handheld rows by raw title alone (AI handles Port/Remaster vs Remake!)
  if (_isRetroRow(a) || _isRetroRow(b)) return false;
  // Never blindly mix a Remake title with a non-Remake title
  if (_REMAKE_TITLE_RE.test(a.name || "") !== _REMAKE_TITLE_RE.test(b.name || "")) return false;
  // Guard against same-named generational remakes (e.g. Dead Space 2008 vs 2023, Resident Evil 2 1998 vs 2019)
  const ya = Number(a.release_year || 0);
  const yb = Number(b.release_year || 0);
  if (ya >= 1980 && yb >= 1980 && Math.abs(ya - yb) >= 10) return false;
  return true;
}

function _getGameBreakdown(g) {
  if (Array.isArray(g.platform_breakdown) && g.platform_breakdown.length) {
    return g.platform_breakdown.map((b) => ({
      platform: String(b.platform || g.platform || "Windows"),
      sub_platform: String(b.sub_platform || ""),
      seconds: Math.max(0, Number(b.seconds || 0)),
      source: String(b.source || ""),
      game_id: g.id,
    }));
  }
  return [{
    platform: String(g.platform || "Windows"),
    sub_platform: String(g.sub_platform || ""),
    seconds: Math.max(0, Number(g.total_seconds || 0)),
    source: String(g.playtime_source || ""),
    game_id: g.id,
  }];
}

function _mergeBreakdowns(gamesList, preferPlatform = "", preferSub = "") {
  const bySlot = new Map();
  for (const g of gamesList) {
    for (const b of _getGameBreakdown(g)) {
      const slot = `${b.platform}::${b.sub_platform || ""}`;
      const cur = bySlot.get(slot);
      if (!cur) {
        bySlot.set(slot, {
          platform: b.platform,
          sub_platform: b.sub_platform || "",
          seconds: b.seconds,
          source: b.source,
          game_id: g.id,
          native_match: g.platform === b.platform && (g.sub_platform || "") === (b.sub_platform || ""),
        });
      } else {
        // Same platform appearing in two rows (e.g. official Nintendo 账号 71.9h + NS screenshot folder 36.9h) -> take max, NEVER double-count!
        const isBetterSec = b.seconds > cur.seconds;
        const isNative = g.platform === b.platform && (g.sub_platform || "") === (b.sub_platform || "");
        if (isBetterSec) {
          cur.seconds = b.seconds;
          if (b.source) cur.source = b.source;
          cur.game_id = g.id;
          cur.native_match = isNative;
        } else if (!cur.native_match && isNative) {
          cur.game_id = g.id;
          cur.native_match = true;
          if (!cur.source && b.source) cur.source = b.source;
        } else if (!cur.source && b.source) {
          cur.source = b.source;
        }
      }
    }
  }
  const arr = Array.from(bySlot.values());
  arr.sort((a, b) => {
    if (preferPlatform) {
      const am = a.platform === preferPlatform && (!preferSub || a.sub_platform === preferSub) ? 0 : 1;
      const bm = b.platform === preferPlatform && (!preferSub || b.sub_platform === preferSub) ? 0 : 1;
      if (am !== bm) return am - bm;
    }
    if (b.seconds !== a.seconds) return b.seconds - a.seconds;
    return a.platform.localeCompare(b.platform);
  });
  const totalSeconds = arr.reduce((acc, x) => acc + x.seconds, 0);
  return { breakdown: arr, totalSeconds };
}

function _findCrossPlatformSiblings(game, allGames, exclSet) {
  if (!game || _isRetroRow(game)) return [];
  const ck = _canonTitleForGroup(game.name);
  if (ck.length < 2 || _AUTO_GROUP_SKIP_KEYS.has(ck)) return [];
  return (allGames || []).filter((other) => {
    if (other.id === game.id) return false;
    if (_canonTitleForGroup(other.name) !== ck) return false;
    return _canSafeAutoGroupPair(game, other, exclSet);
  });
}

function _pickPrimaryInGroup(members, activePlat = "") {
  if (members.length === 1) return members[0];
  return [...members].sort((a, b) => {
    if (activePlat) {
      const an = a.platform === activePlat ? 1 : 0;
      const bn = b.platform === activePlat ? 1 : 0;
      if (bn !== an) return bn - an;
    }
    const aHasRec = (a.session_count || 0) + (a.screenshot_count || 0) > 0 ? 1 : 0;
    const bHasRec = (b.session_count || 0) + (b.screenshot_count || 0) > 0 ? 1 : 0;
    if (bHasRec !== aHasRec) return bHasRec - aHasRec;
    const aCov = resolveGameCoverUrl(a, null, 360) ? 1 : 0;
    const bCov = resolveGameCoverUrl(b, null, 360) ? 1 : 0;
    if (bCov !== aCov) return bCov - aCov;
    if ((b.total_seconds || 0) !== (a.total_seconds || 0)) return (b.total_seconds || 0) - (a.total_seconds || 0);
    return a.id - b.id;
  })[0];
}

window.toggleLibMergePlatforms = (checked) => {
  state.libMergePlatforms = Boolean(checked);
  try { localStorage.setItem("gc_lib_merge_platforms", state.libMergePlatforms ? "1" : "0"); } catch { }
  state.gamesPage = 1;
  renderGamesGrid();
};

/* --- Games Library --- */
function renderLibMergeBar() {
  const bar = $("#libMergeBar");
  const btn = $("#btnOpenMergeGames");
  if (!bar) return;
  bar.classList.toggle("open", state.libMergeMode);
  if (btn) {
    btn.className = "gc-menu-item";
    btn.textContent = state.libMergeMode ? "🔀 退出合并" : "🔀 手动合并";
  }
  if (!state.libMergeMode) return;
  const ids = Array.from(state.libMergeSelected);
  const cBtn = $("#btnLibConfirmMerge");
  cBtn.disabled = ids.length < 2;
  cBtn.textContent = `合并已选 (${ids.length})`;
  $("#libMergeChips").innerHTML = ids.map((gid) => {
    const g = state.games.find((x) => x.id === gid);
    return `<span class="merge-chip"><span>${esc(g ? g.name : `#${gid}`)}</span><button type="button" onclick="toggleLibMergeSelect(${gid})" title="取消勾选">×</button></span>`;
  }).join("");
}

window.toggleLibMergeSelect = (gid) => {
  if (state.libMergeSelected.has(gid)) state.libMergeSelected.delete(gid);
  else state.libMergeSelected.add(gid);
  renderLibMergeBar();
  const isSel = state.libMergeSelected.has(gid);
  const cards = document.querySelectorAll(`#gamesGrid [data-gid="${gid}"]`);
  cards.forEach((card) => {
    card.classList.toggle("merge-selected", isSel);
    const chk = card.querySelector(".merge-chk");
    if (chk) chk.checked = isSel;
  });
};

function setLibMergeMode(active) {
  state.libMergeMode = active;
  if (!active) state.libMergeSelected.clear();
  renderLibMergeBar();
  renderGamesGrid();
  if (active && $("#gameSearch")) setTimeout(() => $("#gameSearch").focus(), 40);
}

async function loadGames() {
  const reqSeq = (state._gamesReqSeq = (state._gamesReqSeq || 0) + 1);
  try {
    const games = await api("/api/games");
    if (reqSeq !== state._gamesReqSeq) return;
    state.games = games;
    if (window.renderCollectionsBar) window.renderCollectionsBar();
    renderLibMergeBar();
    renderGamesGrid();
    if (!state._viewLoadedAt) state._viewLoadedAt = {};
    if (!state._viewDirty) state._viewDirty = {};
    state._viewLoadedAt.games = Date.now();
    state._viewDirty.games = false;
    state._gamesCardSyncNeeded = false;
  } catch (e) {
    if (reqSeq !== state._gamesReqSeq) return;
    toast(e.message, true);
  }
}

const _MODERN_SUB_PRESETS = {
  "PlayStation": ["PS5", "PS4", "PS3", "PSV"],
  "Xbox / XGP": ["XSX", "Xbox One", "Xbox 360", "PC XGP"],
  "Xbox 主机": ["XSX", "Xbox One", "Xbox 360"],
  "Switch / NS2": ["NS2", "Switch"],
};

function _extractPlatformSubsForGame(g, plat) {
  const out = new Set();
  if (g.platform === plat && g.sub_platform) out.add(g.sub_platform);
  for (const ed of (g.editions || [])) {
    if (ed.platform === plat && ed.sub_platform) out.add(ed.sub_platform);
  }
  if (!out.size && plat === "模拟器") {
    for (const sp of (g.sub_platforms || [])) if (sp) out.add(sp);
  }
  return [...out];
}

function renderEmuSubPlatformBar() {
  const bar = $("#emuSubPlatformBar");
  if (!bar) return;
  const fPlat = $("#gameFilterPlatform").value;
  const isEmu = fPlat === "模拟器";
  const isModernSubPlat = Boolean(_MODERN_SUB_PRESETS[fPlat]);
  if (!isEmu && !isModernSubPlat) {
    bar.style.display = "none";
    state.libFilterSubPlatform = "";
    return;
  }
  const targetGames = state.games.filter((g) => (g.all_platforms || [g.platform]).includes(fPlat));
  const counts = {};
  for (const g of targetGames) {
    const subs = _extractPlatformSubsForGame(g, fPlat);
    if (subs.length) {
      for (const sp of subs) counts[sp] = (counts[sp] || 0) + 1;
    } else if (isEmu) {
      counts["Atari / 其它"] = (counts["Atari / 其它"] || 0) + 1;
    }
  }
  const presetOrder = isEmu ? (state.presets.emulator_subplatforms || []) : (_MODERN_SUB_PRESETS[fPlat] || []);
  const ordered = [
    ...presetOrder.filter((sp) => counts[sp] > 0),
    ...Object.keys(counts).filter((sp) => !presetOrder.includes(sp)),
  ];
  if (!isEmu && !ordered.length) {
    bar.style.display = "none";
    state.libFilterSubPlatform = "";
    return;
  }
  const allLabel = isEmu ? "全部模拟器" : `全部 ${fPlat}`;
  const pills = [
    `<button type="button" class="emu-sub-pill ${!state.libFilterSubPlatform ? "active" : ""}" onclick="selectEmuSubPlatform('')">${esc(allLabel)} <span class="sub-cnt">${targetGames.length}</span></button>`,
    ...ordered.map((sp) => `<button type="button" class="emu-sub-pill ${state.libFilterSubPlatform === sp ? "active" : ""}" onclick="selectEmuSubPlatform('${escJsStr(sp)}')">${esc(sp)} <span class="sub-cnt">${counts[sp]}</span></button>`),
  ];
  const barHtml = pills.join("");
  if (bar.dataset._lastHtml !== barHtml) {
    bar.innerHTML = barHtml;
    bar.dataset._lastHtml = barHtml;
  }
  bar.style.display = "flex";
}

window.selectEmuSubPlatform = (sp) => {
  state.libFilterSubPlatform = sp || "";
  state.gamesPage = 1;
  renderEmuSubPlatformBar();
  renderGamesGrid();
};

function _buildPageNumbers(cur, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [1];
  const left = Math.max(2, cur - 2);
  const right = Math.min(total - 1, cur + 2);
  if (left > 2) pages.push("...");
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < total - 1) pages.push("...");
  pages.push(total);
  return pages;
}

window.setGamesPage = (page, scrollTop = false) => {
  state.gamesPage = Math.max(1, Number(page) || 1);
  renderGamesGrid();
  if (scrollTop) {
    const view = $("#view-games");
    if (view && typeof view.scrollIntoView === "function") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }
};

window.setGamesPageSize = (sizeVal) => {
  const n = Number(sizeVal);
  state.gamesPageSize = [0, 20, 30, 50, 100, 200].includes(n) ? n : 30;
  try { localStorage.setItem("gc_games_page_size", String(state.gamesPageSize)); } catch { }
  state.gamesPage = 1;
  renderGamesGrid();
};

window.jumpGamesPageFromInput = (inputId, totalPages) => {
  const el = document.getElementById(inputId);
  if (!el) return;
  const target = Math.min(Math.max(1, Number(el.value || 1)), totalPages);
  window.setGamesPage(target, true);
};

function renderGamesPagers(totalItems, pageSize, curPage, totalPages, startIdx, endIdx, meta = {}) {
  const topEl = $("#gamesPagerTop");
  const botEl = $("#gamesPagerBottom");
  if (!topEl || !botEl) return;
  if (!totalItems) {
    topEl.style.display = "none";
    botEl.style.display = "none";
    return;
  }

  const sizeOptions = [
    [20, "20 / 页"],
    [30, "30 / 页"],
    [50, "50 / 页"],
    [100, "100 / 页"],
    [200, "200 / 页"],
    [0, "全部显示"],
  ];
  const selectHtml = (idSuffix) => `
    <label class="pager-size-wrap">
      <span class="muted">每页</span>
      <select class="input input-sm pager-size-select" id="gamesPageSizeSel_${idSuffix}" onchange="setGamesPageSize(this.value)">
        ${sizeOptions.map(([v, lbl]) => `<option value="${v}" ${state.gamesPageSize === v ? "selected" : ""}>${lbl}</option>`).join("")}
      </select>
    </label>
  `;

  const rangeTxt = totalItems > 0 ? `第 ${startIdx + 1}–${endIdx} 款` : "0 款";
  const pageBtnsHtml = (scrollTop) => {
    if (pageSize <= 0 || totalPages <= 1) return "";
    const nums = _buildPageNumbers(curPage, totalPages);
    return `
      <div class="pager-pages">
        <button type="button" class="btn btn-sm btn-outline" ${curPage <= 1 ? "disabled" : ""} onclick="setGamesPage(${curPage - 1}, ${scrollTop})">◀ 上一页</button>
        ${nums.map((p) => (p === "..."
          ? `<span class="pager-ellipsis">…</span>`
          : `<button type="button" class="pager-num-btn ${p === curPage ? "active" : ""}" onclick="setGamesPage(${p}, ${scrollTop})">${p}</button>`
        )).join("")}
        <button type="button" class="btn btn-sm btn-outline" ${curPage >= totalPages ? "disabled" : ""} onclick="setGamesPage(${curPage + 1}, ${scrollTop})">下一页 ▶</button>
      </div>
    `;
  };

  const fPlat = meta.filterPlatform || "";
  const fSub = meta.filterSubPlatform || "";
  const fInst = meta.filterInstalled || "";
  const instCnt = Number(meta.installedCount ?? -1);
  const multiPlatCnt = Number(meta.multiPlatCount || 0);
  const instChecked = fInst === "local" || fInst === "pc" || fInst === "rom";
  const instLbl = fInst === "pc" ? "仅看本机 PC" : (fInst === "rom" ? "仅看本机 ROM" : "仅看已安装");
  const instToggleHtml = `
    <label class="pager-merge-toggle" title="仅显示本机已安装（含 PC 安装目录与本机模拟器 ROM），与上方「本机与云端」筛选同步">
      <input type="checkbox" ${instChecked ? "checked" : ""} onchange="toggleLibInstalledOnly(this.checked)" />
      <span>💾 ${instLbl}</span>
      ${instCnt >= 0 ? `<span class="pager-merge-cnt">${instCnt} 款</span>` : ""}
    </label>
  `;
  let platModeControlHtml = "";
  if (fPlat) {
    const pm = getPlatformMeta(fPlat, fSub);
    platModeControlHtml = `<span class="pager-plat-mode-pill" style="--plat-c:${pm.color}" title="当前筛选单一平台，所有游戏卡片仅统计该平台的独立时长">${pm.svg} 仅计 ${esc(pm.fullLabel)} 独立时长</span>`;
  } else if (!state.libMergeMode) {
    platModeControlHtml = `
      <label class="pager-merge-toggle" title="开启：多平台游戏合为一张卡片并汇总全平台总时长；关闭：按平台拆开展示独立卡片与各自独立时长（对已合并的多版本游戏同样生效）">
        <input type="checkbox" ${state.libMergePlatforms ? "checked" : ""} onchange="toggleLibMergePlatforms(this.checked)" />
        <span>合并多平台展示</span>
        ${state.libMergePlatforms && multiPlatCnt > 0 ? `<span class="pager-merge-cnt">${multiPlatCnt} 款多平台</span>` : (!state.libMergePlatforms && multiPlatCnt > 0 ? `<span class="pager-merge-cnt">已展开 ${multiPlatCnt} 组</span>` : "")}
      </label>
    `;
  }

  // Top compact bar
  topEl.style.display = "flex";
  const topHtml = `
    <div class="pager-info">
      共 <strong>${totalItems.toLocaleString()}</strong> 款游戏 · 当前显示 ${rangeTxt}${totalPages > 1 ? `（第 ${curPage} / ${totalPages} 页）` : ""}
      ${instToggleHtml}
      ${platModeControlHtml}
    </div>
    <div class="pager-controls">
      ${selectHtml("top")}
      ${pageSize > 0 && totalPages > 1 ? `
        <div class="pager-compact-nav">
          <button type="button" class="btn btn-sm btn-outline" ${curPage <= 1 ? "disabled" : ""} onclick="setGamesPage(${curPage - 1}, false)" title="上一页">◀</button>
          <span class="pager-page-tag">${curPage} / ${totalPages}</span>
          <button type="button" class="btn btn-sm btn-outline" ${curPage >= totalPages ? "disabled" : ""} onclick="setGamesPage(${curPage + 1}, false)" title="下一页">▶</button>
        </div>
      ` : ""}
    </div>
  `;
  if (topEl.dataset._lastHtml !== topHtml) {
    topEl.innerHTML = topHtml;
    topEl.dataset._lastHtml = topHtml;
  }

  // Bottom full numbered bar
  botEl.style.display = "flex";
  const botHtml = `
    <div class="pager-controls">
      ${selectHtml("bot")}
      <span class="muted">共 ${totalItems.toLocaleString()} 款</span>
    </div>
    ${pageBtnsHtml(true)}
    ${pageSize > 0 && totalPages > 1 ? `
      <div class="pager-jump">
        <span class="muted">跳至</span>
        <input type="number" id="gamesPageJumpInput" class="input input-sm pager-jump-input" min="1" max="${totalPages}" value="${curPage}"
          onkeydown="if(event.key==='Enter'){jumpGamesPageFromInput('gamesPageJumpInput', ${totalPages})}" />
        <span class="muted">页</span>
        <button type="button" class="btn btn-sm btn-ghost" onclick="jumpGamesPageFromInput('gamesPageJumpInput', ${totalPages})">跳转</button>
      </div>
    ` : ""}
  `;
  if (botEl.dataset._lastHtml !== botHtml) {
    botEl.innerHTML = botHtml;
    botEl.dataset._lastHtml = botHtml;
  }
}

window.toggleLibInstalledOnly = (checked) => {
  const el = document.getElementById("gameFilterInstalled");
  if (el) {
    el.value = checked ? "local" : "";
    if (window.gcRefreshPrettySelects) window.gcRefreshPrettySelects();
  }
  state.gamesPage = 1;
  renderGamesGrid();
};

const _PC_STORE_PLATFORMS = new Set(["Steam", "Epic Games", "GOG", "Windows", "Xbox / XGP", "Ubisoft", "EA App", "WeGame", "Battle.net"]);
const _CONSOLE_ONLY_PLATFORMS = new Set(["PlayStation", "Switch / NS2", "Xbox 主机"]);

window.gcGameMatchesInstalledFilter = function gcGameMatchesInstalledFilter(g, fInst, fPlat = "") {
  if (!fInst) return true;
  const hasPc = g.installed_pc !== undefined
    ? Boolean(g.installed_pc)
    : Boolean((g.install_dir || "").trim() || ((g.launch_cmd || "").trim() && !/^[a-z]+:\/\//i.test(g.launch_cmd.trim())));
  const hasRom = g.installed_rom !== undefined
    ? Boolean(g.installed_rom)
    : Boolean((g.editions || []).some((e) => (e.rom_path || "").trim()));
  const hasLocal = g.installed_local !== undefined ? Boolean(g.installed_local) : (hasPc || hasRom);

  if (fInst === "pc") return hasPc;
  if (fInst === "rom") return hasRom;

  let isLocalForPlat = hasLocal;
  if (fPlat === "模拟器") {
    isLocalForPlat = hasRom || (g.platform === "模拟器" && hasLocal);
  } else if (fPlat && _PC_STORE_PLATFORMS.has(fPlat)) {
    isLocalForPlat = hasPc;
  } else if (fPlat && _CONSOLE_ONLY_PLATFORMS.has(fPlat)) {
    isLocalForPlat = hasRom;
  }
  if (fInst === "local") return isLocalForPlat;
  if (fInst === "cloud") return !isLocalForPlat;
  return true;
};

function updateLibFilterResetState() {
  const btn = $("#btnResetLibFilters");
  if (!btn) return;
  const dirBtn = $("#btnGameSortDir");
  const hasCustomSort = typeof window.gcHasCustomSort === "function"
    ? window.gcHasCustomSort()
    : Boolean(($("#gameSortKey")?.value || "") || (dirBtn && dirBtn.dataset.dir === "asc"));
  const hasActive = Boolean(
    ($("#gameSearch")?.value || "").trim()
    || ($("#gameFilterStatus")?.value || "")
    || ($("#gameFilterPlatform")?.value || "")
    || ($("#gameFilterInstalled")?.value || "")
    || (state.libFilterSubPlatform || "")
    || ($("#gameFilterTag")?.value || "")
    || ($("#gameFilterRarity")?.value || "")
    || hasCustomSort
    || (window.pfHasActiveCollectionOrTag && window.pfHasActiveCollectionOrTag())
  );
  btn.classList.toggle("is-active", hasActive);
  btn.title = hasActive ? "重置全部筛选与排序" : "当前为默认筛选视图";
}

window.resetLibraryFilters = () => {
  const dirBtn = $("#btnGameSortDir");
  const hasCustomSort = typeof window.gcHasCustomSort === "function"
    ? window.gcHasCustomSort()
    : Boolean(($("#gameSortKey")?.value || "") || (dirBtn && dirBtn.dataset.dir === "asc"));
  const hadAny = Boolean(
    ($("#gameSearch")?.value || "").trim()
    || ($("#gameFilterStatus")?.value || "")
    || ($("#gameFilterPlatform")?.value || "")
    || ($("#gameFilterInstalled")?.value || "")
    || (state.libFilterSubPlatform || "")
    || ($("#gameFilterTag")?.value || "")
    || ($("#gameFilterRarity")?.value || "")
    || hasCustomSort
    || (window.pfHasActiveCollectionOrTag && window.pfHasActiveCollectionOrTag())
  );
  if ($("#gameSearch")) $("#gameSearch").value = "";
  ["gameFilterStatus", "gameFilterPlatform", "gameFilterInstalled", "gameFilterTag", "gameFilterRarity"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  if (typeof window.gcResetLibrarySort === "function") {
    window.gcResetLibrarySort(false);
  } else if (dirBtn) {
    dirBtn.dataset.dir = "desc";
    dirBtn.textContent = "↓";
    dirBtn.title = "当前：降序（点击切换升序）";
  }
  try {
    localStorage.removeItem("gc_gameFilterRarity");
    localStorage.removeItem("gc_gameSortRules");
    localStorage.removeItem("gc_gameSortKey");
    localStorage.setItem("gc_gameSortDir", "desc");
  } catch { }
  state.libFilterSubPlatform = "";
  if (window.pfResetCollectionAndTagFilter) window.pfResetCollectionAndTagFilter();
  if (window.gcRefreshPrettySelects) window.gcRefreshPrettySelects();
  state.gamesPage = 1;
  renderGamesGrid();
  if (hadAny) toast("已重置全部筛选与排序");
};

window.gcGetFilteredLibraryBaseGames = function gcGetFilteredLibraryBaseGames(opts = {}) {
  const includeTag = opts.includeTag !== false;
  const includeInstalled = opts.includeInstalled !== false;
  const qEl = $("#gameSearch");
  const stEl = $("#gameFilterStatus");
  const plEl = $("#gameFilterPlatform");
  const instEl = $("#gameFilterInstalled");
  const q = ((qEl && qEl.value) || "").trim().toLowerCase();
  const fStatus = (stEl && stEl.value) || "";
  const fPlat = (plEl && plEl.value) || "";
  const fInst = includeInstalled ? ((instEl && instEl.value) || "") : "";
  const fSub = (fPlat === "模拟器" || _MODERN_SUB_PRESETS[fPlat]) ? (state.libFilterSubPlatform || "") : "";
  const hideDemos = shouldHideDemoGames();
  return (state.games || []).filter((g) => {
    if (hideDemos && isDemoOrTrialGame(g.name)) return false;
    if (fStatus && g.status !== fStatus) return false;
    if (fPlat) {
      const plats = g.all_platforms && g.all_platforms.length ? g.all_platforms : [g.platform];
      if (!plats.includes(fPlat)) return false;
    }
    if (fSub) {
      const subs = _extractPlatformSubsForGame(g, fPlat);
      if (fPlat === "模拟器" && !subs.length) subs.push("Atari / 其它");
      if (!subs.includes(fSub)) return false;
    }
    if (fInst && !window.gcGameMatchesInstalledFilter(g, fInst, fPlat)) return false;
    if (includeTag && window.matchGameAgainstActiveTagOnly && !window.matchGameAgainstActiveTagOnly(g)) return false;
    if (window.gcLibRarityPass && !window.gcLibRarityPass(g)) return false;
    if (q) {
      if (window.gcMatchGameQuery) {
        if (!window.gcMatchGameQuery(g, q)) return false;
      } else {
        const edTxt = (g.editions || []).map((e) => `${e.edition_label} ${e.sub_platform} ${e.emulator_name}`).join(" ");
        const hay = `${g.name} ${g.sub_platform || ""} ${edTxt} ${(g.process_names || []).join(" ")} ${(g.genres || []).join(" ")} ${(g.custom_tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
    }
    return true;
  });
};

function renderGamesGrid() {
  updateLibFilterResetState();
  renderEmuSubPlatformBar();
  const q = ($("#gameSearch").value || "").trim().toLowerCase();
  const fStatus = $("#gameFilterStatus").value;
  const fPlat = $("#gameFilterPlatform").value;
  const fInst = ($("#gameFilterInstalled")?.value || "");
  const fSub = (fPlat === "模拟器" || _MODERN_SUB_PRESETS[fPlat]) ? (state.libFilterSubPlatform || "") : "";
  const defIv = state.settings.default_capture_interval || 20;
  const exclSet = _buildAiExclusionSet();

  const baseNoTag = window.gcGetFilteredLibraryBaseGames({ includeTag: false });
  const baseWithTag = window.matchGameAgainstActiveTagOnly
    ? baseNoTag.filter((g) => window.matchGameAgainstActiveTagOnly(g))
    : baseNoTag;
  if (typeof window.renderCollectionsBar === "function") {
    window.renderCollectionsBar(baseWithTag, baseNoTag);
  }
  const filteredRaw = window.matchGameAgainstActiveCollectionOnly
    ? baseWithTag.filter((g) => window.matchGameAgainstActiveCollectionOnly(g))
    : baseWithTag;
  // Compute accurate installed count within the current scope (reuse filteredRaw when no installed filter is active)
  const scopeColBeforeInst = fInst
    ? (() => {
        const scopeBeforeInst = window.gcGetFilteredLibraryBaseGames({ includeTag: true, includeInstalled: false });
        return window.matchGameAgainstActiveCollectionOnly
          ? scopeBeforeInst.filter((g) => window.matchGameAgainstActiveCollectionOnly(g))
          : scopeBeforeInst;
      })()
    : filteredRaw;
  const instCountMode = (fInst === "pc" || fInst === "rom") ? fInst : "local";
  const installedCount = scopeColBeforeInst.filter((g) => window.gcGameMatchesInstalledFilter(g, instCountMode, fPlat)).length;

  // Pre-build cross-platform canonical map across ALL games so single-platform views still show all owned platform icons
  const allByCanon = new Map();
  for (const g of state.games) {
    if (_isRetroRow(g)) continue;
    const ck = _canonTitleForGroup(g.name);
    if (ck.length >= 2 && !_AUTO_GROUP_SKIP_KEYS.has(ck)) {
      if (!allByCanon.has(ck)) allByCanon.set(ck, []);
      allByCanon.get(ck).push(g);
    }
  }

  // Build display entries:
  // - All Platforms + libMergePlatforms ON (and not manual merge mode): unify multi-platform cards & sum distinct platforms
  // - All Platforms + libMergePlatforms OFF (and not manual merge mode): virtually expand multi-platform games (including AI-merged editions!) into independent per-platform cards!
  // - Specific Platform fPlat (and not manual merge mode): deduplicate same-title rows matching fPlat & display STRICTLY fPlat's independent playtime
  // - Manual merge mode: 1:1 raw DB rows so selection checkboxes map directly to DB IDs
  let multiPlatCount = 0;
  const displayList = [];

  if (!state.libMergeMode && (fPlat || state.libMergePlatforms)) {
    const groupedBuckets = new Map();
    const standalone = [];

    for (const g of filteredRaw) {
      if (_isRetroRow(g)) {
        standalone.push([g]);
        continue;
      }
      const ck = _canonTitleForGroup(g.name);
      if (ck.length < 2 || _AUTO_GROUP_SKIP_KEYS.has(ck)) {
        standalone.push([g]);
        continue;
      }
      const existing = groupedBuckets.get(ck);
      if (!existing) {
        groupedBuckets.set(ck, [[g]]);
      } else {
        // Place into first compatible subgroup (respecting AI Remake exclusions & year-gap guard)
        let placed = false;
        for (const subGrp of existing) {
          if (subGrp.every((m) => _canSafeAutoGroupPair(m, g, exclSet))) {
            subGrp.push(g);
            placed = true;
            break;
          }
        }
        if (!placed) existing.push([g]);
      }
    }

    const allGroups = [...standalone];
    for (const subLists of groupedBuckets.values()) {
      for (const grp of subLists) {
        if (!fPlat && grp.length > 1) {
          const distinctPlats = new Set(grp.map((x) => `${x.platform}:${x.sub_platform || ""}`));
          if (distinctPlats.size > 1) {
            allGroups.push(grp);
          } else {
            for (const x of grp) allGroups.push([x]);
          }
        } else {
          allGroups.push(grp);
        }
      }
    }

    for (const grp of allGroups) {
      const primary = _pickPrimaryInGroup(grp, fPlat);
      // Include cross-platform siblings from state.games for full icon strip awareness
      const ck = _isRetroRow(primary) ? "" : _canonTitleForGroup(primary.name);
      const siblingPool = ck && allByCanon.has(ck)
        ? allByCanon.get(ck).filter((x) => x.id === primary.id || grp.some((m) => m.id === x.id) || _canSafeAutoGroupPair(primary, x, exclSet))
        : grp;
      const fullMerged = _mergeBreakdowns(siblingPool, fPlat, fSub);
      const groupMerged = _mergeBreakdowns(grp, fPlat, fSub);

      if (!fPlat && groupMerged.breakdown.length > 1) {
        multiPlatCount += 1;
      }

      let displaySeconds = groupMerged.totalSeconds;
      if (fPlat) {
        const matchedEntries = fullMerged.breakdown.filter(
          (b) => b.platform === fPlat && (!fSub || (b.sub_platform || "") === fSub)
        );
        displaySeconds = matchedEntries.reduce((acc, b) => acc + b.seconds, 0);
      }

      const _memberLatestTs = (x) => {
        let best = String(x.platform_last_played || x.last_played_at || "");
        for (const ed of (x.editions || [])) {
          const elp = String(ed.last_played || "");
          if (elp > best) best = elp;
        }
        return best;
      };
      const _pickPlatformCover = (pool) => {
        const withCov = pool.filter((x) => Boolean(resolveGameCoverUrl(x, null, 360)));
        if (!withCov.length) return null;
        // 1. Explicit user-uploaded / user-picked manual cover always wins
        const man = withCov.find((x) => x.cover_source === "manual");
        if (man) return man;
        // 2. When filtering a specific platform, strictly prefer that platform's cover
        if (fPlat) {
          const platMatches = withCov.filter((x) => x.platform === fPlat && (!fSub || (x.sub_platform || "") === fSub));
          if (platMatches.length) {
            platMatches.sort((a, b) => _memberLatestTs(b).localeCompare(_memberLatestTs(a)) || Number(b.total_seconds || 0) - Number(a.total_seconds || 0));
            return platMatches[0];
          }
        }
        // 3. Merged multi-platform view: pick the MOST RECENTLY PLAYED platform's cover
        const sorted = [...withCov].sort((a, b) => {
          const tCmp = _memberLatestTs(b).localeCompare(_memberLatestTs(a));
          if (tCmp !== 0) return tCmp;
          return Number(b.total_seconds || 0) - Number(a.total_seconds || 0);
        });
        return sorted[0];
      };
      const bestCoverGame = _pickPlatformCover(grp) || _pickPlatformCover(siblingPool) || primary;
      const maxLp = grp.reduce((acc, x) => ((x.last_played_at || x.updated_at || "") > acc ? (x.last_played_at || x.updated_at || "") : acc), "");

      displayList.push({
        primary,
        members: grp,
        coverGame: bestCoverGame,
        displaySeconds,
        fullBreakdown: fullMerged.breakdown,
        fullTotalSeconds: fullMerged.totalSeconds,
        groupBreakdown: groupMerged.breakdown,
        displaySessions: grp.reduce((acc, x) => acc + Number(x.session_count || 0), 0),
        displayScreenshots: grp.reduce((acc, x) => acc + Number(x.screenshot_count || 0), 0),
        sortKey: maxLp,
        isGroupedMulti: grp.length > 1,
        focusPlatform: fPlat,
        focusSub: fSub,
        focusEditionId: null,
        focusStatus: primary.status,
      });
    }
    displayList.sort((a, b) => (b.sortKey || "").localeCompare(a.sortKey || ""));
  } else if (!state.libMergeMode && !fPlat && !state.libMergePlatforms) {
    // Unmerged / expanded mode under All Platforms: virtually expand EVERY multi-platform game
    // (including already AI-merged game_editions!) into independent per-platform cards with independent hours!
    for (const g of filteredRaw) {
      const bd = _getGameBreakdown(g);
      const fullTot = bd.reduce((acc, x) => acc + x.seconds, 0);
      if (bd.length > 1) {
        multiPlatCount += 1;
        const eds = g.editions || [];
        for (const b of bd) {
          const matchedEd = eds.find(
            (e) => (e.platform || "") === b.platform && (e.sub_platform || "") === (b.sub_platform || "")
          );
          displayList.push({
            primary: g,
            members: [g],
            coverGame: g,
            displaySeconds: b.seconds,
            fullBreakdown: bd,
            fullTotalSeconds: fullTot,
            groupBreakdown: bd,
            displaySessions: matchedEd && Number(matchedEd.play_count || 0) > 0 ? Number(matchedEd.play_count) : Number(g.session_count || 0),
            displayScreenshots: Number(g.screenshot_count || 0),
            sortKey: (matchedEd && matchedEd.last_played) || g.last_played_at || g.updated_at || "",
            isGroupedMulti: false,
            focusPlatform: b.platform,
            focusSub: b.sub_platform || "",
            focusEditionId: matchedEd ? matchedEd.id : null,
            focusStatus: (matchedEd && matchedEd.status) || g.status,
          });
        }
      } else {
        displayList.push({
          primary: g,
          members: [g],
          coverGame: g,
          displaySeconds: Number(g.total_seconds || 0),
          fullBreakdown: bd,
          fullTotalSeconds: fullTot,
          groupBreakdown: bd,
          displaySessions: Number(g.session_count || 0),
          displayScreenshots: Number(g.screenshot_count || 0),
          sortKey: g.last_played_at || g.updated_at || "",
          isGroupedMulti: false,
          focusPlatform: "",
          focusSub: "",
          focusEditionId: null,
          focusStatus: g.status,
        });
      }
    }
  } else {
    for (const g of filteredRaw) {
      const bd = _getGameBreakdown(g);
      displayList.push({
        primary: g,
        members: [g],
        coverGame: g,
        displaySeconds: Number(g.total_seconds || 0),
        fullBreakdown: bd,
        fullTotalSeconds: bd.reduce((acc, x) => acc + x.seconds, 0),
        groupBreakdown: bd,
        displaySessions: Number(g.session_count || 0),
        displayScreenshots: Number(g.screenshot_count || 0),
        sortKey: g.last_played_at || g.updated_at || "",
        isGroupedMulti: false,
        focusPlatform: "",
        focusSub: "",
        focusEditionId: null,
        focusStatus: g.status,
      });
    }
  }

  if (window.gcSortDisplayList) window.gcSortDisplayList(displayList);
  const grid = $("#gamesGrid");
  if (state._gamesObs) { state._gamesObs.disconnect(); state._gamesObs = null; }
  if (!displayList.length) {
    renderGamesPagers(0, state.gamesPageSize, 1, 1, 0, 0, {
      filterPlatform: fPlat,
      filterSubPlatform: fSub,
      filterInstalled: fInst,
      installedCount,
    });
    if (!(state.games && state.games.length)) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1">
          <div style="font-size:15px;font-weight:700;color:var(--text);margin-bottom:6px">🎮 游戏库还是空的，开启你的游戏编年史吧！</div>
          <div class="muted" style="margin-bottom:14px">支持一键扫描 Steam / Epic / GOG / Xbox / 战网本机库、同步主机云端时长与成就，或手动添加第一款游戏。</div>
          <div class="row-inline" style="justify-content:center;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-sm btn-accent" onclick="openSteamModal()">🔍 扫描本机游戏</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="openPlatformSyncModal()">🔄 多平台数据校准</button>
            <button type="button" class="btn btn-sm btn-ghost" onclick="openAddGameModal()">+ 手动添加游戏</button>
          </div>
        </div>`;
    } else {
      const rawQ = ($("#gameSearch").value || "").trim();
      const aiBtn = rawQ
        ? `<div style="margin-top:10px"><button type="button" class="btn btn-sm btn-accent" onclick="gcAiExpandSearch(document.getElementById('gameSearch').value)">✨ 用 AI 跨语言查找「${esc(rawQ)}」</button></div>`
        : "";
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">没有匹配当前筛选条件的游戏。你可以清空搜索框、切换平台/状态，或点击右上角「+ 添加游戏」。${aiBtn}</div>`;
    }
    state._lastGamesCardIds = [];
    state._lastGamesCardHtmls = [];
    return;
  }

  const pageSize = Number(state.gamesPageSize || 0);
  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(displayList.length / pageSize)) : 1;
  if (state.gamesPage > totalPages) state.gamesPage = totalPages;
  if (state.gamesPage < 1) state.gamesPage = 1;
  const startIdx = pageSize > 0 ? (state.gamesPage - 1) * pageSize : 0;
  const endIdx = pageSize > 0 ? Math.min(displayList.length, startIdx + pageSize) : displayList.length;
  const pageSlice = displayList.slice(startIdx, endIdx);

  const renderOneGameCard = (item) => {
    const g = item.primary;
    const covSrc = resolveGameCoverUrl(item.coverGame, null, 360, fPlat, fSub);
    const cov = covSrc
      ? `<img src="${esc(covSrc)}" alt="${esc(g.name)}" loading="lazy" decoding="async" />`
      : `<div class="game-cover-fallback">${esc(g.name.slice(0, 2))}</div>`;
    const cardStatus = item.focusStatus || g.status;
    const stLabel = state.presets.status_labels[cardStatus] || cardStatus;
    const isCloudNonLocal = item.members.every((m) =>
      !m.installed_local
      && !m.auto_capture
      && !(m.process_names && m.process_names.length)
      && (Boolean(m.playtime_source)
        || (m.notes || "").includes("云端")
        || ["PlayStation", "Switch / NS2", "Xbox 主机", "Steam", "Epic Games", "GOG", "Ubisoft", "EA App"].includes(m.platform)
        || (m.platform === "Xbox / XGP" && ["XSX", "Xbox One", "Xbox 360", "Xbox Series"].includes(m.sub_platform || "")))
    );
    const ivText = isCloudNonLocal
      ? "☁ 非本机"
      : (!g.auto_capture
        ? "关闭截屏"
        : (g.capture_interval ? `${g.capture_interval}s/帧` : `默认${defIv}s`));
    const ivCls = isCloudNonLocal
      ? "badge-cyan"
      : (!g.auto_capture ? "" : (g.capture_interval ? "badge-cyan" : "badge-green"));
    const isSel = state.libMergeMode && state.libMergeSelected.has(g.id);
    const cardClick = state.libMergeMode ? `toggleLibMergeSelect(${g.id})` : `openGameDetail(${g.id})`;

    const activeP = item.focusPlatform || fPlat || "";
    const activeS = item.focusSub || fSub || "";
    const hasCal = item.members.some((m) => m.use_platform_playtime && Number(m.platform_playtime_seconds || 0) > Number(m.recorded_seconds || 0));
    const bdSummary = item.fullBreakdown
      .map((b) => `${getPlatformMeta(b.platform, b.sub_platform).fullLabel} ${fmtHours(b.seconds)}h${b.source ? `(${b.source})` : ""}`)
      .join(" · ");
    let timeTitle = "";
    if (activeP) {
      const pm = getPlatformMeta(activeP, activeS);
      timeTitle = item.fullBreakdown.length > 1
        ? `${pm.fullLabel} 独立时长 ${fmtHours(item.displaySeconds)}h（全平台合计 ${fmtHours(item.fullTotalSeconds)}h：${bdSummary}）`
        : `${pm.fullLabel} 时长 ${fmtHours(item.displaySeconds)}h${g.playtime_source ? `（${g.playtime_source}）` : ""}`;
    } else if (item.fullBreakdown.length > 1) {
      timeTitle = `全平台合计 ${fmtHours(item.displaySeconds)}h：${bdSummary}`;
    } else if (hasCal) {
      timeTitle = `官方校准 ${fmtHours(g.platform_playtime_seconds)}h（${g.playtime_source || "平台"}）· 本机实录 ${fmtHours(g.recorded_seconds)}h`;
    } else {
      timeTitle = `本机累计 ${fmtHours(item.displaySeconds)}h`;
    }

    const platStripHtml = renderPlatformStripHtml(
      activeP ? item.fullBreakdown : item.groupBreakdown,
      { activePlatform: activeP, activeSub: activeS }
    );
    const bestAch = item.members.reduce(
      (best, m) => (Number(m.achievements_total || 0) > Number(best.t || 0)
        ? { u: Number(m.achievements_unlocked || 0), t: Number(m.achievements_total || 0) }
        : best),
      { u: 0, t: 0 }
    );
    const bestYear = g.release_year || (item.members.find((m) => m.release_year) || {}).release_year || "";
    const extraMeta = [
      (!activeP && g.edition_count > 1) ? `<span style="color:var(--accent);font-weight:700">🗂 ${g.edition_count}版</span>` : "",
      (activeP && !fPlat && item.fullBreakdown.length > 1) ? `<span style="color:var(--cyan);font-weight:700">单平台展开</span>` : "",
      bestYear ? `${bestYear}` : "",
      bestAch.t ? `🏆${bestAch.u}/${bestAch.t}` : "",
      g.rating ? `★${g.rating}` : "",
    ].filter(Boolean).join(" · ");
    const trackCall = item.focusEditionId ? `startManualTrack(${g.id}, ${item.focusEditionId})` : `startManualTrack(${g.id})`;
    const rarBest = window.gcBestRarityOf ? window.gcBestRarityOf(item.members) : null;

    return `
      <div class="game-card ${isSel ? "merge-selected" : ""}" data-gid="${g.id}" onclick="${cardClick}">
        <div class="game-cover-wrap">
          ${cov}
          ${state.libMergeMode ? `
            <div class="gc-check-overlay" onclick="event.stopPropagation()">
              <input type="checkbox" class="merge-chk" ${isSel ? "checked" : ""} onchange="toggleLibMergeSelect(${g.id})" />
            </div>
          ` : `<span class="badge badge-tl ${cardStatus === "perfect" ? "badge-gold" : ""}">${esc(stLabel)}</span>`}
          <span class="badge badge-tr ${ivCls}">${esc(ivText)}</span>
          ${rarBest && window.gcRarityChip ? `<span class="rt-card-chip">${window.gcRarityChip(rarBest.gc_rarity, rarBest.gc_score)}</span>` : ""}
        </div>
        <div class="game-card-body">
          <div class="game-card-title" title="${esc(g.name)}">${esc(g.name)}</div>
          <div class="game-card-meta">
            <span title="${esc(timeTitle)}">⏱ ${fmtHours(item.displaySeconds)}h${hasCal ? `<sup style="color:var(--accent);font-size:9px;margin-left:1px">✓</sup>` : ""}</span>
            <span>🎲 ${item.displaySessions} 次</span>
            <span>📷 ${item.displayScreenshots} 帧</span>
          </div>
          <div class="game-card-plats">
            ${platStripHtml}
          </div>
          ${extraMeta ? `<div class="muted game-card-extra">${extraMeta}</div>` : ""}
        </div>
        <div class="game-card-foot" onclick="event.stopPropagation()">
          <button class="btn btn-sm btn-outline" style="flex:1" onclick="${trackCall}">▶ 记录</button>
          <button class="btn btn-sm btn-ghost" onclick="openEditGameModal(${g.id})">编辑</button>
        </div>
      </div>
    `;
  };

  const prevGridY = (state.activeView === "games" && !_isRestoringScroll) ? _getScrollY() : 0;
  const isShelfMode = typeof window.gcGetLibViewMode === "function" && window.gcGetLibViewMode() === "shelf" && typeof window.gcRenderPhysicalShelf === "function";
  if (isShelfMode) {
    window.gcRenderPhysicalShelf(pageSlice, {
      fPlat,
      fSub,
      libMergeMode: state.libMergeMode,
      libMergeSelected: state.libMergeSelected,
    });
    state._lastGamesCardIds = [];
    state._lastGamesCardHtmls = [];
    renderGamesPagers(displayList.length, pageSize, state.gamesPage, totalPages, startIdx, endIdx, {
      filterPlatform: fPlat,
      filterSubPlatform: fSub,
      filterInstalled: fInst,
      installedCount,
      multiPlatCount,
    });
    if (prevGridY > 0 && state.activeView === "games" && !_isRestoringScroll) {
      const afterY = _getScrollY();
      if (Math.abs(afterY - prevGridY) > 4) _setScrollY(prevGridY);
    }
    return;
  }
  grid.classList.remove("vnext-shelf-active");
  const nextIds = pageSlice.map((it) => String(it.primary.id));
  const nextHtmls = pageSlice.map(renderOneGameCard);
  const prevIds = state._lastGamesCardIds || [];
  const prevHtmls = state._lastGamesCardHtmls || [];
  const sameOrder = grid.children.length === nextIds.length && prevIds.length === nextIds.length && nextIds.every((id, idx) => id === prevIds[idx]);

  if (sameOrder) {
    let changed = 0;
    const tmp = document.createElement("div");
    for (let i = 0; i < nextHtmls.length; i++) {
      if (nextHtmls[i] !== prevHtmls[i]) {
        tmp.innerHTML = nextHtmls[i];
        const newEl = tmp.firstElementChild;
        if (newEl && grid.children[i]) {
          grid.children[i].replaceWith(newEl);
          changed += 1;
        }
      }
    }
    if (changed > 0 && window.gcDecorateGameCards) window.gcDecorateGameCards();
  } else {
    grid.innerHTML = nextHtmls.join("");
    if (window.gcDecorateGameCards) window.gcDecorateGameCards();
    // Snappy 18ms stagger entrance for first 14 visible cards only while viewing #games, then clean up class!
    if (state.activeView === "games") {
      const cards = grid.children;
      const lim = Math.min(14, cards.length);
      const stagSeq = (state._staggerSeq = (state._staggerSeq || 0) + 1);
      for (let i = 0; i < lim; i++) {
        cards[i].style.setProperty("--gc-stagger", String(i));
        cards[i].classList.add("gc-stagger-in");
      }
      if (lim > 0) {
        setTimeout(() => {
          if (stagSeq !== state._staggerSeq) return;
          for (let i = 0; i < grid.children.length; i++) {
            grid.children[i].classList.remove("gc-stagger-in");
          }
        }, 260 + lim * 18 + 80);
      }
    }
  }
  state._lastGamesCardIds = nextIds;
  state._lastGamesCardHtmls = nextHtmls;

  renderGamesPagers(displayList.length, pageSize, state.gamesPage, totalPages, startIdx, endIdx, {
    filterPlatform: fPlat,
    filterSubPlatform: fSub,
    filterInstalled: fInst,
    installedCount,
    multiPlatCount,
  });
  if (prevGridY > 0 && state.activeView === "games" && !_isRestoringScroll) {
    const afterY = _getScrollY();
    if (Math.abs(afterY - prevGridY) > 4) _setScrollY(prevGridY);
  }
}

window.startManualTrack = async (gameId, editionId = null, hwnd = null) => {
  try {
    const qs = new URLSearchParams();
    if (editionId) qs.set("edition_id", String(editionId));
    if (hwnd) qs.set("hwnd", String(hwnd));
    const qstr = qs.toString() ? `?${qs.toString()}` : "";
    const st = await api(`/api/tracker/start/${gameId}${qstr}`, { method: "POST" });
    renderStatus(st);
    toast(editionId ? "已开始记录该版本的游玩历程！" : "已开始手动记录本次游玩！");
  } catch (e) { toast(e.message, true); }
};

function renderGameEditionsPanel(g) {
  const listEl = $("#detailEditionsList");
  const panelEl = $("#detailEditionsPanel");
  if (!listEl || !panelEl) return;
  const eds = g.editions || [];
  if (!eds.length) {
    listEl.innerHTML = `<div class="muted" style="font-size:12.5px">当前仅有单一版本（${esc(g.sub_platform ? `${g.platform} · ${g.sub_platform}` : g.platform)}）。如果这款游戏你还玩过其它平台、汉化版、复刻版或 Hack 改版，点右上角「+ 添加新版本」或在游戏库勾选合并即可分别记录独立进度。</div>`;
    return;
  }
  const stEntries = Object.entries(state.presets.status_labels || {});
  listEl.innerHTML = eds.map((ed) => {
    const platBadgeHtml = renderPlatformBadgeHtml(
      { platform: ed.platform, sub_platform: ed.sub_platform || "", seconds: ed.playtime_seconds || 0 },
      { showName: true, useFullLabel: true }
    );
    const hrsVal = (Number(ed.playtime_seconds || 0) / 3600).toFixed(1);
    const saveBadge = ed.save_path
      ? `<span class="badge badge-cyan" title="${esc(ed.save_path)}${ed.save_updated_at ? ` (${esc(ed.save_updated_at)})` : ""}">💾 有存档</span>`
      : "";
    const lpTxt = ed.last_played ? `最近游玩 ${ed.last_played.slice(0, 10)}` : "";
    const metaParts = [ed.emulator_name, ed.region_tag, ed.source_label, lpTxt].filter(Boolean);
    return `
      <div class="edition-row" data-eid="${ed.id}">
        <div class="ed-info">
          <div class="ed-title-line">
            ${platBadgeHtml}
            <span>${esc(ed.edition_label || "原版")}</span>
            ${saveBadge}
          </div>
          <div class="ed-meta-line" title="${esc(ed.rom_path || metaParts.join(" · "))}">${esc(metaParts.join(" · ") || "独立版本进度")}</div>
        </div>
        <select class="input input-sm" onchange="updateEditionField(${ed.id}, { status: this.value })" title="此版本独立状态">
          ${stEntries.map(([k, v]) => `<option value="${k}" ${ed.status === k ? "selected" : ""}>${esc(v)}</option>`).join("")}
        </select>
        <div class="row-inline" style="gap:4px">
          <input type="number" class="input input-sm" style="width:68px" min="0" step="0.1" value="${hrsVal}"
            onchange="updateEditionField(${ed.id}, { playtime_seconds: Math.max(0, Math.round(Number(this.value || 0) * 3600)) })" title="此版本游玩时长(小时)" />
          <span class="muted">h</span>
        </div>
        <input type="text" class="input input-sm" value="${esc(ed.progress_note || "")}" placeholder="此版本进度备注（如：第3章/二周目）..."
          onchange="updateEditionField(${ed.id}, { progress_note: this.value.trim() })" />
        <div class="ed-actions">
          <button type="button" class="btn btn-sm btn-outline" onclick="startManualTrack(${g.id}, ${ed.id})" title="开始记录此版本的本次游玩">▶</button>
          ${eds.length > 1 ? `<button type="button" class="btn btn-sm btn-ghost" onclick="splitEdition(${ed.id})" title="将该版本拆回独立游戏卡片">拆分</button>` : ""}
          <button type="button" class="btn btn-sm btn-danger" onclick="deleteEdition(${ed.id})" title="移除此版本条目">删</button>
        </div>
      </div>
    `;
  }).join("");
}

window.updateEditionField = async (eid, patch) => {
  try {
    const res = await api(`/api/editions/${eid}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res && res.game) syncCachedGame(res.game);
    toast("版本进度已保存");
  } catch (e) { toast(e.message, true); }
};

window.splitEdition = async (eid) => {
  const ok = await showConfirm("确定把这个版本从当前游戏拆出，变成游戏库里的一张独立游戏卡片吗？", {
    title: "拆分游戏版本",
    okText: "确认拆分",
    danger: false,
  });
  if (!ok) return;
  try {
    const res = await api(`/api/editions/${eid}/split`, { method: "POST" });
    toast(`已拆出独立游戏《${res.new_game ? res.new_game.name : ""}》！`);
    if (state.activeGameId) openGameDetail(state.activeGameId);
  } catch (e) { toast(e.message, true); }
};

window.deleteEdition = async (eid) => {
  const ok = await showConfirm("确定移除这条版本进度记录吗？（不会删除硬盘里的 ROM 或存档文件）", {
    title: "移除版本记录",
    okText: "确认移除",
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/editions/${eid}`, { method: "DELETE" });
    toast("已移除该版本记录");
    if (state.activeGameId) openGameDetail(state.activeGameId);
  } catch (e) { toast(e.message, true); }
};

window.mergeSiblingPlatformGames = async (targetId, siblingIds) => {
  const srcIds = (siblingIds || []).map(Number).filter((id) => id > 0 && id !== Number(targetId));
  if (!srcIds.length) return;
  const ok = await showConfirm(
    `将把其它 ${srcIds.length} 个平台的同名档案合并进当前条目，每个平台都会保留独立的子版本进度与独立时长；全平台视图自动汇总总时长，筛选单平台时仍只显示该平台独立时长。`,
    { title: "合并为多平台统一档案", okText: "确认合并（保留独立时长）", danger: false }
  );
  if (!ok) return;
  try {
    const res = await api("/api/games/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_game_ids: srcIds, target_game_id: Number(targetId), as_edition: true }),
    });
    toast(`已合并为多平台统一档案《${res.game.name}》（共 ${res.game.edition_count} 个平台版本）`);
    state.games = await api("/api/games");
    openGameDetail(res.game.id);
  } catch (e) { toast(e.message, true); }
};

window.markSiblingNotSameGame = async (gameId, siblingIds) => {
  const allIds = [Number(gameId), ...(siblingIds || []).map(Number)].filter((x) => x > 0);
  if (allIds.length < 2) return;
  const ok = await showConfirm(
    "标记后，这些条目将被视为独立作品（如原版与完全重制版），在游戏库的「合并同名多平台」视图中不再自动归为同一张卡片。",
    { title: "标记为独立作品", okText: "确认保持独立", danger: false }
  );
  if (!ok) return;
  try {
    await api("/api/games/ai-merge/exclude", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game_ids: allIds, category: "remake", reason: "用户手动标记为独立作品/重制版" }),
    });
    state.settings = await api("/api/settings");
    toast("已写入防误合并规则，这些条目将始终保持独立！");
    openGameDetail(Number(gameId));
  } catch (e) { toast(e.message, true); }
};

/* --- AI Multi-Platform & Port/Remaster vs Remake Modal Controller --- */
let _aimPollTimer = null;
let _aimActiveTaskId = null;

function _setAiMergeProgress(visible, pct = 0, text = "") {
  const box = $("#aiMergeProgressBox");
  if (!box) return;
  box.style.display = visible ? "block" : "none";
  if (!visible) return;
  const p = Math.max(4, Math.min(100, Number(pct || 0)));
  if ($("#aiMergeProgressPct")) $("#aiMergeProgressPct").textContent = `${Math.round(p)}%`;
  if ($("#aiMergeProgressFill")) $("#aiMergeProgressFill").style.width = `${p}%`;
  if ($("#aiMergeProgressText") && text) $("#aiMergeProgressText").textContent = text;
}

function _stopAiMergePolling() {
  if (_aimPollTimer) {
    clearInterval(_aimPollTimer);
    _aimPollTimer = null;
  }
  _aimActiveTaskId = null;
}

function _watchAiMergeTask(taskId) {
  _stopAiMergePolling();
  _aimActiveTaskId = taskId;
  const runBtn = $("#btnRunAiMergeAnalyze");
  if (runBtn) runBtn.disabled = true;
  let tickBusy = false;
  const tick = async () => {
    const modalEl = $("#aiMergeModal");
    if (!modalEl || !modalEl.classList.contains("open")) {
      _stopAiMergePolling();
      return;
    }
    if (document.hidden || tickBusy) return;
    tickBusy = true;
    try {
      const tr = await api("/api/tasks");
      const t = (tr.tasks || []).find((x) => x.id === _aimActiveTaskId);
      if (!t) {
        _stopAiMergePolling();
        _setAiMergeProgress(false);
        if (runBtn) runBtn.disabled = false;
        return;
      }
      if (t.status === "queued" || t.status === "running") {
        _setAiMergeProgress(true, t.progress || 8, t.detail || "AI 正在分析全平台游戏库...");
      } else {
        _stopAiMergePolling();
        if (runBtn) runBtn.disabled = false;
        if (t.status === "done") {
          _setAiMergeProgress(true, 100, t.detail || "分析完成！");
          state.settings = await api("/api/settings");
          await loadAiMergeCached(true);
          setTimeout(() => _setAiMergeProgress(false), 800);
        } else {
          _setAiMergeProgress(false);
        }
      }
    } catch { }
    finally { tickBusy = false; }
  };
  _aimPollTimer = setInterval(tick, 700);
  tick();
}

async function loadAiMergeCached(selectAllByDefault = true) {
  try {
    const res = await api("/api/games/ai-merge/cached");
    state.aiMergeData = res && res.has_cache ? res.data : null;
    state.aiMergeMergedCount = Number((res && res.merged_multiplat_count) || 0);
    if (state.aiMergeData && Array.isArray(state.aiMergeData.merge_suggestions)) {
      if (selectAllByDefault) {
        // Safety: only auto-check non-retro high-confidence matches by default;
        // cross-era retro/emulator matches & medium-confidence suggestions require explicit user tick!
        state.aiMergeSelectedIds = new Set(
          state.aiMergeData.merge_suggestions
            .filter((g) => !g.includes_retro && (g.confidence || "high") === "high")
            .map((g) => g.id)
        );
      } else {
        const valid = new Set(state.aiMergeData.merge_suggestions.map((g) => g.id));
        state.aiMergeSelectedIds = new Set([...state.aiMergeSelectedIds].filter((id) => valid.has(id)));
      }
      for (const grp of state.aiMergeData.merge_suggestions) {
        if (!state.aiMergeTargetMap[grp.id] || !grp.game_ids.includes(Number(state.aiMergeTargetMap[grp.id]))) {
          state.aiMergeTargetMap[grp.id] = Number(grp.target_id || grp.game_ids[0]);
        }
      }
    }
    renderAiMergeModal();
    return state.aiMergeData;
  } catch (e) {
    toast("读取 AI 分析缓存失败：" + e.message, true);
    return null;
  }
}

async function openAiMergeModal() {
  openModal("aiMergeModal");
  if ($("#aiMergeSearch")) $("#aiMergeSearch").value = "";
  await loadAiMergeCached(true);
  // If an AI merge analysis task is already running in background, immediately attach live in-modal progress!
  try {
    const tr = await api("/api/tasks");
    const running = (tr.tasks || []).find((t) => t.kind === "ai_merge_analyze" && (t.status === "queued" || t.status === "running"));
    if (running) _watchAiMergeTask(running.id);
    else _setAiMergeProgress(false);
  } catch { }
}

function renderAiMergeModal() {
  const data = state.aiMergeData;
  const statusEl = $("#aiMergeStatusLine");
  const listEl = $("#aiMergeListBox");
  const cntMergeEl = $("#aiMergeCntMerge");
  const cntBlockedEl = $("#aiMergeCntBlocked");
  const selAllWrap = $("#aiMergeSelectAllWrap");
  const chkAll = $("#aiMergeChkAll");
  const applyBtn = $("#btnApplyAiMerges");
  const footEl = $("#aiMergeFootSummary");
  const clearCacheBtn = $("#btnClearAiMergeCache");
  const resetMergedBtn = $("#btnResetAiMerged");
  if (!listEl) return;

  const mergedCnt = Number(state.aiMergeMergedCount || 0);
  if (resetMergedBtn) {
    resetMergedBtn.style.display = mergedCnt > 0 ? "" : "none";
    resetMergedBtn.textContent = `↩ 拆回已合并 (${mergedCnt})`;
  }
  const exclCntNow = (state.settings && Array.isArray(state.settings.ai_merge_exclusions)) ? state.settings.ai_merge_exclusions.length : 0;
  if (clearCacheBtn) {
    clearCacheBtn.disabled = !data && exclCntNow === 0;
  }

  $$(".ai-merge-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.aiMergeTab));

  if (!data) {
    if (cntMergeEl) cntMergeEl.textContent = "0";
    if (cntBlockedEl) cntBlockedEl.textContent = "0";
    if (selAllWrap) selAllWrap.style.display = "none";
    if (applyBtn) applyBtn.disabled = true;
    if (footEl) footEl.textContent = "尚未运行 AI 分析";
    if (statusEl) {
      const exclCnt = (state.settings && Array.isArray(state.settings.ai_merge_exclusions)) ? state.settings.ai_merge_exclusions.length : 0;
      statusEl.textContent = exclCnt > 0 ? `当前已生效 ${exclCnt} 条重制版/独立作品防误合并规则` : "";
    }
    listEl.innerHTML = `<div class="empty-state">点击上方「✨ 开始 AI 全库分析」，AI 将扫描你的全平台游戏库（含 PC、主机、掌机实机与模拟器），智能区分纯粹的移植/复刻版与完全重制版。</div>`;
    return;
  }

  const mergesAll = data.merge_suggestions || [];
  const blockedAll = data.blocked_groups || [];
  if (cntMergeEl) cntMergeEl.textContent = String(mergesAll.length);
  if (cntBlockedEl) cntBlockedEl.textContent = String(blockedAll.length);

  const sq = ($("#aiMergeSearch") ? $("#aiMergeSearch").value : "").trim().toLowerCase();
  const matchGroupSearch = (grp) => {
    if (!sq) return true;
    const hay = [
      grp.suggested_name || "",
      grp.reason || "",
      grp.relation_label || "",
      grp.category_label || "",
      ...(grp.games || []).map((x) => `${x.name} ${x.platform} ${x.sub_platform || ""}`),
    ].join(" ").toLowerCase();
    return hay.includes(sq);
  };
  const merges = mergesAll.filter(matchGroupSearch);
  const blocked = blockedAll.filter(matchGroupSearch);

  if (statusEl) {
    statusEl.innerHTML = `上次分析：<strong>${esc((data.analyzed_at || "").slice(0, 16))}</strong> · 模型 <code>${esc(data.model || "")}</code> · 扫描 <strong>${data.total_games_scanned || 0}</strong> 款游戏（发现 ${data.candidate_clusters || 0} 组候选${data.cross_lang_found ? `，含 ${data.cross_lang_found} 组跨语言配对` : ""}）`;
  }

  const selCountAll = mergesAll.filter((m) => state.aiMergeSelectedIds.has(m.id)).length;
  const selCountVis = merges.filter((m) => state.aiMergeSelectedIds.has(m.id)).length;
  if (selAllWrap) selAllWrap.style.display = (state.aiMergeTab === "merge" && merges.length > 0) ? "inline-flex" : "none";
  if (chkAll) {
    chkAll.checked = merges.length > 0 && selCountVis === merges.length;
    chkAll.indeterminate = selCountVis > 0 && selCountVis < merges.length;
  }
  if (applyBtn) {
    applyBtn.disabled = selCountAll === 0;
    applyBtn.textContent = selCountAll > 0 ? `🔗 合并已选 ${selCountAll} 组多平台档案` : "🔗 合并已选多平台组";
  }
  if (footEl) {
    footEl.textContent = state.aiMergeTab === "merge"
      ? `已勾选 ${selCountAll} / ${mergesAll.length} 组${sq ? `（当前筛选显示 ${merges.length} 组）` : ""} · 合并时自动以「一游多版」保留各平台独立时长`
      : `共拦截 ${blockedAll.length} 组重制版 / 独立作品${sq ? `（当前筛选显示 ${blocked.length} 组）` : ""}，已自动写入防误合并规则`;
  }

  const prevScroll = listEl.scrollTop;
  if (state.aiMergeTab === "merge") {
    if (!merges.length) {
      listEl.innerHTML = `<div class="empty-state">${sq ? `没有匹配「${esc(sq)}」的合并建议。` : "当前没有待处理的 AI 合并建议（已合并或全库已整洁）！点击右上角「✨ 开始 AI 全库分析」可重新扫描。"}</div>`;
      return;
    }
    listEl.innerHTML = merges.map((grp) => {
      const checked = state.aiMergeSelectedIds.has(grp.id);
      const targetId = Number(state.aiMergeTargetMap[grp.id] || grp.target_id || (grp.game_ids || [])[0]);
      const relCls = grp.relation === "port_remaster" ? "badge-cyan" : "badge-green";
      const sumHrs = (grp.games || []).reduce((acc, x) => acc + Number(x.hours || 0), 0);
      const memberRows = (grp.games || []).map((gm) => {
        const isTarget = Number(gm.id) === targetId;
        const pBadge = renderPlatformBadgeHtml(
          { platform: gm.platform, sub_platform: gm.sub_platform || "", seconds: gm.total_seconds || 0 },
          { showName: true, useFullLabel: true, compact: true }
        );
        return `
          <label class="aim-member-row ${isTarget ? "is-target" : ""}">
            <input type="radio" name="aim_tgt_${esc(grp.id)}" value="${Number(gm.id)}" ${isTarget ? "checked" : ""}
              data-grp-id="${esc(grp.id)}" onchange="setAiMergeGroupTarget(this.dataset.grpId, Number(this.value))" />
            ${pBadge}
            <span class="aim-member-name" title="${esc(gm.name)}">${esc(gm.name)}</span>
            <span class="muted aim-member-meta">⏱ ${Number(gm.hours || 0).toFixed(1)}h${gm.session_count ? ` · ${gm.session_count}次` : ""}${gm.release_year ? ` · ${gm.release_year}` : ""}</span>
            ${isTarget ? `<span class="badge badge-green" style="font-size:10px">保留主条目</span>` : ""}
          </label>
        `;
      }).join("");

      return `
        <div class="aim-card ${checked ? "selected" : ""}">
          <div class="aim-card-head">
            <label class="aim-chk-label">
              <input type="checkbox" ${checked ? "checked" : ""} data-grp-id="${esc(grp.id)}" onchange="toggleAiMergeGroupSelect(this.dataset.grpId, this.checked)" />
              <strong>${esc(grp.suggested_name || (grp.games[0] && grp.games[0].name) || "")}</strong>
            </label>
            <span class="badge ${relCls}">${esc(grp.relation_label || "同作多平台")}</span>
            ${grp.includes_retro ? `<span class="badge badge-gold" title="涉及复古模拟器/掌机，默认不自动勾选，请人工确认不是重制版后再勾选">🕹 含模拟器/掌机 · 请复核</span>` : ""}
            ${grp.confidence && grp.confidence !== "high" ? `<span class="badge badge-gold">⚠ 置信度中 · 请复核</span>` : ""}
            <span class="muted">汇总约 ${sumHrs.toFixed(1)}h</span>
            <div class="spacer"></div>
            <button type="button" class="btn btn-sm btn-ghost" data-gids="${esc(JSON.stringify((grp.game_ids || []).map(Number)))}" data-grp-id="${esc(grp.id)}" onclick="excludeAiMergeGroup(JSON.parse(this.dataset.gids || '[]'), this.dataset.grpId)" title="若你认为这组不应合并（如重制版），点击记入防误合并规则">设为独立</button>
          </div>
          <div class="aim-reason">💡 AI 判定：${esc(grp.reason || "")}</div>
          <div class="aim-members">${memberRows}</div>
        </div>
      `;
    }).join("");
  } else {
    if (!blocked.length) {
      listEl.innerHTML = `<div class="empty-state">${sq ? `没有匹配「${esc(sq)}」的拦截记录。` : "本次分析中未检测到需要拦截的重制版或同名独立作品。"}</div>`;
      return;
    }
    listEl.innerHTML = blocked.map((blk) => {
      const isUser = blk.source === "user";
      const catCls = isUser ? "badge-cyan" : (blk.category === "remake" ? "badge-danger" : "badge-gold");
      const memberChips = (blk.games || []).map((gm) => {
        const pBadge = renderPlatformBadgeHtml(
          { platform: gm.platform, sub_platform: gm.sub_platform || "", seconds: gm.total_seconds || 0 },
          { showName: true, useFullLabel: true, compact: true }
        );
        return `<div class="aim-blocked-item">${pBadge} <a href="javascript:void(0)" class="aim-blocked-name" onclick="closeModal('aiMergeModal');openGameDetail(${Number(gm.id)})" title="查看该游戏详情">${esc(gm.name)}</a> <span class="muted">(${Number(gm.hours || 0).toFixed(1)}h${gm.release_year ? ` · ${gm.release_year}` : ""})</span></div>`;
      }).join("");
      return `
        <div class="aim-card aim-card-blocked">
          <div class="aim-card-head">
            <span class="badge ${catCls}">${isUser ? "👤" : "🚫"} ${esc(blk.category_label || "不可合并")}</span>
            <span class="muted">${(blk.games || []).length} 款保持独立</span>
            <div class="spacer"></div>
            <button type="button" class="btn btn-sm btn-ghost" data-gids="${esc(JSON.stringify((blk.game_ids || []).map(Number)))}" data-blk-id="${esc(blk.id)}" onclick="unexcludeAiMergeGroup(JSON.parse(this.dataset.gids || '[]'), this.dataset.blkId)" title="移除该组防合并规则，下次分析或手动合并时可重新归并">解除拦截</button>
          </div>
          <div class="aim-reason">${isUser ? "📌 独立规则：" : "🛡 AI 拦截理由："}${esc(blk.reason || "")}</div>
          <div class="aim-blocked-list">${memberChips}</div>
        </div>
      `;
    }).join("");
  }
  listEl.scrollTop = prevScroll;
}

window.toggleAiMergeGroupSelect = (grpId, checked) => {
  if (checked) state.aiMergeSelectedIds.add(grpId);
  else state.aiMergeSelectedIds.delete(grpId);
  renderAiMergeModal();
};

window.setAiMergeGroupTarget = (grpId, targetId) => {
  state.aiMergeTargetMap[grpId] = Number(targetId);
  renderAiMergeModal();
};

window.excludeAiMergeGroup = async (gameIds, grpId) => {
  try {
    await api("/api/games/ai-merge/exclude", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game_ids: gameIds, category: "remake", reason: "用户手动判定为独立作品/重制版" }),
    });
    if (state.aiMergeData && Array.isArray(state.aiMergeData.merge_suggestions)) {
      const moved = state.aiMergeData.merge_suggestions.find((x) => x.id === grpId);
      state.aiMergeData.merge_suggestions = state.aiMergeData.merge_suggestions.filter((x) => x.id !== grpId);
      state.aiMergeSelectedIds.delete(grpId);
      if (moved) {
        state.aiMergeData.blocked_groups = state.aiMergeData.blocked_groups || [];
        state.aiMergeData.blocked_groups.unshift({
          id: `b_usr_${Date.now()}`,
          game_ids: moved.game_ids,
          category: "remake",
          category_label: "用户标记保留独立",
          source: "user",
          reason: "已手动标记为独立作品/重制版，后续分析不再建议合并。",
          games: moved.games,
        });
      }
    }
    state.settings = await api("/api/settings");
    renderAiMergeModal();
    renderGamesGrid();
    toast("已永久设为独立，后续打开或重新分析均不再提示合并");
  } catch (e) { toast(e.message, true); }
};

window.unexcludeAiMergeGroup = async (gameIds, blkId) => {
  try {
    await api("/api/games/ai-merge/unexclude", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game_ids: gameIds }),
    });
    if (state.aiMergeData && Array.isArray(state.aiMergeData.blocked_groups)) {
      const idKey = [...(gameIds || [])].map(Number).sort((a, b) => a - b).join(",");
      state.aiMergeData.blocked_groups = state.aiMergeData.blocked_groups.filter(
        (x) => x.id !== blkId && [...(x.game_ids || [])].map(Number).sort((a, b) => a - b).join(",") !== idKey
      );
    }
    state.settings = await api("/api/settings");
    renderAiMergeModal();
    renderGamesGrid();
    toast("已解除该组独立拦截，重新分析后可重新评估");
  } catch (e) { toast(e.message, true); }
};

async function runAiMergeAnalysis() {
  const incEmu = $("#aiMergeIncEmu") ? $("#aiMergeIncEmu").checked : true;
  const incXlang = $("#aiMergeIncXlang") ? $("#aiMergeIncXlang").checked : true;
  try {
    const res = await api("/api/games/ai-merge/analyze?async_mode=true", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ include_emulators: incEmu, include_cross_language: incXlang }),
    });
    if (res && res.async && res.task) {
      const started = attachSubmittedTask(res.task, false);
      _watchAiMergeTask(res.task.id);
      if (started) toast("AI 多平台合并分析已启动，可在弹窗内或右下角查看实时进度！");
    }
  } catch (e) {
    toast("启动 AI 分析失败：" + e.message, true);
  }
}

async function applySelectedAiMerges() {
  const data = state.aiMergeData;
  if (!data || !Array.isArray(data.merge_suggestions)) return;
  const chosen = data.merge_suggestions.filter((m) => state.aiMergeSelectedIds.has(m.id));
  if (!chosen.length) return toast("请至少勾选 1 组要合并的多平台游戏", true);
  const ok = await showConfirm(
    `将合并已勾选的 ${chosen.length} 组多平台游戏（每组均自动启用「一游多版」，保留各平台独立时长与独立版本进度）。确认继续吗？`,
    { title: "执行 AI 多平台合并", okText: `确认合并 ${chosen.length} 组`, danger: false }
  );
  if (!ok) return;

  const payload = chosen.map((grp) => {
    const targetId = Number(state.aiMergeTargetMap[grp.id] || grp.target_id || grp.game_ids[0]);
    const sourceIds = grp.game_ids.map(Number).filter((id) => id !== targetId);
    return { target_id: targetId, source_ids: sourceIds };
  }).filter((g) => g.target_id && g.source_ids.length);

  try {
    const res = await api("/api/games/ai-merge/apply?async_mode=true", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groups: payload }),
    });
    if (res && res.async && res.task) {
      attachSubmittedTask(res.task, true);
      closeModal("aiMergeModal");
      toast(`已在后台开始合并 ${payload.length} 组多平台游戏...`);
    } else {
      toast(`合并完成！已归并 ${res.merged_groups} 组（共 ${res.merged_rows} 条跨平台记录）`);
      await loadGames();
      await loadAiMergeCached(false);
    }
  } catch (e) { toast("执行合并失败：" + e.message, true); }
}

async function clearAiMergeCacheAndRules() {
  const ok = await showConfirm(
    "将清空上次 AI 分析缓存及 AI 自动生成的拦截规则，同时自动保留你手动点击「设为独立」的规则（不会改动游戏库中的任何游戏或已合并档案）。确定继续吗？",
    { title: "清空 AI 分析缓存", okText: "确认清空", danger: false }
  );
  if (!ok) return;
  try {
    const res = await api("/api/games/ai-merge/clear-cache?clear_exclusions=true&preserve_user_exclusions=true", { method: "POST" });
    state.aiMergeData = null;
    state.aiMergeSelectedIds.clear();
    state.settings = await api("/api/settings");
    renderAiMergeModal();
    renderGamesGrid();
    const keepTxt = res.preserved_user_exclusions ? `（已保留 ${res.preserved_user_exclusions} 条手动设为独立规则）` : "";
    toast(`已清空 AI 合并分析缓存${res.cleared_exclusions ? `及 ${res.cleared_exclusions} 条 AI 拦截规则` : ""}${keepTxt}`);
  } catch (e) { toast("清空失败：" + e.message, true); }
}

async function resetAllAiMergedMultiplat() {
  const cnt = Number(state.aiMergeMergedCount || 0);
  if (cnt <= 0) return toast("当前没有已合并的多平台档案");
  const ok = await showConfirm(
    `检测到 ${cnt} 组已合并的多平台档案，确认将它们全部拆回为各自的独立平台卡片吗？\n（各平台的游玩时长、通关状态、会话、截图与模拟器 ROM/存档记录均会完整保留，不会丢失数据，且不影响模拟器多 ROM 版本）`,
    { title: "清空并拆回已合并多平台档案", okText: `拆回全部 ${cnt} 组`, danger: true }
  );
  if (!ok) return;
  try {
    const res = await api("/api/games/ai-merge/reset-merged?async_mode=true", { method: "POST" });
    if (res && res.async && res.task) {
      attachSubmittedTask(res.task, true);
      closeModal("aiMergeModal");
      toast(`已在后台开始拆回 ${cnt} 组多平台档案，完成后将自动刷新游戏库...`);
    } else {
      toast(`已拆回 ${res.games_unmerged || 0} 组多平台档案（恢复 ${res.editions_split || 0} 张独立卡片）`);
      await loadGames();
      await loadAiMergeCached(false);
    }
  } catch (e) { toast("拆回失败：" + e.message, true); }
}

/* --- Game Detail View --- */
window.openGameDetail = async (gameId, opts = {}) => {
  const prevView = state.activeView;
  const prevGameId = state.activeGameId;
  const isSameGame = prevView === "game-detail" && Number(prevGameId) === Number(gameId) && !opts.resetScroll;

  // Save previous game detail scroll when jumping Game A -> Game B
  if (!isSameGame && prevView === "game-detail" && prevGameId) {
    _saveCurrentViewScroll(Boolean(opts.fromPopState));
  }

  const restoreY = (isSameGame || opts.keepScroll)
    ? _getScrollY()
    : ((opts.fromPopState || opts.restoreScroll)
      ? (typeof opts.savedScrollY === "number" ? opts.savedScrollY : Number((state.detailScroll && state.detailScroll[String(gameId)]) || 0))
      : 0);

  state.activeGameId = gameId;
  if (!isSameGame) state.activeGame = null;

  // Pre-seed instant cover placeholder from cached games list / live shelf cover for accurate Hero Cover Flight
  let heroMorphId = null;
  if (!isSameGame && prevView === "games" && !opts.fromPopState) {
    const cachedG = (state.games || []).find((x) => Number(x.id) === Number(gameId));
    const shelfImg = document.querySelector(
      `#gamesGrid .game-card[data-gid="${gameId}"] .game-cover-wrap img, #gamesGrid .vnext-case[data-gid="${gameId}"] .vnext-case-art img`
    );
    const instantCov = (shelfImg && (shelfImg.currentSrc || shelfImg.getAttribute("src"))) || "";
    if ((cachedG || instantCov) && $("#detailHero")) {
      const preCov = instantCov || (cachedG ? resolveGameCoverUrl(cachedG, null, 640) : "");
      const titleTxt = cachedG ? cachedG.name : (shelfImg ? shelfImg.alt : "");
      $("#detailHero").innerHTML = `
        <div class="game-hero-cover">${preCov ? `<img src="${esc(preCov)}" decoding="async" alt="${esc(titleTxt)}" />` : `<div class="game-cover-fallback">${esc((titleTxt || "").slice(0, 2))}</div>`}</div>
        <div><h2>${esc(titleTxt)}</h2><div class="muted">正在载入档案...</div></div>
      `;
      if (preCov) heroMorphId = gameId;
    }
  }

  switchView("game-detail", {
    ...opts,
    keepScroll: isSameGame || Boolean(opts.keepScroll),
    skipHistory: isSameGame || Boolean(opts.skipHistory),
    heroTransitionGameId: heroMorphId,
  });
  // Only force synchronous scroll-top when switching Game A -> Game B (switchView already handles other transitions inside VT)
  if (!isSameGame && prevView === "game-detail" && !opts.keepScroll && !opts.fromPopState && !opts.restoreScroll) {
    _scrollRestoreSeq += 1;
    _isRestoringScroll = false;
    _setScrollY(0);
  }
  const myDetailSeq = (state._detailReqSeq = (state._detailReqSeq || 0) + 1);
  try {
    const [g, sessions, reviews, linkedSources] = await Promise.all([
      api(`/api/games/${gameId}`),
      api(`/api/sessions?game_id=${gameId}&limit=120`),
      api(`/api/reviews?game_id=${gameId}`),
      api(`/api/games/${gameId}/sources`),
    ]);
    if (myDetailSeq !== state._detailReqSeq || state.activeView !== "game-detail" || Number(state.activeGameId) !== Number(gameId)) return;
    state.activeGame = g;
    syncCachedGame(g);

    const defIv = state.settings.default_capture_interval || 20;
    const ivBadge = !g.auto_capture
      ? "自动截屏：关闭"
      : `截屏频率：每 ${g.capture_interval || defIv} 秒${g.capture_interval ? "（专属）" : "（全局默认）"}`;

    $("#btnDetailImportSteam").style.display = g.steam_appid ? "" : "none";
    $("#revGameName").textContent = g.name;

    const exclSet = _buildAiExclusionSet();
    const siblings = _findCrossPlatformSiblings(g, state.games, exclSet);
    const allRelated = [g, ...siblings];
    const multiMerged = _mergeBreakdowns(allRelated, g.platform, g.sub_platform || "");

    const covOwner = resolveGameCoverUrl(g, null, 640)
      ? g
      : (siblings.find((s) => resolveGameCoverUrl(s, null, 640)) || g);
    const covSrc = resolveGameCoverUrl(covOwner, null, 640);
    const covHtml = covSrc
      ? `<img src="${esc(covSrc)}" decoding="async" alt="${esc(g.name)}" />`
      : `<div class="game-cover-fallback">${esc(g.name.slice(0, 2))}</div>`;

    const hasCalTime = g.use_platform_playtime && Number(g.platform_playtime_seconds || 0) > Number(g.recorded_seconds || 0);
    const ownPlatEntry = (g.platform_breakdown || []).find(
      (b) => b.platform === g.platform && (b.sub_platform || "") === (g.sub_platform || "")
    );
    const timeDetailHtml = hasCalTime
      ? `<strong>${fmtHours(g.total_seconds)} 小时</strong> <span class="badge badge-green" style="font-size:10px;padding:1px 6px" title="官方校准 ${fmtHours(g.platform_playtime_seconds)}h · 本机实录 ${fmtHours(g.recorded_seconds)}h">${esc(g.playtime_source || "平台")}校准 · 本机 ${fmtHours(g.recorded_seconds)}h</span>`
      : ((g.platform_breakdown || []).length > 1 && ownPlatEntry
        ? `<strong>${fmtHours(g.total_seconds)} 小时</strong> <span class="badge badge-cyan" style="font-size:10px;padding:1px 6px">当前主平台 ${esc(g.platform)} ${fmtHours(ownPlatEntry.seconds)}h</span>`
        : `<strong>${fmtHours(g.total_seconds)} 小时</strong>`);

    let multiPlatBarHtml = "";
    if (multiMerged.breakdown.length > 1 || siblings.length > 0) {
      const pillsHtml = multiMerged.breakdown.map((b) => {
        const isCurrent = b.game_id === g.id && b.platform === g.platform && (b.sub_platform || "") === (g.sub_platform || "");
        const canJump = b.game_id && b.game_id !== g.id;
        return renderPlatformBadgeHtml(b, {
          active: isCurrent,
          showName: true,
          useFullLabel: true,
          showHours: true,
          onclick: canJump ? `openGameDetail(${b.game_id})` : "",
          title: `${getPlatformMeta(b.platform, b.sub_platform).fullLabel} · ${fmtHours(b.seconds)}h${b.source ? `（${b.source}）` : ""}${canJump ? " · 点击切换到此平台详情" : " · 当前档案"}`,
        });
      }).join("");
      const sibIdsJson = JSON.stringify(siblings.map((s) => s.id));
      const actionBtns = siblings.length > 0
        ? `<button type="button" class="btn btn-sm btn-outline" onclick='mergeSiblingPlatformGames(${g.id}, ${sibIdsJson})' title="将不同平台的同名档案合并到同一条目下，各自保留独立版本时长">🔗 合并为多平台统一档案</button>
           <button type="button" class="btn btn-sm btn-ghost" onclick='markSiblingNotSameGame(${g.id}, ${sibIdsJson})' title="若属于原版与重制版等独立作品，标记后永不自动合并">🚫 标记为独立作品</button>`
        : "";
      multiPlatBarHtml = `
        <div class="hero-multiplat-bar">
          <div class="hero-multiplat-head">
            <span class="hero-multiplat-title">🌐 多平台时长分布</span>
            <span class="badge badge-green">全平台合计 ${fmtHours(multiMerged.totalSeconds)}h</span>
            <div class="spacer"></div>
            ${actionBtns}
          </div>
          <div class="hero-multiplat-pills">${pillsHtml}</div>
        </div>
      `;
    }

    const foldersHtml = linkedSources.length
      ? `<div class="linked-folders-row"><span class="muted">📁 已关联历史目录 (${linkedSources.length} 个)：</span>${linkedSources.map((src) => `<span class="badge badge-cyan" title="${esc(src.folder_path)}">${esc(src.label)} (${src.file_count}帧)</span>`).join("")}</div>`
      : "";

    const heroMainPlatBadge = renderPlatformBadgeHtml(
      { platform: g.platform, sub_platform: g.sub_platform || "" },
      { showName: true, useFullLabel: true, active: true }
    );

    $("#detailHero").innerHTML = `
      <div class="game-hero-cover" onclick="if(window.openPhysicalCaseModal)openPhysicalCaseModal()" title="3D 包装盒">${covHtml}<span class="gc-cover-3d-pill">3D 包装</span></div>
      <div>
        <h2>${esc(g.name)}</h2>
        <div class="hero-pills">
          <span class="badge badge-green">${esc(state.presets.status_labels[g.status] || g.status)}</span>
          <span class="badge badge-cyan">${esc(ivBadge)}</span>
          ${heroMainPlatBadge}
          ${g.edition_count > 1 ? `<span class="badge badge-cyan">🗂 ${g.edition_count} 个版本</span>` : ""}
          ${g.capture_in_background ? `<span class="badge badge-gold">📺 OBS 后台截屏</span>` : ""}
          ${g.release_year ? `<span class="badge">${g.release_year} 年</span>` : ""}
          ${g.rating != null ? `<span class="badge badge-gold">★ ${g.rating} / 10</span>` : ""}
          ${(g.genres || []).map((t) => `<span class="badge">${esc(t)}</span>`).join("")}
        </div>
        <div class="muted" style="margin-bottom:6px">
          累计 ${timeDetailHtml} · ${g.session_count} 次会话 · ${g.screenshot_count} 张截图（高光 ${g.highlight_count} 张）· ${g.review_count} 篇评测
          ${g.achievements_total ? ` · 🏆 成就 ${g.achievements_unlocked}/${g.achievements_total}${g.rare_achievements ? ` (稀有 ${g.rare_achievements})` : ""}` : ""}
        </div>
        ${multiPlatBarHtml}
        <div class="muted">监听规则：进程 [${esc((g.process_names || []).join(", ") || "无")}] · 窗口关键词 [${esc((g.window_keywords || []).join(", ") || "无")}]</div>
        ${renderPerfPillsHtml(g.perf_summary, g.perf_summary && g.perf_summary.sessions_sampled ? `📊 汇总性能 (${g.perf_summary.sessions_sampled}次实测)` : "📊 性能实测")}
        ${foldersHtml}
        <div class="pf-tags-strip">
          ${(g.custom_tags || []).length && g.tag_source ? `<span class="pf-tag-src" title="${g.tag_source === "auto" ? "来自 Steam 玩家投票 / Bangumi 社区标签" : (g.tag_source === "ai" ? "AI 在平台标签基础上精修" : "手动编辑")}">${g.tag_source === "auto" ? "平台" : (g.tag_source === "ai" ? "AI" : "手动")}</span>` : ""}
          ${(g.custom_tags || []).map((t) => `<span class="pf-tag-pill">#${esc(t)}</span>`).join("")}
          <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 8px;font-size:11px" onclick="openGameTagsEditor()">${(g.custom_tags || []).length ? "✎ 管理标签" : "+ 添加/AI识别标签"}</button>
        </div>
        ${(g.dlcs || []).length
          ? `<div class="pf-tags-strip" style="margin-top:6px">
               <span class="badge badge-gold" style="font-size:11px">🎁 已含 DLC / 扩展 (${g.dlcs.length})</span>
               ${(g.dlcs || []).map((d) => `<span class="badge" style="font-size:11px">${esc(d)}</span>`).join("")}
             </div>`
          : ""}
        ${(g.description || g.official_intro)
          ? `<div class="gc-game-desc-box" style="margin-top:8px;padding:10px 13px;border-radius:10px;background:var(--bg-soft,rgba(127,127,127,0.06));border:1px solid var(--border);font-size:13px;line-height:1.65;color:var(--text)">
               <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
                 <div style="flex:1;min-width:0">
                   ${g.description ? `<div>📖 ${esc(g.description)}</div>` : ""}
                   ${g.official_intro ? `
                     <details class="gc-official-details" ${!g.description || g.official_intro.length <= 420 ? "open" : ""} style="margin-top:${g.description ? "8px;padding-top:8px;border-top:1px dashed var(--border)" : "0"}">
                       <summary class="gc-official-summary">
                         <span class="gc-official-caret" aria-hidden="true">▸</span>
                         <span>🏪 官方商店介绍</span>
                         ${g.official_intro_source ? `<span class="badge" style="font-size:10.5px;padding:1px 6px">${esc(g.official_intro_source)}</span>` : ""}
                         ${g.official_intro.length > 260 ? `<span class="gc-official-len">共 ${g.official_intro.length} 字<span class="gc-official-expand-hint"> · 点击展开全文</span></span>` : ""}
                       </summary>
                       <div class="gc-official-body">${esc(g.official_intro)}</div>
                     </details>` : ""}
                 </div>
                 <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 7px;font-size:11px;flex-shrink:0" onclick="gcGenSingleDescription(${g.id})" title="拉取完整官方商店介绍并重新生成 AI 导读">↻</button>
               </div>
             </div>`
          : `<div style="margin-top:8px"><button type="button" class="btn btn-sm btn-ghost" style="padding:3px 9px;font-size:11.5px" onclick="gcGenSingleDescription(${g.id})">📖 ✨ 拉取官方介绍 &amp; AI 简介</button></div>`}
        ${(() => {
          const rawN = (g.notes || "").trim();
          if (!rawN) return "";
          // Hide dry auto-import boilerplate notes once a real synopsis exists (always keep personal notes!)
          const isAutoImportOnly = /^(?:(?:由(?:模拟器目录扫描|平台同步|历史媒体目录)[^。！？\n]*|云端\s*\/\s*非本机平台同步[^。！？\n]*)\s*)+$/.test(rawN);
          if (g.description && isAutoImportOnly) return "";
          return `<div style="margin-top:6px;font-size:12.5px;color:var(--text-muted)">📌 ${esc(rawN)}</div>`;
        })()}
      </div>
    `;
    _applyDetailAmbientColor($("#detailHero .game-hero-cover img"));

    // Apply Cinema Parallax Hero Backdrop (prefer game's highlight screenshot, else crisp blurred cover art)
    if (typeof window.gcApplyDetailCinemaBackdrop === "function") {
      let bestShot = null;
      for (const s of (sessions || [])) {
        for (const sh of (s.screenshots || [])) {
          if (sh && sh.is_highlight && (sh.thumb_path || sh.file_path)) { bestShot = sh; break; }
          if (!bestShot && sh && (sh.thumb_path || sh.file_path)) bestShot = sh;
        }
        if (bestShot && bestShot.is_highlight) break;
      }
      if (bestShot) {
        window.gcApplyDetailCinemaBackdrop($("#detailHero"), shotThumbUrl(bestShot, 1280), false);
      } else {
        window.gcApplyDetailCinemaBackdrop($("#detailHero"), covSrc || "", true);
      }
    }

    // Reset subtab to timeline ONLY when opening a different game; preserve active subtab on same-game refresh!
    if (!isSameGame && !opts.keepSubtab) {
      $$("#detailSubtabs .subtab").forEach((b) => b.classList.toggle("active", b.dataset.sub === "timeline"));
      $$("#view-game-detail .subview").forEach((sv) => sv.classList.toggle("active", sv.id === "subview-timeline"));
    }
    if (typeof window.gcSyncSubtabSlider === "function") {
      requestAnimationFrame(() => window.gcSyncSubtabSlider(true));
    }
    const achBadge = $("#detailAchTabBadge");
    if (achBadge) {
      if (g.achievements_total > 0) {
        achBadge.style.display = "inline-flex";
        achBadge.textContent = `${g.achievements_unlocked || 0}/${g.achievements_total}`;
      } else {
        achBadge.style.display = "none";
      }
    }
    if (window.refreshDetailLaunchButtons) window.refreshDetailLaunchButtons(g.id, g);
    if (window.loadGameRatingsPanel) window.loadGameRatingsPanel(g.id, g);
    renderLolMatchPanel(g, sessions);

    renderGameEditionsPanel(g);
    renderSessionCards("#detailSessions", sessions, false);
    renderReviewCards("#detailReviewsList", reviews, { defaultCollapsed: false, collapseAfterFirst: true });

    if (restoreY > 0 && state.activeView === "game-detail" && Number(state.activeGameId) === Number(gameId)) {
      _restoreScrollReliable(restoreY);
    }
  } catch (e) {
    toast(e.message, true);
    if (myDetailSeq === state._detailReqSeq && state.activeView === "game-detail" && $("#detailHero")) {
      $("#detailHero").innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;padding:24px">
          加载游戏档案失败：${esc(e.message || "未知错误")}
          <div style="margin-top:10px"><button type="button" class="btn btn-sm btn-outline" onclick="openGameDetail(${Number(gameId)}, { skipHistory: true })">↻ 重试</button></div>
        </div>`;
    }
  }
};

function isLolClientGame(g) {
  if (!g) return false;
  const nm = String(g.name || "").toLowerCase();
  const procs = (g.process_names || []).map((x) => String(x || "").toLowerCase()).join(" ");
  return /英雄联盟|league\s*of\s*legends/.test(nm) || /league\s*of\s*legends|leagueclient/.test(procs);
}

function lolFmtMmss(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function lolSigned(v) {
  const n = Math.round(Number(v || 0));
  return n > 0 ? `+${n}` : `${n}`;
}

function lolSourceBadge(src) {
  if (src === "lcu+rofl") return "LCU+ROFL";
  if (src === "lcu") return "LCU";
  if (src === "rofl") return "ROFL回放";
  return "2999实时";
}

window.refreshLolLcuStatus = async (gameId) => {
  const bar = $("#lolLcuStatusBar");
  if (!bar) return;
  bar.classList.remove("connected");
  bar.innerHTML = `<span class="muted">🔍 正在检测《英雄联盟》官方客户端大厅（LCU 只读接口）与本地 .rofl 回放...</span>`;
  try {
    const st = await api(`/api/lol/lcu-status?game_id=${gameId}`);
    const roflCount = Number(st.rofl_count || 0);
    const roflTag = roflCount > 0
      ? `<span class="badge badge-cyan" title="${esc(st.rofl_default_dir || "")}">📁 本机 Replays：${roflCount} 场 .rofl</span>`
      : `<span class="muted" style="font-size:11.5px">支持导入任意 .rofl 回放文件</span>`;
    if (st.lcu_connected) {
      bar.classList.add("connected");
      bar.innerHTML = `
        <span>🟢 <strong>${esc(st.message)}</strong>${st.live_in_match ? ` <span class="badge badge-gold">对局进行中</span>` : ""}</span>
        <span class="row-inline" style="gap:8px;flex-wrap:wrap">${roflTag}<span class="muted" style="font-size:11.5px">本地只读 127.0.0.1:${esc(st.port)} · 零注入</span></span>
      `;
    } else if (st.lcu_needs_admin) {
      bar.innerHTML = `
        <span>🟡 <strong>检测到国服 WeGame 大厅运行中（需管理员权限读取只读接口）</strong>：WeGame 以管理员权限启动大厅并清空了 lockfile，授权后即可直连拉取完整时间线战绩。</span>
        <span class="row-inline" style="gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-xs btn-accent" onclick="if(window.restartAppBackendNow)restartAppBackendNow({elevate:true,triggerBtn:this})">🛡 管理员权限重启服务</button>
          ${roflTag}
        </span>
      `;
    } else {
      bar.innerHTML = `
        <span>⚪ ${esc(st.message || "未检测到运行中的《英雄联盟》客户端大厅")}</span>
        <span class="row-inline" style="gap:8px;flex-wrap:wrap">${roflTag}</span>
      `;
    }
  } catch (e) {
    bar.innerHTML = `<span class="muted">检测失败：${esc(e.message)}</span>`;
  }
};

window.syncLolMatches = async (gameId, btn) => {
  const old = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "⏳ 正在拉取官方战绩..."; }
  try {
    const res = await api(`/api/games/${gameId}/lol/sync-matches?limit=15`, { method: "POST" });
    toast(`已安全同步「${res.summoner_name || "召唤师"}」近 ${res.fetched} 场战绩（新增 ${res.imported} 场 · 升级/关联 ${res.updated} 场 · 去重跳过 ${res.skipped} 场）`);
    await openGameDetail(gameId, { keepScroll: true });
  } catch (e) {
    toast(e.message, true);
    refreshLolLcuStatus(gameId);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old; }
  }
};

window.importLolRoflPicker = async (gameId, btn) => {
  const old = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "⏳ 选择回放中..."; }
  try {
    const picked = await api("/api/lol/pick-rofl", { method: "POST" });
    if (!picked.ok || !(picked.paths || []).length) return;
    if (btn) btn.textContent = `⏳ 解析 ${picked.paths.length} 个 .rofl...`;
    const res = await api(`/api/games/${gameId}/lol/import-rofl`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_paths: picked.paths, limit: Math.max(20, picked.paths.length) }),
    });
    const errTip = (res.errors || []).length ? `（${res.errors.length} 个跳过/无元数据）` : "";
    toast(`已解析 ${res.parsed} 场 .rofl 回放：新增 ${res.imported} 场 · 融合补充 ${res.updated} 场 · 去重跳过 ${res.skipped} 场${errTip}`);
    await openGameDetail(gameId, { keepScroll: true });
  } catch (e) {
    toast("导入 .rofl 失败：" + e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old; }
  }
};

window.scanLolLocalRofl = async (gameId, btn) => {
  const old = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "⏳ 扫描解析本机 Replays..."; }
  try {
    const res = await api(`/api/games/${gameId}/lol/import-rofl`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scan_default: true, limit: 20 }),
    });
    const errTip = (res.errors || []).length ? `（${res.errors.length} 个旧版/无元数据略过）` : "";
    toast(`已扫描解析近 ${res.parsed} 场 .rofl 回放：新增 ${res.imported} 场 · 融合补充 ${res.updated} 场 · 去重跳过 ${res.skipped} 场${errTip}`);
    await openGameDetail(gameId, { keepScroll: true });
  } catch (e) {
    toast("扫描本地 Replays 失败：" + e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old; }
  }
};

window.switchLolPerspective = async (sessionId, gameId, btn) => {
  const matchId = btn ? (btn.dataset.matchId || "") : "";
  const rawIdx = btn && btn.dataset.matchIndex !== undefined && btn.dataset.matchIndex !== "" ? Number(btn.dataset.matchIndex) : null;
  const matchIndex = Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : null;
  const wrap = btn ? btn.closest(".lol-persp-row") : null;
  const sel = wrap ? wrap.querySelector("select") : null;
  if (!sel || !sel.value) return;
  const opt = sel.options[sel.selectedIndex];
  const playerName = opt ? (opt.dataset.name || sel.value) : sel.value;
  const playerPuuid = opt ? (opt.dataset.puuid || "") : "";
  const old = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "切换中..."; }
  try {
    const res = await api(`/api/sessions/${sessionId}/lol/set-perspective`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        match_id: matchId || "",
        match_index: matchIndex,
        player_name: playerName,
        player_puuid: playerPuuid,
        save_default: true,
      }),
    });
    const extra = res.also_updated ? `（并自动修正同游戏其余 ${res.also_updated} 场 .rofl 视角）` : "";
    toast(`已切换视角为「${res.summoner_name || playerName}」并设为默认${extra}`);
    await openGameDetail(gameId, { keepScroll: true });
  } catch (e) {
    toast("切换视角失败：" + e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = old; }
  }
};

function renderLolCurveSvg(curve) {
  if (!Array.isArray(curve) || curve.length < 2) return "";
  const hasLaneDiff = curve.some((pt) => pt.gold_diff != null);
  const vals = curve.map((pt) => Number(hasLaneDiff ? (pt.gold_diff || 0) : (pt.team_gold_diff || 0)));
  const teamVals = curve.map((pt) => Number(pt.team_gold_diff || 0));
  const maxAbs = Math.max(800, ...vals.map((v) => Math.abs(v)), ...(hasLaneDiff ? teamVals.map((v) => Math.abs(v) * 0.5) : []));
  const W = 360, H = 112, padL = 34, padR = 12, padT = 12, padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const midY = padT + plotH / 2;
  const minM = Number(curve[0].m || 1);
  const maxM = Math.max(minM + 1, Number(curve[curve.length - 1].m || 20));
  const xOf = (m) => padL + ((Number(m) - minM) / (maxM - minM)) * plotW;
  const yOf = (v) => midY - (Math.max(-maxAbs, Math.min(maxAbs, Number(v || 0))) / maxAbs) * (plotH / 2);

  const pts = curve.map((pt) => {
    const v = hasLaneDiff ? Number(pt.gold_diff || 0) : Number(pt.team_gold_diff || 0);
    return { x: xOf(pt.m), y: yOf(v), v, pt };
  });
  const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${midY.toFixed(1)} L${pts[0].x.toFixed(1)},${midY.toFixed(1)} Z`;
  const lastVal = pts[pts.length - 1].v;
  const strokeCol = lastVal >= 0 ? "#16a34a" : "#ef4444";
  const fillCol = lastVal >= 0 ? "rgba(22,163,74,0.16)" : "rgba(239,68,68,0.15)";

  let teamLine = "";
  if (hasLaneDiff && teamVals.some((v) => v !== 0)) {
    const tD = curve.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.m).toFixed(1)},${yOf(Number(pt.team_gold_diff || 0) * 0.5).toFixed(1)}`).join(" ");
    teamLine = `<path d="${tD}" fill="none" stroke="rgba(56,189,248,0.55)" stroke-width="1.3" stroke-dasharray="3 3" />`;
  }

  const dots = pts.map((p) => {
    const c = p.v >= 0 ? "#16a34a" : "#ef4444";
    const tip = `@${p.pt.m}分 · 补刀 ${p.pt.cs}${p.pt.cs_diff != null ? ` (${lolSigned(p.pt.cs_diff)})` : ""} · 经济 ${(Number(p.pt.gold || 0) / 1000).toFixed(1)}k${p.pt.gold_diff != null ? ` (${lolSigned(p.pt.gold_diff)})` : ""}${p.pt.team_gold_diff != null ? ` · 队差 ${lolSigned(p.pt.team_gold_diff)}` : ""}`;
    return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${c}" stroke="var(--bg-card)" stroke-width="1.2"><title>${esc(tip)}</title></circle>`;
  }).join("");

  const keyMins = curve.filter((pt, idx) => [5, 10, 14, 15, 20, 25, 30].includes(Number(pt.m)) || idx === curve.length - 1).slice(0, 6);
  const chips = keyMins.map((pt) => {
    const gd = pt.gold_diff != null ? Number(pt.gold_diff) : Number(pt.team_gold_diff || 0);
    const cls = gd >= 0 ? "pos" : "neg";
    return `<span class="lol-curve-chip ${cls}">@${pt.m}m 刀${pt.cs}${pt.cs_diff != null ? `(${lolSigned(pt.cs_diff)})` : ""} 经${lolSigned(gd)}</span>`;
  }).join("");

  return `
    <div class="lol-tact-box">
      <div class="lol-tact-title">📈 ${hasLaneDiff ? "对位经济 / 补刀差曲线" : "团队经济差曲线"}${hasLaneDiff ? `<span class="muted" style="font-weight:500">（虚线为团队经济差×0.5）</span>` : ""}</div>
      <svg class="lol-curve-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="currentColor" stroke-opacity="0.22" stroke-dasharray="3 3" />
        <text x="4" y="${padT + 4}" font-size="9" fill="currentColor" opacity="0.55">+${(maxAbs / 1000).toFixed(1)}k</text>
        <text x="12" y="${midY + 3}" font-size="9" fill="currentColor" opacity="0.55">0</text>
        <text x="4" y="${H - padB + 3}" font-size="9" fill="currentColor" opacity="0.55">-${(maxAbs / 1000).toFixed(1)}k</text>
        <path d="${areaD}" fill="${fillCol}" />
        ${teamLine}
        <path d="${lineD}" fill="none" stroke="${strokeCol}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        ${dots}
        <text x="${padL}" y="${H - 4}" font-size="9" fill="currentColor" opacity="0.55">${minM}m</text>
        <text x="${W - padR - 18}" y="${H - 4}" font-size="9" fill="currentColor" opacity="0.55">${maxM}m</text>
      </svg>
      <div class="lol-curve-chips">${chips}</div>
    </div>
  `;
}

function renderLolLaneCompare(me, opp) {
  if (!opp || !opp.champion) return "";
  const rows = [
    { lbl: "补刀", a: Number(me.cs || 0), b: Number(opp.cs || 0), fmt: (v) => `${v}` },
    { lbl: "经济", a: Number(me.gold || 0), b: Number(opp.gold || 0), fmt: (v) => `${(v / 1000).toFixed(1)}k` },
    { lbl: "伤害", a: Number(me.damage_to_champions || 0), b: Number(opp.damage_to_champions || 0), fmt: (v) => `${(v / 1000).toFixed(1)}k` },
    { lbl: "视野", a: Number(me.ward_score || 0), b: Number(opp.ward_score || 0), fmt: (v) => `${v}` },
  ];
  const bars = rows.map((r) => {
    const tot = Math.max(1, r.a + r.b);
    const pct = Math.max(8, Math.min(92, Math.round((r.a / tot) * 100)));
    const diff = r.a - r.b;
    const cls = diff >= 0 ? "pos" : "neg";
    return `
      <div class="lol-cmp-row">
        <span class="lol-cmp-lbl">${r.lbl}</span>
        <span class="lol-cmp-val ${cls}">${r.fmt(r.a)}</span>
        <div class="lol-cmp-track"><div class="lol-cmp-fill ${cls}" style="width:${pct}%"></div></div>
        <span class="lol-cmp-val muted">${r.fmt(r.b)}</span>
      </div>`;
  }).join("");
  return `
    <div class="lol-tact-box">
      <div class="lol-tact-title">⚔️ 同分路对位对比 · 我方 ${esc(me.champion || "")} vs 敌方 ${esc(opp.champion || "")}（${opp.kills ?? 0}/${opp.deaths ?? 0}/${opp.assists ?? 0}）</div>
      <div class="lol-cmp-list">${bars}</div>
    </div>
  `;
}

function renderLolMinimapSvg(combatPositions, mapId) {
  if (!Array.isArray(combatPositions) || !combatPositions.length) return "";
  const isSR = !mapId || Number(mapId) === 11;
  const deaths = combatPositions.filter((cp) => cp.type === "death");
  const kills = combatPositions.filter((cp) => cp.type === "kill");
  const assists = combatPositions.filter((cp) => cp.type === "assist");

  let svgHtml = "";
  if (isSR) {
    const toX = (nx) => (8 + Math.max(0, Math.min(1, Number(nx || 0))) * 144).toFixed(1);
    const toY = (ny) => (8 + (1 - Math.max(0, Math.min(1, Number(ny || 0)))) * 144).toFixed(1);
    const aDots = assists.map((cp) => {
      const tip = `${lolFmtMmss(cp.t)} 助攻 · ${cp.zone || ""} · 击杀 ${cp.actor || ""}`;
      return `<circle cx="${toX(cp.nx)}" cy="${toY(cp.ny)}" r="2.6" fill="#38bdf8" fill-opacity="0.72"><title>${esc(tip)}</title></circle>`;
    }).join("");
    const kDots = kills.map((cp) => {
      const tip = `${lolFmtMmss(cp.t)} 击杀 · ${cp.zone || ""} · ${cp.actor || ""}`;
      return `<circle cx="${toX(cp.nx)}" cy="${toY(cp.ny)}" r="3.6" fill="#22c55e" stroke="#052e16" stroke-width="1"><title>${esc(tip)}</title></circle>`;
    }).join("");
    const dMarks = deaths.map((cp) => {
      const cx = Number(toX(cp.nx)), cy = Number(toY(cp.ny));
      const ctx = Number(cp.enemies_involved || 1) <= 1 ? "单杀" : `${cp.enemies_involved}人围杀`;
      const tip = `${lolFmtMmss(cp.t)} 阵亡 · ${cp.zone || ""} (${cp.x},${cp.y}) · 被${cp.actor || "敌方"}(${ctx})`;
      return `<g class="lol-death-x"><line x1="${(cx - 4).toFixed(1)}" y1="${(cy - 4).toFixed(1)}" x2="${(cx + 4).toFixed(1)}" y2="${(cy + 4).toFixed(1)}" stroke="#ef4444" stroke-width="2.1" stroke-linecap="round"/><line x1="${(cx + 4).toFixed(1)}" y1="${(cy - 4).toFixed(1)}" x2="${(cx - 4).toFixed(1)}" y2="${(cy + 4).toFixed(1)}" stroke="#ef4444" stroke-width="2.1" stroke-linecap="round"/><title>${esc(tip)}</title></g>`;
    }).join("");
    svgHtml = `
      <svg class="lol-minimap-svg" viewBox="0 0 160 160" width="150" height="150">
        <rect x="2" y="2" width="156" height="156" rx="10" fill="#0f172a" stroke="rgba(148,163,184,0.35)" />
        <path d="M18,142 L18,18 L142,18" fill="none" stroke="rgba(148,163,184,0.28)" stroke-width="6" stroke-linejoin="round" stroke-linecap="round" />
        <path d="M18,142 L142,142 L142,18" fill="none" stroke="rgba(148,163,184,0.28)" stroke-width="6" stroke-linejoin="round" stroke-linecap="round" />
        <line x1="20" y1="140" x2="140" y2="20" stroke="rgba(148,163,184,0.24)" stroke-width="5" stroke-linecap="round" />
        <line x1="28" y1="28" x2="132" y2="132" stroke="rgba(56,189,248,0.26)" stroke-width="10" stroke-linecap="round" />
        <circle cx="56" cy="50" r="8" fill="rgba(168,85,247,0.22)" stroke="rgba(192,132,252,0.55)" stroke-width="1"><title>大龙 / 峡谷先锋坑</title></circle>
        <circle cx="104" cy="110" r="8" fill="rgba(245,158,11,0.2)" stroke="rgba(251,191,36,0.55)" stroke-width="1"><title>小龙坑</title></circle>
        <circle cx="18" cy="142" r="7" fill="rgba(59,130,246,0.45)" stroke="#60a5fa" stroke-width="1.2"><title>蓝方基地</title></circle>
        <circle cx="142" cy="18" r="7" fill="rgba(239,68,68,0.45)" stroke="#f87171" stroke-width="1.2"><title>红方基地</title></circle>
        ${aDots}${kDots}${dMarks}
      </svg>
    `;
  }

  const deathRows = deaths.length
    ? deaths.slice(0, 10).map((dp) => {
        const ctx = Number(dp.enemies_involved || 1) <= 1 ? "单杀" : `${dp.enemies_involved}人围杀`;
        return `<div class="lol-death-row"><span class="mr-time">${lolFmtMmss(dp.t)}</span><strong>${esc(dp.zone || "未知区域")}</strong><span class="muted">被 ${esc(dp.actor || "敌方")} · ${ctx}</span></div>`;
      }).join("")
    : `<div class="muted" style="font-size:11.5px">本局零阵亡！仅标出击杀/助攻点位。</div>`;

  return `
    <div class="lol-tact-box">
      <div class="lol-tact-title">🗺 阵亡 / 击杀热区图 <span class="muted" style="font-weight:500">（<span style="color:#ef4444">✕</span> 阵亡 ${deaths.length} · <span style="color:#22c55e">●</span> 击杀 ${kills.length}）</span></div>
      <div class="lol-map-wrap">
        ${svgHtml}
        <div class="lol-death-list">${deathRows}</div>
      </div>
    </div>
  `;
}

function renderLolDetailDrawer(session, match, gameId, matchIndex = null) {
  const me = match.me || {};
  const allPlayers = [...(match.my_team || []), ...(match.enemy_team || [])];
  const runes = me.runes || {};
  const sk = match.skill_order || {};
  const bo = match.build_order || [];
  const curve = match.timeline_curve || [];
  const cpos = match.combat_positions || [];
  const opp = match.lane_opponent || {};

  // 1. Perspective selector (critical for .rofl or multi-account inspection)
  const perspWarn = (match.source === "rofl" && match.me_inferred === false)
    ? `<span class="badge badge-gold" style="font-size:10.5px">未自动匹配召唤师，请选择你的视角</span>`
    : "";
  const perspBar = allPlayers.length >= 2
    ? `
      <div class="lol-persp-row">
        <span class="muted" style="font-size:11.5px">👁 当前视角：</span>
        <select class="lol-persp-select">
          ${allPlayers.map((p) => {
            const isCur = (p.name === me.name && p.champion === me.champion);
            const side = p.team === "ORDER" ? "蓝" : "红";
            return `<option value="${esc(p.name || "")}" data-name="${esc(p.name || "")}" data-puuid="${esc(p.puuid || "")}" ${isCur ? "selected" : ""}>[${side}] ${esc(p.champion || "?")} · ${esc(p.name || "?")} (${p.kills ?? 0}/${p.deaths ?? 0}/${p.assists ?? 0})</option>`;
          }).join("")}
        </select>
        <button type="button" class="btn btn-xs btn-outline" data-match-id="${esc(match.match_id || "")}" data-match-index="${matchIndex != null ? matchIndex : ""}" onclick="switchLolPerspective(${session.id}, ${gameId}, this)">设为我的视角</button>
        ${perspWarn}
      </div>
    `
    : "";

  // 2. Runes + Skill Order + Advanced efficiency pills
  const runeChips = [];
  if (runes.primary_style) runeChips.push(`<span class="lol-rune-chip primary">${esc(runes.primary_style)}：${esc((runes.primary || []).join(" / "))}</span>`);
  if (runes.sub_style) runeChips.push(`<span class="lol-rune-chip sub">${esc(runes.sub_style)}：${esc((runes.sub || []).join(" / "))}</span>`);
  if ((runes.shards || []).length) runeChips.push(`<span class="lol-rune-chip shard">碎片：${esc(runes.shards.join(" / "))}</span>`);
  if (sk.max_order) runeChips.push(`<span class="lol-rune-chip skill">加点：${esc(sk.max_order)}${(sk.first_6 || []).length ? ` (${esc(sk.first_6.join("-"))})` : ""}</span>`);

  const advPills = [];
  if (me.time_spent_dead) {
    const pct = Math.round((Number(me.time_spent_dead) * 1000) / Math.max(1, Number(match.duration_sec || 1))) / 10;
    advPills.push(`💀 黑屏 ${lolFmtMmss(me.time_spent_dead)} (${pct}%)`);
  }
  if (me.longest_living) advPills.push(`🛡 最长存活 ${lolFmtMmss(me.longest_living)}`);
  if (me.control_wards) advPills.push(`👁 真眼 ${me.control_wards}`);
  if (me.turret_plates) advPills.push(`🏰 塔皮 ${me.turret_plates}`);
  if (me.damage_to_turrets) advPills.push(`🗼 推塔伤 ${(Number(me.damage_to_turrets) / 1000).toFixed(1)}k`);
  if (me.damage_to_objectives) advPills.push(`🐉 战略点伤 ${(Number(me.damage_to_objectives) / 1000).toFixed(1)}k`);
  if (me.cc_time) advPills.push(`❄ 控制 ${me.cc_time}s`);
  if (match.game_version) advPills.push(`v${match.game_version}`);

  const runesSection = (runeChips.length || advPills.length)
    ? `
      <div class="lol-tact-box">
        <div class="lol-tact-title">🔮 符文配置与进阶指标</div>
        ${runeChips.length ? `<div class="lol-rune-row">${runeChips.join("")}</div>` : ""}
        ${advPills.length ? `<div class="lol-adv-row">${advPills.map((t) => `<span class="lol-item-chip">${esc(t)}</span>`).join("")}</div>` : ""}
      </div>
    `
    : "";

  // 3. Build Order Timeline
  const buildSection = bo.length
    ? `
      <div class="lol-tact-box">
        <div class="lol-tact-title">🛡 出装顺序时间轴</div>
        <div class="lol-build-flow">
          ${bo.map((b, i) => `${i > 0 ? `<span class="lol-build-arrow">→</span>` : ""}<span class="lol-build-node kind-${esc(b.kind || "core")}"><span class="lol-build-t">${lolFmtMmss(b.t)}</span>${esc(b.item || "")}</span>`).join("")}
        </div>
      </div>
    `
    : "";

  // 4. Analytics Grid (Curve or Lane Compare + Death Minimap)
  const leftChart = curve.length >= 2 ? renderLolCurveSvg(curve) : renderLolLaneCompare(me, opp);
  const rightMap = cpos.length ? renderLolMinimapSvg(cpos, match.map_id) : "";
  const analyticsGrid = (leftChart || rightMap)
    ? `<div class="lol-tact-grid">${leftChart}${rightMap}</div>`
    : "";

  // 5. Compact 10-Player Scoreboard
  const fmtTeamTable = (title, players, sideCls) => {
    if (!players || !players.length) return "";
    return `
      <div class="lol-sb-team ${sideCls}">
        <div class="lol-sb-head">${title}</div>
        ${players.map((p) => {
          const isMe = (p.name === me.name && p.champion === me.champion);
          const isOpp = (opp.name && p.name === opp.name && p.champion === opp.champion);
          const ks = (p.runes && p.runes.keystone) ? `<span class="muted" style="font-size:10px">[${esc(p.runes.keystone)}]</span>` : "";
          return `
            <div class="lol-sb-row ${isMe ? "is-me" : (isOpp ? "is-opp" : "")}">
              <span class="lol-sb-champ">${esc(p.champion || "?")}${p.position ? ` <small class="muted">${esc(p.position)}</small>` : ""} ${ks}</span>
              <span class="lol-sb-name muted" title="${esc(p.name || "")}">${esc(p.name || "")}</span>
              <span class="lol-sb-kda">${p.kills ?? 0}/${p.deaths ?? 0}/${p.assists ?? 0}</span>
              <span class="lol-sb-num">${p.cs ?? 0}刀</span>
              <span class="lol-sb-num">${p.damage_to_champions ? `${(Number(p.damage_to_champions) / 1000).toFixed(1)}k` : "-"}</span>
            </div>`;
        }).join("")}
      </div>`;
  };
  const sbSection = (match.my_team || []).length || (match.enemy_team || []).length
    ? `<div class="lol-sb-grid">${fmtTeamTable("我方阵容", match.my_team, "ally")}${fmtTeamTable("敌方阵容", match.enemy_team, "enemy")}</div>`
    : "";

  const tags = [];
  if (runes.keystone) tags.push("符文");
  if (curve.length >= 2) tags.push("对位曲线");
  else if (opp.champion) tags.push("对位对比");
  if (bo.length) tags.push("出装轴");
  if (cpos.length) tags.push("阵亡坐标");
  if (allPlayers.length) tags.push(`${allPlayers.length}人战绩`);
  const summaryLabel = tags.length ? `📊 战术明细（${tags.join(" · ")}）` : "📊 展开对局明细";

  return `
    <details class="lol-tactical-drawer">
      <summary>${summaryLabel}${perspWarn ? ` ${perspWarn}` : ""}</summary>
      <div class="lol-tactical-body">
        ${perspBar}
        ${runesSection}
        ${buildSection}
        ${analyticsGrid}
        ${sbSection}
      </div>
    </details>
  `;
}

function renderLolMatchPanel(g, sessions) {
  const panel = $("#detailLolMatchPanel");
  if (!panel) return;
  if (!isLolClientGame(g)) {
    panel.style.display = "none";
    panel.innerHTML = "";
    return;
  }
  panel.style.display = "";

  // Collect all structured match records across sessions (most recent first)
  const items = [];
  for (const s of (sessions || [])) {
    const mList = s.matches || [];
    for (let mi = 0; mi < mList.length; mi++) {
      items.push({ session: s, match: mList[mi], matchIndex: mi });
    }
  }
  items.sort((a, b) => String(b.match.started_at || b.session.started_at || "").localeCompare(String(a.match.started_at || a.session.started_at || "")));

  let kpiHtml = "";
  let listHtml = "";
  if (items.length) {
    const valid = items.filter((x) => x.match.result === "Win" || x.match.result === "Lose");
    const wins = valid.filter((x) => x.match.result === "Win").length;
    const winRate = valid.length ? Math.round((wins / valid.length) * 100) : 0;
    let sumK = 0, sumD = 0, sumA = 0, sumCsMin = 0, csCnt = 0;
    for (const { match } of items) {
      const me = match.me || {};
      sumK += Number(me.kills || 0);
      sumD += Number(me.deaths || 0);
      sumA += Number(me.assists || 0);
      const mins = Math.max(1, Number(match.duration_sec || 0) / 60);
      if (me.cs != null && match.duration_sec >= 180) {
        sumCsMin += Number(me.cs) / mins;
        csCnt += 1;
      }
    }
    const kdaRatio = ((sumK + sumA) / Math.max(1, sumD)).toFixed(2);
    const avgCs = csCnt ? (sumCsMin / csCnt).toFixed(1) : "—";
    kpiHtml = `
      <div class="lol-kpi-row">
        <div class="lol-kpi-item"><span>已采集对局</span><strong>${items.length} 场</strong></div>
        <div class="lol-kpi-item"><span>近期胜率</span><strong style="color:${winRate >= 50 ? "#16a34a" : "#dc2626"}">${winRate}%（${wins}胜 ${valid.length - wins}负）</strong></div>
        <div class="lol-kpi-item"><span>场均 KDA</span><strong>${(sumK / items.length).toFixed(1)} / ${(sumD / items.length).toFixed(1)} / ${(sumA / items.length).toFixed(1)} (${kdaRatio})</strong></div>
        <div class="lol-kpi-item"><span>场均分均补刀</span><strong>${avgCs} / 分</strong></div>
      </div>
    `;

    listHtml = `<div class="lol-match-list">${items.slice(0, 25).map(({ session, match, matchIndex }) => {
      const me = match.me || {};
      const resCls = match.result === "Win" ? "win" : (match.result === "Lose" ? "lose" : "remake");
      const resTxt = match.result === "Win" ? "胜利" : (match.result === "Lose" ? "失败" : "重开");
      const durMin = Math.floor(Number(match.duration_sec || 0) / 60);
      const durSec = Number(match.duration_sec || 0) % 60;
      const mins = Math.max(1, Number(match.duration_sec || 0) / 60);
      const csMin = me.cs != null ? (Number(me.cs) / mins).toFixed(1) : "0.0";
      const kdaVal = ((Number(me.kills || 0) + Number(me.assists || 0)) / Math.max(1, Number(me.deaths || 0))).toFixed(1);
      const hasRev = session.ai_review_status === "done" && session.ai_review_data && (session.ai_review_data.one_liner || (session.ai_review_data.mistakes || []).length);
      const srcLabel = lolSourceBadge(match.source);
      const ksName = (me.runes && me.runes.keystone) ? me.runes.keystone : "";
      const itemsRow = (me.items || []).length
        ? `<div class="lol-mc-items">${me.items.slice(0, 6).map((it) => `<span class="lol-item-chip">${esc(it)}</span>`).join("")}</div>`
        : "";
      const diff10Badge = (me.gold_diff_at_10 != null)
        ? `<span class="badge" style="font-size:10px;color:${Number(me.gold_diff_at_10) >= 0 ? "#16a34a" : "#ef4444"}">@10m ${lolSigned(me.gold_diff_at_10)}金</span>`
        : "";
      const drawerHtml = renderLolDetailDrawer(session, match, g.id, matchIndex);

      return `
        <div class="lol-match-card ${resCls}">
          <div class="lol-mc-main">
            <div class="lol-mc-left">
              <div class="lol-mc-champ">
                <span class="mr-result ${resCls}">${resTxt}</span>
                <span>${esc(me.champion || "未知英雄")}</span>
                ${me.position ? `<span class="badge" style="font-size:10.5px">${esc(me.position)}</span>` : ""}
                ${ksName ? `<span class="badge" style="font-size:10px">${esc(ksName)}</span>` : ""}
                ${me.multi_kill ? `<span class="badge badge-gold" style="font-size:10.5px">${esc(me.multi_kill)}</span>` : ""}
                ${diff10Badge}
                <span class="badge badge-cyan" style="font-size:10px">${srcLabel}</span>
              </div>
              <div class="lol-mc-sub">${esc(match.game_mode || "经典模式")} · ${durMin}:${String(durSec).padStart(2, "0")} · ${esc((match.started_at || session.started_at || "").slice(5, 16))}${match.game_version ? ` · v${esc(match.game_version)}` : ""}</div>
              ${itemsRow}
            </div>
            <div class="lol-mc-stats">
              <div><div class="lol-mc-kda">${me.kills ?? 0} / <span style="color:#ef4444">${me.deaths ?? 0}</span> / ${me.assists ?? 0}</div><div class="lol-mc-sub">KDA ${kdaVal}${me.kill_participation ? ` · 参团 ${me.kill_participation}%` : ""}</div></div>
              <div><strong>${me.cs ?? 0} 刀</strong><div class="lol-mc-sub">${csMin}/分</div></div>
              ${me.damage_to_champions ? `<div><strong>${(Number(me.damage_to_champions) / 1000).toFixed(1)}k 伤</strong><div class="lol-mc-sub">${me.damage_share ? `占比 ${me.damage_share}%` : "对英雄"}</div></div>` : ""}
              ${me.gold ? `<div><strong>${(Number(me.gold) / 1000).toFixed(1)}k 金</strong><div class="lol-mc-sub">视野 ${me.ward_score ?? 0}${me.control_wards ? ` · 真眼${me.control_wards}` : ""}</div></div>` : ""}
            </div>
            <div class="row-inline" style="gap:6px">
              <button type="button" class="btn btn-sm ${hasRev ? "btn-outline" : "btn-accent"}" onclick="reviewSession(${session.id}, this)" title="基于本局完整 10 人数据、符文、对位曲线、出装节奏与阵亡坐标生成 AI 教练复盘">${hasRev ? "↻ 重新 AI 复盘" : "🎯 AI 深度复盘"}</button>
            </div>
          </div>
          ${drawerHtml}
        </div>
      `;
    }).join("")}</div>`;
  } else {
    listHtml = `<div class="muted" style="font-size:12.5px;padding:6px 2px">暂无已导入的战绩。你可以：1) 打开《英雄联盟》客户端大厅后点击 <strong>「🔄 拉取近期战绩」</strong>（含符文、对位曲线、出装顺序与阵亡坐标）；2) 离线直接点击 <strong>「📂 导入 .rofl 回放」</strong> 或 <strong>「⚡ 扫描本机 Replays」</strong> 解析本地录像文件并一键 AI 复盘。</div>`;
  }

  panel.innerHTML = `
    <div class="panel-head" style="margin-bottom:10px">
      <div>
        <div class="row-inline" style="gap:8px;flex-wrap:wrap">
          <h3 style="margin:0">⚔️ 《英雄联盟》官方战绩中心与 AI 复盘</h3>
          <span class="lol-safety-pill" title="仅调用拳头官方客户端本地只读 REST 接口（LCU 与 2999）及离线读取本地 .rofl 文件，不读内存、不注入 DLL、不触碰游戏进程，对 Vanguard 与腾讯 ACE 反作弊 100% 安全">🛡 零注入 · 反作弊 100% 安全</span>
        </div>
        <span class="muted">支持 LCU 官方时间线（符文 / 对位经济补刀曲线 / 出装轴 / 阵亡坐标）、2999 实时采集与本地 .rofl 回放解析，喂给 AI 教练深度复盘</span>
      </div>
      <div class="row-inline" style="gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn-sm btn-ghost" onclick="refreshLolLcuStatus(${g.id})">🔍 检测大厅</button>
        <button type="button" class="btn btn-sm btn-outline" onclick="scanLolLocalRofl(${g.id}, this)" title="自动扫描本机 Documents\\League of Legends\\Replays 目录下的 .rofl 回放文件">⚡ 扫描本机 Replays</button>
        <button type="button" class="btn btn-sm btn-outline" onclick="importLolRoflPicker(${g.id}, this)" title="手动选择一个或多个本地 .rofl 回放文件（支持 ROFL v1/v2）">📂 导入 .rofl 回放</button>
        <button type="button" class="btn btn-sm btn-accent" onclick="syncLolMatches(${g.id}, this)">🔄 拉取近期战绩 (15场)</button>
      </div>
    </div>
    <div class="lol-status-bar" id="lolLcuStatusBar"></div>
    ${kpiHtml}
    ${listHtml}
  `;
  refreshLolLcuStatus(g.id);
}

function makeReviewExcerpt(md) {
  return String(md || "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 150);
}

function renderReviewCards(sel, reviews, opts = {}) {
  const box = $(sel);
  if (!box) return;
  if (!reviews.length) {
    box.innerHTML = `<div class="empty-state">还没有评测文章，在上方挑一种文风让 AI 帮你写出专属小作文吧！</div>`;
    return;
  }
  const defaultCollapsed = Boolean(opts.defaultCollapsed);
  const collapseAfterFirst = Boolean(opts.collapseAfterFirst);
  const selectable = Boolean(opts.selectable);
  box.innerHTML = reviews.map((r, idx) => {
    const hasExplicit = Object.prototype.hasOwnProperty.call(state.reviewExpandedMap, r.id);
    const isExpanded = hasExplicit
      ? Boolean(state.reviewExpandedMap[r.id])
      : (defaultCollapsed ? false : !(collapseAfterFirst && idx > 0));
    const isSel = selectable && state.reviewSelectedIds.has(r.id);
    const excerpt = makeReviewExcerpt(r.content);
    const chkHtml = selectable
      ? `<input type="checkbox" class="rev-card-chk" ${isSel ? "checked" : ""} onclick="event.stopPropagation(); toggleReviewSelect(${r.id}, this.checked)" title="勾选此评测" />`
      : "";
    return `
    <div class="review-card ${isExpanded ? "" : "collapsed"}${isSel ? " selected" : ""}" data-rid="${r.id}">
      <div class="review-card-head" onclick="toggleReviewCard(${r.id})">
        <div class="review-card-head-left">
          ${chkHtml}
          <span class="review-chev">▾</span>
          <span class="badge badge-green">${esc(state.presets.review_styles[r.style] || r.style)}</span>
          ${r.game_name ? `<span class="muted">《${esc(r.game_name)}》</span>` : ""}
          <span class="session-title">${esc(r.title)}</span>
          ${r.rating_suggested != null ? `<span class="badge badge-gold">建议评分 ${r.rating_suggested}/10</span>` : ""}
        </div>
        <div class="row-inline" style="gap:6px" onclick="event.stopPropagation()">
          <span class="muted">${esc((r.created_at || "").slice(0, 16))}</span>
          <button type="button" class="btn btn-sm btn-ghost rev-toggle-btn" onclick="toggleReviewCard(${r.id})">${isExpanded ? "收起" : "展开"}</button>
          <button type="button" class="btn btn-sm btn-outline" onclick="copyReview(${r.id})">复制</button>
          <a class="btn btn-sm btn-ghost" href="/api/reviews/${r.id}/export" onclick="if(window.gcRecordEvent)window.gcRecordEvent('exports',1)">导出 .md</a>
          <button type="button" class="btn btn-sm btn-danger" onclick="deleteReview(${r.id})">删</button>
        </div>
      </div>
      ${excerpt ? `<div class="review-preview">${esc(excerpt)}...</div>` : ""}
      <div class="review-body" id="rev-body-${r.id}">${renderMarkdown(r.content)}</div>
      <textarea id="rev-raw-${r.id}" style="display:none">${esc(r.content)}</textarea>
    </div>
  `;
  }).join("");
}

window.toggleReviewCard = (rid) => {
  const cards = document.querySelectorAll(`.review-card[data-rid="${rid}"]`);
  if (!cards.length) return;
  const activeRoot = document.querySelector(".view.active");
  const primary = (activeRoot && activeRoot.querySelector(`.review-card[data-rid="${rid}"]`)) || cards[0];
  const nowCollapsed = !primary.classList.contains("collapsed");
  state.reviewExpandedMap[rid] = !nowCollapsed;
  cards.forEach((card) => {
    card.classList.toggle("collapsed", nowCollapsed);
    const btn = card.querySelector(".rev-toggle-btn");
    if (btn) btn.textContent = nowCollapsed ? "展开" : "收起";
  });
};

function getFilteredReviewsList() {
  const q = ($("#reviewsSearch") ? $("#reviewsSearch").value : "").trim().toLowerCase();
  return (state.allReviewsCache || []).filter((r) => {
    if (!q) return true;
    return `${r.game_name || ""} ${r.title || ""} ${r.content || ""}`.toLowerCase().includes(q);
  });
}

function updateReviewsBatchControls(visibleList = null) {
  const list = visibleList || getFilteredReviewsList();
  const validIds = new Set((state.allReviewsCache || []).map((r) => r.id));
  for (const id of [...state.reviewSelectedIds]) {
    if (!validIds.has(id)) state.reviewSelectedIds.delete(id);
  }
  const visSelected = list.filter((r) => state.reviewSelectedIds.has(r.id)).length;
  const totalSelected = state.reviewSelectedIds.size;
  const chkAll = $("#chkSelectAllReviews");
  if (chkAll) {
    chkAll.disabled = list.length === 0;
    chkAll.checked = list.length > 0 && visSelected === list.length;
    chkAll.indeterminate = visSelected > 0 && visSelected < list.length;
  }
  const delBtn = $("#btnBatchDeleteReviews");
  const cntEl = $("#revSelectedCount");
  if (cntEl) cntEl.textContent = String(totalSelected);
  if (delBtn) delBtn.style.display = totalSelected > 0 ? "" : "none";
}

window.toggleReviewSelect = (rid, checked) => {
  if (checked) state.reviewSelectedIds.add(rid);
  else state.reviewSelectedIds.delete(rid);
  const card = document.querySelector(`#allReviewsList .review-card[data-rid="${rid}"]`);
  if (card) card.classList.toggle("selected", Boolean(checked));
  updateReviewsBatchControls();
};

function renderFilteredAllReviews() {
  const prevRevY = (state.activeView === "reviews" && !_isRestoringScroll) ? _getScrollY() : 0;
  const list = getFilteredReviewsList();
  const cntBadge = $("#reviewsCountBadge");
  if (cntBadge) cntBadge.textContent = `${list.length} 篇`;
  renderReviewCards("#allReviewsList", list, { defaultCollapsed: true, selectable: true });
  updateReviewsBatchControls(list);
  if (prevRevY > 0 && state.activeView === "reviews" && !_isRestoringScroll) {
    const afterY = _getScrollY();
    if (Math.abs(afterY - prevRevY) > 4) _setScrollY(prevRevY);
  }
}

window.copyReview = async (id) => {
  const activeRoot = document.querySelector(".view.active");
  const el = (activeRoot && activeRoot.querySelector(`textarea[id="rev-raw-${id}"]`)) || $(`#rev-raw-${id}`);
  if (!el) return;
  try {
    await navigator.clipboard.writeText(el.value);
    toast("评测 Markdown 已复制到剪贴板！");
  } catch { toast("复制失败，请手动选中复制", true); }
};

window.deleteReview = async (id) => {
  const ok = await showConfirm("确定删除这篇评测吗？此操作不可撤销。", { title: "删除评测", okText: "确认删除", danger: true });
  if (!ok) return;
  try {
    await api(`/api/reviews/${id}`, { method: "DELETE" });
    toast("已删除评测");
    if (typeof _markViewsDirty === "function") _markViewsDirty("reviews", "dashboard", "games");
    if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
    else loadAllReviews();
  } catch (e) { toast(e.message, true); }
};

async function loadAllReviews() {
  const reqSeq = (state._reviewsReqSeq = (state._reviewsReqSeq || 0) + 1);
  try {
    const [reviews, games, sources] = await Promise.all([
      api("/api/reviews"),
      api("/api/games"),
      api("/api/sources"),
    ]);
    if (reqSeq !== state._reviewsReqSeq) return;
    state.games = games;
    state.sources = sources;

    // Populate standalone composer dropdowns (no re-importing ever needed!)
    const srcSel = $("#hubRevSourceSelect");
    if (srcSel) {
      srcSel.innerHTML = `<option value="">-- 从已登记目录快捷填充 --</option>` +
        sources.map((s) => `<option value="${esc(s.folder_path)}" data-label="${esc(s.game_name || s.label)}">${esc(s.label)} (${esc(formatSourceCountBadge(s))})</option>`).join("");
      syncSearchSelect("hubRevSourceSelect");
    }
    const gSel = $("#hubRevGameSelect");
    if (gSel) {
      gSel.innerHTML = games.length
        ? games.map((g) => `<option value="${g.id}">${esc(g.name)}（${fmtHours(g.total_seconds)}h · ${g.screenshot_count}帧）</option>`).join("")
        : `<option value="">暂无已登记游戏，请先切到「直接基于自定义截图目录」模式</option>`;
      syncSearchSelect("hubRevGameSelect");
    }

    state.allReviewsCache = reviews;
    // Default-collapse composer when user already has saved reviews so essays are immediately visible
    if (reviews.length > 0 && !state._hubComposerTouched) {
      state.hubComposerCollapsed = true;
    }
    const comp = $("#hubReviewComposer");
    const cBtn = $("#btnToggleHubComposer");
    if (comp) comp.classList.toggle("collapsed", state.hubComposerCollapsed);
    if (cBtn) cBtn.textContent = state.hubComposerCollapsed ? "+ 展开写新评测" : "收起创作面板";
    renderFilteredAllReviews();
    if (!state._viewLoadedAt) state._viewLoadedAt = {};
    if (!state._viewDirty) state._viewDirty = {};
    state._viewLoadedAt.reviews = Date.now();
    state._viewDirty.reviews = false;
  } catch (e) { toast(e.message, true); }
}

/* --- Add / Edit Game Modal --- */
function populateGameModal(game = null) {
  $("#gmId").value = game ? game.id : "";
  $("#gameModalTitle").textContent = game ? `编辑《${game.name}》` : "添加游戏";
  $("#btnDeleteGame").style.display = game ? "" : "none";
  $("#windowPickerList").style.display = "none";

  $("#gmName").value = game ? game.name : "";
  $("#gmProcs").value = game ? (game.process_names || []).join(", ") : "";
  $("#gmKeywords").value = game ? (game.window_keywords || []).join(", ") : "";
  $("#gmPlatform").value = game ? (game.platform || "Windows") : "Windows";
  if ($("#gmSubPlatform")) {
    const gmSubSel = $("#gmSubPlatform");
    const wantSub = game ? (game.sub_platform || "") : "";
    if (wantSub && !Array.from(gmSubSel.options).some((o) => o.value === wantSub)) {
      const opt = document.createElement("option");
      opt.value = wantSub;
      opt.textContent = wantSub;
      gmSubSel.appendChild(opt);
    }
    gmSubSel.value = wantSub;
  }
  $("#gmStatus").value = game ? (game.status || "playing") : "playing";
  $("#gmYear").value = game && game.release_year ? game.release_year : "";
  $("#gmRating").value = game && game.rating != null ? game.rating : "";
  $("#gmInterval").value = game && game.capture_interval ? game.capture_interval : "";
  $("#gmAutoCap").checked = game ? Boolean(game.auto_capture) : true;
  $("#gmCapBg").checked = game ? Boolean(game.capture_in_background) : false;
  const crop = (game && game.capture_crop) || {};
  $("#gmCropTop").value = Math.round((crop.top || 0) * 100);
  $("#gmCropBottom").value = Math.round((crop.bottom || 0) * 100);
  $("#gmCropLeft").value = Math.round((crop.left || 0) * 100);
  $("#gmCropRight").value = Math.round((crop.right || 0) * 100);
  $("#obsPreviewImg").style.display = "none";
  state.pickedHwnd = 0;
  $("#obsPreviewHint").textContent = "请先点上方「从当前运行窗口一键选取」选中 OBS 窗口";
  $("#gmAchUnlocked").value = game ? (game.achievements_unlocked || 0) : "";
  $("#gmAchTotal").value = game ? (game.achievements_total || 0) : "";
  const platSec = game ? Number(game.platform_playtime_seconds || 0) : 0;
  $("#gmPlatHours").value = platSec > 0 ? (platSec / 3600).toFixed(1) : "";
  $("#gmPlatHours").dataset.origVal = $("#gmPlatHours").value;
  $("#gmUsePlatTime").checked = game ? (game.use_platform_playtime !== false) : true;
  $("#gmPlatSourceHint").textContent = game && game.playtime_source
    ? `当前校准来源：${game.playtime_source}${game.playtime_synced_at ? `（${game.playtime_synced_at.slice(0, 16)}）` : ""} · 关闭校准可恢复仅按本机记录计算`
    : "关闭校准将仅按本机记录会话统计；手动填写将锁定为「手动校准」不被自动覆盖";
  $("#gmNotes").value = game ? (game.notes || "") : "";
  if ($("#gmDescription")) {
    const descEl = $("#gmDescription");
    descEl.value = game ? (game.description || "") : "";
    descEl.dataset.loaded = (!game || Object.prototype.hasOwnProperty.call(game, "description")) ? "1" : "0";
  }
  if ($("#gmInstallDir")) $("#gmInstallDir").value = game ? (game.install_dir || "") : "";
  if ($("#gmLaunchCmd")) $("#gmLaunchCmd").value = game ? (game.launch_cmd || "") : "";
  $("#gmCoverFile").value = "";

  const chosen = new Set(game ? (game.genres || []) : []);
  const custom = [...chosen].filter((g) => !state.presets.genres.includes(g));
  $$("#gmGenreChips .genre-chip").forEach((c) => c.classList.toggle("active", chosen.has(c.dataset.genre)));
  $("#gmGenresCustom").value = custom.join(", ");
}

window.openAddGameModal = () => { populateGameModal(null); openModal("gameModal"); };
let _editGameReqSeq = 0;
window.openEditGameModal = async (gameId) => {
  if (!gameId) return;
  const reqSeq = ++_editGameReqSeq;
  try {
    // Always load canonical full game record so detail-only fields (description / official_intro / auto_tags / launch_profiles) are never blanked out if /api/games returns slim summaries
    const fg = await api(`/api/games/${gameId}`);
    if (reqSeq !== _editGameReqSeq) return;
    syncCachedGame(fg);
    populateGameModal(fg);
    openModal("gameModal");
  } catch (e) {
    if (reqSeq !== _editGameReqSeq) return;
    const g = state.games.find((x) => Number(x.id) === Number(gameId));
    if (g) {
      populateGameModal(g);
      openModal("gameModal");
    } else {
      toast("加载游戏信息失败：" + e.message, true);
    }
  }
};

/* --- Universal PC Library Scanner Modal (Steam / Epic / GOG / Xbox / Ubisoft / EA / Battle.net + AI Folder Scan) --- */
function _renderLibPlatformPills() {
  const platforms = [...new Set(state.steamScanItems.map((g) => g.platform))];
  const aiCount = state.steamScanItems.filter((g) => g.ai_identified).length;
  $("#libPlatformPills").innerHTML = [
    `<button type="button" class="genre-chip ${state.libFilterPlatform === "" ? "active" : ""}" data-plat="">全部 (${state.steamScanItems.length})</button>`,
    ...(aiCount ? [`<button type="button" class="genre-chip ${state.libFilterPlatform === "__ai__" ? "active" : ""}" data-plat="__ai__">✨ AI 识别 (${aiCount})</button>`] : []),
    ...platforms.map((p) => {
      const cnt = state.steamScanItems.filter((x) => x.platform === p).length;
      return `<button type="button" class="genre-chip ${state.libFilterPlatform === p ? "active" : ""}" data-plat="${esc(p)}">${esc(p)} (${cnt})</button>`;
    }),
  ].join("");
  $$("#libPlatformPills .genre-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$("#libPlatformPills .genre-chip").forEach((x) => x.classList.remove("active"));
      btn.classList.add("active");
      state.libFilterPlatform = btn.dataset.plat;
      renderLibraryScanList();
    });
  });
}

function renderLibraryScanList() {
  const q = ($("#libScanSearch").value || "").trim().toLowerCase();
  const fp = state.libFilterPlatform;
  const rows = state.steamScanItems
    .map((g, idx) => ({ g, idx }))
    .filter(({ g }) => {
      if (fp === "__ai__") {
        if (!g.ai_identified) return false;
      } else if (fp && g.platform !== fp) {
        return false;
      }
      if (q && !`${g.name || ""} ${g.en_name || ""} ${(g.aliases || []).join(" ")} ${(g.process_names || []).join(" ")}`.toLowerCase().includes(q)) return false;
      return true;
    });

  $("#steamScanList").innerHTML = rows.map(({ g, idx }) => `
    <label class="steam-row">
      <input type="checkbox" class="steam-chk" data-idx="${idx}" ${g.already_imported ? "disabled" : (g._precheck ? "checked" : "")} />
      <div style="flex:1;min-width:0">
        <div style="font-weight:700;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span class="badge badge-cyan">${esc(g.platform)}</span>
          ${g.ai_identified ? `<span class="badge badge-gold">✨ AI 识别</span>` : ""}
          <span>${esc(g.name)}</span>
          ${g.release_year ? `<span class="muted" style="font-size:11.5px;font-weight:500">(${esc(g.release_year)})</span>` : ""}
          ${g.already_imported ? `<span class="badge badge-green">已导入</span>` : ""}
        </div>
        <div class="muted">进程: ${esc((g.process_names || []).join(", ") || "待手动补充")}${(g.genres || []).length ? ` · ${esc(g.genres.join(" / "))}` : ""}${g.install_dir ? ` · ${esc(g.install_dir)}` : ""}</div>
      </div>
    </label>
  `).join("") || `<div class="empty-state">当前筛选条件下没有发现未导入的游戏</div>`;
}

window.openSteamModal = async () => {
  openModal("steamModal");
  state.libFilterPlatform = "";
  $("#libScanSearch").value = "";
  $("#libPlatformPills").innerHTML = "";
  $("#steamScanStatus").textContent = "正在扫描 Steam / Epic Games / GOG / Xbox(XGP) / Ubisoft / EA / Battle.net 等本机游戏库...";
  $("#steamScanList").innerHTML = "";
  try {
    const res = await api("/api/library/scan");
    state.steamScanItems = res.games || [];
    const counts = res.platform_counts || {};
    const summaryParts = Object.entries(counts).map(([k, v]) => `${k} ${v} 款`);
    $("#steamScanStatus").textContent = state.steamScanItems.length
      ? `共扫描到 ${state.steamScanItems.length} 款本机 PC 游戏（${summaryParts.join(" · ")}）：`
      : "未自动检测到主流平台已安装游戏，可使用下方「✨ AI 智能扫描」扫描硬盘游戏文件夹。";
    _renderLibPlatformPills();
    renderLibraryScanList();
  } catch (e) {
    $("#steamScanStatus").textContent = "扫描失败：" + e.message;
  }
};

/* --- Lightbox (with Prev / Next + Keyboard Navigation) --- */
function showLightboxShot(shot) {
  state.lightboxShot = shot;
  $("#lbImg").src = shotUrl(shot);
  const posTxt = state.lightboxList.length > 1 ? `(${state.lightboxIdx + 1}/${state.lightboxList.length}) · ` : "";
  $("#lbInfo").textContent = `${posTxt}#${shot.id} · ${shot.captured_at} · ${shot.width}×${shot.height}`;
  $("#lbCaption").value = shot.caption || "";
  $("#lbToggleHL").textContent = shot.is_highlight ? "★ 取消高光" : "☆ 标为高光";
  $("#lbPrev").disabled = state.lightboxIdx <= 0;
  $("#lbNext").disabled = state.lightboxIdx < 0 || state.lightboxIdx >= state.lightboxList.length - 1;
}

window.openLightboxById = (shotId, sid = null) => {
  const list = (sid != null && state.sessionShotsMap[sid]) ? state.sessionShotsMap[sid] : (state.shotMap[shotId] ? [state.shotMap[shotId]] : []);
  const idx = list.findIndex((x) => x.id === shotId);
  const shot = idx >= 0 ? list[idx] : state.shotMap[shotId];
  if (!shot) return;
  state.lightboxList = list;
  state.lightboxIdx = idx >= 0 ? idx : 0;
  showLightboxShot(shot);
  openModal("lightboxModal");
};

function stepLightbox(delta) {
  if (!$("#lightboxModal").classList.contains("open")) return;
  const nxt = state.lightboxIdx + delta;
  if (nxt < 0 || nxt >= state.lightboxList.length) return;
  state.lightboxIdx = nxt;
  showLightboxShot(state.lightboxList[nxt]);
}

/* --- Steam Replay Strip Renderer --- */
function buildRadarSvg(radar) {
  const w = 310, h = 235, cx = 155, cy = 122, r = 74;
  const items = (radar || []).slice(0, 6);
  const n = items.length || 6;
  const angles = Array.from({ length: n }, (_, i) => -Math.PI / 2 + (i * 2 * Math.PI) / n);

  const poly = (frac) => angles.map((a) => `${(cx + Math.cos(a) * r * frac).toFixed(1)},${(cy + Math.sin(a) * r * frac).toFixed(1)}`).join(" ");
  const valPts = items.map((it, i) => {
    const sc = it.score > 0 ? Math.max(0.14, Math.min(1, it.score / 100)) : 0.08;
    const a = angles[i];
    return `${(cx + Math.cos(a) * r * sc).toFixed(1)},${(cy + Math.sin(a) * r * sc).toFixed(1)}`;
  }).join(" ");

  const spokes = angles.map((a) =>
    `<line x1="${cx}" y1="${cy}" x2="${(cx + Math.cos(a) * r).toFixed(1)}" y2="${(cy + Math.sin(a) * r).toFixed(1)}" stroke="rgba(120,160,130,0.28)" stroke-width="1"/>`
  ).join("");

  const labels = items.map((it, i) => {
    const a = angles[i];
    const lx = cx + Math.cos(a) * (r + 22);
    const ly = cy + Math.sin(a) * (r + 18) + 4;
    const anchor = Math.cos(a) < -0.25 ? "end" : Math.cos(a) > 0.25 ? "start" : "middle";
    return `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" fill="var(--text, #eef7f1)" font-size="11.5" font-weight="700">${esc(it.genre)}</text>`;
  }).join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block">
      <polygon points="${poly(0.33)}" fill="none" stroke="rgba(120,160,130,0.28)"/>
      <polygon points="${poly(0.66)}" fill="none" stroke="rgba(120,160,130,0.28)"/>
      <polygon points="${poly(1.0)}" fill="none" stroke="rgba(120,160,130,0.34)"/>
      ${spokes}
      <polygon points="${valPts}" fill="rgba(var(--accent-rgb, 168, 139, 250), 0.34)" stroke="var(--accent, #e9dcfb)" stroke-width="2"/>
      ${labels}
    </svg>
  `;
}

function buildDonutSvg(era) {
  const segs = [
    { label: "新品", pct: era.new_pct || 0, color: "#4ad8f4" },
    { label: "近年作品", pct: era.recent_pct || 0, color: "#d86676" },
    { label: "经典之作", pct: era.classic_pct || 0, color: "#f2ca4e" },
  ];
  const tot = segs.reduce((a, s) => a + s.pct, 0);
  const lead = segs.reduce((a, b) => (b.pct > a.pct ? b : a), segs[0]);
  const r = 56, cx = 110, cy = 82, circ = 2 * Math.PI * r;
  let offset = 0;
  const arcs = tot > 0
    ? segs.map((s) => {
      const len = (s.pct / tot) * circ;
      const el = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${s.color}" stroke-width="24" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`;
      offset += len;
      return el;
    }).join("")
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(110,140,120,0.3)" stroke-width="24"/>`;

  return `
    <svg viewBox="0 0 220 164" style="width:100%;max-width:220px;margin:0 auto;display:block">
      ${arcs}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="var(--text, #eef7f1)" font-size="12" font-weight="700">${tot > 0 ? lead.label : "暂无"}</text>
      <text x="${cx}" y="${cy + 18}" text-anchor="middle" fill="${tot > 0 ? lead.color : "#889f90"}" font-size="19" font-weight="900">${tot > 0 ? lead.pct + "%" : "--"}</text>
    </svg>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);text-align:center;margin-top:6px">
      ${segs.map((s) => `
        <div>
          <div style="font-size:18px;font-weight:900;color:${s.color}">${s.pct}%</div>
          <div style="font-size:11px;color:var(--text-muted)">${s.label}</div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderReplayStrip(data) {
  const stage = $("#replayStripStage");
  if (!stage) return;
  const quote = ($("#recapQuoteInput") ? $("#recapQuoteInput").value : "").trim() || data.default_quote || "";
  const top = data.top_games || [];
  const top3 = top.slice(0, 3);
  const top4_10 = top.slice(3, 10);
  const mosaicSrc = top.slice(0, 6);
  const mosaicHtml = mosaicSrc.length
    ? Array.from({ length: 6 }, (_, i) => {
      const g = mosaicSrc[i % mosaicSrc.length];
      const u = topGameCoverUrl(g);
      return u ? `<img src="${esc(u)}" loading="lazy" decoding="async" alt=""/>` : `<div style="background:#183322"></div>`;
    }).join("")
    : "";

  const avHtml = data.user_avatar
    ? `<img src="${esc(coverUrl(data.user_avatar))}" loading="lazy" decoding="async" alt=""/>`
    : `<div style="width:34px;height:34px;border-radius:8px;background:#7cf24e;color:#07140b;display:grid;place-items:center;font-weight:900">${esc((data.user_nickname || "P").slice(0, 1))}</div>`;

  const ach = Number(data.achievements_unlocked || 0);
  const heroRightNum = ach > 0 ? ach.toLocaleString() : (Number(data.highlights_count || 0) + Number(data.ai_logs_count || 0)).toLocaleString();
  const heroRightLbl = ach > 0 ? "解锁的成就" : "高光与冒险日志";
  const heroRightSub = ach > 0
    ? `AI 冒险日志 ${Number(data.ai_logs_count || 0)} 篇 · 评测 ${Number(data.reviews_count || 0)} 篇`
    : `自动记录 ${Number(data.screenshots_count || 0).toLocaleString()} 帧游戏瞬间`;
  const heroRightBot = ach > 0
    ? `${Number(data.rare_achievements || 0)} 稀有成就 · ${Number(data.perfect_count || 0)} 全成就游戏`
    : `${Number(data.highlights_count || 0)} 高光 · ${Number(data.ai_logs_count || 0)} AI日志 · ${Number(data.reviews_count || 0)} 评测`;

  const maxBucketSec = Math.max(...(data.buckets || []).map((b) => b.seconds || 0), 1);
  const favBuckets = (data.buckets || []).filter((b) => b.seconds > 0 || (data.buckets || []).length <= 12).slice(0, 12);

  stage.innerHTML = `
    <div class="strip">
      <div class="strip-header">
        <div class="strip-mosaic">${mosaicHtml}</div>
        <div class="strip-header-scrim"></div>
        <div class="strip-header-content">
          <div class="strip-user">${avHtml}<span>${esc(data.user_nickname)}</span><span style="color:var(--text);font-weight:500">的</span></div>
          <div class="strip-title">${esc(data.label)}</div>
          <div class="strip-sub">约 ${Number(data.total_hours || 0).toLocaleString()} 小时 &nbsp;/&nbsp; ${Number(data.total_sessions || 0).toLocaleString()} 次游戏会话</div>
        </div>
      </div>

      <div class="strip-body">
        <div class="strip-quote">${esc(quote)}</div>

        <div class="strip-heroes">
          <div class="strip-hero-card">
            <div class="strip-hero-num">${Number(data.games_played || 0).toLocaleString()}</div>
            <div class="strip-hero-lbl">玩过的游戏</div>
            <div class="strip-hero-sub">${data.has_prev ? `比上期${data.games_delta >= 0 ? "多" : "少"} ${Math.abs(data.games_delta)} 款 · ` : ""}累计 ${data.total_hours} 小时</div>
            <div class="strip-hero-bot">${data.first_time_games} 首次玩 · ${data.completed_count} 已通关 · ${data.perfect_count} 全成就</div>
          </div>
          <div class="strip-hero-card">
            <div class="strip-hero-num">${heroRightNum}</div>
            <div class="strip-hero-lbl">${heroRightLbl}</div>
            <div class="strip-hero-sub">${heroRightSub}</div>
            <div class="strip-hero-bot">${heroRightBot}</div>
          </div>
        </div>

        ${top3.length ? `
          <div class="strip-top3">
            ${top3.map((g, i) => {
    const u = topGameCoverUrl(g);
    return `
              <div class="strip-t3-card">
                ${u ? `<img src="${esc(u)}" loading="lazy" decoding="async" alt="${esc(g.name)}"/>` : `<div class="game-cover-fallback">${esc(g.name.slice(0, 2))}</div>`}
                <span class="badge badge-green" style="position:absolute;top:8px;left:8px">#${i + 1}</span>
                <span class="badge" style="position:absolute;top:8px;right:8px">${g.hours}h</span>
                <div class="strip-t3-scrim">
                  <div class="strip-t3-name">${esc(g.name)}</div>
                  <div class="strip-t3-stats">
                    <div><strong>${g.share_pct}%</strong><span>时间占比</span></div>
                    <div><strong>${g.sessions}</strong><span>会话数</span></div>
                  </div>
                </div>
              </div>
            `;
  }).join("")}
          </div>
        ` : `<div class="strip-card empty-state">该时间区间或所选目录内暂无游玩记录（若刚导入了往年历史截图或录像，请切换至「全部历程」或「自定义日期」）</div>`}

        ${top4_10.length ? `
          <div class="strip-card">
            ${top4_10.map((g, idx) => {
    const u = topGameCoverUrl(g);
    return `
              <div class="strip-rank-row">
                <span class="strip-rk">${String(idx + 4).padStart(2, "0")}</span>
                ${u ? `<img class="strip-thumb" src="${esc(u)}" loading="lazy" decoding="async" alt=""/>` : `<div class="strip-thumb"></div>`}
                <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.name)}</strong>
                <strong style="text-align:right">${g.share_pct}%</strong>
                <span class="muted" style="text-align:right">${g.sessions} 次</span>
              </div>
            `;
  }).join("")}
          </div>
        ` : ""}

        <div class="strip-card">
          <div class="strip-card-head"><h4>游玩设备</h4></div>
          <div class="plat-row muted" style="font-size:11px;padding:0 0 6px">
            <span>平台</span><span>游戏数</span><span>会话数</span><span></span><span style="text-align:right">时长占比</span>
          </div>
          ${(data.platforms || []).map((p, idx) => `
            <div class="plat-row">
              <strong>${esc(p.platform)}</strong>
              <span>${p.games}</span>
              <span>${p.sessions}</span>
              <div class="plat-track"><div class="plat-fill ${idx === 0 ? "top" : ""}" style="width:${Math.max(2, p.share_pct)}%"></div></div>
              <strong style="text-align:right">${p.share_pct.toFixed(2)}%</strong>
            </div>
          `).join("") || `<div class="muted">暂无平台分布数据</div>`}
        </div>

        <div class="strip-charts-2">
          <div class="strip-card">
            <div class="strip-card-head" style="justify-content:center"><h4>玩出真我</h4></div>
            ${buildRadarSvg(data.genre_radar)}
          </div>
          <div class="strip-card">
            <div class="strip-card-head" style="justify-content:center"><h4>游戏发行年代</h4></div>
            ${buildDonutSvg(data.release_eras || {})}
          </div>
        </div>

        <div class="strip-card">
          <div class="strip-card-head">
            <h4>${esc(data.bucket_title || "每月游戏时间")}</h4>
            ${data.peak_bucket && data.peak_bucket.seconds > 0 ? `<strong style="color:var(--accent)">${esc(data.peak_bucket.label)} 最活跃</strong>` : ""}
          </div>
          <div class="bar-chart">
            ${(data.buckets || []).map((b) => {
    const hPx = b.seconds > 0 ? Math.max(6, Math.round((b.seconds / maxBucketSec) * 105)) : 4;
    return `
                <div class="bar-col">
                  <span class="bar-pct" style="${b.is_peak ? "color:var(--accent)" : ""}">${b.share_pct}%</span>
                  <div class="bar-rect ${b.is_peak ? "peak" : ""}" style="height:${hPx}px" title="${esc(b.label)}: ${b.hours}小时"></div>
                  <span class="bar-lbl" style="${b.is_peak ? "color:var(--accent);font-weight:700" : ""}">${esc(b.label)}</span>
                </div>
              `;
  }).join("")}
          </div>
          ${favBuckets.length ? `
            <div class="strip-card-head" style="margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.08)">
              <h4 style="font-size:15px">时段最爱</h4>
              <span class="muted">时段总时长 / 第一名及其占比</span>
            </div>
            <div class="fav-grid">
              ${favBuckets.map((b) => `
                <div class="fav-cell">
                  <div class="fav-top"><span class="fav-lbl">${esc(b.label)}</span><span class="muted">${b.hours} 小时</span></div>
                  <div class="fav-bot">
                    <span class="fav-game">${esc(b.top_game_name || "暂无记录")}</span>
                    ${b.top_game_name ? `<span class="muted">${b.top_game_share}%</span>` : ""}
                  </div>
                </div>
              `).join("")}
            </div>
          ` : ""}
        </div>

        <div class="strip-card">
          <div class="strip-card-head"><h4>历程动态</h4></div>
          <div class="ledger-grid">
            <div class="ledger-row"><span>撰写评测小作文</span><span class="ledger-dots"></span><span class="ledger-val">${data.reviews_count}</span></div>
            <div class="ledger-row"><span>AI 冒险日志</span><span class="ledger-dots"></span><span class="ledger-val">${data.ai_logs_count}</span></div>
            <div class="ledger-row"><span>抓拍高光瞬间</span><span class="ledger-dots"></span><span class="ledger-val">${data.highlights_count}</span></div>
            <div class="ledger-row"><span>自动记录截帧</span><span class="ledger-dots"></span><span class="ledger-val">${data.screenshots_count.toLocaleString()}</span></div>
            <div class="ledger-row"><span>已通关游戏</span><span class="ledger-dots"></span><span class="ledger-val">${data.completed_count}</span></div>
            <div class="ledger-row"><span>全成就游戏</span><span class="ledger-dots"></span><span class="ledger-val">${data.perfect_count}</span></div>
            <div class="ledger-row"><span>首次游玩新坑</span><span class="ledger-dots"></span><span class="ledger-val">${data.first_time_games}</span></div>
            <div class="ledger-row"><span>最长单次马拉松</span><span class="ledger-dots"></span><span class="ledger-val">${data.longest_session_hours}h</span></div>
          </div>
        </div>

        <div style="text-align:center;padding:8px 0 4px;font-size:11px;color:var(--text-dim)">
          GAMECHRONICLE REPLAY STRIP &nbsp;/&nbsp; ${esc(data.range_text)}
        </div>
      </div>
    </div>
  `;
}

function renderSources() {
  const box = $("#recapSourcesList");
  const sumEl = $("#recapSourcesSummary");
  const panel = $("#recapSourcesPanel");
  const tBtn = $("#btnToggleRecapSources");
  const list = state.sources || [];
  if (sumEl) {
    const enCnt = list.filter((s) => s.enabled).length;
    sumEl.textContent = `已启用 ${enCnt} / ${list.length} 个目录`;
  }
  if (panel) panel.classList.toggle("collapsed", !state.recapSourcesExpanded);
  if (tBtn) tBtn.textContent = state.recapSourcesExpanded ? "收起列表" : "展开管理";
  if (!box) return;
  box.innerHTML = list.map((src) => `
    <div class="source-chip ${src.enabled ? "enabled" : ""}">
      <input type="checkbox" ${src.enabled ? "checked" : ""} onchange="toggleSourceEnabled(${src.id}, this.checked)" title="勾选以包含在回顾中" />
      <div class="source-info">
        <div class="source-name">
          ${esc(src.label)}
          <span class="badge ${src.is_builtin ? "badge-green" : "badge-cyan"}" style="margin-left:4px">${esc(formatSourceCountBadge(src))}</span>
          ${src.game_name ? `<span class="badge" style="margin-left:4px">→ ${esc(src.game_name)}</span>` : (!src.is_builtin ? `<span class="badge" style="margin-left:4px">自动识别游戏</span>` : "")}
        </div>
        <div class="source-path" title="${esc(src.folder_path)}">${esc(src.folder_path)}</div>
      </div>
      ${!src.is_builtin ? `
        <button class="btn btn-sm btn-ghost" onclick="openRebindSourceModal(${src.id})" title="将该目录改绑到指定游戏（支持多个目录绑同一款游戏）">✎</button>
        <button class="btn btn-sm btn-ghost" onclick="rescanSource(${src.id}, this)" title="重新扫描目录变化">↻</button>
        <button class="btn btn-sm btn-danger" onclick="deleteSource(${src.id})" title="移除此目录（不会删除磁盘原图）">✕</button>
      ` : ""}
    </div>
  `).join("");
}

window.toggleSourceEnabled = async (id, enabled) => {
  try {
    await api(`/api/sources/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    await loadRecap();
  } catch (e) { toast(e.message, true); }
};

window.rescanSource = async (id, btn) => {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "...";
  try {
    const res = await api(`/api/sources/${id}/scan?async_mode=true`, { method: "POST" });
    if (res.async && res.task) {
      if (attachSubmittedTask(res.task, true)) toast("已转入后台重新扫描目录，可继续浏览其它页面");
    } else {
      toast(`重新扫描完成：索引 ${res.indexed_files} 张截图，聚类 ${res.sessions_created} 次游玩`);
      await loadRecap();
    }
  } catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.textContent = old; }
};

function renderMergeModalLists() {
  const q = ($("#mergeModalSearch").value || "").trim().toLowerCase();
  const games = state.games || [];
  const filtered = games.filter((g) => !q || `${g.name} ${g.platform}`.toLowerCase().includes(q));
  // Keep already-checked items at the top when not searching
  const sorted = [...filtered].sort((a, b) => {
    const ac = state.mergeModalSelected.has(a.id) ? 0 : 1;
    const bc = state.mergeModalSelected.has(b.id) ? 0 : 1;
    if (ac !== bc) return ac - bc;
    return (b.session_count + b.screenshot_count) - (a.session_count + a.screenshot_count);
  });

  const pickBox = $("#mergeModalPickList");
  pickBox.innerHTML = sorted.map((g) => {
    const chk = state.mergeModalSelected.has(g.id);
    return `
      <label class="merge-pick-row ${chk ? "checked" : ""}">
        <input type="checkbox" class="merge-chk" ${chk ? "checked" : ""} onchange="toggleMergeModalPick(${g.id})" />
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${esc(g.name)}</strong></span>
        <span class="badge">${esc(g.platform || "Windows")}</span>
        <span class="muted" style="font-variant-numeric:tabular-nums">${g.session_count}次 · ${g.screenshot_count}帧</span>
      </label>
    `;
  }).join("") || `<div class="sselect-empty">未找到匹配「${esc(q)}」的游戏</div>`;

  const pickedGames = Array.from(state.mergeModalSelected)
    .map((id) => games.find((x) => x.id === id))
    .filter(Boolean);

  if (!pickedGames.length) {
    state.mergeModalTargetId = null;
  } else if (!state.mergeModalTargetId || !state.mergeModalSelected.has(state.mergeModalTargetId)) {
    // Auto-default target to the game with the most sessions / screenshots
    const best = [...pickedGames].sort((a, b) =>
      (b.session_count * 100 + b.screenshot_count) - (a.session_count * 100 + a.screenshot_count)
    )[0];
    state.mergeModalTargetId = best.id;
  }

  const targetBox = $("#mergeTargetList");
  if (pickedGames.length < 2) {
    targetBox.innerHTML = `<div class="muted" style="padding:10px 4px">请先在上方搜索并勾选至少 2 款要合并的游戏</div>`;
  } else {
    targetBox.innerHTML = pickedGames.map((g) => {
      const isT = g.id === state.mergeModalTargetId;
      return `
        <label class="merge-target-opt ${isT ? "selected" : ""}" onclick="selectMergeTarget(${g.id})">
          <input type="radio" name="mergeTargetRadio" ${isT ? "checked" : ""} />
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong>${esc(g.name)}</strong>
              <span class="badge">${esc(g.platform || "Windows")}</span>
              ${isT ? `<span class="badge badge-green">主保留条目</span>` : `<span class="badge">将被合并</span>`}
            </div>
            <div class="muted" style="margin-top:2px">${g.session_count} 次历程 · ${g.screenshot_count} 帧 · ${fmtHours(g.total_seconds)}h</div>
          </div>
        </label>
      `;
    }).join("");
  }

  const btn = $("#btnDoMergeGames");
  const canMerge = pickedGames.length >= 2 && Boolean(state.mergeModalTargetId);
  btn.disabled = !canMerge;
  $("#mergeModalSummary").textContent = canMerge
    ? `将把 ${pickedGames.length - 1} 款重复游戏合并进所选主条目`
    : `已选 ${pickedGames.length} 款（需至少 2 款）`;
}

window.toggleMergeModalPick = (gid) => {
  if (state.mergeModalSelected.has(gid)) state.mergeModalSelected.delete(gid);
  else state.mergeModalSelected.add(gid);
  renderMergeModalLists();
};

window.selectMergeTarget = (gid) => {
  state.mergeModalTargetId = gid;
  renderMergeModalLists();
};

window.openMergeModal = async (preselectIds = null) => {
  try {
    const games = await api("/api/games");
    state.games = games;
    if (games.length < 2) return toast("至少需要 2 款游戏才能执行合并", true);
    state.mergeModalSelected = new Set();
    state.mergeModalTargetId = null;
    if (Array.isArray(preselectIds)) {
      for (const id of preselectIds) state.mergeModalSelected.add(Number(id));
    } else if (preselectIds) {
      state.mergeModalSelected.add(Number(preselectIds));
    }
    $("#mergeModalSearch").value = "";
    renderMergeModalLists();
    openModal("mergeModal");
    if (state.mergeModalSelected.size < 2) {
      setTimeout(() => $("#mergeModalSearch").focus(), 40);
    }
  } catch (e) { toast(e.message, true); }
};

window.openDiscoverSourcesModal = async () => {
  openModal("discoverSourcesModal");
  $("#discoverSourcesStatus").textContent = "正在扫描本机 Steam / GOG Galaxy / PC Xbox (Game Bar) / Ubisoft / Switch 截图目录...";
  $("#discoverSourcesList").innerHTML = "";
  try {
    const res = await api("/api/sources/discover");
    state.discoverSources = res.items || [];
    if (!state.discoverSources.length) {
      $("#discoverSourcesStatus").textContent = "未在默认路径发现非空平台截图目录，你仍可点击「+ 添加目录」手动指定任意文件夹。";
      $("#discoverSourcesList").innerHTML = `<div class="empty-state">暂未检测到包含截图的平台默认目录</div>`;
      return;
    }
    const newCnt = state.discoverSources.filter((x) => !x.already_added).length;
    $("#discoverSourcesStatus").textContent = `共发现 ${state.discoverSources.length} 个本机平台截图目录（其中 ${newCnt} 个尚未导入），勾选后可一键零拷贝索引并自动归类游戏：`;
    $("#discoverSourcesList").innerHTML = state.discoverSources.map((d, idx) => {
      const checked = !d.already_added ? "checked" : "";
      const mediaTxt = d.video_count > 0
        ? `${d.image_count} 张截图 + ${d.video_count} 段录像`
        : `${d.image_count} 张截图`;
      return `
        <label class="steam-row" style="align-items:flex-start;cursor:pointer">
          <input type="checkbox" class="disc-chk" data-idx="${idx}" ${checked} style="margin-top:4px" />
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong>${esc(d.label)}</strong>
              <span class="badge badge-cyan">${esc(d.platform)}</span>
              <span class="badge badge-green">${esc(mediaTxt)}</span>
              ${d.already_added ? `<span class="badge badge-gold">已导入（勾选将重新扫描）</span>` : ""}
            </div>
            <div class="muted" style="margin-top:3px;word-break:break-all">${esc(d.folder_path)}</div>
            <div class="muted" style="margin-top:2px">${esc(d.description || "")}</div>
          </div>
        </label>
      `;
    }).join("");
  } catch (e) {
    $("#discoverSourcesStatus").textContent = "扫描失败：" + e.message;
  }
};

window.openRebindSourceModal = async (sourceId) => {
  const src = (state.sources || []).find((s) => s.id === sourceId);
  if (!src) return;
  try {
    const games = await api("/api/games");
    state.games = games;
    $("#rebindSrcId").value = sourceId;
    $("#rebindSrcPath").textContent = `${src.label}：${src.folder_path}`;
    $("#rebindSrcGameId").innerHTML = `<option value="">✨ 按子文件夹 / 文件名自动识别游戏</option>` +
      games.map((g) => `<option value="${g.id}">绑定至：《${esc(g.name)}》</option>`).join("");
    $("#rebindSrcGameId").value = src.game_id ? String(src.game_id) : "";
    syncSearchSelect("rebindSrcGameId");
    $("#rebindSrcTimeMode").value = src.time_mode || "auto";
    openModal("rebindSourceModal");
  } catch (e) { toast(e.message, true); }
};

window.openAddSourceForGame = async (preselectGameId = null) => {
  $("#srcFolderPath").value = "";
  $("#srcLabel").value = "";
  $("#srcRecursive").checked = true;
  $("#srcIncludeVideos").checked = true;
  $("#srcTimeMode").value = "auto";
  try {
    const games = await api("/api/games");
    state.games = games;
    $("#srcGameId").innerHTML = `<option value="">✨ 按子文件夹 / 文件名自动识别游戏</option>` +
      games.map((g) => `<option value="${g.id}">绑定至：《${esc(g.name)}》</option>`).join("");
    if (preselectGameId) $("#srcGameId").value = String(preselectGameId);
    else $("#srcGameId").value = "";
    syncSearchSelect("srcGameId");
  } catch { }
  openModal("sourceModal");
};

window.deleteSource = async (id) => {
  const ok = await showConfirm("确定从回顾中移除该历史截图目录吗？（仅清理索引，绝不会删除你电脑上的原图文件）", {
    title: "移除历史截图目录",
    okText: "确认移除",
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/sources/${id}`, { method: "DELETE" });
    toast("已移除该截图目录");
    await loadRecap();
  } catch (e) { toast(e.message, true); }
};

function getEnabledSourceIds() {
  return (state.sources || []).filter((s) => s.enabled).map((s) => s.id);
}

function applyRecapAiCacheUI(cached, defaultQuote) {
  const quoteInput = $("#recapQuoteInput");
  const panel = $("#recapAiSummaryPanel");
  const textEl = $("#recapAiSummaryText");
  const metaEl = $("#recapAiMeta");
  const genBtn = $("#btnGenRecapAI");

  if (quoteInput) quoteInput.placeholder = defaultQuote || "顶部个性金句（可手动改写，或点右侧让 AI 自动生成）";
  if (cached && (cached.ai_quote || cached.ai_summary)) {
    if (quoteInput) {
      quoteInput.value = cached.ai_quote || "";
      delete quoteInput.dataset.userEdited;
    }
    state.recapAiSummary = cached.ai_summary || "";
    if (panel && textEl && metaEl) {
      if (cached.ai_summary) {
        panel.style.display = "block";
        textEl.innerHTML = renderMarkdown(cached.ai_summary);
        metaEl.textContent = `已缓存 · ${(cached.updated_at || "").slice(0, 16)}${cached.model_used ? ` · ${cached.model_used}` : ""}`;
      } else {
        panel.style.display = "none";
        textEl.innerHTML = "";
        metaEl.textContent = "";
      }
    }
    if (genBtn && !window.renderRecapStudio) genBtn.textContent = "↻ 重新生成 AI 金句与总结";
  } else {
    if (quoteInput) {
      quoteInput.value = "";
      delete quoteInput.dataset.userEdited;
    }
    state.recapAiSummary = "";
    if (panel && textEl && metaEl) {
      panel.style.display = "none";
      textEl.innerHTML = "";
      metaEl.textContent = "";
    }
    if (genBtn && !window.renderRecapStudio) genBtn.textContent = "✦ AI 生成金句与总结";
  }
}

async function loadRecap() {
  const reqSeq = (state._recapReqSeq = (state._recapReqSeq || 0) + 1);
  try {
    const sources = await api("/api/sources");
    if (reqSeq !== state._recapReqSeq) return;
    state.sources = sources;
    renderSources();

    const params = new URLSearchParams({
      period_type: state.recapPeriod,
      tone: window.getRecapTone ? window.getRecapTone() : "warm",
    });
    if (state.recapPeriod === "custom" && state.recapStart && state.recapEnd) {
      params.set("start_date", state.recapStart);
      params.set("end_date", state.recapEnd);
    }
    const enabledIds = getEnabledSourceIds();
    params.set("source_ids", enabledIds.join(","));

    const [data, saved] = await Promise.all([
      api(`/api/recap?${params.toString()}`),
      api("/api/recaps"),
    ]);
    if (reqSeq !== state._recapReqSeq) return;
    state.recapData = data;
    applyRecapAiCacheUI(data.cached_ai, data.default_quote);
    if (window.renderRecapStudio) window.renderRecapStudio(data);
    else if ($("#replayStripStage")) renderReplayStrip(data);
    renderExportedPosters(saved);
    if (!state._viewLoadedAt) state._viewLoadedAt = {};
    if (!state._viewDirty) state._viewDirty = {};
    state._viewLoadedAt.recap = Date.now();
    state._viewDirty.recap = false;
  } catch (e) {
    if (reqSeq !== state._recapReqSeq) return;
    toast(e.message, true);
  }
}

function renderExportedPosters(list) {
  const badge = $("#rsExportCountBadge");
  if (badge) badge.textContent = String((list || []).length);
  const box = $("#exportedPostersList");
  if (!box) return;
  if (!list || !list.length) {
    box.innerHTML = `<div class="muted" style="grid-column:1/-1">点击「🖼 导出海报」即可生成并自动归档当前风格的纪念海报。</div>`;
    return;
  }
  box.innerHTML = list.map((r) => `
    <div class="export-item">
      <div style="min-width:0">
        <div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(r.label)}">${esc(r.label)}</div>
        <div class="muted">${esc((r.created_at || "").slice(0, 16))}</div>
      </div>
      <div class="row-inline" style="gap:6px;flex-shrink:0">
        ${r.poster_path ? `<a class="btn btn-sm btn-outline" href="/api/media/export/${r.id}" target="_blank">查看 / 保存</a>` : ""}
        <button type="button" class="btn btn-sm btn-danger" onclick="deleteRecapPoster(${r.id})" title="删除此导出的海报文件">删除</button>
      </div>
    </div>
  `).join("");
}

window.deleteRecapPoster = async (recapId) => {
  const ok = await showConfirm("确定删除这张已导出的回顾海报吗？（将同时清理本地导出的 PNG 图片文件）", {
    title: "删除回顾海报",
    okText: "确认删除",
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/recaps/${recapId}`, { method: "DELETE" });
    toast("已删除回顾海报");
    const saved = await api("/api/recaps");
    renderExportedPosters(saved);
    if (!state._viewLoadedAt) state._viewLoadedAt = {};
    if (!state._viewDirty) state._viewDirty = {};
    state._viewLoadedAt.recap = Date.now();
    state._viewDirty.recap = false;
  } catch (e) { toast(e.message, true); }
};

/* --- Settings --- */
async function loadPerfCapabilities() {
  const box = $("#perfCapPanel");
  if (!box) return;
  try {
    const c = await api("/api/perf/capabilities");
    const nvBadge = c.nvml_available
      ? `<span class="badge badge-green">已就绪</span>`
      : `<span class="badge">仅 CPU/内存</span>`;
    const pmBadge = c.fps_ready
      ? `<span class="badge badge-green">FPS/1% Low 已就绪</span>`
      : (c.presentmon_available
        ? `<span class="badge badge-gold">已检测到 PresentMon，待开启 ETW 权限</span>`
        : `<span class="badge">未检测到 PresentMon</span>`);
    const cmdHtml = (!c.etw_permitted && c.presentmon_available) ? `
      <div class="muted" style="margin-top:2px">如需在不以管理员运行的情况下开启真 FPS / 1% Low 采集，请用管理员 PowerShell 运行一次并注销重登：</div>
      <div class="perf-cap-cmd">
        <span style="flex:1">${esc(c.enable_etw_hint)}</span>
        <button type="button" class="btn btn-sm btn-outline" data-cmd="${esc(c.enable_etw_hint)}" onclick="copyTextInline(this.dataset.cmd)">复制命令</button>
      </div>
    ` : "";
    box.innerHTML = `
      <div class="perf-cap-row">
        <span><strong>显卡驱动遥测 (NVML)：</strong>${esc(c.gpu_name)}</span>
        ${nvBadge}
      </div>
      <div class="perf-cap-row">
        <span><strong>ETW 帧率引擎 (PresentMon)：</strong>${c.presentmon_available ? esc(c.presentmon_path) : "未检测到官方 PresentMon_x64.exe"}</span>
        ${pmBadge}
      </div>
      ${cmdHtml}
    `;
  } catch (e) {
    box.innerHTML = `<span class="muted">能力检测失败：${esc(e.message)}</span>`;
  }
}

function _setSettingsDirtyState(dirty) {
  const bar = $("#settingsStickyBar");
  const hint = $("#settingsDirtyHint");
  if (bar) bar.classList.toggle("is-dirty", Boolean(dirty));
  if (hint) {
    hint.textContent = dirty
      ? "检测到设置已修改，点击右侧「保存全部设置」保存生效"
      : "所有设置项可随时点击右侧按钮保存生效（特效开关切换即自动生效）";
  }
}

function fillSettingsForm() {
  const s = state.settings;
  if (window.fillFxSettingsForm) window.fillFxSettingsForm(s);
  $("#setNickname").value = s.user_nickname || "玩家";
  $("#setCustomShotsDir").value = s.custom_screenshots_dir || "";
  $("#setCustomExportsDir").value = s.custom_exports_dir || "";
  const covPrioStr = Array.isArray(s.cover_priority) && s.cover_priority.length
    ? s.cover_priority.join(",")
    : "local,online,screenshot";
  const covSel = $("#setCoverPriority");
  if (covSel) {
    covSel.value = Array.from(covSel.options).some((o) => o.value === covPrioStr)
      ? covPrioStr
      : "local,online,screenshot";
  }
  syncBrandAvatar(s.user_avatar || "");
  $("#setDefaultInterval").value = s.default_capture_interval ?? 20;
  $("#setHotkey").value = s.highlight_hotkey || "Ctrl+Alt+S";
  $("#setDedup").value = s.dedup_threshold ?? 6;
  $("#setMaxWidth").value = s.capture_max_width ?? 1280;
  $("#setWebpQ").value = s.capture_webp_quality ?? 78;
  $("#setMinSession").value = s.min_session_seconds ?? 60;
  $("#setAutoCap").checked = Boolean(s.auto_capture_enabled);
  $("#setAutoSum").checked = Boolean(s.auto_summarize_on_exit);
  if ($("#setHideDemoGames")) $("#setHideDemoGames").checked = s.hide_demo_games !== false;
  $("#setLosslessHL").checked = Boolean(s.keep_highlight_lossless);
  $("#setAntiCheatSafe").checked = s.anti_cheat_safe_mode !== false;
  if ($("#setLolLiveData")) $("#setLolLiveData").checked = s.lol_live_data_enabled !== false;
  if ($("#setIgdbClientId")) $("#setIgdbClientId").value = s.igdb_client_id || "";
  if ($("#setIgdbClientSecret")) $("#setIgdbClientSecret").value = s.igdb_client_secret || "";
  if ($("#setOpenCriticKey")) $("#setOpenCriticKey").value = s.opencritic_rapidapi_key || "";
  $("#setPerfMonitor").checked = s.perf_monitor_enabled !== false;
  $("#setPerfFps").checked = s.perf_fps_enabled !== false;
  $("#setPerfInterval").value = s.perf_sample_interval ?? 10;
  loadPerfCapabilities();

  $("#setAiProvider").value = s.ai_provider_type || "gemini";
  $("#setVisionModel").value = s.ai_vision_model || "gemini-4-hydrogen";
  $("#setVisionThinking").value = s.ai_vision_thinking_level ?? "MEDIUM";
  $("#setApiKey").value = s.ai_api_key || "";
  $("#setBaseUrl").value = s.ai_base_url || "https://generativelanguage.googleapis.com";
  $("#setProxy").value = s.ai_proxy || "";
  $("#setWriterModel").value = s.ai_writer_model || "gemini-4-neon";
  $("#setWriterThinking").value = s.ai_writer_thinking_level ?? "HIGH";
  $("#setMaxGrids").value = s.ai_max_grid_images ?? 40;
  $("#setMaxRaw").value = s.ai_max_raw_images ?? 40;
  $("#setPack2x2").checked = Boolean(s.ai_pack_2x2_grid);
  if ($("#setAiWebSearch")) $("#setAiWebSearch").checked = s.ai_web_search_enabled !== false;
  if ($("#setAiBatchWebSearch")) $("#setAiBatchWebSearch").checked = Boolean(s.ai_batch_web_search);
  if (typeof window.loadAiUsageSummary === "function") window.loadAiUsageSummary();
  $("#setWriterProvider").value = s.ai_writer_provider_type || "";
  $("#setWriterKey").value = s.ai_writer_api_key || "";
  $("#setWriterBaseUrl").value = s.ai_writer_base_url || "";
  if ($("#setChatModel")) $("#setChatModel").value = s.ai_chat_model || "";
  if ($("#setChatThinking")) $("#setChatThinking").value = s.ai_chat_thinking_level ?? "LOW";
  if ($("#setChatProvider")) $("#setChatProvider").value = s.ai_chat_provider_type || "";
  if ($("#setChatKey")) $("#setChatKey").value = s.ai_chat_api_key || "";
  if ($("#setChatBaseUrl")) $("#setChatBaseUrl").value = s.ai_chat_base_url || "";
  if (typeof window.refreshAiProviderUi === "function") window.refreshAiProviderUi();
  if ($("#setUpdateAutoCheck")) $("#setUpdateAutoCheck").checked = s.update_auto_check !== false;
  if ($("#setUpdateRepo")) $("#setUpdateRepo").value = s.update_repo || "ZeldaBreath/GameChronicle";
  if ($("#setUpdateChannel")) $("#setUpdateChannel").value = "release";
  const rinneRow = $("#settingsRinneRow");
  const rinneChk = $("#setRinneEnabled");
  const isRinneUnlocked = Boolean(s.rinne_unlocked)
    || Boolean((s.gc_unlocked_achievements || {}).ach_rinne_window)
    || Boolean(window.gcIsRinneUnlocked && window.gcIsRinneUnlocked());
  if (rinneRow) rinneRow.style.display = isRinneUnlocked ? "" : "none";
  if (rinneChk) rinneChk.checked = s.rinne_enabled !== false;
  _setSettingsDirtyState(false);
}

function collectSettingsPatch() {
  return {
    user_nickname: $("#setNickname").value.trim() || "玩家",
    custom_screenshots_dir: $("#setCustomShotsDir").value.trim(),
    custom_exports_dir: $("#setCustomExportsDir").value.trim(),
    cover_priority: ($("#setCoverPriority")?.value || "local,online,screenshot").split(",").filter(Boolean),
    default_capture_interval: Math.max(3, Number($("#setDefaultInterval").value || 20)),
    highlight_hotkey: $("#setHotkey").value.trim() || "Ctrl+Alt+S",
    dedup_threshold: Math.max(0, Number($("#setDedup").value || 6)),
    capture_max_width: Math.max(640, Number($("#setMaxWidth").value || 1280)),
    capture_webp_quality: Math.max(50, Math.min(95, Number($("#setWebpQ").value || 78))),
    min_session_seconds: Math.max(10, Number($("#setMinSession").value || 60)),
    auto_capture_enabled: $("#setAutoCap").checked,
    auto_summarize_on_exit: $("#setAutoSum").checked,
    hide_demo_games: $("#setHideDemoGames") ? $("#setHideDemoGames").checked : true,
    keep_highlight_lossless: $("#setLosslessHL").checked,
    anti_cheat_safe_mode: $("#setAntiCheatSafe").checked,
    lol_live_data_enabled: $("#setLolLiveData") ? $("#setLolLiveData").checked : true,
    igdb_client_id: ($("#setIgdbClientId")?.value || "").trim(),
    igdb_client_secret: ($("#setIgdbClientSecret")?.value || "").trim(),
    opencritic_rapidapi_key: ($("#setOpenCriticKey")?.value || "").trim(),
    perf_monitor_enabled: $("#setPerfMonitor").checked,
    perf_fps_enabled: $("#setPerfFps").checked,
    perf_sample_interval: Math.max(5, Math.min(120, Number($("#setPerfInterval").value || 10))),
    ai_provider_type: $("#setAiProvider").value,
    ai_vision_model: $("#setVisionModel").value.trim(),
    ai_vision_thinking_level: $("#setVisionThinking").value,
    ai_api_key: $("#setApiKey").value.trim(),
    ai_base_url: $("#setBaseUrl").value.trim(),
    ai_proxy: $("#setProxy").value.trim(),
    ai_writer_model: $("#setWriterModel").value.trim(),
    ai_writer_thinking_level: $("#setWriterThinking").value,
    ai_max_grid_images: Math.max(1, Number($("#setMaxGrids").value || 40)),
    ai_max_raw_images: Math.max(4, Number($("#setMaxRaw").value || 40)),
    ai_pack_2x2_grid: $("#setPack2x2").checked,
    ai_web_search_enabled: $("#setAiWebSearch") ? $("#setAiWebSearch").checked : true,
    ai_batch_web_search: $("#setAiBatchWebSearch") ? $("#setAiBatchWebSearch").checked : false,
    ai_writer_provider_type: $("#setWriterProvider").value,
    ai_writer_api_key: $("#setWriterKey").value.trim(),
    ai_writer_base_url: $("#setWriterBaseUrl").value.trim(),
    ai_chat_model: $("#setChatModel") ? $("#setChatModel").value.trim() : "",
    ai_chat_thinking_level: $("#setChatThinking") ? $("#setChatThinking").value : "LOW",
    ai_chat_provider_type: $("#setChatProvider") ? $("#setChatProvider").value : "",
    ai_chat_api_key: $("#setChatKey") ? $("#setChatKey").value.trim() : "",
    ai_chat_base_url: $("#setChatBaseUrl") ? $("#setChatBaseUrl").value.trim() : "",
    fx_particles: $("#setFxParticles") ? $("#setFxParticles").checked : true,
    fx_particle_density: $("#setFxParticleDensity") ? $("#setFxParticleDensity").value : "medium",
    fx_card_holo: $("#setFxCardHolo") ? $("#setFxCardHolo").checked : true,
    fx_click_sparkle: $("#setFxClickSparkle") ? $("#setFxClickSparkle").checked : true,
    fx_confetti: $("#setFxConfetti") ? $("#setFxConfetti").checked : true,
    fx_countup: $("#setFxCountup") ? $("#setFxCountup").checked : true,
    fx_sound: $("#setFxSound") ? $("#setFxSound").checked : false,
    fx_sound_pack: $("#setFxSoundPack") ? $("#setFxSoundPack").value : "switch",
    rinne_enabled: $("#setRinneEnabled") ? $("#setRinneEnabled").checked : true,
    update_auto_check: $("#setUpdateAutoCheck") ? $("#setUpdateAutoCheck").checked : true,
    update_repo: ($("#setUpdateRepo")?.value || "ZeldaBreath/GameChronicle").trim(),
    update_channel: "release",
  };
}

function _renderAiUsageSummary(data) {
  const grid = $("#aiUsageGrid");
  const modelsEl = $("#aiUsageModels");
  if (!grid) return;
  const tod = (data && data.today) || {};
  const tot = (data && data.total) || {};
  const fmtCard = (label, b) => {
    const calls = Number(b.calls || 0);
    const ti = Number(b.tokens_in || 0);
    const to = Number(b.tokens_out || 0);
    const tt = Number(b.tokens_thought || 0);
    const sc = Number(b.search_calls || 0);
    const thoughtBit = tt > 0 ? ` <span class="muted">（含思考 ${_fmtTokenCount(tt)}）</span>` : "";
    const searchBit = sc > 0 ? ` · 🌐 联网 ${sc}次` : "";
    return `<div class="ai-usage-card">
      <div style="font-weight:700;margin-bottom:2px">${esc(label)} <span class="muted" style="font-weight:400">· ${calls} 次调用${searchBit}</span></div>
      <div>输入 <b>${_fmtTokenCount(ti)}</b> · 输出 <b>${_fmtTokenCount(to)}</b>${thoughtBit}</div>
    </div>`;
  };
  grid.innerHTML = fmtCard(`今日（${data?.today_date || ""}）`, tod) + fmtCard("历史累计", tot);
  if (modelsEl) {
    const tops = Array.isArray(data?.top_models) ? data.top_models : [];
    if (tops.length) {
      modelsEl.style.display = "";
      modelsEl.innerHTML = tops.map((m) =>
        `<span class="ai-usage-model-chip" title="输入 ${Number(m.tokens_in || 0).toLocaleString()} / 输出 ${Number(m.tokens_out || 0).toLocaleString()}（含思考 ${Number(m.tokens_thought || 0).toLocaleString()}）">${esc(m.model)} · 输${_fmtTokenCount(m.tokens_in)}/出${_fmtTokenCount(m.tokens_out)}</span>`
      ).join("");
    } else {
      modelsEl.style.display = "none";
      modelsEl.innerHTML = "";
    }
  }
}

window.loadAiUsageSummary = async function loadAiUsageSummary() {
  if (!$("#aiUsageGrid")) return;
  try {
    const data = await api("/api/ai/usage");
    _renderAiUsageSummary(data);
  } catch {
    const grid = $("#aiUsageGrid");
    if (grid) grid.innerHTML = `<div class="ai-usage-card muted">暂无法读取统计</div>`;
  }
};

/* --- Event Bindings & Bootstrap --- */
function bindEvents() {
  if ($("#btnRefreshAiUsage")) {
    $("#btnRefreshAiUsage").addEventListener("click", () => window.loadAiUsageSummary());
  }
  if ($("#btnResetAiUsage")) {
    $("#btnResetAiUsage").addEventListener("click", async () => {
      if (!confirm("确定清零本机 AI Token 消耗统计吗？（仅清零本地计数，不影响账单）")) return;
      try {
        const res = await api("/api/ai/usage/reset", { method: "POST" });
        _renderAiUsageSummary(res);
        toast("已清零本机 AI Token 消耗统计");
      } catch (e) {
        toast("清零失败：" + (e.message || e), true);
      }
    });
  }
  $$("#mainNav .nav-item").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view, { fromNavClick: true })));
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => closeModal(b.dataset.close)));
  $$(".modal-backdrop").forEach((m) => m.addEventListener("click", (e) => {
    if (e.target === m) closeModal(m.id);
  }));
  $("#vpCloseBtn").addEventListener("click", () => closeModal("videoPlayerModal"));

  $("#sbCaptureBtn").addEventListener("click", () => triggerHighlight());
  $("#sbPauseBtn").addEventListener("click", () => {
    const btn = $("#sbPauseBtn");
    if (btn && btn.dataset.action === "stop") stopActiveSession(false);
    else toggleTrackerPause();
  });
  $("#btnRefreshDash").addEventListener("click", loadDashboard);
  $$("#dashGroupToggle .seg-btn").forEach((b) => b.addEventListener("click", () => {
    $$("#dashGroupToggle .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    state.dashGroupMode = b.dataset.mode;
    renderDashboardSessions();
  }));
  $$("#dashPlatSortToggle .seg-btn").forEach((b) => b.addEventListener("click", () => {
    $$("#dashPlatSortToggle .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    state.dashPlatSort = b.dataset.sort || "hours";
    renderDashboardOverview();
  }));
  $$("#dashRightTabToggle .seg-btn").forEach((b) => b.addEventListener("click", () => {
    $$("#dashRightTabToggle .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    state.dashRightTab = b.dataset.tab || "top";
    renderDashboardOverview();
  }));
  $("#btnDashDiscoverSources").addEventListener("click", openDiscoverSourcesModal);
  $("#btnDiscoverSources").addEventListener("click", openDiscoverSourcesModal);
  $("#btnDiscoverSelectAll").addEventListener("click", () => {
    $$(".disc-chk").forEach((c) => {
      const item = state.discoverSources[Number(c.dataset.idx)];
      if (item && !item.already_added) c.checked = true;
    });
  });
  $("#taskDockHead").addEventListener("click", toggleTaskDockCollapsed);
  $("#btnToggleTaskDock").addEventListener("click", toggleTaskDockCollapsed);
  const tdEl = $("#taskDock");
  if (tdEl) {
    tdEl.addEventListener("mouseenter", () => {
      state.taskDockHovered = true;
      cancelTaskDockAutoHide();
    });
    tdEl.addEventListener("mouseleave", () => {
      state.taskDockHovered = false;
      const tasks = state.bgTasks || [];
      const active = tasks.some((t) => t.status === "queued" || t.status === "running");
      const hasErr = tasks.some((t) => t.status === "error");
      const hasWarn = tasks.some((t) => Number(t.warning_count || 0) > 0 || _taskWarnOpenIds.has(t.id));
      if (!active && !hasErr && !hasWarn && tasks.length) scheduleTaskDockAutoHide();
    });
  }
  $("#btnClearTasks").addEventListener("click", async () => {
    try {
      cancelTaskDockAutoHide();
      await api("/api/tasks/clear", { method: "POST" });
      await pollBgTasks(true);
    } catch { }
  });

  $("#btnDiscoverDoImport").addEventListener("click", async () => {
    const items = $$(".disc-chk:checked").map((c) => state.discoverSources[Number(c.dataset.idx)]).filter(Boolean);
    if (!items.length) return toast("请至少勾选一个平台截图目录", true);
    const btn = $("#btnDiscoverDoImport");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交后台任务中...";
    try {
      const res = await api("/api/sources/auto-import?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((d) => ({
            folder_path: d.folder_path,
            label: d.label,
            platform: d.platform,
            include_videos: Boolean(d.include_videos),
            time_mode: d.time_mode || "auto",
          })),
        }),
      });
      closeModal("discoverSourcesModal");
      if (res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("已转入后台扫描与解析，右下角浮窗可随时查看进度或折叠");
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });
  $("#btnDashAddSource").addEventListener("click", () => openAddSourceForGame(null));
  $("#btnDashMergeMode").addEventListener("click", () => setDashMergeMode(!state.dashMergeMode));
  $("#btnDashExitMerge").addEventListener("click", () => setDashMergeMode(false));
  const _debDashMerge = debounce(() => renderDashboardSessions(), 140);
  $("#dashMergeSearch").addEventListener("input", (e) => {
    state.dashMergeQuery = e.target.value || "";
    if (!state.dashMergeQuery) renderDashboardSessions();
    else _debDashMerge();
  });
  $("#btnDashConfirmMerge").addEventListener("click", () => {
    const ids = Array.from(state.dashMergeSelected);
    if (ids.length < 2) return toast("请至少勾选 2 款要合并的游戏", true);
    openMergeModal(ids);
  });

  // AI merge modal is opened from the 智能整理 dialog (smart_organize.js)
  $("#btnRunAiMergeAnalyze").addEventListener("click", () => runAiMergeAnalysis());
  $("#btnApplyAiMerges").addEventListener("click", () => applySelectedAiMerges());
  if ($("#btnClearAiMergeCache")) $("#btnClearAiMergeCache").addEventListener("click", () => clearAiMergeCacheAndRules());
  if ($("#btnResetAiMerged")) $("#btnResetAiMerged").addEventListener("click", () => resetAllAiMergedMultiplat());
  if ($("#btnAiMergeCancelRun")) {
    $("#btnAiMergeCancelRun").addEventListener("click", async () => {
      const tid = _aimActiveTaskId;
      _stopAiMergePolling();
      _setAiMergeProgress(false);
      if ($("#btnRunAiMergeAnalyze")) $("#btnRunAiMergeAnalyze").disabled = false;
      if (tid) await window.cancelBgTask(tid);
    });
  }
  if ($("#aiMergeSearch")) {
    const _debAiMerge = debounce(() => renderAiMergeModal(), 140);
    $("#aiMergeSearch").addEventListener("input", (e) => {
      if (!e.target.value) renderAiMergeModal();
      else _debAiMerge();
    });
  }
  $$(".ai-merge-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.aiMergeTab = btn.dataset.tab || "merge";
      renderAiMergeModal();
    });
  });
  $("#aiMergeChkAll").addEventListener("change", (e) => {
    const mergesAll = (state.aiMergeData && state.aiMergeData.merge_suggestions) || [];
    const sq = ($("#aiMergeSearch") ? $("#aiMergeSearch").value : "").trim().toLowerCase();
    const visible = mergesAll.filter((grp) => {
      if (!sq) return true;
      const hay = [
        grp.suggested_name || "",
        grp.reason || "",
        grp.relation_label || "",
        ...(grp.games || []).map((x) => `${x.name} ${x.platform} ${x.sub_platform || ""}`),
      ].join(" ").toLowerCase();
      return hay.includes(sq);
    });
    for (const m of visible) {
      if (e.target.checked) state.aiMergeSelectedIds.add(m.id);
      else state.aiMergeSelectedIds.delete(m.id);
    }
    renderAiMergeModal();
  });

  $("#btnOpenMergeGames").addEventListener("click", () => setLibMergeMode(!state.libMergeMode));
  $("#btnLibExitMerge").addEventListener("click", () => setLibMergeMode(false));
  $("#btnLibConfirmMerge").addEventListener("click", () => {
    const ids = Array.from(state.libMergeSelected);
    if (ids.length < 2) return toast("请至少勾选 2 款要合并的游戏", true);
    openMergeModal(ids);
  });

  const _debMergeModal = debounce(renderMergeModalLists, 140);
  $("#mergeModalSearch").addEventListener("input", (e) => {
    if (!e.target.value) renderMergeModalLists();
    else _debMergeModal();
  });
  $("#btnDoMergeGames").addEventListener("click", async () => {
    const btn = $("#btnDoMergeGames");
    if (btn && btn.disabled) return;
    const dstId = Number(state.mergeModalTargetId || 0);
    const srcIds = Array.from(state.mergeModalSelected).filter((id) => id !== dstId);
    if (!dstId || !srcIds.length) return toast("请至少勾选 2 款游戏并选择要保留的主条目", true);
    const dstGame = state.games.find((x) => x.id === dstId);
    const ok = await showConfirm(`将把 ${srcIds.length} 款重复游戏的全部历程、截图、录像、评测及绑定目录合并进《${dstGame ? dstGame.name : dstId}》，且不可撤销。`, {
      title: "确认批量合并游戏",
      okText: `合并这 ${srcIds.length + 1} 款游戏`,
      danger: false,
    });
    if (!ok) return;
    const oldTxt = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "合并中..."; }
    try {
      const keepEd = $("#mergeKeepEditions") ? $("#mergeKeepEditions").checked : true;
      const res = await api("/api/games/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source_game_ids: srcIds, target_game_id: dstId, as_edition: keepEd }),
      });
      closeModal("mergeModal");
      setDashMergeMode(false);
      setLibMergeMode(false);
      toast(`合并成功！已将 ${res.merged_count || srcIds.length} 款整合至《${res.game.name}》（共 ${res.game.session_count} 次历程 · ${res.game.screenshot_count} 帧）`);
      if (state.activeView === "game-detail") openGameDetail(res.game.id);
      else if (state.activeView === "games") loadGames();
      else loadDashboard();
    } catch (e) { toast(e.message, true); }
    finally { if (btn) { btn.disabled = false; btn.textContent = oldTxt; } }
  });

  $("#btnSaveRebindSource").addEventListener("click", async () => {
    const sid = Number($("#rebindSrcId").value);
    const gid = $("#rebindSrcGameId").value ? Number($("#rebindSrcGameId").value) : null;
    const btn = $("#btnSaveRebindSource");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交中...";
    try {
      const res = await api(`/api/sources/${sid}?rescan=true&async_mode=true`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          game_id: gid,
          time_mode: $("#rebindSrcTimeMode").value || "auto",
        }),
      });
      closeModal("rebindSourceModal");
      if (res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("已保存改绑并在后台重新归类，右下角可看进度");
      } else {
        toast("目录归属游戏已更新并重新归类完成！");
        loadRecap();
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });
  $("#btnDashParseVideo").addEventListener("click", async () => {
    $("#vidPaths").value = "";
    $("#vidInterval").value = "";
    $("#vidNote").value = "";
    $("#vidDedup").checked = true;
    $("#vidAutoAI").checked = false;
    $("#vidGameName").value = "";
    $("#vidTargetBox").style.display = "grid";
    state.videoModalDirect = true;
    try {
      const games = await api("/api/games");
      state.games = games;
      $("#vidGameId").innerHTML = `<option value="">✨ 自动按右侧名称或所在文件夹名创建</option>` +
        games.map((g) => `<option value="${g.id}">归属至：《${esc(g.name)}》</option>`).join("");
      $("#vidGameId").value = "";
      syncSearchSelect("vidGameId");
    } catch { }
    openModal("videoModal");
  });
  $("#heatmapYear").addEventListener("change", (e) => renderHeatmap(Number(e.target.value)));

  const _debGameSearch = debounce(() => { state.gamesPage = 1; renderGamesGrid(); }, 140);
  $("#gameSearch").addEventListener("input", (e) => {
    if (!e.target.value) { state.gamesPage = 1; renderGamesGrid(); }
    else _debGameSearch();
  });
  $("#gameFilterStatus").addEventListener("change", () => { state.gamesPage = 1; renderGamesGrid(); });
  $("#gameFilterPlatform").addEventListener("change", () => { state.gamesPage = 1; renderGamesGrid(); });
  const instFilterEl = $("#gameFilterInstalled");
  if (instFilterEl) instFilterEl.addEventListener("change", () => { state.gamesPage = 1; renderGamesGrid(); });
  const btnResetLib = $("#btnResetLibFilters");
  if (btnResetLib) btnResetLib.addEventListener("click", () => window.resetLibraryFilters());
  $("#btnOpenAddGame").addEventListener("click", openAddGameModal);
  $("#btnOpenSteamModal").addEventListener("click", openSteamModal);

  // Multi-Platform Calibration Modal (Scheme B: Local Steam/GOG + Cloud Steam/PSN/Xbox/Exophase)
  let _psModalReqSeq = 0;
  window.openPlatformSyncModal = async () => {
    const reqSeq = ++_psModalReqSeq;
    openModal("platformSyncModal");
    $("#psSourceList").innerHTML = `<div class="muted">正在检测本机 Steam / GOG 库与云端凭证状态...</div>`;
    const hasExistingGames = Array.isArray(state.games) && state.games.length > 0;
    $("#psExistingOnly").checked = hasExistingGames;
    if ($("#psSyncAchDetail")) $("#psSyncAchDetail").checked = true;
    $("#psEnrichMeta").checked = true;
    $("#psImportThresholdRow").style.display = hasExistingGames ? "none" : "flex";
    const s = state.settings || {};
    $("#psSteamKey").value = s.sync_steam_api_key || "";
    $("#psSteamId").value = s.sync_steam_id || "";
    $("#psPsnNpsso").value = s.sync_psn_npsso || "";
    $("#psExophaseUser").value = s.sync_exophase_username || "";
    try {
      const st = await api("/api/sync/status");
      if (reqSeq !== _psModalReqSeq) return;
      if (typeof window.refreshPlatformAuthAlerts === "function") window.refreshPlatformAuthAlerts();
      if (!$("#psSteamId").value && st.steam_api && st.steam_api.detected_steam_id) {
        $("#psSteamId").value = st.steam_api.detected_steam_id;
      }
      const rows = [
        {
          key: "steam_local",
          name: "Steam 本机配置 (localconfig.vdf)",
          ready: Boolean(st.steam_local?.available),
          checked: Boolean(st.steam_local?.available),
          badge: st.steam_local?.available ? `✓ 实时可用 · ${st.steam_local.games_with_playtime} 款` : "未检测到",
          badgeCls: st.steam_local?.available ? "badge-green" : "",
          desc: st.steam_local?.available
            ? `最近更新：${st.steam_local.updated_at}（零配置秒读精准分钟级游玩时长与最后游玩时间）`
            : "本机未找到 Steam userdata 配置",
        },
        {
          key: "gog_local",
          name: "GOG Galaxy 2.0 本机跨平台库",
          ready: Boolean(st.gog_local?.available),
          checked: Boolean(st.gog_local?.available),
          badge: st.gog_local?.available ? `✓ 已发现 · ${st.gog_local.total_games} 款` : "未检测到",
          badgeCls: st.gog_local?.available ? "badge-green" : "",
          desc: st.gog_local?.available
            ? `最近更新：${st.gog_local.updated_at}（跨 GOG/Steam/PSN/Epic/Xbox/Ubisoft 补全发行年、类型、成就稀有度与历史时长）`
            : "本机未安装 GOG Galaxy 2.0",
        },
        {
          key: "steam_api",
          name: "Steam Web API（云端实时成就 + 稀有度 + 全库时长）",
          ready: Boolean(st.steam_api?.configured),
          checked: Boolean(st.steam_api?.configured),
          badge: st.steam_api?.configured ? "✓ 已配置" : "需在下方填 API Key",
          badgeCls: st.steam_api?.configured ? "badge-cyan" : "",
          desc: "同步最新云端成就进度、全球稀有成就（≤10%）与 100% 全成就自动标记",
        },
        {
          key: "psn",
          name: "PlayStation Network (PS4 / PS5 精确时长 + 奖杯/白金)",
          ready: Boolean(st.psn?.configured),
          checked: Boolean(st.psn?.configured),
          badge: st.psn?.configured ? "✓ 已配置 npsso" : "需在下方填 npsso",
          badgeCls: st.psn?.configured ? "badge-green" : "",
          desc: "直连 Sony PlayStation 官方接口拉取 PS4/PS5 精确游玩时长、奖杯与白金（同款游戏 PS4+PS5 时长自动累加）",
        },
        {
          key: "exophase",
          name: "Exophase 公开主页（多平台聚合备选）",
          ready: Boolean(st.exophase?.configured),
          checked: Boolean(st.exophase?.configured),
          badge: st.exophase?.configured ? `✓ ${st.exophase.username}` : "可选填写用户名",
          badgeCls: st.exophase?.configured ? "badge-cyan" : "",
          desc: "填 Exophase 公开用户名即可同步其聚合的 PSN/Xbox/Steam/Switch/Epic 记录",
        },
      ];
      const xb = st.xbox || {};
      const xbAuth = Boolean(xb.oauth_configured);
      const xbReady = Boolean(xb.configured);
      const xbBadge = xbAuth
        ? `<span class="badge badge-green">✓ 微软官方已授权${xb.gamertag ? ` · ${esc(xb.gamertag)}` : ""}</span>`
        : `<span class="badge badge-cyan">支持微软官方直连精确时长</span>`;

      const ep = st.epic || {};
      const epAuth = Boolean(ep.oauth_configured);
      const epBadge = epAuth
        ? `<span class="badge badge-green">✓ Epic 官方已授权${ep.display_name ? ` · ${esc(ep.display_name)}` : ""}</span>`
        : `<span class="badge badge-cyan">支持 Epic 官方直连精确云端时长</span>`;

      const sw = st.switch || {};
      const nsAuth = Boolean(sw.oauth_configured);
      const nsLoc = sw.locale || "zh-HK";
      const swStatusBadge = nsAuth
        ? `<span class="badge badge-green">✓ 已授权${sw.nickname ? ` · ${esc(sw.nickname)}` : " · 任天堂账号"}</span>`
        : `<span class="badge badge-cyan">支持官方账号直连 / 截图 AI 识别</span>`;
      const swCntBadge = sw.existing_games ? `<span class="badge">库内已有 ${sw.existing_games} 款</span>` : "";
      $("#psSourceList").innerHTML = rows.map((r) => `
        <label class="steam-row" style="align-items:flex-start;cursor:pointer">
          <input type="checkbox" class="ps-src-chk" value="${r.key}" ${r.checked ? "checked" : ""} style="margin-top:4px" />
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong>${esc(r.name)}</strong>
              <span class="badge ${r.badgeCls}">${esc(r.badge)}</span>
            </div>
            <div class="muted" style="margin-top:2px">${esc(r.desc)}</div>
          </div>
        </label>
      `).join("") + `
        <div class="steam-row sw-card-box" style="align-items:flex-start">
          <input type="checkbox" class="ps-src-chk" id="psSrcXbox" value="xbox" ${xbReady ? "checked" : ""} ${xbReady ? "" : "disabled"} style="margin-top:4px" />
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong>Xbox / PC Game Pass（微软官方直连 · 精确时长与成就）</strong>
              ${xbBadge}
            </div>
            <div class="muted" style="margin-top:3px">
              纯本机微软 OAuth 直连 Xbox Live TitleHub + UserStats，直接拉取精确到分钟的官方 <code>MinutesPlayed</code> 时长、全库（含非本机 XGP/主机）与成就，无需第三方 xbl.io Key。
            </div>
            <div class="row-inline" style="gap:8px;margin-top:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm btn-accent" id="btnXbOauthStart">${xbAuth ? "↻ 重新打开微软授权页" : "🔗 ① 打开微软 Xbox 官方授权页"}</button>
              ${xbAuth ? `<button type="button" class="btn btn-sm btn-ghost" id="btnXbOauthUnlink">解除授权</button>` : ""}
            </div>
            <div id="xbOauthBox" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);display:${xbAuth ? "none" : "block"}">
              <div class="muted" style="font-size:12px;margin-bottom:6px">
                登录微软账号后浏览器会停在一个空白页（地址栏为 <code>https://login.live.com/oauth20_desktop.srf?code=...</code>），<strong>复制完整地址栏链接</strong>粘贴到下方：
              </div>
              <div class="row-inline" style="gap:8px;flex-wrap:wrap">
                <input type="text" id="xbOauthCodeInput" class="input input-sm" style="flex:1;min-width:240px" placeholder="粘贴 https://login.live.com/oauth20_desktop.srf?code=... 完整链接" />
                <button type="button" class="btn btn-sm btn-accent" id="btnXbOauthComplete">✦ ② 完成本机授权</button>
              </div>
            </div>
          </div>
        </div>
        <div class="steam-row sw-card-box" style="align-items:flex-start">
          <input type="checkbox" class="ps-src-chk" id="psSrcEpic" value="epic" ${epAuth ? "checked" : ""} ${epAuth ? "" : "disabled"} style="margin-top:4px" />
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong>Epic Games（官方账号直连 · 精确云端时长与全库）</strong>
              ${epBadge}
            </div>
            <div class="muted" style="margin-top:3px">
              纯本机直连 Epic Library Service，拉取你 Epic 全库（含未安装游戏）与精确到秒的云端官方游玩时长，彻底解决 GOG Galaxy 对 Epic 时长同步不准的问题。
            </div>
            <div class="row-inline" style="gap:8px;margin-top:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm btn-accent" id="btnEpOauthStart">${epAuth ? "↻ 重新打开 Epic 授权页" : "🔗 ① 打开 Epic 官方授权页"}</button>
              ${epAuth ? `<button type="button" class="btn btn-sm btn-ghost" id="btnEpOauthUnlink">解除授权</button>` : ""}
            </div>
            <div id="epOauthBox" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);display:${epAuth ? "none" : "block"}">
              <div class="muted" style="font-size:12px;margin-bottom:6px">
                登录 Epic 后页面会返回一段 JSON（含 <code>"authorizationCode"</code>），<strong>直接全选复制整段 JSON（或里面的 code）</strong>粘贴到下方：
              </div>
              <div class="row-inline" style="gap:8px;flex-wrap:wrap">
                <input type="text" id="epOauthCodeInput" class="input input-sm" style="flex:1;min-width:240px" placeholder='粘贴 {"authorizationCode":"..."} 或授权码' />
                <button type="button" class="btn btn-sm btn-accent" id="btnEpOauthComplete">✦ ② 完成本机授权</button>
              </div>
            </div>
          </div>
        </div>
        <div class="steam-row sw-card-box" style="align-items:flex-start">
          <input type="checkbox" class="ps-src-chk" id="psSrcNintendo" value="nintendo" ${nsAuth ? "checked" : ""} ${nsAuth ? "" : "disabled"} style="margin-top:4px" title="${nsAuth ? "勾选以从任天堂账号同步 Switch / NS2 全库分钟级时长" : "完成下方本机授权后自动启用"}" />
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong>Nintendo Switch / NS2（任天堂官方账号直连 + 截图/文件导入）</strong>
              ${swStatusBadge}
              ${swCntBadge}
            </div>
            <div class="muted" style="margin-top:3px">
              纯本机 OAuth 2.0 授权直连任天堂记录（最长 2 年有效，凭证仅存本机 SQLite、不经过任何第三方服务器），同步精确到分钟的 Switch / NS2（及关联 3DS / Wii U）全库时长与非本机游戏；也支持截图 AI 识别或文件导入。
            </div>
            <div class="row-inline" style="gap:8px;margin-top:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm btn-accent" id="btnNsOauthStart">${nsAuth ? "↻ 重新打开任天堂授权页" : "🔗 ① 打开任天堂官方授权页"}</button>
              <select id="nsOauthLocale" class="input input-sm" style="width:auto;min-width:118px" title="拉取游戏名称的语言偏好">
                <option value="zh-HK" ${nsLoc === "zh-HK" ? "selected" : ""}>港服中文 (zh-HK)</option>
                <option value="zh-TW" ${nsLoc === "zh-TW" ? "selected" : ""}>繁中 (zh-TW)</option>
                <option value="ja-JP" ${nsLoc === "ja-JP" ? "selected" : ""}>日文 (ja-JP)</option>
                <option value="en-US" ${nsLoc === "en-US" ? "selected" : ""}>英文 (en-US)</option>
              </select>
              ${nsAuth ? `<button type="button" class="btn btn-sm btn-ghost" id="btnNsOauthUnlink" title="清除本机保存的任天堂授权凭证">解除授权</button>` : ""}
              <span class="muted" style="opacity:.45">|</span>
              <button type="button" class="btn btn-sm btn-outline" id="btnSwPickShots">📸 截图 AI 识别</button>
              <button type="button" class="btn btn-sm btn-outline" id="btnSwPickFile">📄 导入 JSON / CSV</button>
            </div>
            <div id="nsOauthBox" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);display:${nsAuth ? "none" : "block"}">
              <div class="muted" style="font-size:12px;margin-bottom:6px">
                步骤：点上方「① 打开任天堂官方授权页」登录你的任天堂账号 → 看到 <strong>「选择此人 / Select this person」</strong> 按钮时<strong>右键 → 复制链接地址</strong> → 粘贴到下方点确认：
              </div>
              <div class="row-inline" style="gap:8px;flex-wrap:wrap">
                <input type="text" id="nsOauthCallbackInput" class="input input-sm" style="flex:1;min-width:240px" placeholder="粘贴 npf5c38e31cd085304b://auth#session_token_code=... 链接" />
                <button type="button" class="btn btn-sm btn-accent" id="btnNsOauthComplete">✦ ② 完成本机授权</button>
              </div>
            </div>
          </div>
        </div>
      `;
      if ($("#btnSwPickShots")) $("#btnSwPickShots").addEventListener("click", () => $("#swShotsInput").click());
      if ($("#btnSwPickFile")) $("#btnSwPickFile").addEventListener("click", () => $("#swFileInput").click());
      if ($("#nsOauthLocale")) {
        $("#nsOauthLocale").addEventListener("change", async (e) => {
          try {
            state.settings = await api("/api/settings", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sync_nintendo_locale: e.target.value }),
            });
            state.platformCatalog = null;
          } catch { }
        });
      }
      if ($("#btnNsOauthStart")) {
        $("#btnNsOauthStart").addEventListener("click", async () => {
          try {
            const res = await api("/api/sync/nintendo/auth-url", { method: "POST" });
            state.nintendoOauthState = res.state || "";
            if ($("#nsOauthBox")) $("#nsOauthBox").style.display = "block";
            window.open(res.auth_url, "_blank", "noopener,noreferrer");
            toast("已打开任天堂官方登录页：登录完右键「选择此人」复制链接地址粘贴回此处");
            setTimeout(() => { if ($("#nsOauthCallbackInput")) $("#nsOauthCallbackInput").focus(); }, 150);
          } catch (err) {
            toast("生成授权链接失败：" + err.message, true);
          }
        });
      }
      if ($("#btnNsOauthComplete")) {
        $("#btnNsOauthComplete").addEventListener("click", async () => {
          const rawUrl = ($("#nsOauthCallbackInput")?.value || "").trim();
          if (!rawUrl) return toast("请先粘贴从「选择此人」右键复制的 npf5c38e31cd085304b://auth#... 链接", true);
          const btn = $("#btnNsOauthComplete");
          const oldTxt = btn.textContent;
          btn.disabled = true;
          btn.textContent = "换取本机凭证中...";
          try {
            const res = await api("/api/sync/nintendo/exchange", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                callback_url: rawUrl,
                state: state.nintendoOauthState || "",
                locale: $("#nsOauthLocale")?.value || "zh-HK",
              }),
            });
            state.platformCatalog = null;
            toast(res.message || "任天堂账号本地授权成功！");
            await openPlatformSyncModal();
          } catch (err) {
            toast(err.message, true);
          } finally {
            btn.disabled = false;
            btn.textContent = oldTxt;
          }
        });
      }
      if ($("#btnNsOauthUnlink")) {
        $("#btnNsOauthUnlink").addEventListener("click", async () => {
          const ok = await showConfirm("确定清除本机保存的任天堂账号授权凭证吗？已同步入库的游戏不受影响。", {
            title: "解除任天堂账号授权",
            okText: "确认清除",
            danger: true,
          });
          if (!ok) return;
          try {
            await api("/api/sync/nintendo/token", { method: "DELETE" });
            state.platformCatalog = null;
            toast("已清除本机任天堂授权凭证");
            await openPlatformSyncModal();
          } catch (err) {
            toast(err.message, true);
          }
        });
      }
      if ($("#btnXbOauthStart")) {
        $("#btnXbOauthStart").addEventListener("click", async () => {
          try {
            const res = await api("/api/sync/xbox/auth-url", { method: "POST" });
            if ($("#xbOauthBox")) $("#xbOauthBox").style.display = "block";
            window.open(res.auth_url, "_blank", "noopener,noreferrer");
            toast("已打开微软 Xbox 登录页：登录完成后复制空白页的完整地址栏链接粘贴回此处");
            setTimeout(() => { if ($("#xbOauthCodeInput")) $("#xbOauthCodeInput").focus(); }, 150);
          } catch (err) { toast(err.message, true); }
        });
      }
      if ($("#btnXbOauthComplete")) {
        $("#btnXbOauthComplete").addEventListener("click", async () => {
          const code = ($("#xbOauthCodeInput")?.value || "").trim();
          if (!code) return toast("请先粘贴登录完成后的完整地址栏链接", true);
          const btn = $("#btnXbOauthComplete");
          const oldTxt = btn.textContent;
          btn.disabled = true;
          btn.textContent = "授权验证中...";
          try {
            const res = await api("/api/sync/xbox/exchange", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ code_input: code }),
            });
            state.platformCatalog = null;
            toast(res.message || "Xbox Live 账号本机授权成功！");
            await openPlatformSyncModal();
          } catch (err) { toast(err.message, true); }
          finally { btn.disabled = false; btn.textContent = oldTxt; }
        });
      }
      if ($("#btnXbOauthUnlink")) {
        $("#btnXbOauthUnlink").addEventListener("click", async () => {
          const ok = await showConfirm("确定清除本机保存的微软 Xbox Live 授权凭证吗？", { title: "解除 Xbox 授权", okText: "确认清除", danger: true });
          if (!ok) return;
          try {
            await api("/api/sync/xbox/token", { method: "DELETE" });
            state.platformCatalog = null;
            toast("已清除本机 Xbox 授权凭证");
            await openPlatformSyncModal();
          } catch (err) { toast(err.message, true); }
        });
      }
      if ($("#btnEpOauthStart")) {
        $("#btnEpOauthStart").addEventListener("click", async () => {
          try {
            const res = await api("/api/sync/epic/auth-url", { method: "POST" });
            if ($("#epOauthBox")) $("#epOauthBox").style.display = "block";
            window.open(res.auth_url, "_blank", "noopener,noreferrer");
            toast("已打开 Epic 登录页：登录完成后复制页面显示的 JSON 或 authorizationCode 粘贴回此处");
            setTimeout(() => { if ($("#epOauthCodeInput")) $("#epOauthCodeInput").focus(); }, 150);
          } catch (err) { toast(err.message, true); }
        });
      }
      if ($("#btnEpOauthComplete")) {
        $("#btnEpOauthComplete").addEventListener("click", async () => {
          const code = ($("#epOauthCodeInput")?.value || "").trim();
          if (!code) return toast("请先粘贴 Epic 页面显示的 JSON 或 authorizationCode", true);
          const btn = $("#btnEpOauthComplete");
          const oldTxt = btn.textContent;
          btn.disabled = true;
          btn.textContent = "授权验证中...";
          try {
            const res = await api("/api/sync/epic/exchange", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ code_input: code }),
            });
            state.platformCatalog = null;
            toast(res.message || "Epic Games 账号本机授权成功！");
            await openPlatformSyncModal();
          } catch (err) { toast(err.message, true); }
          finally { btn.disabled = false; btn.textContent = oldTxt; }
        });
      }
      if ($("#btnEpOauthUnlink")) {
        $("#btnEpOauthUnlink").addEventListener("click", async () => {
          const ok = await showConfirm("确定清除本机保存的 Epic Games 授权凭证吗？", { title: "解除 Epic 授权", okText: "确认清除", danger: true });
          if (!ok) return;
          try {
            await api("/api/sync/epic/token", { method: "DELETE" });
            state.platformCatalog = null;
            toast("已清除本机 Epic 授权凭证");
            await openPlatformSyncModal();
          } catch (err) { toast(err.message, true); }
        });
      }
    } catch (e) {
      $("#psSourceList").innerHTML = `<div class="muted">检测失败：${esc(e.message)}</div>`;
    }
  };

  // Platform Auth / API Key Expiry Top Alert Banner
  let _cachedAuthAlerts = [];
  window.refreshPlatformAuthAlerts = async () => {
    try {
      const res = await api("/api/sync/auth-alerts");
      _cachedAuthAlerts = (res && res.alerts) || [];
      const bar = $("#authAlertBanner");
      const txt = $("#authAlertText");
      if (!bar || !txt) return;
      if (!_cachedAuthAlerts.length) {
        bar.style.display = "none";
        return;
      }
      txt.innerHTML = _cachedAuthAlerts.map((a) => `<strong>${esc(a.label)}</strong>：${esc(a.message)}`).join(" ｜ ");
      bar.style.display = "flex";
    } catch { }
  };
  window.openAuthAlertFix = async () => {
    if (!_cachedAuthAlerts.length) {
      try {
        const res = await api("/api/sync/auth-alerts");
        _cachedAuthAlerts = (res && res.alerts) || [];
      } catch { }
    }
    const first = _cachedAuthAlerts[0];
    await openPlatformSyncModal();
    if (first && first.focus_id) {
      setTimeout(() => {
        const el = document.getElementById(first.focus_id);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.style.outline = "2px solid #f59e0b";
          el.style.outlineOffset = "3px";
          if (typeof el.focus === "function") el.focus();
          setTimeout(() => { el.style.outline = ""; el.style.outlineOffset = ""; }, 3500);
        }
      }, 320);
    }
  };
  if ($("#btnAuthAlertFix")) {
    $("#btnAuthAlertFix").addEventListener("click", () => window.openAuthAlertFix());
  }
  if ($("#btnAuthAlertDismiss")) {
    $("#btnAuthAlertDismiss").addEventListener("click", async () => {
      try { await api("/api/sync/auth-alerts/dismiss", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "" }) }); } catch { }
      _cachedAuthAlerts = [];
      if ($("#authAlertBanner")) $("#authAlertBanner").style.display = "none";
    });
  }
  setTimeout(() => window.refreshPlatformAuthAlerts(), 1600);

  $("#btnOpenPlatformSync").addEventListener("click", openPlatformSyncModal);
  $("#btnSettingsOpenSync").addEventListener("click", openPlatformSyncModal);
  $("#psExistingOnly").addEventListener("change", () => {
    $("#psImportThresholdRow").style.display = $("#psExistingOnly").checked ? "none" : "flex";
  });

  // Nintendo Switch / NS2 Screenshot AI OCR & File Import
  function renderSwitchImportModal(summaryText) {
    const items = state.switchImportItems || [];
    if ($("#swImportSummary")) $("#swImportSummary").textContent = summaryText || `共识别出 ${items.length} 条 Switch / NS2 游玩记录`;
    const box = $("#swImportList");
    const prevBoxScroll = box ? box.scrollTop : 0;
    if (!items.length) {
      box.innerHTML = `<div class="empty-state">未识别到有效的游戏记录</div>`;
      if ($("#btnSwConfirmImport")) {
        $("#btnSwConfirmImport").disabled = true;
        $("#btnSwConfirmImport").textContent = "✦ 确认校准并导入 (0)";
      }
      return;
    }
    box.innerHTML = items.map((it, idx) => {
      const badge = it.in_library
        ? `<span class="badge badge-green" title="当前库内时长 ${it.existing_hours}h">校准已有：${esc(it.matched_game_name || it.name)}</span>`
        : `<span class="badge badge-cyan">新入库 · Switch / NS2</span>`;
      return `
        <div class="sw-import-row" data-idx="${idx}">
          <input type="checkbox" class="sw-row-chk" data-idx="${idx}" ${it._checked !== false ? "checked" : ""} />
          <input type="text" class="input input-sm sw-row-name" data-idx="${idx}" value="${esc(it.name)}" placeholder="游戏名称" style="flex:1;min-width:180px" />
          <div class="row-inline" style="gap:4px">
            <input type="number" class="input input-sm sw-row-hours" data-idx="${idx}" value="${Number(it.hours || 0)}" min="0" step="0.5" style="width:78px" />
            <span class="muted">小时</span>
          </div>
          ${badge}
          ${it.note ? `<span class="muted" style="font-size:11.5px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(it.note)}">${esc(it.note)}</span>` : ""}
        </div>
      `;
    }).join("");
    if (box && prevBoxScroll > 0) box.scrollTop = prevBoxScroll;
    const updateCount = () => {
      const n = items.filter((x) => x._checked !== false && (x.name || "").trim()).length;
      if ($("#btnSwConfirmImport")) {
        $("#btnSwConfirmImport").disabled = n === 0;
        $("#btnSwConfirmImport").textContent = `✦ 确认校准并导入 (${n})`;
      }
      if ($("#swSelectAllChk")) {
        $("#swSelectAllChk").checked = items.length > 0 && items.every((x) => x._checked !== false);
      }
    };
    box.querySelectorAll(".sw-row-chk").forEach((el) => el.addEventListener("change", (e) => {
      const i = Number(e.target.dataset.idx);
      if (items[i]) items[i]._checked = e.target.checked;
      updateCount();
    }));
    box.querySelectorAll(".sw-row-name").forEach((el) => el.addEventListener("input", (e) => {
      const i = Number(e.target.dataset.idx);
      if (items[i]) items[i].name = e.target.value;
      updateCount();
    }));
    box.querySelectorAll(".sw-row-hours").forEach((el) => el.addEventListener("input", (e) => {
      const i = Number(e.target.dataset.idx);
      if (items[i]) items[i].hours = Math.max(0, Number(e.target.value || 0));
    }));
    updateCount();
  }

  if ($("#swSelectAllChk")) {
    $("#swSelectAllChk").addEventListener("change", (e) => {
      const ck = e.target.checked;
      for (const it of state.switchImportItems || []) it._checked = ck;
      renderSwitchImportModal($("#swImportSummary")?.textContent || "");
    });
  }

  if ($("#swShotsInput")) {
    $("#swShotsInput").addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (!files.length) return;
      const btn = $("#btnSwPickShots");
      const oldTxt = btn ? btn.textContent : "";
      if (btn) { btn.disabled = true; btn.textContent = "AI 识别截图中..."; }
      toast(`正在使用视觉 AI 识别 ${Math.min(files.length, 10)} 张 Switch 截图，请稍候...`);
      try {
        const fd = new FormData();
        files.slice(0, 10).forEach((f) => fd.append("files", f));
        const res = await api("/api/sync/switch/parse-screenshots", { method: "POST", body: fd });
        state.switchImportItems = (res.items || []).map((x) => ({ ...x, _checked: true }));
        renderSwitchImportModal(`已从 ${res.images_analyzed} 张截图中识别出 ${state.switchImportItems.length} 款 Switch / NS2 游戏记录，请核对后导入：`);
        openModal("switchImportModal");
      } catch (err) {
        toast("识别失败：" + err.message, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
      }
    });
  }

  if ($("#swFileInput")) {
    $("#swFileInput").addEventListener("change", async (e) => {
      const f = (e.target.files || [])[0];
      e.target.value = "";
      if (!f) return;
      const fd = new FormData();
      fd.append("file", f);
      try {
        const res = await api("/api/sync/switch/parse-file", { method: "POST", body: fd });
        state.switchImportItems = (res.items || []).map((x) => ({ ...x, _checked: true }));
        renderSwitchImportModal(`已从「${f.name}」解析出 ${state.switchImportItems.length} 款 Switch / NS2 游戏记录，请核对后导入：`);
        openModal("switchImportModal");
      } catch (err) {
        toast("解析失败：" + err.message, true);
      }
    });
  }

  if ($("#btnSwConfirmImport")) {
    $("#btnSwConfirmImport").addEventListener("click", async () => {
      const chosen = (state.switchImportItems || [])
        .filter((x) => x._checked !== false && (x.name || "").trim())
        .map((x) => ({
          name: (x.name || "").trim(),
          hours: Math.max(0, Number(x.hours || 0)),
          note: x.note || "",
          matched_game_id: x.matched_game_id || null,
        }));
      if (!chosen.length) return toast("请至少勾选一条记录", true);
      const btn = $("#btnSwConfirmImport");
      const oldTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = "提交后台任务...";
      try {
        const res = await api("/api/sync/switch/import?async_mode=true", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: chosen,
            import_missing: $("#swImportMissingChk") ? $("#swImportMissingChk").checked : true,
          }),
        });
        closeModal("switchImportModal");
        if (res.async && res.task) {
          if (attachSubmittedTask(res.task, true)) toast(`已转入后台导入 ${chosen.length} 款 Switch / NS2 记录，可在右下角查看进度`);
        } else {
          toast(res.summary_text || `Switch / NS2 导入完成：校准 ${res.updated} 款 · 新入库 ${res.created} 款`);
          await loadGames();
        }
      } catch (err) {
        toast("导入失败：" + err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = oldTxt;
      }
    });
  }

  // Cloud / Non-Local Platform Catalog Browser
  function getFilteredPlatformCatalog() {
    const data = state.platformCatalog;
    if (!data || !Array.isArray(data.items)) return [];
    const q = ($("#pcSearch")?.value || "").trim().toLowerCase();
    const onlyNotLocal = Boolean($("#pcOnlyNotLocal")?.checked);
    const onlyNotInLib = Boolean($("#pcOnlyNotInLib")?.checked);
    const onlyPlayed = Boolean($("#pcOnlyPlayed")?.checked);
    const fPlat = state.pcFilterPlatform || "";
    const hideDemos = shouldHideDemoGames();
    return data.items.filter((it) => {
      if (hideDemos && (it.is_demo || isDemoOrTrialGame(it.name))) return false;
      if (fPlat && it.platform !== fPlat) return false;
      if (onlyNotLocal && it.installed_locally) return false;
      if (onlyNotInLib && it.in_library) return false;
      if (onlyPlayed && Number(it.playtime_seconds || 0) <= 0) return false;
      if (q && !`${it.name} ${it.platform} ${(it.genres || []).join(" ")}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function updatePcSelectionUI(filtered) {
    const selN = state.pcSelectedKeys.size;
    const btn = $("#btnPcImportSelected");
    if (btn) {
      btn.disabled = selN === 0;
      btn.textContent = `✦ 导入选中游戏 (${selN})`;
    }
    const allChk = $("#pcSelectAllChk");
    if (allChk) {
      const importable = filtered.filter((x) => !x.in_library);
      allChk.checked = importable.length > 0 && importable.every((x) => state.pcSelectedKeys.has(x.key));
      allChk.indeterminate = !allChk.checked && importable.some((x) => state.pcSelectedKeys.has(x.key));
    }
  }

  function renderPlatformCatalogModal() {
    const data = state.platformCatalog;
    if (!data) return;
    const hideDemos = shouldHideDemoGames();
    const visibleBase = (data.items || []).filter((it) => !hideDemos || !(it.is_demo || isDemoOrTrialGame(it.name)));
    const visPlatCounts = {};
    for (const it of visibleBase) {
      visPlatCounts[it.platform] = (visPlatCounts[it.platform] || 0) + 1;
    }
    const visTotal = visibleBase.length;
    const visNotLocal = visibleBase.filter((it) => !it.installed_locally).length;
    const visNotInLib = visibleBase.filter((it) => !it.in_library).length;
    const plats = (data.platforms || []).map((p) => ({
      platform: p.platform,
      count: visPlatCounts[p.platform] || 0,
    })).filter((p) => p.count > 0);
    const platBar = $("#pcPlatBar");
    if (platBar) {
      platBar.innerHTML = [
        `<button type="button" class="emu-sub-pill ${!state.pcFilterPlatform ? "active" : ""}" onclick="selectPcPlatform('')">全部平台 <span class="sub-cnt">${visTotal}</span></button>`,
        ...plats.map((p) => `<button type="button" class="emu-sub-pill ${state.pcFilterPlatform === p.platform ? "active" : ""}" onclick="selectPcPlatform('${escJsStr(p.platform)}')">${esc(p.platform)} <span class="sub-cnt">${p.count}</span></button>`),
      ].join("");
    }
    const filtered = getFilteredPlatformCatalog();
    const pageSize = Number(state.pcPageSize || 60);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (state.pcPage > totalPages) state.pcPage = totalPages;
    if (state.pcPage < 1) state.pcPage = 1;
    const startIdx = (state.pcPage - 1) * pageSize;
    const slice = filtered.slice(startIdx, startIdx + pageSize);

    if ($("#pcSummary")) {
      const tsHint = data.fetched_at ? ` · 更新于 ${(data.fetched_at || "").slice(5, 16)}` : "";
      $("#pcSummary").textContent = `当前筛选 ${filtered.length} 款（总计 ${visTotal} 款 · 非本机 ${visNotLocal} 款 · 未入库 ${visNotInLib} 款${tsHint}）`;
    }
    if ($("#pcPageLbl")) $("#pcPageLbl").textContent = `第 ${state.pcPage} / ${totalPages} 页`;
    if ($("#pcPrev")) $("#pcPrev").disabled = state.pcPage <= 1;
    if ($("#pcNext")) $("#pcNext").disabled = state.pcPage >= totalPages;

    const listEl = $("#pcList");
    const prevPcScroll = listEl ? listEl.scrollTop : 0;
    if (!slice.length) {
      listEl.innerHTML = `<div class="empty-state">当前筛选条件下没有平台游戏，可取消上方勾选或切换平台标签查看。</div>`;
      updatePcSelectionUI(filtered);
      return;
    }
    listEl.innerHTML = slice.map((it) => {
      const checked = state.pcSelectedKeys.has(it.key);
      const hrs = (Number(it.playtime_seconds || 0) / 3600).toFixed(1);
      const locBadge = it.installed_locally
        ? `<span class="badge badge-green">💻 本机已装</span>`
        : `<span class="badge badge-cyan">☁ 非本机</span>`;
      const libBadge = it.in_library
        ? `<span class="badge">✓ 已在游戏库</span>`
        : "";
      const achTxt = it.achievements_total
        ? `🏆 ${it.achievements_unlocked}/${it.achievements_total}${it.is_platinum ? " · 白金" : ""}`
        : "";
      const metaParts = [
        Number(it.playtime_seconds || 0) > 0 ? `⏱ ${hrs}h` : "0.0h",
        achTxt,
        it.release_year ? `${it.release_year} 年` : "",
        it.last_played ? `最近 ${it.last_played.slice(0, 10)}` : "",
        it.playtime_source || "",
      ].filter(Boolean);
      const safeKey = encodeURIComponent(it.key);
      return `
        <div class="pc-row ${checked ? "selected" : ""}">
          <input type="checkbox" class="pc-row-chk" ${checked ? "checked" : ""} ${it.in_library ? "disabled" : ""} onchange="togglePcSelect('${safeKey}', this.checked)" />
          <div style="flex:1;min-width:0">
            <div class="row-inline" style="gap:7px;flex-wrap:wrap">
              <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:420px" title="${esc(it.name)}">${esc(it.name)}</strong>
              <span class="badge">${esc(it.platform)}</span>
              ${locBadge}
              ${libBadge}
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:2px">${esc(metaParts.join(" · "))}</div>
          </div>
          ${it.in_library
            ? `<button type="button" class="btn btn-sm btn-ghost" onclick="closeModal('platformCatalogModal');openGameDetail(${it.matched_game_id})">查看</button>`
            : `<button type="button" class="btn btn-sm btn-outline" onclick="importSinglePcItem('${safeKey}', this)">+ 入库</button>`}
        </div>
      `;
    }).join("");
    if (listEl && prevPcScroll > 0) listEl.scrollTop = prevPcScroll;
    updatePcSelectionUI(filtered);
  }

  window.selectPcPlatform = (p) => {
    state.pcFilterPlatform = p || "";
    state.pcPage = 1;
    const listEl = $("#pcList");
    if (listEl) listEl.scrollTop = 0;
    renderPlatformCatalogModal();
  };

  window.togglePcSelect = (encKey, checked) => {
    const k = decodeURIComponent(encKey);
    if (checked) state.pcSelectedKeys.add(k);
    else state.pcSelectedKeys.delete(k);
    updatePcSelectionUI(getFilteredPlatformCatalog());
  };

  window.importSinglePcItem = async (encKey, btn) => {
    const k = decodeURIComponent(encKey);
    const item = (state.platformCatalog?.items || []).find((x) => x.key === k);
    if (!item) return;
    if (btn) { btn.disabled = true; btn.textContent = "入库中..."; }
    try {
      const res = await api("/api/sync/catalog/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [item] }),
      });
      item.in_library = true;
      item.matched_game_id = (res.game_ids || [])[0] || item.matched_game_id;
      state.pcSelectedKeys.delete(k);
      if (state.platformCatalog) {
        state.platformCatalog.not_in_library_count = (state.platformCatalog.items || []).filter((x) => !x.in_library).length;
      }
      renderPlatformCatalogModal();
      toast(`已将《${item.name}》(${item.platform}) 加入游戏库！`);
      await loadGames();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = "+ 入库"; }
      toast("入库失败：" + e.message, true);
    }
  };

  let _pcPollTimer = null;
  let _pcActiveTaskId = null;
  let _pcAbortCtrl = null;

  function _setPcProgress(visible, pct = 0, text = "") {
    const box = $("#pcProgressBox");
    if (!box) return;
    box.style.display = visible ? "block" : "none";
    if (!visible) return;
    const p = Math.max(4, Math.min(100, Number(pct || 0)));
    if ($("#pcProgressPct")) $("#pcProgressPct").textContent = `${Math.round(p)}%`;
    if ($("#pcProgressFill")) $("#pcProgressFill").style.width = `${p}%`;
    if ($("#pcProgressText") && text) $("#pcProgressText").textContent = text;
  }

  function _stopPcPolling() {
    if (_pcPollTimer) {
      clearInterval(_pcPollTimer);
      _pcPollTimer = null;
    }
    if (_pcAbortCtrl) {
      try { _pcAbortCtrl.abort(); } catch { }
      _pcAbortCtrl = null;
    }
    _pcActiveTaskId = null;
  }

  async function _startPcAsyncRefresh() {
    _stopPcPolling();
    const refBtn = $("#btnPcRefresh");
    if (refBtn) refBtn.disabled = true;
    _setPcProgress(true, 6, "正在并发连接 Steam / GOG / PlayStation / Xbox / Epic / Nintendo 云端库...");
    if (!state.platformCatalog) {
      $("#pcList").innerHTML = `<div class="muted">正在并发聚合各平台游戏库，首次拉取完成后将自动缓存秒开...</div>`;
    }
    _pcAbortCtrl = new AbortController();
    try {
      const res = await api("/api/sync/catalog?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sources: [] }),
        signal: _pcAbortCtrl.signal,
      });
      _pcAbortCtrl = null;
      if (res && res.async && res.task) {
        _pcActiveTaskId = res.task.id;
        attachSubmittedTask(res.task, false);
        _setPcProgress(true, res.task.progress || 8, res.task.detail || "正在并发拉取各平台...");
        let checkBusy = false;
        const checkOnce = async () => {
          const pcModalEl = $("#platformCatalogModal");
          if (!pcModalEl || !pcModalEl.classList.contains("open")) {
            _stopPcPolling();
            return;
          }
          if (document.hidden || checkBusy) return;
          checkBusy = true;
          try {
            const tr = await api("/api/tasks");
            const t = (tr.tasks || []).find((x) => x.id === _pcActiveTaskId);
            if (!t) {
              _stopPcPolling();
              _setPcProgress(false);
              if (refBtn) refBtn.disabled = false;
              return;
            }
            if (t.status === "queued" || t.status === "running") {
              _setPcProgress(true, t.progress || 10, t.detail || "正在并发拉取各平台...");
            } else if (t.status === "done") {
              _stopPcPolling();
              _setPcProgress(true, 100, t.detail || "聚合完成！");
              const cached = await api("/api/sync/catalog/cached");
              if (cached && cached.has_cache && cached.data) {
                state.platformCatalog = cached.data;
                state.pcSelectedKeys.clear();
                state.pcPage = 1;
                renderPlatformCatalogModal();
              }
              setTimeout(() => _setPcProgress(false), 700);
              if (refBtn) refBtn.disabled = false;
            } else {
              _stopPcPolling();
              _setPcProgress(false);
              if (refBtn) refBtn.disabled = false;
              if (!state.platformCatalog) {
                $("#pcList").innerHTML = `<div class="muted">${t.status === "cancelled" ? "已撤销本次云端库拉取，点右上角「↻ 刷新」可随时重新拉取。" : `加载失败：${esc(t.error || t.detail || "未知错误")}`}</div>`;
              }
            }
          } catch { }
          finally { checkBusy = false; }
        };
        _pcPollTimer = setInterval(checkOnce, 550);
        checkOnce();
      } else {
        state.platformCatalog = res;
        state.pcSelectedKeys.clear();
        state.pcPage = 1;
        _setPcProgress(false);
        if (refBtn) refBtn.disabled = false;
        renderPlatformCatalogModal();
      }
    } catch (e) {
      _stopPcPolling();
      _setPcProgress(false);
      if (refBtn) refBtn.disabled = false;
      if (e && e.name === "AbortError") {
        if (!state.platformCatalog) {
          $("#pcList").innerHTML = `<div class="muted">已撤销本次云端库拉取，点右上角「↻ 刷新」可随时重新拉取。</div>`;
        }
        return;
      }
      $("#pcList").innerHTML = `<div class="muted">加载平台云端库失败：${esc(e.message)}</div>`;
    }
  }

  async function loadPlatformCatalog(force = false) {
    if (!force) {
      if (state.platformCatalog) {
        renderPlatformCatalogModal();
        return;
      }
      // Instant disk cache check (<30ms!) so reopening Cloud Catalog never hangs!
      try {
        const cached = await api("/api/sync/catalog/cached");
        if (cached && cached.has_cache && cached.data) {
          state.platformCatalog = cached.data;
          state.pcSelectedKeys.clear();
          state.pcPage = 1;
          renderPlatformCatalogModal();
          return;
        }
      } catch { }
    }
    await _startPcAsyncRefresh();
  }

  if ($("#btnPcCancelLoad")) {
    $("#btnPcCancelLoad").addEventListener("click", async () => {
      const tid = _pcActiveTaskId;
      _stopPcPolling();
      _setPcProgress(false);
      if ($("#btnPcRefresh")) $("#btnPcRefresh").disabled = false;
      if (!state.platformCatalog) {
        $("#pcList").innerHTML = `<div class="muted">已撤销本次云端库拉取，点右上角「↻ 刷新」可随时重新拉取。</div>`;
      }
      if (tid) {
        await window.cancelBgTask(tid);
      } else {
        toast("已撤销本次云端库拉取");
      }
    });
  }

  function openPlatformCatalogModal(forceRefresh = false) {
    openModal("platformCatalogModal");
    loadPlatformCatalog(forceRefresh);
  }

  if ($("#btnOpenPlatformCatalog")) $("#btnOpenPlatformCatalog").addEventListener("click", () => openPlatformCatalogModal(false));
  if ($("#btnOpenCatalogFromSync")) {
    $("#btnOpenCatalogFromSync").addEventListener("click", () => {
      closeModal("platformSyncModal");
      openPlatformCatalogModal(true);
    });
  }
  if ($("#btnPcRefresh")) $("#btnPcRefresh").addEventListener("click", () => loadPlatformCatalog(true));
  if ($("#pcSearch")) {
    const _debPcSearch = debounce(() => { state.pcPage = 1; renderPlatformCatalogModal(); }, 140);
    $("#pcSearch").addEventListener("input", (e) => {
      if (!e.target.value) { state.pcPage = 1; renderPlatformCatalogModal(); }
      else _debPcSearch();
    });
  }
  if ($("#pcOnlyNotLocal")) $("#pcOnlyNotLocal").addEventListener("change", () => { state.pcPage = 1; renderPlatformCatalogModal(); });
  if ($("#pcOnlyNotInLib")) $("#pcOnlyNotInLib").addEventListener("change", () => { state.pcPage = 1; renderPlatformCatalogModal(); });
  if ($("#pcOnlyPlayed")) $("#pcOnlyPlayed").addEventListener("change", () => { state.pcPage = 1; renderPlatformCatalogModal(); });
  if ($("#pcPrev")) $("#pcPrev").addEventListener("click", () => { if (state.pcPage > 1) { state.pcPage -= 1; const l = $("#pcList"); if (l) l.scrollTop = 0; renderPlatformCatalogModal(); } });
  if ($("#pcNext")) $("#pcNext").addEventListener("click", () => { state.pcPage += 1; const l = $("#pcList"); if (l) l.scrollTop = 0; renderPlatformCatalogModal(); });
  if ($("#pcPageSize")) $("#pcPageSize").addEventListener("change", (e) => { state.pcPageSize = Math.max(10, Number(e.target.value || 60)); state.pcPage = 1; const l = $("#pcList"); if (l) l.scrollTop = 0; renderPlatformCatalogModal(); });
  if ($("#pcSelectAllChk")) {
    $("#pcSelectAllChk").addEventListener("change", (e) => {
      const ck = e.target.checked;
      const filtered = getFilteredPlatformCatalog();
      for (const it of filtered) {
        if (it.in_library) continue;
        if (ck) state.pcSelectedKeys.add(it.key);
        else state.pcSelectedKeys.delete(it.key);
      }
      renderPlatformCatalogModal();
    });
  }
  if ($("#btnPcImportSelected")) {
    $("#btnPcImportSelected").addEventListener("click", async () => {
      const allItems = state.platformCatalog?.items || [];
      const chosen = allItems.filter((x) => state.pcSelectedKeys.has(x.key) && !x.in_library);
      if (!chosen.length) return;
      const btn = $("#btnPcImportSelected");
      const oldTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = "提交后台任务...";
      try {
        const res = await api("/api/sync/catalog/import?async_mode=true", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: chosen }),
        });
        state.pcSelectedKeys.clear();
        state.platformCatalog = null;
        closeModal("platformCatalogModal");
        if (res.async && res.task) {
          if (attachSubmittedTask(res.task, true)) toast(`已转入后台批量入库 ${chosen.length} 款平台游戏，可在右下角浮窗查看进度或撤销`);
        } else {
          toast(`批量入库完成：新增 ${res.created} 款 · 更新 ${res.updated} 款`);
          await loadGames();
        }
      } catch (e) {
        toast("批量入库失败：" + e.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = oldTxt;
        updatePcSelectionUI(getFilteredPlatformCatalog());
      }
    });
  }

  $("#btnStartPlatformSync").addEventListener("click", async () => {
    const btn = $("#btnStartPlatformSync");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交中...";
    try {
      // Save any entered cloud credentials to local settings first
      const credPatch = {
        sync_steam_api_key: $("#psSteamKey").value.trim(),
        sync_steam_id: $("#psSteamId").value.trim(),
        sync_psn_npsso: $("#psPsnNpsso").value.trim(),
        sync_exophase_username: $("#psExophaseUser").value.trim(),
      };
      state.settings = await api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credPatch),
      });

      const chosen = $$(".ps-src-chk:checked").map((c) => c.value);
      // Auto-include newly configured cloud sources if user just pasted credentials
      if (credPatch.sync_steam_api_key && credPatch.sync_steam_id && !chosen.includes("steam_api")) chosen.push("steam_api");
      if (credPatch.sync_psn_npsso && !chosen.includes("psn")) chosen.push("psn");
      if (credPatch.sync_exophase_username && !chosen.includes("exophase")) chosen.push("exophase");
      if (!chosen.length) throw new Error("请至少勾选一个校准来源");

      const rawMinH = $("#psMinHours") ? String($("#psMinHours").value).trim() : "";
      const minImportHours = rawMinH === "" ? 0 : Math.max(0, Number(rawMinH) || 0);
      const res = await api("/api/sync/run?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sources: chosen,
          existing_only: $("#psExistingOnly").checked,
          min_import_hours: minImportHours,
          enrich_steam_meta: $("#psEnrichMeta").checked,
          sync_achievements_detail: $("#psSyncAchDetail") ? $("#psSyncAchDetail").checked : true,
        }),
      });
      closeModal("platformSyncModal");
      if (res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("已开始后台数据与成就/奖杯校准，可在右下角查看进度");
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });
  const _genDescBusy = new Set();
  window.gcGenSingleDescription = async (gameId) => {
    if (!gameId || _genDescBusy.has(gameId)) return;
    _genDescBusy.add(gameId);
    toast("✨ 正在让 AI 补全游戏简介...");
    try {
      const res = await api(`/api/games/${gameId}/description/ai`, { method: "POST" });
      if (res && res.game) syncCachedGame(res.game);
      if (res && res.description) {
        toast("已生成游戏简介！");
        if (state.activeView === "game-detail" && state.activeGameId === gameId) openGameDetail(gameId, { skipHistory: true });
      } else {
        toast("未能识别该冷门作品简介，可点击编辑手动填写", true);
      }
    } catch (e) { toast("生成简介失败：" + e.message, true); }
    finally { _genDescBusy.delete(gameId); }
  };

  function _openMergedCoverBatchModal() {
    let m = document.getElementById("coverBatchModal");
    if (!m) {
      m = document.createElement("div");
      m.className = "modal-backdrop";
      m.id = "coverBatchModal";
      m.innerHTML = `
        <div class="modal" style="max-width:500px">
          <div class="modal-head">
            <h3>🖼 批量补全与刷新封面</h3>
            <button type="button" class="icon-btn" onclick="closeModal('coverBatchModal')">✕</button>
          </div>
          <div class="modal-body" style="display:flex;flex-direction:column;gap:10px">
            <label style="display:flex;gap:10px;align-items:flex-start;padding:11px 12px;border-radius:11px;border:1px solid var(--border);background:var(--bg-soft,rgba(127,127,127,0.06));cursor:pointer">
              <input type="radio" name="cbMode" value="missing" checked style="margin-top:3px" />
              <div>
                <strong style="font-size:13.5px">✨ 仅补全缺失封面（日常推荐）</strong>
                <div class="muted" style="font-size:12px;margin-top:2px">仅处理当前没有封面的游戏：优先拉取同世代实体盒绘，数字版自动兜底官方商店 / 高清竖版封面，不触碰已有封面。</div>
              </div>
            </label>
            <label style="display:flex;gap:10px;align-items:flex-start;padding:11px 12px;border-radius:11px;border:1px solid var(--border);background:var(--bg-soft,rgba(127,127,127,0.06));cursor:pointer">
              <input type="radio" name="cbMode" value="refresh" style="margin-top:3px" />
              <div>
                <strong style="font-size:13.5px">🔄 全量刷新自动封面 &amp; 校验错图</strong>
                <div class="muted" style="font-size:12px;margin-top:2px">按当前主机世代与严格片名重刷全部自动封面（优先实体盒绘，无实体盘自动兜底数字版/官方竖版；完全保留手动封面，未匹配到新图时保留原图，自动跳过已有官方 AppID 的 Steam 竖版封面）。</div>
              </div>
            </label>
            <div class="row-inline" style="justify-content:space-between;padding-top:4px">
              <span class="muted" style="font-size:12.5px">并发线程数</span>
              <select id="cbWorkers" class="input input-sm" style="width:130px">
                <option value="4">4 路并发</option>
                <option value="8" selected>8 路（推荐）</option>
                <option value="12">12 路（高速）</option>
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" onclick="closeModal('coverBatchModal')">取消</button>
            <button type="button" class="btn btn-accent" id="btnConfirmCoverBatch">🚀 开始后台执行</button>
          </div>
        </div>
      `;
      m.addEventListener("click", (ev) => { if (ev.target === m) closeModal("coverBatchModal"); });
      document.body.appendChild(m);
      m.querySelector("#btnConfirmCoverBatch").addEventListener("click", async () => {
        const mode = (m.querySelector('input[name="cbMode"]:checked') || {}).value || "missing";
        const overwrite = mode === "refresh";
        const workers = Number(m.querySelector("#cbWorkers")?.value || 8);
        closeModal("coverBatchModal");
        try {
          const res = await api(`/api/covers/batch-fetch?overwrite_online=${overwrite}&workers=${workers}&async_mode=true`, { method: "POST" });
          if (res.async && res.task) {
            if (attachSubmittedTask(res.task, true)) {
              toast(overwrite ? `已开始后台全量刷新封面（${workers}路并发），可在右下角查看进度` : `已开始后台补全缺失封面（${workers}路并发），可在右下角查看进度`);
            }
          }
        } catch (e) { toast(e.message, true); }
      });
    }
    openModal("coverBatchModal");
  }

  $("#btnBatchFetchCovers").addEventListener("click", () => _openMergedCoverBatchModal());

  // Online Cover Picker (single game)
  let _coverSearchSeq = 0;
  let _coverDownloadBusy = false;
  async function runCoverSearch() {
    const gid = Number($("#cpGameId").value || 0);
    const q = ($("#cpSearchInput").value || "").trim();
    const g = state.games.find((x) => x.id === gid) || {};
    if (!q && !g.steam_appid) return toast("请输入游戏名称", true);
    const mySeq = ++_coverSearchSeq;
    const srcHint = (g.platform === "模拟器" || g.platform === "掌机实机")
      ? "天马本地盒绘 / Libretro & LaunchBox 实体盒绘 / Bangumi"
      : (["Switch / NS2", "PlayStation", "Xbox / XGP", "Xbox 主机"].includes(g.platform)
        ? `LaunchBox & TheGamesDB ${g.sub_platform ? g.sub_platform + " " : ""}实体盒绘 / 平台官方库 / Bangumi`
        : "Steam / LaunchBox 盒绘 / GOG / Bangumi");
    $("#cpStatus").textContent = `正在从 ${srcHint} 搜寻「${q || g.name}」的官方封面...`;
    $("#cpGrid").innerHTML = "";
    try {
      const params = new URLSearchParams({
        q,
        steam_appid: g.steam_appid || "",
        platform: g.platform || "",
        sub_platform: g.sub_platform || "",
        game_id: gid ? String(gid) : "",
        limit: "8",
      });
      const res = await api(`/api/covers/search?${params.toString()}`);
      if (mySeq !== _coverSearchSeq) return;
      const items = res.items || [];
      if (!items.length) {
        $("#cpStatus").textContent = "未搜到匹配封面，试试换英文原名或简称（例如去掉副标题）。";
        return;
      }
      $("#cpStatus").textContent = `找到 ${items.length} 张候选封面，点击任意一张即可保存到本机：`;
      $("#cpGrid").innerHTML = items.map((it) => `
        <div class="cover-cand-card" data-url="${esc(it.url)}" data-appid="${esc(it.steam_appid || "")}">
          <div class="cover-cand-img-wrap">
            <img src="${esc(it.url)}" referrerpolicy="no-referrer" loading="lazy" decoding="async" alt="${esc(it.title)}" />
            <span class="cover-cand-src">${esc(it.source)}</span>
          </div>
          <div class="cover-cand-meta" title="${esc(it.title)}">${esc(it.title)}</div>
        </div>
      `).join("");
      $("#cpGrid").querySelectorAll(".cover-cand-card").forEach((card) => {
        card.addEventListener("click", async () => {
          if (_coverDownloadBusy) return;
          _coverDownloadBusy = true;
          $("#cpStatus").textContent = "正在下载并缓存高清封面到本机...";
          try {
            const covRes = await api(`/api/games/${gid}/cover/online`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                url: card.dataset.url,
                as_manual: true,
                steam_appid: card.dataset.appid || "",
              }),
            });
            if (covRes && covRes.game) syncCachedGame(covRes.game);
            closeModal("coverPickerModal");
            toast("官方封面已下载并生效！");
            if (state.activeView === "game-detail" && state.activeGameId === gid) openGameDetail(gid);
            else loadGames();
          } catch (err) {
            toast("下载封面失败：" + err.message, true);
            $("#cpStatus").textContent = "下载失败：" + err.message;
          } finally {
            _coverDownloadBusy = false;
          }
        });
      });
    } catch (e) {
      if (mySeq !== _coverSearchSeq) return;
      $("#cpStatus").textContent = "搜索失败：" + e.message;
    }
  }

  window.openCoverPickerModal = async (gameId) => {
    let g = state.games.find((x) => x.id === gameId);
    if (!g) {
      try { g = await api(`/api/games/${gameId}`); } catch { return; }
    }
    $("#cpGameId").value = String(g.id);
    $("#cpModalTitle").textContent = `🖼 为《${g.name}》联网挑选封面`;
    $("#cpSearchInput").value = g.name || "";
    openModal("coverPickerModal");
    runCoverSearch();
  };

  $("#btnDetailFetchCover").addEventListener("click", () => {
    if (state.activeGameId) openCoverPickerModal(state.activeGameId);
  });
  $("#btnCpSearch").addEventListener("click", runCoverSearch);
  $("#cpSearchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runCoverSearch(); }
  });

  // Interval quick presets inside Add/Edit Game modal
  $$(".chip-btn[data-iv]").forEach((btn) => {
    btn.addEventListener("click", () => { $("#gmInterval").value = btn.dataset.iv; });
  });

  // Running Windows Picker (with OBS / Capture Card highlight!)
  $("#btnPickWindow").addEventListener("click", async () => {
    const box = $("#windowPickerList");
    box.style.display = "block";
    box.innerHTML = `<div class="win-item muted">正在读取当前打开的窗口...</div>`;
    try {
      const wins = await api("/api/windows");
      // Put OBS / capture card / emulator windows near the top for easy selection
      wins.sort((a, b) => {
        const ao = /obs64|obs32|potplayer|vlc|retroarch|sameboy|ryujinx/i.test(a.exe_name) ? 0 : 1;
        const bo = /obs64|obs32|potplayer|vlc|retroarch|sameboy|ryujinx/i.test(b.exe_name) ? 0 : 1;
        return ao - bo;
      });
      box.innerHTML = wins.map((w) => {
        const isObs = /obs64|obs32/i.test(w.exe_name);
        return `
        <div class="win-item" data-hwnd="${w.hwnd}" data-exe="${esc(w.exe_name)}" data-title="${esc(w.title)}">
          <span>${isObs ? `<span class="badge badge-gold" style="margin-right:6px">📺 OBS/采集卡</span>` : ""}<strong>${esc(w.title)}</strong></span>
          <span class="muted">${esc(w.exe_name)} (${w.width}×${w.height})</span>
        </div>
      `;
      }).join("") || `<div class="win-item muted">未找到可见窗口</div>`;
      box.querySelectorAll(".win-item[data-exe]").forEach((row) => {
        row.addEventListener("click", () => {
          const exe = row.dataset.exe;
          const title = row.dataset.title;
          state.pickedHwnd = Number(row.dataset.hwnd || 0);
          $("#obsPreviewHint").textContent = `已绑定预览窗口：${title.slice(0, 32)} (${exe})`;
          if (!$("#gmName").value.trim()) $("#gmName").value = title.split(" - ")[0].slice(0, 40);
          $("#gmProcs").value = exe;
          if (/obs64|obs32|potplayer|vlc/i.test(exe)) {
            $("#gmKeywords").value = title.slice(0, 30);
            $("#gmPlatform").value = "Switch / NS2";
            $("#gmCapBg").checked = true;
            toast(`已识别 OBS/采集卡窗口，已自动开启「后台非焦点截屏」！`);
          } else if (/retroarch|sameboy|mgba|ryujinx|yuzu|dolphin|pcsx2|rpcs3/i.test(exe)) {
            $("#gmKeywords").value = title.slice(0, 30);
            $("#gmPlatform").value = "模拟器";
            toast(`已选中模拟器进程：${exe}`);
          } else {
            toast(`已选中进程：${exe}`);
          }
          box.style.display = "none";
        });
      });
    } catch (e) { box.innerHTML = `<div class="win-item muted">读取失败：${esc(e.message)}</div>`; }
  });

  // Live OBS Crop Preview
  $("#btnPreviewObsCrop").addEventListener("click", () => {
    if (!state.pickedHwnd) return toast("请先点上方「从当前运行窗口一键选取」选择 OBS 窗口", true);
    const t = Math.max(0, Math.min(45, Number($("#gmCropTop").value || 0))) / 100;
    const b = Math.max(0, Math.min(45, Number($("#gmCropBottom").value || 0))) / 100;
    const l = Math.max(0, Math.min(45, Number($("#gmCropLeft").value || 0))) / 100;
    const r = Math.max(0, Math.min(45, Number($("#gmCropRight").value || 0))) / 100;
    const img = $("#obsPreviewImg");
    img.src = `/api/windows/${state.pickedHwnd}/preview?top=${t}&bottom=${b}&left=${l}&right=${r}&_t=${Date.now()}`;
    img.style.display = "block";
  });

  // Save Game
  if ($("#btnGmBrowseDir")) {
    $("#btnGmBrowseDir").addEventListener("click", async () => {
      try {
        const res = await api("/api/sources/browse", { method: "POST" });
        if (res && res.ok && res.path && $("#gmInstallDir")) $("#gmInstallDir").value = res.path;
      } catch (e) { toast(e.message, true); }
    });
  }
  $("#btnSaveGame").addEventListener("click", async () => {
    const saveBtn = $("#btnSaveGame");
    if (saveBtn && saveBtn.disabled) return;
    const id = $("#gmId").value;
    const name = $("#gmName").value.trim();
    if (!name) return toast("请填写游戏名称", true);

    const activeGenres = $$("#gmGenreChips .genre-chip.active").map((c) => c.dataset.genre);
    const extraGenres = $("#gmGenresCustom").value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const payload = {
      name,
      process_names: $("#gmProcs").value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      window_keywords: $("#gmKeywords").value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      platform: $("#gmPlatform").value,
      sub_platform: $("#gmSubPlatform") ? $("#gmSubPlatform").value : "",
      status: $("#gmStatus").value,
      release_year: $("#gmYear").value ? Number($("#gmYear").value) : null,
      rating: $("#gmRating").value !== "" ? Number($("#gmRating").value) : null,
      capture_interval: $("#gmInterval").value ? Number($("#gmInterval").value) : null,
      auto_capture: $("#gmAutoCap").checked,
      capture_in_background: $("#gmCapBg").checked,
      capture_crop: {
        top: Math.max(0, Math.min(45, Number($("#gmCropTop").value || 0))) / 100,
        bottom: Math.max(0, Math.min(45, Number($("#gmCropBottom").value || 0))) / 100,
        left: Math.max(0, Math.min(45, Number($("#gmCropLeft").value || 0))) / 100,
        right: Math.max(0, Math.min(45, Number($("#gmCropRight").value || 0))) / 100,
      },
      genres: [...new Set([...activeGenres, ...extraGenres])],
      achievements_unlocked: Number($("#gmAchUnlocked").value || 0),
      achievements_total: Number($("#gmAchTotal").value || 0),
      use_platform_playtime: $("#gmUsePlatTime").checked,
      install_dir: $("#gmInstallDir") ? $("#gmInstallDir").value.trim() : "",
      launch_cmd: $("#gmLaunchCmd") ? $("#gmLaunchCmd").value.trim() : "",
      notes: $("#gmNotes").value.trim(),
    };
    if ($("#gmDescription")) {
      const descVal = $("#gmDescription").value.trim();
      if (!id || $("#gmDescription").dataset.loaded === "1" || descVal !== "") {
        payload.description = descVal;
      }
    }
    const newPlatH = ($("#gmPlatHours").value || "").trim();
    const origPlatH = $("#gmPlatHours").dataset.origVal || "";
    if (newPlatH !== origPlatH) {
      const secVal = newPlatH !== "" ? Math.max(0, Math.round(Number(newPlatH) * 3600)) : 0;
      payload.platform_playtime_seconds = secVal;
      payload.playtime_source = secVal > 0 ? "手动校准" : "";
    }

    const oldSaveTxt = saveBtn ? saveBtn.textContent : "";
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "保存中..."; }
    try {
      const prevGame = id ? (state.games || []).find((x) => Number(x.id) === Number(id)) : null;
      const prevStatus = prevGame ? prevGame.status : "";
      const saved = id
        ? await api(`/api/games/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await api("/api/games", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

      const covFile = $("#gmCoverFile").files[0];
      let latestGame = saved;
      if (covFile) {
        const fd = new FormData();
        fd.append("file", covFile);
        const covRes = await api(`/api/games/${saved.id}/cover`, { method: "POST", body: fd });
        if (covRes && covRes.game) latestGame = covRes.game;
      }
      syncCachedGame(latestGame);
      _markViewsDirty("dashboard", "games", "recap", "reviews");
      closeModal("gameModal");
      toast(id ? "游戏设置已更新" : `已添加《${saved.name}》`);
      if (window.triggerAchievementUnlock && payload.status !== prevStatus) {
        if (payload.status === "perfect") {
          window.triggerAchievementUnlock(`白金达成 · 《${saved.name}》`, "完美制霸！该游戏已晋升为 SSR 全息闪卡 ✨", "👑", "PLATINUM UNLOCKED");
          if (typeof window.gcPlayArchiveStamp === "function") window.gcPlayArchiveStamp("恭喜白金达成", "PERFECT");
          if (window.gcRinneOnMilestone) window.gcRinneOnMilestone(saved.name, "perfect", saved.id);
        } else if (payload.status === "completed") {
          window.triggerAchievementUnlock(`恭喜通关 · 《${saved.name}》`, "又一段难忘的冒险画上圆满句号！", "🏆", "GAME COMPLETED");
          if (typeof window.gcPlayArchiveStamp === "function") window.gcPlayArchiveStamp("恭喜通关归档", "CLEARED");
          if (window.gcRinneOnMilestone) window.gcRinneOnMilestone(saved.name, "completed", saved.id);
        }
        if (window.gcCheckAchievements) window.gcCheckAchievements();
        if (window.gcRefreshDashboardWeeklyFlag) window.gcRefreshDashboardWeeklyFlag();
      }
      if (state.activeView === "game-detail" && state.activeGameId === saved.id) openGameDetail(saved.id);
      else loadGames();
    } catch (e) { toast(e.message, true); }
    finally { if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = oldSaveTxt || "保存"; } }
  });

  $("#btnDeleteGame").addEventListener("click", async () => {
    const id = $("#gmId").value;
    if (!id) return;
    const ok = await showConfirm("确定删除该游戏及所有游玩历史、截图索引与评测吗？（不会删除你历史目录中的原图/原视频）", {
      title: "删除游戏",
      okText: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/games/${id}`, { method: "DELETE" });
      closeModal("gameModal");
      toast("已删除游戏");
      _markViewsDirty("games", "dashboard", "recap", "reviews");
      switchView("games", { forceReload: true });
    } catch (e) { toast(e.message, true); }
  });

  // Universal PC Library Import + AI Custom Folder Scan
  const _debLibScan = debounce(renderLibraryScanList, 140);
  $("#libScanSearch").addEventListener("input", (e) => {
    if (!e.target.value) renderLibraryScanList();
    else _debLibScan();
  });
  if ($("#btnLibAiBrowse")) {
    $("#btnLibAiBrowse").addEventListener("click", async () => {
      try {
        const res = await api("/api/sources/browse", { method: "POST" });
        if (res.ok && res.path) $("#libAiScanDir").value = res.path;
      } catch (e) { toast(e.message, true); }
    });
  }
  if ($("#btnLibAiScan")) {
    $("#btnLibAiScan").addEventListener("click", async () => {
      const dir = ($("#libAiScanDir").value || "").trim().replace(/^"|"$/g, "");
      if (!dir) return toast("请先输入或浏览选择要扫描的游戏文件夹", true);
      const btn = $("#btnLibAiScan");
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = "AI 识别中...";
      $("#steamScanStatus").textContent = `正在对「${dir}」执行多路并发 AI 智能扫描（过滤工具/非游戏并识别主进程）...`;
      try {
        const res = await api("/api/library/ai-scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folder_path: dir, workers: 6 }),
        });
        const aiGames = (res.games || []).map((g) => ({ ...g, _precheck: !g.already_imported }));
        const existingKeys = new Set(state.steamScanItems.map((x) => (x.install_dir || x.name || "").toLowerCase()));
        const fresh = aiGames.filter((g) => !existingKeys.has((g.install_dir || g.name || "").toLowerCase()));
        state.steamScanItems = [...fresh, ...state.steamScanItems];
        state.libFilterPlatform = fresh.length ? "__ai__" : "";
        _renderLibPlatformPills();
        renderLibraryScanList();
        $("#steamScanStatus").textContent = `AI 扫描「${res.folder}」完成：检查 ${res.scanned_folders} 个目录，识别 ${aiGames.length} 款游戏（自动过滤 ${res.filtered_non_games} 个非游戏/工具目录）`;
        toast(`AI 识别出 ${aiGames.length} 款游戏，勾选后点右下角导入`);
      } catch (e) {
        $("#steamScanStatus").textContent = "AI 智能扫描失败：" + e.message;
        toast(e.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    });
  }
  $("#btnSteamSelectAll").addEventListener("click", () => {
    $$(".steam-chk:not(:disabled)").forEach((c) => { c.checked = true; });
  });
  $("#btnSteamDoImport").addEventListener("click", async () => {
    const items = $$(".steam-chk:checked").map((c) => state.steamScanItems[Number(c.dataset.idx)]).filter(Boolean);
    if (!items.length) return toast("请先勾选要导入的游戏", true);
    try {
      const res = await api("/api/library/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      closeModal("steamModal");
      toast(`成功导入 ${res.count} 款 PC 游戏（含进程与封面）！`);
      loadGames();
    } catch (e) { toast(e.message, true); }
  });

  // Custom Historical Screenshot Sources Modal
  $("#btnOpenAddSource").addEventListener("click", () => openAddSourceForGame(null));

  $("#btnBrowseSource").addEventListener("click", async () => {
    const btn = $("#btnBrowseSource");
    btn.disabled = true;
    btn.textContent = "等待选择...";
    try {
      const res = await api("/api/sources/browse", { method: "POST" });
      if (res.ok && res.path) {
        $("#srcFolderPath").value = res.path;
        if (!$("#srcLabel").value.trim()) {
          const parts = res.path.replace(/[/\\]+$/, "").split(/[/\\]/);
          $("#srcLabel").value = parts[parts.length - 1] || "";
        }
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = "📂 浏览"; }
  });

  $("#btnSaveSource").addEventListener("click", async () => {
    const folder = $("#srcFolderPath").value.trim();
    if (!folder) return toast("请输入或浏览选择一个本地截图文件夹", true);
    const btn = $("#btnSaveSource");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交后台扫描...";
    try {
      const gid = $("#srcGameId").value ? Number($("#srcGameId").value) : null;
      const res = await api("/api/sources?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folder_path: folder,
          label: $("#srcLabel").value.trim(),
          game_id: gid,
          platform: $("#srcPlatform").value || "Windows",
          recursive: $("#srcRecursive").checked,
          include_videos: $("#srcIncludeVideos").checked,
          time_mode: $("#srcTimeMode").value || "auto",
          enabled: true,
          auto_scan: true,
        }),
      });
      closeModal("sourceModal");
      if (res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("目录已添加，正在后台扫描与聚类，右下角浮窗可查看进度");
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  // Game Detail controls
  $("#btnBackGames").addEventListener("click", () => {
    if ((state._histIdx || 0) > 0) {
      window.history.back();
    } else {
      const prev = state.prevView && state.prevView !== "game-detail" ? state.prevView : "games";
      switchView(prev, { restoreScroll: true });
    }
  });
  $("#btnDetailStartTrack").addEventListener("click", () => startManualTrack(state.activeGameId));
  $("#btnDetailBindFolder").addEventListener("click", () => openAddSourceForGame(state.activeGameId));
  $("#btnDetailMergeGame").addEventListener("click", () => openMergeModal(state.activeGameId));
  $("#btnDetailEditGame").addEventListener("click", () => openEditGameModal(state.activeGameId));
  $("#btnDetailManualLog").addEventListener("click", () => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    $("#mlStart").value = now.toISOString().slice(0, 16);
    $("#mlMinutes").value = 60;
    $("#mlNote").value = "";
    openModal("manualLogModal");
  });
  $("#btnSaveManualLog").addEventListener("click", async () => {
    const btn = $("#btnSaveManualLog");
    if (btn && btn.disabled) return;
    const oldTxt = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "保存中..."; }
    try {
      await api(`/api/games/${state.activeGameId}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          started_at: $("#mlStart").value,
          duration_minutes: Number($("#mlMinutes").value || 60),
          user_note: $("#mlNote").value.trim(),
        }),
      });
      closeModal("manualLogModal");
      toast("已补录本次游玩记录");
      if (typeof window.gcPlayArchiveStamp === "function") window.gcPlayArchiveStamp("游玩历程已归档", "ARCHIVED");
      openGameDetail(state.activeGameId);
    } catch (e) { toast(e.message, true); }
    finally { if (btn) { btn.disabled = false; btn.textContent = oldTxt; } }
  });

  $("#btnDetailParseVideo").addEventListener("click", () => {
    $("#vidPaths").value = "";
    $("#vidInterval").value = "";
    $("#vidNote").value = "";
    $("#vidDedup").checked = true;
    $("#vidAutoAI").checked = false;
    $("#vidTargetBox").style.display = "none";
    state.videoModalDirect = false;
    openModal("videoModal");
  });

  $("#btnBrowseVideos").addEventListener("click", async () => {
    const btn = $("#btnBrowseVideos");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "等待选择...";
    try {
      const res = await api("/api/videos/browse", { method: "POST" });
      if (res.ok && res.paths && res.paths.length) {
        const prev = $("#vidPaths").value.trim();
        $("#vidPaths").value = (prev ? prev + "\n" : "") + res.paths.join("\n");
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  $("#btnStartParseVideos").addEventListener("click", async () => {
    const paths = $("#vidPaths").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!paths.length) return toast("请先选择或填写至少一个本地视频文件路径", true);
    const btn = $("#btnStartParseVideos");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交后台任务...";
    try {
      const iv = $("#vidInterval").value ? Number($("#vidInterval").value) : null;
      let res;
      if (state.videoModalDirect) {
        res = await api("/api/videos/parse?async_mode=true", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            game_id: $("#vidGameId").value ? Number($("#vidGameId").value) : null,
            game_name: $("#vidGameName").value.trim(),
            video_paths: paths,
            interval_seconds: iv,
            user_note: $("#vidNote").value.trim(),
            dedup: $("#vidDedup").checked,
            auto_summarize: $("#vidAutoAI").checked,
          }),
        });
      } else {
        res = await api(`/api/games/${state.activeGameId}/parse-videos?async_mode=true`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            video_paths: paths,
            interval_seconds: iv,
            user_note: $("#vidNote").value.trim(),
            dedup: $("#vidDedup").checked,
            auto_summarize: $("#vidAutoAI").checked,
          }),
        });
      }
      closeModal("videoModal");
      if (res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("录像抽帧已转入后台运行，右下角浮窗可查看实时进度");
      }
    } catch (e) { toast("解析失败：" + e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  $("#btnDetailUploadShots").addEventListener("click", () => $("#hiddenShotsUpload").click());
  $("#hiddenShotsUpload").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length || !state.activeGameId) return;
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    fd.append("is_highlight", "true");
    try {
      const res = await api(`/api/games/${state.activeGameId}/screenshots`, { method: "POST", body: fd });
      toast(`已导入 ${res.count} 张截图`);
      openGameDetail(state.activeGameId);
    } catch (err) { toast(err.message, true); }
    e.target.value = "";
  });

  $("#btnDetailImportSteam").addEventListener("click", async () => {
    try {
      const res = await api(`/api/games/${state.activeGameId}/import-steam-shots`, { method: "POST" });
      toast(res.imported ? `成功导入 ${res.imported} 张 Steam 截图！` : (res.message || "没有发现新的 Steam 截图"));
      openGameDetail(state.activeGameId);
    } catch (e) { toast(e.message, true); }
  });

  // Global grouped popover dropdown menus (click trigger to toggle, click item or outside to close)
  document.addEventListener("click", (e) => {
    const trig = e.target.closest && e.target.closest(".gc-menu-trigger");
    if (trig) {
      e.stopPropagation();
      const wrap = trig.closest(".gc-menu-wrap");
      const willOpen = wrap && !wrap.classList.contains("open");
      $$(".gc-menu-wrap.open").forEach((w) => w.classList.remove("open"));
      if (wrap && willOpen) wrap.classList.add("open");
      return;
    }
    const item = e.target.closest && e.target.closest(".gc-menu-item");
    if (item) {
      $$(".gc-menu-wrap.open").forEach((w) => w.classList.remove("open"));
      return;
    }
    if (!e.target.closest || !e.target.closest(".gc-menu-wrap")) {
      $$(".gc-menu-wrap.open").forEach((w) => w.classList.remove("open"));
    }
  });

  // Detail Subtabs
  $$(".subtab").forEach((t) => t.addEventListener("click", () => {
    $$(".subtab").forEach((x) => x.classList.remove("active"));
    $$(".subview").forEach((x) => x.classList.remove("active"));
    t.classList.add("active");
    const sub = t.dataset.sub;
    const sv = $(`#subview-${sub}`);
    if (sv) sv.classList.add("active");
    if (sub === "achievements" && window.loadGameAchievementsTab && state.activeGameId) {
      window.loadGameAchievementsTab(state.activeGameId);
    } else if (sub === "mods" && window.loadGameModsTab && state.activeGameId) {
      window.loadGameModsTab(state.activeGameId);
    }
  }));

  // Standalone Reviews Hub Composer (direct from folder OR existing game!)
  const _syncHubRevDeepScanState = () => {
    const ds = $("#hubRevDeepScan");
    const imgChk = $("#hubRevGameImages");
    if (!ds) return;
    const allow = state.hubRevMode === "folder" || !imgChk || imgChk.checked;
    ds.disabled = !allow;
    if (!allow) ds.checked = false;
  };
  $$("#hubRevModePills .pill").forEach((p) => p.addEventListener("click", () => {
    $$("#hubRevModePills .pill").forEach((x) => x.classList.remove("active"));
    p.classList.add("active");
    state.hubRevMode = p.dataset.mode;
    $("#hubRevFolderBox").style.display = state.hubRevMode === "folder" ? "block" : "none";
    $("#hubRevGameBox").style.display = state.hubRevMode === "game" ? "block" : "none";
    _syncHubRevDeepScanState();
  }));
  if ($("#hubRevGameImages")) {
    $("#hubRevGameImages").addEventListener("change", _syncHubRevDeepScanState);
  }
  _syncHubRevDeepScanState();

  $$("#hubRevStyleGrid .style-card").forEach((c) => c.addEventListener("click", () => {
    $$("#hubRevStyleGrid .style-card").forEach((x) => x.classList.remove("active"));
    c.classList.add("active");
    state.hubRevStyle = c.dataset.style;
  }));

  $("#hubRevSourceSelect").addEventListener("change", (e) => {
    const opt = e.target.selectedOptions[0];
    if (opt && opt.value) {
      $("#hubRevFolderPath").value = opt.value;
      if (!$("#hubRevGameName").value.trim() && opt.dataset.label) {
        $("#hubRevGameName").value = opt.dataset.label.replace(/（内置）|自动截屏目录/g, "").trim();
      }
    }
  });

  $("#btnHubRevBrowse").addEventListener("click", async () => {
    const btn = $("#btnHubRevBrowse");
    btn.disabled = true;
    btn.textContent = "等待选择...";
    try {
      const res = await api("/api/sources/browse", { method: "POST" });
      if (res.ok && res.path) {
        $("#hubRevFolderPath").value = res.path;
        if (!$("#hubRevGameName").value.trim()) {
          const parts = res.path.replace(/[/\\]+$/, "").split(/[/\\]/);
          $("#hubRevGameName").value = parts[parts.length - 1] || "";
        }
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = "📂 浏览文件夹"; }
  });

  $("#btnHubGenReview").addEventListener("click", async () => {
    const btn = $("#btnHubGenReview");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交中...";
    try {
      let res;
      if (state.hubRevMode === "folder") {
        const folder = $("#hubRevFolderPath").value.trim();
        if (!folder) throw new Error("请先选择一个本地截图/录像文件夹");
        res = await api("/api/reviews/generate-from-folder?async_mode=true", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            folder_path: folder,
            game_name: $("#hubRevGameName").value.trim(),
            style: state.hubRevStyle,
            custom_prompt: $("#hubRevCustomPrompt").value.trim(),
            include_videos: $("#hubRevIncludeVideos").checked,
            deep_scan: $("#hubRevDeepScan").checked,
            include_web_reviews: $("#hubRevIncludeWeb").checked,
          }),
        });
      } else {
        const gid = Number($("#hubRevGameSelect").value);
        if (!gid) throw new Error("请先选择一款游戏，或切换到「直接基于自定义截图目录」模式");
        res = await api(`/api/games/${gid}/review?async_mode=true`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            style: state.hubRevStyle,
            custom_prompt: $("#hubRevCustomPrompt").value.trim(),
            include_images: $("#hubRevGameImages").checked,
            deep_scan: $("#hubRevGameImages").checked && $("#hubRevDeepScan").checked,
            include_web_reviews: $("#hubRevIncludeWeb").checked,
          }),
        });
      }
      if (res && res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("AI 评测撰写已转入后台，完成后将自动刷新文集");
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  // Review Generator (inside Game Detail)
  $$("#reviewStyleGrid .style-card").forEach((c) => c.addEventListener("click", () => {
    $$("#reviewStyleGrid .style-card").forEach((x) => x.classList.remove("active"));
    c.classList.add("active");
    state.reviewStyle = c.dataset.style;
  }));

  $("#revIncludeImages").addEventListener("change", () => {
    const on = $("#revIncludeImages").checked;
    $("#revDeepScan").disabled = !on;
    if (!on) $("#revDeepScan").checked = false;
  });

  $("#btnGenReview").addEventListener("click", async () => {
    const btn = $("#btnGenReview");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交中...";
    try {
      const res = await api(`/api/games/${state.activeGameId}/review?async_mode=true`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          style: state.reviewStyle,
          custom_prompt: $("#revCustomPrompt").value.trim(),
          include_images: $("#revIncludeImages").checked,
          deep_scan: $("#revIncludeImages").checked && $("#revDeepScan").checked,
          include_web_reviews: $("#revIncludeWeb").checked,
        }),
      });
      if (res && res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("AI 评测撰写已转入后台，完成后自动显示");
      }
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  // Note Editor & Custom Confirm Modal
  $("#btnSaveSessionNote").addEventListener("click", saveSessionNoteModal);
  $("#noteTextarea").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveSessionNoteModal();
    }
  });
  $("#confirmOkBtn").addEventListener("click", () => _finishConfirm(true));
  $("#confirmCancelBtn").addEventListener("click", () => _finishConfirm(false));
  $("#confirmCloseBtn").addEventListener("click", () => _finishConfirm(false));
  $("#confirmModal").addEventListener("click", (e) => {
    if (e.target === $("#confirmModal")) _finishConfirm(false);
  });

  // Ensure only one video plays at a time across the entire page (inline players + theater modal)
  document.addEventListener("play", (e) => {
    const cur = e.target;
    if (!(cur instanceof HTMLVideoElement)) return;
    const isHover = cur.classList.contains("hover-vid");
    document.querySelectorAll("video").forEach((v) => {
      if (v === cur || v.paused) return;
      // Real video playback pauses every other video; hover preview only pauses other hover previews
      if (!isHover || v.classList.contains("hover-vid")) {
        try { v.pause(); } catch { }
      }
    });
  }, true);

  // Responsive filmstrip nav recalculation on resize (wheel listener is scoped per .filmstrip in refreshAllFilmstrips)
  let _resizeFilmstripRaf = 0;
  window.addEventListener("resize", () => {
    if (_resizeFilmstripRaf) return;
    _resizeFilmstripRaf = requestAnimationFrame(() => {
      _resizeFilmstripRaf = 0;
      refreshAllFilmstrips(document);
    });
  }, { passive: true });

  // Lightbox actions & universal Escape / keyboard navigation
  $("#lbPrev").addEventListener("click", () => stepLightbox(-1));
  $("#lbNext").addEventListener("click", () => stepLightbox(1));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if ($("#confirmModal").classList.contains("open")) { _finishConfirm(false); return; }
      for (let i = _modalStack.length - 1; i >= 0; i--) {
        const mid = _modalStack[i];
        const mEl = document.getElementById(mid);
        if (mEl && mEl.classList.contains("open")) {
          closeModal(mid);
          return;
        }
      }
      const openBackdrop = $$(".modal-backdrop.open").pop();
      if (openBackdrop) {
        if (openBackdrop.id) closeModal(openBackdrop.id);
        else openBackdrop.classList.remove("open");
      }
      return;
    }
    if (!$("#lightboxModal").classList.contains("open")) return;
    if (document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "TEXTAREA")) return;
    if (e.key === "ArrowLeft") stepLightbox(-1);
    else if (e.key === "ArrowRight") stepLightbox(1);
  });

  $("#lbSaveCap").addEventListener("click", async () => {
    if (!state.lightboxShot) return;
    try {
      const updated = await api(`/api/screenshots/${state.lightboxShot.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption: $("#lbCaption").value.trim() }),
      });
      state.lightboxShot = updated;
      state.shotMap[updated.id] = updated;
      if (state.lightboxIdx >= 0 && state.lightboxList[state.lightboxIdx]) state.lightboxList[state.lightboxIdx] = updated;
      toast("截图备注已保存");
    } catch (e) { toast(e.message, true); }
  });

  $("#lbSetCover").addEventListener("click", async () => {
    if (!state.lightboxShot || !state.lightboxShot.game_id) return;
    try {
      const covRes = await api(`/api/games/${state.lightboxShot.game_id}/cover/from-shot/${state.lightboxShot.id}`, {
        method: "POST",
      });
      if (covRes && covRes.game) syncCachedGame(covRes.game);
      toast("已将此截图设为游戏封面！");
      if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
      else if (state.activeView === "games") loadGames();
      else loadDashboard();
    } catch (e) { toast(e.message, true); }
  });

  $("#lbToggleHL").addEventListener("click", async () => {
    if (!state.lightboxShot) return;
    try {
      const updated = await api(`/api/screenshots/${state.lightboxShot.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_highlight: !state.lightboxShot.is_highlight }),
      });
      state.lightboxShot = updated;
      state.shotMap[updated.id] = updated;
      if (state.lightboxIdx >= 0 && state.lightboxList[state.lightboxIdx]) state.lightboxList[state.lightboxIdx] = updated;
      $("#lbToggleHL").textContent = updated.is_highlight ? "★ 取消高光" : "☆ 标为高光";
      toast(updated.is_highlight ? "已标为高光瞬间" : "已取消高光标记");
      if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
      else if (state.activeView === "dashboard") loadDashboard();
    } catch (e) { toast(e.message, true); }
  });

  $("#lbDelete").addEventListener("click", async () => {
    if (!state.lightboxShot) return;
    const ok = await showConfirm("确定删除这张截图吗？（历史目录原图不会被删，仅移除索引）", {
      title: "删除截图",
      okText: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/screenshots/${state.lightboxShot.id}`, { method: "DELETE" });
      closeModal("lightboxModal");
      toast("截图已删除");
      if (state.activeView === "game-detail" && state.activeGameId) openGameDetail(state.activeGameId);
      else loadDashboard();
    } catch (e) { toast(e.message, true); }
  });

  // Recap collapsible screenshot sources panel (default collapsed)
  const toggleRecapSources = () => {
    state.recapSourcesExpanded = !state.recapSourcesExpanded;
    const panel = $("#recapSourcesPanel");
    const tBtn = $("#btnToggleRecapSources");
    if (panel) panel.classList.toggle("collapsed", !state.recapSourcesExpanded);
    if (tBtn) tBtn.textContent = state.recapSourcesExpanded ? "收起列表" : "展开管理";
  };
  if ($("#recapSourcesHead")) $("#recapSourcesHead").addEventListener("click", toggleRecapSources);
  if ($("#btnToggleRecapSources")) $("#btnToggleRecapSources").addEventListener("click", toggleRecapSources);

  // Replay Strip Period Controls
  $$("#periodPills .pill").forEach((p) => p.addEventListener("click", () => {
    $$("#periodPills .pill").forEach((x) => x.classList.remove("active"));
    p.classList.add("active");
    state.recapPeriod = p.dataset.period;
    $("#customDatesBox").style.display = state.recapPeriod === "custom" ? "flex" : "none";
    if (state.recapPeriod !== "custom") loadRecap();
  }));

  $("#btnApplyCustom").addEventListener("click", () => {
    state.recapStart = $("#recapStart").value;
    state.recapEnd = $("#recapEnd").value;
    if (!state.recapStart || !state.recapEnd) return toast("请选择起止日期", true);
    loadRecap();
  });

  if ($("#recapQuoteInput")) {
    $("#recapQuoteInput").addEventListener("input", () => {
      if (window.renderRecapStudio) return; // Handled directly by recap_studio.js with userEdited guard
      if (state.recapData && $("#replayStripStage")) renderReplayStrip(state.recapData);
    });
  }

  if ($("#btnGenRecapAI")) $("#btnGenRecapAI").addEventListener("click", async () => {
    const btn = $("#btnGenRecapAI");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交中...";
    try {
      const tone = window.getRecapTone ? window.getRecapTone() : "warm";
      const res = await api("/api/recap/ai-quote?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period_type: state.recapPeriod,
          start_date: state.recapStart || null,
          end_date: state.recapEnd || null,
          source_ids: getEnabledSourceIds(),
          tone,
        }),
      });
      if (res && res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) toast("AI 阶段总结与金句已转入后台生成，完成后自动缓存并更新");
      }
    } catch (e) {
      toast(e.message, true);
    }
    finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  if ($("#btnClearRecapAI")) $("#btnClearRecapAI").addEventListener("click", async () => {
    if (window.rsClearCurrentAi) { window.rsClearCurrentAi(); return; }
    const ok = await showConfirm("确定清空当前时间段的 AI 金句与阶段总结缓存吗？", {
      title: "清空 AI 阶段总结缓存",
      okText: "确认清空",
      danger: false,
    });
    if (!ok) return;
    try {
      await api("/api/recap/ai-cache/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period_type: state.recapPeriod,
          start_date: state.recapStart || null,
          end_date: state.recapEnd || null,
          source_ids: getEnabledSourceIds(),
          tone: window.getRecapTone ? window.getRecapTone() : "warm",
        }),
      });
      if (state.recapData) state.recapData.cached_ai = null;
      applyRecapAiCacheUI(null, state.recapData && state.recapData.default_quote);
      if (state.recapData && window.renderRecapStudio) window.renderRecapStudio(state.recapData);
      toast("已清空当前时间段的 AI 总结缓存");
    } catch (e) { toast(e.message, true); }
  });

  if ($("#btnExportPoster")) $("#btnExportPoster").addEventListener("click", async () => {
    if (window.exportStyledRecapPoster) {
      await window.exportStyledRecapPoster();
      return;
    }
    const btn = $("#btnExportPoster");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "渲染高清长图中...";
    try {
      const res = await api("/api/recap/export-poster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period_type: state.recapPeriod,
          start_date: state.recapStart || null,
          end_date: state.recapEnd || null,
          source_ids: getEnabledSourceIds(),
          ai_quote: $("#recapQuoteInput").value.trim(),
          ai_summary: state.recapAiSummary || "",
        }),
      });
      toast("高清回顾长图已导出！");
      if (window.gcRecordEvent) window.gcRecordEvent("exports", 1);
      window.open(res.poster_url, "_blank");
      loadRecap();
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  // Settings
  $("#btnUploadAvatar").addEventListener("click", () => $("#setAvatarFile").click());
  $("#setAvatarFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    try {
      const res = await api("/api/settings/avatar", { method: "POST", body: fd });
      state.settings.user_avatar = res.user_avatar;
      syncBrandAvatar(res.user_avatar);
      toast("头像已更新！");
    } catch (err) { toast(err.message, true); }
    finally { e.target.value = ""; }
  });

  // Provider switching is handled universally by web/model_picker.js for all 13 LLM providers.

  const _markSettingsDirty = (dirty, savedDone = false) => {
    _setSettingsDirtyState(dirty);
    const hint = $("#settingsDirtyHint");
    if (!dirty && savedDone && hint) {
      hint.textContent = "✓ 全部设置已同步保存（特效开关切换即自动生效）";
    }
  };

  // Settings: Custom Storage Folders
  $("#btnBrowseShotsDir").addEventListener("click", async () => {
    try {
      const res = await api("/api/sources/browse", { method: "POST" });
      if (res.ok && res.path) {
        $("#setCustomShotsDir").value = res.path;
        _markSettingsDirty(true);
      }
    } catch (e) { toast(e.message, true); }
  });
  $("#btnBrowseExportsDir").addEventListener("click", async () => {
    try {
      const res = await api("/api/sources/browse", { method: "POST" });
      if (res.ok && res.path) {
        $("#setCustomExportsDir").value = res.path;
        _markSettingsDirty(true);
      }
    } catch (e) { toast(e.message, true); }
  });
  $("#btnOpenShotsDir").addEventListener("click", () => api("/api/settings/open-folder?kind=screenshots", { method: "POST" }).catch((e) => toast(e.message, true)));
  $("#btnOpenExportsDir").addEventListener("click", () => api("/api/settings/open-folder?kind=exports", { method: "POST" }).catch((e) => toast(e.message, true)));

  const settingsViewEl = $("#view-settings");
  const _isInstantOrNonSavedSetting = (el) => Boolean(
    !el
    || el.closest("#settingsFxPanel")
    || el.id === "setUpdateAutoCheck"
    || el.id === "updReleaseSelect"
    || el.id === "setVoicePackZipInput"
    || el.id === "setAvatarFile"
  );
  if (settingsViewEl) {
    settingsViewEl.addEventListener("input", (ev) => {
      if (!_isInstantOrNonSavedSetting(ev.target)) _markSettingsDirty(true);
    });
    settingsViewEl.addEventListener("change", (ev) => {
      if (!_isInstantOrNonSavedSetting(ev.target)) _markSettingsDirty(true);
    });
  }
  const rinneToggleEl = $("#setRinneEnabled");
  if (rinneToggleEl) {
    rinneToggleEl.addEventListener("change", () => {
      if (state.settings) state.settings.rinne_enabled = Boolean(rinneToggleEl.checked);
    });
  }

  $("#btnSaveSettings").addEventListener("click", async () => {
    const btn = $("#btnSaveSettings");
    if (btn && btn.disabled) return;
    const oldTxt = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "保存中..."; }
    try {
      state.settings = await api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(collectSettingsPatch()),
      });
      if ($("#sbAutoSumToggle")) $("#sbAutoSumToggle").checked = Boolean(state.settings.auto_summarize_on_exit ?? true);
      if (window.applyAnimeFxConfig) window.applyAnimeFxConfig(state.settings);
      if (state.games && state.games.length) {
        renderDashboardOverview();
        renderGamesGrid();
      }
      if (state.dashSessions && state.dashSessions.length) renderDashboardSessions();
      _markSettingsDirty(false, true);
      if (typeof window.gcRefreshOnboardingAiState === "function") window.gcRefreshOnboardingAiState();
      if (typeof window.gcRefreshRinneChatModel === "function") window.gcRefreshRinneChatModel();
      toast("全部设置已保存生效！");
      pollStatus(true);
    } catch (e) { toast(e.message, true); }
    finally { if (btn) { btn.disabled = false; btn.textContent = oldTxt; } }
  });

  window.openRinneChatModelSettings = () => {
    switchView("settings", { fromNavClick: true });
    setTimeout(() => {
      const row = $("#settingsChatAiRow") || $("#setChatModel");
      if (row && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      const inp = $("#setChatModel");
      if (inp) setTimeout(() => inp.focus(), 220);
    }, 120);
  };

  async function _runAiConnTest(tier = "vision") {
    const out = $("#aiTestResult");
    const label = tier === "writer" ? "写作模型" : (tier === "chat" ? "实时聊天模型" : "主/视觉模型");
    out.style.color = "var(--text-muted)";
    out.textContent = `正在测试${label}连接...`;
    try {
      const res = await api(`/api/settings/test-ai?tier=${tier}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(collectSettingsPatch()),
      });
      if (res.ok) {
        out.style.color = "var(--accent)";
        out.textContent = `✓ ${label}连接成功（${res.provider} / ${res.model} · ${res.latency_ms}ms · 回复：${res.reply}）`;
        toast(`${label}连通测试通过！`);
      } else {
        out.style.color = "#ef4444";
        out.textContent = `✗ ${label}失败：${res.error}`;
      }
    } catch (e) {
      out.style.color = "#ef4444";
      out.textContent = `✗ ${label}异常：${e.message}`;
    }
  }
  $("#btnTestAi").addEventListener("click", () => _runAiConnTest("vision"));
  if ($("#btnTestWriterAi")) $("#btnTestWriterAi").addEventListener("click", () => _runAiConnTest("writer"));
  if ($("#btnTestChatAi")) $("#btnTestChatAi").addEventListener("click", () => _runAiConnTest("chat"));

  // Non-Fullscreen Unmatched Emulator Quick Manual Bind Banner
  $("#btnEmuBindStart").addEventListener("click", async () => {
    const emu = state.unmatchedEmuCurrent;
    const rawVal = ($("#emuBindSelect").value || "").trim();
    if (!emu || !rawVal) return toast("请先选择一款要记录的游戏", true);
    const [gidStr, eidStr] = rawVal.split(":");
    const gid = Number(gidStr || 0);
    const eid = eidStr ? Number(eidStr) : null;
    if (!gid) return;
    await window.startManualTrack(gid, eid, emu.hwnd);
    $("#emuBindBanner").style.display = "none";
  });
  $("#btnEmuBindDismiss").addEventListener("click", () => {
    if (state.unmatchedEmuCurrent) state.unmatchedEmuDismissedHwnd = state.unmatchedEmuCurrent.hwnd;
    $("#emuBindBanner").style.display = "none";
  });

  // Add New Edition Modal inside Game Detail
  $("#btnAddEdition").addEventListener("click", () => {
    if (!state.activeGameId) return;
    $("#aeGameId").value = String(state.activeGameId);
    $("#aeLabel").value = "";
    $("#aePlatform").value = "模拟器";
    $("#aeSubPlatform").value = "";
    $("#aeStatus").value = "playing";
    $("#aeHours").value = "0";
    $("#aeEmulator").value = "";
    $("#aeNote").value = "";
    openModal("addEditionModal");
  });
  $("#btnSaveNewEdition").addEventListener("click", async () => {
    const gid = Number($("#aeGameId").value || 0);
    const lbl = ($("#aeLabel").value || "").trim();
    if (!gid || !lbl) return toast("请填写版本名称", true);
    try {
      const res = await api(`/api/games/${gid}/editions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          edition_label: lbl,
          platform: $("#aePlatform").value || "模拟器",
          sub_platform: $("#aeSubPlatform").value || "",
          emulator_name: ($("#aeEmulator").value || "").trim(),
          status: $("#aeStatus").value || "playing",
          playtime_seconds: Math.max(0, Math.round(Number($("#aeHours").value || 0) * 3600)),
          progress_note: ($("#aeNote").value || "").trim(),
        }),
      });
      if (res && res.game) syncCachedGame(res.game);
      closeModal("addEditionModal");
      toast(`已添加版本「${lbl}」！`);
      openGameDetail(gid);
    } catch (e) { toast(e.message, true); }
  });

  // Emulator Library Scanner Modal
  function renderEmuRootsList() {
    const box = $("#emuRootsList");
    if (!box) return;
    if (!state.emuRoots.length) {
      box.innerHTML = `<div class="muted">暂未配置模拟器目录，请在下方添加（如天马 G 目录或桌面模拟器快捷方式目录）。</div>`;
      return;
    }
    box.innerHTML = state.emuRoots.map((r, i) => `
      <div class="emu-root-item">
        <span class="badge badge-cyan">${/pegasus|天马/i.test(r) ? "天马 G 前端" : "模拟器目录"}</span>
        <span class="emu-root-path" title="${esc(r)}">${esc(r)}</span>
        <button type="button" class="btn btn-sm btn-danger" onclick="removeEmuRoot(${i})">移除</button>
      </div>
    `).join("");
  }

  window.removeEmuRoot = async (idx) => {
    state.emuRoots.splice(idx, 1);
    renderEmuRootsList();
    try {
      await api("/api/emulators/roots", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roots: state.emuRoots }),
      });
    } catch { }
  };

  async function openEmuScanModal() {
    openModal("emuScanModal");
    try {
      const res = await api("/api/emulators/roots");
      state.emuRoots = res.roots || [];
      renderEmuRootsList();
      const pegList = res.pegasus_installs || [];
      const pegHint = pegList.length
        ? ` · 已检测到天马启动器：${pegList[0].exe || pegList[0].root}`
        : "";
      $("#emuScanCatSummary").textContent = (res.catalog_count
        ? `当前已建索引：天马 ROM 图鉴共 ${res.catalog_count.toLocaleString()} 款去重 ROM（更新于 ${res.catalog_updated_at || "刚刚"}）`
        : "首次扫描时将自动构建天马 G 完整 ROM 图鉴索引，之后秒开秒搜。") + pegHint;
    } catch (e) { toast(e.message, true); }
  }

  $("#btnOpenEmuScan").addEventListener("click", openEmuScanModal);
  const _btnLinkPegasus = $("#btnLinkPegasusLauncher");
  if (_btnLinkPegasus) {
    _btnLinkPegasus.addEventListener("click", async () => {
      const oldTxt = _btnLinkPegasus.textContent;
      _btnLinkPegasus.disabled = true;
      _btnLinkPegasus.textContent = "关联扫描中...";
      try {
        const res = await api("/api/emulators/link-pegasus", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefer_pegasus_default: false }),
        });
        toast(res.summary_text || `已完成天马启动器关联（共 ${res.total_pegasus_ready || 0} 款游戏就绪）`);
        if (typeof loadGames === "function") await loadGames();
        if (state.activeGameId && typeof window.refreshDetailLaunchButtons === "function") {
          window.refreshDetailLaunchButtons(state.activeGameId);
        }
        await openEmuScanModal();
      } catch (e) {
        toast("关联天马启动器失败：" + e.message, true);
      } finally {
        _btnLinkPegasus.disabled = false;
        _btnLinkPegasus.textContent = oldTxt;
      }
    });
  }
  $("#btnEmuBrowseRoot").addEventListener("click", async () => {
    try {
      const res = await api("/api/sources/browse", { method: "POST" });
      if (res.ok && res.path) $("#emuNewRootInput").value = res.path;
    } catch (e) { toast(e.message, true); }
  });
  $("#btnEmuAddRoot").addEventListener("click", async () => {
    const val = ($("#emuNewRootInput").value || "").trim().replace(/^"|"$/g, "");
    if (!val) return toast("请输入或浏览选择一个目录路径", true);
    if (!state.emuRoots.some((x) => x.toLowerCase() === val.toLowerCase())) {
      state.emuRoots.push(val);
    }
    $("#emuNewRootInput").value = "";
    renderEmuRootsList();
    try {
      await api("/api/emulators/roots", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roots: state.emuRoots }),
      });
      toast("已添加模拟器目录");
    } catch (e) { toast(e.message, true); }
  });
  $("#btnRunEmuScan").addEventListener("click", async () => {
    if (!state.emuRoots.length) return toast("请至少添加一个模拟器目录", true);
    const useAi = Boolean($("#emuScanUseAi") && $("#emuScanUseAi").checked);
    try {
      const res = await api("/api/emulators/scan?async_mode=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roots: state.emuRoots, use_ai: useAi, workers: 8 }),
      });
      closeModal("emuScanModal");
      if (res.async && res.task) {
        if (attachSubmittedTask(res.task, true)) {
          toast(useAi ? "已开始后台 AI 智能扫描模拟器库与图鉴，可在右下角查看进度或撤销" : "已开始后台扫描模拟器游戏库与图鉴，可在右下角查看进度");
        }
      }
    } catch (e) { toast(e.message, true); }
  });

  // Pegasus G Full ROM Catalog Browser Modal
  let _emuCatReqSeq = 0;
  async function loadEmuCatalogPage() {
    const grid = $("#emuCatGrid");
    if (!grid) return;
    const reqSeq = ++_emuCatReqSeq;
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">正在加载图鉴...</div>`;
    try {
      const params = new URLSearchParams({
        sub_platform: state.emuCatSub || "",
        q: ($("#emuCatSearch").value || "").trim(),
        only_played: $("#emuCatOnlyPlayed").checked ? "true" : "false",
        page: String(state.emuCatPage),
        page_size: String(state.emuCatPageSize || 48),
      });
      const res = await api(`/api/emulators/catalog?${params.toString()}`);
      if (reqSeq !== _emuCatReqSeq) return;
      const subs = res.sub_platforms || [];
      $("#emuCatInfo").textContent = res.catalog_total
        ? `共 ${res.total.toLocaleString()} / ${res.catalog_total.toLocaleString()} 款`
        : "图鉴为空，请先点「扫描模拟器库」建立天马 G 索引";
      $("#emuCatSubBar").innerHTML = [
        `<button type="button" class="emu-sub-pill ${!state.emuCatSub ? "active" : ""}" onclick="selectEmuCatSub('')">全部平台 <span class="sub-cnt">${res.catalog_total || 0}</span></button>`,
        ...subs.map((s) => `<button type="button" class="emu-sub-pill ${state.emuCatSub === s.sub_platform ? "active" : ""}" onclick="selectEmuCatSub('${escJsStr(s.sub_platform)}')">${esc(s.sub_platform)} <span class="sub-cnt">${s.count}</span></button>`),
      ].join("");

      state.emuCatTotalPages = Math.max(1, Math.ceil((res.total || 0) / (res.page_size || 48)));
      $("#emuCatPageLbl").textContent = `第 ${state.emuCatPage} / ${state.emuCatTotalPages} 页`;
      $("#emuCatPrev").disabled = state.emuCatPage <= 1;
      $("#emuCatNext").disabled = state.emuCatPage >= state.emuCatTotalPages;

      const items = res.items || [];
      if (!items.length) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${res.catalog_total ? "没有匹配该条件的 ROM" : "尚未建立天马 G 图鉴索引，请先点击「🕹 扫描模拟器库」一键生成！"}</div>`;
        return;
      }
      grid.innerHTML = items.map((it) => {
        const covHtml = it.cover_local_path
          ? `<img src="/api/emulators/catalog-cover?path=${encodeURIComponent(it.cover_local_path)}" loading="lazy" decoding="async" alt="" />`
          : `<div class="game-cover-fallback" style="font-size:20px">${esc((it.title || "?").slice(0, 2))}</div>`;
        const actTag = it.playtime_seconds > 0
          ? `<span class="badge badge-green" style="position:absolute;top:6px;right:6px">${fmtHours(it.playtime_seconds)}h</span>`
          : (it.save_path ? `<span class="badge badge-cyan" style="position:absolute;top:6px;right:6px">💾 存档</span>` : "");
        return `
          <div class="emu-cat-card">
            <div class="emu-cat-cover">
              ${covHtml}
              <span class="badge" style="position:absolute;top:6px;left:6px;background:rgba(5,12,8,0.86);color:#f8fafc">${esc(it.sub_platform)}</span>
              ${actTag}
            </div>
            <div class="emu-cat-body">
              <div class="emu-cat-title" title="${esc(it.raw_title || it.title)}">${esc(it.title)}</div>
              <div class="emu-cat-meta" title="${esc(it.edition_label)}">${esc(it.edition_label || it.sub_platform)}</div>
              <button type="button" class="btn btn-sm ${it.in_library ? "btn-ghost" : "btn-accent"}" style="margin-top:auto"
                ${it.in_library ? "disabled" : ""} onclick="importOneCatalogItem('${escJsStr(it.id)}', this)">
                ${it.in_library ? "✓ 已在游戏库" : "+ 加入游戏库"}
              </button>
            </div>
          </div>
        `;
      }).join("");
    } catch (e) {
      if (reqSeq !== _emuCatReqSeq) return;
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">加载失败：${esc(e.message)}</div>`;
    }
  }

  window.selectEmuCatSub = (sp) => {
    state.emuCatSub = sp || "";
    state.emuCatPage = 1;
    loadEmuCatalogPage();
  };

  window.importOneCatalogItem = async (cid, btn) => {
    if (btn) { btn.disabled = true; btn.textContent = "加入中..."; }
    try {
      const res = await api("/api/emulators/catalog/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ catalog_ids: [cid] }),
      });
      if (btn) { btn.className = "btn btn-sm btn-ghost"; btn.textContent = "✓ 已在游戏库"; }
      toast(res.created_games ? "已加入游戏库（含本地封面）！" : "已作为独立版本聚合进已有游戏！");
      if (state.activeView === "games") loadGames();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = "+ 加入游戏库"; }
      toast(e.message, true);
    }
  };

  function openEmuCatalogModal() {
    state.emuCatPage = 1;
    openModal("emuCatalogModal");
    loadEmuCatalogPage();
  }
  $("#btnOpenEmuCatalog").addEventListener("click", openEmuCatalogModal);
  $("#btnJumpEmuCatalog").addEventListener("click", () => { closeModal("emuScanModal"); openEmuCatalogModal(); });
  $("#emuCatSearch").addEventListener("input", () => {
    if (state.emuCatSearchTimer) clearTimeout(state.emuCatSearchTimer);
    state.emuCatSearchTimer = setTimeout(() => { state.emuCatPage = 1; loadEmuCatalogPage(); }, 220);
  });
  $("#emuCatOnlyPlayed").addEventListener("change", () => { state.emuCatPage = 1; loadEmuCatalogPage(); });
  $("#emuCatPrev").addEventListener("click", () => { if (state.emuCatPage > 1) { state.emuCatPage -= 1; loadEmuCatalogPage(); } });
  $("#emuCatNext").addEventListener("click", () => { if (state.emuCatPage < state.emuCatTotalPages) { state.emuCatPage += 1; loadEmuCatalogPage(); } });
  if ($("#emuCatPageSize")) $("#emuCatPageSize").addEventListener("change", (e) => { state.emuCatPageSize = Math.max(12, Number(e.target.value || 48)); state.emuCatPage = 1; loadEmuCatalogPage(); });

  // Collapsible Review Composer & Expand/Collapse All Reviews
  const toggleHubComposer = () => {
    state._hubComposerTouched = true;
    state.hubComposerCollapsed = !state.hubComposerCollapsed;
    const comp = $("#hubReviewComposer");
    const cBtn = $("#btnToggleHubComposer");
    if (comp) comp.classList.toggle("collapsed", state.hubComposerCollapsed);
    if (cBtn) cBtn.textContent = state.hubComposerCollapsed ? "+ 展开写新评测" : "收起创作面板";
  };
  if ($("#hubReviewComposerHead")) $("#hubReviewComposerHead").addEventListener("click", toggleHubComposer);
  if ($("#btnToggleHubComposer")) $("#btnToggleHubComposer").addEventListener("click", toggleHubComposer);
  if ($("#reviewsSearch")) {
    const _debRevSearch = debounce(renderFilteredAllReviews, 140);
    $("#reviewsSearch").addEventListener("input", (e) => {
      if (!e.target.value) renderFilteredAllReviews();
      else _debRevSearch();
    });
  }
  if ($("#btnExpandAllReviews")) {
    $("#btnExpandAllReviews").addEventListener("click", () => {
      for (const r of state.allReviewsCache || []) state.reviewExpandedMap[r.id] = true;
      renderFilteredAllReviews();
    });
  }
  if ($("#btnCollapseAllReviews")) {
    $("#btnCollapseAllReviews").addEventListener("click", () => {
      for (const r of state.allReviewsCache || []) state.reviewExpandedMap[r.id] = false;
      renderFilteredAllReviews();
    });
  }
  if ($("#chkSelectAllReviews")) {
    $("#chkSelectAllReviews").addEventListener("change", (e) => {
      const checked = Boolean(e.target.checked);
      const list = getFilteredReviewsList();
      for (const r of list) {
        if (checked) state.reviewSelectedIds.add(r.id);
        else state.reviewSelectedIds.delete(r.id);
      }
      renderFilteredAllReviews();
    });
  }
  if ($("#btnBatchDeleteReviews")) {
    $("#btnBatchDeleteReviews").addEventListener("click", async () => {
      const ids = [...state.reviewSelectedIds];
      if (!ids.length) return;
      const ok = await showConfirm(
        `确定永久删除选中的 ${ids.length} 篇评测吗？此操作不可撤销。`,
        { title: "批量删除评测", okText: `确认删除 (${ids.length})`, danger: true }
      );
      if (!ok) return;
      try {
        const res = await api("/api/reviews/batch-delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids }),
        });
        for (const id of ids) {
          state.reviewSelectedIds.delete(id);
          delete state.reviewExpandedMap[id];
        }
        toast(`已批量删除 ${res.deleted || ids.length} 篇评测`);
        await loadAllReviews();
      } catch (e) {
        toast("批量删除失败：" + e.message, true);
      }
    });
  }

  // Theme Studio Modal (Craft Native Themes + Grouped Legacy Presets + Custom Colors + Wallpaper)
  function _renderCraftPreviewHtml(p) {
    if (p.id === "ambient-console") {
      return `
        <div class="theme-craft-preview" style="background-color:#090a0d;background-image:radial-gradient(ellipse 85% 110% at 18% 20%, rgba(108,180,255,0.40) 0%, #0d1018 58%, #090a0d 100%);border-color:rgba(108,180,255,0.34)">
          <div class="tcp-bar">
            <span class="tcp-pill" style="background:rgba(255,255,255,0.14);color:#f5f7fb">AMBIENT</span>
          </div>
          <div class="tcp-mock">
            <div class="tcp-cover" style="background:linear-gradient(145deg,#3b82f6,#1d3557);box-shadow:0 6px 14px rgba(108,180,255,0.35)"></div>
            <div class="tcp-lines">
              <div class="tcp-line" style="background:#f5f7fb"></div>
              <div class="tcp-line short" style="background:#98a2b3"></div>
            </div>
            <div class="tcp-stamp" style="background:rgba(255,255,255,0.14);color:#f5f7fb">96</div>
          </div>
        </div>`;
    }
    if (p.id === "curator-archive") {
      return `
        <div class="theme-craft-preview" style="background-color:#15120f;background-image:radial-gradient(ellipse 75% 90% at 16% 18%, rgba(216,169,98,0.26) 0%, #15120f 68%);border-color:rgba(216,169,98,0.38)">
          <div class="tcp-bar">
            <span class="tcp-pill" style="background:rgba(216,169,98,0.18);color:#e6be78">ARCHIVE</span>
          </div>
          <div class="tcp-mock">
            <div class="tcp-cover" style="background:linear-gradient(145deg,#7d5a34,#2b1f14);border:1px solid rgba(216,169,98,0.45)"></div>
            <div class="tcp-lines">
              <div class="tcp-line" style="background:#f0e9df"></div>
              <div class="tcp-line short" style="background:#a69c8e"></div>
            </div>
            <div class="tcp-stamp" style="background:rgba(216,169,98,0.22);color:#e6be78;border:1px solid rgba(216,169,98,0.45)">UR</div>
          </div>
        </div>`;
    }
    if (p.id === "editorial-print") {
      return `
        <div class="theme-craft-preview is-sharp" style="background:#fbf8f1;border:1.5px solid #171614;box-shadow:3px 3px 0 rgba(23,22,20,0.12)">
          <div class="tcp-bar">
            <span class="tcp-pill" style="background:#171614;color:#fbf8f1;border-radius:1px">ISSUE 04</span>
          </div>
          <div class="tcp-mock">
            <div class="tcp-cover" style="background:linear-gradient(145deg,#c73b27,#1f4fb8);border-radius:1px;border:1px solid #171614"></div>
            <div class="tcp-lines">
              <div class="tcp-line" style="background:#171614;border-radius:0"></div>
              <div class="tcp-line short" style="background:#565148;border-radius:0"></div>
            </div>
            <div class="tcp-stamp" style="background:#c73b27;color:#fbf8f1;border-radius:1px;transform:rotate(-4deg)">94</div>
          </div>
        </div>`;
    }
    if (p.id === "tactile-hardware") {
      return `
        <div class="theme-craft-preview is-hardware" style="background:#e7e5df;border:1px solid rgba(27,29,32,0.26);box-shadow:inset 0 1px 0 rgba(255,255,255,0.9)">
          <div class="tcp-bar">
            <span class="tcp-pill" style="background:#1a1c1f;color:#e9ece8">OLED</span>
          </div>
          <div class="tcp-mock">
            <div class="tcp-cover" style="background:linear-gradient(180deg,#f5f4f0,#dcdad3);border:1px solid rgba(27,29,32,0.25);box-shadow:0 2px 0 rgba(27,29,32,0.18)"></div>
            <div class="tcp-lines">
              <div class="tcp-line" style="background:#1b1d20"></div>
              <div class="tcp-line short" style="background:#52565e"></div>
            </div>
            <div class="tcp-stamp" style="background:#e54d1a;color:#fff;box-shadow:0 2px 0 #8d2908">A</div>
          </div>
        </div>`;
    }
    return `
      <div class="theme-craft-preview is-sharp" style="background:repeating-linear-gradient(0deg, rgba(78,226,166,0.04) 0px, rgba(78,226,166,0.04) 2px, rgba(0,0,0,0.3) 2px, rgba(0,0,0,0.3) 3px), #0c1417;border:1px solid rgba(78,226,166,0.48)">
        <div class="tcp-bar">
          <span class="tcp-pill" style="background:rgba(78,226,166,0.15);color:#4ee2a6;border:1px solid rgba(78,226,166,0.4)">MEM CARD</span>
        </div>
        <div class="tcp-mock">
          <div class="tcp-cover" style="background:#122328;border:1px solid rgba(78,226,166,0.5);border-radius:1px"></div>
          <div class="tcp-lines">
            <div class="tcp-line" style="background:#4ee2a6;border-radius:0"></div>
            <div class="tcp-line short" style="background:#82a39b;border-radius:0"></div>
          </div>
          <div class="tcp-stamp" style="background:rgba(242,183,73,0.2);color:#f2b749;border:1px solid rgba(242,183,73,0.5);border-radius:1px">OK</div>
        </div>
      </div>`;
  }

  function renderThemePresetCards() {
    const grid = $("#themePresetGrid");
    if (!grid) return;
    const curId = state.themeDraft.ui_theme || "aizome-ukiyoe";
    const renderCraftCard = (p) => `
      <button type="button" class="theme-swatch-card is-craft ${p.craftHero ? "is-craft-hero" : ""} ${curId === p.id ? "active" : ""}" onclick="pickThemePreset('${p.id}')">
        ${_renderCraftPreviewHtml(p)}
        <div class="theme-craft-meta">
          <div class="theme-swatch-name">${esc(p.name)}</div>
          <div class="theme-swatch-desc">${esc(p.desc)}</div>
        </div>
      </button>
    `;
    const renderLegacyCard = (p) => {
      const hasArt = Boolean(p.bgImage);
      const previewStyle = hasArt
        ? `background-color:${p.bg};background-image:url('${esc(p.bgImage)}');background-size:cover;background-position:center;`
        : `background:${p.grad};`;
      const artBadge = hasArt
        ? `<span class="theme-swatch-art-badge ${p.mode === "light" ? "is-light" : ""}">手绘</span>`
        : "";
      return `
        <button type="button" class="theme-swatch-card ${hasArt ? "is-illustrated" : ""} ${curId === p.id ? "active" : ""}" onclick="pickThemePreset('${p.id}')">
          <div class="theme-swatch-preview ${hasArt ? "has-art" : ""}" style="${previewStyle}">
            ${artBadge}
            <div class="theme-swatch-dots">
              ${p.dots.map((c) => `<span class="theme-swatch-dot" style="background:${c}"></span>`).join("")}
            </div>
          </div>
          <div class="theme-swatch-name">${esc(p.name)}</div>
          <div class="theme-swatch-desc">${esc(p.desc)}</div>
        </button>
      `;
    };
    const craftList = THEME_PRESETS.filter((p) => p.craft);
    const legacyIllustrated = THEME_PRESETS.filter((p) => !p.craft && p.bgImage);
    const legacyClassic = THEME_PRESETS.filter((p) => !p.craft && !p.bgImage);
    const legacyTotal = legacyIllustrated.length + legacyClassic.length;
    const isLegacyActive = THEME_PRESETS.some((p) => !p.craft && p.id === curId);

    grid.innerHTML = `
      ${craftList.length ? `
        <div class="theme-preset-group-label">精选主题</div>
        <div class="theme-craft-grid">${craftList.map(renderCraftCard).join("")}</div>
      ` : ""}
      ${legacyTotal ? `
        <details class="theme-legacy-drawer" ${isLegacyActive ? "open" : ""}>
          <summary>
            <span><span class="theme-legacy-chev">▸</span>经典主题</span>
            <span class="theme-legacy-count">${legacyTotal} 套</span>
          </summary>
          <div class="theme-legacy-body">
            ${legacyIllustrated.length ? `
              <div class="theme-preset-group-label">手绘绘卷</div>
              <div class="theme-illustrated-grid">${legacyIllustrated.map(renderLegacyCard).join("")}</div>
            ` : ""}
            ${legacyClassic.length ? `
              <div class="theme-preset-group-label">经典光影</div>
              <div class="theme-classic-grid">${legacyClassic.map(renderLegacyCard).join("")}</div>
            ` : ""}
          </div>
        </details>
      ` : ""}
    `;
  }

  function updateThemePreviewBadge() {
    const b = $("#thPreviewBadge");
    if (!b) return;
    const tid = state.themeDraft.ui_theme || "aizome-ukiyoe";
    if (tid === "custom") {
      b.textContent = (state.themeDraft.ui_theme_custom || {}).mode === "light" ? "浅色自定义" : "深色自定义";
    } else {
      const p = THEME_PRESETS.find((x) => x.id === tid)
        || THEME_PRESETS.find((x) => x.id === "aizome-ukiyoe")
        || THEME_PRESETS[0];
      b.textContent = p.name;
    }
  }

  window.pickThemePreset = (presetId) => {
    const preset = THEME_PRESETS.find((p) => p.id === presetId)
      || THEME_PRESETS.find((p) => p.id === "aizome-ukiyoe")
      || THEME_PRESETS[0];
    state.themeDraft.ui_theme = preset.id;
    // Sync section 2 color controls to this preset's exact palette so step 1 -> step 2 is seamless!
    state.themeDraft.ui_theme_custom = {
      mode: preset.mode,
      accent: preset.accent,
      cyan: preset.cyan,
      bg: preset.bg,
      card_alpha: 0.84,
    };
    syncThemeModalControls();
    applyThemeConfig(state.themeDraft);
  };

  function syncThemeModalControls() {
    const d = state.themeDraft;
    const preset = d.ui_theme !== "custom" ? THEME_PRESETS.find((p) => p.id === d.ui_theme) : null;
    const c = preset
      ? { mode: preset.mode, accent: preset.accent, cyan: preset.cyan, bg: preset.bg }
      : (d.ui_theme_custom || {});
    const mode = c.mode === "light" ? "light" : "dark";
    const acc = c.accent || "#ff7eb6";
    let bg = c.bg || tintBgForMode(acc, mode);
    if ((mode === "light") !== isLightHex(bg)) {
      bg = tintBgForMode(acc, mode);
    }
    $("#thCustomMode").value = mode;
    $("#thCustomAccent").value = acc;
    $("#thCustomCyan").value = c.cyan || "#7dd3fc";
    $("#thCustomBg").value = bg;
    const opaPct = Math.round(Number(d.ui_theme_bg_opacity ?? 0.28) * 100);
    const blurPx = Math.round(Number(d.ui_theme_bg_blur ?? 4));
    $("#thBgOpacity").value = String(opaPct);
    $("#thBgOpacityVal").textContent = `${opaPct}%`;
    $("#thBgBlur").value = String(blurPx);
    $("#thBgBlurVal").textContent = `${blurPx}px`;
    $("#thBgStatus").textContent = d.ui_theme_bg_image
      ? (preset && preset.craft ? `已保留（精选主题下暂不显示）` : d.ui_theme_bg_image)
      : (preset && preset.bgImage ? "内置手绘背景" : "未使用");
    renderThemePresetCards();
    updateThemePreviewBadge();
  }

  function closeThemeModalRevert() {
    applyThemeConfig(state.settings);
    syncBrandAvatar(state.settings.user_avatar || "");
    closeModal("themeModal");
  }

  function openThemeModal() {
    const savedTheme = state.settings.ui_theme || "aizome-ukiyoe";
    const preset = savedTheme !== "custom" ? THEME_PRESETS.find((p) => p.id === savedTheme) : null;
    const savedCustom = preset
      ? { mode: preset.mode, accent: preset.accent, cyan: preset.cyan, bg: preset.bg, card_alpha: 0.84 }
      : { ...(state.settings.ui_theme_custom || { mode: "dark", accent: "#dfb867", cyan: "#7cb3e8", bg: "#0a1224", card_alpha: 0.84 }) };
    state.themeDraft = {
      ui_theme: savedTheme,
      ui_theme_custom: savedCustom,
      ui_theme_bg_image: state.settings.ui_theme_bg_image || "",
      ui_theme_bg_opacity: state.settings.ui_theme_bg_opacity ?? 0.28,
      ui_theme_bg_blur: state.settings.ui_theme_bg_blur ?? 4,
    };
    syncThemeModalControls();
    openModal("themeModal");
    const mBody = $("#themeModal .modal-body");
    if (mBody) mBody.scrollTop = 0;
  }

  window.openThemeModal = openThemeModal;
  $("#btnOpenThemeModal").addEventListener("click", openThemeModal);
  if ($("#btnCloseThemeX")) $("#btnCloseThemeX").addEventListener("click", closeThemeModalRevert);
  if ($("#btnCancelTheme")) $("#btnCancelTheme").addEventListener("click", closeThemeModalRevert);

  let _themePreviewRaf = 0;
  const _scheduleThemePreviewApply = () => {
    if (_themePreviewRaf) return;
    _themePreviewRaf = requestAnimationFrame(() => {
      _themePreviewRaf = 0;
      applyThemeConfig(state.themeDraft);
    });
  };
  const onCustomColorChange = (changedField) => {
    let mode = $("#thCustomMode").value === "light" ? "light" : "dark";
    const acc = $("#thCustomAccent").value || "#ff7eb6";
    const cya = $("#thCustomCyan").value || "#7dd3fc";
    let bg = $("#thCustomBg").value || tintBgForMode(acc, mode);

    if (changedField === "mode") {
      // Switching Dark <-> Light automatically harmonizes the background color so text never clashes!
      if ((mode === "light") !== isLightHex(bg)) {
        bg = tintBgForMode(acc, mode);
        $("#thCustomBg").value = bg;
      }
    } else if (changedField === "bg") {
      // Picking a light/dark custom background automatically aligns the text mode!
      const bgMode = isLightHex(bg) ? "light" : "dark";
      if (bgMode !== mode) {
        mode = bgMode;
        $("#thCustomMode").value = mode;
      }
    }

    const wasCustom = state.themeDraft.ui_theme === "custom";
    state.themeDraft.ui_theme = "custom";
    state.themeDraft.ui_theme_custom = {
      mode,
      accent: acc,
      cyan: cya,
      bg,
      card_alpha: 0.84,
    };
    if (!wasCustom) {
      renderThemePresetCards();
      const stEl = $("#thBgStatus");
      if (stEl) stEl.textContent = state.themeDraft.ui_theme_bg_image || "未使用";
    }
    updateThemePreviewBadge();
    _scheduleThemePreviewApply();
  };
  $("#thCustomMode").addEventListener("change", () => onCustomColorChange("mode"));
  $("#thCustomAccent").addEventListener("input", () => onCustomColorChange("accent"));
  $("#thCustomCyan").addEventListener("input", () => onCustomColorChange("cyan"));
  $("#thCustomBg").addEventListener("input", () => onCustomColorChange("bg"));

  $("#thBgOpacity").addEventListener("input", () => {
    const pct = Number($("#thBgOpacity").value || 28);
    $("#thBgOpacityVal").textContent = `${pct}%`;
    state.themeDraft.ui_theme_bg_opacity = pct / 100;
    _scheduleThemePreviewApply();
  });
  $("#thBgBlur").addEventListener("input", () => {
    const px = Number($("#thBgBlur").value || 4);
    $("#thBgBlurVal").textContent = `${px}px`;
    state.themeDraft.ui_theme_bg_blur = px;
    _scheduleThemePreviewApply();
  });

  $("#btnUploadThemeBg").addEventListener("click", () => $("#thBgFile").click());
  $("#thBgFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    try {
      const res = await api("/api/settings/theme-bg", { method: "POST", body: fd });
      state.themeDraft.ui_theme_bg_image = res.filename;
      state.settings.ui_theme_bg_image = res.filename;
      const curDraftPreset = THEME_PRESETS.find((p) => p.id === state.themeDraft.ui_theme);
      syncThemeModalControls();
      applyThemeConfig(state.themeDraft);
      toast(curDraftPreset && curDraftPreset.craft ? "壁纸已上传并保留（切回经典或自定义主题时生效）" : "自定义壁纸已上传并实时预览！");
      if (window.gcRecordEvent) window.gcRecordEvent("theme_switches", 1);
    } catch (err) { toast(err.message, true); }
    e.target.value = "";
  });

  $("#btnClearThemeBg").addEventListener("click", async () => {
    try {
      await api("/api/settings/theme-bg", { method: "DELETE" });
      state.themeDraft.ui_theme_bg_image = "";
      state.settings.ui_theme_bg_image = "";
      syncThemeModalControls();
      applyThemeConfig(state.themeDraft);
      toast("已清除背景壁纸");
    } catch (err) { toast(err.message, true); }
  });

  $("#btnResetTheme").addEventListener("click", async () => {
    try {
      if (state.themeDraft.ui_theme_bg_image || state.settings.ui_theme_bg_image) {
        try { await api("/api/settings/theme-bg", { method: "DELETE" }); } catch { }
      }
      const prevThemeId = state.settings.ui_theme || "aizome-ukiyoe";
      const defaults = {
        ui_theme: "aizome-ukiyoe",
        ui_theme_custom: { mode: "dark", accent: "#dfb867", cyan: "#7cb3e8", bg: "#0a1224", card_alpha: 0.84 },
        ui_theme_bg_image: "",
        ui_theme_bg_opacity: 0.28,
        ui_theme_bg_blur: 4,
      };
      state.settings = await api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(defaults),
      });
      state.themeDraft = {
        ui_theme: defaults.ui_theme,
        ui_theme_custom: { ...defaults.ui_theme_custom },
        ui_theme_bg_image: "",
        ui_theme_bg_opacity: defaults.ui_theme_bg_opacity,
        ui_theme_bg_blur: defaults.ui_theme_bg_blur,
      };
      syncThemeModalControls();
      applyThemeConfig(state.settings);
    syncBrandAvatar(state.settings.user_avatar || "");
      toast("已恢复默认「蓝染金箔 · 浮世绘」主题与外观设置！");
      if (prevThemeId !== "aizome-ukiyoe" && window.gcRecordEvent) window.gcRecordEvent("theme_switches", 1);
    } catch (err) { toast(err.message, true); }
  });

  $("#btnSaveTheme").addEventListener("click", async () => {
    try {
      const patch = {
        ui_theme: state.themeDraft.ui_theme,
        ui_theme_custom: state.themeDraft.ui_theme_custom,
        ui_theme_bg_image: state.themeDraft.ui_theme_bg_image,
        ui_theme_bg_opacity: state.themeDraft.ui_theme_bg_opacity,
        ui_theme_bg_blur: state.themeDraft.ui_theme_bg_blur,
      };
      state.settings = await api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      applyThemeConfig(state.settings);
    syncBrandAvatar(state.settings.user_avatar || "");
      closeModal("themeModal");
      toast("主题与外观设置已保存！");
      if (window.gcRecordEvent) window.gcRecordEvent("theme_switches", 1);
    } catch (err) { toast(err.message, true); }
  });
}

async function init() {
  try {
    const boot = await api("/api/bootstrap");
    state.settings = boot.settings || {};
    state.presets = boot.presets || state.presets;
    applyThemeConfig(state.settings);
    syncBrandAvatar(state.settings.user_avatar || "");
    if (window.applyAnimeFxConfig) window.applyAnimeFxConfig(state.settings);
    if (window.gcHydrateLayoutsFromSettings) window.gcHydrateLayoutsFromSettings(state.settings);
    if ($("#sbAutoSumToggle")) {
      $("#sbAutoSumToggle").checked = Boolean(state.settings.auto_summarize_on_exit ?? true);
      $("#sbAutoSumToggle").addEventListener("change", async (e) => {
        const on = Boolean(e.target.checked);
        try {
          state.settings = await api("/api/settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ auto_summarize_on_exit: on }),
          });
          if ($("#setAutoSum")) $("#setAutoSum").checked = on;
          toast(on ? "已开启：游戏退出后自动 AI 总结" : "已关闭：游戏退出后不再自动 AI 总结（可随时手动点「AI 总结」）");
        } catch (err) {
          e.target.checked = !on;
          toast("保存失败：" + err.message, true);
        }
      });
    }
    renderStatus(boot.status);

    // Populate dropdowns & preset chips
    const yearNow = new Date().getFullYear();
    $("#heatmapYear").innerHTML = [yearNow, yearNow - 1, yearNow - 2]
      .map((y) => `<option value="${y}">${y} 年</option>`).join("");

    const stOpts = Object.entries(state.presets.status_labels)
      .map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
    $("#gmStatus").innerHTML = stOpts;
    $("#aeStatus").innerHTML = stOpts;
    $("#gameFilterStatus").innerHTML = `<option value="">全部状态</option>` + stOpts;

    const plOpts = (state.presets.platforms || [])
      .map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    $("#gmPlatform").innerHTML = plOpts;
    $("#aePlatform").innerHTML = plOpts;
    $("#srcPlatform").innerHTML = plOpts;
    $("#gameFilterPlatform").innerHTML = `<option value="">全部平台</option>` + plOpts;

    const modernSubs = ["PS5", "PS4", "XSX", "Xbox One", "Xbox 360", "PC XGP", "NS2", "Switch"];
    const emuSubs = (state.presets.emulator_subplatforms || []).filter((sp) => !modernSubs.includes(sp));
    const subOpts = `<option value="">无（自动 / 不区分世代）</option>` +
      `<optgroup label="现代主机细分机型">` +
      modernSubs.map((sp) => `<option value="${esc(sp)}">${esc(sp)}</option>`).join("") +
      `</optgroup>` +
      `<optgroup label="复古 / 模拟器机型">` +
      emuSubs.map((sp) => `<option value="${esc(sp)}">${esc(sp)}</option>`).join("") +
      `</optgroup>`;
    if ($("#gmSubPlatform")) $("#gmSubPlatform").innerHTML = subOpts;
    if ($("#aeSubPlatform")) $("#aeSubPlatform").innerHTML = subOpts;

    $("#gmGenreChips").innerHTML = (state.presets.genres || [])
      .map((g) => `<button type="button" class="genre-chip" data-genre="${esc(g)}">${esc(g)}</button>`).join("");
    $$("#gmGenreChips .genre-chip").forEach((c) => c.addEventListener("click", () => c.classList.toggle("active")));

    // Default custom dates = last 30 days
    const dEnd = new Date();
    const dStart = new Date(Date.now() - 29 * 86400000);
    $("#recapEnd").value = dEnd.toISOString().slice(0, 10);
    $("#recapStart").value = dStart.toISOString().slice(0, 10);

    // Upgrade all game/source selector dropdowns into sleek searchable comboboxes
    enhanceSearchSelect("srcGameId", "搜索游戏名或留空自动识别...");
    enhanceSearchSelect("rebindSrcGameId", "搜索要绑定到的目标游戏...");
    enhanceSearchSelect("vidGameId", "搜索归属游戏或留空自动创建...");
    enhanceSearchSelect("hubRevGameSelect", "搜索游戏库里的游戏...");
    enhanceSearchSelect("hubRevSourceSelect", "搜索已登记的目录...");

    bindEvents();
    // Honor initial URL hash route and seed clean History API state for mouse Back/Forward buttons
    state._histIdx = 0;
    state._histDepth = 0;
    const initHash = (window.location.hash || "").replace(/^#/, "");
    const mInitGame = /^game\/(\d+)$/.exec(initHash);
    if (mInitGame) {
      const initGid = Number(mInitGame[1]);
      try { window.history.replaceState({ view: "game-detail", gameId: initGid, prevView: "games", scrollY: 0, histIdx: 0 }, "", `#game/${initGid}`); } catch { }
      openGameDetail(initGid, { fromPopState: true });
      setTimeout(() => { if (!state.games.length && window.gcEnsureGamesLoaded) window.gcEnsureGamesLoaded(); }, 350);
    } else if (initHash === "settings-update") {
      try { window.history.replaceState({ view: "settings", gameId: null, scrollY: 0, histIdx: 0 }, "", "#settings-update"); } catch { }
      switchView("settings", { fromPopState: true });
      setTimeout(() => { if (!state.games.length && window.gcEnsureGamesLoaded) window.gcEnsureGamesLoaded(); }, 250);
    } else if (["dashboard", "games", "recap", "reviews", "settings"].includes(initHash)) {
      try { window.history.replaceState({ view: initHash, gameId: null, scrollY: 0, histIdx: 0 }, "", `#${initHash}`); } catch { }
      switchView(initHash, { fromPopState: true });
      if (!["dashboard", "games"].includes(initHash)) {
        setTimeout(() => { if (!state.games.length && window.gcEnsureGamesLoaded) window.gcEnsureGamesLoaded(); }, 250);
      }
    } else {
      try { window.history.replaceState({ view: "dashboard", gameId: null, scrollY: 0, histIdx: 0 }, "", "#dashboard"); } catch { }
      loadDashboard();
    }
    pollBgTasks(true);
    setInterval(() => pollStatus(false), 3000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        pollStatus(true);
        if (state.taskPollTimer) pollBgTasks(false);
      }
    });
  } catch (e) {
    toast("初始化失败：" + e.message, true);
  }
}

document.addEventListener("DOMContentLoaded", init);
