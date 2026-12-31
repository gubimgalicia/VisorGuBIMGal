import { createEffect, createMemo, createSignal, onCleanup, Show, type Component } from 'solid-js';
import { allocateCost } from '../../../domain/cost/costTasks';
import { isExtrasFile } from '../../../domain/cost/extrasFile';
import { readBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { setLocale, t } from '../../i18n';
import { useStore } from '../../stores/useStore';
import { AlertTriangle, CheckCircle2 } from '../icons';
import windowStyles from '../gantt/GanttChart.module.css';
import { createWindowLink } from '../windowLink';
import { budgetWindowTransport, createBudgetMirror } from './budgetBridge';
import { BudgetPanel } from './BudgetPanel';
import type { BudgetFiles } from './budgetFiles';
import type { BudgetPlan } from './BudgetPlanBar';
import type { BudgetTools } from './budgetTools';

/** The budget on its own page (`?view=budget&channel=<id>`), for a second screen. See `budgetBridge.ts`. */
export const BudgetWindow: Component = () => {
  const channelId = new URLSearchParams(window.location.search).get('channel') ?? '';
  const transport = budgetWindowTransport(channelId);
  const mirror = createBudgetMirror({ send: (msg) => transport.send(msg), read: readBudgetInWorker });
  const { ask, from, panel } = mirror;
  const state = useStore(mirror);
  const [heardAny, setHeardAny] = createSignal(false);
  const { connected, heard } = createWindowLink({
    ready: () => transport.send({ kind: 'ready', from, last: mirror.lastRequest() }),
    ping: () => transport.send({ kind: 'ping', from }),
    closing: () => transport.send({ kind: 'closing', from }),
    has: heardAny
  });
  transport.onMessage((msg) => {
    mirror.receive(msg);
    const brings = msg.kind === 'state' && msg.all;
    if (brings) setHeardAny(true);
    heard(msg.kind, brings);
  });
  onCleanup(() => {
    mirror.dispose();
    // After the link has said goodbye.
    queueMicrotask(() => transport.dispose());
  });

  const locale = createMemo(() => state().locale);
  createEffect(() => {
    setLocale(locale());
    document.title = t('cost.windowTitle'); // setLocale writes the viewer's title
  });

  const read = createMemo(() => state().read);
  const steps = createMemo(() => state().steps);
  // The same sum as in the viewer: sending it would take longer.
  const allocation = createMemo(() => {
    const now = read();
    const tasks = steps();
    return now && tasks && now.budget.kind !== 'priceBank' ? allocateCost(now.budget, now.amounts, tasks) : null;
  });
  const plan = createMemo((): BudgetPlan | null => {
    const tasks = steps();
    const spread = allocation();
    if (!tasks || !spread) return null;
    return {
      steps: tasks,
      allocation: spread,
      busy: state().linking,
      report: state().linkReport,
      onAutoLink: () => ask({ do: 'auto-link' }),
      onRemoveStale: () => ask({ do: 'remove-stale' }),
      onSetShare: (itemId, stepId, share) => ask({ do: 'set-share', itemId, stepId, share }),
      onUndo: state().canUndoLinks ? () => ask({ do: 'undo-links' }) : null,
      onDismiss: () => ask({ do: 'dismiss-report' })
    };
  });

  /** Files on their way to the viewer, which is the one that can save them on the desktop. */
  const toSave = new Map<string, { done: (saved: boolean) => void; fail: (err: Error) => void }>();
  let fileCount = 0;
  createEffect(() => {
    const said = state().savedFile;
    const waiting = said && toSave.get(said.id);
    if (!waiting) return;
    toSave.delete(said.id);
    if (said.error === undefined) waiting.done(said.saved);
    else waiting.fail(new Error(said.error));
  });
  createEffect(() => {
    if (connected()) return;
    for (const { fail } of toSave.values()) fail(new Error(t('cost.disconnected')));
    toSave.clear();
  });

  const certifications = createMemo(() => state().certifications);
  const chosen = createMemo(() => state().certification);
  const tools: BudgetTools = {
    hasModels: () => state().hasModels,
    colors: () => state().colors,
    setColors: (colors) => ask({ do: 'colors', colors }),
    comparison: createMemo(() => state().comparison),
    compare: () => ask({ do: 'compare' }),
    stopComparing: () => ask({ do: 'stop-comparing' }),
    showElements: (guids) => ask({ do: 'show-elements', guids }),
    picking: createMemo(() => state().picking ?? null),
    setPicking: (guids) => ask({ do: 'picking', guids }),
    certifications,
    certification: createMemo(() => certifications().find((c) => c.number === chosen()) ?? null),
    previous: createMemo(() => certifications().filter((c) => c.number < (chosen() ?? 0)).at(-1) ?? null),
    propose: () => (state().canPropose ? () => ask({ do: 'propose' }) : null),
    addCertification: () => ask({ do: 'add-certification' }),
    importCertification: (file) => ask({ do: 'import-certification', file }),
    // The viewer's window saves it: on the desktop only that one can.
    exportCertification: (file) => ask({ do: 'export-certification', ...file }),
    earnedValue: createMemo(() => state().earnedValue),
    planMonths: createMemo(() => state().planMonths),
    topics: createMemo(() => state().topics),
    addTopic: (topic) => ask({ do: 'add-topic', topic }),
    saveFile: (file) =>
      new Promise((done, fail) => {
        const id = `${from}-${++fileCount}`;
        toSave.set(id, { done, fail });
        ask({ do: 'save-file', id, file });
      }),
    notice: createMemo(() => state().notice),
    dismissNotice: () => ask({ do: 'dismiss-notice' })
  };

  const files: BudgetFiles = {
    saving: createMemo(() => state().saving),
    save: () => ask({ do: 'save' }),
    saveData: () => ask({ do: 'save-data' }),
    openData: (file) => ask({ do: 'open-data', file }),
    create: (title) => ask({ do: 'create', title }),
    notice: createMemo(() => state().fileNotice),
    dismissNotice: () => ask({ do: 'dismiss-file-notice' }),
    picked: createMemo(() => state().picked)
  };

  /** Without this, a file dropped here would take the place of the page. */
  const drop = (event: DragEvent) => {
    event.preventDefault();
    const file = [...(event.dataTransfer?.files ?? [])].find((f) => /\.bc3$/i.test(f.name) || isExtrasFile(f.name));
    if (!file || !connected()) return;
    if (isExtrasFile(file.name)) files.openData(file);
    else panel.open(file);
  };

  return (
    <div class={windowStyles.window} data-testid="budget-window" onDragOver={(event) => event.preventDefault()} onDrop={drop}>
      <div class={windowStyles.titleBar}>
        <span>{t('cost.windowTitle')}</span>
        <Show when={heardAny() && connected()}>
          <span class={windowStyles.connected} data-testid="budget-connected">
            <CheckCircle2 size={12} />
            <span>{t('gantt.connectedBadge')}</span>
          </span>
        </Show>
      </div>
      <Show when={!connected()}>
        <div class={windowStyles.warning} role="alert" data-testid="budget-disconnected">
          <AlertTriangle size={14} />
          <span>{t('cost.disconnected')}</span>
        </div>
      </Show>
      <Show when={heardAny()}>
        {/* Nothing can be asked of a viewer that is not there, or of a budget that it no longer has. */}
        <div class={windowStyles.windowBody} inert={!connected() || state().behind}>
          <BudgetPanel
            store={panel}
            elements={state().elements}
            plan={plan()}
            tools={tools}
            files={files}
            marked={state().marked}
            onFrame={() => ask({ do: 'frame' })}
            onIsolate={() => ask({ do: 'isolate' })}
            onDock={() => {
              transport.send({ kind: 'dock' });
              window.close();
            }}
          />
        </div>
      </Show>
    </div>
  );
};
