import { onCleanup, onMount, type Component } from 'solid-js';
import type { PluginContext, VisorPlugin } from '../../domain/plugins/PluginApi';

interface PluginPanelHostProps {
  plugin: VisorPlugin;
  context: PluginContext;
}

/**
 * Mounts an external or local plugin's panel into a dedicated DOM container and
 * runs its cleanup hook when unmounted.
 */
export const PluginPanelHost: Component<PluginPanelHostProps> = (props) => {
  let hostEl: HTMLDivElement | undefined;

  onMount(() => {
    if (!hostEl || !props.plugin.panel) return;
    let dispose: (() => void) | void;
    try {
      dispose = props.plugin.panel.mount(hostEl, props.context);
    } catch (err) {
      console.error(`[VisorGuBIMGal] Plugin "${props.plugin.id}" panel mount error:`, err);
    }
    onCleanup(() => {
      if (typeof dispose === 'function') {
        try {
          dispose();
        } catch {
          // Ignore plugin cleanup errors
        }
      }
      if (hostEl) hostEl.innerHTML = '';
    });
  });

  return <div ref={hostEl} data-plugin-panel={props.plugin.id} />;
};
