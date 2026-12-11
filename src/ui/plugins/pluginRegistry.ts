import { createStore } from '../stores/createStore';
import type { SelectedElementDetails } from '../../domain/models/ModelRecord';
import type {
  PluginContext,
  PluginStorage,
  VisorPlugin
} from '../../domain/plugins/PluginApi';

export interface PluginRegistryState {
  plugins: VisorPlugin[];
  /** Monotonic counter bumped whenever a plugin calls `notifyPropertiesChanged()`. */
  propertiesVersion: number;
}

const VALID_PLUGIN_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function isValidPluginId(id: string): boolean {
  return VALID_PLUGIN_ID.test(id);
}

/**
 * Validates that a runtime plugin entry path inside `plugin/manifest.json` is strictly
 * same-origin relative (no scheme, no protocol-relative `//`, no `..` traversal, raw or
 * percent-encoded) and names a `.js` / `.mjs` file (no query or fragment).
 */
export function isSafeRelativePluginEntry(entry: string): boolean {
  const trimmed = entry.trim();
  if (!trimmed) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return false;
  }
  // A query or fragment would let `x.txt?.js` pass the extension check.
  if (/[?#]/.test(trimmed) || /[?#]/.test(decoded)) return false;
  for (const candidate of [trimmed, decoded]) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) return false;
    if (candidate.startsWith('//') || candidate.startsWith('/') || candidate.startsWith('\\')) {
      return false;
    }
    const parts = candidate.replace(/\\/g, '/').split('/');
    if (parts.some((p) => p === '..')) return false;
  }
  return /\.(mjs|js)$/i.test(decoded);
}

export function createScopedPluginStorage(pluginId: string): PluginStorage {
  const prefix = `gubim:plugin:${pluginId}:`;
  return {
    get<T = unknown>(key: string): T | null {
      try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(prefix + key);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch {
        return null;
      }
    },
    set(key: string, value: unknown): void {
      try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(prefix + key, JSON.stringify(value));
      } catch {
        // Ignore storage quota or private mode failures
      }
    },
    remove(key: string): void {
      try {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem(prefix + key);
      } catch {
        // Ignore
      }
    }
  };
}

export function createPluginRegistry() {
  const store = createStore<PluginRegistryState>(() => ({
    plugins: [],
    propertiesVersion: 0
  }));

  const contexts = new Map<string, PluginContext>();
  const cleanups = new Map<string, () => void>();
  let contextFactory: ((pluginId: string) => PluginContext) | null = null;

  const activatePlugin = (plugin: VisorPlugin) => {
    if (!contextFactory || contexts.has(plugin.id)) return;
    const ctx = contextFactory(plugin.id);
    contexts.set(plugin.id, ctx);
    try {
      const dispose = plugin.activate?.(ctx);
      if (typeof dispose === 'function') {
        cleanups.set(plugin.id, dispose);
      }
    } catch (err) {
      console.error(`[VisorGuBIMGal] Error activating plugin "${plugin.id}":`, err);
    }
  };

  return {
    ...store,

    setContextFactory(factory: (pluginId: string) => PluginContext): void {
      contextFactory = factory;
      for (const plugin of store.getState().plugins) {
        activatePlugin(plugin);
      }
    },

    getContext(pluginId: string): PluginContext | null {
      const existing = contexts.get(pluginId);
      if (existing) return existing;
      if (!contextFactory) return null;
      const ctx = contextFactory(pluginId);
      contexts.set(pluginId, ctx);
      return ctx;
    },

    register(plugin: VisorPlugin): boolean {
      if (!plugin || !isValidPluginId(plugin.id)) {
        console.warn('[VisorGuBIMGal] Rejected plugin with invalid id:', plugin?.id);
        return false;
      }
      const current = store.getState().plugins;
      if (current.some((p) => p.id === plugin.id)) {
        return false;
      }
      store.setState({ plugins: [...current, plugin] });
      activatePlugin(plugin);
      return true;
    },

    unregister(pluginId: string): void {
      const dispose = cleanups.get(pluginId);
      if (dispose) {
        try {
          dispose();
        } catch {
          // Ignore cleanup errors
        }
        cleanups.delete(pluginId);
      }
      contexts.delete(pluginId);
      store.setState((prev) => ({
        ...prev,
        plugins: prev.plugins.filter((p) => p.id !== pluginId)
      }));
    },

    notifyPropertiesChanged(): void {
      store.setState((prev) => ({ ...prev, propertiesVersion: prev.propertiesVersion + 1 }));
    },

    augmentElement(element: SelectedElementDetails | null): SelectedElementDetails | null {
      if (!element) return null;
      let current = element;
      for (const plugin of store.getState().plugins) {
        if (!plugin.augmentElement) continue;
        const ctx = contexts.get(plugin.id);
        if (!ctx) continue;
        try {
          current = plugin.augmentElement(current, ctx);
        } catch (err) {
          console.error(`[VisorGuBIMGal] Plugin "${plugin.id}" augmentElement error:`, err);
        }
      }
      return current;
    },

    clear(): void {
      for (const dispose of cleanups.values()) {
        try {
          dispose();
        } catch {
          // Ignore
        }
      }
      cleanups.clear();
      contexts.clear();
      store.reset();
    }
  };
}

export type PluginRegistry = ReturnType<typeof createPluginRegistry>;
export const pluginRegistry = createPluginRegistry();
