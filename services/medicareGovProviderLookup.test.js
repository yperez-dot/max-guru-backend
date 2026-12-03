const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  extractPlanIdsFromSearch,
  extractProviderSearchResult,
  lookupMedicareGovProviderPlans,
  rememberDirectoryConfirmedPlanIds,
  resetMedicareGovProviderLookups,
} = require('./formularyLookup');
const { mergeCompletePdfWithMedicareGov } = require('./medicareGovDirectory');

const ZIP = '33126';
const PITA = '1134157407';
const MITRANI = '1356397020';
const GARCIA = '1548462740';
const CATALOG = [
  'H1019-006', 'H1019-136', 'H1019-148', 'H1032-195', 'H1032-196',
  'H1035-017', 'H1045-001', 'H1290-001', 'H1290-013', 'H1290-037',
];

function planRow(id, coverage) {
  const [contract_id, plan_id] = String(id).split('-');
  return { contract_id, plan_id, ...(coverage ? { provider_coverage: coverage } : {}) };
}

function emptyCoverage(id) {
  return planRow(id, { has_provider_coverage_data: false, providers: [] });
}

function inNetworkCoverage(id, npi) {
  return planRow(id, {
    has_provider_coverage_data: true,
    providers: [{ npi, in_network: true, network_status: 'IN_NETWORK' }],
  });
}

function okFetch(body) {
  return async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  });
}

describe('medicare.gov Plan Compare provider lookup', () => {
  beforeEach(() => resetMedicareGovProviderLookups());
  afterEach(() => resetMedicareGovProviderLookups());

  it('extractPlanIdsFromSearch still reads contract_id + plan_id', () => {
    assert.deepEqual(
      extractPlanIdsFromSearch({ plans: [{ contract_id: 'H1019', plan_id: '6' }, { contract_id: 'H5420', plan_id: '001' }] }),
      ['H1019-006', 'H5420-001'],
    );
  });

  it('extractProviderSearchResult ignores empty provider_coverage (the live ZIP catalog)', () => {
    const json = { plans: CATALOG.map(emptyCoverage) };
    const r = extractProviderSearchResult(json, GARCIA);
    assert.equal(r.coveragePresent, true);
    assert.equal(r.coverageUsable, false);
    assert.equal(r.listedIds.length, 0);
    assert.equal(r.catalogIds.length, CATALOG.length);
  });

  it('extractProviderSearchResult keeps only plans whose providers list this NPI', () => {
    const json = {
      plans: [
        inNetworkCoverage('H4140-022', GARCIA),
        inNetworkCoverage('H1019-006', PITA),
        emptyCoverage('H0982-022'),
      ],
    };
    const garcia = extractProviderSearchResult(json, GARCIA);
    assert.equal(garcia.coverageUsable, true);
    assert.deepEqual(garcia.listedIds, ['H4140-022']);
    const pita = extractProviderSearchResult(json, PITA);
    assert.deepEqual(pita.listedIds, ['H1019-006']);
  });

  it('live-shaped empty coverage is unchecked, not a miss', async () => {
    const r = await lookupMedicareGovProviderPlans(
      { npi: PITA, zip: ZIP, year: 2027 },
      okFetch({ plans: CATALOG.map(emptyCoverage) }),
    );
    assert.equal(r.checked, false);
    assert.deepEqual(r.listedPlanIds, []);
    assert.equal(r.reason, 'medicare_gov_no_provider_coverage');
  });

  it('legacy fixtures without provider_coverage still list those IDs', async () => {
    const r = await lookupMedicareGovProviderPlans(
      { npi: PITA, zip: ZIP, year: 2027 },
      okFetch({ plans: [{ contract_id: 'H1019', plan_id: '006' }] }),
    );
    assert.equal(r.checked, true);
    assert.deepEqual(r.listedPlanIds, ['H1019-006']);
  });

  it('filters listed IDs by NPI when coverage data is present', async () => {
    const r = await lookupMedicareGovProviderPlans(
      { npi: GARCIA, zip: ZIP, year: 2027 },
      okFetch({
        plans: [
          inNetworkCoverage('H4140-022', GARCIA),
          inNetworkCoverage('H5420-001', PITA),
        ],
      }),
    );
    assert.equal(r.checked, true);
    assert.deepEqual(r.listedPlanIds, ['H4140-022']);
  });

  it('identical listed set across NPIs is unchecked', async () => {
    const shared = CATALOG.slice(0, 8);
    const extra = CATALOG[8];
    const bodyFor = (npi) => ({
      plans: [
        ...shared.map((id) => inNetworkCoverage(id, npi)),
        planRow(extra, { has_provider_coverage_data: true, providers: [] }),
      ],
    });
    const pita = await lookupMedicareGovProviderPlans(
      { npi: PITA, zip: ZIP, year: 2027 },
      okFetch(bodyFor(PITA)),
    );
    assert.equal(pita.checked, true);
    assert.deepEqual(pita.listedPlanIds, shared);
    const mitrani = await lookupMedicareGovProviderPlans(
      { npi: MITRANI, zip: ZIP, year: 2027 },
      okFetch(bodyFor(MITRANI)),
    );
    assert.equal(mitrani.checked, false);
    assert.equal(mitrani.reason, 'medicare_gov_identical_across_npis');
    assert.deepEqual(mitrani.listedPlanIds, []);
  });

  it('coverage that lists every catalog plan is treated as unfiltered', async () => {
    const r = await lookupMedicareGovProviderPlans(
      { npi: PITA, zip: ZIP, year: 2027 },
      okFetch({ plans: CATALOG.map((id) => inNetworkCoverage(id, PITA)) }),
    );
    assert.equal(r.checked, false);
    assert.equal(r.reason, 'medicare_gov_unfiltered_catalog');
    assert.deepEqual(r.listedPlanIds, []);
  });

  it('missing a carrier-directory confirm unchecks medicare.gov', async () => {
    rememberDirectoryConfirmedPlanIds({
      npi: GARCIA, zip: ZIP, year: 2027, planIds: ['H4140-022'],
    });
    const r = await lookupMedicareGovProviderPlans(
      { npi: GARCIA, zip: ZIP, year: 2027, knownInPlanIds: ['H4140-022'] },
      okFetch({ plans: [inNetworkCoverage('H1019-006', GARCIA)] }),
    );
    assert.equal(r.checked, false);
    assert.equal(r.reason, 'medicare_gov_contradicts_directory');
    assert.deepEqual(r.listedPlanIds, []);
  });

  it('a coverage miss with no directory confirm is a real checked miss', async () => {
    const r = await lookupMedicareGovProviderPlans(
      { npi: PITA, zip: ZIP, year: 2027 },
      okFetch({
        plans: [
          inNetworkCoverage('H1019-006', GARCIA),
          planRow('H4140-022', { has_provider_coverage_data: true, providers: [] }),
        ],
      }),
    );
    assert.equal(r.checked, true);
    assert.deepEqual(r.listedPlanIds, []);
  });

  it('complete PDF miss + empty coverage does not become bothSourcesMiss (cell stays ❔)', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: false, matches: [] },
      npi: PITA,
      zip: ZIP,
      contractPrefix: 'H4140',
      medicareGovLookup: async () => ({
        checked: false, listedPlanIds: [], reason: 'medicare_gov_no_provider_coverage',
      }),
    });
    assert.equal(Boolean(r.bothSourcesMiss), false);
    assert.equal(r.inNetwork, false);
  });

  it('complete PDF miss + directory contradiction does not become bothSourcesMiss', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: false, matches: [] },
      npi: GARCIA,
      zip: ZIP,
      contractPrefix: 'H0982',
      medicareGovLookup: async () => ({
        checked: false, listedPlanIds: [], reason: 'medicare_gov_contradicts_directory',
      }),
    });
    assert.equal(Boolean(r.bothSourcesMiss), false);
  });

  it('Doctors PDF In still In even when medicare.gov would miss H4140', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: true, matches: [{ npi: GARCIA }], plans: ['H4140-022'] },
      npi: GARCIA,
      zip: ZIP,
      contractPrefix: 'H4140',
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: [] }),
    });
    assert.equal(r.inNetwork, true);
    assert.equal(r.source, 'pdf');
    assert.equal(Boolean(r.bothSourcesMiss), false);
  });
});
