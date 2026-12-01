// Yahoska, 2026-12-01 ~5:56 PM ET: loaded workup (ZIP 33126 Miami-Dade; Juan G Camayd
// NPI 1124004577; Edward Suarez NPI 1285697524; current UHC MedicareMax FL-0028 H5420-001)
// + "check her doctor on humana and on doctors select".
// Prod returned only Humana Gold Plus H1036-054C and Giveback H1036-305; both doctors
// "Not in network (not listed)"; no Doctors Select / H4140-023 column. Cause:
// carriersRequested matched Humana but not "doctors select" (only drselect / doctors health).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const R = require('./comparisonRules');
const N = require('./doctorPlanNarrow');
const W = require('../artifacts/client-workups.js');
const { conversationAskText } = require('./planYear');

const ASK = 'check her doctor on humana and on doctors select';
const WORKUP = {
  clientName: 'Yahoska client',
  zip: '33126',
  county: 'Miami-Dade',
  currentPlanIds: ['H5420-001'],
  plans: [{ carrier: 'UHC', planName: 'MedicareMax FL-0028', planId: 'H5420-001' }],
  doctors: [
    { name: 'Juan G Camayd', npi: '1124004577' },
    { name: 'Edward Suarez', npi: '1285697524' },
  ],
  medications: [],
};
const UHC = 'UHC MedicareMax FL-0028 (HMO) (H5420-001)';
const DOCS = [
  {
    requestedName: 'Juan G Camayd', doctorName: 'JUAN G CAMAYD', npi: '1124004577',
    status: 'done', pending: [], failed: [],
    inNetworkPlans: [UHC], outOfNetworkPlans: [], carriersIn: ['UnitedHealthcare'],
    networks: [{ carrier: 'UnitedHealthcare', inNetwork: true, status: 'checked' }],
  },
  {
    requestedName: 'Edward Suarez', doctorName: 'EDWARD SUAREZ', npi: '1285697524',
    status: 'done', pending: [], failed: [],
    inNetworkPlans: [], outOfNetworkPlans: [], carriersIn: [],
    networks: [
      { carrier: 'Humana', inNetwork: false, status: 'checked' },
      { carrier: 'Doctors HealthCare Plans', inNetwork: false, status: 'checked' },
    ],
  },
];

function run(ask) {
  const msgs = W.messagesForApi([{ role: 'user', content: ask }], WORKUP);
  const askText = N.comparisonAskText(msgs, conversationAskText(msgs));
  const sel = N.selectComparison(DOCS, askText, {});
  return { msgs, askText, sel };
}

describe('Doctors Select nickname on a doctor-network follow-up (Yahoska, 2026-12-01)', () => {
  it('carriersRequested reads doctors select / drs select with Humana', () => {
    assert.deepEqual(R.carriersRequested(ASK).sort(), ['Doctors HealthCare', 'Humana']);
    for (const t of [
      'check doctors select',
      'check Drs Select',
      'check drs select',
      'check dr select',
      'check Doctors Select',
      'check her doctor on humana and on Doctors Health',
    ]) {
      assert.ok(R.carriersRequested(t).includes('Doctors HealthCare'), `${t} => ${R.carriersRequested(t)}`);
    }
    assert.ok(R.carriersRequested('check her doctor on humana and on Doctors Health').includes('Humana'));
  });

  it('Miami-Dade ZIP 33126 still maps Doctors Select to DrSelect-SFL H4140-023', () => {
    assert.equal(R.countyForZip('33126'), 'Miami-Dade');
    const row = R.gridPlansForCounty('Miami-Dade').find((g) => String(g.planId || g.id).toUpperCase().slice(0, 9) === 'H4140-023');
    assert.ok(row, 'H4140-023 missing from Miami-Dade grid');
    assert.match(String(row.planName || ''), /DrSelect/i);
    assert.ok(N.corePlanIdsFor('Doctors HealthCare', 'Miami-Dade').includes('H4140-023'));
  });

  it('the follow-up asks for Humana and Doctors HealthCare and keeps current plan + both doctors', () => {
    const { askText, sel } = run(ASK);
    assert.match(askText, /^Carriers requested: Doctors HealthCare, Humana\.$/m);
    assert.match(askText, /^Her current plan: H5420-001/m);
    assert.doesNotMatch(askText, /Carriers not recognized/);

    const ids = sel.columns.map((c) => String(c.planId).toUpperCase().slice(0, 9));
    assert.equal(ids[0], 'H5420-001', `current plan should lead: ${ids.join(',')}`);
    assert.ok(ids.includes('H4140-023'), `Doctors Select H4140-023 missing: ${ids.join(',')}`);
    assert.ok(ids.some((id) => id.startsWith('H1036')), `Humana missing: ${ids.join(',')}`);
    const other = ids.filter((id) => !id.startsWith('H5420') && !id.startsWith('H1036') && !id.startsWith('H4140'));
    assert.deepEqual(other, [], `unasked carriers: ${other.join(',')}`);

    const names = sel.doctors.map((d) => d.requestedName || d.doctorName);
    assert.equal(names.length, 2);
    assert.ok(names.some((n) => /Camayd/i.test(n)));
    assert.ok(names.some((n) => /Suarez/i.test(n)));

    const table = N.gridTable(sel.doctors, sel.columns);
    assert.match(table, /Camayd/i);
    assert.match(table, /Suarez/i);
    assert.match(table, /H4140-023/);
    assert.match(table, /H5420-001/);
  });
});
