import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';

const ROWS_PER_BLOCK = 50;

interface LazyRowsProps<T> {
  items: readonly T[];
  /** Height of a row. An estimate is enough: a block that has been drawn keeps its real height. */
  rowPx: number;
  /** One of many lists, below the first: it draws nothing until it is near. */
  waits?: boolean;
  children: (item: T) => JSX.Element;
}

/**
 * Every row of a long list. A group may have tens of thousands, so they go in blocks, and only the
 * blocks in or near the visible part of the panel draw their rows; the others just take their place.
 */
export function LazyRows<T>(props: LazyRowsProps<T>): JSX.Element {
  let list!: HTMLDivElement;
  // Kept when the items change, so that the list is never blank until the observer answers.
  const [near, setNear] = createSignal<ReadonlySet<number>>(new Set(props.waits ? [] : [0]));
  const blocks = createMemo(() => {
    const out: { rows: readonly T[]; height: number }[] = [];
    for (let i = 0; i < props.items.length; i += ROWS_PER_BLOCK) {
      const rows = props.items.slice(i, i + ROWS_PER_BLOCK);
      out.push({ rows, height: rows.length * props.rowPx });
    }
    return out;
  });

  createEffect(() => {
    const current = blocks();
    if (current.length === 0) return;
    let observer: IntersectionObserver | undefined;
    let done = false;
    onCleanup(() => {
      done = true;
      observer?.disconnect();
    });
    // The list may not be in the page yet, and a browser that observes it then never looks again.
    queueMicrotask(() => {
      if (done) return;
      const indexOf = new Map<Element, number>([...list.children].map((el, i) => [el, i]));
      observer = new IntersectionObserver(
        (entries) =>
          setNear((prev) => {
            const next = new Set(prev);
            for (const { target, isIntersecting, boundingClientRect } of entries) {
              const i = indexOf.get(target)!;
              if (isIntersecting) next.add(i);
              // A hidden panel measures nothing.
              else if (next.delete(i) && boundingClientRect.height > 0) current[i].height = boundingClientRect.height;
            }
            return next;
          }),
        // The margin only counts from the element that scrolls.
        { root: list.closest('.c4d-issues-list, .panel-body, [data-lazy-scroll]'), rootMargin: '400px 0px' }
      );
      for (const el of list.children) observer.observe(el);
    });
  });

  return (
    <div ref={list} role="list">
      <For each={blocks()}>
        {(block, i) => (
          // flow-root: the margin of the last row counts in the height of the block.
          <div
            role="presentation"
            style={{ display: 'flow-root', height: near().has(i()) ? undefined : `${block.height}px` }}
          >
            <Show when={near().has(i())}>
              <For each={block.rows}>{(item) => props.children(item)}</For>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
