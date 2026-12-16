import { Download, Mic2, Music2, Sparkles, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

function slugify(input: string): string {
  const slug = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'performance';
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? `0${s}` : s}`;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RecordingReviewModal() {
  const open = useAppStore((s) => s.recordingReviewOpen);
  const lastRecording = useAppStore((s) => s.lastRecording);
  const setRecordingReviewOpen = useAppStore((s) => s.setRecordingReviewOpen);

  if (!open || !lastRecording) return null;

  const slug = slugify(lastRecording.trackTitle || 'performance');
  const downloadName = `voxstage-${slug}.${lastRecording.fileExt}`;
  const isMix = lastRecording.mode === 'mix';
  const modeLabel = isMix ? 'Full Mix' : 'Vocals Only';

  const close = () => setRecordingReviewOpen(false);

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-3 backdrop-blur-md sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recording-review-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="relative w-full max-w-lg overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-b from-[#14132d] to-[#0a0b18] shadow-[0_30px_120px_rgba(0,0,0,0.85),0_0_0_1px_rgba(244,114,182,0.12)]">
        {/* Decorative header glow */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-fuchsia-500/20 via-violet-500/10 to-transparent" />

        <div className="relative px-6 pb-6 pt-5">
          {/* Header */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-fuchsia-500 to-violet-500 text-white shadow-[0_0_28px_rgba(217,70,239,0.45)]">
                <Sparkles className="h-5 w-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-fuchsia-300/80">
                  Take Saved
                </p>
                <h2
                  id="recording-review-title"
                  className="text-lg font-black tracking-tight text-white"
                >
                  Recording Review
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={close}
              className="rounded-xl border border-white/10 bg-white/[0.04] p-2 text-slate-400 transition hover:border-white/20 hover:bg-white/10 hover:text-white"
              aria-label="Close recording review"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Track info */}
          <div className="mt-5 rounded-2xl border border-white/[0.08] bg-white/[0.035] p-4">
            <div className="flex items-center gap-3">
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1 ${
                  isMix
                    ? 'bg-violet-500/15 text-violet-200 ring-violet-400/30'
                    : 'bg-fuchsia-500/15 text-fuchsia-200 ring-fuchsia-400/30'
                }`}
              >
                {isMix ? <Music2 className="h-5 w-5" /> : <Mic2 className="h-5 w-5" />}
              </span>
              <div className="min-w-0">
                <p className="truncate text-[15px] font-bold text-white">
                  {lastRecording.trackTitle || 'Untitled performance'}
                </p>
                <p className="text-[11px] text-slate-400">
                  {new Date(lastRecording.createdAt).toLocaleString()}
                </p>
              </div>
              <span
                className={`ml-auto shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-black uppercase tracking-wider ${
                  isMix
                    ? 'border-violet-400/40 bg-violet-500/15 text-violet-100'
                    : 'border-fuchsia-400/40 bg-fuchsia-500/15 text-fuchsia-100'
                }`}
              >
                {modeLabel}
              </span>
            </div>

            {/* Meta stats */}
            <div className="mt-4 grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2">
                <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-slate-500">
                  Duration
                </p>
                <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-100">
                  {formatDuration(lastRecording.durationSec)}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2">
                <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-slate-500">
                  Format
                </p>
                <p
                  className="mt-0.5 truncate font-mono text-[11px] font-semibold text-slate-100"
                  title={lastRecording.mimeType}
                >
                  {lastRecording.mimeType.split(';')[0] || 'audio/webm'}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2">
                <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-slate-500">
                  File
                </p>
                <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-100">
                  {formatFileSize(lastRecording.blob.size)}
                </p>
              </div>
            </div>
          </div>

          {/* Player */}
          <div className="mt-4 rounded-2xl border border-white/[0.08] bg-black/40 p-3">
            <audio
              controls
              src={lastRecording.blobUrl}
              preload="metadata"
              className="h-11 w-full [color-scheme:dark]"
            >
              Your browser does not support the audio element.
            </audio>
          </div>

          {/* Actions */}
          <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row">
            <button
              type="button"
              onClick={close}
              className="flex-1 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2.5 text-xs font-bold text-slate-200 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white"
            >
              Back to Stage
            </button>
            <a
              href={lastRecording.blobUrl}
              download={downloadName}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-fuchsia-500 to-violet-500 px-4 py-2.5 text-xs font-black text-white shadow-[0_10px_30px_rgba(168,85,247,0.4)] transition hover:brightness-110"
            >
              <Download className="h-4 w-4" />
              Download Performance
            </a>
          </div>
          <p className="mt-3 text-center font-mono text-[10px] text-slate-600">
            {downloadName}
          </p>
        </div>
      </div>
    </div>
  );
}

export default RecordingReviewModal;
