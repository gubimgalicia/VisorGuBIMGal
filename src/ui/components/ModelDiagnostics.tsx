import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { AlertTriangle, ChevronDown, ChevronRight } from './icons';
import type { KernelDiagnostic } from '../../domain/kernel/KernelPort';
import type { ElementRef, ModelId } from '../../domain/models/ModelRecord';
import { t } from '../i18n';

interface ModelDiagnosticsProps {
  modelId: ModelId;
  diagnostics: readonly KernelDiagnostic[];
  onSelectElement: (ref: ElementRef) => void;
}

/** Entries shown per code: a large model can have a thousand of the same warning. */
const ENTRIES_PER_GROUP = 20;

const SEVERITIES = ['error', 'warning', 'info'] as const;

const SEVERITY_KEYS = {
  error: 'diagnostics.severityError',
  warning: 'diagnostics.severityWarning',
  info: 'diagnostics.severityInfo'
} as const;

const COLORS: Record<KernelDiagnostic['severity'], string> = {
  error: 'var(--danger)',
  warning: 'var(--warning)',
  info: 'var(--text-muted)'
};

interface Group {
  severity: KernelDiagnostic['severity'];
  code: string;
  items: KernelDiagnostic[];
}

/** One group per severity and code, the most severe first, then the most frequent. */
function groupDiagnostics(diagnostics: readonly KernelDiagnostic[]): Group[] {
  const groups = new Map<string, Group>();
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.severity}\u0000${diagnostic.code}`;
    let group = groups.get(key);
    if (!group) {
      group = { severity: diagnostic.severity, code: diagnostic.code, items: [] };
      groups.set(key, group);
    }
    group.items.push(diagnostic);
  }
  return [...groups.values()].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      b.items.length - a.items.length ||
      a.code.localeCompare(b.code)
  );
}

/** Load diagnostics of one model: a count by severity that opens a list grouped by code. */
export const ModelDiagnostics: Component<ModelDiagnosticsProps> = (props) => {
  const [open, setOpen] = createSignal(false);

  const counts = createMemo(() =>
    SEVERITIES.map((severity) => ({
      severity,
      count: props.diagnostics.filter((item) => item.severity === severity).length
    })).filter(({ count }) => count > 0)
  );

  const groups = createMemo(() => (open() ? groupDiagnostics(props.diagnostics) : []));
  const worst = () => counts()[0]?.severity ?? 'info';
  const summary = () =>
    counts()
      .map(({ severity, count }) => t(SEVERITY_KEYS[severity], { count }))
      .join(' · ') || t('diagnostics.summaryFallback', { count: props.diagnostics.length });

  return (
    <Show when={props.diagnostics.length > 0}>
      <div class="model-diagnostics">
        <button
          type="button"
          class="model-diagnostics-toggle"
          aria-expanded={open()}
          onClick={() => setOpen((prev) => !prev)}
          title={open() ? t('diagnostics.hideTitle') : t('diagnostics.showTitle')}
        >
          <Show when={open()} fallback={<ChevronRight size={12} />}>
            <ChevronDown size={12} />
          </Show>
          <AlertTriangle size={12} color={COLORS[worst()]} />
          <span>{summary()}</span>
        </button>

        <Show when={open()}>
          <For each={groups()}>
            {(group) => (
              <div class="model-diagnostics-group">
                <div class="model-diagnostics-code" style={{ color: COLORS[group.severity] }}>
                  <code>{group.code}</code>
                  <span>{group.items.length}</span>
                </div>
                <For each={group.items.slice(0, ENTRIES_PER_GROUP)}>
                  {(item) => (
                    <div class="model-diagnostics-item">
                      <Show when={item.expressId !== undefined}>
                        <button
                          type="button"
                          class="model-diagnostics-element"
                          onClick={() =>
                            props.onSelectElement({
                              modelId: props.modelId,
                              expressId: item.expressId!
                            })
                          }
                          title={t('diagnostics.selectElementTitle')}
                        >
                          #{item.expressId}
                        </button>
                      </Show>
                      <span>{item.message}</span>
                    </div>
                  )}
                </For>
                <Show when={group.items.length > ENTRIES_PER_GROUP}>
                  <div class="model-diagnostics-more">
                    {t('common.andMore', { count: group.items.length - ENTRIES_PER_GROUP })}
                  </div>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>
    </Show>
  );
};
