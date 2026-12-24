// Unit tests for A1: Galician flag dark-mode palette WCAG 2.1 AA readability,
// CAD keyboard shortcuts, and UI accessibility regression checks.
// Run: node --experimental-strip-types test/t173-a11y-contrast-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  compositeOver,
  contrastRatio,
  meetsWcagAA,
  parseCssColor,
  parseCssTokens,
  relativeLuminance,
  resolveTokenValue
} from '../src/ui/styles/contrast.ts';
import { resolveCadShortcut } from '../src/ui/viewer/cadShortcuts.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

test('WCAG 2.1 contrast math matches reference ratios and alpha compositing', () => {
  assert.ok(Math.abs(contrastRatio('#ffffff', '#000000') - 21) < 0.01);
  assert.ok(Math.abs(contrastRatio('#777777', '#777777') - 1) < 0.001);
  // Galicia flag royal blue (#005BBF) with light text (#F8FAFC)
  const royalOnWhite = contrastRatio('#f8fafc', '#005bbf');
  assert.ok(royalOnWhite >= 6.0 && royalOnWhite <= 6.5, `expected ~6.2:1, got ${royalOnWhite.toFixed(2)}`);
  // Galicia flag celeste (#0099CC) on dark canvas (#0B1120)
  const celesteOnDark = contrastRatio('#0099cc', '#0b1120');
  assert.ok(celesteOnDark >= 5.5 && celesteOnDark <= 6.0, `expected ~5.7:1, got ${celesteOnDark.toFixed(2)}`);
  // Alpha compositing blends translucent color over opaque background
  const blended = compositeOver(parseCssColor('rgba(0, 153, 204, 0.18)'), parseCssColor('#0f172a'));
  assert.ok(blended.r < 20 && blended.g > 35 && blended.b > 60 && blended.a === 1);
  assert.equal(meetsWcagAA('#64748b', '#162033', 'normal-text'), false);
  assert.equal(meetsWcagAA('#94a3b8', '#162033', 'normal-text'), true);
});

test('tokens.css anchors dark mode to Galicia flag colors (#0099CC and #005BBF)', () => {
  const css = readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8');
  const tokens = parseCssTokens(css);

  assert.equal(resolveTokenValue(tokens, '--galicia-celeste').toLowerCase(), '#0099cc');
  assert.equal(resolveTokenValue(tokens, '--galicia-blue').toLowerCase(), '#005bbf');
  assert.equal(resolveTokenValue(tokens, '--accent').toLowerCase(), '#0099cc');
  assert.equal(resolveTokenValue(tokens, '--accent-strong').toLowerCase(), '#005bbf');
  assert.equal(resolveTokenValue(tokens, '--border-focus').toLowerCase(), '#0099cc');

  // Dark mode guard: primary canvas & base surfaces must stay dark (L < 0.05)
  const canvasLum = relativeLuminance(parseCssColor(resolveTokenValue(tokens, '--surface-canvas')));
  const baseLum = relativeLuminance(parseCssColor(resolveTokenValue(tokens, '--surface-base')));
  assert.ok(canvasLum < 0.05, `canvas must stay dark, got luminance ${canvasLum}`);
  assert.ok(baseLum < 0.05, `base must stay dark, got luminance ${baseLum}`);
});

test('All dark-mode text token pairs pass WCAG 2.1 AA (>= 4.5:1)', () => {
  const css = readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8');
  const tokens = parseCssTokens(css);
  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));

  const darkSurfaces = [
    '--surface-canvas',
    '--surface-base',
    '--surface-rail',
    '--surface-panel',
    '--surface-elevated',
    '--surface-hover'
  ];

  // Primary, secondary, and muted text must pass AA on every solid dark surface
  for (const textTok of ['--text-primary', '--text-secondary', '--text-muted']) {
    for (const bgTok of darkSurfaces) {
      const ratio = contrastRatio(color(textTok), color(bgTok));
      assert.ok(
        ratio >= 4.5,
        `${textTok} on ${bgTok} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`
      );
    }
  }

  // Primary text on popover & active translucent surfaces composited over --surface-base
  const baseBg = color('--surface-base');
  const popoverBg = compositeOver(color('--surface-popover'), baseBg);
  const activeBg = compositeOver(color('--surface-active'), color('--surface-rail'));
  for (const [label, bg] of [
    ['--surface-popover', popoverBg],
    ['--surface-active', activeBg]
  ]) {
    for (const fgTok of ['--text-primary', '--text-secondary', '--accent-text']) {
      const ratio = contrastRatio(color(fgTok), bg);
      assert.ok(
        ratio >= 4.5,
        `${fgTok} on ${label} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`
      );
    }
  }

  // Galicia primary button fill (#005BBF) and hover fill with primary light text
  for (const btnBg of ['--accent-strong', '--accent-hover']) {
    const ratio = contrastRatio(color('--text-primary'), color(btnBg));
    assert.ok(
      ratio >= 4.5,
      `--text-primary on ${btnBg} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`
    );
  }

  // Inverse dark text on Galicia celeste (#0099CC)
  const invOnCeleste = contrastRatio(color('--text-inverse'), color('--galicia-celeste'));
  assert.ok(
    invOnCeleste >= 4.5,
    `--text-inverse on --galicia-celeste must be >= 4.5:1 (got ${invOnCeleste.toFixed(2)}:1)`
  );

  // Pure Galicia celeste (#0099CC) text/icons on canvas, base, rail, and panel
  for (const bgTok of ['--surface-canvas', '--surface-base', '--surface-rail', '--surface-panel']) {
    const ratio = contrastRatio(color('--accent'), color(bgTok));
    assert.ok(
      ratio >= 4.5,
      `--accent (#0099CC) on ${bgTok} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`
    );
  }

  // High-contrast celeste text token (--accent-text) on all dark surfaces including elevated/hover
  for (const bgTok of darkSurfaces) {
    const ratio = contrastRatio(color('--accent-text'), color(bgTok));
    assert.ok(
      ratio >= 4.5,
      `--accent-text on ${bgTok} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`
    );
  }

  // Semantic status colors (ok / warn / danger) on base, panel, and elevated surfaces
  for (const statusTok of ['--status-ok', '--status-warn', '--status-danger']) {
    for (const bgTok of ['--surface-base', '--surface-panel', '--surface-elevated']) {
      const ratio = contrastRatio(color(statusTok), color(bgTok));
      assert.ok(
        ratio >= 4.5,
        `${statusTok} on ${bgTok} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`
      );
    }
  }
});

test('Focus ring and non-text UI indicators pass WCAG 2.1 AA (>= 3.0:1)', () => {
  const css = readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8');
  const tokens = parseCssTokens(css);
  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));

  for (const bgTok of [
    '--surface-canvas',
    '--surface-base',
    '--surface-rail',
    '--surface-panel',
    '--surface-elevated',
    '--surface-hover'
  ]) {
    const focusRatio = contrastRatio(color('--border-focus'), color(bgTok));
    assert.ok(
      focusRatio >= 3.0,
      `--border-focus on ${bgTok} must be >= 3.0:1 (got ${focusRatio.toFixed(2)}:1)`
    );
  }
});

test('CAD keyboard shortcuts resolve view presets, fit/zoom, hide/isolate, measure, and Escape order', () => {
  const base = {
    key: '',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    targetTagName: 'DIV',
    targetContentEditable: false
  };
  const emptyCtx = {
    hasModels: true,
    hasSelection: true,
    hasActiveDockTool: false,
    isPickingFace: false,
    hasHeightPick: false,
    hasActiveMeasure: false
  };

  // Camera presets 1-6
  assert.deepEqual(resolveCadShortcut({ ...base, key: '1' }, emptyCtx), { type: 'view-preset', preset: 'iso' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: '2' }, emptyCtx), { type: 'view-preset', preset: 'top' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: '3' }, emptyCtx), { type: 'view-preset', preset: 'front' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: '4' }, emptyCtx), { type: 'view-preset', preset: 'back' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: '5' }, emptyCtx), { type: 'view-preset', preset: 'left' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: '6' }, emptyCtx), { type: 'view-preset', preset: 'right' });

  // Fit vs Shift+F zoom to selection
  assert.deepEqual(resolveCadShortcut({ ...base, key: 'f' }, emptyCtx), { type: 'fit-view' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: 'F', shiftKey: true }, emptyCtx), { type: 'zoom-selection' });
  assert.deepEqual(
    resolveCadShortcut({ ...base, key: 'F', shiftKey: true }, { ...emptyCtx, hasSelection: false }),
    { type: 'fit-view' }
  );

  // Hide, isolate, measure
  assert.deepEqual(resolveCadShortcut({ ...base, key: 'h' }, emptyCtx), { type: 'hide-selection' });
  assert.equal(resolveCadShortcut({ ...base, key: 'h' }, { ...emptyCtx, hasSelection: false }), null);
  assert.deepEqual(resolveCadShortcut({ ...base, key: 'I' }, emptyCtx), { type: 'isolate-selection' });
  assert.deepEqual(resolveCadShortcut({ ...base, key: 'm' }, emptyCtx), { type: 'toggle-measure' });
  assert.equal(resolveCadShortcut({ ...base, key: 'm' }, { ...emptyCtx, hasModels: false }), null);

  // Escape precedence: dock > pickFace > heightPick > clearSelection
  assert.deepEqual(
    resolveCadShortcut({ ...base, key: 'Escape' }, { ...emptyCtx, hasActiveDockTool: true, isPickingFace: true }),
    { type: 'close-dock' }
  );
  assert.deepEqual(
    resolveCadShortcut({ ...base, key: 'Escape' }, { ...emptyCtx, isPickingFace: true, hasHeightPick: true }),
    { type: 'cancel-pick-face' }
  );
  assert.deepEqual(
    resolveCadShortcut({ ...base, key: 'Escape' }, { ...emptyCtx, hasHeightPick: true }),
    { type: 'cancel-height-pick' }
  );
  assert.deepEqual(resolveCadShortcut({ ...base, key: 'Escape' }, emptyCtx), { type: 'clear-selection' });
  assert.equal(
    resolveCadShortcut({ ...base, key: 'Escape' }, { ...emptyCtx, hasActiveMeasure: true }),
    null
  );

  // Guard: ignore form inputs, contentEditable, and modifier combos
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    assert.equal(resolveCadShortcut({ ...base, key: 'f', targetTagName: tag }, emptyCtx), null);
  }
  assert.equal(resolveCadShortcut({ ...base, key: 'f', targetContentEditable: true }, emptyCtx), null);
  assert.equal(resolveCadShortcut({ ...base, key: 'f', ctrlKey: true }, emptyCtx), null);
  assert.equal(resolveCadShortcut({ ...base, key: 'f', metaKey: true }, emptyCtx), null);
  assert.equal(resolveCadShortcut({ ...base, key: 'f', altKey: true }, emptyCtx), null);
});

test('A11y static audit: tokens, reduced motion, ARIA landmarks/tabs, and no legacy hardcoded blues', () => {
  const tokensCss = readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8');
  const indexCss = readFileSync(path.join(REPO, 'src/ui/styles/index.css'), 'utf8');
  const dockCss = readFileSync(path.join(REPO, 'src/ui/components/BottomDock.module.css'), 'utf8');
  const appTsx = readFileSync(path.join(REPO, 'src/App.tsx'), 'utf8');
  const headerTsx = readFileSync(path.join(REPO, 'src/ui/components/Header.tsx'), 'utf8');
  const viewerTsx = readFileSync(path.join(REPO, 'src/ui/viewer/BimViewer.tsx'), 'utf8');

  assert.match(tokensCss, /:focus-visible\s*\{/);
  assert.match(tokensCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(appTsx, /role="tablist"/);
  assert.match(appTsx, /role="tab"/);
  assert.match(appTsx, /aria-selected=/);
  assert.match(headerTsx, /role="dialog"/);
  assert.match(headerTsx, /aria-labelledby="about-modal-title"/);
  assert.match(viewerTsx, /aria-live="polite"/);

  // Ensure legacy Tailwind sky blues are replaced by Galicia palette tokens
  for (const [label, content] of [
    ['index.css', indexCss],
    ['BottomDock.module.css', dockCss]
  ]) {
    assert.doesNotMatch(content, /#0284c7|#0369a1|#38bdf8/i, `${label} still has legacy hardcoded blue hex`);
  }
});

console.log(`ALL ${passed} A1 WCAG AA contrast & accessibility tests passed.`);
