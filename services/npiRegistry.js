/**
 * CMS NPI Registry helpers for provider lookup.
 *
 * Traps (2026-09-02, Lazaro Miguel Garcia NPI 1598792707):
 *   - A 10-digit NPI in the agent message must be looked up by number. Name
 *     search is how Max used to miss this PCP and only return other Garcias.
 *   - ZIP on the CMS query is a hard filter. 33166 hits the Miami Springs NP
 *     and never the Family Medicine MD 4.6 miles away in 33125. Search
 *     statewide, then rank by ZIP / middle name / MD|DO credential.
 *   - Trailing "MD" and "Dr. … at Salus Health" must not become the last name.
 *
 * Clinic / group names (2026-10-02, Miami Neurology & Rehab Specialists):
 *   - NPI-1 last-name search treats "Specialists" as a person and misses the
 *     org. Use NPI-2 organization_name with a trailing wildcard
 *     (`MIAMI NEUROLOGY*`) — CMS does not substring-match without `*`.
 *   - DBA MNRS is not in NPPES other_names. Aliases come from the clinic site
 *     or the agent, not from inventing a marketing name.
 */

// Names are read through the one normalizer (artifacts/doctor-name.js).
const DN = require('../artifacts/doctor-name.js');
const { CREDENTIAL_RE, ORG_HINT_RE, CRED_TOKEN_RE, SPECIALTY_HINT_RE, SURNAME_PARTICLES, cleanDoctorQuery, parseName, looksLikeOrganization, joinedParticleSplits } = DN;

const NPI_REGISTRY_BASE = 'https://npiregistry.cms.hhs.gov/api/';
const FETCH_TIMEOUT_MS = 12_000;
const NPI_RETRIES = 2;
const NPI_RETRY_DELAY_MS = Number(process.env.NPPES_RETRY_DELAY_MS || 400);
const CMS_PAGE_LIMIT = 20;
const DEFAULT_RETURN_LIMIT = 5;



const ORG_STOP = new Set(['and', 'of', 'the', 'at', 'for', 'a', 'an', 'llc', 'inc', 'pllc', 'dba', 'pa', '&']);

const ORG_ABBREV = {
  rehab: 'rehabilitation',
  spec: 'specialists',
  specialist: 'specialists',
  specialists: 'specialists',
  assoc: 'associates',
  associates: 'associates',
  ctr: 'center',
  neuro: 'neurology',
};

async function fetchJSON(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractNpi(text) {
  const m = String(text || '').match(/\b(\d{10})\b/);
  return m ? m[1] : null;
}




function allLocationAddresses(result) {
  const addrs = [...(result?.addresses || []), ...(result?.practiceLocations || [])];
  const locs = addrs.filter((a) => a.address_purpose === 'LOCATION' || (!a.address_purpose && a.address_1));
  return locs.length ? locs : addrs;
}

function locationZip(result) {
  const loc = allLocationAddresses(result)[0] || {};
  return String(loc.postal_code || '').slice(0, 5);
}


function orgQueryVariants(name) {
  const raw = String(name || '').trim();
  if (!raw) return [];
  const cleaned = raw.replace(/[.,/]/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = cleaned.split(' ').filter((t) => t && !ORG_STOP.has(t.toLowerCase()));
  if (!tokens.length || tokens.join('').length < 4) return [];
  const expanded = tokens.map((t) => ORG_ABBREV[t.toLowerCase()] || t);
  const variants = new Set();
  const add = (s) => {
    const v = String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();
    if (v.length < 3) return;
    variants.add(v.endsWith('*') ? v : `${v}*`);
  };
  add(cleaned);
  add(expanded.join(' '));
  if (expanded.length >= 2) add(expanded.slice(0, 2).join(' '));
  if (expanded.length >= 3) add(expanded.slice(0, 3).join(' '));
  if (tokens.length >= 2) add(tokens.slice(0, 2).join(' '));
  return [...variants];
}

function isPharmacyRecord(r) {
  const tax = (r?.taxonomies || []).map((t) => t.desc || t.code || '').join(' ');
  const name = String(r?.basic?.organization_name || displayName(r) || '');
  return /pharmac/i.test(tax) || /\bpharmacy\b/i.test(name);
}

function displayName(result) {
  const b = result?.basic || {};
  if (b.organization_name) {
    const dba = (result.other_names || [])
      .map((o) => o.organization_name || o.code)
      .filter(Boolean);
    return dba.length ? `${b.organization_name} (DBA ${dba.join(', ')})` : b.organization_name;
  }
  return [b.first_name, b.middle_name, b.last_name, b.credential].filter(Boolean).join(' ');
}

function formatAddressLine(addr) {
  if (!addr) return '';
  return [
    addr.address_1,
    addr.address_2,
    addr.city,
    addr.state,
    String(addr.postal_code || '').slice(0, 5),
  ].filter(Boolean).join(', ');
}

function formatClinicRecord(result) {
  const locations = allLocationAddresses(result);
  const phones = [...new Set(locations.map((a) => a.telephone_number).filter(Boolean))];
  const aliases = (result.other_names || [])
    .map((o) => o.organization_name || o.code)
    .filter(Boolean);
  const spec = (result.taxonomies || []).find((t) => t.primary)?.desc
    || (result.taxonomies || [])[0]?.desc
    || null;
  return {
    npi: result.number,
    enumerationType: result.enumeration_type || (result.basic?.organization_name ? 'NPI-2' : 'NPI-1'),
    officialName: displayName(result),
    organizationName: result.basic?.organization_name || null,
    aliases,
    specialty: spec,
    addresses: locations.map((a) => ({
      line: formatAddressLine(a),
      city: a.city || null,
      state: a.state || null,
      zip: String(a.postal_code || '').slice(0, 5) || null,
      phone: a.telephone_number || null,
    })),
    phones,
    status: result.basic?.status || null,
  };
}

function orgTokenSet(name) {
  return new Set(
    String(name || '')
      .toUpperCase()
      .replace(/[.,/&]/g, ' ')
      .split(/\s+/)
      .map((t) => ORG_ABBREV[t.toLowerCase()] ? ORG_ABBREV[t.toLowerCase()].toUpperCase() : t)
      .filter((t) => t && !ORG_STOP.has(t.toLowerCase()))
  );
}

function rankOrgScore(result, { zip, city, organizationName } = {}) {
  let s = rankScore(result, { zip });
  const qz = String(zip || '').slice(0, 5);
  if (qz) {
    for (const addr of allLocationAddresses(result)) {
      const z = String(addr.postal_code || '').slice(0, 5);
      if (z === qz) s += 100;
      else if (z.slice(0, 3) === qz.slice(0, 3)) s += 20;
    }
  }
  const qc = String(city || '').trim().toUpperCase();
  if (qc) {
    for (const addr of allLocationAddresses(result)) {
      if (String(addr.city || '').toUpperCase() === qc) s += 40;
    }
  }
  const qTokens = orgTokenSet(organizationName);
  const nameTokens = orgTokenSet(result?.basic?.organization_name);
  if (qTokens.size && nameTokens.size) {
    let overlap = 0;
    for (const t of qTokens) {
      if (nameTokens.has(t)) overlap += 1;
    }
    s += overlap * 25;
  }
  return s;
}

function rankOrgResults(results, query) {
  return [...results].sort((a, b) => rankOrgScore(b, query) - rankOrgScore(a, query));
}

async function lookupByOrganizationName({
  organizationName,
  state = 'FL',
  zip,
  city,
  limit = DEFAULT_RETURN_LIMIT,
} = {}) {
  const variants = orgQueryVariants(organizationName);
  if (!variants.length) return [];
  const byNumber = new Map();
  for (const q of variants.slice(0, 4)) {
    const p = new URLSearchParams({
      version: '2.1',
      enumeration_type: 'NPI-2',
      organization_name: q,
      limit: String(CMS_PAGE_LIMIT),
    });
    if (state) p.set('state', state);
    const data = await fetchJSON(`${NPI_REGISTRY_BASE}?${p}`);
    for (const rec of data?.results || []) {
      if (rec?.number && !byNumber.has(rec.number)) byNumber.set(rec.number, rec);
    }
  }
  return rankOrgResults([...byNumber.values()], { zip, city, organizationName }).slice(0, limit);
}

// Not a treating doctor: behavior techs, counselors, aides. Never the doctor an agent named.
const NON_PROVIDER_CRED_RE = /\b(RBT|BCBA|BCABA|LMHC|LCSW|LMFT|CNA|HHA|CMA|EMT|RT|CPHT|PHARM\s*TECH)\b/i;
// Case managers too: "Carlos Alberto Sosa Rosales" (NPI 1922503820) is a case manager, not the client's doctor (2026-10-06).
const NON_PROVIDER_TAXONOMY_RE = /behavior technician|behavior analyst|counselor|social worker|technician|aide|assistant, home health|marriage|doula|massage|case manag/i;

function isNonProvider(result) {
  const b = result?.basic || {};
  const tax = (result?.taxonomies || []).map((t) => t.desc || '').join(' ');
  return NON_PROVIDER_CRED_RE.test(String(b.credential || '')) || NON_PROVIDER_TAXONOMY_RE.test(tax);
}

/**
 * Specialty she typed ("Surgeon", "(PCP)", "cardiologist") — taken from parentheses or a trailing
 * hint before cleanDoctorQuery strips it. Used to rank NPPES hits; never to invent a specialty.
 */
function extractAskedSpecialty(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  const paren = (s.match(/\(([^)]+)\)/) || [])[1];
  if (paren && !/,/.test(paren) && !/^\d{10}$/.test(paren.trim())) {
    const p = paren.trim();
    const last = p.split(/\s+/).pop() || '';
    if (SPECIALTY_HINT_RE.test(p) || SPECIALTY_HINT_RE.test(last)
      || /\b(?:surg|cardio|neuro|ortho|derm|uro|gastro|onc|endo|pulm|nephro|pcp|primary|internal|family|gyn|obgyn|anesthet|anesthes)\w*/i.test(p)) {
      return p;
    }
  }
  const dash = s.split(/\s+[-–—]\s+/).slice(1).join(' ').replace(/\s+at\s+.*/i, '').trim();
  if (dash && dash.split(/\s+/).length <= 4
    && /\b(?:surg|cardio|pcp|primary|internal|family|neuro|ortho)\w*/i.test(dash)
    && !/\b(?:group|clinic|hospital|associates|baptist|health|institute)\b/i.test(dash)) {
    return dash;
  }
  const parts = s.split(/\s+/);
  const last = (parts[parts.length - 1] || '').replace(/[.,]/g, '');
  if (parts.length >= 3 && SPECIALTY_HINT_RE.test(last)) return last;
  return '';
}

// Asked label → NPPES taxonomy. "Surgeon" is Surgery (208600000X), never a CRNA.
const SPECIALTY_GROUPS = [
  {
    ask: /\b(?:surgeons?|surgery|general\s+surg(?:ery|eon)?)\b/i,
    tax: /\bsurgery\b|\bsurgeon\b/i,
    codes: ['208600000X', '2086S0122X', '2086S0129X', '2086S0102X', '2086X0206X', '2086H0002X', '2086S0105X', '208C00000X', '208G00000X', '207T00000X', '207X00000X', '207Y00000X', '208200000X'],
    nppesDesc: 'Surgery',
    exclude: /anesthet|anesthes|nurse|assistant|technician|chiropract|optometr|podiatr|dentist|massage|pharmacist|behavior/i,
  },
  {
    ask: /\b(?:pcp|primary\s+care|internist|internal(?:\s+medicine)?|family(?:\s+(?:medicine|practice|doctor))?)\b/i,
    tax: /internal medicine|family medicine|primary care|general practice|nurse practitioner|physician assistant/i,
    nppesDesc: 'Internal Medicine',
  },
  {
    ask: /\bcardio/i,
    tax: /cardio/i,
    nppesDesc: 'Cardiovascular Disease',
  },
];

function taxonomyBlob(result) {
  const taxes = result?.taxonomies || [];
  const primary = taxes.find((t) => t.primary) || taxes[0] || {};
  return {
    desc: taxes.map((t) => t.desc || '').join(' | '),
    codes: taxes.map((t) => String(t.code || '')),
    primary,
  };
}

/**
 * true = this NPPES record is the specialty she asked for; false = a different specialty
 * (do not match); null = she did not name a specialty, so ranking stays name/ZIP only.
 */
function specialtyAgrees(asked, result) {
  const q = String(asked || '').trim();
  if (!q || /^(?:physician|doctor|specialist|care|medicine|dr)$/i.test(q)) return null;
  const { desc, codes, primary } = taxonomyBlob(result);
  const blob = `${desc} ${codes.join(' ')} ${primary.desc || ''} ${primary.code || ''}`;
  for (const g of SPECIALTY_GROUPS) {
    if (!g.ask.test(q)) continue;
    if (g.exclude && g.exclude.test(blob)) return false;
    if (g.codes && g.codes.some((c) => codes.includes(c) || primary.code === c)) return true;
    if (g.tax && g.tax.test(desc)) return true;
    return false;
  }
  const words = q.toLowerCase().split(/\W+/).filter((w) => w.length >= 4 && !/^(with|from|that|this|doctor)$/i.test(w));
  if (!words.length) return null;
  const d = desc.toLowerCase();
  if (words.some((w) => d.includes(w))) return true;
  return false;
}

function taxonomyDescriptionFor(specialty) {
  const q = String(specialty || '').trim();
  if (!q) return '';
  for (const g of SPECIALTY_GROUPS) {
    if (g.ask.test(q) && g.nppesDesc) return g.nppesDesc;
  }
  return '';
}

/**
 * Name first, place second: the doctor she named beats a different person who
 * happens to practice in the client's ZIP ("Carlos Sosa" must never resolve to
 * Amanda C Sosa, RBT, because Amanda's office is closer).
 * Specialty she typed outranks ZIP: "Surgeon" in 33196 is the Kendall MD, not a
 * Miami CRNA who happens to share the name (Maritza Paredes / Anthony Gonzalez, 2026-12-03).
 */
function rankScore(result, { zip, firstName, middleName, specialty } = {}) {
  let s = 0;
  const z = locationZip(result);
  const qz = String(zip || '').slice(0, 5);
  if (qz && z === qz) s += 100;
  else if (qz && z.slice(0, 3) === qz.slice(0, 3)) s += 25;
  const b = result?.basic || {};
  const fn = String(b.first_name || '').toUpperCase();
  const qf = String(firstName || '').toUpperCase();
  if (qf && fn === qf) s += 150;
  else if (qf && fn && fn[0] === qf[0]) s += 30;
  const mid = String(middleName || '').replace(/\./g, '').trim();
  if (mid && String(b.middle_name || '').toUpperCase().startsWith(mid.toUpperCase())) s += 40;
  if (/\b(MD|DO)\b/i.test(String(b.credential || '').replace(/\./g, ''))) s += 15;
  if (isNonProvider(result)) s -= 200;
  if (specialty) {
    const m = specialtyAgrees(specialty, result);
    if (m === true) s += 200;
    else if (m === false) s -= 150;
  }
  return s;
}

function rankResults(results, query) {
  return [...results].sort((a, b) => rankScore(b, query) - rankScore(a, query));
}

/** Same person she named? First name (or its initial / a middle name) must agree. */
function firstNameAgrees(result, firstName) {
  const qf = String(firstName || '').toUpperCase().replace(/\./g, '');
  if (!qf) return true;
  const b = result?.basic || {};
  const fn = String(b.first_name || '').toUpperCase();
  const mn = String(b.middle_name || '').toUpperCase();
  if (qf.length === 1) return fn.startsWith(qf) || mn.startsWith(qf);
  return fn === qf || mn === qf || fn.startsWith(qf) || qf.startsWith(fn) && fn.length >= 3;
}

/**
 * Typed middle name / initial vs NPPES middle and compound last.
 * "Noelle" keeps Melissa Noelle Franco DO and drops Melissa Franco PA.
 * "Fairbanks" matches FLAVIA FAIRBANKS RUANO even when the rest of the typed
 * surname (Lima de Oliveira) is a prior / compound name (Theresa Chamberlain, 2026-12-04).
 */
function middleNameAgrees(result, middleName) {
  const q = String(middleName || '').replace(/\./g, '').trim();
  if (!q) return true;
  const b = result?.basic || {};
  const recMid = String(b.middle_name || '').replace(/\./g, '').trim();
  const recLast = String(b.last_name || '');
  const q0 = q.split(/\s+/)[0];
  const Q = q0.toUpperCase();
  if (!Q) return true;
  if (Q.length === 1) {
    const r0 = recMid.split(/\s+/)[0] || '';
    return r0.toUpperCase().startsWith(Q);
  }
  const parts = `${recMid} ${recLast}`.toUpperCase().split(/[\s-]+/).filter(Boolean);
  return parts.some((p) => p === Q || p.startsWith(Q) || (Q.startsWith(p) && p.length >= 3));
}

/** Middle + last tokens, skipping surname particles — used to retry compound / changed surnames. */
function compoundSurnameParts(tokens) {
  return (tokens || []).slice(1).filter((t) => t && !SURNAME_PARTICLES.has(t.toLowerCase()) && t.replace(/[^A-Za-z]/g, '').length >= 3);
}

async function lookupByNumber(npi) {
  if (!npi) return [];
  const url = `${NPI_REGISTRY_BASE}?version=2.1&number=${encodeURIComponent(npi)}`;
  // fetchJSON answers null when NPPES does not answer (timeout, 5xx, a dropped connection under a
  // 6-doctor burst). An NPI she typed is the one thing never to drop on a single blip: retry, then fall
  // back to the name search (Gail's Rawan Jumean-Haddad, NPI 1184715435, read "No NPI match", 2026-10-08).
  let data = await fetchJSON(url);
  for (let i = 0; i < NPI_RETRIES && data == null; i += 1) {
    await new Promise((r) => setTimeout(r, NPI_RETRY_DELAY_MS * (i + 1)));
    data = await fetchJSON(url);
  }
  return data?.results || [];
}

async function nearbyNameMatches({ firstName, lastName, zip, state = 'FL' } = {}) {
  const z = String(zip || '').replace(/\D/g, '');
  if (!firstName || !lastName || z.length < 3) return [];
  const p = new URLSearchParams({
    version: '2.1', enumeration_type: 'NPI-1', state,
    first_name: firstName, last_name: lastName,
    postal_code: `${z.slice(0, 3)}*`,
    limit: String(CMS_PAGE_LIMIT),
  });
  const data = await fetchJSON(`${NPI_REGISTRY_BASE}?${p}`);
  return (data?.results || []).filter((r) => !isNonProvider(r));
}

async function taxonomyNameMatches({ firstName, lastName, taxonomyDescription, state = 'FL' } = {}) {
  if (!firstName || !lastName || !taxonomyDescription) return [];
  const p = new URLSearchParams({
    version: '2.1', enumeration_type: 'NPI-1', state,
    first_name: firstName, last_name: lastName,
    taxonomy_description: taxonomyDescription,
    limit: String(CMS_PAGE_LIMIT),
  });
  const data = await fetchJSON(`${NPI_REGISTRY_BASE}?${p}`);
  return (data?.results || []).filter((r) => !isNonProvider(r));
}

function mergeByNpi(lists) {
  const byNpi = new Map();
  for (const list of lists) {
    for (const r of list || []) {
      if (r?.number && !byNpi.has(r.number)) byNpi.set(r.number, r);
    }
  }
  return [...byNpi.values()];
}

async function lookupByName({ firstName, lastName, middleName, state = 'FL', zip, limit = DEFAULT_RETURN_LIMIT, specialty } = {}) {
  if (!lastName) return [];
  const p = new URLSearchParams({
    version: '2.1',
    enumeration_type: 'NPI-1',
    state,
    last_name: lastName,
    limit: String(CMS_PAGE_LIMIT),
  });
  if (firstName) p.set('first_name', firstName);
  const data = await fetchJSON(`${NPI_REGISTRY_BASE}?${p}`);
  const statewide = (data?.results || []).filter((r) => !isNonProvider(r));
  // Statewide NPPES pages the newest 20. A common name ("Anthony Gonzalez") buries the Kendall
  // surgeon behind a FIU CRNA. Merge the client's ZIP3 and, when she named a specialty, that
  // taxonomy so the right person is in the pool to rank (Maritza Paredes, 2026-12-03).
  const extra = [];
  if (zip && firstName) extra.push(nearbyNameMatches({ firstName, lastName, zip, state }));
  const taxDesc = taxonomyDescriptionFor(specialty);
  if (taxDesc && firstName) extra.push(taxonomyNameMatches({ firstName, lastName, taxonomyDescription: taxDesc, state }));
  const merged = mergeByNpi([statewide, ...(extra.length ? await Promise.all(extra) : [])]);
  return rankResults(merged, { zip, firstName, middleName, specialty }).slice(0, limit);
}

/**
 * NPPES fuzzes first names: first_name=Cheryl&last_name=Diaz returns "CHER DIAZ" (NP, Miami Beach)
 * and never "CHERYL L CASE-DIAZ MD" in Hialeah (Enrique Soley, 2026-10-07). When no hit carries her
 * exact first name, look in the client's area for that exact first name with the surname as one
 * part of a hyphenated / two-part last name. Those go first; the fuzzy hits stay as candidates.
 */
async function areaSurnamePartMatches({ firstName, lastName, zip, state = 'FL', extraLastNames } = {}) {
  const qf = String(firstName || '').toUpperCase().replace(/[^A-Z]/g, '');
  const surnames = [lastName, ...(extraLastNames || [])]
    .map((ln) => String(ln || '').toUpperCase().replace(/[^A-Z]/g, ''))
    .filter((s, i, a) => s.length >= 2 && a.indexOf(s) === i);
  const z = String(zip || '').replace(/\D/g, '');
  if (qf.length < 3 || !surnames.length || z.length < 3) return [];
  const p = new URLSearchParams({
    version: '2.1', enumeration_type: 'NPI-1', state, first_name: qf, postal_code: `${z.slice(0, 3)}*`, limit: String(CMS_PAGE_LIMIT),
  });
  const data = await fetchJSON(`${NPI_REGISTRY_BASE}?${p}`);
  return (data?.results || []).filter((r) => {
    if (isNonProvider(r)) return false;
    const b = r.basic || {};
    if (String(b.first_name || '').toUpperCase() !== qf) return false;
    const parts = String(b.last_name || '').toUpperCase().split(/[\s-]+/).filter(Boolean);
    if (parts.length < 2) return false;
    return surnames.some((ql) => parts.includes(ql) || parts.some((p2) => p2.startsWith(ql) || (ql.startsWith(p2) && p2.length >= 3)));
  });
}

function hasExactFirstName(results, firstName) {
  const qf = String(firstName || '').toUpperCase().replace(/[^A-Z]/g, '');
  return results.some((r) => {
    const b = r?.basic || {};
    return String(b.first_name || '').toUpperCase() === qf || String(b.middle_name || '').toUpperCase() === qf;
  });
}

// "Ian Del Conde", "Maria De La Cruz", "Juan Dos Santos" — the particle belongs to the last name.

/**
 * Resolve CMS NPI-1 and NPI-2 records from a pasted NPI and/or a name.
 * ZIP ranks matches; it does not filter them out. Clinic/group names try
 * organization search first (or as a fallback when the individual search misses).
 */

async function resolveNpiRecords({ doctorName = '', zip, state = 'FL', npi, limit = DEFAULT_RETURN_LIMIT, specialty } = {}) {
  const askedSpecialty = specialty || extractAskedSpecialty(doctorName);
  const number = extractNpi(npi) || extractNpi(doctorName);
  doctorName = cleanDoctorQuery(doctorName);
  if (number) {
    const byNumber = await lookupByNumber(number);
    if (byNumber.length) return byNumber;
  }

  const orgFirst = looksLikeOrganization(doctorName);
  const wantPharmacy = /pharmac/i.test(String(doctorName || ''));
  const rejectPharmacy = (list) => wantPharmacy ? list : (list || []).filter((r) => !isPharmacyRecord(r));
  if (orgFirst) {
    const org = rejectPharmacy(await lookupByOrganizationName({ organizationName: doctorName, zip, state, limit }));
    if (org.length) return org;
  }

  const parsed = parseName(doctorName);
  const tokens = [parsed.firstName, parsed.middleName, parsed.lastName].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
  const attempts = [];
  if (tokens.length >= 3) {
    // Particle in the middle ("Ian Del Conde") → compound last name first.
    const particleAt = tokens.findIndex((t, i) => i > 0 && i < tokens.length - 1 && SURNAME_PARTICLES.has(t.toLowerCase()));
    if (particleAt > 0) {
      const middleName = tokens.slice(1, particleAt).join(' ');
      attempts.push({ firstName: tokens[0], middleName, lastName: tokens.slice(particleAt).join(' ') });
      // NPPES often stores the compound hyphenated ("SANTA-CRUZ"); try that BEFORE splitting the
      // name, or "Carlos Santa Cruz" falls through to Carlos A Cruz — a different doctor (Victor, 2026-10-08).
      attempts.push({ firstName: tokens[0], middleName, lastName: tokens.slice(particleAt).join('-') });
      // …and joined ("de Arriba" registered as "DEARRIBA").
      attempts.push({ firstName: tokens[0], middleName, lastName: tokens.slice(particleAt).join('') });
    }
  }
  attempts.push(parsed);
  // "Ojeda-Correal" typed with a hyphen, registered as "OJEDA CORREAL" (medicare.gov: "German Ojeda Correal"): try the
  // space form, then each half, before giving up (Candy Winfrey, 2026-10-13).
  if (parsed.lastName && /[-–]/.test(parsed.lastName)) {
    const parts = parsed.lastName.split(/[-–]/).map((x) => x.trim()).filter(Boolean);
    attempts.push({ ...parsed, lastName: parts.join(' ') });
    if (parts.length === 2) {
      attempts.push({ ...parsed, lastName: parts[0] });
      attempts.push({ ...parsed, lastName: parts[1] });
    }
  }
  // A particle surname typed joined: "Edgardo Dearriba" is NPPES "DE ARRIBA" (Nancy Blanco De Pajaro, 2026-10-17).
  for (const v of joinedParticleSplits(parsed.lastName)) attempts.push({ ...parsed, lastName: v });
  if (tokens.length >= 3) {
    attempts.push({ firstName: tokens[0], lastName: tokens.slice(1).join(' ') });
    attempts.push({ firstName: tokens[0], lastName: tokens.slice(-2).join(' ') });
    attempts.push({ firstName: tokens[0], lastName: tokens.slice(-2).join('-') });
    // Changed / compound surnames: "Flavia Fairbanks Lima de Oliveira" is NPPES
    // "FAIRBANKS RUANO" — retry middle+last as a compound, then the first surname part
    // with a trailing wildcard (Theresa Chamberlain, 2026-12-04).
    const firstSur = tokens.slice(1).find((t) => t && !SURNAME_PARTICLES.has(t.toLowerCase()));
    if (firstSur && firstSur.length >= 3) {
      attempts.push({ firstName: tokens[0], lastName: firstSur });
      attempts.push({ firstName: tokens[0], lastName: `${firstSur}*` });
    }
  }
  const extraSurnames = compoundSurnameParts(tokens);
  const seen = new Set();
  let results = [];
  for (const attempt of attempts) {
    const key = `${attempt.firstName || ''}|${attempt.lastName || ''}`.toLowerCase();
    if (!attempt.lastName || seen.has(key)) continue;
    seen.add(key);
    results = await lookupByName({ ...attempt, zip, state, limit, specialty: askedSpecialty });
    if (attempt.firstName && (!results.length || !hasExactFirstName(results, attempt.firstName))) {
      const area = await areaSurnamePartMatches({
        firstName: attempt.firstName,
        lastName: attempt.lastName,
        zip,
        state,
        extraLastNames: extraSurnames,
      });
      if (area.length) {
        const ids = new Set(area.map((r) => r.number));
        return [...rankResults(area, { zip, firstName: attempt.firstName, middleName: parsed.middleName, specialty: askedSpecialty }), ...results.filter((r) => !ids.has(r.number))].slice(0, Math.max(limit, area.length + 1));
      }
    }
    if (results.length) return results;
  }
  // Longer registered last names: "Ian Del Conde" is NPPES "DEL CONDE POZZI". NPPES takes a
  // trailing * after 2+ letters; the first name still has to agree.
  if (parsed.firstName) {
    const stems = [];
    if (tokens.length >= 3) {
      const firstSur = tokens.slice(1).find((t) => t && !SURNAME_PARTICLES.has(t.toLowerCase()));
      if (firstSur) stems.push(firstSur);
      stems.push(tokens.slice(1).join(' '));
    }
    if (parsed.lastName) stems.push(parsed.lastName);
    for (const stem of [...new Set(stems)]) {
      if (stem.replace(/[^A-Za-z]/g, '').length < 2) continue;
      const wild = await lookupByName({ firstName: tokens[0], lastName: `${stem}*`, zip, state, limit: CMS_PAGE_LIMIT });
      const keep = wild.filter((r) => firstNameAgrees(r, tokens[0])).slice(0, limit);
      if (keep.length) return keep;
    }
  }
  // Last name only — but only people whose first name agrees with hers. A different
  // first name is a different person: better "no NPI match, send the NPI" than a wrong doctor.
  if (parsed.lastName && parsed.firstName) {
    const lastOnly = await lookupByName({ lastName: parsed.lastName, zip, state, limit: CMS_PAGE_LIMIT });
    results = lastOnly.filter((r) => firstNameAgrees(r, parsed.firstName)).slice(0, limit);
    if (results.length) return results;
  }

  if (!orgFirst && doctorName) {
    const orgs = await lookupByOrganizationName({ organizationName: doctorName, zip, state, limit });
    // A person's name only matches a clinic that carries their surname ("Sosa"), never one
    // that shares first names ("CARLOS ALBERTO ALSINA MORFA APRN CORP" ≠ Carlos Alberto Sosa Rosales).
    const surnames = tokens.slice(tokens.length >= 4 ? 2 : 1)
      .map((t) => t.toUpperCase().replace(/[^A-Z]/g, ''))
      .filter((t) => t.length >= 3 && !SURNAME_PARTICLES.has(t.toLowerCase()));
    if (!surnames.length) return orgs;
    return orgs.filter((r) => {
      const words = orgTokenSet(r?.basic?.organization_name);
      return surnames.some((t) => words.has(t));
    });
  }
  return results;
}

// People who treat patients (not pharmacists, dentists, techs, nurses' aides…).
const TREATING_CRED_RE = /\b(M\.?D|D\.?O|N\.?P|APRN|ARNP|FNP|DNP|PA-?C|PA|AGACNP|ACNP|DPM|OD)\b/i;
const NOT_TREATING_TAX_RE = /pharmac|dentist|registered nurse|massage|mechanotherap|counselor|social worker|technician|behavior|case manag|dietitian|optician/i;

/** Edit distance with adjacent swaps counting as one typo ("Mortyko" ↔ "Morytko" = 1). */
function spellingDistance(a, b) {
  const x = String(a || '').toLowerCase().replace(/[^a-z]/g, '');
  const y = String(b || '').toLowerCase().replace(/[^a-z]/g, '');
  const d = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array(y.length).fill(0)]);
  for (let j = 1; j <= y.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= x.length; i += 1) {
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[x.length][y.length];
}

/** Same last name, or one typo / extra letter (Vila ↔ Villa, Mitriani ↔ Mitrani). */
function lastNameClose(a, b) {
  const x = String(a || '').toLowerCase().replace(/[^a-z]/g, '');
  const y = String(b || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  return spellingDistance(x, y) <= 1;
}

const DENTAL_ASK_RE = /\b(?:dds|d\.d\.s|dmd|d\.m\.d|dentist\w*|dentisry|dental|orthodont\w*|endodont\w*|periodont\w*|prosthodont\w*)\b/i;
const DENTIST_CRED_RE = /\b(?:D\.?D\.?S|D\.?M\.?D)\b/i;

/**
 * `opts.dental`: she asked for a dentist or a dental practice ("Pinecrest Modern Dentistry",
 * "Salome Fraga DMD") — then dentists ARE the people she means (Gerry Cabrera, 2026-10-19).
 */
function isTreating(r, opts = {}) {
  const tax = (r.taxonomies || []).map((t) => t.desc || '').join(' ');
  if (opts.dental && !isNonProvider(r) && (/dentist/i.test(tax) || DENTIST_CRED_RE.test(String(r.basic?.credential || '')))) return true;
  if (isNonProvider(r) || NOT_TREATING_TAX_RE.test(tax)) return false;
  return TREATING_CRED_RE.test(String(r.basic?.credential || ''))
    || /medicine|surgery|cardio|neuro|pediatr|psychiatr|oncolog|urolog|nephrolog|pulmonar|gastro|endocrin|rheumat|dermat|ophthal|orthop|family|internal|nurse practitioner|physician assistant/i.test(tax);
}

function surnameTokens(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[^A-Z\s-]/g, ' ').split(/[\s-]+/).filter((w) => w.length >= 3);
}

/**
 * No exact match for the name she gave? Find the closest real treating providers
 * instead of asking her for an NPI — including likely misspellings:
 * "John Mortyko" → John A Morytko, MD (one swapped letter). Candidates come from
 * the same last name, the same first name + first 3 letters, and the first 4
 * letters; they rank by spelling distance, same first name, nearest ZIP.
 * `spelling: true` marks a different spelling of the last name. Unique 1-typo
 * treating MDs are auto-picked so directories can run; a dentist-only 1-typo
 * (Alessandro Vila → Alessandro Villa DDS) is asked, never auto-matched
 * (Yahoska / Mr. Paredes, 2026-12-03).
 */
async function suggestSimilarProviders({ doctorName = '', zip, state = 'FL', limit = 3 } = {}) {
  const parsed = parseName(cleanDoctorQuery(doctorName));
  const last = String(parsed.lastName || '');
  if (last.replace(/[^A-Za-z]/g, '').length < 3) return [];
  const first = String(parsed.firstName || '');
  const queries = [{ last_name: last }];
  if (first) queries.push({ first_name: first, last_name: `${last.slice(0, 3)}*` });
  if (last.length >= 5) queries.push({ last_name: `${last.slice(0, 4)}*` });
  if (first && last.length >= 4) queries.push({ first_name: first, last_name: `${last.slice(0, 2)}*` });
  const firstSur = compoundSurnameParts([parsed.firstName, parsed.middleName, parsed.lastName].filter(Boolean).join(' ').split(/\s+/))[0];
  if (first && firstSur && firstSur.toUpperCase() !== last.toUpperCase()) {
    queries.push({ first_name: first, last_name: firstSur });
    queries.push({ first_name: first, last_name: `${firstSur}*` });
  }
  const seen = new Set();
  const found = [];
  const dental = DENTAL_ASK_RE.test(String(doctorName || ''));
  for (const q of queries) {
    const p = new URLSearchParams({ version: '2.1', enumeration_type: 'NPI-1', state, limit: '200', ...q });
    const data = await fetchJSON(`${NPI_REGISTRY_BASE}?${p}`);
    for (const r of data?.results || []) {
      if (seen.has(r.number)) continue;
      const treating = isTreating(r, { dental });
      // 1-typo last name that only hits a dentist: still surface them so Max can ASK
      // which Alessandro Villa, never auto-pick a DDS on a medical list (Vila, 2026-12-03).
      const dentistClose = !dental && isDentistRecord(r)
        && first
        && firstNameAgrees(r, first)
        && lastNameClose(r.basic?.last_name, last);
      if (!treating && !dentistClose) continue;
      seen.add(r.number);
      found.push(r);
    }
  }
  const maxTypos = Math.max(2, Math.floor(last.replace(/[^A-Za-z]/g, '').length / 3));
  const qz = String(zip || '').slice(0, 3);
  const qf = first.toUpperCase();
  const scored = found.map((r) => {
    const candLast = String(r.basic?.last_name || '');
    const candWords = candLast.split(/[\s-]+/).filter(Boolean);
    const dist = Math.min(spellingDistance(last, candLast), ...candWords.map((w) => spellingDistance(last, w)));
    const fn = String(r.basic?.first_name || '').toUpperCase();
    let s = 100 - dist * 30;
    if (qf && fn === qf) s += 60;
    else if (qf && fn[0] === qf[0]) s += 20;
    if (qz && locationZip(r).slice(0, 3) === qz) s += 25;
    if (/\b(MD|DO)\b/i.test(String(r.basic?.credential || '').replace(/\./g, ''))) s += 5;
    return { r, dist, s };
  }).filter((x) => x.dist <= maxTypos)
    // A different last-name spelling only counts when the first name also agrees (or there is none).
    .filter((x) => x.dist === 0 || !qf || String(x.r.basic?.first_name || '').toUpperCase()[0] === qf[0]);
  // When a near first-name exists (Richardo → Ricardo), drop unrelated same-surname people
  // (Alfredo / Rafael Machado). No near first name (Carlos Sosa, no treating Carlos) → keep
  // the last-name pool so Max can still ask "which one?".
  const firstNear = (x) => {
    if (!qf) return true;
    const fn = String(x.r.basic?.first_name || '').toUpperCase();
    return firstNameAgrees(x.r, first) || spellingDistance(fn, qf) <= 2;
  };
  const nearFirst = scored.filter(firstNear);
  // Compound names ("Carlos Alberto Sosa Rosales"): a candidate that shares only the last
  // word (Julio Cesar Rosales) is a different person. Keep a surname-only match when the
  // first name is the same / one typo away, or the candidate also carries another word she gave.
  const askedWords = new Set(surnameTokens(parsed.middleName));
  // Near first-name wins for a simple last-name search (Richardo → Ricardo, drop Alfredo).
  // A compound name still keeps relatives who share another surname token (Sosa Rosales).
  const pool = qf && nearFirst.length && !askedWords.size ? nearFirst : scored;
  const relevant = askedWords.size
    ? pool.filter((x) => {
      const b = x.r.basic || {};
      const fn = String(b.first_name || '').toUpperCase();
      if (!qf || fn === qf || spellingDistance(qf, fn) <= 1) return true;
      return surnameTokens(`${b.middle_name || ''} ${b.last_name || ''}`).some((w) => askedWords.has(w));
    })
    : pool;
  relevant.sort((a, b) => b.s - a.s);
  return relevant.slice(0, limit).map(({ r, dist }) => {
    const loc = (r.addresses || []).find((a) => a.address_purpose === 'LOCATION') || {};
    const b = r.basic || {};
    const name = [b.first_name, b.middle_name, b.last_name].filter(Boolean).join(' ').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
    return {
      name: `${name}${b.credential ? `, ${String(b.credential).replace(/\./g, '')}` : ''}`,
      npi: r.number,
      specialty: ((r.taxonomies || []).find((t) => t.primary) || (r.taxonomies || [])[0] || {}).desc || '',
      city: String(loc.city || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()),
      spelling: dist > 0,
      isDentist: isDentistRecord(r),
    };
  });
}

/**
 * Unique treating MD whose last name is one typo from what she typed, same first name.
 * Used so Mitriani / Dylweski actually hit the carrier directories. Dentists never qualify.
 */
function uniqueSpellingMedicalPick(suggestions, doctorName) {
  const parsed = parseName(cleanDoctorQuery(doctorName));
  const last = String(parsed.lastName || '');
  const first = String(parsed.firstName || '');
  if (!first || last.replace(/[^A-Za-z]/g, '').length < 4) return null;
  const medical = (suggestions || []).filter((s) => {
    if (!s || !s.npi || !s.spelling) return false;
    if (s.isDentist || /dentist/i.test(String(s.specialty || ''))) return false;
    const pn = parseName(cleanDoctorQuery(s.name));
    if (!lastNameClose(pn.lastName, last)) return false;
    return firstNameAgrees({ basic: { first_name: pn.firstName, middle_name: pn.middleName } }, first);
  });
  return medical.length === 1 ? medical[0] : null;
}

/**
 * Several real people share the name she typed, near her ZIP: [{ name, npi, specialty, city, spelling:false, sameName:true }]
 * (Jorge Rivero / Evelyn Nieves, 2026-10-20: "Ricardo Espinosa" is both a PA in Virginia Gardens, NPI 1346449220, and a
 * dentist in Hialeah Gardens, NPI 1083825665; Max silently took the PA and checked him in the medical directories).
 * [] when exactly one plausible person is near — that one is picked as before. "Plausible" = a treating provider or a
 * dentist whose practice ZIP is in her area (same first two digits, ZIP3 within 3). With a dental hint in the name
 * ("Ricardo Espinosa DMD", "dentist") a single dentist is not ambiguous.
 */
function candidateFromRecord(r, extra = {}) {
  const loc = (r.addresses || []).find((a) => a.address_purpose === 'LOCATION') || {};
  const b = r.basic || {};
  const name = [b.first_name, b.middle_name, b.last_name].filter(Boolean).join(' ').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  const isDent = (rec) => /dentist/i.test((rec.taxonomies || []).map((t) => t.desc || '').join(' ')) || DENTIST_CRED_RE.test(String(rec.basic?.credential || ''));
  return {
    name: `${name}${b.credential ? `, ${String(b.credential).replace(/\./g, '')}` : ''}`,
    npi: r.number,
    specialty: ((r.taxonomies || []).find((t) => t.primary) || (r.taxonomies || [])[0] || {}).desc || '',
    city: String(loc.city || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()),
    spelling: false,
    sameName: true,
    isDentist: isDent(r),
    ...extra,
  };
}

function sameNameCandidates(records, doctorName, zip, { max = 4, specialty } = {}) {
  const parsed = parseName(cleanDoctorQuery(doctorName));
  const qf = String(parsed.firstName || '').toUpperCase();
  const ql = String(parsed.lastName || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!qf || qf.length < 2 || ql.length < 2) return [];
  const qz = String(zip || '').slice(0, 5);
  const near = (r) => {
    const z = locationZip(r);
    if (!qz || !z) return true;
    return z.slice(0, 2) === qz.slice(0, 2) && Math.abs(Number(z.slice(0, 3)) - Number(qz.slice(0, 3))) <= 3;
  };
  const dentalHint = DENTAL_ASK_RE.test(String(doctorName || ''));
  const askedSpec = specialty || extractAskedSpecialty(doctorName);
  const seen = new Set();
  let people = (records || []).filter((r) => {
    if (!r || r.enumeration_type === 'NPI-2' || seen.has(r.number)) return false;
    const b = r.basic || {};
    const fn = String(b.first_name || '').toUpperCase();
    const last = String(b.last_name || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).join('');
    if (fn !== qf || !(last.includes(ql) || ql.includes(last) || lastNameClose(last, ql))) return false;
    if (!isTreating(r, { dental: true }) || !near(r)) return false;
    seen.add(r.number);
    return true;
  });
  if (askedSpec) {
    const specHits = people.filter((r) => specialtyAgrees(askedSpec, r) === true);
    if (specHits.length === 1) return [];
    if (specHits.length >= 2) people = specHits;
  }
  if (parsed.middleName) {
    const midHits = people.filter((r) => middleNameAgrees(r, parsed.middleName));
    if (midHits.length === 1) return [];
    if (midHits.length >= 2) people = midHits;
  }
  if (people.length < 2) return [];
  const isDent = (r) => /dentist/i.test((r.taxonomies || []).map((t) => t.desc || '').join(' ')) || DENTIST_CRED_RE.test(String(r.basic?.credential || ''));
  if (dentalHint && people.filter(isDent).length === 1) return [];
  const zDist = (r) => (qz ? Math.abs(Number(locationZip(r) || 99999) - Number(qz)) : 0);
  const specRank = (r) => (askedSpec && specialtyAgrees(askedSpec, r) === true ? 0 : 1);
  const ordered = [...people].sort((a, b) => specRank(a) - specRank(b) || (dentalHint ? (isDent(b) - isDent(a)) : 0) || zDist(a) - zDist(b));
  return ordered.slice(0, max).map((r) => candidateFromRecord(r));
}

/**
 * Pick the NPPES record that matches the specialty she named, then the one nearest the client ZIP.
 * Several specialty matches → ask (never a silent pick). Zero specialty matches → ask, never the
 * wrong specialty (CRNA for "Surgeon").
 */
function isDentistRecord(r) {
  return /dentist/i.test((r.taxonomies || []).map((t) => t.desc || '').join(' '))
    || DENTIST_CRED_RE.test(String(r.basic?.credential || ''));
}

function medicalFirst(recs, zip) {
  const qz = String(zip || '').slice(0, 5);
  const zDist = (r) => (qz ? Math.abs(Number(locationZip(r) || 99999) - Number(qz)) : 0);
  return [...(recs || [])].sort((a, b) => Number(isDentistRecord(a)) - Number(isDentistRecord(b)) || zDist(a) - zDist(b));
}

function selectNpiRecords(records, doctorName, zip, { specialty, max = 4 } = {}) {
  const parsed = parseName(cleanDoctorQuery(doctorName));
  const asked = specialty || extractAskedSpecialty(doctorName);
  const ranked = rankResults(records || [], {
    zip,
    firstName: parsed.firstName,
    middleName: parsed.middleName,
    specialty: asked,
  });
  let firstOk = parsed.firstName
    ? ranked.filter((r) => firstNameAgrees(r, parsed.firstName))
    : ranked;
  // Typed middle name / initial: a unique full-name hit is auto-picked
  // (Melissa Noelle Franco → DO 1023266319, not Melissa Franco PA).
  if (parsed.middleName) {
    const midHits = firstOk.filter((r) => middleNameAgrees(r, parsed.middleName));
    if (midHits.length === 1) return { pick: midHits, ask: [] };
    if (midHits.length >= 2) firstOk = midHits;
  }
  const dentalHint = DENTAL_ASK_RE.test(String(doctorName || ''));
  const confirmWhich = /\bconfirm which one\b/i.test(String(doctorName || ''));
  const askOf = (recs, extra = {}) => medicalFirst(recs, zip).slice(0, max).map((r) => candidateFromRecord(r, extra));
  if (!asked) {
    const medicalOk = dentalHint ? firstOk : firstOk.filter((r) => !isDentistRecord(r));
    const pool = medicalOk.length ? medicalOk : firstOk;
    const same = sameNameCandidates(pool.length ? pool : ranked, doctorName, zip);
    if (same.length >= 2) return { pick: [], ask: same };
    // "confirm which one" / a dentist with no dental hint: never a silent pick
    // (Alessandro Villa DDS auto-picked; typo "Vila" must also ask — Yahoska / Mr. Paredes, 2026-12-03).
    if (confirmWhich || (!dentalHint && firstOk.length && !medicalOk.length)) {
      const recLast = String((firstOk[0] && firstOk[0].basic && firstOk[0].basic.last_name) || '');
      const spelling = Boolean(parsed.lastName) && spellingDistance(recLast, parsed.lastName) > 0;
      return { pick: [], ask: same.length ? same : askOf(pool.length ? pool : firstOk, { sameName: !spelling, spelling }) };
    }
    // A different first name is a different person — never silently swap
    // (Alessandro Vila ↛ Raul Ivan Vila, pathologist; Yahoska, 2026-12-03).
    if (parsed.firstName && !firstOk.length) {
      const ask = ranked.slice(0, max).map((r) => candidateFromRecord(r, { sameName: false }));
      return { pick: [], ask };
    }
    if (pool.length === 1) return { pick: pool, ask: [] };
    if (pool.length >= 2) {
      const sameFirst = sameNameCandidates(pool, doctorName, zip);
      if (sameFirst.length >= 2) return { pick: [], ask: sameFirst };
      // Compound / changed surname: two Fairbanks hits whose NPPES last is not the
      // typed last (Oliveira) — ask, never auto-assign a different specialty.
      if (parsed.middleName) return { pick: [], ask: askOf(pool, { sameName: true }) };
      return { pick: pool, ask: [] };
    }
    return { pick: ranked, ask: [] };
  }
  const specHits = ranked.filter((r) => specialtyAgrees(asked, r) === true);
  if (specHits.length === 1) {
    return { pick: specHits, ask: [] };
  }
  if (specHits.length >= 2) {
    const same = sameNameCandidates(specHits, doctorName, zip, { specialty: asked });
    if (same.length >= 2) return { pick: [], ask: same };
    return { pick: specHits, ask: [] };
  }
  const same = sameNameCandidates(ranked, doctorName, zip);
  const ask = same.length ? same : ranked.slice(0, max).map((r) => candidateFromRecord(r));
  return { pick: [], ask };
}

/**
 * A directory listed a same-name (and, when she named one, same-specialty) provider under a
 * different NPI than the one we resolved. That is not proof of Out — flag it.
 */
function sameNameDirectoryHit({ askedName, specialty, lookedUpNpi, hits } = {}) {
  const parsed = parseName(cleanDoctorQuery(askedName));
  const qf = String(parsed.firstName || '').toUpperCase();
  const ql = String(parsed.lastName || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!qf || !ql) return null;
  const askedSpec = specialty || extractAskedSpecialty(askedName);
  const looked = String(lookedUpNpi || '');
  for (const h of hits || []) {
    const npi = String(h.npi || h.NPI || h.number || h.providerNpi || '');
    if (!npi || npi === looked) continue;
    const name = String(h.name || h.providerName || h.ProviderName || (h.basic ? displayName(h) : '') || '');
    const pn = parseName(cleanDoctorQuery(name));
    const fn = String(pn.firstName || '').toUpperCase();
    const ln = String(pn.lastName || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (fn && fn !== qf) continue;
    if (ln && !ln.includes(ql) && !ql.includes(ln) && !lastNameClose(ln, ql)) continue;
    if (!fn && !ln) {
      const blob = name.toUpperCase().replace(/[^A-Z]/g, '');
      if (!blob.includes(qf) || !blob.includes(ql)) continue;
    }
    if (askedSpec) {
      const rec = h.taxonomies
        ? h
        : { taxonomies: [{ desc: h.specialty || h.Specialty || h.providerSpecialties || '', primary: true, code: h.taxonomyCode || h.code || '' }] };
      if (specialtyAgrees(askedSpec, rec) === false) continue;
    }
    return {
      npi,
      name: name || displayName(h) || npi,
      specialty: h.specialty || ((h.taxonomies || []).find((t) => t.primary) || {}).desc || '',
      source: h.source || '',
    };
  }
  return null;
}

module.exports = {
  sameNameCandidates,
  isTreating,
  joinedParticleSplits,
  suggestSimilarProviders,
  uniqueSpellingMedicalPick,
  lastNameClose,
  spellingDistance,
  cleanDoctorQuery,
  NPI_REGISTRY_BASE,
  extractNpi,
  parseName,
  locationZip,
  allLocationAddresses,
  rankScore,
  rankResults,
  isNonProvider,
  firstNameAgrees,
  middleNameAgrees,
  compoundSurnameParts,
  lookupByNumber,
  lookupByName,
  lookupByOrganizationName,
  looksLikeOrganization,
  orgQueryVariants,
  isPharmacyRecord,
  displayName,
  formatClinicRecord,
  rankOrgScore,
  rankOrgResults,
  resolveNpiRecords,
  areaSurnamePartMatches,
  extractAskedSpecialty,
  specialtyAgrees,
  taxonomyDescriptionFor,
  nearbyNameMatches,
  selectNpiRecords,
  isDentistRecord,
  sameNameDirectoryHit,
  candidateFromRecord,
};
