import type { ElementDetails } from '../kernel/KernelPort';
import type { ElementRef, ModelId } from '../models/ModelRecord';

// Shapes shared by the UI's colour-by and isolate/hide features and the plugin API. They live in
// the domain so the plugin contract (`domain/plugins/PluginApi.ts`) does not depend on the UI.

/** One element as the colour-by schemes see it. */
export interface ColorableElement {
  modelId: ModelId;
  modelName: string;
  expressId: number;
  ifcClass: string;
  name: string;
  storey: string;
  details?: ElementDetails | null;
}

export interface ColorLegendItem {
  label: string;
  hex: string;
  rgba: number;
  count: number;
}

export interface ColorSchemeResult {
  legend: ColorLegendItem[];
  colorsByModel: Map<ModelId, Map<number, number>>;
}

/** What an isolate or hide action applies to. A class spans every model. */
export type DisplayTarget =
  | { by: 'class'; type: string }
  | { by: 'spatial'; modelId: ModelId; expressId: number; name: string }
  | { by: 'element'; ref: ElementRef }
  /** The results of a search when it was applied: a model loaded later is not part of it. */
  | { by: 'search'; label: string; matches: Readonly<Record<ModelId, readonly number[]>> };

export interface DisplayRule {
  /** Only its members are drawn as usual; the rest are hidden, or ghosts with `ghost`. */
  isolate: DisplayTarget | null;
  /** Hidden whatever the isolation says. */
  hidden: DisplayTarget[];
  ghost: boolean;
}

export type ColorByMode = 'none' | 'class' | 'storey' | 'material' | 'property';
