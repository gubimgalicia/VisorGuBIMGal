// B10: Cumulative ("a origen") certifications: propose from 4D progress, evaluate period & cumulative
// PEM/PEC/VAT, export FIEBDC-3 type-3 BC3, re-import round-trip, and feed B8 S-curve / B9 3D colors.
// Run: node --experimental-strip-types test/t236-certification-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { costLinks } = await import('../src/domain/cost/costLinks.ts');
const { allocateCost, proposeCostLinks } = await import('../src/domain/cost/costTasks.ts');
const { costCurve } = await import('../src/domain/cost/costSchedule.ts');
const {
  bc3DateToIso,
  certificationCurveSamples,
  certificationFilename,
  evaluateCertification,
  exportCertificationBc3,
  importCertificationBc3,
  isoToBc3Date,
  proposeCertificationFromProgress
} = await import('../src/domain/cost/certification.ts');
const { parseScheduleJson } = await import('../src/domain/schedule4d/exchange.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/generated');
const near = (a, b, eps = 1e-6, label = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${label ? `${label}: ` : ''}${a} != ${b}`);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('certificationFilename and BC3 date helpers follow FIEBDC-3/2024 conventions', () => {
  assert.equal(certificationFilename('building-5d.bc3', 1), 'building-5d#certificacion001.bc3');
  assert.equal(certificationFilename('building-5d#certificacion001.bc3', 12), 'building-5d#certificacion012.bc3');
  assert.equal(certificationFilename('', 3), 'presupuesto#certificacion003.bc3');

  assert.equal(isoToBc3Date('2027-01-31'), '31012027');
  assert.equal(bc3DateToIso('31012027'), '2027-01-31');
  assert.equal(bc3DateToIso('310127'), '2027-01-31');
  assert.equal(bc3DateToIso('2027-01-31'), '2027-01-31');
  assert.equal(bc3DateToIso('not-a-date'), null);
});

const { budget, amounts } = readBudget(new Uint8Array(readFileSync(path.join(DIR, 'building-5d.bc3')))).value;
const basePlan = parseScheduleJson(readFileSync(path.join(DIR, 'building-5d.plan.json'), 'utf8'));
const links = costLinks(budget, amounts);
const own = new Map(basePlan.steps.map((s) => [s.id, new Set(s.ifc_guids)]));
const proposal = proposeCostLinks(budget, links, basePlan.steps, own, { guids: new Set(), byCode: new Map() });
const linkedSteps = basePlan.steps.map((s) =>
  proposal.changes.has(s.id) ? { ...s, cost_links: proposal.changes.get(s.id) } : s
);
const resolved = resolveScheduleDates({ ...basePlan, steps: linkedSteps });
const allocation = allocateCost(budget, amounts, resolved.schedule.steps);

test('proposeCertificationFromProgress + evaluateCertification compute exact cumulative and period PEM/PEC/VAT', () => {
  // Cert #1 (2027-01-31): T1 100%, T2 100% (half of 02.01 columns), T3 50% (half of PB slab = 40 m² of 158 m²).
  const stepsJan = resolved.schedule.steps.map((s) => {
    if (s.id === 'T1' || s.id === 'T2') return { ...s, percent_complete: 100 };
    if (s.id === 'T3') return { ...s, percent_complete: 50 };
    return { ...s, percent_complete: 0 };
  });
  const cert1 = proposeCertificationFromProgress(budget, allocation, stepsJan, {
    number: 1,
    date: '2027-01-31',
    label: 'Certificación enero 2027'
  });

  assert.equal(cert1.number, 1);
  assert.equal(cert1.date, '2027-01-31');
  near(cert1.quantities['01/01.01'], 4.32);
  near(cert1.quantities['01/01.02'], 270);
  near(cert1.quantities['02/02.01'], 1.512);
  near(cert1.quantities['02/02.02'], 40);
  assert.equal(cert1.quantities['04/04.02'], undefined);

  const eval1 = evaluateCertification(budget, amounts, cert1);
  assert.equal(eval1.previousPem, 0);
  assert.equal(eval1.periodPem, eval1.cumulativePem);
  // 375.32 + 364.50 + 1.512*310.25 (469.10) + 40*64.90 (2596.00) = 3804.92
  near(eval1.cumulativePem, 3804.92, 0.02, 'cert1 PEM');
  assert.ok(eval1.cumulativePec > eval1.cumulativePem);
  assert.ok(eval1.cumulativeTotal > eval1.cumulativePec);
  assert.equal(eval1.fractionByItemId.get('01/01.01'), 1);
  near(eval1.fractionByItemId.get('02/02.01'), 0.5);
  assert.equal(eval1.fractionByItemId.get('04/04.02'), 0);

  // Add manual 0.5 u on unlinked 04/04.02 in cert1, then propose cert2 with T1..T5 100%, T6 50%.
  const cert1WithManual = { ...cert1, quantities: { ...cert1.quantities, '04/04.02': 0.5 } };
  const stepsFeb = resolved.schedule.steps.map((s) => {
    if (['T1', 'T2', 'T3', 'T4', 'T5'].includes(s.id)) return { ...s, percent_complete: 100 };
    if (s.id === 'T6') return { ...s, percent_complete: 50 };
    return { ...s, percent_complete: 0 };
  });
  const cert2 = proposeCertificationFromProgress(budget, allocation, stepsFeb, {
    number: 2,
    date: '2027-02-15',
    previous: cert1WithManual
  });
  // Manual certification on unlinked 04/04.02 is preserved!
  near(cert2.quantities['04/04.02'], 0.5);
  near(cert2.quantities['02/02.01'], 3.024);
  near(cert2.quantities['02/02.02'], 158);

  const eval2 = evaluateCertification(budget, amounts, cert2, cert1WithManual);
  near(eval2.periodPem, eval2.cumulativePem - eval2.previousPem, 1e-6);
  near(eval2.periodPec, eval2.cumulativePec - evaluateCertification(budget, amounts, cert1WithManual).cumulativePec, 1e-6);

  // Feed certifications straight into B8 costCurve.
  const samples = certificationCurveSamples(budget, amounts, [cert2, cert1WithManual]);
  assert.deepEqual(samples.map((s) => s.date), ['2027-01-31', '2027-02-15']);
  const curve = costCurve(resolved, allocation, { certifications: samples });
  near(curve.points.find((p) => p.date === '2027-01-31').certified, eval1.cumulativePem + 600, 0.02);
  near(curve.points.find((p) => p.date === '2027-02-15').certified, eval2.cumulativePem, 0.02);
});

test('exportCertificationBc3 -> parseBc3 -> importCertificationBc3 round-trips FIEBDC-3 type-3 cleanly', () => {
  const cert = {
    number: 2,
    date: '2027-02-15',
    label: 'Certificación n.º 2',
    quantities: {
      '01/01.01': 4.32, // 100% -> keeps original GUID measurement lines
      '01/01.02': 135,  // 50% -> partial cumulative line
      '02/02.01': 1.512,
      '04/04.02': 1
    }
  };
  const evaluated = evaluateCertification(budget, amounts, cert);
  const exported = exportCertificationBc3(budget, amounts, cert, { budgetName: 'building-5d.bc3' });

  assert.equal(exported.filename, 'building-5d#certificacion002.bc3');
  assert.deepEqual(exported.warnings, []);

  // Raw parseBc3 check: type 3, preserved rawRecords, exact PEM agreement.
  const parsed = parseBc3(exported.bytes);
  assert.equal(parsed.budget.kind, 'certification');
  assert.deepEqual(parsed.budget.certification, { number: 2, date: '15022027' });
  assert.deepEqual(parsed.warnings.map((w) => w.kind), ['unusedRecords']);
  assert.deepEqual(parsed.budget.rawRecords, budget.rawRecords);
  const parsedAmounts = budgetAmounts(parsed.budget, amounts.basis);
  near(parsedAmounts.pem, evaluated.cumulativePem, 0.01);
  assert.equal(parsedAmounts.agrees, true);

  // 100%-certified item 01.01 preserved all 6 GUIDs!
  const item0101 = parsed.budget.root.children[0].children[0];
  assert.equal(item0101.lines.flatMap((l) => l.guids).length, 6);

  // Re-import back into Certification object against reference budget.
  const imported = importCertificationBc3(exported.bytes, budget);
  assert.equal(imported.isType3, true);
  assert.deepEqual(imported.unmatchedItems, []);
  assert.equal(imported.certification.number, 2);
  assert.equal(imported.certification.date, '2027-02-15');
  assert.deepEqual(imported.certification.quantities, cert.quantities);

  // Importing a file with an extra unknown item reports it in unmatchedItems without throwing.
  const extraBc3 = Uint8Array.from(
    Buffer.from(
      '~V|x|FIEBDC-3/2024\\15022027|t||ANSI||2||||\r\n' +
        '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\3\\3\\2\\EUR\\|\r\n' +
        '~C|R##||Root|0|\r\n~D|R##|01#\\1\\1\\|\r\n~C|01#||Cap|0|\r\n' +
        '~D|01#|01.01\\1\\2.000\\99.99\\1\\5.000\\|\r\n' +
        '~C|01.01|m3|Horm|100|\r\n~C|99.99|u|Desconocida|10|\r\n',
      'latin1'
    )
  );
  const impExtra = importCertificationBc3(extraBc3, budget);
  assert.equal(impExtra.isType3, false);
  assert.deepEqual(impExtra.unmatchedItems, ['01/99.99']);
  assert.deepEqual(impExtra.certification.quantities, { '01/01.01': 2 });
});

console.log(`t236: ${passed} passed`);
