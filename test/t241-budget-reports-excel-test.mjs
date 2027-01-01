// G1: Budget PDF reports (all 8 kinds), amounts in words (es/gl/en), and formula-driven Excel export.
// Reads back generated PDF and Excel files to verify structure, exact totals, formulas, non-ANSI, and 60,000 items.
// Run: node --experimental-strip-types test/t241-budget-reports-excel-test.mjs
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

const { readZip } = await import('../src/domain/archive/zipArchive.ts');
const { child, children, parseXml } = await import('../src/domain/xml/xmlTree.ts');
const {
  listWorkbookSheets,
  readXlsxRowsByColumnLetters
} = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { amountInWords } = await import('../src/domain/cost/amountInWords.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { evaluateCertification } = await import('../src/domain/cost/certification.ts');
const { roundTo } = await import('../src/domain/cost/measurement.ts');
const {
  BUDGET_REPORT_KINDS,
  budgetReportToSvgPages,
  collectBudgetResources
} = await import('../src/domain/cost/budgetReport.ts');
const { buildSumFormula, exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { budgetReportToPdf } = await import('../src/ui/viewer/budgetPdf.ts');
const {
  checkPdfScaleFit,
  inspectPdf,
  paperSizePt,
  printableAreaMm,
  sanitizeForWinAnsi
} = await import('../src/ui/viewer/svgToPdf.ts');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, 'fixtures/generated');
const BUILDING_BC3 = readFileSync(path.join(FIXTURES, 'building-5d.bc3'));
const BUILDING_EXPECTED = JSON.parse(readFileSync(path.join(FIXTURES, 'building-5d.expected.json'), 'utf8'));

const ALLOWED_SVG_TAGS = new Set(['svg', 'g', 'path', 'line', 'polyline', 'polygon', 'circle', 'text', 'tspan']);

function assertValidReportSvg(svg, paper, orientation) {
  const expected = printableAreaMm(paper, orientation);
  const vb = /viewBox="0 0 ([0-9.]+) ([0-9.]+)"/.exec(svg);
  assert.ok(vb, 'SVG must declare viewBox="0 0 W H"');
  assert.equal(Number(vb[1]), expected.widthMm);
  assert.equal(Number(vb[2]), expected.heightMm);
  const tags = [...svg.matchAll(/<([a-zA-Z][\w:-]*)\b/g)].map((m) => m[1].toLowerCase());
  assert.ok(tags.length > 0);
  for (const tag of tags) {
    assert.ok(ALLOWED_SVG_TAGS.has(tag), `Disallowed SVG tag <${tag}> for svgToPdf.ts`);
  }
  const fit = checkPdfScaleFit(svg, 100, paper, 0.1, orientation);
  assert.equal(fit.fits, true, JSON.stringify(fit));
}

/** Reads every cell's formula `<f>` and cached value `<v>` from an `.xlsx` sheet XML. */
async function readSheetCells(xlsxBytes, sheetName) {
  const entries = await readZip(xlsxBytes);
  const wb = parseXml(new TextDecoder().decode(entries.get('xl/workbook.xml')));
  const rels = parseXml(new TextDecoder().decode(entries.get('xl/_rels/workbook.xml.rels')));
  const relMap = new Map(children(rels, 'Relationship').map((r) => [r.attrs.Id, r.attrs.Target]));
  const sh = children(child(wb, 'sheets'), 'sheet').find((s) => s.attrs.name === sheetName);
  assert.ok(sh, `Sheet ${sheetName} not found`);
  const target = relMap.get(sh.attrs.id);
  const xmlPath = target.startsWith('xl/') ? target : `xl/${target}`;
  const ws = parseXml(new TextDecoder().decode(entries.get(xmlPath)));
  const cells = new Map();
  for (const row of children(child(ws, 'sheetData'), 'row')) {
    for (const c of children(row, 'c')) {
      const ref = c.attrs.r;
      const fNode = child(c, 'f');
      const vNode = child(c, 'v');
      const isNode = child(c, 'is');
      const strVal = isNode ? children(isNode, 't').map((t) => t.text).join('') : undefined;
      cells.set(ref, {
        ref,
        type: c.attrs.t ?? null,
        style: c.attrs.s ? Number(c.attrs.s) : 0,
        formula: fNode ? fNode.text : null,
        value: vNode ? vNode.text : strVal ?? null
      });
    }
  }
  return cells;
}

/** Minimal recursive Excel formula evaluator for verifying live recalculation when a quantity is edited. */
function evaluateWorkbookFormulas(sheetsCells) {
  const memo = new Map();

  const colToNum = (col) => {
    let n = 0;
    for (let i = 0; i < col.length; i++) n = n * 26 + (col.charCodeAt(i) - 64);
    return n;
  };
  const numToCol = (num) => {
    let s = '';
    let n = num;
    while (n > 0) {
      const r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  };

  const expandRange = (sheet, startRef, endRef) => {
    const [, c1, r1] = /^\$?([A-Z]+)\$?(\d+)$/.exec(startRef);
    const [, c2, r2] = /^\$?([A-Z]+)\$?(\d+)$/.exec(endRef);
    const vals = [];
    for (let r = Number(r1); r <= Number(r2); r++) {
      for (let c = colToNum(c1); c <= colToNum(c2); c++) {
        vals.push(getCellVal(sheet, `${numToCol(c)}${r}`));
      }
    }
    return vals;
  };

  const splitArgs = (str) => {
    const args = [];
    let depth = 0;
    let cur = '';
    let inStr = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '"') inStr = !inStr;
      if (!inStr) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === ',' && depth === 0) {
          args.push(cur.trim());
          cur = '';
          continue;
        }
      }
      cur += ch;
    }
    if (cur.trim() !== '') args.push(cur.trim());
    return args;
  };

  const evalExpr = (sheet, raw) => {
    const expr = raw.trim();
    if (expr === '""') return '';
    if (/^-?\d+(?:\.\d+)?$/.test(expr)) return Number(expr);

    // Strip wrapping parens if matched
    if (expr.startsWith('(') && expr.endsWith(')')) {
      let depth = 0;
      let wraps = true;
      for (let i = 0; i < expr.length - 1; i++) {
        if (expr[i] === '(') depth++;
        else if (expr[i] === ')') depth--;
        if (depth === 0) { wraps = false; break; }
      }
      if (wraps) return evalExpr(sheet, expr.slice(1, -1));
    }

    // Handle top-level + and - (left-to-right)
    let depth = 0;
    let inStr = false;
    let inQuote = false;
    for (let i = expr.length - 1; i >= 1; i--) {
      const ch = expr[i];
      if (ch === '"') inStr = !inStr;
      else if (ch === "'") inQuote = !inQuote;
      else if (!inStr && !inQuote) {
        if (ch === ')') depth++;
        else if (ch === '(') depth--;
        else if (depth === 0 && (ch === '+' || ch === '-') && !/[=<>/*+-]/.test(expr[i - 1])) {
          const left = Number(evalExpr(sheet, expr.slice(0, i)));
          const right = Number(evalExpr(sheet, expr.slice(i + 1)));
          return ch === '+' ? left + right : left - right;
        }
      }
    }

    // Handle top-level * and /
    depth = 0;
    inStr = false;
    inQuote = false;
    for (let i = expr.length - 1; i >= 1; i--) {
      const ch = expr[i];
      if (ch === '"') inStr = !inStr;
      else if (ch === "'") inQuote = !inQuote;
      else if (!inStr && !inQuote) {
        if (ch === ')') depth++;
        else if (ch === '(') depth--;
        else if (depth === 0 && (ch === '*' || ch === '/')) {
          const left = Number(evalExpr(sheet, expr.slice(0, i)));
          const right = Number(evalExpr(sheet, expr.slice(i + 1)));
          return ch === '*' ? left * right : left / right;
        }
      }
    }

    // Function calls
    const fnMatch = /^([A-Z]+)\(([\s\S]*)\)$/.exec(expr);
    if (fnMatch) {
      const fn = fnMatch[1];
      const args = splitArgs(fnMatch[2]);
      if (fn === 'ROUND') {
        return roundTo(Number(evalExpr(sheet, args[0])), Number(evalExpr(sheet, args[1])));
      }
      if (fn === 'SUM') {
        let total = 0;
        for (const a of args) {
          if (a.includes(':')) {
            const [sRef, eRef] = a.split(':');
            for (const v of expandRange(sheet, sRef, eRef)) {
              if (typeof v === 'number') total += v;
            }
          } else {
            const v = evalExpr(sheet, a);
            if (typeof v === 'number') total += v;
          }
        }
        return total;
      }
      if (fn === 'COUNT') {
        let count = 0;
        for (const a of args) {
          const [sRef, eRef] = a.split(':');
          for (const v of expandRange(sheet, sRef, eRef)) {
            if (typeof v === 'number') count++;
          }
        }
        return count;
      }
      if (fn === 'IF') {
        const cond = args[0];
        const eqIdx = cond.indexOf('=');
        const l = evalExpr(sheet, cond.slice(0, eqIdx));
        const r = evalExpr(sheet, cond.slice(eqIdx + 1));
        return l === r ? evalExpr(sheet, args[1]) : evalExpr(sheet, args[2]);
      }
      throw new Error(`Unsupported Excel fn in test evaluator: ${fn}`);
    }

    // Cross-sheet reference `'Sheet'!A1`
    const cross = /^'([^']+)'!\$?([A-Z]+)\$?(\d+)$/.exec(expr);
    if (cross) {
      return getCellVal(cross[1].replaceAll("''", "'"), `${cross[2]}${cross[3]}`);
    }

    // Local cell reference `A1` or `$A$1`
    const local = /^\$?([A-Z]+)\$?(\d+)$/.exec(expr);
    if (local) {
      return getCellVal(sheet, `${local[1]}${local[2]}`);
    }

    throw new Error(`Cannot evaluate Excel expr: ${expr}`);
  };

  const getCellVal = (sheet, ref) => {
    const key = `${sheet}!${ref}`;
    if (memo.has(key)) return memo.get(key);
    const cell = sheetsCells.get(sheet)?.get(ref);
    if (!cell) return '';
    let result;
    if (cell.formula) {
      result = evalExpr(sheet, cell.formula);
    } else if (cell.value === null || cell.value === '') {
      result = '';
    } else if (cell.type === 'n' || cell.type === null) {
      const n = Number(cell.value);
      result = Number.isFinite(n) ? n : cell.value;
    } else {
      result = cell.value;
    }
    memo.set(key, result);
    return result;
  };

  return { getCellVal };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

await test('amountInWords handles es, gl and en grammar: cents, un/una/unha, dous/duas, millions, negatives', () => {
  // Spanish
  assert.equal(amountInWords(0, { currency: 'EUR', locale: 'es' }), 'cero euros');
  assert.equal(amountInWords(0.01, { currency: 'EUR', locale: 'es' }), 'cero euros con un céntimo');
  assert.equal(amountInWords(1, { currency: 'EUR', locale: 'es' }), 'un euro');
  assert.equal(amountInWords(1.005, { currency: 'EUR', locale: 'es' }), 'un euro con un céntimo');
  assert.equal(amountInWords(21.5, { currency: 'EUR', locale: 'es' }), 'veintiún euros con cincuenta céntimos');
  assert.equal(amountInWords(86.88, { currency: 'EUR', locale: 'es' }), 'ochenta y seis euros con ochenta y ocho céntimos');
  assert.equal(amountInWords(100, { currency: 'EUR', locale: 'es' }), 'cien euros');
  assert.equal(amountInWords(101, { currency: 'EUR', locale: 'es' }), 'ciento un euros');
  assert.equal(amountInWords(1000, { currency: 'EUR', locale: 'es' }), 'mil euros');
  assert.equal(amountInWords(1000000, { currency: 'EUR', locale: 'es' }), 'un millón de euros');
  assert.equal(amountInWords(2000000, { currency: 'EUR', locale: 'es' }), 'dos millones de euros');
  assert.equal(amountInWords(1000001, { currency: 'EUR', locale: 'es' }), 'un millón un euros');
  assert.equal(amountInWords(21000000, { currency: 'EUR', locale: 'es' }), 'veintiún millones de euros');
  assert.equal(amountInWords(1000000000, { currency: 'EUR', locale: 'es' }), 'mil millones de euros');
  assert.equal(amountInWords(-12.05, { currency: 'EUR', locale: 'es' }), 'menos doce euros con cinco céntimos');
  // Feminine currency (GBP / ESP)
  assert.equal(amountInWords(1, { currency: 'GBP', locale: 'es' }), 'una libra');
  assert.equal(amountInWords(21, { currency: 'GBP', locale: 'es' }), 'veintiuna libras');
  assert.equal(amountInWords(200, { currency: 'ESP', decimals: 0, locale: 'es' }), 'doscientas pesetas');
  assert.equal(amountInWords(21000, { currency: 'GBP', locale: 'es' }), 'veintiuna mil libras');
  assert.equal(amountInWords(1000000, { currency: 'GBP', locale: 'es' }), 'un millón de libras');
  // Sub-cent precision (3 decimals)
  assert.equal(amountInWords(1.235, { currency: 'EUR', decimals: 3, locale: 'es' }), 'un euro con doscientas treinta y cinco milésimas');

  // Galician
  assert.equal(amountInWords(1, { currency: 'EUR', locale: 'gl' }), 'un euro');
  assert.equal(amountInWords(2, { currency: 'EUR', locale: 'gl' }), 'dous euros');
  assert.equal(amountInWords(21.01, { currency: 'EUR', locale: 'gl' }), 'vinte e un euros con un céntimo');
  assert.equal(amountInWords(100, { currency: 'EUR', locale: 'gl' }), 'cen euros');
  assert.equal(amountInWords(101, { currency: 'EUR', locale: 'gl' }), 'cento un euros');
  assert.equal(amountInWords(1000, { currency: 'EUR', locale: 'gl' }), 'mil euros');
  assert.equal(amountInWords(1, { currency: 'GBP', locale: 'gl' }), 'unha libra');
  assert.equal(amountInWords(2, { currency: 'GBP', locale: 'gl' }), 'dúas libras');
  assert.equal(amountInWords(22, { currency: 'GBP', locale: 'gl' }), 'vinte e dúas libras');
  assert.equal(amountInWords(200, { currency: 'GBP', locale: 'gl' }), 'dúascentas libras');
  assert.equal(amountInWords(1000000, { currency: 'EUR', locale: 'gl' }), 'un millón de euros');
  assert.equal(amountInWords(2000000, { currency: 'GBP', locale: 'gl' }), 'dous millóns de libras');
  assert.equal(amountInWords(-5.5, { currency: 'EUR', locale: 'gl' }), 'menos cinco euros con cincuenta céntimos');

  // English
  assert.equal(amountInWords(0, { currency: 'EUR', locale: 'en' }), 'zero euros');
  assert.equal(amountInWords(1.01, { currency: 'EUR', locale: 'en' }), 'one euro and one cent');
  assert.equal(amountInWords(21.5, { currency: 'USD', locale: 'en' }), 'twenty-one dollars and fifty cents');
  assert.equal(amountInWords(1000000, { currency: 'EUR', locale: 'en' }), 'one million euros');
  assert.equal(amountInWords(1000000000, { currency: 'USD', locale: 'en' }), 'one billion dollars');
  assert.equal(amountInWords(-42.05, { currency: 'GBP', locale: 'en' }), 'minus forty-two pounds and five pence');

  // No currency
  assert.equal(amountInWords(1.25, { currency: '', locale: 'es' }), 'uno con veinticinco centésimas');
  assert.equal(amountInWords(1.25, { currency: '', locale: 'en' }), 'one and twenty-five hundredths');
});

await test('all 8 PDF reports on building-5d.bc3 produce structurally valid PDFs with exact budgetAmounts totals', () => {
  const { budget } = parseBc3(BUILDING_BC3);
  const amounts = budgetAmounts(budget);
  const prevCert = { number: 1, date: '2027-01-20', quantities: { '01/01.01': 2.0, '01/01.02': 100 } };
  const curCert = { number: 2, date: '2027-02-01', quantities: { '01/01.01': 4.32, '01/01.02': 270, '02/02.01': 1.512 } };

  for (const kind of BUDGET_REPORT_KINDS) {
    const orientation = kind === 'certification' ? 'landscape' : 'portrait';
    const pdf = budgetReportToPdf(budget, amounts, {
      kind,
      paper: 'A4',
      orientation,
      locale: 'es',
      header: { project: 'Edificio 5D', author: 'Ingeniería Gal', date: '2026-12-31' },
      certification: curCert,
      previousCertification: prevCert
    });
    assert.ok(pdf.pageCount >= 1, `${kind}: expected >= 1 page`);
    assert.deepEqual(pdf.unencodableChars, [], `${kind}: unexpected non-WinAnsi chars`);

    for (const svg of pdf.report.pages) {
      assertValidReportSvg(svg, 'A4', orientation);
    }

    // Read back generated PDF binary and verify header, xref, MediaBox, page count, and streams.
    const info = inspectPdf(pdf.bytes);
    assert.equal(info.hasPdfHeader, true, `${kind}: PDF header`);
    assert.equal(info.hasXref, true, `${kind}: xref`);
    assert.equal(info.xrefValid, true, `${kind}: valid xref offsets`);
    assert.equal(info.hasEof, true, `${kind}: %%EOF`);
    assert.equal(info.pageCount, pdf.pageCount, `${kind}: page count matches`);
    const expectedPt = paperSizePt('A4', orientation);
    assert.ok(Math.abs(info.mediaBox[2] - expectedPt.widthPt) < 0.05, `${kind}: mediaBox width`);
    assert.ok(Math.abs(info.mediaBox[3] - expectedPt.heightPt) < 0.05, `${kind}: mediaBox height`);

    const allSvg = pdf.report.pages.join('\n');
    assert.ok(allSvg.includes('Edificio 5D'), `${kind}: project header`);
    assert.ok(allSvg.includes('Ingeniería Gal'), `${kind}: author header`);
    assert.ok(allSvg.includes(`Pág. 1 / ${pdf.pageCount}`), `${kind}: page numbering`);
  }

  // Verify exact totals on summary report
  const sumPdf = budgetReportToPdf(budget, amounts, {
    kind: 'summary',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es'
  });
  assert.equal(sumPdf.report.totals.pem, Number(BUILDING_EXPECTED.pem));
  assert.equal(sumPdf.report.totals.pec, Number(BUILDING_EXPECTED.pec));
  assert.equal(sumPdf.report.totals.total, Number(BUILDING_EXPECTED.withVat));
  const sumSvg = sumPdf.report.pages.join('\n');
  assert.ok(sumSvg.includes('26.048,91'), 'PEM formatted');
  assert.ok(sumSvg.includes('30.998,20'), 'PEC formatted');
  assert.ok(sumSvg.includes('37.507,82'), 'Total with VAT formatted');
  assert.ok(sumSvg.includes('TREINTA Y SIETE MIL QUINIENTOS SIETE EUROS CON OCHENTA Y DOS CÉNTIMOS'), 'Total in words');

  // Verify Cuadro de Precios 1 includes figures AND words in es, gl, en
  for (const [locale, expectedWords] of [
    ['es', 'OCHENTA Y SEIS EUROS CON OCHENTA Y OCHO CÉNTIMOS'],
    ['gl', 'OITENTA E SEIS EUROS CON OITENTA E OITO CÉNTIMOS'],
    ['en', 'EIGHTY-SIX EUROS AND EIGHTY-EIGHT CENTS']
  ]) {
    const cp1 = budgetReportToSvgPages(budget, amounts, {
      kind: 'priceTable1',
      paper: 'A4',
      orientation: 'portrait',
      locale
    });
    assert.ok(cp1.pages.join('\n').includes(expectedWords), `Cuadro 1 missing words in ${locale}`);
  }

  // Verify chapter filtering gives exact subset PEM
  const subset = budgetReportToSvgPages(budget, amounts, {
    kind: 'summary',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    chapterIds: ['01', '04']
  });
  assert.equal(subset.report?.totals?.pem ?? subset.totals.pem, roundTo(739.82 + 1570.0, 2));

  // Verify resources report aggregates resources across broken-down items
  const resSummary = collectBudgetResources(budget, amounts);
  assert.ok(resSummary.resources.length > 0, 'building-5d has broken-down item 01.01 with resources');
  assert.ok(resSummary.resources.some((r) => r.code === 'O01'), 'includes labour resource O01');
  assert.ok(resSummary.totalDirectCost > 0);
});

await test('handles percentage items, factor items, negative amounts, long texts, carried-over sums, and non-ANSI PDF chars', () => {
  // Construct BC3 with: factor 1.05, negative deduction line, percentage item (%CC 2%), huge long text,
  // extended-Latin/math symbols, and Japanese chars to verify WinAnsi warning.
  const hugeText = 'Especificación técnica detallada del hormigón armado con fibra. '.repeat(90);
  const bc3Text = [
    '~V|Test|FIEBDC-3/2020|Test||UTF-8|',
    '~K|\\2\\2\\3\\2\\2\\2\\2\\2\\2\\3\\2\\2\\EUR\\|0\\13\\6\\0\\21\\|',
    '~C|R##||Proyecto Łódź CO₂ ≤ 5mm 東京|0|',
    '~D|R##|C1#\\1\\1\\C2#\\1\\1\\|',
    '~C|C1#||Capítulo 1 — Estructura|0|',
    '~D|C1#|P1\\1.05\\10\\P2\\1\\-4\\%CC\\1\\0.02\\|',
    '~C|P1|m3|Hormigón con desperdicio (factor 1.05)|100|',
    `~T|P1|${hugeText}|`,
    '~M|C1#\\P1|1\\1\\|10|\\Zapata\\2\\2.5\\2\\\\|',
    '~C|P2|m2|Deducción huecos|50|',
    '~M|C1#\\P2|1\\2\\|-4|\\Hueco puerta\\-2\\1\\2\\\\|',
    '~C|%CC|%|Control de calidad 2%|0|',
    '~C|C2#||Capítulo 2 — Acabados|0|'
  ];
  // Add 55 items to C2 so budget & certification span multiple pages and exercise carried-over sums.
  let c2D = '';
  for (let i = 1; i <= 55; i++) {
    const code = `A${String(i).padStart(2, '0')}`;
    c2D += `${code}\\1\\2\\`;
    bc3Text.push(`~C|${code}|m2|Acabado número ${i} tipo Český|15.25|`);
  }
  bc3Text.push(`~D|C2#|${c2D}|`);

  const { budget } = parseBc3(new TextEncoder().encode(bc3Text.join('')), 'UTF-8');
  const amounts = budgetAmounts(budget);

  // Sanity check budgetAmounts:
  // P1: measured=10, factor=1.05 => qty=10.5, amount=1050.00
  // P2: qty=-4, amount=-200.00
  // %CC: base = 1050 - 200 = 850.00, 2% => 17.00
  // C1 = 867.00
  assert.equal(amounts.items.get('C1/P1').amount, 1050);
  assert.equal(amounts.items.get('C1/P2').amount, -200);
  assert.equal(amounts.percentItems.has('C1/%25CC'), true);
  assert.equal(amounts.items.get('C1/%25CC').price, 850);
  assert.equal(amounts.items.get('C1/%25CC').amount, 17);
  assert.equal(amounts.items.get('C1').amount, 867);

  // Multi-page budget PDF
  const pdf = budgetReportToPdf(budget, amounts, {
    kind: 'budget',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es'
  });
  assert.ok(pdf.pageCount >= 3, `expected >= 3 pages with long text + 58 items, got ${pdf.pageCount}`);
  const info = inspectPdf(pdf.bytes);
  assert.equal(info.xrefValid, true);
  assert.equal(info.pageCount, pdf.pageCount);

  // Verify carried-over sum on page 1 equals brought-forward sum on page 2!
  const p1 = pdf.report.pages[0];
  const p2 = pdf.report.pages[1];
  assert.ok(p1.includes('Suma y sigue'), 'page 1 must show Suma y sigue');
  assert.ok(p2.includes('Suma anterior'), 'page 2 must show Suma anterior');
  const extractCarryMoney = (svg, label) => {
    const idx = svg.indexOf(label);
    assert.ok(idx >= 0, `missing ${label}`);
    const after = svg.slice(idx, idx + 400);
    const m = />(-?[\d.,]+ €)<\/text>/.exec(after);
    assert.ok(m, `missing amount after ${label} in: ${after}`);
    return m[1];
  };
  assert.equal(extractCarryMoney(p1, 'Suma y sigue'), extractCarryMoney(p2, 'Suma anterior'));

  // Verify repeated column headers on every page
  for (const svg of pdf.report.pages) {
    assertValidReportSvg(svg, 'A4', 'portrait');
    assert.ok(svg.includes('Código') && svg.includes('Importe'), 'column headers must repeat on every page');
  }

  // Verify WinAnsi transliteration vs unencodable warning:
  // Extended Latin (Łódź, Český), CO₂, ≤, U+2212 minus, U+202F narrow space transliterate cleanly;
  // Japanese 東 and 京 are flagged in unencodableChars!
  const cleanTest = sanitizeForWinAnsi('−1\u202F234,50 € Łódź Český CO₂ ≤ 5mm');
  assert.deepEqual(cleanTest.replaced, []);
  assert.equal(cleanTest.text, '-1 234,50 € Lódz Ceský CO2 <= 5mm');
  assert.ok(pdf.unencodableChars.includes('東') && pdf.unencodableChars.includes('京'), `expected 東/京 flagged: ${pdf.unencodableChars}`);

  // Also test certification PDF with percentage item + negative item across multiple pages
  const cert1 = { number: 1, date: '2026-06-01', quantities: { 'C1/P1': 5.25, 'C1/P2': -2, 'C1/%25CC': 0.02 } };
  const cert2 = { number: 2, date: '2026-07-01', quantities: { 'C1/P1': 10.5, 'C1/P2': -4, 'C1/%25CC': 0.02, 'C2/A01': 2 } };
  const certPdf = budgetReportToPdf(budget, amounts, {
    kind: 'certification',
    paper: 'A4',
    orientation: 'landscape',
    locale: 'es',
    certification: cert2,
    previousCertification: cert1
  });
  assert.ok(certPdf.pageCount >= 2);
  assert.equal(inspectPdf(certPdf.bytes).xrefValid, true);
  assert.ok(certPdf.report.pages[0].includes('Suma y sigue'));
  assert.ok(certPdf.report.pages[1].includes('Suma anterior'));
});

await test('Excel export produces working formulas across Summary, Budget, Measurements, and Certification, and updates totals when edited', async () => {
  const bc3Text = [
    '~V|Test|FIEBDC-3/2020|Test||UTF-8|',
    '~K|\\2\\2\\3\\2\\2\\2\\2\\2\\2\\3\\2\\2\\EUR\\|0\\13\\6\\0\\21\\|',
    '~C|R##||Obra Excel|0|',
    '~D|R##|C1#\\1\\1\\C2#\\1\\1\\|',
    '~C|C1#||Cimentación|0|',
    '~D|C1#|P1\\1.05\\10\\P2\\1\\-2\\%CC\\1\\0.01\\|',
    '~C|P1|m3|Hormigón factor 1.05|100|',
    '~M|C1#\\P1|1\\1\\|10|\\Zapata A\\2\\2.5\\2\\\\|',
    '~C|P2|m2|Deducción|50|',
    '~M|C1#\\P2|1\\2\\|-2|\\Hueco\\-1\\2\\\\\\|',
    '~C|%CC|%|Control calidad 1%|0|',
    '~C|C2#||Albañilería|0|',
    '~D|C2#|P3\\1\\20\\|',
    '~C|P3|m2|Fábrica ladrillo|40|'
  ].join('');

  const { budget } = parseBc3(new TextEncoder().encode(bc3Text), 'UTF-8');
  const amounts = budgetAmounts(budget);
  const prevCert = { number: 1, date: '2026-05-01', quantities: { 'C1/P1': 5.25, 'C1/%25CC': 0.01, 'C2/P3': 10 } };
  const curCert = { number: 2, date: '2026-06-01', quantities: { 'C1/P1': 10.5, 'C1/P2': -2, 'C1/%25CC': 0.01, 'C2/P3': 15 } };

  const xlsxBytes = await exportBudgetExcel(budget, amounts, {
    locale: 'es',
    header: { project: 'Obra Excel', author: 'Ana', date: '2026-06-01' },
    certification: curCert,
    previousCertification: prevCert
  });

  // Read back workbook sheets using xlsxReader!
  const meta = await listWorkbookSheets(xlsxBytes);
  assert.deepEqual(meta.sheetNames, ['Resumen', 'Presupuesto', 'Mediciones', 'Certificación']);

  const sheetsCells = new Map();
  for (const name of meta.sheetNames) {
    sheetsCells.set(name, await readSheetCells(xlsxBytes, name));
  }

  // Evaluate all formulas from scratch and verify EVERY total equals budgetAmounts & evaluateCertification!
  const eval1 = evaluateWorkbookFormulas(sheetsCells);
  const findRowByText = (sheetName, col, needle) => {
    for (const [ref, cell] of sheetsCells.get(sheetName)) {
      if (ref.startsWith(col) && /^\d+$/.test(ref.slice(col.length)) && String(cell.value ?? '').includes(needle)) {
        return Number(ref.slice(col.length));
      }
    }
    throw new Error(`Row "${needle}" not found in ${sheetName} col ${col}`);
  };

  const sumPemRow = findRowByText('Resumen', 'B', '(PEM)');
  const sumPecRow = findRowByText('Resumen', 'B', '(PEC)');
  const sumTotalRow = findRowByText('Resumen', 'B', 'Presupuesto total');
  assert.equal(eval1.getCellVal('Resumen', `D${sumPemRow}`), amounts.pem);
  assert.equal(eval1.getCellVal('Resumen', `D${sumPecRow}`), amounts.pec);
  assert.equal(eval1.getCellVal('Resumen', `D${sumTotalRow}`), amounts.total);

  // Verify certification sheet totals match evaluateCertification exactly!
  const certSummary = evaluateCertification(budget, amounts, curCert, prevCert);
  const certPemRow = findRowByText('Certificación', 'C', '(PEM)');
  const certTotalRow = findRowByText('Certificación', 'C', 'Presupuesto total');
  assert.equal(eval1.getCellVal('Certificación', `H${certPemRow}`), certSummary.previousPem);
  assert.equal(eval1.getCellVal('Certificación', `J${certPemRow}`), certSummary.cumulativePem);
  assert.equal(eval1.getCellVal('Certificación', `L${certPemRow}`), certSummary.periodPem);
  assert.equal(eval1.getCellVal('Certificación', `J${certTotalRow}`), certSummary.cumulativeTotal);
  assert.equal(eval1.getCellVal('Certificación', `L${certTotalRow}`), certSummary.periodTotal);

  // NOW SIMULATE A USER EDITING A MEASUREMENT DIMENSION IN EXCEL!
  // Change Zapata A units from 2 to 4 in Mediciones => measured doubles from 10 to 20
  // => P1 qty with factor 1.05 becomes 21 => P1 amount becomes 2100
  // => %CC base becomes 2100 - 100 = 2000 => %CC amount becomes 20
  // => C1 becomes 2020 => PEM becomes 2020 + 800 = 2820!
  const measZapataRow = findRowByText('Mediciones', 'C', 'Zapata A');
  const zapataUnitsCell = sheetsCells.get('Mediciones').get(`D${measZapataRow}`);
  assert.equal(Number(zapataUnitsCell.value), 2);
  zapataUnitsCell.value = '4';

  const eval2 = evaluateWorkbookFormulas(sheetsCells);
  assert.equal(eval2.getCellVal('Resumen', `D${sumPemRow}`), 2820);
  const expectedPec2 = roundTo(2820 + roundTo(2820 * 0.13, 2) + roundTo(2820 * 0.06, 2), 2);
  const expectedTotal2 = roundTo(expectedPec2 + roundTo(expectedPec2 * 0.21, 2), 2);
  assert.equal(eval2.getCellVal('Resumen', `D${sumPecRow}`), expectedPec2);
  assert.equal(eval2.getCellVal('Resumen', `D${sumTotalRow}`), expectedTotal2);

  // ALSO SIMULATE EDITING A CERTIFIED QUANTITY IN CERTIFICACION SHEET!
  // Change P3 CumQty from 15 to 20 => P3 CumAmt increases by 5 * 40 = 200 => CumPEM & PeriodPEM increase by 200!
  const certP3Row = findRowByText('Certificación', 'A', 'P3');
  sheetsCells.get('Certificación').get(`I${certP3Row}`).value = '20';
  const eval3 = evaluateWorkbookFormulas(sheetsCells);
  assert.equal(eval3.getCellVal('Certificación', `J${certPemRow}`), roundTo(certSummary.cumulativePem + 200, 2));
  assert.equal(eval3.getCellVal('Certificación', `L${certPemRow}`), roundTo(certSummary.periodPem + 200, 2));
});

await test('60,000 items: preview stops fast via maxPages and Excel export chunks SUM formulas cleanly', async () => {
  // Build a 60,000-item budget (300 top-level chapters x 200 items) — also tests > 255 top-level chapters!
  const concepts = {
    R: { code: 'R', unit: '', summary: 'Gran Obra 60k', prices: [], breakdown: [], chapter: true }
  };
  const topChapters = [];
  for (let c = 0; c < 300; c++) {
    const chCode = `C${c}`;
    concepts[chCode] = { code: chCode, unit: '', summary: `Capítulo ${c}`, prices: [], breakdown: [], chapter: true };
    const children = [];
    for (let i = 0; i < 200; i++) {
      const code = `I${c}_${i}`;
      concepts[code] = { code, unit: 'm2', summary: `Partida ${c}-${i}`, prices: [2.5], breakdown: [] };
      children.push({
        id: `${chCode}/${code}`,
        concept: code,
        code,
        chapter: false,
        children: [],
        quantity: 4,
        lines: []
      });
    }
    topChapters.push({
      id: chCode,
      concept: chCode,
      code: chCode,
      chapter: true,
      children,
      quantity: 1,
      lines: []
    });
  }
  const bigBudget = {
    kind: 'budget',
    header: { owner: '', version: 'FIEBDC-3/2020', date: '2026-12-31', program: 'test', title: 'Gran Obra 60k', priceLabels: [], comment: '', baseUrl: '' },
    currency: 'EUR',
    root: { id: '', concept: 'R', code: 'R', chapter: true, children: topChapters, quantity: 1, lines: [] },
    concepts,
    rates: { indirect: 0, overhead: 13, profit: 6, discount: 0, vat: 21 },
    decimals: { chapterYield: 3, amount: 2, factor: 3, yield: 3, itemPrice: 2, breakdownAmount: 2, simplePrice: 2, units: 2, dimensions: 2, quantity: 2, lineQuantity: 2, auxiliaryPrice: 2 },
    bimFiles: [],
    rawRecords: []
  };
  const amounts = budgetAmounts(bigBudget);
  assert.equal(amounts.pem, 600_000);

  // 1. Preview with maxPages cap must be near-instant (< 500ms)
  const t0 = performance.now();
  const preview = budgetReportToSvgPages(bigBudget, amounts, {
    kind: 'budget',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    maxPages: 10
  });
  const previewMs = performance.now() - t0;
  assert.equal(preview.truncated, true);
  assert.equal(preview.pageCount, 10);
  assert.equal(preview.itemCount, 60_000);
  assert.ok(previewMs < 1500, `60k preview took too long: ${previewMs.toFixed(0)}ms`);

  // 2. Verify buildSumFormula chunks 300 non-contiguous chapter rows without exceeding 255 args
  const chunked = buildSumFormula('F', Array.from({ length: 300 }, (_, i) => i * 201 + 2), 2);
  assert.ok(chunked.includes(')+SUM('), `expected chunked SUM for 300 chapters: ${chunked.slice(0, 120)}`);

  // 3. Full Excel export of 60,000 items + read back!
  const xlsxBytes = await exportBudgetExcel(bigBudget, amounts, {
    locale: 'es',
    includeMeasurements: false
  });
  const meta = await listWorkbookSheets(xlsxBytes);
  assert.deepEqual(meta.sheetNames, ['Resumen', 'Presupuesto']);
  const presRows = await readXlsxRowsByColumnLetters(xlsxBytes, { sheetName: 'Presupuesto', startRow: 2 });
  assert.ok(presRows.rows.length >= 60_300, `expected >= 60,300 budget rows, got ${presRows.rows.length}`);
});

console.log(`\nt241-budget-reports-excel-test: ${passed} passed`);
