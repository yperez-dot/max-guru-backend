// services/comparisonRules.js — Doctor/Drug Comparison Table Rules (HARD RULES).
//
// One source for the rule text (appended to every system prompt) and for the
// facts the selector needs: the client's county pool from the THEI 2027 grid,
// eligibility read from the agent's own words, and SNP flags from listed meds.
// Nothing here ranks plans for a client or decides eligibility on its own — an
// unknown stays unknown and the plan stays out of the top 3 until the agent
// confirms it.

const fs = require('fs');
const path = require('path');
const { requestedForm, expandDosageForms } = require('./drugNames');
const PLAN_NAME = require('../artifacts/plan-name.js');

const COMPARISON_TABLE_RULES = `
DOCTOR/DRUG COMPARISON TABLE RULES (HARD RULES — apply on every multi-doctor or multi-plan comparison; they replace any earlier, shorter version and override older table/format instructions where they conflict):

A. PLAN SELECTION (run before building any table)
1. ELIGIBILITY FILTER FIRST: Before selecting plans, determine eligibility:
   - Medicaid status: full Medicaid / MSP only (QMB, SLMB, QI) / none
   - C-SNP qualifying chronic condition: confirmed / none / unknown
   If either is unknown, ask the agent BEFORE selecting plans. Exclude any D-SNP, QMB-only, or C-SNP plan the client is not confirmed eligible for.
2. SELECTION POOL: Select from ALL eligible plans in the client's county in the plan grid, not only plans returned by a single provider lookup. Run the network check for every listed doctor against every eligible plan before ranking.
3. RANKING ORDER: 1st most doctors confirmed In; 2nd fewest doctors confirmed Out; 3rd lowest total estimated drug cost for the client's listed meds; 4th lowest premium. A plan with more than half its doctor cells unchecked cannot be placed in the top 3 — list it separately under "Could not verify."
4. NETWORK DIVERSITY: If two plans share the same carrier network and produce identical doctor results, prefer a plan on a different network for the top 3. Never print a "Same network as above" list. A comparison always shows at least 2 plans: if only one network is available, show the best two plans anyway.
5. NO "WHY THESE PLANS" LINE: never write a "Why these plans" line, paragraph or "Excluded:" list. The grid stands alone in its own message; notes and questions go in a separate message after it. Explain the selection only if the agent asks.

B. TABLE DISPLAY
6. COUNT FORMAT: Never show "X/7". Always show "X in · Y not in network · Z unchecked" per plan (add "· N not confirmed" when any). A doctor checked in the carrier's directory and not listed for that plan is "❌ Not in network (not listed)" — say "Not listed in [carrier]'s directory for this plan"; never suggest the doctor may still be in. The carrier's public directory is the same one members and brokers use.
7. HEADER ACCURACY: Do not describe results as "most doctors in network" unless a plan has more than half confirmed In. Otherwise use: "Doctors × top plans (best confirmed match shown first — a count, not a recommendation)."
8. RUN ALL KNOWN DATA BEFORE ASKING: If meds or doctors were already provided, check them against EVERY plan in the table before displaying (one lookup_formulary call per drug with ALL table planIds). Never ask the agent for data already present in the conversation. Only ask for meds if none were given.
9. UNIFORM UNKNOWN MARKER: Every unknown cell displays "❔ unchecked" (never checked) or "❔ not confirmed" (checked, no result). Never a bare icon. Doctor and drug legends must use identical wording.
10. PROVIDER IDENTITY: Display each doctor as full name + specialty or NPI as matched. If only a last name was provided, confirm the match with the agent before running network checks.
11. SNP FLAGS: If meds suggest a possible C-SNP qualifying condition (e.g., an anticoagulant suggesting a cardiovascular condition), flag it as "Possible C-SNP eligibility — agent must confirm diagnosis." Never assume it.
12. CARRIERS ASKED BY NAME: When the agent asks for specific carriers ("show me Doctors, Solis, Devoted", "client wants Devoted"), the columns are those carriers' best eligible plans — never swap in other carriers or keep the old top 3. If a carrier has no eligible plan in the county, say so and why.
12b. COUNTY BEFORE FILTERING: If the client's county is not yet known (no ZIP, no Broward/Miami-Dade on the workup or in this thread) and a requested plan is county-specific (on only one county's grid) or the comparison would change by county, ask ONE question: is the client in Broward or Miami-Dade? Do not assume Miami-Dade. Do not drop a plan she asked to include, and do not lead with a "not offered in Miami-Dade" warning, until she answers. Once county is known, filter to that county and only then mention a plan that is not offered there. Do not ask again if county is already known.
13. NUMBERED REPLIES ARE ANSWERS: "1. no, 2. cardiovascular disorder, 3. yes" answers Max's numbered questions in order — apply them; never re-ask what she answered.
14. NO EXACT DOCTOR MATCH: Never ask the agent to look up an NPI. Show the closest real providers the tool found (name, specialty, city) and let her pick ("Carlos Sosa = Glenda Sosa"), or ask for the spelling / specialty / office name.
15. SHORT FIRST REPLY (she skims long replies): the first reply to a comparison is ONLY the header, the doctor table, the meds table, at most TWO notes (SNP eligibility first), and at most TWO questions (the one that blocks the work first). No benefits / grid snapshot, no "Sources:" line for grid or lookup data, and no note that repeats what a table already shows. Never mention a lookup failure for a carrier that is not a column in the table (e.g. Simply FindCare when Simply is not compared). Benefits go in a second reply only when she taps "Show benefits" or asks for them.
16. SHOW BENEFITS REQUEST: when she asks "Show benefits for these plans", answer with NO new lookups and NO repeat of the doctor or meds tables: one short block per plan already compared (marketing name + contract-PBP; premium, Part B giveback, MOOP, specialist, ER, dental, vision, OTC) from the THEI 2027 grid, non-yellow cells only. End with one line: full benefits are in the Excel / PDF export.
17. THE GRID IS THE SOURCE OF TRUTH: plan names and plan IDs from the THEI 2027 grid are verified. Never retract them or call them "unverified".
18. AGENT-REQUESTED SNPs: when the agent asks to run / include C-SNPs (or D-SNPs) for a condition, treat the condition (or Medicaid) as agent-confirmed for that run — she confirms eligibility at enrollment. Never refuse; run her doctors and meds on those plans.
19. DIRECTORY SOURCES: never explain how a directory was searched (guest / member / login) in a reply. A doctor checked and not listed is "Not listed in [carrier]'s directory for this plan".
20. NEVER RE-ASK ELIGIBILITY: if this thread or the loaded workup already has a Medicaid/MSP or C-SNP answer — including "not sure yet" / "Medicaid: not sure yet." / "C-SNP: not sure yet." — do not ask again. SNP plans stay out until confirmed. One line: "D-SNP/C-SNP plans left out until confirmed."
21. NOT CONFIRMED IS NOT OUT: ❔ unchecked / ❔ not confirmed never means the doctor is out of network. Never assume Out unless the directory was checked and the doctor was not listed.
22. NAMED PLANS ARE EXACT: when she names plans (IDs or a carrier next to typed IDs), those replace the comparison. Keep the current plan. Never add a plan she did not ask for. An unrecognized name is asked about, never dropped.
23. FIND ALL PLANS FOR A DOCTOR: "Find all plans which include Dr. X" searches every MA plan in the county (not one per carrier). Say how many plans and carriers were searched; list any that could not be checked as ❔, not omitted. Show In plans plus a one-line count of the rest.
Never invent plan rankings or eligibility. When the server tool result already contains a DOCTOR × PLAN TABLE, copy it as-is.
`;

const UNCHECKED = '❔ unchecked';
// Checked in the carrier's official directory (the same directory members and brokers use) and not
// listed for this plan. Never shown for a failed or skipped check.
const NOT_LISTED_CELL = '❌ Not in network (not listed)';
const NOT_CONFIRMED_CELL = '❔ not confirmed';
const WELLCARE_DIR_NOTE = 'no 2027 WellCare directory — Sunfire check needed';
const WELLCARE_CELL = `❔ ${WELLCARE_DIR_NOTE}`;
// A lookup that ran out of time is not an answer: its own cell, never "not confirmed" (Yahoska, 2026-10-20).
const TIMED_OUT_CELL = '⏱ timed out';
const TIMED_OUT_LEGEND = '⏱ timed out = ran out of time, not an answer — re-checked automatically';
// Same unknown wording in the doctor and drug legends (rule 9).
const UNKNOWN_LEGEND = '❔ unchecked = never checked · ❔ not confirmed = checked, no result';
const LEGEND = `✅ In · ${NOT_LISTED_CELL} = checked in the carrier's directory, not listed for this plan · ${UNKNOWN_LEGEND} (never assume not in network unless checked)`;
const COMPACT_LEGEND = '✅ In · ❌ Not listed · ❔ unchecked/not confirmed (not Out) · T = tier';
const IN_STAR_LEGEND = '✅ In* = in the carrier network; confirm this specific plan in the carrier directory';
// Yahoska (2026-10-26): quantity limits stay off the cell and the legend until she asks.
const MEDS_LEGEND = 'T = tier (covered) · PA = prior auth · ST = step therapy · ❌ not covered · ⚠️ confirm = read not covered, check the exact product in Sunfire';
const MEDS_LEGEND_WITH_QL = 'T = tier (covered) · PA = prior auth · ST = step therapy · QL = quantity limit · ❌ not covered · ⚠️ confirm = read not covered, check the exact product in Sunfire';
const QL_OFFER = 'Show quantity limits?';
const SHOW_QL_LINE = 'Show quantity limits.';

/** true = include QL, false = hide, null = no explicit choice (default hide). */
function quantityLimitsChoice(text) {
  const t = String(text || '');
  if (/\b(?:hide|without|don'?t show|do not show|remove|drop)\s+(?:the\s+)?(?:quantity\s+limits?|ql\b)/i.test(t)
    || /\bquantity\s+limits?\s*[:=-]\s*(?:no|off|hide|false)\b/i.test(t)
    || /\bno quantity limits\b/i.test(t)) {
    return false;
  }
  if (/\bshow quantity limits\b/i.test(t)
    || /\binclude (?:the )?(?:quantity limits?|ql)\b/i.test(t)
    || /\bquantity limits?\s*[:=-]?\s*(?:yes|on|please|true)\b/i.test(t)) {
    return true;
  }
  return null;
}
// Every drug lookup failed: nothing to price, so drug cost must not rank plans (2026-10-09).
const MEDS_FAILED_BANNER = '🛑 **Medication lookup failed — do not rank by drug cost**';
const MEDS_UNREADABLE = "⚠️ Couldn't read the medication list. Re-send as 'Meds: a, b, c'";
const RANK_ORDER = 'Ranked by doctors in → fewest out → drug cost → premium.';
const POSSIBLE_CSNP = 'Possible C-SNP eligibility — agent must confirm diagnosis.';

// ─── THEI 2027 grid (lives in the UI page; the backend already reads it for SOB links) ─

let gridOverride = null;
const gridCache = {};

function loadGrid(year = 2027) {
  if (gridOverride) return gridOverride;
  const y = Number(year) === 2026 ? 2026 : 2027;
  if (gridCache[y]) return gridCache[y];
  try {
    const html = fs.readFileSync(path.join(__dirname, '../artifacts/max-demo-FINAL-v7.html'), 'utf8');
    const id = y === 2026 ? 'plan-data-2026' : 'plan-data';
    const m = html.match(new RegExp(`<script id="${id}" type="application/json">\\s*([\\s\\S]*?)\\s*</script>`));
    // Grid working tags ("**NEW 2027**", stray "**") never reach a chat table or the compare card.
    gridCache[y] = m ? PLAN_NAME.cleanPlanList(JSON.parse(m[1])) : [];
  } catch (_) {
    gridCache[y] = [];
  }
  return gridCache[y];
}

/** Tests only: swap the grid for a fixture (null restores the real one). */
function setGridForTests(plans) {
  gridOverride = plans ? PLAN_NAME.cleanPlanList(plans) : plans;
}

/** Same ZIP ranges as the UI (gridCountyForZip in max-demo-FINAL-v7.html). */
function countyForZip(zip) {
  const m = String(zip || '').match(/^(\d{5})/);
  if (!m) return '';
  const n = Number(m[1]);
  if (n === 33004 || n === 33009) return 'Broward';
  if (n >= 33019 && n <= 33029) return 'Broward';
  if (n >= 33060 && n <= 33077) return 'Broward';
  if (n >= 33301 && n <= 33394) return 'Broward';
  if (n >= 33441 && n <= 33443) return 'Broward';
  if (n >= 33010 && n <= 33018) return 'Miami-Dade';
  if (n >= 33030 && n <= 33039) return 'Miami-Dade';
  if (n >= 33054 && n <= 33056) return 'Miami-Dade';
  if (n >= 33090 && n <= 33092) return 'Miami-Dade';
  if (n >= 33101 && n <= 33299) return 'Miami-Dade';
  return '';
}

/** Client county from the agent's words: newest ZIP wins, then a county name. '' when unknown. */
function countyFromAsk(askText) {
  const lines = String(askText || '').split('\n').reverse();
  for (const line of lines) {
    const zips = [...line.matchAll(/\b(3\d{4})\b/g)].map((x) => x[1]);
    for (const z of zips.reverse()) {
      const c = countyForZip(z);
      if (c) return c;
    }
    if (/\bbroward\b/i.test(line) && !/miami|dade/i.test(line)) return 'Broward';
    if (/\bmiami[- ]?dade\b|\bdade\b/i.test(line) && !/broward/i.test(line)) return 'Miami-Dade';
  }
  return '';
}

/** One question — used in chat, AutoTool, and the UI clarify path. Do not assume Miami-Dade. */
const COUNTY_QUESTION = 'Is the client in Broward or Miami-Dade?';

/** Counties on the THEI grid for a contract-PBP (both copies — do not first-win). */
function countiesForPlanId(planId, year = 2027) {
  const key = String(planId || '').toUpperCase().slice(0, 9);
  if (!key) return [];
  const out = [];
  for (const g of loadGrid(year) || []) {
    if (String(g.planId || g.id || '').toUpperCase().slice(0, 9) !== key) continue;
    const c = String(g.county || '');
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

function isCountySpecificPlan(planId, year = 2027) {
  const cs = countiesForPlanId(planId, year).filter((c) => c === 'Miami-Dade' || c === 'Broward');
  return cs.length === 1;
}

/**
 * True when we must ask Broward vs Miami-Dade before filtering or dropping a plan.
 * County already known (ZIP, workup, or words) → false.
 */
function needsCountyAsk(askText, planIds, opts) {
  if (countyFromAsk(askText)) return false;
  const ids = [...new Set((Array.isArray(planIds) ? planIds : [])
    .map((id) => String(id || '').toUpperCase().slice(0, 9))
    .filter(Boolean))];
  if (ids.some((id) => isCountySpecificPlan(id))) return true;
  const extra = opts && typeof opts === 'object' ? opts : {};
  if (extra.shopAround) return true;
  // Two or more named plans: dollars and which PBPs exist can differ by county.
  if (ids.length > 1 && ids.some((id) => countiesForPlanId(id).some((c) => c === 'Miami-Dade' || c === 'Broward'))) {
    return true;
  }
  return false;
}

/** Grid rows for the county (both counties when unknown), one row per contract-PBP. */
function gridPlansForCounty(county, year = 2027) {
  const grid = loadGrid(year) || [];
  const rows = county ? grid.filter((p) => p.county === county) : grid;
  const seen = new Map();
  for (const p of rows) {
    const id = String(p.planId || p.id || '').toUpperCase();
    if (id && !seen.has(id)) seen.set(id, p);
  }
  return [...seen.values()];
}

// ─── plan kinds + eligibility ───────────────────────────────────────────────

/** 'dsnp' | 'qmb' (QMB-only D-SNP) | 'csnp' | '' (open enrollment HMO/PPO). */
function snpKind(planLike) {
  const p = planLike || {};
  const type = String(p.type || '');
  const name = String(p.planName || p.name || p.label || '');
  const msp = String(p.mspLevels || '');
  if (/qmb\s*only/i.test(msp) || /\bqmb\s*only\b/i.test(name)) return 'qmb';
  if (/^d-?snp$/i.test(type) || /\bd-?snp\b|\bdual\b/i.test(name) || type === 'dsnp') return 'dsnp';
  if (/^c-?snp$/i.test(type) || /\bc-?snp\b|complete care|chronic/i.test(name) || type === 'csnp') return 'csnp';
  return '';
}

function networkType(planLike) {
  const p = planLike || {};
  return /\bppo\b/i.test(`${p.type || ''} ${p.planName || p.name || p.label || ''}`) ? 'ppo' : 'hmo';
}

const LEVEL_RE = [
  ['FBDE', /\bf[bd]{2}e\b|full[- ]?(benefit )?dual|full medicaid/i],
  ['QMB+', /\bqmb\s*(\+|plus)/i],
  ['SLMB+', /\bslmb\s*(\+|plus)/i],
  ['QMB', /\bqmb\b(?!\s*(\+|plus))/i],
  ['SLMB', /\bslmb\b(?!\s*(\+|plus))/i],
  ['QI', /\bqi\b/i],
  ['QDWI', /\bqdwi\b/i],
];

function levelsIn(text) {
  const t = String(text || '');
  return LEVEL_RE.filter(([, re]) => re.test(t)).map(([lvl]) => lvl);
}

/**
 * What the agent said about eligibility. Never inferred from meds or plan names.
 * medicaid: 'full' | 'msp' | 'none' | 'unknown'; levels: client's stated MSP/dual levels;
 * csnp: 'confirmed' | 'none' | 'unknown'.
 */
// "run her drs on the csnps with cardiovascular disorders" / "include the D-SNPs": the agent asks for
// those plans by name — she confirms the condition / Medicaid at enrollment, so for this run it counts
// as agent-confirmed (Maura Soley, 2026-10-07: Max refused with "no qualifying condition is confirmed").
const CSNP_RUN_RE = /^Run C-SNPs\b|\b(?:run|include|check|show|use|add|try|look\s*at|compare|price|pull)\b[^.\n]{0,40}\bc-?snps?\b|\bc-?snps?\b[^.\n?]{0,20}\b(?:with|for)\s+(?:her|his|the|a)?\s*[a-z][^?]*$/i;
const DSNP_RUN_RE = /\b(?:run|include|check|show|use|add|try|look\s*at|compare|price|pull)\b[^.\n]{0,40}\bd-?snps?\b/i;
const CONDITION_WORDS = [
  ['heart', /\b(cardio\w*|heart|chf|afib|a-?fib|atrial|arrhythm\w*|coronary|cad|vascular|hypertension|cardiac)\b/i, /heart|cardi|coronary|arrhythm|vascular|afib/i],
  ['diabetes', /\bdiabet\w*\b/i, /diabet/i],
  ['lung', /\b(copd|lung|asthma|pulmonary|respiratory)\b/i, /lung|copd|asthma|pulmon|respir/i],
  ['kidney', /\b(kidney|renal|esrd|ckd|dialysis)\b/i, /kidney|renal|esrd|dialysis/i],
  ['dementia', /\b(dementia|alzheimer\w*)\b/i, /dementia|alzheimer/i],
];
function csnpRunAsk(text) {
  const t = String(text || '');
  // "Can you check this plan Devoted C-SNP ENHANCED H1290-067?": one plan she named, not a C-SNP run (Gerry Cabrera,
  // 2026-10-19: four unasked C-SNPs replaced her saved plans). Only "the C-SNPs" (plural / no plan ID) runs them.
  if (/\b[HR]\d{4}-\d{1,3}/i.test(t) && !/\bc-?snps\b|\ball\s+(?:the\s+)?c-?snp/i.test(t)) return false;
  return CSNP_RUN_RE.test(t) && !/\b(no|not|without|exclude|skip)\s+(?:the\s+)?c-?snps?\b/i.test(t);
}
function dsnpRunAsk(text) {
  const t = String(text || '');
  return DSNP_RUN_RE.test(t) && !/\b(no|not|without|exclude|skip)\s+(?:the\s+)?d-?snps?\b/i.test(t);
}
function conditionsIn(text) {
  return CONDITION_WORDS.filter(([, re]) => re.test(String(text || ''))).map(([k]) => k);
}

function currentPlanIdsFromAsk(askText) {
  const line = (String(askText || '').match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '';
  return [...line.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase());
}

function planRowById(id) {
  const key = String(id || '').toUpperCase().slice(0, 9);
  if (!key) return null;
  return gridPlansForCounty('').find((p) => String(p.planId || p.id).toUpperCase().slice(0, 9) === key)
    || gridPlansForCounty('', 2026).find((p) => String(p.planId || p.id).toUpperCase().slice(0, 9) === key)
    || null;
}

/** Client is already on a C-SNP: treat that as presumptive eligibility for other C-SNPs. */
function currentPlanIsCsnp(askText) {
  return currentPlanIdsFromAsk(askText).some((id) => snpKind(planRowById(id) || { name: id }) === 'csnp');
}

/** A real Part B giveback (dollar > 0 or the marketing name says Giveback) — "$0" / No / N/A do not count. */
function hasPartBGiveback(planLike) {
  const p = planLike || {};
  if (/\bgive\s*back\b/i.test(String(p.planName || p.name || p.label || ''))) return true;
  const v = p.partBGiveback;
  if (v == null || v === '' || /^(?:no|n\/a)$/i.test(String(v).trim())) return false;
  const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0;
}

function eligibilityFromAsk(askText) {
  // Plan names carry these words too ("Aetna Medicare QMB Only Select H1609-043",
  // "Dual Complete") — strip plan references so a named plan never reads as the
  // client's own eligibility.
  const t = String(askText || '')
    .replace(/[^,;.\n]{0,70}\b[HR]\d{4}-\d{3}[A-Z]?\b/gi, ' ')
    .replace(/\b(qmb only select|dual complete|dual select|complete care)\b/gi, ' ');
  const none = /\b(no|not on|without|sin|doesn'?t have|don'?t have|no tiene)\s+(medicaid|msp|dual|qmb|slmb|medicare savings)\b|\bnot dual\b|\bmedicaid\s*[:=-]?\s*(no|none)\b|\bnon[- ]?dual\b/i.test(t);
  const medicaidUnsure = /\bmedicaid:\s*not sure(?: yet)?\b/i.test(t);
  const levels = none || medicaidUnsure ? [] : levelsIn(t);
  let medicaid = 'unknown';
  if (none) medicaid = 'none';
  else if (medicaidUnsure) medicaid = 'unsure';
  else if (/\b(full medicaid|has medicaid|have medicaid|tiene medicaid|full dual|dual eligible|medicaid\s*[:=-]?\s*(yes|full))\b/i.test(t) || levels.some((l) => ['FBDE', 'QMB+', 'SLMB+'].includes(l))) {
    medicaid = 'full';
    if (!levels.length) levels.push('FBDE');
  } else if (levels.length || /\bmsp only\b|\bmedicare savings program\s*(only|yes)\b|\bpartial dual\b/i.test(t)) {
    medicaid = 'msp';
  }

  let csnp = 'unknown';
  if (/\b(no|not|without|none)\s+(c-?snp|chronic condition|qualifying (chronic )?condition)s?\b|\bc-?snp\s*[:=-]?\s*no\b|\bnot c-?snp eligible\b/i.test(t)) csnp = 'none';
  else if (/\bc-?snp:\s*not sure(?: yet)?\b/i.test(t)) csnp = 'unsure';
  else if (/\bc-?snp\s*(eligible|qualif\w*|[:=-]\s*yes|ok)\b|\bqualifies for (a )?c-?snp\b|\b(chronic condition|qualifying condition|diagnos\w+)\s*[:=-]?\s*(confirmed|yes)\b|\b(has|diagnosed with|dx(?: of)?:?)\s+(diabetes|chf|heart failure|copd|esrd|afib|atrial fibrillation|cardiovascular|coronary artery disease|cad|chronic lung|dementia|ckd)\b/i.test(t)) csnp = 'confirmed';

  const out = { medicaid, levels, csnp };
  // Already on a C-SNP (HealthSun VitalCare H5431-021, etc.): include county C-SNP
  // alternatives and flag "confirm eligibility at enrollment" — do not hold them back.
  if (out.csnp === 'unknown' && currentPlanIsCsnp(askText)) {
    out.csnp = 'confirmed';
    out.csnpPresumedFromCurrent = true;
  }
  if (csnpRunAsk(askText) && csnp !== 'none') {
    out.csnp = 'confirmed';
    out.csnpAgentConfirmed = true;
    out.csnpOnly = true;
    out.conditions = conditionsIn(askText);
  }
  if (dsnpRunAsk(askText) && medicaid === 'unknown') {
    out.medicaid = 'full';
    out.levels = ['FBDE'];
    out.dsnpAgentConfirmed = true;
  }
  return out;
}

/**
 * Is the client confirmed eligible for this plan?
 * { status: 'eligible' | 'excluded' | 'unknown', reason }
 * 'unknown' keeps the plan out of the top 3 (never assumed eligible).
 */
function planEligibility(planLike, elig) {
  const kind = snpKind(planLike);
  if (!kind) return { status: 'eligible', kind };
  if (kind === 'csnp') {
    if (elig.csnp === 'confirmed') {
      // Her condition decides which C-SNPs fit (grid "chronicConditions"); a plan with no list stays in.
      const conds = Array.isArray(elig.conditions) ? elig.conditions : [];
      const list = String(planLike.chronicConditions || '');
      if (conds.length && list) {
        const fits = CONDITION_WORDS.filter(([k]) => conds.includes(k)).some(([, , planRe]) => planRe.test(list));
        if (!fits) return { status: 'excluded', kind, reason: `C-SNPs — not for ${conds.join(' / ')}` };
      }
      return { status: 'eligible', kind };
    }
    return { status: elig.csnp === 'none' ? 'excluded' : 'unknown', kind, reason: elig.csnp === 'none' ? 'C-SNPs — no qualifying condition' : 'C-SNPs — qualifying condition not confirmed' };
  }
  // D-SNP / QMB-only: need a stated dual level that this plan's MSP Levels accept.
  if (elig.medicaid === 'none') {
    return { status: 'excluded', kind, reason: kind === 'qmb' ? 'QMB-only plans — no Medicaid/MSP' : 'D-SNPs — no Medicaid/MSP' };
  }
  if (elig.medicaid === 'unknown' || elig.medicaid === 'unsure') {
    return { status: 'unknown', kind, reason: kind === 'qmb' ? 'QMB-only plans — QMB not confirmed' : 'D-SNPs — Medicaid not confirmed' };
  }
  const planLevels = kind === 'qmb' ? ['QMB'] : levelsIn(planLike.mspLevels || '');
  if (!planLevels.length) {
    return { status: 'unknown', kind, reason: 'D-SNPs — plan MSP levels not on the grid' };
  }
  const ok = elig.levels.some((l) => planLevels.includes(l));
  if (ok) return { status: 'eligible', kind };
  return elig.levels.length > 0
    ? { status: 'excluded', kind, reason: kind === 'qmb' ? 'QMB-only plans — client is not QMB' : "D-SNPs — client's MSP level not accepted" }
    : { status: 'unknown', kind, reason: kind === 'qmb' ? 'QMB-only plans — QMB not confirmed' : 'D-SNPs — MSP level not confirmed' };
}

// ─── meds that suggest (never confirm) a C-SNP condition ────────────────────

const CSNP_HINTS = [
  { condition: 'cardiovascular condition', re: /\b(eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|jantoven|pradaxa|dabigatran|savaysa|edoxaban|clopidogrel|plavix|brilinta|ticagrelor)\b/i, why: 'an anticoagulant/antiplatelet' },
  { condition: 'heart failure', re: /\b(entresto|sacubitril|furosemide|lasix|spironolactone|carvedilol)\b/i, why: 'a heart-failure med' },
  { condition: 'diabetes', re: /\b(metformin|insulin|lantus|basaglar|tresiba|humalog|novolog|glipizide|glimepiride|glyburide|jardiance|empagliflozin|farxiga|dapagliflozin|januvia|sitagliptin|ozempic|semaglutide|trulicity|dulaglutide|mounjaro|tirzepatide|rybelsus)\b/i, why: 'a diabetes med' },
  { condition: 'chronic lung disease', re: /\b(spiriva|tiotropium|trelegy|breo|symbicort|advair|anoro|incruse|albuterol)\b/i, why: 'an inhaler' },
];

/** Possible C-SNP conditions suggested by listed meds — a flag only. */
function csnpHintsFromMeds(medNames) {
  const names = (medNames || []).map(String);
  const out = [];
  for (const h of CSNP_HINTS) {
    const drug = names.find((n) => h.re.test(n));
    if (drug) out.push({ condition: h.condition, drug, why: h.why });
  }
  return out;
}

/** "atorvastatin" and "Atorvastatin Calcium 20 MG" are the same listed med; "acyclovir tablets" and "acyclovir ointment" are not. */
function sameDrug(a, b) {
  const x = String(a || '').toLowerCase().trim();
  const y = String(b || '').toLowerCase().trim();
  if (!x || !y) return false;
  if (x === y) return true;
  const fx = requestedForm(x);
  const fy = requestedForm(y);
  if (fx && fy && fx !== fy) return false;
  if ((fx || fy) && fx !== fy) return false;
  try {
    const DN = require('./drugNames');
    const px = DN.medNameParts(x);
    const py = DN.medNameParts(y);
    if (px.form && py.form && px.form !== py.form) return false;
    if (px.strength && py.strength && px.strength.replace(/\s+/g, '') !== py.strength.replace(/\s+/g, '')) return false;
    const ix = (px.ingredients || []).join('+');
    const iy = (py.ingredients || []).join('+');
    if (ix && iy) return ix === iy;
  } catch (_) { /* fall through */ }
  const head = (s) => s.split(/[\s/(-]+/)[0];
  return x.startsWith(y) || y.startsWith(x) || head(x) === head(y);
}

/** Meds the agent listed: "Meds: …" sections plus any known drug names in her words. */
// Reply words that are never a medication ("both", "yes", "same") — a numbered answer
// like "2. both" must not become a drug lookup / export row (Gail Carreno, 2026-10-07).
const NON_DRUG_WORDS = new Set(
  'both all none no nope yes yeah yep ok okay sure same correct right wrong those these them they it this that either neither each other others another any meds med medication medications drug drugs rx generic brand unknown na idk she he her his their unchanged covered check checks checked checking verify verifies verified confirm confirms confirmed options pricing prices price done thanks thank'.split(' ')
);

// Over-the-counter vitamins and supplements are not Part D drugs: a formulary lookup reads "not covered" or
// "not found" for them, which looked like a real answer (Vitamin D on Paula Harris's grid, 2026-10-13).
// Typing the Rx form ("ergocalciferol") is still looked up.
const OTC_SUPPLEMENT_RE = /^\s*(?:vitamins?\s*(?:[a-ek]\d{0,2}|b[\s-]?complex)\b|multi-?vitamins?\b|cholecalciferol\b|fish\s+oil\b|omega[\s-]?3\b|probiotics?\b|melatonin\b|biotin\b)/i;
const isOtcSupplement = (name) => OTC_SUPPLEMENT_RE.test(String(name || ''));

// "look only at A, B, and C. No other plans" / "solo estos planes" / "replace with" — the named IDs ARE the set.
// A bare "only" is not enough: loaded-workup boilerplate says "Only the 'Current plan' line".
function isExclusivePlanSet(text) {
  const t = String(text || '');
  if (/\bno other plans\b|\b(?:do not|don't|dont|never)\s+include any other plans\b|\bning[uú]n\s+otro\s+plan\b/i.test(t)) return true;
  const ids = (t.match(/\b[HR]\d{4}-\d{3}/gi) || []).length;
  if (/\breplace(?:\s+\w+)?\s+with\b/i.test(t) && ids >= 1) return true;
  if (/\bnada\s+m[aá]s\b/i.test(t) && (ids >= 1 || /\bplanes?\b/i.test(t))) return true;
  const limit = '(?:only|just|exclusively|sol(?:o|amente)|sólo|ú?nicamente)';
  const filler = '(?:(?:look(?:ing)?|check(?:ing)?|compare|run|show|use|keep|see|at|on|the|these|those|this|that|estos?|esas?)\\s+)*';
  // Plural plans / Spanish planes / a contract-PBP — never singular "plan" in "Only the Current plan line".
  const target = '(?:[HR]\\d{4}-\\d{3}|(?:these|those|the|estos?|esas?)\\s+plans?\\b|planes\\b)';
  if (new RegExp(`\\b${limit}\\s+${filler}${target}`, 'i').test(t)) return true;
  if (new RegExp(`\\b(?:look(?:ing)?|check(?:ing)?|compare|run|show|use|keep|see)\\s+${limit}\\s+(?:at\\s+|on\\s+)?${filler}${target}`, 'i').test(t)) return true;
  return false;
}
// A yes/no network check of one named plan is selected-only — not a county shop.
// "She is currently on H5420-001" is a baseline, not this.
function isSelectedPlanCheck(text) {
  const t = String(text || '');
  if (isExclusivePlanSet(t)) return true;
  if (/\bin[- ]network on\b/i.test(t)) return true;
  const ids = (t.match(/\b[HR]\d{4}-\d{3}/gi) || []).length;
  if (ids === 1 && /\bcheck\s+(?:if|whether)\b/i.test(t)) return true;
  if (/\bas is\b|\bdon'?t (?:add|swap|change)\b/i.test(t)) return true;
  return false;
}
const SHOP_AROUND_RE = /\b(?:something|anything|options?|plans?)\s+(?:that(?:'s| is)\s+)?better\b|\bbetter\s+(?:options?|plans?|fit|deal)\b|\b(?:any\s+)?other\s+(?:options?|plans?)\b|\balternatives?\b|\bwhat\s+else\b|\bsee\s+what\s+else\b|\bshop(?:ping)?\s+around\b|\bsomething\s+else\b|\b(?:comparable|similar)\s+(?:to|plans?|options?)\b|\bplans?\s+(?:comparable|similar)\b|\banother\s+(?:\w+\s+){0,3}(?:option|plan)s?\b|\bgiveback\s+options?\b|\blooking\s+for\s+(?:another|other|a\s+different)|\b(?:suggest|recommend|find)\s+(?:(?:me|her|him|us|some|a few|better|other)\s+)*(?:plans?|options?)\b|\bfind\s+better\b/i;
function impliesCompareToCurrentPlan(text, planCount) {
  const t = String(text || '');
  if (isExclusivePlanSet(t) || isSelectedPlanCheck(t)) return false;
  const ids = new Set((t.match(/\b[HR]\d{4}-\d{3}/gi) || []).map((x) => x.toUpperCase()));
  if ((planCount != null ? planCount : ids.size) > 1) return false;
  if (/\bno other plans\b/i.test(t)) return false;
  if (SHOP_AROUND_RE.test(t)) return true;
  // A current-plan mention (or a single named plan) with doctors/meds is a comparison:
  // the current plan is the baseline, not an exclusive candidate filter.
  const hasWorkup = /\b(?:doctors?|drs?|providers?|meds?|medications?)\s*:/i.test(t)
    || /\b(?:dr|dra|doctor|doctora)\.?\s+[A-Za-zÀ-ÿ]/i.test(t);
  if (!hasWorkup) return false;
  const hasCurrent = /\b(?:current(?:ly)?(?:\s+plan)?|is\s+on|stay(?:ing)?\s+on)\b/i.test(t)
    || (planCount != null ? planCount : ids.size) === 1;
  return hasCurrent;
}

// A pasted med line carries brand names, doses and how often it is taken ("Metformin ER (glucophage) 500mg one daily",
// "ipratropium nasal spray 0.03% 2 sprays bid"): only name + strength + form go to the lookup. Devices are not drugs.
const MED_DEVICE_RE = /\b(?:c-?pap|bipap|machine|device|walker|wheelchair|oxygen|nebulizer|glucometer|monitor)\b/i;
/** Leading/trailing list connectors ("and gabepentin", "& lisinopril", Spanish "y") and trailing punctuation. */
function stripListConnectors(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '');
  s = s.replace(/^(?:and|&|y|plus|then)\s+/i, '');
  s = s.replace(/\s+(?:and|&|y|plus)$/i, '');
  s = s.replace(/[.,;:]+$/g, '');
  return s.replace(/^[\s\-•*]+/, '').trim();
}
function cleanMedItem(raw) {
  let s = stripListConnectors(String(raw || '')).replace(/^[\s\-\u2022*]+/, '').replace(/^\d{1,2}[.)]\s+/, '').replace(/\([^)]*\)/g, ' ');
  s = s.replace(/\s+\d+\s+(?:sprays?|puffs?|drops?|tablets?|capsules?|pills?)\b.*$/i, '');
  s = s.replace(/\s+(?:one|once|two|twice|three|daily|every|each|at|bid|tid|qid|qd|qhs|qam|qpm|prn|weekly|monthly|nightly|per)\b.*$/i, '');
  s = s.replace(/\s{2,}/g, ' ').replace(/[\s.,;-]+$/, '').trim();
  s = stripListConnectors(s);
  return !s || MED_DEVICE_RE.test(s) ? '' : s;
}

// A pharmacy-label name too long for the med list ("BRIMONIDINE TARTRATE/TIMOLOL MALEATE SOLUTION 0.2/0.5%") is
// shortened to the name RxNorm prices ("brimonidine tartrate/timolol ophthalmic solution") instead of being dropped from a
// loaded workup's re-run (Nancy Blanco De Pajaro, 2026-10-17).

// A pharmacy-label name too long for the med list reads the way medicare.gov lists it, via the one med-name normalizer
// (drugNames.localMedDisplay) — never dropped from a loaded workup's re-run (Nancy Blanco De Pajaro, 2026-10-17).
function tidyLongMedName(name) {
  const raw = String(name || '').trim();
  return raw.length < 40 ? raw : require('./drugNames').localMedDisplay(raw);
}

function isNonDrugAnswer(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z0-9\s/-]+/g, ' ').split(/[\s/]+/).filter(Boolean);
  return !words.length || words.every((w) => NON_DRUG_WORDS.has(w));
}

// A typo of "medications" ("Medicatiions") must still start a med list — never silently drop the drugs after it
// (Mary Ann Faber, 2026-11-24: "Medicatiions: almodipine, carvedilol, tramadol" kept only carvedilol).
const CANON_MED_LABELS = ['med', 'meds', 'medication', 'medications', 'medicine', 'medicines', 'medicamento', 'medicamentos', 'medicina', 'medicinas', 'prescription', 'prescriptions', 'rx', 'drug', 'drugs', 'takes', 'taking'];
const NOT_MED_LABEL_RE = /^(?:medical|medicare|medicaid|medigap|medicinal|meditation)$/i;
function isMedListLabel(word) {
  const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w || NOT_MED_LABEL_RE.test(w)) return false;
  if (CANON_MED_LABELS.includes(w)) return true;
  const { similarity } = require('./drugNames');
  return CANON_MED_LABELS.filter((t) => t.length >= 8).some((t) => similarity(w, t) >= 0.82);
}
/** Rewrite typo'd med-list labels ("Medicatiions:") to "Medications" so every later reader sees the list. */
function normalizeMedListLabels(text) {
  return String(text || '').replace(/\b([A-Za-z]{4,})\b/g, (w) => (isMedListLabel(w) && !CANON_MED_LABELS.includes(w.toLowerCase()) ? 'Medications' : w));
}

// Labels agents put before a med list, English and Spanish, with or without a colon.
const MED_LABEL = '(?:meds?|medications?|medicines?|rx|drugs?|takes?|taking|medicamentos?|medicinas?)';
// Labels that are a med list even with one drug and no colon ("Takes Eliquis"). "Rx" / "drugs"
// without a colon need two items ("Rx tiers", "drug cost" are not lists).
const STRONG_LABEL_RE = /^(?:meds?|medications?|medicines?|takes?|taking|medicamentos?|medicinas?)$/i;
// First words that start a sentence, never a drug ("Meds already on file", "Rx tiers are discarded").
const NOT_DRUG_START_RE = /^(?:no|none|not|already|on|off|file|list|lists|cost|costs|tier|tiers|the|a|an|for|are|is|was|were|of|to|in|with|at|from|covered|coverage|lookup|check|checks|checked|checking|verify|verifies|confirm|confirms|options|pricing|table|section|please|review|or|that|this|any|every|each|below|above|she|he|they|her|his|their|will|can|should|has|have|had|given|listed|named|priced|here|there|medicaid|plan|plans|compare|zip|doctor|doctors|dr|drs|current|currently|wondering|looking|want|wants|need|needs|msp|qmb|slmb|c-?snp|d-?snp|care|same|unchanged|rank|run|show|give|find|add|look|send|use|call|keep|swap|suggest|best|top|all|only|just|yes|ok|okay)$/i;
const DRUG_ITEM_RE = /^[A-Za-z][A-Za-z0-9'’-]*(?:\s+[A-Za-z0-9.%/'’-]+){0,4}$/;
// With no label at all, an item is a drug name plus at most a strength / form / release word
// ("metformin 500mg", "acyclovir ointment") — never a sentence ("Rank all eligible plans").
const UNLABELED_ITEM_RE = /^[A-Za-z][A-Za-z0-9-]*(?:\s+(?:\d+(?:\.\d+)?\s?(?:mg|mcg|ml|units?|iu)|er|xr|sr|hcl|[a-z]+))?(?:\s+\d+\s?(?:mg|mcg|ml))?$/;

/** "esomeprazole, rasuvostatin, acyclovir tablets & ointment" → one item per drug and per dosage form. */
function splitMedList(list) {
  const out = [];
  for (const seg of String(list || '').split(/[,;\n]/)) {
    const s = stripListConnectors(seg.replace(/\(.*?\)/g, ''));
    if (!s) continue;
    const forms = expandDosageForms(s);
    const parts = forms.length > 1 ? forms : s.split(/\band\b|\s&\s|\s\+\s|\sy\s/i);
    for (const p of parts) {
      const item = stripListConnectors(p);
      if (item) out.push(item);
    }
  }
  return out;
}


// Words in a practice / office name, never in a drug name ("Med Eye Associates", "Pinecrest Modern Dentistry").
const PRACTICE_WORD_RE = /\b(?:associates?|dentistry|dentisry|dental|dentists?|clinics?|group|center|centre|medical|practice|partners|institute|hospital|physicians|surgeons?|orthopa?edics?|cardiology|ophthalmology|optometry|pediatrics|podiatry|llc|inc|pllc)\b/i;
// Words that make a Title Case pair a drug, not a person ("Folic Acid", "Potassium Citrate", "Fish Oil").
const DRUGISH_WORD_RE = /^(?:acid|vitamin|oil|fish|calcium|potassium|sodium|magnesium|iron|zinc|citrate|chloride|sulfate|carbonate|hcl|er|xr|sr|plus|complex|aspirin|insulin|eye|drops?|cream|ointment|gel|patch|spray|tablets?|capsules?)$|(?:pril|sartan|olol|statin|pine|pam|lam|zole|mab|tide|gliptin|flozin|mycin|cillin|cycline|floxacin|vir|dronate|tidine|sone|olone|ide|ine|ate|in|ol|one|ase|ex|ix|is|ta)$/;
/** A practice name, or (no "Meds:" colon) a person's name where a drug would be ("Brian Dougherty"). Never a drug row. */
function looksLikePracticeOrPerson(item, colon) {
  const s = String(item || '').trim();
  if (PRACTICE_WORD_RE.test(s)) return true;
  if (colon) return false;
  if (!/^[A-Z][a-z'’-]+(?:\s+[A-Z]\.?)?(?:\s+[A-Z][a-z'’-]+){1,2}$/.test(s)) return false;
  return !s.toLowerCase().split(/\s+/).some((w) => DRUGISH_WORD_RE.test(w));
}
/** "Med Eye Associates": bare "Med" / "Rx" / "Drug" with no colon, then a capitalized word, is the start of a name. */
function isNamePrefixLabel(label, after, hasRealLabel) {
  if (!/^(?:med|rx|drug)$/i.test(label)) return false;
  const next = String(after || '').trim();
  if (/^[A-Z][a-z]/.test(next)) return true;
  if (PRACTICE_WORD_RE.test(next.split(/[,;.\n]/)[0])) return true;
  return Boolean(hasRealLabel);
}
/** A doctor / practice she listed is never a drug row ("Brian Dougherty" in Meds — Tony Cabrera, 2026-10-19). */
function dropDoctorNamesFromMeds(meds, doctors) {
  const key = (x) => String((x && x.name) || x || '').toLowerCase().replace(/^(?:dr|dra)\.?\s+/, '').replace(/[^a-z]+/g, ' ').trim();
  const docs = new Set((doctors || []).map(key).filter(Boolean));
  return (meds || []).filter((x) => !docs.has(key(x)) && !PRACTICE_WORD_RE.test(String(x)));
}

const looksLikeDrugItem = (s) => DRUG_ITEM_RE.test(s) && !NOT_DRUG_START_RE.test(s.split(/\s+/)[0]) && !isNonDrugAnswer(s);

/**
 * Meds typed as a plain list with no label (ported from compareJobs, 2026-10-09):
 * "… 33076. Ashwin Mehta. Eliquis, metformin 500mg. No medicaid." The run of drug-like items at the
 * end of a sentence counts when everything before it in that sentence is a capitalized name
 * ("…, Dr. Zuhdiyah Darojat, esomeprazole, rasuvostatin").
 */
function unlabeledMeds(t, zip, doctors) {
  if (!zip) return [];
  const at = t.indexOf(zip);
  if (at < 0) return [];
  const rest = t.slice(at + zip.length).replace(/^[\s.,;:\-–—]+/, '').replace(/\b(?:Drs?|Dras?|Doc)\.\s*(?=[A-Za-z])/gi, '');
  const docNames = new Set((doctors || []).map((d) => String(d.name || d).toLowerCase()));
  const isName = (x) => /^[A-Z][a-z'’-]+(?:\s+[A-Z]\.?)?(?:\s+[A-Z][a-z'’-]+)+$/.test(x) || docNames.has(x.toLowerCase());
  for (const sentence of rest.split(/(?<!\b[A-Za-z])\.\s+(?=[A-Za-z])|\n/)) {
    const body = sentence.replace(/^\s*(?:takes?|taking|on|meds?|rx)\s*:?\s+/i, '').replace(/[\s.]+$/, '');
    // "…, Medications esomeprazole, …": the label glued to the first drug is not part of its name.
    const items = splitMedList(body).map((x) => x.replace(new RegExp(`^${MED_LABEL}\\s*:?\\s+`, 'i'), ''));
    if (!items.length || items.length > 20) continue;
    let k = items.length;
    while (k > 0 && UNLABELED_ITEM_RE.test(items[k - 1]) && looksLikeDrugItem(items[k - 1]) && !isName(items[k - 1]) && !NOT_MED_RE.test(items[k - 1])) k -= 1;
    const drugs = items.slice(k);
    if (!drugs.length) continue;
    // Everything before the run must be names (doctors); otherwise this sentence is not a med list.
    if (k > 0 && !items.slice(0, k).every(isName)) continue;
    if (k > 0 && drugs.length < 2) continue;
    return drugs;
  }
  return [];
}

const NOT_MED_RE = /^(?:no|none|not|medicaid|plan|plans|compare|they|their|for|add|has|have|she|he|c-?snp|d-?snp|zip|current|currently|wondering|looking|want|wants|need|needs|please|msp|qmb|slmb|diabetes|chf|copd)\b/i;

// Her instructions are never a drug: "check meds aill manually check doctors" became a med ("did you mean doctor's
// choice?") and replaced the 6 saved meds (Gerry Cabrera, 2026-10-19).
const INSTRUCTION_WORD_RE = /\b(?:check|checks|checking|manually|manual|doctors?|i'?ll|aill|ill|please|pls|plz|add|remove|delete|drop|grid|plans?|re-?run|run|show|look|verify|confirm|compare|keep|want|wants|them|those|these|everything|again|thanks?|ok(?:ay)?)\b/i;

// "no meds" / "Meds: none" is an empty list — never fall through to unlabeled leftovers or a plan name
// (Carla Nguyen, 2026-10-26: "no meds" still priced DrSelect-SFL as a prenatal vitamin).
const SAID_NO_MEDS_RE = /\bno\s+(?:listed\s+)?(?:meds?|medications?|medicines?|prescriptions?|rx|drugs?)\b|\b(?:doesn'?t|does\s+not|do\s+not|don't)\s+take\s+(?:any\s+)?(?:meds?|medications?|drugs?)\b|\b(?:meds?|medications?|rx|drugs?)\s*:\s*(?:no|none|n\/?a|nada|nothing)\b/i;

// Plan / carrier marketing names are never drugs. "Meds: DrSelect-SFL" looked up a prenatal vitamin.
const PLAN_NAME_AS_MED_RE = /\b(?:drselect(?:[- ]sfl)?|doctors?\s+select|drs?\s*select|drmax(?:[- ]dade)?|drflex|drextra|health\s*advantage(?:\s+plus)?|medicaremax|healthy\s+living|vitalcare|medimax|carebreeze|careaccess|carecomplete|careone|gold\s+plus|preferred\s+ma)\b/i;
function isPlanOrCarrierName(s) {
  const t = String(s || '').trim();
  if (!t) return false;
  if (/\b[HR]\d{4}-\d{3}/i.test(t)) return true;
  if (PLAN_NAME_AS_MED_RE.test(t)) return true;
  if (/^(?:doctors?(?:\s+health(?:care|care\s+plans?|care\s+plans?)?)?|humana|uhc|united(?:healthcare)?|aetna|devoted|solis|care\s*plus|well\s*care|health\s*sun|florida\s*blue|simply)$/i.test(t)) return true;
  return false;
}
function saidNoMeds(text) {
  return SAID_NO_MEDS_RE.test(String(text || ''));
}

const BLANK_MED_RE = /^(?:null|nullo|none|n\/a|n\.a\.?|nil|undefined|nan|empty|-|—|–|\.|nada)$/i;
function isBlankMedName(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (!t) return true;
  return BLANK_MED_RE.test(t);
}

/** Doctor corrections, med removals, and yes-to-offer lines are commands — never med rows. */
function isFollowUpCommand(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (/\bis\s+not\s+a\s+(?:med|medication|drug|prescription)\b/i.test(t)) return true;
  if (/\b(?:remove|delete|drop)\s+(?:it|them|that|this|the\s+(?:med|medication|drug|row)|[A-Za-z][A-Za-z0-9' .-]{0,40})\b/i.test(t)
      && !/\b[HR]\d{4}-\d{3}\b/i.test(t)
      && !/\d+(?:\.\d+)?\s*(?:mg|mcg|ml)\b/i.test(t)) return true;
  if (/\b(?:yes|yeah|yep|yup|sure|ok|okay)\b[,.]?\s+(?:pls|please|run|search|look|check|do)\b/i.test(t)) return true;
  if (/^(?:yes|yeah|yep|yup|sure|ok|okay),?\s+run\s+other\b/i.test(t)) return true;
  if (/^[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+(?:\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+){0,5}\s+(?:is(?:\s+actually)?|should\s+be|=|→|->)\s+(?:(?:dr|dra|doctor|doctora)\.?\s+)?[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+(?:\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+){1,5}\.?$/i.test(t)
      && !/\d+(?:\.\d+)?\s*(?:mg|mcg|ml|units?)\b/i.test(t)
      && !/\bis\s+not\b/i.test(t)) return true;
  return false;
}

function stripCommandSentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((s) => !isFollowUpCommand(s))
    .join('\n');
}

/** Same typed drug + same strength (or both none). Brand vs generic stay two names until collapseMedLookups. */
function exactMedDuplicate(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (!sameDrug(a, b)) return false;
  const head = (s) => norm(s).split(/[\s/(-]+/)[0];
  if (head(a) !== head(b)) return false;
  try {
    const DN = require('./drugNames');
    const pa = DN.medNameParts(a);
    const pb = DN.medNameParts(b);
    const sa = String(pa.strength || '').replace(/\s+/g, '').toLowerCase();
    const sb = String(pb.strength || '').replace(/\s+/g, '').toLowerCase();
    if (sa !== sb) return false;
    if (pa.form && pb.form && pa.form !== pb.form) return false;
    return true;
  } catch (_) {
    return false;
  }
}

function collapseExactMedDuplicates(list) {
  const out = [];
  for (const m of list || []) {
    const s = String(m || '').trim();
    if (!s) continue;
    if (out.some((o) => exactMedDuplicate(o, s))) continue;
    out.push(s);
  }
  return out;
}

function medsFromAsk(askText) {
  const rawAsk = normalizeMedListLabels(String(askText || ''));
  const t = stripCommandSentences(rawAsk);
  const out = [];
  const add = (s0) => { const s = tidyLongMedName(cleanMedItem(s0)); if (s && !isBlankMedName(s) && !isFollowUpCommand(s0) && !isFollowUpCommand(s) && !INSTRUCTION_WORD_RE.test(s) && !isPlanOrCarrierName(s) && s.length > 2 && s.length < 60 && !isNonDrugAnswer(s) && !/\b[HR]\d{4}-\d{3}|\b(?:grid|table|columns?)\b/i.test(s) && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s); };
  // "Meds: a, b" / "Medications a, b" / "Medicamentos: a y b" / "Takes a, b" — colon optional
  // (Martin Wiesenthal, 2026-10-09: "…, Medications esomeprazole, rasuvostatin, …" read 0 meds).
  // A practice / person name is never read as a label: "Med Eye Associates" (Tony Cabrera, 2026-10-19: "…, Med Eye
  // Associates, Brian Dougherty, … Medications amlodipine" put five doctors in Meds and dropped the real list). Bare
  // singular "Med" / "Rx" / "Drug" with no colon followed by a capitalized word is part of a name.
  const labelRe = new RegExp(`(^|[^A-Za-z])(no\\s+)?\\b(${MED_LABEL})\\b(\\s*:\\s*|\\s+)([^\\n]+)`, 'gi');
  const hasRealLabel = new RegExp(`\\b${MED_LABEL}\\s*:|\\b(?:medications?|medicines?|medicamentos?|medicinas?)\\b`, 'i').test(t);
  const endRe = /\.\s+(?=[A-Z])|\.\s*$|\b(?:compare|suggest|give me|show me|doctors?|drs?|plans?)\s*[:\b]/i;
  let m;
  while ((m = labelRe.exec(t))) {
    const labelEnd = m.index + m[1].length + (m[2] || '').length + m[3].length;
    if (m[2]) { labelRe.lastIndex = labelEnd; continue; } // "no meds"
    const label = m[3];
    const colon = m[4].includes(':');
    if (!colon && isNamePrefixLabel(label, m[5], hasRealLabel)) { labelRe.lastIndex = labelEnd; continue; }
    // The list ends at the first sentence break ("… chlorthalidone. Suggest 2-3 plans").
    let list = m[5].split(endRe)[0];
    // One drug per line ("Medications amlodipine\nfolic acid\n…\nsimvastatin. Current plan is …", Tony Cabrera
    // 2026-10-19): the next lines belong to the list while each is a drug name, up to the sentence break.
    if (list === m[5] || list === m[5].replace(/[.\s]+$/, '')) {
      let at = m.index + m[0].length;
      while (at < t.length && t[at] === '\n') {
        const nl = t.indexOf('\n', at + 1);
        const line = t.slice(at + 1, nl < 0 ? t.length : nl);
        const head = line.split(endRe)[0];
        const item = head.replace(/[.\s]+$/, '').trim();
        if (!item || /:/.test(item) || !splitMedList(item).every((x) => looksLikeDrugItem(x) && !NOT_MED_RE.test(x))) break;
        list += `\n${item}`;
        at = nl < 0 ? t.length : nl;
        labelRe.lastIndex = at;
        if (head.length < line.length) break; // the sentence ended on this line
      }
    }
    const items = splitMedList(list).filter((x) => !looksLikePracticeOrPerson(x, colon));
    if (colon) {
      items.forEach(add);
      continue;
    }
    // No colon: only a real list of drug names counts ("Rx tiers are discarded" is not one).
    if (!items.length || !items.every(looksLikeDrugItem)) continue;
    if (items.length < 2 && !STRONG_LABEL_RE.test(label)) continue;
    items.forEach(add);
  }
  // A list under a header — the loaded workup writes "Medications (tiers shown …):" then one
  // "- Atorvastatin 20mg: H1036-054C Tier 1 …" bullet per med. The one-line pattern above saw
  // nothing after the colon, so a loaded client's meds were never priced (Victor, 2026-10-08).
  for (const m of t.matchAll(/^[^\n:]{0,40}?\b(?:meds?|medications?|rx|drugs?|medicamentos?)\b[^\n:]*:\s*\n((?:\s*[-•*][^\n]*(?:\n|$))+)/gim)) {
    for (const line of m[1].split('\n')) {
      if (!line.trim()) continue;
      const name = tidyLongMedName(cleanMedItem(line.replace(/^\s*[-•*]\s*/, '').split(/:\s/)[0]));
      if (name && name.length > 2 && name.length < 60 && !isPlanOrCarrierName(name) && !isNonDrugAnswer(name) && !out.some((o) => sameDrug(o, name))) out.push(name);
    }
  }
  // MedicarePro "Prescriptions (5)" paste: one "atorvastatin calcium TAB 10MG" line per drug (with
  // "30/Monthly", "Quotable", dates around it). Name + dosage form + strength → "Atorvastatin Calcium 10mg"
  // (Victor, 2026-10-08: none of his 5 meds were read).
  const FORM = '(?:TAB|TABS|TABLET|CAP|CAPS|CAPSULE|TBEC|TBDR|CPDR|CPEP|TB24|TB12|CP24|CP12|SOL|SOLN|SUSP|INJ|PEN|CREAM|OINT|GEL|PATCH|INH|AERO|SPR|SPRAY|DROPS?|LIQ|POWD|PACK)';
  const rxLine = new RegExp(`^\\s*([A-Za-z][A-Za-z\\- ]{2,40}?)\\s+${FORM}\\b[^\\d\\n]{0,20}(\\d+(?:\\.\\d+)?)\\s*(MG|MCG|G|ML|UNITS?|%)\\b`, 'gim');
  for (const m of t.matchAll(rxLine)) {
    const base = m[1].trim().toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
    const name = `${base.replace(/\bHcl\b/, 'HCl')} ${m[2]}${m[3].toLowerCase()}`;
    if (!isNonDrugAnswer(name) && !out.some((o) => sameDrug(o, name))) out.push(name);
  }
  // Nothing labeled: a plain list after the ZIP and the doctors. "no meds" is an empty list —
  // do not scrape leftover plan names or C-SNP hint words from the same paste.
  if (!out.length && !saidNoMeds(t)) {
    const zip = (t.match(/\b(\d{5})\b/) || [])[1] || '';
    unlabeledMeds(t, zip, []).forEach(add);
  }
  if (!saidNoMeds(t)) {
    for (const h of CSNP_HINTS) {
      const hit = t.match(h.re);
      if (hit && !out.some((o) => sameDrug(o, hit[0]))) out.push(hit[0]);
    }
  }
  // Loaded workup: every saved med stays unless she names it for removal ("remove Farxiga", "she stopped metformin") —
  // loadedWorkup.medRemovalsIn, read from her own lines only (not the saved-workup block).
  // "Remove X. Replace with Y" / "add Y" run through workupMedSet so a replace swaps in place and an add
  // always creates a row (Maritza Paredes / Yahoska, 2026-12-03).
  const LW = require('./loadedWorkup');
  if (/structured facts only/i.test(rawAsk)) {
    const own = rawAsk.split('\n').filter((l) => !/^\s*(?:-\s|LOADED CLIENT WORKUP|Client:|ZIP\/county:|Plans:|Doctors \(|Doctor NPIs|Medications \(|Current plan|Saved In\/Out)/.test(l)).join('\n');
    if (saidNoMeds(own)) return [];
    return collapseExactMedDuplicates(LW.workupMedSet(out, own));
  }
  return collapseExactMedDuplicates(LW.workupMedSet(out, rawAsk));
}

// ─── carriers the agent asks for by name ("show me Doctors, Solis, Devoted") ──

// Named Doctors Select product (H4140-023 DrSelect-SFL on the 2027 grid), not the whole Doctors
// HealthCare carrier. "Doctors Select" / "drs select" / "dr select" / "DrSelect" lock to that plan
// only — never also DrMax-Dade H4140-022 (Yahoska, 2026-12-01).
const DOCTORS_SELECT_RE = /\b(?:doctors?|drs?)\s*[- ]?select(?:[- ]sfl)?\b|\bdrselect(?:[- ]sfl)?\b/i;
function doctorsSelectAsked(text) {
  // Marketing name glued to a typed contract-PBP is that ID, not a Select-only lock
  // ("Keep the same 3 plans (… Doctors DrSelect-SFL H4140-023)").
  const t = String(text || '')
    .replace(/\b(?:doctors?\s+)?drselect(?:[- ]sfl)?\b[^.;\n]{0,32}\b[HR]\d{4}-\d{3}[A-Z]?\b/gi, ' ')
    .replace(/\b[HR]\d{4}-\d{3}[A-Z]?\b[^.;\n]{0,32}\b(?:doctors?\s+)?drselect(?:[- ]sfl)?\b/gi, ' ');
  return DOCTORS_SELECT_RE.test(t);
}
/** County's Doctors Select row (H4140-023 in Miami-Dade and Broward on the 2027 grid). */
function doctorsSelectPlanForCounty(county) {
  const rows = gridPlansForCounty(county || '');
  const hits = rows.filter((g) => {
    const id = String(g.planId || g.id || '').toUpperCase().slice(0, 9);
    if (id === 'H4140-023') return true;
    const nm = `${g.carrier || ''} ${g.planName || ''}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    return /\bdrselect\b/.test(nm) && /doctors|h4140/.test(`${nm} ${id}`);
  });
  const g = hits.find((x) => String(x.planId || x.id).toUpperCase().slice(0, 9) === 'H4140-023') || hits[0];
  if (!g) return null;
  const planId = String(g.planId || g.id).toUpperCase();
  const name = String(g.planName || '').trim() || planId;
  return { planId, name };
}

const CARRIER_WORDS = [
  // "Doctors Health" / "Doctors HealthCare" / "drmax" / "and doctors" = the whole carrier (both core
  // HMOs). Select nicknames are a named-plan lock, not this regex (Yahoska, 2026-12-01).
  ['Doctors HealthCare', /\bdoc?to?r?s?'?\s*(?:health\s*care|healthcare|health|hc|plans?)\b|\bdrmax\b|(?:[,&]|\band\b|\bwith\b)\s*doctors\b(?!\s*:)(?!\s+(?:i|are|is|who|names?|lists?|here|below))|\bdoctors\s*,\s*(?:solis|care\s*plus|uhc|humana|devoted|aetna|simply|wellcare)/i],
  ['Solis', /\bsol[iy]s\b/i],
  // "dvoted" / "devotd" / "devoed" (Gerry Cabrera, 2026-10-19: "add dvoted to the grid" added nothing).
  ['Devoted', /\b[cd]evoted\b|\bdevote\b|\bdvoted\b|\bdevot?e?d\b|\bdevoed\b|\bdeovted\b/i],
  // "Human Gold" / "Humanna" / "Humna" (Robin Forte, 2026-10-17: "Compare it to Doctors Health Plan and Human Gold" —
  // Humana was silently dropped). Bare "human" counts only when a Humana plan word follows.
  ['Humana', /\bhu+m+a+n+n?a\b|\bhumn?a\b|\bhum(?:an|na)n?a?\b(?=\s+(?:gold|choice|plans?|medicare|ppo|hmo|honor|healthy|dual|cash|value|full\s+access|ga\b|chronic|c-?snp))/i],
  ['Aetna', /\b(?:aetna|aentna|aeatna|atena|aetan|aetnna)\b/i],
  ['UnitedHealthcare', /\buhc\b|\bunited\s*health|\baarp\b|\bmedicaremax\b/i],
  ['Simply', /\bsimply\b/i],
  ['Wellcare', /\bwell\s*care\b/i],
  ['CarePlus', /\bcare\s*plus\b/i],
  ['Florida Blue', /\bflorida blue\b|\bfl blue\b|\bbluemedicare\b/i],
  ['HealthSun', /\bhealth\s*sun\b/i],
];
// "add doctors, devoted, and aetna to her plan comp" is a carrier ask too (Gail, 2026-10-08).
// "search her pcp in humana" is a carrier ask too — it fell back to the 4 plans named earlier and re-printed
// the whole grid instead of checking Humana (Paula Harris, 2026-10-13).
const REQUEST_VERBS = /\b(show|compare|instead|use|switch|swap|look at|look ?up|search|what about|how about|wants?|prefers?|only|give me|pull|run|check|try|those|these|add|include|plus|also|did you)\b/i;

// "HUMANA WONT WORK", "not Humana", "other than Humana", "instead of Humana" — a carrier
// she rules out. Words right after the carrier name, or right before it.
const REJECT_AFTER_RE = /^[^.!?\n]{0,25}?\b(?:won'?t|wont|will\s+not|doesn'?t|does\s+not|didn'?t|did\s+not|isn'?t|is\s+not|aren'?t|are\s+not|can'?t|cannot|not\s+going\s+to)\s+(?:\w+\s+)?(?:work|do|cut|be|cover|take|accept|help|fit|an?\s+option)\b|^\W*(?:is|are)?\s*(?:out|no\s+good|a\s+no|not\s+an?\s+option|off\s+the\s+table)\b/i;
const REJECT_BEFORE_RE = /\b(?:no|not|other\s+than|besides|except|excluding|exclude|leave\s+out|remove|instead\s+of|anything\s+but|skip|drop|forget|without|no\s+more|rather\s+than)\s+(?:the\s+|all\s+)?$/i;
const REMOVE_CLAUSE_RE = /\b(?:remove|drop|take out|delete|no more|get rid of|without|exclude|excluding)\s+(?:the\s+)?([^.;\n]+?)(?=\s+(?:from\b|and\s+(?:add|include|replace|swap|instead|keep|show|plus|with)\b)|,\s*(?:add|include|replace|swap|instead|keep|show|plus|with)\b|[.;\n]|$)/gi;

/** Carriers she rules out in ONE message ("YIKES, HUMANA WONT WORK THEN") → ['Humana']. */
function carriersRejected(message) {
  const t = String(message || '').replace(/\b(?:doctors?|drs?|providers?)\s*:[^\n]*/gi, ' ');
  const out = [];
  const add = (name) => { if (name && !out.includes(name)) out.push(name); };
  // "remove healthsun and humana from comparison": every carrier in the remove-clause, not only the one
  // sitting right after "remove". A single carrier + plan name ("remove Humana Gold Plus") stays a plan drop.
  for (const r of t.matchAll(REMOVE_CLAUSE_RE)) {
    const hits = CARRIER_WORDS.filter(([, re]) => re.test(r[1] || '')).map(([name]) => name);
    if (hits.length >= 2) hits.forEach(add);
  }
  for (const [name, re] of CARRIER_WORDS) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of t.matchAll(g)) {
      const start = m.index;
      const end = start + m[0].length;
      // "Drop MedicareMax H5420-001" / "remove Humana Gold Plus" / "drop DrMax" names ONE plan, not the
      // carrier: a plan drop, never "another carrier" (Maura, 2026-10-07 5:20 PM: UHC was excluded and
      // her current UHC plan H1045-001 left the table).
      const clauseAfter = t.slice(end).split(/[.;!?\n]/)[0].slice(0, 60);
      const afterId = (clauseAfter.match(/\b([HR]\d{4}-\d{3})/i) || [])[1];
      const afterPlan = afterId ? planRowById(String(afterId).toUpperCase()) : null;
      const afterIsSameCarrier = Boolean(afterPlan && carrierOfPlan(afterPlan) === name);
      if (/^(?:medicaremax|drmax|drselect)$/i.test(m[0].trim()) || afterIsSameCarrier
        || /^\s+(?:gold\s+plus|medicare\s+\w+|preferred|choice|select|complete|core|giveback|value|max|plus|care\s*\w*)\b/i.test(clauseAfter)) continue;
      if (REJECT_AFTER_RE.test(t.slice(end, end + 50)) || REJECT_BEFORE_RE.test(t.slice(Math.max(0, start - 25), start))) {
        add(name);
        break;
      }
    }
  }
  return out;
}

/**
 * Names in a carrier/plan list that match no carrier or named plan
 * ("Compare it to Doctors Health Plan and Xyz Care" -> ['Xyz Care']).
 * A named carrier or plan is never dropped silently: Max asks what she meant (Robin Forte, 2026-10-17;
 * Yahoska, 2026-12-01 — lowercase "xyz care" / "doctors select" must not vanish either).
 */
const LIST_LEAD_RE = /\b(?:compare|comparing|compared)\b[^.\n]*?\b(?:to|with|against|vs\.?|versus)\s+([^.;\n?!]+)|\b(?:show\s+me|add|include|what\s+about|how\s+about|also\s+check|check|search|look\s*up|look\s+at)\s+([^.;\n?!]+)/i;
const NOT_A_CARRIER_RE = /^(?:it|her|his|them|that|this|the|a|an|plans?|current|other|others|another|same|doctors?|pcp|providers?|meds?|drugs?|both|all|one|ones|best|top|\d+|her\s+(?:current\s+)?plan|his\s+(?:current\s+)?plan|the\s+(?:current\s+)?plan|current\s+plan|ppos?|hmos?|d-?snps?|c-?snps?|gold|plus|zip|county|miami|broward|dade|miami-?dade|network|in\s+network|cheaper|better|more|options?|something|anything|everything|someone|whatever|somewhere|heart|diabetes|chronic|advantage|complete|giveback|healthy|living|preferred|choice|honor|value|max|copays?|premiums?|benefits?|deductibles?|costs?|coverage|formulary|moop|otc|dental|vision|hearing)$/i;
function carriersUnresolved(message) {
  const t = String(message || '').replace(/\b(?:doctors?|drs?|providers?)\s*:[^\n]*/gi, ' ');
  const m = t.match(LIST_LEAD_RE);
  if (!m) return [];
  // "what about the copays / benefits" is not a carrier list.
  if (/\b(?:copays?|premiums?|benefits?|deductibles?|costs?|coverage|formulary|moop)\b/i.test(m[1] || m[2] || '')
    && !/\b[HR]\d{4}-\d{3}/i.test(m[1] || m[2] || '')) return [];
  // Strip the marketing name sitting on a typed ID ("Humana Gold Plus Diabetes & Heart H1036-121")
  // so leftover words like "Heart" are never treated as an unrecognized carrier.
  const list = (m[1] || m[2] || '')
    .replace(/(?:[A-Za-z][A-Za-z0-9'’.+-]*\s+|[&+/]\s*){0,10}\b[HR]\d{4}-\d{3}[A-Z]?\b/gi, ' ')
    .replace(/\b[HR]\d{4}-\d{3}[A-Z]?\b/gi, ' ');
  const out = [];
  for (const raw of list.split(/,|\band\b|&|\bor\b|\/|\bon\b|\bin\b/i)) {
    let part = raw.replace(/\b(?:plans?|options?|too|also|instead|please|pls|for\s+her|for\s+him)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    part = part.replace(/^(?:on|in|with|for|to|the|her|his|their|a|an)\s+/i, '').trim();
    if (!part || part.length < 3 || NOT_A_CARRIER_RE.test(part)) continue;
    if (DOCTORS_SELECT_RE.test(part)) continue;
    // A doctor reference ("her doctor", "Dr. Glinos"), not a carrier/plan nickname.
    if (/^(?:doctors?|pcp|providers?)$/i.test(part)) continue;
    if (/\b(?:dr|dra|doctora?)\.?\s+[A-Za-z]/i.test(part)) continue;
    if (/\b(?:results?|table|grid|export|excel|pdf|meds?|drugs?|npi|zip)\b|'s\b|\d/i.test(part)) continue;
    if (CARRIER_WORDS.some(([, re]) => re.test(part) || re.test(`${part} plan`))) continue;
    if (!/[A-Za-z]{3,}/.test(part) || part.split(' ').length > 4) continue;
    // "Check Toujeo" after a drug question is the drug, never an unmatched carrier
    // (Yahoska / Mr. Paredes, 2026-12-03). Recognized carriers already continued above.
    const checkLead = /\b(?:check|re-?check|look\s*up|search)\s+/i.test(m[0] || '');
    if (checkLead && !/\s/.test(part) && !/\b(?:care|health|plan|select|gold|plus)\b/i.test(part)) continue;
    try {
      const D = require('./drugNames');
      const base = typeof D.drugNameBase === 'function' ? D.drugNameBase(part) : '';
      if (base && (D.AGENT_MED_SPELLINGS || {})[base]) continue;
      if (/^(?:toujeo|troujeo|lantus|basaglar|tresiba|eliquis|metoprolol|diltiazem|losartan|insulin|glargine|mounjaro|ozempic|jardiance|farxiga|metformin|humalog|novolog)\b/i.test(base || part)) continue;
    } catch (_) { /* drugNames is lazy; a cycle here must not drop a real carrier */ }
    out.push(part);
  }
  return out;
}

/** "check on another plan", "a different carrier", "something else" — she wants other carriers' plans. */
const OTHER_CARRIER_RE = /\b(?:an)?other\s+(?:plans?|carriers?|compan(?:y|ies)|insurances?|insurers?|options?|networks?)\b|\bdifferent\s+(?:plans?|carriers?|compan(?:y|ies)|insurances?|insurers?|options?|networks?)\b|\bsomething\s+else\b|\bsomewhere\s+else\b/i;
function wantsOtherCarrier(message) {
  const t = String(message || '').replace(/\b(?:doctors?|drs?|providers?)\s*:[^\n]*/gi, ' ');
  if (isExclusivePlanSet(t) || /\bno other plans\b|\bning[uú]n\s+otro\s+plan\b/i.test(t)) return false;
  return OTHER_CARRIER_RE.test(t);
}

/**
 * Carriers the agent asked to see, from ONE message ("lets instead of these plans
 * show me doctors health, solis, devoted"). [] when the message is not a carrier ask.
 * Doctor lists ("Doctors: …") and pasted plan names with IDs are not carrier asks.
 */
function carriersRequested(message) {
  if (isExclusivePlanSet(message) && (String(message || '').match(/\b[HR]\d{4}-\d{3}/gi) || []).length >= 1) return [];
  const t = String(message || '')
    .replace(/\b(?:doctors?|drs?|providers?)\s*:[^\n]*/gi, ' ')
    // "she is with UHC" says where a doctor / the client is, it is not a carrier ask.
    .replace(/\b(?:she|he|they)(?:'s|\s+is|\s+are)?\s+(?:with|on|takes?|accepts?)\s+[A-Za-z]+/gi, ' ')
    // "Current plan H1045-005 UHC Preferred MA FL-0002" names her client's plan, it is not a carrier ask.
    // No commas inside: "Current plan H1045-005 UHC Preferred" is her client's plan, but
    // "compare his current plan with Humana, HealthSun and Doctors" is a carrier ask (2026-10-07).
    .replace(/\b(?:current(?:ly)?|has|is on|on)\s+(?:plan\s*)?(?:is\s*)?:?\s*[^.;,\n]*\b[HR]\d{4}-\d{3}[A-Z]?\b[^.;,\n]*/gi, ' ')
    // A carrier word glued to a plan name ("Humana Gold Plus H1036-065C") is not an ask, but one
    // in a list ("Humana, HealthSun and Doctors (DrSelect H4140-023)") is — so stop at and/with/&.
    .replace(/(?:(?!\band\b|\bwith\b|&)[^,;.\n]){0,70}\b[HR]\d{4}-\d{3}[A-Z]?\b[^,;.\n]{0,60}/gi, ' ');
  const doctorsPlanAsk = /\b(?:drmax|drselect|drs?\s*select|doctors?\s+(?:hcp|healthcare|health\s*care|select)|doctors?\s+plan)\b/i.test(t)
    && !/\b(?:remove|drop|delete|without|exclude|take off)\b/i.test(t);
  if (!REQUEST_VERBS.test(t) && !doctorsPlanAsk) return [];
  // "HUMANA WONT WORK THEN. check on another plan" rules Humana out — it is not a Humana ask.
  const rejected = carriersRejected(message);
  return CARRIER_WORDS.filter(([name, re]) => re.test(t) && !rejected.includes(name)).map(([name]) => name);
}

/**
 * Carrier words still in the message after plan-ID phrases are stripped.
 * Used so "compare H5420-001, H4140-022, and Devoted" keeps Devoted: the IDs stay,
 * and Max asks "Which Devoted plan?" instead of dropping the carrier or inventing an ID.
 */
function extraCarriersBesideIds(message) {
  const t = String(message || '')
    .replace(/\b(?:doctors?|drs?|providers?)\s*:[^\n]*/gi, ' ')
    .replace(/(?:(?!\band\b|\bwith\b|&)[^,;.\n]){0,70}\b[HR]\d{4}-\d{3}[A-Z]?\b[^,;.\n]{0,60}/gi, ' ');
  return CARRIER_WORDS.filter(([, re]) => re.test(t)).map(([name]) => name);
}

/** Same carrier names the plan code uses (carrierKey in doctorPlanNarrow). */
function carrierOfPlan(planLike) {
  const p = planLike || {};
  const t = `${p.carrier || ''} ${p.planName || p.name || ''}`;
  for (const [name, re] of CARRIER_WORDS) if (re.test(t)) return name;
  if (/\bdoctors\b/i.test(t)) return 'Doctors HealthCare';
  return '';
}

// ─── money helpers (only exact grid / lookup dollars; ranges and blanks stay unknown) ─

function exactDollars(v) {
  const s = String(v == null ? '' : v).trim();
  const m = s.match(/^\$\s*(\d+(?:\.\d+)?)(?:\s*\(.*\))?$/);
  return m ? Number(m[1]) : null;
}

/**
 * Meds already in the thread (loaded workup, pasted list, earlier answer) → a short system note so the model
 * never asks for them again or says the workup has none (Paula Harris, 2026-10-08: "i gave them to you already").
 */
function knownMedsNote(messages) {
  try {
    const { comparisonAskText } = require('./doctorPlanNarrow');
    const { conversationAskText } = require('./planYear');
    const msgs = Array.isArray(messages) ? messages : [];
    const meds = medsFromAsk(comparisonAskText(msgs, conversationAskText(msgs)));
    if (!meds.length) return '';
    return `\nMEDS ALREADY ON FILE FOR THIS CLIENT (from the loaded workup or her messages): ${meds.join('; ')}. Never ask her for medications and never say the workup has none — price these with lookup_formulary against the plans in the table.`;
  } catch (_) {
    return '';
  }
}

module.exports = {
  tidyLongMedName,
  csnpRunAsk,
  dsnpRunAsk,
  conditionsIn,
  NOT_LISTED_CELL,
  COMPARISON_TABLE_RULES,
  UNCHECKED,
  NOT_CONFIRMED_CELL,
  WELLCARE_DIR_NOTE,
  WELLCARE_CELL,
  TIMED_OUT_CELL,
  TIMED_OUT_LEGEND,
  UNKNOWN_LEGEND,
  LEGEND,
  COMPACT_LEGEND,
  MEDS_LEGEND,
  MEDS_LEGEND_WITH_QL,
  QL_OFFER,
  SHOW_QL_LINE,
  quantityLimitsChoice,
  MEDS_FAILED_BANNER,
  MEDS_UNREADABLE,
  IN_STAR_LEGEND,
  RANK_ORDER,
  POSSIBLE_CSNP,
  loadGrid,
  setGridForTests,
  countyForZip,
  countyFromAsk,
  COUNTY_QUESTION,
  countiesForPlanId,
  isCountySpecificPlan,
  needsCountyAsk,
  gridPlansForCounty,
  snpKind,
  networkType,
  levelsIn,
  eligibilityFromAsk,
  currentPlanIsCsnp,
  currentPlanIdsFromAsk,
  hasPartBGiveback,
  planEligibility,
  csnpHintsFromMeds,
  medsFromAsk,
  exactMedDuplicate,
  collapseExactMedDuplicates,
  isBlankMedName,
  isFollowUpCommand,
  stripCommandSentences,
  isMedListLabel,
  normalizeMedListLabels,
  dropDoctorNamesFromMeds,
  INSTRUCTION_WORD_RE,
  looksLikePracticeOrPerson,
  PRACTICE_WORD_RE,
  unlabeledMeds,
  splitMedList,
  stripListConnectors,
  isExclusivePlanSet,
  isSelectedPlanCheck,
  knownMedsNote,
  isNonDrugAnswer,
  sameDrug,
  exactDollars,
  CARRIER_WORDS,
  DOCTORS_SELECT_RE,
  doctorsSelectAsked,
  doctorsSelectPlanForCounty,
  carriersRequested,
  extraCarriersBesideIds,
  carriersUnresolved,
  isOtcSupplement,
  impliesCompareToCurrentPlan,
  cleanMedItem,
  carriersRejected,
  wantsOtherCarrier,
  carrierOfPlan,
  isPlanOrCarrierName,
  saidNoMeds,
};
