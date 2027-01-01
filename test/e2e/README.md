# Browser tests (headless Chrome over CDP)

Backlog D1. Expected values come from the IFC text, from formulas in the tests and from geometry,
never from the app's own code paths.

```sh
pnpm run test:e2e        # starts Vite, runs every suite on WebGPU, WebGL2 and WebGPU without an adapter
pnpm test                # unit tests, then the browser tests
```

| Variable | Meaning | Default |
|---|---|---|
| `E2E_MODES` | Backends: `gpu`, `gl2` (no `navigator.gpu`), `none` (WebGPU with no adapter) | `gpu,gl2,none` |
| `E2E_SUITES` | `tc`, `e2e`, `glb` | all |
| `E2E_OUT` | Output folder. Must be outside the repo: Chrome profiles inside it crash the Vite watcher | `<tmp>/gubim-e2e` |
| `E2E_PORT` | Vite port; the runner stops if it is taken | `5173` |
| `CHROME_PATH` | Chrome binary | per platform |
| `E2E_CHROME_FLAGS` | Extra Chrome flags, e.g. SwiftShader on a machine without a GPU | none |
| `E2E_UPDATE_REFS=1` | Write missing screenshot references into `ref/` | off |
| `E2E_REQUIRE_REFS=1` | A missing reference fails instead of being reported as NEW | off |

Needs Google Chrome and Node 22 or later (global `WebSocket`).

## Suites

- `tc.mjs`: acceptance tests TC-001..008 of `docs/01`.
  - TC-001: open a local file through the file input; the backend badge and renderer match the mode.
  - TC-002: SimpleWall and ManySimpleWalls both contain `#219`, a wall with the same GlobalId but a different name. A click on each selects that model's wall and the panel shows that file's name, never the other.
  - TC-003: hide and show by pick. Removing a model frees exactly its buffers; with every model removed, GPU memory is back to the empty scene. WebGPU's shared tables keep their grown capacity while any model is open, by design.
  - TC-004: GlobalId, name, class and every property set related to the wall in the STEP file.
  - TC-005: plan and section SVG identical when generated twice.
  - TC-006: DXF R12 (`AC1009`) and SVG downloads.
  - TC-007: the Galicia fixture's marker against an inverse UTM 29N written here (Snyder 1987), to 2e-5 degrees, and the PNOA layer present.
  - TC-008: every request is logged. None carries a body, and the only external requests are GETs for OpenStreetMap and IGN map tiles.
  - Screenshots of the 3D view and the plan preview, with overlays hidden, against `ref/<platform>-<mode>/`. More than 0.5 % of pixels off by more than 24 fails. A 3° change of the default iso angle fails at 1.9 %.
- `e2e.mjs`: T-135 navigation, T-136 BCF, T-137 face cut.
- `glb-check.mjs`: T-138 GLB export, read back with its own parser.
- `f5-check.mjs`: F1–F5 (`docs/12`). Clash sections along a LandXML axis, the DXF ZIP, and the DXF → IFC round trip on a generated bridge with a decoy copy: every DXF value fits R12, a re-import is idempotent, a DXF from an earlier session never patches another model, and the downloaded IFC is checked by the kernel in Node.
- `k1-check.mjs`: K1 (`docs/14`). «Ignorar penetraciones menores de XX mm» on a generated slab with beams 3, 15 and 40 mm into it and one 30 mm above: the threshold filters the current result without a new detection, and the hidden clashes leave the list, the counts, the DXF ZIP, `summary.csv` and BCF; «Ver» lists them; a new run keeps the threshold.
- `update-check.mjs`: the update pop-up of the desktop app with a stand-in for the shell: found at start, released while the app is open, put off, never over a user at work, download and failure.
- `placement-check.mjs`: `docs/17`. Two buildingSMART models of one site with different map conversions: the second lands where the IFC text says, its switch takes it back and forth without mixing cached geometry, switching the reference off moves the scene to the other model, and the clash DXF records the placement.
- `session-check.mjs`: `docs/18`. After a real reload two models, their place and the state of the viewer are as they were; closing the reference model moves nothing, a second tab does not take the session, and clearing it closes the models for good.
- `budget-check.mjs`: BC3 budget panel: opening, search, details, planner tabs, session, wrong files, 60,000 items, elements in 3D, cost of an element, links to the tasks, cost, earned value and cost curve in the planner, comparison with the model and certifications.
- `budget-tabs-check.mjs`: the budget in two tabs of one browser: they share what is certified, another version or another project in one of them, and the rows on a small screen.
- `budget-costs-check.mjs`: `docs/24` A3. Cost, K and margin typed in the table with the keyboard, a K for all, their own file next to the BC3, a reload, the budget window, 800 by 600 and the three languages.
- `budget-lines-check.mjs`: `docs/24` A4. Lines certified with the keyboard, whole and in part, a quantity by hand over them, elements chosen in the model, their colours, a reload, the budget window, 800 by 600, closing while choosing and the three languages.
- `budget-compare-check.mjs`: `docs/24` A1. Two budgets compared by chapter and item, filters, the keyboard, 800 by 600 and the three languages.
- `budget-spreadsheet-import-check.mjs`: `docs/24` A5. A budget from `.csv` and `.xlsx`, its columns, preview and warnings.
- `budget-report-templates-check.mjs`: `docs/24` A6. Report templates: logo, texts, columns, saving and sharing them.
- `budget-joint-check.mjs`: round 1 of `docs/24` together, in the budget window at 800 by 600.
- `budget-joint3-check.mjs`: round 3 of `docs/24` together (parametric prices, plans and specifications), in the same window.
- `smoke.mjs`: the production build (`vite preview`) loads a sample: `node test/e2e/smoke.mjs gpu "http://127.0.0.1:4173/VisorGuBIMGal/?model=/VisorGuBIMGal/samples/ManySimpleWalls.ifc" "$TEMP/gubim-e2e"`.

## CI

The `browser` job in `.github/workflows/ci.yml` runs `gl2`, `none` and `gpu` on SwiftShader as
required steps. The Linux references in
`ref/linux-*` were first taken in CI run 44613444086 (2026-11-19) and re-recorded for the SolidJS
layout in CI runs 46600869870 (`gl2`, `none`) and 46601926500 (`gpu`) on 2026-12-01, each checked by
eye against the Windows ones. A layout change that resizes the viewport or the plan preview needs new
references for every platform, not only the one it was made on. The job sets `E2E_REQUIRE_REFS=1`, so a missing reference fails. A new screenshot
lands in the `e2e-output-<mode>` artifact (`new-refs/linux-*`) on its first run, to be checked and committed.
