const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  careplusCheck,
  countyKeyForZip,
  checkCareplusPdfFreshness,
  CAREPLUS_PDF_URLS,
} = require('./careplusDirectory');
const { namedPlanColumns, corePlanIdsFor, gridTable, careplusFlag } = require('./doctorPlanNarrow');
const R = require('./comparisonRules');
const { queryCareplusFindcare, resetSessionCache } = require('./careplusFindcare');
const { lookupMedicareGovProviderPlans, extractPlanIdsFromSearch } = require('./formularyLookup');

describe('CarePlus 2027 directory index', () => {
  it('lists a doctor who is in the Miami-Dade index (name match, pages)', () => {
    const r = careplusCheck({ firstName: 'Niraj', middleName: '', lastName: 'Mehta', zip: '33178' });
    assert.equal(r.status, 'checked');
    assert.equal(r.inNetwork, true);
    assert.ok(r.matches[0].pages.includes(103), r.matches[0].pages);
    assert.equal(r.partialList, true);
  });
  it('a miss in a covered county is checked-not-listed (never Out)', () => {
    const r = careplusCheck({ firstName: 'Zzyzx', lastName: 'Nonexistent', zip: '33178' });
    assert.equal(r.status, 'checked');
    assert.equal(r.inNetwork, false);
  });
  it('Broward is covered: a listed Broward doctor is In, a miss is checked-not-listed', () => {
    const hit = careplusCheck({ firstName: 'Azarel', lastName: 'Abinader', zip: '33076' });
    assert.equal(hit.status, 'checked');
    assert.equal(hit.inNetwork, true);
    assert.equal(hit.county, 'broward');
    assert.equal(careplusCheck({ firstName: 'Zzyzx', lastName: 'Nonexistent', zip: '33076' }).inNetwork, false);
  });
  it('a county without an index is unavailable, not a miss', () => {
    assert.equal(countyKeyForZip('33076'), 'broward');
    const r = careplusCheck({ firstName: 'Ashwin', lastName: 'Mehta', zip: '32801' }); // Orlando — no CarePlus index loaded
    assert.equal(r.status, 'unavailable');
  });
});

describe('CarePlus plan columns', () => {
  const doc = (name, net) => ({
    requestedName: name, doctorName: name, status: 'done', pending: [], failed: [],
    inNetworkPlans: net.inNetwork ? ['CarePlus'] : [], outOfNetworkPlans: [],
    carriersIn: net.inNetwork ? ['CarePlus'] : [], networks: [{ carrier: 'CarePlus', ...net }],
  });
  const plan = [{ planId: 'H1019-065', name: 'CarePlus Premier (HMO) (H1019-065)' }];
  it('guest Find Care empty (partialList false) is Out, not "not confirmed"', () => {
    const docs = [
      doc('William J Rand', {
        inNetwork: false,
        status: 'checked',
        partialList: false,
        source: 'findcare',
        outOfNetworkPlans: ['CarePlus CareOne Plus (H1019-001)'],
      }),
    ];
    docs[0].outOfNetworkPlans = ['CarePlus CareOne Plus (H1019-001)'];
    const [col] = namedPlanColumns([{ planId: 'H1019-001', name: 'CarePlus CareOne Plus' }], [], docs);
    assert.deepEqual(col.out, ['William J Rand']);
    assert.deepEqual(col.notConfirmed, []);
  });
  it('listed → In; not listed → not confirmed, never Out; no index → unchecked', () => {
    const docs = [
      doc('A One', { inNetwork: true, status: 'checked' }),
      doc('B Two', { inNetwork: false, status: 'checked' }),
      doc('C Three', { inNetwork: false, status: 'failed' }),
    ];
    const [col] = namedPlanColumns(plan, [], docs);
    assert.deepEqual(col.in, ['A One']);
    assert.deepEqual(col.out, []);
    assert.deepEqual(col.notConfirmed, ['B Two']);
    assert.deepEqual(col.unknown.sort(), ['B Two', 'C Three']);
  });
});

describe('manual-check notes for carriers with no directory', () => {
  const { manualCheckNotes } = require('./doctorPlanNarrow');
  it('names Wellcare and Gold Kidney with where to check, once each', () => {
    const t = manualCheckNotes([{ carrier: 'Wellcare', name: 'Wellcare Simple (HMO)', planId: 'H1032-196' }, { carrier: '', name: 'Gold Kidney Heart (C-SNP)', planId: 'H1526-001' }, { carrier: 'Wellcare', name: 'Wellcare Giveback', planId: 'H1032-200' }]);
    assert.match(t, /Wellcare: no 2027 WellCare directory — Sunfire check needed/i);
    assert.match(t, /Gold Kidney: .*providerportal\.goldkidney\.com.*\(844\) 294-6535/);
    assert.equal((t.match(/Wellcare:/g) || []).length, 1);
  });
  it('says nothing for carriers that have a directory', () => {
    assert.equal(manualCheckNotes([{ carrier: 'Humana', name: 'Humana Gold Plus', planId: 'H1036-054' }]), '');
  });
});

describe('core plan always leads a carrier comparison', () => {
  const { selectComparison } = require('./doctorPlanNarrow');
  it('Humana Gold Plus H1036-065C is first even when no doctor is confirmed on it', () => {
    const mk = (name, inP, outP) => ({ requestedName: name, doctorName: name, status: 'done', pending: [], failed: [], networks: [], carriersIn: ['Humana'], inNetworkPlans: inP, outOfNetworkPlans: outP });
    const docs = ['A One', 'B Two'].map((n) => mk(n, ['Humana Gold Plus Giveback (HMO) (H1036-305)'], ['HumanaChoice (PPO) (H7617-107)']));
    const sel = selectComparison(docs, 'Maria Perez ZIP 33076. No Medicaid. Carriers requested: Humana.', {});
    assert.equal(sel.columns[0].planId.slice(0, 9), 'H1036-065', sel.columns.map((c) => c.planId).join(','));
    assert.ok(sel.columns.length >= 2);
    assert.ok(sel.flags.some((f) => /core plan leads/.test(f)));
  });
});

describe('HMO is the default; PPOs only when asked', () => {
  const { askConstraints } = require('./doctorPlanNarrow');
  const assert3 = require('node:assert/strict');
  it('no PPO mention → HMO only', () => {
    assert3.equal(askConstraints('Marilyn Butler, 33076. Doctors: Dr. A B, Dr. C D').onlyHmo, true);
  });
  it('PPO mentioned → PPOs allowed', () => {
    assert3.equal(askConstraints('include PPO options too').onlyHmo, false);
    assert3.equal(askConstraints('she needs a PPO').onlyPpo, true);
    assert3.equal(askConstraints('she needs a PPO').onlyHmo, false);
  });
});

describe('saved workup + "other plans comparable to what she has?"', () => {
  const { selectComparison, comparisonFollowUp, comparisonAskText } = require('./doctorPlanNarrow');
  const ctx = [
    'LOADED CLIENT WORKUP (structured facts only — not a prior chat transcript). Resume these saved facts.',
    'Client: Sharon Mazzeo',
    'ZIP/county: 33324 / Broward',
    'Plans:',
    '- HealthSun VitalCare · H5431-021',
    'Doctors (names only — pass exactly these names to lookup_provider_network): Matthew Waldron; Jean-Jacques Rajter; Kenneth Zelnick; Jose A Guerra',
  ].join('\n');
  const msgs = [
    { role: 'user', content: ctx },
    { role: 'user', content: 'are there any other plans comparable to what she has?' },
  ];
  it('the server re-runs the comparison with the workup doctors instead of asking her current plan', () => {
    const f = comparisonFollowUp(msgs);
    assert.ok(f, 'follow-up expected');
    assert.match(f.reason, /alternatives/);
    assert.equal(f.doctors.length, 4);
    assert.equal(f.zip, '33324');
  });
  it('her saved plan leads and alternatives follow', () => {
    const ask = comparisonAskText(msgs);
    assert.match(ask, /Her current plan: H5431-021/);
    const mk = (n) => ({ requestedName: n, doctorName: n, status: 'done', pending: [], failed: [], networks: [], carriersIn: [], inNetworkPlans: [], outOfNetworkPlans: [] });
    const sel = selectComparison(['A One', 'B Two'].map(mk), ask, {});
    assert.equal(sel.columns[0].planId, 'H5431-021', sel.columns.map((c) => c.planId).join(','));
    assert.ok(sel.columns.length >= 2, 'alternatives added');
  });
});

describe('her current plan stays in the comparison after she answers Max\'s questions', () => {
  const { selectComparison, comparisonAskText } = require('./doctorPlanNarrow');
  it('alternatives ask in an earlier message still pins the plan she typed', () => {
    const msgs = [
      { role: 'user', content: 'Sharon and George Mazzeo, 33324. Current plan H5431-021 HealthSun VitalCare. Are there any other plans comparable to what they have?\nDoctors: A One, B Two.' },
      { role: 'assistant', content: 'Questions:\n1. Do they have Medicaid?\n2. Which doctors are must-keep?' },
      { role: 'user', content: '1. no 2. Waldron' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'show me the meds too' },
      { role: 'user', content: 'and dental' },
      { role: 'user', content: 'thanks' },
    ];
    const ask = comparisonAskText(msgs);
    assert.match(ask, /Wants alternatives to the named plan/);
    assert.match(ask, /Her current plan: H5431-021/);
    const mk = (n) => ({ requestedName: n, doctorName: n, status: 'done', pending: [], failed: [], networks: [], carriersIn: [], inNetworkPlans: [], outOfNetworkPlans: [] });
    const sel = selectComparison(['A One', 'B Two'].map(mk), ask, {});
    assert.equal(sel.columns[0].planId, 'H5431-021', sel.columns.map((c) => c.planId).join(','));
    assert.ok(sel.columns.length >= 2);
  });
});

describe('Doctors HealthCare: both core plans lead', () => {
  const { selectComparison } = require('./doctorPlanNarrow');
  const mk = (n) => ({ requestedName: n, doctorName: n, status: 'done', pending: [], failed: [], networks: [], carriersIn: ['Doctors HealthCare'], inNetworkPlans: ['Doctors DrSelect-SFL (HMO) (H4140-023)'], outOfNetworkPlans: [] });
  it('Miami-Dade: DrMax-Dade H4140-022 and DrSelect-SFL H4140-023 both show', () => {
    const sel = selectComparison(['A One', 'B Two'].map(mk), 'Maria Perez ZIP 33178. No Medicaid. Carriers requested: Doctors HealthCare.', {});
    const ids = sel.columns.map((c) => c.planId.slice(0, 9));
    assert.ok(ids.includes('H4140-022') && ids.includes('H4140-023'), ids.join(','));
  });
  it('Broward: DrSelect-SFL H4140-023 is the only HMO core plan and leads', () => {
    const sel = selectComparison(['A One', 'B Two'].map(mk), 'Maria Perez ZIP 33324. No Medicaid. Carriers requested: Doctors HealthCare.', {});
    assert.equal(sel.columns[0].planId.slice(0, 9), 'H4140-023');
  });
});

describe('CarePlus core plans (Yahoska, 2026-10-07)', () => {
  it('Broward: CareOne Plus H1019-001 + CareAccess H1019-148, not all four', () => {
    assert.deepEqual(corePlanIdsFor('CarePlus', 'Broward'), ['H1019-001', 'H1019-148']);
  });
  it('Miami-Dade: only the core plans the grid offers there', () => {
    assert.deepEqual(corePlanIdsFor('CarePlus', 'Miami-Dade'), ['H1019-148']);
  });
});

describe('CarePlus PDF + medicare.gov dual source (Yahoska, 2026-12-02)', () => {
  beforeEach(() => resetSessionCache());

  function jsonRes(body, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { getSetCookie: () => [] },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }
  function failFindcare() {
    return async (url) => {
      const u = String(url);
      if (u.includes('/session/v1/config')) return jsonRes({ APIM_SUBSCRIPTION: 'test-key' });
      if (u.includes('/token/validate/guest')) return jsonRes(200);
      if (u.includes('/networks/medical')) {
        return jsonRes({ current: [], future: [{ networkId: 4263, networkName: 'CarePlus27', coverageTypeId: 3 }] });
      }
      if (u.includes('/providersearch/npi')) return jsonRes({ message: 'upstream timeout' }, 502);
      throw new Error(`unexpected url ${url}`);
    };
  }
  const diamond = {
    npi: '1174697569',
    zip: '33177',
    firstName: 'Michael',
    middleName: 'A',
    lastName: 'Diamond',
    planIds: ['H1019-006'],
  };
  function doctorFrom(result, name, extra = {}) {
    return {
      requestedName: name,
      doctorName: name,
      npi: extra.npi || '',
      status: 'done',
      pending: [],
      failed: [],
      inNetworkPlans: result.inNetwork ? (result.planLevelOnly ? result.plans : ['CarePlus', ...(result.plans || [])]) : [],
      outOfNetworkPlans: result.outOfNetworkPlans || [],
      carriersIn: result.inNetwork && !result.planLevelOnly ? ['CarePlus'] : [],
      networks: [{
        carrier: 'CarePlus',
        inNetwork: result.inNetwork,
        status: result.status,
        source: result.source,
        partialList: result.partialList,
        plans: result.plans || [],
        outOfNetworkPlans: result.outOfNetworkPlans || [],
        directoryMatches: result.matches || [],
        bothSourcesMiss: Boolean(result.bothSourcesMiss),
        medicareGovBlocked: Boolean(result.medicareGovBlocked),
        planLevelOnly: Boolean(result.planLevelOnly),
      }],
    };
  }

  it('Dr. Michael A Diamond: both sources empty → ❌ Not in network', async () => {
    const result = await queryCareplusFindcare(diamond.npi, {
      ...diamond,
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: [] }),
    }, failFindcare());
    assert.equal(result.inNetwork, false);
    assert.equal(result.bothSourcesMiss, true);
    assert.deepEqual(result.outOfNetworkPlans, []);
    const docs = [doctorFrom(result, 'Michael A Diamond', { npi: diamond.npi })];
    const [col] = namedPlanColumns([{ planId: 'H1019-006', name: 'CarePlus CareOne Plus' }], [], docs);
    assert.deepEqual(col.out, ['Michael A Diamond']);
    assert.deepEqual(col.notConfirmed, []);
    const table = gridTable(docs, [col]);
    assert.match(table, /❌ Not in network/);
    assert.doesNotMatch(table, /❔ not in CarePlus directory or medicare.gov/);
    assert.match(careplusFlag(docs), /not in carrier directory or medicare.gov/);
  });

  it('medicare.gov lists the NPI on H1019-006 → ✅ In (source medicare.gov), not the other CarePlus column', async () => {
    const result = await queryCareplusFindcare(diamond.npi, {
      ...diamond,
      planIds: ['H1019-006', 'H1019-148'],
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: ['H1019-006'] }),
    }, failFindcare());
    assert.equal(result.inNetwork, true);
    assert.equal(result.source, 'medicare.gov');
    assert.equal(result.planLevelOnly, true);
    assert.ok(result.plans.some((p) => /H1019-006/.test(p)));
    const docs = [doctorFrom(result, 'Michael A Diamond', { npi: diamond.npi })];
    const cols = namedPlanColumns([
      { planId: 'H1019-006', name: 'CarePlus CareOne Plus' },
      { planId: 'H1019-148', name: 'CarePlus CareAccess' },
    ], [], docs);
    assert.deepEqual(cols[0].in, ['Michael A Diamond']);
    assert.deepEqual(cols[0].out, []);
    assert.deepEqual(cols[1].in, []);
    assert.deepEqual(cols[1].out, []);
    assert.deepEqual(cols[1].notConfirmed, ['Michael A Diamond']);
    const table = gridTable(docs, cols);
    assert.match(table, /✅ In/);
    assert.doesNotMatch(table, /❌/);
  });

  it('PDF index lists the doctor → ✅ In (source CarePlus directory) even when medicare.gov is empty', async () => {
    const result = await queryCareplusFindcare('1999999999', {
      zip: '33178',
      firstName: 'Niraj',
      lastName: 'Mehta',
      planIds: ['H1019-148'],
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: [] }),
    }, failFindcare());
    assert.equal(result.inNetwork, true);
    assert.equal(result.source, 'pdf');
    assert.ok((result.matches || []).length);
    const docs = [doctorFrom(result, 'Niraj Mehta')];
    const [col] = namedPlanColumns([{ planId: 'H1019-148', name: 'CarePlus CareAccess' }], [], docs);
    assert.deepEqual(col.in, ['Niraj Mehta']);
    assert.deepEqual(col.out, []);
    assert.match(gridTable(docs, [col]), /✅ In/);
  });

  it('medicare.gov blocked → today\'s ❔ not confirmed plus retry note, never ❌', async () => {
    const result = await queryCareplusFindcare(diamond.npi, {
      ...diamond,
      medicareGovLookup: async () => ({
        checked: false, blocked: true, listedPlanIds: [], reason: 'medicare_gov_blocked',
      }),
    }, failFindcare());
    assert.equal(result.inNetwork, false);
    assert.equal(result.medicareGovBlocked, true);
    assert.equal(Boolean(result.bothSourcesMiss), false);
    const docs = [doctorFrom(result, 'Michael A Diamond', { npi: diamond.npi })];
    const [col] = namedPlanColumns([{ planId: 'H1019-006', name: 'CarePlus CareOne Plus' }], [], docs);
    assert.deepEqual(col.out, []);
    assert.deepEqual(col.notConfirmed, ['Michael A Diamond']);
    const table = gridTable(docs, [col]);
    assert.match(table, /❔ not confirmed/);
    assert.doesNotMatch(table, /not in CarePlus directory or medicare.gov/);
    assert.doesNotMatch(table, /❌/);
    assert.match(careplusFlag(docs), /medicare\.gov blocked, retry in a few min/);
  });

  it('extractPlanIdsFromSearch reads contract_id + plan_id', () => {
    assert.deepEqual(
      extractPlanIdsFromSearch({ plans: [{ contract_id: 'H1019', plan_id: '6' }, { contract_id: 'H5420', plan_id: '001' }] }),
      ['H1019-006', 'H5420-001']
    );
  });

  it('lookupMedicareGovProviderPlans: listed IDs, then a 403 is blocked (backoff + retry)', async () => {
    process.env.MEDICARE_GOV_BACKOFF_MS = '1';
    process.env.MEDICARE_GOV_RETRY_DELAY_MS = '1';
    const listed = await lookupMedicareGovProviderPlans({ npi: '1174697569', zip: '33177', year: 2027 }, async (url) => {
      assert.match(String(url), /plans\/search/);
      const body = { plans: [{ contract_id: 'H1019', plan_id: '006' }] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
    });
    assert.equal(listed.checked, true);
    assert.deepEqual(listed.listedPlanIds, ['H1019-006']);

    let calls = 0;
    const blocked = await lookupMedicareGovProviderPlans({ npi: '1174697569', zip: '33177', year: 2027 }, async () => {
      calls += 1;
      return { ok: false, status: 403, text: async () => '', json: async () => ({}), error: 'forbidden' };
    });
    assert.ok(calls >= 2, `expected retry, got ${calls}`);
    assert.equal(blocked.checked, false);
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'medicare_gov_blocked');
  });
});

describe('CarePlus PDF freshness HEAD check', () => {
  it('flags when Last-Modified drifted from the stored index', async () => {
    const changes = await checkCareplusPdfFreshness({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: {
          get: (name) => {
            if (String(name).toLowerCase() === 'last-modified') return 'Tue, 01 Dec 2026 00:00:00 GMT';
            if (String(name).toLowerCase() === 'content-length') return '1';
            return '';
          },
        },
      }),
    });
    assert.equal(changes.length, Object.keys(CAREPLUS_PDF_URLS).length);
    assert.ok(changes.every((c) => c.lastModified.includes('Dec 2026')));
  });

  it('is quiet when Last-Modified and size match the stored pdfMeta', async () => {
    const idx = require('../data/careplus-directory-2027.json');
    const changes = await checkCareplusPdfFreshness({
      fetchImpl: async (url) => {
        const key = Object.keys(CAREPLUS_PDF_URLS).find((k) => CAREPLUS_PDF_URLS[k] === url);
        const stored = idx.pdfMeta[key];
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name) => {
              const n = String(name).toLowerCase();
              if (n === 'last-modified') return stored.lastModified;
              if (n === 'content-length') return String(stored.contentLength);
              if (n === 'etag') return stored.etag || '';
              return '';
            },
          },
        };
      },
    });
    assert.deepEqual(changes, []);
  });
});
