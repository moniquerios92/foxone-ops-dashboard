/**
 * Operator Skills Portal -- Google Apps Script web app.
 *
 * Serves the portal straight from the skills workbook, so it always reflects
 * what the sheet says right now. No export, no build step.
 *
 * Tabs are identified by their contents, not their names, so renaming a tab
 * or reordering the workbook does not break the portal. Open the web app with
 * ?debug=1 to see which tab each parser claimed and which tabs went unread.
 */

// Leave blank when the script is bound to the workbook (Extensions > Apps Script).
// Set it to the spreadsheet id for a standalone script.
var SHEET_ID = '';

var CACHE_MINUTES = 10;      // 0 disables caching
var CACHE_CHUNK = 90 * 1024; // CacheService caps a single value at 100KB

var STATUS_MAP = {
  'signed-off-updated skills': 'signed-off-updated',
  'signed-off': 'signed-off',
  'training in progress-shadow': 'shadowing',
  'training in progress- driving': 'driving',
  'check with op': 'check-with-op',
  'n/a': 'not-applicable',
  '': 'not-started'
};

var SHEET_URL = 'https://docs.google.com/spreadsheets/d/' +
  '1hUlLPUQIUezd34DTgI0W1kiXNavQSyRdKX0H-rdoHwg/edit?usp=sharing';

/* ------------------------------------------------------------------ entry */

function doGet(e) {
  if (e && e.parameter && e.parameter.debug) {
    return ContentService
      .createTextOutput(JSON.stringify(buildData(true).diagnostics, null, 2))
      .setMimeType(ContentService.MimeType.JSON);
  }
  var payload = JSON.stringify(buildData()).replace(/<\//g, '<\\/');
  var page = HtmlService.createHtmlOutputFromFile('Index')
    .getContent()
    .replace('/*__DATA__*/null', payload);
  return HtmlService.createHtmlOutput(page)
    .setTitle('Operator Skills Portal')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Menu item inside the workbook, so people can jump to the portal. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Skills Portal')
    .addItem('Clear cached data', 'clearCache')
    .addToUi();
}

function clearCache() {
  var cache = CacheService.getScriptCache();
  var manifest = cache.get('portal-chunks');
  if (manifest) {
    for (var i = 0; i < Number(manifest); i++) cache.remove('portal-' + i);
    cache.remove('portal-chunks');
  }
}

/* ------------------------------------------------------------------ cache */

function buildData(skipCache) {
  var cache = CACHE_MINUTES > 0 ? CacheService.getScriptCache() : null;
  if (cache && !skipCache) {
    var count = cache.get('portal-chunks');
    if (count) {
      var parts = [], ok = true;
      for (var i = 0; i < Number(count); i++) {
        var part = cache.get('portal-' + i);
        if (part === null) { ok = false; break; }
        parts.push(part);
      }
      if (ok) {
        try { return JSON.parse(parts.join('')); } catch (err) { /* rebuild */ }
      }
    }
  }

  var data = parseWorkbook();

  if (cache && !skipCache) {
    var text = JSON.stringify(data), chunks = [];
    for (var j = 0; j < text.length; j += CACHE_CHUNK) chunks.push(text.substr(j, CACHE_CHUNK));
    var seconds = CACHE_MINUTES * 60;
    for (var k = 0; k < chunks.length; k++) cache.put('portal-' + k, chunks[k], seconds);
    cache.put('portal-chunks', String(chunks.length), seconds);
  }
  return data;
}

/* ----------------------------------------------------------- name merging */

var NICKNAMES = {
  nick: 'nicholas', matt: 'matthew', mike: 'michael', zach: 'zachary',
  chris: 'christopher', alex: 'alexander', kathy: 'kathleen', greg: 'gregory'
};

function normalize(name) {
  return String(name == null ? '' : name)
    .toLowerCase()
    .replace(/[^a-z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalFirst(token) {
  return NICKNAMES[token] || token;
}

/** Ratcliff-style similarity: twice the longest common subsequence over the total length. */
function ratio(a, b) {
  if (!a.length || !b.length) return 0;
  var prev = new Array(b.length + 1).fill(0), cur;
  for (var i = 1; i <= a.length; i++) {
    cur = new Array(b.length + 1).fill(0);
    for (var j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return 2 * prev[b.length] / (a.length + b.length);
}

function Roster() {
  this.people = {};
  this.order = [];
  this.aliases = {};
  this.unmatched = [];
}

Roster.prototype.parts = function (norm) {
  var toks = norm.split(' ');
  return toks.length > 1 ? [toks[0], toks[toks.length - 1]] : [norm, norm];
};

Roster.prototype.similar = function (norm) {
  var p = this.parts(norm), first = p[0], last = p[1];
  var cfirst = canonicalFirst(first);
  var tokens = norm.split(' ');
  for (var other in this.aliases) {
    var op = this.parts(other), ofirst = op[0], olast = op[1];
    var cofirst = canonicalFirst(ofirst);
    var firstOk = cofirst === cfirst || cofirst.indexOf(cfirst) === 0 ||
      cfirst.indexOf(cofirst) === 0 || ratio(cofirst, cfirst) >= 0.85;
    var lastOk = olast === last || olast.indexOf(last) === 0 ||
      last.indexOf(olast) === 0 || ratio(olast, last) >= 0.8;
    // Never merge on a fuzzy first name alone -- the last name must agree exactly.
    if (firstOk && lastOk && (cofirst === cfirst || olast === last)) return this.aliases[other];
    if (olast === last && subset(other.split(' '), tokens)) return this.aliases[other];
    if (ofirst === first && ratio(other, norm) >= 0.9) return this.aliases[other];
  }
  return null;
};

function subset(a, b) {
  var inA = a.every(function (t) { return b.indexOf(t) !== -1; });
  var inB = b.every(function (t) { return a.indexOf(t) !== -1; });
  return inA || inB;
}

Roster.prototype.get = function (raw, create, source) {
  raw = String(raw == null ? '' : raw).trim();
  var norm = normalize(raw);
  if (!norm) return null;
  var key = this.aliases[norm] || this.similar(norm);
  if (!key) {
    if (create === false) {
      this.unmatched.push({ name: raw, source: source || '' });
      return null;
    }
    key = norm;
    this.people[key] = {
      id: norm.replace(/\s+/g, '-'),
      name: raw,
      spellings: [],
      role: 'Operator',
      skills: [],
      softSkills: [],
      softAssessed: false,
      clearedShifts: [],
      eligibleRoles: [],
      trainingModules: [],
      shiftPreference: [],
      schedule: {},
      notes: [],
      meetingDate: '',
      trainingDay: '',
      pto: {}
    };
    this.order.push(key);
  }
  this.aliases[norm] = key;
  var rec = this.people[key];
  if (raw !== rec.name && rec.spellings.indexOf(raw) === -1) rec.spellings.push(raw);
  return rec;
};

/* --------------------------------------------------------------- workbook */

function cell(row, i) {
  var v = i < row.length ? row[i] : '';
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), 'MM/dd');
  }
  return String(v == null ? '' : v).trim();
}

function rowOf(grid, i) {
  return (grid[i] || []).map(function (_, j) { return cell(grid[i], j); });
}

function gridOf(sheet) {
  var values = sheet.getDataRange().getValues();
  return values.map(function (row) {
    return row.map(function (_, j) { return cell(row, j); });
  });
}

function blank(row) {
  return row.every(function (c) { return c === ''; });
}

function firstRowWhere(grid, limit, test) {
  for (var i = 0; i < Math.min(grid.length, limit); i++) {
    if (test(grid[i], i)) return i;
  }
  return -1;
}

function has(row, value) {
  return row.indexOf(value) !== -1;
}

function normStatus(raw) {
  var key = String(raw || '').toLowerCase().trim();
  if (STATUS_MAP.hasOwnProperty(key)) return STATUS_MAP[key];
  return key.indexOf('signed') !== -1 ? 'signed-off' : 'not-started';
}

/* ---------------------------------------------------------------- parsers */

/** Names across the top, services down the side, a status in every cell. */
function parseSkillMatrix(grid, roster, role, category) {
  var h = firstRowWhere(grid, 6, function (r) {
    return r[0] === '' && r.slice(1).some(function (c) { return c !== ''; });
  });
  if (h === -1) return [];
  var names = grid[h];
  var skills = [], notesRow = null;

  for (var i = h + 2; i < grid.length; i++) {
    var row = grid[i];
    if (notesRow) { notesRow = row; break; }
    if (row[0] === '' && row.slice(1).some(function (c) { return c.toUpperCase() === 'NOTES'; })) {
      notesRow = row;
      continue;
    }
    if (row[0] !== '') skills.push(row);
  }

  for (var col = 1; col < names.length; col++) {
    if (!names[col]) continue;
    var person = roster.get(names[col]);
    person.role = role;
    for (var s = 0; s < skills.length; s++) {
      var raw = cell(skills[s], col);
      person.skills.push({
        skill: skills[s][0],
        category: category,
        status: normStatus(raw),
        raw: raw || '—'
      });
    }
    var note = notesRow ? cell(notesRow, col) : '';
    if (note && note.toUpperCase() !== 'NOTES') person.notes.push(note);
  }
  return skills.map(function (r) { return r[0]; });
}

function parseSoftSkills(grid, roster) {
  var h = firstRowWhere(grid, 6, function (r) {
    return r[0] === '' && r.slice(1).some(function (c) { return c !== ''; });
  });
  if (h === -1) return [];
  var names = grid[h], rows = [];
  for (var i = h + 2; i < grid.length; i++) if (grid[i][0] !== '') rows.push(grid[i]);

  for (var col = 1; col < names.length; col++) {
    if (!names[col]) continue;
    var person = roster.get(names[col]);
    person.softAssessed = true;
    for (var r = 0; r < rows.length; r++) {
      if (cell(rows[r], col).toUpperCase() === 'X') person.softSkills.push(rows[r][0]);
    }
  }
  return rows.map(function (r) { return r[0]; });
}

/** Name | Level | Meeting Date, repeated across the row. */
function parseLevels(grid, roster) {
  var h = firstRowWhere(grid, 6, function (r) { return has(r, 'Name') && has(r, 'Level'); });
  if (h === -1) return;
  var starts = [];
  grid[h].forEach(function (c, i) { if (c === 'Name') starts.push(i); });

  for (var i = h + 1; i < grid.length; i++) {
    for (var s = 0; s < starts.length; s++) {
      var name = cell(grid[i], starts[s]);
      if (!name) continue;
      var person = roster.get(name);
      var level = cell(grid[i], starts[s] + 1);
      var meeting = cell(grid[i], starts[s] + 2);
      if (level) person.role = level;
      if (meeting) person.meetingDate = meeting;
    }
  }
}

function parsePto(grid, roster) {
  var h = firstRowWhere(grid, 6, function (r) { return r[0] === 'Operator' && has(r, 'Training Day'); });
  if (h === -1) return;
  for (var i = h + 1; i < grid.length; i++) {
    if (!grid[i][0]) continue;
    var person = roster.get(grid[i][0]);
    if (cell(grid[i], 1)) person.trainingDay = cell(grid[i], 1);
    if (cell(grid[i], 2) || cell(grid[i], 3) || cell(grid[i], 4)) {
      person.pto = { start: cell(grid[i], 2), end: cell(grid[i], 3), notes: cell(grid[i], 4) };
    }
  }
}

function parseEligibility(grid, roster) {
  var h = firstRowWhere(grid, 6, function (r) { return has(r, 'Distribution Sup'); });
  if (h === -1) return [];
  var roles = grid[h];
  for (var i = h + 1; i < grid.length; i++) {
    if (!grid[i][0]) continue;
    var person = roster.get(grid[i][0]);
    for (var c = 1; c < roles.length; c++) {
      if (roles[c] && cell(grid[i], c).toUpperCase() === 'YES') person.eligibleRoles.push(roles[c]);
    }
  }
  return roles.slice(1).filter(Boolean);
}

function parseShiftPreference(grid, roster) {
  var h = firstRowWhere(grid, 6, function (r) {
    return r[0] === 'Name' && has(r, 'Mornings') && has(r, 'Overnights');
  });
  if (h === -1) return;
  for (var i = h + 1; i < grid.length; i++) {
    if (!grid[i][0]) continue;
    var person = roster.get(grid[i][0]);
    for (var c = 1; c < grid[h].length; c++) {
      if (grid[h][c] && cell(grid[i], c).toUpperCase() === 'X') person.shiftPreference.push(grid[h][c]);
    }
  }
}

function parseSchedule(grid, roster) {
  var h = firstRowWhere(grid, 6, function (r) { return r[0] === 'Name' && has(r, 'Sunday'); });
  if (h === -1) return;
  for (var i = h + 1; i < grid.length; i++) {
    if (!grid[i][0]) continue;
    var person = roster.get(grid[i][0]);
    for (var c = 1; c < grid[h].length; c++) {
      var v = cell(grid[i], c);
      if (grid[h][c] && v) person.schedule[grid[h][c]] = v.toUpperCase();
    }
  }
}

/** Completion grids: a person per row, a module per column. */
function parseTraining(grid, roster, headerRow) {
  var modules = grid[headerRow];
  for (var i = headerRow + 1; i < grid.length; i++) {
    if (!grid[i][0]) continue;
    var person = roster.get(grid[i][0]);
    for (var c = 1; c < modules.length; c++) {
      var v = cell(grid[i], c);
      if (!modules[c] || !v) continue;
      if (modules[c].toUpperCase() === 'NOTES') person.notes.push(v);
      else person.trainingModules.push({ module: modules[c], status: v });
    }
  }
}

/** Shift/Network down the side, the people cleared for it across the row. */
function parseShiftClearances(grid, roster, shifts) {
  for (var i = 0; i < grid.length; i++) {
    var label = grid[i][0];
    if (!label || label === 'Shift/Network' || /skill requirement/i.test(label)) continue;
    var members = grid[i].slice(1).filter(function (c) {
      return c && !/skill requirement/i.test(c);
    });
    if (!members.length) continue;
    if (!shifts[label]) shifts[label] = [];
    for (var m = 0; m < members.length; m++) {
      var person = roster.get(members[m], false, 'Shift clearances → ' + label);
      if (person) {
        person.clearedShifts.push(label);
        shifts[label].push(person.id);
      }
    }
  }
}

function parsePositions(grid) {
  var h = firstRowWhere(grid, 6, function (r) { return r[0] === 'Network' && has(r, 'Position'); });
  if (h === -1) return [];
  var header = grid[h], out = [];
  for (var i = h + 1; i < grid.length; i++) {
    if (!grid[i][0]) continue;
    var rec = {};
    for (var c = 0; c < header.length; c++) if (header[c]) rec[header[c]] = cell(grid[i], c);
    out.push(rec);
  }
  return out;
}

function parseMilestones(grid) {
  var header = grid[0], tracks = {};
  for (var c = 0; c < header.length; c++) {
    if (!header[c]) continue;
    var items = [];
    for (var i = 1; i < grid.length; i++) {
      var v = cell(grid[i], c);
      if (v && v.indexOf('[merged]') === -1) items.push(v);
    }
    if (items.length) tracks[header[c]] = items;
  }
  return tracks;
}

/* ------------------------------------------------------------ orchestrate */

/** Which parser a tab belongs to, decided by what is actually in the cells. */
function classify(grid) {
  var head = grid.slice(0, 8);
  var colA = grid.slice(0, 40).map(function (r) { return r[0]; });
  var labels = grid.map(function (r) { return r[0]; });

  if (colA.indexOf('SOFT SKILLS') !== -1) return 'softSkills';
  if (colA.indexOf('SERVICES') !== -1) {
    return labels.indexOf('Ingest') !== -1 ? 'operatorSkills' : 'supervisorSkills';
  }
  if (colA.indexOf('Shift/Network') !== -1) return 'shiftClearances';
  if (head.some(function (r) { return has(r, 'Name') && has(r, 'Level'); })) return 'levels';
  if (head.some(function (r) { return r[0] === 'Operator' && has(r, 'Training Day'); })) return 'pto';
  if (head.some(function (r) { return has(r, 'Distribution Sup'); })) return 'eligibility';
  if (head.some(function (r) { return r[0] === 'Name' && has(r, 'Mornings'); })) return 'shiftPreference';
  if (head.some(function (r) { return r[0] === 'Name' && has(r, 'Sunday'); })) return 'schedule';
  if (head.some(function (r) { return r[0] === 'Network' && has(r, 'Position'); })) return 'positions';
  if (colA.length && /^milestones/i.test(colA[0] || '')) return 'milestones';

  var h = firstRowWhere(grid, 6, function (r) {
    return r[0] === '' && r.slice(1).filter(Boolean).length > 2;
  });
  if (h !== -1) {
    var row = grid[h];
    if (has(row, 'Teamwork') && has(row, 'Reliability')) return 'softTraining';
    if (has(row, 'Ingest') && has(row, 'EVS')) return 'operatorTraining';
    if (has(row, 'Cable') && has(row, 'FBC Sports')) return 'supervisorTraining';
  }
  return null;
}

function parseWorkbook() {
  var ss = SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActive();
  var roster = new Roster();
  var shifts = {};
  var opSkills = [], supSkills = [], softList = [], eligible = [];
  var positions = [], milestones = {};
  var diagnostics = { spreadsheet: ss.getName(), tabs: [], unread: [], errors: [] };

  var sheets = ss.getSheets();
  var grids = sheets.map(function (sheet) {
    return { name: sheet.getName(), grid: gridOf(sheet) };
  });

  // Sheets that create people must run before sheets that only look people up.
  var priority = {
    operatorSkills: 0, supervisorSkills: 0, softSkills: 1, levels: 2, pto: 3,
    eligibility: 3, shiftPreference: 3, schedule: 3, operatorTraining: 3,
    supervisorTraining: 3, softTraining: 3, positions: 4, milestones: 4,
    shiftClearances: 5
  };

  grids.forEach(function (item) { item.kind = classify(item.grid); });
  grids.sort(function (a, b) {
    var pa = a.kind in priority ? priority[a.kind] : 9;
    var pb = b.kind in priority ? priority[b.kind] : 9;
    return pa - pb;
  });

  grids.forEach(function (item) {
    if (!item.kind) {
      diagnostics.unread.push(item.name);
      return;
    }
    diagnostics.tabs.push({ tab: item.name, readAs: item.kind });
    try {
      switch (item.kind) {
        case 'operatorSkills':
          opSkills = parseSkillMatrix(item.grid, roster, 'Operator', 'Operator services'); break;
        case 'supervisorSkills':
          supSkills = parseSkillMatrix(item.grid, roster, 'Supervisor', 'Supervisor services'); break;
        case 'softSkills': softList = parseSoftSkills(item.grid, roster); break;
        case 'levels': parseLevels(item.grid, roster); break;
        case 'pto': parsePto(item.grid, roster); break;
        case 'eligibility': eligible = parseEligibility(item.grid, roster); break;
        case 'shiftPreference': parseShiftPreference(item.grid, roster); break;
        case 'schedule': parseSchedule(item.grid, roster); break;
        case 'positions': positions = parsePositions(item.grid); break;
        case 'milestones': milestones = parseMilestones(item.grid); break;
        case 'shiftClearances': parseShiftClearances(item.grid, roster, shifts); break;
        case 'operatorTraining':
        case 'supervisorTraining':
        case 'softTraining':
          parseTraining(item.grid, roster, firstRowWhere(item.grid, 6, function (r) {
            return r[0] === '' && r.slice(1).filter(Boolean).length > 2;
          }));
          break;
      }
    } catch (err) {
      diagnostics.errors.push({ tab: item.name, readAs: item.kind, error: String(err) });
    }
  });

  var people = roster.order.map(function (key) {
    var rec = roster.people[key];
    var applicable = rec.skills.filter(function (s) { return s.status !== 'not-applicable'; });
    var signed = applicable.filter(function (s) { return s.status.indexOf('signed-off') === 0; });
    var training = applicable.filter(function (s) {
      return s.status === 'shadowing' || s.status === 'driving';
    });
    rec.stats = {
      applicable: applicable.length,
      signedOff: signed.length,
      inTraining: training.length,
      notStarted: applicable.length - signed.length - training.length,
      readiness: applicable.length ? Math.round(100 * signed.length / applicable.length) : 0
    };
    rec.clearedShifts = unique(rec.clearedShifts).sort();
    rec.softSkills = unique(rec.softSkills).sort();
    rec.eligibleRoles = unique(rec.eligibleRoles).sort();
    rec.notes = unique(rec.notes).filter(Boolean);
    return rec;
  });

  people.sort(function (a, b) {
    var la = a.name.split(' ').pop(), lb = b.name.split(' ').pop();
    return la.localeCompare(lb) || a.name.localeCompare(b.name);
  });

  diagnostics.people = people.length;
  diagnostics.unmatched = roster.unmatched;
  diagnostics.merged = people.filter(function (p) { return p.spellings.length; })
    .map(function (p) { return p.name + ' <- ' + p.spellings.join(', '); });

  return {
    sourceUrl: SHEET_URL,
    skillCatalog: { 'Operator services': opSkills, 'Supervisor services': supSkills },
    softSkillCatalog: softList,
    statusLegend: [
      { key: 'signed-off-updated', label: 'Signed off · current', raw: 'Signed-Off-Updated Skills' },
      { key: 'signed-off', label: 'Signed off', raw: 'Signed-Off' },
      { key: 'driving', label: 'Training · driving', raw: 'Training in Progress- Driving' },
      { key: 'shadowing', label: 'Training · shadowing', raw: 'Training In Progress-Shadow' },
      { key: 'check-with-op', label: 'Check with op', raw: 'Check With Op' },
      { key: 'not-started', label: 'Not started', raw: '(blank)' },
      { key: 'not-applicable', label: 'N/A', raw: 'N/A' }
    ],
    eligibleRoleCatalog: eligible,
    shifts: shifts,
    positions: positions,
    milestones: milestones,
    people: people,
    unmatched: roster.unmatched,
    diagnostics: diagnostics
  };
}

function unique(list) {
  return list.filter(function (v, i) { return list.indexOf(v) === i; });
}
