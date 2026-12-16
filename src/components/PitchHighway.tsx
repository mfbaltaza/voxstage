import { useEffect, useRef } from 'react';
import { LoaderCircle, Mic, MicOff } from 'lucide-react';
import { TELEMETRY_HISTORY_SIZE, telemetryBuffer } from '../audio/telemetry';
import { isMidiInScale, midiToNoteName } from '../music/scales';
import { useAppStore } from '../store/useAppStore';

export interface PitchHighwayProps {
  className?: string;
}

// ---------------------------------------------------------------------------
// Visual tuning
// ---------------------------------------------------------------------------

const HISTORY_WINDOW_SEC = 4.5;
const HISTORY_WINDOW_MS = HISTORY_WINDOW_SEC * 1000;
const DEFAULT_CENTER_MIDI = 60; // C4 → default visible range C3–C5 (MIDI 48–72)
const MIN_CENTER_MIDI = 44;
const MAX_CENTER_MIDI = 70;
const RANGE_SEMITONES = 24;
const CORNER_RADIUS = 22;

const COLOR_ON_PITCH = '#34d399';
const COLOR_CLOSE = '#fbbf24';
const COLOR_OFF = '#fb7185';

type Rgb = readonly [number, number, number];
const RGB_ON_PITCH: Rgb = [52, 211, 153];
const RGB_CLOSE: Rgb = [251, 191, 36];
const RGB_OFF: Rgb = [251, 113, 133];

const FONT_SANS =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FONT_MONO =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function rgba(rgb: Rgb, alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function formatCents(cents: number): string {
  if (!Number.isFinite(cents)) return '0¢';
  const rounded = Math.round(cents);
  if (rounded === 0) return '0¢';
  return `${rounded > 0 ? '+' : '-'}${Math.abs(rounded)}¢`;
}

function formatHz(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) return '— Hz';
  return `${Math.round(hz)} Hz`;
}

/**
 * Iconic 60fps HTML5 Canvas Pitch Highway.
 *
 * Reads `telemetryBuffer` directly inside requestAnimationFrame — this
 * component NEVER triggers React state updates per frame.
 */
export function PitchHighway({ className = '' }: PitchHighwayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // The only reactive subscription: toggles the idle "connect mic" overlay.
  const micStatus = useAppStore((s) => s.micStatus);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let disposed = false;

    // ----- Wall-clock arrival tracking for the shared telemetry ring buffer -----
    // (Independent of whatever clock `frame.timestamp` uses.)
    const N = TELEMETRY_HISTORY_SIZE;
    const slotWall = new Float64Array(N);
    slotWall.fill(-Infinity);
    let lastSeq = telemetryBuffer.frameSeq;
    let lastArrivalWall = 0;

    // ----- Smoothed visual state -----
    let centerMidi = DEFAULT_CENTER_MIDI;
    let targetCenterMidi = DEFAULT_CENTER_MIDI;
    let flashLevel = 0;
    let flashMidi = DEFAULT_CENTER_MIDI;
    let lastFrameWall = 0;
    let frameCount = 0;
    const spectrumSmooth = new Float32Array(Math.max(1, telemetryBuffer.spectrum.length));
    const medianScratch: number[] = [];

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const nextW = Math.max(1, Math.round(rect.width));
      const nextH = Math.max(1, Math.round(rect.height));
      const nextDpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      if (nextW === width && nextH === height && nextDpr === dpr) return;
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    };

    resize();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(container);
    }
    window.addEventListener('resize', resize);

    const tick = (rafNow: number) => {
      if (disposed) return;
      rafId = requestAnimationFrame(tick);

      const now = rafNow;
      const dt = lastFrameWall > 0 ? clamp((now - lastFrameWall) / 1000, 0.001, 0.05) : 1 / 60;
      lastFrameWall = now;
      frameCount += 1;

      const buf = telemetryBuffer;

      // =====================================================================
      // 1. Observe newly arrived telemetry frames and stamp them on our clock
      // =====================================================================
      const seq = buf.frameSeq;
      if (seq !== lastSeq) {
        const rawDelta = seq > lastSeq ? seq - lastSeq : Math.max(1, buf.count);
        const delta = Math.min(rawDelta, N);
        const sinceLast = lastArrivalWall > 0 ? now - lastArrivalWall : 16.67;
        let stepMs: number;
        if (lastArrivalWall <= 0 || sinceLast > 150) stepMs = 16.67;
        else stepMs = clamp(sinceLast / delta, 4, 34);
        const writeIndex = buf.writeIndex;
        for (let k = 0; k < delta; k += 1) {
          const slot = (((writeIndex - 1 - k) % N) + N) % N;
          slotWall[slot] = now - k * stepMs;
        }
        lastSeq = seq;
        lastArrivalWall = now;
      }

      if (width < 120 || height < 80) return;

      const st = useAppStore.getState();
      const { keyRoot, scale, autotuneEnabled } = st.vocalFx;
      const micReady = st.micStatus === 'ready' && !st.micMuted;

      // =====================================================================
      // 2. Auto-center the 2-octave window around the singer's median MIDI
      // =====================================================================
      if (frameCount % 30 === 0) {
        medianScratch.length = 0;
        const count = Math.min(buf.count, N);
        const start = (((buf.writeIndex - count) % N) + N) % N;
        for (let i = 0; i < count; i += 1) {
          const slot = (start + i) % N;
          const born = slotWall[slot];
          if (born === -Infinity || now - born > HISTORY_WINDOW_MS) continue;
          const f = buf.history[slot];
          if (f.voiced && Number.isFinite(f.detectedMidi) && f.detectedMidi > 24 && f.detectedMidi < 108) {
            medianScratch.push(f.detectedMidi);
          }
        }
        if (medianScratch.length >= 8) {
          medianScratch.sort((a, b) => a - b);
          const median = medianScratch[medianScratch.length >> 1];
          targetCenterMidi = clamp(median, MIN_CENTER_MIDI, MAX_CENTER_MIDI);
        }
      }
      centerMidi += (targetCenterMidi - centerMidi) * (1 - Math.exp(-dt / 0.9));

      // =====================================================================
      // 3. Geometry
      // =====================================================================
      const compact = width < 480;
      const railW = compact ? 40 : 52;
      const spectrumH = clamp(height * 0.075, 16, 26);
      const plotTop = 14;
      const plotBottom = Math.max(plotTop + 40, height - spectrumH - 12);
      const plotH = plotBottom - plotTop;
      const laneH = plotH / RANGE_SEMITONES;
      const lowMidi = centerMidi - RANGE_SEMITONES / 2;
      const highMidi = centerMidi + RANGE_SEMITONES / 2;
      const playheadX = Math.min(width - 8, Math.max(railW + 60, Math.round(width * 0.78)));
      const spanPx = Math.max(1, playheadX - railW);
      const midiToY = (midi: number) => plotTop + ((highMidi - midi) / RANGE_SEMITONES) * plotH;
      const clampY = (y: number) => clamp(y, plotTop, plotBottom);

      // =====================================================================
      // 4. Live frame analysis
      // =====================================================================
      const liveFrame = buf.latest;
      const liveFresh = micReady && lastArrivalWall > 0 && now - lastArrivalWall < 350;
      const liveVoiced =
        liveFresh &&
        liveFrame.voiced &&
        Number.isFinite(liveFrame.detectedMidi) &&
        liveFrame.detectedMidi > 24 &&
        liveFrame.detectedMidi < 108;
      const liveCents = Number.isFinite(liveFrame.centsError) ? liveFrame.centsError : 999;
      const liveAbsCents = Math.abs(liveCents);
      const liveOnPitch = liveVoiced && liveAbsCents <= 35;
      const hasSnap = Number.isFinite(liveFrame.targetMidi) && liveFrame.targetMidi > 0;
      const snapMidi = hasSnap ? liveFrame.targetMidi : liveFrame.detectedMidi;

      if (liveOnPitch) {
        flashLevel += (1 - flashLevel) * (1 - Math.exp(-dt * 10));
        flashMidi = Math.round(snapMidi);
      } else {
        flashLevel += (0 - flashLevel) * (1 - Math.exp(-dt * 5));
      }

      // =====================================================================
      // 5. Paint
      // =====================================================================
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      ctx.save();
      roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, CORNER_RADIUS);
      ctx.clip();

      // ----- Backdrop -----
      const bg = ctx.createLinearGradient(0, 0, 0, height);
      bg.addColorStop(0, 'rgba(10, 11, 30, 0.94)');
      bg.addColorStop(0.55, 'rgba(8, 9, 24, 0.92)');
      bg.addColorStop(1, 'rgba(6, 7, 18, 0.96)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      const amb = ctx.createRadialGradient(
        playheadX,
        plotTop,
        0,
        playheadX,
        plotTop,
        Math.max(width, height) * 0.78
      );
      amb.addColorStop(0, 'rgba(145, 70, 255, 0.20)');
      amb.addColorStop(0.45, 'rgba(34, 211, 238, 0.05)');
      amb.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = amb;
      ctx.fillRect(0, 0, width, height);

      // ----- Pitch lanes -----
      const laneGrad = ctx.createLinearGradient(railW, 0, width, 0);
      laneGrad.addColorStop(0, 'rgba(145, 70, 255, 0.36)');
      laneGrad.addColorStop(0.55, 'rgba(34, 211, 238, 0.28)');
      laneGrad.addColorStop(1, 'rgba(255, 46, 147, 0.22)');
      const rootGrad = ctx.createLinearGradient(railW, 0, width, 0);
      rootGrad.addColorStop(0, 'rgba(196, 181, 253, 0.95)');
      rootGrad.addColorStop(0.5, 'rgba(145, 70, 255, 0.72)');
      rootGrad.addColorStop(1, 'rgba(34, 211, 238, 0.64)');

      const minLane = Math.floor(lowMidi);
      const maxLane = Math.ceil(highMidi);
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = midiToY(midi);
        if (y < plotTop - laneH || y > plotBottom + laneH) continue;
        const pc = (((midi - keyRoot) % 12) + 12) % 12;
        const inScale = isMidiInScale(midi, keyRoot, scale);
        const isRoot = pc === 0;

        const bandTop = Math.max(plotTop, y - laneH / 2);
        const bandBottom = Math.min(plotBottom, y + laneH / 2);
        if (bandBottom > bandTop) {
          if (isRoot) ctx.fillStyle = 'rgba(145, 70, 255, 0.15)';
          else if (inScale) ctx.fillStyle = 'rgba(34, 211, 238, 0.055)';
          else ctx.fillStyle = 'rgba(148, 163, 184, 0.018)';
          ctx.fillRect(railW, bandTop, width - railW, bandBottom - bandTop);
        }

        if (y >= plotTop - 1 && y <= plotBottom + 1) {
          if (isRoot) {
            ctx.strokeStyle = rootGrad;
            ctx.lineWidth = 1.6;
            ctx.shadowColor = 'rgba(145, 70, 255, 0.85)';
            ctx.shadowBlur = 8;
          } else if (inScale) {
            ctx.strokeStyle = laneGrad;
            ctx.lineWidth = 1;
            ctx.shadowBlur = 0;
          } else {
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
            ctx.lineWidth = 1;
            ctx.shadowBlur = 0;
          }
          ctx.beginPath();
          ctx.moveTo(railW, y);
          ctx.lineTo(width, y);
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;

      // ----- Build ribbon paths chronologically (oldest → newest) -----
      const rawPath = new Path2D();
      const targetPath = new Path2D();
      let rawPen = false;
      let targetPen = false;
      const count = Math.min(buf.count, N);
      const startSlot = (((buf.writeIndex - count) % N) + N) % N;

      for (let i = 0; i < count; i += 1) {
        const slot = (startSlot + i) % N;
        const born = slotWall[slot];
        if (born === -Infinity) continue;
        const age = now - born;
        if (age > HISTORY_WINDOW_MS || age < -50) {
          rawPen = false;
          targetPen = false;
          continue;
        }
        const f = buf.history[slot];
        const x = playheadX - (Math.max(0, age) / HISTORY_WINDOW_MS) * spanPx;
        if (x < railW - 2) {
          rawPen = false;
          targetPen = false;
          continue;
        }

        if (f.voiced && Number.isFinite(f.detectedMidi) && f.detectedMidi > 24 && f.detectedMidi < 108) {
          const y = clampY(midiToY(f.detectedMidi));
          if (rawPen) rawPath.lineTo(x, y);
          else {
            rawPath.moveTo(x, y);
            rawPen = true;
          }
        } else {
          rawPen = false;
        }

        if (
          autotuneEnabled &&
          f.voiced &&
          Number.isFinite(f.targetMidi) &&
          f.targetMidi > 24 &&
          f.targetMidi < 108
        ) {
          const y = clampY(midiToY(f.targetMidi));
          if (targetPen) targetPath.lineTo(x, y);
          else {
            targetPath.moveTo(x, y);
            targetPen = true;
          }
        } else {
          targetPen = false;
        }
      }

      // ----- Plot region (ribbons, flashes, playhead, live markers) -----
      ctx.save();
      ctx.beginPath();
      ctx.rect(railW, 0, width - railW, plotBottom + 6);
      ctx.clip();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Raw vocal trace: thin translucent cyan/white ribbon
      const rawMain = ctx.createLinearGradient(railW, 0, playheadX, 0);
      rawMain.addColorStop(0, 'rgba(103, 232, 249, 0.08)');
      rawMain.addColorStop(0.55, 'rgba(125, 240, 255, 0.42)');
      rawMain.addColorStop(1, 'rgba(224, 247, 255, 0.88)');
      const rawSoft = ctx.createLinearGradient(railW, 0, playheadX, 0);
      rawSoft.addColorStop(0, 'rgba(34, 211, 238, 0.03)');
      rawSoft.addColorStop(1, 'rgba(34, 211, 238, 0.16)');

      ctx.strokeStyle = rawSoft;
      ctx.lineWidth = 8;
      ctx.stroke(rawPath);
      ctx.strokeStyle = rawMain;
      ctx.lineWidth = 2.4;
      ctx.shadowColor = 'rgba(103, 232, 249, 0.65)';
      ctx.shadowBlur = 9;
      ctx.stroke(rawPath);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(240, 253, 255, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke(rawPath);

      // Autotuned target trace: glowing neon violet-to-magenta ribbon
      if (autotuneEnabled) {
        const tgtMain = ctx.createLinearGradient(railW, 0, playheadX, 0);
        tgtMain.addColorStop(0, 'rgba(255, 46, 147, 0.14)');
        tgtMain.addColorStop(0.45, 'rgba(192, 38, 211, 0.74)');
        tgtMain.addColorStop(0.8, 'rgba(168, 85, 247, 0.96)');
        tgtMain.addColorStop(1, 'rgba(240, 171, 252, 1)');
        const tgtSoft = ctx.createLinearGradient(railW, 0, playheadX, 0);
        tgtSoft.addColorStop(0, 'rgba(255, 46, 147, 0)');
        tgtSoft.addColorStop(1, 'rgba(192, 38, 211, 0.24)');

        ctx.strokeStyle = tgtSoft;
        ctx.lineWidth = 11;
        ctx.stroke(targetPath);
        ctx.strokeStyle = tgtMain;
        ctx.lineWidth = 3.2;
        ctx.shadowColor = 'rgba(217, 70, 239, 0.95)';
        ctx.shadowBlur = 16;
        ctx.stroke(targetPath);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(253, 230, 255, 0.75)';
        ctx.lineWidth = 1.1;
        ctx.stroke(targetPath);
      }

      // Lane highlight flash when singing on-pitch
      if (flashLevel > 0.02) {
        const fy = midiToY(flashMidi);
        const bandH = laneH * 0.92;
        const flashGrad = ctx.createLinearGradient(railW, 0, width, 0);
        flashGrad.addColorStop(0, 'rgba(52, 211, 153, 0)');
        flashGrad.addColorStop(0.25, rgba(RGB_ON_PITCH, 0.16 * flashLevel));
        flashGrad.addColorStop(0.78, rgba([34, 211, 238], 0.34 * flashLevel));
        flashGrad.addColorStop(1, rgba(RGB_ON_PITCH, 0.18 * flashLevel));
        ctx.fillStyle = flashGrad;
        roundRectPath(
          ctx,
          railW + 2,
          fy - bandH / 2,
          width - railW - 4,
          bandH,
          Math.min(10, bandH / 2)
        );
        ctx.fill();

        ctx.strokeStyle = rgba([167, 243, 208], 0.55 * flashLevel);
        ctx.lineWidth = 1.25;
        ctx.shadowColor = 'rgba(52, 211, 153, 0.9)';
        ctx.shadowBlur = 10 * flashLevel;
        ctx.beginPath();
        ctx.moveTo(railW, fy);
        ctx.lineTo(playheadX, fy);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      // Vertical playhead line
      const phGrad = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
      phGrad.addColorStop(0, 'rgba(34, 211, 238, 0)');
      phGrad.addColorStop(0.12, 'rgba(34, 211, 238, 0.75)');
      phGrad.addColorStop(0.5, 'rgba(145, 70, 255, 0.85)');
      phGrad.addColorStop(0.88, 'rgba(255, 46, 147, 0.75)');
      phGrad.addColorStop(1, 'rgba(255, 46, 147, 0)');
      ctx.strokeStyle = phGrad;
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(145, 70, 255, 0.9)';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(playheadX, plotTop);
      ctx.lineTo(playheadX, plotBottom);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Live markers at the playhead
      const snapY = liveVoiced ? clampY(midiToY(snapMidi)) : 0;
      const liveY = liveVoiced ? clampY(midiToY(liveFrame.detectedMidi)) : 0;

      if (liveVoiced && autotuneEnabled) {
        ctx.beginPath();
        ctx.arc(playheadX, snapY, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#f0abfc';
        ctx.shadowColor = 'rgba(217, 70, 239, 0.95)';
        ctx.shadowBlur = 14;
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      if (liveVoiced) {
        const orbRgb: Rgb = liveOnPitch ? RGB_ON_PITCH : liveAbsCents <= 65 ? RGB_CLOSE : RGB_OFF;
        const orbHex = liveOnPitch ? COLOR_ON_PITCH : liveAbsCents <= 65 ? COLOR_CLOSE : COLOR_OFF;
        const pulse = 0.5 + 0.5 * Math.sin(now / 150);

        const haloR = 30 + pulse * 4;
        const halo = ctx.createRadialGradient(playheadX, liveY, 0, playheadX, liveY, haloR);
        halo.addColorStop(0, rgba(orbRgb, 0.62));
        halo.addColorStop(0.45, rgba(orbRgb, 0.22));
        halo.addColorStop(1, rgba(orbRgb, 0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(playheadX, liveY, haloR, 0, Math.PI * 2);
        ctx.fill();

        if (liveOnPitch) {
          const ringT = (now % 900) / 900;
          ctx.strokeStyle = rgba(RGB_ON_PITCH, 0.55 * (1 - ringT));
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(playheadX, liveY, 9 + ringT * 16, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(playheadX, liveY, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = orbHex;
        ctx.shadowBlur = 16;
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.beginPath();
        ctx.arc(playheadX, liveY, 6.5, 0, Math.PI * 2);
        ctx.strokeStyle = orbHex;
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }

      // Playhead cap
      ctx.fillStyle = '#c4b5fd';
      ctx.beginPath();
      ctx.moveTo(playheadX - 5.5, plotTop - 9);
      ctx.lineTo(playheadX + 5.5, plotTop - 9);
      ctx.lineTo(playheadX, plotTop - 1.5);
      ctx.closePath();
      ctx.fill();

      ctx.restore(); // end plot clip

      // ----- Reactive spectrum bars along the bottom edge -----
      const barsBottom = height - 8;
      const barsMaxH = Math.max(6, spectrumH - 4);
      const padX = 14;
      const usableW = Math.max(10, width - padX * 2);
      const nBars = Math.min(buf.spectrum.length, spectrumSmooth.length);
      const step = usableW / Math.max(1, nBars);
      const barW = Math.max(1.2, step * 0.62);
      const specActive = buf.isPlaying || micReady;
      const specGrad = ctx.createLinearGradient(padX, 0, width - padX, 0);
      specGrad.addColorStop(0, 'rgba(34, 211, 238, 0.88)');
      specGrad.addColorStop(0.5, 'rgba(145, 70, 255, 0.92)');
      specGrad.addColorStop(1, 'rgba(255, 46, 147, 0.88)');
      ctx.fillStyle = specGrad;
      for (let i = 0; i < nBars; i += 1) {
        const raw = specActive ? clamp(buf.spectrum[i] / 255, 0, 1) : 0;
        const target = clamp(Math.pow(raw, 0.88) * 1.12, 0, 1);
        const cur = spectrumSmooth[i] + (target - spectrumSmooth[i]) * Math.min(1, dt * 16);
        spectrumSmooth[i] = cur;
        const h = 1.5 + cur * barsMaxH;
        const x = padX + i * step + (step - barW) / 2;
        ctx.globalAlpha = 0.26 + cur * 0.64;
        roundRectPath(ctx, x, barsBottom - h, barW, h, Math.min(barW / 2, 2));
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // ----- Left note rail (drawn over ribbon tails for legibility) -----
      const railGrad = ctx.createLinearGradient(0, 0, railW + 14, 0);
      railGrad.addColorStop(0, 'rgba(6, 7, 18, 0.97)');
      railGrad.addColorStop(0.7, 'rgba(6, 7, 18, 0.84)');
      railGrad.addColorStop(1, 'rgba(6, 7, 18, 0)');
      ctx.fillStyle = railGrad;
      ctx.fillRect(0, 0, railW + 14, plotBottom + 4);

      const railLine = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
      railLine.addColorStop(0, 'rgba(148, 163, 184, 0)');
      railLine.addColorStop(0.15, 'rgba(167, 139, 250, 0.38)');
      railLine.addColorStop(0.85, 'rgba(34, 211, 238, 0.3)');
      railLine.addColorStop(1, 'rgba(148, 163, 184, 0)');
      ctx.strokeStyle = railLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(railW + 0.5, plotTop);
      ctx.lineTo(railW + 0.5, plotBottom);
      ctx.stroke();

      const fontSize = compact ? 10 : 11;
      ctx.font = `700 ${fontSize}px ${FONT_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      const rootLabels: { midi: number; y: number }[] = [];
      const otherLabels: { midi: number; y: number }[] = [];
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = midiToY(midi);
        if (y < plotTop + 5 || y > plotBottom - 5) continue;
        if (!isMidiInScale(midi, keyRoot, scale)) continue;
        const pc = (((midi - keyRoot) % 12) + 12) % 12;
        if (pc === 0) rootLabels.push({ midi, y });
        else otherLabels.push({ midi, y });
      }

      const drawnLabelYs: number[] = [];
      // Skip labels that would crowd a neighbour (adjacent in-scale lanes only
      // get labeled when the highway is tall enough for crisp, uncramped text).
      const minGap = fontSize - 1;
      const drawLabel = (label: { midi: number; y: number }, isRoot: boolean) => {
        for (let i = 0; i < drawnLabelYs.length; i += 1) {
          if (Math.abs(drawnLabelYs[i] - label.y) < minGap) return;
        }
        drawnLabelYs.push(label.y);
        ctx.fillStyle = isRoot ? '#ede9fe' : 'rgba(203, 213, 225, 0.68)';
        if (isRoot) {
          ctx.shadowColor = 'rgba(145, 70, 255, 0.85)';
          ctx.shadowBlur = 8;
        }
        ctx.fillText(midiToNoteName(label.midi), railW - 10, label.y + 0.5);
        ctx.shadowBlur = 0;
        if (isRoot) {
          ctx.fillStyle = '#c4b5fd';
          ctx.fillRect(railW - 6, label.y - 1, 4, 2);
        }
      };
      for (let i = 0; i < rootLabels.length; i += 1) drawLabel(rootLabels[i], true);
      for (let i = 0; i < otherLabels.length; i += 1) drawLabel(otherLabels[i], false);

      // ----- Active note pill beside the playhead -----
      if (liveVoiced) {
        const pillW = compact ? 112 : 128;
        const pillH = compact ? 42 : 46;
        let px = playheadX + 14;
        let onRight = true;
        if (px + pillW > width - 8) {
          px = playheadX - 14 - pillW;
          onRight = false;
        }
        px = clamp(px, railW + 6, Math.max(railW + 6, width - pillW - 8));
        const py = clamp(
          liveY - pillH / 2,
          plotTop - 2,
          Math.max(plotTop - 2, plotBottom - pillH + 2)
        );

        const isClose = liveAbsCents <= 65;
        const tierRgb: Rgb = liveOnPitch ? RGB_ON_PITCH : isClose ? RGB_CLOSE : RGB_OFF;
        const tierHex = liveOnPitch ? COLOR_ON_PITCH : isClose ? COLOR_CLOSE : COLOR_OFF;

        // Subtle connector from orb to pill
        ctx.strokeStyle = rgba(tierRgb, 0.45);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        if (onRight) {
          ctx.moveTo(playheadX + 7, liveY);
          ctx.lineTo(px, clamp(liveY, py + 9, py + pillH - 9));
        } else {
          ctx.moveTo(playheadX - 7, liveY);
          ctx.lineTo(px + pillW, clamp(liveY, py + 9, py + pillH - 9));
        }
        ctx.stroke();

        roundRectPath(ctx, px, py, pillW, pillH, 12);
        ctx.fillStyle = 'rgba(8, 9, 24, 0.93)';
        ctx.shadowColor = rgba(tierRgb, 0.45);
        ctx.shadowBlur = 18;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = rgba(tierRgb, 0.62);
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.font = `800 ${compact ? 15 : 17}px ${FONT_SANS}`;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(midiToNoteName(Math.round(liveFrame.detectedMidi)), px + 12, py + (compact ? 19 : 21));

        ctx.textAlign = 'right';
        ctx.font = `800 ${compact ? 11 : 12}px ${FONT_MONO}`;
        ctx.fillStyle = tierHex;
        ctx.fillText(formatCents(liveCents), px + pillW - 12, py + (compact ? 19 : 21));

        ctx.textAlign = 'left';
        ctx.font = `600 ${compact ? 10 : 11}px ${FONT_MONO}`;
        ctx.fillStyle = 'rgba(203, 213, 225, 0.74)';
        const hz =
          Number.isFinite(liveFrame.detectedHz) && liveFrame.detectedHz > 0
            ? liveFrame.detectedHz
            : liveFrame.targetHz;
        ctx.fillText(formatHz(hz), px + 12, py + (compact ? 34 : 38));
      }

      // ----- Gentle hint when the mic is live but nobody is singing -----
      if (micReady && !liveVoiced) {
        const midY = midiToY(centerMidi);
        const breathe = 0.5 + 0.5 * Math.sin(now / 420);
        ctx.beginPath();
        ctx.arc(playheadX, midY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(196, 181, 253, ${(0.35 + 0.3 * breathe).toFixed(3)})`;
        ctx.shadowColor = 'rgba(145, 70, 255, 0.9)';
        ctx.shadowBlur = 12;
        ctx.fill();
        ctx.shadowBlur = 0;

        const hintX = railW + (playheadX - railW) * 0.5;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `600 11px ${FONT_SANS}`;
        ctx.fillStyle = 'rgba(203, 213, 225, 0.5)';
        ctx.fillText(
          st.isPlaying ? 'Sing along to light up the ribbon' : 'Vocal practice — sing to light up the ribbon',
          hintX,
          plotTop + 17
        );
      }

      // ----- Inner border highlight -----
      roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, CORNER_RADIUS);
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.24)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.restore(); // end rounded clip
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, []);

  const notReady = micStatus !== 'ready';

  return (
    // Fills whatever stage slot the layout gives it (h-full/w-full); all
    // positioning per stage layout is handled by the parent stage.
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden rounded-[22px] bg-[#070812] shadow-[0_20px_60px_rgba(0,0,0,0.55)] ${className}`}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        role="img"
        aria-label="Live scrolling pitch highway showing your vocal pitch trace and autotuned target ribbon"
      />

      {notReady && (
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <div className="flex max-w-md flex-col items-center gap-3 rounded-2xl border border-violet-400/25 bg-[#0a0b1e]/85 px-6 py-5 text-center shadow-[0_0_60px_rgba(145,70,255,0.3)] backdrop-blur-xl">
            <div className="relative flex h-12 w-12 items-center justify-center rounded-full border border-violet-300/30 bg-gradient-to-br from-violet-500/35 via-fuchsia-500/20 to-cyan-400/25 text-cyan-100 shadow-[0_0_28px_rgba(145,70,255,0.5)]">
              {micStatus === 'connecting' ? (
                <LoaderCircle className="h-5 w-5 animate-spin" />
              ) : micStatus === 'error' ? (
                <MicOff className="h-5 w-5 text-rose-300" />
              ) : (
                <Mic className="h-5 w-5" />
              )}
              {micStatus === 'idle' && (
                <span className="absolute inset-0 animate-ping rounded-full border border-fuchsia-400/40" />
              )}
            </div>
            <div>
              <p className="text-sm font-extrabold tracking-tight text-white sm:text-base">
                Connect Mic to Light Up the Pitch Highway
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-300/75 sm:text-[13px]">
                {micStatus === 'connecting'
                  ? 'Requesting microphone access…'
                  : micStatus === 'error'
                    ? 'Microphone unavailable. Check browser permissions or pick another input device, then connect again.'
                    : 'Your live vocal trace and neon autotuned target ribbon will glow here in real time.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default PitchHighway;
