import { createSignal, createUniqueId, Show, type Component, type JSX } from 'solid-js';
import { dismissable } from '../dismissable';
import { Check, ChevronDown } from '../icons';
import styles from './GanttChart.module.css';

/** One line of a `ToolMenu`. With `checked` it is something that is on or off. */
export const MenuItem: Component<{
  label: string;
  testid: string;
  icon?: JSX.Element;
  title?: string;
  disabled?: boolean;
  checked?: boolean;
  onSelect: () => void;
}> = (props) => (
  <button
    type="button"
    class={styles.menuItem}
    role={props.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
    aria-checked={props.checked}
    tabIndex={-1}
    disabled={props.disabled}
    title={props.title}
    data-testid={props.testid}
    onClick={() => props.onSelect()}
  >
    <span class={styles.menuIcon}>{props.icon}</span>
    <span class={styles.menuLabel}>{props.label}</span>
    <Show when={props.checked}>
      <Check size={12} />
    </Show>
  </button>
);

const EDGE = 8;

/** Moves what has just opened back into the window, over its button if there is no room under it. */
function keepInWindow(el: HTMLElement): void {
  el.style.translate = '';
  const { right, top, bottom } = el.getBoundingClientRect();
  const x = Math.min(0, window.innerWidth - EDGE - right);
  const y = Math.max(EDGE - top, Math.min(0, window.innerHeight - EDGE - bottom));
  if (x < 0 || y < 0) el.style.translate = `${x}px ${Math.min(0, y)}px`;
}

/** A button of the toolbar that opens a list of commands. */
export const ToolMenu: Component<{
  label: string;
  testid: string;
  icon?: JSX.Element;
  /** Something of this menu is open or on. */
  active?: boolean;
  onOpen?: () => void;
  /** `MenuItem`s. */
  children: JSX.Element;
  /** Fields under the commands. Using them does not close the menu. */
  fields?: JSX.Element;
}> = (props) => {
  let rootRef: HTMLDivElement | undefined;
  let buttonRef!: HTMLButtonElement;
  let menuRef!: HTMLDivElement;
  let popoverRef!: HTMLDivElement;
  const popoverId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  dismissable(open, () => setOpen(false), () => rootRef, () => buttonRef);

  const items = () => [...menuRef.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')];
  const show = (last = false) => {
    props.onOpen?.();
    setOpen(true);
    keepInWindow(popoverRef);
    items().at(last ? -1 : 0)?.focus();
  };
  const move = (event: KeyboardEvent) => {
    // The planner has its own keys, such as Delete for the selected tasks.
    event.stopPropagation();
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: list[(at + 1) % list.length],
      ArrowUp: list[(at <= 0 ? list.length : at) - 1],
      Home: list[0],
      End: list.at(-1)
    }[event.key];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <div
      class={styles.popoverAnchor}
      ref={rootRef}
      onFocusOut={(e) => {
        // Tab leaves the menu. Without a new target the window lost the focus, or a press went elsewhere.
        if (e.relatedTarget && !rootRef?.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        type="button"
        ref={buttonRef}
        class={`btn btn-secondary btn-xs ${props.active ? styles.menuActive : ''}`}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={popoverId}
        data-testid={props.testid}
        onClick={() => (open() ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          show(e.key === 'ArrowUp');
        }}
      >
        {props.icon}
        <span>{props.label}</span>
        <ChevronDown size={12} />
      </button>
      <div ref={popoverRef} id={popoverId} class={`${styles.popover} ${styles.menu}`} hidden={!open()}>
        <div
          ref={menuRef}
          role="menu"
          aria-label={props.label}
          onKeyDown={move}
          onClick={(e) => {
            if (!(e.target as Element).closest('[role^="menuitem"]')) return;
            // The focus goes back before the menu hides, unless the command has already moved it.
            if (menuRef.contains(document.activeElement)) buttonRef.focus();
            setOpen(false);
          }}
        >
          {props.children}
        </div>
        <Show when={props.fields}>
          <div class={styles.menuFields}>{props.fields}</div>
        </Show>
      </div>
    </div>
  );
};
