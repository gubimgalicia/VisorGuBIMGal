// Runs the unit test suite, 4 files at a time, and lists every failure at the end. Replaces the long &&-chained command in package.json
// that exceeded Windows cmd.exe's 8,191-character command line limit at t305.
import { spawn } from 'node:child_process';

const TESTS = [
  'test/t138-gltf-test.mjs',
  'test/t139-orbit-pivot-test.mjs',
  'test/t146-expand-test.mjs',
  'test/t148-plan-depth-test.mjs',
  'test/t153-contract-test.mjs',
  'test/t158-instances-test.mjs',
  'test/t159-model-diff-test.mjs',
  'test/t162-snapshots-test.mjs',
  'test/t160-minimap-test.mjs',
  'test/t156-i18n-test.mjs',
  'test/t164-storey-walk-test.mjs',
  'test/t165-compare-ui-test.mjs',
  'test/t166-pdf-export-test.mjs',
  'test/t167-lod-test.mjs',
  'test/t168-clash-test.mjs',
  'test/t169-desktop-test.mjs',
  'test/t170-landxml-test.mjs',
  'test/t171-clash-dxf-export-test.mjs',
  'test/t172-clash-threshold-test.mjs',
  'test/t172-ui-stores-test.mjs',
  'test/t173-a11y-contrast-test.mjs',
  'test/t174-session-persistence-test.mjs',
  'test/t175-landxml-alignment-l1-l2-test.mjs',
  'test/t176-plugin-api-test.mjs',
  'test/t177-element-quantities-test.mjs',
  'test/t178-native-kernel-e8-test.mjs',
  'test/t179-selection-sets-f6-test.mjs',
  'test/t180-qto-q1-test.mjs',
  'test/t181-gis-projection-g1-test.mjs',
  'test/t182-developed-elevation-l3-test.mjs',
  'test/t183-schedule-4d-s4d-test.mjs',
  'test/t184-coordinates-edge-chain-test.mjs',
  'test/t185-walk-motion-test.mjs',
  'test/t186-updater-test.mjs',
  'test/t187-ifc-alignment-test.mjs',
  'test/t188-antialias-test.mjs',
  'test/t189-drawing-colour-by-test.mjs',
  'test/t190-gantt-cpm-calendar-test.mjs',
  'test/t191-gantt-layout-bridge-test.mjs',
  'test/t192-swept-collision-kernel-test.mjs',
  'test/t193-schedule-4d-constructability-test.mjs',
  'test/t194-schedule-wbs-tracking-test.mjs',
  'test/t195-schedule-health-test.mjs',
  'test/t196-xer-import-test.mjs',
  'test/t197-gantt-print-test.mjs',
  'test/t198-time-location-test.mjs',
  'test/t199-gantt-view-test.mjs',
  'test/t200-gantt-bulk-test.mjs',
  'test/t201-wbs-move-test.mjs',
  'test/t202-planning-integration-test.mjs',
  'test/t203-gantt-audit-test.mjs',
  'test/t204-schedule-store-test.mjs',
  'test/t205-terrain-test.mjs',
  'test/t206-scene-placement-test.mjs',
  'test/t207-scene-session-test.mjs',
  'test/t208-gis-layers-test.mjs',
  'test/t209-camera-flight-test.mjs',
  'test/t205-import-dropped-data-test.mjs',
  'test/t206-quantity-duration-test.mjs',
  'test/t207-baselines-test.mjs',
  'test/t208-schedule-compare-test.mjs',
  'test/t209-schedule-drivers-test.mjs',
  'test/t210-critical-paths-test.mjs',
  'test/t211-resources-contracts-test.mjs',
  'test/t212-task-calendars-test.mjs',
  'test/t213-resources-ui-test.mjs',
  'test/t214-resource-load-test.mjs',
  'test/t215-leveling-test.mjs',
  'test/t216-resource-exchange-test.mjs',
  'test/t217-planner-bugs-test.mjs',
  'test/t218-import-bugs-test.mjs',
  'test/t219-large-plan-test.mjs',
  'test/t220-rare-cases-test.mjs',
  'test/t221-import-report-test.mjs',
  'test/t222-table-edit-test.mjs',
  'test/t223-gantt-place-test.mjs',
  'test/t224-update-timing-test.mjs',
  'test/t225-5d-fixture-test.mjs',
  'test/t226-bc3-read-test.mjs',
  'test/t227-budget-amounts-test.mjs',
  'test/t228-bc3-write-test.mjs',
  'test/t229-element-weights-test.mjs',
  'test/t230-qto-bc3-export-test.mjs',
  'test/t231-budget-store-test.mjs',
  'test/t232-cost-links-test.mjs',
  'test/t233-cost-tasks-test.mjs',
  'test/t234-cost-colors-compare-test.mjs',
  'test/t235-cost-curve-test.mjs',
  'test/t236-certification-test.mjs',
  'test/t237-earned-value-test.mjs',
  'test/t238-budget-tools-test.mjs',
  'test/t239-bc3-money-test.mjs',
  'test/t240-5d-money-sync-test.mjs',
  'test/t241-plan-save-test.mjs',
  'test/t242-budget-window-test.mjs',
  'test/t243-edit-budget-test.mjs',
  'test/t244-budget-edits-test.mjs',
  'test/t245-budget-paste-test.mjs',
  'test/t241-budget-reports-excel-test.mjs',
  'test/t247-excel-recalculated-test.mjs',
  'test/t248-closed-certifications-test.mjs',
  'test/t246-budget-rules-test.mjs',
  'test/t247-certification-closing-forecast-test.mjs',
  'test/t248-price-banks-test.mjs',
  'test/t249-price-banks-review-test.mjs',
  'test/t250-rules-review-test.mjs',
  'test/t251-views-issues-save-test.mjs',
  'test/t260-budget-extras-test.mjs',
  'test/t261-item-costs-test.mjs',
  'test/t262-certified-lines-test.mjs',
  'test/t263-round-one-review-test.mjs',
  'test/t300-compare-budgets-test.mjs',
  'test/t301-spreadsheet-import-test.mjs',
  'test/t302-report-templates-test.mjs',
  'test/t264-price-sets-test.mjs',
  'test/t265-budget-decimals-test.mjs',
  'test/t266-change-orders-test.mjs',
  'test/t267-round-two-review-test.mjs',
  'test/t268-price-requests-test.mjs',
  'test/t269-contracts-test.mjs',
  'test/t270-invoices-test.mjs',
  'test/t271-round-three-review-test.mjs',
  'test/t272-work-results-test.mjs',
  'test/t273-cash-flow-test.mjs',
  'test/t274-accounting-test.mjs',
  'test/t275-round-four-review-test.mjs',
  'test/t303-contractor-offers-test.mjs',
  'test/t304-attachments-and-round2-reports-test.mjs',
  'test/t305-parametric-prices-test.mjs',
  'test/t306-plan-measure-test.mjs',
  'test/t307-specifications-and-b1-reports-test.mjs',
  'test/t308-waste-management-test.mjs',
  'test/t309-carbon-footprint-test.mjs',
  'test/t310-quality-and-round4-reports-test.mjs',
  'test/t276-price-revision-test.mjs',
  'test/t311-safety-health-test.mjs',
  'test/t312-maintenance-and-round5-reports-test.mjs',
  'test/t313-budget-assistant-test.mjs',
  'test/t277-round-five-review-test.mjs',
  'test/t278-hunt-round-zero-test.mjs',
  'test/t279-hunt-round-one-test.mjs',
  'test/t280-hunt-round-two-test.mjs',
  'test/t281-hunt-round-one-rest-test.mjs',
  'test/t282-hunt-round-two-files-test.mjs',
  'test/t283-hunt-round-three-test.mjs',
  'test/t284-hunt-round-six-reports-test.mjs',
  'test/t285-hunt-second-review-test.mjs',
  'test/t286-hunt-ui-review-test.mjs'
];

const PARALLEL = 4;

// The output is kept until the file ends, so that the lines of two files do not mix.
const run = (file) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--experimental-strip-types', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  child.on('error', (err) => resolve({ file, reason: err.message, output }));
  child.on('close', (code, signal) => resolve({ file, reason: code === 0 ? null : signal ?? `exit ${code}`, output }));
});

const failed = [];
let next = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  while (next < TESTS.length) {
    const { file, reason, output } = await run(TESTS[next++]);
    process.stdout.write(Buffer.concat(output));
    if (reason) {
      failed.push(`${file} (${reason})`);
      console.log(`FAIL ${file} (${reason})`);
    }
  }
}));

if (failed.length) {
  console.log(`\ntest:unit: ${failed.length} of ${TESTS.length} files failed`);
  for (const line of failed) console.log(`  ${line}`);
  process.exitCode = 1;
} else {
  console.log(`test:unit: ${TESTS.length} files passed`);
}
