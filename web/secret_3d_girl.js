/* ============================================================================
   Rinne · Winter-Window Live2D Cel-Shaded Companion Engine
   - Multi-Layer Scheme-A Live2D Stage (plumb-straight snowy window + articulated bangs/braid + 6-frame mouth atlas)
   - 100-expression repertoire & 10 tactile interaction zones
   - Bilingual static & personalized dynamic voice pack (local locked-timbre Qwen3-TTS + silent fallback)
   - Page-refresh open/size/widget persistence & Settings enable/disable sync
   - Cinema-grade multi-act Winter-Window Awakening sequence + Hidden UR Achievement
   ============================================================================ */
// Lazy-loaded on demand when the user actually opens the Snow Window / loads a custom VRM or GLB!
// Keeps Three.js (671 KB) + GLTFLoader (107 KB) + three-vrm (143 KB) out of initial page load & memory.
let THREE = null;
let GLTFLoader = null;
let VRMLoaderPlugin = null;
let VRMUtils = null;
let VRMSpringBoneCollider = null;
let VRMSpringBoneColliderShapeSphere = null;
let _threeLoadPromise = null;
let _vrmLoadPromise = null;

function _initThreeScratch() {
  if (!THREE || vrmHeadWorld) return;
  vrmHeadWorld = new THREE.Vector3(0, 1.44, 0);
  vrmChestWorld = new THREE.Vector3(0, 1.25, 0);
  vrmRaycaster = new THREE.Raycaster();
  vrmPointerPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  _vrmProjVec = new THREE.Vector3();
  _vrmRayNdc = new THREE.Vector2();
  _vrmRayHit = new THREE.Vector3();
  vrmColliderTarget = new THREE.Vector3(0, -10, 0);
  vrmColliderPos = new THREE.Vector3(0, -10, 0);
  vrmHairWind = new THREE.Vector3(0, 0, 0);
  _VRM_Z_AXIS = new THREE.Vector3(0, 0, 1);
}

async function ensureThreeLoaded() {
  if (THREE) return true;
  if (!_threeLoadPromise) {
    _threeLoadPromise = import("three").then((mod) => {
      THREE = mod;
      _initThreeScratch();
      return true;
    }).catch((err) => {
      _threeLoadPromise = null;
      if (typeof window.toast === "function") window.toast("雪窗 3D 引擎加载失败：" + (err && err.message ? err.message : err), true);
      return false;
    });
  }
  return _threeLoadPromise;
}

async function ensureVrmLoadersLoaded() {
  const ok = await ensureThreeLoaded();
  if (!ok) return false;
  if (GLTFLoader && VRMLoaderPlugin) return true;
  if (!_vrmLoadPromise) {
    _vrmLoadPromise = Promise.all([
      import("/static/vendor/GLTFLoader.js"),
      import("@pixiv/three-vrm"),
    ]).then(([gltfMod, vrmMod]) => {
      GLTFLoader = gltfMod.GLTFLoader;
      VRMLoaderPlugin = vrmMod.VRMLoaderPlugin;
      VRMUtils = vrmMod.VRMUtils;
      VRMSpringBoneCollider = vrmMod.VRMSpringBoneCollider;
      VRMSpringBoneColliderShapeSphere = vrmMod.VRMSpringBoneColliderShapeSphere;
      return true;
    }).catch((err) => {
      _vrmLoadPromise = null;
      if (typeof window.toast === "function") window.toast("VRM/GLB 加载器载入失败：" + (err && err.message ? err.message : err), true);
      return false;
    });
  }
  return _vrmLoadPromise;
}

const S3D_OPEN_KEY = "gc_secret_3d_open_v1";
const S3D_LARGE_KEY = "gc_secret_3d_large_v1";
const S3D_WIDGET_KEY = "gc_secret_3d_widget_v1";
const S3D_POS_KEY = "gc_secret_3d_pos_v1";
const S3D_CHAT_HIST_KEY = "gc_rinne_chat_hist_v1";
const S3D_CHAT_MINIMAL_KEY = "gc_rinne_chat_minimal_v1";
const S3D_CHAT_DETAIL_KEY = "gc_rinne_chat_detail_mode_v1";

/* ── 10 Pixel-Locked Flat-Cel Base Faces ── */
const FACE_KEYS = [
  "calm_smirk",
  "gentle_smile",
  "wink_tease",
  "shy_avert",
  "curious_wide",
  "sleepy_daze",
  "pout_hmph",
  "laugh_bright",
  "serious_cool",
  "blink_closed",
];

const OPEN_EYE_WEIGHT = {
  calm_smirk:   1.0,
  gentle_smile: 0.0,
  wink_tease:   0.0,
  shy_avert:    0.72,
  curious_wide: 1.0,
  sleepy_daze:  0.80,
  pout_hmph:    0.92,
  laugh_bright: 0.0,
  serious_cool: 1.0,
  blink_closed: 0.0,
};

const CLOSED_EYE_FACES = new Set(["gentle_smile", "laugh_bright", "wink_tease", "blink_closed"]);

/* Per-face base mouth openness mode for real-time formant lip-sync:
   0.0 = closed mouth (full procedural cel-shaded anime open mouth)
   0.45 = tiny parted mouth (seamless erase + full procedural anime open mouth)
   1.0 = already wide-open laugh/grin (dynamic vertical aperture sync with syllables) */
const FACE_MOUTH_MODE = {
  calm_smirk:   0.0,
  gentle_smile: 0.0,
  wink_tease:   1.0,
  shy_avert:    0.0,
  curious_wide: 0.45,
  sleepy_daze:  0.45,
  pout_hmph:    0.0,
  laugh_bright: 1.0,
  serious_cool: 0.0,
  blink_closed: 0.0,
};

/* ── 100 Distinct Random Expressions (10 base faces × 10 nuanced Live2D states) ── */
const _BASE_MOOD_SPEC = [
  { face: "calm_smirk",   moods: ["smirk", "tease", "cool"],     vrm: "relaxed",   blushBase: 0.06 },
  { face: "gentle_smile", moods: ["smile", "warm"],              vrm: "happy",     blushBase: 0.14 },
  { face: "wink_tease",   moods: ["wink", "tease", "smirk"],     vrm: "happy",     blushBase: 0.16 },
  { face: "shy_avert",    moods: ["shy", "warm"],                vrm: "relaxed",   blushBase: 0.56 },
  { face: "curious_wide", moods: ["curious", "surprised"],       vrm: "surprised", blushBase: 0.10 },
  { face: "sleepy_daze",  moods: ["sleepy", "warm"],             vrm: "relaxed",   blushBase: 0.12 },
  { face: "pout_hmph",    moods: ["pout", "tease"],              vrm: "angry",     blushBase: 0.28 },
  { face: "laugh_bright", moods: ["laugh", "smile", "wink"],     vrm: "happy",     blushBase: 0.26 },
  { face: "serious_cool", moods: ["cool", "serious", "curious"], vrm: "neutral",   blushBase: 0.00 },
  { face: "blink_closed", moods: ["warm", "sleepy", "smile"],    vrm: "relaxed",   blushBase: 0.10 },
];

const _MICRO_VARIANTS = [
  { tiltZ:  0.000, nodX:  0.00, turnY:  0.00, leanZ: 0.00, blushAdd: 0.00, eyeX:  0.00, eyeY:  0.00, tint: [1.00, 1.00, 1.00], breathSpd: 1.65, emote: ""  },
  { tiltZ: -0.042, nodX: -0.02, turnY:  0.04, leanZ: 0.05, blushAdd: 0.05, eyeX:  0.18, eyeY:  0.06, tint: [0.99, 1.00, 1.03], breathSpd: 1.80, emote: "✦" },
  { tiltZ:  0.044, nodX:  0.02, turnY: -0.05, leanZ: 0.04, blushAdd: 0.10, eyeX: -0.18, eyeY:  0.04, tint: [1.03, 0.99, 1.00], breathSpd: 1.72, emote: "♪" },
  { tiltZ: -0.024, nodX: -0.04, turnY: -0.03, leanZ: 0.07, blushAdd: 0.16, eyeX:  0.06, eyeY:  0.14, tint: [1.04, 0.98, 1.01], breathSpd: 1.92, emote: "♡" },
  { tiltZ:  0.028, nodX:  0.04, turnY:  0.05, leanZ: -0.02, blushAdd: 0.02, eyeX: -0.22, eyeY: -0.08, tint: [0.96, 0.99, 1.04], breathSpd: 1.48, emote: "❄" },
  { tiltZ: -0.052, nodX:  0.01, turnY:  0.06, leanZ: 0.06, blushAdd: 0.08, eyeX:  0.24, eyeY: -0.04, tint: [1.02, 1.01, 0.98], breathSpd: 1.85, emote: "?" },
  { tiltZ:  0.050, nodX: -0.03, turnY: -0.06, leanZ: 0.03, blushAdd: 0.22, eyeX: -0.14, eyeY: -0.12, tint: [1.04, 0.97, 0.99], breathSpd: 1.55, emote: "☾" },
  { tiltZ: -0.016, nodX:  0.05, turnY:  0.02, leanZ: -0.03, blushAdd: 0.04, eyeX:  0.00, eyeY: -0.14, tint: [0.97, 0.99, 1.03], breathSpd: 1.32, emote: "…" },
  { tiltZ:  0.034, nodX: -0.05, turnY:  0.03, leanZ: 0.08, blushAdd: 0.14, eyeX:  0.10, eyeY:  0.10, tint: [1.03, 1.01, 0.99], breathSpd: 2.02, emote: "☆" },
  { tiltZ: -0.036, nodX:  0.03, turnY: -0.04, leanZ: 0.02, blushAdd: 0.18, eyeX: -0.10, eyeY:  0.08, tint: [1.01, 0.98, 1.04], breathSpd: 1.60, emote: "✿" },
];

const RINNE_100_EXPRESSIONS = [];
for (let b = 0; b < _BASE_MOOD_SPEC.length; b++) {
  const spec = _BASE_MOOD_SPEC[b];
  for (let v = 0; v < _MICRO_VARIANTS.length; v++) {
    const mv = _MICRO_VARIANTS[v];
    let emote = mv.emote;
    if (spec.face === "sleepy_daze" && (v === 4 || v === 7)) emote = "zz";
    if (spec.face === "curious_wide" && (v === 1 || v === 8)) emote = "!";
    if (spec.face === "pout_hmph" && (v === 3 || v === 5)) emote = "💢";
    if (spec.face === "shy_avert" && (v === 3 || v === 6)) emote = "♡";
    if (spec.face === "serious_cool" && (v === 2 || v === 3)) emote = "";
    RINNE_100_EXPRESSIONS.push({
      idx: b * 10 + v,
      face: spec.face,
      moods: spec.moods,
      primaryMood: spec.moods[v % spec.moods.length],
      vrm: spec.vrm,
      tiltZ: mv.tiltZ,
      nodX: mv.nodX,
      turnY: mv.turnY,
      leanZ: mv.leanZ,
      blush: Math.min(1.0, spec.blushBase + mv.blushAdd),
      eyeX: mv.eyeX,
      eyeY: mv.eyeY,
      tint: mv.tint,
      breathSpd: mv.breathSpd,
      emote,
    });
  }
}

class Spring {
  constructor(val = 0, stiffness = 95, damping = 14) {
    this.val = val;
    this.vel = 0;
    this.target = val;
    this.stiffness = stiffness;
    this.damping = damping;
  }
  impulse(v) { this.vel += v; }
  step(dt) {
    // Sub-step when adaptive idle FPS runs at ~26fps (dt ~0.038s) so stiff eye springs stay rock-solid
    if (dt > 0.024) {
      const h = dt * 0.5;
      let f = (this.target - this.val) * this.stiffness - this.vel * this.damping;
      this.vel += f * h;
      this.val += this.vel * h;
      f = (this.target - this.val) * this.stiffness - this.vel * this.damping;
      this.vel += f * h;
      this.val += this.vel * h;
      return this.val;
    }
    const f = (this.target - this.val) * this.stiffness - this.vel * this.damping;
    this.vel += f * dt;
    this.val += this.vel * dt;
    return this.val;
  }
}

/* 14 Full-Body Tactile Zones in Exact Portrait Texture UV Space (tu, tv_top ∈ [0..1], 100% body coverage, 0 dead pixels!) */
const HIT_ZONES = {
  clasp:       { x0: 0.435, x1: 0.530, y0: 0.705, y1: 0.822 },
  ear:         { x0: 0.638, x1: 0.698, y0: 0.345, y1: 0.460 },
  nose:        { x0: 0.440, x1: 0.512, y0: 0.425, y1: 0.486 },
  mouth:       { x0: 0.432, x1: 0.542, y0: 0.486, y1: 0.548 },
  chin:        { x0: 0.430, x1: 0.545, y0: 0.548, y1: 0.592 },
  eyes:        { x0: 0.345, x1: 0.608, y0: 0.340, y1: 0.428 },
  cheek_l:     { x0: 0.335, x1: 0.445, y0: 0.425, y1: 0.555 },
  cheek_r:     { x0: 0.512, x1: 0.632, y0: 0.422, y1: 0.555 },
  braid:       { x0: 0.598, x1: 0.718, y0: 0.445, y1: 0.760 },
  hand:        { x0: 0.240, x1: 0.442, y0: 0.545, y1: 0.855 },
  bangs:       { x0: 0.320, x1: 0.615, y0: 0.215, y1: 0.348 },
  side_hair_l: { x0: 0.215, x1: 0.355, y0: 0.200, y1: 0.605 },
  side_hair_r: { x0: 0.670, x1: 0.795, y0: 0.200, y1: 0.620 },
  headpat:     { x0: 0.245, x1: 0.745, y0: 0.065, y1: 0.235 },
  collar:      { x0: 0.432, x1: 0.588, y0: 0.565, y1: 0.725 },
  cloak:       { x0: 0.090, x1: 0.945, y0: 0.600, y1: 1.000 },
};

/* Curated pre-baked static line IDs matching each fine tactile body zone (0ms locked voice!) */
const ZONE_LINE_IDS = {
  bangs: new Set([1, 5, 9, 17, 19, 63, 66, 67, 69]),
  ear:   new Set([23, 45, 53, 54, 57, 892]),
  braid: new Set([61, 62, 64, 65, 68, 70, 896]),
  eyes:  new Set([838, 842, 844, 847, 857, 863, 879, 903]),
  mouth: new Set([49, 58, 840, 854, 861, 886, 889, 905]),
  hand:  new Set([74, 75, 76, 77, 80, 83]),
  clasp: new Set([71, 72, 78, 79, 85, 901]),
  cloak: new Set([73, 81, 82, 84, 684, 887]),
};

/* ── Runtime State ── */
let dockEl = null;
let stageEl = null;
let speechEl = null;
let emoteEl = null;
let fxLayerEl = null;
let loadingEl = null;
let dotEl = null;
let renderer = null;
let scene = null;
let camera = null;
let rafId = 0;
let clock = null;

let activeMode = "builtin";
let activeModelName = "builtin";
let modelsCache = [];
let builtinRig = null;
let currentVrm = null;
let currentGlb = null;
let lookTargetObj = null;
let snowBackPoints = null;
let snowFrontPoints = null;

// Custom User-Imported 3D VRM Stage State (kept cleanly for BYO .vrm/.glb models!)
let vrmBgMesh = null;
let vrmMouseCollider = null;
let vrmMouseColliderShape = null;
let vrmHairJoints = [];
let vrmHeadWorld = null;
let vrmChestWorld = null;
let vrmCameraTargetY = 1.36;
let vrmLightHemi = null;
let vrmLightKey = null;
let vrmLightRim = null;
let vrmRaycaster = null;
let vrmPointerPlane = null;
let _vrmProjVec = null;
let _vrmRayNdc = null;
let _vrmRayHit = null;
let vrmPointerHovering = false;
let vrmPointerScreen = { ux: 0.5, uy: 0.5 };
let vrmColliderTarget = null;
let vrmColliderPos = null;
let vrmColliderRadiusCur = 0.0;
let vrmHairWind = null;
const vrmExprWeights = { happy: 0, relaxed: 0, surprised: 0, angry: 0, sad: 0 };
const vrmExprKeyMap = { happy: "happy", relaxed: "relaxed", surprised: "surprised", angry: "angry", sad: "sad" };
const vrmVisWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
let vrmHandWaveTimer = 0;

const spArmWave = new Spring(0, 44, 12.6);
const spVrmSpineZ = new Spring(0, 52, 13.8);
const spVrmSpineX = new Spring(0, 52, 13.8);

// Hoisted module-level constants/scratch buffers (zero per-frame RAF GC allocations!)
const _VRM_HAIR_ZONES = new Set(["headpat", "bangs", "side_hair_l", "side_hair_r", "braid", "ear", "cheek"]);
let _VRM_Z_AXIS = null;
const _VRM_VISEME_KEYS = ["aa", "ih", "ou", "ee", "oh"];
const _VRM_EXPR_KEYS = ["happy", "relaxed", "surprised", "angry", "sad"];
const _bangMidScratch = [0, 0, 0, 0, 0];
const _bangLiftScratch = [0, 0, 0, 0, 0];
let vrmCachedBones = null;

// Critically-damped silky Live2D Secondary Physics (ζ >= 0.90 -> smooth, dignified settling, ZERO Jell-O bounce!)
const BANG_STRAND_ROOTS = [
  { x: 0.345, yGl: 0.812 }, // Strand 0: Far-left framing wisp
  { x: 0.392, yGl: 0.825 }, // Strand 1: Inner-left lock
  { x: 0.456, yGl: 0.835 }, // Strand 2: Signature center hero lock
  { x: 0.520, yGl: 0.825 }, // Strand 3: Inner-right lock
  { x: 0.572, yGl: 0.812 }, // Strand 4: Far-right temple lock
];
const spBangMid  = [54, 48, 44, 49, 55].map((k, i) => new Spring(0, k, [14.0, 13.2, 12.6, 13.4, 14.2][i]));
const spBangLift = [58, 52, 48, 52, 58].map((k, i) => new Spring(0, k, [14.6, 13.8, 13.2, 13.8, 14.6][i]));
const spSideLTip = new Spring(0, 32, 10.8);
const spSideRTip = new Spring(0, 32, 10.8);
const spBraidTipX = new Spring(0, 26, 9.6);
const spSaccadeX = new Spring(0, 120, 20.5);
const spSaccadeY = new Spring(0, 120, 20.5);
const spAmbientBreeze = new Spring(0, 16, 7.6);
const spHandThink = new Spring(0, 34, 11.4);
// Whole-body 2.5D hierarchical posture springs (Torso -> Shoulders -> Neck -> Head -> Hand!)
const spBodyY = new Spring(0, 28, 10.2);
const spBodyZ = new Spring(0, 26, 9.8);
const spBodyX = new Spring(0, 30, 10.6);
const spShyHunch = new Spring(0, 36, 11.8);
const spHandExprX = new Spring(0, 36, 11.6);
const spHandExprY = new Spring(0, 36, 11.6);
let nextSaccadeAt = 2.0;
let saccadeTgtX = 0;
let saccadeTgtY = 0;
let nextBreezeAt = 4.8;
let lastPointerMoveAt = 0;
let live2dPointerTex = { tu: 0.5, tvGl: 0.5, active: false };
const bangDragHold = [0, 0, 0, 0, 0];
const bangLiftHold = [0, 0, 0, 0, 0];
const FACE_KEY_INDEX = Object.fromEntries(FACE_KEYS.map((k, i) => [k, i]));

// Scheme C 8-Viseme -> VRM BlendShape mapping (0=closed, 1=narrow s/f, 2=O, 3=I, 4=A, 5=A+, 6=U, 7=E)
const VRM_VISEME_MAP = [
  { aa: 0.00, ih: 0.00, ou: 0.00, ee: 0.00, oh: 0.00 },
  { aa: 0.06, ih: 0.24, ou: 0.00, ee: 0.14, oh: 0.00 },
  { aa: 0.08, ih: 0.00, ou: 0.18, ee: 0.00, oh: 0.76 },
  { aa: 0.04, ih: 0.74, ou: 0.00, ee: 0.22, oh: 0.00 },
  { aa: 0.78, ih: 0.00, ou: 0.00, ee: 0.08, oh: 0.06 },
  { aa: 0.96, ih: 0.00, ou: 0.00, ee: 0.06, oh: 0.14 },
  { aa: 0.00, ih: 0.00, ou: 0.80, ee: 0.00, oh: 0.14 },
  { aa: 0.20, ih: 0.14, ou: 0.00, ee: 0.66, oh: 0.00 },
];

const pointerNdc = { x: 0, y: 0 };
const spGazeX = new Spring(0, 62, 15.2);
const spGazeY = new Spring(0, 62, 15.2);
const spEyeX = new Spring(0, 140, 22.5);
const spEyeY = new Spring(0, 140, 22.5);
const spHeadZ = new Spring(0, 58, 14.8);
const spHeadX = new Spring(0, 64, 15.6);
const spHeadY = new Spring(0, 64, 15.6);
const spLeanZ = new Spring(0, 55, 14.4);
const spHairX = new Spring(0, 38, 11.8);
const spHairY = new Spring(0, 42, 12.4);
const spBangsLift = new Spring(0, 60, 15.0);
const spBangsSwing = new Spring(0, 56, 14.4);
const spBangsPart = new Spring(0, 58, 14.6);
const spSideHairLX = new Spring(0, 44, 12.8);
const spSideHairLY = new Spring(0, 48, 13.4);
const spSideHairRX = new Spring(0, 44, 12.8);
const spSideHairRY = new Spring(0, 48, 13.4);
const spBraidSwingX = new Spring(0, 38, 11.4);
const spBraidLiftY = new Spring(0, 52, 13.8);
const spHandX = new Spring(0, 64, 15.4);
const spHandY = new Spring(0, 68, 15.8);
const spCloakPullX = new Spring(0, 58, 14.8);
const spCloakPullY = new Spring(0, 58, 14.8);
const spClaspGlow = new Spring(0, 36, 11.4);
const spSquish = new Spring(0, 84, 18.0);
const spPokeX = new Spring(0, 96, 19.0);
const spPokeY = new Spring(0, 96, 19.0);
const spBlush = new Spring(0.06, 26, 9.8);
const spEarBlush = new Spring(0.0, 28, 10.2);
const spTouchGlow = new Spring(0.0, 42, 12.5);
const spSnowGustX = new Spring(0.0, 18, 8.0);
const spSnowGustY = new Spring(0.0, 18, 8.0);

let activeExpr = RINNE_100_EXPRESSIONS[0];
let prevFaceKey = "calm_smirk";
let currFaceKey = "calm_smirk";
let exprCrossfade = 1.0;
let exprIdleTimer = 0;

let blinkVal = 0;
let blinkPhase = 0;
let nextBlinkAt = 2.8;
let doubleBlinkPending = false;

let hoverZone = "";
let stagePointerDown = false;
let activeDragZone = "";
let dragStartTex = { tu: 0.5, tvGl: 0.5 };
let dragHold = {
  bangsLift: 0, bangsSwing: 0, bangsPart: 0,
  sideLX: 0, sideLY: 0, sideRX: 0, sideRY: 0,
  braidX: 0, braidY: 0,
  handX: 0, handY: 0,
  cloakX: 0, cloakY: 0,
  pokeX: 0, pokeY: 0,
  headZ: 0, headX: 0, headY: 0,
};
let stageDragTotal = 0;
let suppressNextStageClick = false;
let isPetting = false;
let petStrokeAccum = 0;
let lastPetX = 0;
let lastPetY = 0;
let lastPetAt = 0;
let lastHoverX = 0;
let lastHoverY = 0;
let lastPetSpeakAt = 0;
let lastTouchDialogueAt = 0;
let lastSpeechEndedAt = 0;
let lastSparkAt = 0;
let petHighlightTimer = 0;
let pokeUv = { x: 0.5, y: 0.5 }; // WebGL texture UV (u, vGl)
let bangsFocusX = 0.46;
let cloakUv = { x: 0.50, y: 0.24 }; // WebGL texture UV (u, vGl)
let touchGlowUv = { x: 0.50, y: 0.65 }; // WebGL texture UV (u, vGl)
let touchGlowCol = [0.95, 0.97, 1.0];
let touchGlowTimer = 0;
let earBlushTimer = 0;
let bangsStrokeAccum = 0;
let lastBangsSpeakAt = 0;
let braidSwingAccum = 0;
let lastBraidSpeakAt = 0;
let cloakStrokeAccum = 0;
let lastCloakSpeakAt = 0;
let handStrokeAccum = 0;
let lastHandSpeakAt = 0;
let cheekStrokeAccum = 0;
let lastCheekSpeakAt = 0;
let claspStrokeAccum = 0;
let lastClaspSpeakAt = 0;
let earStrokeAccum = 0;
let lastEarSpeakAt = 0;
let faceDetailStrokeAccum = 0;
let lastFaceDetailSpeakAt = 0;
let testPoseOverride = null;

// Persisted Rinne settings & voice audition state
let rinneUnlocked = false;
let rinneEnabled = true;
let personaHydrated = false;
let voiceEnabled = true;
let voiceLang = "zh";
let voicePreset = "rinne_cool_muse_clone";
let voiceMode = "async_only";
let voicePresetsMeta = null;
let bakedDynamicPool = [];
let lastDynamicPoolSyncAt = 0;
let dynamicPoolSeq = 0;
let auditioningPresetId = "";
let aiMode = false;
let hasAiKey = false;
let libContext = { count: 0, hours: 0, recent_games: [], favorites: [], backlog_gems: [], unfinished: [], retro_gems: [], platforms: [], top_genres: [] };
let allLines = [];
let linesLoaded = false;
let usedLineIds = new Set();
let aiLineQueue = [];
let aiFetchInFlight = false;
let aiInteractionsSinceFetch = 0;
let lastAiFetchAt = 0;

let speechTimer = 0;
let emoteTimer = 0;
let thinkingTimer = 0;
let currentAudio = null;
let audioCtx = null;
let audioSourceBound = false;
let audioAnalyser = null;
let audioDataArr = null;
let speechEqEl = null;
let speechEqBars = [];
let audioFetchCtrl = null;
let chatAbortCtrl = null;
let modelLoadSeq = 0;
let activeCinematicCleanup = null;
let unlockInFlight = false;
let stageResizeObs = null;
let isDockDragging = false;
let prevHoverZone = "";
let lastRafPaintMs = 0;
let audioPlaySeqToken = 0;
let voicePlaySeq = 0;
let voiceEnergy = 0;
let mouthOpen = 0;
let mouthWide = 0;
let mouthRound = 0;
let mouthIdxPrev = 0;
let mouthIdxCurr = 0;
let mouthFrameMix = 1.0;
let mouthActive = 0.0;
let lipStepAccum = 0.0;
let rollingPeakRms = 0.12;
let activeLipTrack = null;
let isSpeaking = false;
const ttsBlobCache = new Map();
const ttsLipTrackCache = new Map();
let staticLipSyncData = null;
let staticLipSyncPromise = null;
let zhCharVisMap = null; // char -> [bilabialBool, visemeId]
let jaCharVisMap = null; // char -> [bilabialBool, visemeId]

let isLarge = false;
let isWidgetMode = false;
let isDrawerOpen = false;
let isChatOpen = false;
let chatMinimal = false;
let chatAutoHidden = false;
let chatManualFolded = false;
let chatAutoHideTimer = 0;
let dockPointerInside = false;
let chatInFlight = false;
let chatSynthInFlight = false;
let pendingVoiceCancelReveal = null;
let chatHistory = [];
let chatErrorNote = "";
let chatModelName = "";
let chatProviderName = "";
let chatWebSearch = true;
let chatDetailMode = "auto"; // "auto" | "detailed" | "brief"

// Scheme C Voice Conversation Mode State (Hold-to-Talk + Live Voice Call with VAD & Barge-In)
let voiceChatStatus = null;
let voiceChatStatusFetchedAt = 0;
let voiceChatStatusPromise = null;
let asrInstallWatchTimer = 0;
let asrInstallTaskId = "";
let lastRealtimeVoiceReady = false;

let voiceCallActive = false;
let voiceCallState = "idle"; // "idle" | "calibrating" | "listening" | "hearing" | "thinking" | "speaking" | "paused"
let voiceCallConsecErrors = 0;
let voiceCallResumeTimer = 0;
let voiceCallSubText = "";
let voiceCallSubClearTimer = 0;
let voiceCallToken = 0;

let pttActive = false;
let pttPointerId = null;
let pttStartX = 0;
let pttStartY = 0;
let pttCancelled = false;
let pttStartedAt = 0;
let pttTimerId = 0;
let pttInterimText = "";
let pttStartToken = 0;
let pttOriginalPlaceholder = "";

let micStream = null;
let micAudioCtx = null;
let micSourceNode = null;
let micAnalyser = null;
let micTimeData = null;

let mediaRecorder = null;
let mediaRecorderChunks = [];
let mediaRecorderMime = "";
let mediaRecorderMode = ""; // "vad" | "ptt"
let mediaRecorderDiscard = false;
let mediaRecorderStopSafetyTimer = 0;

let vadIntervalId = 0;
let vadCalibStartAt = 0;
let vadCalibSamples = 0;
let vadCalibSum = 0;
let vadNoiseFloor = 0.010;
let vadSpeaking = false;
let vadSpeechStartAt = 0;
let vadLastVoiceAt = 0;

let speechRec = null;
let speechRecMode = ""; // "call" | "ptt"
let speechRecShouldRestart = false;
let speechRecRestartTimer = 0;
let speechRecStopping = false;
let speechRecFinalText = "";
let speechRecSubmitTimer = 0;

let voiceChatAbortCtrl = null;
let voiceChatInFlight = false;

let isInitialized = false;
let cachedStageRect = null;
let cachedWinW = window.innerWidth || 1280;
let cachedWinH = window.innerHeight || 720;

function refreshStageRect() {
  cachedWinW = window.innerWidth || 1280;
  cachedWinH = window.innerHeight || 720;
  if (stageEl && dockEl && dockEl.classList.contains("open")) {
    const r = stageEl.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      cachedStageRect = r;
      return r;
    }
  }
  cachedStageRect = null;
  return null;
}

function _esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function _inZone(tu, tv, z) {
  return tu >= z.x0 && tu <= z.x1 && tv >= z.y0 && tv <= z.y1;
}

// Exact inverse camera projection: screen (ux, uy ∈ [0..1]) -> portrait texture UV (tu, tvTop, tvGl)
function screenToTexUv(ux, uy) {
  const aspect = (camera && camera.aspect) ? camera.aspect : 1.0;
  const visH = 2.15195; // 2 * (3.92 - 0.04) * tan(31deg / 2)
  const visW = visH * aspect;
  const wx = (ux - 0.5) * visW;
  const wy = (0.5 - uy) * visH;
  const tu = wx / 2.38 + 0.5;
  const tvGl = (wy + 0.02) / 2.38 + 0.5;
  return { tu, tvTop: 1.0 - tvGl, tvGl };
}

function _projectWorldToScreenUv(worldPos) {
  if (!camera) return { ux: 0.5, uy: 0.5 };
  _vrmProjVec.copy(worldPos).project(camera);
  return {
    ux: (_vrmProjVec.x + 1) * 0.5,
    uy: (1 - _vrmProjVec.y) * 0.5,
  };
}

function detectVrmHitZone(ux, uy) {
  if (!currentVrm || !camera) return "window";
  const hum = currentVrm.humanoid;
  const headNode = hum ? hum.getNormalizedBoneNode("head") : null;
  const chestNode = hum ? (hum.getNormalizedBoneNode("upperChest") || hum.getNormalizedBoneNode("chest")) : null;
  if (headNode) headNode.getWorldPosition(vrmHeadWorld);
  if (chestNode) chestNode.getWorldPosition(vrmChestWorld);

  const hp = _projectWorldToScreenUv(vrmHeadWorld);
  const cp = _projectWorldToScreenUv(vrmChestWorld);
  // Head radius in normalized stage space adapts automatically to Large / Normal / Widget / custom VRMs
  const headR = Math.max(0.11, Math.min(0.28, Math.abs(cp.uy - hp.uy) * 0.58));
  // Head bone sits near base of skull; visual face center is ~0.42 * headR above head bone
  const faceCx = hp.ux;
  const faceCy = hp.uy - headR * 0.42;
  const dx = (ux - faceCx) / headR;
  const dy = (uy - faceCy) / headR;

  // Check hands / forearms first if they appear inside the viewport
  if (hum) {
    for (const bName of ["rightHand", "leftHand", "rightLowerArm", "leftLowerArm"]) {
      const bn = hum.getNormalizedBoneNode(bName);
      if (!bn) continue;
      bn.getWorldPosition(_vrmProjVec);
      const bp = _projectWorldToScreenUv(_vrmProjVec);
      if (bp.ux >= 0.02 && bp.ux <= 0.98 && bp.uy >= 0.02 && bp.uy <= 0.98) {
        if (Math.hypot(ux - bp.ux, uy - bp.uy) < headR * 0.46) return "hand";
      }
    }
  }

  if (Math.abs(dx) < 0.34 && dy >= 1.18 && dy < 1.62) {
    return "clasp";
  }

  // Crown headpat
  if (Math.abs(dx) < 1.12 && dy >= -1.28 && dy < -0.44) return "headpat";
  // Front bangs across forehead
  if (Math.abs(dx) < 0.68 && dy >= -0.44 && dy < -0.02) return "bangs";
  // Ears (check before side hair so ear zone isn't shadowed by side_hair_l / side_hair_r)
  if (Math.abs(dx) >= 0.54 && Math.abs(dx) <= 0.84 && dy >= 0.00 && dy < 0.36) return "ear";
  // Left / right chin-length side hair locks
  if (dx >= -1.35 && dx < -0.58 && dy >= -0.55 && dy < 1.05) return "side_hair_l";
  if (dx > 0.58 && dx <= 1.35 && dy >= -0.55 && dy < 1.05) return "side_hair_r";
  // Eyes
  if (Math.abs(dx) < 0.56 && dy >= -0.04 && dy < 0.22) return "eyes";
  // Nose
  if (Math.abs(dx) < 0.16 && dy >= 0.22 && dy < 0.36) return "nose";
  // Mouth
  if (Math.abs(dx) < 0.24 && dy >= 0.36 && dy < 0.52) return "mouth";
  // Cheeks
  if (Math.abs(dx) >= 0.16 && Math.abs(dx) < 0.58 && dy >= 0.20 && dy < 0.52) return "cheek";
  // Chin
  if (Math.abs(dx) < 0.34 && dy >= 0.52 && dy < 0.72) return "chin";
  // Neck / collar
  if (Math.abs(dx) < 0.48 && dy >= 0.72 && dy < 1.16) return "collar";
  // Winter coat / shoulders / torso
  if (Math.abs(dx) < 1.68 && dy >= 1.04) return "cloak";
  return "window";
}

function detectHitZone(ux, uy) {
  if (activeMode === "vrm" && currentVrm) {
    return detectVrmHitZone(ux, uy);
  }
  const { tu, tvTop: tv } = screenToTexUv(ux, uy);
  if (_inZone(tu, tv, HIT_ZONES.clasp)) return "clasp";
  if (_inZone(tu, tv, HIT_ZONES.ear)) return "ear";
  if (_inZone(tu, tv, HIT_ZONES.nose)) return "nose";
  if (_inZone(tu, tv, HIT_ZONES.mouth)) return "mouth";
  if (_inZone(tu, tv, HIT_ZONES.chin)) return "chin";
  if (_inZone(tu, tv, HIT_ZONES.eyes)) return "eyes";
  if (_inZone(tu, tv, HIT_ZONES.cheek_l) || _inZone(tu, tv, HIT_ZONES.cheek_r)) return "cheek";
  if (_inZone(tu, tv, HIT_ZONES.braid)) return "braid";
  if (_inZone(tu, tv, HIT_ZONES.hand)) return "hand";
  if (_inZone(tu, tv, HIT_ZONES.bangs)) return "bangs";
  if (_inZone(tu, tv, HIT_ZONES.side_hair_l)) return "side_hair_l";
  if (_inZone(tu, tv, HIT_ZONES.side_hair_r)) return "side_hair_r";
  if (_inZone(tu, tv, HIT_ZONES.headpat)) return "headpat";
  if (_inZone(tu, tv, HIT_ZONES.collar)) return "collar";
  if (_inZone(tu, tv, HIT_ZONES.cloak)) return "cloak";
  // Zero-dead-zone silhouette fallback so EVERY pixel on Rinne is interactive
  if (tu >= 0.16 && tu <= 0.84 && tv >= 0.06 && tv <= 0.62) {
    if (tv < 0.26) return "headpat";
    if (tu < 0.38) return "side_hair_l";
    if (tu > 0.64) return "side_hair_r";
    if (tv < 0.45) return "eyes";
    return "collar";
  }
  if (tu >= 0.06 && tu <= 0.96 && tv >= 0.58) return "cloak";
  return "window";
}

function _saveOpenPrefs() {
  try {
    const isOpen = Boolean(dockEl && dockEl.classList.contains("open"));
    localStorage.setItem(S3D_OPEN_KEY, isOpen ? "1" : "0");
    localStorage.setItem(S3D_LARGE_KEY, isLarge ? "1" : "0");
    localStorage.setItem(S3D_WIDGET_KEY, isWidgetMode ? "1" : "0");
  } catch { }
}

function _syncGlobalEntryVisibility() {
  const showRinne = Boolean(rinneUnlocked && rinneEnabled);
  const sbBtn = document.getElementById("btnSidebarSecret3D");
  if (sbBtn) {
    sbBtn.style.display = showRinne ? "inline-flex" : "none";
    const isOpen = Boolean(dockEl && dockEl.classList.contains("open"));
    sbBtn.classList.toggle("active", showRinne && isOpen);
  }
  const sbRow = document.getElementById("sidebarSecretRow");
  if (sbRow) {
    const sbArc = document.getElementById("btnSidebarSecretArcade");
    const showArc = Boolean(sbArc && sbArc.style.display !== "none");
    sbRow.style.display = (showRinne || showArc) ? "flex" : "none";
  }
  const row = document.getElementById("settingsRinneRow");
  if (row) row.style.display = rinneUnlocked ? "" : "none";
  const chk = document.getElementById("setRinneEnabled");
  if (chk) chk.checked = rinneEnabled;
  ["btnTestChatAi", "settingsChatAiRow", "settingsChatThinkingRow", "settingsChatAdvDetails"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = rinneUnlocked ? "" : "none";
  });
  const aiSub = document.getElementById("settingsAiSubtitle");
  if (aiSub) {
    aiSub.textContent = rinneUnlocked
      ? "视觉模型看图记历程 · 旗舰模型写长评 · 实时聊天模型专供凛音对话（支持独立配置服务商与低延迟模型）"
      : "视觉模型看图记历程 · 旗舰模型写长评（支持独立配置服务商与思考深度）";
  }
}

/* ============================================================================
   1. Crisp Unbroken Single-Mesh 2.5D Live2D Stage Builder (Release-Grade Sharpness + Plan A Whole-Body Life)
      - Layer 0: Plumb-straight snowy winter window (rotation === 0 ALWAYS!)
      - Layer 1: Single Unbroken 64x64 Portrait Mesh using pristine untouched 10 original rinne_face_*.webp
                 + Crisp LinearFilter (zero 384px mipmap blur!) + Original hand-drawn alpha (zero chin/neck black edge!)
                 + Whole-Body 2.5D Hierarchical Motion (breathing, delayed shoulder turn, waist sway, shy hunch,
                   2.5D cylindrical head-turn warp, living hand gesture, unbroken C1 bangs/side-hair/cloak flow)
                 + Live Skin-Matched 8-Viseme Lip-Sync (native pause mouth preserved + zero pale sticker box!)
      - Layer 2: 3-Stage Zero-Bleed Independent Side-Braid Pendulum (0% double-edge at rest, smooth swing on drag!)
   ============================================================================ */
function buildTwoLayerLive2DCharacter() {
  const container = new THREE.Group();
  const loader = new THREE.TextureLoader();

  // Crisp LinearFilter (no mipmap downsampling blur on 768x768 anime lineart!)
  const loadTex = (url, isMask = false) => {
    const tx = loader.load(url);
    tx.colorSpace = isMask ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tx.minFilter = THREE.LinearFilter;
    tx.magFilter = THREE.LinearFilter;
    tx.generateMipmaps = false;
    return tx;
  };

  // Layer 0: Stationary plumb-straight snowy-window wall (rotation === 0 ALWAYS!)
  const bgTex = loadTex("/static/mascots/rinne_bg_window.webp?v=4");
  const bgGeo = new THREE.PlaneGeometry(3.04, 3.04, 1, 1);
  const bgMat = new THREE.MeshBasicMaterial({ map: bgTex, depthWrite: false });
  const bgMesh = new THREE.Mesh(bgGeo, bgMat);
  bgMesh.position.set(0, 0, -0.44);
  bgMesh.rotation.set(0, 0, 0);
  bgMesh.renderOrder = 0;
  container.add(bgMesh);

  // All 10 untouched original hand-drawn faces + pristine release auxiliary assets
  const textures = {};
  for (const k of FACE_KEYS) {
    textures[k] = loadTex(`/static/mascots/rinne_face_${k}.webp?v=3`);
  }
  const maskTex       = loadTex("/static/mascots/rinne_live2d_mask.png?v=5", true);
  const underPatchTex = loadTex("/static/mascots/rinne_underlayer_patch.webp?v=6");
  const layerMaskTex  = loadTex("/static/mascots/rinne_layer_masks.png?v=6", true);
  const braidTex      = loadTex("/static/mascots/rinne_layer_braid.webp?v=4");
  const mouthAtlasTex = loadTex("/static/mascots/rinne_mouth_atlas.webp?v=8");

  const buildCurvedPortraitGeo = (segX, segY) => {
    const geo = new THREE.PlaneGeometry(2.38, 2.38, segX, segY);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const dHead = Math.hypot((px + 0.03) * 1.12, (py - 0.16) * 1.02);
      const headBump = Math.exp(-dHead * dHead * 2.1) * 0.18;
      const dTorso = Math.hypot((px + 0.01) * 0.85, (py + 0.62) * 1.15);
      const torsoBump = Math.exp(-dTorso * dTorso * 1.5) * 0.11;
      pos.setZ(i, headBump + torsoBump);
    }
    geo.computeVertexNormals();
    return geo;
  };

  const uniforms = {
    uTexPrev:       { value: textures.calm_smirk },
    uTexCurr:       { value: textures.calm_smirk },
    uTexBlink:      { value: textures.blink_closed },
    uMask:          { value: maskTex },
    uUnderPatch:    { value: underPatchTex },
    uLayerMask:     { value: layerMaskTex },
    uBraidTex:      { value: braidTex },
    uMouthAtlas:    { value: mouthAtlasTex },
    uTime:          { value: 0.0 },
    uExprMix:       { value: 1.0 },
    uBlink:         { value: 0.0 },
    uEyeOffset:     { value: new THREE.Vector2(0, 0) },
    uEyeTrackW:     { value: 1.0 },
    uHairSway:      { value: new THREE.Vector2(0, 0) },
    uAmbientBreeze: { value: 0.0 },
    uBangsLift:     { value: 0.0 },
    uBangsSwing:    { value: 0.0 },
    uSideHairL:     { value: new THREE.Vector3(0, 0, 0) },
    uSideHairR:     { value: new THREE.Vector3(0, 0, 0) },
    uBraidSwing:    { value: new THREE.Vector3(0, 0, 0) },
    uHandMove:      { value: new THREE.Vector3(0, 0, 0) },
    uHandExpr:      { value: new THREE.Vector2(0, 0) },
    uClaspGlow:     { value: 0.0 },
    uBlush:         { value: 0.06 },
    uEarBlush:      { value: 0.0 },
    uTouchGlowUv:   { value: new THREE.Vector2(0.50, 0.65) },
    uTouchGlow:     { value: 0.0 },
    uTouchGlowCol:  { value: new THREE.Vector3(0.95, 0.97, 1.0) },
    uMouthIdxCurr:  { value: 0.0 },
    uMouthActive:   { value: 0.0 },
    uBreath:        { value: 0.0 },
    uSquish:        { value: 0.0 },
    uShyHunch:      { value: 0.0 },
    uBodyRot:       { value: new THREE.Vector3(0, 0, 0) },
    uHeadPivotRot:  { value: new THREE.Vector3(0, 0, 0) },
    uLight:         { value: new THREE.Vector2(0, 0) },
    uTint:          { value: new THREE.Vector3(1, 1, 1) },
  };

  // Shared Whole-Body 2.5D Hierarchical Skeletal Transform (100% Unbroken Single Mesh -> ZERO chin/neck black lines!)
  const SHARED_HEAD_DEFORM = `
    vec3 deformBodyHead(vec3 baseP, vec2 uv) {
      vec3 p = baseP;
      float chestW = smoothstep(0.02, 0.44, uv.y);
      float upperTorsoW = smoothstep(0.14, 0.46, uv.y);
      float headWeight = smoothstep(0.35, 0.64, uv.y);

      float bx = clamp(uBodyRot.x, -0.25, 0.25);
      float by = clamp(uBodyRot.y, -0.35, 0.35);
      float bz = clamp(uBodyRot.z, -0.28, 0.28);
      float hx = clamp(uHeadPivotRot.x, -0.25, 0.25);
      float hy = clamp(uHeadPivotRot.y, -0.35, 0.35);
      float hz = clamp(uHeadPivotRot.z, -0.34, 0.34);

      // 1. Deep natural breathing: chest, shoulders & head rise smoothly together
      p.y += uBreath * 0.019 * smoothstep(0.02, 0.78, uv.y);
      p.x *= 1.0 + uBreath * 0.010 * chestW * (1.0 - smoothstep(0.58, 0.85, uv.y));

      // 2. Emotional shoulder hunch (shy / ear-blush / collar tickle — strictly on shoulders, zero head crush!)
      float shy = clamp(uShyHunch, 0.0, 1.0);
      float shEdge = smoothstep(0.09, 0.34, abs(uv.x - 0.50)) * smoothstep(0.10, 0.34, uv.y) * (1.0 - smoothstep(0.42, 0.54, uv.y));
      p.y += shy * 0.022 * shEdge;
      p.x *= 1.0 - shy * 0.022 * upperTorsoW * (1.0 - headWeight * 0.65);

      // 3. Whole-body 2.5D delayed shoulder turn & waist sway
      p.x += by * 0.048 * chestW;
      p.x *= 1.0 - by * 0.10 * clamp(uv.x - 0.50, -0.45, 0.45) * upperTorsoW * (1.0 - headWeight * 0.5);
      p.y += (-bx) * 0.018 * chestW;
      p.z += by * p.x * 0.12 * upperTorsoW;
      vec2 waistPiv = vec2(0.0, -1.24);
      vec2 rWaist = p.xy - waistPiv;
      float rB = bz * 0.26 * chestW;
      float cb = cos(rB), sb = sin(rB);
      p.xy = waistPiv + vec2(rWaist.x * cb - rWaist.y * sb, rWaist.x * sb + rWaist.y * cb);

      // 4. Smooth Head Pivot & True 2.5D Cylindrical Head-Turn Warp (ZERO chin/neck seam!)
      vec2 neckPiv = vec2(-0.012, -0.165);
      vec2 rel = p.xy - neckPiv;
      float rz = hz * headWeight;
      float cz = cos(rz), sz = sin(rz);
      p.xy = neckPiv + vec2(rel.x * cz - rel.y * sz, rel.x * sz + rel.y * cz);

      vec2 relPost = p.xy - neckPiv;
      float farComp = 1.0 - hy * 0.12 * clamp(relPost.x, -0.75, 0.75) * headWeight;
      p.x = neckPiv.x + relPost.x * farComp;
      vec2 dDom = (uv - vec2(0.48, 0.58)) / vec2(0.24, 0.24);
      float domeW = exp(-dot(dDom, dDom)) * headWeight;
      p.x += hy * (0.042 * headWeight + 0.048 * domeW);
      p.y += (-hx) * (0.028 * headWeight + 0.032 * domeW);
      p.z += hy * relPost.x * 0.18 * headWeight;

      // 5. Gentle rigid-preserving headpat neck dip (never flattens skull or squishes like jelly!)
      if (abs(uSquish) > 0.0005) {
        float sq = clamp(uSquish, -0.25, 0.45);
        float neckW = smoothstep(0.28, 0.54, uv.y);
        p.y -= sq * 0.013 * neckW;
        p.z += sq * 0.005 * neckW;
      }
      return p;
    }
  `;

  // --- Layer 1: Single Unbroken Pristine Portrait Mesh (64x64) ---
  const charGeo = buildCurvedPortraitGeo(64, 64);
  const charMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float uBreath, uSquish, uShyHunch, uAmbientBreeze, uTime;
      uniform float uBangsLift, uBangsSwing;
      uniform vec2  uHandExpr, uHairSway;
      uniform vec3  uBodyRot, uHeadPivotRot, uSideHairL, uSideHairR, uHandMove;
      varying vec2 vUv;
      varying float vDepth;
      ${SHARED_HEAD_DEFORM}
      void main() {
        vUv = uv;
        vec3 p = deformBodyHead(position, uv);

        // Restrained C1-smooth crown & upper bangs silk breeze (strictly above eyebrows -> ZERO cut seams, ZERO rubber warp!)
        float bangW = smoothstep(0.700, 0.840, uv.y) * smoothstep(0.955, 0.865, uv.y)
                    * smoothstep(0.26, 0.37, uv.x) * (1.0 - smoothstep(0.61, 0.72, uv.x));
        if (bangW > 0.002) {
          float sw = clamp(uBangsSwing, -0.60, 0.60);
          float lf = clamp(uBangsLift, -0.15, 0.45);
          float bWind = uAmbientBreeze * 0.006 + clamp(uHairSway.x, -0.6, 0.6) * 0.005;
          p.x += (sw * 0.012 + bWind) * bangW;
          p.y += lf * 0.006 * bangW;
          p.z += (abs(sw) * 0.006 + max(0.0, lf) * 0.008) * bangW;
        }

        // Restrained Left Side-Hair Sway (gentle silk flow, ZERO jelly distortion!)
        float lx = 1.0 - smoothstep(0.225, 0.355, uv.x);
        float tL = clamp((0.83 - uv.y) / 0.45, 0.0, 1.0);
        float lyBot = smoothstep(0.27, 0.39, uv.y);
        float bendL = (tL * tL) * lx * lyBot;
        if (bendL > 0.002) {
          vec3 sL = uSideHairL;
          float windL = uAmbientBreeze * 0.014 + clamp(uHairSway.x, -0.6, 0.6) * 0.010;
          vec2 pivL = deformBodyHead(vec3(-0.452, 0.785, 0.0), vec2(0.31, 0.83)).xy;
          vec2 relL = p.xy - pivL;
          float angL = (clamp(sL.x, -0.55, 0.40) * 0.045 + clamp(sL.z, -0.5, 0.5) * 0.016 - clamp(sL.y, -0.35, 0.55) * 0.014 + windL) * bendL;
          float cL = cos(angL), snL = sin(angL);
          p.xy = pivL + vec2(relL.x * cL - relL.y * snL, relL.x * snL + relL.y * cL);
          p.z += abs(sL.x) * 0.009 * bendL;
        }

        // Restrained Right Outer Side-Hair Sway (gentle silk flow, ZERO jelly distortion!)
        float rx = smoothstep(0.660, 0.788, uv.x);
        float tR = clamp((0.83 - uv.y) / 0.45, 0.0, 1.0);
        float ryBot = smoothstep(0.27, 0.39, uv.y);
        float bendR = (tR * tR) * rx * ryBot;
        if (bendR > 0.002) {
          vec3 sR = uSideHairR;
          float windR = uAmbientBreeze * 0.014 + clamp(uHairSway.x, -0.6, 0.6) * 0.010;
          vec2 pivR = deformBodyHead(vec3(0.476, 0.785, 0.0), vec2(0.70, 0.83)).xy;
          vec2 relR = p.xy - pivR;
          float angR = (clamp(sR.x, -0.40, 0.55) * 0.045 + clamp(sR.z, -0.5, 0.5) * 0.016 + clamp(sR.y, -0.35, 0.55) * 0.014 + windR) * bendR;
          float cR = cos(angR), snR = sin(angR);
          p.xy = pivR + vec2(relR.x * cR - relR.y * snR, relR.x * snR + relR.y * cR);
          p.z += abs(sR.x) * 0.009 * bendR;
        }

        // Poised Raised Hand Breathing & Subtle Gesture (natural wrist poise, ZERO rubber stretching!)
        float hxW = smoothstep(0.14, 0.27, uv.x) * (1.0 - smoothstep(0.375, 0.468, uv.x));
        float hyW = smoothstep(0.09, 0.24, uv.y) * (1.0 - smoothstep(0.405, 0.490, uv.y));
        float hw = hxW * hyW;
        if (hw > 0.002) {
          float thinkW = clamp(uHandMove.z, 0.0, 1.0);
          float breathH = sin(uTime * 1.65 - 0.85) * 0.007;
          vec2 hm = clamp(uHandMove.xy, vec2(-0.55), vec2(0.55));
          vec2 he = clamp(uHandExpr, vec2(-0.45), vec2(0.45));
          vec2 wristPiv = deformBodyHead(vec3(-0.476, -0.714, 0.0), vec2(0.30, 0.20)).xy;
          vec2 relH = p.xy - wristPiv;
          float hAng = (hm.x * 0.026 + he.x * 0.022 - thinkW * 0.024) * hw;
          float ch = cos(hAng), sh = sin(hAng);
          p.xy = wristPiv + vec2(relH.x * ch - relH.y * sh, relH.x * sh + relH.y * ch);
          p.y += (breathH + hm.y * 0.012 + he.y * 0.010 + thinkW * 0.011) * hw;
          p.z += (abs(hm.x) * 0.006 + max(0.0, hm.y) * 0.008 + thinkW * 0.008) * hw;
        }

        vDepth = p.z;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uTexPrev, uTexCurr, uTexBlink, uMask, uUnderPatch, uLayerMask, uMouthAtlas;
      uniform float uTime, uExprMix, uBlink, uEyeTrackW;
      uniform float uClaspGlow, uBlush, uEarBlush, uTouchGlow;
      uniform float uMouthIdxCurr, uMouthActive;
      uniform vec2  uEyeOffset, uTouchGlowUv, uLight;
      uniform vec3  uTouchGlowCol, uHeadPivotRot, uBraidSwing, uTint;
      varying vec2 vUv;
      varying float vDepth;

      vec4 sampleFace(sampler2D tex, vec2 uv) {
        return texture2D(tex, clamp(uv, vec2(0.001), vec2(0.999)));
      }
      vec3 sampleFaceMix(vec2 uv, float eMix) {
        return mix(sampleFace(uTexPrev, uv).rgb, sampleFace(uTexCurr, uv).rgb, eMix);
      }
      vec4 sampleMouthFrame(float idx, vec2 localUv) {
        float u = (clamp(idx, 0.0, 7.0) + clamp(localUv.x, 0.005, 0.995)) / 8.0;
        return texture2D(uMouthAtlas, vec2(u, clamp(localUv.y, 0.005, 0.995)));
      }

      void main() {
        vec4 m = texture2D(uMask, vUv);
        float irisM = m.r, blushM = m.b;
        vec4 lm = texture2D(uLayerMask, vUv);
        float braidErase = lm.g;
        float isCloakUnder = lm.b;

        vec2 uv = vUv;

        // Sapphire eye iris tracking (clamped strictly inside eyeball sclera!)
        if (irisM > 0.04 && uEyeTrackW > 0.01) {
          vec2 eyeUv = uv - uEyeOffset * irisM * uEyeTrackW;
          float dstEye = texture2D(uMask, clamp(eyeUv, vec2(0.001), vec2(0.999))).r;
          float clipW = smoothstep(0.08, 0.55, irisM) * smoothstep(0.02, 0.28, dstEye);
          uv = mix(uv, eyeUv, clipW);
        }

        float eMix = smoothstep(0.0, 1.0, clamp(uExprMix, 0.0, 1.0));
        vec4 colPrev = sampleFace(uTexPrev, uv);
        vec4 colCurr = sampleFace(uTexCurr, uv);
        vec4 col = mix(colPrev, colCurr, eMix);
        float alpha = mix(colPrev.a, colCurr.a, eMix);

        // Live glistening specular catchlight shimmer inside her sapphire eyes!
        if (irisM > 0.15 && uEyeTrackW > 0.35 && uBlink < 0.3) {
          float luma = dot(col.rgb, vec3(0.299, 0.587, 0.114));
          float catchMask = smoothstep(0.76, 0.94, luma) * irisM;
          float twinkle = 0.5 + 0.5 * sin(uTime * 3.6 + uv.x * 28.0);
          col.rgb += vec3(0.14, 0.16, 0.20) * catchMask * twinkle * uEyeTrackW;
        }

        // Tight anatomical eye-only blink with linear-space blush-preserving eyelid skin transfer
        // (ZERO pale cutout patches on shy_avert / pout_hmph / sleepy_daze / curious_wide!)
        if (uBlink > 0.005) {
          vec2 dl = (vUv - vec2(0.382, 0.596)) / vec2(0.062, 0.040);
          vec2 dr = (vUv - vec2(0.548, 0.613)) / vec2(0.065, 0.037);
          float eyeMask = max(
            1.0 - smoothstep(0.68, 1.05, dot(dl, dl)),
            1.0 - smoothstep(0.68, 1.05, dot(dr, dr))
          );
          float blinkW = smoothstep(0.16, 0.84, clamp(uBlink, 0.0, 1.0)) * eyeMask;
          if (blinkW > 0.002) {
            vec3 blCol = sampleFace(uTexBlink, vUv).rgb;
            vec3 liveL = sampleFaceMix(vec2(0.382, 0.556), eMix);
            vec3 liveR = sampleFaceMix(vec2(0.548, 0.572), eMix);
            vec3 refL  = max(sampleFace(uTexBlink, vec2(0.382, 0.556)).rgb, vec3(0.08));
            vec3 refR  = max(sampleFace(uTexBlink, vec2(0.548, 0.572)).rgb, vec3(0.08));
            float sideSel = smoothstep(0.45, 0.49, vUv.x);
            vec3 blushRatio = mix(clamp(liveL / refL, vec3(0.72), vec3(1.15)), clamp(liveR / refR, vec3(0.72), vec3(1.15)), sideSel);
            // Protect dark closed eyelashes AND silver bangs hair (only tint peach eyelid skin!)
            float isBlSkin = smoothstep(0.55, 0.78, blCol.r) * smoothstep(0.44, 0.66, blCol.g)
                           * smoothstep(0.08, 0.20, blCol.r - blCol.b);
            float eyeCY = mix(0.596, 0.613, sideSel);
            float lowerFade = 1.0 - smoothstep(eyeCY - 0.015, eyeCY + 0.025, vUv.y);
            vec3 matchedBlink = blCol * mix(vec3(1.0), blushRatio, isBlSkin * lowerFade);
            col.rgb = mix(col.rgb, matchedBlink, blinkW);
          }
        }

        // 3-Stage Zero-Bleed Handoff for Side-Braid ONLY (at rest: 100.00% untouched native portrait!)
        float braidMotion = abs(uBraidSwing.x) + abs(uBraidSwing.y);
        float braidEraseGate = smoothstep(0.012, 0.022, braidMotion);
        float effBraidErase = braidErase * braidEraseGate;
        if (effBraidErase > 0.01) {
          vec4 up = texture2D(uUnderPatch, vUv);
          if (isCloakUnder < 0.5) {
            alpha *= (1.0 - effBraidErase);
          } else if (up.a > 0.05) {
            col.rgb = mix(col.rgb, up.rgb, effBraidErase);
          }
        }
        if (alpha < 0.02) discard;

        // Adaptive Live-Skin-Matched 8-Viseme Lip-Sync (native mouth on pauses + linear-space blush-matched perimeter!)
        if (uMouthActive > 0.005) {
          vec2 mLocal = vec2((vUv.x - 0.395833) / 0.187500, (vUv.y - 0.406250) / 0.145833);
          if (mLocal.x > 0.0 && mLocal.x < 1.0 && mLocal.y > 0.0 && mLocal.y < 1.0) {
            vec4 mp = sampleMouthFrame(uMouthIdxCurr, mLocal);
            float mAlpha = mp.a * clamp(uMouthActive, 0.0, 1.0);
            if (mAlpha > 0.005) {
              // Sample live face skin in linear space: use clean mouth-level perimeter (0.478) around the lips
              // and only blend upper cheek blush at the very top fringe (mLocal.y > 0.74) -> ZERO pink ring on shy_avert!
              vec3 midSkin  = 0.5 * (sampleFaceMix(vec2(0.422, 0.478), eMix) + sampleFaceMix(vec2(0.552, 0.478), eMix));
              vec3 topSkin  = 0.5 * (sampleFaceMix(vec2(0.435, 0.530), eMix) + sampleFaceMix(vec2(0.545, 0.530), eMix));
              vec3 chinSkin = sampleFaceMix(vec2(0.488, 0.435), eMix);
              vec3 skinLive = mix(chinSkin, midSkin, smoothstep(0.18, 0.52, mLocal.y));
              skinLive = mix(skinLive, topSkin, smoothstep(0.74, 0.95, mLocal.y));
              vec3 skinRef   = max(sampleMouthFrame(uMouthIdxCurr, vec2(0.18, 0.50)).rgb, vec3(0.08));
              vec3 skinRatio = clamp(skinLive / skinRef, vec3(0.88), vec3(1.12));
              // Linear-space detector for bright peach skin around lips (protects dark outline, red tongue & white teeth!)
              float isMouthSkin = smoothstep(0.58, 0.80, mp.r) * smoothstep(0.46, 0.68, mp.g)
                                * smoothstep(0.08, 0.20, mp.r - mp.b)
                                * (1.0 - smoothstep(0.24, 0.40, mp.r - mp.g));
              vec3 matchedMouth = mp.rgb * mix(vec3(1.0), skinRatio, isMouthSkin);
              col.rgb = mix(col.rgb, matchedMouth, mAlpha);
            }
          }
        }

        // Dynamic anime hair crown highlight halo (天使光环)
        float crownBand = smoothstep(0.73, 0.81, vUv.y) * smoothstep(0.92, 0.84, vUv.y);
        float isSilver = smoothstep(0.14, 0.04, abs(col.r - col.b)) * smoothstep(0.54, 0.72, col.b);
        if (crownBand * isSilver > 0.02) {
          float haloX = 0.47 + uLight.x * 0.065 - clamp(uHeadPivotRot.y, -0.35, 0.35) * 0.09;
          float halo = exp(-pow((vUv.x - haloX) / 0.115, 2.0)) * crownBand * isSilver;
          col.rgb += vec3(0.07, 0.08, 0.10) * halo;
        }

        if (uBlush > 0.02 && blushM > 0.01) {
          col.rgb = mix(col.rgb, vec3(0.99, 0.62, 0.69), clamp(blushM * uBlush * 0.42, 0.0, 0.46));
        }

        if (uEarBlush > 0.01) {
          vec2 ed = (vUv - vec2(0.666, 0.598)) / vec2(0.026, 0.044);
          float earSpot = 1.0 - smoothstep(0.25, 1.15, dot(ed, ed));
          float isSkin = smoothstep(0.04, 0.14, col.r - col.b);
          col.rgb = mix(col.rgb, vec3(0.99, 0.54, 0.62), clamp(earSpot * isSkin * uEarBlush * 0.58, 0.0, 0.52));
        }

        if (uTouchGlow > 0.01) {
          float td = length(vUv - uTouchGlowUv);
          float tAura = exp(-td * td * 95.0) * clamp(uTouchGlow, 0.0, 1.0);
          col.rgb = mix(col.rgb, clamp(col.rgb + uTouchGlowCol * 0.20, 0.0, 1.0), tAura * 0.50);
        }

        // Silver crescent-moon brooch passive glint + active moonlight burst
        vec2 cd = vUv - vec2(0.474, 0.230);
        float cDist = length(cd);
        col.rgb += vec3(0.75, 0.88, 1.0) * (0.06 + 0.05 * sin(uTime * 2.4)) * exp(-cDist * cDist * 680.0);
        if (uClaspGlow > 0.01) {
          float aura = exp(-cDist * cDist * 460.0);
          float starCross = (exp(-abs(cd.x) * 210.0) * exp(-abs(cd.y) * 34.0)
                          +  exp(-abs(cd.y) * 210.0) * exp(-abs(cd.x) * 34.0)) * 0.58;
          float twinkle = 0.80 + 0.20 * sin(uTime * 11.0);
          float gCap = min(1.15, uClaspGlow);
          col.rgb += vec3(0.74, 0.89, 1.0) * (aura * 0.48 + starCross * 0.44) * gCap * twinkle;
        }

        float rim = smoothstep(0.02, 0.22, vDepth);
        float glint = clamp((vUv.x - 0.48) * uLight.x * 0.065 + (vUv.y - 0.5) * uLight.y * 0.045, -0.022, 0.042);
        float lampPulse = 0.88 + 0.12 * sin(uTime * 2.3 + sin(uTime * 0.9));
        col.rgb = col.rgb * mix(vec3(1.0), uTint, 0.42)
                + vec3(1.00, 0.86, 0.68) * smoothstep(0.55, 0.22, vUv.x) * 0.016 * lampPulse
                + vec3(0.76, 0.88, 1.00) * smoothstep(0.45, 0.78, vUv.x) * 0.014
                + vec3(0.95, 0.97, 1.00) * glint * rim;
        gl_FragColor = vec4(col.rgb, alpha);
      }
    `,
  });

  // --- Layer 2: 3-Stage Zero-Bleed Independent Side-Braid Pendulum (Discards 100% at rest!) ---
  const braidGeo = buildCurvedPortraitGeo(20, 32);
  const braidMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float uBreath, uSquish, uShyHunch, uAmbientBreeze;
      uniform vec2  uHairSway;
      uniform vec3  uBodyRot, uHeadPivotRot, uBraidSwing;
      varying vec2 vUv;
      varying float vDepth;
      ${SHARED_HEAD_DEFORM}
      void main() {
        vUv = uv;
        vec3 p = deformBodyHead(position, uv);
        float braidMotion = abs(uBraidSwing.x) + abs(uBraidSwing.y);
        float braidDeformGate = smoothstep(0.018, 0.036, braidMotion);
        float bT = clamp((0.56 - uv.y) / 0.30, 0.0, 1.0);
        float bend = pow(bT, 1.22) * braidDeformGate;
        vec2 earPivot = deformBodyHead(vec3(0.3927, 0.1428, 0.0), vec2(0.665, 0.56)).xy;
        vec2 rel = p.xy - earPivot;
        float effBx = clamp(uBraidSwing.x, -0.75, 0.75);
        float effBy = clamp(uBraidSwing.y, -0.22, 0.50);
        float tipLag = clamp(uBraidSwing.z, -0.75, 0.75);
        float ang = (effBx * 0.17 + uAmbientBreeze * 0.025 + clamp(uHairSway.x, -0.6, 0.6) * 0.02) * bend
                  + tipLag * 0.055 * pow(bT, 2.30) * braidDeformGate;
        float cb = cos(ang), sb = sin(ang);
        p.xy = earPivot + vec2(rel.x * cb - rel.y * sb, rel.x * sb + rel.y * cb);
        p.y += effBy * 0.038 * bend;
        p.z += 0.020 + (abs(effBx) * 0.028 + max(0.0, effBy) * 0.030) * bend;
        vDepth = p.z;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uBraidTex;
      uniform vec2  uLight;
      uniform vec3  uBraidSwing, uTint;
      varying vec2 vUv;
      varying float vDepth;
      void main() {
        float braidMotion = abs(uBraidSwing.x) + abs(uBraidSwing.y);
        float braidActive = smoothstep(0.004, 0.014, braidMotion);
        if (braidActive < 0.005) discard;
        vec4 col = texture2D(uBraidTex, vUv);
        col.a *= braidActive;
        if (col.a < 0.02) discard;
        float rim = smoothstep(0.02, 0.24, vDepth);
        float glint = clamp((vUv.x - 0.48) * uLight.x * 0.065 + (vUv.y - 0.5) * uLight.y * 0.045, -0.022, 0.042);
        col.rgb = col.rgb * mix(vec3(1.0), uTint, 0.42) + vec3(0.95, 0.97, 1.0) * glint * rim;
        gl_FragColor = col;
      }
    `,
  });

  const charGroup = new THREE.Group();
  charGroup.position.set(0, -0.02, 0.04);

  const charMesh = new THREE.Mesh(charGeo, charMat);
  charMesh.renderOrder = 1;
  const braidMesh = new THREE.Mesh(braidGeo, braidMat);
  braidMesh.renderOrder = 2;

  charGroup.add(charMesh);
  charGroup.add(braidMesh);
  container.add(charGroup);

  return {
    root: container,
    bgMesh,
    charMesh: charGroup,
    braidMesh,
    uniforms,
    textures,
    geometries: [bgGeo, charGeo, braidGeo],
    materials: [bgMat, charMat, braidMat],
    allTextures: [
      bgTex,
      maskTex,
      underPatchTex,
      layerMaskTex,
      braidTex,
      mouthAtlasTex,
      ...Object.values(textures),
    ],
    curTint: new THREE.Vector3(1, 1, 1),
    curEyeTrackW: 1.0,
  };
}

/* ============================================================================
   2. Three.js Stage Setup, Layered 3D Snow & Custom VRM / GLB Loader
   ============================================================================ */
function createSnowField(count, zMin, zMax, size, opacity) {
  const sPos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    sPos[i * 3 + 0] = (Math.random() - 0.5) * 2.8;
    sPos[i * 3 + 1] = (Math.random() - 0.5) * 2.6;
    sPos[i * 3 + 2] = zMin + Math.random() * (zMax - zMin);
  }
  const sGeo = new THREE.BufferGeometry();
  sGeo.setAttribute("position", new THREE.BufferAttribute(sPos, 3));
  const sMat = new THREE.PointsMaterial({ color: 0xffffff, size, transparent: true, opacity, depthWrite: false });
  return new THREE.Points(sGeo, sMat);
}

function _buildVrmSnowBackdrop() {
  const loader = new THREE.TextureLoader();
  const bgTex = loader.load("/static/mascots/rinne_bg_window.webp?v=4");
  bgTex.colorSpace = THREE.SRGBColorSpace;
  bgTex.minFilter = THREE.LinearFilter;
  bgTex.magFilter = THREE.LinearFilter;
  bgTex.generateMipmaps = false;
  const bgGeo = new THREE.PlaneGeometry(1.78, 1.78);
  const bgMat = new THREE.MeshBasicMaterial({
    map: bgTex,
    toneMapped: false,
    depthWrite: false,
    transparent: false,
  });
  const mesh = new THREE.Mesh(bgGeo, bgMat);
  mesh.renderOrder = -20;
  mesh.visible = false;
  return mesh;
}

function _ensureVrmSnowBackdrop() {
  if (!vrmBgMesh && scene) {
    vrmBgMesh = _buildVrmSnowBackdrop();
    scene.add(vrmBgMesh);
  }
  return vrmBgMesh;
}

function _syncRendererPixelRatio() {
  if (!renderer) return;
  const dpr = window.devicePixelRatio || 1;
  // Supersample Live2D to >=1.75x (crisp 768px anime lineart on 1x/1.25x screens), cap heavy 3D VRM at native <=2x
  const targetDpr = activeMode === "builtin"
    ? Math.max(1.75, Math.min(dpr, 2.25))
    : Math.min(dpr, 2);
  renderer.setPixelRatio(targetDpr);
}

function _configureStageForMode(mode) {
  if (!camera) return;
  _syncRendererPixelRatio();
  if (mode === "vrm") {
    const bg = _ensureVrmSnowBackdrop();
    camera.fov = 24;
    camera.updateProjectionMatrix();
    // Luminous warm-peach anime cel lighting (warm ground bounce eliminates muddy cheek shadow!)
    if (vrmLightHemi) { vrmLightHemi.color.setHex(0xfffdf9); vrmLightHemi.groundColor.setHex(0xdcbba8); vrmLightHemi.intensity = 0.80; }
    if (vrmLightKey) { vrmLightKey.color.setHex(0xfff6ef); vrmLightKey.intensity = 0.92; vrmLightKey.position.set(1.2, 2.0, 2.6); }
    if (vrmLightRim) { vrmLightRim.color.setHex(0xacc8fa); vrmLightRim.intensity = 0.34; vrmLightRim.position.set(-1.8, 1.5, -1.5); }
    if (snowBackPoints) {
      snowBackPoints.position.set(0, vrmCameraTargetY, -0.58);
      snowBackPoints.scale.setScalar(0.56);
      if (snowBackPoints.material) snowBackPoints.material.size = 0.014;
    }
    if (snowFrontPoints) {
      snowFrontPoints.position.set(0, vrmCameraTargetY, 0.38);
      snowFrontPoints.scale.setScalar(0.42);
      if (snowFrontPoints.material) snowFrontPoints.material.size = 0.011;
    }
    if (bg) {
      bg.position.set(0, vrmCameraTargetY, -1.22);
      bg.rotation.set(0, 0, 0);
      bg.visible = !isWidgetMode;
    }
  } else {
    const bg = mode === "glb" ? _ensureVrmSnowBackdrop() : vrmBgMesh;
    camera.fov = 31;
    camera.updateProjectionMatrix();
    if (vrmLightHemi) { vrmLightHemi.color.setHex(0xf6f9ff); vrmLightHemi.groundColor.setHex(0x7c86a8); vrmLightHemi.intensity = 1.35; }
    if (vrmLightKey) { vrmLightKey.color.setHex(0xfff8f4); vrmLightKey.intensity = 1.20; vrmLightKey.position.set(2.2, 3.0, 2.8); }
    if (vrmLightRim) { vrmLightRim.color.setHex(0xb8d4ff); vrmLightRim.intensity = 0.65; vrmLightRim.position.set(-2.5, 1.6, -2.0); }
    if (snowBackPoints) {
      snowBackPoints.position.set(0, 0, 0);
      snowBackPoints.scale.setScalar(1.0);
      if (snowBackPoints.material) snowBackPoints.material.size = 0.024;
    }
    if (snowFrontPoints) {
      snowFrontPoints.position.set(0, 0, 0);
      snowFrontPoints.scale.setScalar(1.0);
      if (snowFrontPoints.material) snowFrontPoints.material.size = 0.020;
    }
    if (bg) bg.visible = mode === "glb" && !isWidgetMode;
  }
}

async function initThreeStage() {
  if (isInitialized || !stageEl) return;
  if (!(await ensureThreeLoaded())) return;
  if (isInitialized || !stageEl) return;

  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false, powerPreference: "default" });
  } catch (err) {
    renderer = null;
    if (typeof window.toast === "function") window.toast("雪窗 WebGL 初始化失败，请检查显卡驱动或硬件加速设置", true);
    return;
  }

  // Handle Windows DX fullscreen Alt-Tab / GPU TDR context loss gracefully!
  renderer.domElement.addEventListener("webglcontextlost", (ev) => {
    ev.preventDefault();
    stopLoop();
  });
  renderer.domElement.addEventListener("webglcontextrestored", () => {
    resizeRenderer();
    startLoop();
  });

  _syncRendererPixelRatio();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  stageEl.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  const w = Math.max(240, stageEl.clientWidth || 336);
  const h = Math.max(240, stageEl.clientHeight || 336);
  camera = new THREE.PerspectiveCamera(31, w / h, 0.1, 40);
  camera.position.set(0, 0.0, 3.92);
  camera.lookAt(0, 0.0, 0);
  renderer.setSize(w, h, false);

  vrmLightHemi = new THREE.HemisphereLight(0xf6f9ff, 0x7c86a8, 1.35);
  scene.add(vrmLightHemi);
  vrmLightKey = new THREE.DirectionalLight(0xfff8f4, 1.20);
  vrmLightKey.position.set(2.2, 3.0, 2.8);
  scene.add(vrmLightKey);
  vrmLightRim = new THREE.DirectionalLight(0xb8d4ff, 0.65);
  vrmLightRim.position.set(-2.5, 1.6, -2.0);
  scene.add(vrmLightRim);

  lookTargetObj = new THREE.Object3D();
  lookTargetObj.position.set(0, 1.44, 1.8);
  scene.add(lookTargetObj);

  snowBackPoints = createSnowField(26, -0.34, -0.10, 0.024, 0.55);
  snowFrontPoints = createSnowField(12, 0.18, 0.42, 0.020, 0.34);
  scene.add(snowBackPoints);
  scene.add(snowFrontPoints);

  loadBuiltinCharacter();

  clock = new THREE.Clock();
  isInitialized = true;
  startLoop();
}

function _disposeMaterialTextures(mat) {
  if (!mat) return;
  const texProps = [
    "map", "alphaMap", "aoMap", "bumpMap", "displacementMap", "emissiveMap",
    "envMap", "lightMap", "metalnessMap", "normalMap", "roughnessMap", "specularMap",
  ];
  for (const prop of texProps) {
    if (mat[prop] && typeof mat[prop].dispose === "function") {
      try { mat[prop].dispose(); } catch { }
    }
  }
  if (mat.uniforms) {
    for (const u of Object.values(mat.uniforms)) {
      if (u && u.value && u.value.isTexture && typeof u.value.dispose === "function") {
        try { u.value.dispose(); } catch { }
      }
    }
  }
}

function _disposeThreeObject(obj) {
  if (!obj) return;
  const disposedTex = new Set();
  obj.traverse((child) => {
    if (child.geometry && typeof child.geometry.dispose === "function") {
      try { child.geometry.dispose(); } catch { }
    }
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const val of Object.values(mat)) {
          if (val && val.isTexture && !disposedTex.has(val)) {
            disposedTex.add(val);
            try { val.dispose(); } catch { }
          }
        }
        _disposeMaterialTextures(mat);
        try { mat.dispose(); } catch { }
      }
    }
  });
}

function clearActiveModels() {
  if (builtinRig) {
    if (builtinRig.root && scene) scene.remove(builtinRig.root);
    for (const geo of (builtinRig.geometries || [])) {
      try { geo.dispose(); } catch { }
    }
    for (const mat of (builtinRig.materials || [])) {
      try { mat.dispose(); } catch { }
    }
    const seenTex = new Set();
    for (const tex of (builtinRig.allTextures || [])) {
      if (tex && !seenTex.has(tex)) {
        seenTex.add(tex);
        try { tex.dispose(); } catch { }
      }
    }
    builtinRig = null;
  }
  if (vrmMouseCollider && scene) {
    scene.remove(vrmMouseCollider);
    vrmMouseCollider = null;
    vrmMouseColliderShape = null;
  }
  vrmHairJoints = [];
  vrmCachedBones = null;
  vrmHandWaveTimer = 0;
  for (const k of _VRM_EXPR_KEYS) vrmExprWeights[k] = 0;
  for (const k of _VRM_VISEME_KEYS) vrmVisWeights[k] = 0;
  if (currentVrm) {
    if (currentVrm.lookAt) currentVrm.lookAt.target = null;
    if (scene) scene.remove(currentVrm.scene);
    try { if (VRMUtils) VRMUtils.deepDispose(currentVrm.scene); } catch { }
    currentVrm = null;
  }
  if (currentGlb) {
    if (scene) scene.remove(currentGlb);
    _disposeThreeObject(currentGlb);
    currentGlb = null;
  }
}

function loadBuiltinCharacter() {
  if (!scene || !camera) return false;
  modelLoadSeq++;
  clearActiveModels();
  activeMode = "builtin";
  activeModelName = "builtin";
  builtinRig = buildTwoLayerLive2DCharacter();
  scene.add(builtinRig.root);
  _configureStageForMode("builtin");
  camera.position.set(0, 0.0, 3.92);
  camera.lookAt(0, 0.0, 0);
  updateHeaderTitle("凛音");
  return true;
}

function _applyGracefulVrmRestPose(hum) {
  if (!hum) return;
  const setRot = (name, x, y, z) => {
    const n = hum.getNormalizedBoneNode(name);
    if (n) n.rotation.set(x, y, z);
  };
  // VRM 1.0 normalized bone convention (after rotateVRM0):
  //   leftUpperArm (+Z rotates DOWN from T-pose), rightUpperArm (-Z rotates DOWN from T-pose)!
  setRot("leftShoulder", 0.0, 0.0, 0.06);
  setRot("rightShoulder", 0.0, 0.0, -0.06);
  setRot("leftUpperArm", 0.06, 0.08, 1.24);
  setRot("rightUpperArm", 0.10, -0.10, -1.20);
  setRot("leftLowerArm", 0.0, 0.24, 0.10);
  setRot("rightLowerArm", 0.0, -0.34, -0.14);
  setRot("leftHand", 0.04, 0.0, 0.06);
  setRot("rightHand", 0.06, 0.0, -0.06);
  // Subtle natural relaxed finger curl
  for (const side of ["left", "right"]) {
    const s = side === "left" ? 1 : -1;
    for (const f of ["Index", "Middle", "Ring", "Little"]) {
      setRot(`${side}${f}Proximal`, 0, 0, s * 0.24);
      setRot(`${side}${f}Intermediate`, 0, 0, s * 0.30);
      setRot(`${side}${f}Distal`, 0, 0, s * 0.18);
    }
  }
}

function _setupVrmRig(vrm, displayName) {
  try { VRMUtils.removeUnnecessaryVertices(vrm.scene); } catch { }
  try { VRMUtils.removeUnnecessaryJoints(vrm.scene); } catch { }
  try { VRMUtils.rotateVRM0(vrm); } catch { }
  vrm.scene.traverse((obj) => {
    obj.frustumCulled = false;
  });
  scene.add(vrm.scene);
  currentVrm = vrm;
  activeMode = "vrm";

  // Resolve VRM 0.x / 1.0 expression keys case-insensitively (e.g. "Surprised" vs "surprised")
  for (const k of Object.keys(vrmExprKeyMap)) vrmExprKeyMap[k] = k;
  const eMap = vrm.expressionManager && vrm.expressionManager.expressionMap;
  if (eMap) {
    const lowerToActual = new Map(Object.keys(eMap).map((k) => [k.toLowerCase(), k]));
    for (const k of Object.keys(vrmExprKeyMap)) {
      if (lowerToActual.has(k)) vrmExprKeyMap[k] = lowerToActual.get(k);
    }
  }

  const hum = vrm.humanoid;
  if (hum) {
    _applyGracefulVrmRestPose(hum);
    vrm.update(0.016);
    vrm.scene.updateMatrixWorld(true);

    const headNode = hum.getNormalizedBoneNode("head");
    const chestNode = hum.getNormalizedBoneNode("upperChest") || hum.getNormalizedBoneNode("chest");
    if (headNode) headNode.getWorldPosition(vrmHeadWorld);
    if (chestNode) chestNode.getWorldPosition(vrmChestWorld);

    // Balanced close-up anime bust-up portrait framing for user-imported VRM models
    vrmCameraTargetY = vrmHeadWorld.y - 0.018;
    _configureStageForMode("vrm");
    camera.position.set(0, vrmHeadWorld.y + 0.004, 1.16);
    camera.lookAt(0, vrmCameraTargetY, 0);
    if (lookTargetObj) lookTargetObj.position.set(0, vrmHeadWorld.y + 0.04, 1.65);
  } else {
    vrmCameraTargetY = 1.36;
    _configureStageForMode("vrm");
  }

  if (vrm.lookAt) vrm.lookAt.target = lookTargetObj;

  // Register live 3D Mouse Hair-Strand SpringBone Collider across ALL non-bust hair/ribbon chains!
  vrmMouseColliderShape = new VRMSpringBoneColliderShapeSphere({
    offset: new THREE.Vector3(0, 0, 0),
    radius: 0.001,
  });
  vrmMouseCollider = new VRMSpringBoneCollider(vrmMouseColliderShape);
  vrmMouseCollider.position.set(0, -10, 0);
  scene.add(vrmMouseCollider);
  vrmColliderPos.set(0, -10, 0);
  vrmColliderTarget.set(0, -10, 0);
  vrmColliderRadiusCur = 0.0;
  vrmHairWind.set(0, 0, 0);
  vrmHairJoints = [];

  if (vrm.springBoneManager && vrm.springBoneManager.joints) {
    const mouseGroup = { colliders: [vrmMouseCollider] };
    const headY = vrmHeadWorld.y || 1.44;
    for (const joint of vrm.springBoneManager.joints) {
      const bName = (joint && joint.bone && joint.bone.name) ? String(joint.bone.name) : "";
      if (/bust|breast|boob|chest/i.test(bName)) continue;
      // Attach our dynamic mouse sphere collider directly to this spring joint!
      if (!Array.isArray(joint.colliderGroups)) joint.colliderGroups = [];
      joint.colliderGroups.push(mouseGroup);
      const wp = new THREE.Vector3();
      try { joint.bone.getWorldPosition(wp); } catch { }
      const isHair = /hair/i.test(bName) || wp.y > headY - 0.16;
      if (isHair) {
        vrmHairJoints.push({
          joint,
          origGravDir: joint.settings.gravityDir ? joint.settings.gravityDir.clone() : new THREE.Vector3(0, -1, 0),
          origGravPower: Number(joint.settings.gravityPower || 0.04),
          origStiff: Number(joint.settings.stiffness || 0.5),
          isFront: wp.z > (vrmHeadWorld.z + 0.04),
        });
      }
    }
  }

  // Reset SpringBones cleanly AFTER rest pose so hair starts 100% symmetrical with zero initial swing!
  vrm.scene.updateMatrixWorld(true);
  vrmMouseCollider.updateMatrixWorld(true);
  if (vrm.springBoneManager && typeof vrm.springBoneManager.reset === "function") {
    try { vrm.springBoneManager.reset(); } catch { }
  }
  for (let i = 0; i < 6; i++) {
    try { vrm.update(0.016); } catch { }
  }
  updateHeaderTitle(displayName);
}

function setLoading(show, text = "正在加载...") {
  if (!loadingEl) return;
  loadingEl.textContent = text;
  loadingEl.classList.toggle("show", Boolean(show));
}

async function loadLocalCustomModel(filename, url) {
  if (!scene) await initThreeStage();
  if (!scene) return false;
  if (!(await ensureVrmLoadersLoaded())) return false;
  const mySeq = ++modelLoadSeq;
  setLoading(true, `正在加载 ${filename}...`);
  try {
    const loader = new GLTFLoader();
    const isVrm = /\.vrm$/i.test(filename);
    if (isVrm) loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    if (mySeq !== modelLoadSeq) {
      if (isVrm && gltf.userData && gltf.userData.vrm) {
        try { VRMUtils.deepDispose(gltf.userData.vrm.scene); } catch { }
      } else if (gltf && gltf.scene) {
        _disposeThreeObject(gltf.scene);
      }
      return false;
    }
    clearActiveModels();
    activeModelName = filename;

    if (isVrm && gltf.userData && gltf.userData.vrm) {
      _setupVrmRig(gltf.userData.vrm, filename.replace(/\.(vrm|glb)$/i, ""));
      const hum = gltf.userData.vrm.humanoid;
      if (hum) {
        vrmCachedBones = {
          head: hum.getNormalizedBoneNode("head"),
          neck: hum.getNormalizedBoneNode("neck"),
          spine: hum.getNormalizedBoneNode("spine"),
          chest: hum.getNormalizedBoneNode("chest"),
          lSh: hum.getNormalizedBoneNode("leftShoulder"),
          rSh: hum.getNormalizedBoneNode("rightShoulder"),
          rUpper: hum.getNormalizedBoneNode("rightUpperArm"),
          rLower: hum.getNormalizedBoneNode("rightLowerArm"),
          rHand: hum.getNormalizedBoneNode("rightHand"),
          lUpper: hum.getNormalizedBoneNode("leftUpperArm"),
          lLower: hum.getNormalizedBoneNode("leftLowerArm"),
        };
      }
      triggerDialogue({ zh: "新形象已经换好了，移鼠看看我的眼神和发丝吧。", ja: "着替え終わったよ。カーソルで髪や目線を試してみてね。", mood: "smile" });
    } else {
      const root = gltf.scene;
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const scale = 1.35 / Math.max(0.01, size.x, size.y, size.z);
      root.scale.setScalar(scale);
      root.position.sub(center.multiplyScalar(scale));
      scene.add(root);
      currentGlb = root;
      activeMode = "glb";
      _configureStageForMode("glb");
      camera.position.set(0, 0.14, 2.2);
      camera.lookAt(0, 0.04, 0);
      updateHeaderTitle(filename.replace(/\.(vrm|glb)$/i, ""));
      triggerDialogue({ zh: "换上新外观啦，随时可以点击互动。", ja: "新しい姿になったよ、いつでも話しかけてね。", mood: "smile" });
    }
    return true;
  } catch (e) {
    if (mySeq === modelLoadSeq) {
      loadBuiltinCharacter();
      if (typeof window.toast === "function") window.toast("加载模型失败：" + (e.message || e), true);
    }
    return false;
  } finally {
    if (mySeq === modelLoadSeq) setLoading(false);
  }
}

/* ============================================================================
   3. Live2D Continuous Physics & Animation Loop
   ============================================================================ */
function stepSnowField(pts, dt, t, speed, gustX = 0, gustY = 0) {
  if (!pts) return;
  pts.visible = !isWidgetMode;
  if (!pts.visible) return;
  const arr = pts.geometry.attributes.position.array;
  for (let i = 0; i < arr.length; i += 3) {
    arr[i + 1] -= dt * (speed - gustY * 0.45);
    arr[i + 0] += (Math.sin(t * 0.75 + i) * 0.025 + gustX * 0.65) * dt;
    if (arr[i + 1] < -1.35) arr[i + 1] = 1.35;
    else if (arr[i + 1] > 1.35) arr[i + 1] = -1.35;
    if (arr[i + 0] < -1.42) arr[i + 0] = 1.42;
    else if (arr[i + 0] > 1.42) arr[i + 0] = -1.42;
  }
  pts.geometry.attributes.position.needsUpdate = true;
}

/* ============================================================================
   Scheme C · Forced-Alignment 8-Viseme Anime Lip-Sync Engine (ZH + JA Full)
   Viseme Atlas (8 cel frames, zero double-mouth ghosting):
     0: Closed / bilabial (b, p, m) / silence
     1: Soft narrow crack (apical zh/ch/sh/zi/ci/si, f, soft close transition)
     2: Round O (o, uo, ong, お段)
     3: Spread smile I (i, yi, い段)
     4: Clear open A (a, ai, an, あ段)
     5: Emphatic open A+ (high-energy stressed A peaks only)
     6: Tight pursed U (u, ü, wu, う段)
     7: Calm half-open E (e, er, en, え段)
   - Static 2,000 lines (zh 1000 + ja 1000): pre-baked GPU MMS_FA millisecond RLE
   - Dynamic / AI / custom lines (zh + ja): zero-dep Text-Phoneme x Audio Voiced-Island Aligner
   ============================================================================ */
const _VISEME_OPEN_LEVEL = [0.0, 0.22, 0.54, 0.44, 0.78, 0.95, 0.36, 0.56];
const _BUCKET_TO_VISEME = { a: 4, o: 2, u: 6, i: 3, e: 7, s: 1 };

// Exact Japanese Hiragana / Katakana -> [bilabial, visemeId]
const _JA_KANA_ROWS = [
  ["あかさたなはやらかがざだわぁゃアカサタナハヤラカガザダワァャ", 0, 4],
  ["まばぱマバパ", 1, 4],
  ["いきしちにひりぎじぢゐぃイキシチニヒリギジヂヰィ", 0, 3],
  ["みびぴミビピ", 1, 3],
  ["うくすつぬふゆるぐずづぅゅウクスツヌフユルグズヅゥュヴ", 0, 6],
  ["むぶぷムブプ", 1, 6],
  ["えけせてねへれげぜでゑぇエケセテネヘレゲゼデヱェ", 0, 7],
  ["めべぺメベペ", 1, 7],
  ["おこそとのほよろごぞどをぉょオコソトノホヨロゴゾドヲォョ", 0, 2],
  ["もぼぽモボポ", 1, 2],
  ["っッ", 1, 0],
  ["んン", 0, 1],
];
const _JA_KANA_MAP = new Map();
for (const [chars, bilab, vid] of _JA_KANA_ROWS) {
  for (const ch of chars) _JA_KANA_MAP.set(ch, [bilab, vid]);
}

function _buildPhonemeLookupMaps(data) {
  if (!data || typeof data !== "object") return;
  if (data.zh_map && !zhCharVisMap) {
    const m = new Map();
    for (const [k, str] of Object.entries(data.zh_map)) {
      const bilab = k.startsWith("b") ? 1 : 0;
      const vid = _BUCKET_TO_VISEME[bilab ? k.slice(1) : k] ?? 7;
      for (const ch of str) m.set(ch, [bilab, vid]);
    }
    zhCharVisMap = m;
  }
  if (data.ja_map && !jaCharVisMap) {
    const m = new Map();
    for (const [k, str] of Object.entries(data.ja_map)) {
      const bilab = k.startsWith("b") ? 1 : 0;
      const vid = _BUCKET_TO_VISEME[bilab ? k.slice(1) : k] ?? 7;
      for (const ch of str) m.set(ch, [bilab, vid]);
    }
    jaCharVisMap = m;
  }
}

function ensureStaticLipSyncLoaded() {
  if (staticLipSyncData) return Promise.resolve(staticLipSyncData);
  if (staticLipSyncPromise) return staticLipSyncPromise;
  staticLipSyncPromise = fetch("/static/mascots/rinne_static_lipsync.json?v=2")
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (j && (j.zh || j.ja)) {
        staticLipSyncData = j;
        _buildPhonemeLookupMaps(j);
      } else {
        staticLipSyncPromise = null;
      }
      return staticLipSyncData;
    })
    .catch(() => {
      staticLipSyncPromise = null;
      return null;
    });
  return staticLipSyncPromise;
}

function _lookupStaticLipTrack(lineObj, lang) {
  if (!staticLipSyncData || !lineObj || lineObj.id == null) return null;
  if (lineObj.is_dynamic || lineObj.is_ai || lineObj.is_chat || lineObj.text_key) return null;
  const numId = Number(lineObj.id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  const lk = lang === "ja" ? "ja" : "zh";
  const bucket = staticLipSyncData[lk];
  if (!bucket) return null;
  const rle = bucket[String(numId)];
  if (!Array.isArray(rle) || rle.length < 2) return null;
  const fps = Number(staticLipSyncData.fps) || 100;
  return { kind: "rle", fps, rle, duration: (rle[rle.length - 2] || 0) / fps + 0.15 };
}

function _sampleRleViseme(rle, tCs) {
  const n = rle.length >> 1;
  if (n <= 0) return 0;
  if (tCs < rle[0]) return 0;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rle[mid << 1] <= tCs) lo = mid;
    else hi = mid - 1;
  }
  return rle[(lo << 1) + 1] || 0;
}

function _textToClauseVisemes(text, lang) {
  const clauses = String(text || "")
    .split(/[，。！？、；：…,.!?;:\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const cl of clauses) {
    const seq = [];
    let prevVowel = 7;
    for (let i = 0; i < cl.length; i++) {
      const ch = cl[i];
      if (ch === "ー" || ch === "〜" || ch === "~") {
        if (seq.length) seq.push(prevVowel);
        continue;
      }
      if (lang === "ja") {
        const km = _JA_KANA_MAP.get(ch);
        if (km) {
          if (km[0]) seq.push(0); // crisp b/p/m bilabial closure or sokuon
          if (km[1] !== 0) { seq.push(km[1]); prevVowel = km[1]; }
          continue;
        }
        const jm = jaCharVisMap && jaCharVisMap.get(ch);
        if (jm) {
          if (jm[0]) seq.push(0);
          seq.push(jm[1]);
          prevVowel = jm[1];
          continue;
        }
      } else {
        const zm = zhCharVisMap && zhCharVisMap.get(ch);
        if (zm) {
          if (zm[0]) seq.push(0); // crisp b/p/m bilabial closure!
          seq.push(zm[1]);
          prevVowel = zm[1];
          continue;
        }
      }
      // Latin letters / digits fallback (e.g. Steam, RPG, PS5)
      const lo = ch.toLowerCase();
      if (lo === "b" || lo === "p" || lo === "m") seq.push(0);
      else if (lo === "a") { seq.push(4); prevVowel = 4; }
      else if (lo === "o") { seq.push(2); prevVowel = 2; }
      else if (lo === "u" || lo === "w") { seq.push(6); prevVowel = 6; }
      else if (lo === "i" || lo === "y") { seq.push(3); prevVowel = 3; }
      else if (lo === "e") { seq.push(7); prevVowel = 7; }
      else if (/[\u4e00-\u9fff]/.test(ch)) { seq.push(7); prevVowel = 7; }
    }
    if (seq.length) out.push(seq);
  }
  return out;
}

async function _buildLipSyncTrackFromArrayBuffer(arrayBuf, text = "", lang = "zh") {
  if (!arrayBuf || arrayBuf.byteLength < 256 || !audioCtx) return null;
  try {
    const audioBuf = await audioCtx.decodeAudioData(arrayBuf.slice(0));
    const sr = audioBuf.sampleRate || 24000;
    const ch = audioBuf.getChannelData(0);
    const totalLen = ch.length;
    if (totalLen < 256) return null;

    // 10ms RMS grid (matches static RLE 100fps resolution)
    const hopSec = 0.010;
    const hop = Math.max(64, Math.round(sr * hopSec));
    const winLen = Math.min(1024, Math.max(192, Math.round(sr * 0.025)));
    const nCs = Math.max(1, Math.floor((totalLen - winLen) / hop) + 1);

    const rmsArr = new Float32Array(nCs);
    const voicedRms = [];
    for (let f = 0; f < nCs; f++) {
      const off = f * hop;
      if (off + winLen > totalLen) break;
      let sumSq = 0;
      for (let i = 0; i < winLen; i++) {
        const s = ch[off + i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / winLen);
      rmsArr[f] = rms;
      if (rms > 0.010) voicedRms.push(rms);
    }

    let p90 = 0.12, p95 = 0.14;
    if (voicedRms.length >= 5) {
      voicedRms.sort((a, b) => a - b);
      p90 = Math.max(0.035, voicedRms[Math.min(voicedRms.length - 1, Math.floor(voicedRms.length * 0.90))]);
      p95 = Math.max(p90, voicedRms[Math.min(voicedRms.length - 1, Math.floor(voicedRms.length * 0.95))]);
    } else if (voicedRms.length > 0) {
      p90 = p95 = Math.max(0.035, voicedRms[voicedRms.length - 1]);
    }
    const noiseFloor = Math.max(0.009, p90 * 0.13);

    // Smooth 3-frame RMS
    const smRms = new Float32Array(nCs);
    for (let f = 0; f < nCs; f++) {
      smRms[f] = rmsArr[Math.max(0, f - 1)] * 0.25 + rmsArr[f] * 0.50 + rmsArr[Math.min(nCs - 1, f + 1)] * 0.25;
    }

    // Extract voiced speech islands (bridging tiny < 80ms consonant dips)
    const rawIslands = [];
    let inV = false, stV = 0;
    for (let f = 0; f < nCs; f++) {
      if (smRms[f] > noiseFloor) {
        if (!inV) { inV = true; stV = f; }
      } else if (inV) {
        rawIslands.push([stV, f]);
        inV = false;
      }
    }
    if (inV) rawIslands.push([stV, nCs]);

    const islands = [];
    for (const isl of rawIslands) {
      if (islands.length && isl[0] - islands[islands.length - 1][1] < 8) {
        islands[islands.length - 1][1] = isl[1];
      } else if (isl[1] - isl[0] >= 4) {
        islands.push(isl);
      }
    }

    const clauses = _textToClauseVisemes(text, lang);
    const flatPhonemes = clauses.flat();
    const grid = new Uint8Array(nCs); // defaults to 0 (closed)

    if (islands.length && flatPhonemes.length) {
      // Distribute clause phonemes proportionally across detected voiced speech islands
      const totalVoicedTicks = islands.reduce((acc, x) => acc + (x[1] - x[0]), 0);
      // Weight bilabials (0) shorter (0.42x) than vowels (1.0x) for natural speech rhythm
      const weights = flatPhonemes.map((v) => (v === 0 ? 0.42 : 1.0));
      const totalW = weights.reduce((a, b) => a + b, 0) || 1;
      let cumW = 0;
      const pBounds = weights.map((w) => {
        const s = cumW / totalW;
        cumW += w;
        return [s, cumW / totalW];
      });

      let voicedCursor = 0;
      let pIdx = 0;
      for (const [ist, ien] of islands) {
        for (let t = ist; t < ien; t++) {
          const frac = voicedCursor / Math.max(1, totalVoicedTicks);
          while (pIdx + 1 < pBounds.length && frac >= pBounds[pIdx][1]) pIdx++;
          let v = flatPhonemes[pIdx] || 7;
          const e = smRms[t];
          if (e <= noiseFloor) {
            v = 0;
          } else {
            const normE = (e - noiseFloor) / (p90 - noiseFloor + 1e-5);
            if (v === 4 && e >= p95 * 0.92 && normE >= 0.90) v = 5;
            else if ((v === 4 || v === 5) && normE < 0.22) v = 7;
            else if ((v === 2 || v === 3 || v === 7) && normE < 0.14) v = 1;
          }
          grid[t] = v;
          voicedCursor++;
        }
      }
    } else {
      // Pure RMS fallback if text has no recognizable symbols
      for (let t = 0; t < nCs; t++) {
        const e = smRms[t];
        if (e <= noiseFloor) grid[t] = 0;
        else {
          const op = Math.min(1.0, (e - noiseFloor) / (p90 - noiseFloor + 1e-5));
          grid[t] = op < 0.28 ? 1 : (op < 0.64 ? 7 : 4);
        }
      }
    }

    // Anime anti-flicker cleanup (>= 60ms vowel hold, >= 40ms bilabial closure) + graceful close step-down
    let segs = [];
    let cur = grid[0], segSt = 0;
    for (let t = 1; t < nCs; t++) {
      if (grid[t] !== cur) {
        segs.push([segSt, t, cur]);
        segSt = t;
        cur = grid[t];
      }
    }
    segs.push([segSt, nCs, cur]);

    const mergeAdj = (arr) => {
      const m = [];
      for (const s of arr) {
        if (m.length && m[m.length - 1][2] === s[2]) m[m.length - 1][1] = s[1];
        else m.push([s[0], s[1], s[2]]);
      }
      return m;
    };

    for (const minV of [4, 6]) {
      let changed = true;
      while (changed && segs.length > 1) {
        changed = false;
        for (let i = 0; i < segs.length; i++) {
          const [st, en, v] = segs[i];
          const req = v === 0 ? 4 : minV;
          if (en - st < req) {
            const p = i > 0 ? segs[i - 1] : null;
            const nx = i + 1 < segs.length ? segs[i + 1] : null;
            if (p && nx) {
              if ((p[1] - p[0]) >= (nx[1] - nx[0])) p[1] = en;
              else nx[0] = st;
            } else if (p) p[1] = en;
            else if (nx) nx[0] = st;
            segs.splice(i, 1);
            changed = true;
            break;
          }
        }
        segs = mergeAdj(segs);
      }
    }

    const polished = [];
    for (const [st, en, v] of segs) {
      if (polished.length && (polished[polished.length - 1][2] === 4 || polished[polished.length - 1][2] === 5) && v === 0 && (en - st) >= 10) {
        polished.push([st, st + 4, 1], [st + 4, en, 0]);
      } else {
        polished.push([st, en, v]);
      }
    }
    const finalSegs = mergeAdj(polished);
    if (finalSegs.length && finalSegs[finalSegs.length - 1][2] !== 0) {
      finalSegs.push([nCs, nCs + 1, 0]);
    }
    const rle = [];
    for (const [st, _en, v] of finalSegs) rle.push(st, v);
    return { kind: "rle", fps: 100, rle, duration: audioBuf.duration || (nCs * hopSec) };
  } catch {
    return null;
  }
}

function updateAudioAmplitude(dt) {
  const playingNow = Boolean(
    isSpeaking && currentAudio && !currentAudio.paused && !currentAudio.ended
  );
  const openBaseFace = (FACE_MOUTH_MODE[currFaceKey] || 0) > 0.2 || (FACE_MOUTH_MODE[prevFaceKey] || 0) > 0.2;

  if (!playingNow) {
    const kDecay = 1 - Math.exp(-dt * 14.0);
    voiceEnergy += (0 - voiceEnergy) * kDecay;
    mouthOpen   += (0 - mouthOpen)   * kDecay;
    mouthWide   += (0 - mouthWide)   * kDecay;
    mouthRound  += (0 - mouthRound)  * kDecay;
    mouthIdxPrev = 0;
    mouthIdxCurr = 0;
    mouthFrameMix = 1.0;
    // On closed-mouth base faces (shy_avert '~', pout_hmph, calm_smirk, gentle_smile, serious_cool),
    // NEVER overwrite her native expression mouth during pauses or idle! Only briefly hold closed on open-mouth faces.
    const holdClosed = openBaseFace && lastSpeechEndedAt > 0 && (performance.now() - lastSpeechEndedAt) < 1600 && speechTimer > 0;
    const idleTargetActive = holdClosed ? 1.0 : 0.0;
    mouthActive += (idleTargetActive - mouthActive) * Math.min(1, dt * 16.0);
    return;
  }

  // Refresh live waveform data before RLE early-return so header speech equalizer always reflects real audio
  if (playingNow && audioAnalyser && audioDataArr) {
    try { audioAnalyser.getByteTimeDomainData(audioDataArr); } catch { }
  }

  // Crisp anime cel hard-cut (ZERO double-mouth ghosting!)
  mouthFrameMix = 1.0;

  // Path 1 (Preferred): Forced-Aligned / Text-Aligned 8-Viseme RLE synced to currentAudio.currentTime (+30ms anticipation)
  if (activeLipTrack && activeLipTrack.kind === "rle" && currentAudio) {
    const tLook = (Number(currentAudio.currentTime) || 0) + 0.030;
    const tr = activeLipTrack;
    let nextIdx = 0;
    if (playingNow && tLook >= 0 && tLook <= tr.duration + 0.05) {
      nextIdx = _sampleRleViseme(tr.rle, Math.round(tLook * (tr.fps || 100)));
    }
    const targetOpen = _VISEME_OPEN_LEVEL[nextIdx] ?? 0;
    const kEnv = 1 - Math.exp(-dt * 18.0);
    mouthOpen   += (targetOpen - mouthOpen) * kEnv;
    voiceEnergy += (targetOpen - voiceEnergy) * kEnv;
    // Also populate formant-style channels so VRM BlendShapes stay synced
    const tWide  = (nextIdx === 3 ? 0.92 : (nextIdx === 7 ? 0.55 : 0.08));
    const tRound = (nextIdx === 2 ? 0.90 : (nextIdx === 6 ? 0.85 : 0.05));
    mouthWide  += (tWide  - mouthWide)  * kEnv;
    mouthRound += (tRound - mouthRound) * kEnv;

    if (nextIdx !== mouthIdxCurr) {
      mouthIdxPrev = mouthIdxCurr;
      mouthIdxCurr = nextIdx;
    }
    // CRITICAL FIX: On closed-mouth base faces (shy_avert, pout_hmph, etc.), when nextIdx === 0 (pause/bilabial),
    // fade mouthActive -> 0 so her NATIVE expression mouth (~ / pout / smile) stays intact instead of hijacking to calm_smirk!
    const needAtlas = playingNow ? (mouthIdxCurr > 0 || openBaseFace) : openBaseFace;
    const targetActive = needAtlas ? 1.0 : 0.0;
    mouthActive += (targetActive - mouthActive) * Math.min(1, dt * 28.0);
    return;
  }

  // Path 2 (Real-time fallback if RLE track isn't ready yet): Calm 110ms cadence over 0 -> 1 -> 7 -> 4
  if (!audioAnalyser || !audioDataArr) return;
  audioAnalyser.getByteTimeDomainData(audioDataArr);
  let sum = 0;
  for (let i = 0; i < audioDataArr.length; i++) {
    const v = (audioDataArr[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / audioDataArr.length);
  if (rms > rollingPeakRms) rollingPeakRms += (rms - rollingPeakRms) * 0.25;
  else rollingPeakRms = Math.max(0.075, rollingPeakRms * (1 - dt * 0.20));
  const floor = Math.max(0.014, rollingPeakRms * 0.14);
  const targetOpen = rms <= floor ? 0 : Math.min(1.0, (rms - floor) / (rollingPeakRms - floor + 1e-4));
  const kOpen = 1 - Math.exp(-dt * 14.0);
  mouthOpen   += (targetOpen - mouthOpen) * kOpen;
  voiceEnergy += (targetOpen - voiceEnergy) * kOpen;

  lipStepAccum += dt;
  if (lipStepAccum >= 0.110) {
    lipStepAccum = 0;
    let nextIdx = 0;
    if (mouthOpen < 0.10) nextIdx = (mouthIdxCurr === 4 || mouthIdxCurr === 5) ? 1 : 0;
    else if (mouthOpen < 0.34) nextIdx = 1;
    else if (mouthOpen < 0.68) nextIdx = 7;
    else nextIdx = 4;
    if (nextIdx !== mouthIdxCurr) {
      mouthIdxPrev = mouthIdxCurr;
      mouthIdxCurr = nextIdx;
    }
  }
  const needAtlasFb = playingNow ? (mouthIdxCurr > 0 || openBaseFace) : openBaseFace;
  const targetActive = needAtlasFb ? 1.0 : 0.0;
  mouthActive += (targetActive - mouthActive) * Math.min(1, dt * 24.0);
}

function _isPcGameActiveNow() {
  try {
    return Boolean(!testPoseOverride && window.state && window.state.status && window.state.status.active_game);
  } catch {
    return false;
  }
}

function shouldRunLoop() {
  return Boolean(
    isInitialized && renderer && scene && camera &&
    dockEl && dockEl.classList.contains("open") &&
    !document.hidden &&
    !_isPcGameActiveNow()
  );
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (speechEqEl) speechEqEl.classList.remove("active");
}

let lastActiveInteractMs = 0;
function _markRinneActive(ms = 2200) {
  lastActiveInteractMs = Math.max(lastActiveInteractMs, performance.now() + ms);
}

function startLoop() {
  if (!shouldRunLoop()) {
    stopLoop();
    return;
  }
  if (rafId) return;
  // Reset clock delta so resuming from closed or hidden tab never causes a large dt spike
  if (clock) clock.getDelta();
  lastRafPaintMs = 0;
  _markRinneActive(2600);
  const tick = (nowRaf) => {
    if (!shouldRunLoop()) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(tick);
    // Adaptive FPS: crisp 60fps during interaction/speech/blinks/expression transitions,
    // smoothly drops to ~26fps during calm idle breathing to cut idle GPU load by >55%!
    const isHot = Boolean(
      isSpeaking ||
      isPetting ||
      vrmPointerHovering ||
      blinkPhase > 0 ||
      exprCrossfade < 0.99 ||
      vrmHandWaveTimer > 0.01 ||
      petHighlightTimer > 0.01 ||
      nowRaf < lastActiveInteractMs ||
      (activeMode === "vrm" && Math.abs(spArmWave.vel) > 0.02)
    );
    const minFrameMs = isHot ? 15.2 : 38.0;
    if (lastRafPaintMs && (nowRaf - lastRafPaintMs) < minFrameMs) return;
    lastRafPaintMs = nowRaf;

    const dt = Math.min(0.05, clock.getDelta());
    const t = clock.elapsedTime;
    updateAudioAmplitude(dt);

    if (exprCrossfade < 1.0) exprCrossfade = Math.min(1.0, exprCrossfade + dt * 4.4);
    if (petHighlightTimer > 0) {
      petHighlightTimer = Math.max(0, petHighlightTimer - dt);
      if (petHighlightTimer <= 0 && isPetting) {
        isPetting = false;
        if (stageEl) stageEl.classList.remove("petting");
      }
    }
    if (exprIdleTimer > 0 && !isPetting && !isSpeaking) {
      exprIdleTimer -= dt;
      if (exprIdleTimer <= 0 && activeExpr.idx !== 0) applyExpressionObj(RINNE_100_EXPRESSIONS[0], false);
    }

    if (t >= nextBlinkAt && blinkPhase === 0) blinkPhase = 0.001;
    if (blinkPhase > 0) {
      blinkPhase += dt * 9.6;
      if (blinkPhase < 1.0) blinkVal = blinkPhase;
      else if (blinkPhase < 2.0) blinkVal = 2.0 - blinkPhase;
      else {
        blinkVal = 0;
        blinkPhase = 0;
        if (doubleBlinkPending) { doubleBlinkPending = false; nextBlinkAt = t + 0.14; }
        else { doubleBlinkPending = Math.random() < 0.18; nextBlinkAt = t + 2.4 + Math.random() * 3.2; }
      }
    }

    spGazeX.target = pointerNdc.x;
    spGazeY.target = pointerNdc.y;
    const gx = spGazeX.step(dt);
    const gy = spGazeY.step(dt);

    spEyeX.target = Math.max(-1, Math.min(1, pointerNdc.x * 0.92 + activeExpr.eyeX));
    spEyeY.target = Math.max(-1, Math.min(1, pointerNdc.y * 0.85 + activeExpr.eyeY));
    const ex = spEyeX.step(dt);
    const ey = spEyeY.step(dt);

    const speakNod = isSpeaking ? Math.sin(t * 7.2) * voiceEnergy * 0.035 : 0;
    const speakTilt = isSpeaking ? Math.sin(t * 3.1) * voiceEnergy * 0.018 : 0;
    const petLeanZ = isPetting ? Math.sin(t * 6.5) * 0.032 : 0;

    spHeadY.target = gx * 0.20 + activeExpr.turnY + Math.sin(t * 0.55) * 0.016 + dragHold.headY;
    spHeadX.target = -gy * 0.12 + activeExpr.nodX + speakNod + (isPetting ? 0.055 : 0) + dragHold.headX;
    spHeadZ.target = activeExpr.tiltZ + Math.sin(t * 0.85) * 0.010 + speakTilt + petLeanZ + gx * 0.025 + dragHold.headZ;
    spLeanZ.target = activeExpr.leanZ + (isPetting ? 0.07 : 0);

    let hy = spHeadY.step(dt);
    let hx = spHeadX.step(dt);
    let hz = spHeadZ.step(dt);
    const lz = spLeanZ.step(dt);

    // Live2D-only physics springs (skipped completely in VRM/GLB mode to save CPU!)
    const isBuiltin = activeMode === "builtin";
    let bodyY = 0, bodyZ = 0, bodyX = 0, shyHunch = 0;
    let handExprX = 0, handExprY = 0, sacX = 0, sacY = 0, ambientBreeze = 0;
    let hairX = 0, hairY = 0, bangsLift = 0, bangsSwing = 0, bangsPart = 0;
    let effBangsFocusX = bangsFocusX;
    let sideHairLX = 0, sideHairLY = 0, sideHairRX = 0, sideHairRY = 0, sideLTip = 0, sideRTip = 0;
    let braidSwingX = 0, braidLiftY = 0, braidTipX = 0;
    let handMoveX = 0, handMoveY = 0, handThink = 0;
    let claspGlow = 0, squish = 0, blush = 0.06, earBlush = 0, touchGlow = 0;

    if (earBlushTimer > 0) earBlushTimer = Math.max(0, earBlushTimer - dt);
    if (touchGlowTimer > 0) touchGlowTimer = Math.max(0, touchGlowTimer - dt);

    if (isBuiltin) {
      // Whole-Body 2.5D Hierarchical Posture Springs (delayed torso follow, breathing lean, emotional shoulder hunch, living hand!)
      const isShyState = currFaceKey === "shy_avert" || earBlushTimer > 0 || hoverZone === "collar";
      spBodyY.target = hy * 0.52 + (currFaceKey === "pout_hmph" ? -0.10 : 0.0) + Math.sin(t * 0.42) * 0.022;
      spBodyZ.target = hz * 0.46 + Math.sin(t * 0.56) * 0.018 + (isPetting ? Math.sin(t * 4.5) * 0.020 : 0.0);
      spBodyX.target = hx * 0.34 + (isPetting ? 0.06 : 0.0) + (isShyState ? -0.05 : 0.0) + (isSpeaking ? Math.sin(t * 3.4) * voiceEnergy * 0.028 : 0.0);
      spShyHunch.target = isShyState ? 0.72 : (currFaceKey === "pout_hmph" ? 0.32 : 0.0);
      bodyY = spBodyY.step(dt);
      bodyZ = spBodyZ.step(dt);
      bodyX = spBodyX.step(dt);
      shyHunch = Math.max(0, spShyHunch.step(dt));

      // Living Hand Gesture Choreography
      const speakGestureX = isSpeaking ? Math.sin(t * 2.8) * voiceEnergy * 0.20 : 0.0;
      const speakGestureY = isSpeaking ? Math.cos(t * 3.6) * voiceEnergy * 0.18 : 0.0;
      const nodClearY = hx > 0.04 ? (-hx * 0.42) : 0.0;
      spHandExprX.target = speakGestureX + (isShyState ? 0.14 : 0.0) + (currFaceKey === "wink_tease" ? -0.08 : 0.0) + Math.sin(t * 0.72) * 0.05;
      spHandExprY.target = speakGestureY + nodClearY + (isShyState ? 0.10 : 0.0) + (isPetting ? -0.10 : 0.0) + Math.cos(t * 0.92) * 0.04;
      handExprX = spHandExprX.step(dt);
      handExprY = spHandExprY.step(dt);

      // Organic idle eye micro-saccades
      const nowMs = performance.now();
      const idleMouse = (nowMs - lastPointerMoveAt) > 1400 && !stagePointerDown;
      if (t >= nextSaccadeAt) {
        nextSaccadeAt = t + 1.8 + Math.random() * 2.5;
        if (idleMouse && !testPoseOverride) {
          saccadeTgtX = (Math.random() - 0.5) * 0.42;
          saccadeTgtY = (Math.random() - 0.5) * 0.28;
        } else {
          saccadeTgtX = 0;
          saccadeTgtY = 0;
        }
      }
      spSaccadeX.target = idleMouse ? saccadeTgtX : 0;
      spSaccadeY.target = idleMouse ? saccadeTgtY : 0;
      sacX = spSaccadeX.step(dt);
      sacY = spSaccadeY.step(dt);

      // Ambient winter window draft
      if (t >= nextBreezeAt) {
        nextBreezeAt = t + 4.8 + Math.random() * 4.6;
        const gustDir = (Math.random() < 0.65 ? -1 : 1) * (0.35 + Math.random() * 0.45);
        spAmbientBreeze.impulse(gustDir * 0.85);
        spSnowGustX.impulse(gustDir * 0.45);
      }
      spAmbientBreeze.target = Math.sin(t * 0.62) * 0.12 + Math.sin(t * 1.38) * 0.05;
      ambientBreeze = spAmbientBreeze.step(dt);

      spHairX.target = -spHeadY.vel * 0.24 - spHeadZ.vel * 0.72 + Math.sin(t * 1.35) * 0.10;
      spHairY.target = -spHeadX.vel * 0.18 + Math.cos(t * 1.65) * 0.06;
      hairX = spHairX.step(dt);
      hairY = spHairY.step(dt);

      spBangsLift.target = dragHold.bangsLift;
      spBangsSwing.target = dragHold.bangsSwing + (Math.abs(spHeadZ.vel) > 0.08 ? (-spHeadZ.vel * 0.10) : 0.0);
      spBangsPart.target = dragHold.bangsPart;
      bangsLift = spBangsLift.step(dt);
      bangsSwing = spBangsSwing.step(dt);
      bangsPart = spBangsPart.step(dt);

      const headBangInertia = -spHeadZ.vel * 0.18 - spHeadY.vel * 0.10;
      for (let si = 0; si < 5; si++) {
        const rt = BANG_STRAND_ROOTS[si];
        let hoverRepel = 0.0;
        let hoverLift = 0.0;
        if (live2dPointerTex.active && (hoverZone === "bangs" || hoverZone === "headpat") && !stagePointerDown) {
          const dxU = rt.x - live2dPointerTex.tu;
          const dyU = (rt.yGl - 0.09) - live2dPointerTex.tvGl;
          const d2 = dxU * dxU + dyU * dyU * 1.3;
          if (d2 < 0.012) {
            const prox = Math.exp(-d2 * 260.0);
            hoverRepel = (dxU >= 0 ? 1 : -1) * prox * 0.24;
            hoverLift = prox * 0.09;
          }
        }
        const partSign = rt.x < effBangsFocusX ? -1 : 1;
        const partWeight = Math.exp(-Math.pow((rt.x - effBangsFocusX) / 0.12, 2.0));
        const strandBreeze = Math.sin(t * (1.45 + si * 0.17) + si * 0.85) * 0.020;
        spBangMid[si].target = bangDragHold[si] + bangsSwing * 0.65 + partSign * bangsPart * partWeight * 0.65 + hoverRepel + headBangInertia + strandBreeze;
        spBangLift[si].target = bangLiftHold[si] + bangsLift * 0.65 + hoverLift;
        _bangMidScratch[si] = spBangMid[si].step(dt);
        _bangLiftScratch[si] = spBangLift[si].step(dt);
      }

      const headSideInertia = Math.abs(spHeadZ.vel) > 0.06 ? (-spHeadZ.vel * 0.24) : 0.0;
      spSideHairLX.target = dragHold.sideLX + headSideInertia;
      spSideHairLY.target = dragHold.sideLY;
      spSideHairRX.target = dragHold.sideRX + headSideInertia;
      spSideHairRY.target = dragHold.sideRY;
      sideHairLX = spSideHairLX.step(dt);
      sideHairLY = spSideHairLY.step(dt);
      sideHairRX = spSideHairRX.step(dt);
      sideHairRY = spSideHairRY.step(dt);
      spSideLTip.target = -spSideHairLX.vel * 0.18 + sideHairLX * 0.20 + ambientBreeze * 0.14;
      spSideRTip.target = -spSideHairRX.vel * 0.18 + sideHairRX * 0.20 + ambientBreeze * 0.14;
      sideLTip = spSideLTip.step(dt);
      sideRTip = spSideRTip.step(dt);

      spBraidSwingX.target = dragHold.braidX + (Math.abs(spHeadZ.vel) > 0.06 ? (-spHeadZ.vel * 0.30) : 0.0);
      spBraidLiftY.target = dragHold.braidY;
      braidSwingX = spBraidSwingX.step(dt);
      braidLiftY = spBraidLiftY.step(dt);
      spBraidTipX.target = -spBraidSwingX.vel * 0.22 + braidSwingX * 0.24 + ambientBreeze * 0.18;
      braidTipX = spBraidTipX.step(dt);

      spHandX.target = dragHold.handX;
      spHandY.target = dragHold.handY;
      handMoveX = spHandX.step(dt);
      handMoveY = spHandY.step(dt);
      spHandThink.target = (chatInFlight || thinkingTimer > 0) ? 1.0 : 0.0;
      handThink = Math.max(0, spHandThink.step(dt));

      spClaspGlow.target = hoverZone === "clasp" ? 0.65 : 0.0;
      claspGlow = Math.max(0, spClaspGlow.step(dt));

      spSquish.target = isPetting ? 0.24 + Math.sin(t * 4.2) * 0.05 : 0.0;
      squish = spSquish.step(dt);

      spBlush.target = Math.min(
        1.0,
        activeExpr.blush
          + (isPetting ? 0.42 : 0)
          + (hoverZone === "cheek" ? 0.22 : 0)
          + (hoverZone === "ear" ? 0.42 : 0)
          + (hoverZone === "collar" ? 0.14 : 0)
          + (earBlushTimer > 0 ? 0.52 : 0)
      );
      blush = spBlush.step(dt);

      spEarBlush.target = Math.min(
        1.0,
        (hoverZone === "ear" ? 0.52 : 0.0)
          + (earBlushTimer > 0 ? Math.min(0.95, 0.35 + earBlushTimer * 0.25) : 0.0)
      );
      earBlush = Math.max(0, spEarBlush.step(dt));

      spTouchGlow.target = touchGlowTimer > 0 ? Math.min(1.0, touchGlowTimer * 2.2) : 0.0;
      touchGlow = Math.max(0, spTouchGlow.step(dt));
    }

    spSnowGustX.target = 0.0;
    spSnowGustY.target = 0.0;
    const snowGustX = spSnowGustX.step(dt);
    const snowGustY = spSnowGustY.step(dt);

    let effMouthIdxPrev = mouthIdxPrev;
    let effMouthIdxCurr = mouthIdxCurr;
    let effMouthMix = mouthFrameMix;
    let effMouthActive = mouthActive;
    let effEx = ex;
    let effEy = ey;
    if (testPoseOverride) {
      if (typeof testPoseOverride.eyeX === "number") effEx = testPoseOverride.eyeX;
      if (typeof testPoseOverride.eyeY === "number") effEy = testPoseOverride.eyeY;
      if (typeof testPoseOverride.headY === "number") { hy = testPoseOverride.headY; bodyY = hy * 0.56; }
      if (typeof testPoseOverride.headX === "number") { hx = testPoseOverride.headX; bodyX = hx * 0.36; }
      if (typeof testPoseOverride.headZ === "number") { hz = testPoseOverride.headZ; bodyZ = hz * 0.48; }
      if (typeof testPoseOverride.shyHunch === "number") shyHunch = testPoseOverride.shyHunch;
      if (typeof testPoseOverride.blink === "number") blinkVal = testPoseOverride.blink;
      if (typeof testPoseOverride.mouthIdx === "number") {
        effMouthIdxPrev = testPoseOverride.mouthIdx;
        effMouthIdxCurr = testPoseOverride.mouthIdx;
        effMouthMix = 1.0;
        const openBase = (FACE_MOUTH_MODE[currFaceKey] || 0) > 0.2;
        effMouthActive = (testPoseOverride.mouthIdx > 0 || (testPoseOverride.speaking && openBase)) ? 1.0 : 0.0;
      }
      if (typeof testPoseOverride.bangsLift === "number") bangsLift = testPoseOverride.bangsLift;
      if (typeof testPoseOverride.bangsSwing === "number") bangsSwing = testPoseOverride.bangsSwing;
      if (typeof testPoseOverride.bangsPart === "number") bangsPart = testPoseOverride.bangsPart;
      if (typeof testPoseOverride.bangsFocusX === "number") effBangsFocusX = testPoseOverride.bangsFocusX;
      if (Array.isArray(testPoseOverride.bangsStrands) && testPoseOverride.bangsStrands.length === 5) {
        for (let si = 0; si < 5; si++) _bangMidScratch[si] = Number(testPoseOverride.bangsStrands[si] || 0);
      } else if (typeof testPoseOverride.bangsPart === "number" || typeof testPoseOverride.bangsSwing === "number" || typeof testPoseOverride.bangsLift === "number") {
        for (let si = 0; si < 5; si++) {
          const rt = BANG_STRAND_ROOTS[si];
          const pSign = rt.x < effBangsFocusX ? -1 : 1;
          const pW = Math.exp(-Math.pow((rt.x - effBangsFocusX) / 0.13, 2.0));
          _bangMidScratch[si] = bangsSwing * 0.85 + pSign * bangsPart * pW * 1.15;
          _bangLiftScratch[si] = bangsLift * 0.85;
        }
      }
      if (typeof testPoseOverride.sideHairLX === "number") { sideHairLX = testPoseOverride.sideHairLX; sideLTip = sideHairLX * 0.50; }
      if (typeof testPoseOverride.sideHairLY === "number") sideHairLY = testPoseOverride.sideHairLY;
      if (typeof testPoseOverride.sideHairRX === "number") { sideHairRX = testPoseOverride.sideHairRX; sideRTip = sideHairRX * 0.50; }
      if (typeof testPoseOverride.sideHairRY === "number") sideHairRY = testPoseOverride.sideHairRY;
      if (typeof testPoseOverride.braidSwingX === "number") { braidSwingX = testPoseOverride.braidSwingX; braidTipX = braidSwingX * 0.60; }
      if (typeof testPoseOverride.braidLiftY === "number") braidLiftY = testPoseOverride.braidLiftY;
      if (typeof testPoseOverride.handMoveX === "number") handMoveX = testPoseOverride.handMoveX;
      if (typeof testPoseOverride.handMoveY === "number") handMoveY = testPoseOverride.handMoveY;
      if (typeof testPoseOverride.handThink === "number") handThink = testPoseOverride.handThink;
      if (typeof testPoseOverride.claspGlow === "number") claspGlow = testPoseOverride.claspGlow;
      if (typeof testPoseOverride.earBlush === "number") earBlush = testPoseOverride.earBlush;
      if (typeof testPoseOverride.touchGlow === "number") touchGlow = testPoseOverride.touchGlow;
      if (typeof testPoseOverride.squish === "number") squish = testPoseOverride.squish;
    }

    stepSnowField(snowBackPoints, dt, t, 0.12, snowGustX * 0.7, snowGustY * 0.7);
    stepSnowField(snowFrontPoints, dt, t, 0.17, snowGustX * 1.15, snowGustY * 1.15);

    if (activeMode === "builtin" && builtinRig) {
      const bSpd = activeExpr.breathSpd || 1.65;
      const breath = Math.sin(t * bSpd) * 0.8 + Math.sin(t * bSpd * 0.5) * 0.2;

      // Layer 1: Background ALWAYS 100.00% straight & upright!
      builtinRig.bgMesh.visible = !isWidgetMode;
      builtinRig.bgMesh.rotation.set(0, 0, 0);
      builtinRig.bgMesh.position.x = -gx * 0.048;
      builtinRig.bgMesh.position.y = -gy * 0.032;

      // Layer 2: Multi-layer Live2D character group (Base + Bangs + Braid move in exact lockstep!)
      builtinRig.charMesh.position.x = gx * 0.038;
      builtinRig.charMesh.position.y = -0.02 + breath * 0.011;
      builtinRig.charMesh.position.z = 0.04 + lz;
      builtinRig.charMesh.rotation.y = hy * 0.55;
      builtinRig.charMesh.rotation.x = hx * 0.42;
      builtinRig.charMesh.rotation.z = hz * 0.22;

      const u = builtinRig.uniforms;
      u.uTime.value = t;
      u.uTexPrev.value = builtinRig.textures[prevFaceKey] || builtinRig.textures.calm_smirk;
      u.uTexCurr.value = builtinRig.textures[currFaceKey] || builtinRig.textures.calm_smirk;
      u.uExprMix.value = exprCrossfade;
      u.uBlink.value = (!CLOSED_EYE_FACES.has(currFaceKey) && !isPetting) ? blinkVal : 0.0;

      const targetEyeW = isPetting ? 0.0 : (OPEN_EYE_WEIGHT[currFaceKey] ?? 0.8);
      builtinRig.curEyeTrackW += (targetEyeW - builtinRig.curEyeTrackW) * Math.min(1, dt * 10);
      u.uEyeTrackW.value = builtinRig.curEyeTrackW;
      // Asymmetric vertical clamp + natural micro-saccade glances!
      const combEx = Math.max(-1.0, Math.min(1.0, effEx + sacX * 0.45));
      const combEy = Math.max(-1.0, Math.min(1.0, effEy + sacY * 0.45));
      const eyeOffX = combEx * 0.0085;
      const eyeOffY = combEy < 0 ? (combEy * 0.0028) : (combEy * 0.0048);
      u.uEyeOffset.value.set(eyeOffX, eyeOffY);
      u.uHairSway.value.set(hairX, hairY);
      u.uAmbientBreeze.value = ambientBreeze;
      const avgBangMid = (_bangMidScratch[0] + _bangMidScratch[1] + _bangMidScratch[2] + _bangMidScratch[3] + _bangMidScratch[4]) * 0.2;
      const avgBangLift = (_bangLiftScratch[0] + _bangLiftScratch[1] + _bangLiftScratch[2] + _bangLiftScratch[3] + _bangLiftScratch[4]) * 0.2;
      u.uBangsSwing.value = bangsSwing + avgBangMid * 0.65;
      u.uBangsLift.value = bangsLift + avgBangLift * 0.65;
      u.uSideHairL.value.set(sideHairLX, sideHairLY, sideLTip);
      u.uSideHairR.value.set(sideHairRX, sideHairRY, sideRTip);
      u.uBraidSwing.value.set(braidSwingX, braidLiftY, braidTipX);
      u.uHandMove.value.set(handMoveX, handMoveY, handThink);
      u.uHandExpr.value.set(handExprX, handExprY);
      u.uClaspGlow.value = claspGlow;
      u.uBlush.value = blush;
      u.uEarBlush.value = earBlush;
      u.uTouchGlowUv.value.set(touchGlowUv.x, touchGlowUv.y);
      u.uTouchGlow.value = touchGlow;
      u.uTouchGlowCol.value.set(touchGlowCol[0], touchGlowCol[1], touchGlowCol[2]);
      u.uMouthIdxCurr.value = effMouthIdxCurr;
      u.uMouthActive.value = effMouthActive;
      u.uBreath.value = breath;
      u.uSquish.value = squish;
      u.uShyHunch.value = shyHunch;
      u.uBodyRot.value.set(bodyX, bodyY, bodyZ);
      u.uHeadPivotRot.value.set(hx, hy, hz);
      u.uLight.value.set(gx, gy);

      const tArr = activeExpr.tint || [1, 1, 1];
      builtinRig.curTint.x += (tArr[0] - builtinRig.curTint.x) * Math.min(1, dt * 6);
      builtinRig.curTint.y += (tArr[1] - builtinRig.curTint.y) * Math.min(1, dt * 6);
      builtinRig.curTint.z += (tArr[2] - builtinRig.curTint.z) * Math.min(1, dt * 6);
      u.uTint.value.copy(builtinRig.curTint);
    } else if (activeMode === "vrm" && currentVrm) {
      const bSpd = activeExpr.breathSpd || 1.65;
      const breath = Math.sin(t * bSpd) * 0.8 + Math.sin(t * bSpd * 0.5) * 0.2;
      if (vrmHandWaveTimer > 0) vrmHandWaveTimer = Math.max(0, vrmHandWaveTimer - dt);

      // Plumb-straight 3D winter window backdrop (hidden cleanly in transparent Widget Mode!)
      if (vrmBgMesh) {
        vrmBgMesh.visible = !isWidgetMode;
        vrmBgMesh.rotation.set(0, 0, 0);
        vrmBgMesh.position.set(-gx * 0.032, vrmCameraTargetY - gy * 0.022, -1.22);
      }

      spArmWave.target = vrmHandWaveTimer > 0 ? Math.sin(t * 7.5) * 0.28 + 0.55 : 0.0;
      const armWave = spArmWave.step(dt);
      spVrmSpineZ.target = dragHold.cloakX * 0.055;
      spVrmSpineX.target = dragHold.cloakY * 0.035;
      const spineZ = spVrmSpineZ.step(dt);
      const spineX = spVrmSpineX.step(dt);

      const hum = currentVrm.humanoid;
      if (hum) {
        const b = vrmCachedBones || {};
        const head = b.head || hum.getNormalizedBoneNode("head");
        const neck = b.neck || hum.getNormalizedBoneNode("neck");
        const spine = b.spine || hum.getNormalizedBoneNode("spine");
        const chest = b.chest || hum.getNormalizedBoneNode("chest");
        const lSh = b.lSh || hum.getNormalizedBoneNode("leftShoulder");
        const rSh = b.rSh || hum.getNormalizedBoneNode("rightShoulder");
        const rUpper = b.rUpper || hum.getNormalizedBoneNode("rightUpperArm");
        const rLower = b.rLower || hum.getNormalizedBoneNode("rightLowerArm");
        const rHand = b.rHand || hum.getNormalizedBoneNode("rightHand");
        const lUpper = b.lUpper || hum.getNormalizedBoneNode("leftUpperArm");
        const lLower = b.lLower || hum.getNormalizedBoneNode("leftLowerArm");

        // Graceful breathing & natural distributed head/neck gaze tracking
        const petNod = isPetting ? 0.095 : 0.0;
        const shyTurn = earBlushTimer > 0 ? -0.14 : 0.0;
        const shyTilt = earBlushTimer > 0 ? -0.10 : 0.0;
        const tHeadY = Math.max(-0.42, Math.min(0.42, hy * 1.15 + shyTurn));
        const tHeadX = Math.max(-0.28, Math.min(0.28, hx * 1.05 + petNod));
        const tHeadZ = Math.max(-0.26, Math.min(0.26, hz * 1.10 + shyTilt));

        if (neck) {
          neck.rotation.set(tHeadX * 0.34, tHeadY * 0.36, tHeadZ * 0.32);
        }
        if (head) {
          head.rotation.set(tHeadX * 0.66, tHeadY * 0.64, tHeadZ * 0.68);
        }
        if (spine) {
          spine.rotation.set(breath * 0.016 + spineX, hy * 0.14, spineZ + hz * 0.12);
        }
        if (chest) {
          chest.rotation.set(breath * 0.014, hy * 0.08, spineZ * 0.5);
        }
        if (lSh) lSh.rotation.z = 0.06 - breath * 0.012;
        if (rSh) rSh.rotation.z = -0.06 + breath * 0.012;
        if (lUpper) {
          lUpper.rotation.set(0.06 + breath * 0.014, 0.08, 1.24 - breath * 0.016);
        }
        if (lLower) {
          lLower.rotation.set(0.0, 0.24 + breath * 0.018, 0.10);
        }
        if (rUpper) {
          // Graceful relaxed right arm; lifts smoothly forward & slightly outward when waving back!
          rUpper.rotation.set(
            0.10 + armWave * 0.58 + breath * 0.014,
            -0.10 - armWave * 0.16,
            -1.20 + armWave * 0.68 + breath * 0.016
          );
        }
        if (rLower) {
          rLower.rotation.set(armWave * 0.18, -0.34 - armWave * 0.62, -0.14 - armWave * 0.22);
        }
        if (rHand) {
          rHand.rotation.set(0.06, -armWave * 0.22, -0.06 + Math.sin(t * 8.0) * armWave * 0.18);
        }
        if (head) head.getWorldPosition(vrmHeadWorld);
      }

      if (lookTargetObj) {
        lookTargetObj.position.set(gx * 0.90, vrmHeadWorld.y + 0.04 + gy * 0.50, 1.75);
      }

      // Live 3D Mouse Hair-Strand SpringBone Collider + Silky Combing Wind!
      if (vrmMouseCollider && vrmMouseColliderShape) {
        let wantCol = false;
        let targetR = 0.0;
        if (testPoseOverride && testPoseOverride.vrmCollider) {
          const tc = testPoseOverride.vrmCollider;
          vrmColliderTarget.set(
            vrmHeadWorld.x + (tc.dx || 0),
            vrmHeadWorld.y + (tc.dy || 0),
            vrmHeadWorld.z + (tc.dz != null ? tc.dz : 0.09)
          );
          targetR = tc.radius != null ? tc.radius : 0.078;
          wantCol = true;
          if (testPoseOverride.vrmWind) {
            vrmHairWind.set(
              testPoseOverride.vrmWind.x || 0,
              testPoseOverride.vrmWind.y || 0,
              testPoseOverride.vrmWind.z || 0
            );
          }
        } else if (vrmPointerHovering && (stagePointerDown || _VRM_HAIR_ZONES.has(hoverZone))) {
          const zZone = hoverZone === "bangs"
            ? (vrmHeadWorld.z + 0.105)
            : (hoverZone === "headpat" ? (vrmHeadWorld.z + 0.045) : (vrmHeadWorld.z + 0.032));
          vrmPointerPlane.set(_VRM_Z_AXIS, -zZone);
          _vrmRayNdc.set(vrmPointerScreen.ux * 2 - 1, -(vrmPointerScreen.uy * 2 - 1));
          vrmRaycaster.setFromCamera(_vrmRayNdc, camera);
          if (vrmRaycaster.ray.intersectPlane(vrmPointerPlane, _vrmRayHit)) {
            // Clamp softly near head/hair sphere so stray clicks don't slam far bones
            const distFromHead = _vrmRayHit.distanceTo(vrmHeadWorld);
            if (distFromHead < 0.42) {
              vrmColliderTarget.copy(_vrmRayHit);
              targetR = stagePointerDown ? 0.056 : 0.038;
              wantCol = true;
            }
          }
        }

        if (wantCol) {
          if (vrmColliderRadiusCur < 0.005) vrmColliderPos.copy(vrmColliderTarget);
          else vrmColliderPos.lerp(vrmColliderTarget, Math.min(1, dt * 28));
          vrmColliderRadiusCur += (targetR - vrmColliderRadiusCur) * Math.min(1, dt * 22);
          vrmMouseCollider.position.copy(vrmColliderPos);
          vrmMouseColliderShape.radius = vrmColliderRadiusCur;
        } else {
          vrmColliderRadiusCur += (0 - vrmColliderRadiusCur) * Math.min(1, dt * 16);
          vrmMouseColliderShape.radius = Math.max(0.0001, vrmColliderRadiusCur);
          if (vrmColliderRadiusCur < 0.002) vrmMouseCollider.position.set(0, -10, 0);
        }
        vrmMouseCollider.updateMatrixWorld(true);

        // Apply directional fingertip hair-combing breeze to hair SpringBones and decay gracefully
        const windMag = vrmHairWind.length();
        for (let i = 0; i < vrmHairJoints.length; i++) {
          const hj = vrmHairJoints[i];
          if (windMag > 0.01) {
            const wScale = hj.isFront ? 1.15 : 0.92;
            const gxW = hj.origGravDir.x * hj.origGravPower + vrmHairWind.x * wScale;
            const gyW = hj.origGravDir.y * hj.origGravPower + vrmHairWind.y * wScale;
            const gzW = hj.origGravDir.z * hj.origGravPower + vrmHairWind.z * wScale;
            const mag = Math.hypot(gxW, gyW, gzW);
            if (mag > 1e-4) {
              hj.joint.settings.gravityDir.set(gxW / mag, gyW / mag, gzW / mag);
              hj.joint.settings.gravityPower = Math.min(0.65, mag);
            }
          } else {
            hj.joint.settings.gravityDir.copy(hj.origGravDir);
            hj.joint.settings.gravityPower = hj.origGravPower;
          }
        }
        if (!(testPoseOverride && testPoseOverride.vrmWind)) {
          vrmHairWind.multiplyScalar(Math.exp(-dt * 6.5));
        }
      }

      // Scheme C 8-Viseme Forced-Aligned Lip-Sync + 100-Expression Mood Blending!
      const em = currentVrm.expressionManager;
      if (em) {
        const curMood = (testPoseOverride && testPoseOverride.vrmExpr)
          ? testPoseOverride.vrmExpr
          : (isPetting ? "happy" : (earBlushTimer > 0 ? "relaxed" : (activeExpr.vrm || "neutral")));
        const isClosedMood = isPetting || curMood === "happy" || curMood === "surprised";
        const blinkTarget = (isClosedMood || (testPoseOverride && testPoseOverride.vrmExpr)) ? 0.0 : blinkVal;
        try { em.setValue("blink", blinkTarget); } catch { }

        // BlendScheme C forced-aligned viseme frames (prev -> curr by effMouthMix, gated by effMouthActive)
        const vPrev = VRM_VISEME_MAP[Math.max(0, Math.min(7, Math.round(effMouthIdxPrev)))] || VRM_VISEME_MAP[0];
        const vCurr = VRM_VISEME_MAP[Math.max(0, Math.min(7, Math.round(effMouthIdxCurr)))] || VRM_VISEME_MAP[0];
        const lipRate = Math.min(1, dt * 26);
        for (const vk of _VRM_VISEME_KEYS) {
          const tgt = (vPrev[vk] + (vCurr[vk] - vPrev[vk]) * effMouthMix) * effMouthActive;
          vrmVisWeights[vk] += (tgt - vrmVisWeights[vk]) * lipRate;
          try { em.setValue(vk, vrmVisWeights[vk]); } catch { }
        }

        // Smooth emotion expression interpolation (gently cap mouth-lifting happy while speaking for clean visemes!)
        const exprRate = Math.min(1, dt * 9.5);
        const talkCap = effMouthActive > 0.15 ? 0.42 : 0.78;
        for (const ek of _VRM_EXPR_KEYS) {
          let targetW = 0.0;
          if (ek === curMood) {
            if (testPoseOverride && testPoseOverride.vrmExpr) targetW = 0.85;
            else if (isPetting && ek === "happy") targetW = Math.min(talkCap, 0.82);
            else targetW = Math.min(ek === "happy" ? talkCap : 0.76, exprIdleTimer > 0 ? 0.70 : 0.24);
          }
          vrmExprWeights[ek] += (targetW - vrmExprWeights[ek]) * exprRate;
          const actualKey = vrmExprKeyMap[ek] || ek;
          try { em.setValue(actualKey, vrmExprWeights[ek]); } catch { }
        }
      }
      currentVrm.scene.updateMatrixWorld(true);
      currentVrm.update(dt);
    } else if (activeMode === "glb" && currentGlb) {
      if (vrmBgMesh) {
        vrmBgMesh.visible = !isWidgetMode;
        vrmBgMesh.position.set(0, 0.04, -1.6);
      }
      currentGlb.rotation.y = hy * 1.4 + Math.sin(t * 0.7) * 0.05;
      currentGlb.rotation.x = hx * 0.9;
      currentGlb.position.y = Math.sin(t * 1.7) * 0.022;
    }

    // Live minimal speech waveform equalizer bars in Snow Window header (works across builtin / VRM / GLB, cached ref!)
    if (speechEqEl) {
      const speakingNow = isSpeaking && (mouthActive > 0.09 || mouthOpen > 0.08);
      speechEqEl.classList.toggle("active", speakingNow);
      if (speakingNow) {
        const energy = Math.min(1, Math.max(mouthOpen * 1.15, mouthActive * 0.65));
        for (let bi = 0; bi < speechEqBars.length; bi++) {
          let amp = energy;
          if (audioDataArr && audioDataArr.length >= 32) {
            const idx = Math.floor((bi + 1) * (audioDataArr.length / (speechEqBars.length + 2)));
            amp = Math.min(1, Math.abs((audioDataArr[idx] - 128) / 56) * 0.72 + energy * 0.55);
          } else {
            amp = Math.min(1, energy * (0.55 + 0.45 * Math.abs(Math.sin(t * (7.5 + bi * 1.9) + bi))));
          }
          speechEqBars[bi].style.height = `${Math.round(3 + amp * 11)}px`;
        }
      }
    }

    renderer.render(scene, camera);
  };
  rafId = requestAnimationFrame(tick);
}

/* ============================================================================
   4. Smart Dynamic Library Recommendations, AI Advisor, Expressions & Voice
   ============================================================================ */
function applyExpressionObj(expr, showEmote = true) {
  if (!expr) return;
  _markRinneActive(2400);
  if (expr.face !== currFaceKey) {
    prevFaceKey = currFaceKey;
    currFaceKey = expr.face;
    exprCrossfade = 0.0;
  }
  activeExpr = expr;
  exprIdleTimer = 16.0;
  spHeadZ.impulse((expr.tiltZ - spHeadZ.val) * 5.2);
  spHairX.impulse((Math.random() - 0.5) * 0.7);
  spSquish.impulse(0.24);

  if (showEmote && emoteEl) {
    clearTimeout(emoteTimer);
    if (expr.emote) {
      emoteEl.textContent = expr.emote;
      emoteEl.classList.add("show");
      emoteTimer = setTimeout(() => emoteEl && emoteEl.classList.remove("show"), 2400);
    } else {
      emoteEl.classList.remove("show");
    }
  }
}

function pickExpressionForMood(mood) {
  const m = String(mood || "").toLowerCase();
  let pool = RINNE_100_EXPRESSIONS.filter((e) => e.moods.includes(m) && e.idx !== activeExpr.idx);
  if (!pool.length) pool = RINNE_100_EXPRESSIONS.filter((e) => e.idx !== activeExpr.idx);
  return pool[Math.floor(Math.random() * pool.length)] || RINNE_100_EXPRESSIONS[0];
}

function _pickRand(arr) {
  return (Array.isArray(arr) && arr.length) ? arr[Math.floor(Math.random() * arr.length)] : null;
}

function _buildDynamicTemplateSlots() {
  const ctx = libContext || {};
  const gRec = _pickRand(ctx.recent_games) || _pickRand(ctx.favorites);
  const gBack = _pickRand(ctx.backlog_gems) || gRec;
  const gUnfin = _pickRand(ctx.unfinished) || gRec;
  const gFav = _pickRand(ctx.favorites) || gRec;
  const gRetro = _pickRand(ctx.retro_gems) || gBack;
  const plat = (gRec && gRec.platform) || _pickRand(ctx.platforms) || "PC";
  const favGenre = _pickRand(ctx.top_genres) || "角色扮演";
  return { ctx, gRec, gBack, gUnfin, gFav, gRetro, plat, favGenre };
}

function formatDynamicTemplate(text, slots = null) {
  let out = String(text || "");
  if (!out.includes("{")) return out;
  const { ctx, gRec, gBack, gUnfin, gFav, gRetro, plat, favGenre } = slots || _buildDynamicTemplateSlots();
  return out
    .replaceAll("{game}", (gRec && gRec.name) || "心爱的游戏")
    .replaceAll("{platform}", plat)
    .replaceAll("{count}", String(ctx.count || 1))
    .replaceAll("{hours}", String(ctx.hours || 1))
    .replaceAll("{backlog_game}", (gBack && gBack.name) || "心愿佳作")
    .replaceAll("{backlog_score}", String((gBack && gBack.score) || 88))
    .replaceAll("{backlog_plat}", (gBack && gBack.platform) || plat)
    .replaceAll("{unfinished_game}", (gUnfin && gUnfin.name) || "未完冒险")
    .replaceAll("{unfinished_hours}", String((gUnfin && gUnfin.hours) || 12))
    .replaceAll("{fav_game}", (gFav && gFav.name) || "本命大作")
    .replaceAll("{fav_hours}", String((gFav && gFav.hours) || 80))
    .replaceAll("{fav_genre}", favGenre)
    .replaceAll("{retro_game}", (gRetro && gRetro.name) || "经典老游")
    .replaceAll("{retro_sub}", (gRetro && (gRetro.sub_platform || gRetro.platform)) || "复古主机");
}

function _todayLocalYmd() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function _isDynamicEntryValid(item, isLiveAiQueue = false) {
  if (!item || (!item.zh && !item.ja)) return false;
  const nowSec = Date.now() / 1000;
  if (item.expires_at && Number(item.expires_at) > 0 && nowSec >= Number(item.expires_at)) {
    return false;
  }
  if (isLiveAiQueue) {
    if (item._fetchedAt && (Date.now() - Number(item._fetchedAt)) > 4 * 3600 * 1000) {
      return false;
    }
    if (item.generated_day && item.generated_day !== _todayLocalYmd()) {
      return false;
    }
  }
  return true;
}

function _canFillTemplateLine(item) {
  if (!item) return false;
  const txt = `${item.zh || ""} ${item.ja || ""}`;
  if (!txt.includes("{")) return true;
  const ctx = libContext || {};
  const count = Number(ctx.count || 0);
  if (count <= 0) return false;
  if (txt.includes("{backlog_") && !(Array.isArray(ctx.backlog_gems) && ctx.backlog_gems.length)) return false;
  if (txt.includes("{unfinished_") && !(Array.isArray(ctx.unfinished) && ctx.unfinished.length)) return false;
  if ((txt.includes("{fav_game}") || txt.includes("{fav_hours}")) && !(Array.isArray(ctx.favorites) && ctx.favorites.length)) return false;
  if (txt.includes("{fav_genre}") && !(Array.isArray(ctx.top_genres) && ctx.top_genres.length)) return false;
  if (txt.includes("{retro_") && !(Array.isArray(ctx.retro_gems) && ctx.retro_gems.length)) return false;
  if (txt.includes("{game}") && !(Array.isArray(ctx.recent_games) && ctx.recent_games.length) && !(Array.isArray(ctx.favorites) && ctx.favorites.length)) return false;
  if (txt.includes("{hours}") && Number(ctx.hours || 0) <= 0) return false;
  return true;
}

function pickNextLine(preferredCat = "") {
  // Always drop expired in-memory AI lines & expired pre-baked dynamic pool lines before selecting
  if (aiLineQueue.length > 0) {
    aiLineQueue = aiLineQueue.filter((x) => _isDynamicEntryValid(x, true));
  }
  if (bakedDynamicPool.length > 0) {
    bakedDynamicPool = bakedDynamicPool.filter((x) => _isDynamicEntryValid(x, false));
  }
  if (Date.now() - lastDynamicPoolSyncAt > 10 * 60 * 1000) {
    refreshBakedDynamicPool();
  }

  // 1. When AI Mode is ON, prioritize fresh grounded AI game introductions / advice / live news (~45%)
  if (!preferredCat && aiMode && aiLineQueue.length > 0 && Math.random() < 0.45) {
    const aiItem = aiLineQueue.shift();
    if (aiItem && aiItem.zh) return aiItem;
  }

  let pool = allLines;
  if (preferredCat) {
    if (preferredCat.startsWith("zone:")) {
      const zKey = preferredCat.slice(5);
      const idSet = ZONE_LINE_IDS[zKey];
      const zPool = idSet ? allLines.filter((x) => idSet.has(x.id)) : [];
      if (zPool.length) {
        pool = zPool;
      } else {
        const fbCat = (zKey === "bangs" || zKey === "braid") ? "touch_braid"
          : (zKey === "ear" || zKey === "mouth") ? "touch_cheek"
          : (zKey === "clasp" || zKey === "cloak" || zKey === "hand") ? "touch_hand"
          : "banter";
        const fbPool = allLines.filter((x) => x.cat === fbCat);
        if (fbPool.length) pool = fbPool;
      }
    } else {
      const catPool = allLines.filter((x) => x.cat === preferredCat);
      if (catPool.length) pool = catPool;
    }
  } else {
    // 2. Smart natural weighting (~32%) toward dynamic personalized game recommendations & library observations!
    // Prefer ALREADY-BAKED dynamic lines (0ms instant locked voice!) when available!
    const hasRichLib = (libContext && libContext.count >= 5);
    if (hasRichLib && Math.random() < 0.32) {
      const freshBaked = bakedDynamicPool.filter((x) => !usedLineIds.has(x.id));
      if (freshBaked.length) {
        const chosenB = freshBaked[Math.floor(Math.random() * freshBaked.length)];
        usedLineIds.add(chosenB.id);
        return chosenB;
      }
      const dynPool = allLines.filter((x) => (x.cat === "recommend" || x.cat === "library") && _canFillTemplateLine(x));
      if (dynPool.length) {
        pool = dynPool;
      } else {
        const staticGen = allLines.filter((x) => !String(x.cat || "").startsWith("touch_") && x.cat !== "recommend" && x.cat !== "library" && !String(x.zh || "").includes("{"));
        if (staticGen.length) pool = staticGen;
      }
    } else {
      const genPool = allLines.filter((x) => !String(x.cat || "").startsWith("touch_") && x.cat !== "recommend" && x.cat !== "library" && !String(x.zh || "").includes("{"));
      if (genPool.length) pool = genPool;
    }
  }

  if (!pool.length) {
    return { id: "fallback", zh: "窗外的雪落得真安静，今天想聊点什么？", ja: "外の雪、すごく静かだね。今日は何の話をしようか？", mood: "smile" };
  }
  let fresh = pool.filter((x) => !usedLineIds.has(x.id));
  if (!fresh.length) {
    pool.forEach((x) => usedLineIds.delete(x.id));
    fresh = pool;
  }
  const chosen = fresh[Math.floor(Math.random() * fresh.length)];
  usedLineIds.add(chosen.id);
  const sharedSlots = (String(chosen.zh || "").includes("{") || String(chosen.ja || "").includes("{")) ? _buildDynamicTemplateSlots() : null;
  return { ...chosen, zh: formatDynamicTemplate(chosen.zh, sharedSlots), ja: formatDynamicTemplate(chosen.ja, sharedSlots) };
}

function _resetLipSyncState(immediate = false) {
  voiceEnergy = 0;
  mouthOpen = 0;
  mouthWide = 0;
  mouthRound = 0;
  lipStepAccum = 0;
  rollingPeakRms = 0.12;
  activeLipTrack = null;
  if (immediate) {
    mouthActive = 0;
    mouthIdxPrev = 0;
    mouthIdxCurr = 0;
    mouthFrameMix = 1.0;
    if (builtinRig && builtinRig.uniforms) {
      const u = builtinRig.uniforms;
      if (u.uMouthActive) u.uMouthActive.value = 0;
      if (u.uMouthIdxCurr) u.uMouthIdxCurr.value = 0;
    }
  }
}

function stopCurrentVoice(immediateLipReset = true, reason = "stopped") {
  voicePlaySeq += 1;
  clearTimeout(thinkingTimer);
  thinkingTimer = 0;
  chatSynthInFlight = false;
  if (audioFetchCtrl) { try { audioFetchCtrl.abort(); } catch { } audioFetchCtrl = null; }
  if (currentAudio) {
    try { currentAudio.pause(); currentAudio.currentTime = 0; } catch { }
  }
  isSpeaking = false;
  if (speechEqEl) speechEqEl.classList.remove("active");
  _resetLipSyncState(Boolean(immediateLipReset));
  auditioningPresetId = "";
  const cancelCb = pendingVoiceCancelReveal;
  pendingVoiceCancelReveal = null;
  if (typeof cancelCb === "function") {
    try { cancelCb(reason); } catch { }
  }
  if (dotEl && !chatInFlight) dotEl.classList.remove("speaking", "thinking");
  else if (dotEl) dotEl.classList.remove("speaking");
  _updateAuditionBtnStates();
  _syncChatStatusBadge();
}

async function ensureAudioElementAndAnalyser() {
  if (!currentAudio) {
    currentAudio = new Audio();
    currentAudio.preload = "auto";
    const onStop = () => {
      // Ignore late error/ended events from a superseded audio src!
      if (audioPlaySeqToken !== voicePlaySeq) return;
      isSpeaking = false;
      chatSynthInFlight = false;
      lastSpeechEndedAt = performance.now();
      _resetLipSyncState(false);
      auditioningPresetId = "";
      if (dotEl) dotEl.classList.remove("speaking");
      _updateAuditionBtnStates();
      _syncChatStatusBadge();
      _onRinneVoicePlaybackDone("ended");
    };
    currentAudio.addEventListener("ended", onStop);
    currentAudio.addEventListener("error", onStop);
    currentAudio.addEventListener("stalled", () => {
      if (audioPlaySeqToken === voicePlaySeq && currentAudio && currentAudio.paused) onStop();
    });
  }
  if (!audioCtx) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    } catch { }
  }
  if (audioCtx && audioCtx.state === "suspended") {
    // Race resume() with 160ms timeout so Chromium autoplay policy NEVER hangs speakLineVoice() indefinitely!
    try {
      await Promise.race([
        audioCtx.resume().catch(() => { }),
        new Promise((r) => setTimeout(r, 160)),
      ]);
    } catch { }
  }
  // Only route HTMLAudioElement through AudioContext once AudioContext is actually running
  // (avoids permanently routing audio into a suspended context -> silent playback with stuck isSpeaking!)
  if (audioCtx && audioCtx.state === "running" && !audioSourceBound) {
    try {
      const src = audioCtx.createMediaElementSource(currentAudio);
      audioAnalyser = audioCtx.createAnalyser();
      audioAnalyser.fftSize = 1024;
      audioAnalyser.smoothingTimeConstant = 0.08;
      audioDataArr = new Uint8Array(audioAnalyser.fftSize);
      audioDataArr.fill(128);
      src.connect(audioAnalyser);
      audioAnalyser.connect(audioCtx.destination);
      audioSourceBound = true;
    } catch { }
  }
}

async function speakLineVoice(lineObj, presetOverride = "", forcePlay = false, isAudition = false, opts = {}) {
  stopCurrentVoice(true, "superseded");
  const isRealtimeChat = Boolean(opts && opts.realtimeChat);
  const onReveal = (opts && typeof opts.onReveal === "function") ? opts.onReveal : null;
  const onCancel = (opts && typeof opts.onCancel === "function") ? opts.onCancel : null;
  let didReveal = false;
  const revealOnce = (reason) => {
    if (didReveal) return;
    didReveal = true;
    if (pendingVoiceCancelReveal === cancelHandler) pendingVoiceCancelReveal = null;
    if (onReveal) {
      try { onReveal(reason); } catch { }
    }
  };
  const cancelHandler = (reason) => {
    if (didReveal) return;
    didReveal = true;
    if (onCancel) {
      try { onCancel(reason); } catch { }
    }
  };
  if ((!voiceEnabled && !forcePlay) || !lineObj) {
    revealOnce("muted");
    if (isRealtimeChat) _onRinneVoicePlaybackDone("muted");
    return;
  }
  const lang = voiceLang === "ja" ? "ja" : "zh";
  const text = (lang === "ja" ? lineObj.ja : lineObj.zh) || lineObj.zh || "";
  const mood = lineObj.mood || "warm";
  const effPreset = presetOverride || voicePreset;
  if (!text.trim()) {
    revealOnce("empty");
    if (isRealtimeChat) _onRinneVoicePlaybackDone("empty");
    return;
  }

  pendingVoiceCancelReveal = onCancel ? cancelHandler : null;
  const mySeq = voicePlaySeq;
  const cacheKey = `${effPreset}|${lang}|${lineObj.id || ""}|${isAudition ? "aud" : (isRealtimeChat ? "chat" : "dlg")}|${text}`;
  const ctrl = new AbortController();
  audioFetchCtrl = ctrl;
  if (presetOverride) {
    auditioningPresetId = presetOverride;
    _updateAuditionBtnStates();
  }

  try {
    let blobUrl = ttsBlobCache.get(cacheKey);
    let rawArrayBuf = null;
    const tFetchStart = performance.now();
    if (blobUrl) {
      // Refresh LRU position on hit
      ttsBlobCache.delete(cacheKey);
      ttsBlobCache.set(cacheKey, blobUrl);
    } else {
      if (isRealtimeChat) {
        chatSynthInFlight = true;
        _syncChatStatusBadge();
        if (isChatOpen) renderChatLog();
      }
      if ((voiceMode === "realtime" || isRealtimeChat) && dotEl) {
        clearTimeout(thinkingTimer);
        thinkingTimer = setTimeout(() => {
          if (mySeq === voicePlaySeq && dotEl && !isSpeaking) dotEl.classList.add("thinking");
        }, isRealtimeChat ? 120 : 220);
      }
      const resp = await fetch("/api/rinne/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          lang,
          mood,
          preset: effPreset,
          line_id: lineObj.id ?? null,
          audition: Boolean(isAudition),
          realtime_chat: isRealtimeChat,
        }),
        signal: ctrl.signal,
      });
      clearTimeout(thinkingTimer);
      thinkingTimer = 0;
      chatSynthInFlight = false;
      if (dotEl && !chatInFlight) dotEl.classList.remove("thinking");
      if (mySeq !== voicePlaySeq || ctrl.signal.aborted || resp.status !== 200) {
        if (mySeq === voicePlaySeq) {
          auditioningPresetId = "";
          _updateAuditionBtnStates();
          if (!ctrl.signal.aborted) {
            revealOnce("unavailable");
            _syncChatStatusBadge();
            _onRinneVoicePlaybackDone("unavailable");
          } else {
            _syncChatStatusBadge();
          }
        }
        return;
      }
      const blob = await resp.blob();
      if (mySeq !== voicePlaySeq || ctrl.signal.aborted || !blob || blob.size < 400) {
        if (mySeq === voicePlaySeq) {
          auditioningPresetId = "";
          _updateAuditionBtnStates();
          if (!ctrl.signal.aborted) {
            revealOnce("unavailable");
            _syncChatStatusBadge();
            _onRinneVoicePlaybackDone("unavailable");
          } else {
            _syncChatStatusBadge();
          }
        }
        return;
      }
      try { rawArrayBuf = await blob.arrayBuffer(); } catch { rawArrayBuf = null; }
      blobUrl = URL.createObjectURL(blob);
      if (ttsBlobCache.size >= 60) {
        for (const [oldKey, oldUrl] of ttsBlobCache.entries()) {
          if (currentAudio && currentAudio.src === oldUrl) continue;
          ttsBlobCache.delete(oldKey);
          ttsLipTrackCache.delete(oldKey);
          try { URL.revokeObjectURL(oldUrl); } catch { }
          break;
        }
      }
      ttsBlobCache.set(cacheKey, blobUrl);
    }
    if (mySeq !== voicePlaySeq || ctrl.signal.aborted) return;
    await ensureAudioElementAndAnalyser();
    if (mySeq !== voicePlaySeq || ctrl.signal.aborted) return;

    // Priority 0: Pre-baked GPU MMS_FA millisecond forced-alignment timeline (all 2,000 zh+ja static lines!)
    if (!staticLipSyncData) {
      const staticProm = ensureStaticLipSyncLoaded();
      await Promise.race([staticProm, new Promise((r) => setTimeout(r, 250))]);
      if (!staticLipSyncData) {
        staticProm.then(() => {
          if (mySeq === voicePlaySeq && isSpeaking && !isAudition) {
            const lateTr = _lookupStaticLipTrack(lineObj, lang);
            if (lateTr) activeLipTrack = lateTr;
          }
        });
      }
    }
    let lipTrack = (!isAudition ? _lookupStaticLipTrack(lineObj, lang) : null) || ttsLipTrackCache.get(cacheKey) || null;
    // Priority 1: Dynamic / AI / Chat / Audition lines -> exact Text-Phoneme x Audio Voiced-Island Alignment (<2ms)
    if (!lipTrack) {
      if (!rawArrayBuf && blobUrl) {
        try { rawArrayBuf = await fetch(blobUrl).then((r) => r.arrayBuffer()); } catch { rawArrayBuf = null; }
      }
      if (rawArrayBuf) {
        const trackProm = _buildLipSyncTrackFromArrayBuffer(rawArrayBuf, text, lang).then((tr) => {
          if (tr) {
            if (ttsBlobCache.has(cacheKey)) ttsLipTrackCache.set(cacheKey, tr);
            if (mySeq === voicePlaySeq && isSpeaking) activeLipTrack = tr;
          }
          return tr;
        });
        lipTrack = await Promise.race([trackProm, new Promise((r) => setTimeout(() => r(null), 70))]);
      }
    }
    if (mySeq !== voicePlaySeq || ctrl.signal.aborted) return;

    activeLipTrack = lipTrack;
    audioPlaySeqToken = mySeq;
    currentAudio.src = blobUrl;
    isSpeaking = true;
    chatSynthInFlight = false;
    if (dotEl) {
      dotEl.classList.remove("thinking");
      dotEl.classList.add("speaking");
    }
    _syncChatStatusBadge();
    _onRinneVoicePlaybackStart();
    if (performance.now() - tFetchStart > 450 && !isAudition) {
      if (!onReveal) showSubtitle(lineObj);
      if (!isRealtimeChat) setTimeout(() => refreshBakedDynamicPool(), 1800);
    }
    await currentAudio.play().then(() => {
      if (mySeq !== voicePlaySeq) return;
      revealOnce("audio_ready");
      if (!isAudition) _recordRinneLangHeard(lang);
    }).catch(() => {
      if (mySeq !== voicePlaySeq) return;
      isSpeaking = false;
      chatSynthInFlight = false;
      _resetLipSyncState(true);
      auditioningPresetId = "";
      revealOnce("play_error");
      if (dotEl && !chatInFlight) dotEl.classList.remove("speaking", "thinking");
      else if (dotEl) dotEl.classList.remove("speaking");
      _updateAuditionBtnStates();
      _syncChatStatusBadge();
      _onRinneVoicePlaybackDone("play_error");
    });
  } catch {
    if (mySeq !== voicePlaySeq) return;
    clearTimeout(thinkingTimer);
    thinkingTimer = 0;
    isSpeaking = false;
    chatSynthInFlight = false;
    _resetLipSyncState(true);
    auditioningPresetId = "";
    if (!ctrl.signal.aborted) revealOnce("fetch_error");
    if (dotEl && !chatInFlight) dotEl.classList.remove("speaking", "thinking");
    else if (dotEl) dotEl.classList.remove("speaking");
    _updateAuditionBtnStates();
    _syncChatStatusBadge();
    if (!ctrl.signal.aborted) _onRinneVoicePlaybackDone("fetch_error");
  }
}

function showSubtitle(lineObj) {
  if (!speechEl || !lineObj) return;
  const mainText = (voiceLang === "ja" && lineObj.ja) ? lineObj.ja : (lineObj.zh || lineObj.ja || "");
  if (voiceLang === "ja" && lineObj.ja && lineObj.ja !== lineObj.zh) {
    speechEl.innerHTML = `${_esc(lineObj.ja)}<span class="s3d-speech-sub">${_esc(lineObj.zh)}</span>`;
  } else {
    speechEl.textContent = mainText;
  }
  speechEl.classList.toggle("long", mainText.length > 105);
  speechEl.scrollTop = 0;
  speechEl.classList.add("show");
  clearTimeout(speechTimer);
  const holdMs = Math.max(5500, Math.min(24000, mainText.length * 125 + 2600));
  const _scheduleHideCheck = (delay) => {
    speechTimer = setTimeout(() => {
      if (!speechEl) {
        speechTimer = 0;
        return;
      }
      if (isSpeaking) {
        _scheduleHideCheck(1800);
        return;
      }
      speechEl.classList.remove("show");
      speechTimer = 0;
    }, delay);
  };
  _scheduleHideCheck(holdMs);
}

const _RINNE_TOUCH_ZONES = new Set(["headpat", "bangs", "braid", "cheek", "ear", "eyes", "mouth", "clasp", "hand", "cloak"]);
let _rinneLangSyncedOnce = false;
let _rinneZonesSyncedOnce = false;

function _recordRinneLangHeard(lang) {
  if (typeof window.gcRecordEvent !== "function") return;
  const code = lang === "ja" ? "ja" : "zh";
  try {
    const raw = JSON.parse(localStorage.getItem("gc_rinne_langs_heard") || "[]");
    const set = new Set(Array.isArray(raw) ? raw : []);
    const prevSz = set.size;
    set.add(code);
    if (set.size !== prevSz || (!_rinneLangSyncedOnce && set.size > 0)) {
      _rinneLangSyncedOnce = true;
      localStorage.setItem("gc_rinne_langs_heard", JSON.stringify([...set]));
      window.gcRecordEvent("rinne_langs_count", set.size);
    }
  } catch { }
}

function _recordRinneInteraction(zone = "") {
  if (typeof window.gcRecordEvent !== "function") return;
  // Normalize fine sub-zones to canonical 10 achievement zones so counters stay 100% aligned
  const canon = (zone === "side_hair_l" || zone === "side_hair_r") ? "bangs"
    : (zone === "nose") ? "eyes"
    : (zone === "chin") ? "mouth"
    : (zone === "collar") ? "cloak"
    : zone;
  window.gcRecordEvent("rinne_talks", 1);
  if (canon === "headpat") window.gcRecordEvent("rinne_headpats", 1);
  else if (canon === "bangs" || canon === "braid") window.gcRecordEvent("rinne_hair_touches", 1);
  else if (canon === "cheek" || canon === "ear" || canon === "cloak") window.gcRecordEvent("rinne_shy_touches", 1);
  else if (canon === "clasp") window.gcRecordEvent("rinne_clasp_touches", 1);

  if (_RINNE_TOUCH_ZONES.has(canon)) {
    try {
      const raw = JSON.parse(localStorage.getItem("gc_rinne_zones_touched") || "[]");
      const set = new Set(Array.isArray(raw) ? raw : []);
      const prevSz = set.size;
      set.add(canon);
      if (set.size !== prevSz || (!_rinneZonesSyncedOnce && set.size > 0)) {
        _rinneZonesSyncedOnce = true;
        localStorage.setItem("gc_rinne_zones_touched", JSON.stringify([...set]));
        window.gcRecordEvent("rinne_zones_count", set.size);
      }
    } catch { }
  }
}

function _canTriggerHoverDialogue(now, lastZoneAt) {
  if (isSpeaking || chatInFlight || voiceChatInFlight || vadSpeaking || pttActive) return false;
  if (lastSpeechEndedAt && now - lastSpeechEndedAt < 3000) return false;
  if (lastTouchDialogueAt && now - lastTouchDialogueAt < 9000) return false;
  if (lastZoneAt && now - lastZoneAt < 13000) return false;
  return true;
}

function _canTriggerClickDialogue(now) {
  if (isSpeaking || chatInFlight || voiceChatInFlight || vadSpeaking || pttActive) return false;
  if (lastSpeechEndedAt && now - lastSpeechEndedAt < 1500) return false;
  if (lastTouchDialogueAt && now - lastTouchDialogueAt < 3200) return false;
  return true;
}

function triggerDialogue(lineObj, exprOverride = null, speakAudio = true) {
  lastTouchDialogueAt = performance.now();
  petStrokeAccum = 0;
  bangsStrokeAccum = 0;
  braidSwingAccum = 0;
  cloakStrokeAccum = 0;
  claspStrokeAccum = 0;
  handStrokeAccum = 0;
  cheekStrokeAccum = 0;
  earStrokeAccum = 0;
  faceDetailStrokeAccum = 0;
  const expr = exprOverride || pickExpressionForMood(lineObj.mood);
  applyExpressionObj(expr, true);
  if (speakAudio && voiceEnabled) {
    if (speechEl) {
      clearTimeout(speechTimer);
      speechTimer = 0;
      speechEl.classList.remove("show");
    }
    speakLineVoice(lineObj, "", false, false, {
      onReveal: () => {
        if (dockEl && dockEl.classList.contains("open")) showSubtitle(lineObj);
      },
      onCancel: (reason) => {
        if (reason === "muted" && dockEl && dockEl.classList.contains("open")) showSubtitle(lineObj);
      },
    });
  } else {
    showSubtitle(lineObj);
    if (speakAudio) {
      speakLineVoice(lineObj);
    }
  }

  if (aiMode) {
    aiInteractionsSinceFetch++;
    const elapsed = Date.now() - lastAiFetchAt;
    if ((aiLineQueue.length <= 2 && aiInteractionsSinceFetch >= 5) || elapsed > 10 * 60 * 1000) {
      prefetchSilentAiLines();
    }
  }
}

let aiPrefetchTimer = 0;
function prefetchSilentAiLines() {
  if (!aiMode || aiFetchInFlight || !rinneUnlocked || !rinneEnabled) return;
  if (!dockEl || !dockEl.classList.contains("open")) return;
  aiFetchInFlight = true;
  aiInteractionsSinceFetch = 0;
  lastAiFetchAt = Date.now();
  fetch("/api/rinne/ai-lines", { method: "POST" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!aiMode) return;
      if (data && Array.isArray(data.lines) && data.lines.length) {
        const fetchedAt = Date.now();
        const todayYmd = _todayLocalYmd();
        aiLineQueue = aiLineQueue.filter((x) => _isDynamicEntryValid(x, true));
        for (const item of data.lines) {
          if (item && item.zh) {
            aiLineQueue.push({
              ...item,
              _fetchedAt: fetchedAt,
              generated_day: item.generated_day || todayYmd,
              expires_at: item.expires_at || (fetchedAt / 1000 + 24 * 3600),
            });
          }
        }
        if (aiLineQueue.length > 18) aiLineQueue = aiLineQueue.slice(-18);
      }
    })
    .catch(() => { })
    .finally(() => { aiFetchInFlight = false; });
}

async function ensurePersonaDataLoaded() {
  try {
    const st = await fetch("/api/rinne/state").then((r) => r.json());
    if (st && st.ok) {
      rinneUnlocked = Boolean(st.unlocked);
      rinneEnabled = st.enabled !== false;
      personaHydrated = true;
      if (window.state && window.state.settings) {
        window.state.settings.rinne_unlocked = rinneUnlocked;
        window.state.settings.rinne_enabled = rinneEnabled;
      }
      voiceEnabled = Boolean(st.voice_enabled);
      voiceLang = st.voice_lang === "ja" ? "ja" : "zh";
      if (st.voice_preset) voicePreset = st.voice_preset;
      voiceMode = st.voice_mode === "realtime" ? "realtime" : "async_only";
      aiMode = Boolean(st.ai_mode);
      hasAiKey = Boolean(st.has_ai_key);
      chatModelName = String(st.chat_model || "");
      chatProviderName = String(st.chat_provider || "");
      chatWebSearch = st.chat_web_search !== false;
      if (st.context) libContext = st.context;
      _syncGlobalEntryVisibility();
      syncTopBarControls();
      _syncChatModelBtn();
      _syncChatWebBtn();
    }
  } catch { }

  if (!linesLoaded) {
    try {
      const res = await fetch("/api/rinne/lines").then((r) => r.json());
      if (res && Array.isArray(res.lines) && res.lines.length) {
        allLines = res.lines;
        linesLoaded = true;
        ensureStaticLipSyncLoaded();
      }
    } catch { }
  }

  if (aiMode && rinneUnlocked && rinneEnabled && dockEl && dockEl.classList.contains("open") && aiLineQueue.length === 0) {
    clearTimeout(aiPrefetchTimer);
    aiPrefetchTimer = setTimeout(() => {
      aiPrefetchTimer = 0;
      prefetchSilentAiLines();
    }, 2400);
  }
  refreshBakedDynamicPool();
}

async function refreshBakedDynamicPool() {
  lastDynamicPoolSyncAt = Date.now();
  const reqSeq = ++dynamicPoolSeq;
  const reqLang = voiceLang;
  try {
    const res = await fetch(`/api/rinne/dynamic-pool?lang=${encodeURIComponent(reqLang)}`).then((r) => r.json());
    if (reqSeq !== dynamicPoolSeq || reqLang !== voiceLang) return;
    if (res && Array.isArray(res.lines)) {
      bakedDynamicPool = res.lines.filter((x) => _isDynamicEntryValid(x, false));
    }
  } catch { }
}

async function loadVoicePresetsList() {
  try {
    const res = await fetch("/api/rinne/voices").then((r) => r.json());
    if (res && res.ok) {
      voicePresetsMeta = res;
      if (res.current) voicePreset = res.current;
      renderVoicePresetsDrawer();
    }
  } catch { }
}

function _updateAuditionBtnStates() {
  const listEl = document.getElementById("s3dVoiceList");
  if (!listEl) return;
  listEl.querySelectorAll(".s3d-voice-play-btn").forEach((btn) => {
    const pid = btn.dataset.preset || "";
    const active = auditioningPresetId && auditioningPresetId === pid;
    btn.textContent = active ? "⏹ 停止" : "▶ 试听";
    btn.classList.toggle("active", active);
  });
}

function renderVoicePresetsDrawer() {
  renderVoicePackPanel();
  if (typeof clampDockToViewport === "function") requestAnimationFrame(clampDockToViewport);
}

function renderVoicePackPanel() {
  const panel = document.getElementById("s3dVoicePackPanel");
  if (!panel || !voicePresetsMeta || !voicePresetsMeta.voice_pack) return;
  const vp = voicePresetsMeta.voice_pack;
  const hw = vp.hardware || {};
  const pk = vp.pack || {};
  const wk = vp.worker || {};
  const canLocal = Boolean(hw.can_local_clone != null ? hw.can_local_clone : hw.ready);
  const envInstalled = Boolean(hw.env_installed != null ? hw.env_installed : hw.ready);
  const modelDownloaded = Boolean(hw.model_downloaded);
  const ready = Boolean(hw.ready != null ? hw.ready : (canLocal && envInstalled));
  const idleOn = vp.idle_bake_enabled !== false;
  const curVoiceMode = (vp.voice_mode === "realtime") ? "realtime" : "async_only";
  voiceMode = curVoiceMode;
  const availModels = Array.isArray(hw.available_models) ? hw.available_models : [];
  const selectedModel = availModels.find((m) => m && m.selected);
  const activeTier = (hw.tier && hw.tier !== "static_only")
    ? String(hw.tier)
    : ((selectedModel && selectedModel.id) ? String(selectedModel.id) : "0.6B");
  const isFullyReady = ready && modelDownloaded;

  let statusPill = `<span class="s3d-vp-pill ok">已就绪</span>`;
  if (!voiceEnabled) {
    statusPill = `<span class="s3d-vp-pill muted">🔇 已静音 · 不耗性能</span>`;
  } else if (canLocal) {
    if (isFullyReady) {
      statusPill = (wk.loaded && wk.vram_mb > 0)
        ? `<span class="s3d-vp-pill ok">已就绪 · ${(Number(wk.vram_mb) / 1024).toFixed(1)}G 显存</span>`
        : `<span class="s3d-vp-pill ok">已就绪</span>`;
    } else if (envInstalled) {
      statusPill = `<span class="s3d-vp-pill">待下载音质包</span>`;
    } else {
      statusPill = `<span class="s3d-vp-pill">支持本地语音</span>`;
    }
  }

  const dynZh = Number(pk.dynamic_zh_baked || 0);
  const dynJa = Number(pk.dynamic_ja_baked || 0);
  const expCnt = Number(pk.dynamic_expired_count || 0);
  const statTxt = canLocal
    ? `已为游戏库准备 中 ${dynZh} / 日 ${dynJa} 句${expCnt > 0 ? ` · ${expCnt} 句待更新` : ""}`
    : "已内置基础语音；配备 ≥4G N 卡可解锁游戏库专属配音";

  const modeRowHtml = canLocal ? `
    <div class="s3d-vp-section-label">发声方式</div>
    <div class="s3d-model-tiers s3d-voice-modes" role="radiogroup" aria-label="发声方式">
      <button
        type="button"
        class="s3d-tier-btn s3d-mode-btn ${curVoiceMode === "realtime" ? "active" : ""}"
        data-mode="realtime"
        role="radio"
        aria-checked="${curVoiceMode === "realtime" ? "true" : "false"}"
        title="开启后，聊天与新台词约 1–2 秒就能直接说出来；玩游戏会自动暂停并释放显存"
      >
        <span class="s3d-tier-top">
          <span class="s3d-tier-name">⚡ 实时开口</span>
          <span class="s3d-tier-size">约 1–2 秒</span>
        </span>
        <span class="s3d-mode-desc">聊天也能直接说出来</span>
      </button>
      <button
        type="button"
        class="s3d-tier-btn s3d-mode-btn ${curVoiceMode === "async_only" ? "active" : ""}"
        data-mode="async_only"
        role="radio"
        aria-checked="${curVoiceMode === "async_only" ? "true" : "false"}"
        title="仅播放已准备好的语音，绝不临时占用显卡；聊天以文字回复"
      >
        <span class="s3d-tier-top">
          <span class="s3d-tier-name">🍃 省电模式</span>
          <span class="s3d-tier-size">不占显卡</span>
        </span>
        <span class="s3d-mode-desc">只播已准备好的语音</span>
      </button>
    </div>
  ` : "";

  const tierRowHtml = (canLocal && availModels.length > 0) ? `
    <div class="s3d-vp-section-label">语音音质</div>
    <div class="s3d-model-tiers" role="radiogroup" aria-label="语音音质">
      ${availModels.map((m) => {
        const tierId = String((m && m.id) || "");
        const friendlyName = tierId === "1.7B" ? "✨ 高音质" : (tierId === "0.6B" ? "⚡ 轻量版" : ((m && (m.short_label || m.label)) || tierId));
        const dlRaw = m && m.download_gb;
        const dlNum = Number(dlRaw);
        const sizeTxt = (dlRaw != null && dlRaw !== "" && Number.isFinite(dlNum) && dlNum > 0)
          ? `${Number.isInteger(dlNum) ? dlNum : dlNum.toFixed(1).replace(/\.0$/, "")}G`
          : (typeof dlRaw === "string" && dlRaw.trim() ? dlRaw.trim().replace(/^~/, "") : (tierId === "1.7B" ? "4.2G" : "1.8G"));
        const allowed = Boolean(m && m.allowed);
        const downloaded = Boolean(m && m.downloaded);
        const selected = Boolean((m && m.selected != null) ? m.selected : (tierId === activeTier));
        const minVramMb = Number((m && m.min_vram_mb) || 0);
        const minGb = minVramMb > 0 ? Math.ceil(minVramMb / 1024) : (tierId === "1.7B" ? 8 : 4);
        const tipTxt = allowed
          ? (tierId === "1.7B" ? "音色更细腻自然（建议 ≥8G 显存）" : "更省显存与硬盘空间（≥4G 显存可用）")
          : `需要 ≥ ${minGb}G 显存`;
        const statusBadge = !allowed
          ? `<span class="s3d-tier-badge locked">🔒 需≥${minGb}G</span>`
          : (downloaded
            ? `<span class="s3d-tier-badge ok">✓ 已下载</span>`
            : `<span class="s3d-tier-badge pending">未下载</span>`);
        return `
          <button
            type="button"
            class="s3d-tier-btn ${selected ? "active" : ""} ${!allowed ? "locked" : ""}"
            data-tier="${_esc(tierId)}"
            data-tier-label="${_esc(friendlyName)}"
            role="radio"
            aria-checked="${selected ? "true" : "false"}"
            ${!allowed ? "disabled" : ""}
            title="${_esc(tipTxt)}"
          >
            <span class="s3d-tier-top">
              <span class="s3d-tier-name">${_esc(friendlyName)}</span>
              <span class="s3d-tier-size">${_esc(sizeTxt)}</span>
            </span>
            <span class="s3d-tier-meta">
              ${statusBadge}
              ${selected && allowed ? `<span class="s3d-tier-state">使用中</span>` : ""}
            </span>
          </button>
        `;
      }).join("")}
    </div>
  ` : "";

  const bakeBtnLabel = isFullyReady ? "✨ 生成游戏库语音" : "✨ 一键安装并生成语音";
  const bakeBtnTitle = isFullyReady
    ? "根据你当前的游戏库，提前生成凛音专属推荐语音"
    : "自动安装所需语音组件并生成游戏库专属语音（右下角可看进度）";
  const dlBtnLabel = !envInstalled ? "⬇ 仅下载组件" : "⬇ 下载音质包";
  const dlBtnTitle = "仅下载当前选中的本地语音包，稍后再生成语音";

  const staticTot = Number(pk.static_total || 1000);
  const staticZh = Number(pk.static_zh_baked || 0);
  const staticJa = Number(pk.static_ja_baked || 0);
  const staticMissing = staticZh < staticTot || staticJa < staticTot;

  const staticInstallHtml = staticMissing ? `
    <div class="s3d-vp-ops">
      <button type="button" class="s3d-ico active s3d-vp-primary" id="s3dBtnInstallStaticPack" title="自动下载并安装基础中文/日语语音包">📥 安装基础语音包 (${staticZh + staticJa}/${staticTot * 2})</button>
      <button type="button" class="s3d-ico" id="s3dBtnImportStaticZip" title="选择本地已下载的语音包 .zip 导入">📂 导入</button>
      <input type="file" id="s3dInputStaticZip" accept=".zip" style="display:none" />
    </div>
  ` : "";

  const vcs = voiceChatStatus;
  const asrSizeMb = Math.round(Number((vcs && vcs.offline_asr_size_mb) || 230));
  let asrDesc = "正在检查语音听写通道…";
  let asrRightHtml = `<span class="s3d-vp-pill">检查中</span>`;
  if (vcs) {
    if (vcs.gemini_audio_supported) {
      asrDesc = "已直连当前 AI，免下载即用";
      asrRightHtml = `<span class="s3d-vp-pill ok">✓ 免下载就绪</span>`;
    } else if (vcs.offline_asr_ready) {
      asrDesc = "离线识别已就绪（纯 CPU，不占显存）";
      asrRightHtml = `<span class="s3d-vp-pill ok">✓ 离线就绪</span>`;
    } else if (vcs.openai_whisper_supported) {
      asrDesc = "使用当前云端接口识别";
      asrRightHtml = `<button type="button" class="s3d-ico s3d-vp-mini active" id="s3dBtnInstallAsr" title="下载约 ${asrSizeMb}M 离线语音识别包，免代理、纯 CPU 运行不占显卡">⬇ 装离线包</button>`;
    } else {
      asrDesc = "当前走浏览器识别，可装离线包更稳";
      asrRightHtml = `<button type="button" class="s3d-ico s3d-vp-mini active" id="s3dBtnInstallAsr" title="下载约 ${asrSizeMb}M 离线语音识别包，免代理、纯 CPU 运行不占显卡">⬇ 装离线包</button>`;
    }
  } else {
    refreshVoiceChatStatus(false);
  }
  const asrRowHtml = `
    <div class="s3d-set-row s3d-vp-idle-row" id="s3dVoiceAsrRow">
      <div class="s3d-set-label">
        <span class="s3d-vp-sub-title">语音对话听写</span>
        <span class="s3d-set-desc">${_esc(asrDesc)}</span>
      </div>
      ${asrRightHtml}
    </div>
  `;

  panel.innerHTML = `
    <div class="s3d-vp-head-row">
      <span class="s3d-vp-head">🎙️ 专属语音</span>
      <span class="s3d-vp-head-right">
        ${statusPill}
        ${wk.loaded ? `<button type="button" class="s3d-ico s3d-vp-mini" id="s3dBtnUnloadVram" title="立刻释放语音占用的显存">释放</button>` : ""}
      </span>
    </div>
    <div class="s3d-vp-stat">${statTxt}</div>
    ${staticInstallHtml}
    ${canLocal ? `
      ${modeRowHtml}
      ${tierRowHtml}
      <div class="s3d-vp-ops">
        <button type="button" class="s3d-ico active s3d-vp-primary" id="s3dBtnBakeDyn" title="${_esc(bakeBtnTitle)}">${bakeBtnLabel}</button>
        ${(!envInstalled || !modelDownloaded) ? `<button type="button" class="s3d-ico" id="s3dBtnDlModel" title="${_esc(dlBtnTitle)}">${dlBtnLabel}</button>` : ""}
        <button type="button" class="s3d-ico" id="s3dBtnPruneDyn" title="清理已过时或与游戏库变化不符的旧语音">🔄 清理旧语音${expCnt > 0 ? ` (${expCnt})` : ""}</button>
      </div>
      <div class="s3d-set-row s3d-vp-idle-row">
        <div class="s3d-set-label">
          <span class="s3d-vp-sub-title">空闲时自动更新语音</span>
          <span class="s3d-set-desc">电脑闲置时自动补全，玩游戏或静音时自动暂停</span>
        </div>
        <button type="button" class="s3d-switch ${idleOn ? "on" : ""}" id="s3dSwitchIdleBake" role="switch" aria-checked="${idleOn ? "true" : "false"}"></button>
      </div>
    ` : ""}
    ${asrRowHtml}
  `;

  const btnInstallStatic = document.getElementById("s3dBtnInstallStaticPack");
  if (btnInstallStatic) {
    btnInstallStatic.addEventListener("click", async () => {
      btnInstallStatic.disabled = true;
      try {
        const res = await fetch("/api/rinne/voice-pack/install-static", { method: "POST" }).then((r) => r.json());
        if (res && res.ok) {
          const attached = (res.task && typeof window.attachSubmittedTask === "function")
            ? window.attachSubmittedTask(res.task, true)
            : false;
          if (typeof window.toast === "function") {
            window.toast(attached ? "已启动凛音 2,000 句语音包自动安装，可在右下角查看进度" : "已启动凛音 2,000 句语音包自动安装任务");
          }
        } else {
          if (typeof window.toast === "function") window.toast((res && res.detail) || "启动语音包安装失败", true);
        }
      } catch (err) {
        if (typeof window.toast === "function") window.toast("语音包安装失败：" + (err && err.message ? err.message : err), true);
      } finally {
        btnInstallStatic.disabled = false;
      }
    });
  }
  const btnImportZip = document.getElementById("s3dBtnImportStaticZip");
  const inpImportZip = document.getElementById("s3dInputStaticZip");
  if (btnImportZip && inpImportZip) {
    btnImportZip.addEventListener("click", () => inpImportZip.click());
    inpImportZip.addEventListener("change", async () => {
      const f = inpImportZip.files && inpImportZip.files[0];
      inpImportZip.value = "";
      if (!f) return;
      const oldTxt = btnImportZip.textContent;
      btnImportZip.disabled = true;
      btnImportZip.textContent = "⏳ 解压中...";
      try {
        const fd = new FormData();
        fd.append("file", f);
        const r = await fetch("/api/rinne/voice-pack/import-zip", { method: "POST", body: fd });
        const res = await r.json().catch(() => ({}));
        if (r.ok && res && res.ok) {
          if (res.voice_pack && voicePresetsMeta) {
            voicePresetsMeta.voice_pack = res.voice_pack;
            renderVoicePackPanel();
          } else {
            await loadVoicePresetsList();
          }
          if (typeof window.refreshSettingsVoicePackCard === "function") window.refreshSettingsVoicePackCard(false);
          if (typeof window.toast === "function") window.toast(res.summary_text || "凛音语音包导入解压完成");
        } else {
          if (typeof window.toast === "function") window.toast((res && res.detail) || `导入解压失败 (${r.status})`, true);
        }
      } catch (err) {
        if (typeof window.toast === "function") window.toast("导入失败：" + (err && err.message ? err.message : err), true);
      } finally {
        btnImportZip.disabled = false;
        btnImportZip.textContent = oldTxt;
      }
    });
  }

  panel.querySelectorAll(".s3d-mode-btn").forEach((modeBtn) => {
    modeBtn.addEventListener("click", async () => {
      if (modeBtn.disabled || modeBtn.classList.contains("active")) return;
      const nextMode = modeBtn.dataset.mode === "realtime" ? "realtime" : "async_only";
      const allModeBtns = Array.from(panel.querySelectorAll(".s3d-mode-btn"));
      allModeBtns.forEach((b) => { b.disabled = true; });
      try {
        const res = await persistRinneSetting({ voice_mode: nextMode });
        if (!res.ok) throw new Error((res.data && res.data.detail) || "切换模式失败");
        voiceMode = (res.data && res.data.voice_mode === "realtime") ? "realtime" : (res.data && res.data.voice_mode ? "async_only" : nextMode);
        if (voicePresetsMeta && voicePresetsMeta.voice_pack) {
          voicePresetsMeta.voice_pack.voice_mode = voiceMode;
          renderVoicePackPanel();
        } else {
          await loadVoicePresetsList();
        }
        if (typeof window.toast === "function") {
          window.toast(
            voiceMode === "realtime"
              ? "已切到「实时开口」：聊天与新台词将直接说出来（玩游戏自动释放显存）"
              : "已切到「省电模式」：仅播放已准备好的语音，绝不临时占用显卡"
          );
        }
        _syncChatStatusBadge();
        _syncVoiceCallUi();
      } catch (e) {
        allModeBtns.forEach((b) => { b.disabled = false; });
        if (typeof window.toast === "function") window.toast((e && e.message) || "切换模式失败", true);
      }
    });
  });

  panel.querySelectorAll(".s3d-tier-btn:not(.s3d-mode-btn)").forEach((tierBtn) => {
    tierBtn.addEventListener("click", async () => {
      if (tierBtn.disabled || tierBtn.classList.contains("active")) return;
      const tierId = tierBtn.dataset.tier || "";
      const tierLabel = tierBtn.dataset.tierLabel || tierId;
      if (!tierId) return;
      const allTierBtns = Array.from(panel.querySelectorAll(".s3d-tier-btn:not(.s3d-mode-btn)"));
      const prevDisabled = allTierBtns.map((b) => b.disabled);
      allTierBtns.forEach((b) => { b.disabled = true; });
      try {
        const r = await fetch("/api/rinne/voice-pack/select-model", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tier: tierId }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.detail || `切换失败 (${r.status})`);
        const vp = j.voice_pack || (j.hardware ? j : null);
        if (vp && voicePresetsMeta) {
          voicePresetsMeta.voice_pack = vp;
          renderVoicePackPanel();
        } else {
          await loadVoicePresetsList();
        }
        if (typeof clampDockToViewport === "function") requestAnimationFrame(clampDockToViewport);
        if (typeof window.toast === "function") {
          window.toast(`已切换至「${tierLabel}」`);
        }
      } catch (e) {
        allTierBtns.forEach((b, idx) => { b.disabled = prevDisabled[idx]; });
        if (typeof window.toast === "function") window.toast(e.message || "切换模型失败", true);
      }
    });
  });

  panel.querySelector("#s3dBtnDlModel")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    const oldTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "启动中...";
    try {
      const r = await fetch("/api/rinne/voice-pack/download-model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier: activeTier }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || `启动失败 (${r.status})`);
      const attached = (j.task && typeof window.attachSubmittedTask === "function")
        ? window.attachSubmittedTask(j.task, true)
        : true;
      if (attached && typeof window.toast === "function") {
        window.toast("已开始后台下载语音包，可在右下角查看进度");
      }
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message || "下载失败", true);
    } finally {
      btn.disabled = false;
      btn.textContent = oldTxt;
    }
  });

  panel.querySelector("#s3dBtnBakeDyn")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    if (Number((libContext && libContext.count) || 0) === 0 && aiLineQueue.length === 0) {
      // Refresh live library context once in case games were imported while Snow Window stayed open
      try {
        const stFresh = await fetch("/api/rinne/state").then((r) => (r.ok ? r.json() : null));
        if (stFresh && stFresh.ok && stFresh.context) libContext = stFresh.context;
      } catch { }
      if (Number((libContext && libContext.count) || 0) === 0 && aiLineQueue.length === 0) {
        if (typeof window.toast === "function") window.toast("当前游戏库还是空的，添加或导入游戏后再为你生成专属游戏库语音哦", true);
        return;
      }
    }
    const oldTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提交中...";
    try {
      const r = await fetch("/api/rinne/voice-pack/bake-dynamic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ langs: [voiceLang], max_new: 16 }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || `启动失败 (${r.status})`);
      const attached = (j.task && typeof window.attachSubmittedTask === "function")
        ? window.attachSubmittedTask(j.task, true)
        : true;
      if (attached && typeof window.toast === "function") {
        window.toast(
          isFullyReady
            ? "正在后台为你的游戏库生成凛音专属语音，完成后自动生效"
            : "已开始一键配置并生成游戏库语音，可在右下角查看进度"
        );
      }
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message || "启动失败", true);
    } finally {
      btn.disabled = false;
      btn.textContent = oldTxt;
    }
  });

  panel.querySelector("#s3dBtnPruneDyn")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    const oldTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "校验中...";
    try {
      const r = await fetch("/api/rinne/voice-pack/prune", { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || `校验失败 (${r.status})`);
      const pr = j.pruned || {};
      const rem = Number(pr.removed_entries || 0);
      const delF = Number(pr.deleted_files || 0);
      const val = Number(pr.valid_entries || 0);
      if (j.voice_pack && voicePresetsMeta) {
        voicePresetsMeta.voice_pack = j.voice_pack;
        renderVoicePackPanel();
      } else {
        loadVoicePresetsList();
      }
      refreshBakedDynamicPool();
      if (typeof window.toast === "function") {
        if (rem > 0 || delF > 0) {
          window.toast(`已清理 ${rem} 条过期专属语音（删除 ${delF} 个旧音频），当前保留 ${val} 条有效语音`);
        } else {
          window.toast(`校验完成：当前 ${val} 条专属语音均在有效期内且与游戏库一致`);
        }
      }
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message || "校验失败", true);
    } finally {
      btn.disabled = false;
      btn.textContent = oldTxt;
    }
  });

  panel.querySelector("#s3dBtnUnloadVram")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    const oldTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "释放中...";
    try {
      const r = await fetch("/api/rinne/voice-pack/unload", { method: "POST" });
      if (!r.ok) throw new Error(`释放失败 (${r.status})`);
      const vpStatus = await r.json().catch(() => null);
      if (vpStatus && voicePresetsMeta) {
        voicePresetsMeta.voice_pack = vpStatus.voice_pack || vpStatus;
        renderVoicePackPanel();
      } else {
        await loadVoicePresetsList();
      }
      if (typeof window.toast === "function") window.toast("已释放本地语音显存");
    } catch (e) {
      if (typeof window.toast === "function") window.toast(e.message || "释放显存失败", true);
    } finally {
      btn.disabled = false;
      btn.textContent = oldTxt;
    }
  });

  panel.querySelector("#s3dSwitchIdleBake")?.addEventListener("click", async (ev) => {
    const sw = ev.currentTarget;
    const next = !sw.classList.contains("on");
    sw.classList.toggle("on", next);
    sw.setAttribute("aria-checked", next ? "true" : "false");
    const res = await persistRinneSetting({ idle_bake_enabled: next });
    if (res.ok) {
      if (voicePresetsMeta && voicePresetsMeta.voice_pack) {
        voicePresetsMeta.voice_pack.idle_bake_enabled = next;
      }
    } else {
      sw.classList.toggle("on", !next);
      sw.setAttribute("aria-checked", !next ? "true" : "false");
    }
  });

  panel.querySelector("#s3dBtnInstallAsr")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    const oldTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "启动中...";
    try {
      const r = await fetch("/api/rinne/voice-chat/install-asr", { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j || !j.ok) throw new Error((j && j.detail) || `启动失败 (${r.status})`);
      const attached = (j.task && typeof window.attachSubmittedTask === "function")
        ? window.attachSubmittedTask(j.task, true)
        : true;
      if (j.task && j.task.id) _watchAsrInstallTask(j.task.id);
      if (attached && typeof window.toast === "function") {
        window.toast("已开始后台下载离线语音识别包（纯 CPU，不占显卡），可在右下角查看进度");
      }
    } catch (e) {
      if (typeof window.toast === "function") window.toast((e && e.message) || "下载离线识别包失败", true);
    } finally {
      btn.disabled = false;
      btn.textContent = oldTxt;
    }
  });
}

async function persistRinneSetting(patch) {
  try {
    const r = await fetch("/api/rinne/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = await r.json().catch(() => ({}));
    return { ok: Boolean(r && r.ok), data };
  } catch {
    return { ok: false, data: null };
  }
}

window.gcRefreshRinneVoicePack = () => {
  loadVoicePresetsList();
  refreshBakedDynamicPool();
  refreshVoiceChatStatus(true);
};

/* ============================================================================
   5. Interactive Touch FX (Sparks, Headpat Stroking, Cheek Poke, Braid Tug)
   ============================================================================ */
function spawnTouchSpark(xPx, yPx, symbol = "✦", isHeart = false) {
  if (!fxLayerEl) return;
  const el = document.createElement("span");
  el.className = "s3d-spark" + (isHeart ? " heart" : "");
  el.textContent = symbol;
  el.style.left = `${xPx + (Math.random() - 0.5) * 22}px`;
  el.style.top = `${yPx + (Math.random() - 0.5) * 14}px`;
  fxLayerEl.appendChild(el);
  setTimeout(() => el.remove(), 980);
}

function _resetDragHold() {
  dragHold.bangsLift = 0; dragHold.bangsSwing = 0; dragHold.bangsPart = 0;
  dragHold.sideLX = 0; dragHold.sideLY = 0; dragHold.sideRX = 0; dragHold.sideRY = 0;
  dragHold.braidX = 0; dragHold.braidY = 0;
  dragHold.handX = 0; dragHold.handY = 0;
  dragHold.cloakX = 0; dragHold.cloakY = 0;
  dragHold.pokeX = 0; dragHold.pokeY = 0;
  dragHold.headZ = 0; dragHold.headX = 0; dragHold.headY = 0;
  for (let i = 0; i < 5; i++) {
    bangDragHold[i] = 0;
    bangLiftHold[i] = 0;
  }
}

function _pulseTouchGlow(tu, tvGl, col = [0.95, 0.97, 1.0], dur = 0.45) {
  touchGlowUv = { x: Math.max(0.05, Math.min(0.95, tu)), y: Math.max(0.05, Math.min(0.95, tvGl)) };
  touchGlowCol = col;
  touchGlowTimer = Math.max(touchGlowTimer, dur);
}

function handleStagePointerDown(e) {
  if (!stageEl || document.hidden) return;
  // Only left mouse button (or touch primary contact) initiates petting / hair strokes / grabs
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const r = refreshStageRect();
  stagePointerDown = true;
  stageDragTotal = 0;
  suppressNextStageClick = false;
  _resetDragHold();
  if (r) {
    const ux = (e.clientX - r.left) / Math.max(1, r.width);
    const uy = (e.clientY - r.top) / Math.max(1, r.height);
    vrmPointerHovering = true;
    vrmPointerScreen = { ux, uy };
    const { tu, tvGl } = screenToTexUv(ux, uy);
    activeDragZone = detectHitZone(ux, uy);
    dragStartTex = { tu, tvGl };
    if (activeDragZone === "cloak" || activeDragZone === "collar") {
      cloakUv = { x: tu, y: tvGl };
    } else if (activeDragZone === "cheek" || activeDragZone === "mouth" || activeDragZone === "nose" || activeDragZone === "chin") {
      pokeUv = { x: tu, y: tvGl };
    }
  } else {
    activeDragZone = "";
  }
  lastPetX = e.clientX;
  lastPetY = e.clientY;
  lastPetAt = performance.now();
  try { stageEl.setPointerCapture(e.pointerId); } catch { }
}

function endStagePointer(e) {
  if (!stagePointerDown) return;
  stagePointerDown = false;
  activeDragZone = "";
  _resetDragHold();
  if (stageDragTotal > 8) suppressNextStageClick = true;
  petStrokeAccum = 0;
  bangsStrokeAccum = 0;
  braidSwingAccum = 0;
  cloakStrokeAccum = 0;
  handStrokeAccum = 0;
  cheekStrokeAccum = 0;
  claspStrokeAccum = 0;
  earStrokeAccum = 0;
  faceDetailStrokeAccum = 0;
  if (stageEl) stageEl.classList.remove("petting");
  if (e && e.pointerId != null && stageEl) {
    try {
      if (stageEl.hasPointerCapture(e.pointerId)) stageEl.releasePointerCapture(e.pointerId);
    } catch { }
  }
}

const _HAIR_FLOW_ZONES = new Set(["headpat", "bangs", "side_hair_l", "side_hair_r", "braid"]);

function handleStagePointerMove(e) {
  if (!stageEl || document.hidden) return;
  const r = cachedStageRect || refreshStageRect();
  if (!r) return;
  const ux = (e.clientX - r.left) / Math.max(1, r.width);
  const uy = (e.clientY - r.top) / Math.max(1, r.height);
  vrmPointerHovering = true;
  vrmPointerScreen = { ux, uy };
  const { tu, tvGl } = screenToTexUv(ux, uy);
  live2dPointerTex = { tu, tvGl, active: true };
  lastPointerMoveAt = performance.now();
  _markRinneActive(2400);
  const hovered = detectHitZone(ux, uy);
  hoverZone = hovered;
  if (hovered !== prevHoverZone) {
    prevHoverZone = hovered;
    stageEl.classList.toggle(
      "zone-headpat",
      hovered === "headpat" || hovered === "bangs" || hovered === "side_hair_l" || hovered === "side_hair_r" || hovered === "braid"
    );
    stageEl.classList.toggle(
      "zone-delicate",
      hovered === "ear" || hovered === "cheek" || hovered === "clasp" || hovered === "hand" || hovered === "nose" || hovered === "mouth" || hovered === "chin" || hovered === "collar" || hovered === "eyes" || hovered === "cloak"
    );
  }

  // Require left mouse button pressed for active interaction (passive hover gives whisper-soft strand breeze!)
  const primaryHeld = stagePointerDown && (e.pointerType !== "mouse" || (e.buttons & 1) === 1);
  if (!primaryHeld) {
    if (stagePointerDown) endStagePointer(e);
    // Whisper-subtle passive hair breeze as cursor glides across bangs, side locks, or braid (zero voice spam!)
    const hdx = lastHoverX ? (e.clientX - lastHoverX) : 0;
    const hdy = lastHoverY ? (e.clientY - lastHoverY) : 0;
    lastHoverX = e.clientX;
    lastHoverY = e.clientY;
    const hDist = Math.hypot(hdx, hdy);
    if (hDist > 2.0 && hDist < 48) {
      if (activeMode === "vrm" && _HAIR_FLOW_ZONES.has(hovered)) {
        vrmHairWind.x = Math.max(-0.24, Math.min(0.24, vrmHairWind.x + hdx * 0.008));
        vrmHairWind.y = Math.max(-0.16, Math.min(0.22, vrmHairWind.y - hdy * 0.006));
      }
      if (hovered === "bangs" || hovered === "headpat") {
        for (let si = 0; si < 5; si++) {
          const dS = Math.abs(BANG_STRAND_ROOTS[si].x - tu);
          const wS = Math.exp(-(dS * dS) / 0.0065);
          if (wS > 0.06) {
            spBangMid[si].impulse(Math.max(-0.22, Math.min(0.22, hdx * 0.009 * wS)));
          }
        }
      } else if (hovered === "side_hair_l") {
        spSideHairLX.impulse(Math.max(-0.18, Math.min(0.18, hdx * 0.007)));
        spSideHairLY.impulse(Math.max(-0.08, Math.min(0.12, -hdy * 0.005)));
        spSideLTip.impulse(Math.max(-0.16, Math.min(0.16, hdx * 0.006)));
      } else if (hovered === "side_hair_r") {
        spSideHairRX.impulse(Math.max(-0.18, Math.min(0.18, hdx * 0.007)));
        spSideHairRY.impulse(Math.max(-0.08, Math.min(0.12, -hdy * 0.005)));
        spSideRTip.impulse(Math.max(-0.16, Math.min(0.16, hdx * 0.006)));
      } else if (hovered === "braid") {
        spBraidSwingX.impulse(Math.max(-0.24, Math.min(0.24, hdx * 0.010)));
        spBraidTipX.impulse(Math.max(-0.20, Math.min(0.20, hdx * 0.008)));
      }
    }
    return;
  }

  // Gracefully release drag if cursor leaves the stage bounds so pulling far away NEVER stretches or distorts her!
  if (ux < -0.04 || ux > 1.04 || uy < -0.04 || uy > 1.04) {
    endStagePointer(e);
    return;
  }

  const now = performance.now();
  const dtMove = lastPetAt ? (now - lastPetAt) : 999;
  const dx = dtMove < 380 ? (e.clientX - lastPetX) : (e.movementX || 0);
  const dy = dtMove < 380 ? (e.clientY - lastPetY) : (e.movementY || 0);
  const dist = Math.hypot(dx, dy);
  stageDragTotal += dist;

  // Seamless flow across hair zones, while keeping grabbed zones (braid/cloak/hand/cheek) locked smoothly!
  let zone = activeDragZone || hovered;
  if (_HAIR_FLOW_ZONES.has(zone) && _HAIR_FLOW_ZONES.has(hovered)) {
    if (zone !== "braid") zone = hovered;
  }

  // Feed active drag combing velocity into 3D VRM hair SpringBone wind for tactile strand parting!
  if (activeMode === "vrm" && dist > 1.0 && dist < 90) {
    if (_HAIR_FLOW_ZONES.has(zone)) {
      vrmHairWind.x = Math.max(-0.55, Math.min(0.55, vrmHairWind.x + dx * 0.022));
      vrmHairWind.y = Math.max(-0.35, Math.min(0.48, vrmHairWind.y - dy * 0.018));
      vrmHairWind.z = Math.max(-0.22, Math.min(0.28, vrmHairWind.z + Math.abs(dx) * 0.006));
    } else if (zone === "hand") {
      vrmHandWaveTimer = Math.max(vrmHandWaveTimer, 1.35);
    } else if (zone === "cloak" || zone === "collar") {
      spVrmSpineZ.impulse(Math.max(-0.45, Math.min(0.45, dx * 0.012)));
    }
  }

  // Soft-saturating tanh relative offset: stays graceful & anatomically true even on longer strokes!
  const relTu = Math.tanh((tu - dragStartTex.tu) * 2.4) * 0.28;
  const relTv = Math.tanh((tvGl - dragStartTex.tvGl) * 2.4) * 0.24;
  const px = e.clientX - r.left;
  const py = e.clientY - r.top;

  if (zone === "headpat") {
    if (dtMove < 380 && dist > 1.4 && dist < 80) {
      petStrokeAccum += dist;
      isPetting = true;
      petHighlightTimer = 0.72;
      stageEl.classList.add("petting");
      bangsFocusX = Math.max(0.38, Math.min(0.55, tu));
      _pulseTouchGlow(tu, tvGl, [0.96, 0.94, 1.0], 0.42);
      // Calm, dignified head nuzzle + gentle silk hair sway (ZERO jelly bounce!)
      dragHold.headZ = Math.max(-0.08, Math.min(0.08, relTu * 0.36));
      dragHold.headX = 0.036;
      for (let si = 0; si < 5; si++) {
        const dS = BANG_STRAND_ROOTS[si].x - tu;
        const wS = Math.exp(-(dS * dS) / 0.014);
        bangDragHold[si] = Math.max(-0.38, Math.min(0.38, relTu * 1.4 * wS));
        spBangMid[si].impulse(Math.max(-0.28, Math.min(0.28, dx * 0.010 * (0.45 + 0.55 * wS))));
        spBangLift[si].impulse(Math.max(-0.08, Math.min(0.22, (-dy * 0.008 + 0.03) * wS)));
      }
      spBangsSwing.impulse(Math.max(-0.28, Math.min(0.28, dx * 0.010)));
      spBangsLift.impulse(Math.max(-0.08, Math.min(0.22, -dy * 0.008 + 0.03)));
      spSideHairLX.impulse(Math.max(-0.24, Math.min(0.24, dx * 0.009)));
      spSideHairRX.impulse(Math.max(-0.24, Math.min(0.24, dx * 0.009)));
      spBraidSwingX.impulse(Math.max(-0.28, Math.min(0.28, dx * 0.010)));
      spHeadZ.impulse(Math.max(-0.04, Math.min(0.04, dx * 0.0016)));
      spHairX.impulse(Math.max(-0.28, Math.min(0.28, -dx * 0.008)));
      if (currFaceKey !== "gentle_smile" && currFaceKey !== "shy_avert" && currFaceKey !== "laugh_bright") {
        prevFaceKey = currFaceKey;
        currFaceKey = "gentle_smile";
        exprCrossfade = 0.0;
      }
      if (now - lastSparkAt > 200) {
        lastSparkAt = now;
        const isH = Math.random() < 0.65;
        spawnTouchSpark(px, py, isH ? "♡" : "✦", isH);
      }
      if (petStrokeAccum > 155 && _canTriggerHoverDialogue(now, lastPetSpeakAt)) {
        petStrokeAccum = 0;
        lastPetSpeakAt = now;
        triggerDialogue(pickNextLine("touch_headpat"));
        _recordRinneInteraction("headpat");
      }
    }
  } else if (zone === "bangs") {
    // Gentle silky bangs brush with restrained bounds (ZERO forehead/face distortion!)
    if (dist > 1.0 && dist < 95) {
      stageEl.classList.add("petting");
      bangsFocusX = Math.max(0.35, Math.min(0.57, tu));
      _pulseTouchGlow(tu, tvGl, [0.94, 0.97, 1.0], 0.42);
      for (let si = 0; si < 5; si++) {
        const dS = BANG_STRAND_ROOTS[si].x - tu;
        const prox = Math.exp(-(dS * dS) / 0.011);
        bangDragHold[si] = Math.max(-0.48, Math.min(0.48, relTu * 2.0 * (0.35 + 0.65 * prox)));
        bangLiftHold[si] = Math.max(-0.08, Math.min(0.36, (relTv * 1.4 + Math.abs(relTu) * 0.65) * (0.4 + 0.6 * prox)));
        spBangMid[si].impulse(Math.max(-0.45, Math.min(0.45, dx * 0.018 * (0.35 + 0.65 * prox))));
        spBangLift[si].impulse(Math.max(-0.10, Math.min(0.32, (-dy * 0.014 + Math.abs(dx) * 0.005) * prox)));
      }
      dragHold.sideLX = Math.max(-0.24, Math.min(0.20, relTu * 0.9));
      dragHold.sideRX = Math.max(-0.20, Math.min(0.24, relTu * 0.9));
      dragHold.headZ = Math.max(-0.06, Math.min(0.06, relTu * 0.25));
      spSideHairLX.impulse(Math.max(-0.30, Math.min(0.30, dx * 0.012)));
      spSideHairRX.impulse(Math.max(-0.30, Math.min(0.30, dx * 0.012)));
      spBraidSwingX.impulse(Math.max(-0.30, Math.min(0.30, dx * 0.012)));
      spHairX.impulse(Math.max(-0.28, Math.min(0.28, -dx * 0.008)));
      bangsStrokeAccum += dist;
      if (now - lastSparkAt > 250) {
        lastSparkAt = now;
        spawnTouchSpark(px, py, "✨", false);
      }
      if (bangsStrokeAccum > 160 && _canTriggerHoverDialogue(now, lastBangsSpeakAt)) {
        bangsStrokeAccum = 0;
        lastBangsSpeakAt = now;
        triggerDialogue(pickNextLine("zone:bangs"));
        _recordRinneInteraction("bangs");
      }
    }
  } else if (zone === "side_hair_l" || zone === "side_hair_r") {
    // Gentle side-hair sway & tuck (restrained silk flow, ZERO rubbery stretch!)
    if (dist > 1.2 && dist < 85) {
      stageEl.classList.add("petting");
      _pulseTouchGlow(tu, tvGl, [0.92, 0.96, 1.0], 0.38);
      const isLeft = zone === "side_hair_l";
      if (isLeft) {
        dragHold.sideLX = Math.max(-0.44, Math.min(0.36, relTu * 1.8));
        dragHold.sideLY = Math.max(-0.18, Math.min(0.36, relTv * 1.4));
        spSideHairLX.impulse(Math.max(-0.48, Math.min(0.48, dx * 0.018)));
        spSideHairLY.impulse(Math.max(-0.20, Math.min(0.35, -dy * 0.014)));
      } else {
        dragHold.sideRX = Math.max(-0.36, Math.min(0.44, relTu * 1.8));
        dragHold.sideRY = Math.max(-0.18, Math.min(0.36, relTv * 1.4));
        spSideHairRX.impulse(Math.max(-0.48, Math.min(0.48, dx * 0.018)));
        spSideHairRY.impulse(Math.max(-0.20, Math.min(0.35, -dy * 0.014)));
        spBraidSwingX.impulse(Math.max(-0.36, Math.min(0.36, dx * 0.014)));
      }
      spBangsSwing.impulse(Math.max(-0.20, Math.min(0.20, dx * 0.008)));
      spHeadZ.impulse(Math.max(-0.04, Math.min(0.04, dx * 0.0014)));
      bangsStrokeAccum += dist;
      if (now - lastSparkAt > 260) {
        lastSparkAt = now;
        spawnTouchSpark(px, py, "✨", false);
      }
      if (bangsStrokeAccum > 160 && _canTriggerHoverDialogue(now, lastBangsSpeakAt)) {
        bangsStrokeAccum = 0;
        lastBangsSpeakAt = now;
        triggerDialogue(pickNextLine(isLeft ? "zone:bangs" : (Math.random() < 0.5 ? "zone:bangs" : "zone:braid")));
        _recordRinneInteraction(zone);
      }
    }
  } else if (zone === "braid") {
    // Graceful weighted side-braid pendulum sway (smooth critically damped settling!)
    if (dist > 1.2 && dist < 85) {
      stageEl.classList.add("petting");
      _pulseTouchGlow(tu, tvGl, [0.90, 0.94, 1.0], 0.36);
      dragHold.braidX = Math.max(-0.62, Math.min(0.62, relTu * 2.4));
      dragHold.braidY = Math.max(-0.16, Math.min(0.42, relTv * 1.8 + Math.abs(relTu) * 0.6));
      spBraidSwingX.impulse(Math.max(-0.62, Math.min(0.62, dx * 0.022)));
      spBraidLiftY.impulse(Math.max(-0.18, Math.min(0.38, -dy * 0.016 + Math.abs(dx) * 0.006)));
      spSideHairRX.impulse(Math.max(-0.30, Math.min(0.30, dx * 0.012)));
      braidSwingAccum += dist;
      if (now - lastSparkAt > 280) {
        lastSparkAt = now;
        spawnTouchSpark(px, py, "♪", false);
      }
      if (braidSwingAccum > 165 && _canTriggerHoverDialogue(now, lastBraidSpeakAt)) {
        braidSwingAccum = 0;
        lastBraidSpeakAt = now;
        triggerDialogue(pickNextLine("zone:braid"));
        _recordRinneInteraction("braid");
      }
    }
  } else if (zone === "cloak" && dist > 1.2 && dist < 85) {
    // Natural shoulder poise & winter snow swirl (ZERO rubber cloth stretching!)
    stageEl.classList.add("petting");
    dragHold.headZ = Math.max(-0.07, Math.min(0.07, -relTu * 0.28));
    dragHold.headY = Math.max(-0.08, Math.min(0.08, -relTu * 0.32));
    spSnowGustX.impulse(Math.max(-1.0, Math.min(1.0, dx * 0.032)));
    spHeadZ.impulse(Math.max(-0.04, Math.min(0.04, -dx * 0.0016)));
    spLeanZ.impulse(-0.015);
    cloakStrokeAccum += dist;
    if (now - lastSparkAt > 300) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "❄", false);
    }
    if (cloakStrokeAccum > 130 && _canTriggerHoverDialogue(now, lastCloakSpeakAt)) {
      cloakStrokeAccum = 0;
      lastCloakSpeakAt = now;
      earBlushTimer = Math.max(earBlushTimer, 2.6);
      spHeadZ.impulse(tu < 0.5 ? 0.10 : -0.10);
      const reactExpr = pickExpressionForMood(Math.random() < 0.55 ? "shy" : "pout");
      triggerDialogue(pickNextLine("zone:cloak"), reactExpr);
      _recordRinneInteraction("cloak");
    }
  } else if (zone === "collar" && dist > 1.2 && dist < 80) {
    // Ticklish neck / white stand-collar shy shoulder hunch & chin-tuck (ZERO cloth warp!)
    stageEl.classList.add("petting");
    earBlushTimer = Math.max(earBlushTimer, 2.8);
    _pulseTouchGlow(tu, tvGl, [1.0, 0.78, 0.84], 0.42);
    dragHold.headX = 0.09;
    dragHold.headZ = tu < 0.5 ? -0.07 : 0.07;
    spBraidSwingX.impulse(Math.max(-0.28, Math.min(0.28, dx * 0.010)));
    cloakStrokeAccum += dist;
    if (now - lastSparkAt > 260) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "///", true);
    }
    if (cloakStrokeAccum > 105 && _canTriggerHoverDialogue(now, lastCloakSpeakAt)) {
      cloakStrokeAccum = 0;
      lastCloakSpeakAt = now;
      const shyExpr = pickExpressionForMood("shy");
      triggerDialogue(pickNextLine(Math.random() < 0.55 ? "zone:cloak" : "zone:ear"), shyExpr);
      _recordRinneInteraction("collar");
    }
  } else if (zone === "clasp" && dist > 1.2 && dist < 75) {
    // Silver crescent brooch moonlight shimmer!
    stageEl.classList.add("petting");
    spClaspGlow.impulse(Math.min(1.4, dist * 0.075));
    claspStrokeAccum += dist;
    if (now - lastSparkAt > 230) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "☾", false);
    }
    if (claspStrokeAccum > 95 && _canTriggerHoverDialogue(now, lastClaspSpeakAt)) {
      claspStrokeAccum = 0;
      lastClaspSpeakAt = now;
      spClaspGlow.impulse(2.8);
      triggerDialogue(pickNextLine("zone:clasp"));
      _recordRinneInteraction("clasp");
    }
  } else if (zone === "hand" && dist > 1.2 && dist < 80) {
    // Poised raised hand tilt + cozy palm glow (ZERO rubbery finger distortion!)
    stageEl.classList.add("petting");
    _pulseTouchGlow(tu, tvGl, [1.0, 0.86, 0.88], 0.45);
    dragHold.handX = Math.max(-0.42, Math.min(0.42, relTu * 1.8));
    dragHold.handY = Math.max(-0.28, Math.min(0.42, relTv * 1.8 + 0.08));
    spHandX.impulse(Math.max(-0.42, Math.min(0.42, dx * 0.016)));
    spHandY.impulse(Math.max(-0.36, Math.min(0.42, -dy * 0.016 + 0.04)));
    spHeadZ.impulse(Math.max(-0.04, Math.min(0.04, dx * 0.0014)));
    handStrokeAccum += dist;
    if (now - lastSparkAt > 250) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "♡", true);
    }
    if (handStrokeAccum > 115 && _canTriggerHoverDialogue(now, lastHandSpeakAt)) {
      handStrokeAccum = 0;
      lastHandSpeakAt = now;
      earBlushTimer = Math.max(earBlushTimer, 2.4);
      const warmExpr = pickExpressionForMood(Math.random() < 0.6 ? "warm" : "shy");
      triggerDialogue(pickNextLine("zone:hand"), warmExpr);
      _recordRinneInteraction("hand");
    }
  } else if (zone === "cheek" && dist > 1.2 && dist < 75) {
    // Warm rigid-head cheek nuzzle + rosy blush (ZERO jelly cheek stretching!)
    stageEl.classList.add("petting");
    _pulseTouchGlow(tu, tvGl, [1.0, 0.72, 0.78], 0.46);
    dragHold.headZ = tu < 0.48 ? 0.07 : -0.07;
    dragHold.headY = tu < 0.48 ? -0.06 : 0.06;
    spHeadZ.impulse(Math.max(-0.04, Math.min(0.04, -dx * 0.0015)));
    earBlushTimer = Math.max(earBlushTimer, 2.4);
    cheekStrokeAccum += dist;
    if (now - lastSparkAt > 260) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "✿", true);
    }
    if (cheekStrokeAccum > 110 && _canTriggerHoverDialogue(now, lastCheekSpeakAt)) {
      cheekStrokeAccum = 0;
      lastCheekSpeakAt = now;
      const shyExpr = pickExpressionForMood(Math.random() < 0.55 ? "shy" : "warm");
      triggerDialogue(pickNextLine("touch_cheek"), shyExpr);
      _recordRinneInteraction("cheek");
    }
  } else if (zone === "ear" && dist > 1.2 && dist < 75) {
    // Sensitive ear tickle: rosy ear-tip blush + shy head tilt away + gentle braid sway!
    stageEl.classList.add("petting");
    earBlushTimer = Math.max(earBlushTimer, 4.0);
    _pulseTouchGlow(0.666, 0.598, [1.0, 0.62, 0.70], 0.55);
    dragHold.headZ = -0.10;
    dragHold.headY = -0.08;
    spHeadZ.impulse(-0.05);
    spBraidSwingX.impulse(Math.max(-0.36, Math.min(0.36, dx * 0.014 + 0.10)));
    spSideHairRX.impulse(Math.max(-0.30, Math.min(0.30, dx * 0.012 + 0.08)));
    earStrokeAccum += dist;
    if (now - lastSparkAt > 240) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "///", true);
    }
    if (earStrokeAccum > 90 && _canTriggerHoverDialogue(now, lastEarSpeakAt)) {
      earStrokeAccum = 0;
      lastEarSpeakAt = now;
      spHeadZ.impulse(-0.14);
      spHeadY.impulse(-0.09);
      const shyExpr = pickExpressionForMood("shy");
      triggerDialogue(pickNextLine("zone:ear"), shyExpr);
      _recordRinneInteraction("ear");
    }
  } else if (zone === "eyes" && dist > 1.5 && dist < 80) {
    // Playful peek-a-boo blink flutter & lean-back!
    stageEl.classList.add("petting");
    if (blinkPhase === 0) blinkPhase = 0.001;
    dragHold.headX = -0.05;
    spLeanZ.impulse(-0.025);
    faceDetailStrokeAccum += dist;
    if (now - lastSparkAt > 280) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "✦", false);
    }
    if (faceDetailStrokeAccum > 110 && _canTriggerHoverDialogue(now, lastFaceDetailSpeakAt)) {
      faceDetailStrokeAccum = 0;
      lastFaceDetailSpeakAt = now;
      const eyeExpr = pickExpressionForMood(Math.random() < 0.5 ? "tease" : "curious");
      triggerDialogue(pickNextLine("zone:eyes"), eyeExpr);
      _recordRinneInteraction("eyes");
    }
  } else if ((zone === "nose" || zone === "mouth" || zone === "chin") && dist > 1.2 && dist < 75) {
    // Dignified rigid-head micro-acting (chin lift / blink / shy tilt — ZERO silicone face warping!)
    stageEl.classList.add("petting");
    _pulseTouchGlow(tu, tvGl, [1.0, 0.78, 0.84], 0.42);
    earBlushTimer = Math.max(earBlushTimer, 2.2);
    if (zone === "chin") {
      dragHold.headX = -0.09;
    } else if (zone === "nose") {
      dragHold.headX = -0.04;
      if (blinkPhase === 0 && dist > 4) blinkPhase = 0.001;
    } else {
      dragHold.headZ = tu < 0.48 ? 0.05 : -0.05;
    }
    faceDetailStrokeAccum += dist;
    if (now - lastSparkAt > 260) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, zone === "nose" ? "✦" : "✿", zone !== "nose");
    }
    if (faceDetailStrokeAccum > 105 && _canTriggerHoverDialogue(now, lastFaceDetailSpeakAt)) {
      faceDetailStrokeAccum = 0;
      lastFaceDetailSpeakAt = now;
      const mood = zone === "nose" ? "curious" : (Math.random() < 0.55 ? "shy" : "smirk");
      triggerDialogue(pickNextLine(zone === "nose" ? "zone:eyes" : "zone:mouth"), pickExpressionForMood(mood));
      _recordRinneInteraction(zone);
    }
  } else if (zone === "window" && dist > 1.5 && dist < 95) {
    // Interactive snowy winter glass: swirl the 3D falling snow in drag direction!
    spSnowGustX.impulse(Math.max(-2.2, Math.min(2.2, dx * 0.09)));
    spSnowGustY.impulse(Math.max(-1.8, Math.min(1.8, -dy * 0.07)));
    if (now - lastSparkAt > 220) {
      lastSparkAt = now;
      spawnTouchSpark(px, py, "❄", false);
    }
  }

  lastPetX = e.clientX;
  lastPetY = e.clientY;
  lastPetAt = now;
}

function handleStageClick(e) {
  if (!stageEl) return;
  if (suppressNextStageClick) {
    suppressNextStageClick = false;
    return;
  }
  const r = refreshStageRect() || stageEl.getBoundingClientRect();
  const ux = (e.clientX - r.left) / Math.max(1, r.width);
  const uy = (e.clientY - r.top) / Math.max(1, r.height);
  const { tu, tvGl } = screenToTexUv(ux, uy);
  const px = e.clientX - r.left;
  const py = e.clientY - r.top;
  const zone = detectHitZone(ux, uy);
  const nowClick = performance.now();
  const canSpeakNow = _canTriggerClickDialogue(nowClick);
  if (canSpeakNow && zone && zone !== "window") {
    _recordRinneInteraction(zone);
  }

  if (zone === "headpat") {
    isPetting = true;
    petHighlightTimer = 0.85;
    bangsFocusX = Math.max(0.38, Math.min(0.55, tu));
    _pulseTouchGlow(tu, tvGl, [0.96, 0.94, 1.0], 0.55);
    spBangsLift.impulse(0.32);
    spBangsSwing.impulse((Math.random() - 0.5) * 0.30);
    spSideHairLX.impulse(-0.24);
    spSideHairRX.impulse(0.24);
    spBraidSwingX.impulse(0.28);
    spSquish.impulse(0.35);
    spawnTouchSpark(px, py, "♡", true);
    spawnTouchSpark(px + 12, py - 8, "✦", false);
    if (canSpeakNow) triggerDialogue(pickNextLine("touch_headpat"));
    return;
  }
  if (zone === "bangs") {
    bangsFocusX = Math.max(0.35, Math.min(0.57, tu));
    const outDir = tu < 0.47 ? -1 : 1;
    _pulseTouchGlow(tu, tvGl, [0.94, 0.97, 1.0], 0.52);
    for (let si = 0; si < 5; si++) {
      const dS = BANG_STRAND_ROOTS[si].x - tu;
      const prox = Math.exp(-(dS * dS) / 0.012);
      const sDir = dS >= 0 ? 1 : -1;
      spBangMid[si].impulse(sDir * (0.28 + 0.45 * prox));
      spBangLift[si].impulse(0.15 + 0.30 * prox);
    }
    spSideHairLX.impulse(-0.35);
    spSideHairRX.impulse(0.35);
    spBraidSwingX.impulse(outDir * 0.38);
    spHeadZ.impulse(-outDir * 0.06);
    spawnTouchSpark(px, py, "✨", false);
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:bangs"));
    return;
  }
  if (zone === "side_hair_l" || zone === "side_hair_r") {
    const isLeft = zone === "side_hair_l";
    _pulseTouchGlow(tu, tvGl, [0.92, 0.96, 1.0], 0.50);
    if (isLeft) {
      spSideHairLX.impulse(-0.55);
      spSideHairLY.impulse(0.28);
      spHeadZ.impulse(0.06);
      spBangsSwing.impulse(-0.22);
    } else {
      spSideHairRX.impulse(0.55);
      spSideHairRY.impulse(0.28);
      spBraidSwingX.impulse(0.48);
      spBraidLiftY.impulse(0.24);
      spHeadZ.impulse(-0.06);
      spBangsSwing.impulse(0.22);
    }
    spawnTouchSpark(px, py, "✨", false);
    spawnTouchSpark(px + (isLeft ? -10 : 10), py - 8, "✦", false);
    if (canSpeakNow) triggerDialogue(pickNextLine(isLeft ? "zone:bangs" : (Math.random() < 0.5 ? "zone:bangs" : "zone:braid")));
    return;
  }
  if (zone === "ear") {
    earBlushTimer = 4.2;
    _pulseTouchGlow(0.666, 0.598, [1.0, 0.60, 0.68], 0.65);
    spHeadZ.impulse(-0.18);
    spHeadY.impulse(-0.11);
    spBraidSwingX.impulse(0.42);
    spSideHairRX.impulse(0.35);
    spawnTouchSpark(px, py, "♡", true);
    spawnTouchSpark(px + 10, py - 10, "///", true);
    const shyExpr = pickExpressionForMood("shy");
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:ear"), shyExpr);
    return;
  }
  if (zone === "eyes") {
    blinkPhase = 0.001;
    doubleBlinkPending = true;
    spLeanZ.impulse(-0.08);
    spHeadX.impulse(-0.06);
    spawnTouchSpark(px, py, "✦", false);
    const eyeExpr = pickExpressionForMood(Math.random() < 0.5 ? "tease" : "curious");
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:eyes"), eyeExpr);
    return;
  }
  if (zone === "nose") {
    _pulseTouchGlow(tu, tvGl, [1.0, 0.84, 0.88], 0.45);
    blinkPhase = 0.001;
    doubleBlinkPending = true;
    spLeanZ.impulse(-0.10);
    spHeadX.impulse(-0.09);
    earBlushTimer = Math.max(earBlushTimer, 2.2);
    spawnTouchSpark(px, py, "✦", false);
    spawnTouchSpark(px + 8, py - 10, "✿", true);
    const boopExpr = pickExpressionForMood(Math.random() < 0.5 ? "curious" : "pout");
    if (canSpeakNow) triggerDialogue(pickNextLine(Math.random() < 0.5 ? "zone:eyes" : "touch_cheek"), boopExpr);
    return;
  }
  if (zone === "mouth") {
    _pulseTouchGlow(tu, tvGl, [1.0, 0.74, 0.80], 0.48);
    earBlushTimer = 2.8;
    spHeadZ.impulse(0.08);
    spawnTouchSpark(px, py, "✿", true);
    const shyExpr = pickExpressionForMood(Math.random() < 0.55 ? "shy" : "smirk");
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:mouth"), shyExpr);
    return;
  }
  if (zone === "chin") {
    _pulseTouchGlow(tu, tvGl, [1.0, 0.82, 0.86], 0.50);
    earBlushTimer = Math.max(earBlushTimer, 2.4);
    spHeadX.impulse(-0.15);
    spHeadZ.impulse(0.07);
    spawnTouchSpark(px, py, "♡", true);
    const chinExpr = pickExpressionForMood(Math.random() < 0.55 ? "smirk" : "shy");
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:mouth"), chinExpr);
    return;
  }
  if (zone === "cheek") {
    _pulseTouchGlow(tu, tvGl, [1.0, 0.70, 0.76], 0.52);
    const dir = tu < 0.48 ? 1 : -1;
    spHeadZ.impulse(-dir * 0.12);
    spHeadY.impulse(-dir * 0.08);
    spSideHairLX.impulse(dir * 0.22);
    spSideHairRX.impulse(dir * 0.22);
    earBlushTimer = Math.max(earBlushTimer, 2.4);
    spawnTouchSpark(px, py, "✿", true);
    if (canSpeakNow) triggerDialogue(pickNextLine("touch_cheek"));
    return;
  }
  if (zone === "braid") {
    _pulseTouchGlow(tu, tvGl, [0.90, 0.94, 1.0], 0.46);
    spBraidSwingX.impulse(0.68);
    spBraidLiftY.impulse(0.32);
    spSideHairRX.impulse(0.30);
    spHeadZ.impulse(0.07);
    spawnTouchSpark(px, py, "♪", false);
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:braid"));
    return;
  }
  if (zone === "clasp") {
    spClaspGlow.impulse(3.2);
    spSquish.impulse(0.20);
    spawnTouchSpark(px, py, "☾", false);
    spawnTouchSpark(px + 10, py - 8, "✦", false);
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:clasp"));
    return;
  }
  if (zone === "collar") {
    _pulseTouchGlow(tu, tvGl, [1.0, 0.78, 0.84], 0.50);
    earBlushTimer = Math.max(earBlushTimer, 3.0);
    spHeadX.impulse(0.14);
    spHeadZ.impulse(tu < 0.5 ? -0.10 : 0.10);
    spBraidSwingX.impulse(0.30);
    spawnTouchSpark(px, py, "///", true);
    const shyExpr = pickExpressionForMood("shy");
    if (canSpeakNow) triggerDialogue(pickNextLine(Math.random() < 0.5 ? "zone:cloak" : "zone:ear"), shyExpr);
    return;
  }
  if (zone === "cloak") {
    const outX = tu < 0.48 ? -0.7 : 0.7;
    spVrmSpineZ.impulse(outX * 0.22);
    spSnowGustX.impulse(outX * 0.85);
    spHeadZ.impulse(tu < 0.5 ? 0.09 : -0.09);
    earBlushTimer = Math.max(earBlushTimer, 2.4);
    spawnTouchSpark(px, py, "❄", false);
    const reactExpr = pickExpressionForMood(Math.random() < 0.55 ? "shy" : "pout");
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:cloak"), reactExpr);
    return;
  }
  if (zone === "hand") {
    _pulseTouchGlow(tu, tvGl, [1.0, 0.86, 0.88], 0.55);
    spHandX.impulse(0.45);
    spHandY.impulse(0.52);
    vrmHandWaveTimer = 2.0;
    spArmWave.impulse(0.95);
    spHeadZ.impulse(0.08);
    earBlushTimer = Math.max(earBlushTimer, 2.0);
    spawnTouchSpark(px, py, "♡", true);
    spawnTouchSpark(px - 8, py - 10, "✦", false);
    if (canSpeakNow) triggerDialogue(pickNextLine("zone:hand"));
    return;
  }

  // Snowy window glass click: gentle snowflake gust + casual chat!
  spSnowGustX.impulse((tu - 0.5) * 2.4);
  spSnowGustY.impulse(0.9);
  spawnTouchSpark(px, py, "❄", false);
  if (canSpeakNow) triggerDialogue(pickNextLine(""));
}

/* ============================================================================
   6. CINEMA-GRADE MULTI-ACT WINTER-WINDOW AWAKENING ANIMATION
      - Act I  (0.0-1.4s): Procedural branching fractal frost crystals + Celesta chime
      - Act II (1.4-2.9s): Rotating silver astrolabe & crescent + 3D double-leaf window opens
      - Act III(2.9-5.3s): Illuminated Rinne reveal + UR Achievement Plaque + Acted Voice
      - Act IV (5.3-6.4s): Graceful snow-mist dissolve directly into live desktop dock!
   ============================================================================ */
function _playWinterCelestaScore() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    if (ctx.state === "suspended") ctx.resume().catch(() => { });
    const master = ctx.createGain();
    master.gain.value = 0.22;
    master.connect(ctx.destination);

    // Ethereal D-flat / E-flat Lydian winter celesta arpeggio -> shimmering major 9th chord
    const notes = [
      [554.37, 0.05, 1.3], [659.25, 0.28, 1.3], [830.61, 0.52, 1.4],
      [1046.50, 0.78, 1.6], [1108.73, 1.10, 1.7], [1318.51, 1.48, 2.0],
      // Window-open glowing triad + bell overtone
      [554.37, 2.05, 2.8], [830.61, 2.08, 2.8], [1046.50, 2.12, 2.9], [1661.22, 2.18, 2.7],
      // Achievement silver bell sparkle
      [1244.51, 3.15, 2.4], [1661.22, 3.30, 2.6], [2093.00, 3.45, 2.8],
    ];
    const now = ctx.currentTime;
    for (const [freq, delay, dur] of notes) {
      const osc = ctx.createOscillator();
      const over = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      over.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + delay);
      over.frequency.setValueAtTime(freq * 2.0, now + delay);
      g.gain.setValueAtTime(0.0001, now + delay);
      g.gain.linearRampToValueAtTime(0.32, now + delay + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0008, now + delay + dur);
      const og = ctx.createGain();
      og.gain.value = 0.14;
      osc.connect(g);
      over.connect(og);
      og.connect(g);
      g.connect(master);
      osc.start(now + delay);
      over.start(now + delay);
      osc.stop(now + delay + dur + 0.05);
      over.stop(now + delay + dur + 0.05);
    }
    const closeTimer = setTimeout(() => { try { ctx.close(); } catch { } }, 7000);
    return () => {
      clearTimeout(closeTimer);
      try { ctx.close(); } catch { }
    };
  } catch {
    return () => { };
  }
}

const _RINNE_AWAKEN_FIRST_LINE = {
  id: "ui_awaken",
  zh: "真被你找着了呀，穿过这么大的雪推开这扇藏在角落的雪窗。初次见面，我是凛音。",
  ja: "ふふ……本当に雪を越えて、この秘密の窓を開けてくれたんだね。はじめまして、凛音だよ。",
  mood: "warm",
};

let cinematicFadeTimer = 0;
async function _revealRinneAfterAwakening(firstLine, lineSpoken, isReplay) {
  if (isReplay && !rinneEnabled) return;
  await window.openSecret3DCompanion("", { silentGreeting: true, forceOpen: !isReplay });
  if (!dockEl || !dockEl.classList.contains("open")) return;
  lastTouchDialogueAt = performance.now();
  applyExpressionObj(pickExpressionForMood(firstLine.mood || "warm"), true);
  if (!lineSpoken && (!isReplay || voiceEnabled)) {
    speakLineVoice(firstLine, "", !isReplay, false, {
      onReveal: () => {
        if (dockEl && dockEl.classList.contains("open")) showSubtitle(firstLine);
      },
      onCancel: (reason) => {
        if (reason === "muted" && dockEl && dockEl.classList.contains("open")) showSubtitle(firstLine);
      },
    });
  } else {
    showSubtitle(firstLine);
  }
}

window.playRinneAwakeningCinematic = (isReplay = false) => {
  return new Promise((resolve) => {
    if (cinematicFadeTimer) {
      clearTimeout(cinematicFadeTimer);
      cinematicFadeTimer = 0;
    }
    if (typeof activeCinematicCleanup === "function") {
      try { activeCinematicCleanup(true); } catch { }
      activeCinematicCleanup = null;
    }
    const old = document.getElementById("gcRinneAwakening");
    if (old) old.remove();

    window.__rinneCinematicActive = true;
    const overlay = document.createElement("div");
    overlay.id = "gcRinneAwakening";
    overlay.className = "rw-cine";
    const firstLine = { ..._RINNE_AWAKEN_FIRST_LINE };
    const plaqueLineHtml = (voiceLang === "ja" && firstLine.ja && firstLine.ja !== firstLine.zh)
      ? `「${_esc(firstLine.ja)}」<span class="rw-plaque-line-sub">「${_esc(firstLine.zh)}」</span>`
      : `「${_esc(firstLine.zh)}」`;
    overlay.innerHTML = `
      <canvas class="rw-cine-canvas" id="rwCineCanvas"></canvas>
      <div class="rw-sunbeam"></div>
      <div class="rw-window-stage">
        <div class="rw-window-frame">
          <div class="rw-portrait-wrap">
            <img class="rw-portrait-img" src="/static/mascots/rinne_face_gentle_smile.webp?v=3" alt="凛音" />
            <div class="rw-sheen"></div>
          </div>
          <div class="rw-sash rw-sash-left"></div>
          <div class="rw-sash rw-sash-right"></div>
          <div class="rw-crest">☾</div>
        </div>
      </div>
      <div class="rw-plaque">
        <div class="rw-plaque-kicker">✦ SECRET RESONANCE · UR 传说隐藏成就 ✦</div>
        <div class="rw-plaque-title">❄️ 推开雪窗之人 <span class="rw-plaque-exp">+1,200 EXP</span></div>
        <div class="rw-plaque-sub">你在风雪尽头，推开了只属于冬日的秘密雪窗。</div>
        <div class="rw-plaque-line">${plaqueLineHtml}</div>
      </div>
      <button type="button" class="rw-skip-btn" id="rwSkipBtn">跳过演出 ⏭</button>
    `;
    document.body.appendChild(overlay);

    const canvas = overlay.querySelector("#rwCineCanvas");
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    // Generate 4 corner frost fern roots + 90 layered depth snowflakes
    const W = window.innerWidth;
    const H = window.innerHeight;
    const frostBranches = [];
    const spawnFern = (x, y, ang, len, depth, delay) => {
      if (depth <= 0 || len < 14) return;
      const ex = x + Math.cos(ang) * len;
      const ey = y + Math.sin(ang) * len;
      frostBranches.push({ x1: x, y1: y, x2: ex, y2: ey, w: Math.max(0.7, depth * 0.65), delay });
      spawnFern(ex, ey, ang + (Math.random() - 0.5) * 0.28, len * 0.72, depth - 1, delay + 0.14);
      spawnFern(x + (ex - x) * 0.55, y + (ey - y) * 0.55, ang + 0.56, len * 0.56, depth - 1, delay + 0.18);
      spawnFern(x + (ex - x) * 0.55, y + (ey - y) * 0.55, ang - 0.56, len * 0.56, depth - 1, delay + 0.18);
    };
    const cornerSeeds = [
      [0, 0, 0.62], [0, 0, 0.96], [W, 0, Math.PI - 0.62], [W, 0, Math.PI - 0.96],
      [0, H, -0.62], [0, H, -0.96], [W, H, -Math.PI + 0.62], [W, H, -Math.PI + 0.96],
    ];
    for (const [cx, cy, a] of cornerSeeds) {
      spawnFern(cx, cy, a, Math.min(W, H) * 0.145, 4, 0.05);
    }

    const flakes = Array.from({ length: 95 }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      r: 1.0 + Math.random() * 2.8,
      vx: -18 - Math.random() * 28,
      vy: 28 + Math.random() * 58,
      a: 0.25 + Math.random() * 0.65,
      ph: Math.random() * Math.PI * 2,
    }));

    let cRaf = 0;
    let finished = false;
    let lineSpoken = false;
    const t0 = performance.now();
    let prevNow = t0;
    let stopCelesta = () => { };
    const timers = [];

    const drawFrame = (now) => {
      if (finished) return;
      cRaf = requestAnimationFrame(drawFrame);
      const sec = (now - t0) / 1000;
      const dtC = Math.min(0.05, Math.max(0.001, (now - prevNow) / 1000));
      prevNow = now;
      const cw = window.innerWidth;
      const ch = window.innerHeight;
      ctx.clearRect(0, 0, cw, ch);

      // 1. Growing fractal ice dendrites from all 4 screen corners
      ctx.save();
      ctx.lineCap = "round";
      for (const br of frostBranches) {
        const prog = Math.max(0, Math.min(1, (sec - br.delay) / 0.55));
        if (prog <= 0) continue;
        const bx = br.x1 + (br.x2 - br.x1) * prog;
        const by = br.y1 + (br.y2 - br.y1) * prog;
        ctx.strokeStyle = `rgba(219, 234, 254, ${0.42 * prog})`;
        ctx.lineWidth = br.w;
        ctx.beginPath();
        ctx.moveTo(br.x1, br.y1);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.restore();

      // 2. Center rotating silver astronomical astrolabe halo
      const haloAlpha = Math.max(0, Math.min(0.65, sec * 0.65)) * (sec > 3.6 ? Math.max(0.18, 1 - (sec - 3.6) * 0.35) : 1);
      if (haloAlpha > 0.02) {
        const cx = cw / 2;
        const cy = ch / 2 - 58;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.strokeStyle = `rgba(216, 226, 255, ${haloAlpha * 0.55})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, 198, 0, Math.PI * 2);
        ctx.stroke();

        ctx.rotate(sec * 0.28);
        ctx.setLineDash([5, 9]);
        ctx.beginPath();
        ctx.arc(0, 0, 218, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // 12 precision degree ticks
        for (let i = 0; i < 12; i++) {
          const ang = (i / 12) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * 190, Math.sin(ang) * 190);
          ctx.lineTo(Math.cos(ang) * 206, Math.sin(ang) * 206);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Layered parallax snowstorm particles (real clamped dt -> identical speed on 60Hz/144Hz/240Hz!)
      const windBoost = sec > 1.9 ? 1.55 : 0.85;
      for (const f of flakes) {
        f.x += (f.vx * windBoost + Math.sin(sec * 1.4 + f.ph) * 14) * dtC;
        f.y += f.vy * windBoost * dtC;
        if (f.x < -12) f.x = cw + 12;
        if (f.y > ch + 12) { f.y = -12; f.x = Math.random() * cw; }
        ctx.fillStyle = `rgba(241, 245, 255, ${f.a})`;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const cleanup = (immediate = false) => {
      if (finished) return;
      finished = true;
      if (activeCinematicCleanup === cleanup) activeCinematicCleanup = null;
      cancelAnimationFrame(cRaf);
      timers.forEach((id) => clearTimeout(id));
      document.removeEventListener("keydown", onEsc);
      window.removeEventListener("resize", resize);
      try { stopCelesta(); } catch { }
      if (immediate) {
        if (cinematicFadeTimer) {
          clearTimeout(cinematicFadeTimer);
          cinematicFadeTimer = 0;
        }
        overlay.remove();
        window.__rinneCinematicActive = false;
        resolve({ lineSpoken, immediate: true });
        return;
      }
      overlay.classList.add("fade-out");
      cinematicFadeTimer = setTimeout(async () => {
        cinematicFadeTimer = 0;
        overlay.remove();
        window.__rinneCinematicActive = false;
        if (isReplay) {
          try {
            await _revealRinneAfterAwakening(firstLine, lineSpoken, true);
          } catch { }
        }
        resolve({ lineSpoken, immediate: false });
      }, 620);
    };
    activeCinematicCleanup = cleanup;

    const onEsc = (ev) => {
      if (ev.key === "Escape") cleanup();
    };
    document.addEventListener("keydown", onEsc);
    window.addEventListener("resize", resize);
    const skipBtn = overlay.querySelector("#rwSkipBtn");
    skipBtn.addEventListener("click", () => cleanup(false));

    requestAnimationFrame(() => {
      if (finished) return;
      overlay.classList.add("show");
      cRaf = requestAnimationFrame(drawFrame);
      stopCelesta = _playWinterCelestaScore();
    });

    // Multi-act choreography
    timers.push(setTimeout(() => overlay.classList.add("act-seal"), 320));
    timers.push(setTimeout(() => skipBtn.classList.add("visible"), 1100));
    timers.push(setTimeout(() => overlay.classList.add("act-open"), 1750));
    timers.push(setTimeout(() => {
      if (finished) return;
      overlay.classList.add("act-reveal");
      if (!isReplay || voiceEnabled) {
        lineSpoken = true;
        speakLineVoice(firstLine, "", !isReplay);
      }
    }, 2650));
    timers.push(setTimeout(() => cleanup(false), 7400));
  });
};

window.unlockAndAwakenRinne = async () => {
  if (unlockInFlight) return;
  unlockInFlight = true;
  try {
    try {
      await fetch("/api/rinne/unlock", { method: "POST" });
    } catch { }
    rinneUnlocked = true;
    rinneEnabled = true;
    personaHydrated = true;
    if (window.state && window.state.settings) {
      window.state.settings.rinne_unlocked = true;
      window.state.settings.rinne_enabled = true;
    }
    _syncGlobalEntryVisibility();

    const cineRes = await window.playRinneAwakeningCinematic(false);

    // Gracefully open Rinne's floating window & show her awakening subtitle right after the cinematic dissolves!
    await _revealRinneAfterAwakening({ ..._RINNE_AWAKEN_FIRST_LINE }, Boolean(cineRes && cineRes.lineSpoken), false);
    if (typeof window.gcCheckAchievements === "function") {
      window.gcCheckAchievements().catch(() => { });
    }
  } finally {
    unlockInFlight = false;
  }
};

/* ============================================================================
   7. Minimalist Immersive UI Shell, Voice Picker & Refresh Persistence
   ============================================================================ */
function updateHeaderTitle(name) {
  const tEl = document.getElementById("s3dTitle");
  if (tEl) tEl.textContent = name;
}

function syncTopBarControls() {
  const btnVoice = document.getElementById("s3dBtnVoice");
  const btnLang = document.getElementById("s3dBtnLang");
  const swAi = document.getElementById("s3dSwitchAi");
  const aiHint = document.getElementById("s3dAiHint");

  if (btnVoice) {
    btnVoice.textContent = voiceEnabled ? "🔊" : "🔇";
    btnVoice.classList.toggle("active", voiceEnabled);
    btnVoice.classList.toggle("muted", !voiceEnabled);
    btnVoice.title = voiceEnabled ? "关闭语音" : "开启语音";
  }
  if (btnLang) {
    btnLang.textContent = voiceLang === "ja" ? "日" : "中";
    btnLang.classList.toggle("active", voiceLang === "ja");
    btnLang.title = voiceLang === "ja" ? "当前日语配音 · 点击切换普通话" : "当前普通话配音 · 点击切换日语";
  }
  if (swAi) {
    swAi.classList.toggle("on", aiMode);
    swAi.setAttribute("aria-checked", aiMode ? "true" : "false");
  }
  if (aiHint) {
    aiHint.textContent = aiMode
      ? (hasAiKey ? "已开启 · 结合游戏库主动聊游戏与推荐作品" : "已开启 · 在设置页配置 API Key 后生效")
      : "结合你的游戏库，主动聊游戏与推荐作品";
  }
}

async function refreshModelsList(autoLoadActive = false) {
  try {
    const res = await fetch("/api/mascot/models").then((r) => r.json());
    modelsCache = (res && res.models) || [];
    const active = (res && res.active_model) || "builtin";
    renderModelsDrawer(active);
    if (autoLoadActive) {
      if (active === "builtin") {
        if (activeMode !== "builtin" || !builtinRig) loadBuiltinCharacter();
      } else {
        const hit = modelsCache.find((m) => m.filename === active);
        if (hit) { await loadLocalCustomModel(hit.filename, hit.url); return; }
        if (activeMode !== "builtin" || !builtinRig) loadBuiltinCharacter();
      }
    }
  } catch {
    if (autoLoadActive && !currentVrm && !builtinRig) {
      loadBuiltinCharacter();
    }
  }
}

function renderModelsDrawer(activeVal) {
  const box = document.getElementById("s3dModelsList");
  if (!box) return;
  const rows = [
    `
      <div class="s3d-model-item ${activeVal === "builtin" ? "active" : ""}">
        <span class="s3d-model-name">❄️ 凛音 · 雪窗</span>
        <button type="button" class="s3d-ico s3d-sel-btn" data-m="builtin">${activeVal === "builtin" ? "使用中" : "切换"}</button>
      </div>
    `,
    ...modelsCache.map((m) => `
      <div class="s3d-model-item ${activeVal === m.filename ? "active" : ""}">
        <span class="s3d-model-name" title="${_esc(m.filename)}">🎭 ${_esc(m.filename)} (${Number(m.size_mb || 0).toFixed(1)} MB)</span>
        <button type="button" class="s3d-ico s3d-sel-btn" data-m="${_esc(m.filename)}">${activeVal === m.filename ? "使用中" : "切换"}</button>
        <button type="button" class="s3d-ico s3d-del-btn" data-m="${_esc(m.filename)}" title="移除">🗑</button>
      </div>
    `),
  ];
  box.innerHTML = rows.join("");

  box.querySelectorAll(".s3d-sel-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const m = btn.dataset.m || "builtin";
      try {
        let loadedOk = true;
        if (m === "builtin") {
          loadBuiltinCharacter();
          triggerDialogue({ zh: "回来啦，还是雪窗边最舒服。", ja: "戻ってきたよ、やっぱり雪窓のそばが一番落ち着くね。", mood: "smile" });
        } else {
          const hit = modelsCache.find((x) => x.filename === m);
          loadedOk = hit ? await loadLocalCustomModel(hit.filename, hit.url) : false;
        }
        const targetPersist = loadedOk ? activeModelName : "builtin";
        await fetch("/api/mascot/models/select", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: targetPersist }),
        }).catch(() => { });
        renderModelsDrawer(activeModelName);
      } catch (e) {
        if (typeof window.toast === "function") window.toast("切换失败：" + e.message, true);
      }
    });
  });

  box.querySelectorAll(".s3d-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const m = btn.dataset.m || "";
      if (!m || btn.disabled) return;
      const ok = typeof window.showConfirm === "function"
        ? await window.showConfirm(`确定移除已导入的自定义外观模型「${m}」吗？`, { title: "移除外观模型", okText: "确认移除", danger: true })
        : window.confirm(`确定移除外观模型「${m}」吗？`);
      if (!ok) return;
      btn.disabled = true;
      try {
        const r = await fetch(`/api/mascot/models/${encodeURIComponent(m)}`, { method: "DELETE" });
        if (!r.ok) throw new Error(`移除失败 (${r.status})`);
        if (activeModelName === m) loadBuiltinCharacter();
        await refreshModelsList(false);
      } catch (e) {
        btn.disabled = false;
        if (typeof window.toast === "function") window.toast("移除失败：" + e.message, true);
      }
    });
  });
}

async function uploadLocalModel(file) {
  if (!file) return;
  setLoading(true, `正在导入 ${file.name}...`);
  try {
    const fd = new FormData();
    fd.append("file", file);
    const resp = await fetch("/api/mascot/models/upload", { method: "POST", body: fd });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || `导入失败 (${resp.status})`);
    const okLoad = await loadLocalCustomModel(data.filename, data.url);
    if (!okLoad) {
      await fetch("/api/mascot/models/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "builtin" }),
      }).catch(() => { });
    }
    await refreshModelsList(false);
    renderModelsDrawer(activeModelName);
  } catch (e) {
    setLoading(false);
    if (typeof window.toast === "function") window.toast("导入失败：" + e.message, true);
  }
}

function resizeRenderer() {
  if (!renderer || !camera || !stageEl || !dockEl || !dockEl.classList.contains("open")) return;
  _syncRendererPixelRatio();
  const w = Math.max(220, stageEl.clientWidth || 336);
  const h = Math.max(220, stageEl.clientHeight || 336);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  refreshStageRect();
}

function clampDockToViewport() {
  if (!dockEl || !dockEl.classList.contains("open")) return;
  const r = dockEl.getBoundingClientRect();
  if (dockEl.style.top && dockEl.style.top !== "auto") {
    const maxTop = Math.max(12, window.innerHeight - r.height - 14);
    const parsedTop = parseFloat(dockEl.style.top);
    const curTop = Number.isFinite(parsedTop) ? parsedTop : r.top;
    if (curTop > maxTop) dockEl.style.top = `${maxTop}px`;
    else if (curTop < 12) dockEl.style.top = "12px";
  } else if (r.top < 12) {
    dockEl.style.bottom = "auto";
    dockEl.style.top = "12px";
  }
  if (dockEl.style.left && dockEl.style.left !== "auto") {
    const maxLeft = Math.max(12, window.innerWidth - r.width - 14);
    const parsedLeft = parseFloat(dockEl.style.left);
    const curLeft = Number.isFinite(parsedLeft) ? parsedLeft : r.left;
    if (curLeft > maxLeft) dockEl.style.left = `${maxLeft}px`;
    else if (curLeft < 12) dockEl.style.left = "12px";
  } else if (r.left < 12) {
    dockEl.style.right = "auto";
    dockEl.style.left = "12px";
  }
  refreshStageRect();
}

/* ============================================================================
   7b. Interactive Multi-Turn AI + Real-Time Voice Chat with Rinne
   ============================================================================ */
const _CHAT_STARTER_CHIPS = [
  "今晚推荐玩什么？",
  "点评下我的游戏库",
  "最近有什么值得玩的新游？",
];

function _loadChatHistory() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(S3D_CHAT_HIST_KEY) || "[]");
    if (Array.isArray(raw)) {
      chatHistory = raw.filter((m) => m && (m.role === "user" || m.role === "rinne")).slice(-24);
    }
  } catch {
    chatHistory = [];
  }
}

function _saveChatHistory() {
  try {
    sessionStorage.setItem(S3D_CHAT_HIST_KEY, JSON.stringify(chatHistory.slice(-24)));
  } catch { }
}

function _syncChatModelBtn() {
  const btn = document.getElementById("s3dChatModelBtn");
  if (!btn) return;
  const shortModel = (chatModelName || "").split("/").pop() || "配置模型";
  btn.textContent = `⚙ ${shortModel}`;
  btn.title = chatModelName
    ? `当前实时聊天模型：${chatProviderName ? chatProviderName + " / " : ""}${chatModelName}（点击单独设置聊天模型）`
    : "点击前往「设置与 AI」单独设置实时聊天模型";
}

function _syncChatWebBtn() {
  const btn = document.getElementById("s3dChatWebBtn");
  if (!btn) return;
  btn.classList.toggle("active", Boolean(chatWebSearch));
  btn.title = chatWebSearch
    ? "实时联网搜索：已开启（全模型支持，点击关闭）"
    : "实时联网搜索：已关闭（点击开启）";
}

function _syncChatDepthBtn() {
  const btn = document.getElementById("s3dChatDepthBtn");
  if (!btn) return;
  const mode = (chatDetailMode === "detailed" || chatDetailMode === "brief") ? chatDetailMode : "auto";
  btn.textContent = mode === "detailed" ? "详聊" : (mode === "brief" ? "简聊" : "自适应");
  btn.classList.toggle("is-detailed", mode === "detailed");
  btn.classList.toggle("is-brief", mode === "brief");
  btn.title = mode === "detailed"
    ? "当前：详聊模式（展开讲透细节与建议，点击切换简聊）"
    : (mode === "brief"
      ? "当前：简聊模式（2~3 句轻快短句，点击切换自适应）"
      : "当前：自适应篇幅（闲聊轻快、问答详实，点击切换详聊）");
}

window.gcRefreshRinneChatModel = async () => {
  try {
    const st = await fetch("/api/rinne/state").then((r) => r.json());
    if (st && st.ok) {
      hasAiKey = Boolean(st.has_ai_key);
      chatModelName = String(st.chat_model || "");
      chatProviderName = String(st.chat_provider || "");
      chatWebSearch = st.chat_web_search !== false;
      _syncChatModelBtn();
      _syncChatWebBtn();
      syncTopBarControls();
      if (aiMode && hasAiKey && rinneUnlocked && rinneEnabled && dockEl && dockEl.classList.contains("open") && aiLineQueue.length === 0) {
        prefetchSilentAiLines();
      }
    }
  } catch { }
  refreshVoiceChatStatus(true);
};

function _syncChatStatusBadge() {
  const badge = document.getElementById("s3dChatStatus");
  if (!badge) return;
  badge.classList.remove("busy", "speaking", "calling");
  if (voiceCallActive) {
    if (voiceChatInFlight || chatInFlight) {
      badge.textContent = "语音思考中…";
      badge.classList.add("busy");
    } else if (chatSynthInFlight) {
      badge.textContent = "合成语音…";
      badge.classList.add("busy");
    } else if (isSpeaking) {
      badge.textContent = "正在开口说话";
      badge.classList.add("speaking");
    } else if (voiceCallState === "hearing") {
      badge.textContent = "听到你在说…";
      badge.classList.add("calling");
    } else {
      badge.textContent = "语音通话中";
      badge.classList.add("calling");
    }
    if (chatMinimal) _syncChatMinimalUi();
    return;
  }
  if (chatInFlight) {
    badge.textContent = voiceChatInFlight ? "语音听写中…" : "AI 思考中…";
    badge.classList.add("busy");
  } else if (chatSynthInFlight) {
    badge.textContent = "合成实时语音…";
    badge.classList.add("busy");
  } else if (isSpeaking) {
    badge.textContent = "正在开口说话";
    badge.classList.add("speaking");
  } else {
    badge.textContent = !voiceEnabled
      ? "静音文字"
      : (voiceMode === "realtime" ? "实时语音" : "文字回复（省电）");
  }
  if (chatMinimal) _syncChatMinimalUi();
}

function renderChatLog() {
  const log = document.getElementById("s3dChatLog");
  if (!log) return;

  if (!chatHistory.length && !chatInFlight && !chatSynthInFlight && !chatErrorNote) {
    const chipsHtml = _CHAT_STARTER_CHIPS
      .map((c) => `<button type="button" class="s3d-chat-chip" data-chip="${_esc(c)}">${_esc(c)}</button>`)
      .join("");
    log.innerHTML = `
      <div class="s3d-chat-empty">
        <div class="s3d-chat-welcome">窗外飘着雪呢——想问游戏库里的某款作品、让我挑今晚玩的，还是随便聊几句？</div>
        <div class="s3d-chat-chips">${chipsHtml}</div>
      </div>
    `;
    log.querySelectorAll(".s3d-chat-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prompt = btn.dataset.chip || "";
        if (prompt) sendRinneChatMessage(prompt);
      });
    });
    return;
  }

  const parts = [];
  chatHistory.forEach((m, idx) => {
    if (m.role === "user") {
      parts.push(`<div class="s3d-chat-msg user">${_esc(m.text || "")}</div>`);
    } else {
      const mainText = (voiceLang === "ja" && m.ja) ? m.ja : (m.zh || m.ja || "");
      const subHtml = (voiceLang === "ja" && m.ja && m.zh && m.ja !== m.zh)
        ? `<span class="s3d-chat-msg-sub">${_esc(m.zh)}</span>`
        : "";
      const srcs = Array.isArray(m.grounding_sources) ? m.grounding_sources : [];
      const webTagHtml = srcs.length
        ? `<div class="s3d-chat-msg-meta" title="${_esc("联网参考：\n" + srcs.join("\n"))}">🌐 已联网 · ${srcs.length}条参考</div>`
        : "";
      parts.push(`<div class="s3d-chat-msg rinne"><div class="s3d-chat-msg-body">${_esc(mainText)}</div>${subHtml}${webTagHtml}<button type="button" class="s3d-chat-replay" data-idx="${idx}" title="重播这句语音">🔊</button></div>`);
    }
  });

  if (chatInFlight || chatSynthInFlight) {
    const typingText = chatInFlight
      ? (voiceChatInFlight ? "凛音正在听写并思考" : "凛音正在想怎么回答你")
      : "凛音准备开口中";
    parts.push(`<div class="s3d-chat-msg rinne typing">${typingText}<span class="s3d-chat-dots"><span></span><span></span><span></span></span></div>`);
  }

  if (chatErrorNote) {
    parts.push(`<div class="s3d-chat-msg error">${_esc(chatErrorNote)}</div>`);
  }

  log.innerHTML = parts.join("");
  log.querySelectorAll(".s3d-chat-replay").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.idx);
      const item = chatHistory[idx];
      if (!item || item.role !== "rinne") return;
      applyExpressionObj(pickExpressionForMood(item.mood || "warm"), false);
      if (speechEl) {
        clearTimeout(speechTimer);
        speechTimer = 0;
        speechEl.classList.remove("show");
      }
      speakLineVoice(item, "", true, false, {
        realtimeChat: true,
        onReveal: () => {
          if (dockEl && dockEl.classList.contains("open")) showSubtitle(item);
        },
        onCancel: (reason) => {
          if (reason === "muted" && dockEl && dockEl.classList.contains("open")) showSubtitle(item);
        },
      });
    });
  });
  log.scrollTop = log.scrollHeight;
}

function _saveMinimalChatPref() {
  try {
    localStorage.setItem(S3D_CHAT_MINIMAL_KEY, chatMinimal ? "1" : "0");
  } catch { }
}

function _cancelMinimalChatAutoHide() {
  if (chatAutoHideTimer) {
    clearTimeout(chatAutoHideTimer);
    chatAutoHideTimer = 0;
  }
}

function _canAutoHideMinimalChat() {
  if (!isChatOpen || !chatMinimal || chatManualFolded || chatAutoHidden) return false;
  if (dockPointerInside || isDockDragging || pttActive) return false;
  const inp = document.getElementById("s3dChatInput");
  if (inp && (document.activeElement === inp || inp.value.trim().length > 0)) return false;
  return true;
}

function _scheduleMinimalChatAutoHide(delayMs = 3500) {
  _cancelMinimalChatAutoHide();
  if (!isChatOpen || !chatMinimal || chatManualFolded || chatAutoHidden) return;
  chatAutoHideTimer = setTimeout(() => {
    chatAutoHideTimer = 0;
    if (_canAutoHideMinimalChat()) {
      chatAutoHidden = true;
      _syncChatMinimalUi();
    }
  }, Math.max(800, Number(delayMs) || 3500));
}

function _syncChatMinimalUi() {
  const chatDock = document.getElementById("s3dChatDock");
  const peekBtn = document.getElementById("s3dChatPeekBtn");
  const peekTxt = document.getElementById("s3dChatPeekText");
  const isMinActive = Boolean(isChatOpen && chatMinimal);
  const isHidden = Boolean(isMinActive && (chatAutoHidden || chatManualFolded));

  if (chatDock) {
    chatDock.classList.toggle("minimal", isMinActive);
    chatDock.classList.toggle("is-hidden", isHidden);
  }
  if (dockEl) {
    dockEl.classList.toggle("chat-minimal", isMinActive);
    dockEl.classList.toggle("chat-minimal-hidden", isHidden);
  }
  if (peekBtn) {
    peekBtn.classList.toggle("visible", isHidden);
    peekBtn.classList.toggle("calling", Boolean(isHidden && voiceCallActive));
    peekBtn.title = chatManualFolded
      ? "点击展开极简对话栏"
      : "移入雪窗或点击展开极简对话栏";
  }
  if (peekTxt) {
    if (voiceCallActive) {
      const lbl = isSpeaking
        ? "正在说…"
        : ((voiceChatInFlight || chatInFlight || chatSynthInFlight) ? "思考中…" : (voiceCallState === "hearing" ? "听到了…" : "通话中"));
      peekTxt.textContent = `${lbl} ▲`;
    } else {
      peekTxt.textContent = chatManualFolded ? "对话 ▲" : "▲";
    }
  }
  if (!pttActive) {
    const inp = document.getElementById("s3dChatInput");
    if (inp) {
      if (isMinActive && voiceCallActive) {
        if (isSpeaking) inp.placeholder = "🔊 凛音正在说…";
        else if (voiceChatInFlight || chatInFlight || chatSynthInFlight) inp.placeholder = "✨ 凛音思考中…";
        else if (voiceCallState === "hearing") inp.placeholder = "🎙️ 听到你在说话…";
        else inp.placeholder = "🎧 正在听你说…";
      } else {
        inp.placeholder = isMinActive ? "对凛音说点什么…" : "对凛音说点什么… (Enter 发送)";
      }
    }
  }
}

function setChatMinimalMode(minimal, opts = {}) {
  chatMinimal = Boolean(minimal);
  chatAutoHidden = false;
  chatManualFolded = false;
  _cancelMinimalChatAutoHide();
  _saveMinimalChatPref();
  _syncChatMinimalUi();
  _syncVoiceCallUi();
  if (isChatOpen) {
    requestAnimationFrame(() => {
      clampDockToViewport();
      resizeRenderer();
      const inp = document.getElementById("s3dChatInput");
      if (opts.focusInput && inp && !inp.disabled && !voiceCallActive) {
        try { inp.focus(); } catch { }
      }
    });
    if (chatMinimal && !dockPointerInside && !opts.focusInput) {
      _scheduleMinimalChatAutoHide(3500);
    }
  }
}

function foldMinimalChatManually() {
  if (!isChatOpen || !chatMinimal) return;
  _cancelMinimalChatAutoHide();
  const inp = document.getElementById("s3dChatInput");
  if (inp && document.activeElement === inp) {
    try { inp.blur(); } catch { }
  }
  chatManualFolded = true;
  chatAutoHidden = false;
  _syncChatMinimalUi();
}

function revealMinimalChat(focusInput = false) {
  if (!isChatOpen || !chatMinimal) return;
  _cancelMinimalChatAutoHide();
  chatManualFolded = false;
  chatAutoHidden = false;
  _syncChatMinimalUi();
  if (focusInput) {
    const inp = document.getElementById("s3dChatInput");
    if (inp && !inp.disabled) {
      setTimeout(() => { try { inp.focus(); } catch { } }, 30);
    }
  } else if (!dockPointerInside) {
    _scheduleMinimalChatAutoHide(3500);
  }
}

function setChatDockOpen(open) {
  isChatOpen = Boolean(open);
  if (!isChatOpen) {
    _cancelMinimalChatAutoHide();
    chatAutoHidden = false;
    chatManualFolded = false;
  } else {
    chatAutoHidden = false;
    chatManualFolded = false;
  }
  const chatDock = document.getElementById("s3dChatDock");
  const btnChat = document.getElementById("s3dBtnChat");
  if (chatDock) chatDock.classList.toggle("open", isChatOpen);
  if (dockEl) dockEl.classList.toggle("chat-open", isChatOpen);
  if (btnChat) btnChat.classList.toggle("active", isChatOpen);
  _syncChatMinimalUi();

  if (isChatOpen) {
    // Mutually exclusive with Settings Drawer so the Snow Window stays compact
    if (isDrawerOpen) {
      isDrawerOpen = false;
      document.getElementById("s3dDrawer")?.classList.remove("open");
      dockEl?.classList.remove("drawer-open");
      document.getElementById("s3dBtnSettings")?.classList.remove("active");
    }
    renderChatLog();
    _syncChatStatusBadge();
    _syncChatModelBtn();
    _syncChatWebBtn();
    _syncChatDepthBtn();
    _syncVoiceCallUi();
    window.gcRefreshRinneChatModel?.();
    refreshVoiceChatStatus(false);
    if (voiceEnabled && voiceMode === "realtime" && voicePreset === "rinne_cool_muse_clone") {
      fetch("/api/rinne/voice-pack/warmup", { method: "POST" }).catch(() => { });
    }
    requestAnimationFrame(() => {
      clampDockToViewport();
      const inp = document.getElementById("s3dChatInput");
      if (inp && !inp.disabled && !voiceCallActive && !chatMinimal) inp.focus();
    });
    if (chatMinimal && !dockPointerInside) {
      _scheduleMinimalChatAutoHide(3500);
    }
    clearTimeout(chatResizeTimer);
    chatResizeTimer = setTimeout(() => { chatResizeTimer = 0; resizeRenderer(); }, 230);
  } else {
    requestAnimationFrame(refreshStageRect);
    clearTimeout(chatResizeTimer);
    chatResizeTimer = setTimeout(() => { chatResizeTimer = 0; resizeRenderer(); }, 230);
  }
}

let chatSessionEpoch = 0;
let chatResizeTimer = 0;
let stageResizeRaf = 0;

async function sendRinneChatMessage(rawText) {
  const msg = String(rawText || "").trim();
  if (!msg || chatInFlight) return;
  const myChatEpoch = chatSessionEpoch;

  const inp = document.getElementById("s3dChatInput");
  const sendBtn = document.getElementById("s3dChatSend");
  if (inp) inp.value = "";

  // Pause active voice call recognition / VAD recording so typed turns don't collide with live speech
  if (voiceCallActive) {
    vadSpeaking = false;
    _stopActiveMediaRecorder(true);
    _stopSpeechRecognition(true);
    voiceCallState = "thinking";
    _syncVoiceCallUi();
  }

  // Commit any prior pending voice-synced reply cleanly before snapshotting prevTurns
  stopCurrentVoice(true, "superseded");

  const prevTurns = chatHistory.slice(-12).map((m) => ({
    role: m.role === "user" ? "user" : "rinne",
    text: m.role === "user" ? (m.text || "") : ((voiceLang === "ja" && m.ja) ? m.ja : (m.zh || m.ja || "")),
  }));

  chatErrorNote = "";
  chatHistory.push({ role: "user", text: msg });
  if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
  _saveChatHistory();

  chatInFlight = true;
  if (inp) inp.disabled = true;
  if (sendBtn) sendBtn.disabled = true;
  renderChatLog();
  _syncChatStatusBadge();

  applyExpressionObj(pickExpressionForMood("curious"), false);
  if (dotEl) dotEl.classList.add("thinking");

  const chatCtrl = new AbortController();
  if (chatAbortCtrl) {
    try { chatAbortCtrl.abort(); } catch { }
  }
  chatAbortCtrl = chatCtrl;

  try {
    const resp = await fetch("/api/rinne/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: msg,
        history: prevTurns,
        lang: voiceLang,
        web_search: Boolean(chatWebSearch),
        detail_mode: chatDetailMode,
      }),
      signal: chatCtrl.signal,
    });
    const data = await resp.json().catch(() => ({}));
    if (chatCtrl.signal.aborted) return;
    if (!resp.ok || !data || !data.ok || !data.reply) {
      const detail = (data && data.detail) ? String(data.detail) : `凛音暂时没能连通 AI（HTTP ${resp.status}）`;
      throw new Error(detail);
    }

    const r = data.reply;
    if (r.model) chatModelName = String(r.model);
    if (r.provider) chatProviderName = String(r.provider);
    _syncChatModelBtn();
    const replyObj = {
      id: r.id || `chat_${Date.now()}`,
      role: "rinne",
      zh: r.zh || r.ja || "",
      ja: r.ja || r.zh || "",
      mood: r.mood || "warm",
      is_chat: true,
      grounding_sources: Array.isArray(r.grounding_sources) ? r.grounding_sources.slice(0, 6) : [],
    };

    const shouldSpeakChat = voiceEnabled && (voiceMode === "realtime" || voicePreset !== "rinne_cool_muse_clone");
    const dockIsOpen = Boolean(dockEl && dockEl.classList.contains("open") && rinneEnabled);

    if (shouldSpeakChat && dockIsOpen) {
      let chatCommitted = false;
      const commitReply = (revealSub) => {
        if (chatCommitted || myChatEpoch !== chatSessionEpoch) return;
        chatCommitted = true;
        chatHistory.push(replyObj);
        if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
        _saveChatHistory();
        renderChatLog();
        if (revealSub && dockEl && dockEl.classList.contains("open") && rinneEnabled) {
          lastTouchDialogueAt = performance.now();
          applyExpressionObj(pickExpressionForMood(replyObj.mood), true);
          showSubtitle(replyObj);
        }
      };
      chatInFlight = false;
      if (speechEl) {
        clearTimeout(speechTimer);
        speechTimer = 0;
        speechEl.classList.remove("show");
      }
      _recordRinneInteraction("");
      speakLineVoice(replyObj, "", false, false, {
        realtimeChat: true,
        onReveal: () => commitReply(true),
        onCancel: (reason) => {
          if (reason !== "cleared") commitReply(reason === "muted");
        },
      });
      renderChatLog();
      _syncChatStatusBadge();
    } else {
      chatInFlight = false;
      if (myChatEpoch !== chatSessionEpoch) return;
      chatHistory.push(replyObj);
      if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
      _saveChatHistory();
      renderChatLog();

      // If user closed or disabled the Snow Window while AI was replying, keep history saved without speaking/rendering!
      if (!dockIsOpen) {
        if (dotEl) dotEl.classList.remove("thinking");
        return;
      }

      lastTouchDialogueAt = performance.now();
      applyExpressionObj(pickExpressionForMood(replyObj.mood), true);
      showSubtitle(replyObj);
      _recordRinneInteraction("");
      if (dotEl) dotEl.classList.remove("thinking");
      if (voiceCallActive) _scheduleVoiceCallResume(550);
    }
  } catch (err) {
    chatInFlight = false;
    if (chatCtrl.signal.aborted || (err && err.name === "AbortError")) {
      if (dotEl) dotEl.classList.remove("thinking");
      return;
    }
    chatErrorNote = (err && err.message) ? err.message : "AI 对话请求失败，请检查设置与网络";
    if (dotEl) dotEl.classList.remove("thinking");
    applyExpressionObj(pickExpressionForMood("pout"), false);
    renderChatLog();
    if (chatMinimal && typeof window.toast === "function") window.toast(chatErrorNote, true);
    if (voiceCallActive) _scheduleVoiceCallResume(900);
  } finally {
    if (chatAbortCtrl === chatCtrl) chatAbortCtrl = null;
    chatInFlight = false;
    if (inp) inp.disabled = false;
    if (sendBtn) sendBtn.disabled = false;
    _syncChatStatusBadge();
    _syncVoiceCallUi();
    if (isChatOpen && dockEl && dockEl.classList.contains("open") && inp && !voiceCallActive && !(chatMinimal && (chatAutoHidden || chatManualFolded))) {
      setTimeout(() => { try { inp.focus(); } catch { } }, 40);
    }
  }
}

/* ============================================================================
   7c. Scheme C Voice Conversation Mode (Hold-to-Talk + Live Call VAD & Barge-In)
   ============================================================================ */
async function refreshVoiceChatStatus(force = false) {
  if (!force && voiceChatStatus && (Date.now() - voiceChatStatusFetchedAt < 15000)) {
    return voiceChatStatus;
  }
  if (voiceChatStatusPromise && !force) return voiceChatStatusPromise;
  const p = (async () => {
    try {
      const r = await fetch("/api/rinne/voice-chat/status");
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.ok) {
        voiceChatStatus = j;
        voiceChatStatusFetchedAt = Date.now();
        if (isDrawerOpen) renderVoicePackPanel();
        _syncVoiceCallUi();
      }
    } catch { }
    return voiceChatStatus;
  })();
  voiceChatStatusPromise = p;
  try {
    return await p;
  } finally {
    if (voiceChatStatusPromise === p) voiceChatStatusPromise = null;
  }
}

function _watchAsrInstallTask(taskId) {
  if (!taskId) return;
  asrInstallTaskId = String(taskId);
  clearInterval(asrInstallWatchTimer);
  let ticks = 0;
  asrInstallWatchTimer = setInterval(async () => {
    if (document.hidden) return;
    ticks += 1;
    if (ticks > 300) {
      clearInterval(asrInstallWatchTimer);
      asrInstallWatchTimer = 0;
      return;
    }
    try {
      const tasks = window.state && Array.isArray(window.state.bgTasks) ? window.state.bgTasks : null;
      const t = tasks ? tasks.find((x) => x && x.id === asrInstallTaskId) : null;
      if (t && (t.status === "done" || t.status === "error" || t.status === "cancelled")) {
        clearInterval(asrInstallWatchTimer);
        asrInstallWatchTimer = 0;
        asrInstallTaskId = "";
        await refreshVoiceChatStatus(true);
      } else if (!t && ticks % 4 === 0) {
        const st = await refreshVoiceChatStatus(true);
        if ((st && st.offline_asr_ready) || ticks >= 16) {
          clearInterval(asrInstallWatchTimer);
          asrInstallWatchTimer = 0;
          asrInstallTaskId = "";
        }
      }
    } catch { }
  }, 2000);
}

function _getVoiceChatRoute() {
  return (voiceChatStatus && voiceChatStatus.active_route) ? String(voiceChatStatus.active_route) : "browser_speech";
}

function _isLocalRealtimeTtsReady() {
  const hw = voicePresetsMeta && voicePresetsMeta.voice_pack && voicePresetsMeta.voice_pack.hardware;
  return Boolean((hw && hw.ready && hw.model_downloaded) || lastRealtimeVoiceReady);
}

function _pickRecorderMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4",
  ];
  for (const mime of candidates) {
    try {
      if (typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch { }
  }
  return "";
}

function _setVoiceCallSub(text = "", autoClearMs = 0) {
  clearTimeout(voiceCallSubClearTimer);
  voiceCallSubClearTimer = 0;
  voiceCallSubText = String(text || "");
  const subEl = document.getElementById("s3dVoiceCallSub");
  if (subEl) subEl.textContent = voiceCallSubText;
  if (autoClearMs > 0 && voiceCallSubText) {
    voiceCallSubClearTimer = setTimeout(() => {
      voiceCallSubClearTimer = 0;
      voiceCallSubText = "";
      const s = document.getElementById("s3dVoiceCallSub");
      if (s) s.textContent = "";
    }, autoClearMs);
  }
}

function _updateVoiceWaveBars(rms = 0, mode = "idle") {
  const wave = document.getElementById("s3dVoiceWave");
  if (!wave) return;
  const spans = wave.children;
  if (!spans || spans.length < 5) return;
  if (mode === "css") {
    for (let i = 0; i < 5; i++) spans[i].style.height = "";
    return;
  }
  const weights = [0.52, 0.84, 1.0, 0.84, 0.52];
  const baseLvl = mode === "speaking"
    ? Math.min(1, Math.max(0, rms))
    : Math.min(1, Math.max(0, (rms - 0.004) / 0.095));
  for (let i = 0; i < 5; i++) {
    const jitter = mode === "idle" ? 0 : (0.82 + Math.random() * 0.36);
    const h = mode === "idle"
      ? 4
      : Math.round(4 + Math.min(1, baseLvl * weights[i] * jitter) * 15);
    spans[i].style.height = `${h}px`;
  }
}

function _syncVoiceCallUi() {
  const topBtn = document.getElementById("s3dBtnVoiceCall");
  const headBtn = document.getElementById("s3dChatCallBtn");
  const miniCallBtn = document.getElementById("s3dChatMiniCallBtn");
  const miniIntBtn = document.getElementById("s3dChatMiniIntBtn");
  const bar = document.getElementById("s3dVoiceCallBar");
  const wave = document.getElementById("s3dVoiceWave");
  const statusEl = document.getElementById("s3dVoiceCallStatus");
  const subEl = document.getElementById("s3dVoiceCallSub");
  const intBtn = document.getElementById("s3dVoiceCallInterrupt");
  const hintBox = document.getElementById("s3dVoiceCallHint");

  if (topBtn) {
    topBtn.classList.toggle("active", voiceCallActive);
    topBtn.classList.toggle("calling", voiceCallActive);
    topBtn.title = voiceCallActive ? "正在语音通话中 · 点击挂断" : "开启实时语音通话（免按键连续对话）";
  }
  if (headBtn) {
    headBtn.style.display = voiceCallActive ? "none" : "";
    headBtn.classList.toggle("calling", voiceCallActive);
    headBtn.textContent = "📞 通话";
    headBtn.title = "开启免按键连续语音通话";
  }

  let effState = voiceCallState;
  if (isSpeaking) effState = "speaking";
  else if (voiceChatInFlight || chatInFlight || chatSynthInFlight) effState = "thinking";
  else if (effState === "calibrating" || effState === "idle") effState = "listening";

  const canInterrupt = Boolean(
    voiceCallActive && (
      effState === "thinking" || effState === "speaking" ||
      chatInFlight || voiceChatInFlight || chatSynthInFlight || isSpeaking
    )
  );
  if (miniCallBtn) {
    miniCallBtn.classList.toggle("calling", voiceCallActive);
    miniCallBtn.classList.remove("state-listening", "state-hearing", "state-thinking", "state-speaking", "state-paused");
    if (voiceCallActive) miniCallBtn.classList.add(`state-${effState}`);
    miniCallBtn.title = voiceCallActive ? "语音通话中 · 点击挂断" : "开启免按键连续语音通话";
  }
  if (miniIntBtn) {
    miniIntBtn.classList.toggle("show", canInterrupt);
  }
  if (!bar) {
    _syncChatMinimalUi();
    return;
  }

  bar.classList.toggle("open", voiceCallActive);
  bar.classList.remove("state-listening", "state-hearing", "state-thinking", "state-speaking", "state-paused");
  if (!voiceCallActive) {
    if (wave) wave.classList.remove("speech-pulse");
    _updateVoiceWaveBars(0, "idle");
    if (subEl) subEl.textContent = "";
    if (intBtn) intBtn.style.display = "none";
    if (hintBox) hintBox.style.display = "none";
    _syncChatStatusBadge();
    _syncChatMinimalUi();
    return;
  }

  bar.classList.add(`state-${effState}`);

  const labelMap = {
    listening: "正在听你说…",
    hearing: "听到你在说话…",
    thinking: "凛音思考中…",
    speaking: "凛音正在说…",
    paused: "已暂停",
  };
  if (statusEl) statusEl.textContent = labelMap[effState] || "正在听你说…";
  if (subEl && subEl.textContent !== voiceCallSubText) subEl.textContent = voiceCallSubText;

  if (intBtn) intBtn.style.display = canInterrupt ? "inline-flex" : "none";

  const useCssWave = Boolean(
    effState === "thinking" ||
    (!micAnalyser && (effState === "listening" || effState === "hearing")) ||
    (!micAnalyser && effState === "speaking")
  );
  if (wave) {
    wave.classList.toggle("speech-pulse", useCssWave && effState !== "thinking");
    if (useCssWave) _updateVoiceWaveBars(0, "css");
    else if (effState === "paused") _updateVoiceWaveBars(0, "idle");
  }

  if (hintBox) {
    const showHint = Boolean(voiceCallActive && voiceMode !== "realtime" && _isLocalRealtimeTtsReady());
    hintBox.style.display = showHint ? "flex" : "none";
  }

  _syncChatStatusBadge();
  _syncChatMinimalUi();
}

function _abortInFlightChatAndVoice() {
  if (voiceChatAbortCtrl) {
    try { voiceChatAbortCtrl.abort(); } catch { }
    voiceChatAbortCtrl = null;
  }
  if (chatAbortCtrl) {
    try { chatAbortCtrl.abort(); } catch { }
    chatAbortCtrl = null;
  }
  const wasBusy = chatInFlight || voiceChatInFlight || chatSynthInFlight;
  chatInFlight = false;
  voiceChatInFlight = false;
  chatSynthInFlight = false;
  const inp = document.getElementById("s3dChatInput");
  const sendBtn = document.getElementById("s3dChatSend");
  if (inp) inp.disabled = false;
  if (sendBtn) sendBtn.disabled = false;
  if (dotEl) dotEl.classList.remove("thinking");
  if (wasBusy) renderChatLog();
}

function _releaseMicStream() {
  clearInterval(vadIntervalId);
  vadIntervalId = 0;
  vadSpeaking = false;
  clearTimeout(mediaRecorderStopSafetyTimer);
  mediaRecorderStopSafetyTimer = 0;
  if (micSourceNode) {
    try { micSourceNode.disconnect(); } catch { }
    micSourceNode = null;
  }
  if (micAnalyser) {
    try { micAnalyser.disconnect(); } catch { }
    micAnalyser = null;
  }
  micTimeData = null;
  if (micAudioCtx) {
    const ctxToClose = micAudioCtx;
    micAudioCtx = null;
    try { ctxToClose.close().catch(() => { }); } catch { }
  }
  if (micStream) {
    const streamToStop = micStream;
    micStream = null;
    try {
      streamToStop.getTracks().forEach((t) => {
        try { t.onended = null; t.stop(); } catch { }
      });
    } catch { }
  }
}

function _stopActiveMediaRecorder(discard = true) {
  clearTimeout(mediaRecorderStopSafetyTimer);
  mediaRecorderStopSafetyTimer = 0;
  const rec = mediaRecorder;
  if (!rec) return false;
  rec._gcDiscard = Boolean(discard);
  mediaRecorderDiscard = Boolean(discard);
  if (discard) {
    mediaRecorder = null;
    mediaRecorderMode = "";
    mediaRecorderChunks = [];
    try { rec.ondataavailable = null; } catch { }
    try { rec.onstop = null; } catch { }
    try { rec.onerror = null; } catch { }
  }
  let didStop = false;
  try {
    if (rec.state !== "inactive") {
      rec.stop();
      didStop = true;
    } else if (!discard) {
      mediaRecorder = null;
      mediaRecorderMode = "";
      mediaRecorderChunks = [];
    }
  } catch {
    if (!discard) {
      mediaRecorder = null;
      mediaRecorderMode = "";
      mediaRecorderChunks = [];
    }
  }
  if (!discard && !voiceCallActive) {
    mediaRecorderStopSafetyTimer = setTimeout(() => {
      mediaRecorderStopSafetyTimer = 0;
      if (!voiceCallActive && !pttActive) _releaseMicStream();
    }, 600);
  }
  return didStop;
}

function _stopSpeechRecognition(abortNow = true) {
  speechRecShouldRestart = false;
  speechRecStopping = true;
  clearTimeout(speechRecRestartTimer);
  speechRecRestartTimer = 0;
  clearTimeout(speechRecSubmitTimer);
  speechRecSubmitTimer = 0;
  const rec = speechRec;
  if (!rec) return;
  if (abortNow) {
    speechRec = null;
    speechRecMode = "";
    try { rec.onresult = null; rec.onerror = null; rec.onend = null; rec.onspeechstart = null; } catch { }
    try { rec.abort(); } catch { }
  } else {
    try { rec.stop(); } catch { }
  }
}

function _resetPttUi() {
  clearInterval(pttTimerId);
  pttTimerId = 0;
  const micBtn = document.getElementById("s3dChatMicBtn");
  const inp = document.getElementById("s3dChatInput");
  if (micBtn) {
    micBtn.classList.remove("recording", "cancelling");
    if (pttPointerId != null) {
      try { if (micBtn.hasPointerCapture(pttPointerId)) micBtn.releasePointerCapture(pttPointerId); } catch { }
    }
  }
  if (inp) {
    inp.classList.remove("ptt-recording", "ptt-cancelling");
    if (pttOriginalPlaceholder) inp.placeholder = pttOriginalPlaceholder;
  }
}

function stopVoiceConversation(reason = "") {
  const wasActive = Boolean(voiceCallActive || pttActive || micStream || speechRec || mediaRecorder || voiceChatInFlight);
  voiceCallToken += 1;
  pttStartToken += 1;
  clearTimeout(voiceCallResumeTimer);
  voiceCallResumeTimer = 0;
  clearTimeout(voiceCallSubClearTimer);
  voiceCallSubClearTimer = 0;

  _stopActiveMediaRecorder(true);
  _stopSpeechRecognition(true);
  _releaseMicStream();

  if (voiceChatAbortCtrl) {
    try { voiceChatAbortCtrl.abort(); } catch { }
    voiceChatAbortCtrl = null;
  }
  if (voiceChatInFlight) {
    voiceChatInFlight = false;
    chatInFlight = false;
    const inp = document.getElementById("s3dChatInput");
    const sendBtn = document.getElementById("s3dChatSend");
    if (inp) inp.disabled = false;
    if (sendBtn) sendBtn.disabled = false;
    if (dotEl) dotEl.classList.remove("thinking");
    renderChatLog();
  }

  _resetPttUi();
  pttActive = false;
  pttPointerId = null;
  pttCancelled = false;
  pttInterimText = "";
  speechRecFinalText = "";

  const wasCall = voiceCallActive;
  voiceCallActive = false;
  voiceCallState = "idle";
  voiceCallSubText = "";
  voiceCallConsecErrors = 0;

  if (wasCall && (reason === "user_hangup" || reason === "game_launch" || reason === "close" || reason === "disabled")) {
    stopCurrentVoice(true);
  }
  if (wasCall && reason === "game_launch" && typeof window.toast === "function") {
    window.toast("检测到游戏启动，已自动挂断语音通话并释放麦克风");
  }

  if (wasActive) {
    _syncVoiceCallUi();
    _syncChatStatusBadge();
  }
}

async function _acquireMicStream(expectedToken, forPtt = false) {
  const isStillValid = () => (forPtt
    ? (pttActive && expectedToken === pttStartToken)
    : (voiceCallActive && expectedToken === voiceCallToken));

  if (micStream && micStream.active && micStream.getAudioTracks().some((t) => t.readyState === "live")) {
    if (micAudioCtx && micAudioCtx.state === "suspended") {
      try { await micAudioCtx.resume(); } catch { }
    }
    return isStillValid();
  }

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    if (typeof window.toast === "function") {
      window.toast("无法访问麦克风，请在浏览器地址栏允许麦克风权限", true);
    }
    return false;
  }

  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    const name = (err && err.name) ? String(err.name) : "";
    if (typeof window.toast === "function") {
      if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        window.toast("未检测到可用麦克风设备，请检查麦克风连接", true);
      } else if (name === "NotReadableError") {
        window.toast("麦克风正被其他程序占用，请关闭占用后再试", true);
      } else {
        window.toast("无法访问麦克风，请在浏览器地址栏允许麦克风权限", true);
      }
    }
    return false;
  }

  if (!isStillValid()) {
    try { stream.getTracks().forEach((t) => t.stop()); } catch { }
    return false;
  }

  _releaseMicStream();
  micStream = stream;

  const firstTrack = stream.getAudioTracks()[0];
  if (firstTrack) {
    firstTrack.onended = () => {
      if (micStream === stream) {
        stopVoiceConversation("mic_ended");
      }
    };
  }

  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      micAudioCtx = new AC();
      if (micAudioCtx.state === "suspended") {
        await Promise.race([micAudioCtx.resume().catch(() => { }), new Promise((r) => setTimeout(r, 180))]);
      }
      if (!isStillValid()) {
        _releaseMicStream();
        return false;
      }
      micSourceNode = micAudioCtx.createMediaStreamSource(stream);
      micAnalyser = micAudioCtx.createAnalyser();
      micAnalyser.fftSize = 512;
      micAnalyser.smoothingTimeConstant = 0.25;
      micTimeData = new Float32Array(micAnalyser.fftSize);
      micSourceNode.connect(micAnalyser);
    }
  } catch {
    if (micAudioCtx) {
      try { micAudioCtx.close(); } catch { }
      micAudioCtx = null;
    }
    micSourceNode = null;
    micAnalyser = null;
    micTimeData = null;
  }

  if (!forPtt && (!micAnalyser || !micTimeData)) {
    _releaseMicStream();
    if (typeof window.toast === "function") {
      window.toast("浏览器音频分析模块初始化失败，无法启动实时语音通话", true);
    }
    return false;
  }

  return isStillValid();
}

function _startMediaRecording(mode) {
  _stopActiveMediaRecorder(true);
  if (!micStream || typeof MediaRecorder === "undefined") return false;

  const mime = _pickRecorderMimeType();
  let rec = null;
  try {
    rec = mime ? new MediaRecorder(micStream, { mimeType: mime }) : new MediaRecorder(micStream);
  } catch {
    try { rec = new MediaRecorder(micStream); } catch { return false; }
  }

  const chunks = [];
  const actualMime = rec.mimeType || mime || "audio/webm";
  const myMode = mode;
  const myCallTok = voiceCallToken;
  const myPttTok = pttStartToken;

  rec._gcDiscard = false;
  mediaRecorder = rec;
  mediaRecorderChunks = chunks;
  mediaRecorderMime = actualMime;
  mediaRecorderMode = myMode;
  mediaRecorderDiscard = false;

  rec.ondataavailable = (ev) => {
    if (ev && ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  rec.onerror = () => {
    clearTimeout(mediaRecorderStopSafetyTimer);
    mediaRecorderStopSafetyTimer = 0;
    if (mediaRecorder === rec) {
      mediaRecorder = null;
      mediaRecorderMode = "";
    }
    if (!voiceCallActive && !pttActive) _releaseMicStream();
    if (voiceCallActive && myCallTok === voiceCallToken && !voiceChatInFlight && !isSpeaking) {
      _enterVoiceCallListening();
    }
  };

  rec.onstop = () => {
    clearTimeout(mediaRecorderStopSafetyTimer);
    mediaRecorderStopSafetyTimer = 0;
    if (mediaRecorder === rec) {
      mediaRecorder = null;
      mediaRecorderMode = "";
    }
    const discard = Boolean(rec._gcDiscard);
    if (!voiceCallActive && !pttActive) {
      _releaseMicStream();
    }
    if (discard) return;
    if (myMode === "vad" && (!voiceCallActive || myCallTok !== voiceCallToken)) return;
    if (myMode === "ptt" && myPttTok !== pttStartToken) return;

    const blob = new Blob(chunks, { type: actualMime || "audio/webm" });
    if (!blob || blob.size < 600) {
      if (myMode === "vad" && voiceCallActive && myCallTok === voiceCallToken) {
        _setVoiceCallSub("没太听清，再说一次吧", 2200);
        _enterVoiceCallListening();
      } else if (myMode === "ptt") {
        if (typeof window.toast === "function") window.toast("没听清你说的话，按住再说一次吧");
        if (voiceCallActive && myCallTok === voiceCallToken) _enterVoiceCallListening();
      }
      return;
    }

    sendRinneVoiceChat({ audioBlob: blob, audioMime: actualMime || "audio/webm" });
  };

  try {
    rec.start(200);
    return true;
  } catch {
    if (mediaRecorder === rec) {
      mediaRecorder = null;
      mediaRecorderMode = "";
    }
    return false;
  }
}

function _startVadLoop() {
  clearInterval(vadIntervalId);
  vadIntervalId = 0;
  vadCalibStartAt = performance.now();
  vadCalibSamples = 0;
  vadCalibSum = 0;
  vadNoiseFloor = 0.010;
  vadSpeaking = false;
  vadSpeechStartAt = 0;
  vadLastVoiceAt = 0;

  if (!voiceCallActive || !micAnalyser || !micTimeData) return;

  vadIntervalId = setInterval(() => {
    if (!voiceCallActive || !micAnalyser || !micTimeData) {
      clearInterval(vadIntervalId);
      vadIntervalId = 0;
      return;
    }

    let rms = 0;
    try {
      micAnalyser.getFloatTimeDomainData(micTimeData);
      let sumSq = 0;
      for (let i = 0; i < micTimeData.length; i++) {
        const v = micTimeData[i];
        sumSq += v * v;
      }
      rms = Math.sqrt(sumSq / micTimeData.length);
    } catch {
      rms = 0;
    }

    if (pttActive) {
      _updateVoiceWaveBars(rms, "hearing");
      return;
    }

    if (isSpeaking) {
      if (vadSpeaking) {
        vadSpeaking = false;
        _stopActiveMediaRecorder(true);
      }
      _updateVoiceWaveBars(Math.min(1, voiceEnergy * 1.4), "speaking");
      return;
    }

    if (voiceCallState === "thinking" || voiceCallState === "paused" || chatInFlight || chatSynthInFlight || voiceChatInFlight) {
      if (vadSpeaking) {
        vadSpeaking = false;
        _stopActiveMediaRecorder(true);
      }
      return;
    }

    const now = performance.now();
    if (now - vadCalibStartAt < 300) {
      vadCalibSum += rms;
      vadCalibSamples += 1;
      vadNoiseFloor = Math.max(0.004, Math.min(0.035, vadCalibSum / Math.max(1, vadCalibSamples)));
      _updateVoiceWaveBars(rms, "listening");
      return;
    }
    if (voiceCallState === "calibrating") {
      voiceCallState = "listening";
      _syncVoiceCallUi();
    }

    const threshold = Math.max(0.024, vadNoiseFloor * 2.4);
    const continueThreshold = Math.max(0.016, threshold * 0.72);

    if (!vadSpeaking) {
      _updateVoiceWaveBars(rms, "listening");
      if (rms > threshold) {
        vadSpeaking = true;
        vadSpeechStartAt = now;
        vadLastVoiceAt = now;
        voiceCallState = "hearing";
        _setVoiceCallSub("", 0);
        if (_startMediaRecording("vad")) {
          _syncVoiceCallUi();
        } else {
          vadSpeaking = false;
          voiceCallState = "listening";
        }
      } else {
        vadNoiseFloor = Math.max(0.004, Math.min(0.035, vadNoiseFloor * 0.96 + rms * 0.04));
      }
    } else {
      _updateVoiceWaveBars(rms, "hearing");
      if (rms > continueThreshold) {
        vadLastVoiceAt = now;
      }
      const speechDur = now - vadSpeechStartAt;
      const silenceDur = now - vadLastVoiceAt;
      const voicedSpan = (vadLastVoiceAt - vadSpeechStartAt) + 50;

      if (speechDur >= 18000 || (silenceDur >= 1150 && voicedSpan >= 350)) {
        vadSpeaking = false;
        voiceCallState = "thinking";
        _syncVoiceCallUi();
        if (!_stopActiveMediaRecorder(false)) {
          // Recorder already inactive / failed -> immediately recover back to listening instead of locking in "thinking"
          _enterVoiceCallListening();
        }
      } else if (silenceDur >= 750 && voicedSpan < 350) {
        vadSpeaking = false;
        voiceCallState = "listening";
        _stopActiveMediaRecorder(true);
        _syncVoiceCallUi();
      }
    }
  }, 50);
}

const _BROWSER_SR_UNAVAILABLE_MSG = "浏览器自带语音识别不可用，可在设置 ⚙ 里一键安装离线语音识别（约 230M，不占显卡）";

function _notifyBrowserSrUnavailable() {
  chatErrorNote = _BROWSER_SR_UNAVAILABLE_MSG;
  renderChatLog();
  if (typeof window.toast === "function") window.toast(_BROWSER_SR_UNAVAILABLE_MSG, true);
}

function _startSpeechRecognitionForCall() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    _notifyBrowserSrUnavailable();
    stopVoiceConversation("no_sr");
    return false;
  }

  _stopSpeechRecognition(true);
  const myToken = voiceCallToken;
  let rec = null;
  try {
    rec = new SR();
  } catch {
    _notifyBrowserSrUnavailable();
    stopVoiceConversation("no_sr");
    return false;
  }

  rec.lang = voiceLang === "ja" ? "ja-JP" : "zh-CN";
  rec.continuous = false;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  let handledSubmit = false;
  let latestFinal = "";
  let latestInterim = "";

  speechRec = rec;
  speechRecMode = "call";
  speechRecShouldRestart = true;
  speechRecStopping = false;

  rec.onspeechstart = () => {
    if (!voiceCallActive || myToken !== voiceCallToken || voiceChatInFlight || isSpeaking || pttActive) return;
    voiceCallState = "hearing";
    _syncVoiceCallUi();
  };

  rec.onresult = (ev) => {
    if (!voiceCallActive || myToken !== voiceCallToken || speechRec !== rec || chatInFlight || voiceChatInFlight || isSpeaking || pttActive) return;
    let fin = "";
    let intr = "";
    for (let i = 0; i < ev.results.length; i++) {
      const r = ev.results[i];
      const txt = (r && r[0] && r[0].transcript) ? r[0].transcript : "";
      if (r.isFinal) fin += txt;
      else intr += txt;
    }
    latestFinal = fin.trim();
    latestInterim = intr.trim();
    const preview = latestFinal || latestInterim;
    if (preview) {
      voiceCallState = "hearing";
      _setVoiceCallSub(preview, 0);
      _syncVoiceCallUi();
    }
    if (latestFinal && !handledSubmit) {
      handledSubmit = true;
      speechRecShouldRestart = false;
      speechRecStopping = true;
      try { rec.stop(); } catch { }
      voiceCallState = "thinking";
      _setVoiceCallSub("", 0);
      _syncVoiceCallUi();
      sendRinneVoiceChat({ transcript: latestFinal });
    }
  };

  rec.onerror = (ev) => {
    if (speechRec !== rec) return;
    const code = (ev && ev.error) ? String(ev.error) : "";
    if (code === "no-speech" || code === "aborted") return;
    if (code === "not-allowed" || code === "audio-capture") {
      if (typeof window.toast === "function") {
        window.toast("无法访问麦克风，请在浏览器地址栏允许麦克风权限", true);
      }
      stopVoiceConversation("mic_denied");
      return;
    }
    if (code === "network" || code === "service-not-allowed") {
      _notifyBrowserSrUnavailable();
      stopVoiceConversation("sr_network_error");
      return;
    }
  };

  rec.onend = () => {
    if (speechRec === rec) {
      speechRec = null;
      speechRecMode = "";
    }
    if (!voiceCallActive || myToken !== voiceCallToken || pttActive) return;
    if (!handledSubmit && !speechRecStopping && !voiceChatInFlight && !chatInFlight && !isSpeaking) {
      const fallbackTxt = (latestFinal || latestInterim).trim();
      if (fallbackTxt) {
        handledSubmit = true;
        speechRecShouldRestart = false;
        voiceCallState = "thinking";
        _setVoiceCallSub("", 0);
        _syncVoiceCallUi();
        sendRinneVoiceChat({ transcript: fallbackTxt });
        return;
      }
      if (speechRecShouldRestart) {
        voiceCallState = "listening";
        _setVoiceCallSub("", 0);
        _syncVoiceCallUi();
        clearTimeout(speechRecRestartTimer);
        speechRecRestartTimer = setTimeout(() => {
          speechRecRestartTimer = 0;
          if (voiceCallActive && myToken === voiceCallToken && voiceCallState === "listening" && !voiceChatInFlight && !chatInFlight && !isSpeaking && !pttActive) {
            _startSpeechRecognitionForCall();
          }
        }, 260);
      }
    }
  };

  try {
    rec.start();
    return true;
  } catch {
    speechRec = null;
    speechRecMode = "";
    return false;
  }
}

function _enterVoiceCallListening() {
  if (!voiceCallActive || pttActive) return;
  clearTimeout(voiceCallResumeTimer);
  voiceCallResumeTimer = 0;
  if (isSpeaking || chatInFlight || voiceChatInFlight || chatSynthInFlight) {
    _syncVoiceCallUi();
    return;
  }
  vadSpeaking = false;
  voiceCallState = "listening";
  _syncVoiceCallUi();

  const route = _getVoiceChatRoute();
  if (route === "browser_speech") {
    if (vadIntervalId || micStream) _releaseMicStream();
    _startSpeechRecognitionForCall();
  } else {
    if (speechRec) _stopSpeechRecognition(true);
    if (micStream && micAnalyser) {
      if (!vadIntervalId) _startVadLoop();
    } else {
      const myTok = voiceCallToken;
      _acquireMicStream(myTok, false).then((ok) => {
        if (!voiceCallActive || myTok !== voiceCallToken || pttActive) return;
        if (ok && micStream && micAnalyser) {
          if (!vadIntervalId) _startVadLoop();
        } else {
          stopVoiceConversation("mic_failed");
        }
      });
    }
  }
}

function _scheduleVoiceCallResume(delayMs = 450) {
  if (!voiceCallActive || pttActive) return;
  const myToken = voiceCallToken;
  clearTimeout(voiceCallResumeTimer);
  voiceCallResumeTimer = setTimeout(() => {
    voiceCallResumeTimer = 0;
    if (!voiceCallActive || myToken !== voiceCallToken || pttActive) return;
    if (isSpeaking || chatInFlight || voiceChatInFlight || chatSynthInFlight) return;
    _enterVoiceCallListening();
  }, Math.max(0, Number(delayMs) || 0));
}

function _onRinneVoicePlaybackStart() {
  if (!voiceCallActive) return;
  clearTimeout(voiceCallResumeTimer);
  voiceCallResumeTimer = 0;
  if (speechRec && speechRecMode === "call") _stopSpeechRecognition(true);
  if (vadSpeaking) {
    vadSpeaking = false;
    _stopActiveMediaRecorder(true);
  }
  voiceCallState = "speaking";
  _syncVoiceCallUi();
}

function _onRinneVoicePlaybackDone() {
  if (!voiceCallActive || pttActive) return;
  if (chatInFlight || voiceChatInFlight || chatSynthInFlight || isSpeaking) return;
  // 450ms post-speech cooldown so Rinne's speaker echo tail never re-triggers VAD!
  _scheduleVoiceCallResume(450);
}

function interruptVoiceCall() {
  if (!voiceCallActive) return;
  clearTimeout(voiceCallResumeTimer);
  voiceCallResumeTimer = 0;
  _abortInFlightChatAndVoice();
  stopCurrentVoice(true);
  _setVoiceCallSub("", 0);
  _enterVoiceCallListening();
}

async function startVoiceCall() {
  if (voiceCallActive) return;
  if (!isChatOpen) setChatDockOpen(true);

  // Auto-unmute so Rinne can talk back right away in Voice Call!
  if (!voiceEnabled) {
    voiceEnabled = true;
    syncTopBarControls();
    _syncChatStatusBadge();
    renderVoicePackPanel();
    persistRinneSetting({ voice_enabled: true });
    if (typeof window.toast === "function") {
      window.toast("已自动开启声音进入语音通话");
    }
  }

  const myToken = ++voiceCallToken;
  voiceCallActive = true;
  voiceCallConsecErrors = 0;
  voiceCallState = "calibrating";
  _setVoiceCallSub("", 0);
  _syncVoiceCallUi();
  requestAnimationFrame(clampDockToViewport);

  // Lazily check voice chat status & local voice pack readiness (for 省电模式 -> 实时开口 hint)
  if (!voicePresetsMeta) {
    loadVoicePresetsList().then(() => _syncVoiceCallUi()).catch(() => { });
  }
  if (voiceMode === "realtime") {
    fetch("/api/rinne/voice-pack/warmup?force=true", { method: "POST" }).catch(() => { });
  }

  await refreshVoiceChatStatus(false);
  if (!voiceCallActive || myToken !== voiceCallToken) return;

  const route = _getVoiceChatRoute();
  if (route === "browser_speech") {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      _notifyBrowserSrUnavailable();
      stopVoiceConversation("no_sr");
      return;
    }
    if (isSpeaking) {
      voiceCallState = "speaking";
      _syncVoiceCallUi();
    } else if (chatInFlight || voiceChatInFlight || chatSynthInFlight) {
      voiceCallState = "thinking";
      _syncVoiceCallUi();
    } else {
      voiceCallState = "listening";
      _syncVoiceCallUi();
      _startSpeechRecognitionForCall();
    }
    return;
  }

  const ok = await _acquireMicStream(myToken, false);
  if (!ok || !voiceCallActive || myToken !== voiceCallToken) {
    if (voiceCallActive && myToken === voiceCallToken) stopVoiceConversation("mic_failed");
    return;
  }

  if (isSpeaking) {
    voiceCallState = "speaking";
  } else if (chatInFlight || voiceChatInFlight || chatSynthInFlight) {
    voiceCallState = "thinking";
  } else {
    voiceCallState = "calibrating";
  }
  _startVadLoop();
  _syncVoiceCallUi();
}

function _startSpeechRecognitionForPtt(myPttToken) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    _notifyBrowserSrUnavailable();
    _endPttRecording(null, true);
    return false;
  }

  _stopSpeechRecognition(true);
  let rec = null;
  try {
    rec = new SR();
  } catch {
    _notifyBrowserSrUnavailable();
    _endPttRecording(null, true);
    return false;
  }

  rec.lang = voiceLang === "ja" ? "ja-JP" : "zh-CN";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  speechRec = rec;
  speechRecMode = "ptt";
  speechRecShouldRestart = false;
  speechRecStopping = false;
  speechRecFinalText = "";
  pttInterimText = "";
  rec._gcSubmitted = false;
  rec._gcSubmitOnEnd = false;
  rec._gcPttToken = myPttToken;

  const finalizePttSubmit = () => {
    if (rec._gcSubmitted) return;
    rec._gcSubmitted = true;
    clearTimeout(speechRecSubmitTimer);
    speechRecSubmitTimer = 0;
    if (rec._gcPttToken !== pttStartToken) return;
    const text = `${speechRecFinalText} ${pttInterimText}`.trim();
    if (!text) {
      if (typeof window.toast === "function") window.toast("没听清你说的话，按住再说一次吧");
      if (voiceCallActive) _enterVoiceCallListening();
      return;
    }
    sendRinneVoiceChat({ transcript: text });
  };

  rec.onresult = (ev) => {
    if (speechRec !== rec) return;
    let fin = "";
    let intr = "";
    for (let i = 0; i < ev.results.length; i++) {
      const r = ev.results[i];
      const txt = (r && r[0] && r[0].transcript) ? r[0].transcript : "";
      if (r.isFinal) fin += txt;
      else intr += txt;
    }
    speechRecFinalText = fin.trim();
    pttInterimText = intr.trim();
    if (pttActive && !pttCancelled) {
      const inp = document.getElementById("s3dChatInput");
      const preview = (speechRecFinalText || pttInterimText).slice(-16);
      if (inp && preview) inp.placeholder = `🎙️ ${preview} · 松开发送`;
    }
  };

  rec.onerror = (ev) => {
    if (speechRec !== rec) return;
    const code = (ev && ev.error) ? String(ev.error) : "";
    if (code === "no-speech" || code === "aborted") return;
    if (code === "not-allowed" || code === "audio-capture") {
      if (typeof window.toast === "function") {
        window.toast("无法访问麦克风，请在浏览器地址栏允许麦克风权限", true);
      }
      _endPttRecording(null, true);
    } else if (code === "network" || code === "service-not-allowed") {
      _notifyBrowserSrUnavailable();
      _endPttRecording(null, true);
    }
  };

  rec.onend = () => {
    const shouldSubmit = Boolean(rec._gcSubmitOnEnd);
    if (speechRec === rec) {
      speechRec = null;
      speechRecMode = "";
    }
    if (shouldSubmit) finalizePttSubmit();
  };

  rec._gcFinalizePtt = finalizePttSubmit;

  try {
    rec.start();
    return true;
  } catch {
    speechRec = null;
    speechRecMode = "";
    _endPttRecording(null, true);
    return false;
  }
}

async function _beginPttRecording(e) {
  if (pttActive) return;
  if (e && e.pointerType === "mouse" && e.button !== 0) return;
  if (e) e.preventDefault();

  const micBtn = document.getElementById("s3dChatMicBtn");
  const inp = document.getElementById("s3dChatInput");
  if (!micBtn) return;

  pttActive = true;
  pttPointerId = e ? e.pointerId : null;
  pttStartX = e ? e.clientX : 0;
  pttStartY = e ? e.clientY : 0;
  pttCancelled = false;
  pttStartedAt = performance.now();
  pttInterimText = "";
  speechRecFinalText = "";
  const myPttToken = ++pttStartToken;

  if (e && e.pointerId != null) {
    try { micBtn.setPointerCapture(e.pointerId); } catch { }
  }

  // Zero-wait barge-in: stop Rinne audio & abort any in-flight chat/voice request immediately!
  clearTimeout(voiceCallResumeTimer);
  voiceCallResumeTimer = 0;
  _abortInFlightChatAndVoice();
  stopCurrentVoice(true);

  if (voiceCallActive) {
    vadSpeaking = false;
    _stopActiveMediaRecorder(true);
    _stopSpeechRecognition(true);
    voiceCallState = "hearing";
    _setVoiceCallSub("按住说话中…", 0);
    _syncVoiceCallUi();
  }

  micBtn.classList.add("recording");
  micBtn.classList.remove("cancelling");
  if (inp) {
    const curPh = inp.placeholder || "";
    if (curPh && !curPh.startsWith("🎙️") && !curPh.startsWith("↩") && !curPh.startsWith("🎧")) {
      pttOriginalPlaceholder = curPh;
    } else if (!pttOriginalPlaceholder) {
      pttOriginalPlaceholder = "对凛音说点什么… (Enter 发送)";
    }
    inp.classList.add("ptt-recording");
    inp.classList.remove("ptt-cancelling");
    inp.placeholder = "🎙️ 正在录音 0.0s · 松开发送";
  }

  clearInterval(pttTimerId);
  pttTimerId = setInterval(() => {
    if (!pttActive) {
      clearInterval(pttTimerId);
      pttTimerId = 0;
      return;
    }
    const sec = ((performance.now() - pttStartedAt) / 1000).toFixed(1);
    const curInp = document.getElementById("s3dChatInput");
    if (curInp && !pttCancelled && !speechRecFinalText && !pttInterimText) {
      curInp.placeholder = `🎙️ 正在录音 ${sec}s · 松开发送`;
    }
    if (performance.now() - pttStartedAt >= 20000) {
      _endPttRecording(null, false);
    }
  }, 100);

  await refreshVoiceChatStatus(false);
  if (!pttActive || myPttToken !== pttStartToken) return;

  if (_getVoiceChatRoute() === "browser_speech") {
    _startSpeechRecognitionForPtt(myPttToken);
    return;
  }

  const ok = await _acquireMicStream(myPttToken, true);
  if (!ok || !pttActive || myPttToken !== pttStartToken) {
    if (pttActive && myPttToken === pttStartToken) _endPttRecording(null, true);
    else if (!voiceCallActive) _releaseMicStream();
    return;
  }

  if (!_startMediaRecording("ptt")) {
    if (typeof window.toast === "function") window.toast("当前浏览器暂不支持录音，请尝试切换浏览器或更新版本", true);
    _endPttRecording(null, true);
  }
}

function _movePttRecording(e) {
  if (!pttActive) return;
  if (e && pttPointerId != null && e.pointerId !== pttPointerId) return;
  const dist = Math.hypot((e.clientX || 0) - pttStartX, (e.clientY || 0) - pttStartY);
  const micBtn = document.getElementById("s3dChatMicBtn");
  const inp = document.getElementById("s3dChatInput");
  if (!pttCancelled && dist > 56) {
    pttCancelled = true;
    if (micBtn) micBtn.classList.add("cancelling");
    if (inp) {
      inp.classList.add("ptt-cancelling");
      inp.placeholder = "↩ 松开取消发送";
    }
  } else if (pttCancelled && dist < 38) {
    pttCancelled = false;
    if (micBtn) micBtn.classList.remove("cancelling");
    if (inp) {
      inp.classList.remove("ptt-cancelling");
      const sec = ((performance.now() - pttStartedAt) / 1000).toFixed(1);
      inp.placeholder = `🎙️ 正在录音 ${sec}s · 松开发送`;
    }
  }
}

function _endPttRecording(e, forceCancel = false) {
  if (!pttActive) return;
  if (e && pttPointerId != null && e.pointerId != null && e.pointerId !== pttPointerId) return;

  const wasCancelled = Boolean(forceCancel || pttCancelled);
  const dur = performance.now() - pttStartedAt;
  const curSpeechRec = speechRec;
  const curSpeechMode = speechRecMode;
  const curRec = mediaRecorder;
  const curRecMode = mediaRecorderMode;

  const capturedSpeechTxt = String(speechRecFinalText || pttInterimText || "").trim();
  _resetPttUi();
  pttActive = false;
  pttPointerId = null;
  pttCancelled = false;
  pttInterimText = "";
  speechRecFinalText = "";
  _syncChatMinimalUi();
  if (chatMinimal && !dockPointerInside && !chatManualFolded) {
    _scheduleMinimalChatAutoHide(3500);
  }
  if (voiceCallActive) _setVoiceCallSub("", 0);

  if (wasCancelled) {
    pttStartToken += 1;
    _stopActiveMediaRecorder(true);
    _stopSpeechRecognition(true);
    if (voiceCallActive) _enterVoiceCallListening();
    else _releaseMicStream();
    return;
  }

  if (dur < 300) {
    pttStartToken += 1;
    _stopActiveMediaRecorder(true);
    _stopSpeechRecognition(true);
    if (typeof window.toast === "function") window.toast("说话时间太短，按住再说久一点哦");
    if (voiceCallActive) _enterVoiceCallListening();
    else _releaseMicStream();
    return;
  }

  if (curSpeechMode === "ptt" && curSpeechRec) {
    curSpeechRec._gcSubmitOnEnd = true;
    speechRecStopping = true;
    if (voiceCallActive) {
      voiceCallState = "thinking";
      _syncVoiceCallUi();
    }
    try { curSpeechRec.stop(); } catch { }
    clearTimeout(speechRecSubmitTimer);
    speechRecSubmitTimer = setTimeout(() => {
      speechRecSubmitTimer = 0;
      if (typeof curSpeechRec._gcFinalizePtt === "function") curSpeechRec._gcFinalizePtt();
    }, 650);
    return;
  }

  if (curRec && curRecMode === "ptt") {
    if (voiceCallActive) {
      voiceCallState = "thinking";
      _syncVoiceCallUi();
    }
    if (!_stopActiveMediaRecorder(false)) {
      if (voiceCallActive) _enterVoiceCallListening();
      else _releaseMicStream();
    }
    return;
  }

  // If browser WebSpeech fired onend before pointer release, still submit its captured transcript!
  if (capturedSpeechTxt) {
    if (voiceCallActive) {
      voiceCallState = "thinking";
      _syncVoiceCallUi();
    }
    sendRinneVoiceChat({ transcript: capturedSpeechTxt });
    return;
  }

  // Fallback if mic stream hadn't finished initializing before release
  pttStartToken += 1;
  if (voiceCallActive) _enterVoiceCallListening();
  else _releaseMicStream();
}

async function sendRinneVoiceChat({ audioBlob = null, audioMime = "", transcript = "" } = {}) {
  const cleanTranscript = String(transcript || "").trim();
  if (!audioBlob && !cleanTranscript) return;
  if (chatInFlight || voiceChatInFlight) return;

  const myCallTok = voiceCallToken;
  const myChatEpoch = chatSessionEpoch;
  const inp = document.getElementById("s3dChatInput");
  const sendBtn = document.getElementById("s3dChatSend");

  // Commit any prior pending voice-synced reply cleanly before snapshotting prevTurns
  stopCurrentVoice(true, "superseded");

  const prevTurns = chatHistory.slice(-12).map((m) => ({
    role: m.role === "user" ? "user" : "rinne",
    text: m.role === "user" ? (m.text || "") : ((voiceLang === "ja" && m.ja) ? m.ja : (m.zh || m.ja || "")),
  }));

  chatErrorNote = "";
  let userBubblePushed = false;
  if (cleanTranscript) {
    chatHistory.push({ role: "user", text: cleanTranscript });
    if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
    _saveChatHistory();
    userBubblePushed = true;
  }

  chatInFlight = true;
  voiceChatInFlight = true;
  if (inp) inp.disabled = true;
  if (sendBtn) sendBtn.disabled = true;
  if (voiceCallActive) voiceCallState = "thinking";
  renderChatLog();
  _syncChatStatusBadge();
  _syncVoiceCallUi();

  applyExpressionObj(pickExpressionForMood("curious"), false);
  if (dotEl) dotEl.classList.add("thinking");

  const voiceCtrl = new AbortController();
  if (voiceChatAbortCtrl) {
    try { voiceChatAbortCtrl.abort(); } catch { }
  }
  voiceChatAbortCtrl = voiceCtrl;

  try {
    const fd = new FormData();
    if (audioBlob) {
      const ext = audioMime.includes("ogg") ? "ogg" : (audioMime.includes("mp4") ? "mp4" : "webm");
      fd.append("audio", audioBlob, `voice.${ext}`);
    } else if (cleanTranscript) {
      fd.append("transcript", cleanTranscript);
    }
    fd.append("history", JSON.stringify(prevTurns));
    fd.append("lang", voiceLang === "ja" ? "ja" : "zh");
    fd.append("web_search", chatWebSearch ? "true" : "false");
    fd.append("detail_mode", chatDetailMode);

    const resp = await fetch("/api/rinne/voice-chat", {
      method: "POST",
      body: fd,
      signal: voiceCtrl.signal,
    });
    const data = await resp.json().catch(() => ({}));
    if (voiceCtrl.signal.aborted) return;

    if (data && data.empty_speech) {
      if (dotEl) dotEl.classList.remove("thinking");
      if (voiceCallActive && myCallTok === voiceCallToken) {
        voiceCallConsecErrors = 0;
        _setVoiceCallSub("没太听清，再说一次吧", 2400);
        _scheduleVoiceCallResume(750);
      } else if (typeof window.toast === "function") {
        window.toast("没听清你说的话，再试一次吧");
      }
      return;
    }

    if (!resp.ok || !data || !data.ok || !data.reply) {
      const detail = resp.status === 404
        ? "语音对话接口未加载（HTTP 404），请重启 GameChronicle 后台服务后重试"
        : ((data && data.detail) ? String(data.detail) : `凛音暂时没能连通语音对话（HTTP ${resp.status}）`);
      const isEmptySpeech = (
        resp.status === 400
        && /没听清|未检测到|空白|太短|无语音|没有听到|没有收到语音|empty/i.test(detail)
        && !/API Key|密钥|未配置|Gemini|Whisper/i.test(detail)
      );
      if (isEmptySpeech) {
        if (dotEl) dotEl.classList.remove("thinking");
        if (voiceCallActive && myCallTok === voiceCallToken) {
          voiceCallConsecErrors = 0;
          _setVoiceCallSub("没太听清，再说一次吧", 2400);
          _scheduleVoiceCallResume(750);
        } else if (typeof window.toast === "function") {
          window.toast("没听清你说的话，再试一次吧");
        }
        return;
      }
      throw new Error(detail);
    }

    voiceCallConsecErrors = 0;
    if (typeof data.realtime_voice_ready === "boolean") {
      lastRealtimeVoiceReady = data.realtime_voice_ready;
    }
    if (data.asr_route && voiceChatStatus) {
      voiceChatStatus.active_route = String(data.asr_route);
    }

    const recognizedText = String(data.transcript || cleanTranscript || "").trim();
    if (!userBubblePushed) {
      chatHistory.push({ role: "user", text: recognizedText || "🎙️（语音消息）" });
    }

    const r = data.reply;
    if (r.model) chatModelName = String(r.model);
    if (r.provider) chatProviderName = String(r.provider);
    _syncChatModelBtn();

    const replyObj = {
      id: r.id || `vchat_${Date.now()}`,
      role: "rinne",
      zh: r.zh || r.ja || "",
      ja: r.ja || r.zh || "",
      mood: r.mood || "warm",
      is_chat: true,
      grounding_sources: Array.isArray(r.grounding_sources) ? r.grounding_sources.slice(0, 6) : [],
    };

    const shouldSpeakChat = voiceEnabled && (voiceMode === "realtime" || voicePreset !== "rinne_cool_muse_clone");
    const dockIsOpen = Boolean(dockEl && dockEl.classList.contains("open") && rinneEnabled);

    if (shouldSpeakChat && dockIsOpen) {
      let chatCommitted = false;
      const commitReply = (revealSub) => {
        if (chatCommitted || myChatEpoch !== chatSessionEpoch) return;
        chatCommitted = true;
        chatHistory.push(replyObj);
        if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
        _saveChatHistory();
        renderChatLog();
        if (revealSub && dockEl && dockEl.classList.contains("open") && rinneEnabled) {
          lastTouchDialogueAt = performance.now();
          applyExpressionObj(pickExpressionForMood(replyObj.mood), true);
          showSubtitle(replyObj);
        }
      };
      // Show recognized user transcript immediately, hold Rinne's text & subtitle until audio is ready to play!
      if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
      _saveChatHistory();
      chatInFlight = false;
      voiceChatInFlight = false;
      if (speechEl) {
        clearTimeout(speechTimer);
        speechTimer = 0;
        speechEl.classList.remove("show");
      }
      _recordRinneInteraction("");
      speakLineVoice(replyObj, "", false, false, {
        realtimeChat: true,
        onReveal: () => commitReply(true),
        onCancel: (reason) => {
          if (reason !== "cleared") commitReply(reason === "muted");
        },
      });
      renderChatLog();
      _syncChatStatusBadge();
    } else {
      chatInFlight = false;
      voiceChatInFlight = false;
      if (myChatEpoch !== chatSessionEpoch) return;
      chatHistory.push(replyObj);
      if (chatHistory.length > 24) chatHistory = chatHistory.slice(-24);
      _saveChatHistory();
      renderChatLog();

      if (!dockIsOpen) {
        if (dotEl) dotEl.classList.remove("thinking");
        return;
      }

      lastTouchDialogueAt = performance.now();
      applyExpressionObj(pickExpressionForMood(replyObj.mood), true);
      showSubtitle(replyObj);
      _recordRinneInteraction("");
      if (dotEl) dotEl.classList.remove("thinking");
      if (voiceCallActive && myCallTok === voiceCallToken) {
        _scheduleVoiceCallResume(600);
      }
    }
  } catch (err) {
    chatInFlight = false;
    voiceChatInFlight = false;
    if (voiceCtrl.signal.aborted || (err && err.name === "AbortError")) {
      if (dotEl) dotEl.classList.remove("thinking");
      return;
    }
    chatErrorNote = (err && err.message) ? err.message : "语音对话请求失败，请检查设置与网络";
    if (dotEl) dotEl.classList.remove("thinking");
    applyExpressionObj(pickExpressionForMood("pout"), false);
    renderChatLog();
    if (chatMinimal && !voiceCallActive && typeof window.toast === "function") window.toast(chatErrorNote, true);

    if (voiceCallActive && myCallTok === voiceCallToken) {
      voiceCallConsecErrors += 1;
      if (/API Key|密钥|未配置|401|403|404|未加载/i.test(chatErrorNote) || voiceCallConsecErrors >= 2) {
        const errMsg = chatErrorNote;
        stopVoiceConversation("error");
        if (typeof window.toast === "function") window.toast(errMsg, true);
      } else {
        _setVoiceCallSub("刚刚没连上，继续听你说…", 2600);
        _scheduleVoiceCallResume(1350);
      }
    }
  } finally {
    if (voiceChatAbortCtrl === voiceCtrl) voiceChatAbortCtrl = null;
    chatInFlight = false;
    voiceChatInFlight = false;
    if (inp) inp.disabled = false;
    if (sendBtn) sendBtn.disabled = false;
    _syncChatStatusBadge();
    _syncVoiceCallUi();
  }
}

function ensureDockDom() {
  if (dockEl) return;
  _loadChatHistory();
  dockEl = document.createElement("aside");
  dockEl.id = "gcSecret3DDock";
  dockEl.className = "s3d-dock";
  dockEl.setAttribute("aria-label", "凛音");
  dockEl.innerHTML = `
    <div class="s3d-head" id="s3dDragHead" title="按住顶部拖动位置">
      <div class="s3d-title-wrap">
        <span class="s3d-dot" id="s3dDot"></span>
        <span class="s3d-title" id="s3dTitle">凛音</span>
        <span class="s3d-speech-eq" id="s3dSpeechEq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
      </div>
      <div class="s3d-head-ops">
        <button type="button" class="s3d-ico active" id="s3dBtnVoice" title="关闭语音">🔊</button>
        <button type="button" class="s3d-ico" id="s3dBtnLang" title="切换配音语言（普通话 / 日语）">中</button>
        <button type="button" class="s3d-ico" id="s3dBtnChat" title="和凛音实时聊天（AI 作答 + 实时语音）">💬</button>
        <button type="button" class="s3d-ico" id="s3dBtnVoiceCall" title="开启实时语音通话（免按键连续对话）">🎙️</button>
        <button type="button" class="s3d-ico" id="s3dBtnSize" title="切换窗口尺寸">⤢</button>
        <button type="button" class="s3d-ico" id="s3dBtnWidget" title="无框透明挂件模式">🪟</button>
        <button type="button" class="s3d-ico" id="s3dBtnSettings" title="语音包、AI 灵感与外观设置">⚙</button>
        <button type="button" class="s3d-ico" id="s3dBtnClose" title="收起">✕</button>
      </div>
    </div>
    <div class="s3d-stage" id="s3dStage">
      <div class="s3d-emote" id="s3dEmote"></div>
      <div class="s3d-fx-layer" id="s3dFxLayer"></div>
      <div class="s3d-speech" id="s3dSpeech"></div>
      <div class="s3d-loading" id="s3dLoading">正在加载...</div>
    </div>
    <div class="s3d-chat-dock" id="s3dChatDock">
      <div class="s3d-chat-head">
        <div class="s3d-chat-head-left">
          <span class="s3d-chat-title">💬 雪窗对话</span>
          <span class="s3d-chat-status" id="s3dChatStatus">实时语音</span>
        </div>
        <div class="s3d-chat-head-right">
          <button type="button" class="s3d-chat-call-btn" id="s3dChatCallBtn" title="开启免按键连续语音通话">📞 通话</button>
          <button type="button" class="s3d-chat-web-btn active" id="s3dChatWebBtn" title="实时联网搜索：已开启（全模型支持，点击关闭）">🌐</button>
          <button type="button" class="s3d-chat-depth-btn" id="s3dChatDepthBtn" title="当前：自适应篇幅（闲聊轻快、问答详实，点击切换详聊）">自适应</button>
          <button type="button" class="s3d-chat-model-btn" id="s3dChatModelBtn" title="点击前往「设置与 AI」单独设置实时聊天模型">⚙ 配置模型</button>
          <button type="button" class="s3d-chat-min-btn" id="s3dChatMinimalBtn" title="切换极简单行模式（鼠标移开几秒自动隐藏，提升沉浸感）">极简</button>
          <button type="button" class="s3d-chat-clear" id="s3dChatClear" title="清空当前会话记录">清空</button>
        </div>
      </div>
      <div class="s3d-voice-bar" id="s3dVoiceCallBar">
        <div class="s3d-voice-bar-main">
          <div class="s3d-voice-wave" id="s3dVoiceWave" aria-hidden="true">
            <span></span><span></span><span></span><span></span><span></span>
          </div>
          <div class="s3d-voice-bar-info">
            <span class="s3d-voice-bar-status" id="s3dVoiceCallStatus">正在听你说…</span>
            <span class="s3d-voice-bar-sub" id="s3dVoiceCallSub"></span>
          </div>
          <div class="s3d-voice-bar-ops">
            <button type="button" class="s3d-voice-act-btn interrupt" id="s3dVoiceCallInterrupt" style="display:none" title="立刻打断凛音并继续说话">✋ 打断</button>
            <button type="button" class="s3d-voice-act-btn hangup" id="s3dVoiceCallHangup" title="挂断语音通话并释放麦克风">挂断</button>
          </div>
        </div>
        <div class="s3d-voice-bar-hint" id="s3dVoiceCallHint" style="display:none">
          <span>当前为省电模式（文字回复）</span>
          <button type="button" class="s3d-voice-hint-btn" id="s3dVoiceEnableRealtime">开启实时开口</button>
        </div>
      </div>
      <div class="s3d-chat-log" id="s3dChatLog"></div>
      <form class="s3d-chat-form" id="s3dChatForm">
        <button type="button" class="s3d-chat-mic" id="s3dChatMicBtn" title="按住说话，松开发送（移开取消）">🎙️</button>
        <button type="button" class="s3d-chat-mini-btn call" id="s3dChatMiniCallBtn" title="开启免按键连续语音通话">📞</button>
        <button type="button" class="s3d-chat-mini-btn interrupt" id="s3dChatMiniIntBtn" title="立刻打断凛音并继续说话">✋</button>
        <input type="text" class="s3d-chat-input" id="s3dChatInput" maxlength="280" placeholder="对凛音说点什么… (Enter 发送)" autocomplete="off" />
        <button type="submit" class="s3d-chat-send" id="s3dChatSend">发送</button>
        <button type="button" class="s3d-chat-mini-btn" id="s3dChatExpandBtn" title="展开完整对话记录与设置">▤</button>
        <button type="button" class="s3d-chat-mini-btn" id="s3dChatFoldBtn" title="手动折叠隐藏对话栏">▾</button>
      </form>
    </div>
    <button type="button" class="s3d-chat-peek" id="s3dChatPeekBtn" title="展开极简对话栏">
      <span class="s3d-chat-peek-dot"></span>
      <span id="s3dChatPeekText">对话 ▲</span>
    </button>
    <div class="s3d-drawer" id="s3dDrawer">
      <div class="s3d-set-row">
        <div class="s3d-set-label">
          <span class="s3d-set-title">✨ AI 智能闲聊</span>
          <span class="s3d-set-desc" id="s3dAiHint">结合你的游戏库，主动聊游戏与推荐作品</span>
        </div>
        <button type="button" class="s3d-switch" id="s3dSwitchAi" role="switch" aria-checked="false"></button>
      </div>
      <div class="s3d-divider"></div>
      <div class="s3d-vp-panel" id="s3dVoicePackPanel"></div>
      <div class="s3d-divider"></div>
      <div class="s3d-set-row">
        <span class="s3d-set-title">外观形象</span>
        <button type="button" class="s3d-ico active" id="s3dUploadBtn">+ 导入模型</button>
      </div>
      <input type="file" id="s3dFileInput" accept=".vrm,.glb" style="display:none" />
      <div id="s3dModelsList" style="display:flex;flex-direction:column;gap:5px;flex-shrink:0"></div>
    </div>
  `;
  document.body.appendChild(dockEl);

  stageEl = document.getElementById("s3dStage");
  speechEl = document.getElementById("s3dSpeech");
  emoteEl = document.getElementById("s3dEmote");
  fxLayerEl = document.getElementById("s3dFxLayer");
  loadingEl = document.getElementById("s3dLoading");
  dotEl = document.getElementById("s3dDot");
  speechEqEl = document.getElementById("s3dSpeechEq");
  speechEqBars = speechEqEl ? Array.from(speechEqEl.children) : [];

  // Restore size & widget mode BEFORE clamping saved coordinates so large mode never clips off-screen!
  try {
    if (localStorage.getItem(S3D_LARGE_KEY) === "1") {
      isLarge = true;
      dockEl.classList.add("large");
      document.getElementById("s3dBtnSize")?.classList.add("active");
    }
    if (localStorage.getItem(S3D_WIDGET_KEY) === "1") {
      isWidgetMode = true;
      dockEl.classList.add("widget-mode");
      document.getElementById("s3dBtnWidget")?.classList.add("active");
    }
    chatMinimal = localStorage.getItem(S3D_CHAT_MINIMAL_KEY) === "1";
    const savedDetail = localStorage.getItem(S3D_CHAT_DETAIL_KEY) || "auto";
    chatDetailMode = (savedDetail === "detailed" || savedDetail === "brief") ? savedDetail : "auto";
    _syncChatDepthBtn();
    const p = JSON.parse(localStorage.getItem(S3D_POS_KEY) || "null");
    if (p && typeof p.left === "number" && typeof p.top === "number") {
      const dockEstW = isLarge ? 428 : 344;
      dockEl.style.right = "auto";
      dockEl.style.bottom = "auto";
      dockEl.style.left = `${Math.max(12, Math.min(window.innerWidth - dockEstW, p.left))}px`;
      dockEl.style.top = `${Math.max(12, Math.min(window.innerHeight - 200, p.top))}px`;
    }
  } catch { }

  // Dragging (left-button only, cached dimensions -> ZERO per-pointermove synchronous reflow!)
  const head = document.getElementById("s3dDragHead");
  let dragging = false, dx = 0, dy = 0, dragDockW = 336, dragPid = null;
  head.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.target.closest("button")) return;
    dragging = true;
    isDockDragging = true;
    dragPid = e.pointerId;
    dockEl.classList.add("dragging");
    const r = dockEl.getBoundingClientRect();
    dragDockW = r.width || (isLarge ? 420 : 336);
    dx = e.clientX - r.left;
    dy = e.clientY - r.top;
    try { head.setPointerCapture(e.pointerId); } catch { }
  });
  head.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const nx = Math.max(8, Math.min(window.innerWidth - dragDockW - 8, e.clientX - dx));
    const ny = Math.max(8, Math.min(window.innerHeight - 80, e.clientY - dy));
    dockEl.style.right = "auto";
    dockEl.style.bottom = "auto";
    dockEl.style.left = `${nx}px`;
    dockEl.style.top = `${ny}px`;
  });
  const endDockDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    isDockDragging = false;
    dockEl.classList.remove("dragging");
    const pid = (e && e.pointerId != null) ? e.pointerId : dragPid;
    dragPid = null;
    if (pid != null) {
      try { if (head.hasPointerCapture(pid)) head.releasePointerCapture(pid); } catch { }
    }
    const r = dockEl.getBoundingClientRect();
    try { localStorage.setItem(S3D_POS_KEY, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) })); } catch { }
    refreshStageRect();
  };
  head.addEventListener("pointerup", endDockDrag);
  head.addEventListener("pointercancel", endDockDrag);
  head.addEventListener("lostpointercapture", endDockDrag);

  window.addEventListener("pointermove", (e) => {
    if (isDockDragging || document.hidden || !dockEl || !dockEl.classList.contains("open") || !stageEl) return;
    const r = cachedStageRect || refreshStageRect();
    if (!r) return;
    const cx = r.left + r.width * 0.48;
    const cy = r.top + r.height * 0.40;
    pointerNdc.x = Math.tanh((e.clientX - cx) / Math.max(220, cachedWinW * 0.34));
    pointerNdc.y = Math.tanh(-(e.clientY - cy) / Math.max(200, cachedWinH * 0.34));
    _markRinneActive(1800);
  }, { passive: true });

  stageEl.addEventListener("pointerenter", () => { refreshStageRect(); }, { passive: true });
  stageEl.addEventListener("pointerdown", handleStagePointerDown);
  stageEl.addEventListener("pointermove", handleStagePointerMove, { passive: true });
  stageEl.addEventListener("pointerup", endStagePointer);
  stageEl.addEventListener("pointercancel", endStagePointer);
  stageEl.addEventListener("lostpointercapture", endStagePointer);
  stageEl.addEventListener("pointerleave", (e) => {
    hoverZone = "";
    prevHoverZone = "";
    vrmPointerHovering = false;
    live2dPointerTex.active = false;
    endStagePointer(e);
    stageEl.classList.remove("zone-headpat", "zone-delicate", "petting");
  });
  stageEl.addEventListener("click", handleStageClick);

  if (typeof ResizeObserver === "function" && !stageResizeObs) {
    stageResizeObs = new ResizeObserver(() => {
      if (!dockEl || !dockEl.classList.contains("open") || stageResizeRaf) return;
      stageResizeRaf = requestAnimationFrame(() => {
        stageResizeRaf = 0;
        resizeRenderer();
      });
    });
    stageResizeObs.observe(stageEl);
  }

  document.getElementById("s3dBtnVoice").addEventListener("click", () => {
    voiceEnabled = !voiceEnabled;
    if (!voiceEnabled) stopCurrentVoice(true, "muted");
    syncTopBarControls();
    _syncChatStatusBadge();
    renderVoicePackPanel();
    if (!voiceEnabled && voiceCallActive && !chatInFlight && !voiceChatInFlight) {
      _enterVoiceCallListening();
    } else {
      _syncVoiceCallUi();
    }
    persistRinneSetting({ voice_enabled: voiceEnabled }).then(() => {
      if (!voiceEnabled && isDrawerOpen) {
        setTimeout(() => {
          if (isDrawerOpen && dockEl && dockEl.classList.contains("open")) loadVoicePresetsList();
        }, 900);
      }
    });
  });

  document.getElementById("s3dBtnLang").addEventListener("click", () => {
    voiceLang = voiceLang === "ja" ? "zh" : "ja";
    bakedDynamicPool = [];
    syncTopBarControls();
    persistRinneSetting({ voice_lang: voiceLang });
    refreshBakedDynamicPool();
    if (isChatOpen) renderChatLog();
    const greet = voiceLang === "ja"
      ? { zh: "好呀，接下来就用日语陪你聊吧。", ja: "うん、ここからは日本語でお話ししようね。", mood: "warm" }
      : { zh: "切回普通话了，这样听起来还习惯吗？", ja: "中国語に戻したよ、こっちのほうが馴染むかな？", mood: "warm" };
    triggerDialogue(greet);
    if (voiceCallActive && !voiceEnabled && _getVoiceChatRoute() === "browser_speech" && !chatInFlight && !voiceChatInFlight) {
      _enterVoiceCallListening();
    }
  });

  dockEl.addEventListener("pointerenter", () => {
    dockPointerInside = true;
    _cancelMinimalChatAutoHide();
    if (isChatOpen && chatMinimal && chatAutoHidden && !chatManualFolded) {
      chatAutoHidden = false;
      _syncChatMinimalUi();
    }
  });
  dockEl.addEventListener("pointerleave", () => {
    dockPointerInside = false;
    if (isChatOpen && chatMinimal && !chatManualFolded && !chatAutoHidden) {
      _scheduleMinimalChatAutoHide(3500);
    }
  });

  document.getElementById("s3dBtnChat").addEventListener("click", () => {
    if (isChatOpen && chatMinimal && (chatManualFolded || chatAutoHidden)) {
      revealMinimalChat(true);
      return;
    }
    setChatDockOpen(!isChatOpen);
  });

  const toggleVoiceCall = () => {
    if (voiceCallActive) {
      stopVoiceConversation("user_hangup");
    } else {
      if (!isChatOpen) setChatDockOpen(true);
      else if (chatMinimal && (chatManualFolded || chatAutoHidden)) revealMinimalChat(false);
      startVoiceCall();
    }
  };
  document.getElementById("s3dBtnVoiceCall").addEventListener("click", toggleVoiceCall);
  document.getElementById("s3dChatCallBtn").addEventListener("click", toggleVoiceCall);
  document.getElementById("s3dChatMiniCallBtn").addEventListener("click", toggleVoiceCall);
  document.getElementById("s3dVoiceCallHangup").addEventListener("click", () => {
    stopVoiceConversation("user_hangup");
  });
  document.getElementById("s3dVoiceCallInterrupt").addEventListener("click", () => {
    interruptVoiceCall();
  });
  document.getElementById("s3dChatMiniIntBtn").addEventListener("click", () => {
    interruptVoiceCall();
  });
  document.getElementById("s3dChatMinimalBtn").addEventListener("click", () => {
    setChatMinimalMode(true, { focusInput: false });
  });
  document.getElementById("s3dChatExpandBtn").addEventListener("click", () => {
    setChatMinimalMode(false, { focusInput: true });
  });
  document.getElementById("s3dChatFoldBtn").addEventListener("click", () => {
    foldMinimalChatManually();
  });
  document.getElementById("s3dChatPeekBtn").addEventListener("click", () => {
    revealMinimalChat(!voiceCallActive);
  });
  document.getElementById("s3dVoiceEnableRealtime").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await persistRinneSetting({ voice_mode: "realtime" });
      if (!res.ok) throw new Error((res.data && res.data.detail) || "切换模式失败");
      voiceMode = "realtime";
      if (voicePresetsMeta && voicePresetsMeta.voice_pack) {
        voicePresetsMeta.voice_pack.voice_mode = "realtime";
        renderVoicePackPanel();
      }
      fetch("/api/rinne/voice-pack/warmup?force=true", { method: "POST" }).catch(() => { });
      _syncVoiceCallUi();
      _syncChatStatusBadge();
      if (typeof window.toast === "function") {
        window.toast("已开启「实时开口」：接下来凛音会直接开口回你啦");
      }
    } catch (err) {
      if (typeof window.toast === "function") window.toast((err && err.message) || "开启实时开口失败", true);
    } finally {
      btn.disabled = false;
    }
  });

  const micBtn = document.getElementById("s3dChatMicBtn");
  micBtn.addEventListener("pointerdown", _beginPttRecording);
  micBtn.addEventListener("pointermove", _movePttRecording);
  micBtn.addEventListener("pointerup", (e) => _endPttRecording(e, false));
  micBtn.addEventListener("pointercancel", (e) => _endPttRecording(e, true));
  micBtn.addEventListener("lostpointercapture", () => {
    if (pttActive) _endPttRecording(null, true);
  });
  micBtn.addEventListener("contextmenu", (e) => e.preventDefault());

  document.getElementById("s3dChatWebBtn").addEventListener("click", async () => {
    const prev = chatWebSearch;
    const desired = !prev;
    chatWebSearch = desired;
    _syncChatWebBtn();
    const res = await persistRinneSetting({ chat_web_search: desired });
    if (!res.ok) {
      chatWebSearch = prev;
      _syncChatWebBtn();
      if (typeof window.toast === "function") window.toast("切换联网搜索失败，请稍后重试", true);
      return;
    }
    const effective = (res.data && typeof res.data.chat_web_search === "boolean") ? res.data.chat_web_search : desired;
    chatWebSearch = effective;
    _syncChatWebBtn();
    if (typeof window.toast === "function") {
      if (desired && !effective) {
        window.toast("全局「AI 联网搜索」未开启，请先在「设置与 AI」中打开全局联网开关", true);
      } else {
        window.toast(effective ? "凛音实时对话已开启联网搜索" : "凛音实时对话已关闭联网搜索");
      }
    }
  });

  const depthBtn = document.getElementById("s3dChatDepthBtn");
  if (depthBtn) {
    depthBtn.addEventListener("click", () => {
      chatDetailMode = chatDetailMode === "auto" ? "detailed" : (chatDetailMode === "detailed" ? "brief" : "auto");
      try { localStorage.setItem(S3D_CHAT_DETAIL_KEY, chatDetailMode); } catch { }
      _syncChatDepthBtn();
      if (typeof window.toast === "function") {
        const msg = chatDetailMode === "detailed"
          ? "已切至「详聊模式」：凛音会充分展开讲透细节与建议"
          : (chatDetailMode === "brief"
            ? "已切至「简聊模式」：2~3 句轻快短句，回复更快"
            : "已切至「自适应模式」：闲聊轻快、问答自动展开");
        window.toast(msg);
      }
    });
  }

  document.getElementById("s3dChatModelBtn").addEventListener("click", () => {
    if (typeof window.openRinneChatModelSettings === "function") {
      window.openRinneChatModelSettings();
    }
  });

  document.getElementById("s3dChatClear").addEventListener("click", () => {
    if (chatInFlight || voiceChatInFlight) return;
    chatSessionEpoch += 1;
    pendingVoiceCancelReveal = null;
    stopCurrentVoice(true, "cleared");
    chatHistory = [];
    chatErrorNote = "";
    _saveChatHistory();
    renderChatLog();
    _syncChatStatusBadge();
    const inp = document.getElementById("s3dChatInput");
    if (inp) inp.focus();
  });

  document.getElementById("s3dChatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("s3dChatInput");
    if (inp) sendRinneChatMessage(inp.value);
  });

  const chatInpEl = document.getElementById("s3dChatInput");
  chatInpEl.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.target.blur();
      if (chatMinimal && !e.target.value.trim()) {
        foldMinimalChatManually();
      }
    }
  });
  chatInpEl.addEventListener("focus", () => {
    _cancelMinimalChatAutoHide();
    if (isChatOpen && chatMinimal && (chatAutoHidden || chatManualFolded)) {
      chatAutoHidden = false;
      chatManualFolded = false;
      _syncChatMinimalUi();
    }
  });
  chatInpEl.addEventListener("blur", () => {
    if (isChatOpen && chatMinimal && !chatManualFolded && !dockPointerInside) {
      _scheduleMinimalChatAutoHide(3500);
    }
  });

  document.getElementById("s3dBtnSize").addEventListener("click", (e) => {
    isLarge = !isLarge;
    dockEl.classList.toggle("large", isLarge);
    e.currentTarget.classList.toggle("active", isLarge);
    _saveOpenPrefs();
    requestAnimationFrame(() => {
      clampDockToViewport();
      resizeRenderer();
    });
  });

  document.getElementById("s3dBtnWidget").addEventListener("click", (e) => {
    isWidgetMode = !isWidgetMode;
    dockEl.classList.toggle("widget-mode", isWidgetMode);
    e.currentTarget.classList.toggle("active", isWidgetMode);
    _saveOpenPrefs();
    requestAnimationFrame(refreshStageRect);
  });

  document.getElementById("s3dBtnSettings").addEventListener("click", (e) => {
    isDrawerOpen = !isDrawerOpen;
    if (isDrawerOpen && isChatOpen) setChatDockOpen(false);
    document.getElementById("s3dDrawer").classList.toggle("open", isDrawerOpen);
    dockEl.classList.toggle("drawer-open", isDrawerOpen);
    e.currentTarget.classList.toggle("active", isDrawerOpen);
    if (isDrawerOpen) {
      refreshModelsList(false);
      loadVoicePresetsList();
      refreshVoiceChatStatus(true);
      requestAnimationFrame(clampDockToViewport);
    } else {
      requestAnimationFrame(refreshStageRect);
    }
  });

  document.getElementById("s3dSwitchAi").addEventListener("click", async () => {
    const prev = aiMode;
    aiMode = !prev;
    syncTopBarControls();
    const res = await persistRinneSetting({ ai_mode: aiMode });
    if (!res.ok) {
      aiMode = prev;
      syncTopBarControls();
      if (typeof window.toast === "function") window.toast("保存 AI 灵感模式状态失败", true);
      return;
    }
    if (aiMode) prefetchSilentAiLines();
    else aiLineQueue = [];
  });

  document.getElementById("s3dBtnClose").addEventListener("click", () => {
    window.closeSecret3DCompanion();
  });

  const fileInp = document.getElementById("s3dFileInput");
  document.getElementById("s3dUploadBtn").addEventListener("click", () => {
    fileInp.value = "";
    fileInp.click();
  });
  fileInp.addEventListener("change", () => {
    const f = fileInp.files && fileInp.files[0];
    if (f) uploadLocalModel(f);
  });

  window.addEventListener("resize", () => {
    if (dockEl && dockEl.classList.contains("open")) {
      clampDockToViewport();
      resizeRenderer();
    } else {
      cachedStageRect = null;
    }
  });

  window.addEventListener("blur", () => {
    endDockDrag();
    endStagePointer();
    if (pttActive) _endPttRecording(null, true);
  });

  window.addEventListener("pagehide", () => {
    stopVoiceConversation("pagehide");
    clearInterval(asrInstallWatchTimer);
    asrInstallWatchTimer = 0;
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pttActive) {
      _endPttRecording(null, true);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopVoiceConversation("hidden");
      stopLoop();
      if (audioCtx && audioCtx.state === "running") {
        try { audioCtx.suspend(); } catch { }
      }
      endDockDrag();
      endStagePointer();
      hoverZone = "";
      prevHoverZone = "";
      isPetting = false;
      petHighlightTimer = 0;
      if (stageEl) stageEl.classList.remove("zone-headpat", "zone-delicate", "petting");
    } else if (dockEl && dockEl.classList.contains("open")) {
      refreshStageRect();
      startLoop();
    }
  });

  syncTopBarControls();
}

window.openSecret3DCompanion = async (greeting = "", opts = {}) => {
  if (!opts.forceOpen && personaHydrated && (!rinneUnlocked || !rinneEnabled)) {
    if (typeof window.toast === "function" && rinneUnlocked && !rinneEnabled) {
      window.toast("雪窗伙伴当前已在设置中关闭，可前往「设置与 AI」重新启用");
    }
    return;
  }
  ensureDockDom();
  const wasOpen = dockEl.classList.contains("open");
  dockEl.classList.add("open");
  _saveOpenPrefs();
  _syncGlobalEntryVisibility();
  clampDockToViewport();
  if (!isInitialized) {
    setLoading(true, "正在唤醒雪窗引擎...");
    await initThreeStage();
    setLoading(false);
    refreshStageRect();
    const tasks = [];
    if (isInitialized) tasks.push(refreshModelsList(true));
    if (!opts.skipPersonaReload) tasks.push(ensurePersonaDataLoaded());
    if (tasks.length) await Promise.all(tasks);
  } else {
    resizeRenderer();
    startLoop();
    if (!opts.skipPersonaReload) await ensurePersonaDataLoaded();
  }
  if (!dockEl || !dockEl.classList.contains("open") || (!opts.forceOpen && (!rinneUnlocked || !rinneEnabled))) {
    if (dockEl && dockEl.classList.contains("open") && (!rinneUnlocked || !rinneEnabled)) {
      window.closeSecret3DCompanion();
    }
    return;
  }
  if (voiceMode === "realtime" && voiceEnabled && voicePreset === "rinne_cool_muse_clone") {
    fetch("/api/rinne/voice-pack/warmup", { method: "POST" }).catch(() => { });
  }
  if (!wasOpen && !opts.silentGreeting) {
    const line = greeting ? { zh: greeting, ja: greeting, mood: "warm" } : pickNextLine("");
    triggerDialogue(line, null, !opts.noAudio);
  }
};

window.closeSecret3DCompanion = () => {
  stopVoiceConversation("close");
  _cancelMinimalChatAutoHide();
  clearTimeout(aiPrefetchTimer);
  aiPrefetchTimer = 0;
  clearTimeout(chatResizeTimer);
  chatResizeTimer = 0;
  if (stageResizeRaf) {
    cancelAnimationFrame(stageResizeRaf);
    stageResizeRaf = 0;
  }
  chatAutoHidden = false;
  chatManualFolded = false;
  dockPointerInside = false;
  if (chatAbortCtrl) {
    try { chatAbortCtrl.abort(); } catch { }
    chatAbortCtrl = null;
  }
  clearTimeout(speechTimer);
  speechTimer = 0;
  clearTimeout(emoteTimer);
  emoteTimer = 0;
  if (speechEl) speechEl.classList.remove("show");
  if (emoteEl) emoteEl.classList.remove("show");
  endStagePointer();
  _resetDragHold();
  stopCurrentVoice(true);
  if (audioCtx && audioCtx.state === "running") {
    try { audioCtx.suspend(); } catch { }
  }
  stopLoop();
  cachedStageRect = null;
  hoverZone = "";
  prevHoverZone = "";
  isPetting = false;
  petHighlightTimer = 0;
  if (stageEl) stageEl.classList.remove("zone-headpat", "zone-delicate", "petting");
  if (dockEl) dockEl.classList.remove("open", "dragging");
  _saveOpenPrefs();
  _syncGlobalEntryVisibility();
};

window.toggleSecret3DCompanion = () => {
  if (!rinneUnlocked) {
    window.unlockAndAwakenRinne();
    return;
  }
  if (!rinneEnabled) {
    if (typeof window.toast === "function") window.toast("雪窗伙伴当前已在设置中关闭，可前往「设置与 AI」重新启用");
    return;
  }
  if (dockEl && dockEl.classList.contains("open")) window.closeSecret3DCompanion();
  else window.openSecret3DCompanion();
};

window.setRinneEnabledFromSettings = (enabled) => {
  rinneEnabled = Boolean(enabled);
  if (window.state && window.state.settings) {
    window.state.settings.rinne_enabled = rinneEnabled;
  }
  _syncGlobalEntryVisibility();
  persistRinneSetting({ enabled: rinneEnabled });
  if (!rinneEnabled) {
    stopVoiceConversation("disabled");
    window.closeSecret3DCompanion();
  }
};

window.gcIsRinneUnlocked = () => Boolean(rinneUnlocked);
window.gcIsRinneAvailable = () => Boolean(personaHydrated && rinneUnlocked && rinneEnabled);

window.gcRinneOnTrackerStatus = (st) => {
  if (st && st.active_game) {
    stopVoiceConversation("game_launch");
  }
  if (!isInitialized) return;
  if (st && st.active_game && !testPoseOverride) {
    stopLoop();
  } else if (dockEl && dockEl.classList.contains("open") && !document.hidden) {
    startLoop();
  }
};

window.gcRinneReact = ({ text = "", mood = "gentle", speak = false } = {}) => {
  if (!text || !rinneUnlocked || !rinneEnabled) return false;
  if (!dockEl || !dockEl.classList.contains("open")) return false;
  try {
    const moodMap = { happy: "warm", sleepy: "sleepy", gentle: "smile", shy: "shy", proud: "laugh" };
    const mappedMood = moodMap[mood] || mood || "warm";
    const lineObj = { zh: String(text), ja: "", mood: mappedMood, id: "" };
    triggerDialogue(lineObj, pickExpressionForMood(mappedMood), Boolean(speak));
    return true;
  } catch {
    return false;
  }
};

window.__rinneDebug = () => ({
  activeMode,
  activeModelName,
  live2dLayers: builtinRig ? 2 : 0,
  bangStrands: spBangMid.map((s) => +s.val.toFixed(3)),
  bodyRot: { x: +spBodyX.val.toFixed(3), y: +spBodyY.val.toFixed(3), z: +spBodyZ.val.toFixed(3) },
  shyHunch: +spShyHunch.val.toFixed(3),
  currFaceKey,
  faceIdxCurr: FACE_KEY_INDEX[currFaceKey] ?? 0,
  handThink: +spHandThink.val.toFixed(3),
  vrmLoaded: Boolean(currentVrm),
  vrmSpringJointCount: currentVrm && currentVrm.springBoneManager && currentVrm.springBoneManager.joints
    ? currentVrm.springBoneManager.joints.size
    : 0,
  vrmHairJointCount: vrmHairJoints.length,
  isWidgetMode,
  expressionCount: RINNE_100_EXPRESSIONS.length,
  lineCount: allLines.length,
  unlocked: rinneUnlocked,
  enabled: rinneEnabled,
  voicePreset,
  voiceEnabled,
  voiceLang,
  voiceCallActive,
  voiceCallState,
  voiceChatRoute: (voiceChatStatus && voiceChatStatus.active_route) || "",
  aiMode,
  hoverZone,
  mouthOpen,
  mouthWide,
  mouthRound,
  bgRotZ: builtinRig ? builtinRig.bgMesh.rotation.z : (vrmBgMesh ? vrmBgMesh.rotation.z : null),
});

window.__rinneTestPose = (opts = null) => {
  testPoseOverride = opts;
  if (opts && opts.face && FACE_KEYS.includes(opts.face)) {
    prevFaceKey = opts.face;
    currFaceKey = opts.face;
    exprCrossfade = 1.0;
  }
  if (opts && typeof opts.vrmHandWave === "number") {
    vrmHandWaveTimer = opts.vrmHandWave;
  }
  if (opts && typeof opts.widgetMode === "boolean" && dockEl) {
    isWidgetMode = opts.widgetMode;
    dockEl.classList.toggle("widget-mode", isWidgetMode);
  }
};

document.addEventListener("DOMContentLoaded", () => {
  // Bind Settings page toggle for Rinne immediately when available
  const chkRinne = document.getElementById("setRinneEnabled");
  if (chkRinne) {
    chkRinne.addEventListener("change", () => {
      window.setRinneEnabledFromSettings(chkRinne.checked);
    });
  }

  // Bootstrap persisted unlock state, Settings toggle visibility, and auto-restore open window on page refresh!
  (async () => {
    await ensurePersonaDataLoaded();
    if (rinneUnlocked && rinneEnabled) {
      try {
        if (localStorage.getItem(S3D_OPEN_KEY) === "1") {
          await window.openSecret3DCompanion("", { silentGreeting: true, noAudio: true, skipPersonaReload: true });
        }
      } catch { }
    }
  })();

  // Secret ritual shortcut: Alt + Shift + 3 (plays full cinematic awakening if not yet unlocked!)
  document.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && (e.code === "Digit3" || e.key === "3" || e.key === "#")) {
      e.preventDefault();
      window.toggleSecret3DCompanion();
    }
  });
});
