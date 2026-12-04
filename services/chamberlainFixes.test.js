// Theresa Chamberlain (Carolina, 2026-12-04): middle-name NPI tiebreak, compound
// surnames, closest-candidate confirm ask, mcg↔mg strengths, export skip + 17b.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const NPI = require('./npiRegistry');
const F = require('./formularyLookup');
const DP = require('./doctorPlanNarrow');
const R = require('./comparisonRules');
const exp = require('../artifacts/comparison-export.js');
const W = require('../artifacts/client-workups.js');

const HTML = fs.readFileSync(path.join(__dirname, '../artifacts/max-demo-FINAL-v7.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');

const person = (npi, first, middle, last, cred, zip, tax) => ({
  number: npi,
  enumeration_type: 'NPI-1',
  basic: { first_name: first, middle_name: middle, last_name: last, credential: cred },
  addresses: [{ address_purpose: 'LOCATION', postal_code: `${zip}0000`, city: zip.startsWith('33176') ? 'MIAMI' : 'MIAMI' }],
  taxonomies: [{ primary: true, desc: tax }],
});

const MELISSA_DO = person('1023266319', 'MELISSA', 'NOELLE', 'FRANCO', 'DO', '33157', 'Family Medicine');
const MELISSA_PA = person('1801161559', 'MELISSA', '', 'FRANCO', 'PA', '33176', 'Physician Assistant');
const FLAVIA = person('1609522044', 'FLAVIA', '', 'FAIRBANKS RUANO', 'MD', '33176', 'Obstetrics & Gynecology');
const FLAVIA_FAM = person('1999999999', 'FLAVIA', '', 'FAIRBANKS', 'MD', '33157', 'Family Medicine');
const ANDREA = person('1447423017', 'ANDREA', '', 'VITELLO', 'MD', '33176', 'Internal Medicine');

function lastOk(recLast, qLast) {
  const L = String(recLast || '').toUpperCase();
  const Q = String(qLast || '').toUpperCase();
  if (!Q) return true;
  if (Q.endsWith('*')) {
    const stem = Q.slice(0, -1);
    return L.startsWith(stem) || L.split(/[\s-]+/).some((p) => p.startsWith(stem));
  }
  return L === Q;
}

async function withNppes(dir, fn) {
  const saved = global.fetch;
  global.fetch = async (url) => {
    const q = new URL(url).searchParams;
    if (q.get('enumeration_type') === 'NPI-2') return { ok: true, json: async () => ({ results: [] }) };
    if (q.get('number')) {
      return { ok: true, json: async () => ({ results: dir.filter((r) => r.number === q.get('number')) }) };
    }
    const last = q.get('last_name') || '';
    const first = (q.get('first_name') || '').toUpperCase();
    const zipQ = q.get('postal_code') || '';
    let results = dir.filter((r) => {
      const b = r.basic || {};
      if (first && String(b.first_name || '').toUpperCase() !== first) return false;
      if (last && !lastOk(b.last_name, last)) return false;
      if (!last && zipQ) return true;
      return Boolean(last);
    });
    return { ok: true, json: async () => ({ results }) };
  };
  try { return await fn(); } finally { global.fetch = saved; }
}

const CHAMBERLAIN_ASK = `Theresa Chamberlain, ZIP 33157.
Plans: H1036-054C, H1036-305, H4140-022.
Doctors: Melissa Noelle Franco, Andrea Vitello NPI 1447423017, Flavia Fairbanks Lima de Oliveira.
Meds: Atenolol 25 mg, Levothyroxine Sodium 25 mg.`;

describe('1. Middle name / initial tiebreak (Melissa Noelle Franco)', () => {
  it('selectNpiRecords auto-picks Melissa Noelle Franco DO 1023266319, not the PA', () => {
    const sel = NPI.selectNpiRecords([MELISSA_PA, MELISSA_DO], 'Melissa Noelle Franco', '33157');
    assert.deepEqual(sel.pick.map((r) => r.number), ['1023266319']);
    assert.equal(sel.ask.length, 0);
  });

  it('sameNameCandidates does not treat the PA as a second Melissa Noelle Franco', () => {
    assert.deepEqual(
      NPI.sameNameCandidates([MELISSA_PA, MELISSA_DO], 'Melissa Noelle Franco', '33157').map((x) => x.npi),
      [],
    );
  });

  it('two Melissa Francos with no typed middle still ask', () => {
    const sel = NPI.selectNpiRecords([MELISSA_PA, MELISSA_DO], 'Melissa Franco', '33157');
    assert.equal(sel.pick.length, 0);
    assert.ok(sel.ask.length >= 2);
  });

  it('resolveNpiRecords near 33157 returns the DO when both records are in NPPES', async () => {
    const r = await withNppes([MELISSA_PA, MELISSA_DO], () => NPI.resolveNpiRecords({
      doctorName: 'Melissa Noelle Franco',
      zip: '33157',
    }));
    const sel = NPI.selectNpiRecords(r, 'Melissa Noelle Franco', '33157');
    assert.equal(sel.pick[0] && sel.pick[0].number, '1023266319');
  });
});

describe('2. Compound and changed surnames (Flavia Fairbanks Lima de Oliveira)', () => {
  it('NPPES 0 on Oliveira retries Fairbanks* / area surname parts → 1609522044', async () => {
    const r = await withNppes([FLAVIA], () => NPI.resolveNpiRecords({
      doctorName: 'Flavia Fairbanks Lima de Oliveira',
      zip: '33157',
    }));
    assert.equal(r[0] && r[0].number, '1609522044');
  });

  it('Flavia Fairbanks Ruano finds the same OB-GYN', async () => {
    const r = await withNppes([FLAVIA], () => NPI.resolveNpiRecords({
      doctorName: 'Flavia Fairbanks Ruano',
      zip: '33157',
    }));
    assert.equal(r[0] && r[0].number, '1609522044');
  });

  it('two real Fairbanks matches with no specialty → ask, never auto-assign Family Medicine', () => {
    const sel = NPI.selectNpiRecords([FLAVIA, FLAVIA_FAM], 'Flavia Fairbanks Lima de Oliveira', '33157');
    assert.equal(sel.pick.length, 0);
    assert.ok(sel.ask.length >= 2, JSON.stringify(sel));
    assert.ok(sel.ask.every((x) => x.npi === '1609522044' || x.npi === '1999999999'));
  });

  it('typed OB-GYN specialty unique-picks the UHealth Kendall OB-GYN', () => {
    const sel = NPI.selectNpiRecords(
      [FLAVIA, FLAVIA_FAM],
      'Flavia Fairbanks Lima de Oliveira OB-GYN',
      '33157',
      { specialty: 'Obstetrics & Gynecology' },
    );
    assert.deepEqual(sel.pick.map((r) => r.number), ['1609522044']);
    assert.equal(sel.ask.length, 0);
  });

  it('Andrea Vitello pasted NPI 1447423017 is identity', async () => {
    const r = await withNppes([ANDREA, MELISSA_DO], () => NPI.resolveNpiRecords({
      doctorName: 'Andrea Vitello NPI 1447423017',
      zip: '33157',
      npi: '1447423017',
    }));
    assert.equal(r[0] && r[0].number, '1447423017');
  });
});

describe('3. Closest NPPES candidates in a confirm-ask bubble, not a bare ❔', () => {
  const docs = [{
    requestedName: 'Flavia Fairbanks Lima de Oliveira',
    doctorName: 'Flavia Fairbanks Lima de Oliveira',
    status: 'not_found',
    npi: '',
    pending: [],
    failed: [],
    inNetworkPlans: [],
    outOfNetworkPlans: [],
    suggestions: [{
      name: 'FLAVIA FAIRBANKS RUANO, MD',
      npi: '1609522044',
      specialty: 'Obstetrics & Gynecology',
      city: 'Miami',
    }],
  }];
  const ask = 'ZIP 33157. Compare H1036-054C, H1036-305, H4140-022. Doctors: Flavia Fairbanks Lima de Oliveira.';

  it('named-plan grid asks with the closest candidate, ❔ not ❌', () => {
    const out = DP.renderedAnswer(docs, ask, {});
    const { grid, followUp } = DP.splitFollowUp(out);
    assert.match(followUp, /No exact match for:/);
    assert.match(followUp, /FLAVIA FAIRBANKS RUANO/i);
    assert.match(followUp, /1609522044/);
    const doctorRow = grid.split('\n').find((l) => /Flavia Fairbanks/i.test(l)) || '';
    assert.match(doctorRow, /❔/);
    assert.doesNotMatch(doctorRow, /❌/);
    const items = DP.splitFollowUpItems(followUp);
    assert.ok(items.some((x) => /No exact match for:/.test(x.text || x)));
  });
});

describe('4. mcg↔mg strengths; Levothyroxine 25 mg is not Confirm', () => {
  it('25 mcg equals 0.025 mg', () => {
    assert.equal(F.sameStrength({ value: '25', unit: 'mcg' }, { value: '0.025', unit: 'mg' }), true);
    assert.equal(F.sameStrength({ value: '25', unit: 'mg' }, { value: '25', unit: 'mcg' }), false);
  });

  it('missingStrengthCheck on 25 mg nearest is 25 mcg', () => {
    const note = F.missingStrengthCheck('Levothyroxine Sodium 25 mg', [
      { name: 'levothyroxine sodium 0.025 MG Oral Tablet' },
      { name: 'levothyroxine sodium 25 MCG Oral Tablet' },
      { name: 'levothyroxine sodium 50 MCG Oral Tablet' },
    ]);
    assert.ok(note, 'expected unmatched 25 mg');
    assert.equal(note.asked, '25 mg');
    assert.ok(note.nearest.some((n) => /25\s*mcg/i.test(n)), note.nearest.join(', '));
  });

  it('missingStrengthCheck treats 25 mcg as matching 0.025 mg products', () => {
    assert.equal(F.missingStrengthCheck('Levothyroxine 25 mcg', [
      { name: 'levothyroxine sodium 0.025 MG Oral Tablet' },
    ]), null);
  });

  const plans = [
    { planId: 'H1036-054C', name: 'Humana Gold Plus' },
    { planId: 'H1036-305', name: 'Humana Gold Plus Giveback' },
    { planId: 'H4140-022', name: 'Doctors DrMax-Dade' },
  ];
  const levo = {
    drugName: 'Levothyroxine Sodium 25 mg',
    inputName: 'Levothyroxine Sodium 25 mg',
    strengthNote: { asked: '25 mg', nearest: ['25 mcg'], available: ['25 mcg', '50 mcg'] },
    lookups: plans.map((p) => ({
      planId: p.planId, verified: true, coverage: 'covered', tier: 1, costShare: '$0',
      strengthNote: { asked: '25 mg', nearest: ['25 mcg'], available: ['25 mcg'] },
    })),
    byPlanId: Object.fromEntries(plans.map((p) => [p.planId, {
      planId: p.planId, verified: true, coverage: 'covered', tier: 1, costShare: '$0',
      strengthNote: { asked: '25 mg', nearest: ['25 mcg'] },
    }])),
  };
  const atenolol = {
    drugName: 'Atenolol 25 mg',
    inputName: 'Atenolol 25 mg',
    lookups: plans.map((p) => ({ planId: p.planId, verified: true, coverage: 'covered', tier: 1, costShare: '$0' })),
    byPlanId: Object.fromEntries(plans.map((p) => [p.planId, {
      planId: p.planId, verified: true, coverage: 'covered', tier: 1, costShare: '$0',
    }])),
  };

  it('drugCell shows T1 $0, not Confirm, when the drug-level lookup succeeded', () => {
    const row = levo.byPlanId['H1036-054C'];
    assert.match(DP.drugCell(row, false, levo), /T1 \$0/);
    assert.doesNotMatch(DP.drugCell(row, false, levo), /Confirm/);
    assert.equal(exp.formatMedCell(row), 'T1 $0');
  });

  it('one short bubble: Levothyroxine 25 mg isn\'t a real strength. Did you mean 25 mcg?', () => {
    const notes = DP.impossibleStrengthNotes([levo, atenolol]);
    assert.equal(notes.length, 1);
    assert.equal(notes[0], "Levothyroxine 25 mg isn't a real strength. Did you mean 25 mcg?");
  });

  it('meds table is one row per drug and the grid follow-up is its own bubble', () => {
    const doctors = [{
      requestedName: 'Andrea Vitello',
      doctorName: 'Andrea Vitello',
      npi: '1447423017',
      status: 'done',
      pending: [],
      failed: [],
      inNetworkPlans: ['Humana Gold Plus (H1036-054C)'],
      outOfNetworkPlans: [],
    }];
    const out = DP.renderedAnswer(doctors, CHAMBERLAIN_ASK, { drugs: [atenolol, levo] });
    const { grid, followUp } = DP.splitFollowUp(out);
    const drugRows = grid.split('\n').filter((l) => /^\| /.test(l) && !/^\| (?:Doctor|Drug) \|/.test(l) && !/^\|---/.test(l) && /atenolol|levothyroxine/i.test(l));
    assert.equal(drugRows.filter((l) => /levothyroxine/i.test(l)).length, 1, grid);
    assert.equal(drugRows.filter((l) => /atenolol/i.test(l)).length, 1, grid);
    assert.doesNotMatch(grid, /\| Confirm \|/);
    assert.match(followUp, /Levothyroxine 25 mg isn't a real strength\. Did you mean 25 mcg\?/);
    const items = DP.splitFollowUpItems(followUp);
    assert.ok(items.some((x) => /isn't a real strength/.test(x.text || x)));
  });
});

describe('5. Export asks skip the doctor re-run and drop fluff', () => {
  const wk = `LOADED CLIENT WORKUP (structured facts only — not a prior chat transcript).
Client: Theresa Chamberlain
ZIP/county: 33157 / Miami-Dade
Current plan: H1036-054C
Plans:
- Humana Gold Plus (H1036-054C)
- Humana Gold Plus Giveback (H1036-305)
- Doctors DrMax-Dade (H4140-022)
Doctors (names only — pass exactly these names to lookup_provider_network): Melissa Noelle Franco; Andrea Vitello; Flavia Fairbanks Lima de Oliveira`;

  const msgs = (latest) => [
    { role: 'user', content: wk },
    { role: 'user', content: CHAMBERLAIN_ASK },
    { role: 'assistant', content: '| Doctor | Humana · H1036-054C |\n| Melissa Noelle Franco | ✅ In |' },
    { role: 'user', content: latest },
  ];

  it('mixed export ask is not a comparison follow-up', () => {
    assert.equal(DP.isExportAsk('please export this comparison for Theresa Chamberlain'), true);
    assert.equal(DP.comparisonFollowUp(msgs('please export this comparison for Theresa Chamberlain')), null);
    assert.equal(DP.comparisonFollowUp(msgs('export excel pdf')), null);
  });

  it('canned page line names the client', () => {
    assert.equal(
      DP.exportReplyLine(msgs('export')),
      "Got it — here's the side-by-side export for Theresa Chamberlain. Click Excel or PDF below.",
    );
  });

  it('isBareExportAsk accepts mixed words and still skips add/remove', () => {
    const f = W.isBareExportAsk;
    assert.equal(f('please export this comparison for Theresa Chamberlain'), true);
    assert.equal(f('export the meds for H1036'), true);
    assert.equal(f('export and remove careplus'), false);
  });

  it('selectModelNotes / dropDanglingListLines drop export fluff and a dangling Header:', () => {
    const table = '| Doctor | Humana · H1036-054C |\n|---|---|\n| Andrea Vitello | ✅ In |';
    const fluff = [
      table,
      "I can't create the file myself.",
      "Please refresh the page and ask again.",
      'Here is what you can do:',
      '- Download it yourself',
    ].join('\n');
    const out = DP.enforceRenderedTable(fluff, table);
    assert.doesNotMatch(out, /I can't create the file/i);
    assert.doesNotMatch(out, /refresh the page and ask again/i);
    assert.doesNotMatch(out, /Here is what you can do:/);
  });
});

describe('6. Prompt rule 17b is one line, then stop', () => {
  it('server TOOL_USE_APPENDIX points at the buttons and stops', () => {
    const line = SERVER.split('\n').find((l) => /Excel\/PDF export \(17b\)/.test(l) || /Excel\/PDF export:/.test(l));
    assert.ok(line, '17b line missing from server.js');
    assert.match(line, /one line pointing at the Export Excel \/ Export PDF buttons, then stop/i);
    assert.doesNotMatch(line, /restate the plan names/);
    assert.doesNotMatch(line, /Yahoska sheet/);
  });

  it('HTML 17b is one line pointing at the buttons', () => {
    const line = HTML.split('\n').find((l) => /17b\. CLIENT COMPARISON EXPORT/.test(l));
    assert.ok(line);
    assert.match(line, /one line pointing at the Export Excel \/ Export PDF buttons, then stop/i);
    assert.doesNotMatch(line, /restate the plan names/);
    assert.match(HTML, /Got it — here's the side-by-side export for \$\{who\}\. Click Excel or PDF below/);
  });
});
