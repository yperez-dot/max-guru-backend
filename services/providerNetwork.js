// services/providerNetwork.js — lookup_provider_network engine.
//
// Padron-style asks (8 doctors + ZIP in one send) used to run every doctor,
// every NPI and Sunfire one after another, so /chat hit its deadline before
// half the doctors finished. This module:
//   - runs all doctors in a batch at once, and all NPIs of a doctor at once
//   - runs FHIR / Doctors / Aetna / Simply / UHC / Humana / Sunfire side by side
//   - bounds everything by an absolute deadline and returns a partial result
//     (finished carriers + "NOT CONFIRMED" for the rest) instead of hanging
//   - caches finished doctors for 30 min, and lets a lookup that was cut off
//     keep running in the background so "send the same ask again" is instant.
// A failed or timed-out check is never out-of-network.

const doctorsHcp = require('./doctorsHcp');
const { queryDoctorsHcp, PLAN_LABEL: DOCTORS_PLAN_LABEL } = doctorsHcp;
const formatDoctorsNetworkLine = typeof doctorsHcp.formatDoctorsNetworkLine === 'function'
  ? doctorsHcp.formatDoctorsNetworkLine
  : () => '';
const { queryAetnaPublic, CARRIER_LABEL: AETNA_PLAN_LABEL } = require('./aetnaPublicSearch');
const { querySimplyFindcare, CARRIER_LABEL: SIMPLY_PLAN_LABEL } = require('./simplyFindcare');
const {
  queryUhcGuest,
  CARRIER_LABEL: UHC_PLAN_LABEL,
  PLAN_YEAR: UHC_PLAN_YEAR,
  formatUhcAgentNote,
} = require('./uhcGuestSearch');
const {
  queryHumanaFindcare,
  CARRIER_LABEL: HUMANA_PLAN_LABEL,
  isHumanaLabel,
  formatHumanaAgentNote,
} = require('./humanaFindcare');
const solisDirectory = require('./solisDirectory');
const { formatSolisNote } = solisDirectory;
const SOLIS_COUNTY = solisDirectory.COUNTY_LABEL || {};
const SOLIS_LABEL = 'Solis Health Plans';
const careplusDirectory = require('./careplusDirectory');
const CAREPLUS_LABEL = 'CarePlus';
const CAREPLUS_COUNTY = careplusDirectory.COUNTY_LABEL;
const CAREPLUS_UNAVAILABLE = { status: 'unavailable', inNetwork: false, matches: [], plans: [], outOfNetworkPlans: [], partialList: true, error: 'unavailable' };
const CAREPLUS_SKIPPED = { status: 'skipped', inNetwork: false, matches: [], plans: [], outOfNetworkPlans: [], partialList: true, error: null, source: 'skipped' };
// HealthSun: name match against the 2027 directory PDF index (no NPIs). Listed → In; not listed →
// not confirmed, never Out (services/healthsunDirectory.js).
const healthsunDirectory = require('./healthsunDirectory');
const {
  mergePartialPdfWithMedicareGov,
  mergeCompletePdfWithMedicareGov,
  mergeGuestMissWithMedicareGov,
} = require('./medicareGovDirectory');
const HEALTHSUN_LABEL = 'HealthSun';
const HEALTHSUN_COUNTY = healthsunDirectory.COUNTY_LABEL;
const HEALTHSUN_UNAVAILABLE = { status: 'unavailable', inNetwork: false, matches: [], partialList: true };
function healthsunFor(rec, zip, planYear) {
  if (Number(planYear) === 2026 || rec.isOrg) return HEALTHSUN_UNAVAILABLE;
  try {
    return healthsunDirectory.healthsunCheck({ firstName: rec.firstName, middleName: rec.middleName, lastName: rec.lastName, zip });
  } catch (_) {
    return HEALTHSUN_UNAVAILABLE;
  }
}
function careplusFor(rec, zip, planYear, guestPlanIds) {
  if (Number(planYear) === 2026) return Promise.resolve(CAREPLUS_UNAVAILABLE);
  const ids = (guestPlanIds || []).map((id) => String(id).toUpperCase());
  // Named Humana/UHC/… columns: don't wait on CarePlus Find Care (and don't mark the doctor
  // timed-out when that guest call hangs). Ranking (no IDs) and H1019 columns still query.
  if (ids.length && !ids.some((id) => id.slice(0, 5) === 'H1019')) return Promise.resolve(CAREPLUS_SKIPPED);
  // Lazy require so providerNetwork.test.js can stub careplusFindcare after this file loaded.
  const { queryCareplusFindcare } = require('./careplusFindcare');
  return queryCareplusFindcare(rec.npi, {
    zip,
    year: planYear,
    planIds: guestPlanIds,
    firstName: rec.firstName,
    middleName: rec.middleName,
    lastName: rec.lastName,
  }).catch(() => CAREPLUS_UNAVAILABLE);
}
const SOLIS_UNAVAILABLE = { status: 'unavailable', inNetwork: false, matches: [] };
function solisFor(rec, zip, planYear) {
  if (Number(planYear) === 2026 || typeof solisDirectory.solisCheck !== 'function') return SOLIS_UNAVAILABLE;
  try {
    return solisDirectory.solisCheck({ firstName: rec.firstName, middleName: rec.middleName, lastName: rec.lastName, zip });
  } catch (_) {
    return SOLIS_UNAVAILABLE;
  }
}
const npiRegistryMod = require('./npiRegistry');
const { resolveNpiRecords, displayName, allLocationAddresses, cleanDoctorQuery, suggestSimilarProviders, parseName, spellingDistance } = npiRegistryMod;
const extractNpi = (x) => ((String(x || '').match(/\b(\d{10})\b/) || [])[1] || '');
const sameNameCandidates = (...a) => (typeof npiRegistryMod.sameNameCandidates === 'function' ? npiRegistryMod.sameNameCandidates(...a) : []);
const extractAskedSpecialty = (name) => (typeof npiRegistryMod.extractAskedSpecialty === 'function' ? npiRegistryMod.extractAskedSpecialty(name) : '');
const selectNpiRecords = (...a) => (typeof npiRegistryMod.selectNpiRecords === 'function' ? npiRegistryMod.selectNpiRecords(...a) : { pick: a[0] || [], ask: [] });
const sameNameDirectoryHit = (...a) => (typeof npiRegistryMod.sameNameDirectoryHit === 'function' ? npiRegistryMod.sameNameDirectoryHit(...a) : null);
const specialtyAgrees = (...a) => (typeof npiRegistryMod.specialtyAgrees === 'function' ? npiRegistryMod.specialtyAgrees(...a) : null);
const DENTAL_HINT_RE = /\b(?:dds|d\.d\.s|dmd|d\.m\.d|dentist\w*|dentisry|dental)\b/i;
const { conversationAskText } = require('./planYear');
const { batchSummaryForModel, narrowingAnswered, comparisonAskText, selectComparison, renderedAnswer, dedupeDoctorRows } = require('./doctorPlanNarrow');
const { medsFromAsk } = require('./comparisonRules');
const { drugTokensInText } = require('./drugNames');
// Time held back from the doctor checks so listed meds still get priced in the same chat turn.
const MEDS_RESERVE_MS = Number(process.env.MAX_CHAT_MEDS_RESERVE_MS || 20_000);
const {
  querySunfireProviderList,
  inNetworkLabelsFromSunfirePlans,
} = require('./sunfireProvider');

let SUNFIRE_PLAN_MAP = {};
try {
  SUNFIRE_PLAN_MAP = require('./sunfire-id-map.json');
} catch (_) {
  SUNFIRE_PLAN_MAP = {};
}

const { devotedNetworkRefs, devotedPlanVerdicts, devotedPlanNetwork } = require('./devotedNetworks');
// Dentists: checked in each plan's dental network only (services/dentalDirectory.js), never the medical directories.
const dentalDirectory = require('./dentalDirectory');

const FHIR_CARRIERS = [
  { name: 'Florida Blue', key: 'flblue', base: 'https://apigw.bcbsfl.com/interop/interop-developer-portal/emr/api/v1/fhir' },
  { name: 'Cigna', key: 'cigna', base: 'https://fhir.cigna.com/ProviderDirectory/v1' },
  { name: 'HealthSun', key: 'healthsun', base: 'https://api.aaneelconnect.com/cms/r4/providerdirectory', extra: 'payer-id=8d4e5e9ec9c64b1a9db68fbec4bd6f95' },
  { name: 'Devoted Health', key: 'devoted', base: 'https://fhir.devoted.com/fhir' },
];

const SINGLE_NPI_CAP = Number(process.env.MAX_PROVIDER_NPI_CAP || 3);
const BATCH_NPI_CAP = Number(process.env.MAX_PROVIDER_BATCH_NPI_CAP || 2);
const BATCH_MAX_DOCTORS = Number(process.env.MAX_PROVIDER_BATCH_MAX || 12);
const CARRIER_CONCURRENCY = Number(process.env.MAX_PROVIDER_CARRIER_CONCURRENCY || 8);
const SUNFIRE_TIMEOUT_MS = Number(process.env.MAX_SUNFIRE_PROVIDER_DOCTOR_TIMEOUT_MS || 6000);
const CACHE_TTL_MS = Number(process.env.MAX_PROVIDER_CACHE_MS || 30 * 60 * 1000);
const DEFAULT_BUDGET_MS = 90_000;

const NOT_CONFIRMED = 'NOT CONFIRMED';
// Log every directory answer (status + hit count) — set MAX_DIRECTORY_DEBUG=1 on Railway.
const DIRECTORY_DEBUG = /^(1|true|yes)$/i.test(String(process.env.MAX_DIRECTORY_DEBUG || ''));

function sunfireEnabled() {
  return String(process.env.MAX_SUNFIRE_PROVIDER_LOOKUP || 'on').toLowerCase() !== 'off';
}

// ─── small helpers ──────────────────────────────────────────────────────────

/** Simple per-key concurrency limiter so 8 doctors × 2 NPIs don't open 16 Humana searches at once. */
function createLimiter(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limit || !queue.length) return;
    active += 1;
    // Lowest priority number first (each doctor's best NPI = 0), FIFO within a priority.
    let pick = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].priority < queue[pick].priority) pick = i;
    const { fn, resolve, reject } = queue.splice(pick, 1)[0];
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active -= 1;
        next();
      });
  };
  return (fn, priority = 0) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject, priority: Number(priority) || 0 });
    next();
  });
}

const limiters = {};
// Doctors HealthCare rejects bursts (HTTP 404) — keep its calls to a trickle.
const PER_CARRIER_CONCURRENCY = { doctors: Number(process.env.MAX_DOCTORS_HCP_CONCURRENCY || 2) };
function limited(key, fn, priority = 0) {
  if (!limiters[key]) limiters[key] = createLimiter(Math.max(1, PER_CARRIER_CONCURRENCY[key] || CARRIER_CONCURRENCY));
  return limiters[key](fn, priority);
}

/** Resolve with `promise`, or with `onTimeout()` once `deadlineAt` passes. The promise keeps running. */
function raceDeadline(promise, deadlineAt, onTimeout, { unref = false } = {}) {
  const ms = Math.max(0, deadlineAt - Date.now());
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
    // A background re-check's wait never keeps the process alive on its own.
    if (unref && timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function normalizeNpi(value) {
  const m = String(value || '').match(/\b(\d{10})\b/);
  return m ? m[1] : '';
}

// ─── cache ──────────────────────────────────────────────────────────────────

const cache = new Map();

/**
 * Every CMS plan ID in the given values (strings, comma lists, arrays), unique, upper-case.
 * "H1036-054C, H1036-305, H1045-001" is three plans — not just the first one.
 */
function planIdsFrom(...values) {
  const out = [];
  const walk = (v) => {
    if (v == null) return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    for (const m of String(v).matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)) {
      const id = m[1].toUpperCase();
      if (!out.some((x) => x.slice(0, 9) === id.slice(0, 9))) out.push(id);
    }
  };
  values.forEach(walk);
  return out;
}

/**
 * Plan IDs the UHC / Humana guest checks are limited to. The tool's planId often names
 * only one carrier's plan (H1036-054C), so the plans of the comparison she asked for
 * (her current UHC H1045-001) are added — otherwise UHC checks nothing and every UHC
 * column reads "not confirmed" (Maura, 2026-10-07).
 *
 * AutoTool follow-up and the compare card often omit planIds. When the ask already names
 * the comparison (Named plan set / Her current plan), use those IDs — checking every THEI
 * UHC plan times out and the current plan stays ❔ unchecked (Joan Benjamin, 2026-11-19).
 * Rank-all / C-SNP still returns [] so every county plan is checked plan-level.
 */
function guestPlanIdsFor(toolIds, askText) {
  // A ranking / "run her drs on the C-SNPs" ask needs every county plan checked plan-level — a
  // tool planId naming one plan would leave the C-SNP columns carrier-level only (Maura, 2026-10-07).
  const t = String(askText || '');
  if (/^Rank all eligible plans\.$/m.test(t)) return [];
  // comparisonAskText prepends the loaded workup, so every ID in the blob is not the
  // comparison. Named plan set / current / added are the columns to check (Joan Benjamin,
  // 2026-11-19: CarePlus stayed in the guest list after it was removed).
  const namedIds = planIdsFrom((t.match(/^Named plan set:\s*(.+)$/m) || [])[1]);
  const current = planIdsFrom((t.match(/^Her current plan:\s*(.+)$/m) || [])[1]);
  const added = planIdsFrom((t.match(/^Plans she added:\s*(.+)$/m) || [])[1]);
  if (namedIds.length || added.length) {
    const allow = planIdsFrom(current, namedIds, added);
    const fromTool = planIdsFrom(toolIds).filter((id) => allow.some((a) => a.slice(0, 9) === id.slice(0, 9)));
    return planIdsFrom(fromTool, allow);
  }
  return planIdsFrom(toolIds, askText);
}

function cacheKey({ doctorName, npi, zip, year, planId }) {
  // "HOWARD BUSH M.D." and "Howard Bush Cardio" share one entry.
  const who = normalizeNpi(npi) || normalizeNpi(doctorName) || cleanDoctorQuery(doctorName).toLowerCase();
  return [who, String(zip || ''), String(year || ''), String(planId || '').toUpperCase()].join('|');
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  if (cache.size > 500) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

/** 30-min cache stores only complete lookups — never a partial / timeout snapshot (Zaida / CCOS-48). */
function lookupResultComplete(result) {
  if (!result || result.status !== 'done') return false;
  const s = result.structured || {};
  if ((s.pending || []).length) return false;
  if (s.status && s.status !== 'done') return false;
  const nets = s.networks || [];
  if (nets.some((n) => n && (n.status === 'timeout' || n.status === 'pending'))) return false;
  const timeoutErr = (res) => res && res.error === 'timeout';
  if (nets.some((n) => timeoutErr(n))) return false;
  return true;
}

function clearProviderCache() {
  cache.clear();
}

/**
 * An NPI lookup is the identity: drop name-only cache rows for the same person (Richardo Machado
 * "not found" must not hide Ricardo Leoncio Machado NPI 1598736969). Same last name + near first
 * name only — never Alfredo Machado because Ricardo was corrected.
 */
function invalidateProviderCacheFor({ doctorName, npi } = {}) {
  const npiNorm = normalizeNpi(npi);
  if (!npiNorm || typeof parseName !== 'function') return 0;
  const parsed = parseName(cleanDoctorQuery(doctorName));
  const last = String(parsed.lastName || '').toLowerCase();
  const first = String(parsed.firstName || '').toLowerCase();
  if (!last) return 0;
  let n = 0;
  for (const key of [...cache.keys()]) {
    const who = String(key).split('|')[0];
    if (/^\d{10}$/.test(who) || who === npiNorm) continue;
    const p = parseName(who);
    const candLast = String(p.lastName || '').toLowerCase();
    const candFirst = String(p.firstName || '').toLowerCase();
    if (candLast !== last || !candFirst) continue;
    const near = !first || candFirst[0] === first[0] || (typeof spellingDistance === 'function' && spellingDistance(candFirst, first) <= 2);
    if (!near) continue;
    cache.delete(key);
    n += 1;
  }
  return n;
}

// ─── per-NPI carrier fan-out ────────────────────────────────────────────────

/**
 * FHIR directory check for one NPI. Returns { hits, failed }: a carrier that
 * answered 200 with zero entries is a real miss; a carrier that errored or timed
 * out is `failed` (shown ❔ unchecked, never Out).
 */
async function fhirCheck(npi, { isOrg = false } = {}) {
  const hits = [];
  const failed = [];
  // Devoted: which networks the doctor's roles link to (null = check failed / not run).
  let devotedNetworks = null;
  await Promise.all(FHIR_CARRIERS.map(async (carrier) => {
    try {
      // HealthSun clinics: PractitionerRole is empty by construction (no Practitioner). Organization?identifier=NPI
      // is a real NPI check — empty Bundle = miss (Out), a matching identifier = In. Never OrganizationAffiliation
      // (it ignores identifier and dumps ~1800 rows). People stay on PractitionerRole + the PDF index.
      if (isOrg && carrier.key === 'healthsun') {
        const url = `${carrier.base}/Organization?identifier=${encodeURIComponent(npi)}${carrier.extra ? `&${carrier.extra}` : ''}`;
        const r = await fetch(url, { headers: { Accept: 'application/fhir+json' }, signal: AbortSignal.timeout(8000) });
        if (!r.ok) {
          console.warn(`[fhir] ${carrier.key} Organization HTTP ${r.status} npi=${npi}`);
          failed.push(carrier.name);
          return;
        }
        const fd = await r.json().catch(() => null);
        if (!fd || typeof fd !== 'object' || Array.isArray(fd) || fd.resourceType !== 'Bundle') {
          console.warn(`[fhir] ${carrier.key} Organization 200 non-Bundle reply npi=${npi}`);
          failed.push(carrier.name);
          return;
        }
        const entries = fd.entry || [];
        const n = Math.max(Number(fd.total) || 0, entries.length);
        const npiDigits = String(npi).replace(/\D/g, '');
        const hasNpi = entries.some((e) => ((e.resource && e.resource.identifier) || [])
          .some((id) => String(id.value || '').replace(/\D/g, '') === npiDigits));
        if (DIRECTORY_DEBUG) console.log(`[fhir] ${carrier.key} Organization 200 entries=${n} npiMatch=${hasNpi} npi=${npi}`);
        if (hasNpi) hits.push(carrier.name);
        else if (n > 0 && entries.length === 0) failed.push(carrier.name);
        else if (entries.length > 20) failed.push(carrier.name);
        return;
      }
      const devoted = carrier.key === 'devoted';
      let url = carrier.extra
        ? `${carrier.base}/PractitionerRole?practitioner.identifier=${npi}&${carrier.extra}`
        : `${carrier.base}/PractitionerRole?practitioner.identifier=${npi}`;
      // Devoted lists one role per network × location (50+ for a busy doctor): page through so
      // every network is seen — a plan counts as In only when its own network is linked.
      if (devoted) url += '&_count=100&_include=PractitionerRole%3Aorganization';
      const r = await fetch(url, { headers: { Accept: 'application/fhir+json' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) {
        console.warn(`[fhir] ${carrier.key} HTTP ${r.status} npi=${npi}`);
        failed.push(carrier.name);
        return;
      }
      const fd = await r.json().catch(() => null);
      // A 200 that is not a FHIR Bundle (OperationOutcome — FHIR's way of reporting a server
      // error at 200 — or [] / {}) is a failed check, never a miss. Devoted is one network, so
      // a false miss there reads ❌ Out on every Devoted plan.
      if (!fd || typeof fd !== 'object' || Array.isArray(fd) || fd.resourceType !== 'Bundle') {
        console.warn(`[fhir] ${carrier.key} 200 non-Bundle reply npi=${npi}`);
        failed.push(carrier.name);
        return;
      }
      const n = Math.max(Number(fd.total) || 0, (fd.entry || []).length);
      // A clinic / group (NPI-2) has no Practitioner resource, so this PractitionerRole query is
      // empty by construction — an empty answer says nothing about the clinic. Keep a hit if one
      // ever comes back; never count the miss.
      if (isOrg && n === 0) {
        failed.push(carrier.name);
        return;
      }
      if (DIRECTORY_DEBUG) console.log(`[fhir] ${carrier.key} 200 entries=${n} npi=${npi}`);
      if (n > 0) hits.push(carrier.name);
      if (devoted) {
        const refs = new Set(devotedNetworkRefs(fd));
        let next = ((fd.link || []).find((l) => l && l.relation === 'next') || {}).url;
        let pages = 1;
        let complete = true;
        while (next && pages < 5) {
          pages += 1;
          try {
            const rr = await fetch(next, { headers: { Accept: 'application/fhir+json' }, signal: AbortSignal.timeout(8000) });
            if (!rr.ok) { complete = false; break; }
            const page = await rr.json();
            devotedNetworkRefs(page).forEach((x) => refs.add(x));
            next = ((page.link || []).find((l) => l && l.relation === 'next') || {}).url;
          } catch (_) {
            complete = false;
            break;
          }
        }
        if (next) complete = false;
        // A partial read could miss the C-SNP role — then no plan-level Out, only what was seen as In.
        devotedNetworks = { refs: [...refs], complete };
      }
    } catch (err) {
      console.warn(`[fhir] ${carrier.key} ${err.name === 'TimeoutError' || err.name === 'AbortError' ? 'Timeout' : err.message} npi=${npi}`);
      failed.push(carrier.name);
    }
  }));
  const order = FHIR_CARRIERS.map((c) => c.name);
  return { hits: order.filter((n) => hits.includes(n)), failed: order.filter((n) => failed.includes(n)), devotedNetworks };
}

async function fhirHits(npi, opts) {
  return (await fhirCheck(npi, opts)).hits;
}

function npiRecordInfo(p) {
  const pName = displayName(p) || [p.basic?.first_name, p.basic?.middle_name, p.basic?.last_name].filter(Boolean).join(' ');
  const spec = (p.taxonomies || []).find((t) => t.primary)?.desc || 'Unknown';
  const locs = allLocationAddresses(p);
  const addr = locs[0] || {};
  const address = locs.length
    ? locs.map((a) => `${a.address_1 || ''}, ${a.city || ''}, FL ${String(a.postal_code || '').slice(0, 5)}`.trim()).join(' | ')
    : `${addr.address_1 || ''}, ${addr.city || ''}, FL ${addr.postal_code || ''}`.trim();
  return {
    name: pName,
    npi: p.number,
    specialty: spec,
    address,
    lastName: p.basic?.last_name || p.basic?.organization_name || '',
    firstName: p.basic?.first_name || '',
    middleName: p.basic?.middle_name || '',
    // NPI-2 = clinic / group. Practitioner-scoped directories cannot answer for it.
    isOrg: p.enumeration_type === 'NPI-2' || (!p.basic?.first_name && Boolean(p.basic?.organization_name)),
    // Dentist (taxonomy 1223* or DDS / DMD): dental directories only (Gerry Cabrera, 2026-10-19).
    isDentist: dentalDirectory.isDentistRecord(p),
  };
}

/**
 * Starts every carrier check for one NPI. Returns a live `state` object whose
 * fields fill in as each carrier answers, plus `done` (all settled).
 */
function startNpiChecks(rec, { zip, planYear, guestPlanIds, rank = 0 }) {
  const state = {
    ...rec,
    // Solis / HealthSun PDF indexes are local and instant. medicare.gov overlays in production only.
    solisResult: solisFor(rec, zip, planYear),
    careplusResult: undefined,
    healthsunResult: healthsunFor(rec, zip, planYear),
    fhir: undefined,
    fhirFailed: [],
    doctorsResult: undefined,
    aetnaResult: undefined,
    simplyResult: undefined,
    uhcResult: undefined,
    humanaResult: undefined,
  };
  const npi = rec.npi;
  // A guest directory that errors is asked once more before it is reported as "not confirmed".
  const retried = (name, fn) => limited(name, fn, rank).then(
    (v) => (v && v.error ? limited(name, fn, rank).then((v2) => (v2 && !v2.error ? v2 : v), () => v) : v),
    () => limited(name, fn, rank),
  );
  const track = (field, promise, fallback) => promise
    .then((v) => { state[field] = v; }, () => { state[field] = fallback; });
  const checks = [
    limited('fhir', () => fhirCheck(npi, { isOrg: Boolean(rec.isOrg) }), rank).then(
      (v) => { state.fhirFailed = v.failed; state.fhir = v.hits; state.devotedNetworks = v.devotedNetworks || null; },
      () => { state.fhirFailed = FHIR_CARRIERS.map((c) => c.name); state.fhir = []; },
    ),
    track('doctorsResult', limited('doctors', () => queryDoctorsHcp(npi, { zip }).then((pdf) => {
      if (pdf && (pdf.inNetwork || pdf.error)) return pdf;
      return mergeCompletePdfWithMedicareGov({
        pdf: { ...pdf, status: 'checked' },
        npi,
        zip,
        year: planYear,
        contractPrefix: 'H4140',
      });
    }), rank), { inNetwork: false, error: 'request_failed' }),
    track('aetnaResult', retried('aetna', () => queryAetnaPublic(npi, { zip, lastName: rec.lastName, year: planYear })), { inNetwork: false, plans: [], error: 'request_failed' }),
    track('simplyResult', retried('simply', () => querySimplyFindcare(npi, { zip, lastName: rec.lastName })), { inNetwork: false, plans: [], error: 'request_failed' }),
    track('uhcResult', retried('uhc', () => queryUhcGuest(npi, { zip, year: planYear, planIds: guestPlanIds }).then((guest) => mergeGuestMissWithMedicareGov({
      guest,
      npi,
      zip,
      year: planYear,
      contractPrefix: String((guestPlanIds || [])[0] || '').replace(/[^HR0-9].*$/i, '').slice(0, 5),
      askedIds: guestPlanIds,
    }))), { inNetwork: false, plans: [], outOfNetworkPlans: [], error: 'request_failed', year: String(planYear) }),
    track('humanaResult', retried('humana', () => queryHumanaFindcare(npi, { zip, year: planYear, planIds: guestPlanIds }).then((guest) => mergeGuestMissWithMedicareGov({
      guest,
      npi,
      zip,
      year: planYear,
      contractPrefix: String((guestPlanIds || [])[0] || '').replace(/[^HR0-9].*$/i, '').slice(0, 5),
      askedIds: guestPlanIds,
    }))), { inNetwork: false, plans: [], outOfNetworkPlans: [], error: 'request_failed', year: String(planYear) }),
    track('careplusResult', retried('careplus', () => careplusFor(rec, zip, planYear, guestPlanIds)), CAREPLUS_UNAVAILABLE),
  ];
  // Always overlay medicare.gov (the merge no-ops / skips live calls under node:test). A PDF or
  // guest miss without that second check must not become ❌ (Mr. Paredes / Yahoska, 2026-12-03).
  const solisPdf = state.solisResult;
  const hsPdf = state.healthsunResult;
  checks.push(track('solisResult', mergeCompletePdfWithMedicareGov({
    pdf: solisPdf, npi: rec.npi, zip, year: planYear, contractPrefix: 'H0982',
  }), solisPdf || SOLIS_UNAVAILABLE));
  checks.push(track('healthsunResult', mergePartialPdfWithMedicareGov({
    pdf: hsPdf, npi: rec.npi, zip, year: planYear, contractPrefix: 'H5431',
  }), hsPdf || HEALTHSUN_UNAVAILABLE));
  return { state, done: Promise.all(checks) };
}

const TIMED_OUT = { inNetwork: false, plans: [], outOfNetworkPlans: [], error: 'timeout' };

/**
 * Devoted plan verdicts from a finished FHIR read. Out is only claimed when every
 * page was read; a partial read keeps just the Ins it saw.
 */
function devotedVerdictsFor(state, planYear) {
  const dn = state && state.devotedNetworks;
  if (!dn || (state.fhirFailed || []).includes('Devoted Health')) return null;
  const listed = Array.isArray(state.fhir) && state.fhir.includes('Devoted Health');
  const v = devotedPlanVerdicts(dn.refs || [], planYear, { carrierListed: listed });
  if (!v) return null;
  if (v.unmapped) return { inPlans: [], outPlans: [], unmapped: true };
  return dn.complete === false ? { inPlans: v.inPlans, outPlans: [] } : v;
}

/** Snapshot a (possibly unfinished) NPI state into the classic providerResults shape. */
function summarizeNpi(state, planYear) {
  const inNetworkFor = [...(state.fhir || [])];
  const pending = [];
  const pick = (field, label) => {
    const v = state[field];
    if (v === undefined) {
      pending.push(label);
      return { ...TIMED_OUT, year: String(planYear) };
    }
    return v;
  };
  if (state.fhir === undefined) pending.push('FHIR (FL Blue / Cigna / HealthSun / Devoted)');
  const doctorsResult = pick('doctorsResult', 'Doctors HealthCare Plans');
  const aetnaResult = pick('aetnaResult', 'Aetna guest search');
  const simplyResult = pick('simplyResult', 'Simply Find Care');
  const uhcResult = pick('uhcResult', 'UHC guest Find a Doctor');
  const humanaResult = pick('humanaResult', 'Humana Find Care');
  const careplusResult = pick('careplusResult', 'CarePlus Find Care');
  const solisResult = state.solisResult || SOLIS_UNAVAILABLE;
  const healthsunResult = state.healthsunResult || HEALTHSUN_UNAVAILABLE;

  if (doctorsResult.inNetwork && !inNetworkFor.includes(DOCTORS_PLAN_LABEL)) inNetworkFor.push(DOCTORS_PLAN_LABEL);
  if (solisResult.inNetwork) {
    if (solisResult.planLevelOnly) {
      for (const plan of solisResult.plans || []) if (!inNetworkFor.includes(plan)) inNetworkFor.push(plan);
    } else if (!inNetworkFor.includes(SOLIS_LABEL)) inNetworkFor.push(SOLIS_LABEL);
  }
  if (!careplusResult.error && careplusResult.inNetwork) {
    for (const plan of careplusResult.plans || []) if (!inNetworkFor.includes(plan)) inNetworkFor.push(plan);
    if (!careplusResult.planLevelOnly && !inNetworkFor.includes(CAREPLUS_LABEL)) inNetworkFor.push(CAREPLUS_LABEL);
  }
  if (healthsunResult.inNetwork) {
    if (healthsunResult.planLevelOnly) {
      for (const plan of healthsunResult.plans || []) if (!inNetworkFor.includes(plan)) inNetworkFor.push(plan);
    } else if (!inNetworkFor.includes(HEALTHSUN_LABEL)) inNetworkFor.push(HEALTHSUN_LABEL);
  }
  for (const [res, fallbackLabel] of [[aetnaResult, AETNA_PLAN_LABEL], [simplyResult, SIMPLY_PLAN_LABEL]]) {
    if (!res.error && res.inNetwork) {
      for (const plan of res.plans || []) if (!inNetworkFor.includes(plan)) inNetworkFor.push(plan);
      if (!(res.plans || []).length && !inNetworkFor.includes(fallbackLabel)) inNetworkFor.push(fallbackLabel);
    }
  }
  for (const res of [uhcResult, humanaResult]) {
    if (!res.error && res.inNetwork) {
      for (const plan of res.plans || []) if (!inNetworkFor.includes(plan)) inNetworkFor.push(plan);
    }
  }
  // Devoted plan-level: In only on plans whose network the doctor is linked to.
  const devoted = devotedVerdictsFor(state, planYear);
  if (devoted) for (const plan of devoted.inPlans) if (!inNetworkFor.includes(plan)) inNetworkFor.push(plan);

  const lookupErrors = [];
  // FHIR carriers that errored are failed checks (❔ unchecked), not misses.
  for (const name of state.fhirFailed || []) lookupErrors.push(`${name} (FHIR)`);
  if (doctorsResult.error) lookupErrors.push('Doctors HealthCare Plans');
  if (aetnaResult.error) lookupErrors.push('Aetna guest search');
  // Simply has no core plan in Miami-Dade/Broward (only a D-SNP), so a failed Simply check is not worth
  // surfacing as an "unchecked" carrier (Yahoska, 2026-10-07). The result still rides along for D-SNP asks.
  if (uhcResult.error) lookupErrors.push('UHC guest Find a Doctor');
  if (humanaResult.error) lookupErrors.push('Humana Find Care');
  if (careplusResult.error) lookupErrors.push('CarePlus Find Care');
  const checkedGuest = ['FL Blue', 'Cigna', 'HealthSun', 'Devoted', 'Doctors'];
  if (!aetnaResult.error) checkedGuest.push('Aetna guest search');
  if (!simplyResult.error) checkedGuest.push('Simply Find Care');
  checkedGuest.push('UHC guest Find a Doctor');
  checkedGuest.push('Humana Find Care');

  return {
    name: state.name,
    npi: state.npi,
    specialty: state.specialty,
    address: state.address,
    isOrg: Boolean(state.isOrg),
    inNetworkFor,
    lookupErrors,
    checkedGuest,
    pending,
    aetnaResult,
    uhcResult,
    humanaResult,
    solisResult,
    careplusResult,
    healthsunResult,
    devotedResult: devoted,
    doctorsResult,
  };
}

// ─── one doctor ─────────────────────────────────────────────────────────────

function formatDoctorText({ doctorName, zip, planYear, providerResults, sunfire, timedOut }) {
  let out = `Provider network results for "${doctorName}":\n\n`;
  for (const pr of providerResults) {
    out += `**${pr.name}** (NPI: ${pr.npi})\n`;
    out += `Specialty: ${pr.specialty}\n`;
    out += `Address: ${pr.address}\n`;
    const allNetworks = [...pr.inNetworkFor];
    const missList = (pr.checkedGuest || []).join(', ');
    out += allNetworks.length
      ? `In-network for: ${allNetworks.join(', ')}\n`
      : `Not found in ${missList} (a miss on FHIR/Doctors/Aetna/Simply is not a UHC or Humana answer).\n`;
    if (pr.devotedResult && pr.devotedResult.outPlans.length) {
      const idOf = (l) => (String(l).match(/\((H\d{4}-\d{3})\)\s*$/) || [])[1] || l;
      const nets = (labels) => [...new Set(labels.map((l) => devotedPlanNetwork(idOf(l))).filter(Boolean))];
      const inNets = nets(pr.devotedResult.inPlans);
      out += `Devoted ${planYear} by plan network (each plan has ONE network; C-SNP plans use FL HMO C-SNP): `
        + `${inNets.length ? `linked to ${inNets.join(', ')}; ` : 'not linked to any FL Devoted network; '}`
        + `NOT linked to ${nets(pr.devotedResult.outPlans).join(', ')} → Out on ${pr.devotedResult.outPlans.map(idOf).join(', ')}.\n`;
    }
    if (pr.uhcResult && pr.uhcResult.error !== 'timeout') out += `${formatUhcAgentNote(pr.uhcResult)}\n`;
    if (pr.humanaResult && pr.humanaResult.error !== 'timeout') out += `${formatHumanaAgentNote(pr.humanaResult)}\n`;
    if (sunfire.labels.length > 0) {
      out += `Sunfire also listed (${sunfire.labels.length}; secondary, year ${planYear}):\n${sunfire.labels.map((p) => `  - ${p}`).join('\n')}\n`;
    } else if (sunfire.error === 'skipped') {
      out += 'Sunfire skipped for this doctor check (secondary only). Wellcare / CarePlus: check the carrier site.\n';
    } else if (sunfire.error) {
      out += `Sunfire provider lookup failed (${sunfire.error}) — empty/truncated Sunfire is not UHC or Humana out-of-network. Wellcare / CarePlus: check the carrier site.\n`;
    } else {
      out += process.env.SUNFIRE_SFP
        ? `Sunfire did not confirm additional plans for ${planYear}. Empty Sunfire is not UHC or Humana out-of-network.\n`
        : 'Sunfire session unavailable (secondary only). UHC uses public guest Find a Doctor. Humana uses public Find Care. Wellcare / CarePlus still need Sunfire or the carrier site.\n';
    }
    if (pr.pending && pr.pending.length) {
      out += `${NOT_CONFIRMED} (still running at the chat wait): ${pr.pending.join(', ')} — not out-of-network.\n`;
    }
    const doctorsLine = formatDoctorsNetworkLine(pr.doctorsResult, zip);
    const realErrors = (pr.lookupErrors || []).filter((label) => !(pr.pending || []).includes(label))
      .filter((label) => !(doctorsLine && /Doctors HealthCare/i.test(label)));
    if (realErrors.length) {
      out += `Could not complete: ${realErrors.join(', ')} — that is not the same as out-of-network. Hand the agent the guest URL.\n`;
    }
    const sr = pr.solisResult;
    if (sr && sr.inNetwork) {
      out += `Solis 2027 directory: LISTED as ${sr.matches.map((m) => `${m.name} (${SOLIS_COUNTY[m.county] || m.county} PDF p. ${m.pages.join(', ')})`).join('; ')} — name match (the PDF has no NPIs).\n`;
    } else if (sr && sr.bothSourcesMiss) {
      out += `Solis: not in carrier directory or medicare.gov — Not in network.\n`;
    } else if (sr && sr.status === 'checked') {
      out += `Solis 2027 directory (${String(sr.county).split('+').map((k) => SOLIS_COUNTY[k] || k).join(' + ')}, current as of ${sr.asOf || require('./solisDirectory').solisIndexAsOfLabel() || 'the PDF index date'}): not listed. medicare.gov not checked — not confirmed.\n`;
    } else {
      out += `${formatSolisNote(zip, planYear)}\n`;
    }
    const cr = pr.careplusResult;
    if (cr && cr.source === 'findcare' && !cr.error) {
      if (cr.inNetwork) {
        out += `CarePlus directory: in network${(cr.plans || []).length ? ` — ${(cr.plans || []).join('; ')}` : ''}.\n`;
      } else {
        out += `CarePlus directory: not listed for this plan — not in network.\n`;
      }
    } else if (cr && cr.source === 'medicare.gov' && cr.inNetwork) {
      out += `CarePlus: listed on medicare.gov${(cr.plans || []).length ? ` — ${(cr.plans || []).join('; ')}` : ''}.\n`;
    } else if (cr && cr.inNetwork) {
      out += `CarePlus 2027 directory: LISTED as ${(cr.matches || []).map((m) => `${m.name} (${CAREPLUS_COUNTY[m.county] || m.county} PDF p. ${(m.pages || []).join(', ')})`).join('; ')} — name match (the PDF has no NPIs).\n`;
    } else if (cr && cr.medicareGovBlocked) {
      out += `CarePlus 2027 directory (${CAREPLUS_COUNTY[cr.county] || cr.county || 'county'}, updated ${cr.asOf || 'Sep 2026'}): not listed. medicare.gov blocked, retry in a few min.\n`;
    } else if (cr && cr.bothSourcesMiss) {
      out += `CarePlus: not in carrier directory or medicare.gov — Not in network.\n`;
    } else if (cr && cr.status === 'checked' && cr.partialList) {
      out += `CarePlus 2027 directory (${CAREPLUS_COUNTY[cr.county] || cr.county || 'county'}, updated ${cr.asOf || 'Sep 2026'}): not listed — but the PDF is a PARTIAL list, so this is NOT Out. Confirm at CarePlusHealthPlans.com/FindCare.\n`;
    } else if (cr && cr.status === 'skipped') {
      // CarePlus is not a column in this comparison — no guest call, no note.
    } else if (cr && cr.error) {
      out += 'CarePlus directory: check did not finish — not out-of-network. Confirm at CarePlusHealthPlans.com/FindCare.\n';
    } else {
      out += 'CarePlus: no 2027 directory index for this county yet — check CarePlusHealthPlans.com/FindCare.\n';
    }
    if (doctorsLine) out += `${doctorsLine}\n`;
    const hr = pr.healthsunResult;
    if (hr && hr.inNetwork) {
      out += `HealthSun 2027 directory: LISTED as ${hr.matches.map((m) => `${m.name} (${HEALTHSUN_COUNTY[m.county] || m.county} PDF p. ${m.pages.join(', ')})`).join('; ')} — name match (the PDF has no NPIs).\n`;
    } else if (hr && hr.source === 'medicare.gov' && hr.inNetwork) {
      out += `HealthSun: listed on medicare.gov${(hr.plans || []).length ? ` — ${(hr.plans || []).join('; ')}` : ''}.\n`;
    } else if (hr && hr.bothSourcesMiss) {
      out += `HealthSun: not in carrier directory or medicare.gov — Not in network.\n`;
    } else if (hr && hr.medicareGovBlocked) {
      out += `HealthSun 2027 directory (${HEALTHSUN_COUNTY[hr.county] || hr.county}, current as of ${hr.asOf || 'Sep 2026'}): not listed. medicare.gov blocked, retry in a few min.\n`;
    } else if (hr && hr.status === 'checked') {
      out += `HealthSun 2027 directory (${HEALTHSUN_COUNTY[hr.county] || hr.county}, current as of ${hr.asOf || 'Sep 2026'}): not listed by name — NOT Out (a name match can miss a listing). Confirm at healthsun.com/provider-directory.\n`;
    }
    out += '\n';
  }
  if (timedOut) {
    out += 'Some checks were still running when the chat wait hit — they keep running and are saved, so asking again returns them without starting over.\n';
  }
  out += 'Note: Cigna/HealthSpring directory hits are not a 2027 Miami-Dade or Broward MA enrollment option. HealthSpring has no 2027 MA plans in those counties — Cigna/HealthSpring pulled out of Medicare Advantage for 2027, so never offer it as a 2027 option.\n';
  return out.slice(0, 7000);
}

/**
 * Did this carrier's lookup actually run? Aetna / Simply / Wellcare used to read "not confirmed"
 * even when no check happened. Now: a result with no error → 'checked'; an error → 'failed'
 * (❔ unchecked); no result at all (skipped, never started) → 'unchecked'. Never Out.
 */
function guestCheckStatus(res) {
  if (!res) return 'unchecked';
  if (res.error === 'timeout') return 'timeout';
  if (res.error) return 'failed';
  return res.inNetwork ? 'in_network' : 'checked';
}
function sunfireCheckStatus(sunfire) {
  if (sunfire && sunfire.ran) return 'checked';
  if (sunfire && sunfire.error && sunfire.error !== 'skipped') return 'failed';
  return 'unchecked';
}

function structuredFor(doctorName, providerResults, { status, sunfireLabels = [], sunfire = null }) {
  const firstProvider = providerResults[0];
  if (!firstProvider) return { doctorName, networks: [], status };
  const inNetworkPlans = [...new Set([...firstProvider.inNetworkFor, ...sunfireLabels])];
  const outOfNetworkPlans = [
    ...(firstProvider.aetnaResult?.error ? [] : (firstProvider.aetnaResult?.outOfNetworkPlans || [])),
    ...(firstProvider.uhcResult?.error ? [] : (firstProvider.uhcResult?.outOfNetworkPlans || [])),
    ...(firstProvider.humanaResult?.error ? [] : (firstProvider.humanaResult?.outOfNetworkPlans || [])),
    ...(firstProvider.careplusResult?.error ? [] : (firstProvider.careplusResult?.outOfNetworkPlans || [])),
    ...((firstProvider.devotedResult && firstProvider.devotedResult.outPlans) || []),
  ];
  const guestEntry = (label, res) => ({
    carrier: label,
    inNetwork: Boolean(res?.inNetwork),
    status: guestCheckStatus(res),
    error: res?.error || '',
    plans: res?.plans || [],
    outOfNetworkPlans: res?.outOfNetworkPlans || [],
    year: res?.year || UHC_PLAN_YEAR,
    bothSourcesMiss: Boolean(res?.bothSourcesMiss),
    medicareGovBlocked: Boolean(res?.medicareGovBlocked),
    medicareGovNoProviderCoverage: Boolean(res?.medicareGovNoProviderCoverage),
    source: res?.source || '',
    planLevelOnly: Boolean(res?.planLevelOnly),
  });
  const out = {
    doctorName: firstProvider.name,
    requestedName: doctorName,
    npi: firstProvider.npi,
    // NPI taxonomy ("Internal Medicine"): medical-group rules apply to primary care only.
    ...(firstProvider.specialty ? { specialty: firstProvider.specialty } : {}),
    ...(firstProvider.isOrg ? { isOrg: true } : {}),
    status,
    pending: firstProvider.pending || [],
    // Carrier checks that ran but failed (HTTP error) — shown as ❔ unchecked, never a miss.
    failed: (firstProvider.lookupErrors || []).filter((l) => !(firstProvider.pending || []).includes(l)),
    inNetworkPlans,
    outOfNetworkPlans,
    networks: [
      ...FHIR_CARRIERS.map((c) => ({
        carrier: c.name,
        inNetwork: firstProvider.inNetworkFor.includes(c.name),
        status: (firstProvider.lookupErrors || []).includes(`${c.name} (FHIR)`) ? 'failed'
          : (firstProvider.pending || []).some((p) => /^FHIR/.test(p)) ? 'pending' : 'checked',
        // HealthSun: the 2027 directory name index rides on the same entry.
        ...(c.key === 'healthsun' && firstProvider.healthsunResult
          ? {
            directoryStatus: firstProvider.healthsunResult.status,
            directoryMatches: firstProvider.healthsunResult.matches || [],
            partialList: true,
            source: firstProvider.healthsunResult.source || 'pdf',
            plans: firstProvider.healthsunResult.plans || [],
            bothSourcesMiss: Boolean(firstProvider.healthsunResult.bothSourcesMiss),
            medicareGovBlocked: Boolean(firstProvider.healthsunResult.medicareGovBlocked),
            planLevelOnly: Boolean(firstProvider.healthsunResult.planLevelOnly),
          }
          : {}),
        // Devoted: plan-level In/Out by network (C-SNP plans have their own network).
        ...(c.key === 'devoted' && firstProvider.devotedResult
          ? { plans: firstProvider.devotedResult.inPlans, outOfNetworkPlans: firstProvider.devotedResult.outPlans }
          : {}),
      })),
      {
        carrier: SOLIS_LABEL,
        inNetwork: firstProvider.inNetworkFor.includes(SOLIS_LABEL)
          || Boolean(firstProvider.solisResult && firstProvider.solisResult.inNetwork),
        status: firstProvider.solisResult && (firstProvider.solisResult.status === 'checked' || firstProvider.solisResult.inNetwork) ? 'checked' : 'failed',
        directoryMatches: (firstProvider.solisResult && firstProvider.solisResult.matches) || [],
        source: (firstProvider.solisResult && firstProvider.solisResult.source) || '',
        plans: (firstProvider.solisResult && firstProvider.solisResult.plans) || [],
        bothSourcesMiss: Boolean(firstProvider.solisResult && firstProvider.solisResult.bothSourcesMiss),
        planLevelOnly: Boolean(firstProvider.solisResult && firstProvider.solisResult.planLevelOnly),
      },
      {
        carrier: CAREPLUS_LABEL,
        inNetwork: Boolean(firstProvider.careplusResult && firstProvider.careplusResult.inNetwork) || firstProvider.inNetworkFor.some((p) => /careplus/i.test(p)),
        status: firstProvider.careplusResult && firstProvider.careplusResult.error
          ? 'failed'
          : (firstProvider.careplusResult && (firstProvider.careplusResult.status === 'checked' || firstProvider.careplusResult.status === 'skipped' || firstProvider.careplusResult.inNetwork) ? (firstProvider.careplusResult.status === 'skipped' ? 'skipped' : 'checked') : 'failed'),
        partialList: firstProvider.careplusResult ? firstProvider.careplusResult.partialList !== false && firstProvider.careplusResult.source !== 'findcare' : true,
        source: (firstProvider.careplusResult && firstProvider.careplusResult.source) || '',
        plans: (firstProvider.careplusResult && firstProvider.careplusResult.plans) || [],
        outOfNetworkPlans: (firstProvider.careplusResult && firstProvider.careplusResult.outOfNetworkPlans) || [],
        directoryMatches: (firstProvider.careplusResult && firstProvider.careplusResult.matches) || [],
        bothSourcesMiss: Boolean(firstProvider.careplusResult && firstProvider.careplusResult.bothSourcesMiss),
        medicareGovBlocked: Boolean(firstProvider.careplusResult && firstProvider.careplusResult.medicareGovBlocked),
        planLevelOnly: Boolean(firstProvider.careplusResult && firstProvider.careplusResult.planLevelOnly),
      },
      {
        carrier: DOCTORS_PLAN_LABEL,
        inNetwork: firstProvider.inNetworkFor.includes(DOCTORS_PLAN_LABEL)
          || Boolean(firstProvider.doctorsResult && firstProvider.doctorsResult.inNetwork),
        status: (firstProvider.lookupErrors || []).includes('Doctors HealthCare Plans')
          || (firstProvider.doctorsResult && firstProvider.doctorsResult.error)
          ? 'failed'
          : 'checked',
        source: (firstProvider.doctorsResult && firstProvider.doctorsResult.source) || '',
        plans: (firstProvider.doctorsResult && firstProvider.doctorsResult.plans) || [],
        bothSourcesMiss: Boolean(firstProvider.doctorsResult && firstProvider.doctorsResult.bothSourcesMiss),
        medicareGovBlocked: Boolean(firstProvider.doctorsResult && firstProvider.doctorsResult.medicareGovBlocked),
        planLevelOnly: Boolean(firstProvider.doctorsResult && firstProvider.doctorsResult.planLevelOnly),
      },
      {
        carrier: AETNA_PLAN_LABEL,
        inNetwork: firstProvider.inNetworkFor.some((p) => /aetna/i.test(p)) && !(firstProvider.aetnaResult && firstProvider.aetnaResult.locationOon),
        status: guestCheckStatus(firstProvider.aetnaResult),
        plans: (firstProvider.aetnaResult && firstProvider.aetnaResult.plans) || [],
        outOfNetworkPlans: (firstProvider.aetnaResult && firstProvider.aetnaResult.outOfNetworkPlans) || [],
        locationOon: Boolean(firstProvider.aetnaResult && firstProvider.aetnaResult.locationOon),
      },
      { carrier: SIMPLY_PLAN_LABEL, inNetwork: firstProvider.inNetworkFor.some((p) => /simply/i.test(p)), status: guestCheckStatus(firstProvider.simplyResult) },
      // Wellcare has no directory of its own here: Sunfire's provider search is its only check.
      { carrier: 'Wellcare', inNetwork: sunfireLabels.some((p) => /wellcare/i.test(p)), status: sunfireCheckStatus(sunfire) },
      guestEntry(UHC_PLAN_LABEL, firstProvider.uhcResult),
      guestEntry(HUMANA_PLAN_LABEL, firstProvider.humanaResult),
    ],
  };
  out.medicareGovNoProviderCoverage = Boolean(
    firstProvider.uhcResult?.medicareGovNoProviderCoverage
    || firstProvider.humanaResult?.medicareGovNoProviderCoverage
    || firstProvider.careplusResult?.medicareGovNoProviderCoverage
    || firstProvider.healthsunResult?.medicareGovNoProviderCoverage
    || firstProvider.doctorsResult?.medicareGovNoProviderCoverage
    || firstProvider.solisResult?.medicareGovNoProviderCoverage
    || (out.networks || []).some((n) => n && n.medicareGovNoProviderCoverage)
  );
  const carriersIn = out.networks.filter((n) => n.inNetwork).map((n) => n.carrier);
  for (const label of sunfireLabels) {
    const carrier = (String(label).match(/\(([^()]+)\)\s*$/) || [])[1];
    if (carrier && !carriersIn.includes(carrier)) carriersIn.push(carrier);
  }
  // Cigna/HealthSpring has no 2027 MA plans (pulled out) — a Cigna directory hit is not a 2027 option.
  const year = Number(firstProvider.uhcResult?.year || firstProvider.humanaResult?.year || UHC_PLAN_YEAR);
  out.carriersIn = year >= 2027 ? carriersIn.filter((c) => !/cigna|healthspring/i.test(c)) : carriersIn;
  if (year >= 2027 && out.carriersIn.length !== carriersIn.length) out.cignaDirectoryOnly = true;
  return out;
}

function notFoundResult(doctorName, suggestions = []) {
  const close = suggestions.length
    ? ` Closest real providers: ${suggestions.map((x, i) => `${i + 1}) ${x.name}${x.specialty ? ` — ${x.specialty}` : ''}${x.city ? `, ${x.city}` : ''}`).join('; ')}. Ask the agent which one it is (she answers with the name). Never ask her to look up an NPI.`
    : ' No similar name either — ask the agent to check the spelling or give the specialty / office name. Never ask her to look up an NPI.';
  return {
    status: 'not_found',
    doctorName,
    text: `No providers found matching "${doctorName}" in Florida (NPI-1 person or NPI-2 clinic).${close} If this is a clinic/group/DBA, call search_clinic_or_provider. Do not invent In/Out from a clinic insurances-accepted webpage.`,
    structured: { doctorName, networks: [], status: 'not_found', suggestions },
  };
}

function pendingResult(doctorName, why) {
  return {
    status: 'timeout',
    doctorName,
    text: `Provider network results for "${doctorName}": ${NOT_CONFIRMED} — ${why}. A lookup that did not finish is not out-of-network. It keeps running and is saved, so asking again picks it up.`,
    structured: { doctorName, requestedName: doctorName, networks: [], status: 'timeout' },
  };
}

/**
 * Look up one doctor. Resolves by `deadlineAt` at the latest — with whatever
 * finished. Incomplete snapshots are not stored in the 30-min cache; the in-flight
 * promise can still finish and then cache the complete result.
 */
/** Sunfire county FIPS for the client's ZIP (was hardcoded Miami-Dade, so Broward clients were searched in the wrong county). */
function sunfireCountyForZip(zip) {
  try {
    if (require('./comparisonRules').countyForZip(zip) === 'Broward') return '12011';
  } catch (_) { /* default below */ }
  return '12086';
}

/**
 * "Ashwin Mehta: H1045-005 IN" (a saved-workup line pasted whole into a lookup) → "Ashwin Mehta".
 * The status after the name is a saved result, never part of the name.
 */
function stripSavedStatus(raw) {
  return String(raw || '')
    .replace(/^[\s\-•*]+/, '')
    .replace(/\s*\[saved[^\]]*\]\s*$/i, '')
    .replace(/\s*[:\-–—]\s*[HR]\d{4}-\d{3}[A-Z]?\b.*$/i, '')
    .replace(/\s+\b(?:in|out|in\*|not confirmed)\b\s*$/i, '')
    .trim();
}

/**
 * Stamp the specialty she typed, and when a directory (or leftover NPPES candidate) lists the
 * same name + specialty under a different NPI, attach directoryAlias so the grid does not print
 * a confident ❌ Out for the wrong NPI (Maritza Paredes / Anthony Gonzalez, 2026-12-03).
 */
function decorateDoctorResult(result, { records, picked, askedSpecialty, rawName, typedNpi, live } = {}) {
  if (!result || !result.structured) return result;
  const structured = result.structured;
  if (askedSpecialty && !structured.requestedSpecialty) structured.requestedSpecialty = askedSpecialty;
  if (Array.isArray(records) && records.length) structured.npiCandidateCount = records.length;
  if (typedNpi || structured.status === 'not_found') return result;
  const pickedNpi = (picked && picked.npi) || structured.npi;
  const hits = [];
  for (const r of records || []) {
    if (String(r.number) === String(pickedNpi)) continue;
    hits.push({
      npi: r.number,
      name: displayName(r),
      specialty: ((r.taxonomies || []).find((t) => t.primary) || {}).desc || '',
      taxonomies: r.taxonomies,
      source: 'nppes',
    });
  }
  for (const s of (live && live.npiStates) || []) {
    for (const h of [...(s.doctorsResult?.nameHits || []), ...(s.humanaResult?.nameHits || []), ...(s.uhcResult?.nameHits || [])]) {
      if (!h) continue;
      hits.push({ ...h, source: h.source || 'directory' });
    }
  }
  const alias = sameNameDirectoryHit({ askedName: rawName, specialty: askedSpecialty, lookedUpNpi: pickedNpi, hits });
  if (!alias) return result;
  const specMismatch = askedSpecialty && picked
    ? specialtyAgrees(askedSpecialty, { taxonomies: [{ desc: picked.specialty || '', primary: true }] }) === false
    : askedSpecialty && structured.specialty
      ? specialtyAgrees(askedSpecialty, { taxonomies: [{ desc: structured.specialty, primary: true }] }) === false
      : false;
  const allOut = !(structured.inNetworkPlans || []).length && (structured.outOfNetworkPlans || []).length;
  if (!specMismatch && !allOut) return result;
  structured.directoryAlias = alias;
  return result;
}

async function lookupDoctor(input, { deadlineAt, npiCap = SINGLE_NPI_CAP, useCache = true, background = false } = {}) {
  const rawName = stripSavedStatus(input.doctorName || input.name || input.npi || '');
  // Specialty parentheses ("Physical Medicine & Rehabilitation"), including an unclosed wrap,
  // are not part of the search name. NPPES and every directory use the clean name (+ NPI).
  const doctorName = cleanDoctorQuery(rawName) || rawName;
  const zip = String(input.zip || '33136');
  const planYear = Number(input.year) || Number(UHC_PLAN_YEAR);
  const guestPlanIds = planIdsFrom(input.planIds, input.planId);
  const planKey = guestPlanIds.join(',');
  const key = cacheKey({ doctorName, npi: input.npi, zip, year: planYear, planId: planKey });
  const until = Number(deadlineAt) > 0 ? Number(deadlineAt) : Date.now() + DEFAULT_BUDGET_MS;
  if (extractNpi(input.npi) || extractNpi(doctorName)) invalidateProviderCacheFor({ doctorName, npi: input.npi || doctorName });

  if (useCache) {
    const hit = cacheGet(key);
    if (hit) {
      if (hit.value) return { ...hit.value, cached: true };
      if (hit.inflight) {
        // An earlier (cut-off) attempt is still running — wait for it within this budget.
        return raceDeadline(hit.inflight, until, () => pendingResult(doctorName, 'carrier directories still answering from the previous attempt'), { unref: background });
      }
    }
  }

  const live = { npiStates: [], sunfire: { labels: [], error: null }, phase: 'npi' };
  let finishedAll = false;

  const full = (async () => {
    const askedSpecialty = extractAskedSpecialty(rawName) || input.specialty || input.requestedSpecialty || '';
    const pastedNpi = extractNpi(doctorName) || extractNpi(rawName);
    let records = await resolveNpiRecords({
      doctorName,
      zip,
      state: input.state || 'FL',
      npi: input.npi,
      limit: 5,
      specialty: askedSpecialty,
    });
    if (!records.length) {
      // Offer the closest real doctors instead of asking the agent for an NPI.
      const suggestions = await suggestSimilarProviders({ doctorName, zip, state: input.state || 'FL' }).catch(() => []);
      const spellingPick = typeof npiRegistryMod.uniqueSpellingMedicalPick === 'function'
        ? npiRegistryMod.uniqueSpellingMedicalPick(suggestions, doctorName)
        : null;
      if (spellingPick && spellingPick.npi && typeof npiRegistryMod.lookupByNumber === 'function') {
        const numbered = await npiRegistryMod.lookupByNumber(spellingPick.npi).catch(() => []);
        const medical = (numbered || []).filter((r) => !npiRegistryMod.isDentistRecord(r));
        if (medical.length) records = medical;
      }
      if (!records.length) return notFoundResult(doctorName, suggestions);
    }
    // Two real people with the name she typed near her ZIP (a PA and a dentist): ask which one — never pick silently.
    // A specialty she named ("Surgeon") ranks first; a unique specialty match is picked; zero specialty
    // matches is an ask, never a silent CRNA / wrong-specialty pick (Maritza Paredes, 2026-12-03).
    // A name with an NPI she typed is looked up as before. A Grok-injected dentist NPI on a
    // medical list still goes through selectNpiRecords (Alessandro Vila → Villa DDS, 2026-12-03).
    if (!pastedNpi) {
      const sel = selectNpiRecords(records, rawName, zip, { specialty: askedSpecialty });
      if (sel.ask.length && !sel.pick.length) return notFoundResult(doctorName, sel.ask);
      if (sel.ask.length >= 2) return notFoundResult(doctorName, sel.ask);
      if (sel.pick.length) records.splice(0, records.length, ...sel.pick);
      else {
        const same = sameNameCandidates(records, doctorName, zip, { specialty: askedSpecialty });
        if (same.length >= 2) return notFoundResult(doctorName, same);
      }
    }
    // "Ricardo Espinosa DMD" / "… dentist": the dentist with that name is the one she means.
    if (DENTAL_HINT_RE.test(doctorName) && records.some((r) => dentalDirectory.isDentistRecord(r))) {
      records.sort((a, b) => Number(dentalDirectory.isDentistRecord(b)) - Number(dentalDirectory.isDentistRecord(a)));
    }
    const picked = records.slice(0, Math.max(1, npiCap)).map(npiRecordInfo);
    // A dentist is checked in the plans' DENTAL networks only — the Medicare medical directories do not
    // list dentists, so a miss there read ❌ on every plan (Gerry Cabrera / Salome Fraga, 2026-10-19).
    if (picked[0] && picked[0].isDentist) {
      if (!DENTAL_HINT_RE.test(rawName) && !DENTAL_HINT_RE.test(doctorName) && !pastedNpi) {
        const extra = typeof npiRegistryMod.candidateFromRecord === 'function'
          ? npiRegistryMod.candidateFromRecord(records[0], { sameName: false, spelling: true, isDentist: true })
          : { name: picked[0].name, npi: picked[0].npi, specialty: picked[0].specialty, city: '', spelling: true, isDentist: true };
        return notFoundResult(doctorName, [extra]);
      }
      live.phase = 'dental';
      return dentalDoctorResult(doctorName, picked[0], { zip, planYear, deadlineAt: until });
    }
    live.phase = 'carriers';
    const runs = picked.map((rec, rank) => startNpiChecks(rec, { zip, planYear, guestPlanIds, rank }));
    live.npiStates = runs.map((r) => r.state);

    const sunfirePromise = (async () => {
      if (!sunfireEnabled()) {
        live.sunfire = { labels: [], error: 'skipped' };
        return;
      }
      const sf = await querySunfireProviderList({
        providers: picked.map((pr) => ({ id: pr.npi, name: pr.name, firstName: pr.name.split(' ')[0], radius: 25, primaryDoctor: true })),
        zip,
        year: planYear,
        county: sunfireCountyForZip(zip),
        timeoutMs: Math.max(1000, Math.min(SUNFIRE_TIMEOUT_MS, until - Date.now())),
        retry: false,
      });
      await Promise.all(runs.map((r) => r.done));
      if (sf.ok) {
        const humanaGuestOk = live.npiStates.some((s) => (
          s.humanaResult?.checks?.some((c) => c.status === 'in_network' || c.status === 'out_of_network')
        ));
        live.sunfire = {
          labels: inNetworkLabelsFromSunfirePlans(sf.plans, SUNFIRE_PLAN_MAP, { skipHumana: humanaGuestOk, isHumanaLabel }),
          error: null,
          ran: true, // Sunfire's provider search answered (Wellcare's only check)
        };
      } else if (sf.error && sf.error !== 'missing_credentials') {
        live.sunfire = { labels: [], error: sf.error };
      }
    })().catch((e) => {
      live.sunfire = { labels: [], error: e.message || 'sunfire_error' };
    });

    await Promise.all([...runs.map((r) => r.done), sunfirePromise]);
    finishedAll = true;
    return decorateDoctorResult(buildDoctorResult(doctorName, zip, planYear, live, { timedOut: false }), {
      records,
      picked: picked[0],
      askedSpecialty,
      rawName,
      typedNpi: extractNpi(input.npi) || extractNpi(doctorName),
      live,
    });
  })();

  const settled = full.then((result) => {
    if (useCache && lookupResultComplete(result)) {
      cacheSet(key, { value: result });
      // Alias by NPI and by the official NPPES name, so a reopened workup that
      // lists "HOWARD BUSH M.D." or passes npi= hits the same finished lookup.
      const s0 = result.structured || {};
      for (const alias of [{ npi: s0.npi }, { doctorName: s0.doctorName }]) {
        if (!alias.npi && !alias.doctorName) continue;
        const k = cacheKey({ ...alias, zip, year: planYear, planId: planKey });
        if (k !== key) cacheSet(k, { value: result });
      }
    } else if (useCache) {
      // Incomplete / timeout results must not linger as a resolved inflight promise
      // (Zaida: the 30-min cache stored Humana/Aetna left unchecked).
      cache.delete(key);
    }
    return result;
  }, (err) => {
    cache.delete(key);
    return { status: 'error', doctorName, text: `Provider lookup error: ${err.message}`, structured: { doctorName, networks: [], status: 'error' } };
  });
  if (useCache) cacheSet(key, { inflight: settled });

  return raceDeadline(settled, until, () => {
    if (finishedAll) return null; // race lost by a hair — settled wins below
    if (live.phase === 'dental') return pendingResult(doctorName, 'dental directories still answering');
    if (live.phase === 'npi' || !live.npiStates.length) {
      return pendingResult(doctorName, 'NPI registry lookup did not finish');
    }
    return buildDoctorResult(doctorName, zip, planYear, live, { timedOut: true });
  }, { unref: background }).then((r) => r || settled);
}

/** One dentist: Humana / UHC / FDB dental directories (each with its own timeout); no medical checks, no Sunfire. */
async function dentalDoctorResult(doctorName, rec, { zip, planYear, deadlineAt, checkDentist = dentalDirectory.checkDentist } = {}) {
  let dental;
  try {
    dental = await checkDentist(rec, { zip, year: planYear, deadlineAt });
  } catch (err) {
    // Every dental source failed to even start: cells read "not confirmed", never Out.
    dental = { isDentist: true, sources: Object.fromEntries(Object.keys(dentalDirectory.CONFIG.sources).map((k) => [k, { status: 'failed', error: err.message }])) };
    dental.cellsByContract = dentalDirectory.dentalCellsByContract(dental);
  }
  return {
    status: 'done',
    doctorName,
    text: dentalDirectory.formatDentalText(doctorName, rec, dental),
    structured: {
      doctorName: rec.name,
      requestedName: doctorName,
      npi: rec.npi,
      ...(rec.specialty ? { specialty: rec.specialty } : {}),
      status: 'done',
      isDentist: true,
      dental,
      pending: [],
      failed: [],
      inNetworkPlans: [],
      outOfNetworkPlans: [],
      networks: [],
      carriersIn: [],
    },
  };
}

function buildDoctorResult(doctorName, zip, planYear, live, { timedOut }) {
  const providerResults = live.npiStates.map((s) => summarizeNpi(s, planYear));
  const anyPending = providerResults.some((pr) => pr.pending.length);
  const status = timedOut && anyPending ? 'partial' : 'done';
  return {
    status,
    doctorName,
    text: formatDoctorText({ doctorName, zip, planYear, providerResults, sunfire: live.sunfire, timedOut: status === 'partial' }),
    structured: structuredFor(doctorName, providerResults, { status, sunfireLabels: live.sunfire.labels || [], sunfire: live.sunfire }),
  };
}

// ─── batch ──────────────────────────────────────────────────────────────────

function normalizeDoctorList(toolInput) {
  const list = [];
  const seen = new Set();
  const add = (d) => {
    if (!d) return;
    const entry = typeof d === 'string' ? { doctorName: d } : { ...d };
    const raw = String(entry.doctorName || entry.name || entry.npi || '').trim();
    entry.specialty = entry.specialty || extractAskedSpecialty(raw) || undefined;
    entry.doctorName = cleanDoctorQuery(raw) || raw;
    if (!entry.npi && extractNpi(raw)) entry.npi = extractNpi(raw);
    if (!entry.doctorName && !entry.npi) return;
    const k = (normalizeNpi(entry.npi) || entry.doctorName).toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    list.push(entry);
  };
  (Array.isArray(toolInput.doctors) ? toolInput.doctors : []).forEach(add);
  if (toolInput.doctorName || toolInput.npi) add({ doctorName: toolInput.doctorName, npi: toolInput.npi, planId: toolInput.planId });
  return list.slice(0, BATCH_MAX_DOCTORS);
}

/**
 * Run lookup_provider_network for one or many doctors in parallel.
 * Returns { text, structured, expand } — `expand` holds one structured entry per
 * doctor so the UI export sees each doctor like a separate tool call.
 */
/**
 * NPIs saved on the loaded workup ("Doctor NPIs (pass npi= …): Dr. Barbara Martinez (PCP) NPI 1649435041; …").
 * A doctor list typed in chat ("Barbara Martinez-Escobar PCP") used to replace them, so the
 * name-only search failed and every cell read not confirmed (Maura Soley, 2026-10-07).
 */
function savedDoctorNpis(messages) {
  const out = [];
  for (const m of messages || []) {
    if (!m || m.role !== 'user') continue;
    const t = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => (x && x.text) || '').join('\n') : '';
    const line = (t.match(/^Doctor NPIs[^:]*:\s*(.+)$/m) || [])[1];
    if (!line) continue;
    for (const part of line.split(';')) {
      const mm = part.match(/^\s*(.+?)\s*(?:\([^)]*\))?\s+NPI\s+(\d{10})\s*$/);
      if (mm) out.push({ name: mm[1], npi: mm[2] });
    }
  }
  return out;
}

/** First name + one surname part agree (hyphenated / two-part surnames; role words and "Dr." stripped). */
function savedNpiFor(name, saved) {
  const words = (x) => cleanDoctorQuery(String(x || '').replace(/^dr\.?\s+/i, '')).toLowerCase().split(/[\s,]+/).filter(Boolean);
  const w = words(name);
  if (w.length < 2) return '';
  const surname = (arr) => arr.slice(1).flatMap((x) => x.split('-')).filter((x) => x.length >= 3);
  const firstNear = (a, b) => a === b || (a[0] === b[0] && typeof spellingDistance === 'function' && spellingDistance(a, b) <= 2);
  const hits = saved.filter((s) => {
    const sw = words(s.name);
    if (sw.length < 2 || !firstNear(sw[0], w[0])) return false;
    const a = surname(w);
    return surname(sw).some((x) => a.includes(x));
  });
  const npis = [...new Set(hits.map((h) => h.npi))];
  return npis.length === 1 ? npis[0] : '';
}

/** Plan columns already fixed by her ask (a saved workup / named plans), so meds can be priced alongside the doctors. */
function earlyMedPlanIds(askText) {
  const t = String(askText || '');
  if (!t || /^(?:Rank all eligible plans\.|Carriers requested:|Wants another carrier\.|Wants alternatives to the named plan)/m.test(t)) return [];
  try {
    const N = require('./doctorPlanNarrow');
    const named = /^Named plan set: /m.test(t) ? N.selectComparison([], t, {}).columns : N.namedPlansFromAsk(t);
    return [...new Set((named || []).map((p) => String(p.planId || '').toUpperCase()).filter(Boolean))];
  } catch (_) {
    return [];
  }
}

async function lookupProviderNetwork(toolInput = {}, context = {}) {
  const saved = savedDoctorNpis(context.messages);
  const doctors = normalizeDoctorList(toolInput).map((d) => {
    if (d.npi || !saved.length) return d;
    const npi = savedNpiFor(d.doctorName, saved);
    return npi ? { ...d, npi } : d;
  });
  const deadlineAt = Number(context.deadlineAt) > 0
    ? Number(context.deadlineAt)
    : Date.now() + (Number(context.remainingMs) > 0 ? Math.max(20_000, Number(context.remainingMs) - 2000) : DEFAULT_BUDGET_MS);
  if (!doctors.length) {
    return 'lookup_provider_network needs doctorName, npi, or doctors[]. Nothing was looked up.';
  }
  const common = { zip: toolInput.zip, state: toolInput.state, year: toolInput.year, planId: toolInput.planId };
  const npiCap = doctors.length > 1 ? BATCH_NPI_CAP : SINGLE_NPI_CAP;
  // One doctor checked against a named plan / carrier / ranking is still a table (same layout as many).
  const latestUser = [...(context.messages || [])].reverse().find((m) => m && m.role === 'user');
  const latestText = latestUser ? (typeof latestUser.content === 'string' ? latestUser.content : JSON.stringify(latestUser.content || '')) : '';
  // ONE doctor + a bare carrier ask ("search her pcp in humana") is a question about that carrier, not a request
  // to re-print the plan grid: answer it from that doctor's lookup only (Paula Harris, 2026-10-13).
  const carrierOnlyFollowup = doctors.length === 1 && !/\b[HR]\d{4}-\d{3}/i.test(latestText) && !toolInput.planId
    && !(Array.isArray(toolInput.planIds) && toolInput.planIds.length > 0)
    && require('./comparisonRules').carriersRequested(latestText).length > 0;
  // "Search all Dade Core plans for Dr X": one doctor, every core plan in the county — the server list, not a single-doctor dump.
  const Nscope = require('./doctorPlanNarrow');
  const coreAllAsk = Nscope.CORE_ALL_RE.test(latestText) || Nscope.FIND_ALL_PLANS_RE.test(latestText)
    || Nscope.acceptedInNetworkSearchOffer(context.messages || []);
  const tableMode = !carrierOnlyFollowup && (coreAllAsk || doctors.length > 1 || /\b[HR]\d{4}-\d{3}/i.test(latestText) || Boolean(toolInput.planId) || (Array.isArray(toolInput.planIds) && toolInput.planIds.length > 0));
  // A loaded workup with saved meds + ONE doctor she just named (Paula Harris, 2026-10-08): still the full comparison —
  // the meds are priced here, so Max never asks for meds she already has.
  const workupWithMeds = !tableMode && !carrierOnlyFollowup && (context.messages || []).some((m) => m && m.role === 'user' && /structured facts only/i.test(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')))
    && medsFromAsk(comparisonAskText(context.messages || [], conversationAskText(context.messages || []))).length > 0;
  let askText = tableMode || workupWithMeds ? comparisonAskText(context.messages || [], conversationAskText(context.messages || [])) : '';
  // Her county decides which grid plans can be columns: the tool's ZIP fills in when the ask text has none
  // (an unknown county let Broward-only H1609-018 into a ZIP 33018 grid — Maura, 2026-10-07).
  const toolZip = String(toolInput.zip || doctors.map((d) => d.zip).find(Boolean) || '').match(/\b3\d{4}\b/);
  if (askText && toolZip && !require('./comparisonRules').countyFromAsk(askText)) askText += `\nZIP ${toolZip[0]}.`;
  const planAskText = askText || comparisonAskText(context.messages || [], conversationAskText(context.messages || []));
  // Rule 8: meds she already listed are priced here, in the same turn — not left for a
  // later model round that the chat wait never reaches.
  const meds = tableMode || workupWithMeds ? medsFromAsk(askText) : [];
  if (doctors.length > 1) {
    const carriersLine = (askText.match(/Carriers requested:[^\n]*/g) || []).pop();
    console.log(`[comparison] ${doctors.length} doctors · ${meds.length} meds · ${carriersLine || 'no carrier ask'}`);
  }
  // Doctors listed, 0 meds read, but her message names drugs RxNorm knows: the list was typed in a
  // shape the reader missed. Say so instead of dropping the Meds section (Martin Wiesenthal, 2026-10-09).
  // Runs alongside the doctor lookups.
  const unreadableMeds = tableMode && !meds.length
    ? drugTokensInText(latestText, { exclude: doctors.map((d) => d.doctorName || d.name) }).catch(() => [])
    : Promise.resolve([]);
  // Meds get their own budget: when the plan columns are already named (a saved workup, "compare H5420-014 and …"),
  // the med lookups start NOW, alongside the doctors, and get the whole deadline — not whatever the doctors leave
  // (Evelyn Nieves, 2026-10-20: 7 doctors × 4 plans left the meds no time and 5 of 6 timed out). Ranked / carrier
  // tables still price after the doctors pick the columns, with MEDS_RESERVE_MS held back for them.
  const year0 = Number(common.year) || Number(UHC_PLAN_YEAR) || 2027;
  const earlyPlanIds = meds.length ? earlyMedPlanIds(askText) : [];
  const rawDrug = new Map(); // drugName -> the un-raced lookup promise (keeps running past the deadline)
  if (earlyPlanIds.length) {
    const { lookupFormularyCached } = require('./compareJobs'); // lazy: compareJobs requires this file
    for (const drugName of meds) rawDrug.set(drugName, { planIds: earlyPlanIds, promise: lookupFormularyCached({ drugName, planIds: earlyPlanIds, year: year0 }).catch((e) => ({ drugName, byPlanId: {}, lookups: [], error: (e && e.message) || 'error' })) });
  }
  const doctorDeadline = meds.length && !earlyPlanIds.length && deadlineAt - Date.now() > MEDS_RESERVE_MS + 15_000 ? deadlineAt - MEDS_RESERVE_MS : deadlineAt;
  // Confirm / remove follow-ups: re-check only the doctors just confirmed. Everyone else keeps the last table's
  // In/Out cells so a timeout cannot wipe Busse / Bostock / Valdes / Almerico (Carol Anier, 2026-11-25).
  const priorTable = (tableMode || workupWithMeds) ? require('./loadedWorkup').lastDoctorTableResults(context.messages || []) : { planIds: [], rows: [] };
  let recheckDoctors = (priorTable.rows && priorTable.rows.length)
    ? Nscope.doctorsToRecheckFromAsk(doctors, planAskText)
    : [];
  if (priorTable.rows && priorTable.rows.length) {
    for (const d of doctors) {
      if (typeof Nscope.identityNewlyResolved === 'function' && Nscope.identityNewlyResolved(d, priorTable)) {
        const who = d.doctorName || d.requestedName || d.name;
        if (who && !recheckDoctors.some((n) => Nscope.sameDoctorName(n, who))) recheckDoctors = recheckDoctors.concat(who);
      }
    }
  }
  const results = await Promise.all(doctors.map((d) => (
    Nscope.shouldReusePriorDoctor(d, priorTable, recheckDoctors)
      ? Promise.resolve(Nscope.priorLookupResult(d, priorTable))
      : lookupDoctor(
        { ...common, ...d, planId: undefined, planIds: guestPlanIdsFor([d.planId, common.planId, toolInput.planIds], planAskText) },
        { deadlineAt: doctorDeadline, npiCap }
      )
  )));

  if (!tableMode && !workupWithMeds) {
    const r = results[0];
    return { text: r.text, structured: r.structured, status: r.status };
  }

  const done = results.filter((r) => r.status === 'done').length;
  // One row per doctor: same NPI twice, or an unresolved description of a resolved doctor, is one row — in the table,
  // the export (expand) and the doctor list the page saves (Jacqueline Alexander, 2026-10-17).
  const doctorsStructured = dedupeDoctorRows(results.map((r) => ({ ...r.structured, requestedName: r.doctorName, status: r.status })));
  const answered = coreAllAsk || narrowingAnswered(context.messages);
  const unreadTokens = await unreadableMeds;
  const medsUnreadable = unreadTokens.length > 0;
  if (medsUnreadable) console.warn(`[comparison] WARNING ${doctors.length} doctors, 0 meds read, but the ask names drugs: ${unreadTokens.join(', ')}`);
  let drugs = [];
  if (meds.length) {
    const chosen = selectComparison(doctorsStructured, askText, { answered, messages: context.messages, priorTable, recheckDoctors });
    // A same-network twin ("Also checked: H4140-023 = same doctor results as H4140-022") gets its own drug
    // prices too: the export lists it as a column, and its meds read "Unverified" when only the lead plan was priced
    // (Candy Winfrey, 2026-10-13). Doctors are shared; tiers can differ between plan benefit packages.
    const twinIds = chosen.named ? [] : (chosen.sameNetwork || []).map((x) => x.plan.planId);
    const planIds = [...new Set([...chosen.columns.map((c) => c.planId), ...twinIds])];
    if (planIds.length) {
      const { lookupFormularyCached } = require('./compareJobs'); // lazy: compareJobs requires this file
      const year = Number(common.year) || Number(UHC_PLAN_YEAR) || 2027;
      // A drug that errors or runs out of time is still her med: its row stays, every cell ❔ not confirmed — never dropped
      // (Evelyn Nieves, 2026-10-20: on a 4-plan table only Mounjaro came back and the other 5 meds vanished from the
      // table and the export).
      const missed = (drugName, why) => {
        if (why === 'timeout') {
          let snap = { byPlanId: {}, lookups: [], timedOutPlanIds: planIds.slice() };
          try {
            const C = require('./compareJobs');
            if (typeof C.snapshotFormularyCached === 'function') snap = C.snapshotFormularyCached({ drugName, planIds, year });
          } catch (_) { /* snapshot is best-effort */ }
          const unfinished = (snap.timedOutPlanIds && snap.timedOutPlanIds.length)
            ? snap.timedOutPlanIds
            : planIds.filter((id) => {
              const want = String(id || '').slice(0, 9).toUpperCase();
              return !Object.keys(snap.byPlanId || {}).some((k) => k.slice(0, 9).toUpperCase() === want);
            });
          return {
            drugName,
            byPlanId: snap.byPlanId || {},
            lookups: snap.lookups || Object.values(snap.byPlanId || {}),
            timedOut: unfinished.length > 0,
            timedOutPlanIds: unfinished,
            error: null,
          };
        }
        return { drugName, byPlanId: {}, lookups: [], timedOut: false, error: why };
      };
      drugs = await Promise.all(meds.map((drugName) => {
        // Started early on the same columns: that lookup. Otherwise (columns picked by the doctors) start it now.
        const early = rawDrug.get(drugName);
        const covers = early && planIds.every((id) => early.planIds.some((e) => e.slice(0, 9).toUpperCase() === id.slice(0, 9).toUpperCase()));
        if (!covers) rawDrug.set(drugName, { planIds, promise: lookupFormularyCached({ drugName, planIds, year }).catch((e) => missed(drugName, (e && e.message) || 'error')) });
        return raceDeadline(rawDrug.get(drugName).promise, deadlineAt, () => missed(drugName, 'timeout'))
          .then((r) => r || missed(drugName, 'timeout'));
      }));
    }
  }
  const summary = batchSummaryForModel(doctorsStructured, askText, { answered, drugs, messages: context.messages, priorTable, recheckDoctors });
  // Per-doctor notes only where something failed or is pending — no full plan dumps.
  const notes = results
    .filter((r) => r.status !== 'done' || /Could not complete|NOT CONFIRMED/.test(r.text))
    .map((r) => {
      const keep = r.text.split('\n').filter((l) => /^\*\*|NPI|Could not complete|NOT CONFIRMED|No providers found/.test(l));
      return `${r.doctorName}:\n${keep.join('\n')}`.slice(0, 600);
    });
  const header = `Doctor network batch — ${results.length} doctors, ZIP ${common.zip || '33136'}, year ${Number(common.year) || UHC_PLAN_YEAR}. Finished: ${done}/${results.length}.` +
    (done < results.length ? ` Anything marked ${NOT_CONFIRMED} did not finish (or no NPI match) — never report it as out-of-network.` : '');
  // Anything that ran out of time is re-checked in the background: the unfinished lookups keep running, and the page
  // gets the same table re-rendered when they finish (services/recheckJobs.js, GET /chat/recheck/:id).
  const timedOutDocs = results.filter((r) => r.status === 'timeout' || (r.status === 'partial' && r.structured && (r.structured.pending || []).length));
  const timedOutMeds = drugs.filter((r) => r && r.timedOut);
  let recheckId = '';
  if ((timedOutDocs.length || timedOutMeds.length) && context.recheck === true) {
    const job = require('./recheckJobs').startRecheck(async ({ deadlineAt: until }) => {
      const redone = await Promise.all(results.map((r, k) => (timedOutDocs.includes(r)
        ? lookupDoctor({ ...common, ...doctors[k], planId: undefined, planIds: guestPlanIdsFor([doctors[k].planId, common.planId, toolInput.planIds], planAskText) }, { deadlineAt: until, npiCap, background: true }).catch(() => r)
        : r)));
      const docs2 = dedupeDoctorRows(redone.map((r) => ({ ...r.structured, requestedName: r.doctorName, status: r.status })));
      const drugs2 = await Promise.all(drugs.map((r) => {
        if (!r || !r.timedOut) return r;
        const raw = rawDrug.get(r.drugName);
        return raw ? raceDeadline(raw.promise, until, () => r, { unref: true }).then((x) => x || r) : r;
      }));
      const { toExportDrug, toExportDrugs } = require('./formularyLookup');
      return {
        rendered: (() => { const N = require('./doctorPlanNarrow'); return N.dropDanglingListLines(N.stripWhyThesePlans(renderedAnswer(docs2, askText, { answered, drugs: drugs2, medsUnreadable, recheck: false }))); })(),
        toolResults: [
          ...docs2.map((d) => ({ tool: 'lookup_provider_network', output: d })),
          ...drugs2.filter(Boolean).map((r) => ({ tool: 'lookup_formulary', output: { ...r, drug: toExportDrug(r), drugs: toExportDrugs(r) } })),
        ],
        stillTimedOut: docs2.filter((d) => d.status === 'timeout').length + drugs2.filter((r) => r && r.timedOut).length,
        doctorsRechecked: timedOutDocs.length,
        medsRechecked: timedOutMeds.length,
      };
    });
    recheckId = job.id;
  }
  return {
    recheckId,
    text: [header, '', summary.text, notes.length ? `\nNOTES:\n${notes.join('\n')}` : '',
      medsUnreadable ? `\nMEDS NOT READ: the ask names drugs (${unreadTokens.join(', ')}) but no med list could be read. Tell the agent: "Couldn't read the medication list. Re-send as 'Meds: a, b, c'". Do not write a meds table.` : '',
    ].join('\n').slice(0, 12000),
    structured: { doctors: doctorsStructured, finished: done, total: results.length, questions: summary.questions, rendered: renderedAnswer(doctorsStructured, askText, { answered, drugs, medsUnreadable, recheck: Boolean(recheckId), messages: context.messages, priorTable, recheckDoctors }), medsUnreadable, ...(recheckId ? { recheckId } : {}) },
    expand: doctorsStructured,
    // Priced meds ride along as their own tool results (fallback tables + Excel/PDF export read them).
    extraToolResults: [...drugs.map((r) => {
      const { toExportDrug, toExportDrugs } = require('./formularyLookup');
      return { tool: 'lookup_formulary', output: { ...r, drug: toExportDrug(r), drugs: toExportDrugs(r) } };
    }), ...(recheckId ? [{ tool: 'recheck', output: { recheckId } }] : [])],
    status: done === results.length ? 'done' : 'partial',
  };
}

module.exports = {
  guestCheckStatus,
  sunfireCheckStatus,
  savedDoctorNpis,
  savedNpiFor,
  stripSavedStatus,
  planIdsFrom,
  guestPlanIdsFor,
  lookupProviderNetwork,
  formatDoctorText,
  earlyMedPlanIds,
  fhirCheck,
  npiRecordInfo,
  FHIR_CARRIERS,
  lookupDoctor,
  dentalDoctorResult,
  normalizeDoctorList,
  clearProviderCache,
  invalidateProviderCacheFor,
  cacheKey,
  lookupResultComplete,
  raceDeadline,
  createLimiter,
  NOT_CONFIRMED,
};
