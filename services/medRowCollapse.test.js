// Yahoska, 2026-12-01 ~6:13 PM ET: live client workup. Duplicate / split med rows, silent
// strength substitution, and chat vs Excel disagreement. Directory / formulary dollars here
// are fixtures — do not hardcode Jarvis. The lookup and the row-builder must be correct.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const N = require('./doctorPlanNarrow');
const R = require('./comparisonRules');
const F = require('./formularyLookup');
const exp = require('../artifacts/comparison-export.js');

const PLANS = [
  { planId: 'H4140-023', name: 'Doctors DrSelect-SFL' },
  { planId: 'H5420-001', name: 'UHC MedicareMax FL-0028' },
  { planId: 'H4140-022', name: 'Doctors DrMax-Dade' },
];

const priced = (tier, cost) => ({ verified: true, coverage: 'covered', tier, costShare: cost });
const byPlans = (cell) => Object.fromEntries(PLANS.map((p) => [p.planId, { planId: p.planId, ...cell }]));

function drugLines(table) {
  return String(table || '').split('\n').filter((l) => /^\| /.test(l) && !/^\| Drug \|/.test(l) && !/^\|---/.test(l));
}

describe('queryProductHints: combo strength and HFA', () => {
  it('250/50 (unitless or mcg) is both numbers, never only 50 mcg', () => {
    const a = F.queryProductHints('Fluticasone-Salmeterol 250/50');
    assert.equal(a.combo, true);
    assert.deepEqual(a.strengths.map((s) => s.value), ['250', '50']);
    const b = F.queryProductHints('Fluticasone-Salmeterol 250/50 mcg');
    assert.equal(b.combo, true);
    assert.deepEqual(b.strengths.map((s) => Number(s.value)), [250, 50]);
    assert.ok(b.strengths.every((s) => s.unit === 'mcg'));
    assert.equal(F.conceptMatchesQuery({ name: 'fluticasone propionate 50 MCG / salmeterol 50 MCG Dry Powder Inhaler' }, 'Fluticasone-Salmeterol 250/50'), false);
    assert.equal(F.conceptMatchesQuery({ name: 'fluticasone propionate 250 MCG / salmeterol 50 MCG Dry Powder Inhaler' }, 'Fluticasone-Salmeterol 250/50'), true);
  });

  it('valsartan hctz 160-12.5 keeps both numbers and expands hctz for catalog search', () => {
    const h = F.queryProductHints('valsartan hctz 160- 12.5 mg');
    assert.equal(h.combo, true);
    assert.deepEqual(h.strengths.map((s) => Number(s.value)), [160, 12.5]);
    assert.match(F.drugCatalogQuery('valsartan hctz 160- 12.5 mg'), /hydrochlorothiazide/i);
    assert.deepEqual(F.drugIngredients('valsartan hctz 160- 12.5 mg').sort(), F.drugIngredients('Valsartan and Hydrochlorothiazide').sort());
  });

  it('Albuterol Sulfate HFA 90 mcg asks for the 90 mcg HFA product', () => {
    const h = F.queryProductHints('Albuterol Sulfate HFA 90 mcg');
    assert.equal(h.form, 'hfa');
    assert.deepEqual(h.strengths, [{ value: '90', unit: 'mcg' }]);
    assert.equal(F.conceptMatchesQuery({ name: 'albuterol 90 MCG/ACT Inhalation Aerosol' }, 'Albuterol Sulfate HFA 90 mcg'), true);
    assert.equal(F.conceptMatchesQuery({ name: 'albuterol sulfate 2 MG/ML Inhalation Solution' }, 'Albuterol Sulfate HFA 90 mcg'), false);
  });
});

describe('one product is one meds-table row', () => {
  it('Farxiga Confirm does not sit next to priced Dapagliflozin 10 mg', () => {
    const farxiga = {
      drugName: 'Dapagliflozin 10mg (Farxiga)',
      inputName: 'Dapagliflozin 10mg (Farxiga)',
      lookups: PLANS.map((p) => ({ planId: p.planId, verified: false })),
      byPlanId: byPlans({ verified: false }),
    };
    const dapa = {
      drugName: 'Dapagliflozin 10 mg',
      inputName: 'Dapagliflozin 10 mg',
      lookups: PLANS.map((p) => ({ planId: p.planId, ...priced(3, '$0') })),
      byPlanId: byPlans(priced(3, '$0')),
    };
    const table = N.medsTable([farxiga, dapa], PLANS);
    const lines = drugLines(table);
    assert.equal(lines.length, 1, table);
    assert.match(lines[0], /dapagliflozin/i);
    assert.doesNotMatch(table, /Confirm.*T3|T3.*Confirm/i);
    assert.match(lines[0], /T3 \$0/);
  });

  it('valsartan hctz 160-12.5 is the row; name-only T1 $0 is not a second product', () => {
    const entered = {
      drugName: 'valsartan hctz 160- 12.5 mg',
      inputName: 'valsartan hctz 160- 12.5 mg',
      lookups: PLANS.map((p) => ({ planId: p.planId, verified: false })),
      byPlanId: byPlans({ verified: false }),
    };
    const nameOnly = {
      drugName: 'Valsartan and Hydrochlorothiazide',
      inputName: 'Valsartan and Hydrochlorothiazide',
      lookups: PLANS.map((p) => ({ planId: p.planId, ...priced(1, '$0') })),
      byPlanId: byPlans(priced(1, '$0')),
    };
    const table = N.medsTable([entered, nameOnly], PLANS, ['valsartan hctz 160- 12.5 mg']);
    const lines = drugLines(table);
    assert.equal(lines.length, 1, table);
    assert.match(lines[0], /160/i);
    assert.match(lines[0], /12\.5/);
    assert.doesNotMatch(table, /T1 \$0/);
    assert.doesNotMatch(table, /Valsartan and Hydrochlorothiazide/i);
  });

  it('Ryaltris did-you-mean spray collapses to one row, never Confirm + Not confirmed', () => {
    const nameCheck = (input) => ({
      drugName: input,
      inputName: input,
      nameCheck: { status: 'ambiguous', input, suggestion: 'ryaltris nasal product' },
      lookups: [],
      byPlanId: {},
    });
    const unverified = {
      drugName: 'Ryaltris 665 mcg',
      inputName: 'Ryaltris 665 mcg',
      lookups: PLANS.map((p) => ({ planId: p.planId, verified: false })),
      byPlanId: byPlans({ verified: false }),
    };
    const table = N.medsTable([
      nameCheck('ryaltris'),
      nameCheck('ryaltris 665'),
      nameCheck('ryaltris nasal product'),
      unverified,
    ], PLANS);
    const lines = drugLines(table);
    assert.equal(lines.length, 1, table);
    const confirmCount = (table.match(/\bConfirm\b/g) || []).length;
    const notConf = (table.match(/not confirmed/gi) || []).length;
    assert.ok(!(confirmCount && notConf), table);
  });

  it('unmatched asked strength is Confirm, not a sibling product tier', () => {
    const row = {
      planId: 'H5420-001',
      verified: true,
      coverage: 'covered',
      tier: 3,
      costShare: '$0',
      strengthNote: { asked: '90 mcg', nearest: ['108 mcg'], available: ['108 mcg'] },
    };
    const r = {
      drugName: 'Albuterol Sulfate HFA 90 mcg',
      inputName: 'Albuterol Sulfate HFA 90 mcg',
      strengthNote: row.strengthNote,
      lookups: [{ ...row }],
      byPlanId: { 'H5420-001': row },
    };
    assert.equal(N.drugCell(row, false, r), R.NOT_CONFIRMED_CELL);
    const table = N.medsTable([r], [{ planId: 'H5420-001', name: 'UHC MedicareMax' }]);
    assert.match(table, /not confirmed/i);
    assert.doesNotMatch(table, /T3 \$0/);
  });
});

describe('Excel export uses the same rows and cells as chat', () => {
  it('folds Farxiga Confirm + priced Dapagliflozin into one export row', () => {
    const folded = exp.foldExportDrugs([
      { name: 'Dapagliflozin 10mg (Farxiga)', byPlanId: byPlans({ verified: false }) },
      { name: 'Dapagliflozin 10 mg', byPlanId: byPlans(priced(3, '$0')) },
    ]);
    assert.equal(folded.length, 1, folded.map((d) => d.name).join(' | '));
    assert.match(folded[0].name, /dapagliflozin/i);
  });

  it('keeps 160-12.5 and does not copy name-only T1 $0 onto it', () => {
    const folded = exp.foldExportDrugs([
      { name: 'Valsartan and Hydrochlorothiazide', byPlanId: byPlans(priced(1, '$0')) },
      { name: 'valsartan hctz 160- 12.5 mg', byPlanId: byPlans({ verified: false }) },
    ]);
    assert.equal(folded.length, 1, folded.map((d) => d.name).join(' | '));
    assert.match(folded[0].name, /160/);
    const cell = folded[0].byPlanId['H5420-001'];
    assert.ok(!cell || !cell.verified || cell.strengthNote, JSON.stringify(cell));
  });

  it('chat meds replace extra lookup rows so the sheet matches the table', () => {
    const payload = exp.buildExportPayload(PLANS, 'Meds: Farxiga 10mg, valsartan hctz 160-12.5, Ryaltris 665. Compare H4140-023 H5420-001 H4140-022.', {
      skipMuskatLock: true,
      drugs: [
        { name: 'Dapagliflozin 10mg (Farxiga)', byPlanId: byPlans({ verified: false }) },
        { name: 'Dapagliflozin 10 mg', byPlanId: byPlans(priced(3, '$0')) },
        { name: 'Valsartan and Hydrochlorothiazide', byPlanId: byPlans(priced(1, '$0')) },
      ],
      chatTable: {
        planIds: PLANS.map((p) => p.planId),
        rows: [],
        meds: [
          { name: 'Dapagliflozin 10 mg', byPlan: { 'H4140-023': 'T3 $0', 'H5420-001': 'T3 $25', 'H4140-022': 'T3 $0' } },
          { name: 'valsartan hctz 160- 12.5 mg', byPlan: { 'H4140-023': '❔ unchecked', 'H5420-001': '❔ unchecked', 'H4140-022': '❔ unchecked' } },
          { name: 'Ryaltris 665 mcg', byPlan: { 'H4140-023': 'Confirm', 'H5420-001': 'Confirm', 'H4140-022': 'Confirm' } },
        ],
      },
    });
    const names = payload.drugs.map((d) => d.name);
    assert.equal(names.length, 3, names.join(' | '));
    assert.ok(!names.some((n) => /Farxiga/i.test(n) && /dapagliflozin 10 mg$/i.test(n)));
    assert.equal(names.filter((n) => /dapagliflozin/i.test(n)).length, 1, names.join(' | '));
    assert.equal(names.filter((n) => /valsartan/i.test(n)).length, 1, names.join(' | '));
    assert.equal(names.filter((n) => /ryaltris/i.test(n)).length, 1, names.join(' | '));
    const dapa = payload.drugs.find((d) => /dapagliflozin/i.test(d.name));
    assert.equal(dapa.screen['H5420-001'], 'T3 $25');
    const vals = payload.drugs.find((d) => /valsartan/i.test(d.name));
    assert.match(vals.name, /160/);
    assert.match(String(vals.screen['H5420-001']), /unchecked|not confirmed/i);
  });

  it('formatMedCell keeps Not confirmed when an unmatched exact product has no priced tier', () => {
    assert.equal(exp.formatMedCell({
      verified: false,
      strengthNote: { asked: '250/50', nearest: ['50 mcg'] },
    }), 'Not confirmed');
  });

  it('formatMedCell prints a verified drug-level tier for a simple unmatched strength', () => {
    assert.equal(exp.formatMedCell({
      verified: true, coverage: 'covered', tier: 1, costShare: '$0',
      strengthNote: { asked: '25 mg', nearest: ['25 mcg'] },
    }), 'T1 $0');
  });
});

describe('Doctors Select lock still asks unknown names; leftover plan words are not carriers', () => {
  it('Diabetes & Heart H1036-121 does not leave Heart unmatched', () => {
    assert.deepEqual(
      R.carriersUnresolved('add Humana Gold Plus Diabetes & Heart H1036-121'),
      [],
    );
  });

  it('what about the copays is not an unrecognized carrier', () => {
    assert.deepEqual(R.carriersUnresolved('what about the copays'), []);
  });
});
