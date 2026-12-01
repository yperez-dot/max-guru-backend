// Yahoska, 2026-12-01 ~5:56 PM ET: loaded workup (ZIP 33126 Miami-Dade; Juan G Camayd
// NPI 1124004577; Edward Suarez NPI 1285697524; current UHC MedicareMax FL-0028 H5420-001)
// + "check her doctor on humana and on doctors select".
// Round 1 treated "Doctors Select" as the whole Doctors HealthCare carrier (DrMax-Dade
// H4140-022 + DrSelect-SFL H4140-023). She rejected that: lock to the named Select plan
// only, keep current + Humana, never silently drop an unrecognized name.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const R = require('./comparisonRules');
const N = require('./doctorPlanNarrow');
const W = require('../artifacts/client-workups.js');
const { conversationAskText } = require('./planYear');

const ASK = 'check her doctor on humana and on doctors select';
const UNKNOWN = 'check her doctor on humana and on xyz care';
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

function idsOf(sel) {
  return sel.columns.map((c) => String(c.planId).toUpperCase().slice(0, 9));
}

describe('Doctors Select nickname on a doctor-network follow-up (Yahoska, 2026-12-01)', () => {
  it('Doctors Select / drs select / dr select / DrSelect is a named plan, not the whole carrier', () => {
    assert.deepEqual(R.carriersRequested(ASK), ['Humana']);
    assert.equal(R.doctorsSelectAsked(ASK), true);
    assert.deepEqual(R.carriersUnresolved(ASK), []);
    for (const t of [
      'check doctors select',
      'check Drs Select',
      'check drs select',
      'check dr select',
      'check Doctors Select',
      'check DrSelect for her PCP',
      'check DrSelect-SFL',
    ]) {
      assert.equal(R.doctorsSelectAsked(t), true, t);
      assert.ok(!R.carriersRequested(t).includes('Doctors HealthCare'), `${t} => ${R.carriersRequested(t)}`);
    }
    // "Doctors Health" stays the whole carrier.
    assert.deepEqual(
      R.carriersRequested('check her doctor on humana and on Doctors Health').sort(),
      ['Doctors HealthCare', 'Humana'],
    );
    assert.equal(R.doctorsSelectAsked('check her doctor on humana and on Doctors Health'), false);
  });

  it('Miami-Dade ZIP 33126 maps Doctors Select to DrSelect-SFL H4140-023, not DrMax H4140-022', () => {
    assert.equal(R.countyForZip('33126'), 'Miami-Dade');
    const row = R.doctorsSelectPlanForCounty('Miami-Dade');
    assert.ok(row, 'no Doctors Select row for Miami-Dade');
    assert.equal(String(row.planId).toUpperCase().slice(0, 9), 'H4140-023');
    assert.match(String(row.name || ''), /DrSelect/i);
    const broward = R.doctorsSelectPlanForCounty('Broward');
    assert.equal(String(broward.planId).toUpperCase().slice(0, 9), 'H4140-023');
    assert.ok(N.corePlanIdsFor('Doctors HealthCare', 'Miami-Dade').includes('H4140-022'), 'DrMax remains a core HMO when she names the carrier');
  });

  it('the follow-up keeps H4140-023 + Humana + current plan, and does not add H4140-022', () => {
    const { askText, sel } = run(ASK);
    assert.match(askText, /^Carriers requested: Humana\.$/m);
    assert.match(askText, /^Include plans: H4140-023\.$/m);
    assert.match(askText, /^Her current plan: H5420-001/m);
    assert.doesNotMatch(askText, /Carriers not recognized/);
    assert.doesNotMatch(askText, /Carriers requested:.*Doctors HealthCare/);

    const ids = idsOf(sel);
    assert.equal(ids[0], 'H5420-001', `current plan should lead: ${ids.join(',')}`);
    assert.ok(ids.includes('H4140-023'), `Doctors Select H4140-023 missing: ${ids.join(',')}`);
    assert.ok(!ids.includes('H4140-022'), `DrMax-Dade H4140-022 must not ride along: ${ids.join(',')}`);
    assert.ok(ids.some((id) => id.startsWith('H1036')), `Humana missing: ${ids.join(',')}`);
    const other = ids.filter((id) => !id.startsWith('H5420') && !id.startsWith('H1036') && id !== 'H4140-023');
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
    assert.doesNotMatch(table, /H4140-022/);
  });

  it('Keep the same 3 plans … DrSelect-SFL H4140-023 is not a Select-only lock', () => {
    const keep = 'Keep the same 3 plans (UHC H5420-001, Doctors DrMax-Dade H4140-022, Doctors DrSelect-SFL H4140-023), all other doctors and all medications.';
    assert.equal(R.doctorsSelectAsked(keep), false);
    const keepWorkup = {
      ...WORKUP,
      currentPlanIds: ['H5420-001'],
      plans: [
        { carrier: 'UHC', planName: 'MedicareMax FL-0028', planId: 'H5420-001' },
        { carrier: 'Doctors', planName: 'Doctors DrMax-Dade', planId: 'H4140-022' },
        { carrier: 'Doctors', planName: 'Doctors DrSelect-SFL', planId: 'H4140-023' },
      ],
    };
    const msgs = W.messagesForApi([{ role: 'user', content: keep }], keepWorkup);
    const askText = N.comparisonAskText(msgs, conversationAskText(msgs));
    const named = N.namedPlansFromAsk(askText, N.askConstraints(askText)).map((p) => p.planId.slice(0, 9));
    assert.ok(named.includes('H4140-022'), `DrMax must stay: ${named.join(',')}`);
    assert.ok(named.includes('H4140-023'), `DrSelect must stay: ${named.join(',')}`);
    assert.ok(named.includes('H5420-001'), named.join(','));
  });

  it('an unrecognized name is asked, not omitted or invented', () => {
    assert.deepEqual(R.carriersUnresolved(UNKNOWN), ['xyz care']);
    assert.deepEqual(R.carriersRequested(UNKNOWN), ['Humana']);
    const { askText, sel } = run(UNKNOWN);
    assert.match(askText, /^Carriers requested: Humana\.$/m);
    assert.match(askText, /^Carriers not recognized: xyz care\.$/m);
    assert.match(askText, /^Her current plan: H5420-001/m);
    const ids = idsOf(sel);
    assert.ok(ids.includes('H5420-001'), `current plan missing: ${ids.join(',')}`);
    assert.ok(ids.some((id) => id.startsWith('H1036')), `Humana missing: ${ids.join(',')}`);
    assert.ok(!ids.includes('H4140-022'), ids.join(','));
    assert.ok(!ids.includes('H4140-023'), `must not invent Doctors Select: ${ids.join(',')}`);
    const out = N.renderedAnswer(DOCS, askText, {});
    assert.match(out, /Couldn't match "xyz care" to a carrier or plan/);
    assert.match(out, /Which carrier or plan did you mean/);
    assert.doesNotMatch(out, /H4140-022/);
  });
});
