// Writes src/domain/cost/priceIndices.ts with the monthly indices of materials that the INE publishes (table 8381).
// They come out every three months: run it before a release. Run: node scripts/update-price-indices.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const URL_CSV = 'https://www.ine.es/jaxiT3/files/t/es/csv_bdsc/8381.csv';
const SYMBOLS = {
  Aluminio: 'A', 'Materiales bituminosos': 'B', Cemento: 'C', Energía: 'E', 'Focos y luminarias': 'F', 'Materiales cerámicos': 'L', Madera: 'M', Plantas: 'O',
  'Productos plásticos': 'P', 'Productos químicos': 'Q', 'Áridos y rocas': 'R', 'Materiales siderúrgicos': 'S', 'Materiales electrónicos': 'T', Cobre: 'U', Vidrio: 'V', 'Materiales explosivos': 'X'
};

/** The INE writes some of them without their accents. */
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
const BY_NAME = Object.fromEntries(Object.entries(SYMBOLS).map(([name, symbol]) => [plain(name), symbol]));

const res = await fetch(URL_CSV);
if (!res.ok) throw new Error(`INE: ${res.status}`);
const rows = (await res.text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/).slice(1).map((line) => line.split(';'));
const series = {};
for (const [name, period, value] of rows) {
  const symbol = BY_NAME[plain(name)];
  const at = /^(\d{4})M(\d{2})$/.exec(period);
  const number = Number(value.replace(',', '.'));
  if (!symbol || !at || value === '' || !(number > 0)) throw new Error(`Not expected: ${name};${period};${value}`);
  (series[symbol] ??= {})[`${at[1]}-${at[2]}`] = number;
}
const months = Object.keys(series.A).sort();
const whole = [];
for (let [y, m] = months[0].split('-').map(Number); whole.at(-1) !== months.at(-1); m === 12 ? (y++, (m = 1)) : m++) whole.push(`${y}-${String(m).padStart(2, '0')}`);
for (const symbol of Object.values(SYMBOLS)) if (Object.keys(series[symbol] ?? {}).length !== whole.length || !whole.every((m) => series[symbol][m])) throw new Error(`${symbol} has not every month`);

const out = `// Written by scripts/update-price-indices.mjs: do not change it by hand.
// Source: INE, www.ine.es, "Índices de precios de materiales generales", table 8381. December 2011 is 100.
export const FIRST_INDEX = '${whole[0]}';
export const LAST_INDEX = '${whole.at(-1)}';
/** By the letter of each material, one for each month from the first. */
export const INDEX_SERIES = {
${Object.values(SYMBOLS).sort().map((s) => `  ${s}: '${whole.map((m) => series[s][m]).join(' ')}'`).join(',\n')}
} as const;
`;
writeFileSync(fileURLToPath(new URL('../src/domain/cost/priceIndices.ts', import.meta.url)), out);
console.log(`${whole.length} months, ${whole[0]} to ${whole.at(-1)}`);
