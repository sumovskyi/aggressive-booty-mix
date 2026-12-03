(() => {
  const DATA = window.MIX_DATA;
  if (!DATA) return;

  const audio = document.getElementById("mix-audio");
  const heroSection = document.getElementById("hero-section");
  const playToggle = document.getElementById("play-toggle");
  const playLabel = document.getElementById("play-label");
  const playIcon = document.getElementById("play-icon");
  const whipBoostBtn = document.getElementById("whip-boost");
  const muteToggle = document.getElementById("mute-toggle");
  const motionToggle = document.getElementById("motion-toggle");
  const timeDisplay = document.getElementById("time-display");
  const liveBpmEl = document.getElementById("live-bpm");
  const liveHrEl = document.getElementById("live-hr");
  const meterHeart = document.getElementById("meter-heart");
  const whipStatusEl = document.getElementById("whip-status");
  const stageFrame = document.getElementById("stage-frame");
  const djSprite = document.getElementById("dj-sprite");
  const ecgCanvas = document.getElementById("ecg-canvas");
  const waveCanvas = document.getElementById("wave-canvas");
  const waveHoverInfo = document.getElementById("wave-hover-info");
  const pulseCanvas = document.getElementById("pulse-canvas");
  const chartReadout = document.getElementById("chart-readout");
  const kicksCountEl = document.getElementById("kicks-count");
  const chapterRows = Array.from(document.querySelectorAll(".chapter-row"));
  const gearJumpBtns = Array.from(document.querySelectorAll(".gear-jump"));
  const jumpFinalBtn = document.getElementById("jump-final");

  // Bottom scroll dock
  const miniDock = document.getElementById("mini-dock");
  const dockPlay = document.getElementById("dock-play");
  const dockTime = document.getElementById("dock-time");
  const dockBpm = document.getElementById("dock-bpm");
  const dockHr = document.getElementById("dock-hr");

  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let motionPaused = prefersReduced;
  if (motionPaused) {
    motionToggle.textContent = "Resume whip";
    motionToggle.setAttribute("aria-pressed", "true");
  }

  // Preload 4 pixel-art belt-whip frames of Alex Herasimovich
  const framePaths = [
    "./assets/dj-frame-0.png",
    "./assets/dj-frame-1.png",
    "./assets/dj-frame-2.png",
    "./assets/dj-frame-3.png",
  ];
  framePaths.forEach((src) => {
    const im = new Image();
    im.src = src;
  });

  // 11x10 pixel heart sprite bitmap
  const HEART_BITMAP = [
    "01110001110",
    "11111011111",
    "11111111111",
    "11111111111",
    "11111111111",
    "01111111110",
    "00111111100",
    "00011111000",
    "00001110000",
    "00000100000",
  ];

  // Live theme tokens
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const colors = {
    paper: cssVar("--color-paper") || "#1d1124",
    paper2: cssVar("--color-paper-2") || "#291a33",
    paper3: cssVar("--color-paper-3") || "#352242",
    ink: cssVar("--color-ink") || "#f5eef8",
    muted: cssVar("--color-muted") || "#b09fb8",
    rule: cssVar("--color-rule") || "#543a63",
    ember: cssVar("--color-accent") || "#f06224",
    acid: cssVar("--color-accent-2") || "#d9f035",
  };

  // Bit-for-bit lossless original 320 kbps MP3 segments (zero re-encoding)
  const AUDIO_PARTS = [
    { src: "./audio/part0.mp3", start: 0, duration: 1102.008 },
    { src: "./audio/part1.mp3", start: 1102.008, duration: 1102.008 },
    { src: "./audio/part2.mp3", start: 2204.016, duration: 1100.160 },
  ];

  // State
  let currentPartIdx = 0;
  let pendingSeekToken = 0;
  let isPlaying = false;
  let audioCtx = null;
  let analyser = null;
  let freqData = null;
  let audioWired = false;
  let currentBpm = DATA.start_bpm || 121;
  let currentHr = 94;
  let whipHeat = 0;
  let kicksTaken = 0;
  let lastBeatMs = performance.now();
  let lastHeartMs = performance.now();
  let lastBassKickMs = 0;
  let scopeScroll = 0;
  let leashPull = 0;
  let heartPump = 0;
  let activeWhipTimeout = null;
  let heartBeatTimeout = null;
  let hoverIdx = -1;
  let waveHoverFrac = -1;
  let waveDragging = false;

  const dropFracs = (DATA.chapters || []).map((c) => c.time_sec / DATA.duration_sec);

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function sampleAtTime(sec) {
    const frac = Math.max(0, Math.min(1, sec / DATA.duration_sec));
    const idx = Math.min(DATA.n_bins - 1, Math.floor(frac * DATA.n_bins));
    return {
      idx,
      bpm: DATA.bpm_bins[idx] ?? DATA.median_bpm,
      hr: DATA.hr_curve[idx] ?? 152,
      bass: DATA.bass_curve[idx] ?? 0.5,
      energy: DATA.rms_curve[idx] ?? 0.5,
    };
  }

  function getGlobalTime() {
    const part = AUDIO_PARTS[currentPartIdx] || AUDIO_PARTS[0];
    return Math.min(DATA.duration_sec, part.start + (audio.currentTime || 0));
  }

  function findPartIndex(globalSec) {
    for (let i = AUDIO_PARTS.length - 1; i >= 0; i--) {
      if (globalSec >= AUDIO_PARTS[i].start) return i;
    }
    return 0;
  }

  function wireWebAudio() {
    if (audioWired) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      const src = audioCtx.createMediaElementSource(audio);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      freqData = new Uint8Array(analyser.frequencyBinCount);
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
      audioWired = true;
    } catch {
      audioWired = false;
    }
  }

  function playLeashSnap() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(195, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.09);
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch {
      // ignore if audio blocked
    }
  }

  function pulseMeterHeart() {
    if (!meterHeart || motionPaused) return;
    meterHeart.classList.add("is-beat");
    clearTimeout(heartBeatTimeout);
    heartBeatTimeout = setTimeout(() => {
      meterHeart.classList.remove("is-beat");
    }, 110);
  }

  function leashStatusText() {
    if (motionPaused) return "Paused";
    if (!isPlaying && whipHeat < 2) return "Loose";
    if (currentHr >= 158) return "Redline";
    if (currentHr >= 135) return "Tight grip";
    return "On the kick";
  }

  function triggerBeltWhip(manual = false) {
    kicksTaken += 1;
    if (kicksCountEl) kicksCountEl.textContent = kicksTaken.toLocaleString("en-US");
    leashPull = 1.0;
    heartPump = 1.0;
    pulseMeterHeart();

    if (manual) {
      whipHeat = Math.min(68, whipHeat + 8);
      if (!isPlaying) playLeashSnap();
    } else {
      whipHeat = Math.min(14, whipHeat + 1.1);
    }

    if (motionPaused && !manual) return;

    const beatMs = Math.max(320, Math.round(60000 / Math.max(110, currentBpm)));
    clearTimeout(activeWhipTimeout);

    djSprite.src = framePaths[2];
    stageFrame.classList.add("is-whip");
    whipStatusEl.textContent = leashStatusText();

    activeWhipTimeout = setTimeout(() => {
      djSprite.src = framePaths[3];
      stageFrame.classList.remove("is-whip");
      activeWhipTimeout = setTimeout(() => {
        djSprite.src = framePaths[0];
        if (isPlaying && !motionPaused) {
          activeWhipTimeout = setTimeout(() => {
            djSprite.src = framePaths[1];
          }, Math.round(beatMs * 0.35));
        }
      }, Math.round(beatMs * 0.22));
    }, Math.round(beatMs * 0.24));
  }

  function setPlayUI(playing) {
    isPlaying = playing;
    playToggle.setAttribute("aria-pressed", String(playing));
    playLabel.textContent = playing ? "Pause mix" : "Play mix";
    if (dockPlay) dockPlay.textContent = playing ? "Pause mix" : "Play mix";
    playIcon.innerHTML = playing
      ? '<rect x="5" y="4" width="5" height="16"></rect><rect x="14" y="4" width="5" height="16"></rect>'
      : '<polygon points="6,4 20,12 6,20"></polygon>';
    if (!playing) {
      whipStatusEl.textContent = leashStatusText();
      djSprite.src = framePaths[0];
      stageFrame.classList.remove("is-whip");
    }
  }

  async function togglePlay() {
    wireWebAudio();
    if (audioCtx && audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    if (audio.paused) {
      try {
        await audio.play();
        setPlayUI(true);
        triggerBeltWhip(false);
      } catch {
        setPlayUI(false);
      }
    } else {
      audio.pause();
      setPlayUI(false);
    }
  }

  function seekGlobal(globalSec, shouldPlay) {
    const clamped = Math.max(0, Math.min(DATA.duration_sec - 0.5, globalSec));
    const targetIdx = findPartIndex(clamped);
    const localSec = Math.max(0, clamped - AUDIO_PARTS[targetIdx].start);
    const token = ++pendingSeekToken;

    updateTelemetry(clamped);

    const finishSeek = async () => {
      if (token !== pendingSeekToken) return;
      try {
        audio.currentTime = localSec;
      } catch {
        // ignore if not seekable yet
      }
      if (shouldPlay) {
        wireWebAudio();
        if (audioCtx && audioCtx.state === "suspended") {
          await audioCtx.resume();
        }
        try {
          await audio.play();
          setPlayUI(true);
          triggerBeltWhip(false);
        } catch {
          // ignore autoplay restriction
        }
      }
    };

    if (targetIdx !== currentPartIdx) {
      currentPartIdx = targetIdx;
      audio.src = AUDIO_PARTS[targetIdx].src;
      audio.load();
      if (audio.readyState >= 1) {
        finishSeek();
      } else {
        audio.addEventListener("loadedmetadata", finishSeek, { once: true });
      }
    } else {
      finishSeek();
    }
  }

  function seekAndPlay(sec) {
    seekGlobal(sec, true);
  }

  function updateTelemetry(sec) {
    const s = sampleAtTime(sec);
    currentBpm = s.bpm;
    const targetHr = Math.min(176, Math.round(s.hr + whipHeat));
    currentHr = targetHr;

    const bpmStr = String(Math.round(currentBpm));
    const hrStr = String(currentHr);
    const timeStr = `${fmtTime(sec)} / ${DATA.duration_label}`;

    liveBpmEl.textContent = bpmStr;
    liveHrEl.textContent = hrStr;
    timeDisplay.textContent = timeStr;
    whipStatusEl.textContent = leashStatusText();

    if (dockTime) dockTime.textContent = timeStr;
    if (dockBpm) dockBpm.textContent = `${bpmStr} BPM`;
    if (dockHr) dockHr.textContent = `${hrStr} bpm pulse`;

    if (waveCanvas) {
      waveCanvas.setAttribute("aria-valuenow", String(Math.floor(sec)));
      waveCanvas.setAttribute("aria-valuetext", `${fmtTime(sec)} of ${DATA.duration_label}`);
    }

    let activeChapter = 0;
    for (let i = 0; i < chapterRows.length; i++) {
      const t = Number(chapterRows[i].dataset.seek);
      if (sec >= t - 10) activeChapter = i;
    }
    chapterRows.forEach((row, idx) => {
      if (idx === activeChapter) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });

    if (hoverIdx < 0) {
      chartReadout.textContent = `Minute ${fmtTime(sec)}, ${s.bpm.toFixed(1)} BPM, ${s.hr} bpm pulse`;
    }
  }

  function drawPixelHeart(ctx, cx, cy, px, fillCol, highlightCol) {
    const cols = HEART_BITMAP[0].length;
    const rows = HEART_BITMAP.length;
    const x0 = Math.round(cx - (cols * px) / 2);
    const y0 = Math.round(cy - (rows * px) / 2);

    ctx.fillStyle = fillCol;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (HEART_BITMAP[r][c] === "1") {
          ctx.fillRect(x0 + c * px, y0 + r * px, px, px);
        }
      }
    }
    ctx.fillStyle = highlightCol;
    ctx.fillRect(x0 + 2 * px, y0 + 2 * px, px, px);
    ctx.fillRect(x0 + 1 * px, y0 + 3 * px, px, px);
  }

  // Analytical crisp P-QRS-T heartbeat waveform for multi-beat oscilloscope display
  function qrsSample(phase01) {
    // phase01 in [0, 1) for one heartbeat cycle
    if (phase01 > 0.14 && phase01 < 0.22) {
      // P-wave bump
      return 0.14 * Math.sin(((phase01 - 0.14) / 0.08) * Math.PI);
    }
    if (phase01 >= 0.28 && phase01 < 0.31) {
      // Q dip
      return -0.18 * ((phase01 - 0.28) / 0.03);
    }
    if (phase01 >= 0.31 && phase01 < 0.35) {
      // Tall sharp R-peak
      const u = (phase01 - 0.31) / 0.04;
      return u < 0.5 ? -0.18 + u * 2 * 1.18 : 1.0 - (u - 0.5) * 2 * 1.48;
    }
    if (phase01 >= 0.35 && phase01 < 0.39) {
      // S-recovery
      return -0.48 * (1 - (phase01 - 0.35) / 0.04);
    }
    if (phase01 >= 0.46 && phase01 < 0.58) {
      // T-wave
      return 0.22 * Math.sin(((phase01 - 0.46) / 0.12) * Math.PI);
    }
    return 0;
  }

  // Draw the Unified Heart-on-a-Leash + Grid Oscilloscope inside the hero console
  function drawHeartLeashMonitor(bassLevel, dtSec) {
    const ctx = ecgCanvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = ecgCanvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(96, Math.round(rect.height));
    if (ecgCanvas.width !== w * dpr || ecgCanvas.height !== h * dpr) {
      ecgCanvas.width = w * dpr;
      ecgCanvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    leashPull = Math.max(0, leashPull - 0.06);
    heartPump = Math.max(0, heartPump - 0.075);

    ctx.fillStyle = colors.paper;
    ctx.fillRect(0, 0, w, h);

    // 1. Oscilloscope grid across entire screen (crisp 18px grid cells)
    const grid = 18;
    ctx.strokeStyle = colors.paper3;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = grid; x < w; x += grid) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = grid; y < h; y += grid) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();

    const midY = Math.round(h * 0.54);
    const leashZoneW = Math.min(138, Math.round(w * 0.33));
    const scopeStartX = leashZoneW + 10;

    // Subtle FFT spectrum bars inside oscilloscope zone when playing
    if (analyser && freqData && isPlaying) {
      analyser.getByteFrequencyData(freqData);
      const bars = 16;
      const sw = w - scopeStartX - 8;
      const bw = sw / bars;
      ctx.fillStyle = colors.paper2;
      for (let i = 0; i < bars; i++) {
        const mag = freqData[i * 2] / 255;
        const bh = mag * h * 0.72;
        ctx.fillRect(scopeStartX + i * bw + 2, h - bh, bw - 4, bh);
      }
    }

    // 2. LEFT CHAMBER: Buckle anchor + pixel leather leash + tethered pumping 16-bit heart
    const tension = Math.min(1, leashPull + (isPlaying ? 0.3 : 0));
    const buckleX = 12;
    const heartRestX = leashZoneW - 22;
    const heartX = Math.round(heartRestX - leashPull * 18);
    const heartY = midY + Math.round(Math.sin(performance.now() * 0.045) * leashPull * 2);

    // Buckle ring
    ctx.fillStyle = colors.ink;
    ctx.fillRect(buckleX, midY - 8, 12, 16);
    ctx.fillStyle = colors.paper;
    ctx.fillRect(buckleX + 3, midY - 5, 6, 10);
    ctx.fillStyle = leashPull > 0.35 ? colors.acid : colors.ember;
    ctx.fillRect(buckleX + 9, midY - 2, 5, 4);

    // Stepped pixel leash
    const leashStart = buckleX + 13;
    const leashEnd = heartX - 16;
    const steps = 16;
    const sag = (1 - tension) * 14;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = Math.round(leashStart + t * (leashEnd - leashStart));
      const curveY = 4 * t * (1 - t) * sag;
      const vibY = leashPull > 0.2 ? Math.sin(t * Math.PI * 5 + performance.now() * 0.09) * leashPull * 3.5 : 0;
      const y = Math.round((midY + curveY + vibY) / 2) * 2;
      ctx.fillStyle = colors.paper3;
      ctx.fillRect(x, y + 2, 4, 3);
      ctx.fillStyle = leashPull > 0.35 ? colors.acid : colors.ember;
      ctx.fillRect(x, y, 4, 2);
    }

    // Spark pixels on kick yank
    if (leashPull > 0.4 && !motionPaused) {
      const sx = Math.round((leashStart + leashEnd) * 0.55);
      ctx.fillStyle = colors.acid;
      ctx.fillRect(sx - 4, midY - 14, 3, 3);
      ctx.fillRect(sx + 6, midY + 10, 3, 3);
      ctx.fillStyle = colors.ink;
      ctx.fillRect(sx + 2, midY - 18, 3, 3);
    }

    // Heart collar clasp + pumping 16-bit heart
    ctx.fillStyle = colors.ink;
    ctx.fillRect(heartX - 18, heartY - 3, 5, 6);
    const px = heartPump > 0.35 ? 3 : 2.5;
    const isRedline = currentHr >= 158;
    const heartFill = heartPump > 0.5 && isRedline ? colors.acid : colors.ember;
    drawPixelHeart(ctx, heartX, heartY, Math.round(px), heartFill, colors.ink);

    // 3. RIGHT CHAMBER: Multi-beat scrolling ECG oscilloscope trace!
    // Speed & cycle count scale directly with live heart rate (currentHr)!
    const beatsPerSec = currentHr / 60;
    if (!motionPaused) {
      scopeScroll += dtSec * beatsPerSec * (isPlaying ? 1.0 : 0.65);
    }
    const scopeW = Math.max(80, w - scopeStartX - 10);
    // Show ~2.6 to 4.2 full heartbeat spikes across the screen depending on live HR!
    const visibleCycles = 2.0 + ((currentHr - 90) / 80) * 2.2;
    const amp = h * 0.38 * (1 + bassLevel * 0.18 + leashPull * 0.14);

    ctx.strokeStyle = isRedline ? colors.acid : colors.acid;
    // Use Ember under 150 bpm? Acid on dark oscilloscope pops insanely crisp (just like phosphor CRT!), switching to Ember spikes when leash yanks!
    ctx.strokeStyle = leashPull > 0.35 ? colors.ember : colors.acid;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    const samples = Math.min(220, Math.max(100, Math.round(scopeW)));
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const x = scopeStartX + u * scopeW;
      const cyc = ((u * visibleCycles - scopeScroll) % 1 + 1) % 1;
      const y = midY - qrsSample(cyc) * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Draw Interactive 110-Bar Real Audio Waveform Scrubber right under the Play button
  function drawWaveform() {
    if (!waveCanvas) return;
    const ctx = waveCanvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = waveCanvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(56, Math.round(rect.height));
    if (waveCanvas.width !== w * dpr || waveCanvas.height !== h * dpr) {
      waveCanvas.width = w * dpr;
      waveCanvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = colors.paper2;
    ctx.fillRect(0, 0, w, h);

    const padX = 12;
    const innerW = w - padX * 2;
    const midY = h / 2;
    const n = DATA.n_bins;
    const step = innerW / n;
    const barW = Math.max(2, Math.floor(step * 0.62));
    const playFrac = Math.max(0, Math.min(1, getGlobalTime() / DATA.duration_sec));
    const playIdx = Math.floor(playFrac * n);

    // Draw drop pip ticks along top rail
    ctx.fillStyle = colors.acid;
    dropFracs.forEach((f) => {
      const dx = Math.round(padX + f * innerW);
      ctx.fillRect(dx - 1, 3, 2, 5);
    });

    // Draw all 110 real audio amplitude + bass bars mirrored vertically
    for (let i = 0; i < n; i++) {
      const e = DATA.rms_curve[i] ?? 0.4;
      const b = DATA.bass_curve[i] ?? 0.4;
      const mag = Math.max(0.14, Math.min(1, e * 0.65 + b * 0.45));
      const bh = Math.max(6, Math.round(mag * (h - 22)));
      const x = Math.round(padX + i * step);
      const y = Math.round(midY - bh / 2);

      if (i === playIdx && (isPlaying || leashPull > 0.2)) {
        ctx.fillStyle = colors.acid;
      } else if (i <= playIdx) {
        ctx.fillStyle = colors.ember;
      } else if (waveHoverFrac >= 0 && i / n <= waveHoverFrac) {
        ctx.fillStyle = colors.muted;
      } else {
        ctx.fillStyle = colors.rule;
      }
      ctx.fillRect(x, y, barW, bh);
    }

    // Crisp vertical Ember/Acid playhead line
    const px = Math.round(padX + playFrac * innerW);
    ctx.fillStyle = colors.ink;
    ctx.fillRect(px - 1, 6, 2, h - 12);

    // Hover preview line
    if (waveHoverFrac >= 0) {
      const hx = Math.round(padX + waveHoverFrac * innerW);
      ctx.fillStyle = colors.acid;
      ctx.fillRect(hx, 6, 2, h - 12);
    }
  }

  // Draw Section 3 Interactive Tempo vs Pulse Chart
  function drawPulseChart() {
    const ctx = pulseCanvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = pulseCanvas.getBoundingClientRect();
    const cw = Math.max(320, Math.round(rect.width));
    const ch = Math.max(240, Math.round(rect.height));
    if (pulseCanvas.width !== cw * dpr || pulseCanvas.height !== ch * dpr) {
      pulseCanvas.width = cw * dpr;
      pulseCanvas.height = ch * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = { top: 24, right: 20, bottom: 36, left: 48 };
    const pw = cw - pad.left - pad.right;
    const ph = ch - pad.top - pad.bottom;

    ctx.fillStyle = colors.paper;
    ctx.fillRect(0, 0, cw, ch);

    const yMin = 90;
    const yMax = 170;
    const yOf = (v) => pad.top + ph - ((v - yMin) / (yMax - yMin)) * ph;
    const xOf = (i) => pad.left + (i / (DATA.n_bins - 1)) * pw;

    ctx.font = '700 12px "Chivo", sans-serif';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    [100, 120, 140, 160].forEach((val) => {
      const y = Math.round(yOf(val)) + 0.5;
      ctx.strokeStyle = colors.rule;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + pw, y);
      ctx.stroke();
      ctx.fillStyle = colors.muted;
      ctx.fillText(String(val), pad.left - 10, y);
    });

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    [0, 10, 20, 30, 40, 50].forEach((min) => {
      const x = pad.left + ((min * 60) / DATA.duration_sec) * pw;
      ctx.fillStyle = colors.muted;
      ctx.fillText(`${min}m`, x, pad.top + ph + 10);
    });

    const barW = Math.max(2, pw / DATA.n_bins - 2);
    ctx.fillStyle = colors.paper3;
    for (let i = 0; i < DATA.n_bins; i++) {
      const bh = DATA.bass_curve[i] * ph * 0.32;
      ctx.fillRect(xOf(i) - barW / 2, pad.top + ph - bh, barW, bh);
    }

    ctx.strokeStyle = colors.acid;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < DATA.n_bins; i++) {
      const x = xOf(i);
      const y = yOf(DATA.bpm_bins[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = colors.ember;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < DATA.n_bins; i++) {
      const x = xOf(i);
      const y = yOf(DATA.hr_curve[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const playFrac = Math.max(0, Math.min(1, getGlobalTime() / DATA.duration_sec));
    const px = pad.left + playFrac * pw;
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, pad.top);
    ctx.lineTo(px, pad.top + ph);
    ctx.stroke();

    if (hoverIdx >= 0 && hoverIdx < DATA.n_bins) {
      const hx = xOf(hoverIdx);
      ctx.strokeStyle = colors.acid;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + ph);
      ctx.stroke();

      ctx.fillStyle = colors.ember;
      ctx.fillRect(hx - 4, yOf(DATA.hr_curve[hoverIdx]) - 4, 8, 8);
      ctx.fillStyle = colors.acid;
      ctx.fillRect(hx - 4, yOf(DATA.bpm_bins[hoverIdx]) - 4, 8, 8);
    }
  }

  // Main animation loop
  let prevFrameMs = performance.now();
  function tick(now) {
    const dtSec = Math.min(0.05, Math.max(0.001, (now - prevFrameMs) / 1000));
    prevFrameMs = now;

    if (whipHeat > 0) {
      whipHeat = Math.max(0, whipHeat - 0.025);
    }

    let bassNorm = 0;
    if (isPlaying && analyser && freqData) {
      analyser.getByteFrequencyData(freqData);
      let sum = 0;
      for (let i = 1; i <= 6; i++) sum += freqData[i];
      bassNorm = sum / (6 * 255);
    }

    const heartInterval = 60000 / Math.max(70, currentHr);
    if (!motionPaused && now - lastHeartMs >= heartInterval) {
      lastHeartMs = now;
      heartPump = Math.max(heartPump, 0.72);
      pulseMeterHeart();
    }

    const beatInterval = 60000 / Math.max(115, currentBpm);
    if (isPlaying) {
      const elapsed = now - lastBeatMs;
      if (
        (bassNorm > 0.72 && elapsed > beatInterval * 0.72 && now - lastBassKickMs > 260) ||
        elapsed >= beatInterval
      ) {
        lastBeatMs = now;
        lastBassKickMs = now;
        triggerBeltWhip(false);
      }
      updateTelemetry(getGlobalTime());
    } else if (whipHeat > 0) {
      updateTelemetry(getGlobalTime());
    }

    drawHeartLeashMonitor(bassNorm, dtSec);
    drawWaveform();
    drawPulseChart();
    requestAnimationFrame(tick);
  }

  // Show persistent mini-dock only when hero scrolls out of view
  if (heroSection && miniDock && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        const heroVisible = entries[0]?.isIntersecting ?? true;
        miniDock.hidden = heroVisible;
      },
      { threshold: 0.05 }
    );
    io.observe(heroSection);
  }

  // Events
  playToggle.addEventListener("click", togglePlay);
  if (dockPlay) dockPlay.addEventListener("click", togglePlay);

  whipBoostBtn.addEventListener("click", () => {
    triggerBeltWhip(true);
    updateTelemetry(getGlobalTime());
  });

  muteToggle.addEventListener("click", () => {
    audio.muted = !audio.muted;
    muteToggle.textContent = audio.muted ? "Unmute" : "Mute";
    muteToggle.setAttribute("aria-pressed", String(audio.muted));
  });

  motionToggle.addEventListener("click", () => {
    motionPaused = !motionPaused;
    motionToggle.textContent = motionPaused ? "Resume whip" : "Pause whip";
    motionToggle.setAttribute("aria-pressed", String(motionPaused));
    if (motionPaused) {
      djSprite.src = framePaths[0];
      stageFrame.classList.remove("is-whip");
      if (meterHeart) meterHeart.classList.remove("is-beat");
    }
    whipStatusEl.textContent = leashStatusText();
  });

  // Waveform interactive click, drag, hover, and keyboard seek
  function waveFracFromPointer(e) {
    const rect = waveCanvas.getBoundingClientRect();
    const padX = 12;
    const innerW = Math.max(1, rect.width - padX * 2);
    return Math.max(0, Math.min(1, (e.clientX - rect.left - padX) / innerW));
  }

  waveCanvas.addEventListener("pointerdown", (e) => {
    waveDragging = true;
    waveCanvas.setPointerCapture(e.pointerId);
    const frac = waveFracFromPointer(e);
    waveHoverFrac = frac;
    seekGlobal(frac * DATA.duration_sec, isPlaying);
  });

  waveCanvas.addEventListener("pointermove", (e) => {
    const frac = waveFracFromPointer(e);
    waveHoverFrac = frac;
    const sec = frac * DATA.duration_sec;
    const s = sampleAtTime(sec);
    if (waveHoverInfo) {
      waveHoverInfo.textContent = `Jump to ${fmtTime(sec)} (${s.bpm.toFixed(1)} BPM, ${s.hr} bpm pulse)`;
    }
    if (waveDragging) {
      seekGlobal(sec, isPlaying);
    }
  });

  waveCanvas.addEventListener("pointerup", () => {
    waveDragging = false;
  });

  waveCanvas.addEventListener("pointerleave", () => {
    if (!waveDragging) {
      waveHoverFrac = -1;
      if (waveHoverInfo) {
        waveHoverInfo.textContent = "Click or drag waveform to jump anywhere in the 320 kbps set";
      }
    }
  });

  waveCanvas.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      seekGlobal(getGlobalTime() + 15, isPlaying);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekGlobal(getGlobalTime() - 15, isPlaying);
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      togglePlay();
    }
  });

  audio.addEventListener("ended", () => {
    if (currentPartIdx < AUDIO_PARTS.length - 1) {
      seekGlobal(AUDIO_PARTS[currentPartIdx + 1].start, true);
    } else {
      setPlayUI(false);
    }
  });

  function jumpToSectionTop(sec) {
    seekAndPlay(sec);
    document.getElementById("top").scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth" });
  }

  chapterRows.forEach((row) => {
    row.addEventListener("click", () => jumpToSectionTop(Number(row.dataset.seek)));
  });

  gearJumpBtns.forEach((btn) => {
    btn.addEventListener("click", () => jumpToSectionTop(Number(btn.dataset.seek)));
  });

  jumpFinalBtn.addEventListener("click", () => jumpToSectionTop(3003));

  function chartIndexFromPointer(e) {
    const rect = pulseCanvas.getBoundingClientRect();
    const padLeft = 48;
    const padRight = 20;
    const pw = Math.max(1, rect.width - padLeft - padRight);
    const x = e.clientX - rect.left - padLeft;
    const frac = Math.max(0, Math.min(1, x / pw));
    return Math.min(DATA.n_bins - 1, Math.round(frac * (DATA.n_bins - 1)));
  }

  pulseCanvas.addEventListener("pointermove", (e) => {
    hoverIdx = chartIndexFromPointer(e);
    const sec = Math.round((hoverIdx / (DATA.n_bins - 1)) * DATA.duration_sec);
    const bpm = DATA.bpm_bins[hoverIdx];
    const hr = DATA.hr_curve[hoverIdx];
    chartReadout.textContent = `Minute ${fmtTime(sec)}, ${bpm.toFixed(1)} BPM, ${hr} bpm pulse`;
  });

  pulseCanvas.addEventListener("pointerleave", () => {
    hoverIdx = -1;
    updateTelemetry(getGlobalTime());
  });

  pulseCanvas.addEventListener("click", (e) => {
    const idx = chartIndexFromPointer(e);
    const sec = Math.round((idx / (DATA.n_bins - 1)) * DATA.duration_sec);
    seekAndPlay(sec);
  });

  // Initial render
  updateTelemetry(0);
  drawWaveform();
  drawPulseChart();
  requestAnimationFrame(tick);
})();
