// T-176: Generic Plugin API & zero-dependency XLSX reader tests.
// Usage: node --experimental-strip-types test/t176-plugin-api-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

const { writeZip } = await import('../src/domain/archive/zipArchive.ts');
const {
  excelSerialToIsoDate,
  listWorkbookSheets,
  readXlsxRowsByColumnLetters,
  readXlsxTable
} = await import('../src/domain/spreadsheet/xlsxReader.ts');
const {
  createPluginRegistry,
  isSafeRelativePluginEntry,
  isValidPluginId
} = await import('../src/ui/plugins/pluginRegistry.ts');
const { createDisplayStore } = await import('../src/ui/stores/displayStore.ts');

const enc = new TextEncoder();

async function buildSampleWorkbook() {
  const wbXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets>' +
    '</workbook>';
  const relsXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '</Relationships>';
  const ssXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">' +
    '<si><t>Code</t></si><si><t>Date</t></si><si><t>Amount</t></si><si><t>A-01</t></si>' +
    '</sst>';
  const sheetXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>46206</v></c><c r="C2"><v>1234.5</v></c></row>' +
    '</sheetData></worksheet>';

  return writeZip([
    { name: 'xl/workbook.xml', data: enc.encode(wbXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(relsXml) },
    { name: 'xl/sharedStrings.xml', data: enc.encode(ssXml) },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheetXml) }
  ]);
}

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};

await check('excelSerialToIsoDate converts valid serials and ignores <= 1', () => {
  assert.equal(excelSerialToIsoDate('0'), null);
  assert.equal(excelSerialToIsoDate('1'), null);
  assert.equal(excelSerialToIsoDate('46206'), '2026-07-03');
  assert.equal(excelSerialToIsoDate('2026-07-03'), '2026-07-03');
});

await check('generic xlsxReader lists sheets and reads table and column-letter rows', async () => {
  const bytes = await buildSampleWorkbook();
  const meta = await listWorkbookSheets(bytes);
  assert.deepEqual(meta.sheetNames, ['Data']);

  const table = await readXlsxTable(bytes, { sheetName: 'Data', headerRow: 1 });
  assert.deepEqual(table.headers, ['Code', 'Date', 'Amount']);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0].Code, 'A-01');
  assert.equal(table.rows[0].Amount, '1234.5');

  const cols = await readXlsxRowsByColumnLetters(bytes, { sheetName: 'Data', startRow: 2 });
  assert.equal(cols.rows.length, 1);
  assert.equal(cols.rows[0].cells.A, 'A-01');
  assert.equal(cols.rows[0].cells.B, '46206');
});

await check('plugin entry path guard allows only same-origin relative JS/MJS paths', () => {
  assert.equal(isValidPluginId('acme.cost-link'), true);
  assert.equal(isValidPluginId('../bad'), false);
  assert.equal(isSafeRelativePluginEntry('./my-tool.plugin.mjs'), true);
  assert.equal(isSafeRelativePluginEntry('sub/tool.js'), true);
  assert.equal(isSafeRelativePluginEntry('https://evil.example/x.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('//evil.example/x.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('../escape.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('/root.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('./readme.txt'), false);
  assert.equal(isSafeRelativePluginEntry('%2e%2e/escape.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('sub/%2E%2E/%2e%2e/x.js'), false);
  assert.equal(isSafeRelativePluginEntry('readme.txt?.js'), false);
  assert.equal(isSafeRelativePluginEntry('readme.txt#.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('%2F%2Fevil.example/x.mjs'), false);
  assert.equal(isSafeRelativePluginEntry('bad%E0%A4%A.mjs'), false);
});

await check('pluginRegistry manages lifecycle, element augmentation, and cleanup', () => {
  const registry = createPluginRegistry();
  let activated = 0;
  let disposed = 0;

  registry.setContextFactory((pluginId) => ({
    pluginId,
    getModels: () => [],
    getSpatialTrees: () => ({}),
    subscribeModels: () => () => {},
    getSelectedElement: () => null,
    subscribeSelection: () => () => {},
    getElementDetails: async () => null,
    selectElement: async () => {},
    applyColorScheme: () => {},
    clearColorScheme: () => {},
    isolate: () => {},
    hide: () => {},
    setStatusMessage: () => {},
    notifyPropertiesChanged: () => registry.notifyPropertiesChanged(),
    canFetchExternalFile: () => false,
    pickFile: async () => null,
    fetchExternalFile: async () => null,
    saveFile: async () => false,
    storage: { get: () => null, set: () => {}, remove: () => {} },
    utils: {}
  }));

  const ok = registry.register({
    id: 'demo.ext',
    name: 'Demo Extension',
    version: '1.0.0',
    activate(ctx) {
      activated++;
      ctx.notifyPropertiesChanged();
      return () => {
        disposed++;
      };
    },
    augmentElement(el) {
      return {
        ...el,
        propertySets: [
          { name: 'Demo Live', properties: [{ kind: 'property', name: 'Status', value: 'OK' }] },
          ...el.propertySets
        ]
      };
    }
  });
  assert.equal(ok, true);
  assert.equal(activated, 1);
  assert.equal(registry.getState().propertiesVersion, 1);

  // Duplicate id rejected
  assert.equal(registry.register({ id: 'demo.ext', name: 'Dup', version: '1.0.0' }), false);

  const augmented = registry.augmentElement({
    modelId: 'm1',
    modelName: 'test.ifc',
    expressId: 10,
    type: 'IfcWall',
    name: 'W1',
    attributes: {},
    propertySets: [],
    materials: []
  });
  assert.equal(augmented?.propertySets[0].name, 'Demo Live');

  registry.unregister('demo.ext');
  assert.equal(disposed, 1);
  assert.equal(registry.getState().plugins.length, 0);
});

await check('displayStore supports generic plugin color override and restores previous state', () => {
  const ds = createDisplayStore();
  ds.changeColorByMode('class');
  ds.applyColorOverride({ legend: [{ label: 'Active', hex: '#16a34a', rgba: 0x16a34aff, count: 3 }], colorsByModel: new Map() }, 'plugin');
  assert.equal(ds.getState().colorOverrideMode, 'plugin');
  ds.clearColorOverride();
  assert.equal(ds.getState().colorOverrideMode, null);
  assert.equal(ds.getState().colorByMode, 'class');
});

console.log(`\nt176-plugin-api-test: ${passed}/${passed} pass`);
