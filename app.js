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
  const whipStatusEl = document.getElementById("whip-status");
  const stageFrame = document.getElementById("stage-frame");
  const djSprite = document.getElementById("dj-sprite");
  const ecgCanvas = document.getElementById("ecg-canvas");
  const pulseCanvas = document.getElementById("pulse-canvas");
  const chartReadout = document.getElementById("chart-readout");
  const chapterRows = Array.from(document.querySelectorAll(".chapter-row"));
  const jumpFinalBtn = document.getElementById("jump-final");

  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let motionPaused = prefersReduced;
  if (motionPaused) {
    motionToggle.textContent = "Resume whip";
    motionToggle.setAttribute("aria-pressed", "true");
  }

  // Preload 4 pixel-art belt-whip frames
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

  // Read live theme colours from CSS tokens so canvas matches tokens.css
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

  // State
  let isPlaying = false;
  let audioCtx = null;
  let analyser = null;
  let freqData = null;
  let audioWired = false;
  let currentBpm = DATA.median_bpm;
  let currentHr = DATA.run_telemetry.avg_hr_bpm;
  let whipHeat = 0; // rises on manual cracks or high-BPM playing, lifts HR toward 163+
  let beatCount = 0;
  let lastBeatMs = performance.now();
  let lastHeartMs = performance.now();
  let lastBassKickMs = 0;
  let ecgPhase = 0;
  let activeWhipTimeout = null;
  let hoverIdx = -1;

  const ecgPoints = new Float32Array(180);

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
      hr: DATA.hr_curve[idx] ?? DATA.run_telemetry.avg_hr_bpm,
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
      // Fallback gracefully to deterministic BPM clock if CORS/file:// blocks MediaElementSource
      audioWired = false;
    }
  }

  // Synthesize a punchy 8-bit whip/kick snap when user clicks "Crack belt" while paused
  function playWhipSnap() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      // Short filtered noise crack + low punch
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(48, now + 0.09);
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

  function triggerBeltWhip(manual = false) {
    beatCount += 1;
    ecgPhase = 1.0;

    if (manual) {
      whipHeat = Math.min(68, whipHeat + 8);
      if (!isPlaying) playWhipSnap();
    } else {
      whipHeat = Math.min(14, whipHeat + 1.1);
    }

    if (motionPaused && !manual) return;

    // 4-frame crisp pixel whip sequence: cock-back (1) -> SMACK (2) -> rebound (3) -> stance (0)
    const beatMs = Math.max(320, Math.round(60000 / Math.max(110, currentBpm)));
    clearTimeout(activeWhipTimeout);

    djSprite.src = framePaths[2];
    stageFrame.classList.add("is-whip");
    whipStatusEl.textContent = currentHr >= 158 ? "Redline whip" : "On the beat";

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
      whipStatusEl.textContent = "Standby";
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

  async function seekAndPlay(sec) {
    wireWebAudio();
    if (audioCtx && audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    audio.currentTime = Math.max(0, Math.min(DATA.duration_sec - 1, sec));
    updateTelemetry(audio.currentTime);
    try {
      await audio.play();
      setPlayUI(true);
      triggerBeltWhip(false);
    } catch {
      // still update UI even if autoplay rejected
    }
  }

  function updateTelemetry(sec) {
    const s = sampleAtTime(sec);
    currentBpm = s.bpm;
    // Live heart rate combines real Strava curve at this timestamp + live whip boost
    const targetHr = Math.min(176, Math.round(s.hr + whipHeat));
    currentHr = targetHr;

    liveBpmEl.textContent = String(Math.round(currentBpm));
    liveHrEl.textContent = String(currentHr);
    scrub.value = String(Math.floor(sec));
    timeDisplay.textContent = `${fmtTime(sec)} / ${DATA.duration_label}`;

    // Highlight active chapter row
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

  // Draw live ECG strip inside cabinet
  function drawECG(bassLevel) {
    const ctx = ecgCanvas.getContext("2d");
    const w = ecgCanvas.width;
    const h = ecgCanvas.height;

    // Shift left
    for (let i = 0; i < ecgPoints.length - 1; i++) {
      ecgPoints[i] = ecgPoints[i + 1];
    }

    // Generate crisp QRS heart-pulse spike on every beat
    let val = 0;
    if (ecgPhase > 0.72) {
      val = 0.92; // R-peak up
    } else if (ecgPhase > 0.54) {
      val = -0.45; // S-dip down
    } else if (ecgPhase > 0.36) {
      val = 0.24; // T-wave recovery
    } else {
      val = (Math.sin(performance.now() * 0.015) * 0.03) + bassLevel * 0.08;
    }
    ecgPhase = Math.max(0, ecgPhase - 0.09);
    ecgPoints[ecgPoints.length - 1] = val;

    ctx.fillStyle = colors.paper;
    ctx.fillRect(0, 0, w, h);

    // Subtle baseline grid
    ctx.strokeStyle = colors.rule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(h * 0.58) + 0.5);
    ctx.lineTo(w, Math.round(h * 0.58) + 0.5);
    ctx.stroke();

    // Live frequency bars subtly behind ECG when playing
    if (analyser && freqData && isPlaying) {
      analyser.getByteFrequencyData(freqData);
      const bars = 24;
      const bw = w / bars;
      ctx.fillStyle = colors.paper3;
      for (let i = 0; i < bars; i++) {
        const mag = freqData[i * 2] / 255;
        const bh = mag * h * 0.75;
        ctx.fillRect(i * bw + 2, h - bh, bw - 4, bh);
      }
    }

    // Draw ECG polyline
    const mid = h * 0.58;
    const amp = h * 0.44;
    ctx.strokeStyle = currentHr >= 158 ? colors.acid : colors.ember;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < ecgPoints.length; i++) {
      const x = (i / (ecgPoints.length - 1)) * w;
      const y = mid - ecgPoints[i] * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Leading dot at live edge
    const lastY = mid - ecgPoints[ecgPoints.length - 1] * amp;
    ctx.fillStyle = colors.acid;
    ctx.fillRect(w - 5, lastY - 3, 5, 6);
  }

  // Draw Section 3 Telemetry Chart (BPM vs Strava HR + Bass bars)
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

    // Y-axis range: 90 to 170 (fits both 120-136 BPM and 94-163 HR on one honest shared scale!)
    const yMin = 90;
    const yMax = 170;
    const yOf = (v) => pad.top + ph - ((v - yMin) / (yMax - yMin)) * ph;
    const xOf = (i) => pad.left + (i / (DATA.n_bins - 1)) * pw;

    // Horizontal gridlines & labels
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

    // X-axis minute labels
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    [0, 10, 20, 30, 40, 50].forEach((min) => {
      const x = pad.left + ((min * 60) / DATA.duration_sec) * pw;
      ctx.fillStyle = colors.muted;
      ctx.fillText(`${min}m`, x, pad.top + ph + 10);
    });

    // Sub-bass bars along bottom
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

    // Runner HR curve (Ember)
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

    // Live audio playhead
    const playFrac = Math.max(0, Math.min(1, (audio.currentTime || 0) / DATA.duration_sec));
    const px = pad.left + playFrac * pw;
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, pad.top);
    ctx.lineTo(px, pad.top + ph);
    ctx.stroke();

    // Hover indicator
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

  // Animation loop: real audio bass beat detection + tempo clock + ECG redraw
  function tick(now) {
    // Decay manual whip heat gently over time
    if (whipHeat > 0) {
      whipHeat = Math.max(0, whipHeat - 0.025);
    }

    let bassNorm = 0;
    if (isPlaying && analyser && freqData) {
      analyser.getByteFrequencyData(freqData);
      // Sub-bass / kick bins 1..6 (~40-180 Hz)
      let sum = 0;
      for (let i = 1; i <= 6; i++) sum += freqData[i];
      bassNorm = sum / (6 * 255);
    }

    // Heart ECG trace pulses at the live runner heart rate (faster as belt whips!)
    const heartInterval = 60000 / Math.max(70, currentHr);
    if (!motionPaused && now - lastHeartMs >= heartInterval) {
      lastHeartMs = now;
      ecgPhase = 1.0;
    }

    const beatInterval = 60000 / Math.max(115, currentBpm);
    if (isPlaying) {
      // Trigger on strong live bass kick if at least 72% of beat elapsed, else fall back cleanly to tempo grid
      const elapsed = now - lastBeatMs;
      if (
        (bassNorm > 0.72 && elapsed > beatInterval * 0.72 && now - lastBassKickMs > 260) ||
        elapsed >= beatInterval
      ) {
        lastBeatMs = now;
        lastBassKickMs = now;
        triggerBeltWhip(false);
      }
      updateTelemetry(audio.currentTime || 0);
    } else if (whipHeat > 0) {
      updateTelemetry(audio.currentTime || 0);
    }

    drawECG(bassNorm);
    drawPulseChart();
    requestAnimationFrame(tick);
  }

  // Event bindings
  playToggle.addEventListener("click", togglePlay);

  whipBoostBtn.addEventListener("click", () => {
    triggerBeltWhip(true);
    updateTelemetry(audio.currentTime || 0);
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
      whipStatusEl.textContent = "Whip paused";
    } else {
      whipStatusEl.textContent = isPlaying ? "On the beat" : "Standby";
    }
  });

  scrub.addEventListener("input", () => {
    const t = Number(scrub.value);
    if (Number.isFinite(t)) {
      audio.currentTime = t;
      updateTelemetry(t);
    }
  });

  audio.addEventListener("ended", () => setPlayUI(false));

  // Chapter rows click-to-jump
  chapterRows.forEach((row) => {
    row.addEventListener("click", () => {
      const t = Number(row.dataset.seek);
      seekAndPlay(t);
      document.getElementById("top").scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth" });
    });
  });

  // Final kick CTA button
  jumpFinalBtn.addEventListener("click", () => {
    seekAndPlay(3003);
    document.getElementById("top").scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth" });
  });

  // Interactive chart hover & click-to-seek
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
    updateTelemetry(audio.currentTime || 0);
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
