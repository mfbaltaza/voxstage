import { Download, Mic2, Music2, X } from 'lucide-react';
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
      className="fixed inset-0 z-[95] flex items-center justify-center bg-booth/85 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recording-review-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-lg border border-hairline-strong bg-console shadow-[0_32px_100px_rgba(0,0,0,0.8)]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3">
          <div className="flex items-center gap-2.5">
            <span className="h-2 w-2 rounded-full bg-amber-stage" aria-hidden="true" />
            <h2
              id="recording-review-title"
              className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-muted"
            >
              Recording Review
            </h2>
          </div>
          <button
            type="button"
            onClick={close}
            className="rounded-md p-1.5 text-ink-muted transition hover:bg-console-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage"
            aria-label="Close recording review"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-5 pb-5 pt-5">
          {/* Track */}
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-hairline-strong bg-console-raised text-ink-muted">
              {isMix ? (
                <Music2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Mic2 className="h-4 w-4" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <p className="truncate font-display text-base font-semibold text-ink">
                {lastRecording.trackTitle || 'Untitled performance'}
              </p>
              <p className="text-xs text-ink-faint">
                {new Date(lastRecording.createdAt).toLocaleString()}
              </p>
            </div>
          </div>

          {/* Tape-deck playback strip */}
          <div className="mt-5 rounded-md border border-hairline bg-booth p-3">
            <audio
              controls
              src={lastRecording.blobUrl}
              preload="metadata"
              className="h-11 w-full [color-scheme:dark]"
            >
              Your browser does not support the audio element.
            </audio>
            <dl className="mt-3 grid grid-cols-4 divide-x divide-hairline border-t border-hairline pt-3 font-mono text-xs">
              <div className="px-3 first:pl-0">
                <dt className="text-[10px] uppercase tracking-[0.14em] text-ink-faint">Source</dt>
                <dd className="mt-1 text-ink">{modeLabel}</dd>
              </div>
              <div className="px-3">
                <dt className="text-[10px] uppercase tracking-[0.14em] text-ink-faint">Length</dt>
                <dd className="mt-1 tabular-nums text-ink">
                  {formatDuration(lastRecording.durationSec)}
                </dd>
              </div>
              <div className="min-w-0 px-3">
                <dt className="text-[10px] uppercase tracking-[0.14em] text-ink-faint">Format</dt>
                <dd className="mt-1 truncate text-ink" title={lastRecording.mimeType}>
                  {lastRecording.mimeType.split(';')[0] || 'audio/webm'}
                </dd>
              </div>
              <div className="px-3 last:pr-0">
                <dt className="text-[10px] uppercase tracking-[0.14em] text-ink-faint">Size</dt>
                <dd className="mt-1 tabular-nums text-ink">
                  {formatFileSize(lastRecording.blob.size)}
                </dd>
              </div>
            </dl>
          </div>

          {/* Actions */}
          <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row">
            <button
              type="button"
              onClick={close}
              className="flex-1 rounded-md border border-hairline-strong bg-console-raised px-4 py-2.5 text-[13px] font-medium text-ink transition hover:bg-console-hover active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage"
            >
              Back to Stage
            </button>
            <a
              href={lastRecording.blobUrl}
              download={downloadName}
              className="flex flex-1 items-center justify-center gap-2 rounded-md bg-amber-stage px-4 py-2.5 text-[13px] font-semibold text-booth transition hover:brightness-110 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-console"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download Performance
            </a>
          </div>
          <p className="mt-3 truncate text-center font-mono text-[11px] text-ink-faint">
            {downloadName}
          </p>
        </div>
      </div>
    </div>
  );
}

export default RecordingReviewModal;
