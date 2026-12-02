/**
 * CarePlus Health Plans (H1019) 2027 provider directory — name index.
 *
 * Sunfire does not reliably return CarePlus networks (and an empty Sunfire answer is never an Out).
 * The 2027 county PDFs (assets.humana.com H1019FLHM01{JG,CG,IG}27pdf) end with an alphabetical
 * index; scripts/build_careplus_index.py turns it into data/careplus-directory-2027.json.
 * No NPIs → match by name (same rules as Solis). Guest Find Care is the live check; this PDF
 * index plus medicare.gov Plan Compare (by NPI) are the fallbacks when guest fails.
 *
 * The PDF says "This is a partial list". So:
 *   - LISTED  → In (every CarePlus plan in that county shares the one directory).
 *   - not listed → "checked, not confirmed" — NEVER Out. When medicare.gov was also checked
 *     and also missed, the cell is "❔ not in CarePlus directory or medicare.gov" (still never ❌).
 *   - county with no index → unavailable (❔ unchecked).
 */

const { fipsForZip, samePerson } = require('./solisDirectory');

let INDEX = null;
function loadIndex() {
  if (INDEX) return INDEX;
  try {
    INDEX = require('../data/careplus-directory-2027.json');
  } catch (_) {
    INDEX = { counties: {} };
  }
  return INDEX;
}

const COUNTY_LABEL = { miamiDade: 'Miami-Dade', broward: 'Broward', palmBeach: 'Palm Beach' };

function countyKeyForZip(zip) {
  let county = '';
  try { county = require('./comparisonRules').countyForZip(zip); } catch (_) { county = ''; }
  if (county === 'Miami-Dade') return 'miamiDade';
  if (county === 'Broward') return 'broward';
  if (/palm/i.test(county)) return 'palmBeach';
  const fips = fipsForZip(zip);
  if (fips === '12086') return 'miamiDade';
  if (fips === '12011') return 'broward';
  if (fips === '12099') return 'palmBeach';
  return null;
}

/**
 * → { status: 'checked'|'unavailable', inNetwork, matches: [{name, pages, county}], county, asOf, partialList: true }
 */
function careplusCheck({ firstName, middleName, lastName, zip } = {}) {
  const idx = loadIndex();
  const key = countyKeyForZip(zip);
  const county = key && idx.counties && idx.counties[key];
  if (!county || !lastName || !firstName) {
    return { status: 'unavailable', inNetwork: false, matches: [], county: key || '', partialList: true };
  }
  const matches = [];
  for (const e of county.people || []) {
    if (samePerson(e, { first: firstName, middle: middleName, last: lastName })) {
      matches.push({ name: `${e.last}, ${e.first}${e.cred ? ` ${e.cred}` : ''}`, pages: e.pages, county: key });
    }
  }
  return { status: 'checked', inNetwork: matches.length > 0, matches, county: key, asOf: county.asOf || null, partialList: true };
}

const CAREPLUS_PDF_URLS = {
  miamiDade: 'https://assets.humana.com/is/content/humana/H1019FLHM01JG27pdf',
  broward: 'https://assets.humana.com/is/content/humana/H1019FLHM01CG27pdf',
  palmBeach: 'https://assets.humana.com/is/content/humana/H1019FLHM01IG27pdf',
};

function headerGet(res, name) {
  const h = res && res.headers;
  if (!h) return '';
  if (typeof h.get === 'function') return h.get(name) || '';
  const key = Object.keys(h).find((k) => k.toLowerCase() === String(name).toLowerCase());
  return key ? String(h[key] || '') : '';
}

function careplusIndexAsOfLabel() {
  const idx = loadIndex();
  const dates = Object.values(idx.counties || {}).map((c) => c.asOf).filter(Boolean);
  if (!dates.length) return '';
  const uniq = [...new Set(dates)];
  const toKey = (s) => {
    const m = String(s).match(/(\d{2})\/(\d{2})\/(\d{4})/);
    return m ? `${m[3]}${m[1]}${m[2]}` : s;
  };
  uniq.sort((a, b) => toKey(b).localeCompare(toKey(a)));
  return uniq[0];
}

/**
 * HEAD the three Humana CarePlus PDFs and log when Last-Modified / ETag / size
 * drifted from the stored index. Does not rebuild — re-run
 * `python3 scripts/build_careplus_index.py`.
 */
async function checkCareplusPdfFreshness({ fetchImpl } = {}) {
  const impl = fetchImpl || fetch;
  const idx = loadIndex();
  const meta = idx.pdfMeta || {};
  const changes = [];
  for (const [key, url] of Object.entries(CAREPLUS_PDF_URLS)) {
    try {
      const res = await impl(url, { method: 'HEAD', headers: { 'User-Agent': 'MaxMedicareGuru/1.0' } });
      const lastModified = headerGet(res, 'last-modified');
      const etag = headerGet(res, 'etag') || null;
      const contentLength = Number(headerGet(res, 'content-length') || 0) || null;
      const stored = meta[key] || {};
      const changed = Boolean(
        (lastModified && stored.lastModified && lastModified !== stored.lastModified)
        || (contentLength && stored.contentLength && Number(contentLength) !== Number(stored.contentLength))
        || (etag && stored.etag && etag !== stored.etag)
      );
      if (changed) {
        const storedAsOf = ((idx.counties || {})[key] || {}).asOf || null;
        changes.push({ key, url, lastModified, contentLength, etag, storedAsOf, stored });
        console.warn(`[careplus] ${key} PDF changed (Last-Modified ${lastModified || 'n/a'}, size ${contentLength || 'n/a'}) vs index asOf ${storedAsOf || 'n/a'}. Re-run python3 scripts/build_careplus_index.py`);
      }
    } catch (err) {
      console.warn(`[careplus] ${key} PDF HEAD failed: ${(err && err.message) || err}`);
    }
  }
  return changes;
}

function startCareplusPdfFreshnessCheck() {
  const disabled = /^(0|false|off|no)$/i.test(String(process.env.CAREPLUS_PDF_CHECK_ENABLED || 'true'));
  if (disabled) {
    console.log('[careplus] PDF freshness check disabled via CAREPLUS_PDF_CHECK_ENABLED');
    return;
  }
  const hours = Math.max(1, Number(process.env.CAREPLUS_PDF_CHECK_HOURS || 24));
  const intervalMs = hours * 60 * 60 * 1000;
  const startupDelayMs = Number(process.env.CAREPLUS_PDF_CHECK_STARTUP_DELAY_MS || 8000);
  setTimeout(() => {
    checkCareplusPdfFreshness().catch((err) => {
      console.warn('[careplus] PDF freshness check failed:', (err && err.message) || err);
    });
  }, startupDelayMs);
  setInterval(() => {
    checkCareplusPdfFreshness().catch((err) => {
      console.warn('[careplus] PDF freshness check failed:', (err && err.message) || err);
    });
  }, intervalMs).unref?.();
  console.log(`[careplus] PDF freshness HEAD every ${hours}h (startup in ${startupDelayMs}ms)`);
}

module.exports = {
  careplusCheck,
  countyKeyForZip,
  COUNTY_LABEL,
  CAREPLUS_PDF_URLS,
  careplusIndexAsOfLabel,
  checkCareplusPdfFreshness,
  startCareplusPdfFreshnessCheck,
};
