/**
 * Per-agent client workups (structured facts only — never chat transcripts).
 * File-backed JSON, same durability pattern as data/max-usage.json.
 * Set MAX_WORKUPS_FILE to a Railway volume path so desktop and phone share the list.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_MAX_PER_OWNER = 50;
// Backups (AEP audit, 2026-10-08): a rolling copy after a save (at most one per throttle
// window) plus one copy per America/New_York day, both kept BACKUP_KEEP_DAYS.
const DEFAULT_BACKUP_THROTTLE_MS = 15 * 60 * 1000;
const DEFAULT_BACKUP_KEEP_DAYS = 14;
const BACKUP_PREFIX = 'max-workups.';
const ROLLING_RE = /^max-workups\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)\.json$/;
const DAILY_RE = /^max-workups\.daily-(\d{4}-\d{2}-\d{2})\.json$/;
const MAX_CLIENT_NAME = 80;
const MAX_CONTACTS = 200;
const MAX_ZIP = 10;
const MAX_COUNTY = 40;
const MAX_TERMINATING = 90;
const MAX_ORIGINAL_QUERY = 4000;
const MAX_NEEDS = 8;
const MAX_NEED_LEN = 120;
const MAX_PLANS = 6;
const MAX_COMPARE_RESULT_CHARS = 60000;
const MAX_DOCTORS = 30; // same as the compare card: every doctor she lists is kept
const MAX_MEDS = 30;
const MAX_HISTORY = 10;

// Words that are never a medication ("Cheryl Diaz PCP" once saved "PCP" as a med — Maura, 2026-10-07).
const NON_MED_RE = /^(?:pcp|primary(?:\s+care)?|cardiolog\w*|dermatolog\w*|neurolog\w*|ophthalmolog\w*|gyn\w*|ob\/?gyn|specialist|doctors?|drs?\.?|both|none|n\/a|na|no|yes|meds?|medications?|unknown)$/i;

const NETWORK_BUCKETS = new Set(['IN', 'OUT', 'NOT CONFIRMED', 'NEED MORE INFO']);

function clip(value, max) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
}

function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return crypto.randomBytes(16).toString('hex');
}

function normalizeOwnerEmail(email) {
  const s = String(email || '').trim().toLowerCase();
  return s || '';
}

function normalizeNetworkBucket(raw) {
  if (raw === true) return 'IN';
  if (raw === false) return 'OUT';
  const s = String(raw || '').trim();
  if (!s) return '';
  const upper = s.toUpperCase();
  if (NETWORK_BUCKETS.has(upper)) return upper;
  if (/need\s*more\s*info/i.test(s)) return 'NEED MORE INFO';
  if (/not\s*confirmed/i.test(s)) return 'NOT CONFIRMED';
  if (/\bnot\s+(?:in[-\s]?network|listed)\b/i.test(s)) return 'OUT';
  if (/^(in[-\s]?network|inn|in|true|yes)$/i.test(s) || /\bin[-\s]?network\b/i.test(s)) return 'IN';
  if (/^(out(?:\s+of)?[-\s]?network|oon|out|false|no)$/i.test(s) || /\bout(?:\s+of)?[-\s]?network\b/i.test(s)) {
    return 'OUT';
  }
  return '';
}

function slimPlan(plan) {
  if (!plan || typeof plan !== 'object') return null;
  const planId = clip(plan.planId || plan.id || '', 40);
  if (!planId) return null;
  return {
    planId,
    id: clip(plan.id || plan.planId || '', 40),
    planName: clip(plan.planName || '', 120),
    carrier: clip(plan.carrier || '', 80),
    county: clip(plan.county || '', MAX_COUNTY),
  };
}

function slimDoctors(doctors, plans) {
  if (!Array.isArray(doctors)) return [];
  const planIds = (plans || []).map((p) => p.planId).filter(Boolean);
  const out = [];
  for (const d of doctors) {
    if (!d || typeof d !== 'object') continue;
    const name = clip(d.name || d.doctor || '', 80);
    if (!name) continue;
    // A plan / carrier marketing name is never a doctor row (Mr. Paredes / Yahoska, 2026-12-03:
    // "Uhc MedicareMax Fl-0028 H5420-001" was saved as ❔ in every plan).
    try { if (require('./comparisonRules').isPlanOrCarrierName(name)) continue; } catch (_) {
      if (/\b[HR]\d{4}-\d{3}/i.test(name) || /medicaremax/i.test(name)) continue;
    }
    const byPlanId = {};
    const map = d.byPlanId || d.statusByPlanId || {};
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      Object.keys(map).forEach((id) => {
        const bucket = normalizeNetworkBucket(map[id]);
        if (bucket) byPlanId[clip(id, 40)] = bucket;
      });
    }
    if (Array.isArray(d.statuses) && planIds.length) {
      d.statuses.forEach((status, i) => {
        const bucket = normalizeNetworkBucket(status);
        if (bucket && planIds[i]) byPlanId[planIds[i]] = bucket;
      });
    }
    const npi = /^\d{10}$/.test(String(d.npi || '').trim()) ? String(d.npi).trim() : '';
    const role = clip(d.role || d.specialty || '', 40);
    const row = { name, byPlanId };
    if (npi) row.npi = npi;
    if (role) row.role = role;
    // Her doctor's practice / address / phone (typed paste or PDF import): metadata for that doctor, never a doctor.
    for (const k of ['practice', 'address', 'phone']) { const v = clip(d[k] || '', 160); if (v) row[k] = v; }
    out.push(row);
    if (out.length >= MAX_DOCTORS) break;
  }
  return out;
}

function slimScreen(screen) {
  if (!screen || typeof screen !== 'object') return null;
  const out = {};
  Object.keys(screen).slice(0, 8).forEach((id) => {
    const v = clip(screen[id], 120);
    if (v) out[clip(id, 12)] = v;
  });
  return Object.keys(out).length ? out : null;
}

function slimMedications(drugs) {
  if (!Array.isArray(drugs)) return [];
  const out = [];
  for (const d of drugs) {
    if (!d || typeof d !== 'object') continue;
    const name = clip(d.name || d.drug || d.drugName || '', 48);
    if (!name || NON_MED_RE.test(name)) continue;
    const map = d.byPlanId || d.statusByPlanId || {};
    const byPlanId = {};
    Object.keys(map || {}).forEach((id) => {
      const incoming = map[id] || {};
      if (!incoming.verified) return;
      const tier = Number(incoming.tier);
      const coverage = incoming.coverage === 'not_covered' ? 'not_covered' : incoming.coverage || null;
      if (!(tier >= 1 && tier <= 6) && coverage !== 'not_covered') return;
      byPlanId[clip(id, 40)] = {
        verified: true,
        tier: tier >= 1 && tier <= 6 ? tier : null,
        coverage,
        costShare: incoming.costShare ? clip(incoming.costShare, 40) : null,
        pa: incoming.pa === true ? true : incoming.pa === false ? false : null,
        st: incoming.st === true ? true : incoming.st === false ? false : null,
        ql: incoming.ql === true ? true : incoming.ql === false ? false : null,
        qlText: incoming.qlText ? clip(incoming.qlText, 40) : null,
        hrm: incoming.hrm === true ? true : incoming.hrm === false ? false : null,
        bdPa: incoming.bdPa === true ? true : incoming.bdPa === false ? false : null,
        source: incoming.source ? clip(incoming.source, 40) : null,
      };
    });
    // Every med she listed is kept, verified tier or not — an unverified med used to be
    // dropped, so a re-save lost 5 of Enrique Soley's 6 meds (2026-10-07).
    const row = { name, byPlanId };
    const dose = clip(d.dose || d.strength || '', 40);
    if (dose) row.dose = dose;
    // The exact words the agent saw on screen per plan ("80 mg: T1 $0", "Check Medicare.gov"), so a
    // reopened workup exports the same sheet as the live screen did.
    const screen = slimScreen(d.screen);
    if (screen) row.screen = screen;
    out.push(row);
    if (out.length >= MAX_MEDS) break;
  }
  return out;
}

function slimNeeds(needs) {
  const raw = Array.isArray(needs) ? needs : String(needs || '').split(/\n|;/);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const s = clip(item, MAX_NEED_LEN);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= MAX_NEEDS) break;
  }
  return out;
}

/** Queue comparison result (doctor/med tables, questions) kept so the workup reopens with it. */
function slimCompareResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    const text = JSON.stringify(raw);
    if (text.length > MAX_COMPARE_RESULT_CHARS) return null;
    // Old saved meds tables carried "· cost same across strengths"; cells are tier · cost only (Yahoska, 2026-10-17).
    const out = JSON.parse(text.replace(/\s*·\s*cost same across strengths/gi, ''));
    delete out.whyLine; // "Why these plans" is never shown (Yahoska, 2026-10-17)
    return out;
  } catch (_) {
    return null;
  }
}

function normalizeWorkupInput(input) {
  const src = input && typeof input === 'object' ? input : {};
  const plans = (Array.isArray(src.plans) ? src.plans : []).map(slimPlan).filter(Boolean).slice(0, MAX_PLANS);
  const planIds = plans.map((p) => p.planId);
  const clientName = clip(src.clientName || src.name || '', MAX_CLIENT_NAME);
  return {
    id: src.id && /^[a-zA-Z0-9_-]{8,80}$/.test(String(src.id)) ? String(src.id) : '',
    clientName,
    zip: clip(src.zip || src.postalCode || '', MAX_ZIP),
    county: clip(src.county || '', MAX_COUNTY),
    contacts: clip(src.contacts || src.contact || '', MAX_CONTACTS),
    plans,
    planIds,
    doctors: slimDoctors(src.doctors, plans),
    medications: slimMedications(src.medications || src.drugs),
    needs: slimNeeds(src.needs),
    terminatingPlan: clip(src.terminatingPlan || '', MAX_TERMINATING),
    // The first request she typed for this client ("New client" paste or first chat message) — shown on open.
    originalQuery: String(src.originalQuery || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_ORIGINAL_QUERY),
    currentPlanIds: [...new Set((Array.isArray(src.currentPlanIds) ? src.currentPlanIds : [])
      .map((x) => String(x || '').toUpperCase().trim())
      .filter((x) => /^[HR]\d{4}-\d{3}[A-Z]?$/.test(x)))].slice(0, 3),
    compareResult: slimCompareResult(src.compareResult),
    // The page sends the FINAL table's doctors (corrections applied): they replace the saved list instead of
    // merging, so a reopened workup never exports the old misspelled rows (Jackie, 2026-10-13).
    replaceDoctors: src.replaceDoctors === true,
    // A new full med list (her paste on a loaded workup, the compare card, a PDF import) replaces the saved meds.
    replaceMedications: src.replaceMedications === true,
    // That newest full request: what a reload recovers doctors from (never the older original request it replaced).
    latestQuery: String(src.latestQuery || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_ORIGINAL_QUERY),
    pharmacy: clip(src.pharmacy || '', 200),
    eligibility: slimEligibility(src.eligibility),
    showQl: src.showQl === true ? true : src.showQl === false ? false : undefined,
  };
}

function slimEligibility(src) {
  if (!src || typeof src !== 'object') return null;
  const medicaid = ['none', 'full', 'msp', 'unsure'].includes(src.medicaid) ? src.medicaid : '';
  const csnp = ['none', 'confirmed', 'unsure'].includes(src.csnp) ? src.csnp : '';
  const levels = Array.isArray(src.levels) ? src.levels.map((l) => clip(l, 12)).filter(Boolean).slice(0, 6) : [];
  const conditions = Array.isArray(src.conditions) ? src.conditions.map((c) => clip(c, 40)).filter(Boolean).slice(0, 6) : [];
  const mustKeep = clip(src.mustKeep || src.mustKeepDoctors || '', 200);
  if (!medicaid && !csnp && !levels.length && !conditions.length && !mustKeep) return null;
  const out = {};
  if (medicaid) out.medicaid = medicaid;
  if (csnp) out.csnp = csnp;
  if (levels.length) out.levels = levels;
  if (conditions.length) out.conditions = conditions;
  if (mustKeep) out.mustKeep = mustKeep;
  return out;
}

function mergeEligibility(prev, incoming) {
  const a = slimEligibility(prev) || {};
  const b = slimEligibility(incoming) || {};
  const out = { ...a };
  if (b.medicaid) out.medicaid = b.medicaid;
  if (b.csnp) out.csnp = b.csnp;
  if (b.levels && b.levels.length) out.levels = b.levels;
  if (b.conditions && b.conditions.length) out.conditions = b.conditions;
  if (b.mustKeep) out.mustKeep = b.mustKeep;
  return Object.keys(out).length ? out : null;
}

function nameKey(name) {
  return String(name || '').toLowerCase()
    .replace(/\bdr\.?\s+/g, '')
    .replace(/,?\s+\b(md|do|np|pa|aprn|dpm|od|dds|dmd)\b\.?/g, '')
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function medKey(name) {
  try {
    const p = require('./drugNames').medNameParts(name);
    const ings = (p.ingredients || []).filter(Boolean).join('+');
    const form = p.form || '';
    const str = String(p.strength || '').replace(/\s+/g, '');
    if (ings) return [ings, form, str].filter(Boolean).join('|');
  } catch (_) { /* fall through */ }
  const first = String(name || '').toLowerCase().replace(/[^a-z0-9\s/-]/g, ' ').trim().split(/[\s/-]+/)[0] || '';
  return first;
}

/** Same doctor: same NPI, or same name once "Dr." / credentials are dropped. */
function sameDoctorRow(a, b) {
  if (a.npi && b.npi) return a.npi === b.npi;
  return nameKey(a.name) === nameKey(b.name);
}

/** Name words before " - practice", "Dr." / credentials / role words dropped. */
function coreNameWords(name) {
  return String(name || '').split(/\s+[-–—]\s+/)[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(dr|dra|md|do|np|pa|aprn|arnp|dpm|od|dds|dmd|dc|pcp)\b\.?/g, ' ')
    .split(/[^a-z]+/).filter((w) => w.length > 1);
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) cur[j] = Math.min(row[j] + 1, cur[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = cur;
  }
  return row[b.length];
}

/**
 * The incoming (on-screen) row is a corrected spelling of a saved row: "Nathalie Regalado" for
 * "Natalie Regalado - Baptist Medical Group", "Pascual De Santis" for "Pasquel DeSantis - Endocrinologist".
 * Pushing it as a new row left the old misspelled one in the saved list (Jacqueline Alexander, 2026-10-17).
 */
function correctedSpelling(saved, incoming) {
  const a = coreNameWords(saved.name);
  const b = coreNameWords(incoming.name);
  if (a.length < 2 || b.length < 2) return false;
  const A = a.join(' ');
  const B = b.join(' ');
  if (A === B) return true;
  const lastA = a.slice(1).join('');
  const lastB = b.slice(1).join('');
  return editDistance(a[0], b[0]) <= 2 && (editDistance(a[a.length - 1], b[b.length - 1]) <= 2 || editDistance(lastA, lastB) <= 2);
}

/** Never drop a saved doctor: incoming results win per plan, older plans' results stay. */
function mergeDoctors(existing, incoming) {
  const out = (existing || []).map((d) => ({ ...d, byPlanId: { ...(d.byPlanId || {}) } }));
  for (const d of incoming || []) {
    let hit = out.find((x) => sameDoctorRow(x, d));
    if (!hit) {
      // A respelled saved doctor: the screen row replaces it (name, NPI and results), never a second row.
      const fix = out.find((x) => correctedSpelling(x, d) && !(incoming || []).some((o) => o !== d && sameDoctorRow(x, o)));
      if (fix) {
        // A resolved row (NPI on file) is never overwritten by the original misspelling recovered
        // from originalQuery ("Richardo Machado" must not replace "Ricardo Leoncio Machado" + NPI).
        if (fix.npi && !d.npi) continue;
        const at = out.indexOf(fix);
        out[at] = { ...fix, ...d, byPlanId: { ...(d.byPlanId || {}) } };
        continue;
      }
    }
    if (!hit) { out.push({ ...d, byPlanId: { ...(d.byPlanId || {}) } }); continue; }
    Object.assign(hit.byPlanId, d.byPlanId || {});
    if (d.npi && !hit.npi) hit.npi = d.npi;
    if (d.role && !hit.role) hit.role = d.role;
    // The longer spelling is usually the fuller name ("Dr. Cheryl L Case-Diaz" over "Cheryl Diaz").
    if (String(d.name).length > String(hit.name).length && nameKey(d.name) !== nameKey(hit.name)) hit.name = d.name;
    // Same NPI, she re-spelled the name on screen ("Nathalie" for "Natalie"): the screen spelling wins.
    else if (d.npi && hit.npi === d.npi && nameKey(d.name) !== nameKey(hit.name)
      && !coreNameWords(d.name).every((w) => coreNameWords(hit.name).includes(w))) hit.name = d.name;
  }
  return out.slice(0, MAX_DOCTORS);
}

function unresolvedMed(m) {
  const bp = (m && m.byPlanId) || {};
  return !Object.values(bp).some((v) => v && (v.verified || v.coverage === 'not_covered'));
}

/** Never drop a saved med: same drug (first word) merges, verified tiers per plan win.
 *  An accepted alias ("xcopi" → "Xcopri") replaces the unresolved original row instead of appending. */
function mergeMedications(existing, incoming) {
  const LW = require('./loadedWorkup');
  const out = (existing || []).filter((m) => !NON_MED_RE.test(String(m.name || ''))).map((m) => ({ ...m, byPlanId: { ...(m.byPlanId || {}) } }));
  for (const m of incoming || []) {
    let hit = out.find((x) => medKey(x.name) && medKey(x.name) === medKey(m.name));
    if (!hit) {
      const core = (n) => {
        try {
          const p = require('./drugNames').medNameParts(n);
          return (p.ingredients || []).filter(Boolean).join('+') + '|' + (p.form || '');
        } catch (_) { return ''; }
      };
      const STRENGTH0 = /\d(?:\.\d+)?\s*(?:mg|mcg|ml|%|units?)\b/i;
      hit = out.find((x) => {
        const a = core(x.name); const b = core(m.name);
        if (!a || a !== b) return false;
        return STRENGTH0.test(String(m.name || '')) !== STRENGTH0.test(String(x.name || ''))
          || (!STRENGTH0.test(String(x.name || '')) && STRENGTH0.test(String(m.name || '')));
      });
    }
    if (!hit && typeof LW.medTypoAlias === 'function') {
      hit = out.find((x) => LW.medTypoAlias(x.name, m.name) && unresolvedMed(x));
      if (hit) {
        hit.name = m.name;
        hit.byPlanId = { ...(m.byPlanId || {}) };
        if (m.screen) hit.screen = { ...m.screen };
        continue;
      }
    }
    if (!hit) {
      try {
        const DN = require('./drugNames');
        if (typeof DN.agentSpellingMatch === 'function') {
          hit = out.find((x) => DN.agentSpellingMatch(x.name, m.name));
        }
      } catch (_) { /* ignore */ }
      if (hit) {
        const incomingPriced = m.byPlanId && Object.values(m.byPlanId).some((v) => v && (v.verified || v.coverage));
        const existingPriced = hit.byPlanId && Object.values(hit.byPlanId).some((v) => v && (v.verified || v.coverage));
        if (incomingPriced || !existingPriced) {
          hit.name = m.name;
          Object.assign(hit.byPlanId, m.byPlanId || {});
        }
        if (m.screen) hit.screen = { ...(hit.screen || {}), ...m.screen };
        continue;
      }
    }
    if (!hit) { out.push({ ...m, byPlanId: { ...(m.byPlanId || {}) } }); continue; }
    // A confirmed dose ("Levothyroxine Sodium is 0.2 mg") renames the saved med and its cells are for that strength
    // (Gerry Cabrera, 2026-10-19: the export still read "Levothyroxine Sodium" with the every-strength cell).
    const STRENGTH = /\d(?:\.\d+)?\s*(?:mg|mcg|ml|%|units?)\b/i;
    if (STRENGTH.test(String(m.name || '')) && !STRENGTH.test(String(hit.name || ''))) {
      hit.name = m.name;
      hit.byPlanId = { ...(m.byPlanId || {}) };
      if (m.screen) hit.screen = { ...m.screen };
      continue;
    }
    if (STRENGTH.test(String(hit.name || '')) && !STRENGTH.test(String(m.name || ''))) continue; // a dose-less re-read never undoes it
    Object.assign(hit.byPlanId, m.byPlanId || {});
    if (m.dose && !hit.dose) hit.dose = m.dose;
    if (m.screen) hit.screen = { ...(hit.screen || {}), ...m.screen }; // newest screen wording wins
  }
  return out.slice(0, MAX_MEDS);
}

/** Doctors / meds / named plans the request itself named — used so a thin save cannot drop them. */
function requestedFactsFromQuery(query) {
  const empty = { doctors: [], medications: [], plans: [], currentPlans: [], wantsAlternatives: false, zip: '' };
  if (!query || !String(query).trim()) return empty;
  let ask;
  try {
    ask = require('./compareJobs').parseCompareAsk(query);
  } catch (_) {
    return empty;
  }
  const doctors = [...(ask.doctors || [])];
  for (const name of ask.unreadDoctors || []) {
    if (name && !doctors.some((d) => d && d.name && String(d.name).toLowerCase() === String(name).toLowerCase())) {
      doctors.push({ name });
    }
  }
  const planIds = [...new Set([...(ask.currentPlans || []), ...(ask.plans || [])].map((id) => String(id || '').toUpperCase()).filter(Boolean))];
  return {
    doctors: slimDoctors(doctors.map((d) => ({ name: d.name, npi: d.npi, byPlanId: {} }))),
    medications: slimMedications((ask.meds || []).map((name) => ({ name, byPlanId: {} }))),
    plans: planIds.map((planId) => slimPlan({ planId })).filter(Boolean),
    currentPlans: (ask.currentPlans || []).slice(0, 3),
    wantsAlternatives: Boolean(ask.wantsAlternatives),
    zip: String(ask.zip || '').replace(/\D/g, '').slice(0, 5),
  };
}

function dropRemovedDoctors(rows, text) {
  if (!text || !rows || !rows.length) return rows || [];
  try {
    const LW = require('./loadedWorkup');
    const clauses = LW.doctorRemovalClauses(text);
    if (!clauses.length) return rows;
    return rows.filter((d) => !LW.removedByClauses(d.name, clauses));
  } catch (_) {
    return rows;
  }
}

function dropRemovedMeds(rows, text) {
  if (!text || !rows || !rows.length) return rows || [];
  try {
    const gone = require('./loadedWorkup').medRemovalsIn(text, rows.map((m) => m.name));
    if (!gone.length) return rows;
    const drop = new Set(gone.map((n) => medKey(n)));
    return rows.filter((m) => !drop.has(medKey(m.name)));
  } catch (_) {
    return rows;
  }
}

function applyMedNameFixes(rows, text) {
  return applyMedEdits(rows, text);
}

/** Removals, in-place replacements, and adds from her latest message — persisted on save/reload. */
function applyMedEdits(rows, text) {
  if (!text) return rows || [];
  try {
    const LW = require('./loadedWorkup');
    const list = rows || [];
    const names = list.map((m) => m.name);
    const next = typeof LW.workupMedSet === 'function' ? LW.workupMedSet(names, text) : LW.applyMedSubstitutions(text, names);
    if (next.length === names.length && next.every((n, i) => n === names[i])) return list;
    const subs = typeof LW.medSubstitutionsIn === 'function' ? LW.medSubstitutionsIn(text, names) : [];
    const used = new Set();
    const out = [];
    for (const name of next) {
      let idx = names.findIndex((n, i) => !used.has(i) && subs.some(([from, to]) => n === from && (to === name || LW.medHead(to) === LW.medHead(name))));
      if (idx < 0) idx = names.findIndex((n, i) => !used.has(i) && medKey(n) && medKey(n) === medKey(name));
      if (idx < 0 && typeof LW.medBrandRelated === 'function') {
        idx = names.findIndex((n, i) => !used.has(i) && LW.medBrandRelated(n, name));
      }
      if (idx >= 0) {
        used.add(idx);
        const prev = list[idx];
        const changed = String(prev.name) !== String(name);
        out.push({
          ...prev,
          name,
          byPlanId: changed ? {} : { ...(prev.byPlanId || {}) },
        });
        continue;
      }
      out.push({ name, byPlanId: {} });
    }
    return out.slice(0, MAX_MEDS);
  } catch (_) {
    return rows || [];
  }
}

function mergePlansPreserve(prev, incoming, requested) {
  const key = (p) => String((p && p.planId) || '').toUpperCase().slice(0, 9);
  const out = [];
  const push = (p) => {
    const s = slimPlan(p);
    if (!s || !s.planId || out.some((x) => key(x) === key(s))) return;
    out.push(s);
  };
  (incoming || []).forEach(push);
  (requested || []).forEach(push);
  (prev || []).forEach(push);
  return out.slice(0, MAX_PLANS);
}

function compareResultWeight(cr) {
  if (!cr || typeof cr !== 'object') return 0;
  const docs = Array.isArray(cr.doctors) ? cr.doctors.length : Number(cr.doctorCount) || 0;
  const drugs = Array.isArray(cr.drugs) ? cr.drugs.filter((d) => d && !NON_MED_RE.test(String(d.drugName || d.name || ''))).length : 0;
  return docs * 10 + drugs;
}

/** Two different people? ("Enrique Soley" saved onto "Maura …"'s id.) First names must agree. */
function differentClient(a, b) {
  const first = (n) => String(n || '').toLowerCase().replace(/[^a-z\s&]/g, ' ').trim().split(/\s+/).filter((w) => w && !['mr', 'mrs', 'ms', 'and', '&', 'the'].includes(w));
  const x = first(a);
  const y = first(b);
  if (!x.length || !y.length) return false;
  // "Maura Soley" vs "Enrique Soley": same surname, different client. A one-word name ("Muskat")
  // is compared by any shared word.
  if (x.length >= 2 && y.length >= 2) {
    const firsts = (n) => String(n || '').toLowerCase().split(/\s*(?:&|\band\b|\by\b)\s*/).map((part) => first(part)[0]).filter(Boolean);
    const fx = firsts(a);
    const fy = firsts(b);
    return !fx.some((w) => fy.includes(w));
  }
  return !x.some((w) => y.includes(w));
}

/** "Cheryl Case" saved as the client name was really doctor Cheryl L Case-Diaz — fixable, not a different client. */
function nameIsADoctor(name, doctors) {
  const words = nameKey(name).split(/[\s-]+/).filter((w) => w.length > 1);
  if (words.length < 2) return false;
  return (doctors || []).some((d) => {
    const dw = nameKey(d.name).split(/[\s-]+/);
    return words.every((w) => dw.includes(w));
  });
}

function historyEntry(w) {
  if (!w) return null;
  const cr = w.compareResult && typeof w.compareResult === 'object' ? { ...(slimCompareResult(w.compareResult) || w.compareResult) } : null;
  if (cr) delete cr.toolResults; // biggest part, rebuilt by a re-run
  return {
    savedAt: w.updatedAt || null,
    clientName: w.clientName || '',
    zip: w.zip || '',
    county: w.county || '',
    plans: w.plans || [],
    planIds: w.planIds || [],
    doctors: w.doctors || [],
    medications: w.medications || [],
    needs: w.needs || [],
    compareResult: cr,
  };
}

/**
 * A saved workup whose doctor list lost names the ORIGINAL request had (Jorge Rivero, 2026-10-20: "Dr. Alejandro Lopez
 * Rossitch, Robert Sirven, Jose Martinez, Ricardo Espinosa, Pavel Gazdovich" saved as one doctor) gets them back on load,
 * re-read from the stored originalQuery with the same parser the chat and compare card use. They come back unchecked
 * (no In/Out) and are listed in recoveredDoctors so the page can say so. A doctor that was on ANY earlier saved version
 * and is gone now was removed on purpose and stays removed; a resolved doctor ("Priscila Escalona" → "Priscilla Gabriela
 * Escalona Villasmil", NPI 1174811400) is the same doctor and is not added twice. Never writes; the page saves as usual.
 */
/** The county of a Florida ZIP (data/fl-zip-county.json, largest county first); '' when unknown. */
function zipCounty(zip) {
  try { return require('./flZipCounty').countiesForZip(zip)[0] || ''; } catch (_) { return ''; }
}

/** A saved workup whose county disagrees with its ZIP (33323 saved as "Miami-Dade") reads the ZIP's county on load. */
function withZipCounty(workup) {
  if (!workup || typeof workup !== 'object') return workup;
  const c = zipCounty(workup.zip);
  return c && c !== workup.county ? { ...workup, county: c } : workup;
}

function withRecoveredDoctors(workup0) {
  const workup = withZipCounty(workup0);
  // Her newest full list replaced the original request's: recover from that one (live bug, 2026-10-21).
  const source = String((workup && (workup.latestQuery || workup.originalQuery)) || '');
  if (!workup || typeof workup !== 'object' || !source.trim()) return workup;
  let ask = null;
  try {
    ask = require('./compareJobs').parseCompareAsk(source);
  } catch (_) {
    return workup;
  }
  const parsed = [...(ask.doctors || [])];
  // Titled surname-only names belong on the list (asked as needing a full name) — never left only
  // as unread and then dropped from "Added back".
  for (const name of ask.unreadDoctors || []) {
    if (name && !parsed.some((d) => d && d.name && String(d.name).toLowerCase() === String(name).toLowerCase())) {
      parsed.push({ name });
    }
  }
  const saved = Array.isArray(workup.doctors) ? workup.doctors : [];
  // The request's doctors the parser could not read, or could not tell were doctors: listed / asked, never dropped
  // silently (Martha Muraglia, 2026-10-20: 8 typed, 2 recovered, nothing said about the other 6).
  const notes = {};
  const { fuzzySameDoctor } = require('./loadedWorkup');
  const DN = require('../artifacts/doctor-name.js');
  const same = (a, b) => DN.sameDoctorName(a, b) || fuzzySameDoctor(a, b) || fuzzySameDoctor(b, a);
  const onList = (name, list) => (list || []).some((d) => d && same(d.name || '', name));
  // Unread names that already made the card (or are first+last names) are not unreadable.
  const unreadLeft = (ask.unreadDoctors || []).filter((name) => name
    && DN.plainWords(name).length < 2
    && !onList(name, parsed)
    && !onList(name, workup.doctors || []));
  if (unreadLeft.length) notes.unreadDoctors = unreadLeft.slice(0, MAX_DOCTORS);
  if ((ask.unsureDoctors || []).length) notes.unsureDoctors = ask.unsureDoctors.slice(0, MAX_DOCTORS);
  const expected = Math.max(Number(ask.doctorCount) || 0, parsed.length);
  const withNotes = (w) => {
    const out = Object.keys(notes).length ? { ...w, ...notes } : w;
    const have = (out.doctors || []).length;
    return expected > have ? { ...out, expectedDoctorCount: expected } : out;
  };
  if (!parsed.length || parsed.length <= saved.length) return withNotes(workup);
  const everSaved = [saved, ...(workup.history || []).map((h) => (h && h.doctors) || [])].flat();
  const missing = parsed.filter((d) => d && d.name
    && !everSaved.some((x) => x && ((d.npi && x.npi === d.npi) || same(x.name || '', d.name))));
  if (!missing.length) return withNotes(workup);
  const rows = missing.slice(0, Math.max(0, MAX_DOCTORS - saved.length)).map((d) => (d.npi ? { name: d.name, npi: d.npi, byPlanId: {} } : { name: d.name, byPlanId: {} }));
  if (!rows.length) return withNotes(workup);
  const names = rows.map((r) => r.name);
  // Safety net only — a save should have persisted these. Flag so a reload still says so.
  console.warn(`[workups] recovered ${names.length} doctor(s) the saved list had dropped: ${names.join(', ')}`);
  return withNotes({
    ...workup,
    doctors: [...saved, ...rows],
    recoveredDoctors: names,
    recoveredDoctorsFlag: true,
  });
}

function toSummary(workup) {
  return {
    id: workup.id,
    clientName: workup.clientName || '',
    zip: workup.zip || '',
    county: workup.county || '',
    planIds: workup.planIds || [],
    planLabels: (workup.plans || []).map((p) => {
      const name = [p.carrier, p.planName].filter(Boolean).join(' ').trim() || p.planId;
      return `${name} (${p.planId})`;
    }),
    updatedAt: workup.updatedAt,
  };
}

function defaultState() {
  return { updatedAt: new Date().toISOString(), users: {} };
}

class WorkupStore {
  constructor(options = {}) {
    this.filePath =
      options.filePath || process.env.MAX_WORKUPS_FILE || path.join(process.cwd(), 'data', 'max-workups.json');
    this.maxPerOwner = Number(options.maxPerOwner || process.env.MAX_WORKUPS_PER_OWNER || DEFAULT_MAX_PER_OWNER);
    this.now = options.now || (() => new Date());
    this.backupDir =
      options.backupDir || process.env.MAX_WORKUPS_BACKUP_DIR || path.join(path.dirname(this.filePath), 'backups');
    this.backupThrottleMs = Number(
      options.backupThrottleMs ?? process.env.MAX_WORKUPS_BACKUP_THROTTLE_MS ?? DEFAULT_BACKUP_THROTTLE_MS
    );
    this.backupKeepDays = Number(
      options.backupKeepDays ?? process.env.MAX_WORKUPS_BACKUP_KEEP_DAYS ?? DEFAULT_BACKUP_KEEP_DAYS
    );
    this.backupsEnabled = options.backups !== false && process.env.MAX_WORKUPS_BACKUPS !== 'off';
    this.silent = options.silent === true; // read-only probes (/health) must not log a FATAL
    this.loadError = null;
    this.lastWarning = '';
    this._queue = Promise.resolve();
    this.state = this.readState();
  }

  withLock(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  /**
   * A missing file is a fresh store. A file that EXISTS but cannot be read or parsed is
   * never treated as empty: the next save would overwrite every agent's workups with just
   * the one being saved. Mark the store unusable instead (assertUsable throws 503).
   */
  readState() {
    let text;
    try {
      text = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return defaultState();
      return this.failLoad(`cannot be read (${err && err.code ? err.code : err && err.message})`);
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      return this.failLoad(`is not valid JSON (${err.message}; ${Buffer.byteLength(text)} bytes)`);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.users !== 'object' || !raw.users || Array.isArray(raw.users)) {
      return this.failLoad('does not have the expected { users: {...} } shape');
    }
    return raw;
  }

  failLoad(reason) {
    this.loadError = `Workups file ${this.filePath} exists but ${reason}`;
    if (!this.silent) console.error(`[workups] FATAL: ${this.loadError} — refusing reads and saves so nothing is overwritten. Restore it from ${this.backupDir}.`);
    return defaultState();
  }

  /** Throw (503) when the file on disk could not be loaded — never read or write a fake empty store. */
  assertUsable() {
    if (!this.loadError) return;
    const err = new Error(
      'Saved workups could not be read, so Max is not saving (that would overwrite them). Nothing was lost — tell Yahoska so the file can be restored.'
    );
    err.status = 503;
    err.code = 'workups_unreadable';
    err.detail = this.loadError;
    throw err;
  }

  writeState() {
    this.assertUsable();
    this.state.updatedAt = this.now().toISOString();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    fs.renameSync(tempPath, this.filePath);
    this.backup();
  }

  /** Copies of the file just written. A backup failure is logged and never fails the save. */
  backup() {
    if (!this.backupsEnabled) return { rolling: null, daily: null };
    const made = { rolling: null, daily: null };
    try {
      fs.mkdirSync(this.backupDir, { recursive: true });
      const now = this.now();
      const names = fs.readdirSync(this.backupDir);
      const newestRolling = names
        .map((n) => (n.match(ROLLING_RE) || [])[1])
        .filter(Boolean)
        .map(stampToMs)
        .reduce((a, b) => Math.max(a, b), 0);
      if (!newestRolling || now.getTime() - newestRolling >= this.backupThrottleMs) {
        const name = `${BACKUP_PREFIX}${msToStamp(now.getTime())}.json`;
        fs.copyFileSync(this.filePath, path.join(this.backupDir, name));
        made.rolling = name;
      }
      const dailyName = `${BACKUP_PREFIX}daily-${etDay(now)}.json`;
      if (!names.includes(dailyName)) {
        fs.copyFileSync(this.filePath, path.join(this.backupDir, dailyName));
        made.daily = dailyName;
      }
      this.pruneBackups(now);
    } catch (err) {
      console.error(`[workups] backup failed (save itself succeeded): ${err.message}`);
    }
    return made;
  }

  pruneBackups(now = this.now()) {
    const cutoff = now.getTime() - this.backupKeepDays * 24 * 60 * 60 * 1000;
    const removed = [];
    for (const name of fs.readdirSync(this.backupDir)) {
      const rolling = name.match(ROLLING_RE);
      const daily = name.match(DAILY_RE);
      let ts = 0;
      if (rolling) ts = stampToMs(rolling[1]);
      else if (daily) ts = Date.parse(`${daily[1]}T23:59:59Z`);
      else continue; // never touch files we did not make
      if (ts && ts < cutoff) {
        fs.rmSync(path.join(this.backupDir, name), { force: true });
        removed.push(name);
      }
    }
    return removed;
  }

  ownerList(email) {
    this.assertUsable();
    const owner = normalizeOwnerEmail(email);
    if (!owner) return [];
    const list = this.state.users[owner];
    return Array.isArray(list) ? list : [];
  }

  list(email) {
    return this.ownerList(email)
      .slice()
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .map(toSummary);
  }

  get(email, id) {
    return this.ownerList(email).find((w) => w.id === id) || null;
  }

  upsert(email, input) {
    const owner = normalizeOwnerEmail(email);
    if (!owner) {
      const err = new Error('owner required');
      err.status = 401;
      err.code = 'access_required';
      throw err;
    }
    const body = normalizeWorkupInput(input);
    if (!body.clientName && body.plans.length < 2) {
      const err = new Error('Need a client name or 2+ plans to save a workup');
      err.status = 400;
      throw err;
    }
    const nowIso = this.now().toISOString();
    let list = this.ownerList(owner).slice();
    let existing = null;
    if (body.id) existing = list.find((w) => w.id === body.id) || null;
    // A doctor / practice read as the client ("Pinecrest Dentisry is Dr. Salome Fraga" → client "Pinecrest Modern
    // Dentistry", Gerry Cabrera 2026-10-19) is never a client name: ignore it, keep the saved one.
    if (body.clientName && (nameIsADoctor(body.clientName, [...((existing && existing.doctors) || []), ...(body.doctors || [])])
      || /\b(?:dentistry|dentisry|dental|associates|clinic|medical|group|center|practice)\b/i.test(body.clientName)
      // An instruction read as a name ("Add Dr. Mario del Cid, …" → "Add Dr" — Martha Muraglia, 2026-10-20).
      || /^(?:add|remove|drop|delete|check|please|pls|run|rerun|update|change|swap|use|replace|also|show|export|include)\b|\b(?:dr|dra|drs|doctor|doctora)\.?$/i.test(body.clientName))) body.clientName = '';
    // Another client's facts saved onto this id (the chat still pointed at the workup opened
    // before): save them as their own workup, never over this one (Maura / Enrique Soley, 2026-10-07).
    if (existing && body.clientName && differentClient(existing.clientName, body.clientName)
      && !nameIsADoctor(existing.clientName, [...(existing.doctors || []), ...body.doctors])) {
      existing = null;
      body.id = '';
    }
    if (!existing && !body.id && body.clientName) {
      existing = list.find((w) => String(w.clientName || '').toLowerCase() === body.clientName.toLowerCase()) || null;
    }
    const id = (existing && existing.id) || body.id || newId();
    // A name the agent typed with Rename wins over names re-extracted from the chat.
    const nameLocked = Boolean(existing && existing.nameLocked && existing.clientName);
    const prev = existing || {};
    // Saves MERGE: a thin re-save (a chat that only mentioned one plan or one drug) never
    // drops saved doctors, meds, plans, ZIP or a fuller comparison result.
    const keepCompare = body.compareResult && prev.compareResult && compareResultWeight(body.compareResult) < compareResultWeight(prev.compareResult);
    // The request the agent last typed for this client (new full paste) or the original one.
    const requestQuery = body.latestQuery || prev.latestQuery || (!existing ? body.originalQuery : '') || prev.originalQuery || '';
    const requested = requestedFactsFromQuery(requestQuery);
    // replaceDoctors with a NEW full list (latestQuery) is the list now. A check / plan-only / meds-only
    // save that sets replaceDoctors on a narrowed table must never wipe the rest.
    const newFullDoctors = body.replaceDoctors && body.doctors.length && Boolean(body.latestQuery);
    const newFullMeds = body.replaceMedications && body.medications.length && Boolean(body.latestQuery);
    let doctors = newFullDoctors
      ? (requested.doctors.length > body.doctors.length ? mergeDoctors(body.doctors, requested.doctors) : body.doctors)
      : mergeDoctors(mergeDoctors(prev.doctors || [], body.doctors), requested.doctors);
    let medications = newFullMeds
      ? (requested.medications.length > body.medications.length ? mergeMedications(body.medications, requested.medications) : body.medications)
      : mergeMedications(mergeMedications(prev.medications || [], body.medications), requested.medications);
    doctors = dropRemovedDoctors(doctors, body.latestQuery || '');
    medications = applyMedEdits(medications, body.latestQuery || '');
    // Exact IDs she typed (current + named) lock the set: leftover / prior-client extras stay off.
    const exclusiveNamed = require('./comparisonRules').isExclusivePlanSet(requestQuery);
    const namedExact = exclusiveNamed || (requested.plans.length >= 2 && !requested.wantsAlternatives);
    const plans = namedExact
      ? mergePlansPreserve([], requested.plans, requested.plans)
      : mergePlansPreserve(prev.plans || [], body.plans, requested.plans);
    const workup = {
      id,
      ownerEmail: owner,
      // On a saved workup the client name is fixed: only Rename changes it (Gerry Cabrera, 2026-10-19).
      clientName: nameLocked || prev.clientName ? prev.clientName : (body.clientName || ''),
      nameLocked,
      // Newest explicit ZIP in the request she just typed wins over a saved/default ZIP (Yahoska, 2026-12-03:
      // Mr. Paredes paste said 33126, the card kept a prior 33156).
      zip: requested.zip || body.zip || prev.zip || '',
      // The ZIP decides the county: a save whose county was guessed from a plan row ("Miami-Dade" for Humana Choice,
      // which runs in both counties) never moves a 33323 client out of Broward (Martha Muraglia, 2026-10-20).
      county: zipCounty(requested.zip || body.zip || prev.zip) || body.county || prev.county || '',
      contacts: body.contacts || prev.contacts || '',
      plans,
      planIds: plans.map((p) => p.planId),
      doctors,
      medications,
      latestQuery: body.latestQuery || prev.latestQuery || '',
      pharmacy: body.pharmacy || prev.pharmacy || '',
      needs: slimNeeds([...(prev.needs || []), ...body.needs]),
      terminatingPlan: body.terminatingPlan || prev.terminatingPlan || '',
      // Set once, when the workup is created; a later save never replaces it, and an existing workup that has none
      // never gets a later message passed off as her original request.
      originalQuery: prev.originalQuery || (existing ? '' : body.originalQuery || ''),
      currentPlanIds: body.currentPlanIds.length ? body.currentPlanIds : (requested.currentPlans.length ? requested.currentPlans : (prev.currentPlanIds || [])),
      // Keep an earlier saved result when a re-save has none, or a thinner one.
      compareResult: keepCompare ? prev.compareResult : (body.compareResult || prev.compareResult || null),
      eligibility: (() => {
        let fromQuery = null;
        try { fromQuery = require('./comparisonRules').eligibilityFromAsk(requestQuery); } catch (_) { fromQuery = null; }
        return mergeEligibility(mergeEligibility(prev.eligibility, fromQuery), body.eligibility);
      })(),
      showQl: (() => {
        if (body.showQl === true || body.showQl === false) return body.showQl;
        let fromQuery = null;
        try { fromQuery = require('./comparisonRules').quantityLimitsChoice(`${requestQuery}\n${body.latestQuery || ''}`); } catch (_) { fromQuery = null; }
        if (fromQuery === true || fromQuery === false) return fromQuery;
        return prev.showQl === true;
      })(),
      // Every earlier version, newest first, so a bad save can be undone.
      history: existing ? [historyEntry(existing), ...(existing.history || [])].filter(Boolean).slice(0, MAX_HISTORY) : [],
      createdAt: prev.createdAt || nowIso,
      updatedAt: nowIso,
    };
    list = list.filter((w) => w.id !== id);
    list.unshift(workup);
    this.lastWarning = '';
    if (list.length > this.maxPerOwner) {
      // Oldest (by save time) go first. Say so instead of dropping silently.
      const dropped = list.slice(this.maxPerOwner);
      list = list.slice(0, this.maxPerOwner);
      const names = dropped.map((w) => w.clientName || w.id).join(', ');
      this.lastWarning = `Saved. You are at the ${this.maxPerOwner}-workup limit, so the oldest (${names}) was removed. It is still in the daily backup.`;
      console.warn(`[workups] ${owner} hit the ${this.maxPerOwner}-workup cap; dropped ${dropped.length}: ${dropped.map((w) => w.id).join(', ')}`);
    }
    this.state.users[owner] = list;
    this.writeState();
    return workup;
  }

  /** Rename only — every other field stays as saved. */
  rename(email, id, name) {
    const owner = normalizeOwnerEmail(email);
    const clientName = clip(name || '', MAX_CLIENT_NAME);
    if (!clientName) {
      const err = new Error('Name cannot be empty');
      err.status = 400;
      throw err;
    }
    const list = this.ownerList(owner);
    const existing = list.find((w) => w.id === id);
    if (!existing) return null;
    const workup = { ...existing, clientName, nameLocked: true, updatedAt: this.now().toISOString() };
    this.state.users[owner] = [workup, ...list.filter((w) => w.id !== id)];
    this.writeState();
    return workup;
  }

  delete(email, id) {
    const owner = normalizeOwnerEmail(email);
    const list = this.ownerList(owner);
    const next = list.filter((w) => w.id !== id);
    if (next.length === list.length) return false;
    this.state.users[owner] = next;
    this.writeState();
    return true;
  }
}

function msToStamp(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
}

function stampToMs(stamp) {
  const iso = String(stamp).replace(/T(\d{2})-(\d{2})-(\d{2})Z$/, 'T$1:$2:$3Z');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function etDay(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function createWorkupStore(options) {
  return new WorkupStore(options);
}

module.exports = {
  WorkupStore,
  createWorkupStore,
  normalizeWorkupInput,
  normalizeNetworkBucket,
  mergeDoctors,
  correctedSpelling,
  mergeMedications,
  differentClient,
  slimMedications,
  toSummary,
  withRecoveredDoctors,
  withZipCounty,
  requestedFactsFromQuery,
  slimEligibility,
  mergeEligibility,
  DEFAULT_MAX_PER_OWNER,
  ROLLING_RE,
  DAILY_RE,
  stampToMs,
};
