import type { PerformanceRecorder, PerformanceRecorderStatus } from '../rendering/PerformanceRecorder';
import { Lifetime } from './Lifetime';

export type PerformanceRecorderElements = {
  container: HTMLElement | null;
  start: HTMLButtonElement | null;
  export: HTMLButtonElement | null;
  status: HTMLOutputElement | null;
};

export type PerformanceRecorderControlState = {
  startLabel: string;
  exportDisabled: boolean;
  status: string;
};

export function performanceRecorderControlsMarkup(enabled: boolean): string {
  if (!enabled) return '';
  return `<section id="performance-recorder-controls" class="performance-recorder-controls" aria-label="Performance recorder">
    <div class="performance-recorder-actions">
      <button id="performance-log-start" type="button">Start performance log</button>
      <button id="performance-log-export" type="button" disabled>Export performance log</button>
    </div>
    <output id="performance-log-status" class="performance-log-status" aria-live="polite">Ready · no samples</output>
    <small>Local JSON only · about 5 minutes · cleared on reload</small>
  </section>`;
}

export function performanceRecorderControlState(status: PerformanceRecorderStatus): PerformanceRecorderControlState {
  const seconds = Math.floor(status.visibleDurationMs / 1_000);
  const frames = status.frameCount.toLocaleString('en-US');
  let projection = 'Ready · no samples';
  if (status.recording) projection = `Recording${status.hidden ? ' · hidden' : ''} · ${seconds} s · ${frames} frames`;
  else if (status.stopReason === 'buffer-limit') projection = 'Buffer limit reached · export available';
  else if (status.hasSamples) projection = `Stopped · ${seconds} s · ${frames} frames`;
  return {
    startLabel: status.recording ? 'Stop performance log' : 'Start performance log',
    exportDisabled: status.recording || !status.hasSamples,
    status: projection,
  };
}

export function performanceLogFilename(version: string, timestamp = new Date()): string {
  const safeVersion = version.replace(/[^a-zA-Z0-9.-]/g, '-');
  const safeTimestamp = timestamp.toISOString().replace(/[:.]/g, '-');
  return `infuse-performance-${safeVersion}-${safeTimestamp}.json`;
}

const iosDevice = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
};

const exportCancelled = (error: unknown): boolean => typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';

export async function exportPerformanceRecorderLog(recorder: PerformanceRecorder): Promise<'downloaded' | 'shared' | 'cancelled'> {
  const filename = performanceLogFilename(recorder.buildVersion);
  const blob = new Blob([recorder.serialize()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const file = typeof File === 'function' ? new File([blob], filename, { type: 'application/json' }) : null;
    let shareSupported = false;
    if (file && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
      try { shareSupported = navigator.canShare({ files: [file] }); }
      catch { shareSupported = false; }
    }
    let shareAttempted = false;
    const share = async (): Promise<'shared'> => {
      if (!file || !shareSupported) throw new Error('File sharing is unavailable.');
      shareAttempted = true;
      await navigator.share({ title: 'Infuse performance log', files: [file] });
      return 'shared';
    };
    const download = (): 'downloaded' => {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.hidden = true;
      document.body.append(anchor);
      try { anchor.click(); } finally { anchor.remove(); }
      return 'downloaded';
    };
    if (iosDevice() && shareSupported) {
      try { return await share(); }
      catch (error) { if (exportCancelled(error)) return 'cancelled'; }
    }
    try { return download(); }
    catch (error) {
      if (shareSupported && !shareAttempted) {
        try { return await share(); }
        catch (shareError) {
          if (exportCancelled(shareError)) return 'cancelled';
          throw shareError;
        }
      }
      throw error;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function mountPerformanceRecorderControls(
  elements: PerformanceRecorderElements,
  recorder: PerformanceRecorder | undefined,
  options: {
    enabled: boolean;
    confirm: (message: string, actionLabel?: string) => Promise<boolean>;
    notify: (message: string) => void;
  },
): () => void {
  const { container, start, export: exportButton, status } = elements;
  if (!options.enabled || !recorder || !container || !start || !exportButton || !status) {
    if (container) container.hidden = true;
    return () => {};
  }
  const lifetime = new Lifetime();
  const render = (): void => {
    const state = performanceRecorderControlState(recorder.status);
    container.hidden = !options.enabled;
    start.textContent = state.startLabel;
    start.setAttribute('aria-pressed', String(recorder.recording));
    start.title = recorder.hasUnsavedRecording ? 'Ask before replacing the unsaved recording' : '';
    exportButton.disabled = state.exportDisabled;
    status.textContent = state.status;
  };
  lifetime.listen(start, 'click', async () => {
    if (recorder.recording) {
      recorder.stop();
      render();
      return;
    }
    const replaceUnsaved = recorder.hasUnsavedRecording;
    if (replaceUnsaved && !await options.confirm('Start a new performance log? The current unsaved recording will be discarded.', 'Start new log')) return;
    if (lifetime.disposed) return;
    recorder.start(replaceUnsaved);
    render();
  });
  lifetime.listen(exportButton, 'click', async () => {
    if (recorder.recording || !recorder.hasSamples) return;
    try {
      const result = await exportPerformanceRecorderLog(recorder);
      if (result === 'cancelled') options.notify('Export cancelled · recording kept');
      else {
        recorder.markExported();
        options.notify(result === 'shared' ? 'Performance log shared' : 'Performance log downloaded');
      }
    } catch {
      options.notify('Export failed · recording kept');
    }
    if (!lifetime.disposed) render();
  });
  lifetime.listen(document, 'visibilitychange', render);
  const timer = window.setInterval(render, 1_000);
  lifetime.add(() => window.clearInterval(timer));
  render();
  return () => lifetime.dispose();
}
