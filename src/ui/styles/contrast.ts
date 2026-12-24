/**
 * WCAG 2.1 relative luminance and contrast ratio utilities for dark-mode UI tokens.
 * Zero external dependencies; used by automated readability tests (A1).
 */

export interface RgbaColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  a: number; // 0..1
}

export function parseCssColor(raw: string): RgbaColor {
  const s = raw.trim().toLowerCase();
  if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };

  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) {
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 1
      };
    }
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: 1
    };
  }

  const rgba = s.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*(?:\.\d+)?))?\s*\)$/
  );
  if (rgba) {
    return {
      r: Math.min(255, Math.max(0, Number(rgba[1]))),
      g: Math.min(255, Math.max(0, Number(rgba[2]))),
      b: Math.min(255, Math.max(0, Number(rgba[3]))),
      a: rgba[4] !== undefined ? Math.min(1, Math.max(0, Number(rgba[4]))) : 1
    };
  }

  throw new Error(`Unsupported CSS color: "${raw}"`);
}

/** Alpha-composite a translucent foreground over an opaque background. */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = fg.a;
  if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1
  };
}

function linearizeChannel(channel255: number): number {
  const c = channel255 / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** WCAG 2.1 relative luminance in [0, 1]. */
export function relativeLuminance(color: RgbaColor): number {
  const r = linearizeChannel(color.r);
  const g = linearizeChannel(color.g);
  const b = linearizeChannel(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio in [1, 21], compositing translucent fg over bg. */
export function contrastRatio(fgRaw: string | RgbaColor, bgRaw: string | RgbaColor): number {
  const bgParsed = typeof bgRaw === 'string' ? parseCssColor(bgRaw) : bgRaw;
  const fgParsed = typeof fgRaw === 'string' ? parseCssColor(fgRaw) : fgRaw;
  const fgOpaque = compositeOver(fgParsed, bgParsed);
  const l1 = relativeLuminance(fgOpaque);
  const l2 = relativeLuminance(bgParsed);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function meetsWcagAA(
  fgRaw: string | RgbaColor,
  bgRaw: string | RgbaColor,
  kind: 'normal-text' | 'large-text' | 'ui-component' = 'normal-text'
): boolean {
  const minRatio = kind === 'normal-text' ? 4.5 : 3.0;
  return contrastRatio(fgRaw, bgRaw) >= minRatio;
}

/** Extract custom property declarations (`--name: value;`) from CSS text. */
export function parseCssTokens(cssText: string): Record<string, string> {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens: Record<string, string> = {};
  const re = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    tokens[match[1]] = match[2].trim();
  }
  return tokens;
}

/** Resolve chained `var(--other)` references up to a safe depth limit. */
export function resolveTokenValue(
  tokens: Record<string, string>,
  name: string,
  maxDepth = 10
): string {
  let current = tokens[name];
  if (current === undefined) {
    throw new Error(`Missing CSS token: ${name}`);
  }
  for (let depth = 0; depth < maxDepth; depth++) {
    const ref = current.match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/);
    if (!ref) return current;
    const next = tokens[ref[1]];
    if (next === undefined) {
      throw new Error(`Unresolved CSS token reference: ${ref[1]} (from ${name})`);
    }
    current = next;
  }
  throw new Error(`Cyclic CSS token reference starting at ${name}`);
}
