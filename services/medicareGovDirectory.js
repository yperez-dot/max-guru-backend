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
  npi, zip, year = 2027, contractPrefix, fetchImpl, medicareGovLookup,
} = {}) {
  if (!npi) return { checked: false, listedPlanIds: [], skipped: true, reason: 'no_npi' };
  if (skipLiveMedicareGov({ fetchImpl, medicareGovLookup })) {
    return { checked: false, listedPlanIds: [], skipped: true, reason: 'skipped' };
  }
  const lookup = typeof medicareGovLookup === 'function'
    ? medicareGovLookup
    : require('./formularyLookup').lookupMedicareGovProviderPlans;
  try {
    const r = await lookup({ npi, zip, year });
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
  pdf, npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup, askedIds = [],
} = {}) {
  const base = {
    ...(pdf || {}),
    plans: (pdf && pdf.plans) || [],
    outOfNetworkPlans: [],
    bothSourcesMiss: false,
    partialList: true,
  };
  if (pdf && pdf.inNetwork) return { ...base, source: 'pdf' };
  if (!pdf || pdf.status !== 'checked') return { ...base, source: 'pdf' };
  const mgov = await lookupCarrierMedicareGovPlans({
    npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup,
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
  return { ...base, source: 'pdf' };
}

/**
 * Complete PDF (Solis): miss is already Out. medicare.gov can still mark a listed
 * plan In; a blocked/skipped check must not turn that Out into ❔.
 */
async function mergeCompletePdfWithMedicareGov({
  pdf, npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup,
} = {}) {
  const base = { ...(pdf || {}), bothSourcesMiss: false };
  if (pdf && pdf.inNetwork) return { ...base, source: 'pdf' };
  if (!pdf || pdf.status !== 'checked') return { ...base, source: 'pdf' };
  const mgov = await lookupCarrierMedicareGovPlans({
    npi, zip, year, contractPrefix, fetchImpl, medicareGovLookup,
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
  return { ...base, source: 'pdf' };
}

module.exports = {
  cmsId9,
  skipLiveMedicareGov,
  runningUnderNodeTest,
  lookupCarrierMedicareGovPlans,
  mergePartialPdfWithMedicareGov,
  mergeCompletePdfWithMedicareGov,
};
