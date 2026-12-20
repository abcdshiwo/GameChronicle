/* ============================================================================
   GameChronicle Rhythm DSP Engine (Dual-Mode: Web Worker + Main-Thread Module)
   ----------------------------------------------------------------------------
   High-precision, zero-dependency beatmap analyzer for local & preview audio:
   1. Anti-aliased downsample to 22.05kHz + 1024-pt Radix-2 STFT (256-sample hop)
   2. 28-band Mel-spaced Log-Compressed SuperFlux (vibrato-suppressed onsets)
   3. Multi-window Harmonic-Comb Autocorrelation + Parabolic Sub-Frame Float BPM
   4. Ellis (2007) Dynamic Programming Beat Tracker + 4/4 Downbeat Alignment
   5. Section Energy Curve + Hold/LN Sustain Detection + Pitch-Contour 4K Flow
      + 2-Bar Phrase Fingerprint Memory
   ============================================================================ */
(function (root) {
  "use strict";

  const TARGET_SR = 22050;
  const FFT_SIZE = 1024;
  const HALF_FFT = FFT_SIZE >> 1; // 512
  const HOP = 256;                // ~11.61 ms per frame (86.13 fps)
  const LANES = 4;

  const DIFF_CFG = {
    easy: {
      speed: 270,
      subDiv: 2,         // 1/8 grid
      threshMul: 1.28,
      minGapSec: 0.25,
      laneGapSec: 0.34,
      chordMul: 99,      // no chords on Easy
      allowHold: true,
      holdMinBeats: 1.0,
      targetNpsMin: 1.1,
      targetNpsMax: 2.5,
      quietMul: 1.45,
      chorusMul: 0.90,
    },
    normal: {
      speed: 340,
      subDiv: 4,         // 1/16 grid (selective)
      threshMul: 0.86,
      minGapSec: 0.145,
      laneGapSec: 0.22,
      chordMul: 2.25,
      allowHold: true,
      holdMinBeats: 0.85,
      targetNpsMin: 2.0,
      targetNpsMax: 4.5,
      quietMul: 1.32,
      chorusMul: 0.82,
    },
    hard: {
      speed: 410,
      subDiv: 4,         // full 1/16 + triplet accent
      threshMul: 0.54,
      minGapSec: 0.088,
      laneGapSec: 0.145,
      chordMul: 1.68,
      allowHold: true,
      holdMinBeats: 0.75,
      targetNpsMin: 3.4,
      targetNpsMax: 7.4,
      quietMul: 1.22,
      chorusMul: 0.75,
    },
  };

  /* ---------- Fast Precomputed Radix-2 Cooley-Tukey FFT ---------- */
  const BIT_REV = new Uint16Array(FFT_SIZE);
  const COS_TBL = new Float32Array(HALF_FFT);
  const SIN_TBL = new Float32Array(HALF_FFT);
  const HANN = new Float32Array(FFT_SIZE);
  (function initFftTables() {
    const bits = Math.round(Math.log2(FFT_SIZE));
    for (let i = 0; i < FFT_SIZE; i++) {
      let r = 0, x = i;
      for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      BIT_REV[i] = r;
      HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
    }
    for (let k = 0; k < HALF_FFT; k++) {
      const ang = (-2 * Math.PI * k) / FFT_SIZE;
      COS_TBL[k] = Math.cos(ang);
      SIN_TBL[k] = Math.sin(ang);
    }
  })();

  function fftInPlace(re, im) {
    for (let i = 0; i < FFT_SIZE; i++) {
      const j = BIT_REV[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= FFT_SIZE; len <<= 1) {
      const half = len >> 1;
      const step = FFT_SIZE / len;
      for (let i = 0; i < FFT_SIZE; i += len) {
        for (let k = 0; k < half; k++) {
          const tw = k * step;
          const wr = COS_TBL[tw];
          const wi = SIN_TBL[tw];
          const u = i + k;
          const v = u + half;
          const vr = re[v] * wr - im[v] * wi;
          const vi = re[v] * wi + im[v] * wr;
          re[v] = re[u] - vr;
          im[v] = im[u] - vi;
          re[u] += vr;
          im[u] += vi;
        }
      }
    }
  }

  /* ---------- 28-Band Mel Triangular Filterbank (30Hz - 10kHz) ---------- */
  const NUM_MEL = 28;
  const MEL_BANDS = (function buildMelBank() {
    const hzToMel = (hz) => 2595 * Math.log10(1 + hz / 700);
    const melToHz = (m) => 700 * (Math.pow(10, m / 2595) - 1);
    const mMin = hzToMel(30);
    const mMax = hzToMel(10000);
    const pts = new Float32Array(NUM_MEL + 2);
    for (let i = 0; i < NUM_MEL + 2; i++) {
      const hz = melToHz(mMin + (i / (NUM_MEL + 1)) * (mMax - mMin));
      pts[i] = (hz / (TARGET_SR / 2)) * (HALF_FFT - 1);
    }
    const bands = [];
    for (let b = 0; b < NUM_MEL; b++) {
      const left = Math.max(1, Math.floor(pts[b]));
      const center = Math.max(left + 1, Math.round(pts[b + 1]));
      const right = Math.min(HALF_FFT - 1, Math.max(center + 1, Math.ceil(pts[b + 2])));
      const weights = new Float32Array(right - left + 1);
      let wSum = 0;
      for (let k = left; k <= right; k++) {
        let w = 0;
        if (k <= center) w = (k - left) / Math.max(1, center - left);
        else w = (right - k) / Math.max(1, right - center);
        weights[k - left] = w;
        wSum += w;
      }
      const norm = wSum > 0 ? 1 / wSum : 1;
      for (let i = 0; i < weights.length; i++) weights[i] *= norm;
      const centerHz = (center * TARGET_SR) / FFT_SIZE;
      bands.push({ left, right, weights, centerHz });
    }
    return bands;
  })();

  /* ---------- Anti-Aliased Downsample to 22.05kHz ---------- */
  function downsampleMono(mono, srcSr) {
    if (!srcSr || Math.abs(srcSr - TARGET_SR) < 100) {
      return { samples: mono, sr: srcSr || TARGET_SR };
    }
    const ratio = srcSr / TARGET_SR;
    if (ratio < 1.05) return { samples: mono, sr: srcSr };
    const outLen = Math.floor(mono.length / ratio);
    const out = new Float32Array(outLen);
    // Box-filter anti-aliasing over each output stride (prevents high-freq foldback)
    for (let i = 0; i < outLen; i++) {
      const s0 = i * ratio;
      const s1 = s0 + ratio;
      const i0 = Math.floor(s0);
      const i1 = Math.min(mono.length - 1, Math.ceil(s1));
      let acc = 0, cnt = 0;
      for (let j = i0; j <= i1; j++) { acc += mono[j]; cnt += 1; }
      out[i] = cnt > 0 ? acc / cnt : 0;
    }
    return { samples: out, sr: TARGET_SR };
  }

  /* ---------- Core DSP Analysis Pipeline ---------- */
  function analyzeCore(monoInput, srcSr, duration, diffKey, overrides) {
    const cfg = DIFF_CFG[diffKey] || DIFF_CFG.normal;
    const ov = overrides || {};
    const bpmMul = (ov.bpmMul === 0.5 || ov.bpmMul === 2) ? ov.bpmMul : 1;
    const bpmFine = Number.isFinite(Number(ov.bpmFine)) ? Math.max(-10, Math.min(10, Number(ov.bpmFine))) : 0;
    const phaseShiftSec = (Number.isFinite(Number(ov.phaseShiftMs)) ? Math.max(-500, Math.min(500, Number(ov.phaseShiftMs))) : 0) / 1000;

    const { samples, sr } = downsampleMono(monoInput, srcSr);
    const dur = duration || (samples.length / sr);
    const numFrames = Math.floor((samples.length - FFT_SIZE) / HOP);
    if (numFrames < 24) {
      return {
        notes: [], beats: [], barPhase: 0, bpm: 120, rawBpm: 120,
        speed: cfg.speed, phaseOffset: 0, sections: [], waveformPeaks: [], engine: "dsp_v2",
      };
    }
    const fps = sr / HOP;
    // True STFT Hann-window center mapping eliminates the ~23.2ms left-edge early bias!
    const winCenterSec = HALF_FFT / sr;
    const frameToTime = (f) => (f * HOP) / sr + winCenterSec;
    const timeToFrame = (t) => ((t - winCenterSec) * sr) / HOP;

    // 1. STFT -> 28 Log-Mel Bands + RMS + Melody Spectral Centroid
    const melLog = new Float32Array(numFrames * NUM_MEL);
    const rmsAll = new Float32Array(numFrames);
    const rmsMid = new Float32Array(numFrames);
    const centroid = new Float32Array(numFrames);
    const re = new Float32Array(FFT_SIZE);
    const im = new Float32Array(FFT_SIZE);
    const mag = new Float32Array(HALF_FFT);

    // Melody bins: ~280Hz..2800Hz
    const melBinLo = Math.max(2, Math.floor((280 * FFT_SIZE) / sr));
    const melBinHi = Math.min(HALF_FFT - 1, Math.ceil((2800 * FFT_SIZE) / sr));

    for (let f = 0; f < numFrames; f++) {
      const base = f * HOP;
      let sSq = 0;
      const rmsLo = HALF_FFT - HOP;
      const rmsHi = HALF_FFT + HOP;
      for (let i = 0; i < FFT_SIZE; i++) {
        const v = samples[base + i];
        re[i] = v * HANN[i];
        im[i] = 0;
        if (i >= rmsLo && i < rmsHi) sSq += v * v;
      }
      rmsAll[f] = Math.sqrt(sSq / (rmsHi - rmsLo));
      fftInPlace(re, im);

      for (let k = 1; k < HALF_FFT; k++) {
        mag[k] = Math.hypot(re[k], im[k]);
      }

      // Mel band log-magnitude compression: log(1 + 18 * bandMag)
      const rowOff = f * NUM_MEL;
      for (let b = 0; b < NUM_MEL; b++) {
        const mb = MEL_BANDS[b];
        let acc = 0;
        for (let k = mb.left; k <= mb.right; k++) {
          acc += mag[k] * mb.weights[k - mb.left];
        }
        melLog[rowOff + b] = Math.log1p(18.0 * acc);
      }

      // Melody RMS + Log-Frequency Spectral Centroid (0..1 pitch contour)
      let mPow = 0, wLogFreq = 0, wSum = 0;
      for (let k = melBinLo; k <= melBinHi; k++) {
        const mk = mag[k];
        mPow += mk * mk;
        const w = mk * mk;
        wLogFreq += w * Math.log2(k / melBinLo + 1);
        wSum += w;
      }
      rmsMid[f] = Math.sqrt(mPow / Math.max(1, melBinHi - melBinLo + 1));
      const maxLogSpan = Math.log2(melBinHi / melBinLo + 1);
      centroid[f] = wSum > 1e-8 ? Math.max(0, Math.min(1, (wLogFreq / wSum) / maxLogSpan)) : 0.5;
    }

    // 2. SuperFlux Onset Envelopes (vibrato-suppressed 3-bin max reference, lag mu=2)
    // Band indices: Low (0..4 => ~30..200Hz), Mid (5..17 => ~200..2500Hz), High (18..27 => ~2500..10000Hz)
    const fluxAll = new Float32Array(numFrames);
    const fluxLow = new Float32Array(numFrames);
    const fluxMid = new Float32Array(numFrames);
    const fluxHigh = new Float32Array(numFrames);
    const mu = 2;

    for (let f = mu; f < numFrames; f++) {
      const curRow = f * NUM_MEL;
      const refRow = (f - mu) * NUM_MEL;
      let sL = 0, sM = 0, sH = 0;
      for (let b = 0; b < NUM_MEL; b++) {
        const bPrev = b > 0 ? b - 1 : 0;
        const bNext = b < NUM_MEL - 1 ? b + 1 : NUM_MEL - 1;
        const refMax = Math.max(melLog[refRow + bPrev], melLog[refRow + b], melLog[refRow + bNext]);
        const diff = melLog[curRow + b] - refMax;
        if (diff > 0) {
          if (b <= 4) sL += diff;
          else if (b <= 17) sM += diff;
          else sH += diff;
        }
      }
      fluxLow[f] = sL / 5;
      fluxMid[f] = sM / 13;
      fluxHigh[f] = sH / 10;
      fluxAll[f] = fluxLow[f] * 1.45 + fluxMid[f] * 1.05 + fluxHigh[f] * 0.85;
    }

    // Independent local-mean whitening + robust 95th-percentile normalization per sub-band (Low / Mid / High)
    // Prevents wideband hi-hat/snare noise from drowning out tonal kicks & lead melodies!
    const wWin = Math.max(12, Math.round(fps * 0.36));
    const whitenAndNormBand = (src) => {
      const out = new Float32Array(numFrames);
      const pSum = new Float64Array(numFrames + 1);
      for (let f = 0; f < numFrames; f++) pSum[f + 1] = pSum[f] + src[f];
      const nz = [];
      for (let f = 0; f < numFrames; f++) {
        const s0 = Math.max(0, f - wWin);
        const s1 = Math.min(numFrames, f + wWin + 1);
        const locMean = (pSum[s1] - pSum[s0]) / (s1 - s0);
        const v = Math.max(0, src[f] - locMean * 0.88);
        out[f] = v;
        if (v > 1e-5 && (f & 1) === 0) nz.push(v);
      }
      nz.sort((a, b) => a - b);
      const scale = nz.length ? Math.max(1e-5, nz[Math.floor(nz.length * 0.96)]) : 1;
      const inv = 1 / scale;
      for (let f = 0; f < numFrames; f++) out[f] = Math.min(2.2, out[f] * inv);
      return out;
    };

    const lowN = whitenAndNormBand(fluxLow);
    const midN = whitenAndNormBand(fluxMid);
    const highN = whitenAndNormBand(fluxHigh);

    const whitened = new Float32Array(numFrames);
    let maxWhite = 1e-6;
    for (let f = 0; f < numFrames; f++) {
      // Kick (Low) & Melody/Snare (Mid) carry primary rhythmic authority; Hi-Hat (High) accents offbeats
      const dom = Math.max(lowN[f] * 1.18, midN[f] * 1.0, highN[f] * 0.68);
      const blend = 0.32 * (lowN[f] * 1.1 + midN[f] * 0.95 + highN[f] * 0.55);
      const v = dom + blend;
      whitened[f] = v;
      if (v > maxWhite) maxWhite = v;
    }
    const invW = 1 / maxWhite;
    for (let f = 0; f < numFrames; f++) whitened[f] *= invW;

    // 3. Multi-Window Harmonic-Comb Autocorrelation + Parabolic Sub-Frame Float BPM
    // Pick up to 3 high-energy 20s windows across the whole track (never fooled by silent/free-tempo intros!)
    const segLen = Math.min(numFrames, Math.round(fps * 20));
    const segStep = Math.max(1, Math.floor(segLen / 2));
    const segList = [];
    for (let s0 = 0; s0 + Math.min(segLen, Math.round(fps * 8)) <= numFrames; s0 += segStep) {
      const s1 = Math.min(numFrames, s0 + segLen);
      let eSum = 0;
      for (let f = s0; f < s1; f++) eSum += rmsAll[f] * (0.4 + lowN[f]);
      segList.push({ s0, s1, score: eSum / (s1 - s0) });
      if (s1 >= numFrames) break;
    }
    segList.sort((a, b) => b.score - a.score);
    const topSegs = segList.slice(0, 3);
    if (!topSegs.length) topSegs.push({ s0: 0, s1: numFrames, score: 1 });

    // Beat activation weighted heavily toward normalized percussive kick + balanced multi-band onset
    const beatAct = new Float32Array(numFrames);
    for (let f = 1; f < numFrames - 1; f++) {
      beatAct[f] = whitened[f] + lowN[f] * 0.65;
    }
    // Gentle 3-frame Gaussian smoothing for robust autocorrelation & DP tracking
    const beatActSmooth = new Float32Array(numFrames);
    for (let f = 1; f < numFrames - 1; f++) {
      beatActSmooth[f] = 0.25 * beatAct[f - 1] + 0.5 * beatAct[f] + 0.25 * beatAct[f + 1];
    }

    const minLag = Math.max(12, Math.floor((fps * 60) / 192));
    const maxLag = Math.min(Math.floor(numFrames / 3), Math.ceil((fps * 60) / 68));
    const acf = new Float64Array(maxLag * 2 + 4);
    const acfMax = Math.min(acf.length - 1, Math.floor(numFrames / 2));

    for (let lag = Math.max(6, minLag >> 1); lag <= acfMax; lag++) {
      let acc = 0, normCnt = 0;
      for (const seg of topSegs) {
        const end = seg.s1 - lag;
        if (end <= seg.s0 + 16) continue;
        let s = 0;
        for (let f = seg.s0; f < end; f++) s += beatActSmooth[f] * beatActSmooth[f + lag];
        acc += s / (end - seg.s0);
        normCnt += 1;
      }
      acf[lag] = normCnt > 0 ? acc / normCnt : 0;
    }

    // Harmonic Comb Score + Log-Normal Tempo Prior centered at 124 BPM
    const comb = new Float64Array(maxLag + 2);
    let bestLag = Math.round((fps * 60) / 124);
    let bestScore = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const candBpm = (60 * fps) / lag;
      const halfLag = Math.round(lag / 2);
      const dblLag = lag * 2;
      let val = acf[lag];
      if (dblLag <= acfMax) val += 0.55 * acf[dblLag];
      if (halfLag >= 6 && halfLag <= acfMax) val += 0.24 * acf[halfLag];
      const octDiff = Math.log2(candBpm / 124);
      const prior = Math.exp(-0.5 * (octDiff / 0.58) * (octDiff / 0.58));
      const sc = val * (0.72 + 0.28 * prior);
      comb[lag] = sc;
      if (sc > bestScore) { bestScore = sc; bestLag = lag; }
    }

    // Sub-frame 3-point parabolic interpolation for 0.05-BPM float precision!
    let fracLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const yL = comb[bestLag - 1], yC = comb[bestLag], yR = comb[bestLag + 1];
      const denom = yL - 2 * yC + yR;
      if (Math.abs(denom) > 1e-12) {
        const delta = Math.max(-0.5, Math.min(0.5, 0.5 * (yL - yR) / denom));
        fracLag = bestLag + delta;
      }
    }
    const rawBpm = Number(Math.max(68, Math.min(196, (60 * fps) / fracLag)).toFixed(2));
    const effBpm = Number(Math.max(58, Math.min(240, rawBpm * bpmMul + bpmFine)).toFixed(2));
    const beatPeriodFrames = (fps * 60) / effBpm;
    const beatSec = 60 / effBpm;

    // 4. Ellis (2007) Dynamic Programming Beat Tracker (handles float BPM & subtle tempo drift!)
    const dpScore = new Float64Array(numFrames);
    const dpPrev = new Int32Array(numFrames);
    dpPrev.fill(-1);

    const dMin = Math.max(8, Math.round(beatPeriodFrames * 0.58));
    const dMax = Math.max(dMin + 2, Math.round(beatPeriodFrames * 1.52));
    // Strong tempo-consistency stiffness (tight enough for studio pop/EDM, flexible enough for live rubato)
    const tightness = 6.8;
    const penTable = new Float64Array(dMax + 1);
    for (let d = dMin; d <= dMax; d++) {
      const lr = Math.log(d / beatPeriodFrames);
      penTable[d] = tightness * lr * lr;
    }

    // Normalize beatActSmooth to median-scaled ~[0, 3] range so penalty balance is track-independent
    let actMean = 0;
    for (let f = 0; f < numFrames; f++) actMean += beatActSmooth[f];
    actMean = Math.max(1e-5, actMean / numFrames);
    const actNorm = new Float32Array(numFrames);
    for (let f = 0; f < numFrames; f++) actNorm[f] = Math.min(5.0, beatActSmooth[f] / (actMean * 2.2));

    for (let f = 0; f < numFrames; f++) {
      let bestP = -1;
      let bestPrevVal = 0;
      const startD = Math.min(f, dMax);
      for (let d = dMin; d <= startD; d++) {
        const p = f - d;
        const cand = dpScore[p] - penTable[d];
        if (bestP < 0 || cand > bestPrevVal) {
          bestPrevVal = cand;
          bestP = p;
        }
      }
      dpScore[f] = actNorm[f] + (bestP >= 0 ? bestPrevVal : 0);
      dpPrev[f] = bestP;
    }

    // Backtrack from strongest beat within the final 2 beats of the song
    const tailStart = Math.max(0, numFrames - Math.round(beatPeriodFrames * 2.2));
    let endFrame = numFrames - 1;
    let maxEnd = -1e9;
    for (let f = tailStart; f < numFrames; f++) {
      if (dpScore[f] > maxEnd) { maxEnd = dpScore[f]; endFrame = f; }
    }
    const beatFrames = [];
    for (let cur = endFrame; cur >= 0; cur = dpPrev[cur]) {
      beatFrames.push(cur);
    }
    beatFrames.reverse();

    // Sub-frame parabolic refinement on each DP beat frame + true Hann-window center timestamp
    const refineBeatFrame = (bf) => {
      if (bf <= 1 || bf >= numFrames - 2) return bf;
      const yL = beatActSmooth[bf - 1], yC = beatActSmooth[bf], yR = beatActSmooth[bf + 1];
      if (yC >= yL && yC >= yR) {
        const denom = yL - 2 * yC + yR;
        if (Math.abs(denom) > 1e-9) {
          const delta = Math.max(-0.5, Math.min(0.5, 0.5 * (yL - yR) / denom));
          return bf + delta;
        }
      }
      return bf;
    };

    // Extrapolate backward to cover any quiet intro before first tracked beat, and forward to song end
    const beats = [];
    if (beatFrames.length >= 2) {
      let firstT = frameToTime(refineBeatFrame(beatFrames[0]));
      while (firstT - beatSec > 0.02) { firstT -= beatSec; beats.unshift(firstT); }
      for (const bf of beatFrames) beats.push(frameToTime(refineBeatFrame(bf)));
      let lastT = beats[beats.length - 1];
      while (lastT + beatSec < dur - 0.05) { lastT += beatSec; beats.push(lastT); }
    } else {
      for (let t = beatSec; t < dur - 0.05; t += beatSec) beats.push(t);
    }

    // Apply optional user per-track phase shift
    if (Math.abs(phaseShiftSec) > 1e-4) {
      for (let i = 0; i < beats.length; i++) beats[i] += phaseShiftSec;
    }

    // Refine exact global phaseOffset (first beat >= 0) & detect 4/4 Downbeat Bar Phase (0..3)
    const barScores = [0, 0, 0, 0];
    for (let b = 0; b < beats.length; b++) {
      const fi = Math.round(timeToFrame(beats[b]));
      if (fi < 2 || fi >= numFrames - 2) continue;
      const eKick = Math.max(lowN[fi - 1], lowN[fi], lowN[fi + 1]);
      const eAll = Math.max(whitened[fi - 1], whitened[fi], whitened[fi + 1]);
      barScores[b % 4] += eKick * 1.6 + eAll;
    }
    let barPhase = 0;
    for (let p = 1; p < 4; p++) {
      if (barScores[p] > barScores[barPhase]) barPhase = p;
    }
    const phaseOffset = beats.length > barPhase ? ((beats[barPhase] % beatSec) + beatSec) % beatSec : 0;

    // 5. Section Energy Curve (4-bar = 16-beat musical blocks: intro/quiet -> verse -> chorus/drop)
    const sectionBlocks = [];
    const blockEnergies = [];
    for (let b = barPhase; b < beats.length; b += 16) {
      const t0 = Math.max(0, beats[b]);
      const t1 = Math.min(dur, b + 16 < beats.length ? beats[b + 16] : dur);
      const f0 = Math.max(0, Math.floor(timeToFrame(t0)));
      const f1 = Math.min(numFrames, Math.ceil(timeToFrame(t1)));
      let eRms = 0;
      for (let f = f0; f < f1; f++) eRms += rmsAll[f];
      const avgE = f1 > f0 ? eRms / (f1 - f0) : 0;
      blockEnergies.push(avgE);
      sectionBlocks.push({ t0, t1, energy: avgE, kind: "verse" });
    }
    const sortedE = [...blockEnergies].sort((a, b) => a - b);
    const eLowCut = sortedE[Math.floor(sortedE.length * 0.25)] || 0;
    const eHighCut = sortedE[Math.floor(sortedE.length * 0.65)] || 1;
    for (let i = 0; i < sectionBlocks.length; i++) {
      const sb = sectionBlocks[i];
      if (sb.energy <= eLowCut && sortedE.length >= 3) sb.kind = i === 0 ? "intro" : "quiet";
      else if (sb.energy >= eHighCut && sortedE.length >= 3) sb.kind = "chorus";
      else sb.kind = "verse";
    }
    const getSectionKind = (t) => {
      for (const sb of sectionBlocks) {
        if (t >= sb.t0 && t < sb.t1) return sb.kind;
      }
      return "verse";
    };

    // 6. Adaptive Peak Picking on Log-SuperFlux (section-aware threshold!)
    let globalRmsMean = 0;
    for (let f = 0; f < numFrames; f++) globalRmsMean += rmsAll[f];
    globalRmsMean = Math.max(1e-5, globalRmsMean / numFrames);
    const silenceGate = globalRmsMean * 0.14;

    const pkWin = Math.max(10, Math.round(fps * 0.30));
    const rawPeaks = [];
    for (let f = 2; f < numFrames - 2; f++) {
      if (rmsAll[f] < silenceGate) continue;
      const cur = whitened[f];
      if (cur < 0.035) continue;
      if (cur < whitened[f - 1] || cur <= whitened[f + 1]) continue;

      const s0 = Math.max(0, f - pkWin);
      const s1 = Math.min(numFrames, f + pkWin + 1);
      const cnt = s1 - s0;
      let sum = 0, sum2 = 0;
      for (let k = s0; k < s1; k++) { const v = whitened[k]; sum += v; sum2 += v * v; }
      const mean = sum / cnt;
      const std = Math.sqrt(Math.max(1e-6, sum2 / cnt - mean * mean));

      // Sub-frame parabolic onset timestamp centered on Hann window
      const wL = whitened[f - 1], wC = cur, wR = whitened[f + 1];
      const wDen = wL - 2 * wC + wR;
      const fSub = Math.abs(wDen) > 1e-9 ? f + Math.max(-0.5, Math.min(0.5, 0.5 * (wL - wR) / wDen)) : f;
      const t = frameToTime(fSub);
      if (t < 0.20 || t > dur - 0.45) continue;
      const secKind = getSectionKind(t);
      const secMul = secKind === "chorus" ? cfg.chorusMul : ((secKind === "intro" || secKind === "quiet") ? cfg.quietMul : 1.0);
      const thresh = mean + std * (cfg.threshMul * secMul);
      if (cur >= thresh) {
        const strength = (cur - mean) / std;
        rawPeaks.push({
          t,
          frame: f,
          strength,
          lo: lowN[f],
          mi: midN[f],
          hi: highN[f],
          centroid: centroid[f],
          secKind,
        });
      }
    }

    // 7. Beat-Tracked Subdivision Quantization (using true per-beat intervals, zero cumulative drift!)
    const subDiv = cfg.subDiv; // 2 (easy) or 4 (normal/hard)
    const slotMap = new Map();
    let bPtr = 0;

    for (const pk of rawPeaks) {
      while (bPtr + 1 < beats.length - 1 && beats[bPtr + 1] <= pk.t) bPtr += 1;
      const b0 = beats[bPtr];
      const b1 = bPtr + 1 < beats.length ? beats[bPtr + 1] : b0 + beatSec;
      const localBeatDur = Math.max(0.22, Math.min(1.5, b1 - b0));
      const rel = (pk.t - b0) / localBeatDur;
      if (rel < -0.5 || rel > 1.5) continue;

      // Check standard 1/subDiv grid AND (on Hard) triplet 1/3 / 2/3 hits!
      const rawStep = Math.round(rel * subDiv);
      const snappedBeatIdx = bPtr + Math.floor(rawStep / subDiv);
      const fracIdx = ((rawStep % subDiv) + subDiv) % subDiv;
      let gridT = b0 + (rawStep / subDiv) * localBeatDur;
      let dist = Math.abs(gridT - pk.t);
      let div = fracIdx === 0 ? 4 : (subDiv === 4 && fracIdx === 2 ? 8 : (subDiv === 2 ? 8 : 16));
      let slotKey = snappedBeatIdx * 12 + (fracIdx * (12 / subDiv));

      // Triplet detection on Hard when an accented peak lands squarely on 1/3 or 2/3 of the beat
      if (diffKey === "hard" && dist > localBeatDur * 0.095 && pk.strength >= cfg.threshMul * 1.35) {
        const triStep = Math.round(rel * 3);
        if (triStep === 1 || triStep === 2) {
          const triT = b0 + (triStep / 3) * localBeatDur;
          const triDist = Math.abs(triT - pk.t);
          if (triDist < dist && triDist <= localBeatDur * 0.085) {
            gridT = triT;
            dist = triDist;
            div = 12;
            slotKey = bPtr * 12 + triStep * 4;
          }
        }
      }

      const maxSnapDist = Math.min(0.052, (localBeatDur / subDiv) * 0.44);
      if (dist > maxSnapDist) continue;

      const isBarDown = div === 4 && (((snappedBeatIdx - barPhase) % 4) + 4) % 4 === 0;
      const isQuarter = div === 4;
      const isEighth = div === 4 || div === 8;
      const beatBonus = isBarDown ? 1.52 : (isQuarter ? 1.28 : (isEighth ? 1.0 : 0.72));
      const effStrength = pk.strength * beatBonus;

      // Filter weak offbeats on Easy/Normal and during quiet sections
      if (diffKey === "easy" && !isQuarter && pk.strength < cfg.threshMul * 1.45) continue;
      if (diffKey === "normal" && !isEighth && (pk.secKind !== "chorus" || pk.strength < cfg.threshMul * 1.55)) continue;
      if ((pk.secKind === "intro" || pk.secKind === "quiet") && !isEighth && diffKey !== "hard") continue;

      const prev = slotMap.get(slotKey);
      if (!prev || effStrength > prev.effStrength) {
        // Snap dead-on the tracked musical subdivision grid!
        const finalT = dist <= 0.036 ? gridT : (pk.t * 0.25 + gridT * 0.75);
        slotMap.set(slotKey, {
          ...pk,
          t: finalT,
          slotKey,
          beatIdx: snappedBeatIdx,
          div,
          effStrength,
          isBarDown,
          isQuarter,
          localBeatDur,
        });
      }
    }

    const ordered = Array.from(slotMap.values()).sort((a, b) => a.t - b.t);

    // 8. Beat-Priority Gap Pruning & Density Balance
    const kept = [];
    for (const pk of ordered) {
      if (!kept.length) { kept.push(pk); continue; }
      const prev = kept[kept.length - 1];
      const minGap = pk.secKind === "chorus" ? cfg.minGapSec * 0.92 : (pk.secKind === "quiet" || pk.secKind === "intro" ? cfg.minGapSec * 1.32 : cfg.minGapSec);
      if (pk.t - prev.t < minGap) {
        if (pk.effStrength > prev.effStrength * 1.12) kept[kept.length - 1] = pk;
        continue;
      }
      kept.push(pk);
    }

    // Gentle cap if a super-noisy track still exceeded targetNpsMax (drop weakest offbeats first)
    const maxNotesCap = Math.max(16, Math.round(dur * cfg.targetNpsMax));
    let finalPeaks = kept;
    if (kept.length > maxNotesCap) {
      const ranked = kept.map((p, idx) => ({ p, idx })).sort((a, b) => b.p.effStrength - a.p.effStrength).slice(0, maxNotesCap);
      ranked.sort((a, b) => a.idx - b.idx);
      finalPeaks = ranked.map((x) => x.p);
    }

    // 9. Polyphonic-Aware Hold / Long Note (LN) Sustain Detection
    if (cfg.allowHold && finalPeaks.length >= 4) {
      // Compute active median melodic RMS so only genuine melodic/vocal sustains become Hold Notes
      const midVals = [];
      for (let f = 0; f < numFrames; f += 4) if (rmsMid[f] > 1e-5) midVals.push(rmsMid[f]);
      midVals.sort((a, b) => a - b);
      const midFloor = midVals.length ? midVals[Math.floor(midVals.length * 0.45)] : 0;
      const maxHolds = Math.max(3, Math.round(finalPeaks.length * (diffKey === "easy" ? 0.14 : 0.22)));
      let holdAssigned = 0;
      let lastHoldEndT = -9;

      for (let i = 0; i < finalPeaks.length && holdAssigned < maxHolds; i++) {
        const pk = finalPeaks[i];
        if (!pk.isQuarter) continue; // Start Hold Notes cleanly on strong quarter beats
        const minHoldSec = pk.localBeatDur * cfg.holdMinBeats;
        const cooldownBeats = diffKey === "hard" ? 0.5 : (diffKey === "easy" ? 1.5 : 1.0);
        if (pk.t < lastHoldEndT + pk.localBeatDur * cooldownBeats) continue;

        // Easy keeps strict non-overlap with the next note; Normal/Hard allow holding one lane while tapping another!
        const nextT = i + 1 < finalPeaks.length ? finalPeaks[i + 1].t : dur - 0.35;
        const avail = diffKey === "easy" ? (nextT - pk.t) : (dur - 0.35 - pk.t);
        if (avail < minHoldSec + 0.14) continue;

        // Reject pure sharp hi-hat ticks; require real melodic/mid-band energy
        const totalB = pk.lo + pk.mi + pk.hi + 1e-6;
        if (pk.hi / totalB > 0.52) continue;

        const f0 = pk.frame;
        // Sample sustained melodic body ~45-80ms after attack so a simultaneous kick transient doesn't inflate the sustain threshold!
        const fBody0 = Math.min(numFrames - 1, f0 + 4);
        const fBody1 = Math.min(numFrames - 1, f0 + 7);
        let bodyMid = 0;
        for (let fb = fBody0; fb <= fBody1; fb++) bodyMid += rmsMid[fb];
        bodyMid = Math.max(1e-6, bodyMid / Math.max(1, fBody1 - fBody0 + 1));
        if (bodyMid < midFloor * 0.88) continue;

        const sustainCut = bodyMid * 0.48;
        const maxHoldBeats = diffKey === "hard" ? 2.0 : 2.5;
        const maxHoldSec = Math.min(avail - 0.16, pk.localBeatDur * maxHoldBeats);
        const fEndMax = Math.min(numFrames - 1, Math.floor(timeToFrame(pk.t + maxHoldSec)));
        let fSus = fBody0;
        let dipStreak = 0;
        let susSum = 0, susCnt = 0;
        for (let f = fBody0; f <= fEndMax; f++) {
          if (rmsMid[f] >= sustainCut) {
            fSus = f;
            dipStreak = 0;
            susSum += rmsMid[f];
            susCnt += 1;
          } else {
            dipStreak += 1;
            if (dipStreak >= 4) break; // ~46ms drop ends sustain
          }
        }
        const rawSusSec = (fSus - f0) / fps;
        const avgSusRatio = susCnt > 0 ? (susSum / susCnt) / bodyMid : 0;
        // Genuine sustained tone keeps >= 55% of post-transient body energy (bare drums decay sharply)
        if (rawSusSec >= minHoldSec && avgSusRatio >= 0.55) {
          const halfBeat = pk.localBeatDur * 0.5;
          const snappedDur = Math.max(minHoldSec, Math.floor(rawSusSec / halfBeat) * halfBeat);
          if (snappedDur <= maxHoldSec) {
            pk.holdDur = Number(snappedDur.toFixed(3));
            lastHoldEndT = pk.t + pk.holdDur;
            holdAssigned += 1;
          }
        }
      }
    }

    // 10. Pitch-Contour + Two-Hand Alternating 4K Flow + 2-Bar Phrase Fingerprint Memory
    const notes = [];
    const laneBusyUntil = [-9, -9, -9, -9]; // tracks both laneGap AND active Hold Note tail!
    let prevLane = 1;
    let prevHand = 0; // 0 = left (0,1), 1 = right (2,3)
    let prevCentroid = 0.5;
    let prevNoteT = -9;

    // Group peaks into 2-bar (8-beat) phrases to recognize repeating choruses/riffs!
    const phraseLanesCache = new Map(); // rhythmFingerprint -> { lanes: number[], uses: number }
    const phrases = new Map();
    for (const pk of finalPeaks) {
      const pIdx = Math.floor(Math.max(0, pk.beatIdx - barPhase) / 8);
      if (!phrases.has(pIdx)) phrases.set(pIdx, []);
      phrases.get(pIdx).push(pk);
    }

    const sortedPhraseKeys = Array.from(phrases.keys()).sort((a, b) => a - b);
    for (const pIdx of sortedPhraseKeys) {
      const pList = phrases.get(pIdx);
      // Fingerprint = sequence of relative sub-slots within the 2-bar phrase (only reuse if >= 4 notes)
      const baseSlot = (barPhase + pIdx * 8) * 12;
      const fp = pList.length >= 4
        ? pList.map((pk) => Math.max(0, pk.slotKey - baseSlot)).join(",")
        : "";
      const cached = fp ? phraseLanesCache.get(fp) : null;
      const assignedLanes = [];

      for (let pi = 0; pi < pList.length; pi++) {
        const pk = pList[pi];
        const t = pk.t;
        const dtPrev = t - prevNoteT;
        const isFastStream = dtPrev < pk.localBeatDur * 0.62;
        const totalB = pk.lo + pk.mi + pk.hi + 1e-6;
        const rLo = pk.lo / totalB;
        const rHi = pk.hi / totalB;

        let lane = -1;
        // Reuse cached phrase pattern (mirror on 3rd+ occurrence for exciting progression!)
        if (cached && cached.lanes[pi] !== undefined) {
          const cand = cached.uses % 2 === 1 ? cached.lanes[pi] : (3 - cached.lanes[pi]);
          if (t >= laneBusyUntil[cand]) lane = cand;
        }

        if (lane < 0) {
          if (isFastStream) {
            // Fast 1/8 or 1/16 flow: enforce ergonomic two-hand alternation + pitch contour direction!
            const targetHand = prevHand === 0 ? 1 : 0;
            const cands = targetHand === 0 ? [0, 1] : [2, 3];
            const pitchUp = pk.centroid >= prevCentroid;
            lane = pitchUp ? cands[1] : cands[0];
            if (t < laneBusyUntil[lane]) lane = cands[0] === lane ? cands[1] : cands[0];
          } else {
            // Musical contour mapping: bass/kick anchors left-inner, bright snare/hat right, melody follows centroid!
            if (rLo > 0.50 && pk.isQuarter) {
              lane = prevLane === 0 ? 1 : 0;
            } else if (rHi > 0.48) {
              lane = prevLane === 3 ? 2 : 3;
            } else {
              const dC = pk.centroid - prevCentroid;
              if (dC > 0.06) lane = Math.min(3, prevLane + 1);
              else if (dC < -0.06) lane = Math.max(0, prevLane - 1);
              else {
                // Smooth step toward target pitch zone (0..3)
                const targetZone = Math.max(0, Math.min(3, Math.floor(pk.centroid * 4)));
                lane = targetZone === prevLane ? (prevLane + (prevHand === 0 ? 1 : 3)) % LANES : targetZone;
              }
            }
          }
        }

        // Enforce lane availability (never collide with active Hold Note tail or laneGap!)
        if (t < laneBusyUntil[lane]) {
          let bestAlt = -1;
          let earliestFree = 1e9;
          for (let tries = 1; tries <= 4; tries++) {
            const alt = (lane + tries) % LANES;
            if (t >= laneBusyUntil[alt]) { bestAlt = alt; break; }
            if (laneBusyUntil[alt] < earliestFree) { earliestFree = laneBusyUntil[alt]; bestAlt = alt; }
          }
          lane = bestAlt >= 0 ? bestAlt : (lane + 1) % LANES;
          // If EVERY lane is still busy (rare during dense LN overlap), skip this note cleanly
          if (t < laneBusyUntil[lane] - 0.02) continue;
        }

        const holdDur = pk.holdDur || 0;
        const noteObj = {
          lane,
          time: Number(t.toFixed(4)),
          div: pk.div || 4,
          judged: false,
        };
        if (holdDur > 0) {
          noteObj.holdDur = holdDur;
          noteObj.endTime = Number((t + holdDur).toFixed(4));
          noteObj.holding = false;
          noteObj.holdDone = false;
        }
        notes.push(noteObj);
        assignedLanes.push(lane);

        laneBusyUntil[lane] = t + holdDur + cfg.laneGapSec;
        prevLane = lane;
        prevHand = lane < 2 ? 0 : 1;
        prevCentroid = pk.centroid;
        prevNoteT = t;

        // Clean 2-note chord hit strictly on strong Chorus/Drop quarter beats (never while holding LN)
        if (!holdDur && pk.isQuarter && (pk.secKind === "chorus" || pk.isBarDown) && pk.strength >= cfg.chordMul && dur > 8) {
          const pairLane = lane < 2 ? (lane === 0 ? 2 : 3) : (lane === 2 ? 0 : 1);
          if (t >= laneBusyUntil[pairLane]) {
            notes.push({ lane: pairLane, time: Number(t.toFixed(4)), div: pk.div || 4, judged: false });
            laneBusyUntil[pairLane] = t + cfg.laneGapSec;
          }
        }
      }

      if (fp && assignedLanes.length === pList.length) {
        if (cached) cached.uses += 1;
        else phraseLanesCache.set(fp, { lanes: assignedLanes, uses: 1 });
      }
    }

    // 11. Safety Fallback for Ultra-Ambient Tracks (phase-locked pulse using tracked beats, skipping existing/busy slots)
    if (notes.length < Math.max(8, Math.floor(dur * 0.55))) {
      let l = 0;
      for (let b = 0; b < beats.length; b++) {
        const bt = beats[b];
        if (bt < 0.35 || bt > dur - 0.55) continue;
        if (notes.some((ex) => Math.abs(ex.time - bt) < cfg.minGapSec)) continue;
        let chosenLane = -1;
        for (let tries = 0; tries < LANES; tries++) {
          const cand = (l + tries) % LANES;
          if (bt >= laneBusyUntil[cand]) { chosenLane = cand; break; }
        }
        if (chosenLane < 0) continue;
        notes.push({ lane: chosenLane, time: Number(bt.toFixed(4)), div: 4, judged: false });
        laneBusyUntil[chosenLane] = bt + cfg.laneGapSec;
        l = (chosenLane + 1) % LANES;
      }
    }

    notes.sort((a, b) => a.time - b.time || a.lane - b.lane);

    // Compact 120-bin waveform summary for visual mini-preview if needed
    const wfBins = 120;
    const wf = new Array(wfBins).fill(0);
    const stepF = Math.max(1, Math.floor(numFrames / wfBins));
    let wfMax = 1e-6;
    for (let i = 0; i < wfBins; i++) {
      let mx = 0;
      const f0 = i * stepF;
      const f1 = Math.min(numFrames, f0 + stepF);
      for (let f = f0; f < f1; f++) if (rmsAll[f] > mx) mx = rmsAll[f];
      wf[i] = mx;
      if (mx > wfMax) wfMax = mx;
    }
    for (let i = 0; i < wfBins; i++) wf[i] = Number((wf[i] / wfMax).toFixed(3));

    return {
      notes,
      beats: beats.map((x) => Number(x.toFixed(4))),
      barPhase,
      bpm: effBpm,
      rawBpm,
      speed: cfg.speed,
      phaseOffset: Number(phaseOffset.toFixed(4)),
      sections: sectionBlocks.map((s) => ({ t0: Number(s.t0.toFixed(2)), t1: Number(s.t1.toFixed(2)), kind: s.kind })),
      waveformPeaks: wf,
      holdCount: notes.filter((n) => n.holdDur > 0).length,
      engine: "dsp_v2",
    };
  }

  /* ---------- Dual Environment Bootstrap: Web Worker vs Browser Window ---------- */
  const isWorker = typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof WorkerGlobalScope;

  if (isWorker) {
    self.onmessage = function (ev) {
      const msg = ev.data || {};
      try {
        const mono = new Float32Array(msg.monoBuffer);
        const res = analyzeCore(mono, msg.sampleRate, msg.duration, msg.diffKey, msg.overrides);
        self.postMessage({ id: msg.id, ok: true, result: res });
      } catch (err) {
        self.postMessage({ id: msg.id, ok: false, error: String((err && err.message) || err) });
      }
    };
    return;
  }

  // Main-thread API with automatic Web Worker pool + zero-error sync fallback
  let _worker = null;
  let _workerFailed = false;
  let _reqId = 0;
  const _pending = new Map();

  function _getWorkerUrl() {
    try {
      const scripts = document.querySelectorAll('script[src*="rhythm_dsp_engine.js"]');
      if (scripts.length) return scripts[scripts.length - 1].src;
    } catch { }
    return "/static/rhythm_dsp_engine.js";
  }

  function _ensureWorker() {
    if (_workerFailed || typeof Worker === "undefined") return null;
    if (_worker) return _worker;
    try {
      _worker = new Worker(_getWorkerUrl());
      _worker.onmessage = (ev) => {
        const { id, ok, result, error } = ev.data || {};
        const p = _pending.get(id);
        if (!p) return;
        _pending.delete(id);
        if (ok) p.resolve(result);
        else p.reject(new Error(error || "DSP Worker error"));
      };
      _worker.onerror = () => {
        _workerFailed = true;
        try { _worker.terminate(); } catch { }
        _worker = null;
        for (const [, p] of _pending) p.reject(new Error("Worker crashed"));
        _pending.clear();
      };
      return _worker;
    } catch {
      _workerFailed = true;
      return null;
    }
  }

  function mixAudioBufferToMono(audioBuffer) {
    const len = audioBuffer.length;
    const mono = new Float32Array(len);
    const nCh = audioBuffer.numberOfChannels;
    const inv = 1 / Math.max(1, nCh);
    for (let c = 0; c < nCh; c++) {
      const ch = audioBuffer.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += ch[i] * inv;
    }
    return mono;
  }

  function analyzeSync(audioBuffer, diffKey, overrides) {
    const mono = mixAudioBufferToMono(audioBuffer);
    return analyzeCore(mono, audioBuffer.sampleRate, audioBuffer.duration, diffKey, overrides);
  }

  async function analyzeAsync(audioBuffer, diffKey, overrides) {
    const mono = mixAudioBufferToMono(audioBuffer);
    const w = _ensureWorker();
    if (!w) {
      return analyzeCore(mono, audioBuffer.sampleRate, audioBuffer.duration, diffKey, overrides);
    }
    const id = ++_reqId;
    return new Promise((resolve) => {
      _pending.set(id, {
        resolve,
        reject: () => {
          // Graceful fallback to main thread if worker fails
          resolve(analyzeSync(audioBuffer, diffKey, overrides));
        },
      });
      try {
        w.postMessage(
          {
            id,
            monoBuffer: mono.buffer,
            sampleRate: audioBuffer.sampleRate,
            duration: audioBuffer.duration,
            diffKey,
            overrides: overrides || {},
          },
          [mono.buffer]
        );
      } catch {
        _pending.delete(id);
        resolve(analyzeSync(audioBuffer, diffKey, overrides));
      }
    });
  }

  root.GCRhythmDSP = {
    analyzeSync,
    analyzeAsync,
    analyzeRawMono: analyzeCore,
  };
})(typeof self !== "undefined" ? self : window);
