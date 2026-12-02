/**
 * Daily freshness check for every carrier directory PDF Max ships.
 * HEAD first; if the host rejects HEAD (Solis 405) or returns an HTML
 * interstitial, fall back to a Range GET and compare Last-Modified / ETag / size
 * against the stored index `pdfMeta`. Does not rebuild — re-run the matching
 * `scripts/build_*_index.py`.
 */

const CAREPLUS_PDF_URLS = {
  miamiDade: 'https://assets.humana.com/is/content/humana/H1019FLHM01JG27pdf',
  broward: 'https://assets.humana.com/is/content/humana/H1019FLHM01CG27pdf',
  palmBeach: 'https://assets.humana.com/is/content/humana/H1019FLHM01IG27pdf',
};

const DIRECTORY_PDF_SOURCES = [
  { carrier: 'careplus', index: 'careplus-directory-2027.json', key: 'miamiDade', url: CAREPLUS_PDF_URLS.miamiDade },
  { carrier: 'careplus', index: 'careplus-directory-2027.json', key: 'broward', url: CAREPLUS_PDF_URLS.broward },
  { carrier: 'careplus', index: 'careplus-directory-2027.json', key: 'palmBeach', url: CAREPLUS_PDF_URLS.palmBeach },
  { carrier: 'solis', index: 'solis-directory-2027.json', key: 'miamiDade', url: 'https://soliscdrapi.azurewebsites.net/doc/ProvDirecMD_All_Next' },
  { carrier: 'solis', index: 'solis-directory-2027.json', key: 'browardPalmBeach', url: 'https://soliscdrapi.azurewebsites.net/doc/ProvDirecBDPB_All_Next' },
  { carrier: 'solis', index: 'solis-directory-2027.json', key: 'centralFl', url: 'https://soliscdrapi.azurewebsites.net/doc/ProvDirecCFL_All_Next' },
  {
    carrier: 'healthsun',
    index: 'healthsun-directory-2027.json',
    key: 'all',
    url: 'https://healthsun.com/wp-content/uploads/2024/09/ProviderDirectory_2026115144213.pdf',
    referer: 'https://healthsun.com/provider-directory/',
  },
  {
    carrier: 'doctors',
    index: 'doctors-directory-2027.json',
    key: 'miamiDade',
    url: 'https://www.doctorshcp.com/wp-content/uploads/2027_DADE_PROVIDER_DIRECTORY.pdf',
    referer: 'https://www.doctorshcp.com/2027providers/',
  },
  {
    carrier: 'doctors',
    index: 'doctors-directory-2027.json',
    key: 'broward',
    url: 'https://www.doctorshcp.com/wp-content/uploads/2027_BROWARD_PROVIDER_DIRECTORY.pdf',
    referer: 'https://www.doctorshcp.com/2027providers/',
  },
  {
    carrier: 'doctors',
    index: 'doctors-directory-2027.json',
    key: 'tampa',
    url: 'https://www.doctorshcp.com/wp-content/uploads/2027_TAMPA_PROVIDER_DIRECTORY.pdf',
    referer: 'https://www.doctorshcp.com/2027providers/',
  },
  {
    carrier: 'doctors',
    index: 'doctors-directory-2027.json',
    key: 'orlando',
    url: 'https://www.doctorshcp.com/wp-content/uploads/2027_ORLANDO_PROVIDER_DIRECTORY.pdf',
    referer: 'https://www.doctorshcp.com/2027providers/',
  },
  {
    carrier: 'doctors',
    index: 'doctors-directory-2027.json',
    key: 'polk',
    url: 'https://www.doctorshcp.com/wp-content/uploads/2027_POLK_COUNTY_PROVIDER_DIRECTORY.pdf',
    referer: 'https://www.doctorshcp.com/2027providers/',
  },
];

const INDEX_CACHE = {};
function loadIndex(name) {
  if (INDEX_CACHE[name]) return INDEX_CACHE[name];
  try {
    INDEX_CACHE[name] = require(`../data/${name}`);
  } catch (_) {
    INDEX_CACHE[name] = { counties: {}, pdfMeta: {} };
  }
  return INDEX_CACHE[name];
}

function headerGet(res, name) {
  const h = res && res.headers;
  if (!h) return '';
  if (typeof h.get === 'function') return h.get(name) || '';
  const key = Object.keys(h).find((k) => k.toLowerCase() === String(name).toLowerCase());
  return key ? String(h[key] || '') : '';
}

function contentTypeLooksPdf(res) {
  const t = headerGet(res, 'content-type').toLowerCase();
  return !t || t.includes('pdf') || t.includes('octet-stream') || t.includes('binary');
}

async function probePdf(url, { fetchImpl, referer } = {}) {
  const impl = fetchImpl || fetch;
  const headers = { 'User-Agent': 'MaxMedicareGuru/1.0' };
  if (referer) headers.Referer = referer;
  let res = await impl(url, { method: 'HEAD', headers });
  const headOk = res && res.ok && res.status !== 405 && contentTypeLooksPdf(res);
  if (!headOk) {
    res = await impl(url, { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' } });
  }
  return res;
}

function storedAsOf(idx, key) {
  if (key === 'all') {
    const dates = Object.values(idx.counties || {}).map((c) => c && c.asOf).filter(Boolean);
    return dates[0] || null;
  }
  return ((idx.counties || {})[key] || {}).asOf || null;
}

/**
 * Probe every shipped directory PDF. Returns `{ changes, failures }`.
 * `carrier` filters to one index (used by the CarePlus-only wrapper).
 */
async function checkDirectoryPdfFreshness({ fetchImpl, carrier } = {}) {
  const changes = [];
  const failures = [];
  const sources = DIRECTORY_PDF_SOURCES.filter((s) => !carrier || s.carrier === carrier);
  for (const src of sources) {
    const idx = loadIndex(src.index);
    const stored = (idx.pdfMeta || {})[src.key] || {};
    try {
      const res = await probePdf(src.url, { fetchImpl, referer: src.referer });
      const status = res && (res.status || (res.ok ? 200 : 0));
      if (!res || !res.ok || !contentTypeLooksPdf(res)) {
        const reason = !res ? 'no_response' : `http_${status}_${headerGet(res, 'content-type') || 'unknown'}`;
        failures.push({ ...src, reason, status });
        console.warn(`[directory] ${src.carrier}/${src.key} PDF check failed (${reason}).`);
        continue;
      }
      const lastModified = headerGet(res, 'last-modified');
      const etag = headerGet(res, 'etag') || null;
      const contentLength = Number(headerGet(res, 'content-length') || 0) || null;
      const changed = Boolean(
        (lastModified && stored.lastModified && lastModified !== stored.lastModified)
        || (contentLength && stored.contentLength && Number(contentLength) !== Number(stored.contentLength))
        || (etag && stored.etag && etag !== stored.etag)
      );
      if (changed) {
        const row = {
          carrier: src.carrier,
          key: src.key,
          url: src.url,
          lastModified,
          contentLength,
          etag,
          storedAsOf: storedAsOf(idx, src.key),
          stored,
        };
        changes.push(row);
        console.warn(`[directory] ${src.carrier}/${src.key} PDF changed (Last-Modified ${lastModified || 'n/a'}, size ${contentLength || 'n/a'}) vs index asOf ${row.storedAsOf || 'n/a'}. Re-run scripts/build_${src.carrier}_index.py`);
      }
    } catch (err) {
      failures.push({ ...src, reason: (err && err.message) || String(err) });
      console.warn(`[directory] ${src.carrier}/${src.key} PDF check failed: ${(err && err.message) || err}`);
    }
  }
  return { changes, failures };
}

function startDirectoryPdfFreshnessCheck() {
  const enabledVar = process.env.DIRECTORY_PDF_CHECK_ENABLED || process.env.CAREPLUS_PDF_CHECK_ENABLED || 'true';
  const disabled = /^(0|false|off|no)$/i.test(String(enabledVar));
  if (disabled) {
    console.log('[directory] PDF freshness check disabled');
    return;
  }
  const hours = Math.max(1, Number(process.env.DIRECTORY_PDF_CHECK_HOURS || process.env.CAREPLUS_PDF_CHECK_HOURS || 24));
  const intervalMs = hours * 60 * 60 * 1000;
  const startupDelayMs = Number(process.env.DIRECTORY_PDF_CHECK_STARTUP_DELAY_MS || process.env.CAREPLUS_PDF_CHECK_STARTUP_DELAY_MS || 8000);
  const run = () => checkDirectoryPdfFreshness().catch((err) => {
    console.warn('[directory] PDF freshness check failed:', (err && err.message) || err);
  });
  setTimeout(run, startupDelayMs);
  setInterval(run, intervalMs).unref?.();
  console.log(`[directory] PDF freshness check every ${hours}h (startup in ${startupDelayMs}ms; CarePlus, Solis, HealthSun, Doctors)`);
}

module.exports = {
  CAREPLUS_PDF_URLS,
  DIRECTORY_PDF_SOURCES,
  checkDirectoryPdfFreshness,
  startDirectoryPdfFreshnessCheck,
  probePdf,
};
