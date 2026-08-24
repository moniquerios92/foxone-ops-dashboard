// Offline test for Code.gs. Stubs the Apps Script services, feeds the parser
// the real workbook contents (rebuilt from data/sheet-export.md, with merged
// banner rows collapsed the way a live sheet returns them), and diffs the
// result field by field against the Python build in data/operators.json.
//
//   node apps-script/parser-test.js
//
// Expected output ends with "identical to the Python build".
const fs = require('fs');

// --- rebuild the per-tab grids from the markdown export -------------------
const lines = fs.readFileSync(__dirname + '/../data/sheet-export.md', 'utf8').split('\n');
const tables = []; let cur = [];
for (const line of lines) {
  const s = line.trim();
  if (!s.startsWith('|')) { if (cur.length) { tables.push(cur); cur = []; } continue; }
  const cells = s.replace(/^\||\|$/g, '').split('|').map(c => c.trim().replace(/\\(.)/g, '$1'));
  if (cells.every(c => c === '' || c === ':-:')) continue;
  cur.push(cells);
}
if (cur.length) tables.push(cur);

// A real sheet returns the value only in a merged range's top-left cell, while
// the export repeats it across the range. Banner rows -- "CURRENT SKILLS", the
// "[merged] ..." headers -- are the merged ones, so collapse exactly those and
// leave ordinary repeated values (two YES, two ON) alone.
const MERGED = /\[merged\]|^CURRENT SKILLS$/;
const collapse = row => {
  const out = row.slice();
  let seen = false;
  for (let j = 1; j < out.length; j++) {
    if (out[j] === '' || !MERGED.test(out[j])) continue;
    if (seen) out[j] = ''; else seen = true;
  }
  return out;
};
const grids = tables.map(t => t.map(collapse));

// --- Apps Script stubs -----------------------------------------------------
global.SpreadsheetApp = {
  getActive: () => ({
    getName: () => 'Skills Matrix',
    getSheets: () => grids.map((g, i) => ({
      getName: () => 'Tab ' + (i + 1),
      getDataRange: () => ({ getValues: () => g.map(r => r.slice()) })
    }))
  })
};
global.CacheService = { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) };
global.Utilities = { formatDate: d => String(d) };
global.Session = { getScriptTimeZone: () => 'UTC' };
global.HtmlService = {}; global.ContentService = {};

let src = fs.readFileSync(__dirname + '/Code.gs', 'utf8');
src += '\nmodule.exports = { parseWorkbook, ratio, normalize };\n';
const tmp = require('os').tmpdir() + '/code.compiled.js';
fs.writeFileSync(tmp, src);
const gs = require(tmp);

const got = gs.parseWorkbook();
const want = JSON.parse(fs.readFileSync(__dirname + '/../data/operators.json', 'utf8'));

console.log('tabs read:', JSON.stringify(got.diagnostics.tabs.map(t => t.readAs)));
console.log('unread tabs:', got.diagnostics.unread.length, got.diagnostics.unread.join(', ') || '(none)');
console.log('errors:', JSON.stringify(got.diagnostics.errors));
console.log('people: got', got.people.length, 'want', want.people.length);
console.log('skills: got', got.skillCatalog['Operator services'].length, '/', got.skillCatalog['Supervisor services'].length,
            ' want', want.skillCatalog['Operator services'].length, '/', want.skillCatalog['Supervisor services'].length);
console.log('shifts: got', Object.keys(got.shifts).length, 'want', Object.keys(want.shifts).length);
console.log('unmatched: got', got.unmatched.length, 'want', want.unmatched.length);

// per-person diff
const byId = new Map(want.people.map(p => [p.id, p]));
let diffs = 0;
for (const p of got.people) {
  const w = byId.get(p.id);
  if (!w) { console.log('  EXTRA person:', p.name); diffs++; continue; }
  const keys = ['role','meetingDate','trainingDay'];
  for (const k of keys) if (p[k] !== w[k]) { console.log(`  ${p.name}.${k}: ${p[k]} != ${w[k]}`); diffs++; }
  const cmp = (a,b,label) => { if (JSON.stringify(a)!==JSON.stringify(b)) { console.log(`  ${p.name}.${label}:`, JSON.stringify(a).slice(0,120), '!=', JSON.stringify(b).slice(0,120)); diffs++; } };
  cmp(p.stats, w.stats, 'stats');
  cmp(p.softSkills, w.softSkills, 'softSkills');
  cmp(p.clearedShifts, w.clearedShifts, 'clearedShifts');
  cmp(p.eligibleRoles, w.eligibleRoles, 'eligibleRoles');
  cmp(p.schedule, w.schedule, 'schedule');
  cmp(p.shiftPreference, w.shiftPreference, 'shiftPreference');
  cmp(p.notes, w.notes, 'notes');
  cmp(p.trainingModules, w.trainingModules, 'trainingModules');
  cmp(p.skills, w.skills, 'skills');
  if (diffs > 25) { console.log('  ...stopping'); break; }
}
for (const w of want.people) if (!got.people.find(p => p.id === w.id)) { console.log('  MISSING person:', w.name); }
console.log(diffs ? `\n${diffs} field diffs` : '\nidentical to the Python build');

process.exit(diffs ? 1 : 0);
