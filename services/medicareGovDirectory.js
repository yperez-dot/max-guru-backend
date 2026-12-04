/**
 * Second-source medicare.gov Plan Compare lookup for carrier PDF directories.
 *
 * Live calls are skipped in `node:test` (and when a custom fetchImpl is passed)
 * so unit tests never hit medicare.gov. Inject `medicareGovLookup` to simulate.
 */

function cmsId9(id) {
  const m = String(id || '').toUpperCase().match(/^(H\d{4}-\d{3})/);
  return m ? m[1] : '';
}

function runningUnderNodeTest() {
  if (process.env.NODE_TEST_CONTEXT) return true;
  if (process.execArgv.some((a) => a === '--test' || String(a).startsWith('--test'))) return true;
  if (process.argv.includes('--test')) return true;
  return false;
}

function skipLiveMedicareGov({ fetchImpl, medicareGovLookup } = {}) {
  if (typeof medicareGovLookup === 'function') return false;
  if (runningUnderNodeTest()) return true;
  if (fetchImpl && fetchImpl !== fetch) return true;
  return false;
}

async function lookupCarrierMedicareGovPlans({
  npi, zip, year = 2027, contractPrefix, fetchImpl, medicareGovLookup, knownInPlanIds,
} = {}) {
  if (!npi) return { checked: false, listedPlanIds: [], skipped: true, reason: 'no_npi' };
  if (skipLiveMedicareGov({ fetchImpl, medicareGovLookup })) {
    return { checked: false, listedPlanIds: [], skipped: true, reason: 'skipped' };
  }
  const lookup = typeof medicareGovLookup === 'function'
    ? medicareGovLookup
    : require('./formularyLookup').lookupMedicareGovProviderPlans;
  try {
    const r = await lookup({ npi, zip, year, knownInPlanIds });
    const prefix = String(contractPrefix || '').toUpperCase();
    const ids = (r.listedPlanIds || []).map(cmsId9).filter((id) => id && (!prefix || id.startsWith(prefix)));
    return { ...r, listedPlanIds: ids };
  } catch (_) {
    return { checked: false, listedPlanIds: [], blocked: true, reason: 'medicare_gov_blocked' };
  }
}

/**
 * Partial PDF (CarePlus / HealthSun): listed in PDF → In; listed on medicare.gov
 * for this contract → In (plan-level); both checked and neither lists → bothSourcesMiss
 * (the table turns that into ❌). If either source was not actually checked, leave
 * the PDF miss as not confirmed.
 */
async function mergePartialPdfWithMedicareGov({
  pdf, npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, askedIds = [], knownInPlanIds,
} = {}) {
  const base = {
    ...(pdf || {}),
    plans: (pdf && pdf.plans) || [],
    outOfNetworkPlans: [],
    bothSourcesMiss: false,
    partialList: true,
  };
  if (pdf && pdf.inNetwork) {
    registerDirectoryConfirm({ npi, zip, year, pdf, contractPrefix });
    return { ...base, source: 'pdf' };
  }
  if (!pdf || pdf.status !== 'checked') return { ...base, source: 'pdf' };
  const mgov = await lookupCarrierMedicareGovPlans({
    npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, knownInPlanIds,
  });
  const ids = mgov.listedPlanIds || [];
  const asked = (askedIds || []).map(cmsId9).filter(Boolean);
  const forAsk = asked.length ? ids.filter((id) => asked.includes(id)) : ids;
  if (forAsk.length) {
    return {
      ...base,
      inNetwork: true,
      plans: forAsk,
      source: 'medicare.gov',
      planLevelOnly: true,
      medicareGovPlanIds: forAsk,
    };
  }
  if (mgov.blocked) {
    return { ...base, inNetwork: false, medicareGovBlocked: true, source: 'pdf' };
  }
  if (mgov.checked) {
    return { ...base, inNetwork: false, bothSourcesMiss: true, source: 'pdf+medicare.gov' };
  }
  return {
    ...base,
    source: 'pdf',
    medicareGovNoProviderCoverage: mgov.reason === 'medicare_gov_no_provider_coverage',
  };
}

/**
 * Complete PDF (Solis): a miss is Out only when medicare.gov was also actually
 * checked and missed (Yahoska / Mr. Paredes, 2026-12-03). A skipped or blocked
 * medicare.gov check stays ❔, never ❌.
 */
function registerDirectoryConfirm({ npi, zip, year, pdf, contractPrefix }) {
  if (!npi) return;
  const planIds = [
    ...((pdf && pdf.plans) || []),
    contractPrefix,
  ].filter(Boolean);
  try {
    require('./formularyLookup').rememberDirectoryConfirmedPlanIds({ npi, zip, year, planIds });
  } catch (_) { /* lookup module missing in isolated tests */ }
}

async function mergeCompletePdfWithMedicareGov({
  pdf, npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, knownInPlanIds,
} = {}) {
  const base = { ...(pdf || {}), bothSourcesMiss: false };
  if (pdf && pdf.inNetwork) {
    registerDirectoryConfirm({ npi, zip, year, pdf, contractPrefix });
    return { ...base, source: 'pdf' };
  }
  if (!pdf || pdf.status !== 'checked') return { ...base, source: 'pdf' };
  const mgov = await lookupCarrierMedicareGovPlans({
    npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, knownInPlanIds,
  });
  const ids = mgov.listedPlanIds || [];
  if (ids.length) {
    return {
      ...base,
      inNetwork: true,
      plans: ids,
      source: 'medicare.gov',
      planLevelOnly: true,
      medicareGovPlanIds: ids,
    };
  }
  if (mgov.checked) {
    return { ...base, bothSourcesMiss: true, source: 'pdf+medicare.gov' };
  }
  if (mgov.blocked) {
    return { ...base, medicareGovBlocked: true, source: 'pdf' };
  }
  return {
    ...base,
    source: 'pdf',
    medicareGovNoProviderCoverage: mgov.reason === 'medicare_gov_no_provider_coverage',
  };
}

/**
 * Guest directory miss (UHC / Humana): ❌ only when medicare.gov was also checked
 * and missed. A skipped check drops outOfNetworkPlans so the cell stays ❔.
 */
async function mergeGuestMissWithMedicareGov({
  guest, npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, askedIds = [], knownInPlanIds,
} = {}) {
  const base = { ...(guest || {}), bothSourcesMiss: false };
  if (guest && guest.error) return base;
  if (guest && guest.inNetwork) {
    registerDirectoryConfirm({ npi, zip, year, pdf: guest, contractPrefix });
    return { ...base, source: guest.source || 'guest' };
  }
  const mgov = await lookupCarrierMedicareGovPlans({
    npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, knownInPlanIds,
  });
  const ids = mgov.listedPlanIds || [];
  const asked = (askedIds || []).map(cmsId9).filter(Boolean);
  const prefix = String(contractPrefix || '').toUpperCase();
  const forAsk = asked.length
    ? ids.filter((id) => asked.includes(id) || (prefix && id.startsWith(prefix)))
    : (prefix ? ids.filter((id) => id.startsWith(prefix)) : ids);
  if (forAsk.length) {
    return {
      ...base,
      inNetwork: true,
      plans: forAsk,
      outOfNetworkPlans: [],
      source: 'medicare.gov',
      planLevelOnly: true,
      medicareGovPlanIds: forAsk,
    };
  }
  if (mgov.checked) {
    return { ...base, bothSourcesMiss: true, source: 'guest+medicare.gov' };
  }
  if (mgov.blocked) {
    return { ...base, outOfNetworkPlans: [], medicareGovBlocked: true, source: guest.source || 'guest' };
  }
  return {
    ...base,
    outOfNetworkPlans: [],
    source: guest.source || 'guest',
    medicareGovNoProviderCoverage: mgov.reason === 'medicare_gov_no_provider_coverage',
  };
}

module.exports = {
  cmsId9,
  skipLiveMedicareGov,
  runningUnderNodeTest,
  lookupCarrierMedicareGovPlans,
  mergePartialPdfWithMedicareGov,
  mergeCompletePdfWithMedicareGov,
  mergeGuestMissWithMedicareGov,
};
