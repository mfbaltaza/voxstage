import { useEffect, useRef } from 'react';
import { LoaderCircle, Mic, MicOff } from 'lucide-react';
import { TELEMETRY_HISTORY_SIZE, telemetryBuffer } from '../audio/telemetry';
import { isMidiInScale, midiToNoteName } from '../music/scales';
import { useAppStore } from '../store/useAppStore';
import type { ScaleId } from '../types';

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
const CORNER_RADIUS = 12;

const COLOR_ON_PITCH = '#34d399';
const COLOR_CLOSE = '#f5a623';
const COLOR_OFF = '#e5484d';

type Rgb = readonly [number, number, number];
const RGB_ON_PITCH: Rgb = [52, 211, 153];
const RGB_CLOSE: Rgb = [245, 166, 35];
const RGB_OFF: Rgb = [229, 72, 77];

const FONT_SANS =
  '"DM Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_MONO =
  '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

// Precomputed spectrum gamma LUT (avoids Math.pow per bar per frame).
const SPECTRUM_LUT = new Float32Array(256);
for (let i = 0; i < 256; i += 1) {
  const v = Math.pow(i / 255, 0.88) * 1.12;
  SPECTRUM_LUT[i] = v > 1 ? 1 : v;
}

// Precomputed pill/connector color strings per pitch tier (avoids per-frame rgba() template strings).
const TIER_CONNECTOR = [
  'rgba(52, 211, 153, 0.45)',
  'rgba(245, 166, 35, 0.45)',
  'rgba(229, 72, 77, 0.45)',
] as const;
const TIER_PILL_GLOW = [
  'rgba(52, 211, 153, 0.16)',
  'rgba(245, 166, 35, 0.16)',
  'rgba(229, 72, 77, 0.16)',
] as const;
const TIER_PILL_BORDER = [
  'rgba(52, 211, 153, 0.62)',
  'rgba(245, 166, 35, 0.62)',
  'rgba(229, 72, 77, 0.62)',
] as const;
const TIER_HEX = [COLOR_ON_PITCH, COLOR_CLOSE, COLOR_OFF] as const;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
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

function formatCents(rounded: number): string {
  if (!Number.isFinite(rounded) || rounded === 0) return '0¢';
  return `${rounded > 0 ? '+' : '-'}${Math.abs(rounded)}¢`;
}

function formatHz(rounded: number): string {
  if (!Number.isFinite(rounded) || rounded <= 0) return '— Hz';
  return `${rounded} Hz`;
}

/** Pre-render a soft radial halo sprite once so live orbs never allocate radial gradients per frame. */
function createHaloSprite(rgb: Rgb, size = 80): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (g) {
    const half = size / 2;
    const grad = g.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.62)`);
    grad.addColorStop(0.45, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.22)`);
    grad.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  return c;
}

interface CachedGradients {
  width: number;
  height: number;
  railW: number;
  playheadX: number;
  plotTop: number;
  plotBottom: number;
  bgGrad: CanvasGradient;
  laneGrad: CanvasGradient;
  rootGrad: CanvasGradient;
  phGrad: CanvasGradient;
  railGrad: CanvasGradient;
  railLine: CanvasGradient;
  rawMain: CanvasGradient;
  rawSoft: CanvasGradient;
  tgtMain: CanvasGradient;
  tgtSoft: CanvasGradient;
  flashGrad: CanvasGradient;
  specGrad: CanvasGradient;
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
  // Reactive subscriptions: toggle idle "connect mic" strip & open audio check.
  const micStatus = useAppStore((s) => s.micStatus);
  const setAudioCheckOpen = useAppStore((s) => s.setAudioCheckOpen);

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
    let idleTimerId = 0;
    let disposed = false;
    let isRunning = false;
    let needsPaint = true;

    // ----- Offscreen static/semi-static layers -----
    const bgCanvas = document.createElement('canvas');
    const bgCtx = bgCanvas.getContext('2d');
    const railCanvas = document.createElement('canvas');
    const railCtx = railCanvas.getContext('2d');
    let cachedLayerW = -1;
    let cachedLayerH = -1;
    let cachedLayerDpr = -1;
    let cachedKeyRoot = -1;
    let cachedScale: ScaleId | '' = '';
    let cachedCenterKey = -999999;

    // Pre-rendered orb halo sprites (0 = on-pitch, 1 = close, 2 = off)
    const haloSprites: readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement] = [
      createHaloSprite(RGB_ON_PITCH),
      createHaloSprite(RGB_CLOSE),
      createHaloSprite(RGB_OFF),
    ];

    // Cached scale pitch-class mask (12 entries, rebuilt only when keyRoot/scale changes)
    const scaleMask = new Uint8Array(12);
    let scaleMaskKeyRoot = -1;
    let scaleMaskScale: ScaleId | '' = '';
    const ensureScaleMask = (keyRoot: number, scale: ScaleId) => {
      if (scaleMaskKeyRoot === keyRoot && scaleMaskScale === scale) return;
      scaleMaskKeyRoot = keyRoot;
      scaleMaskScale = scale;
      for (let pc = 0; pc < 12; pc += 1) {
        scaleMask[pc] = isMidiInScale(60 + pc, keyRoot, scale) ? 1 : 0;
      }
    };

    // Cached resize-dependent gradients
    let grads: CachedGradients | null = null;

    // ----- Wall-clock arrival tracking for the shared telemetry ring buffer -----
    const N = TELEMETRY_HISTORY_SIZE;
    const slotWall = new Float64Array(N);
    slotWall.fill(-Infinity);
    let lastSeq = telemetryBuffer.frameSeq;
    let lastArrivalWall = 0;

    // ----- Pre-allocated scratch buffers (zero per-frame heap allocations) -----
    const spectrumSmooth = new Float32Array(Math.max(1, telemetryBuffer.spectrum.length));
    const medianScratch = new Float64Array(N);
    const rawXs = new Float32Array(N);
    const rawYs = new Float32Array(N);
    const rawMove = new Uint8Array(N);
    const tgtXs = new Float32Array(N);
    const tgtYs = new Float32Array(N);
    const tgtMove = new Uint8Array(N);
    // Label scratch for offscreen rail rebuilds
    const rootLabelMidi = new Int32Array(40);
    const rootLabelY = new Float32Array(40);
    const otherLabelMidi = new Int32Array(40);
    const otherLabelY = new Float32Array(40);
    const drawnLabelYs = new Float32Array(40);

    // Cached formatted pill strings (only re-formatted when integer changes)
    let lastPillMidi = -999;
    let lastPillNoteText = '';
    let lastPillCents = -99999;
    let lastPillCentsText = '0¢';
    let lastPillHz = -99999;
    let lastPillHzText = '— Hz';

    // ----- Smoothed visual state -----
    let centerMidi = DEFAULT_CENTER_MIDI;
    let targetCenterMidi = DEFAULT_CENTER_MIDI;
    let flashLevel = 0;
    let flashMidi = DEFAULT_CENTER_MIDI;
    let lastFrameWall = 0;
    let frameCount = 0;

    const ensureGradients = (
      w: number,
      h: number,
      railW: number,
      playheadX: number,
      plotTop: number,
      plotBottom: number
    ): CachedGradients => {
      if (
        grads &&
        grads.width === w &&
        grads.height === h &&
        grads.railW === railW &&
        grads.playheadX === playheadX &&
        grads.plotTop === plotTop &&
        grads.plotBottom === plotBottom
      ) {
        return grads;
      }

      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, 'rgba(18, 18, 22, 0.96)');
      bgGrad.addColorStop(1, 'rgba(12, 12, 14, 0.98)');

      const laneGrad = ctx.createLinearGradient(railW, 0, w, 0);
      laneGrad.addColorStop(0, 'rgba(242, 239, 233, 0.16)');
      laneGrad.addColorStop(0.7, 'rgba(242, 239, 233, 0.12)');
      laneGrad.addColorStop(1, 'rgba(242, 239, 233, 0.05)');

      const rootGrad = ctx.createLinearGradient(railW, 0, w, 0);
      rootGrad.addColorStop(0, 'rgba(245, 166, 35, 0.75)');
      rootGrad.addColorStop(0.75, 'rgba(245, 166, 35, 0.45)');
      rootGrad.addColorStop(1, 'rgba(245, 166, 35, 0.18)');

      const phGrad = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
      phGrad.addColorStop(0, 'rgba(245, 166, 35, 0)');
      phGrad.addColorStop(0.15, 'rgba(245, 166, 35, 0.75)');
      phGrad.addColorStop(0.5, 'rgba(253, 230, 138, 0.9)');
      phGrad.addColorStop(0.85, 'rgba(52, 211, 153, 0.75)');
      phGrad.addColorStop(1, 'rgba(52, 211, 153, 0)');

      const railGrad = ctx.createLinearGradient(0, 0, railW + 12, 0);
      railGrad.addColorStop(0, 'rgba(14, 14, 18, 0.98)');
      railGrad.addColorStop(0.75, 'rgba(14, 14, 18, 0.86)');
      railGrad.addColorStop(1, 'rgba(14, 14, 18, 0)');

      const railLine = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
      railLine.addColorStop(0, 'rgba(148, 163, 184, 0)');
      railLine.addColorStop(0.15, 'rgba(245, 166, 35, 0.3)');
      railLine.addColorStop(0.85, 'rgba(56, 189, 248, 0.22)');
      railLine.addColorStop(1, 'rgba(148, 163, 184, 0)');

      const rawMain = ctx.createLinearGradient(railW, 0, playheadX, 0);
      rawMain.addColorStop(0, 'rgba(103, 232, 249, 0.08)');
      rawMain.addColorStop(0.55, 'rgba(125, 240, 255, 0.42)');
      rawMain.addColorStop(1, 'rgba(224, 247, 255, 0.88)');

      const rawSoft = ctx.createLinearGradient(railW, 0, playheadX, 0);
      rawSoft.addColorStop(0, 'rgba(34, 211, 238, 0.03)');
      rawSoft.addColorStop(1, 'rgba(34, 211, 238, 0.16)');

      const tgtMain = ctx.createLinearGradient(railW, 0, playheadX, 0);
      tgtMain.addColorStop(0, 'rgba(245, 166, 35, 0.14)');
      tgtMain.addColorStop(0.55, 'rgba(245, 166, 35, 0.78)');
      tgtMain.addColorStop(1, 'rgba(253, 230, 138, 0.98)');

      const tgtSoft = ctx.createLinearGradient(railW, 0, playheadX, 0);
      tgtSoft.addColorStop(0, 'rgba(245, 166, 35, 0)');
      tgtSoft.addColorStop(1, 'rgba(245, 166, 35, 0.22)');

      const flashGrad = ctx.createLinearGradient(railW, 0, w, 0);
      flashGrad.addColorStop(0, 'rgba(52, 211, 153, 0)');
      flashGrad.addColorStop(0.25, 'rgba(52, 211, 153, 0.16)');
      flashGrad.addColorStop(0.78, 'rgba(34, 211, 238, 0.34)');
      flashGrad.addColorStop(1, 'rgba(52, 211, 153, 0.18)');

      const padX = 12;
      const specGrad = ctx.createLinearGradient(padX, 0, w - padX, 0);
      specGrad.addColorStop(0, 'rgba(56, 189, 248, 0.72)');
      specGrad.addColorStop(0.5, 'rgba(245, 166, 35, 0.85)');
      specGrad.addColorStop(1, 'rgba(52, 211, 153, 0.78)');

      grads = {
        width: w,
        height: h,
        railW,
        playheadX,
        plotTop,
        plotBottom,
        bgGrad,
        laneGrad,
        rootGrad,
        phGrad,
        railGrad,
        railLine,
        rawMain,
        rawSoft,
        tgtMain,
        tgtSoft,
        flashGrad,
        specGrad,
      };
      return grads;
    };

    /** Shared batched backdrop + pitch lanes + playhead renderer (used for offscreen cache & panning). */
    const drawBgAndLanes = (
      targetCtx: CanvasRenderingContext2D,
      w: number,
      h: number,
      keyRoot: number,
      scale: ScaleId,
      curCenterMidi: number,
      railW: number,
      plotTop: number,
      plotBottom: number,
      plotH: number,
      laneH: number,
      playheadX: number,
      g: CachedGradients
    ): void => {
      const lowMidi = curCenterMidi - RANGE_SEMITONES / 2;
      const highMidi = curCenterMidi + RANGE_SEMITONES / 2;
      const minLane = Math.floor(lowMidi);
      const maxLane = Math.ceil(highMidi);
      ensureScaleMask(keyRoot, scale);

      targetCtx.save();
      roundRectPath(targetCtx, 0.5, 0.5, w - 1, h - 1, CORNER_RADIUS);
      targetCtx.clip();

      targetCtx.fillStyle = g.bgGrad;
      targetCtx.fillRect(0, 0, w, h);

      const invRange = plotH / RANGE_SEMITONES;
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = plotTop + (highMidi - midi) * invRange;
        if (y < plotTop - laneH || y > plotBottom + laneH) continue;
        const pc = ((midi % 12) + 12) % 12;
        const isRoot = (((midi - keyRoot) % 12) + 12) % 12 === 0;
        const inScale = scaleMask[pc] === 1;

        const bandTop = y - laneH * 0.5 > plotTop ? y - laneH * 0.5 : plotTop;
        const bandBottom = y + laneH * 0.5 < plotBottom ? y + laneH * 0.5 : plotBottom;
        if (bandBottom > bandTop) {
          if (isRoot) targetCtx.fillStyle = 'rgba(245, 166, 35, 0.09)';
          else if (inScale) targetCtx.fillStyle = 'rgba(242, 239, 233, 0.025)';
          else targetCtx.fillStyle = 'rgba(0, 0, 0, 0.14)';
          targetCtx.fillRect(railW, bandTop, w - railW, bandBottom - bandTop);
        }
      }

      targetCtx.beginPath();
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = plotTop + (highMidi - midi) * invRange;
        if (y < plotTop - 1 || y > plotBottom + 1) continue;
        if (scaleMask[((midi % 12) + 12) % 12] === 1) continue;
        targetCtx.moveTo(railW, y);
        targetCtx.lineTo(w, y);
      }
      targetCtx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
      targetCtx.lineWidth = 1;
      targetCtx.stroke();

      targetCtx.beginPath();
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = plotTop + (highMidi - midi) * invRange;
        if (y < plotTop - 1 || y > plotBottom + 1) continue;
        const pc = ((midi % 12) + 12) % 12;
        if (scaleMask[pc] === 0 || (((midi - keyRoot) % 12) + 12) % 12 === 0) continue;
        targetCtx.moveTo(railW, y);
        targetCtx.lineTo(w, y);
      }
      targetCtx.strokeStyle = g.laneGrad;
      targetCtx.lineWidth = 1;
      targetCtx.stroke();

      targetCtx.beginPath();
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = plotTop + (highMidi - midi) * invRange;
        if (y < plotTop - 1 || y > plotBottom + 1) continue;
        if ((((midi - keyRoot) % 12) + 12) % 12 !== 0) continue;
        targetCtx.moveTo(railW, y);
        targetCtx.lineTo(w, y);
      }
      targetCtx.strokeStyle = 'rgba(245, 166, 35, 0.16)';
      targetCtx.lineWidth = 4.5;
      targetCtx.stroke();
      targetCtx.strokeStyle = g.rootGrad;
      targetCtx.lineWidth = 1.4;
      targetCtx.stroke();

      targetCtx.beginPath();
      targetCtx.moveTo(playheadX, plotTop);
      targetCtx.lineTo(playheadX, plotBottom);
      targetCtx.strokeStyle = 'rgba(245, 166, 35, 0.18)';
      targetCtx.lineWidth = 5.5;
      targetCtx.stroke();
      targetCtx.strokeStyle = g.phGrad;
      targetCtx.lineWidth = 1.75;
      targetCtx.stroke();

      targetCtx.fillStyle = '#f5a623';
      targetCtx.beginPath();
      targetCtx.moveTo(playheadX - 4.5, plotTop - 6);
      targetCtx.lineTo(playheadX + 4.5, plotTop - 6);
      targetCtx.lineTo(playheadX, plotTop - 1);
      targetCtx.closePath();
      targetCtx.fill();

      roundRectPath(targetCtx, 0.5, 0.5, w - 1, h - 1, CORNER_RADIUS);
      targetCtx.strokeStyle = 'rgba(38, 38, 44, 0.95)';
      targetCtx.lineWidth = 1;
      targetCtx.stroke();

      targetCtx.restore();
    };

    const drawNoteRail = (
      targetCtx: CanvasRenderingContext2D,
      w: number,
      h: number,
      keyRoot: number,
      scale: ScaleId,
      curCenterMidi: number,
      compact: boolean,
      railW: number,
      plotTop: number,
      plotBottom: number,
      plotH: number,
      g: CachedGradients
    ): void => {
      const lowMidi = curCenterMidi - RANGE_SEMITONES / 2;
      const highMidi = curCenterMidi + RANGE_SEMITONES / 2;
      const minLane = Math.floor(lowMidi);
      const maxLane = Math.ceil(highMidi);

      targetCtx.save();
      roundRectPath(targetCtx, 0.5, 0.5, w - 1, h - 1, CORNER_RADIUS);
      targetCtx.clip();

      targetCtx.fillStyle = g.railGrad;
      targetCtx.fillRect(0, 0, railW + 12, plotBottom + 4);

      targetCtx.strokeStyle = g.railLine;
      targetCtx.lineWidth = 1;
      targetCtx.beginPath();
      targetCtx.moveTo(railW + 0.5, plotTop);
      targetCtx.lineTo(railW + 0.5, plotBottom);
      targetCtx.stroke();

      const fontSize = compact ? 10 : 11;
      targetCtx.font = `700 ${fontSize}px ${FONT_SANS}`;
      targetCtx.textAlign = 'right';
      targetCtx.textBaseline = 'middle';

      let rootCount = 0;
      let otherCount = 0;
      for (let midi = minLane; midi <= maxLane; midi += 1) {
        const y = plotTop + ((highMidi - midi) / RANGE_SEMITONES) * plotH;
        if (y < plotTop + 5 || y > plotBottom - 5) continue;
        if (!isMidiInScale(midi, keyRoot, scale)) continue;
        const pc = (((midi - keyRoot) % 12) + 12) % 12;
        if (pc === 0) {
          if (rootCount < rootLabelMidi.length) {
            rootLabelMidi[rootCount] = midi;
            rootLabelY[rootCount] = y;
            rootCount += 1;
          }
        } else if (otherCount < otherLabelMidi.length) {
          otherLabelMidi[otherCount] = midi;
          otherLabelY[otherCount] = y;
          otherCount += 1;
        }
      }

      let drawnCount = 0;
      const minGap = fontSize - 1;
      const drawLabel = (midi: number, y: number, isRoot: boolean) => {
        for (let i = 0; i < drawnCount; i += 1) {
          if (Math.abs(drawnLabelYs[i] - y) < minGap) return;
        }
        if (drawnCount < drawnLabelYs.length) {
          drawnLabelYs[drawnCount] = y;
          drawnCount += 1;
        }
        targetCtx.fillStyle = isRoot ? '#F5A623' : 'rgba(242, 239, 233, 0.62)';
        targetCtx.fillText(midiToNoteName(midi), railW - 10, y + 0.5);
        if (isRoot) {
          targetCtx.fillRect(railW - 6, y - 1, 4, 2);
        }
      };

      for (let i = 0; i < rootCount; i += 1) drawLabel(rootLabelMidi[i], rootLabelY[i], true);
      for (let i = 0; i < otherCount; i += 1) drawLabel(otherLabelMidi[i], otherLabelY[i], false);

      targetCtx.restore();
    };

    const rebuildStaticLayers = (
      w: number,
      h: number,
      curDpr: number,
      keyRoot: number,
      scale: ScaleId,
      curCenterMidi: number,
      compact: boolean,
      railW: number,
      plotTop: number,
      plotBottom: number,
      plotH: number,
      laneH: number,
      playheadX: number,
      g: CachedGradients
    ): void => {
      const centerKey = Math.round(curCenterMidi * 8);
      if (
        cachedLayerW === w &&
        cachedLayerH === h &&
        cachedLayerDpr === curDpr &&
        cachedKeyRoot === keyRoot &&
        cachedScale === scale &&
        cachedCenterKey === centerKey
      ) {
        return;
      }

      cachedLayerW = w;
      cachedLayerH = h;
      cachedLayerDpr = curDpr;
      cachedKeyRoot = keyRoot;
      cachedScale = scale;
      cachedCenterKey = centerKey;

      const pw = Math.max(1, Math.round(w * curDpr));
      const ph = Math.max(1, Math.round(h * curDpr));
      const railLayerW = Math.min(w, railW + 14);
      const railPw = Math.max(1, Math.round(railLayerW * curDpr));
      if (bgCanvas.width !== pw || bgCanvas.height !== ph) {
        bgCanvas.width = pw;
        bgCanvas.height = ph;
      }
      if (railCanvas.width !== railPw || railCanvas.height !== ph) {
        railCanvas.width = railPw;
        railCanvas.height = ph;
      }

      if (bgCtx) {
        bgCtx.setTransform(curDpr, 0, 0, curDpr, 0, 0);
        bgCtx.clearRect(0, 0, w, h);
        drawBgAndLanes(
          bgCtx,
          w,
          h,
          keyRoot,
          scale,
          curCenterMidi,
          railW,
          plotTop,
          plotBottom,
          plotH,
          laneH,
          playheadX,
          g
        );
      }

      if (railCtx) {
        railCtx.setTransform(curDpr, 0, 0, curDpr, 0, 0);
        railCtx.clearRect(0, 0, railLayerW, h);
        drawNoteRail(
          railCtx,
          w,
          h,
          keyRoot,
          scale,
          curCenterMidi,
          compact,
          railW,
          plotTop,
          plotBottom,
          plotH,
          g
        );
      }
    };

    const scheduleLoop = () => {
      if (disposed || isRunning) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      isRunning = true;
      lastFrameWall = 0;
      rafId = requestAnimationFrame(tick);
    };

    const pauseLoop = () => {
      if (!isRunning) return;
      isRunning = false;
      cancelAnimationFrame(rafId);
      rafId = 0;
    };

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
      cachedLayerW = -1;
      needsPaint = true;
      scheduleLoop();
    };

    const tick = (rafNow: number) => {
      if (disposed) {
        isRunning = false;
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        isRunning = false;
        return;
      }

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
        needsPaint = true;
      }

      if (width < 120 || height < 44) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const st = useAppStore.getState();
      const { keyRoot, scale, autotuneEnabled } = st.vocalFx;
      const micReady = st.micStatus === 'ready' && !st.micMuted;
      const active = micReady || st.isPlaying || buf.isPlaying;

      // =====================================================================
      // 2. Auto-center the 2-octave window around the singer's median MIDI
      // =====================================================================
      if (active && frameCount % 30 === 0) {
        let medLen = 0;
        const count = Math.min(buf.count, N);
        const start = (((buf.writeIndex - count) % N) + N) % N;
        for (let i = 0; i < count; i += 1) {
          const slot = (start + i) % N;
          const born = slotWall[slot];
          if (born === -Infinity || now - born > HISTORY_WINDOW_MS) continue;
          const f = buf.history[slot];
          if (f.voiced && Number.isFinite(f.detectedMidi) && f.detectedMidi > 24 && f.detectedMidi < 108) {
            medianScratch[medLen] = f.detectedMidi;
            medLen += 1;
          }
        }
        if (medLen >= 8) {
          // Insertion sort in-place on scratch view (medLen <= 320, zero allocations).
          for (let i = 1; i < medLen; i += 1) {
            const v = medianScratch[i];
            let j = i - 1;
            while (j >= 0 && medianScratch[j] > v) {
              medianScratch[j + 1] = medianScratch[j];
              j -= 1;
            }
            medianScratch[j + 1] = v;
          }
          const median = medianScratch[medLen >> 1];
          const nextTarget = clamp(median, MIN_CENTER_MIDI, MAX_CENTER_MIDI);
          if (Math.abs(nextTarget - targetCenterMidi) >= 3) {
            targetCenterMidi = nextTarget;
          }
        }
      }
      const centerDelta = targetCenterMidi - centerMidi;
      if (Math.abs(centerDelta) > 0.05) {
        centerMidi += centerDelta * (1 - Math.exp(-dt / 0.45));
        needsPaint = true;
      } else if (centerDelta !== 0) {
        centerMidi = targetCenterMidi;
      }

      // =====================================================================
      // 3. Geometry
      // =====================================================================
      const compact = width < 480;
      const shortStrip = height < 92;
      const railW = compact ? 38 : 48;
      const spectrumH = shortStrip ? 0 : clamp(height * 0.14, 12, 18);
      const plotTop = shortStrip ? 6 : 8;
      const plotBottom = Math.max(plotTop + 28, height - spectrumH - (shortStrip ? 6 : 8));
      const plotH = plotBottom - plotTop;
      const laneH = plotH / RANGE_SEMITONES;
      const highMidi = centerMidi + RANGE_SEMITONES / 2;
      const invRangePlotH = plotH / RANGE_SEMITONES;
      const playheadX = Math.min(width - 8, Math.max(railW + 60, Math.round(width * 0.78)));
      const spanPx = Math.max(1, playheadX - railW);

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
      } else if (flashLevel > 0.005) {
        flashLevel += (0 - flashLevel) * (1 - Math.exp(-dt * 5));
        if (flashLevel <= 0.005) flashLevel = 0;
      }

      // =====================================================================
      // 5. Build ribbon vertex arrays (zero allocations)
      // =====================================================================
      let rawLen = 0;
      let tgtLen = 0;
      let rawPen = false;
      let targetPen = false;
      const count = Math.min(buf.count, N);
      const startSlot = (((buf.writeIndex - count) % N) + N) % N;
      const invWindowSpan = spanPx / HISTORY_WINDOW_MS;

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
        const x = playheadX - (age > 0 ? age : 0) * invWindowSpan;
        if (x < railW - 2) {
          rawPen = false;
          targetPen = false;
          continue;
        }

        if (f.voiced && Number.isFinite(f.detectedMidi) && f.detectedMidi > 24 && f.detectedMidi < 108) {
          const y = clamp(plotTop + (highMidi - f.detectedMidi) * invRangePlotH, plotTop, plotBottom);
          rawXs[rawLen] = x;
          rawYs[rawLen] = y;
          rawMove[rawLen] = rawPen ? 0 : 1;
          rawLen += 1;
          rawPen = true;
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
          const y = clamp(plotTop + (highMidi - f.targetMidi) * invRangePlotH, plotTop, plotBottom);
          tgtXs[tgtLen] = x;
          tgtYs[tgtLen] = y;
          tgtMove[tgtLen] = targetPen ? 0 : 1;
          tgtLen += 1;
          targetPen = true;
        } else {
          targetPen = false;
        }
      }

      // Update spectrum smoothing and check if any bars are still settling
      let spectrumAnimating = false;
      const nBars = Math.min(buf.spectrum.length, spectrumSmooth.length);
      if (spectrumH > 0) {
        const specActive = buf.isPlaying || micReady;
        const alpha = dt * 16 < 1 ? dt * 16 : 1;
        for (let i = 0; i < nBars; i += 1) {
          const target = specActive ? SPECTRUM_LUT[buf.spectrum[i]] : 0;
          let cur = spectrumSmooth[i] + (target - spectrumSmooth[i]) * alpha;
          if (cur < 0.002 && target === 0) cur = 0;
          else if (cur > 0.002) spectrumAnimating = true;
          spectrumSmooth[i] = cur;
        }
      }

      // =====================================================================
      // 6. Paint
      // =====================================================================
      const g = ensureGradients(width, height, railW, playheadX, plotTop, plotBottom);
      const isPanning = Math.abs(targetCenterMidi - centerMidi) > 0.05;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      if (isPanning) {
        // Draw directly while smoothly panning to avoid synchronous offscreen canvas flushes.
        drawBgAndLanes(
          ctx,
          width,
          height,
          keyRoot,
          scale,
          centerMidi,
          railW,
          plotTop,
          plotBottom,
          plotH,
          laneH,
          playheadX,
          g
        );
      } else {
        rebuildStaticLayers(
          width,
          height,
          dpr,
          keyRoot,
          scale,
          centerMidi,
          compact,
          railW,
          plotTop,
          plotBottom,
          plotH,
          laneH,
          playheadX,
          g
        );
        // 1:1 device-pixel blit of cached backdrop + pitch lanes + playhead
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(bgCanvas, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      // ----- Plot region (ribbons, flashes, live markers) -----
      const hasPlotDynamic = rawLen > 0 || tgtLen > 0 || flashLevel > 0.02 || liveVoiced;
      if (hasPlotDynamic) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(railW, 0, width - railW, plotBottom + 6);
        ctx.clip();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        // Raw vocal trace: thin translucent cyan/white ribbon (multi-stroke glow, no shadowBlur)
        if (rawLen > 0) {
          ctx.beginPath();
          for (let i = 0; i < rawLen; i += 1) {
            if (rawMove[i]) ctx.moveTo(rawXs[i], rawYs[i]);
            else ctx.lineTo(rawXs[i], rawYs[i]);
          }
          ctx.strokeStyle = g.rawSoft;
          ctx.lineWidth = 8;
          ctx.stroke();
          ctx.strokeStyle = g.rawMain;
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(240, 253, 255, 0.55)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Autotuned target trace: warm studio amber ribbon (multi-stroke glow, no shadowBlur)
        if (autotuneEnabled && tgtLen > 0) {
          ctx.beginPath();
          for (let i = 0; i < tgtLen; i += 1) {
            if (tgtMove[i]) ctx.moveTo(tgtXs[i], tgtYs[i]);
            else ctx.lineTo(tgtXs[i], tgtYs[i]);
          }
          ctx.strokeStyle = g.tgtSoft;
          ctx.lineWidth = 9;
          ctx.stroke();
          ctx.strokeStyle = g.tgtMain;
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(254, 243, 199, 0.72)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Lane highlight flash when singing on-pitch
        if (flashLevel > 0.02) {
          const fy = plotTop + (highMidi - flashMidi) * invRangePlotH;
          const bandH = laneH * 0.92;
          ctx.globalAlpha = flashLevel;
          ctx.fillStyle = g.flashGrad;
          roundRectPath(
            ctx,
            railW + 2,
            fy - bandH / 2,
            width - railW - 4,
            bandH,
            Math.min(10, bandH / 2)
          );
          ctx.fill();

          // Cheap double-stroke glow instead of shadowBlur
          ctx.beginPath();
          ctx.moveTo(railW, fy);
          ctx.lineTo(playheadX, fy);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.28)';
          ctx.lineWidth = 5;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(167, 243, 208, 0.55)';
          ctx.lineWidth = 1.25;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        // Live markers at the playhead
        if (liveVoiced) {
          const snapY = clamp(plotTop + (highMidi - snapMidi) * invRangePlotH, plotTop, plotBottom);
          const liveY = clamp(plotTop + (highMidi - liveFrame.detectedMidi) * invRangePlotH, plotTop, plotBottom);

          if (autotuneEnabled) {
            // Double-arc amber glow instead of shadowBlur
            ctx.beginPath();
            ctx.arc(playheadX, snapY, 9, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(245, 166, 35, 0.26)';
            ctx.fill();
            ctx.beginPath();
            ctx.arc(playheadX, snapY, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = '#fde68a';
            ctx.fill();
          }

          const tierIdx = liveOnPitch ? 0 : liveAbsCents <= 65 ? 1 : 2;
          const orbHex = TIER_HEX[tierIdx];
          const pulse = 0.5 + 0.5 * Math.sin(now / 150);
          const haloR = 30 + pulse * 4;

          // Blit pre-rendered radial halo sprite
          ctx.drawImage(
            haloSprites[tierIdx],
            playheadX - haloR,
            liveY - haloR,
            haloR * 2,
            haloR * 2
          );

          if (liveOnPitch) {
            const ringT = (now % 900) / 900;
            ctx.globalAlpha = 0.55 * (1 - ringT);
            ctx.strokeStyle = COLOR_ON_PITCH;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(playheadX, liveY, 9 + ringT * 16, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }

          ctx.beginPath();
          ctx.arc(playheadX, liveY, 6.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = orbHex;
          ctx.lineWidth = 2.6;
          ctx.stroke();
        }

        ctx.restore(); // end plot clip
      }

      // ----- Reactive spectrum bars along the bottom edge -----
      if (spectrumH > 0) {
        const barsBottom = height - 6;
        const barsMaxH = Math.max(4, spectrumH - 3);
        const padX = 12;
        const usableW = Math.max(10, width - padX * 2);
        const step = usableW / Math.max(1, nBars);
        const barW = Math.max(1.2, step * 0.62);
        const halfGap = (step - barW) * 0.5;
        ctx.fillStyle = g.specGrad;
        for (let i = 0; i < nBars; i += 1) {
          const cur = spectrumSmooth[i];
          const h = 1.5 + cur * barsMaxH;
          const x = padX + i * step + halfGap;
          ctx.globalAlpha = 0.24 + cur * 0.62;
          ctx.fillRect(x, barsBottom - h, barW, h);
        }
        ctx.globalAlpha = 1;
      }

      // ----- Left note rail (cached blit when steady, direct draw while panning) -----
      if (isPanning) {
        drawNoteRail(
          ctx,
          width,
          height,
          keyRoot,
          scale,
          centerMidi,
          compact,
          railW,
          plotTop,
          plotBottom,
          plotH,
          g
        );
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(railCanvas, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      // ----- Active note pill beside the playhead -----
      if (liveVoiced) {
        const liveY = clamp(plotTop + (highMidi - liveFrame.detectedMidi) * invRangePlotH, plotTop, plotBottom);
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

        const tierIdx = liveOnPitch ? 0 : liveAbsCents <= 65 ? 1 : 2;
        const tierHex = TIER_HEX[tierIdx];

        // Subtle connector from orb to pill
        ctx.strokeStyle = TIER_CONNECTOR[tierIdx];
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

        // Outer soft halo stroke replaces shadowBlur = 18
        roundRectPath(ctx, px, py, pillW, pillH, 12);
        ctx.strokeStyle = TIER_PILL_GLOW[tierIdx];
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.fillStyle = 'rgba(8, 9, 24, 0.93)';
        ctx.fill();
        ctx.strokeStyle = TIER_PILL_BORDER[tierIdx];
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Cache formatted strings across frames until rounded value changes
        const roundedMidi = Math.round(liveFrame.detectedMidi);
        if (roundedMidi !== lastPillMidi) {
          lastPillMidi = roundedMidi;
          lastPillNoteText = midiToNoteName(roundedMidi);
        }
        const roundedCents = Number.isFinite(liveCents) ? Math.round(liveCents) : 0;
        if (roundedCents !== lastPillCents) {
          lastPillCents = roundedCents;
          lastPillCentsText = formatCents(roundedCents);
        }
        const rawHz =
          Number.isFinite(liveFrame.detectedHz) && liveFrame.detectedHz > 0
            ? liveFrame.detectedHz
            : liveFrame.targetHz;
        const roundedHz = Number.isFinite(rawHz) && rawHz > 0 ? Math.round(rawHz) : 0;
        if (roundedHz !== lastPillHz) {
          lastPillHz = roundedHz;
          lastPillHzText = formatHz(roundedHz);
        }

        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.font = `800 ${compact ? 15 : 17}px ${FONT_SANS}`;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(lastPillNoteText, px + 12, py + (compact ? 19 : 21));

        ctx.textAlign = 'right';
        ctx.font = `800 ${compact ? 11 : 12}px ${FONT_MONO}`;
        ctx.fillStyle = tierHex;
        ctx.fillText(lastPillCentsText, px + pillW - 12, py + (compact ? 19 : 21));

        ctx.textAlign = 'left';
        ctx.font = `600 ${compact ? 10 : 11}px ${FONT_MONO}`;
        ctx.fillStyle = 'rgba(203, 213, 225, 0.74)';
        ctx.fillText(lastPillHzText, px + 12, py + (compact ? 34 : 38));
      }

      // ----- Gentle hint when the mic is live but nobody is singing -----
      if (micReady && !liveVoiced) {
        const midY = plotTop + (highMidi - centerMidi) * invRangePlotH;
        const breathe = 0.5 + 0.5 * Math.sin(now / 420);
        // Cheap double-arc glow instead of shadowBlur
        ctx.globalAlpha = 0.22 + 0.18 * breathe;
        ctx.beginPath();
        ctx.arc(playheadX, midY, 10, 0, Math.PI * 2);
        ctx.fillStyle = '#9146ff';
        ctx.fill();

        ctx.globalAlpha = 0.35 + 0.3 * breathe;
        ctx.beginPath();
        ctx.arc(playheadX, midY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#c4b5fd';
        ctx.fill();
        ctx.globalAlpha = 1;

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

      needsPaint = false;

      // ----- Idle sleep: stop 60fps rAF when completely idle & settled -----
      const stillAnimating =
        active ||
        rawLen > 0 ||
        tgtLen > 0 ||
        flashLevel > 0.005 ||
        spectrumAnimating ||
        Math.abs(targetCenterMidi - centerMidi) > 0.005;

      if (stillAnimating) {
        rafId = requestAnimationFrame(tick);
      } else {
        isRunning = false;
        rafId = 0;
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        pauseLoop();
      } else {
        needsPaint = true;
        scheduleLoop();
      }
    };

    // Wake immediately on relevant store transitions (mic status/mute, playback, key/scale/autotune).
    const unsubscribeStore = useAppStore.subscribe((state, prev) => {
      if (
        state.micStatus !== prev.micStatus ||
        state.micMuted !== prev.micMuted ||
        state.isPlaying !== prev.isPlaying ||
        state.vocalFx.keyRoot !== prev.vocalFx.keyRoot ||
        state.vocalFx.scale !== prev.vocalFx.scale ||
        state.vocalFx.autotuneEnabled !== prev.vocalFx.autotuneEnabled
      ) {
        needsPaint = true;
        scheduleLoop();
      }
    });

    // Low-frequency idle check (4 Hz) only to wake if telemetryBuffer is written directly while idle.
    idleTimerId = window.setInterval(() => {
      if (disposed || isRunning) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (telemetryBuffer.frameSeq !== lastSeq || telemetryBuffer.isPlaying || needsPaint) {
        scheduleLoop();
      }
    }, 250);

    resize();
    scheduleLoop();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(container);
    }
    window.addEventListener('resize', resize);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      disposed = true;
      pauseLoop();
      window.clearInterval(idleTimerId);
      unsubscribeStore();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, []);

  const notReady = micStatus !== 'ready';

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden rounded-xl bg-[#0F0F12] ${className}`}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        role="img"
        aria-label="Live scrolling pitch highway showing your vocal pitch trace and autotuned target ribbon"
      />

      {notReady && (
        <div className="absolute inset-0 flex items-center justify-center px-3">
          <div className="flex items-center gap-3 rounded-lg border border-[#26262C] bg-[#141417]/95 px-3.5 py-2 shadow-lg backdrop-blur-sm">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-[#F5A623]">
              {micStatus === 'connecting' ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : micStatus === 'error' ? (
                <MicOff className="h-3.5 w-3.5 text-[#E5484D]" aria-hidden="true" />
              ) : (
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold leading-tight text-[#F2EFE9]">
                {micStatus === 'connecting'
                  ? 'Requesting microphone…'
                  : micStatus === 'error'
                    ? 'Microphone unavailable'
                    : 'Connect microphone for live pitch trace & autotune'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAudioCheckOpen(true)}
              className="shrink-0 rounded-md bg-[#F5A623] px-2.5 py-1 text-[11.5px] font-semibold text-[#0C0C0E] transition-colors hover:bg-[#f7b546] active:scale-95"
            >
              Audio check
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default PitchHighway;
