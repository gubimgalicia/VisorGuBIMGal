import type {
  AttributeValue,
  MaterialInfo,
  ModelId,
  PropertySetItem
} from '../../domain/models/ModelRecord';
import type { ColorByMode } from '../../domain/display/displayTypes';
import type { DrawingColouring } from '../../domain/drawings/DrawingTypes';
import { getIntlLocale, t } from '../i18n';

export type { ColorByMode } from '../../domain/display/displayTypes';

export type {
  ColorableElement,
  ColorLegendItem,
  ColorSchemeResult
} from '../../domain/display/displayTypes';
import type {
  ColorableElement,
  ColorLegendItem,
  ColorSchemeResult
} from '../../domain/display/displayTypes';

export const CATEGORY_PALETTE: readonly string[] = [
  '#38bdf8', // sky
  '#f97316', // orange
  '#4ade80', // green
  '#a855f7', // purple
  '#facc15', // yellow
  '#ec4899', // pink
  '#14b8a6', // teal
  '#ef4444', // red
  '#6366f1', // indigo
  '#84cc16', // lime
  '#06b6d4', // cyan
  '#f59e0b'  // amber
];

export const FALLBACK_HEX = '#64748b';

/** Hues of the generated colours, in degrees, and the shades tried at each. */
const GENERATED_HUE_STEP_DEG = 5;
const GENERATED_SATURATION = [85, 65] as const;
const GENERATED_LIGHTNESS = [50, 38, 62] as const;
/** Colours a generated one keeps away from: plain lines (black) and the paper (white). */
const AVOIDED_HEX = ['#1a1a1a', '#ffffff'] as const;

function hslToHex(hueDeg: number, saturationPct: number, lightnessPct: number): string {
  const s = saturationPct / 100;
  const l = lightnessPct / 100;
  const k = (n: number) => (n + hueDeg / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const value = l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** OKLab coordinates of `#rrggbb`: distances there follow how different colours look. */
function hexToOklab(hex: string): [number, number, number] {
  const linear = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = linear;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

let generatedColors: string[] | null = null;

/**
 * Colours past `CATEGORY_PALETTE`, each the candidate (a hue every 5°, in a few shades) that
 * looks most different from every colour already in use: the palette, the ones generated
 * before it, the fallback grey, black and white. Computed once.
 */
function generated(): string[] {
  if (generatedColors) return generatedColors;
  const candidates: { hex: string; lab: [number, number, number] }[] = [];
  for (let hue = 0; hue < 360; hue += GENERATED_HUE_STEP_DEG) {
    for (const saturation of GENERATED_SATURATION) {
      for (const lightness of GENERATED_LIGHTNESS) {
        const hex = hslToHex(hue, saturation, lightness);
        candidates.push({ hex, lab: hexToOklab(hex) });
      }
    }
  }
  // Each candidate's distance to the nearest colour in use, updated as colours are taken.
  const nearest = candidates.map(() => Infinity);
  const take = (lab: [number, number, number]) => {
    candidates.forEach((candidate, i) => {
      const d = Math.hypot(...candidate.lab.map((v, axis) => v - lab[axis]));
      if (d < nearest[i]) nearest[i] = d;
    });
  };
  for (const hex of [...CATEGORY_PALETTE, FALLBACK_HEX, ...AVOIDED_HEX]) take(hexToOklab(hex));
  const out: string[] = [];
  for (;;) {
    let best = -1;
    for (let i = 0; i < candidates.length; i++) {
      if (nearest[i] > 0 && (best < 0 || nearest[i] > nearest[best])) best = i;
    }
    if (best < 0) break;
    out.push(candidates[best].hex);
    take(candidates[best].lab);
  }
  generatedColors = out;
  return out;
}

/**
 * The colour of the `index`-th category (0-based). The first ones are `CATEGORY_PALETTE`; each
 * one after is the most distinct colour left, so a new category never repeats an earlier
 * colour or the fallback grey. Past several hundred categories, colours wrap around.
 */
export function categoryColor(index: number): string {
  if (index < CATEGORY_PALETTE.length) return CATEGORY_PALETTE[index];
  const extra = generated();
  return extra[(index - CATEGORY_PALETTE.length) % extra.length];
}

function getFallbackLabels(): Set<string> {
  return new Set([
    t('colorBy.noValue'),
    t('colorBy.noMaterial'),
    t('colorBy.noStorey'),
    t('colorBy.noClass')
  ]);
}

/**
 * Converts a `#rrggbb` hex string into a packed `u32` `(r << 24) | (g << 16) | (b << 8) | 0xff`.
 */
export function hexToRgbaU32(hex: string): number {
  const clean = hex.replace(/^#/, '');
  const r = parseInt(clean.slice(0, 2), 16) & 0xff;
  const g = parseInt(clean.slice(2, 4), 16) & 0xff;
  const b = parseInt(clean.slice(4, 6), 16) & 0xff;
  return (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);
}

function unwrapAttr(val: AttributeValue | undefined): string | number | boolean | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.length > 0 ? unwrapAttr(val[0]) : null;
  if ('enum' in val) return val.enum;
  if ('value' in val) return unwrapAttr(val.value);
  return null;
}

function extractPrimaryMaterial(materials: readonly MaterialInfo[] | undefined): string {
  if (!materials || materials.length === 0) return t('colorBy.noMaterial');
  for (const mat of materials) {
    if (mat.name?.trim()) return mat.name.trim();
    for (const layer of mat.layers ?? []) {
      if (layer.name?.trim()) return layer.name.trim();
    }
    for (const prof of mat.profiles ?? []) {
      if (prof.material?.trim()) return prof.material.trim();
      if (prof.name?.trim()) return prof.name.trim();
    }
    for (const c of mat.constituents ?? []) {
      if (c.material?.trim()) return c.material.trim();
      if (c.name?.trim()) return c.name.trim();
    }
  }
  return t('colorBy.noMaterial');
}

function extractNamedProperty(element: ColorableElement, propertyName: string): string {
  const target = propertyName.trim().toLowerCase();
  if (!target) return t('colorBy.noValue');
  const details = element.details;

  const allSets: PropertySetItem[] = [
    ...(details?.propertySets ?? []),
    ...(((details as unknown as { typePropertySets?: PropertySetItem[] })?.typePropertySets) ?? [])
  ];
  for (const pset of allSets) {
    for (const prop of pset.properties) {
      if (prop.name.trim().toLowerCase() === target) {
        if (prop.value !== null && prop.value !== undefined && String(prop.value).trim() !== '') {
          return String(prop.value);
        }
      }
    }
  }

  if (details?.attributes) {
    for (const [k, v] of Object.entries(details.attributes)) {
      if (k.trim().toLowerCase() === target) {
        const scalar = unwrapAttr(v);
        if (scalar !== null && String(scalar).trim() !== '') {
          return String(scalar);
        }
      }
    }
  }

  if (target === 'name') {
    const n = details?.name || element.name;
    return n?.trim() ? n.trim() : t('colorBy.noValue');
  }
  if (target === 'globalid') {
    return details?.globalId?.trim() || t('colorBy.noValue');
  }

  return t('colorBy.noValue');
}

/**
 * Extracts the category string for one element under the selected `ColorByMode`.
 */
export function extractElementCategory(
  element: ColorableElement,
  mode: ColorByMode,
  propertyName?: string
): string {
  switch (mode) {
    case 'none':
      return '';
    case 'class':
      return (element.details?.type || element.ifcClass || '').trim() || t('colorBy.noClass');
    case 'storey':
      return (element.storey || '').trim() || t('colorBy.noStorey');
    case 'material':
      return extractPrimaryMaterial(element.details?.materials);
    case 'property':
      return extractNamedProperty(element, propertyName ?? '');
  }
}

interface Categorized {
  /** Fallback labels ("no value" and the like) last, the rest in locale order. */
  labels: string[];
  colors: Map<string, { hex: string; rgba: number }>;
  counts: Map<string, number>;
  elements: Array<{ modelId: ModelId; expressId: number; label: string }>;
}

/** One label and one palette colour per category, shared by the 3D view and the drawings. */
function categorize(
  elements: readonly ColorableElement[],
  mode: ColorByMode,
  propertyName?: string
): Categorized | null {
  if (mode === 'none' || (mode === 'property' && !(propertyName ?? '').trim())) {
    return null;
  }

  const counts = new Map<string, number>();
  const elementCategories: Categorized['elements'] = [];

  for (const el of elements) {
    const label = extractElementCategory(el, mode, propertyName);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    elementCategories.push({ modelId: el.modelId, expressId: el.expressId, label });
  }

  const fallbackLabels = getFallbackLabels();
  const intlLocale = getIntlLocale();
  const sortedLabels = Array.from(counts.keys()).sort((a, b) => {
    const aFallback = fallbackLabels.has(a);
    const bFallback = fallbackLabels.has(b);
    if (aFallback !== bFallback) return aFallback ? 1 : -1;
    return a.localeCompare(b, intlLocale);
  });

  const labelToColor = new Map<string, { hex: string; rgba: number }>();
  let paletteIdx = 0;
  for (const label of sortedLabels) {
    const hex = fallbackLabels.has(label)
      ? FALLBACK_HEX
      : categoryColor(paletteIdx++);
    labelToColor.set(label, { hex, rgba: hexToRgbaU32(hex) });
  }

  return { labels: sortedLabels, colors: labelToColor, counts, elements: elementCategories };
}

/**
 * Builds the legend and per-model `expressId -> rgba` map for the active `ColorByMode`.
 */
export function buildColorScheme(
  elements: readonly ColorableElement[],
  mode: ColorByMode,
  propertyName?: string
): ColorSchemeResult {
  const categorized = categorize(elements, mode, propertyName);
  if (!categorized) {
    return { legend: [], colorsByModel: new Map() };
  }

  const legend: ColorLegendItem[] = categorized.labels.map((label) => {
    const color = categorized.colors.get(label)!;
    return {
      label,
      hex: color.hex,
      rgba: color.rgba,
      count: categorized.counts.get(label) ?? 0
    };
  });

  const colorsByModel = new Map<ModelId, Map<number, number>>();
  for (const item of categorized.elements) {
    let modelMap = colorsByModel.get(item.modelId);
    if (!modelMap) {
      modelMap = new Map<number, number>();
      colorsByModel.set(item.modelId, modelMap);
    }
    const color = categorized.colors.get(item.label)!;
    modelMap.set(item.expressId, color.rgba);
  }

  return { legend, colorsByModel };
}

/**
 * The same categories and colours as `buildColorScheme`, as a drawing colouring: one group per
 * label (its DXF layer), and each element's group. `undefined` when nothing is coloured.
 */
export function buildDrawingColouring(
  elements: readonly ColorableElement[],
  mode: ColorByMode,
  propertyName?: string
): DrawingColouring | undefined {
  const categorized = categorize(elements, mode, propertyName);
  if (!categorized || categorized.labels.length === 0) return undefined;
  const indexOf = new Map(categorized.labels.map((label, index) => [label, index]));
  const elementGroups = new Map<ModelId, Map<number, number>>();
  for (const item of categorized.elements) {
    let modelMap = elementGroups.get(item.modelId);
    if (!modelMap) {
      modelMap = new Map<number, number>();
      elementGroups.set(item.modelId, modelMap);
    }
    modelMap.set(item.expressId, indexOf.get(item.label)!);
  }
  return {
    groups: categorized.labels.map((label) => ({ label, hex: categorized.colors.get(label)!.hex })),
    elementGroups
  };
}

/**
 * Collects all distinct property, quantity, and attribute names across the given elements.
 */
export function collectAvailablePropertyNames(elements: readonly ColorableElement[]): string[] {
  const names = new Set<string>();
  for (const el of elements) {
    const details = el.details;
    if (!details) continue;
    for (const pset of details.propertySets ?? []) {
      for (const prop of pset.properties) {
        if (prop.name?.trim()) names.add(prop.name.trim());
      }
    }
    for (const k of Object.keys(details.attributes ?? {})) {
      if (k.trim()) names.add(k.trim());
    }
  }
  const intlLocale = getIntlLocale();
  return Array.from(names).sort((a, b) => a.localeCompare(b, intlLocale));
}
