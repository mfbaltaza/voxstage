import type { VocalFxParams, VocalPresetId } from '../types';

export type BuiltInVocalPresetId = Exclude<VocalPresetId, 'custom'>;

export interface VocalPresetDefinition {
  id: BuiltInVocalPresetId;
  name: string;
  tagline: string;
  badge: string;
  params: VocalFxParams;
}

/**
 * A preset entry exposed by VOCAL_PRESETS. In addition to the metadata +
 * `params` contract, every FX parameter is mirrored at the top level so both
 * `preset.params` and `preset` itself can be consumed as a VocalFxParams.
 */
export type VocalPreset = VocalPresetDefinition & VocalFxParams;

function definePreset(
  id: BuiltInVocalPresetId,
  name: string,
  tagline: string,
  badge: string,
  params: VocalFxParams
): VocalPreset {
  return {
    ...params,
    id,
    name,
    tagline,
    badge,
    params,
  };
}

const BASE: VocalFxParams = {
  autotuneEnabled: true,
  keyRoot: 0, // overwritten by the current song key when a preset is applied
  scale: 'major', // overwritten by the current song scale when a preset is applied
  retuneSpeedMs: 45,
  correctionStrength: 0.78,
  humanize: 0.35,
  lowLatencyWindow: false,
  inputGainDb: 0,
  gateOpenDb: -54,
  gateCloseDb: -62,
  eqLowDb: 0,
  eqMidDb: 0,
  eqHighDb: 0,
  compThresholdDb: -24,
  compRatio: 4,
  compKneeDb: 18,
  compAttackMs: 5,
  compReleaseMs: 120,
  reverbWet: 0.18,
  reverbDecaySec: 1.2,
  delayWet: 0.08,
  delayTimeMs: 110,
  delayFeedback: 0.15,
  vocalVolume: 1.0,
};

/**
 * Built-in vocal chains, tuned as complete signal paths (autotune + gate + EQ
 * + compressor + reverb/delay + master level).
 */
export const VOCAL_PRESETS: Record<BuiltInVocalPresetId, VocalPreset> = {
  studio: definePreset(
    'studio',
    'Studio',
    'Transparent polish: gentle, natural pitch correction with a clean, radio-ready sheen.',
    'NATURAL',
    {
      ...BASE,
      autotuneEnabled: true,
      retuneSpeedMs: 85,
      correctionStrength: 0.55,
      humanize: 0.6,
      lowLatencyWindow: false,
      inputGainDb: 0,
      gateOpenDb: -54,
      gateCloseDb: -62,
      eqLowDb: 1.0,
      eqMidDb: 1.0,
      eqHighDb: 2.5,
      compThresholdDb: -20,
      compRatio: 3,
      compKneeDb: 20,
      compAttackMs: 8,
      compReleaseMs: 160,
      reverbWet: 0.16,
      reverbDecaySec: 1.4,
      delayWet: 0.06,
      delayTimeMs: 120,
      delayFeedback: 0.12,
      vocalVolume: 1.0,
    }
  ),

  pop: definePreset(
    'pop',
    'Pop Polish',
    'The signature VOXSTAGE sound: glossy modern pop tuning with bright presence and lush space.',
    'SIGNATURE',
    {
      ...BASE,
      autotuneEnabled: true,
      retuneSpeedMs: 45,
      correctionStrength: 0.78,
      humanize: 0.35,
      lowLatencyWindow: false,
      inputGainDb: 0,
      gateOpenDb: -54,
      gateCloseDb: -62,
      eqLowDb: 0,
      eqMidDb: 2.5,
      eqHighDb: 3.0,
      compThresholdDb: -24,
      compRatio: 4,
      compKneeDb: 18,
      compAttackMs: 5,
      compReleaseMs: 120,
      reverbWet: 0.18,
      reverbDecaySec: 1.2,
      delayWet: 0.08,
      delayTimeMs: 110,
      delayFeedback: 0.15,
      vocalVolume: 1.0,
    }
  ),

  tpain: definePreset(
    'tpain',
    'T-Pain',
    'Instant hard-tune: zero-latency, 100% snap to the scale with gliding vocoder-style pitch steps.',
    'HARD TUNE',
    {
      ...BASE,
      autotuneEnabled: true,
      retuneSpeedMs: 0,
      correctionStrength: 1.0,
      humanize: 0,
      lowLatencyWindow: true,
      inputGainDb: 0,
      gateOpenDb: -46,
      gateCloseDb: -56,
      eqLowDb: 0,
      eqMidDb: 2,
      eqHighDb: 4,
      compThresholdDb: -26,
      compRatio: 5,
      compKneeDb: 12,
      compAttackMs: 3,
      compReleaseMs: 100,
      reverbWet: 0.22,
      reverbDecaySec: 1.6,
      delayWet: 0.16,
      delayTimeMs: 140,
      delayFeedback: 0.22,
      vocalVolume: 1.05,
    }
  ),

  concert: definePreset(
    'concert',
    'Concert Hall',
    'Arena-sized ambience: long blooming hall reverb and wide stereo echoes behind a polished vocal.',
    'ARENA',
    {
      ...BASE,
      autotuneEnabled: true,
      retuneSpeedMs: 70,
      correctionStrength: 0.6,
      humanize: 0.5,
      lowLatencyWindow: false,
      inputGainDb: 0,
      gateOpenDb: -44,
      gateCloseDb: -54,
      eqLowDb: 1.0,
      eqMidDb: 1.5,
      eqHighDb: 2,
      compThresholdDb: -22,
      compRatio: 2.8,
      compKneeDb: 20,
      compAttackMs: 10,
      compReleaseMs: 180,
      reverbWet: 0.44,
      reverbDecaySec: 2.8,
      delayWet: 0.2,
      delayTimeMs: 240,
      delayFeedback: 0.34,
      vocalVolume: 1.0,
    }
  ),

  radio: definePreset(
    'radio',
    'Lo-Fi Radio',
    'Old-school broadcast crunch: band-passed EQ, heavily compressed midrange and a touch of room.',
    'BROADCAST',
    {
      ...BASE,
      autotuneEnabled: true,
      retuneSpeedMs: 55,
      correctionStrength: 0.65,
      humanize: 0.3,
      lowLatencyWindow: false,
      inputGainDb: 2,
      gateOpenDb: -40,
      gateCloseDb: -50,
      eqLowDb: -9,
      eqMidDb: 4.5,
      eqHighDb: 3.5,
      compThresholdDb: -32,
      compRatio: 10,
      compKneeDb: 8,
      compAttackMs: 2,
      compReleaseMs: 80,
      reverbWet: 0.03,
      reverbDecaySec: 0.5,
      delayWet: 0,
      delayTimeMs: 90,
      delayFeedback: 0,
      vocalVolume: 1.1,
    }
  ),

  acoustic: definePreset(
    'acoustic',
    'Warm Acoustic',
    'Unplugged intimacy: bare minimum tuning, a touch of small-room air and a warm, dynamic tone.',
    'UNPLUGGED',
    {
      ...BASE,
      autotuneEnabled: true,
      retuneSpeedMs: 110,
      correctionStrength: 0.4,
      humanize: 0.75,
      lowLatencyWindow: true,
      inputGainDb: 2,
      gateOpenDb: -47,
      gateCloseDb: -57,
      eqLowDb: 0.5,
      eqMidDb: 1.0,
      eqHighDb: 1.5,
      compThresholdDb: -18,
      compRatio: 2.2,
      compKneeDb: 24,
      compAttackMs: 12,
      compReleaseMs: 180,
      reverbWet: 0.2,
      reverbDecaySec: 0.9,
      delayWet: 0.04,
      delayTimeMs: 90,
      delayFeedback: 0.08,
      vocalVolume: 1.0,
    }
  ),

  bypass: definePreset(
    'bypass',
    'Bypass',
    'Raw microphone signal only — autotune, EQ, compression, reverb and delay all off.',
    'RAW',
    {
      ...BASE,
      autotuneEnabled: false,
      retuneSpeedMs: 45,
      correctionStrength: 0,
      humanize: 1,
      lowLatencyWindow: false,
      inputGainDb: 0,
      // Wide-open gate so raw monitoring/recording is not chopped.
      gateOpenDb: -70,
      gateCloseDb: -80,
      eqLowDb: 0,
      eqMidDb: 0,
      eqHighDb: 0,
      compThresholdDb: 0,
      compRatio: 1, // 1:1 = no gain reduction
      compKneeDb: 30,
      compAttackMs: 5,
      compReleaseMs: 100,
      reverbWet: 0,
      reverbDecaySec: 0.3,
      delayWet: 0,
      delayTimeMs: 100,
      delayFeedback: 0,
      vocalVolume: 1.0,
    }
  ),
};

/** Presets in display order (matches the order of the pills in the Vocal Studio). */
export const VOCAL_PRESET_LIST: VocalPreset[] = [
  VOCAL_PRESETS.studio,
  VOCAL_PRESETS.pop,
  VOCAL_PRESETS.tpain,
  VOCAL_PRESETS.concert,
  VOCAL_PRESETS.radio,
  VOCAL_PRESETS.acoustic,
  VOCAL_PRESETS.bypass,
];
