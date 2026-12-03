// Maritza Paredes, ZIP 33196 (2026-12-02): 6 plans × 10 meds timed out because prefetch and
// model lookup_formulary raced for medicare.gov's 2-at-a-time cap, finished cells were wiped,
// glimepiride was parsed twice, the model wrote a count that disagreed with the table, and
// 2027 Doctors H4140-022 / H4140-023 had no Sunfire ids.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const R = require('./comparisonRules');
const F = require('./formularyLookup');
const C = require('./compareJobs');
const grok = require('./grok');
const MAP = require('./sunfire-id-map.json');

describe('1. skip duplicate formulary calls (in-flight + cache by plan × drug × strength)', () => {
  it('two overlapping lookups for the same drug×plans share one in-flight call', async () => {
    C.resetRxCache();
    let calls = 0;
    let release;
    const gate = new Promise((r) => { release = r; });
    const lookup = async ({ onPlan }) => {
      calls += 1;
      await gate;
      const row = { planId: 'H1036-054C', verified: true, tier: 1, coverage: 'covered', costShare: '$0' };
      if (typeof onPlan === 'function') onPlan(row);
      return { drugName: 'losartan-inflight', lookups: [row], byPlanId: { 'H1036-054C': row } };
    };
    const a = C.lookupFormularyCached({ drugName: 'losartan-inflight', planIds: ['H1036-054C'], year: 2027 }, { lookup });
    const b = C.lookupFormularyCached({ drugName: 'losartan-inflight', planIds: ['H1036-054C'], year: 2027 }, { lookup });
    await Promise.resolve();
    assert.equal(calls, 1);
    release();
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.byPlanId['H1036-054C'].tier, 1);
    assert.equal(rb.byPlanId['H1036-054C'].tier, 1);
    assert.equal(calls, 1);
    C.resetRxCache();
  });

  it('reuses a pending and then cached per-plan lookup for the same plan×drug×strength', async () => {
    F.resetPlanDrugCache();
    let n = 0;
    let release;
    const gate = new Promise((r) => { release = r; });
    const run = async () => {
      n += 1;
      await gate;
      return { planId: 'H4140-022', verified: true, tier: 2 };
    };
    const opts = { planId: 'H4140-022', drugName: 'glimepiride', rxcui: '25789', strength: '2mg', year: 2027 };
    const a = F.cachedPlanDrugLookup(opts, run);
    const b = F.cachedPlanDrugLookup(opts, run);
    await Promise.resolve();
    assert.equal(n, 1);
    release();
    assert.deepEqual(await a, await b);
    assert.equal((await F.cachedPlanDrugLookup(opts, run)).tier, 2);
    assert.equal(n, 1);
    F.resetPlanDrugCache();
  });

  it('a different strength is a different cache key', () => {
    const a = F.planDrugKey({ planId: 'H4140-022', drugName: 'glimepiride', rxcui: '25789', strength: '2mg', year: 2027 });
    const b = F.planDrugKey({ planId: 'H4140-022', drugName: 'glimepiride', rxcui: '25789', strength: '4mg', year: 2027 });
    assert.notEqual(a, b);
  });

  it('skips a model lookup_formulary when prefetch already priced those plans', () => {
    const collected = [{
      tool: 'lookup_formulary',
      output: {
        drugName: 'losartan',
        inputName: 'losartan',
        byPlanId: { 'H1036-054C': { planId: 'H1036-054C', verified: true, tier: 1 } },
      },
    }];
    assert.equal(grok.coveredByFormularyPrefetch({ drugName: 'losartan', planIds: ['H1036-054C'] }, collected), true);
    assert.equal(grok.coveredByFormularyPrefetch({ drugName: 'metformin', planIds: ['H1036-054C'] }, collected), false);
    assert.equal(grok.coveredByFormularyPrefetch({ drugName: 'losartan', planIds: ['H1036-054C', 'H4140-022'] }, collected), false);
  });
});

describe('2. snapshot keeps finished plan rows while a lookup is still running', () => {
  it('snapshotFormularyCached returns the plans onPlan already posted', async () => {
    C.resetRxCache();
    let release;
    const gate = new Promise((r) => { release = r; });
    const lookup = async ({ onPlan }) => {
      onPlan({ planId: 'H5420-014', verified: true, tier: 1, costShare: '$0' });
      await gate;
      onPlan({ planId: 'H1036-054C', verified: true, tier: 1, costShare: '$0' });
      return {
        drugName: 'losartan-snap',
        lookups: [
          { planId: 'H5420-014', verified: true, tier: 1, costShare: '$0' },
          { planId: 'H1036-054C', verified: true, tier: 1, costShare: '$0' },
        ],
        byPlanId: {
          'H5420-014': { planId: 'H5420-014', verified: true, tier: 1, costShare: '$0' },
          'H1036-054C': { planId: 'H1036-054C', verified: true, tier: 1, costShare: '$0' },
        },
      };
    };
    const p = C.lookupFormularyCached({ drugName: 'losartan-snap', planIds: ['H5420-014', 'H1036-054C'], year: 2027 }, { lookup });
    await new Promise((r) => setImmediate(r));
    const snap = C.snapshotFormularyCached({ drugName: 'losartan-snap', planIds: ['H5420-014', 'H1036-054C'], year: 2027 });
    assert.equal(snap.byPlanId['H5420-014'].tier, 1);
    assert.ok(snap.timedOutPlanIds.some((id) => String(id).slice(0, 9) === 'H1036-054'));
    release();
    await p;
    C.resetRxCache();
  });
});

describe('3. collapse exact parsed-med duplicates (same drug + strength)', () => {
  it('glimepiride listed twice is one row; different strengths stay two', () => {
    assert.deepEqual(
      R.medsFromAsk('Meds: glimepiride, glimepiride, losartan 50mg, losartan 50 mg'),
      ['glimepiride', 'losartan 50mg']
    );
    assert.deepEqual(R.medsFromAsk('Meds: glimepiride 2mg, glimepiride 4mg'), ['glimepiride 2mg', 'glimepiride 4mg']);
  });

  it('combos stay combos; brand vs generic stay two names at parse time', () => {
    const combos = R.medsFromAsk('Meds: valsartan hctz 160-12.5, valsartan');
    assert.ok(combos.some((m) => /hctz|hydrochlorothiazide/i.test(m)), String(combos));
    assert.ok(combos.some((m) => /^valsartan$/i.test(m.trim())), String(combos));
    const both = R.medsFromAsk('Meds: Farxiga, Dapagliflozin 10mg');
    assert.equal(both.length, 2, String(both));
  });

  it('collapseExactMedDuplicates is whitespace/case insensitive', () => {
    assert.deepEqual(R.collapseExactMedDuplicates(['Glimepiride', 'glimepiride', 'GLIMEPIRIDE']), ['Glimepiride']);
  });
});

describe('6. 2027 Sunfire ids for Doctors H4140-022 / H4140-023', () => {
  it('resolves DrMax-Dade and DrSelect-SFL on the committed map for 2027', () => {
    assert.equal(F.sunfireIdForPlan('H4140-022', MAP, 2027), '265940');
    assert.equal(F.sunfireIdForPlan('H4140-023', MAP, 2027), '265943');
  });

  it('falls back to the undated 2026 Doctors ids when a dated 2027 map has no H4140 PBP', () => {
    const mixed = {
      270101: { hRaw: 'H1045', pbp: '001', planName: 'UHC Preferred', year: 2027 },
      265940: { hRaw: 'H4140', planName: 'DrMax (HMO)', carrier: 'Doctors HealthCare Plans, Inc.' },
      265943: { hRaw: 'H4140', planName: 'DrSelect (HMO)', carrier: 'Doctors HealthCare Plans, Inc.' },
    };
    assert.equal(F.sunfireIdForPlan('H4140-022', mixed, 2027), '265940');
    assert.equal(F.sunfireIdForPlan('H4140-023', mixed, 2027), '265943');
  });
});
