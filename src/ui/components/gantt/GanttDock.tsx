import { createSignal, onCleanup, onMount, Show, type Component } from 'solid-js';
import type { GanttHostSnapshot, GanttPlannerToHostMsg } from '../../../domain/schedule4d/ganttBridge';
import { t } from '../../i18n';
import shellStyles from '../../styles/WorkspaceShell.module.css';
import styles from './GanttDock.module.css';
import { clampDockHeight, MIN_DOCK_HEIGHT, MIN_VIEWER_HEIGHT, type GanttPlace } from './ganttPlace';
import { GanttWorkspace } from './GanttPlannerWindow';

const KEY_STEP = 24;

/** The planner under the 3D model, which can still be used. Goes right after the viewer's workspace. */
export const GanttDock: Component<{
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
    dockRef.querySelector<HTMLElement>('[data-testid="gantt-workspace"]')?.focus({ preventScroll: true });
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
      aria-label={t('gantt.windowTitle')}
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
      <div class={styles.body}>
        <GanttWorkspace
          snapshot={props.snapshot}
          onCommand={(msg) => props.onCommand(msg)}
          onDetach={() => props.onDetach()}
          maximised={props.place.maximised}
          onMaximise={(maximised) => props.onPlace({ maximised })}
          onClose={() => props.onClose()}
        />
      </div>
    </section>
  );
};
