import { createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import type { GanttHostSnapshot, GanttPlannerToHostMsg } from '../../../domain/schedule4d/ganttBridge';
import { t } from '../../i18n';
import type { ItemElements } from '../../viewer/budgetElements';
import { BudgetPanel } from '../cost/BudgetPanel';
import type { BudgetPlan } from '../cost/BudgetPlanBar';
import type { BudgetPanelStore } from '../cost/budgetBridge';
import type { BudgetFiles } from '../cost/budgetFiles';
import type { BudgetTools } from '../cost/budgetTools';
import shellStyles from '../../styles/WorkspaceShell.module.css';
import styles from './GanttDock.module.css';
import { clampDockHeight, MIN_DOCK_HEIGHT, MIN_VIEWER_HEIGHT, type GanttPlace } from './ganttPlace';
import { GanttWorkspace } from './GanttPlannerWindow';

const KEY_STEP = 24;

export type DockView = 'plan' | 'budget';

const VIEWS = { plan: 'cost.tabPlan', budget: 'cost.title' } as const;

/** The planner and the budget under the 3D model, which can still be used. Goes right after the viewer's workspace. */
export const GanttDock: Component<{
  view: DockView;
  onView: (view: DockView) => void;
  /** The planner has been opened here. It stays, though hidden, or it would lose its zoom and selection. */
  hasPlan: boolean;
  /** Of the selected item of the budget. */
  itemElements: ItemElements | null;
  budgetStore: BudgetPanelStore;
  budgetPlan: BudgetPlan | null;
  budgetTools: BudgetTools;
  budgetFiles: BudgetFiles;
  /** Items of the element selected in the 3D view. */
  markedItems: readonly string[];
  budgetNotice: string | null;
  onDismissBudgetNotice: () => void;
  onDetachBudget: () => void;
  onFrameItem: () => void;
  onIsolateItem: () => void;
  snapshot: GanttHostSnapshot;
  onCommand: (msg: GanttPlannerToHostMsg) => void;
  place: GanttPlace;
  onPlace: (patch: Partial<GanttPlace>) => void;
  onDetach: () => void;
  onClose: () => void;
}> = (props) => {
  let dockRef!: HTMLElement;
  const [resizing, setResizing] = createSignal(false);
  const [available, setAvailable] = createSignal(window.innerHeight);

  /** What the viewer and the planner share: everything under the header. */
  const measure = () => {
    const header = document.querySelector('.app-header')?.getBoundingClientRect().height ?? 0;
    setAvailable(window.innerHeight - header);
  };
  // The saved height is kept in a window that is too short for it, and comes back in a taller one.
  const height = () => clampDockHeight(props.place.height ?? available() * 0.45, available());
  const setHeight = (next: number) => props.onPlace({ height: clampDockHeight(next, available()) });

  onMount(() => {
    measure();
    window.addEventListener('resize', measure);
    const opener = document.activeElement;
    const panel = props.view === 'budget' ? 'budget-panel' : 'gantt-workspace';
    dockRef.querySelector<HTMLElement>(`[data-testid="${panel}"]`)?.focus({ preventScroll: true });
    onCleanup(() => {
      window.removeEventListener('resize', measure);
      // Once the viewer is no longer inert under a maximised planner.
      queueMicrotask(() => {
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
      });
    });
  });

  const startResize = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    const from = height() + event.clientY;
    const listeners = new AbortController();
    const { signal } = listeners;
    handle.setPointerCapture(event.pointerId);
    setResizing(true);
    const stop = () => {
      listeners.abort();
      setResizing(false);
    };
    handle.addEventListener('pointermove', (move) => setHeight(from - move.clientY), { signal });
    handle.addEventListener('pointerup', stop, { signal });
    handle.addEventListener('lostpointercapture', stop, { signal });
  };

  return (
    <section
      ref={dockRef}
      class={props.place.maximised ? `${styles.dock} ${styles.maximised}` : styles.dock}
      style={{ height: props.place.maximised ? undefined : `${height()}px` }}
      aria-label={t(props.view === 'budget' ? 'cost.title' : 'gantt.windowTitle')}
      data-testid="gantt-dock"
      onKeyDown={(event) => {
        // The planner has used it: the tools of the 3D view stay as they are.
        if (event.key === 'Escape') event.stopPropagation();
      }}
    >
      <Show when={!props.place.maximised}>
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('gantt.dockResize')}
          aria-valuenow={height()}
          aria-valuemin={MIN_DOCK_HEIGHT}
          aria-valuemax={Math.max(MIN_DOCK_HEIGHT, available() - MIN_VIEWER_HEIGHT)}
          tabIndex={0}
          title={t('gantt.dockResize')}
          class={`${shellStyles.resizeHandleHorizontal} ${resizing() ? shellStyles.resizeHandleHorizontalActive : ''}`}
          data-testid="gantt-dock-resize"
          onPointerDown={startResize}
          onKeyDown={(event) => {
            const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
            if (!direction) return;
            event.preventDefault();
            setHeight(height() + direction * KEY_STEP);
          }}
        />
      </Show>
      <div class={styles.views} role="group" aria-label={t('cost.dockTabs')}>
        <For each={Object.keys(VIEWS) as DockView[]}>
          {(view) => (
            <button
              type="button"
              class={props.view === view ? styles.viewActive : styles.view}
              aria-pressed={props.view === view}
              data-testid={`dock-view-${view}`}
              onClick={() => props.onView(view)}
            >
              {t(VIEWS[view])}
            </button>
          )}
        </For>
      </div>
      <div class={styles.body}>
        <Show when={props.hasPlan}>
          {/* Hidden, it keeps its size: the chart measures itself. */}
          <div class={styles.layer} classList={{ [styles.away]: props.view !== 'plan' }}>
            <GanttWorkspace
              snapshot={props.snapshot}
              onCommand={(msg) => props.onCommand(msg)}
              onDetach={() => props.onDetach()}
              maximised={props.place.maximised}
              onMaximise={(maximised) => props.onPlace({ maximised })}
              onClose={() => props.onClose()}
            />
          </div>
        </Show>
        <Show when={props.view === 'budget'}>
          <div class={styles.layer}>
            <BudgetPanel
              store={props.budgetStore}
              marked={props.markedItems}
              notice={props.budgetNotice}
              onDismissNotice={() => props.onDismissBudgetNotice()}
              onDetach={() => props.onDetachBudget()}
              elements={props.itemElements}
              plan={props.budgetPlan}
              tools={props.budgetTools}
              files={props.budgetFiles}
              onFrame={() => props.onFrameItem()}
              onIsolate={() => props.onIsolateItem()}
              maximised={props.place.maximised}
              onMaximise={(maximised) => props.onPlace({ maximised })}
              onClose={() => props.onClose()}
            />
          </div>
        </Show>
      </div>
    </section>
  );
};
