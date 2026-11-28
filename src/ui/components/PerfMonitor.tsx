import { createEffect, createSignal, onCleanup, type Component } from 'solid-js';
import type { RendererPort } from '../../domain/kernel/RendererPort';
import { computeFps, formatPerfStats, type PerfDisplay } from '../viewer/perfMonitor';
import { t } from '../i18n';

interface PerfMonitorProps {
  renderer: RendererPort;
}

export const PerfMonitor: Component<PerfMonitorProps> = (props) => {
  const [display, setDisplay] = createSignal<PerfDisplay>(
    formatPerfStats(props.renderer.getDebugStats(), null)
  );

  createEffect(() => {
    const renderer = props.renderer;
    const initial = renderer.getDebugStats();
    let lastSample = { frames: initial.renderCount, time: performance.now() };
    setDisplay(formatPerfStats(initial, 0));

    const timer = window.setInterval(() => {
      const stats = renderer.getDebugStats();
      const now = performance.now();
      const fps = computeFps(stats.renderCount - lastSample.frames, now - lastSample.time);
      lastSample = { frames: stats.renderCount, time: now };
      setDisplay(formatPerfStats(stats, fps));
    }, 250);

    onCleanup(() => window.clearInterval(timer));
  });

  return (
    <div class="perf-monitor-hud tabular-nums" aria-label={t('perf.ariaLabel')}>
      <div class="perf-monitor-title">{t('perf.title')}</div>
      <div class="perf-monitor-row">
        <span class="perf-monitor-label">{t('perf.fpsLabel')}</span>
        <span class="perf-monitor-val perf-fps">{display().fps}</span>
      </div>
      <div class="perf-monitor-row">
        <span class="perf-monitor-label">{t('perf.cpuLabel')}</span>
        <span class="perf-monitor-val perf-cpu">{display().frameCpu}</span>
      </div>
      <div class="perf-monitor-row">
        <span class="perf-monitor-label">{t('perf.batchesLabel')}</span>
        <span class="perf-monitor-val perf-batches">{display().batches}</span>
      </div>
      <div class="perf-monitor-row">
        <span class="perf-monitor-label">{t('perf.pickedLabel')}</span>
        <span class="perf-monitor-val perf-picked">{display().pickedBatches}</span>
      </div>
      <div class="perf-monitor-row">
        <span class="perf-monitor-label">{t('perf.gpuMemoryLabel')}</span>
        <span class="perf-monitor-val perf-gpu">{display().gpuMemory}</span>
      </div>
      <div class="perf-monitor-row">
        <span class="perf-monitor-label">{t('perf.recordsModelsLabel')}</span>
        <span class="perf-monitor-val perf-records">
          {display().records} / {display().models}
        </span>
      </div>
    </div>
  );
};
