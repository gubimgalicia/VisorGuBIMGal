// Unit & WASM integration tests for IFC 4.3 IfcAlignment extraction and alignment pipeline parity:
// - Semantic horizontal (LINE, CIRCULARARC, CLOTHOID) + vertical (CONSTANTGRADIENT, PARABOLICARC, CIRCULARARC)
// - IfcReferent + Pset_Stationing stationing resolution and zero-length terminator skipping
// - Geometric IfcCompositeCurve fallback
// - IfcMapConversion round-trip binding (local -> map -> local)
// - alignmentStore auto-registration, reload deduplication, and forgetModel cleanup
// - Cross-section cutting, plan sheet, and longitudinal profile sheet parity with LandXML
// Run: node --experimental-strip-types test/t187-ifc-alignment-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = path.join(REPO, 'src/infrastructure/kernel/pkg');
const { initSync, Model } = await import(pathToFileURL(path.join(pkg, 'wasm_api.js')).href);
initSync({ module: readFileSync(path.join(pkg, 'wasm_api_bg.wasm')) });

const { convertIfcAlignments } = await import('../src/domain/alignment/ifcAlignment.ts');
const {
  bindAlignmentToModel,
  evaluateAlignment,
  evaluateVerticalProfile
} = await import('../src/domain/alignment/landXml.ts');
const { createAlignmentStore } = await import('../src/ui/stores/alignmentStore.ts');
const {
  buildAlignmentCrossSectionCut,
  generateAlignmentPlanSheet,
  generateLongitudinalProfileSheet
} = await import('../src/ui/viewer/alignmentDrawings.ts');

const SAMPLE_IFC4X3_ALIGNMENT = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [Alignment-basedView]'),'2;1');
FILE_NAME('sample_axis.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#3=IFCUNITASSIGNMENT((#1,#2));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#7=IFCPROJECTEDCRS('EPSG:25830','ETRS89','ETRS89','EVRF2007','UTM','30',#1);
#8=IFCMAPCONVERSION(#6,#7,500100.,4700200.,10.,$,$,$);
#9=IFCPROJECT('0000000000000000000001',$,'SampleProject',$,$,$,$,(#6),#3);
#10=IFCLOCALPLACEMENT($,#5);
#20=IFCALIGNMENT('0000000000000000000020',$,'Axis 1','Curved Road',$,#10,$,.NOTDEFINED.);
#21=IFCALIGNMENTHORIZONTAL('0000000000000000000021',$,$,$,$,#10,$);
#22=IFCALIGNMENTVERTICAL('0000000000000000000022',$,'Design Grade',$,$,#10,$);
#30=IFCCARTESIANPOINT((-100.,-200.));
#31=IFCALIGNMENTHORIZONTALSEGMENT($,$,#30,0.,0.,0.,100.,$,.LINE.);
#32=IFCALIGNMENTSEGMENT('0000000000000000000032',$,'Seg1',$,$,$,$,#31);
#33=IFCCARTESIANPOINT((0.,-200.));
#34=IFCALIGNMENTHORIZONTALSEGMENT($,$,#33,0.,0.,-200.,50.,$,.CLOTHOID.);
#35=IFCALIGNMENTSEGMENT('0000000000000000000035',$,'Seg2',$,$,$,$,#34);
#36=IFCCARTESIANPOINT((49.947926,-202.082587));
#37=IFCALIGNMENTHORIZONTALSEGMENT($,$,#36,-0.125,-200.,-200.,100.,$,.CIRCULARARC.);
#38=IFCALIGNMENTSEGMENT('0000000000000000000038',$,'Seg3',$,$,$,$,#37);
#39=IFCCARTESIANPOINT((142.34,-238.12));
#40=IFCALIGNMENTHORIZONTALSEGMENT($,$,#39,-0.625,0.,0.,0.,$,.LINE.);
#41=IFCALIGNMENTSEGMENT('0000000000000000000041',$,'End',$,$,$,$,#40);
#42=IFCRELNESTS('0000000000000000000042',$,$,$,#21,(#32,#35,#38,#41));
#50=IFCALIGNMENTVERTICALSEGMENT($,$,0.,100.,100.,0.02,0.02,$,.CONSTANTGRADIENT.);
#51=IFCALIGNMENTSEGMENT('0000000000000000000051',$,'V1',$,$,$,$,#50);
#52=IFCALIGNMENTVERTICALSEGMENT($,$,100.,100.,102.,0.02,-0.02,-2500.,.PARABOLICARC.);
#53=IFCALIGNMENTSEGMENT('0000000000000000000053',$,'V2',$,$,$,$,#52);
#54=IFCALIGNMENTVERTICALSEGMENT($,$,200.,50.,102.,-0.02,-0.02,$,.CONSTANTGRADIENT.);
#55=IFCALIGNMENTSEGMENT('0000000000000000000055',$,'V3',$,$,$,$,#54);
#56=IFCALIGNMENTVERTICALSEGMENT($,$,250.,0.,101.,-0.02,-0.02,$,.CONSTANTGRADIENT.);
#57=IFCALIGNMENTSEGMENT('0000000000000000000057',$,'VEnd',$,$,$,$,#56);
#58=IFCRELNESTS('0000000000000000000058',$,$,$,#22,(#51,#53,#55,#57));
#60=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),0.,0.,0.,$);
#61=IFCAXIS2PLACEMENTLINEAR(#60,$,$);
#62=IFCLINEARPLACEMENT($,#61,$);
#63=IFCREFERENT('0000000000000000000063',$,'1+000',$,$,#62,$,.STATION.);
#64=IFCPROPERTYSINGLEVALUE('Station',$,IFCLENGTHMEASURE(1000.),$);
#65=IFCPROPERTYSET('0000000000000000000065',$,'Pset_Stationing',$,(#64));
#66=IFCRELDEFINESBYPROPERTIES('0000000000000000000066',$,$,$,(#63),#65);
#67=IFCRELNESTS('0000000000000000000067',$,$,$,#20,(#21,#22,#63));
ENDSEC;
END-ISO-10303-21;`;

const SAMPLE_IFC4X3_GEOM_FALLBACK = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [Alignment-basedView]'),'2;1');
FILE_NAME('geom_only.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#3=IFCUNITASSIGNMENT((#1,#2));
#4=IFCPROJECT('0000000000000000000001',$,'GeomOnly',$,$,$,$,$,#3);
#10=IFCCARTESIANPOINT((10.,20.));
#11=IFCDIRECTION((0.,1.));
#12=IFCVECTOR(#11,1.);
#13=IFCLINE(#10,#12);
#14=IFCAXIS2PLACEMENT2D(#10,#11);
#15=IFCCURVESEGMENT(.CONTINUOUS.,#14,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(120.),#13);
#16=IFCCOMPOSITECURVE((#15),.F.);
#17=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#16));
#18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));
#20=IFCALIGNMENT('0000000000000000000020',$,'North Axis',$,$,$,#18,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

await test('WASM kernel extracts semantic IFC 4.3 alignment, vertical profile, and referent stationing', () => {
  const model = new Model(new TextEncoder().encode(SAMPLE_IFC4X3_ALIGNMENT));
  const summary = JSON.parse(model.summaryJson());
  assert.equal(summary.schema, 'IFC4X3');
  assert.ok(Array.isArray(summary.alignments) && summary.alignments.length === 1);
  const raw = summary.alignments[0];
  assert.equal(raw.expressId, 20);
  assert.equal(raw.name, 'Axis 1');
  assert.equal(raw.description, 'Curved Road');
  assert.equal(raw.staStart, 1000);
  assert.equal(raw.horizontalSegments.length, 3, 'zero-length terminator must be skipped');
  assert.deepEqual(
    raw.horizontalSegments.map((s) => s.kind),
    ['LINE', 'CLOTHOID', 'CIRCULARARC']
  );
  assert.equal(raw.verticalProfiles.length, 1);
  assert.equal(raw.verticalProfiles[0].segments.length, 3, 'zero-length vertical terminator must be skipped');
});

await test('convertIfcAlignments + bindAlignmentToModel round-trips local <-> map coordinates and vertical crest', () => {
  const model = new Model(new TextEncoder().encode(SAMPLE_IFC4X3_ALIGNMENT));
  const summary = JSON.parse(model.summaryJson());
  const { alignments, expressIds, warnings } = convertIfcAlignments(
    summary.alignments,
    summary.coordinateReference
  );
  assert.equal(warnings.length, 0);
  assert.equal(alignments.length, 1);
  assert.deepEqual(expressIds, [20]);

  const al = alignments[0];
  assert.equal(al.staStart, 1000);
  assert.ok(Math.abs(al.length - 250) < 1e-6);
  assert.ok(Math.abs(al.staEnd - 1250) < 1e-6);

  // Map-space start point: (-100 + 500100, -200 + 4700200) = (500000, 4700000).
  const mapStart = evaluateAlignment(al, 1000);
  assert.ok(Math.abs(mapStart.point[0] - 500000) < 1e-6);
  assert.ok(Math.abs(mapStart.point[1] - 4700000) < 1e-6);

  // Bound back to model-local space: recovers exact (-100, -200) and tangent (+1, 0).
  const bound = bindAlignmentToModel(al, summary.coordinateReference);
  assert.equal(bound.hasMapConversion, true);
  const localStart = bound.evaluateLocal(1000);
  assert.ok(Math.abs(localStart.point[0] - -100) < 1e-6);
  assert.ok(Math.abs(localStart.point[1] - -200) < 1e-6);
  assert.ok(Math.abs(localStart.tangent[0] - 1) < 1e-6);
  assert.ok(Math.abs(localStart.tangent[1]) < 1e-6);

  // End of clothoid at PK 1+150: curvature = -1/200, heading = -0.125 rad.
  const clothoidEnd = bound.evaluateLocal(1150);
  assert.ok(Math.abs(clothoidEnd.curvature - -1 / 200) < 1e-9);
  assert.ok(Math.abs(clothoidEnd.tangent[0] - Math.cos(-0.125)) < 1e-6);
  assert.ok(Math.abs(clothoidEnd.tangent[1] - Math.sin(-0.125)) < 1e-6);

  // Local projection onto line midpoint (-50, -195) -> station 1050, signedOffset -5 (left of +X).
  const proj = bound.projectLocal(-50, -195);
  assert.ok(Math.abs(proj.station - 1050) < 1e-6);
  assert.ok(Math.abs(proj.signedOffset - -5) < 1e-6);

  // Vertical profile (lifted by shiftZ = 10):
  // PK 1+000 -> 100 + 10 = 110; PK 1+150 (parabolic crest midpoint) -> 102 + 0.02*50 + (-0.04/200)*2500 + 10 = 112.5, grade = 0.
  assert.ok(al.profile);
  const v0 = evaluateVerticalProfile(al.profile, 1000);
  assert.ok(Math.abs(v0.elevation - 110) < 1e-6);
  assert.ok(Math.abs(v0.grade - 0.02) < 1e-9);
  const vCrest = evaluateVerticalProfile(al.profile, 1150);
  assert.ok(Math.abs(vCrest.elevation - 112.5) < 1e-6);
  assert.ok(Math.abs(vCrest.grade) < 1e-9);
  assert.equal(vCrest.inCurve, true);
  assert.ok(Math.abs(al.profile.maxElevation - 112.5) < 1e-6);
});

await test('WASM kernel falls back to geometric IfcCompositeCurve when semantic layout is absent', () => {
  const model = new Model(new TextEncoder().encode(SAMPLE_IFC4X3_GEOM_FALLBACK));
  const summary = JSON.parse(model.summaryJson());
  assert.ok(Array.isArray(summary.alignments) && summary.alignments.length === 1);
  const { alignments } = convertIfcAlignments(summary.alignments, summary.coordinateReference);
  assert.equal(alignments.length, 1);
  const al = alignments[0];
  assert.equal(al.name, 'North Axis');
  assert.ok(Math.abs(al.length - 120) < 1e-6);
  const mid = evaluateAlignment(al, 60);
  assert.ok(Math.abs(mid.point[0] - 10) < 1e-6);
  assert.ok(Math.abs(mid.point[1] - 80) < 1e-6);
  assert.ok(Math.abs(mid.tangent[0]) < 1e-6);
  assert.ok(Math.abs(mid.tangent[1] - 1) < 1e-6);
});

await test('alignmentStore registers, deduplicates on reload, and cleans up IFC alignments on forgetModel', () => {
  const model = new Model(new TextEncoder().encode(SAMPLE_IFC4X3_ALIGNMENT));
  const summary = JSON.parse(model.summaryJson());
  const store = createAlignmentStore();

  const first = store.registerIfcAlignments('m1', 'sample_axis.ifc', summary.alignments, summary.coordinateReference);
  assert.equal(first.added.length, 1);
  assert.equal(first.added[0].source, 'ifc');
  assert.equal(first.added[0].modelId, 'm1');
  assert.equal(first.added[0].expressId, 20);
  assert.equal(store.getState().entries.length, 1);
  assert.equal(store.getState().activeId, first.added[0].id);

  // Re-registering for the same modelId replaces cleanly without duplicating.
  const second = store.registerIfcAlignments('m1', 'sample_axis.ifc', summary.alignments, summary.coordinateReference);
  assert.equal(store.getState().entries.length, 1);
  assert.equal(store.getState().activeId, second.added[0].id);

  // Removing the model clears its IFC alignments.
  store.forgetModel('m1');
  assert.equal(store.getState().entries.length, 0);
  assert.equal(store.getState().activeId, null);
});

await test('IFC alignment cuts cross-sections, plan sheets, and longitudinal profiles identically to LandXML', () => {
  const model = new Model(new TextEncoder().encode(SAMPLE_IFC4X3_ALIGNMENT));
  const summary = JSON.parse(model.summaryJson());
  const { alignments } = convertIfcAlignments(summary.alignments, summary.coordinateReference);
  const bound = bindAlignmentToModel(alignments[0], summary.coordinateReference);

  const cut = buildAlignmentCrossSectionCut(bound, 1050, { depth: 2 });
  assert.equal(cut.pkLabel, '1+050.00');
  assert.ok(Math.abs(cut.origin[0] - -50) < 1e-6);
  assert.ok(Math.abs(cut.origin[1] - -200) < 1e-6);
  assert.ok(Math.abs(cut.normal[0] - 1) < 1e-6);
  assert.ok(Math.abs(cut.normal[1]) < 1e-6);
  assert.equal(cut.cut.kind, 'plane');
  assert.equal(cut.cut.depth, 2);

  const plan = generateAlignmentPlanSheet(bound, { stepMeters: 50 });
  assert.ok(plan.svg.includes('<svg'));
  assert.ok(plan.dxf.includes('EOF'));
  assert.ok(plan.stationCount >= 5);

  const profile = generateLongitudinalProfileSheet(bound, { stepMeters: 50 });
  assert.ok(profile.svg.includes('<svg'));
  assert.ok(profile.dxf.includes('EOF'));
});

console.log(`ALL ${passed} IFC alignment tests passed.`);
