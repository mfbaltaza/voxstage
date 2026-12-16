import { useEffect } from 'react';
import { ListMusic, MicVocal } from 'lucide-react';
import { audioEngine } from './audio/AudioEngine';
import { performanceEngine } from './scoring/PerformanceEngine';
import { CURATED_TRACKS } from './youtube/curatedTracks';
import { useAppStore } from './store/useAppStore';
import { TopBar } from './components/TopBar';
import { VocalStudioPanel } from './components/VocalStudioPanel';
import { TransportBar } from './components/TransportBar';
import { AudioCheckModal } from './components/AudioCheckModal';
import { RecordingReviewModal } from './components/RecordingReviewModal';
import { YouTubeStage } from './components/YouTubeStage';
import { QueuePanel } from './components/QueuePanel';
import { LyricsModal } from './components/LyricsModal';
import { PitchHighway } from './components/PitchHighway';
import { PerformanceHud } from './components/PerformanceHud';
import { LyricsOverlay } from './components/LyricsOverlay';
import { HypeLayer } from './components/HypeLayer';
import { ResultsOverlay } from './components/ResultsOverlay';
import type { RightRailTab } from './types';

const HYPE_BURST: [emoji: string, label: string, color: string][] = [
  ['🔥', 'Fire', '#ff7a3d'],
  ['💜', 'Love', '#a855f7'],
  ['⭐', 'Star', '#facc15'],
  ['👏', 'Clap', '#38bdf8'],
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    target.getAttribute('role') === 'textbox'
  );
}

function safeAudioCall(fn: () => unknown): void {
  try {
    void Promise.resolve(fn()).catch((err) => {
      console.error('[VOXSTAGE] Audio sync error:', err);
    });
  } catch (err) {
    console.error('[VOXSTAGE] Audio sync error:', err);
  }
}

const RAIL_TABS: { id: RightRailTab; label: string; icon: typeof MicVocal }[] = [
  { id: 'studio', label: 'Vocal Studio', icon: MicVocal },
  { id: 'queue', label: 'Queue', icon: ListMusic },
];

export function App() {
  const cleanStageMode = useAppStore((s) => s.cleanStageMode);
  const stageLayout = useAppStore((s) => s.stageLayout);
  const rightRailTab = useAppStore((s) => s.rightRailTab);
  const setRightRailTab = useAppStore((s) => s.setRightRailTab);
  const queueLength = useAppStore((s) => s.queue.length);

  const vocalFx = useAppStore((s) => s.vocalFx);
  const micMuted = useAppStore((s) => s.micMuted);
  const monitorEnabled = useAppStore((s) => s.monitorEnabled);
  const lastRecordingId = useAppStore((s) => s.lastRecording?.id ?? null);

  /* ------------------------------------------------------------------ */
  /*  Initial load: first curated track cued (paused) + rich queue       */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    const state = useAppStore.getState();
    if (state.currentTrack || CURATED_TRACKS.length === 0) return;

    const [first, ...rest] = CURATED_TRACKS;
    state.playTrack(first);
    state.setIsPlaying(false);

    // Seed the next few curated tracks so the Queue tab and "Skip Next" are alive immediately.
    for (const track of rest.slice(0, 3)) {
      useAppStore.getState().addToQueue(track);
    }
  }, []);

  /* ------------------------------------------------------------------ */
  /*  Audio engine synchronization                                       */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    safeAudioCall(() => audioEngine.applyVocalFx(vocalFx));
  }, [vocalFx]);

  useEffect(() => {
    safeAudioCall(() => audioEngine.setMuted(micMuted));
  }, [micMuted]);

  useEffect(() => {
    safeAudioCall(() => audioEngine.setMonitorEnabled(monitorEnabled));
  }, [monitorEnabled]);

  /* ------------------------------------------------------------------ */
  /*  Safety net: surface Recording Review whenever a fresh take lands    */
  /*  (e.g. the browser ended capture via its own "Stop sharing" button)  */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    if (!lastRecordingId) return;
    const state = useAppStore.getState();
    if (state.lastRecording?.id === lastRecordingId && !state.recordingReviewOpen) {
      state.setRecordingReviewOpen(true);
    }
  }, [lastRecordingId]);

  /* ------------------------------------------------------------------ */
  /*  Scoring loop lifecycle                                             */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    safeAudioCall(() => performanceEngine.start());
    return () => {
      try {
        performanceEngine.stop();
      } catch (err) {
        console.error('[VOXSTAGE] Failed to stop performance engine:', err);
      }
    };
  }, []);

  /* ------------------------------------------------------------------ */
  /*  Global keyboard shortcuts                                          */
  /*  Space = Play/Pause · C = Clean Stage · Esc = Exit/Close            */
  /*  H = Hype burst      · M = Mic Mute                                  */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    let spaceKeyDownHandled = false;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const state = useAppStore.getState();
      const key = e.key;
      const lower = key.toLowerCase();

      // Esc always works: exits Clean Stage first, then closes the topmost modal.
      if (key === 'Escape') {
        spaceKeyDownHandled = false;
        if (state.cleanStageMode) {
          e.preventDefault();
          state.setCleanStageMode(false);
        } else if (state.audioCheckOpen) {
          state.setAudioCheckOpen(false);
        } else if (state.recordingReviewOpen) {
          state.setRecordingReviewOpen(false);
        } else if (state.lyricsModalOpen) {
          state.setLyricsModalOpen(false);
        } else if (state.resultsOpen) {
          state.setResultsOpen(false);
        }
        return;
      }

      const anyModalOpen =
        state.audioCheckOpen ||
        state.lyricsModalOpen ||
        state.recordingReviewOpen ||
        state.resultsOpen;

      // C toggles Clean Stage (OBS mode) — also exits it while active.
      if (lower === 'c' && !e.repeat) {
        if (anyModalOpen && !state.cleanStageMode) return;
        e.preventDefault();
        state.setCleanStageMode(!state.cleanStageMode);
        return;
      }

      if (anyModalOpen) return;

      // Space: Play / Pause
      if (key === ' ' || e.code === 'Space') {
        e.preventDefault();
        if (e.repeat) return;
        spaceKeyDownHandled = true;
        state.requestPlayToggle();
        return;
      }

      if (e.repeat) return;

      // M: Toggle mic mute
      if (lower === 'm') {
        e.preventDefault();
        state.setMicMuted(!state.micMuted);
        return;
      }

      // H: Hype burst
      if (lower === 'h') {
        e.preventDefault();
        HYPE_BURST.forEach(([emoji, label, color], index) => {
          window.setTimeout(() => {
            useAppStore.getState().triggerHype(emoji, label, color);
          }, index * 85);
        });
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      // Prevent a focused <button> from being "clicked" by the Space keyup
      // when Space was already consumed as Play/Pause.
      if (spaceKeyDownHandled && (e.key === ' ' || e.code === 'Space')) {
        spaceKeyDownHandled = false;
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Where the pitch highway lives for each stage layout:
  // - theater: directly beneath the framed 16:9 video (mirrors YouTubeStage's frame geometry)
  // - backdrop: lower panel with a soft top fade so the full-bleed video stays visible above
  // - pip: fills the whole stage while the video floats top-right
  const highwayPlacement =
    stageLayout === 'theater'
      ? 'pointer-events-none absolute inset-x-0 bottom-0 top-[calc(76px+clamp(200px,34%,300px))] z-10 px-3 pb-2.5 sm:px-4'
      : stageLayout === 'backdrop'
        ? 'pointer-events-none absolute inset-x-3 bottom-2.5 top-[48%] z-10 [mask-image:linear-gradient(to_bottom,transparent_0%,black_15%)] sm:inset-x-4'
        : 'pointer-events-none absolute inset-x-3 bottom-2.5 top-3 z-10 sm:inset-x-4';

  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-[#070812] text-slate-100">
      {/* Ambient studio backdrop */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -left-48 -top-48 h-[560px] w-[560px] rounded-full bg-violet-600/20 blur-[150px]" />
        <div className="absolute -right-40 top-1/4 h-[520px] w-[520px] rounded-full bg-fuchsia-600/15 blur-[150px]" />
        <div className="absolute -bottom-56 left-1/3 h-[460px] w-[680px] rounded-full bg-cyan-500/10 blur-[160px]" />
        <div className="absolute inset-0 opacity-[0.03] [background-image:linear-gradient(rgba(255,255,255,0.7)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.7)_1px,transparent_1px)] [background-size:56px_56px]" />
      </div>

      {/* Header (also renders the floating "Exit Clean Stage" pill in OBS mode) */}
      <TopBar />

      {/* Workspace: stage + right rail */}
      <div className="relative z-10 flex min-h-0 flex-1">
        <main className="relative flex min-w-0 flex-1 flex-col">
          {/* Stage canvas + overlays */}
          <section
            className="relative min-h-0 flex-1 overflow-hidden bg-[#05060f]"
            aria-label="Karaoke stage"
          >
            {/* Moody studio backdrop: visible around the theater frame and behind the overlays */}
            <div
              className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
              aria-hidden="true"
            >
              <div className="absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_0%,rgba(88,28,135,0.45)_0%,rgba(16,14,42,0.8)_42%,rgba(7,8,18,1)_100%)]" />
              <div className="absolute left-1/2 top-[28%] h-[520px] w-[820px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-violet-600/20 blur-[130px]" />
              <div className="absolute -bottom-40 left-[10%] h-[360px] w-[360px] rounded-full bg-fuchsia-600/15 blur-[120px]" />
              <div className="absolute -bottom-40 right-[8%] h-[360px] w-[360px] rounded-full bg-cyan-500/12 blur-[120px]" />
              <div className="absolute inset-0 opacity-[0.045] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(85%_75%_at_50%_45%,black,transparent)]" />
            </div>

            {/* YouTube video stage (absolute; adapts to theater / backdrop / PiP) */}
            <YouTubeStage />

            {/* Real-time pitch highway panel */}
            <div className={highwayPlacement}>
              <PitchHighway />
            </div>

            {/* Score / stars / judgement HUD */}
            <PerformanceHud />

            {/* Synced lyrics */}
            <LyricsOverlay />

            {/* Floating hype reactions */}
            <HypeLayer />
          </section>

          {/* Transport bar beneath the stage */}
          {!cleanStageMode && <TransportBar />}
        </main>

        {/* Right rail (hidden in Clean Stage / OBS mode) */}
        {!cleanStageMode && (
          <aside
            className="relative z-30 hidden w-[356px] shrink-0 flex-col border-l border-white/[0.07] bg-[#090a17]/85 shadow-[-24px_0_60px_rgba(0,0,0,0.35)] backdrop-blur-2xl lg:flex xl:w-[388px]"
            aria-label="Studio rail"
          >
            {/* Rail tabs */}
            <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-white/[0.07] px-3">
              {RAIL_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = rightRailTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRightRailTab(tab.id)}
                    aria-pressed={active}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-bold tracking-tight transition ${
                      active
                        ? 'bg-gradient-to-r from-fuchsia-500/20 to-violet-500/20 text-white shadow-[inset_0_0_0_1px_rgba(192,132,252,0.32)]'
                        : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 ${active ? 'text-fuchsia-300' : 'text-slate-500'}`}
                    />
                    {tab.label}
                    {tab.id === 'queue' && (
                      <span
                        className={`ml-0.5 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-bold tabular-nums ${
                          active
                            ? 'bg-fuchsia-400/25 text-fuchsia-100'
                            : 'bg-white/[0.06] text-slate-400'
                        }`}
                      >
                        {queueLength}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Rail content */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {rightRailTab === 'studio' ? <VocalStudioPanel /> : <QueuePanel />}
            </div>
          </aside>
        )}
      </div>

      {/* Modals & overlays */}
      <AudioCheckModal />
      <LyricsModal />
      <RecordingReviewModal />
      <ResultsOverlay />
    </div>
  );
}

export default App;
