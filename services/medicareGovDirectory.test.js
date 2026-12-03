const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  skipLiveMedicareGov,
  mergePartialPdfWithMedicareGov,
  mergeCompletePdfWithMedicareGov,
  mergeGuestMissWithMedicareGov,
} = require('./medicareGovDirectory');

describe('medicare.gov second source for carrier directories', () => {
  const pdfMiss = { status: 'checked', inNetwork: false, matches: [], partialList: true, county: 'miamiDade' };

  it('skips live medicare.gov inside node:test unless a lookup is injected', () => {
    const { runningUnderNodeTest } = require('./medicareGovDirectory');
    assert.equal(runningUnderNodeTest(), true);
    assert.equal(skipLiveMedicareGov({}), true);
    assert.equal(skipLiveMedicareGov({ medicareGovLookup: async () => ({}) }), false);
  });

  it('partial PDF miss + medicare.gov miss → bothSourcesMiss', async () => {
    const r = await mergePartialPdfWithMedicareGov({
      pdf: pdfMiss,
      npi: '1174697569',
      zip: '33177',
      contractPrefix: 'H1019',
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: [] }),
    });
    assert.equal(r.bothSourcesMiss, true);
    assert.equal(r.inNetwork, false);
  });

  it('partial PDF miss + medicare.gov blocked → not bothSourcesMiss', async () => {
    const r = await mergePartialPdfWithMedicareGov({
      pdf: pdfMiss,
      npi: '1174697569',
      zip: '33177',
      contractPrefix: 'H5431',
      medicareGovLookup: async () => ({ checked: false, blocked: true, listedPlanIds: [] }),
    });
    assert.equal(Boolean(r.bothSourcesMiss), false);
    assert.equal(r.medicareGovBlocked, true);
  });

  it('complete PDF miss without medicare.gov is not bothSourcesMiss (cell stays ❔)', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: false, matches: [] },
      npi: '1174697569',
      zip: '33172',
      contractPrefix: 'H0982',
    });
    assert.equal(r.inNetwork, false);
    assert.equal(Boolean(r.bothSourcesMiss), false);
    assert.equal(r.status, 'checked');
  });

  it('medicare.gov listed IDs mark a complete-PDF miss In at plan level', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: false, matches: [] },
      npi: '1174697569',
      zip: '33172',
      contractPrefix: 'H0982',
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: ['H0982-007', 'H1019-006'] }),
    });
    assert.equal(r.inNetwork, true);
    assert.equal(r.planLevelOnly, true);
    assert.deepEqual(r.plans, ['H0982-007']);
  });

  it('Doctors H4140 PDF miss + medicare.gov miss → bothSourcesMiss', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: false, matches: [], source: 'pdf_miss' },
      npi: '1134157407',
      zip: '33126',
      contractPrefix: 'H4140',
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: [] }),
    });
    assert.equal(r.bothSourcesMiss, true);
    assert.equal(r.inNetwork, false);
  });

  it('guest miss + skipped medicare.gov drops outOfNetworkPlans (cell stays ❔)', async () => {
    const r = await mergeGuestMissWithMedicareGov({
      guest: { inNetwork: false, plans: [], outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'], source: 'guest' },
      npi: '1356397020',
      zip: '33126',
      contractPrefix: 'H5420',
      askedIds: ['H5420-001'],
    });
    assert.equal(Boolean(r.bothSourcesMiss), false);
    assert.deepEqual(r.outOfNetworkPlans, []);
  });

  it('guest miss + medicare.gov miss is bothSourcesMiss', async () => {
    const r = await mergeGuestMissWithMedicareGov({
      guest: { inNetwork: false, plans: [], outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'], source: 'guest' },
      npi: '1356397020',
      zip: '33126',
      contractPrefix: 'H5420',
      askedIds: ['H5420-001'],
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: [] }),
    });
    assert.equal(r.bothSourcesMiss, true);
  });

  it('complete PDF miss + medicare.gov empty coverage stays ❔, never ❌', async () => {
    const r = await mergeCompletePdfWithMedicareGov({
      pdf: { status: 'checked', inNetwork: false, matches: [], source: 'pdf_miss' },
      npi: '1134157407',
      zip: '33126',
      contractPrefix: 'H4140',
      medicareGovLookup: async () => ({
        checked: false, listedPlanIds: [], reason: 'medicare_gov_no_provider_coverage',
      }),
    });
    assert.equal(Boolean(r.bothSourcesMiss), false);
    assert.equal(r.inNetwork, false);
  });

  it('guest miss + medicare.gov listing is In at plan level', async () => {
    const r = await mergeGuestMissWithMedicareGov({
      guest: { inNetwork: false, plans: [], outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'], source: 'guest' },
      npi: '1235136151',
      zip: '33126',
      contractPrefix: 'H5420',
      askedIds: ['H5420-001'],
      medicareGovLookup: async () => ({ checked: true, listedPlanIds: ['H5420-001'] }),
    });
    assert.equal(r.inNetwork, true);
    assert.equal(r.planLevelOnly, true);
    assert.deepEqual(r.outOfNetworkPlans, []);
  });
});
