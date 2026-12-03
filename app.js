(() => {
  const DATA = window.MIX_DATA;
  if (!DATA) return;

  const audio = document.getElementById("mix-audio");
  const playToggle = document.getElementById("play-toggle");
  const playLabel = document.getElementById("play-label");
  const playIcon = document.getElementById("play-icon");
  const whipBoostBtn = document.getElementById("whip-boost");
  const muteToggle = document.getElementById("mute-toggle");
  const motionToggle = document.getElementById("motion-toggle");
  const scrub = document.getElementById("audio-scrub");
  const timeDisplay = document.getElementById("time-display");
  const liveBpmEl = document.getElementById("live-bpm");
  const liveHrEl = document.getElementById("live-hr");
  const meterHeart = document.getElementById("meter-heart");
  const whipStatusEl = document.getElementById("whip-status");
  const stageFrame = document.getElementById("stage-frame");
  const djSprite = document.getElementById("dj-sprite");
  const ecgCanvas = document.getElementById("ecg-canvas");
  const pulseCanvas = document.getElementById("pulse-canvas");
  const chartReadout = document.getElementById("chart-readout");
  const kicksCountEl = document.getElementById("kicks-count");
  const chapterRows = Array.from(document.querySelectorAll(".chapter-row"));
  const gearJumpBtns = Array.from(document.querySelectorAll(".gear-jump"));
  const jumpFinalBtn = document.getElementById("jump-final");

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

  // 11x10 pixel heart sprite bitmap (matches the Alex Herasimovich pixel heart mark)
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

  // Read live theme colours from CSS tokens so canvas stays 100% tokenized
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

  // Live state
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
  let ecgPhase = 0;
  let leashPull = 0; // 0 = slack, 1 = snapped taut by Alex's belt whip
  let heartPump = 0; // 0..1 scale pulse on heart
  let activeWhipTimeout = null;
  let heartBeatTimeout = null;
  let hoverIdx = -1;

  const ecgPoints = new Float32Array(135);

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
    ecgPhase = 1.0;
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
    playLabel.textContent = playing ? "Pause mix" : "Play the mix";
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
        // ignore if media not yet seekable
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
          // autoplay may be blocked before user gesture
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

  async function seekAndPlay(sec) {
    seekGlobal(sec, true);
  }

  function updateTelemetry(sec) {
    const s = sampleAtTime(sec);
    currentBpm = s.bpm;
    const targetHr = Math.min(176, Math.round(s.hr + whipHeat));
    currentHr = targetHr;

    liveBpmEl.textContent = String(Math.round(currentBpm));
    liveHrEl.textContent = String(currentHr);
    scrub.value = String(Math.floor(sec));
    timeDisplay.textContent = `${fmtTime(sec)} / ${DATA.duration_label}`;
    whipStatusEl.textContent = leashStatusText();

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

  // Draw crisp 16-bit pixel heart at (cx, cy) with pixel size `px`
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
    // Tiny retro pixel glint on upper-left lobe
    ctx.fillStyle = highlightCol;
    ctx.fillRect(x0 + 2 * px, y0 + 2 * px, px, px);
    ctx.fillRect(x0 + 1 * px, y0 + 3 * px, px, px);
  }

  // Draw the Live Heart-on-a-Leash + ECG Monitor inside the cabinet
  function drawHeartLeashMonitor(bassLevel) {
    const ctx = ecgCanvas.getContext("2d");
    const w = ecgCanvas.width;
    const h = ecgCanvas.height;

    // Smoothly decay leash snap & heart pump
    leashPull = Math.max(0, leashPull - 0.065);
    heartPump = Math.max(0, heartPump - 0.08);

    // Shift ECG history left
    for (let i = 0; i < ecgPoints.length - 1; i++) {
      ecgPoints[i] = ecgPoints[i + 1];
    }

    let val = 0;
    if (ecgPhase > 0.72) val = 0.92;
    else if (ecgPhase > 0.54) val = -0.45;
    else if (ecgPhase > 0.36) val = 0.24;
    else val = Math.sin(performance.now() * 0.015) * 0.03 + bassLevel * 0.08;
    ecgPhase = Math.max(0, ecgPhase - 0.095);
    ecgPoints[ecgPoints.length - 1] = val;

    ctx.fillStyle = colors.paper;
    ctx.fillRect(0, 0, w, h);

    const midY = Math.round(h * 0.52);
    const leashStartX = 24;
    const ecgStartX = 228;

    // Subtle divider between leash chamber and ECG wave
    ctx.strokeStyle = colors.rule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ecgStartX, midY + 0.5);
    ctx.lineTo(w, midY + 0.5);
    ctx.stroke();

    // Live FFT frequency bars subtly behind ECG section
    if (analyser && freqData && isPlaying) {
      analyser.getByteFrequencyData(freqData);
      const bars = 20;
      const ecgW = w - ecgStartX;
      const bw = ecgW / bars;
      ctx.fillStyle = colors.paper3;
      for (let i = 0; i < bars; i++) {
        const mag = freqData[i * 2] / 255;
        const bh = mag * h * 0.72;
        ctx.fillRect(ecgStartX + i * bw + 2, h - bh, bw - 4, bh);
      }
    }

    // 1. LEFT ZONE: Alex's buckle anchor + pixel leash + tethered pixel heart
    // Heart snaps leftward toward Alex when leashPull spikes!
    const tension = Math.min(1, leashPull + (isPlaying ? 0.25 : 0));
    const heartX = Math.round(176 - leashPull * 28);
    const heartY = midY + Math.round(Math.sin(performance.now() * 0.04) * leashPull * 2);

    // Draw buckle ring on far left (Alex's end of the belt leash)
    ctx.fillStyle = colors.ink;
    ctx.fillRect(10, midY - 9, 14, 18);
    ctx.fillStyle = colors.paper;
    ctx.fillRect(14, midY - 5, 6, 10);
    ctx.fillStyle = leashPull > 0.35 ? colors.acid : colors.ember;
    ctx.fillRect(20, midY - 3, 6, 6);

    // Draw stepped pixel leather leash stretching from buckle (24) to heart collar (heartX - 20)
    const leashEndX = heartX - 18;
    const segments = 26;
    const sag = (1 - tension) * 16; // sags when loose, snaps straight & tight on kick!
    ctx.fillStyle = leashPull > 0.4 ? colors.acid : colors.ember;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const x = Math.round(leashStartX + t * (leashEndX - leashStartX));
      const curveY = 4 * t * (1 - t) * sag;
      const vibY = leashPull > 0.25 ? Math.sin(t * Math.PI * 5 + performance.now() * 0.08) * leashPull * 4 : 0;
      const y = Math.round((midY + curveY + vibY) / 3) * 3;
      // Dark leather strap core + bright ember/acid top edge
      ctx.fillStyle = colors.paper3;
      ctx.fillRect(x, y + 3, 5, 4);
      ctx.fillStyle = leashPull > 0.4 ? colors.acid : colors.ember;
      ctx.fillRect(x, y, 5, 3);
    }

    // Spark pixels popping off the leash when Alex cracks the belt!
    if (leashPull > 0.45 && !motionPaused) {
      ctx.fillStyle = colors.acid;
      const sx = Math.round((leashStartX + leashEndX) * 0.55);
      ctx.fillRect(sx - 6, midY - 14, 4, 4);
      ctx.fillRect(sx + 8, midY + 10, 4, 4);
      ctx.fillStyle = colors.ink;
      ctx.fillRect(sx + 2, midY - 18, 3, 3);
    }

    // Collar clasp attached to the heart
    ctx.fillStyle = colors.ink;
    ctx.fillRect(heartX - 22, heartY - 4, 6, 8);

    // Draw the tethered 16-bit pixel heart pumping on every beat!
    const px = heartPump > 0.35 ? 4 : 3;
    const isRedline = currentHr >= 158;
    const heartFill = (heartPump > 0.5 && isRedline) ? colors.acid : colors.ember;
    drawPixelHeart(ctx, heartX, heartY, px, heartFill, colors.ink);

    // 2. RIGHT ZONE: Live ECG heart-rate trace streaming out of the heart
    const ecgW = w - ecgStartX - 6;
    const amp = h * 0.4;
    ctx.strokeStyle = isRedline ? colors.acid : colors.ember;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < ecgPoints.length; i++) {
      const x = ecgStartX + (i / (ecgPoints.length - 1)) * ecgW;
      const y = midY - ecgPoints[i] * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Leading live pixel square
    const lastY = midY - ecgPoints[ecgPoints.length - 1] * amp;
    ctx.fillStyle = colors.acid;
    ctx.fillRect(w - 7, lastY - 3, 5, 6);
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

    // Sub-bass bars
    const barW = Math.max(2, pw / DATA.n_bins - 2);
    ctx.fillStyle = colors.paper3;
    for (let i = 0; i < DATA.n_bins; i++) {
      const bh = DATA.bass_curve[i] * ph * 0.32;
      ctx.fillRect(xOf(i) - barW / 2, pad.top + ph - bh, barW, bh);
    }

    // Track BPM curve (Acid)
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

    // Leashed heart pulse curve (Ember)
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

    // Playhead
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
  function tick(now) {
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

    // Heart pulses at live BPM (beats faster as Alex tightens the leash!)
    const heartInterval = 60000 / Math.max(70, currentHr);
    if (!motionPaused && now - lastHeartMs >= heartInterval) {
      lastHeartMs = now;
      ecgPhase = 1.0;
      heartPump = Math.max(heartPump, 0.72);
      pulseMeterHeart();
    }

    // Alex whips on every track kick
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

    drawHeartLeashMonitor(bassNorm);
    drawPulseChart();
    requestAnimationFrame(tick);
  }

  // Events
  playToggle.addEventListener("click", togglePlay);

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

  scrub.addEventListener("input", () => {
    const t = Number(scrub.value);
    if (Number.isFinite(t)) {
      seekGlobal(t, isPlaying);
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
  drawPulseChart();
  requestAnimationFrame(tick);
})();
