import { Suspense, lazy, useEffect } from 'react';
import { ListMusic, LoaderCircle, MicVocal, X } from 'lucide-react';
import { audioEngine } from './audio/AudioEngine';
import { performanceEngine } from './scoring/PerformanceEngine';
import { CURATED_TRACKS } from './youtube/curatedTracks';
import { useAppStore } from './store/useAppStore';
import { TopBar } from './components/TopBar';
import { TransportBar } from './components/TransportBar';
import { YouTubeStage } from './components/YouTubeStage';
import { PitchHighway } from './components/PitchHighway';
import { PerformanceHud } from './components/PerformanceHud';
import { HypeLayer } from './components/HypeLayer';
import type { RightRailTab } from './types';

const VocalStudioPanel = lazy(() =>
  import('./components/VocalStudioPanel').then((m) => ({ default: m.VocalStudioPanel }))
);
const QueuePanel = lazy(() =>
  import('./components/QueuePanel').then((m) => ({ default: m.QueuePanel }))
);
const AudioCheckModal = lazy(() =>
  import('./components/AudioCheckModal').then((m) => ({ default: m.AudioCheckModal }))
);
const RecordingReviewModal = lazy(() =>
  import('./components/RecordingReviewModal').then((m) => ({ default: m.RecordingReviewModal }))
);
const ResultsOverlay = lazy(() =>
  import('./components/ResultsOverlay').then((m) => ({ default: m.ResultsOverlay }))
);

function DrawerFallback() {
  return (
    <div className="flex h-40 items-center justify-center text-[#9A968E]">
      <LoaderCircle className="h-5 w-5 animate-spin text-[#F5A623]" aria-hidden="true" />
      <span className="sr-only">Loading panel…</span>
    </div>
  );
}

const HYPE_BURST: [emoji: string, label: string, color: string][] = [
  ['🔥', 'Fire', '#f5a623'],
  ['💜', 'Love', '#e5484d'],
  ['⭐', 'Star', '#facc15'],
  ['👏', 'Clap', '#34d399'],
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
  const drawerOpen = useAppStore((s) => s.drawerOpen);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const rightRailTab = useAppStore((s) => s.rightRailTab);
  const setRightRailTab = useAppStore((s) => s.setRightRailTab);
  const queueLength = useAppStore((s) => s.queue.length);

  const vocalFx = useAppStore((s) => s.vocalFx);
  const micMuted = useAppStore((s) => s.micMuted);
  const monitorEnabled = useAppStore((s) => s.monitorEnabled);
  const lastRecordingId = useAppStore((s) => s.lastRecording?.id ?? null);
  const currentTrackId = useAppStore((s) => s.currentTrack?.id ?? null);
  const audioCheckOpen = useAppStore((s) => s.audioCheckOpen);
  const recordingReviewOpen = useAppStore((s) => s.recordingReviewOpen);
  const resultsOpen = useAppStore((s) => s.resultsOpen);

  /* ------------------------------------------------------------------ */
  /*  Tab-audio key detection lifecycle                                  */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    const { status, detectedKeyRoot } = useAppStore.getState().keyDetection;
    if (status === 'listening' || detectedKeyRoot !== null) {
      void import('./audio/TabKeyDetector').then(({ tabKeyDetector }) => {
        tabKeyDetector.reset();
      });
    }
  }, [currentTrackId]);

  useEffect(() => {
    return () => {
      const { status, detectedKeyRoot } = useAppStore.getState().keyDetection;
      if (status === 'listening' || detectedKeyRoot !== null) {
        void import('./audio/TabKeyDetector').then(({ tabKeyDetector }) => {
          tabKeyDetector.stop();
        });
      }
    };
  }, []);

  /* ------------------------------------------------------------------ */
  /*  Initial load: first curated track cued (paused) + rich queue       */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    const state = useAppStore.getState();
    if (state.currentTrack || CURATED_TRACKS.length === 0) return;

    const [first, ...rest] = CURATED_TRACKS;
    state.playTrack(first);
    state.setIsPlaying(false);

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
  /*  Space = Play/Pause · C/F = Focus Mode · Esc = Exit/Close           */
  /*  S = Vocal Studio   · Q = Queue        · M = Mic Mute · H = Hype    */
  /* ------------------------------------------------------------------ */
  useEffect(() => {
    let spaceKeyDownHandled = false;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const state = useAppStore.getState();
      const key = e.key;
      const lower = key.toLowerCase();

      if (key === 'Escape') {
        spaceKeyDownHandled = false;
        if (state.cleanStageMode) {
          e.preventDefault();
          state.setCleanStageMode(false);
        } else if (state.audioCheckOpen) {
          state.setAudioCheckOpen(false);
        } else if (state.recordingReviewOpen) {
          state.setRecordingReviewOpen(false);
        } else if (state.resultsOpen) {
          state.setResultsOpen(false);
        } else if (state.drawerOpen) {
          state.setDrawerOpen(false);
        }
        return;
      }

      const anyModalOpen =
        state.audioCheckOpen ||
        state.recordingReviewOpen ||
        state.resultsOpen;

      if ((lower === 'c' || lower === 'f') && !e.repeat) {
        if (anyModalOpen && !state.cleanStageMode) return;
        e.preventDefault();
        state.setCleanStageMode(!state.cleanStageMode);
        return;
      }

      if (anyModalOpen) return;

      if (key === ' ' || e.code === 'Space') {
        e.preventDefault();
        if (e.repeat) return;
        spaceKeyDownHandled = true;
        state.requestPlayToggle();
        return;
      }

      if (e.repeat) return;

      if (lower === 's') {
        e.preventDefault();
        state.toggleDrawerTab('studio');
        return;
      }

      if (lower === 'q') {
        e.preventDefault();
        state.toggleDrawerTab('queue');
        return;
      }

      if (lower === 'm') {
        e.preventDefault();
        state.setMicMuted(!state.micMuted);
        return;
      }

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

  const showDrawer = !cleanStageMode && drawerOpen;

  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-[#0C0C0E] text-[#F2EFE9]">
      {/* Slim studio header (or floating Exit Focus pill in Focus mode) */}
      <TopBar />

      {/* Workspace: stage-first hero + collapsible studio drawer */}
      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        <main className="relative flex min-w-0 flex-1 flex-col">
          {/* Stage: hero 16:9 video above + compact telemetry strip below */}
          <section
            className={`relative flex min-h-0 flex-1 flex-col bg-[#0B0B0E] ${
              cleanStageMode ? 'gap-2 p-2 sm:p-2.5' : 'gap-2 px-3 pb-2 pt-2.5 sm:px-4'
            }`}
            aria-label="Karaoke stage"
          >
            {/* Subtle overhead tungsten glow */}
            <div
              className="pointer-events-none absolute inset-0 z-0"
              aria-hidden="true"
              style={{
                background:
                  'radial-gradient(65% 38% at 50% 0%, rgba(245, 166, 35, 0.055) 0%, rgba(11, 11, 14, 0) 72%)',
              }}
            />

            {/* Hero 16:9 YouTube video slot — fills maximum uncropped 16:9 area */}
            <div className="stage-video-slot relative z-10 flex min-h-0 flex-1 items-center justify-center">
              <YouTubeStage />
            </div>

            {/* Compact pitch + score telemetry strip — strictly below the video */}
            <div
              className={`relative z-20 mx-auto flex w-full max-w-[1680px] shrink-0 items-stretch gap-2 ${
                cleanStageMode ? 'h-[70px]' : 'h-[98px] xl:h-[110px]'
              }`}
            >
              <PerformanceHud
                compact={cleanStageMode}
                className={cleanStageMode ? 'w-[272px] shrink-0' : 'w-[292px] shrink-0 xl:w-[320px]'}
              />
              <div className="min-w-0 flex-1">
                <PitchHighway />
              </div>
            </div>

            {/* Side-gutter hype reactions (never overlap video lower third) */}
            <HypeLayer />
          </section>

          {/* Compact single-row transport bar */}
          {!cleanStageMode && <TransportBar />}
        </main>

        {/* Backdrop scrim when drawer overlays below 2xl (<1536px) */}
        {showDrawer && (
          <div
            className="fixed inset-0 top-11 z-30 bg-black/50 backdrop-blur-[1px] 2xl:hidden"
            aria-hidden="true"
            onClick={() => setDrawerOpen(false)}
          />
        )}

        {/* Collapsible right studio drawer */}
        {showDrawer && (
          <aside
            id="studio-drawer"
            className="fixed bottom-0 right-0 top-11 z-40 flex w-[364px] max-w-[92vw] shrink-0 flex-col border-l border-[#26262C] bg-[#141417] shadow-2xl 2xl:static 2xl:z-30 2xl:w-[368px] 2xl:shadow-none"
            aria-label="Studio console"
          >
            {/* Segmented tabs + close button */}
            <div className="flex h-10 shrink-0 items-stretch border-b border-[#26262C]">
              {RAIL_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = rightRailTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRightRailTab(tab.id)}
                    aria-pressed={active}
                    className={`relative flex flex-1 items-center justify-center gap-2 text-[12.5px] font-medium transition-colors ${
                      active
                        ? 'bg-[#1A1A1F] text-[#F2EFE9]'
                        : 'text-[#9A968E] hover:bg-[#18181C] hover:text-[#F2EFE9]'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 ${active ? 'text-[#F5A623]' : 'text-[#6C6860]'}`}
                      aria-hidden="true"
                    />
                    {tab.label}
                    {tab.id === 'queue' && (
                      <span
                        className={`rounded px-1.5 py-px font-mono text-[10px] tabular-nums ${
                          active
                            ? 'bg-[#F5A623]/18 text-[#F5A623]'
                            : 'bg-[#222228] text-[#9A968E]'
                        }`}
                      >
                        {queueLength}
                      </span>
                    )}
                    {active && (
                      <span
                        className="absolute inset-x-0 bottom-0 h-[2px] bg-[#F5A623]"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                title="Close drawer (Esc)"
                aria-label="Close studio drawer"
                className="flex w-10 shrink-0 items-center justify-center border-l border-[#26262C] text-[#9A968E] transition-colors hover:bg-[#1C1C21] hover:text-[#F2EFE9]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Drawer content */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <Suspense fallback={<DrawerFallback />}>
                {rightRailTab === 'studio' ? <VocalStudioPanel /> : <QueuePanel />}
              </Suspense>
            </div>
          </aside>
        )}
      </div>

      {/* Modals & overlays — mounted & fetched on demand */}
      {audioCheckOpen && (
        <Suspense fallback={null}>
          <AudioCheckModal />
        </Suspense>
      )}
      {recordingReviewOpen && (
        <Suspense fallback={null}>
          <RecordingReviewModal />
        </Suspense>
      )}
      {resultsOpen && (
        <Suspense fallback={null}>
          <ResultsOverlay />
        </Suspense>
      )}
    </div>
  );
}

export default App;
