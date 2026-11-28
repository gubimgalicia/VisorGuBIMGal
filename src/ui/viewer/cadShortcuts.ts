import type { ViewPreset } from '../../domain/kernel/RendererPort';

export interface CadShortcutInput {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  targetTagName?: string | null;
  targetContentEditable?: boolean;
}

export interface CadShortcutContext {
  hasModels: boolean;
  hasSelection: boolean;
  hasActiveDockTool: boolean;
  isPickingFace: boolean;
  hasHeightPick: boolean;
  hasActiveMeasure: boolean;
}

export type CadShortcutAction =
  | { type: 'close-dock' }
  | { type: 'cancel-pick-face' }
  | { type: 'cancel-height-pick' }
  | { type: 'clear-selection' }
  | { type: 'view-preset'; preset: ViewPreset }
  | { type: 'fit-view' }
  | { type: 'zoom-selection' }
  | { type: 'hide-selection' }
  | { type: 'isolate-selection' }
  | { type: 'toggle-measure' }
  | null;

const PRESET_KEYS: Record<string, ViewPreset> = {
  '1': 'iso',
  '2': 'top',
  '3': 'front',
  '4': 'back',
  '5': 'left',
  '6': 'right'
};

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Pure resolver for global CAD/BIM viewport keyboard shortcuts (A1):
 * `F` (fit all), `Shift+F` (zoom to selection), `H` (hide), `I` (isolate),
 * `M` (measure dock), `1-6` (camera presets), and `Escape` (dismiss/clear).
 */
export function resolveCadShortcut(
  input: CadShortcutInput,
  ctx: CadShortcutContext
): CadShortcutAction {
  const tag = input.targetTagName?.toUpperCase() ?? '';
  if (EDITABLE_TAGS.has(tag) || input.targetContentEditable) {
    return null;
  }
  if (input.ctrlKey || input.metaKey || input.altKey) {
    return null;
  }

  if (input.key === 'Escape') {
    if (ctx.hasActiveDockTool) return { type: 'close-dock' };
    if (ctx.isPickingFace) return { type: 'cancel-pick-face' };
    if (ctx.hasHeightPick) return { type: 'cancel-height-pick' };
    if (ctx.hasSelection && !ctx.hasActiveMeasure) return { type: 'clear-selection' };
    return null;
  }

  const preset = PRESET_KEYS[input.key];
  if (preset) {
    return { type: 'view-preset', preset };
  }

  const lower = input.key.toLowerCase();
  if (lower === 'f') {
    if (input.shiftKey && ctx.hasSelection) {
      return { type: 'zoom-selection' };
    }
    return { type: 'fit-view' };
  }
  if (lower === 'h' && ctx.hasSelection) {
    return { type: 'hide-selection' };
  }
  if (lower === 'i' && ctx.hasSelection) {
    return { type: 'isolate-selection' };
  }
  if (lower === 'm' && ctx.hasModels) {
    return { type: 'toggle-measure' };
  }

  return null;
}
