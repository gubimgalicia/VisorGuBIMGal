import type {
  PluginManifestFile,
  VisorPlugin
} from '../../domain/plugins/PluginApi';
import {
  isSafeRelativePluginEntry,
  pluginRegistry,
  type PluginRegistry
} from './pluginRegistry';

function extractPluginExport(mod: unknown): VisorPlugin | null {
  if (!mod || typeof mod !== 'object') return null;
  const rec = mod as Record<string, unknown>;
  const candidate = (rec.default ?? rec.plugin) as Partial<VisorPlugin> | undefined;
  if (
    candidate &&
    typeof candidate === 'object' &&
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.version === 'string'
  ) {
    return candidate as VisorPlugin;
  }
  return null;
}

/**
 * Loads local build-time plugins placed in the gitignored `src/plugins/local/` folder.
 * Returns `0` in public clones where no local plugins exist.
 */
export function loadLocalBuildPlugins(registry: PluginRegistry = pluginRegistry): number {
  const modules = import.meta.glob('../../plugins/local/*.plugin.{ts,tsx,js,mjs}', {
    eager: true
  });
  let count = 0;
  for (const mod of Object.values(modules)) {
    const plugin = extractPluginExport(mod);
    if (plugin && registry.register(plugin)) {
      count++;
    }
  }
  return count;
}

/**
 * Loads runtime drop-in ES module plugins listed in `./plugin/manifest.json`
 * (served from `'self'`, 100% compatible with the strict desktop CSP).
 */
export async function loadRuntimePlugins(
  registry: PluginRegistry = pluginRegistry,
  baseUrl?: string
): Promise<number> {
  if (typeof fetch !== 'function') return 0;
  const root =
    baseUrl ??
    (typeof window !== 'undefined' ? new URL('./plugin/', window.location.href).href : '');
  if (!root) return 0;

  let manifest: PluginManifestFile | null = null;
  try {
    const resp = await fetch(new URL('manifest.json', root).href, { cache: 'no-store' });
    if (!resp.ok) return 0;
    const json = (await resp.json()) as Partial<PluginManifestFile>;
    if (!json || !Array.isArray(json.plugins)) return 0;
    manifest = { plugins: json.plugins };
  } catch {
    return 0;
  }

  let count = 0;
  for (const item of manifest.plugins) {
    if (!item || item.enabled === false || typeof item.entry !== 'string') continue;
    if (!isSafeRelativePluginEntry(item.entry)) {
      console.warn('[VisorGuBIMGal] Skipped unsafe plugin entry path:', item.entry);
      continue;
    }
    try {
      const moduleUrl = new URL(item.entry, root).href;
      const mod: unknown = await import(/* @vite-ignore */ moduleUrl);
      const plugin = extractPluginExport(mod);
      if (plugin && registry.register(plugin)) {
        count++;
      }
    } catch (err) {
      console.error(`[VisorGuBIMGal] Failed to load runtime plugin "${item.entry}":`, err);
    }
  }
  return count;
}

let initialized = false;

export function initPlugins(registry: PluginRegistry = pluginRegistry): void {
  if (initialized) return;
  initialized = true;
  loadLocalBuildPlugins(registry);
  void loadRuntimePlugins(registry);
}
