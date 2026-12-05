// services/doctorPlanNarrow.js — turn a multi-doctor network check into a short
// answer: one line per doctor, a doctor × plan coverage count, and the 2–3
// narrowing questions Max still needs before naming 2–3 plans.
//
// Counts are objective ("6 of 8 doctors in network"), not a ranking (TPMO).
// A plan only counts as Out for a doctor when that carrier's guest directory
// (UHC / Humana) finished and listed the plan as out-of-network. Everything
// else that is not In is "not confirmed".

// Doctor names: one normalizer for the grid, the lookups and the exports.
const DN = require('../artifacts/doctor-name.js');
const PLAN_NAME = require('../artifacts/plan-name.js');
const { plainWords, cleanName, titleCase, sameDoctorName, ROLE_WORDS_RE } = DN;
// Loaded-workup set rules (plans / doctors / meds) live in one module.
const LW = require('./loadedWorkup');
const D = require('./drugNames');
const { workupFacts, workupCarrierEditSet, WORKUP_LINE_RE, KEEP_EXACT_RE, PLAN_EDIT_VERB_RE, isPlanEditLine, PLAN_START, NEW_SET_VERB_RE, ONLY_PLANS_RE, REMOVE_RE, respelledDoctors, looseSameDoctor, fuzzySameDoctor, cleanAskedDoctorName, DOCTOR_REMOVE_RE, doctorRemovalClauses, NAME_TAIL_RE, SPECIALTY_RE, rawWords, doctorCoreWords, specialtyWords, removedByClauses, sameCoreDoctor, RESOLVED_DOCTOR, dedupeDoctorRows, DUPLICATE_Q_RE, duplicateQuestions, confirmedDuplicateRemovals } = LW;
const NS = require('./networkStatus');

const PLAN_ID_RE = /\(([HR]\d{4}-\d{3}[A-Z]?)\)\s*$/i;

function planIdOf(label) {
  const m = String(label || '').match(PLAN_ID_RE);
  return m ? m[1].toUpperCase() : null;
}

function planNameOf(label) {
  return String(label || '').replace(PLAN_ID_RE, '').trim();
}

function planTypeOf(label) {
  const t = String(label || '');
  if (/d-?snp|\bdual\b/i.test(t)) return 'dsnp';
  if (/\bppo\b/i.test(t)) return 'ppo';
  return 'hmo';
}

function carrierOf(label) {
  const t = String(label || '');
  if (/humana/i.test(t)) return 'Humana';
  if (/\buhc\b|aarp|unitedhealthcare/i.test(t)) return 'UnitedHealthcare';
  if (/aetna/i.test(t)) return 'Aetna';
  if (/simply/i.test(t)) return 'Simply';
  if (/doctors/i.test(t)) return 'Doctors HealthCare';
  if (/wellcare/i.test(t)) return 'Wellcare';
  if (/careplus/i.test(t)) return 'CarePlus';
  if (/devoted/i.test(t)) return 'Devoted';
  if (/solis/i.test(t)) return 'Solis';
  return '';
}

function shortDoctor(d) {
  const raw = String((d && (d.requestedName || d.doctorName)) || '').trim();
  return cleanAskedDoctorName(raw) || raw;
}

/**
 * What the agent already told Max: no Medicaid → no D-SNP; "skip H…" and the
 * terminating plan are never candidates; "PPO only" / "HMO only" narrows type.
 */
/** "other plans comparable to what she has", "something better", "alternatives", "what else" — shop around from her current plan. */
// A ranking ask over the whole county ("plans that cover the most of her doctors", "top 3", "rank").
// "all Dade Core plans", "every core plan in Broward", "core plans in Miami-Dade".
const CORE_ALL_RE = /\b(?:all|every|each)\s+(?:the\s+|of\s+the\s+)?(?:(?:miami[-\s]?)?dade\s+|broward\s+)?core\s+plans?\b|\bcore\s+plans?\s+(?:in|for|across)\s+(?:miami[-\s]?)?(?:dade|broward)\b/i;
const FIND_ALL_PLANS_RE = /\bfind\s+all\s+plans\b|\ball\s+plans\s+(?:which|that|who)\s+(?:include|cover|accept|have|take)\b|\bwhich\s+plans\s+(?:include|cover|accept|have|take)\b|\b(?:find|show|list|search)\s+(?:all\s+|every\s+)?(?:the\s+)?plans?\s+(?:which|that|who)\s+(?:include|cover|accept|have|take)\b/i;
const CORE_ALL_LINE = 'Core plans: every regular (non-SNP) plan on the county grid, every carrier.';
/** Max offered to search other 2027 plans where a must-keep doctor is in network. */

/** NPI taxonomy "Unknown" falls back to the specialty from the intake / request (Michele Taubman, vascular surgeon). */
function displaySpecialty(d, fallback) {
  const npi = String((d && (d.specialty || d.taxonomy || d.taxonomyDescription)) || '').trim();
  const intake = String(fallback || (d && (d.requestedSpecialty || d.intakeSpecialty || d.askedSpecialty)) || '').trim();
  if (npi && !/^unknown$/i.test(npi)) return npi;
  return intake || '';
}

function inNetworkSearchOfferText(text) {
  const t = String(text || '');
  return /search other 2027 plans where[\s\S]{0,80}?\b(?:are|is)\s+in network/i.test(t)
    || /I can search other 2027 plans/i.test(t)
    || /look at those other\s+(?:carriers?'?\s+)?(?:[\w-]+\s+)*plans/i.test(t);
}
/** A yes (or "yes pls search Dr X") to Max's own in-network search offer. */
function acceptedInNetworkSearchOffer(msgs, lastUserAt) {
  const list = Array.isArray(msgs) ? msgs : [];
  const i = lastUserAt != null && lastUserAt >= 0 ? lastUserAt : list.map((m) => m && m.role).lastIndexOf('user');
  if (i < 0) return false;
  const latest = messageText(list[i]).trim();
  if (!/^(?:yes|yeah|yep|yup|sure|ok|okay|please|pls|si|sí)\b/i.test(latest) && !/\byes\b[\s\S]{0,80}\b(?:search|run)\b/i.test(latest)) return false;
  const prev = [...list.slice(0, i)].reverse().find((m) => m && m.role === 'assistant');
  return Boolean(prev && inNetworkSearchOfferText(messageText(prev)));
}
function declinedInNetworkSearchOffer(msgs, lastUserAt) {
  const list = Array.isArray(msgs) ? msgs : [];
  const i = lastUserAt != null && lastUserAt >= 0 ? lastUserAt : list.map((m) => m && m.role).lastIndexOf('user');
  if (i < 0) return false;
  const latest = messageText(list[i]).trim();
  if (!/^(?:no|nope|nah|no thanks|no thank you|don't|do not|skip|pass)\b/i.test(latest)) return false;
  const prev = [...list.slice(0, i)].reverse().find((m) => m && m.role === 'assistant');
  return Boolean(prev && inNetworkSearchOfferText(messageText(prev)));
}
/** Already offered, accepted, or declined in this thread — do not ask again. */
function inNetworkSearchOfferConsumed(msgs) {
  const list = Array.isArray(msgs) ? msgs : [];
  if (list.some((m) => m && m.role === 'assistant' && inNetworkSearchOfferText(messageText(m)))) return true;
  if (acceptedInNetworkSearchOffer(list)) return true;
  if (declinedInNetworkSearchOffer(list)) return true;
  return false;
}
const RANK_ASK_RE = /\bcover(?:s|ing)?\s+(?:the\s+)?most\b|\bmost\s+of\s+(?:her|his|their|the)\s+(?:\d+\s+)?doctors\b|\btop\s+\d\b|\brank(?:ed|ing)?\b|\bbest\s+plans?\s+for\s+(?:her|his)\s+doctors\b/i;
const WANTS_ALTERNATIVES_RE = /\b(?:something|anything|options?|plans?)\s+(?:that(?:'s| is)\s+)?better\b|\bbetter\s+(?:options?|plans?|fit|deal)\b|\b(?:any\s+)?other\s+(?:options?|plans?)\b|\balternatives?\b|\bwhat\s+else\b|\bsee\s+what\s+else\b|\bshop(?:ping)?\s+around\b|\bsomething\s+else\b|\b(?:comparable|similar)\s+(?:to|plans?|options?)\b|\bplans?\s+(?:comparable|similar)\b|\banother\s+(?:\w+\s+){0,3}(?:option|plan)s?\b|\bgiveback\s+options?\b|\blooking\s+for\s+(?:another|other|a\s+different)|\b(?:suggest|recommend|find)\s+(?:(?:me|her|him|us|some|a few|better|other)\s+)*(?:plans?|options?)\b|\bfind\s+better\b/i;

function askConstraints(askText) {
  const t = String(askText || '');
  const noMedicaid = /\b(no|not on|without|sin|doesn'?t have|don'?t have)\s+(medicaid|msp|dual|qmb|slmb)\b|\bnot dual\b|\bmedicaid:?\s*no\b/i.test(t);
  const hasMedicaid = !noMedicaid && /\b(full medicaid|has medicaid|have medicaid|dual eligible|full dual|qmb|slmb|\bmsp only)\b/i.test(t);
  const skip = new Set();
  for (const m of t.matchAll(/\b(?:skip|exclude|not|no|drop|remove|without)\s+([HR]\d{4}-\d{3}[A-Z]?)/gi)) skip.add(m[1].toUpperCase());
  for (const m of t.matchAll(/([HR]\d{4}-\d{3}[A-Z]?)[^.\n]{0,40}?\b(terminating|ending|going away|non-?commissionable)/gi)) skip.add(m[1].toUpperCase());
  // comparisonAskText writes the plan type of her NEWEST message only ("Plan type: PPO only." / "HMO only." / "any." /
  // "default."): a PPO ask never sticks to the next HMO ask (Robert and Andrea, 2026-10-19). Without that line (one
  // message read on its own) the message's own words decide.
  const line = (t.match(/^Plan type: (PPO only|HMO only|any|default)\.$/m) || [])[1];
  const type = line ? { 'PPO only': 'ppo', 'HMO only': 'hmo', any: 'any', default: '' }[line] : planTypeIn(t);
  const onlyPpo = type === 'ppo';
  // HMO is the default: PPOs stay out unless she says PPO (Yahoska 2026-10-07: "lets not include ppos unless we specify").
  const onlyHmo = type === 'hmo' || type === '';
  return { noMedicaid, hasMedicaid, skip, onlyPpo, onlyHmo };
}

// Plan-type words, any case, with or without the "s": HMO, hmos, PPOs, PPO's.
const TYPE_WORD_RE = /\b(hmo|ppo)(?:'?s)?\b/gi;
// "only PPOs", "PPO only", "just the PPOs", "show me the PPOs", "all PPOs", "compare all HMOs", "top 5 PPOs",
// "rank the PPO plans", "she needs a PPO": she wants that plan type and nothing else.
const TYPE_ONLY_RE = (w) => new RegExp(
  `\\b(?:only|just|all|every|show|list|see|compare|rank|ranked|ranking|top\\s+\\d|run|check|search|find|give|pull|look\\s+at|what\\s+about|how\\s+about|need|needs|wants?|must\\s+be|prefers?)\\b[^.?!\\n]{0,30}?\\b${w}(?:'?s)?\\b`
  + `|\\b${w}(?:'?s)?\\s*(?:only|plans?|options?)\\b|^\\s*(?:the\\s+)?${w}(?:'?s)?\\s*[.?!]*\\s*$`, 'i');

/**
 * The plan type ONE message asks for: 'ppo' / 'hmo' (that type only), 'any' (both types welcome: "either is fine",
 * "HMO or PPO", a PPO plan she named), '' (nothing said — HMO default).
 */
function planTypeIn(text) {
  const t = String(text || '');
  if (!t.trim() || isWorkupMessage(t)) return '';
  if (/\bany network\b|\beither(?:\s+one)?\s+is\s+fine\b|\b(?:hmo|ppo)s?\s+or\s+(?:a\s+)?(?:hmo|ppo)s?\b/i.test(t)) return 'any';
  const types = new Set([...t.matchAll(TYPE_WORD_RE)].map((m) => m[1].toLowerCase()));
  if (!types.size) return '';
  if (types.size > 1) return 'any';
  const type = [...types][0];
  const other = type === 'ppo' ? 'hmo' : 'ppo';
  // "no PPOs" / "not an HMO": the other type only.
  if (new RegExp(`\\b(?:no|not|without|exclude|excluding|except|skip)\\s+(?:the\\s+|any\\s+|an?\\s+)?${type}(?:'?s)?\\b`, 'i').test(t)) return other;
  // A plan ID she typed is a named-plan ask: its type never narrows anything.
  if (/\b[HR]\d{4}-\d{3}/i.test(t)) return type === 'ppo' ? 'any' : '';
  if (TYPE_ONLY_RE(type).test(t)) return type;
  // A PPO named some other way ("HUMANA PPO Humana Choice H7617-107"): PPOs may be columns, HMOs too.
  return type === 'ppo' ? 'any' : '';
}

/**
 * A plan-TYPE ask with no carrier and no plan ID ("only PPOs", "show me the PPOs", "compare all HMOs", "top 5 PPOs"):
 * rank every plan of that type in her county on her doctors and meds. { type, top } or null.
 */
function planTypeAsk(text) {
  const t = String(text || '');
  if (!t.trim() || isWorkupMessage(t) || /\b[HR]\d{4}-\d{3}/i.test(t)) return null;
  const type = planTypeIn(t);
  if (type !== 'ppo' && type !== 'hmo') return null;
  // "show me humana ppos" / "aetna hmo": a carrier's plans of that type (planTypeSetFromAsk / the carrier ask).
  if (R.carriersRequested(t).length || R.carriersUnresolved(t).length) return null;
  // Her answer to Max's numbered questions ("1. no 2. ppo") is read with those questions (statementsFor).
  if (Object.keys(numberedAnswers(t)).length >= 2) return null;
  const top = Number((t.match(/\btop\s+(\d)\b/i) || [])[1]) || 5;
  return { type, top: Math.max(1, Math.min(5, top)) };
}

/** "Plan type: …" line for the ask text: her newest message only (a Max question she answered in it counts). */
function planTypeLine(msgs) {
  // A doctor-match answer keeps the plan type of the ask it answers ("only PPOs", then "Yekutiel Sandman, David Taub").
  const lastUserAt = rankAskAt(msgs);
  if (lastUserAt < 0) return 'Plan type: default.';
  const latest = messageText(msgs[lastUserAt]);
  let type = planTypeIn(latest);
  const prev = msgs.slice(0, lastUserAt).reverse().find((m) => m && m.role === 'assistant');
  if (prev) {
    const qs = askedQuestions(messageText(prev));
    const answers = numberedAnswers(latest);
    qs.forEach((q, k) => {
      if (!q || !answers[k] || !/HMO OK|PPO/i.test(q)) return;
      const st = statementsFor(q, answers[k])[0] || '';
      type = /Needs a PPO/.test(st) ? 'ppo' : /either|both|any/i.test(answers[k]) ? 'any' : 'hmo';
    });
  }
  return planTypeLineFor(type);
}

/** The "Plan type: …" line askConstraints reads, for one plan type ('ppo' / 'hmo' / 'any' / ''). */
function planTypeLineFor(type) {
  return `Plan type: ${{ ppo: 'PPO only', hmo: 'HMO only', any: 'any' }[type] || 'default'}.`;
}

/**
 * The ask-text lines of a plan-type ask ("only PPOs", "compare all HMOs"), the same for the chat (comparisonAskText)
 * and the compare card (compareJobs.askTextFor): selectComparison ranks every plan of that type in her county, her
 * current plan pinned first unless it is the other type (then left out, said in one line), plans she named pinned
 * after it, each plan its own column (no folding of same-network twins), SNPs out unless eligibility is confirmed.
 * typeAsk = { type, top } from planTypeAsk. Returns { current, lines }: the "Her current plan" line (chat puts it
 * first, and only when no other line already says it) and the rest, in order.
 */
function planTypeAskLines(typeAsk, { current = [], include = [], excluded = [], zip = '' } = {}) {
  const lines = [];
  if (excluded.length) lines.push(`Carriers excluded: ${excluded.join(', ')}.`);
  lines.push('Rank all eligible plans.');
  lines.push(`Plan-type ask: ${typeAsk.type.toUpperCase()}s only.`);
  lines.push(`Top ${typeAsk.top}.`);
  if (include.length) lines.push(`Include plans: ${include.join(', ')}.`);
  if (zip) lines.push(`ZIP ${zip}.`);
  return { current: current.length ? `Her current plan: ${current.join(', ')}.` : '', lines };
}

/**
 * The plan-type ask in a free-form paste (the compare card's text box, or a plan-type control's value: "PPO",
 * "only PPOs", "HMOs"): every sentence / line is read with planTypeAsk — the same reader as a chat message — and
 * the last one that asks for a type wins. A sentence with a plan ID ("current plan UHC H5420-001") or a carrier
 * ("show me humana ppos") is not a type ask, exactly as in chat. { type, top } or null.
 */
function textPlanTypeAsk(text) {
  const t = String(text || '');
  if (!t.trim() || isWorkupMessage(t)) return null;
  let found = null;
  for (const seg of t.split(/\n+|(?<!\b(?:Dr|Dra|Mr|Mrs|Ms|St|Jr|Sr|[A-Z]))[.!?;]+(?=\s|$)/)) {
    const a = planTypeAsk(seg.trim());
    if (a) found = a;
  }
  return found;
}

// ─── her pick from the "No exact match" candidates ──────────────────────────────────────────────────────────────
// Max's question lists, per doctor she typed, the closest real providers the NPI registry found:
//   • "Daid Taub" — closest: David Andrew Taub, MD (Urology, Boca Raton, NPI 1891804696); Harvey Carl Taub, MD (…)
// Her reply names one ("Yekutiel Sandman and David Andrew Taub", "Daid Taub = David Andrew Taub", "yes" when each
// doctor has one candidate): that candidate — name and NPI — replaces the doctor she typed, and is checked on every
// plan in the table (Robert and Andrea, 2026-10-19: "Yekutil Sandman" / "Daid Taub" on an "only PPOs" table).
const editDistance = (x, y) => {
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let a = 1; a <= x.length; a += 1) { const cur = [a]; for (let b = 1; b <= y.length; b += 1) cur[b] = Math.min(row[b] + 1, cur[b - 1] + 1, row[b - 1] + (x[a - 1] === y[b - 1] ? 0 : 1)); row = cur; }
  return row[y.length];
};
const CRED_RE = /,?\s*\b(?:MD|M\.D\.|DO|D\.O\.|DDS|DMD|D\.M\.D\.|DPM|OD|ARNP|APRN|NP|PA(?:-C)?|P\.A\.|PhD)(?![\w-])\.?/gi;

function parseListedCandidate(part) {
  const t = String(part || '').replace(/\?\s*$/, '').replace(/^[\s,]+|[\s,]+$/g, '').trim();
  if (!t) return null;
  const c = t.match(/^\s*([^(]+?)\s*(?:\(([^)]*)\))?\s*$/);
  if (!c) return null;
  const rawName = c[1].replace(/^[\s,]+|[\s,]+$/g, '').trim();
  if (!rawName) return null;
  const infoTail = String(c[2] || '').trim();
  const npi = (infoTail.match(/\bNPI\s*(\d{10})\b/) || rawName.match(/\b(\d{10})\b/) || [])[1] || '';
  const name = rawName.replace(CRED_RE, '').replace(/\b\d{10}\b/g, '').replace(/[\s,]+$/g, '').trim();
  if (plainWords(name).length < 2) return null;
  return { name, npi, info: `${rawName}${infoTail ? ` ${infoTail}` : ''}`.trim() };
}

/** "Jose Miguel Torres, MD (…) or Jose Luis Torres, MD (…)" — split on or / ; outside parentheses. */
function splitCandidateList(s) {
  const parts = [];
  let buf = '';
  let depth = 0;
  for (const ch of String(s || '')) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    buf += ch;
    if (depth !== 0) continue;
    if (/\s+or\s+$/i.test(buf) || /;\s*$/.test(buf)) {
      const cut = buf.replace(/\s+or\s+$/i, '').replace(/;\s*$/, '');
      if (cut.trim()) parts.push(cut.trim());
      buf = '';
    }
  }
  if (buf.trim()) parts.push(buf.replace(/\?\s*$/, '').trim());
  return parts.filter(Boolean);
}

/**
 * Max's question lists, per doctor she typed, the closest real providers:
 *   • "Jose Torres" — more than one provider with this name: Jose Miguel Torres, MD (…, NPI …); …
 *   1. Which Jose Torres is it? Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines) or Jose Luis Torres, MD (…)
 * The Which-form may omit NPIs; fillCandidateNpis copies them from an earlier "No exact match" line.
 */
function doctorMatchCandidates(questionText) {
  const out = [];
  const seen = new Set();
  const add = (asked, candidates) => {
    const key = plainWords(asked).join(' ');
    if (!key || !candidates.length || seen.has(key)) return;
    seen.add(key);
    out.push({ asked: String(asked).trim(), candidates });
  };
  for (const m of String(questionText || '').matchAll(/^\s*[•*-]\s*["“]([^"”]+)["”]\s*[—–-]\s*(?:closest:|did you mean|more than one provider with this name:)\s*(.+)$/gim)) {
    const cands = [];
    for (const part of splitCandidateList(m[2])) {
      const c = parseListedCandidate(part);
      if (c) cands.push(c);
    }
    add(m[1].trim(), cands);
  }
  // Model follow-up: "Which Jose Torres is it? A or B?" (with or without a leading "1.").
  for (const m of String(questionText || '').matchAll(/(?:^|\n)\s*(?:\d+[.)]\s*)?Which\s+((?:dr|dra|doctor|doctora)\.?\s+)?([A-Za-zÀ-ÿ'’.\-]+(?:\s+[A-Za-zÀ-ÿ'’.\-]+){0,4}?)\s+is it\s*[?:]\s*([^\n]+)/gi)) {
    const asked = String(m[2] || '').trim();
    if (/^(?:one|doctor|provider|it|which)$/i.test(asked)) continue;
    const cands = [];
    for (const part of splitCandidateList(m[3])) {
      const c = parseListedCandidate(part);
      if (c) cands.push(c);
    }
    add(asked, cands);
  }
  return out;
}

function namesLookLikeCandidate(a, b) {
  const aw = plainWords(a);
  const bw = plainWords(b);
  if (aw.length < 2 || bw.length < 2) return false;
  if (aw.join(' ') === bw.join(' ')) return true;
  return aw.every((w) => bw.includes(w) || (w.length > 3 && bw.some((x) => editDistance(x, w) <= 1)))
    || bw.every((w) => aw.includes(w) || (w.length > 3 && aw.some((x) => editDistance(x, w) <= 1)));
}

/** Copy NPIs onto Which-form candidates from an earlier "No exact match" line (or any "Name … NPI ##########"). */
function npiMentionedForName(name, text) {
  const nw = plainWords(name);
  if (nw.length < 2) return '';
  const hits = [];
  for (const m of String(text || '').matchAll(/([A-Za-zÀ-ÿ'’.\-]+(?:\s+[A-Za-zÀ-ÿ'’.\-]+){1,5})[^.\n]{0,120}?\bNPI\s*(\d{10})\b/gi)) {
    const candName = m[1].replace(CRED_RE, '').trim();
    if (namesLookLikeCandidate(name, candName)) hits.push(m[2]);
  }
  const uniq = [...new Set(hits)];
  return uniq.length === 1 ? uniq[0] : '';
}

function fillCandidateNpis(rows, extraText) {
  const text = String(extraText || '');
  if (!text) return rows;
  const pool = doctorMatchCandidates(text);
  for (const row of rows || []) {
    for (const cand of row.candidates || []) {
      if (cand.npi) continue;
      const fromPool = [];
      for (const other of pool) {
        for (const c of other.candidates || []) {
          if (c.npi && namesLookLikeCandidate(cand.name, c.name)) fromPool.push(c.npi);
        }
      }
      const uniq = [...new Set(fromPool)];
      if (uniq.length === 1) { cand.npi = uniq[0]; continue; }
      const fromText = npiMentionedForName(cand.name, text);
      if (fromText) cand.npi = fromText;
    }
  }
  return rows;
}
function scoreCandidate(answer, cand) {
  const a = String(answer || '');
  const info = String(cand.info || `${cand.name} ${cand.npi || ''}`);
  const hay = info.toLowerCase();
  let s = 0;
  const npi10 = (a.match(/\b(\d{10})\b/) || [])[1];
  if (npi10 && cand.npi === npi10) s += 1000;
  else {
    const digits = [...a.matchAll(/\b(\d{4,9})\b/g)].map((m) => m[1]);
    for (const d of digits) if (cand.npi && cand.npi.endsWith(d)) s += 400;
  }
  const creds = [
    [/\baprn\b|\barnp\b/i, /aprn|arnp/i, 80],
    // MD is too common to pick a candidate by itself ("Pascual De Santis, MD" is a spelling
    // of the asked name, not a vote for every listed MD).
    [/\bmd\b|\bm\.d\b/i, /\bmd\b|\bm\.d/i, 15],
    [/\bdmd\b|\bdds\b|\bdentist/i, /dmd|dds|dentist/i, 80],
    [/\b(?:the\s+)?pa\b|physician assistant/i, /physician assistant|\bpa\b/i, 80],
    [/\bnp\b|nurse practitioner/i, /\bnp\b|nurse practitioner/i, 80],
    [/\bod\b|optometr/i, /\bod\b|optometr/i, 80],
  ];
  for (const [ask, is, n] of creds) if (ask.test(a) && is.test(info)) s += n;
  const specBits = [
    [/\bob\s*\/\s*gyn|obgyn|obstetric|gynecolog/i, /obstetric|gynecolog|ob\/gyn|obgyn/i],
    [/\binternal medicine\b/i, /internal medicine/i],
    [/\bfamily medicine\b/i, /family medicine/i],
    [/\bneurolog/i, /neurolog/i],
    [/\bcardiolog/i, /cardiolog/i],
    [/\bendocrin/i, /endocrin/i],
  ];
  for (const [ask, is] of specBits) if (ask.test(a) && is.test(info)) s += 120;
  const city = a.match(/\b(coral gables|miami beach|miami|hialeah gardens|hialeah|virginia gardens|kendall|doral|homestead|pembroke pines|plantation|hollywood|davie)\b/i);
  if (city && new RegExp(city[1].replace(/\s+/g, '\\s+'), 'i').test(info)) s += 90;
  const words = String(a).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(CRED_RE, ' ').split(/[^a-z]+/).filter((w) => w.length > 1);
  const cw = hay.replace(CRED_RE, ' ').split(/[^a-z]+/).filter(Boolean);
  s += words.filter((w) => cw.includes(w)).length;
  return s;
}

function candidatePicks(questionText, answerText, opts = {}) {
  const rows = doctorMatchCandidates(questionText);
  if (!rows.length) return [];
  const extra = [questionText, opts && opts.extraText].filter(Boolean).join('\n');
  if (extra) fillCandidateNpis(rows, extra);
  const a = String(answerText || '').trim();
  const picks = [];
  const take = (row, cand) => { if (!picks.some((p) => p.asked === row.asked)) picks.push({ asked: row.asked, name: cand.name, npi: cand.npi }); };
  // A bare "yes" / "yes to both": each doctor with exactly one candidate takes it.
  if (/^\s*(?:yes|yep|yeah|correct|ok(?:ay)?|right)(?:\s+(?:to\s+)?(?:both|all|all of them|them|those|that|please))?[.!]?\s*$/i.test(a)) {
    for (const row of rows) if (row.candidates.length === 1) take(row, row.candidates[0]);
    return picks;
  }
  // "the first one" / "1" / "#2" / "second" / "option 1": with ONE doctor asked, that candidate in the order Max listed them
  // (Evelyn Nieves, 2026-10-20). With several doctors asked a bare number is ambiguous and picks nothing.
  const ORD = { first: 0, '1st': 0, one: 0, '1': 0, second: 1, '2nd': 1, two: 1, '2': 1, third: 2, '3rd': 2, three: 2, '3': 2 };
  const ord = a.match(/^\s*(?:yes[,.]?\s*)?(?:(?:use|pick|take|it'?s|its|the|option|choice|number|no\.?|#)\s*)*(first|1st|second|2nd|third|3rd|[123])(?:\s+(?:one|option|match|candidate|doctor))?(?:\s+(?:please|pls))?[.!]?\s*$/i)
    || a.match(/^\s*(?:the\s+)?(first|second|third)\s+one\b[^\n]*$/i);
  if (ord) {
    const k = ORD[ord[1].toLowerCase()];
    if (rows.length === 1 && rows[0].candidates[k]) take(rows[0], rows[0].candidates[k]);
    return picks;
  }
  // "the dentist" / "he's a dentist" / "DMD": the one dentist each asked doctor has among the candidates (Ricardo Espinosa,
  // 2026-10-20: a PA and a DMD share the name). "the PA" / "physician assistant" picks the PA the same way.
  const kinds = [[/\b(?:dentist|dental|dmd|dds)\b/i, /dentist|\bDMD\b|\bDDS\b/i], [/\b(?:the\s+pa|physician\s+assistant)\b/i, /physician assistant|\bPA\b/]];
  for (const [ask, is] of kinds) {
    if (!ask.test(a) || /=/.test(a) || /\b\d{10}\b/.test(a)) continue;
    for (const row of rows) {
      const hit = row.candidates.filter((c) => is.test(c.info || ''));
      if (hit.length === 1) take(row, hit[0]);
    }
    if (picks.length) return picks;
  }
  const looksLike = (said, cand) => {
    const sw = plainWords(said);
    const cw = plainWords(cand.name);
    if (sw.length < 2 || cw.length < 2) return false;
    const last = sw[sw.length - 1];
    return editDistance(sw[0], cw[0]) <= 1 && cw.slice(1).some((w) => editDistance(w, last) <= 1)
      && sw.slice(1, -1).every((w) => w.length <= 1 || cw.some((x) => editDistance(x, w) <= 1));
  };
  const askedLike = (said, row) => {
    const sw = plainWords(said);
    const aw = plainWords(row.asked);
    return fuzzySameDoctor(row.asked, said) || (sw.length >= 1 && aw.length >= 1 && editDistance(sw[sw.length - 1], aw[aw.length - 1]) <= 2 && (sw.length < 2 || editDistance(sw[0], aw[0]) <= 2));
  };
  // Name mentions: "Yekutiel Sandman, David Andrew Taub" / "yes, Yekutiel Sandman and David Andrew Taub"
  // bind each listed candidate whose name appears in the reply.
  for (const row of rows) {
    const aw = plainWords(a);
    const named = row.candidates.filter((c) => {
      const cw = plainWords(c.name);
      if (cw.length < 2 || aw.length < 2) return false;
      return cw.every((w) => aw.includes(w) || (w.length > 3 && aw.some((x) => editDistance(x, w) <= 1)));
    });
    if (named.length === 1) take(row, named[0]);
  }
  if (picks.length === rows.length) return picks;
  // Score the FULL reply against each listed candidate (specialty, city, credential, partial NPI).
  // Never treat the raw reply as a new doctor name — a confirm reply binds to one NPI.
  for (const row of rows) {
    if (picks.some((p) => p.asked === row.asked)) continue;
    // Bare "yes" is handled above (whole-message). A message that *starts* with yes
    // but then names someone ("yes, and the endocrinologist is Pascual De Santis")
    // must not steal every single-candidate row.
    if (row.candidates.length === 1 && /^(?:that one|the (?:md|ob\/?gyn)|right)\b/i.test(a)) {
      take(row, row.candidates[0]);
      continue;
    }
    const scored = row.candidates.map((c) => ({ c, n: scoreCandidate(a, c) })).sort((x, y) => y.n - x.n);
    if (scored[0] && scored[0].n >= 80 && (!scored[1] || scored[0].n > scored[1].n)) take(row, scored[0].c);
  }
  if (picks.length) return picks;
  const segs = a.replace(/,\s*(?:inc|llc|l\.l\.c|pllc|pa|p\.a\.|md|m\.d\.|od|pc|p\.c\.|llp|ltd)\b\.?/gi, (m) => m.replace(/,/g, '\u201A'))
    .split(/[\n;,]|\band\b|&/i)
    .map((s) => s.replace(/\u201A/g, ','));
  for (const seg0 of segs) {
    const seg = seg0.replace(/^\s*(?:yes|yep|yeah|correct|ok(?:ay)?|its|it's|it is|use|try|the right one is|i mean)\b[\s,:-]*/i, '').replace(/^\s*(?:dr|dra|doctor)\.?\s+/i, '').replace(/[.!?]+\s*$/, '').trim();
    if (!seg) continue;
    const npi = (seg.match(/\b(\d{10})\b/) || [])[1];
    const eq = seg.split(/\s*(?:=|→|->|\bis actually\b|\bshould be\b|\bis\b)\s*/i);
    const left = eq.length > 1 ? eq[0] : '';
    const right = (eq.length > 1 ? eq.slice(1).join(' ') : seg).replace(/^\s*(?:dr|dra|doctor)\.?\s+/i, '').trim();
    const pool = rows.filter((row) => !left || askedLike(left, row));
    const hits = [];
    for (const row of pool) for (const cand of row.candidates) if ((npi && cand.npi === npi) || (!npi && looksLike(right, cand))) hits.push([row, cand]);
    const byRow = [...new Set(hits.map((h) => h[0]))];
    if (byRow.length === 1) {
      // Two candidates with one name ("Ricardo Espinosa, PA" / "Ricardo J Espinosa, DMD"): the one whose every word she
      // typed (middle initial included) wins; a tie picks nothing.
      const mine = hits.filter((h) => h[0] === byRow[0]).map((h) => h[1]);
      if (mine.length === 1 || npi) take(byRow[0], mine[0]);
      else {
        const raw = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(CRED_RE, ' ').split(/[^a-z]+/).filter(Boolean);
        const sw = raw(right);
        const score = (c) => { const cw = raw(c.name); return sw.filter((w) => cw.includes(w) || (w.length === 1 && cw.some((x) => x[0] === w))).length; };
        const best = [...mine].sort((x, y) => score(y) - score(x));
        if (score(best[0]) > score(best[1])) take(byRow[0], best[0]);
      }
    }
  }
  return picks;
}

/**
 * "X = Y" doctor corrections in one message: [{ said, name, npi }]. The right side may carry the credential, a
 * "(specialty, city, NPI 1234567890)" tail or "Dr." — none of that is the name; the NPI is kept ("Priscilla Escalona =
 * Priscilla Gabriela Escalona Villasmil, MD (Internal Medicine, …, Miami, NPI 1174811400)", Evelyn Nieves, 2026-10-20).
 * "X is Dr. Y" counts too (Gerry Cabrera, 2026-10-19). Plan, carrier and med lines are not doctor corrections.
 */
function doctorEqualsCorrections(text) {
  const out = [];
  // Several corrections in one message, comma-separated ("A = B, MD (…, NPI …) , C = D, MD (…)"): a comma outside the
  // parentheses that starts another "X = Y" is a new correction (Martha Muraglia, 2026-10-20: only the first applied).
  for (const seg of String(text || '').split(/\n|;(?![^()]*\))|,(?![^()]*\))(?=\s*(?:and\s+)?(?:(?:dr|dra|doctor|doctora)\.?\s+)?[A-Za-zÀ-ÿ'’.-]+(?:\s+[A-Za-zÀ-ÿ'’.-]+){0,5}?\s*(?:=|→|->|\bis\s+(?:actually\s+|the\s+)?(?:(?:dr|dra|doctor|doctora)\.?\s+)?[A-ZÀ-Ý]))/)) {
    const mm = seg.match(/^\s*(?:\d+[.)]\s*)?(?:and\s+)?(?:the\s+)?(?:(?:dr|dra|doctor|doctora)\.?\s+)?([A-Za-zÀ-ÿ'’.-]+(?:\s+[A-Za-zÀ-ÿ'’.-]+){0,5}?)\s*(?:=|→|->|\bis\s+actually\b|\bshould\s+be\b|\bis(?!\s+not\b)(?=\s+(?:(?:dr|dra|doctor|doctora)\.?\s+)?[A-ZÀ-Ý]))\s*(.+?)\s*$/i);
    if (!mm) continue;
    const right = mm[2];
    if (/\b[HR]\d{4}-\d{3}/i.test(right) || /\d+(?:\.\d+)?\s*(?:mg|mcg|ml|units?)\b/i.test(right) || /\bis\s+not\s+a\s+(?:med|medication|drug)\b/i.test(seg) || /\bnot\s+a\s+(?:med|medication|drug)\b/i.test(right)) continue;
    if (R.isPlanOrCarrierName(mm[1]) || R.isPlanOrCarrierName(right)) continue;
    const npi = (right.match(/\b(\d{10})\b/) || [])[1] || '';
    const name = right.replace(/\([^)]*\)?/g, ' ').replace(/\bNPI\s*#?:?\s*\d{10}\b/gi, ' ').replace(/\b\d{10}\b/g, ' ')
      .replace(/^\s*(?:dr|dra|doctor|doctora)\.?\s+/i, '').replace(CRED_RE, ' ')
      .replace(/\b(?:FCCP|FACC|FACP|FACS|FACOG)\b\.?/gi, ' ').replace(/,/g, ' ')
      .replace(/[\s,.;:!-]+$/, '').replace(/\s{2,}/g, ' ').trim();
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 6 || !/^[A-Za-zÀ-ÿ'’.\- ]+$/.test(name) || !/^[A-ZÀ-Ý]/.test(name)) continue;
    out.push({ said: mm[1].replace(/[\s.]+$/, '').trim(), name, npi });
  }
  return out;
}

/**
 * Every doctor she already resolved in this thread, oldest first: her picks from Max's "No exact match" candidates and
 * her "X = Y (…, NPI …)" corrections. A later turn ("remove careplus and add Doctors DrMax-Dade") re-runs the RESOLVED
 * doctor — never the raw name she first typed — so the question is not asked again (Evelyn Nieves, 2026-10-20: the plan
 * swap reverted "Priscilla Gabriela Escalona Villasmil, NPI 1174811400" to "Priscila Escalona ❔ not confirmed").
 */
function threadDoctorResolutions(msgs, lastUserAt) {
  const out = [];
  const end = lastUserAt == null ? (msgs || []).length - 1 : lastUserAt;
  for (let i = 1; i <= end; i += 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user' || isWorkupMessage(messageText(m))) continue;
    const prev = msgs.slice(0, i).reverse().find((x) => x && x.role === 'assistant');
    const t = messageText(m);
    const extraText = msgs.slice(0, i).filter((x) => x && x.role === 'assistant').map(messageText).join('\n');
    const picks = prev ? candidatePicks(messageText(prev), t, { extraText }) : [];
    for (const pk of picks) out.push({ asked: pk.asked, name: pk.name, npi: pk.npi || '' });
    // "X is Dr. Y, Z is W" still applies when another doctor in this message was a candidate pick
    // (June Grant: Sheeta Gosh is Dr. Sheeta Ghosh, Jose Alvarez is Jose Ramon Alvarez).
    for (const c of doctorEqualsCorrections(t)) out.push({ asked: c.said, name: c.name, npi: c.npi });
    if (picks.length) continue;
    const prevText = prev ? messageText(prev) : '';
    const afterMatchPrompt = /No exact match/i.test(prevText);
    const ident = identityFromUserMessage(t);
    const listEdit = /\b(?:replace|change|swap|correct|remove|delete|drop|take\s+out)\b/i.test(t);
    const descriptive = /\bis(?:\s+the)?\s+(?:ob\s*\/?\s*gyn|aprn|md|pa|np|dentist)|coral gables|npi\s*\d/i.test(t)
      && !/^[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.\-]+(?:\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.\-]+){1,4}(?:,?\s*(?:MD|DO|APRN|NP|PA|DMD|DDS)\b)?\.?\s*$/i.test(t.trim());
    if (afterMatchPrompt && descriptive) continue;
    if (!listEdit && ident && ident.name && plainWords(ident.name).length >= 2) {
      out.push({ asked: ident.name, name: ident.name, npi: ident.npi || '' });
    }
  }
  return out;
}

/** The doctor list with every earlier resolution applied: { doctors, npis }. A doctor already resolved stays resolved. */
function applyDoctorResolutions(doctors, resolutions, npis0) {
  const npis = { ...(npis0 || {}) };
  const list = (doctors || []).map((nm) => {
    let cur = nm;
    for (const r of resolutions || []) {
      if (plainWords(cur).join(' ') === plainWords(r.name).join(' ')) { if (r.npi && !npis[cur]) npis[cur] = r.npi; continue; }
      const hit = sameDoctorName(cur, r.asked) || fuzzySameDoctor(cur, r.asked) || fuzzySameDoctor(r.asked, cur)
        || sameDoctorName(cur, r.name) || fuzzySameDoctor(cur, r.name) || fuzzySameDoctor(r.name, cur);
      if (!hit) continue;
      const incoming = cleanAskedDoctorName(r.name) || r.name;
      const incomingLonger = plainWords(incoming).length > plainWords(cur).length;
      const sameCount = plainWords(incoming).length === plainWords(cur).length;
      // A fuller name wins; a same-length spelling ("Richardo" → "Ricardo") replaces; a shorter
      // later mention ("Dr. Ricardo Machado") must not strip "Ricardo Leoncio Machado".
      if (incomingLonger || (sameCount && incoming !== cur)) {
        if (npis[cur] && incoming !== cur) {
          if (!npis[incoming]) npis[incoming] = r.npi || npis[cur];
          delete npis[cur];
        }
        cur = incoming;
      }
      if (r.npi) npis[cur] = r.npi;
    }
    return cur;
  });
  const unique = list.filter((nm, k) => list.findIndex((o) => plainWords(o).join(' ') === plainWords(nm).join(' ')) === k);
  return { doctors: unique, npis };
}

/**
 * A titled name and/or NPI in the agent's message: "Dr. Ricardo Machado", "Dr. Ricardo Leoncio Machado
 * is a cardiologist with the NPI number 1598736969". Surname-only ("Dr. Machado") is not an identity.
 */
function identityFromUserMessage(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const npi = (t.match(/\b(\d{10})\b/) || [])[1] || '';
  let titled = [];
  try {
    const CJ = require('./compareJobs');
    titled = CJ.titledDoctorNames(t, { minWords: 2 }) || [];
    // "Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines)" has no "Dr." — still an identity.
    if (!titled.length && typeof CJ.credentialedDoctorNames === 'function') {
      titled = CJ.credentialedDoctorNames(t, { minWords: 2 }) || [];
    }
  } catch (_) {
    titled = [];
  }
  if (titled.length === 1) {
    const name = cleanAskedDoctorName(titled[0]) || titled[0];
    if (R.isPlanOrCarrierName(name)) return npi ? { name: '', npi } : null;
    return { name, npi };
  }
  if (npi && titled.length > 1) {
    const name = cleanAskedDoctorName(titled[titled.length - 1]) || titled[titled.length - 1];
    if (R.isPlanOrCarrierName(name)) return { name: '', npi };
    return { name, npi };
  }
  if (npi) return { name: '', npi };
  return null;
}

/**
 * Map an explicit correction / full name / NPI onto one existing unresolved doctor (replace, never
 * a duplicate row). NPI wins over fuzzy name suggestions. Returns true when a saved row was updated.
 */
function bindDoctorIdentity(people, ident, savedNpis) {
  if (!people || !ident || (!ident.name && !ident.npi)) return false;
  const saved = savedNpis || {};
  const resolved = (p) => Boolean(p.npi) || Object.keys(saved).some((k) => sameDoctorName(k, p.name) && saved[k]);
  const pending = people.filter((p) => !resolved(p));
  let hit = ident.npi ? people.find((p) => p.npi === ident.npi) : null;
  if (!hit && ident.name) {
    const fuzzy = people.filter((p) => fuzzySameDoctor(p.name, ident.name) || fuzzySameDoctor(ident.name, p.name));
    if (fuzzy.length === 1) hit = fuzzy[0];
    else if (fuzzy.length > 1) hit = fuzzy.find((p) => !resolved(p)) || (fuzzy.length === 1 ? fuzzy[0] : null);
  }
  if (!hit && ident.name) {
    const sw = plainWords(ident.name);
    if (sw.length >= 2) {
      const first = sw[0];
      const last = sw[sw.length - 1];
      const near = pending.filter((p) => {
        const pw = plainWords(p.name);
        return pw.length >= 2 && editDistance(pw[0], first) <= 2 && editDistance(pw[pw.length - 1], last) <= 2;
      });
      if (near.length === 1) hit = near[0];
    }
  }
  // An NPI with one unresolved doctor in the table is that doctor (screenshot / registry identity).
  if (!hit && ident.npi && pending.length === 1) hit = pending[0];
  if (!hit) return false;
  if (ident.name && plainWords(ident.name).length >= 2) {
    const incoming = cleanAskedDoctorName(ident.name) || ident.name;
    const incomingLonger = plainWords(incoming).length > plainWords(hit.name).length;
    const sameCount = plainWords(incoming).length === plainWords(hit.name).length;
    if (incomingLonger || (sameCount && incoming !== hit.name) || !hit.name) hit.name = incoming;
  }
  if (ident.npi) hit.npi = ident.npi;
  return true;
}

/** Her candidate picks in every reply up to lastUserAt, applied to the doctor list: { doctors, npis }. */
function pickedDoctors(msgs, lastUserAt, doctors) {
  const list = (doctors || []).slice();
  const npis = {};
  for (let i = 1; i <= lastUserAt; i += 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    const prev = msgs.slice(0, i).reverse().find((x) => x && x.role === 'assistant');
    if (!prev) continue;
    const extraText = msgs.slice(0, i).filter((x) => x && x.role === 'assistant').map(messageText).join('\n');
    for (const pk of candidatePicks(messageText(prev), messageText(m), { extraText })) {
      const k = list.findIndex((nm) => sameDoctorName(nm, pk.asked) || plainWords(nm).join(' ') === plainWords(pk.asked).join(' '));
      if (k < 0) continue;
      list[k] = pk.name;
      if (pk.npi) npis[pk.name] = pk.npi;
    }
  }
  return { doctors: list, npis };
}

/** The latest message only answers Max's doctor-match question (no plan, carrier or plan-type ask in it). */
function isDoctorMatchAnswer(msgs, at) {
  const t = messageText(msgs[at]);
  if (!t.trim() || /\b[HR]\d{4}-\d{3}/i.test(t) || R.carriersRequested(t).length || planTypeIn(t)) return false;
  const prev = msgs.slice(0, at).reverse().find((m) => m && m.role === 'assistant');
  if (!prev) return false;
  const q = messageText(prev);
  if (!/No exact match for:/i.test(q) && !doctorMatchCandidates(q).length && !/Which .+ is it\s*[?:]/i.test(q)) return false;
  const extraText = msgs.slice(0, at).filter((m) => m && m.role === 'assistant').map(messageText).join('\n');
  return candidatePicks(q, t, { extraText }).length > 0;
}
/** The user message whose ranking / plan-type ask the newest turn continues: her doctor-match answers ride on it. */
function rankAskAt(msgs) {
  let at = msgs.map((m) => m && m.role).lastIndexOf('user');
  while (at > 0 && isDoctorMatchAnswer(msgs, at)) {
    const prevUser = msgs.slice(0, at).map((m) => m && m.role).lastIndexOf('user');
    if (prevUser < 0) break;
    at = prevUser;
  }
  return at;
}

/** Plan rows: who is In / Out / not confirmed, sorted by In count. */
function coverageMatrix(doctors0) {
  // Dentists never rank plans (their cells come from the dental networks).
  const doctors = (doctors0 || []).filter((d) => d && !isDentalProvider(d));
  const ok = doctors.filter((d) => d.status === 'done' || d.status === 'partial');
  const plans = new Map();
  for (const d of ok) {
    for (const label of d.inNetworkPlans || []) {
      const id = planIdOf(label);
      if (!id) continue; // carrier-only hits (FHIR) can't be counted per plan
      if (!plans.has(id)) {
        plans.set(id, { planId: id, name: planNameOf(label), label, carrier: carrierOf(label), type: planTypeOf(label), in: [], out: [], unknown: [] });
      }
    }
  }
  for (const row of plans.values()) {
    for (const d of doctors || []) {
      const name = shortDoctor(d);
      const inIds = new Set((d.inNetworkPlans || []).map(planIdOf).filter(Boolean));
      const outIds = new Set((d.outOfNetworkPlans || []).map(planIdOf).filter(Boolean));
      if (inIds.has(row.planId)) row.in.push(name);
      else if (outIds.has(row.planId)) row.out.push(name);
      else row.unknown.push(name);
    }
  }
  return [...plans.values()].sort((a, b) => (
    b.in.length - a.in.length || a.out.length - b.out.length || a.planId.localeCompare(b.planId)
  ));
}

const ASKED = {
  medicaid: /medicaid|\bdual\b|d-?snp|\bqmb\b|\bslmb\b|\bfbde\b|extra help|\blis\b|no medicaid|not dual|sin medicaid/i,
  network: /\bhmo\b|\bppo\b|either is fine|any network/i,
  mustKeep: /must[- ]?keep|must have|can drop|can lose|priority doctor|keep (all|only)|most important/i,
  rx: /\b(rx|meds?|medications?|drugs?|prescriptions?|no meds|medicamentos?)\b/i,
};

/** True when Max already asked the narrowing questions and the agent replied after. */
function narrowingAnswered(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const text = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && p.text) || '').join(' ') : '');
  const askedAt = msgs.map((m, i) => (m && m.role === 'assistant' && /Medicare Savings Program|must-keep|To narrow to 2/i.test(text(m)) ? i : -1)).filter((i) => i >= 0).pop();
  return askedAt != null && msgs.slice(askedAt + 1).some((m) => m && m.role === 'user');
}

/** Doctor asked by last name only ("Yavagal", "Dr. Krajewski") — the NPI match needs the agent's OK. */
function messageText(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('\n');
  return '';
}

/**
 * A plan name pasted in quotes often wraps: '"UHC MedicareMax Complete Care FL-30\n H5420-014"'.
 * Rejoin a line to the next while its double quotes are unbalanced, so one plan stays on one line
 * (Gail, 2026-10-08: 4 named plans read as 3 lines and only the last line's 2 survived).
 */
function joinWrappedQuotes(text) {
  const out = [];
  let buf = null;
  for (const line of String(text || '').split('\n')) {
    buf = buf === null ? line : `${buf} ${line.trim()}`;
    if ((buf.match(/["\u201C\u201D]/g) || []).length % 2 === 0) { out.push(buf); buf = null; }
  }
  if (buf !== null) out.push(buf);
  return out.join('\n');
}

/** The loaded-workup message is saved facts plus rules text, never the agent's ask. */
function isWorkupMessage(t) {
  return /^\s*LOADED CLIENT WORKUP\b/.test(t) || /structured facts only/i.test(t);
}

/** "1. no, 2. eliquis cardiovascular disorder. 3. yes" → { 1: 'no', 2: 'eliquis …', 3: 'yes' } */
function numberedAnswers(text) {
  const t = ` ${String(text || '')}`;
  const marks = [...t.matchAll(/(?:^|[\s,;(])(?:q|#)?([1-9])\s*[.):-]?\s+(?=\S)/gi)];
  const out = {};
  marks.forEach((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : t.length;
    const k = Number(m[1]);
    if (!out[k]) out[k] = t.slice(start, end).replace(/^[\s,;.]+|[\s,;.]+$/g, '');
  });
  return out;
}

/** The numbered questions in Max's last narrowing message, in order. */
function askedQuestions(text) {
  const t = String(text || '');
  const qs = [];
  // A question may run over several lines (a doctor question lists one bullet per doctor): it ends at the next number or a blank line.
  for (const m of t.matchAll(/(?:^|\n|\s)(?:Q)?([1-9])[.)]\s+([\s\S]*?)(?=(?:\n\s*(?:Q)?[1-9][.)]\s)|(?:\s(?:Q)?[1-9][.)]\s)|\n\s*\n|$)/g)) qs[Number(m[1])] = m[2].trim();
  return qs;
}

const NO_RE = /^\s*(no|nope|none|n\/a|na|ninguno|ninguna|no tiene)\b/i;
const YES_RE = /^\s*(yes|yep|yeah|si|sí|correct|right|confirmed|ok|those are|they are)\b|\bcorrect\b/i;

const NEG_RE = /\b(wrong|incorrect|not (the )?(right|correct|same)|isn'?t|aren'?t|different|no)\b/i;

/**
 * "yes" confirms every listed match; "Yavagal and Krajewski correct, Del Conde and
 * Sosa wrong" confirms two and rejects two. A name she does not mention stays open.
 */
function significantNameWords(nm) {
  const stop = new Set(['dr', 'dra', 'doctor', 'doctora', 'confirm', 'match', 'right', 'md', 'do', 'np', 'pa', 'npi']);
  return plainWords(cleanAskedDoctorName(nm)).filter((w) => !stop.has(w));
}
function matchVerdicts(names, answer) {
  const a = String(answer || '');
  const clauses = a.split(/[,;.]|\bbut\b/i).map((c) => c.trim()).filter(Boolean);
  const key = (nm) => significantNameWords(nm).slice(-1)[0] || '';
  const ok = [];
  const bad = [];
  let anyNamed = false;
  for (const nm of names) {
    const words = significantNameWords(nm);
    const k = words[words.length - 1] || '';
    const k2 = words.length >= 2 ? words[words.length - 2] + ' ' + k : '';
    const clause = k ? clauses.find((c) => {
      const pw = plainWords(c);
      return pw.includes(k) || (k2 && (` ${pw.join(' ')} `).includes(` ${k2} `));
    }) : null;
    if (!clause) continue;
    anyNamed = true;
    (NEG_RE.test(clause) ? bad : ok).push(nm);
  }
  if (!anyNamed) {
    if (NO_RE.test(a) || (/\b(wrong|incorrect)\b/i.test(a) && !/\bright doctors?\b/i.test(a))) bad.push(...names);
    else if (YES_RE.test(a) || /\byes\b[\s\S]{0,120}\bright doctors?\b/i.test(a) || /\bright doctors?\b/i.test(a) && /\b(?:yes|yep|yeah|correct)\b/i.test(a)) ok.push(...names);
  }
  const out = [];
  if (ok.length) out.push(`Doctor matches confirmed: ${ok.join(', ')}.`);
  if (bad.length) out.push(`Doctor matches wrong: ${bad.join(', ')}.`);
  return out;
}

/**
 * "Carlos Sosa = Glenda Sosa", "Mortyko is Dr. John Mortell", "Sosa -> Glenda Sosa".
 * Only names already on her doctor list can be replaced.
 */
function substitutionsIn(text, knownNames) {
  const out = [];
  // "Replace Dr. Natalie Regalado with Dr. Nathalie Regalado, Baptist Medical Group, NPI 1467795633".
  for (const r of String(text || '').replace(/\b(dr|dra)\./gi, '$1').matchAll(/\b(?:replace|change|swap|correct)\s+(?:dr\s+)?([A-Za-zÀ-ÿ'.-]+(?:\s+[A-Za-zÀ-ÿ'.-]+){1,3}?)\s+(?:with|to|by)\s+(?:dr\s+)?([A-Za-zÀ-ÿ'.-]+(?:\s+[A-Za-zÀ-ÿ'.-]+){1,2}?)(?=\s*(?:[,.;(\n]|$|\s+(?:npi|from|at|of)\b))/gi)) {
    const from = (knownNames || []).find((k) => sameDoctorName(k, r[1]) || sameDoctorName(String(k).split(/\s+[-–—]\s+/)[0], r[1]));
    if (from && !sameDoctorName(from, r[2])) out.push([from, r[2].trim()]);
  }
  // "X = Y, MD (Internal Medicine, Endocrinology, Miami, NPI 1174811400)": the specialty / city / NPI in parentheses and the
  // credential are not part of the new name (Evelyn Nieves, 2026-10-20).
  const plain = String(text || '').replace(/\([^()\n]*\)/g, ' ').replace(/\bNPI\s*#?:?\s*\d{10}\b/gi, ' ').replace(/,?\s*\b(?:MD|M\.D\.?|DO|D\.O\.?|DDS|DMD|DPM|OD|ARNP|APRN|PA-C?)\b\.?(?=\s*(?:[,;\n]|$))/g, '');
  for (const part of plain.replace(/^\s*(?:yes|yep|yeah|correct|ok(?:ay)?)\b[\s.,!:;-]*/i, '').split(/[;\n]|,(?=\s*[A-Za-z][^,]*?(?:=|→|->|\bis\b))/)) {
    const m = part.match(/^\s*(?:\d+[.)]\s*)?(?:dr\.?\s*)?([A-Za-z][A-Za-z .'-]{1,70}?)\s*(?:=|→|->|\bis actually\b|\bis really\b|\bshould be\b|\bmeans\b|\bis\b)\s*(?:dr\.?\s*)?([A-Za-z][A-Za-z .,'-]{2,60}?)\s*[.!]?\s*$/i);
    if (!m) continue;
    // "Pascual De Santis is already on the list" / "is fine" / "is in network" is a statement, not a new name.
    if (/^(?:already|also|still|on|in|not|the|a|an|fine|ok(?:ay)?|good|right|correct|covered|listed|there|staying|her|his|my|our)\b/i.test(m[2].trim())) continue;
    const to = m[2].replace(/[\s,.]+$/, '').trim();
    const from = (knownNames || []).find((k) => sameDoctorName(k, m[1])) || ((knownNames || []).filter((k) => fuzzySameDoctor(k, m[1])).length === 1 ? (knownNames || []).find((k) => fuzzySameDoctor(k, m[1])) : null);
    if (from && !sameDoctorName(from, to)) out.push([from, to]);
  }
  return out;
}

/** Turn her reply to Max's numbered questions into plain statements the selector reads. */
function statementsFor(question, answer, extraText) {
  const q = String(question || '');
  const a = String(answer || '').trim();
  if (!a) return [];
  if (/Medicaid or a Medicare Savings Program/i.test(q)) {
    if (NO_RE.test(a)) return ['No Medicaid.'];
    if (/full/i.test(a)) return [`Full Medicaid. ${a}.`];
    if (/msp|qmb|slmb|\bqi\b|qdwi|partial/i.test(a)) return [`MSP only: ${a}.`];
    return [];
  }
  if (/Which MSP level/i.test(q)) return [`MSP only: ${a}.`];
  if (/C-SNP qualifying/i.test(q)) {
    if (NO_RE.test(a)) return ['No C-SNP qualifying condition.'];
    return [`C-SNP qualifying condition confirmed: ${a}.`];
  }
  if (/Confirm the (doctor )?match/i.test(q)) {
    const names = [...q.matchAll(/(?:^|[:;]\s*)([^:;→]+?)\s*→/g)].map((m) => m[1].trim());
    return matchVerdicts(names, a);
  }
  if (/No exact match/i.test(q) || doctorMatchCandidates(q).length || /Which .+ is it\s*[?:]/i.test(q)) {
    const picks = candidatePicks(q, a, { extraText });
    if (picks.length) {
      return picks.map((p) => `Doctor substitution: ${p.asked} => ${p.name}${p.npi ? ` (NPI ${p.npi})` : ''}.`);
    }
    const asked = [...q.matchAll(/"([^"]+)"\s*—/g)].map((m) => m[1].trim());
    const subs = substitutionsIn(a, asked);
    // "yes" → take every "did you mean …?" spelling fix offered in the question.
    if (!subs.length && YES_RE.test(a) && !NO_RE.test(a)) {
      for (const m of q.matchAll(/"([^"]+)"\s*—\s*did you mean ([^(?]+?)(?:,\s*[A-Z.]{2,8})?\s*(?:\(|\?)/g)) subs.push([m[1].trim(), m[2].trim()]);
      if (subs.length) return subs.map(([from, to]) => `Doctor substitution: ${from} => ${to}.`);
    }
    // Never dump the raw reply as a replacement name. A confirm that did not uniquely
    // identify a listed candidate is unanswered — Max asks again, it does not become a doctor.
    return subs.map(([from, to]) => `Doctor substitution: ${from} => ${to}.`);
  }
  if (/must-keep/i.test(q)) return [`Must-keep doctors: ${a}.`];
  if (/HMO OK|PPO/i.test(q)) return [/ppo/i.test(a) && !/hmo ok|either/i.test(a) ? 'Needs a PPO.' : `Network: ${a} (HMO ok).`];
  if (/meds/i.test(q)) {
    if (NO_RE.test(a) || R.saidNoMeds(a)) return ['No meds.'];
    // A plan / carrier name is never a drug ("3. DrSelect-SFL" on "Any meds?").
    if (R.isPlanOrCarrierName(a) || R.isNonDrugAnswer(a)) return [];
    return [`Meds: ${a}`];
  }
  return [];
}

/**
 * The ask text the comparison reads: her recent messages, plus
 *  - her numbered replies to Max's questions turned into statements
 *    ("1. no" → "No Medicaid.", "3. yes" → "Doctor matches confirmed: …"),
 *  - the carriers she asked to see ("show me doctors health, solis, devoted"),
 *    newest request wins over older plan IDs.
 */
function comparisonAskText(messages, baseText) {
  const msgs = Array.isArray(messages) ? messages : [];
  const lines = [String(baseText != null ? baseText : require('./planYear').conversationAskText(msgs))];
  const extraForPicks = msgs.filter((x) => x && x.role === 'assistant').map(messageText).join('\n');
  const pushStmt = (st) => { if (st && !lines.includes(st)) lines.push(st); };
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i];
    if (!m || m.role !== 'assistant') continue;
    const qs = askedQuestions(messageText(m));
    if (!qs.length) continue;
    const reply = msgs.slice(i + 1).find((x) => x && x.role === 'user');
    if (!reply) continue;
    const answers = numberedAnswers(messageText(reply));
    qs.forEach((q, k) => { if (q && answers[k]) statementsFor(q, answers[k], extraForPicks).forEach(pushStmt); });
  }
  // Unnumbered pick: "Which Jose Torres is it? A or B?" + "Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines)".
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i];
    if (!m || m.role !== 'assistant') continue;
    const q = messageText(m);
    if (!doctorMatchCandidates(q).length && !/No exact match/i.test(q) && !/Which .+ is it\s*[?:]/i.test(q)) continue;
    const reply = msgs.slice(i + 1).find((x) => x && x.role === 'user');
    if (!reply) continue;
    statementsFor(q, messageText(reply), extraForPicks).forEach(pushStmt);
  }
  // Unnumbered "Confirm the doctor match … Right doctors?" plus a later (possibly compound) reply.
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i];
    if (!m || m.role !== 'assistant') continue;
    const q = messageText(m);
    if (!/Confirm the (?:doctor )?match/i.test(q)) continue;
    const reply = msgs.slice(i + 1).find((x) => x && x.role === 'user');
    if (!reply) continue;
    const names = [...q.matchAll(/(?:^|[:;]\s*)([^:;→]+?)\s*→/g)].map((x) => cleanAskedDoctorName(x[1].trim())).filter(Boolean);
    if (!names.length) continue;
    for (const st of matchVerdicts(names, messageText(reply))) {
      if (!lines.includes(st)) lines.push(st);
    }
  }
  // A workspace result pasted into chat ("Doctors: …\nPlans: H5420-001"): that single plan is the client's current plan.
  // Without this line the follow-up turns dropped it and showed three other plans (Jackie Alexander, 2026-10-13).
  if (!lines.some((l) => /^Her current plan:/m.test(l))) {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m || m.role !== 'user') continue;
      const t = messageText(m);
      if (isWorkupMessage(t) || !/\b(?:doctors?|drs?)\s*:/i.test(t)) continue;
      const planLine = (t.match(/(?:^|\b)Plans?:\s*([^\n]+)/im) || ['', ''])[1];
      const ids = [...new Set([...planLine.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((x) => x[1].toUpperCase()))];
      if (ids.length === 1) lines.unshift(`Her current plan: ${ids[0]}.`);
      break;
    }
  }
  // "Current plan is Humana Full Access Giveback H5216-311 (PPO). Compare with …": the plan she typed as current is her
  // current plan — the first column, kept even when the THEI grid does not carry it (Martha Muraglia, 2026-10-20).
  if (!lines.some((l) => /^Her current plan:/m.test(l))) {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m || m.role !== 'user') continue;
      const t = messageText(m);
      if (isWorkupMessage(t)) continue;
      const ids = currentPlanIdsIn(t);
      if (ids.length) { lines.unshift(`Her current plan: ${ids.join(', ')}.`); break; }
    }
  }
  // A loaded workup that names the client's current plan: it is the first column on every follow-up
  // (Jackie: UHC H5420-001 vanished after the three doctor corrections, 2026-10-13).
  const wk0 = workupFacts(msgs);
  if (!lines.some((l) => /^Her current plan:/m.test(l))) {
    if (wk0 && wk0.current.length) lines.unshift(`Her current plan: ${wk0.current.join(', ')}.`);
  }
  // Intake answers and the QL choice live on the workup — push them so a reload cannot re-ask or drop them.
  if (wk0 && Array.isArray(wk0.intakeLines)) {
    for (const line of wk0.intakeLines) {
      if (line && !lines.some((l) => l === line)) lines.push(line);
    }
  }
  const lastUser = [...msgs].reverse().find((m) => m && m.role === 'user');
  const lastUserText = lastUser ? messageText(lastUser) : '';
  const priorText = msgs.slice(0, lastUser ? msgs.indexOf(lastUser) : msgs.length).map(messageText).join('\n');
  if (/Show quantity limits\?/i.test(priorText) && YES_RE.test(lastUserText) && !lines.some((l) => /show quantity limits/i.test(l))) {
    lines.push(R.SHOW_QL_LINE);
  }
  // A yes to "I can search other 2027 plans where they ARE in network — want me to?" runs that search now
  // (Mary Ann Faber, 2026-11-24: "yes pls search Carlos Samada" re-rendered the same 3 plans and asked again).
  if (acceptedInNetworkSearchOffer(msgs)) {
    if (!lines.some((l) => /^Rank all eligible plans\.$/m.test(l))) lines.push('Rank all eligible plans.');
    if (!lines.some((l) => l === CORE_ALL_LINE)) lines.push(CORE_ALL_LINE);
  }
  const qlChoice = R.quantityLimitsChoice(`${lines.join('\n')}\n${lastUserText}`);
  if (qlChoice === true && !lines.some((l) => /show quantity limits/i.test(l))) lines.push(R.SHOW_QL_LINE);
  // "any other plans comparable to what she has?" — her saved/named plan is the CURRENT plan; add alternatives around it.
  // It stays true for the whole thread: answering Max's follow-up questions must not drop her current plan.
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    const mt = messageText(m);
    // The loaded-workup message is not her ask: its rules text says "other, comparable or better
    // plans" and its plan list held the Aetna comparison column (Maura, 2026-10-07).
    if (/structured facts only/i.test(mt)) continue;
    if (R.isExclusivePlanSet(lastUserText)) break;
    // A later named-set / exclusive / 2+ typed IDs replaces "shop alternatives" for this thread.
    const lastNamedCount = new Set((lastUserText.match(/\b[HR]\d{4}-\d{3}/gi) || []).map((x) => x.toUpperCase())).size;
    if (lastNamedCount >= 2 && /\b(?:compare|show|use|run|go with|lets? do|look\s+only|check)\b/i.test(lastUserText)
      && !/\b(?:add|include)\b/i.test(lastUserText)) break;
    if (!WANTS_ALTERNATIVES_RE.test(mt) && !R.impliesCompareToCurrentPlan(mt)) continue;
    lines.push('Wants alternatives to the named plan(s).');
    // Plan IDs she typed with that ask — unless the recent messages already carry them.
    // "compare Humana H1036-054C and DrMax H4140-022 with her current plan": those IDs are the other side, not hers
    // (golden suite, Edward Kennedy shape — they were read as her current plan and UHC H5420-001 vanished).
    const idsHere = LW.lineKeepsCurrentPlan(mt)
      ? currentPlanIdsIn(mt)
      : [...new Set([...mt.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((x) => x[1].toUpperCase()))];
    const wk = workupFacts(msgs);
    const current = idsHere.length ? idsHere : (wk ? wk.current : []);
    // First, so any plan she names later in the thread (a swap / add) still wins over it.
    if (current.length) lines.unshift(`Her current plan: ${current.join(', ')}.`);
    if (/\bgive\s*back\b/i.test(mt)) lines.push('Wants Part B giveback plans.');
    if (wk && wk.zip && !/\b3\d{4}\b/.test(lines.join('\n'))) lines.push(`ZIP ${wk.zip}.`);
    break;
  }
  // Newest user message that asks for carriers or names plan IDs decides the columns.
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    const t = normalizeTypedPlanIds(joinWrappedQuotes(messageText(m)));
    // Its rules text ("…asks for different plans, doctors, drugs…") read as a Doctors HealthCare
    // ask whenever her own message named no carrier (Gail, 2026-10-08).
    if (isWorkupMessage(t)) continue;
    const carriers = R.carriersRequested(t);
    // "HUMANA WONT WORK THEN. check on another plan": other carriers, re-checked now — not
    // the old carrier ask and not the plans she already named (Maura, 2026-10-07).
    // "Find the plans that cover the most of her 5 doctors … Include UHC MedicareMax FL-0028.
    // Exclude Humana. Show the top 3": rank every eligible plan in the county — a carrier she
    // names inside "include <plan>" / "exclude <carrier>" is not a carrier ask (Maura, 2026-10-07).
    // "Search all Dade Core plans for Dr X. What does she take?": every regular (non-SNP) plan on the county grid,
    // every carrier — not Devoted's "CORE" plans, not the last comparison's plans, no Medicaid / C-SNP questions
    // (Yahoska, 2026-10-17: "I asked what core plans, not just Devoted … I want to see what's in network").
    if (CORE_ALL_RE.test(t) || FIND_ALL_PLANS_RE.test(t)) {
      lines.push('Rank all eligible plans.');
      lines.push(CORE_ALL_LINE);
      if (/\b(?:miami[-\s]?)?dade\b/i.test(t)) lines.push('County: Miami-Dade.');
      else if (/\bbroward\b/i.test(t)) lines.push('County: Broward.');
      break;
    }
    // Loaded workup + "Drop careplus and add Humana": her saved plans minus the dropped carrier plus the added
    // carrier's core plan — nothing else. "They are in network with Humana and Doctors" is not a carrier ask, and a
    // carrier already in the set never pulls in its sibling plans (Nancy Blanco De Pajaro, 2026-10-17: DrSelect-SFL
    // H4140-023 appeared unasked and UHC H5420-001 was dropped).
    // "check this plan Devoted C-SNP ENHANCED H1290-067" / "add dvoted to the grid": saved plans + that plan (Gerry Cabrera, 2026-10-19).
    if (i === msgs.map((x) => x && x.role).lastIndexOf('user') && !/\b[HR]\d{4}-\d{3}/i.test(t)) {
      const byName = planNamesInAsk(t, countyFromWorkupOrAsk(msgs));
      const amb = byName.ambiguous;
      const cap = (x) => x.replace(/\b([a-z])/g, (c) => c.toUpperCase());
      if (amb.length) lines.push(`Plan names not matched: ${amb.map((a) => `${cap(a.name)} (${a.ids.join(' or ')})`).join(' | ')}.`);
      // Only an ambiguous name: the plans already on the grid stay as they are (no carrier swap) until she gives the ID.
      if (amb.length && !byName.ids.length) {
        const wkB = workupFacts(msgs.slice(0, i + 1));
        const base = wkB && wkB.plans.length ? wkB.plans : LW.lastTablePlanIds(msgs.slice(0, i + 1));
        if (base.length) {
          const nm = (id) => { const row = gridRowFor(id, ''); return row ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim()) : id; };
          lines.push(`Named plan set: ${base.map((id) => `${nm(id)} (${id})`).join('; ')}.`);
          break;
        }
      }
    }
    // "only PPOs" / "show me the PPOs" / "compare all HMOs" / "top 5 PPOs" in her NEWEST message: rank every plan of that
    // type in her county on her doctors and meds — top 5, or all of them when the county has 5 or fewer. Before, these
    // re-sent the saved table or fell back to HMOs (Robert and Andrea, 2026-10-19).
    // Her answer to the doctor-match question under that table keeps the ranking she asked for (rankAskAt).
    const typeAsk = i === rankAskAt(msgs) ? planTypeAsk(t) : null;
    if (typeAsk) {
      // Same lines as the compare card's plan-type ask (planTypeAskLines, compareJobs.askTextFor).
      const block = planTypeAskLines(typeAsk, {
        current: currentPlanOf(msgs.slice(0, i + 1)),
        excluded: excludedCarriers(msgs.slice(0, i + 1)),
        zip: /\b3\d{4}\b/.test(lines.join('\n')) ? '' : newestZip(msgs.slice(0, i + 1)),
      });
      lines.push(...block.lines);
      if (block.current && !/^Her current plan:/m.test(lines.join('\n'))) lines.unshift(block.current);
      break;
    }
    // "Doctors Select" / "drs select" / "dr select" / "DrSelect" lock to that named plan
    // (H4140-023 DrSelect-SFL), never the whole Doctors HealthCare carrier / DrMax-Dade
    // H4140-022 (Yahoska, 2026-12-01). Mixed with a named carrier (Humana) → shop that
    // carrier and pin Select. "Doctors Health" stays a whole-carrier ask.
    const lastUserIdx = msgs.map((x) => x && x.role).lastIndexOf('user');
    // A keep-the-same-N-plans list (or 2+ typed IDs) that happens to say DrSelect-SFL H4140-023
    // is that named set, not a Select-only lock that would drop DrMax H4140-022.
    const typedIdsInMsg = [...String(t || '').matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((x) => x[1].toUpperCase().slice(0, 9));
    const selectIsListedId = typedIdsInMsg.length >= 2 || /\bkeep(?:ing)?\s+(?:the\s+)?same\b/i.test(t);
    const selectPlan = i === lastUserIdx && !selectIsListedId && R.doctorsSelectAsked(t)
      ? R.doctorsSelectPlanForCounty(R.countyFromAsk(t) || R.countyFromAsk(msgs.map(messageText).join('\n')))
      : null;
    if (selectPlan) {
      const addOnly = /\b(?:add|include|plus|put)\b/i.test(t)
        && !/\b(?:check|compare|show\s+me|show|search|look\s*up|look\s+at)\b/i.test(t);
      if (!(addOnly && !carriers.length)) {
        const unmatchedSelect = R.carriersUnresolved(t);
        if (unmatchedSelect.length) lines.push(`Carriers not recognized: ${unmatchedSelect.join(' | ')}.`);
        const current = currentPlanOf(msgs.slice(0, i + 1));
        if (current.length && !/^Her current plan:/m.test(lines.join('\n'))) lines.unshift(`Her current plan: ${current.join(', ')}.`);
        if (carriers.length) {
          lines.push(`Carriers requested: ${carriers.join(', ')}.`);
          lines.push(`Include plans: ${selectPlan.planId}.`);
        } else {
          const set = [];
          const add = (p) => { if (p && p.planId && !set.some((x) => x.planId.slice(0, 9) === String(p.planId).slice(0, 9))) set.push(p); };
          const nameOf = (id) => {
            const row = gridRowFor(id, '');
            return row ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim()) : id;
          };
          current.forEach((id) => add({ planId: id, name: nameOf(id) }));
          add(selectPlan);
          lines.push(`Named plan set: ${set.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
        }
        break;
      }
    }
    const addSet = require('./loadedWorkup').workupPlanAddSet(t, msgs.slice(0, i + 1));
    if (addSet.length) {
      if (addSet.added && addSet.added.length) lines.push(`Plans she added: ${addSet.added.join(', ')}.`);
      lines.push(`Named plan set: ${addSet.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
      break;
    }
    const editSet = workupCarrierEditSet(t, msgs.slice(0, i + 1));
    if (editSet.length) {
      lines.push(`Named plan set: ${editSet.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
      break;
    }
    // "remove healthsun and humana from comparison" on the table on screen (no loaded-workup carrier edit).
    if (LW.isComparisonRemoval(t)) {
      const tablePlans = tablePlansFor(msgs.slice(0, i + 1));
      if (tablePlans.length) {
        const rm = LW.planRemovals(t, tablePlans, currentPlanOf(msgs.slice(0, i + 1)));
        if (rm.remove.length) {
          const remaining = tablePlans.filter((p) => !rm.remove.some((id) => String(id).toUpperCase().slice(0, 9) === p.planId.slice(0, 9)));
          if (remaining.length) lines.push(`Named plan set: ${remaining.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
          break;
        }
      }
    }
    const typeSet = planTypeSetFromAsk(t, msgs.slice(0, i + 1));
    if (typeSet.length || (typeSet.misses && typeSet.misses.length)) {
      const county = R.countyFromAsk(t) || R.countyFromAsk(msgs.map(messageText).join('\n'));
      for (const miss of typeSet.misses || []) {
        lines.push(`⚠️ ${miss.carrier}: no eligible ${miss.label || miss.type} plan in ${miss.county || county} on the THEI grid.`);
      }
      if (typeSet.length) lines.push(`Named plan set: ${typeSet.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
      break;
    }
    // "yeah run her drs on the csnps with cardiovascular disorders": the agent confirms the condition —
    // rank the county's C-SNPs for that condition, current plan pinned (Maura, 2026-10-07).
    const csnpRun = R.csnpRunAsk(t);
    if (RANK_ASK_RE.test(t) || csnpRun) {
      const excluded = excludedCarriers(msgs.slice(0, i + 1));
      if (excluded.length) lines.push(`Carriers excluded: ${excluded.join(', ')}.`);
      lines.push('Rank all eligible plans.');
      if (csnpRun) {
        const conds = R.conditionsIn(t);
        lines.push(`Run C-SNPs${conds.length ? ` for ${conds.join(' / ')}` : ''} — agent-confirmed condition.`);
        if (!/\btop\s+\d\b/i.test(t)) lines.push('Top 4.');
      }
      const top = (t.match(/\btop\s+(\d)\b/i) || [])[1];
      if (top) lines.push(`Top ${top}.`);
      const include = [];
      for (const m of t.matchAll(/\b(?:include|including|add|plus|also)\s+([^.;\n]+)/gi)) {
        const ids = [...namedPlansFromAsk(m[1], askConstraints(m[1])).map((pl) => pl.planId), ...gridPlansByName(m[1], R.countyFromAsk(t))];
        for (const id of ids) if (!include.some((x) => x.slice(0, 9) === id.slice(0, 9))) include.push(id);
      }
      if (include.length) lines.push(`Include plans: ${include.join(', ')}.`);
      const current = currentPlanOf(msgs.slice(0, i + 1));
      if (current.length && !/^Her current plan:/m.test(lines.join('\n'))) lines.unshift(`Her current plan: ${current.join(', ')}.`);
      if (!/\b3\d{4}\b/.test(lines.join('\n'))) {
        const zip = newestZip(msgs.slice(0, i + 1));
        if (zip) lines.push(`ZIP ${zip}.`);
      }
      break;
    }
    const other = !R.isExclusivePlanSet(t) && !LW.isComparisonRemoval(t) && (R.carriersRejected(t).length > 0 || R.wantsOtherCarrier(t));
    if (other) {
      const excluded = excludedCarriers(msgs.slice(0, i + 1));
      if (excluded.length) lines.push(`Carriers excluded: ${excluded.join(', ')}.`);
      if (carriers.length) lines.push(`Carriers requested: ${carriers.join(', ')}.`);
      else lines.push('Wants another carrier.');
      if (R.carriersUnresolved(t).length) lines.push(`Carriers not recognized: ${R.carriersUnresolved(t).join(' | ')}.`);
      const current = currentPlanOf(msgs.slice(0, i + 1));
      if (current.length && !/^Her current plan:/m.test(lines.join('\n'))) lines.unshift(`Her current plan: ${current.join(', ')}.`);
      if (!/\b3\d{4}\b/.test(lines.join('\n'))) {
        const zip = newestZip(msgs.slice(0, i + 1));
        if (zip) lines.push(`ZIP ${zip}.`);
      }
      break;
    }
    // Two or more typed IDs in this message lock the set. A carrier word ("also show Solis")
    // must not replace them with that carrier's core plan (Carla Nguyen, 2026-10-26).
    // Emit the set from THIS message only — a loaded spouse/prior workup's extras never ride along.
    const idsNamed = new Set((t.match(/\b[HR]\d{4}-\d{3}/gi) || []).map((x) => x.toUpperCase())).size;
    if (idsNamed >= 1 && (idsNamed >= 2 || R.isExclusivePlanSet(t))) {
      // A fresh "compare X with Y" / "look only at X, Y, Z. No other plans" locks the set.
      // "add X and Y" / "do they take X and Y?" do not.
      const exclusive = R.isExclusivePlanSet(t);
      const replaceSet = exclusive || (/\b(?:compare|show|use|run|go with|lets? do|look\s+only)\b/i.test(t)
        && !/\b(?:add|include)\b/i.test(t)
        && !/\b(?:do they take|does (?:he|she|it) take|what (?:is|are)|how much)\b/i.test(t));
      if (replaceSet) {
        const namedOnly = namedPlansFromAsk(t, askConstraints(t));
        if (namedOnly.length) {
          // Exclusive "only A, B, C" is still current plan + exactly those plans — never drop current.
          const cur = currentPlanOf(msgs.slice(0, i + 1));
          const set = [];
          const add = (p) => { if (p && p.planId && !set.some((x) => x.planId.slice(0, 9) === String(p.planId).slice(0, 9))) set.push(p); };
          const named = (id) => {
            const hit = namedOnly.find((p) => p.planId.slice(0, 9) === id.slice(0, 9));
            if (hit && hit.name && hit.name !== hit.planId) return hit;
            const row = gridRowFor(id, '');
            if (row) return { planId: id, name: carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim() };
            const typed = (t.match(new RegExp(`(?:current(?:ly)?(?:\\s+plan)?(?:\\s+is)?|is\\s+on)\\s+([A-Za-z][A-Za-z&'’ .-]{2,60}?)\\s*\\(?${id.slice(0, 9)}`, 'i')) || [])[1];
            return { planId: id, name: (typed && typed.trim()) || (hit && hit.name) || id };
          };
          cur.forEach((id) => add(named(id)));
          namedOnly.forEach(add);
          // Extra carrier next to typed IDs ("…H5420-001, H4140-022, and Devoted"): keep the IDs
          // and ask "Which Devoted plan?". Never drop the carrier. Never invent a plan ID for it
          // (Carla Nguyen: "also show Solis" must not add H0982-007).
          const extraCarriers = R.extraCarriersBesideIds(t).filter((name) => {
            return !set.some((p) => R.carrierOfPlan(p) === name || carrierOf(`${p.name} ${p.planId}`) === name);
          });
          lines.push(`Named plan set: ${set.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
          if (exclusive) lines.push('Exclusive named plan set.');
          for (const name of extraCarriers) lines.push(`Which plan: ${name}.`);
        }
      }
      if (idsNamed >= 2 || exclusive) break;
    }
    // Unmatched names are always said, even with no recognized carrier and even in lowercase
    // (Yahoska, 2026-12-01). Never invent a plan to fill the gap — keep the current / saved set.
    const unmatched = R.carriersUnresolved(t);
    if (carriers.length || unmatched.length) {
      if (carriers.length) lines.push(`Carriers requested: ${carriers.join(', ')}.`);
      // A name she listed that matches no carrier is said, never dropped (Robin Forte, 2026-10-17).
      if (unmatched.length) lines.push(`Carriers not recognized: ${unmatched.join(' | ')}.`);
      // Her current plan stays a column in a carrier ask (Doctors HealthCare dropped H1045-001 — Enrique, 2026-10-07).
      const current = currentPlanOf(msgs.slice(0, i + 1));
      if (current.length && !/^Her current plan:/m.test(lines.join('\n'))) lines.unshift(`Her current plan: ${current.join(', ')}.`);
      if (unmatched.length && !carriers.length) {
        const wkU = workupFacts(msgs.slice(0, i + 1));
        const ids = (wkU && wkU.plans.length) ? wkU.plans : current;
        if (ids.length && !lines.some((l) => /^Named plan set:/m.test(l))) {
          const nm = (id) => {
            const row = gridRowFor(id, '');
            return row ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim()) : id;
          };
          lines.push(`Named plan set: ${ids.map((id) => `${nm(id)} (${id})`).join('; ')}.`);
        }
      }
      break;
    }
    // A message that names plan IDs decides the columns — "lets do H5420-014, H4140-022, …" needs no verb.
    if (idsNamed && /\b(compare|show|add|instead|vs|do|use|run|go with|check|re-?check|re-?run|verify)\b/i.test(t)) break;
  }
  // Doctor-only confirm or remove: lock the last table's columns. Without this, the follow-up has no plan IDs,
  // selectComparison re-shops, and a plan like HealthSun H5431-001 can drop off (Carol Anier, 2026-11-25).
  if (!lines.some((l) => /^Named plan set:/m.test(l))) {
    const lastIdx = msgs.map((x) => x && x.role).lastIndexOf('user');
    const lastT = lastIdx >= 0 ? messageText(msgs[lastIdx]) : '';
    if (isDoctorOnlyColumnFollowUp(lastT, msgs)) {
      const tablePlans = tablePlansFor(msgs);
      if (tablePlans.length) {
        lines.push(`Named plan set: ${tablePlans.map((pl) => `${pl.name} (${pl.planId})`).join('; ')}.`);
      }
    }
  }
  // Plan removals in her newest message that are not exact (a typo, a name not in the table) are asked, never guessed
  // or ignored; her "yes" to "Did you mean remove X (ID)?" drops that ID (Evelyn Nieves, 2026-10-20).
  lines.push(...planRemovalAskLines(msgs));
  // The plan type comes from her newest message only (askConstraints reads this line, not the older messages).
  lines.push(planTypeLine(msgs));
  // Accepted med aliases persist the same way doctor substitutions do: "xcopi = Xcopri" replaces the original row
  // after it scrolls out of the last-4 window (Georgie, 2026-11-07).
  {
    const seed = [];
    for (const m of msgs) {
      if (!m || m.role !== 'user') continue;
      const raw = messageText(m);
      if (!/\b(?:meds?|medications?|rx|drugs?|prescriptions?)\s*:/i.test(raw) && !/structured facts only/i.test(raw)) continue;
      for (const name of R.medsFromAsk(raw)) {
        if (name && !seed.some((x) => R.sameDrug(x, name) || LW.medHead(x) === LW.medHead(name))) seed.push(name);
      }
    }
    const seenSub = new Set();
    for (let i = 0; i < msgs.length; i += 1) {
      const m = msgs[i];
      if (!m || m.role !== 'user') continue;
      const tUser = messageText(m);
      const prevA = [...msgs.slice(0, i)].reverse().find((x) => x && x.role === 'assistant');
      const subs = [
        ...LW.medSubstitutionsIn(tUser, seed),
        ...LW.acceptedNameCheckMeds(tUser, prevA ? messageText(prevA) : '', seed),
      ];
      for (const [from, to] of subs) {
        const key = `${LW.medHead(from)}=>${LW.medHead(to)}`;
        if (seenSub.has(key)) continue;
        seenSub.add(key);
        lines.push(`Med substitution: ${from} => ${to}.`);
        seed.forEach((x, k) => {
          if (LW.medHead(x) === LW.medHead(from) || (typeof LW.medBrandRelated === 'function' && LW.medBrandRelated(x, from))) seed[k] = to;
        });
        if (!seed.some((x) => LW.medHead(x) === LW.medHead(to))) seed.push(to);
      }
      const adds = typeof LW.medAddsIn === 'function' ? LW.medAddsIn(tUser) : [];
      for (const add of adds) {
        const relatedAt = seed.findIndex((x) => LW.medHead(x) === LW.medHead(add) || (typeof LW.medBrandRelated === 'function' && LW.medBrandRelated(x, add)));
        if (relatedAt >= 0) {
          const next = typeof LW.withInheritedStrength === 'function' ? LW.withInheritedStrength(seed[relatedAt], add) : add;
          if (seed[relatedAt] !== next) lines.push(`Med substitution: ${seed[relatedAt]} => ${next}.`);
          seed[relatedAt] = next;
          continue;
        }
        const inherit = seed.find((x) => typeof LW.medBrandRelated === 'function' && LW.medBrandRelated(x, add));
        const labeled = inherit && typeof LW.withInheritedStrength === 'function' ? LW.withInheritedStrength(inherit, add) : add;
        seed.push(labeled);
      }
    }
  }
  return lines.join('\n');
}

const REMOVAL_YES_RE = /^\s*(?:y|ya|yes|yeah|yep|yup|si|sí|correct|confirm(?:ed)?|ok(?:ay)?|right|do it|that one|exactly)\b[\s!.]*$/i;
const REMOVAL_Q_RE = /Did you mean remove (.+?) \(([HR]\d{4}-\d{3}[A-Z]?)\)\? \(yes\/no\)/;
function tablePlansFor(msgs) {
  const LW = require('./loadedWorkup');
  const wk = workupFacts(msgs);
  const shown = LW.lastTablePlanIds(msgs);
  const ids = shown.length ? shown : (wk ? wk.plans : []);
  return ids.map((id) => {
    const row = gridRowFor(id, '');
    return { planId: String(id).toUpperCase(), name: row ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim()) : String(id) };
  });
}
function planRemovalAskLines(msgs) {
  const LW = require('./loadedWorkup');
  const lastUser = msgs.map((x) => x && x.role).lastIndexOf('user');
  if (lastUser < 0) return [];
  const t = joinWrappedQuotes(messageText(msgs[lastUser]));
  if (isWorkupMessage(t)) return [];
  const before = msgs.slice(0, lastUser);
  // Every "yes" to a removal question in the thread, not only the newest message: the drop persists after it scrolls
  // out of the ask window — unless she named that plan again later (an add wins).
  const drops = [];
  msgs.forEach((m, k) => {
    if (!m || m.role !== 'user' || !REMOVAL_YES_RE.test(messageText(m))) return;
    const prev = [...msgs.slice(0, k)].reverse().find((x) => x && x.role === 'assistant');
    const q = prev && messageText(prev).match(REMOVAL_Q_RE);
    if (!q) return;
    const id9 = q[2].toUpperCase().slice(0, 9);
    const readded = msgs.slice(k + 1).some((x) => x && x.role === 'user' && messageText(x).toUpperCase().includes(id9));
    if (!readded) drops.push(`Confirmed plan removal: ${q[2]} (${q[1]}).`);
  });
  // "yes" to "Did you mean famotidine for "famotdidine"?": answered, never asked again.
  msgs.forEach((m, k) => {
    if (!m || m.role !== 'user' || !REMOVAL_YES_RE.test(messageText(m))) return;
    const prev = [...msgs.slice(0, k)].reverse().find((x) => x && x.role === 'assistant');
    for (const q of (prev ? messageText(prev) : '').matchAll(/Did you mean ([^?\n]+?) for "[^"]+"\? \(yes\/no\)/g)) drops.push(`Med spelling confirmed: ${q[1]}.`);
  });
  if (REMOVAL_YES_RE.test(t)) return drops;
  if (LW.isDoctorLikeRemoval(t)) {
    return drops;
  }
  const plans = tablePlansFor(before);
  if (!plans.length) return [];
  const wk = workupFacts(before);
  const tableDocs = (LW.lastDoctorTableResults(before).rows || []).map((r) => r.displayName || r.name);
  const skip = [...(wk ? wk.doctors : []), ...tableDocs, ...(wk ? wk.meds || [] : []), ...R.medsFromAsk(t)].map((x) => String(x || '').toLowerCase().split(/\s+[-–—(]/)[0].trim()).filter((x) => x.length >= 4);
  const rm = LW.planRemovals(t, plans, wk ? wk.current : currentPlanOf(before), { skip });
  const qs = LW.planRemovalLines(rm, plans);
  return [...drops, ...(qs.length ? [`Plan removal questions: ${qs.join(' | ')}`] : [])];
}
// A med name RxNorm auto-corrected ("famotdidine" → famotidine): the row is priced and marked "verify", and Max asks
// once — never a silent swap (standing rule, Yahoska 2026-10-20). Gone once she types the corrected name or says yes.
function drugSpellingQuestions(drugs, askText) {
  // Known agent typos (Diatalezen / Troujeo) are auto-corrected and replace the typed row —
  // never a "Did you mean" plus a duplicate ❔ (Yahoska / Mr. Paredes, 2026-12-03).
  const blob = String(askText || '');
  const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const asked = [];
  const skip = new Set();
  const spellings = D.AGENT_MED_SPELLINGS || {};
  for (const m of drugs || []) {
    const raw = String(m.inputName || (m.nameCheck && m.nameCheck.input) || m.drugName || '').trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (skip.has(key)) continue;
    const head = key.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)[0] || '';
    if (spellings[head] || m.nameCorrection) {
      skip.add(key);
      continue;
    }
    const nc = m.nameCorrection;
    if (nc && nc.from && nc.to) {
      skip.add(String(nc.from).toLowerCase());
      continue;
    }
    const check = m.nameCheck;
    const sug = String((check && check.suggestion) || m.suggestion || '').trim();
    const lookup = String(m.lookupName || m.drugName || '').trim().toLowerCase();
    if (sug && lookup && lookup === sug.toLowerCase() && (!check || check.status === 'corrected' || check.status === 'exact')) {
      skip.add(key);
      continue;
    }
    if (!check || (check.status !== 'ambiguous' && check.status !== 'not_found')) continue;
    if (!sug) {
      if (!/couldn't match|check the spelling/i.test(blob)) asked.push(`I couldn't match "${raw}" to a drug name. Check the spelling?`);
      skip.add(key);
      continue;
    }
    if (new RegExp(`Did you mean[\\s\\S]{0,40}\\b${esc(sug)}\\b[\\s\\S]{0,40}${esc(raw)}`, 'i').test(blob)) continue;
    if (new RegExp(`\\b${esc(raw)}\\b[\\s\\S]{0,60}\\b${esc(sug)}\\b`, 'i').test(blob)
      && /\b(?:yes|yeah|yep|correct|right|is|=|→|->|mapped|confirmed)\b/i.test(blob)) continue;
    asked.push(`Did you mean **${sug}** for "${raw}"?`);
    skip.add(key);
  }
  return asked;
}
const LW_planAddSet = (t, msgs) => require('./loadedWorkup').workupPlanAddSet(t, msgs);
function planRemovalQuestions(askText) {
  const line = ((String(askText || '').match(/^Plan removal questions:\s*([^\n]+)$/gm) || []).pop() || '').replace(/^Plan removal questions:\s*/, '');
  return line.split(' | ').map((x) => x.trim()).filter(Boolean);
}

/** Carriers she ruled out and has not asked for again since (oldest → newest). */
function excludedCarriers(msgs) {
  const out = new Set();
  for (const m of msgs) {
    if (!m || m.role !== 'user') continue;
    const t = messageText(m);
    for (const c of R.carriersRequested(t)) out.delete(c);
    for (const c of R.carriersRejected(t)) out.add(c);
  }
  return [...out];
}

/** Current plan from what she typed, else the loaded workup's "Current plan:" line. */
function currentPlanOf(msgs) {
  const typed = currentPlanIdsIn(msgs.filter((x) => x && x.role === 'user' && !/structured facts only/i.test(messageText(x))).map(messageText).join('\n'));
  if (typed.length) return typed;
  const wk = workupFacts(msgs);
  return wk ? wk.current : [];
}

/** Her client's current plan IDs ("current plan UHC Preferred H1045-001", "Her current plan: …"). */
function currentPlanIdsIn(text0) {
  const text = normalizeTypedPlanIds(text0);
  const ids = [];
  const re = /\b(?:current(?:ly)?(?:\s+plan)?|is\s+on|stay(?:ing)?\s+on|her\s+plan|his\s+plan)\b[^.\n]{0,60}?\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi;
  for (const m of String(text || '').matchAll(re)) {
    // "compare her current plan with Humana H1036-054C" — that ID is the other side, not hers.
    if (/\b(?:with|vs\.?|versus|against|to|and|or|instead)\b/i.test(m[0].slice(0, m[0].length - m[1].length))) continue;
    const id = m[1].toUpperCase();
    if (!ids.some((x) => x.slice(0, 9) === id.slice(0, 9))) ids.push(id);
  }
  return ids;
}

function newestZip(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    const z = (messageText(m).match(/\b(3[234]\d{3})\b/) || [])[1];
    if (z) return z;
  }
  const wk = workupFacts(msgs);
  return wk && wk.zip ? wk.zip : '';
}



// "show me aetna csnp, aetna core, and her current plan on a grid\" (Maura, 2026-10-07): each part names
// a plan TYPE of a carrier. Those plans are the columns — never dropped for eligibility, nothing added.
const PLAN_TYPE_RE = /\b(c-?snps?|chronic(?:\s+care)?|d-?snps?|dual|core|flagship|hmo|ppo)\b/i;
function planTypeSetFromAsk(text, msgs) {
  const t = String(text || '');
  if (/structured facts only/i.test(t) || /\b[HR]\d{4}-\d{3}/i.test(t)) return [];
  const parts = t.split(/,|;|\band\b|&|\bplus\b|\bvs\.?\b|\bversus\b/i).map((x) => x.trim()).filter(Boolean);
  const sharedType = (t.match(PLAN_TYPE_RE) || [])[1] || '';
  const typed = parts.filter((x) => carrierKey(x) && (PLAN_TYPE_RE.test(x) || sharedType));
  if (!typed.length) return [];
  const county = R.countyFromAsk(t) || R.countyFromAsk(msgs.map(messageText).join('\n'));
  const wk = workupFacts(msgs);
  const rows = R.gridPlansForCounty(county);
  const out = [];
  const misses = [];
  const add = (id, name) => {
    const key = String(id).toUpperCase().slice(0, 9);
    if (key && !out.some((x) => x.planId.slice(0, 9) === key)) out.push({ planId: key, name: name || key });
  };
  const nameOf = (row) => (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim());
  const typeLabel = (type) => (/c-?snp|chronic/i.test(type) ? 'C-SNP/chronic' : type);
  for (const part of parts) {
    if (/\b(current|existing|her|his)\s+plan\b/i.test(part) && !carrierKey(part)) {
      for (const id of currentPlanOf(msgs)) { const row = gridRowFor(id, county); add(id, row ? nameOf(row) : id); }
      continue;
    }
    const carrier = carrierKey(part);
    const type = (part.match(PLAN_TYPE_RE) || [])[1] || sharedType;
    if (!carrier || !type) continue;
    const mine = rows.filter((r) => R.carrierOfPlan(r) === carrier);
    let hits = [];
    if (/c-?snp|chronic/i.test(type)) hits = mine.filter((r) => R.snpKind(r) === 'csnp');
    else if (/d-?snp|dual/i.test(type)) hits = mine.filter((r) => R.snpKind(r) === 'dsnp');
    else if (/ppo/i.test(type)) hits = mine.filter((r) => /ppo/i.test(String(r.type || '')));
    else {
      // Core: a grid plan named "Core", else her saved plan of that carrier, else the carrier's core HMO.
      hits = mine.filter((r) => /\bcore\b/i.test(String(r.planName || '')) && !R.snpKind(r));
      if (!hits.length && wk) hits = mine.filter((r) => wk.plans.includes(String(r.planId).toUpperCase().slice(0, 9)) && !R.snpKind(r));
      if (!hits.length) hits = mine.filter((r) => corePlanIdsFor(carrier, county).includes(String(r.planId).toUpperCase().slice(0, 9)));
    }
    if (!hits.length) misses.push({ carrier, type, county, label: typeLabel(type) });
    else hits.slice(0, 3).forEach((r) => add(r.planId, nameOf(r)));
  }
  out.misses = misses;
  return out;
}


// "CAN YOU PLEASE RUN THIS SEARCH FOR HUMANA PPO Humana Choice H7617-107 AND Humana Choice Giveback H7617-110" /
// "add Humana Choice Giveback" / "check H7617-107 too": she names plans to run her doctors and meds on. The server
// re-runs the comparison with those plans added — the model alone re-sent its previous table with neither plan in it
// (Robert and Andrea, 2026-10-19). Returns the plan IDs she named ([] when the message is not a plan ask).
const PLAN_ASK_RE = /\b(?:check|re-?check|re-?run|run|search|look\s*(?:up|at)|verify|add|include|plus|show|compare|price|try|see|put)\b/i;
function namedPlanAskIds(text, msgs) {
  const t = normalizeTypedPlanIds(String(text || ''));
  if (!t.trim() || isWorkupMessage(t) || !PLAN_ASK_RE.test(t)) return [];
  if (/^\s*(?:remove|drop|delete|take\s+out|get\s+rid\s+of|without|no\s+more)\b/i.test(t)) return [];
  const ids = [...new Set([...t.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase()))];
  const county = countyFromWorkupOrAsk(msgs);
  const byName = planNamesInAsk(t, county);
  const merged = [...new Set([...ids, ...byName.ids])];
  // An ambiguous name still re-runs: the follow-up bubble asks which plan ID she meant.
  return merged.length ? merged : byName.ambiguous.length ? ['a plan name that matches more than one plan'] : gridPlansByName(t, county);
}

// A message that adds doctors to the ones she has ("add Dr. Waddah Allaf", "Also add Dr. X and Dr. Y").
const ADD_DOCTORS_RE = /^\s*(?:(?:pls|please|can\s+you|could\s+you|also|and)\s+)*(?:add|include|plus)\b/i;

/**
 * Every doctor she had before user message i: the newest earlier list (a "Doctors:" line or a plain "Dr. …" list) —
 * itself built on the list before it when it was an "add" — else the loaded workup's doctors. Removals ("remove Dr. X")
 * and corrections ("X = Y") typed in between apply.
 */
function doctorListBefore(msgs, i, depth = 0) {
  const { parseCompareAsk } = require('./compareJobs'); // lazy: compareJobs requires this file
  const wk = workupFacts(msgs.slice(0, i));
  for (let j = i - 1; j >= 0 && depth < 8; j -= 1) {
    const m = msgs[j];
    if (!m || m.role !== 'user') continue;
    const t = messageText(m);
    if (isWorkupMessage(t)) break;
    const labeled = /\b(?:doctors?|drs?|providers?)\s*:/i.test(t);
    const isAdd = ADD_DOCTORS_RE.test(t);
    const titled = /\b(?:dr|dra|doctor)\.?\s+[A-Za-z]/i.test(t);
    if (!labeled && !titled) continue;
    // "X = Dr. Y, …" is a mapping, not a new doctor list (Mr. Paredes / Yahoska, 2026-12-03).
    if (doctorEqualsCorrections(t).length) continue;
    const f = parseCompareAsk(t);
    if (!f.doctors.length || (!labeled && !isAdd && f.doctors.length < 2)) continue;
    let names = f.doctors.map((d) => d.name);
    if (isAdd) {
      const base = doctorListBefore(msgs, j, depth + 1);
      names = [...base.filter((b) => !names.some((nm) => plainWords(nm).join(' ') === plainWords(b).join(' '))), ...names];
    }
    const between = msgs.slice(j + 1, i).filter((x) => x && x.role === 'user').map(messageText);
    const removals = between.flatMap(doctorRemovalClauses);
    if (removals.length) names = names.filter((nm) => !removedByClauses(nm, removals));
    for (const [from, to] of between.flatMap((t2) => substitutionsIn(t2, names))) names = names.map((nm) => (sameDoctorName(nm, from) ? to : nm));
    return names;
  }
  return wk ? wk.doctors.slice() : [];
}

function comparisonFollowUp(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const lastUserAt0 = msgs.map((m) => m && m.role).lastIndexOf('user');
  const latest0 = lastUserAt0 >= 0 ? messageText(msgs[lastUserAt0]) : '';
  // Export / Excel / PDF (even mixed with other words) never re-runs doctors
  // (Theresa Chamberlain, 2026-12-04: every export turn logged "doctor corrections").
  if (isExportAsk(latest0)) return null;
  const out = comparisonFollowUpRaw(messages);
  if (!out || !Array.isArray(out.doctors)) return out;
  const lastUserAt = lastUserAt0;
  const latest = latest0;
  const respelled = respelledDoctors(latest, out.doctors);
  const wkNpis = (workupFacts(msgs) || {}).npis || {};
  const npis0 = { ...wkNpis, ...(out.npis || {}) };
  out.doctors.forEach((d, k) => { if (respelled[k] !== d && npis0[d]) { npis0[respelled[k]] = npis0[d]; delete npis0[d]; } });
  // Doctors she resolved earlier in this thread stay resolved on every re-run (plan swap, filter, rank, card).
  const res = applyDoctorResolutions(respelled, threadDoctorResolutions(msgs, lastUserAt), npis0);
  const same = res.doctors.length === out.doctors.length && res.doctors.every((d, k) => d === out.doctors[k])
    && Object.keys(res.npis).length === Object.keys(out.npis || {}).length && Object.keys(res.npis).every((k) => (out.npis || {})[k] === res.npis[k]);
  if (same) return out;
  const changedNames = !(res.doctors.length === out.doctors.length && res.doctors.every((d, k) => d === out.doctors[k]));
  return { ...out, doctors: res.doctors, reason: changedNames ? `${out.reason} + doctor corrections` : out.reason, ...(Object.keys(res.npis).length ? { npis: res.npis } : {}) };
}

function comparisonFollowUpRaw(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const lastUserAt = msgs.map((m) => m && m.role).lastIndexOf('user');
  if (lastUserAt < 0) return null;
  const latest = messageText(msgs[lastUserAt]);
  const reasons = [];
  if (acceptedInNetworkSearchOffer(msgs, lastUserAt)) {
    const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
    const doctors = (wk && wk.doctors.length) ? wk.doctors : [];
    if (doctors.length) {
      reasons.push('search other 2027 plans where the doctor is in network');
      return { reason: reasons.join(' + '), doctors, zip: (wk && wk.zip) || newestZip(msgs.slice(0, lastUserAt + 1)) };
    }
  }
  const planAsk = namedPlanAskIds(latest, msgs.slice(0, lastUserAt + 1));
  const carriers = R.carriersRequested(latest);
  if (carriers.length) reasons.push(`carriers asked: ${carriers.join(', ')}`);
  const rejected = R.carriersRejected(latest);
  const wantsOther = !R.isExclusivePlanSet(latest) && !LW.isComparisonRemoval(latest) && (rejected.length > 0 || R.wantsOtherCarrier(latest));
  if (wantsOther) reasons.push(`another carrier${rejected.length ? ` (not ${rejected.join(', ')})` : ''}`);
  if (WANTS_ALTERNATIVES_RE.test(latest) && !R.isExclusivePlanSet(latest)
    && !/\bleave\b[^.\n]{0,160}\b[HR]\d{4}-\d{3}/i.test(latest)
    && !(typeof LW.medAddsIn === 'function' && LW.medAddsIn(latest).length)
    && !/\b(?:replace|swap|change)\s+(?:with|wiht|for)\b/i.test(latest)) {
    const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
    if (wk && wk.doctors.length >= 1 && wk.plans.length) {
      reasons.push('alternatives to her saved plan');
      return { reason: reasons.join(' + '), doctors: wk.doctors, zip: wk.zip };
    }
  }
  // "Find the plans that cover the most of her 5 doctors" on a loaded workup: rank with the saved doctors
  // (full names; their saved NPIs are reused by lookup_provider_network).
  if (R.csnpRunAsk(latest)) reasons.push('run C-SNPs (agent-confirmed condition)');
  // "only PPOs" / "compare all HMOs": a ranking of that plan type — the server re-runs it, never the saved table.
  const typeAsk = planTypeAsk(latest);
  if (typeAsk) reasons.push(`${typeAsk.type.toUpperCase()}s only`);
  if ((RANK_ASK_RE.test(latest) || R.csnpRunAsk(latest) || typeAsk) && !/\b(?:doctors?|drs?|providers?)\s*:/i.test(latest)) {
    const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
    if (wk && wk.doctors.length >= 2) {
      if (RANK_ASK_RE.test(latest) || typeAsk) reasons.push('rank all plans by her doctors');
      // A doctor she already confirmed from the "No exact match" candidates is that provider here too — counted in the
      // ranking, not ❔ not confirmed again (Robert and Andrea, 2026-10-19).
      const picked = pickedDoctors(msgs, lastUserAt, wk.doctors);
      return { reason: reasons.join(' + '), doctors: picked.doctors, zip: newestZip(msgs.slice(0, lastUserAt + 1)) || wk.zip, ...(Object.keys(picked.npis).length ? { npis: picked.npis } : {}) };
    }
  }
  const prevAssistant = msgs.slice(0, lastUserAt).reverse().find((m) => m && m.role === 'assistant');
  if (prevAssistant && askedQuestions(messageText(prevAssistant)).filter(Boolean).length && Object.keys(numberedAnswers(latest)).length) {
    reasons.push('numbered answers');
  }
  // Doctors + ZIP from the newest user message that listed them ("Doctors: …").
  const { parseCompareAsk } = require('./compareJobs'); // lazy: compareJobs requires this file
  for (let i = lastUserAt; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    const t = messageText(m);
    // A plan ask on a chat whose doctors were typed as a plain list ("Robert and Andrea, 33186, Dr. Nathalie Regalado,
    // Dr. Michael Weitz, …") — no "Doctors:" label: that earlier message is the doctor list.
    const mappingReply = doctorEqualsCorrections(latest).length > 0;
    const plainList = (planAsk.length || typeAsk || isDoctorMatchAnswer(msgs, lastUserAt) || mappingReply) && i < lastUserAt && !isWorkupMessage(t) && /\b(?:dr|dra|doctor)\.?\s+[A-Za-z]/i.test(t)
      && parseCompareAsk(t).doctors.length >= (ADD_DOCTORS_RE.test(t) ? 1 : 2);
    if (!/\b(?:doctors?|drs?|providers?)\s*:/i.test(t) && !plainList) continue;
    if (doctorEqualsCorrections(t).length) continue;
    const f = parseCompareAsk(t);
    if (f.doctors.length < (ADD_DOCTORS_RE.test(t) ? 1 : 2)) return null;
    let names = f.doctors.map((d) => d.name);
    // "Add Dr. Mario del Cid, Dr. Darrel Gachette, …" ADDS to the doctors she already has — it is not the list. Her
    // correction reply after it re-ran only the 5 added names and the table lost the other 3 (Martha Muraglia, 2026-10-20).
    if (ADD_DOCTORS_RE.test(t)) {
      const base = doctorListBefore(msgs, i);
      names = [...base.filter((b) => !names.some((nm) => plainWords(nm).join(' ') === plainWords(b).join(' '))), ...names];
    }
    // Her corrections ("Carlos Sosa = Glenda Sosa"), in the latest message or as answers.
    // Every correction she made after listing the doctors still applies (oldest first).
    const later = msgs.slice(i + 1, lastUserAt + 1).filter((x) => x && x.role === 'user').map(messageText);
    const subs = [
      ...later.flatMap((t2) => substitutionsIn(t2, names)),
      ...[...comparisonAskText(msgs).matchAll(/Doctor substitution: (.+?) => (.+?)\.$/gm)].map((x) => [x[1], String(x[2]).replace(/\s*\((?:NPI\s*)?\d{10}\)\s*$/i, '').replace(/\s+NPI\s+\d{10}\s*$/i, '').trim()]),
    ];
    if (substitutionsIn(latest, names).length) reasons.push('doctor corrections');
    const prevQ = prevAssistant ? messageText(prevAssistant) : '';
    const listedMeds = [...(f.meds || []), ...R.medsFromAsk(t)];
    const medSubs = [
      ...LW.medSubstitutionsIn(latest, listedMeds),
      ...LW.acceptedNameCheckMeds(latest, prevQ, listedMeds),
    ];
    if (medSubs.length) reasons.push('med spelling correction');
    // A candidate she picked from the "No exact match" / "Which X is it?" list: that provider (name + NPI) replaces the doctor she typed.
    const extraText = msgs.slice(0, lastUserAt).filter((x) => x && x.role === 'assistant').map(messageText).join('\n');
    const picks = candidatePicks(prevQ, latest, { extraText });
    const pickNpis = {};
    for (const pk of picks) {
      const from = names.find((nm) => sameDoctorName(nm, pk.asked) || plainWords(nm).join(' ') === plainWords(pk.asked).join(' '));
      if (!from) continue;
      subs.push([from, pk.name]);
      if (pk.npi) pickNpis[pk.name] = pk.npi;
      if (!reasons.includes('doctor corrections')) reasons.push('doctor corrections');
    }
    // "Try Alan Dal Pra" / "its Zubair Ansari" in answer to ONE "No exact match" doctor: that name replaces it, and the
    // other doctors stay in the run (Melmoth Alexander, 2026-10-13: the reply re-ran only the new doctor).
    if (!picks.length && /No exact match for/i.test(prevQ) && !Object.keys(numberedAnswers(latest)).length) {
      const askedNames = [...prevQ.matchAll(/"([^"]+)"\s*—/g)].map((x) => x[1].trim());
      const said = latest.replace(/^\s*(?:try|use|maybe|its|it's|it is|is|=|check|add|change(?:\s+(?:it|him|her|that))?\s+to|switch(?:\s+(?:it|him|her))?\s+to|replace(?:\s+(?:it|him|her))?\s+with|should\s+be|spelled|instead)\s+/i, '').replace(/^dr\.?\s+/i, '').replace(/[.!?]+\s*$/, '').trim();
      const wordsSaid = said.split(/\s+/).filter(Boolean);
      if (askedNames.length === 1 && wordsSaid.length >= 2 && wordsSaid.length <= 5 && /^[A-Za-zÀ-ÿ'.,\- ]+$/.test(said) && !carriers.length) {
        subs.push([askedNames[0], said]);
        reasons.push('doctor corrections');
      }
    }
    // Several "No exact match" doctors and she just types the right name ("Pascual De Santis, MD", "yes, and the
    // endocrinologist is Pascual De Santis"): it goes to the one asked name it plainly resembles.
    if (!picks.length && /No exact match for/i.test(prevQ) && !carriers.length) {
      const asked = [...prevQ.matchAll(/"([^"]+)"\s*—/g)].map((x) => x[1].trim());
      if (asked.length > 1) {
        const letters = (w) => String(w || '').toLowerCase().replace(/[^a-z]/g, '');
        const lev = (x, y) => {
          let row = Array.from({ length: y.length + 1 }, (_, j) => j);
          for (let a = 1; a <= x.length; a += 1) { const cur = [a]; for (let b = 1; b <= y.length; b += 1) cur[b] = Math.min(row[b] + 1, cur[b - 1] + 1, row[b - 1] + (x[a - 1] === y[b - 1] ? 0 : 1)); row = cur; }
          return row[y.length];
        };
        const segs = latest.replace(/,\s*(?:MD|DO|DDS|DMD|DPM|OD|ARNP)\b\.?/gi, '').split(/[\n;.]|\band\b/i);
        for (let seg of segs) {
          seg = seg.replace(/^\s*(?:yes|yep|yeah|ok(?:ay)?|correct|try|use|the\s+[a-z]+\s+(?:is|=)|[a-z]+\s+is)[\s,:-]*/i, '').replace(/^\s*dr\.?\s+/i, '').trim();
          const w = seg.split(/\s+/).filter(Boolean);
          if (w.length < 2 || w.length > 4 || !/^[A-Za-zÀ-ÿ'\- ]+$/.test(seg)) continue;
          const first = letters(w[0]);
          const last = w.slice(1).map(letters).join('');
          const hits = asked.filter((nm) => {
            const t = nm.split(/\s+[-–—]\s+/)[0].split(/\s+/).filter(Boolean);
            if (t.length < 2) return false;
            const af = letters(t[0]);
            const al = t.slice(1).map(letters).join('');
            return lev(first, af) <= 3 && lev(last, al) <= 2;
          });
          if (hits.length === 1 && !subs.some(([f]) => f === hits[0])) { subs.push([hits[0], seg]); if (!reasons.includes('doctor corrections')) reasons.push('doctor corrections'); }
        }
      }
    }
    // "yes" to "did you mean Neeta Jane Erinjeri, MD (…)?" — in this reply or any earlier one: the spelling Max found
    // replaces the name she typed.
    for (let k = i + 1; k < lastUserAt; k += 1) {
      const qa = msgs[k];
      const ua = msgs[k + 1];
      if (!qa || qa.role !== 'assistant' || !ua || ua.role !== 'user') continue;
      const q = messageText(qa);
      const yesText = messageText(ua);
      // A bare "yes" on its own line counts even when her other corrections share the message
      // ("yes\nPasquel … = Dr. Pascual De Santis, MD\nYes, Natalie C Regalado Dc" — Jacqueline Alexander, 2026-10-13).
      const startsYes = /^\s*(?:yes|yep|yeah|correct|ok(?:ay)?)\b/i.test(yesText) || /^\s*(?:yes|yep|yeah|correct|ok(?:ay)?)[.!,]?\s*$/im.test(yesText);
      if (!/No exact match for/i.test(q) || (!startsYes && !/\byes\b/i.test(yesText))) continue;
      for (const x of q.matchAll(/["“]([^"”]+)["”]\s*[—–-]\s*did you mean\s+([^(?]+?)\s*(?:\(|\?)/g)) {
        // "Pascual De Santis MD. yes to Neeta": a yes later in the message counts when it names that doctor.
        if (!startsYes && !yesText.toLowerCase().includes(String(x[2]).trim().split(/\s+/)[0].toLowerCase())) continue;
        const to = x[2].replace(/,\s*(?:MD|DO|DDS|DMD|DPM|OD|ARNP|PA-C?)\b.*$/i, '').trim();
        if (to && !subs.some(([f]) => sameDoctorName(f, x[1]))) { subs.push([x[1].trim(), to]); if (!reasons.includes('doctor corrections')) reasons.push('doctor corrections'); }
      }
    }
    if (WANTS_ALTERNATIVES_RE.test(latest) && /\b[HR]\d{4}-\d{3}[A-Z]?\b/i.test(latest)) reasons.push('alternatives to her current plan');
    // "Confirm the doctor match: Natalie Regalado - Baptist Medical Group → Natalie C Regalado Dc (NPI 1396060109). Right doctor?"
    // + "Yes, Natalie C Regalado Dc": that NPI is looked up on every plan. Re-running the name alone left her
    // unchecked / not confirmed on every column (Jacqueline Alexander, 2026-10-13).
    const confirmed = {};
    for (let k = i + 1; k < lastUserAt; k += 1) {
      const qa = msgs[k];
      const ua = msgs[k + 1];
      if (!qa || qa.role !== 'assistant' || !ua || ua.role !== 'user') continue;
      const yesText = messageText(ua);
      const bareYes = /^\s*(?:yes|yep|yeah|correct|ok(?:ay)?)[.!]?\s*$/i.test(yesText);
      for (const x of messageText(qa).matchAll(/(?:^|[:;\n]\s*)([^:;\n→]+?)\s*→\s*([^(\n→]+?)\s*\(NPI\s*(\d{10})\)/g)) {
        const mw = plainWords(x[2]);
        const last = mw[mw.length - 1] === 'dc' || mw[mw.length - 1] === 'md' ? mw[mw.length - 2] : mw[mw.length - 1];
        const ok = bareYes || yesText.split('\n').some((l) => /\b(?:yes|yeah|yep|correct|right|confirm(?:ed)?)\b/i.test(l)
          && !/\b(?:no|not|wrong)\b/i.test(l) && last && plainWords(l).includes(last));
        if (ok) confirmed[x[1].replace(/^\s*(?:[•*-]|also)\s*/i, '').trim()] = x[3];
      }
    }
    if (Object.keys(confirmed).length && !reasons.includes('doctor corrections')) reasons.push('doctor match confirmed');
    // Her yes to "'X' looks like a duplicate of Y. Remove it?": that row leaves the run.
    const dupYes = confirmedDuplicateRemovals(msgs, lastUserAt);
    if (dupYes.length) {
      const before = names.length;
      names = names.filter((nm) => !dupYes.some((x) => plainWords(x).join(' ') === plainWords(nm).join(' ')));
      if (names.length < before) reasons.push('duplicate removal confirmed');
    }
    // "Remove Dr. X" after the list: only the doctors she named leave the run.
    const removals = later.flatMap(doctorRemovalClauses);
    if (removals.length) {
      const before = names.length;
      names = names.filter((nm) => !removedByClauses(nm, removals));
      if (names.length < before && doctorRemovalClauses(latest).length) reasons.push('doctor removals');
    }
    if (REMOVAL_YES_RE.test(latest) && (() => { const a = [...msgs.slice(0, lastUserAt)].reverse().find((m) => m && m.role === 'assistant'); return a && REMOVAL_Q_RE.test(messageText(a)); })()) reasons.push('she confirmed the plan removal');
    if (planAsk.length && !reasons.length) reasons.push(`plans she named: ${planAsk.join(', ')}`);
    const checkDrugs = typeof LW.medChecksIn === 'function' ? LW.medChecksIn(latest) : [];
    if (checkDrugs.length) reasons.push(`check ${checkDrugs.join(', ')} on the current table`);
    // "Please remove Doctors DrMax-Dade · H4140-022 from her comparison": re-run now, without that column.
    if (!reasons.length) {
      const wk2 = workupFacts(msgs.slice(0, lastUserAt + 1));
      const ids2 = wk2 && wk2.plans.length ? wk2.plans : [...new Set([...msgs.slice(0, lastUserAt).map(messageText).join('\n').matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((x) => x[1].toUpperCase()))];
      const rm2 = ids2.length ? require('./loadedWorkup').planRemovals(latest, ids2.map((id) => ({ planId: id, name: id })), (wk2 && wk2.current) || []) : null;
      if (rm2 && rm2.remove && rm2.remove.length) reasons.push(`plan removed: ${rm2.remove.join(', ')}`);
    }
    if (!reasons.length) return null;
    for (const [from, to] of subs) names = names.map((nm) => (sameDoctorName(nm, from) ? to : nm));
    const zip = f.zip || (msgs.slice(0, lastUserAt + 1).map(messageText).join(' ').match(/\b(3\d{4})\b/) || [])[1] || '';
    const npis = {};
    for (const d of f.doctors || []) {
      if (d && d.npi) {
        const hit = names.find((nm) => sameDoctorName(nm, d.name) || plainWords(nm).join(' ') === plainWords(d.name).join(' '));
        if (hit) npis[hit] = d.npi;
      }
    }
    for (const nm of names) for (const [asked, npi] of Object.entries(confirmed)) if (sameDoctorName(nm, asked)) npis[nm] = npi;
    for (const nm of names) if (pickNpis[nm]) npis[nm] = pickNpis[nm];
    // One entry per doctor: a corrected spelling that lands on a name already listed is that name.
    const unique = names.filter((nm, k) => names.findIndex((o) => plainWords(o).join(' ') === plainWords(nm).join(' ')) === k);
    return { reason: reasons.join(' + '), doctors: unique, zip, ...(Object.keys(npis).length ? { npis } : {}) };
  }
  // "check on another plan" on a loaded workup (no "Doctors:" line in the chat): its doctors.
  if (wantsOther) {
    const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
    if (wk && wk.doctors.length >= 2) return { reason: reasons.join(' + '), doctors: wk.doctors, zip: wk.zip || newestZip(msgs.slice(0, lastUserAt + 1)) };
  }
  // A loaded workup + a doctor correction / NPI / confirmation: re-run ALL her saved doctors with the
  // corrections applied. The model used to run only the corrected two and swap the plans (Paula Harris, 2026-10-13).
  const fixed = workupDoctorFixes(msgs, lastUserAt, reasons.includes('numbered answers'));
  if (fixed) return fixed;
  // A loaded workup + "check Glinos on H5420-001" / "is Glinos in on UHC FL-0028?" / "add George Glinos": re-run
  // EVERY saved doctor on EVERY saved plan (plus a plan or doctor she adds). The model used to look up only the doctor
  // she named and the table collapsed to the one plan she mentioned (Robin Forte, 2026-10-17).
  const check = workupDoctorCheck(msgs, lastUserAt);
  if (check) return check;
  // "yes" to "Did you mean remove X (ID)?": re-run without that column, every doctor and med kept.
  if (REMOVAL_YES_RE.test(latest)) {
    const prevA = [...msgs.slice(0, lastUserAt)].reverse().find((m) => m && m.role === 'assistant');
    if (prevA && REMOVAL_Q_RE.test(messageText(prevA))) {
      const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
      const docs = wk ? wk.doctors : [];
      if (docs.length) {
        const picked = applyDoctorResolutions(docs, threadDoctorResolutions(msgs, lastUserAt), {});
        return { reason: 'she confirmed the plan removal', doctors: picked.doctors, zip: (wk && wk.zip) || newestZip(msgs.slice(0, lastUserAt + 1)), ...(Object.keys(picked.npis).length ? { npis: picked.npis } : {}) };
      }
    }
  }
  // A loaded workup + "meds: ezetimibe, ketoconazole, …": the server re-runs the full table — every saved doctor, every
  // saved plan, every med (saved + the ones she pasted). Left to the model it priced only the one med it remembered
  // (Evelyn Nieves, 2026-10-20: a Meds table with only Mounjaro).
  {
    const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
    const medsListed = (
      /\b(?:meds?|medications?|medicines?|rx|drugs?|prescriptions?|medicamentos?)\b\s*(?::|-\s)/i.test(latest)
      || (typeof LW.medAddsIn === 'function' && LW.medAddsIn(latest).length > 0)
      || (typeof LW.medChecksIn === 'function' && LW.medChecksIn(latest).length > 0)
    ) && (R.medsFromAsk(latest).length > 0 || (typeof LW.medChecksIn === 'function' && LW.medChecksIn(latest).length > 0));
    const wkMeds = wk ? R.medsFromAsk(messageText(msgs.slice(0, lastUserAt + 1).find((m) => m && m.role === 'user' && /structured facts only/i.test(messageText(m))) || { content: '' })) : [];
    const prevAText = prevAssistant ? messageText(prevAssistant) : '';
    const medCorrected = LW.medSubstitutionsIn(latest, wkMeds).length > 0
      || (typeof LW.medAddsIn === 'function' && LW.medAddsIn(latest).length > 0)
      || (typeof LW.medChecksIn === 'function' && LW.medChecksIn(latest).length > 0)
      || LW.medRemovalsIn(latest, wkMeds).length > 0
      || LW.acceptedNameCheckMeds(latest, prevAText, wkMeds).length > 0;
    // A plan add / remove on the saved table ("remove aetna and add … H1036-121"): the same full re-run, so the
    // removal question or "couldn't find" line comes from the server with the new table.
    // "Please remove Doctors DrMax-Dade · H4140-022 from her comparison" is a plan edit too: re-run now without it. Left to
    // the model it said "three-plan comparison" and every later table still drew the column (live bug, 2026-10-21).
    const savedRemoval = () => {
      const LWm = require('./loadedWorkup');
      const rm = LWm.planRemovals(latest, wk.plans.map((id) => ({ planId: String(id).toUpperCase(), name: String(id) })), wk.current || []);
      return rm && rm.remove && rm.remove.length > 0;
    };
    const planEdit = !medsListed && wk && wk.plans.length && (LW_planAddSet(latest, msgs.slice(0, lastUserAt + 1)).length > 0 || savedRemoval() || planRemovalAskLines(msgs.slice(0, lastUserAt + 1)).some((l) => /^Plan removal questions:/.test(l)));
    if (wk && wk.doctors.length && wk.plans.length && (medsListed || planEdit || medCorrected)) {
      const picked = applyDoctorResolutions(wk.doctors, threadDoctorResolutions(msgs, lastUserAt), {});
      const reason = (medCorrected && LW.medSubstitutionsIn(latest, wkMeds).length)
        ? 'med spelling correction — replace the original row'
        : ((typeof LW.medAddsIn === 'function' && LW.medAddsIn(latest).length) || medsListed
          ? 'meds she listed — full table with every saved doctor and plan'
          : 'plan edit on her saved table — every saved doctor and med');
      return { reason, doctors: picked.doctors, zip: wk.zip || newestZip(msgs.slice(0, lastUserAt + 1)), ...(Object.keys(picked.npis).length ? { npis: picked.npis } : {}) };
    }
  }
  // "Check Toujeo" after a drug question / on a live table: re-run that table and price the drug
  // even when structured-facts workup context is missing (Yahoska / Mr. Paredes, 2026-12-03).
  const drugChecks = typeof LW.medChecksIn === 'function' ? LW.medChecksIn(latest) : [];
  if (drugChecks.length) {
    let names = doctorListBefore(msgs, lastUserAt);
    let zip = newestZip(msgs.slice(0, lastUserAt + 1));
    const { parseCompareAsk } = require('./compareJobs');
    if (names.length < 2) {
      for (let i = lastUserAt; i >= 0; i -= 1) {
        const m = msgs[i];
        if (!m || m.role !== 'user') continue;
        const f = parseCompareAsk(messageText(m));
        if (f.doctors.length >= 2) {
          names = f.doctors.map((d) => d.name);
          zip = zip || f.zip || '';
          break;
        }
      }
    }
    if (names.length) {
      const npis0 = {};
      const fNpis = (() => {
        for (let i = lastUserAt; i >= 0; i -= 1) {
          const m = msgs[i];
          if (!m || m.role !== 'user') continue;
          const f = parseCompareAsk(messageText(m));
          if (f.doctors && f.doctors.some((d) => d.npi)) {
            for (const d of f.doctors) if (d.npi) npis0[d.name] = d.npi;
            break;
          }
        }
        return npis0;
      })();
      return {
        reason: `check ${drugChecks.join(', ')} on the current table`,
        doctors: names,
        zip,
        ...(Object.keys(fNpis).length ? { npis: fNpis } : {}),
      };
    }
  }
  return null;
}

const NETWORK_CHECK_RE = /\b(?:check|re-?check|re-?run|run|look\s*up|verify|confirm|in[-\s]?network|in\s+on|is\s+(?:he|she|they|it|dr\.?\s+\S+|\S+)\s+in\b|takes?|accepts?|participat\w*|listed|covered|add(?:ed)?|include)\b/i;
function workupDoctorCheck(msgs, lastUserAt) {
  const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
  if (!wk || !wk.doctors.length || !wk.plans.length) return null;
  const latest = messageText(msgs[lastUserAt]);
  if (isWorkupMessage(latest) || !NETWORK_CHECK_RE.test(latest)) return null;
  // "Check Toujeo" is a drug re-price, never a doctor/plan check (Yahoska / Mr. Paredes, 2026-12-03).
  if (typeof LW.medChecksIn === 'function' && LW.medChecksIn(latest).length) return null;
  const core = (nm) => plainWords(String(nm || '').split(/\s+[-–—]\s+/)[0]);
  const words = plainWords(latest);
  const named = wk.doctors.filter((d) => { const c = core(d); const last = c[c.length - 1]; return last && last.length >= 3 && words.includes(last); });
  const doctors = wk.doctors.slice();
  // "add George Glinos" / "add Dr. Jane Roe": a doctor not on the saved list joins the run.
  const add = latest.match(/\b(?:add|include)\s+(?:(?:[Dd]ra?|[Dd]octora?)\.?\s+)?([A-ZÀ-Ý][\wÀ-ÿ'.-]+(?:\s+[A-ZÀ-Ý][\wÀ-ÿ'.-]+){1,3})/);
  let added = '';
  if (add && !carrierKey(add[1]) && !/\b[HR]\d{4}-\d{3}/i.test(add[1])) {
    const nm = add[1].trim();
    if (!doctors.some((d) => sameDoctorName(d, nm) || looseSameDoctor(d, nm) || core(d).slice(-1)[0] === plainWords(nm).slice(-1)[0])) { doctors.push(nm); added = nm; }
  }
  // "Check all 8 doctors and the 5 meds on the saved plans" (sent on load when doctors were added back from the
  // original request): every saved doctor on every saved plan.
  const allAsk = /\b(?:check|re-?check|run|re-?run|look\s*up)\s+(?:all|every)\b[^.\n]{0,40}\bdoctors?\b/i.test(latest);
  const planAsk = named.length || added || allAsk ? [] : namedPlanAskIds(latest, msgs.slice(0, lastUserAt + 1));
  if (!named.length && !added && !planAsk.length && !allAsk) return null;
  const npis = { ...(wk.npis || {}) };
  return {
    reason: `check on her saved workup — all ${doctors.length} saved doctors on all saved plans${added ? ` (added ${added})` : ''}${planAsk.length ? ` + plans she named: ${planAsk.join(', ')}` : ''}`,
    doctors,
    zip: wk.zip || newestZip(msgs.slice(0, lastUserAt + 1)),
    ...(Object.keys(npis).length ? { npis } : {}),
  };
}





const ADD_DOCTOR_RE = /\b(?:add|added|also|include|forgot|missing|primary|pcp|her doctor)\b/i;
const FIX_STOP_RE = /^(?:its|it's|it|is|use|this|for|the|npi|dr|doctor|her|his|she|he|with|actually|should|be|that|no|yes)$/i;

function workupDoctorFixes(msgs, lastUserAt, numbered) {
  const wk = workupFacts(msgs.slice(0, lastUserAt + 1));
  if (!wk || !wk.doctors.length) return null;
  const wkAt = msgs.findIndex((m) => m && m.role === 'user' && isWorkupMessage(messageText(m)));
  const npiOf = (name) => {
    if (wk.npis && wk.npis[name]) return wk.npis[name];
    const hit = Object.entries(wk.npis || {}).find(([k]) => sameDoctorName(k, name) || fuzzySameDoctor(k, name) || fuzzySameDoctor(name, k));
    return hit ? hit[1] : '';
  };
  const people = wk.doctors.map((name) => ({ name: cleanAskedDoctorName(name) || name, npi: npiOf(name) }));
  let touched = false;
  for (let i = wkAt + 1; i <= lastUserAt; i += 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    const prev = msgs.slice(0, i).reverse().find((x) => x && x.role === 'assistant');
    const asked = prev && /No exact match|No NPI match|did you mean|Confirm the (?:doctor )?match|confirm match|right provider|Which .+ is it/i.test(messageText(prev));
    const t = messageText(m);
    // Her pick from the "No exact match" / "Which X is it?" candidates: that provider, with the NPI Max showed, on every plan in the table.
    const extraText = msgs.slice(0, i).filter((x) => x && x.role === 'assistant').map(messageText).join('\n');
    const picks = prev ? candidatePicks(messageText(prev), t, { extraText }) : [];
    for (const pk of picks) {
      const who = people.find((p) => sameDoctorName(p.name, pk.asked) || plainWords(p.name).join(' ') === plainWords(pk.asked).join(' '));
      if (!who) continue;
      who.name = pk.name;
      who.npi = pk.npi || '';
      touched = true;
    }
    const savedNpisEarly = (wk && wk.npis) || {};
    // "Dr. Ricardo Machado" / "Dr. Ricardo Leoncio Machado is a cardiologist with the NPI number …": map onto the
    // existing unresolved row (replace, never a duplicate). NPI dominates fuzzy Rafael/Alfredo suggestions.
    // "Confirm the doctor match: A → B (NPI …). Right doctors?" + "Yes, Taubman and Ojeda Correal are the right doctors"
    // or a plain "yes": confirm the pending matches (with their NPIs) and re-run the network checks.
    if (prev && /Confirm the (?:doctor )?match/i.test(messageText(prev))) {
      const q = messageText(prev);
      const rows = [...q.matchAll(/(?:^|[:;]\s*)([^:;→]+?)\s*→\s*([^(\n→]+?)\s*\(NPI\s*(\d{10})\)/g)]
        .map((m) => ({ asked: cleanAskedDoctorName(m[1]), name: cleanAskedDoctorName(m[2]), npi: m[3] }))
        .filter((r) => r.asked && r.name);
      const confirmed = matchVerdicts(rows.map((r) => r.asked), t)
        .filter((v) => /^Doctor matches confirmed:/.test(v))
        .flatMap((v) => v.replace(/^Doctor matches confirmed:\s*/, '').replace(/\.$/, '').split(/,/))
        .map((s) => s.trim())
        .filter(Boolean);
      for (const row of rows) {
        if (confirmed.length && !confirmed.some((nm) => sameDoctorName(nm, row.asked) || fuzzySameDoctor(nm, row.asked))) continue;
        if (!confirmed.length) continue;
        const who = people.find((p) => sameDoctorName(p.name, row.asked) || fuzzySameDoctor(p.name, row.asked)
          || sameDoctorName(p.name, row.name) || fuzzySameDoctor(p.name, row.name) || (row.npi && p.npi === row.npi));
        if (!who) continue;
        who.name = cleanAskedDoctorName(who.name) || row.name;
        if (row.npi) who.npi = row.npi;
        touched = true;
      }
    }
    const ident = identityFromUserMessage(t);
    if (ident && ident.name) ident.name = cleanAskedDoctorName(ident.name) || ident.name;
    const listEdit = /\b(?:replace|change|swap|correct|remove|delete|drop|take\s+out)\b/i.test(t);
    if (!listEdit && ident && bindDoctorIdentity(people, ident, savedNpisEarly)) {
      touched = true;
      continue;
    }
    // "it didnt add her primary… Dr. Kelys Caballero" / "add Dr. Kelys Caballero": a doctor added to the saved list.
    if (ADD_DOCTOR_RE.test(t) && !/\b[HR]\d{4}-\d{3}/i.test(t) && !R.carriersRequested(t).length) {
      // EVERY doctor in the message, in any case ("Add Dr. Mario del Cid, Dr. Darrel Gachette, … and Dr. Simone Vanhorn"
      // — only the first was added; Martha Muraglia, 2026-10-20).
      const added = require('./compareJobs').titledDoctorNames(t);
      const one = (t.match(/\b(?:dr|dra|doctor|doctora)\.?\s+([A-ZÀ-Ý][\wÀ-ÿ'.-]+(?:\s+[A-ZÀ-Ý][\wÀ-ÿ'.-]+){0,3})/) || [])[1];
      for (const nm of (added.length ? added : one ? [one] : [])) {
        if (bindDoctorIdentity(people, { name: nm.trim(), npi: '' }, savedNpisEarly)) { touched = true; continue; }
        if (!people.some((p) => looseSameDoctor(p.name, nm) || sameDoctorName(p.name, nm))) { people.push({ name: nm.trim(), npi: '' }); touched = true; }
      }
    }
    // "Replace Dr. Natalie Regalado with Dr. Nathalie Regalado, Baptist Medical Group, NPI 1467795633" /
    // "the doctor is Dr. Nathalie Regalado (spelled with an h)": a corrected spelling of ONE saved doctor. Every other saved
    // doctor stays in the run (Jackie Alexander, 2026-10-17: the reply re-ran only the corrected doctor and swapped the plans).
    const lev = (x, y) => {
      let row = Array.from({ length: y.length + 1 }, (_, j) => j);
      for (let a = 1; a <= x.length; a += 1) { const cur = [a]; for (let b = 1; b <= y.length; b += 1) cur[b] = Math.min(row[b] + 1, cur[b - 1] + 1, row[b - 1] + (x[a - 1] === y[b - 1] ? 0 : 1)); row = cur; }
      return row[y.length];
    };
    const spellFixes = [];
    const rep = t.match(/\b(?:replace|change|swap|correct)\s+(?:dr\.?\s+)?([A-Za-zÀ-ÿ'.-]+(?:\s+[A-Za-zÀ-ÿ'.-]+){0,3}?)\s+(?:with|to|by)\s+(?:dr\.?\s+)?([A-ZÀ-Ý][A-Za-zÀ-ÿ'.-]+(?:\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'.-]+){1,2})/i);
    if (rep) spellFixes.push(rep[2].trim());
    const isDr = t.match(/\bthe doctor is\s+(?:dr\.?\s+)?([A-ZÀ-Ý][A-Za-zÀ-ÿ'.-]+(?:\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'.-]+){1,2})/i);
    if (isDr) spellFixes.push(isDr[1].trim());
    const fixedNpis = [...t.matchAll(/\b(\d{10})\b/g)];
    for (const to of spellFixes) {
      const tw = plainWords(to);
      if (tw.length < 2) continue;
      const hit = people.find((p) => {
        const pw = plainWords(p.name);
        return pw.length >= 2 && pw.some((w) => w.length > 3 && lev(w, tw[tw.length - 1]) <= 1) && lev(pw[0], tw[0]) <= 2;
      });
      if (hit && !sameDoctorName(hit.name, to) || (hit && hit.name !== to)) {
        hit.name = to.replace(/\s+/g, ' ');
        if (fixedNpis.length === 1) hit.npi = fixedNpis[0][1];
        touched = true;
      }
    }
    // "Pinecrest Dentisry is Dr. Salome Fraga" / "Pinecrest Modern Dentistry = Dr. Salome Fraga": the saved row she names
    // (fuzzy — her spelling may be off) becomes that doctor; every other saved doctor stays in the run (Gerry Cabrera,
    // 2026-10-19: the grid showed only Salome Fraga). "Priscilla Escalona = Priscilla Gabriela Escalona Villasmil, MD (…,
    // NPI 1174811400)" binds to the saved "Priscila Escalona" with that NPI; when no saved name matches and ONE saved doctor
    // is still unresolved, the correction is for that one (Evelyn Nieves, 2026-10-20).
    const mapped = [];
    const savedNpis = (wk && wk.npis) || {};
    for (const c of doctorEqualsCorrections(t)) {
      const fw = plainWords(c.said).filter((w) => !['dr', 'the'].includes(w));
      if (!fw.length) continue;
      let hit = people.find((p) => fuzzySameDoctor(p.name, c.said)) || people.find((p) => {
        const pw = plainWords(p.name);
        return fw.every((w) => pw.some((x) => x === w || (w.length > 3 && lev(x, w) <= 2))) && lev(pw[0], fw[0]) <= 2;
      });
      if (!hit) {
        const pending = people.filter((p) => !p.npi && !Object.keys(savedNpis).some((k) => sameDoctorName(k, p.name)));
        if (pending.length === 1 && !people.some((p) => sameDoctorName(p.name, c.name))) hit = pending[0];
      }
      if (!hit) continue;
      if (!sameDoctorName(hit.name, c.name) || (c.npi && hit.npi !== c.npi)) {
        hit.name = c.name;
        hit.npi = c.npi || '';
        mapped.push(hit.name);
        touched = true;
      }
    }
    if (mapped.length) continue;
    // Her yes to Max's duplicate question removes exactly that row.
    const dupYes = confirmedDuplicateRemovals(msgs, i);
    for (let k = people.length - 1; k >= 0; k -= 1) {
      if (dupYes.some((x) => plainWords(x).join(' ') === plainWords(people[k].name).join(' '))) { people.splice(k, 1); touched = true; }
    }
    if (dupYes.length) continue;
    // "Remove Dr. X …": named saved rows leave the run (only the doctors she named).
    const removals = doctorRemovalClauses(t);
    if (removals.length) {
      for (let k = people.length - 1; k >= 0; k -= 1) {
        if (removedByClauses(people[k].name, removals)) { people.splice(k, 1); touched = true; }
      }
    }
    const npis = [...t.matchAll(/\b(\d{10})\b/g)];
    if (spellFixes.length || removals.length) continue;
    if (!asked && !npis.length && !(i === lastUserAt && numbered)) continue;
    touched = true;
    // 1) NPI next to a name: "use this for Theresa 1306218243".
    for (const n of npis) {
      const before = t.slice(0, n.index).split(/[\s,;]+/).filter(Boolean).reverse();
      const words = [];
      for (const w of before) { if (FIX_STOP_RE.test(w) || /\d/.test(w)) break; words.unshift(w); if (words.length >= 4) break; }
      const who = people.find((p) => words.length && (looseSameDoctor(p.name, words.join(' ')) || plainWords(p.name).includes(plainWords(words[words.length - 1])[0] || '#')));
      if (who) who.npi = n[1];
    }
    // 2) "its Theresa Gloria St. Phillipe APRN, and Hoa Nguyen": each named part replaces the doctor it matches.
    // A "No exact match" confirm is resolved only by candidatePicks (NPI), never by treating the reply as a name.
    if (asked && !npis.length && !(prev && /No exact match/i.test(messageText(prev)))) {
      for (const raw of t.split(/,|;|\band\b/i)) {
        const part = raw.replace(/^\s*(?:its|it's|it is|is|use|this is|actually|yes[,.]?)\s+/i, '').replace(/[.!]+\s*$/, '').trim();
        if (plainWords(part).length < 2 || /\b(correct|match|right|yes|no)\b/i.test(part) || ADD_DOCTOR_RE.test(part)) continue;
        const who = people.find((p) => !p.npi && looseSameDoctor(p.name, part));
        if (who) who.name = part;
      }
    }
  }
  if (!touched) return null;
  // A corrected spelling can land on a name already saved ("Natalie Regalado" -> "Nathalie Regalado", NPI 1467795633,
  // when both were on the list): one row per doctor — same NPI or same name.
  for (let k = people.length - 1; k > 0; k -= 1) {
    const p = people[k];
    if (people.slice(0, k).some((q) => (p.npi && q.npi === p.npi) || plainWords(q.name).join(' ') === plainWords(p.name).join(' '))) {
      const first = people.slice(0, k).find((q) => (p.npi && q.npi === p.npi) || plainWords(q.name).join(' ') === plainWords(p.name).join(' '));
      if (!first.npi && p.npi) first.npi = p.npi;
      people.splice(k, 1);
    }
  }
  const npis = {};
  for (const p of people) if (p.npi) npis[p.name] = p.npi;
  return { reason: 'doctor corrections (saved workup)', doctors: people.map((p) => p.name), zip: wk.zip || newestZip(msgs.slice(0, lastUserAt + 1)), npis };
}

function lastNameOnly(d) {
  const asked = String((d && d.requestedName) || '')
    .replace(/\b(dr|md|m\.d|do|d\.o|pcp|primary|cardio\w*|neuro\w*|gyn\w*|obgyn|ortho\w*|derm\w*|uro\w*|gastro\w*|onc\w*|endo\w*|rheum\w*|pulm\w*|nephro\w*|podiat\w*|ophth\w*|optom\w*|ent|psych\w*|specialist|doctor)\b\.?/gi, ' ')
    .replace(/[^A-Za-zÀ-ÿ' -]/g, ' ')
    .trim();
  return Boolean(asked) && asked.split(/\s+/).filter(Boolean).length === 1;
}

function personalize(questions, askText) {
  // Use the client names when the ask has "X & Y Lastname"; otherwise "the client".
  const m = String(askText || '').match(/\b([A-Z][a-z]+)\s*(?:&|and|y)\s*([A-Z][a-z]+)\s+([A-Z][a-z]+)/);
  const who = m ? `${m[1]} and ${m[2]}` : 'the client';
  return questions.map((q) => q
    .replace('Does {client} have', m ? `Do ${who} have` : 'Does the client have')
    .replace(/\{client\}/g, who));
}


function shortPlanHeader(p) {
  // No grid tag ("**NEW 2027**", stray "**") in a chat-table header (artifacts/plan-name.js).
  const name = PLAN_NAME.cleanPlanName(p.name || '')
    // Aetna names already carry the ID ("Aetna Medicare Select HMO - H1609-018") — don't print it twice.
    .replace(new RegExp(`\\s*[-–·(]?\\s*${String(p.planId || '').slice(0, 9)}[A-Z]?\\)?\\s*$`, 'i'), '')
    .replace(/Medicare Advantage/gi, 'MA')
    .replace(/\((?:Regional )?(HMO-POS|HMO|PPO)(?: D-SNP)?\)/i, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return !name || name.toUpperCase() === p.planId.toUpperCase() ? p.planId : `${name} · ${p.planId}`;
}

const CELL = { in: '✅ In', inCarrier: '✅ In*', out: '❌ Not in network (not listed)' }; // = comparisonRules NOT_LISTED_CELL

/** Doctors down the side, plans across the top. */
/**
 * Plans the agent named in her latest ask ("Compare Humana Gold Plus H1036-065C,
 * Aetna Medicare Select H1609-018 …"). Named plans are the columns — Max never
 * swaps in its own top 3 when she asked for specific plans.
 */
function plansInLine(line, constraints) {
  const out = [];
  const seen = new Set();
  const re = /(?:^|[,;:.]|\bcompare\b|\band\b|\bvs\.?\b|\bshow(?: me| m)?\b|\badd\b|\binclude\b|\bplus\b)\s*([^,;:.\n]{0,60}?)\s*\(?\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi;
  let m;
  while ((m = re.exec(line)) !== null) {
    const id = m[2].toUpperCase();
    const key = id.slice(0, 9);
    if (seen.has(key)) continue;
    if (constraints && [...constraints.skip].some((x) => x.slice(0, 9) === key)) continue;
    // "Current plan H5420-014 terminating" is context, not a column.
    const after = line.slice(m.index + m[0].length, m.index + m[0].length + 25);
    // "Show her current plan H1045-001, Aetna …" asks for it as a column (Maura, 2026-10-07 5:20 PM).
    const showsCurrent = /\b(?:show|include|compare|add|keep|with)\b[^.;]{0,20}current plan\s*$/i.test(line.slice(Math.max(0, m.index - 40), m.index + m[0].length - m[2].length).replace(/\(\s*$/, ''));
    if (/terminat|ending/i.test(after) || (/current plan\s*$/i.test(m[1]) && !showsCurrent)) continue;
    seen.add(key);
    const name = String(m[1] || '')
      .replace(/^\s*[-•*]\s+/, '')
      .replace(/^.*\b(compare|vs\.?|and|show(?: me| m)?|add|include|plus|instead of|lets|let's)\s+/i, '')
      .replace(/\*+/g, '').replace(/\b(new 2027|plan|instead)\b/gi, '').replace(/[·•]+\s*$/, '')
      // "lets do \"UHC MedicareMax …" → "UHC MedicareMax …" (Gail, 2026-10-08)
      .replace(/^\s*(?:do|use|run|go with)\s+/i, '').replace(/["\u201C\u201D]+/g, '').replace(/\s+/g, ' ').trim()
      // "check Doctors DrMax-Dade · H4140-022 again" → "Doctors DrMax-Dade" (Victor, 2026-10-08)
      .replace(LEAD_VERB_RE, '').trim();
    out.push({ planId: id, index: m.index, name: name || id });
  }
  // An ID with no separator before it ('…H5420-014"m Doctors DrMax-Dade · H4140-022') was skipped:
  // the text since the previous ID is its name. Same skip / terminating rules (Gail, 2026-10-08).
  for (const m2 of line.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)) {
    const id = m2[1].toUpperCase();
    const key = id.slice(0, 9);
    if (seen.has(key)) continue;
    if (constraints && [...constraints.skip].some((x) => x.slice(0, 9) === key)) continue;
    const after = line.slice(m2.index + m2[0].length, m2.index + m2[0].length + 25);
    const before = line.slice(0, m2.index);
    if (/terminat|ending/i.test(after) || /current plan\s*$/i.test(before)) continue;
    seen.add(key);
    const prev = [...before.matchAll(/\b[HR]\d{4}-\d{3}[A-Z]?\b/gi)].pop();
    const name = before.slice(prev ? prev.index + prev[0].length : 0)
      .replace(/^[\s"\u201C\u201D')\]]*[a-z]?\b\s*/, '') // closing quote + stray letter: '"m '
      .replace(/["\u201C\u201D*]+/g, '').replace(/[·•,]+\s*$/, '').replace(/\s+/g, ' ').trim()
      .replace(LEAD_VERB_RE, '').trim();
    out.push({ planId: id, index: m2.index, name: name || id });
  }
  return out.sort((a, b) => a.index - b.index).map(({ index, ...p }) => ({ ...p, name: typedPlanName(p.name, p.planId) }));
}

// Her request words are never part of a plan's name: "CAN YOU PLEASE RUN THIS SEARCH FOR HUMANA PPO Humana Choice
// H7617-107" was a column headed "THIS SEARCH FOR HUMANA PPO Humana Choice" (Robert and Andrea, 2026-10-19). A grid
// plan whose typed name carries them takes its grid name.
const REQUEST_WORDS_RE = /\b(?:can|could|would|you|please|pls|run|search|this|that|these|for|check|look|find|her|his|their|them|me|us|on|again|too|also|and|with)\b/i;
function typedPlanName(name, planId) {
  const nm = String(name || '').trim();
  if (!nm || !REQUEST_WORDS_RE.test(nm)) return nm;
  const row = gridRowFor(planId, '');
  if (!row) return nm.replace(/^.*\b(?:for|on|with)\s+/i, '').trim() || nm;
  return carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim();
}

const LEAD_VERB_RE = /^(?:(?:pls|please|can you|could you|now|also|then)\s+)*(?:re-?check|check|re-?run|run|try|look at|look up|verify|do|use|go with)\s+(?:(?:on|for|the)\s+)?(?:again\s+)?/i;




// Plan IDs as agents paste them from Sunfire: "H5420-1-0" / "H5420-001-0" → "H5420-001" (Tony Cabrera, 2026-10-19:
// "Current plan is UHC MedicareMax … (H5420-1-0)" was not read as her current plan in the chat path).
function normalizeTypedPlanIds(text) {
  return String(text || '')
    // "Humana Gold Plus Diabetes & Heart H1036-\n121" / a lone ID on the next line.
    .replace(/\b([HR]\d{4})-\s*[\r\n]+\s*(\d{1,3}[A-Z]?)\b/gi, (_, a, b) => `${a}-${b}`)
    .replace(/\n[ \t]*\(?\b(?=[HR]\d{4}-)/gi, ' ')
    .replace(/\b([HR]\d{4})-(\d{1,3})(?:-\d)?(?=[^\dA-Za-z-]|$)/gi, (m, a, b) => `${a.toUpperCase()}-${b.padStart(3, '0')}`);
}

/**
 * 2026 contract-PBP → 2027 comparison ID. Doctors remapped their PBPs (H4140-012 DrSelect
 * → H4140-023 DrSelect-SFL). A typed unpadded segment form is already normalized first
 * ("H4140-12-0" → H4140-012). Same ID when there is no 2027 successor.
 */
function yearPlanId(id, year = 2027) {
  const raw = String(id || '').toUpperCase();
  const key = raw.slice(0, 9);
  if (!key || Number(year) !== 2027) return { id: raw, from: '', notice: '' };
  let mapped = '';
  try {
    mapped = String(require('./doctorsFormularyPdf').remapDoctorsPbp(key, 2027) || '');
  } catch (_) {
    mapped = '';
  }
  if (!mapped || mapped.slice(0, 9) === key) return { id: raw, from: '', notice: '' };
  const row = gridRowFor(mapped, '');
  const name = row
    ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim())
    : mapped;
  return {
    id: mapped,
    from: key,
    notice: `2026 ${key} is 2027 ${name} ${mapped}.`,
  };
}

function applyYearPlanId(id, year = 2027) {
  return yearPlanId(id, year).id;
}

// Her "yes" to "Did you mean remove X (ID)?" (planRemovalAskLines): that column is gone from every set — the named
// set line, a re-read of her messages, the compare card.
function namedPlansFromAsk(askText0, constraints) {
  const gone = new Set([...String(askText0 || '').matchAll(/^Confirmed plan removal:\s*([HR]\d{4}-\d{3})/gm)].map((m) => m[1].toUpperCase()));
  const set = namedPlansFromAskRaw(askText0, constraints);
  return gone.size ? set.filter((p) => !gone.has(String(p.planId).toUpperCase().slice(0, 9))) : set;
}
function namedPlansFromAskRaw(askText0, constraints) {
  const askText = normalizeTypedPlanIds(askText0);
  // comparisonAskText already resolved her plan edit into one set ("Named plan set: …"): that list, in its order, is the
  // set — the same one selectComparison draws. Re-reading her message line by line put the plans she added in front of
  // the current plan on the compare card (Robert and Andrea, 2026-10-19).
  const setLines = [...String(askText || '').matchAll(/^Named plan set: (.+)$/gm)];
  if (setLines.length) {
    const fromLine = setLines[setLines.length - 1][1].replace(/\.$/, '').split(';').map((x) => {
      const m = x.match(/^\s*(.*?)\s*\(([HR]\d{4}-\d{3}[A-Z]?)\)\s*$/i);
      return m ? { planId: m[2].toUpperCase(), name: m[1] || m[2].toUpperCase() } : null;
    }).filter(Boolean)
      .filter((p) => !(constraints && [...constraints.skip].some((x) => x.slice(0, 9) === p.planId.slice(0, 9))));
    if (fromLine.length) return fromLine;
  }
  let current = [];
  // Her current plan (comparisonAskText's "Her current plan:" line): a new set that mentions it keeps it, first.
  const currentIds = [...String((String(askText || '').match(/^Her current plan:\s*([^\n]+)$/m) || ['', ''])[1]).matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase());
  // The loaded workup's "Current plan:" line: a carrier drop never takes that plan off (loadedWorkup.currentPlanRemovedBy).
  const workupCurrentIds = [...String((String(askText || '').match(/^\s*Current plan(?:\(s\))?:\s*([^\n]+)$/m) || ['', ''])[1]).matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase());
  const withCurrent = (set, line) => {
    if (!currentIds.length || !LW.lineKeepsCurrentPlan(line)) return set;
    const missing = currentIds.filter((id) => !set.some((p) => p.planId.slice(0, 9) === id.slice(0, 9)));
    const named = (id) => {
      const row = gridRowFor(id, '');
      if (row) return { planId: id, name: carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim() };
      // Not on the grid (her current plan H5216-311): the name she typed next to the ID ("Current plan is Humana Full Access
      // Giveback H5216-311 (PPO)"), else the ID.
      const re = new RegExp(`(?:current(?:ly)?(?:\\s+plan)?(?:\\s+is)?|is\\s+on|her\\s+plan(?:\\s+is)?)\\s+([A-Za-z][A-Za-z&'’ .-]{2,60}?)\\s*\\(?${id.slice(0, 9)}`, 'i');
      const typed = (String(askText || '').match(re) || [])[1];
      return { planId: id, name: typed ? `${typed.trim()}` : id };
    };
    return LW.currentPlanFirst([...missing.map(named), ...set], currentIds);
  };
  let workup = null; // { plans: [], inPlans: bool } while reading the loaded-workup block
  let fromWorkup = false; // the current set is her saved workup's plans (plus plans she added)
  const endWorkup = () => {
    if (workup && workup.plans.length) { current = workup.plans.slice(); fromWorkup = true; }
    workup = null;
  };
  // A line the paste wrapped ("Compare with Humana Choice H7617-107\n and Humana Choice Giveback H7617-110") is one line:
  // read alone, the "and …" half replaced the set (Martha Muraglia, 2026-10-20: H7617-107 and her current plan dropped).
  for (const line of joinWrappedQuotes(askText).replace(/\n[ \t]*(?=(?:and|&|or|plus|y)\s+[^\n]*\b[HR]\d{4}-\d{3})/gi, ' ').split('\n')) {
    if (/^\s*LOADED CLIENT WORKUP\b/.test(line)) { workup = { plans: [], inPlans: false }; continue; }
    if (workup) {
      if (WORKUP_LINE_RE.test(line)) { workup.inPlans = /^\s*Plans:\s*$/.test(line); continue; }
      if (/^\s*-\s/.test(line)) {
        if (workup.inPlans) {
          for (const f of plansInLine(line, constraints)) if (!workup.plans.some((p) => p.planId.slice(0, 9) === f.planId.slice(0, 9))) workup.plans.push(f);
        }
        continue;
      }
      endWorkup();
    }
    if (!line.trim()) continue;
    // comparisonAskText's marker of the plans she just added (selectComparison reads it) is not a plan list.
    if (/^(?:Plans she added|Plan names not matched|Plan removal questions|Med spelling confirmed|Med substitution|Confirmed plan removal):/.test(line)) continue;
    // Removals first ("remove devoted", "drop H1290-073") — loadedWorkup.js rules: whole words / carrier / ID; a pronoun
    // ("remove it") never removes a plan.
    current = LW.removePlansNamedIn(current, line, [...currentIds, ...workupCurrentIds]);
    // IDs she drops in this line ("Drop MedicareMax H5420-001") never come back as columns.
    const dropped = LW.droppedIdsIn(line);
    // "Show her current plan H1045-001, Aetna H1609-093 and H1036-054C in the table": that list IS the set.
    const showAt = [...line.matchAll(/\b(?:show|compare)\b(?=[^.]*\b[HR]\d{4}-\d{3})/gi)].pop();
    if (showAt) {
      const shown = plansInLine(line.slice(showAt.index), constraints).filter((f) => !dropped.has(f.planId.slice(0, 9)));
      if (shown.length >= 2) {
        current = withCurrent(shown.map((f) => {
          if (f.name.split(/\s+/).length >= 3 && f.name !== f.planId) return f;
          const row = R.gridPlansForCounty('').find((g) => String(g.planId || g.id).toUpperCase().slice(0, 9) === f.planId.slice(0, 9));
          return row ? { ...f, name: carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim() } : f;
        }), line);
        fromWorkup = false;
        continue;
      }
    }
    const found = plansInLine(line, constraints).filter((f) => !dropped.has(f.planId.slice(0, 9)));
    if (!found.length) continue;
    // On a loaded workup, a line that only MENTIONS a plan ("check Glinos on H5420-001") keeps every saved plan and adds
    // what is new; only a clear new set replaces them (Robin Forte, 2026-10-17). Rules: loadedWorkup.planLineVerdict.
    const verdict = LW.planLineVerdict(line, found, { fromWorkup, haveSet: current.length > 0 });
    if (verdict === 'add' || verdict === 'edit') {
      for (const f of found) if (!current.some((p) => p.planId.slice(0, 9) === f.planId.slice(0, 9))) current.push(f);
      continue;
    }
    current = withCurrent(found, line);
    fromWorkup = false;
  }
  if (workup) endWorkup();
  return current;
}

// The carrier's core (flagship, non-SNP) plan: when she compares that carrier it always leads, even if its
// doctors could not be confirmed — a carrier comparison that skips the core plan is not useful (Yahoska 2026-10-07).
// Core = the plans on the THEI grid's HMO tabs ("Dade - HMO", "BWD - HMO"); the first-listed HMO plan of the carrier
// leads (Humana → Gold Plus H1036-054C Dade / H1036-065C Broward). SNP and PPO tabs are not core.
function corePlanIdsFor(carrier, county) {
  const rows = R.gridPlansForCounty(county).filter((g) => String(g.type || '').toUpperCase() === 'HMO' && R.carrierOfPlan(g) === carrier);
  const ids = rows.map((r) => String(r.planId || r.id).toUpperCase().slice(0, 9));
  // Doctors HealthCare: every HMO-tab plan is core (Yahoska 2026-10-07: "both core plans … they're both good") —
  // DrMax-Dade H4140-022 + DrSelect-SFL H4140-023 in Miami-Dade; Broward's grid has DrSelect only.
  if (carrier === 'Doctors HealthCare') return [...new Set(ids)];
  // UHC core: "UHC Preferred" (Yahoska, 2026-10-07) = UHC Preferred MA FL-0002 H1045-005 when the county grid has it.
  if (carrier === 'UnitedHealthcare' && ids.includes('H1045-005')) return ['H1045-005'];
  // CarePlus core (Yahoska 2026-10-07): CareOne Plus H1019-001 + CareAccess H1019-148 "for now" — not all four.
  if (carrier === 'CarePlus') {
    const core = ['H1019-001', 'H1019-148'].filter((id) => ids.includes(id));
    if (core.length) return core;
  }
  return ids.length ? [ids[0]] : [];
}
const isHmoTab = (c) => String((c.grid && c.grid.type) || '').toUpperCase() === 'HMO';

// Carriers whose Florida MA plans all share one provider network.
// Devoted is only a FALLBACK here: each Devoted plan has its own network (FL HMO / FL HMO
// D-SNP / FL HMO C-SNP — services/devotedNetworks.js), and a finished 2027 FHIR check gives
// plan-level In/Out labels that win above (inIds/outIds). The carrier-level rule only
// applies when no plan-level answer exists (e.g. an unmapped year).
// Solis: one HMO network per county directory — a listing covers every Solis plan there.
// Doctors HealthCare: one network for every H4140 plan (Yahoska, 2026-10-07).
// HealthSun: one 2027 directory covers its HMO plans in a county (Yahoska sent the PDF, 2026-10-07).
const SINGLE_NETWORK_CARRIERS = ['Solis', 'CarePlus', 'Doctors HealthCare', 'HealthSun'];
// A listing is plan-level In. A PDF-only miss is never Out (partial list / name match).
// Both the PDF and medicare.gov checked and missed → Out (bothSourcesMiss).
const PARTIAL_DIRECTORY_CARRIERS = ['CarePlus', 'HealthSun'];
function isPartialDirectory(d, carrier) {
  if (!PARTIAL_DIRECTORY_CARRIERS.includes(carrier)) return false;
  const net = ((d && d.networks) || []).find((x) => carrierKey(x.carrier) === carrier || new RegExp(carrier.replace(/\s+/g, '\\s*'), 'i').test(String(x.carrier || '')));
  if (net && (net.partialList === false || net.source === 'findcare')) return false;
  return true;
}
// Plans that share one carrier network, so a directory hit counts as plan-level In.
// Doctors HealthCare: DrMax-Dade (H4140-022) and DrSelect-SFL (H4140-023) share one
// network — confirmed by Yahoska 2026-10-06. 001/012 are the same products' prior IDs.
// Doctors' C-SNP / D-SNP plans are NOT confirmed and stay ✅ In*.
const SHARED_NETWORK_PLANS = {
  'Doctors HealthCare': ['H4140-022', 'H4140-023', 'H4140-001', 'H4140-012'],
};

function carrierHitIsPlanHit(carrier, planId) {
  if (SINGLE_NETWORK_CARRIERS.includes(carrier)) return true;
  const ids = SHARED_NETWORK_PLANS[carrier];
  return Boolean(ids && ids.includes(String(planId || '').toUpperCase().slice(0, 9)));
}

function carrierKey(label) {
  const c = carrierOf(label);
  if (c) return c;
  const t = String(label || '');
  if (/florida blue|bcbs/i.test(t)) return 'Florida Blue';
  if (/healthsun/i.test(t)) return 'HealthSun';
  return '';
}

/** Clinic / group (NPI-2 or a practice name). HealthSun org FHIR is a real NPI check; people stay partial-list. */
function doctorIsOrg(d) {
  if (d && d.isOrg) return true;
  const orgTest = require('./npiRegistry').looksLikeOrganization;
  const name = (d && (d.requestedName || d.doctorName)) || '';
  if (typeof orgTest === 'function' && orgTest(name)) return true;
  return /\b(?:llc|inc|corp|pllc|associates|group|center|clinic|hospital|institute|physical therapy|rehab(?:ilitation)?)\b/i.test(name);
}

/** Columns for the named plans: plan-level In/Out when a directory gave one, carrier-level In* otherwise. */
/** A dentist (DDS/DMD, dental taxonomy): Medicare medical networks do not list dentists, so ❌ there is not a medical miss. */
function isDentalProvider(d) {
  if (d && (d.isDentist || (d.dental && d.dental.isDentist))) return true;
  const t = [d && d.doctorName, d && d.requestedName, d && d.taxonomy, d && d.specialty, d && d.taxonomyDescription, ...((d && d.taxonomies) || []).map((x) => (x && (x.desc || x.description)) || x)].filter((x) => typeof x === 'string').join(' ');
  return /\b(?:dds|dmd|dentist\w*|dentisry|dental)\b/i.test(t);
}

function networkForCarrier(d, carrier) {
  return ((d && d.networks) || []).find((x) => carrierKey(x.carrier) === carrier || new RegExp(String(carrier || '').replace(/\s+/g, '\\s*'), 'i').test(String(x.carrier || ''))) || null;
}

function locationOonAtPlan(d, carrier) {
  const net = networkForCarrier(d, carrier);
  if (!net) return false;
  if (net.locationOon) return true;
  if (NS.isOutOfNetworkBanner(net.status) || NS.isOutOfNetworkBanner(net.networkStatus)) return true;
  return ((net.matches || [])).some((m) => NS.isOutOfNetworkBanner(m.networkStatus || m.status));
}

function namedPlanColumns(named, matrix, doctors) {
  return named.map((np) => {
    const row = matrix.find((p) => p.planId.slice(0, 9) === np.planId.slice(0, 9));
    // A plan named by ID only ("H1019-006") has no carrier word, and the lookup matrix only knows
    // plans a directory listed by ID — so CarePlus / Doctors carrier hits never reached the cell
    // and every one read "not confirmed" (Victor Rocha, 2026-10-08). The THEI grid knows the carrier.
    const grid = carrierKey(np.name) || (row && row.carrier) ? null : gridRowFor(np.planId, '');
    const carrier = carrierKey(np.name) || (row && row.carrier) || (grid ? R.carrierOfPlan(grid) : '') || '';
    const col = { planId: np.planId, name: row ? row.name : np.name, carrier, type: row ? row.type : planTypeOf(np.name), in: [], inCarrier: [], out: [], unknown: [], notConfirmed: [] };
    for (const d of doctors) {
      const who = shortDoctor(d);
      // A dentist row is drawn from the plan's DENTAL network (gridTable → dentalCell) and never counts toward
      // In / Out / unchecked or the ranking (Gerry Cabrera, 2026-10-19).
      if (isDentalProvider(d)) { (col.dental = col.dental || []).push(who); continue; }
      const priorStatus = priorCellStatus(d, np.planId);
      if (priorStatus === 'in' || priorStatus === 'in_carrier') {
        if (priorStatus === 'in_carrier') col.inCarrier.push(who);
        else col.in.push(who);
        continue;
      }
      if (priorStatus === 'out') { col.out.push(who); continue; }
      if (priorStatus === 'not_confirmed') { col.unknown.push(who); col.notConfirmed.push(who); continue; }
      if (priorStatus === 'timeout' || priorStatus === 'unchecked') { col.unknown.push(who); continue; }
      const inIds = new Set((d.inNetworkPlans || []).map(planIdOf).filter(Boolean).map((x) => x.slice(0, 9)));
      const outIds = new Set((d.outOfNetworkPlans || []).map(planIdOf).filter(Boolean).map((x) => x.slice(0, 9)));
      const key = np.planId.slice(0, 9);
      const locOon = locationOonAtPlan(d, carrier);
      const carrierHit = Boolean(carrier && (d.carriersIn || []).some((c) => carrierKey(c) === carrier || c === carrier));
      const net = ((d.networks || []).find((x) => carrier && (carrierKey(x.carrier) === carrier || new RegExp(String(carrier).split(/\s+/)[0], 'i').test(String(x.carrier || '')))));
      const dirDone = directoryFinished(d, carrier);
      const failed = ((d.failed || []).some((f) => carrier && new RegExp(carrier.split(/\s+/)[0], 'i').test(String(f))))
        || (net && net.status === 'failed');
      const pending = ((d.pending || []).some((f) => carrier && new RegExp(carrier.split(/\s+/)[0], 'i').test(String(f))))
        || (net && net.status === 'pending');
      const incompleteGuest = /^(Aetna|Simply|Wellcare)$/.test(carrier);
      const status = NS.planNetworkStatus({
        planListedIn: inIds.has(key) && !locOon,
        planListedOut: outIds.has(key) || (carrier === 'UnitedHealthcare' && uhcUnlisted(d)),
        locationOon: locOon,
        checkFailed: Boolean(!dirDone && failed),
        checkPending: Boolean(pending),
        directoryFinished: dirDone,
        carrierHit,
        sharedNetworkTwinIn: Boolean(
          carrier && carrierHitIsPlanHit(carrier, np.planId) && carrierHit && !locOon
          && !(net && (net.planLevelOnly || net.source === 'medicare.gov'))
        ),
        partialDirectory: (isPartialDirectory(d, carrier) || incompleteGuest) && (dirDone || carrierWasAttempted(d, carrier)),
        orgCompleteMiss: carrier === 'HealthSun' && doctorIsOrg(d),
        // ❌ only when both the carrier directory and medicare.gov missed — no carrier exception
        // (Yahoska / Mr. Paredes, 2026-12-03: Doctors PDF-alone was still ❌). A stub/saved Out
        // with no network object is a finished both-source miss for UHC / Solis / Humana only.
        bothSourcesMiss: Boolean(net && net.bothSourcesMiss)
          || (!net && /^(UnitedHealthcare|Solis|Humana)$/.test(carrier)
            && (outIds.has(key) || (carrier === 'UnitedHealthcare' && uhcUnlisted(d)))),
        secondSourceNotRequired: !/^(UnitedHealthcare|Solis|Humana|Doctors HealthCare)$/.test(carrier),
      });
      if (status === NS.STATUS.IN) col.in.push(who);
      else if (status === NS.STATUS.OUT) col.out.push(who);
      else if (status === NS.STATUS.NOT_CONFIRMED) { col.unknown.push(who); col.notConfirmed.push(who); }
      else col.unknown.push(who);
    }
    return col;
  });
}

// ─── Doctor/Drug Comparison Table Rules (services/comparisonRules.js) ───────

const R = require('./comparisonRules');
const DENTAL = require('./dentalDirectory');
const GROUPS = require('./medicalGroupRules');
const { restrictionsUnknown } = D;

// Pending-lookup labels that cover each carrier (providerNetwork `pending`).
const PENDING_FOR = {
  UnitedHealthcare: /uhc|united/i,
  Humana: /humana/i,
  Aetna: /aetna/i,
  Simply: /simply/i,
  'Doctors HealthCare': /doctors/i,
  Devoted: /devoted/i,
  'Florida Blue': /blue/i,
  HealthSun: /healthsun/i,
  Wellcare: /sunfire|wellcare/i,
  CarePlus: /careplus/i,
  Solis: /solis/i,
};
// No directory check exists for these. (Solis left 2026-10-06: its 2027 county PDF index is searched by name.)
const NO_LIVE_DIRECTORY = [];

function solisAsOfLabel() {
  try { return require('./solisDirectory').solisIndexAsOfLabel() || ''; } catch (_) { return ''; }
}

function solisUncheckedReason(d) {
  if (d && d.identityPending) return 'doctor not yet identified';
  const npi = String((d && (d.npi || d.requestedNpi)) || '').replace(/\D/g, '');
  if (d && !npi) return 'doctor not yet identified';
  const net = ((d && d.networks) || []).find((x) => /solis/i.test(String(x.carrier)));
  if (!net) return 'no match run';
  if (net.status === 'unavailable') return 'county not covered';
  if (net.status !== 'checked') return 'no match run';
  return '';
}

/** Where the Solis cells came from: the 2027 county PDF index, by name (no NPIs in the PDF). */
function solisFlag(docs) {
  const listed = [];
  const notListed = [];
  const uncheckedReasons = [];
  for (const d of docs || []) {
    const net = (d.networks || []).find((x) => /solis/i.test(String(x.carrier)));
    const who = titleCase(shortDoctor(d));
    if (net && net.status === 'checked' && net.inNetwork && (net.directoryMatches || []).length) {
      const m = net.directoryMatches[0];
      listed.push(`${who} = ${m.name} (p. ${m.pages.join(', ')})`);
    } else if (net && net.status === 'checked') {
      notListed.push(who);
    } else {
      uncheckedReasons.push(solisUncheckedReason(d));
    }
  }
  const asOf = solisAsOfLabel() || 'the PDF index date';
  const found = listed.length ? ` Listed: ${listed.join('; ')}.` : '';
  // Only say a doctor "is not listed" when that doctor's PDF check actually ran.
  const missed = notListed.length
    ? (listed.length ? ` ${notListed.length} not listed.` : ` None of the ${notListed.length} checked doctor${notListed.length === 1 ? ' is' : 's are'} listed.`)
    : '';
  const byReason = {};
  for (const r of uncheckedReasons) byReason[r] = (byReason[r] || 0) + 1;
  const unch = Object.keys(byReason).length
    ? ` ${uncheckedReasons.length} not checked (${Object.entries(byReason).map(([r, n]) => (Object.keys(byReason).length === 1 ? r : `${n} ${r}`)).join('; ')}).`
    : '';
  return `⚠️ Solis: checked by name against the 2027 Solis county provider directory PDF (current as of ${asOf}; the PDF has no NPIs).${found}${missed}${unch}`;
}

/** Where the CarePlus cells came from: the 2027 county PDF index (partial list), by name. */
// Carriers with no directory Max can search: tell her exactly where to check by hand.
const MANUAL_CHECK = [
  { re: /wellcare/i, label: 'Wellcare', note: R.WELLCARE_DIR_NOTE },
  { re: /gold kidney|\bH1526\b/i, label: 'Gold Kidney', note: 'no PDF directory — search providerportal.goldkidney.com, or call Member Services (844) 294-6535 for a printed directory' },
];
function manualCheckNotes(cols) {
  const seen = new Set();
  const out = [];
  for (const c of cols || []) {
    const hay = `${c.carrier || ''} ${c.name || ''} ${c.planId || ''}`;
    for (const m of MANUAL_CHECK) {
      if (!seen.has(m.label) && m.re.test(hay)) { seen.add(m.label); out.push(`${m.label}: ${m.note}`); }
    }
  }
  return out.length ? `⚠️ Check by hand — ${out.join('; ')}.` : '';
}

function careplusFlag(docs) {
  const usedGuest = (docs || []).some((d) => {
    const net = (d.networks || []).find((x) => /careplus/i.test(String(x.carrier)));
    return net && (net.source === 'findcare' || net.partialList === false);
  });
  if (usedGuest) return '';
  const listed = [];
  const mgovListed = [];
  let unchecked = 0;
  let missed = 0;
  let bothMiss = 0;
  let blocked = 0;
  for (const d of docs || []) {
    const net = (d.networks || []).find((x) => /careplus/i.test(String(x.carrier)));
    if (net && net.inNetwork && (net.directoryMatches || []).length) {
      const m = net.directoryMatches[0];
      listed.push(`${titleCase(shortDoctor(d))} = ${m.name} (p. ${m.pages.join(', ')})`);
    } else if (net && net.inNetwork && (net.source === 'medicare.gov' || net.planLevelOnly)) {
      const ids = (net.plans || []).map(planIdOf).filter(Boolean).join(', ');
      mgovListed.push(`${titleCase(shortDoctor(d))}${ids ? ` (${ids})` : ''}`);
    } else if (!net || net.status !== 'checked') unchecked += 1;
    else {
      missed += 1;
      if (net.bothSourcesMiss) bothMiss += 1;
      if (net.medicareGovBlocked) blocked += 1;
    }
  }
  let asOf = '';
  try { asOf = require('./careplusDirectory').careplusIndexAsOfLabel() || ''; } catch (_) { asOf = ''; }
  const found = listed.length ? ` Listed in directory: ${listed.join('; ')}.` : '';
  const mgov = mgovListed.length ? ` Listed on medicare.gov: ${mgovListed.join('; ')}.` : '';
  const miss = bothMiss
    ? ` ${bothMiss} not in carrier directory or medicare.gov.`
    : (missed ? ` ${missed} not listed — the CarePlus PDF is a partial list, so that is "not confirmed", not Out; verify at CarePlusHealthPlans.com/FindCare.` : '');
  const blockedNote = blocked ? ' medicare.gov blocked, retry in a few min.' : '';
  const unch = unchecked ? ` ${unchecked} not checked (no 2027 CarePlus directory loaded for this county yet).` : '';
  return `⚠️ CarePlus: 2027 county PDF (${asOf ? `updated ${asOf}` : 'updated Sep 2026'}; partial) + medicare.gov.${found}${mgov}${miss}${blockedNote}${unch}`;
}

/** The carrier's live directory answered for this doctor (not pending, not failed, identity confirmed). */
/** Solis is a local name index: it counts as checked only when the lookup says so. */
function solisChecked(d) {
  return (d.networks || []).some((x) => /solis/i.test(String(x.carrier)) && x.status === 'checked');
}
/** CarePlus is a local name index too (partial list): checked only when a county index answered. */
function careplusChecked(d) {
  return (d.networks || []).some((x) => /careplus/i.test(String(x.carrier)) && x.status === 'checked');
}

/** HealthSun's 2027 directory name index answered for this doctor's county. */
function healthsunChecked(d) {
  return (d.networks || []).some((x) => /healthsun/i.test(String(x.carrier)) && x.directoryStatus === 'checked');
}

/** UHC finished, the doctor is on no UHC plan, and UHC + medicare.gov both missed. */
function uhcUnlisted(d) {
  if (!directoryFinished(d, 'UnitedHealthcare')) return false;
  const net = networkForCarrier(d, 'UnitedHealthcare');
  if (net && !net.bothSourcesMiss) return false;
  const uhc = (x) => carrierKey(String(x || '')) === 'UnitedHealthcare';
  if ((d.carriersIn || []).some(uhc) || (d.inNetworkPlans || []).some(uhc)) return false;
  return (d.outOfNetworkPlans || []).some(uhc);
}

function carrierWasAttempted(d, carrier) {
  if (!d || !carrier) return false;
  if (carrier === 'Solis') return solisChecked(d);
  if (carrier === 'CarePlus') return careplusChecked(d);
  if (carrier === 'HealthSun' && healthsunChecked(d)) return true;
  const re = PENDING_FOR[carrier];
  const blob = (x) => String(x || '');
  if ((d.carriersIn || []).some((c) => carrierKey(c) === carrier || (re && re.test(blob(c))))) return true;
  if ((d.pending || []).some((p) => re && re.test(blob(p)))) return true;
  if ((d.failed || []).some((p) => re && re.test(blob(p)))) return true;
  if ((d.networks || []).some((n) => (carrierKey(n.carrier) === carrier || (re && re.test(blob(n.carrier)))) && n.status && n.status !== 'unchecked')) return true;
  const planBlob = [...(d.inNetworkPlans || []), ...(d.outOfNetworkPlans || [])].join(' ');
  if (re && re.test(planBlob)) return true;
  // Doctors and Devoted are complete directories: a finished job with no pending/failed
  // for that carrier is a real miss (fixtures often omit the network row).
  if ((carrier === 'Doctors HealthCare' || carrier === 'Devoted') && ['done', 'partial'].includes(d.status)) {
    if (re && !(d.pending || []).some((p) => re.test(blob(p))) && !(d.failed || []).some((p) => re.test(blob(p)))) return true;
  }
  return carrierCheckRan(d, carrier) && Boolean(RAN_CHECK_CARRIERS[carrier]);
}

function directoryFinished(d, carrier) {
  if (!d || d.identityPending) return false;
  if (carrier === 'Solis' && !solisChecked(d)) return false;
  if (carrier === 'CarePlus' && !careplusChecked(d)) return false;
  if (!carrierWasAttempted(d, carrier)) return false;
  if (!carrierCheckRan(d, carrier)) return false;
  if (d.status !== 'done' && d.status !== 'partial') return false;
  // The directory index answered even if the live FHIR call did not.
  if (carrier === 'HealthSun' && healthsunChecked(d)) return true;
  const re = PENDING_FOR[carrier];
  if (!re || NO_LIVE_DIRECTORY.includes(carrier)) return false;
  return ![...(d.pending || []), ...(d.failed || [])].some((p) => re.test(String(p)));
}

// Carriers whose network entry says whether a lookup actually ran (providerNetwork.structuredFor).
const RAN_CHECK_CARRIERS = { Aetna: /aetna/i, Simply: /simply/i, Wellcare: /wellcare/i };
/** Aetna / Simply / Wellcare: true only when this doctor's lookup for that carrier actually ran. */
function carrierCheckRan(d, carrier) {
  const re = RAN_CHECK_CARRIERS[carrier];
  if (!re) return true;
  const net = (d.networks || []).find((x) => re.test(String(x.carrier)));
  return Boolean(net && (net.status === 'checked' || net.status === 'in_network' || net.inNetwork));
}

/** Rule 9: "❔ unchecked" = never checked, "❔ not confirmed" = checked, no result. */
function wellcareFlag() {
  return `⚠️ Wellcare: ${R.WELLCARE_DIR_NOTE}`;
}

function unknownCell(d, carrier) {
  const status = d && d.status;
  // A match she has not confirmed is never counted In or Out (rule 10).
  if (d && d.identityPending) return R.NOT_CONFIRMED_CELL;
  if (status === 'timeout') return R.TIMED_OUT_CELL;
  if (status === 'error') return R.UNCHECKED;
  if (status === 'not_found') return R.NOT_CONFIRMED_CELL;
  if (!carrier || NO_LIVE_DIRECTORY.includes(carrier)) return R.UNCHECKED;
  const re = PENDING_FOR[carrier];
  // Still answering at the deadline (pending) is a timeout — show ⏱, never a silent ❔ (Zaida / CCOS-48).
  if (re && (d.pending || []).some((p) => re.test(String(p)))) return R.TIMED_OUT_CELL;
  const net = (d.networks || []).find((x) => carrierKey(x.carrier) === carrier || (re && re.test(String(x.carrier || ''))));
  if (net && (net.status === 'timeout' || net.error === 'timeout')) return R.TIMED_OUT_CELL;
  if (carrier === 'Solis' && !solisChecked(d)) return R.UNCHECKED;
  if (carrier === 'CarePlus' && !careplusChecked(d)) return R.UNCHECKED;
  if (!carrierWasAttempted(d, carrier)) return R.UNCHECKED;
  // No lookup ran for this carrier (skipped, no directory, never started) → unchecked, not "not confirmed".
  if (!carrierCheckRan(d, carrier)) return R.UNCHECKED;
  if (re && (d.failed || []).some((p) => re.test(String(p)))) return R.UNCHECKED;
  if (carrier === 'Wellcare') return R.WELLCARE_CELL;
  return R.NOT_CONFIRMED_CELL;
}




/**
 * Rule 10: is the NPI match the doctor she asked for?
 * 'last_name' — asked by last name only; 'mismatch' — the matched first name is a
 * different person ("Ian Del Conde" → Cesar A Conde, "Carlos Sosa" → Amanda C Sosa);
 * '' — fine (or nothing was matched).
 */
function uniqueLastNameMatch(d) {
  if (!d || !d.npi || !d.doctorName) return false;
  const count = Number(d.npiCandidateCount);
  if (Number.isFinite(count) && count > 1) return false;
  return true;
}

function identityIssue(d) {
  if (!d || !d.doctorName || !['done', 'partial'].includes(d.status)) return '';
  // Looked up by the NPI saved on her workup / that she confirmed: that IS the confirmed match — never ask again
  // (Gerry Cabrera, 2026-10-19: "Abilio Armando Coello (NPI 1720081037) is correct", then asked again two turns later).
  if (d.requestedNpi && d.npi && String(d.requestedNpi) === String(d.npi)) return '';
  // Last-name-only: auto-accept a unique specialty/location-consistent match (Zaida: Margolis, Dabus).
  // Ask only when there are multiple real matches.
  if (lastNameOnly(d)) return uniqueLastNameMatch(d) ? '' : 'last_name';
  // A directory listed the same name + specialty under a different NPI than the one we resolved —
  // that is not proof of Out (Maritza Paredes / Anthony Gonzalez CRNA vs surgeon, 2026-12-03).
  if (d.directoryAlias && d.directoryAlias.npi && String(d.directoryAlias.npi) !== String(d.npi || '')) return 'confirm';
  const askedSpec = d.requestedSpecialty || d.intakeSpecialty || d.askedSpecialty || '';
  if (askedSpec && d.specialty) {
    const agrees = require('./npiRegistry').specialtyAgrees;
    if (typeof agrees === 'function'
      && agrees(askedSpec, { taxonomies: [{ desc: d.specialty, primary: true, code: d.taxonomyCode || '' }] }) === false) {
      return 'confirm';
    }
  }
  // She named a medical practice ("Natalie Regalado - Baptist Medical Group") and the name search found a chiropractor /
  // optometrist / podiatrist / dentist with the same name: not the doctor she means (Jackie Alexander, 2026-10-13).
  const credTail = (String(d.doctorName || '').trim().match(/\b(dc|od|dpm|dds|dmd)\.?$/i) || [])[1];
  const requestedRaw = String(d.requestedName || '');
  if (credTail && / [-–—] /.test(requestedRaw)
    && /\b(?:medical|hospital|institute|baptist|health|clinic|gastro|cardio\w*|surgeon|surgery|specialist|group|primary)\b/i.test(requestedRaw)
    && !/\b(?:dent\w*|dds|dmd|chiro\w*|optom\w*|eye|vision|podiat\w*|ophthal\w*)\b/i.test(requestedRaw)) return 'confirm';
  const askedRaw = cleanAskedDoctorName(shortDoctor(d)) || shortDoctor(d);
  const matchedRaw = cleanAskedDoctorName(d.doctorName) || d.doctorName;
  const asked = plainWords(askedRaw);
  const matched = plainWords(matchedRaw);
  if (asked.length >= 2 && !matched.includes(asked[0])) return 'mismatch';
  // Same first and last with only an extra/missing middle or initial (Michele Taubman ≈ Michele Lynn Taubman)
  // auto-accepts below: a full middle she gave that the match lacks still flags (Carlos Santa Cruz ≠ Carlos A Cruz).
  // A full middle word she gave ("Carlos SANTA Cruz") that the match does not carry — not as a
  // word, not as its initial — is a different person (Carlos A Cruz ≠ Carlos Santa-Cruz).
  const orgTest = require('./npiRegistry').looksLikeOrganization;
  const isOrg = d.isOrg || (typeof orgTest === 'function' ? orgTest(shortDoctor(d)) : /\b(associates|group|center|clinic|llc|inc|corp|surgery|medical|health)\b/i.test(shortDoctor(d)));
  if (asked.length >= 3 && !isOrg) {
    const raw = String(d.doctorName || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(ROLE_WORDS_RE, ' ').split(/[^a-z']+/).filter(Boolean);
    const initials = new Set(raw.filter((w) => w.length === 1));
    // "Armand" for "Armando": one letter off is her spelling of the same middle name, not another person.
    const near = (w) => matched.some((m) => m.length >= 4 && (m.startsWith(w) || w.startsWith(m)) && Math.abs(m.length - w.length) <= 1);
    const missing = asked.slice(1, -1).filter((w) => w.length >= 3 && !matched.includes(w) && !initials.has(w[0]) && !near(w));
    if (missing.length) return 'mismatch';
  }
  return '';
}


function shortSpecialtyTerm(d) {
  const specName = displaySpecialty(d);
  if (!specName) return '';
  const first = String(specName).split(/[,;/]| and /i)[0].trim();
  if (!first) return '';
  if (first.length <= 20) return titleCase(first);
  return titleCase(first.slice(0, 20).replace(/\s+\S*$/, '').trim() || first.slice(0, 20));
}

/** Rule 10: name + NPI by default. Short specialty only on an identity flag, a same-name clash, or when she asks. */
function doctorLabel(d, opts = {}) {
  const asked = titleCase(shortDoctor(d));
  const issue = d && d.identityPending !== undefined ? d.identityPending : identityIssue(d);
  const flag = issue === 'wrong' ? ' ⚠️ wrong doctor — tell me who'
    : issue === 'mismatch' ? ' ⚠️ different name — confirm match' : issue ? ' ⚠️ confirm match' : '';
  const matched = d && d.doctorName && !['not_found', 'timeout', 'error'].includes(d.status) ? cleanName(d.doctorName) : '';
  if (!matched) return `${asked}${lastNameOnly(d) ? ' ⚠️ confirm match' : ''}`;
  const askedWords = plainWords(asked);
  const same = askedWords.length > 0 && askedWords.every((w) => plainWords(matched).includes(w)) && !lastNameOnly(d);
  const name = same ? matched : `${matched} (asked: ${asked})`;
  const showSpec = Boolean(flag || issue || lastNameOnly(d) || opts.sameNameClash || opts.askSpecialty);
  const spec = showSpec ? shortSpecialtyTerm(d) : '';
  const specBit = spec ? ` · ${spec}` : '';
  const npi = d.npi ? ` · NPI ${d.npi}` : '';
  // A raw "&" in a markdown table cell is how "Physical Medicine & Rehabilitation" wrapped
  // into a second doctor row (Carol Anier, 2026-11-25). "and" is the same word and stays in one cell.
  return `${name}${specBit}${npi}${flag}`.replace(/\s*&\s*/g, ' and ').replace(/\s*\|\s*/g, ' / ');
}

function countsOf(p, n) {
  // A dentist is shown but is neither a medical In / Out nor a doctor still to check. Columns built by
  // namedPlanColumns keep dentists out of in/out/unknown (col.dental); `dentalOut` is the older shape.
  const dental = (p.dentalOut || []).length;
  n -= dental;
  const inN = p.in.length;
  const outN = p.out.length - dental;
  const star = (p.inCarrier || []).length;
  const notConfirmed = (p.notConfirmed || []).length;
  // `unchecked` is what the count row prints; `reallyUnchecked` (never looked up) decides if a plan can be ranked.
  return { inN, outN, star, unchecked: n - inN - outN, reallyUnchecked: n - inN - outN - notConfirmed };
}

/** Rule 6: "X in · Y out · Z unchecked" (✅ In* counts as unchecked at plan level). */
function countText(p, n, notConfirmedN = 0) {
  const c = countsOf(p, n);
  // Same words as the cells: a "❔ not confirmed" doctor is counted as not confirmed, never as unchecked.
  const nc = Math.max(0, Math.min(notConfirmedN, c.unchecked));
  const unchecked = c.unchecked - nc;
  const rest = [unchecked || !nc ? `${unchecked} unchecked` : '', nc ? `${nc} not confirmed` : ''].filter(Boolean).join(' · ');
  return `${c.inN} in · ${c.outN} not in network · ${rest}${c.star ? ` (${c.star} ✅ In*)` : ''}`;
}

/** Rule 6 count text, tallied from one column's rendered cells. ✅ In* counts as unchecked at plan level. */
function cellCountText(cells) {
  const inN = cells.filter((c) => c === CELL.in).length;
  const star = cells.filter((c) => c === CELL.inCarrier).length;
  const outN = cells.filter((c) => c === CELL.out).length;
  const nc = cells.filter((c) => c === R.NOT_CONFIRMED_CELL).length;
  const tN = cells.filter((c) => c === R.TIMED_OUT_CELL).length;
  const unchecked = cells.length - inN - outN - nc - tN - star;
  const rest = [unchecked || (!nc && !tN) ? `${unchecked} unchecked` : '', nc ? `${nc} not confirmed` : '', tN ? `${tN} timed out` : ''].filter(Boolean).join(' · ');
  return `${inN} in · ${outN} not in network · ${rest}${star ? ` (${star} ✅ In*)` : ''}`;
}

/** A dentist's cell: the plan's dental network (services/dentalDirectory.js), never the medical directory. */
function dentalRowCell(d, p) {
  if (!d || d.identityPending || !['done', 'partial'].includes(d.status)) return unknownCell(d, p.carrier || carrierKey(p.name));
  return DENTAL.dentalCell(d.dental, p.planId, p.carrier || carrierKey(p.name) || '');
}

function careplusMissCell(d, p) {
  const carrier = (p && p.carrier) || carrierKey((p && p.name) || '');
  if (carrier === 'Wellcare') return R.WELLCARE_CELL;
  return R.NOT_CONFIRMED_CELL;
}

/** Doctors down the side, plans across the top. */
function gridTable(doctors, plans, opts = {}) {
  if (!plans.length) return '';
  const n = doctors.length;
  const head = `| Doctor | ${plans.map(shortPlanHeader).join(' | ')} |`;
  const sep = `|---|${plans.map(() => '---').join('|')}|`;
  const askSpecialty = /\bspecialt/i.test(String(opts.askText || ''));
  const nameKeyOf = (d) => plainWords(shortDoctor(d)).join(' ');
  const keys = doctors.map(nameKeyOf);
  const clashOf = (d) => {
    const k = nameKeyOf(d);
    return Boolean(k) && keys.filter((x) => x === k).length > 1;
  };
  const grid = doctors.map((d) => {
    const who = shortDoctor(d);
    if (isDentalProvider(d)) return plans.map((p) => dentalRowCell(d, p));
    return plans.map((p) => (
      p.in.includes(who) ? CELL.in
        : (p.inCarrier || []).includes(who) ? CELL.inCarrier
          : p.out.includes(who) ? CELL.out
            : (p.notConfirmed || []).includes(who) ? careplusMissCell(d, p)
            : unknownCell(d, p.carrier || carrierKey(p.name))
    ));
  });
  const rows = doctors.map((d, i) => `| ${doctorLabel(d, { sameNameClash: clashOf(d), askSpecialty })} | ${grid[i].join(' | ')} |`);
  // The count row is tallied from the cells drawn above — never from separate lists, so it always
  // matches what she sees (Maura, 2026-10-07: Aetna grid counts did not match the cells).
  // A dentist row is drawn but left out of the medical tally (Gerry Cabrera, 2026-10-19: Fraga ❌ counted as a miss).
  const medical = doctors.map((d) => !isDentalProvider(d));
  const total = `| **Doctors** | ${plans.map((p, k) => `**${cellCountText(grid.filter((r, i) => medical[i]).map((r) => r[k]))}**`).join(' | ')} |`;
  return [head, sep, ...rows, total].join('\n');
}

function doctorLine(d) {
  const name = shortDoctor(d);
  if (d.status === 'not_found') {
    const sug = (d.suggestions || []).map((x) => `${x.name}${x.specialty ? ` (${x.specialty}${x.city ? `, ${x.city}` : ''})` : ''}`);
    return `- ${name}: NOT CONFIRMED — no exact NPI match${sug.length ? `; closest real providers: ${sug.join('; ')} — ask which one (never ask for an NPI)` : '; no similar name — ask for the spelling or specialty/office (never ask for an NPI)'}`;
  }
  if (d.status === 'timeout' || d.status === 'error') return `- ${name}: NOT CONFIRMED — lookup did not finish`;
  const who = d.doctorName && d.doctorName !== name ? ` (${d.doctorName}${d.npi ? `, NPI ${d.npi}` : ''})` : (d.npi ? ` (NPI ${d.npi})` : '');
  const carriers = (d.carriersIn || []).length ? d.carriersIn.join(', ') : 'no in-network hit in finished checks';
  const pending = (d.pending || []).length ? ` · still pending: ${d.pending.join(', ')}` : '';
  const failedNote = (d.failed || []).length ? ` · check failed (not a miss): ${d.failed.join(', ')}` : '';
  const issue = d.identityPending !== undefined ? d.identityPending : identityIssue(d);
  const flag = issue === 'wrong' ? ' · ⚠️ agent says this is the wrong doctor — results not used; ask who it is'
    : issue === 'mismatch' ? ' · ⚠️ matched a different name — confirm before using these results'
    : issue ? ' · ⚠️ asked by last name only — confirm this is the right doctor' : '';
  return `- ${name}${who}: ${carriers}${pending}${failedNote}${flag}`;
}

function drugNameOf(r) {
  return String((r && (r.drugName || (r.drug && r.drug.name))) || '').trim();
}

function drugRowFor(r, planId) {
  const byId = (r && (r.byPlanId || (r.drug && r.drug.byPlanId))) || {};
  const key = Object.keys(byId).find((k) => k.toUpperCase().slice(0, 9) === String(planId).toUpperCase().slice(0, 9));
  return key ? byId[key] : null;
}

/** Rule 3 (3rd key): sum of exact verified copays; null when any drug is unpriced / unchecked. */
function drugCostFor(planId, drugs) {
  if (!drugs || !drugs.length) return null;
  let total = 0;
  for (const r of drugs) {
    const row = drugRowFor(r, planId);
    if (!row || !row.verified || row.coverage === 'not_covered') return null;
    // Cost differs by strength and none was asked: the lowest-cost covered strength breaks ties
    // (a note says to confirm the dose).
    const usd = Array.isArray(row.strengths) && row.strengths.length > 1
      ? lowestStrengthCost(row.strengths)
      : R.exactDollars(row.costShare);
    if (usd == null) return null;
    total += usd;
  }
  return total;
}

function lowestStrengthCost(strengths) {
  const costs = strengths.filter((v) => v.coverage === 'covered').map((v) => R.exactDollars(v.costShare)).filter((n) => n != null);
  return costs.length ? Math.min(...costs) : null;
}

/** "⚠️ tadalafil cost varies by strength — confirm dose" for every drug split by strength on a table plan. */
/**
 * Drug-level lookup succeeded but the typed strength is not a real product
 * (Levothyroxine 25 mg vs 25 mcg). One short follow-up line — the cell still
 * shows the looked-up tier / cost (Theresa Chamberlain, 2026-12-04).
 */
function impossibleStrengthNotes(drugs) {
  const out = [];
  for (const r of drugs || []) {
    const note = (r && r.strengthNote)
      || [...(r.lookups || []), ...Object.values(r.byPlanId || {})].map((l) => l && l.strengthNote).find(Boolean);
    if (!note || !note.asked) continue;
    const rows = [...(r.lookups || []), ...Object.values(r.byPlanId || {})];
    const ok = rows.some((l) => l && l.verified && (l.tier != null || l.coverage === 'not_covered'));
    if (!ok) continue;
    const raw = String(r.inputName || r.drugName || drugNameOf(r) || 'this drug');
    const askedRe = new RegExp('\\s*' + String(note.asked).replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&') + '\\s*$', 'i');
    const base = raw.replace(askedRe, '').replace(/\s+sodium\b/i, '').replace(/\s+/g, ' ').trim() || 'This drug';
    const suggest = (note.nearest && note.nearest[0]) ? ` Did you mean ${note.nearest[0]}?` : '';
    out.push(`${titleCase(base)} ${note.asked} isn't a real strength.${suggest}`);
  }
  return out;
}

function strengthNotes(drugs, planIds, opts = {}) {
  const askText = String(opts.askText || '');
  const hasDose = (s) => /\d\s*(?:mg|mcg|%|ml)\b/i.test(String(s || ''));
  const out = [];
  for (const r of drugs || []) {
    // Only when the tier or cost really differs by strength on a plan shown: every strength T1 $0 is just "T1 $0"
    // (Tony & Gerry Cabrera, 2026-10-19: "Glipizide cost varies by strength" under T1 $0 cells), and never once she
    // confirmed the dose ("Levothyroxine Sodium 0.2 mg", "metoprolol 100 mg" — Mr. Paredes / Yahoska, 2026-12-03).
    if (hasDose(r.drugName) || hasDose(drugNameOf(r)) || hasDose(r.inputName)) continue;
    const differs = planIds.some((id) => {
      const row = drugRowFor(r, id);
      if (!row || !Array.isArray(row.strengths) || row.strengths.length < 2) return false;
      const covered = row.strengths.filter((v) => v && v.verified && v.coverage === 'covered' && v.tier);
      return new Set(covered.map((v) => `${v.tier}|${v.costShare || row.costShare || ''}`)).size > 1;
    });
    if (!differs) continue;
    const name = (r.nameCorrection && r.nameCorrection.to) || drugNameOf(r);
    if (name) {
      const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${esc}\\b[^\\n]{0,80}\\d+\\s*(?:mg|mcg|ml|units?)\\b`, 'i').test(askText)) continue;
      if (new RegExp(`\\d+\\s*(?:mg|mcg|ml|units?)\\b[^\\n]{0,80}\\b${esc}\\b`, 'i').test(askText)) continue;
    }
    out.push(`⚠️ ${name} cost varies by strength — confirm dose`);
  }
  return out;
}

function cmpKnown(a, b) {
  return a == null || b == null ? 0 : a - b;
}

function signatureOf(p) {
  const s = (xs) => [...(xs || [])].sort().join(',');
  return `${p.carrier}|in:${s(p.in)}|out:${s(p.out)}|star:${s(p.inCarrier)}`;
}

function sameNetworkDiff(a, b) {
  const ga = a.grid || {};
  const gb = b.grid || {};
  const parts = [];
  if (ga.premium && gb.premium && ga.premium !== gb.premium) parts.push(`premium ${ga.premium} vs ${gb.premium}`);
  if (ga.moop && gb.moop && ga.moop !== gb.moop) parts.push(`MOOP ${ga.moop} vs ${gb.moop}`);
  if (ga.type && gb.type && ga.type !== gb.type) parts.push(`${ga.type} vs ${gb.type}`);
  return parts.length ? parts.join('; ') : 'same premium, MOOP and plan type on the grid';
}

function gridRowFor(planId, county) {
  const key = String(planId || '').toUpperCase().slice(0, 9);
  const rows = R.gridPlansForCounty(county);
  return rows.find((g) => String(g.planId || g.id || '').toUpperCase().slice(0, 9) === key)
    || R.gridPlansForCounty('').find((g) => String(g.planId || g.id || '').toUpperCase().slice(0, 9) === key)
    || null;
}

/** County from the thread, then the loaded workup ZIP (33313 → Broward) when the add itself has no county. */
function countyFromWorkupOrAsk(msgs) {
  const list = Array.isArray(msgs) ? msgs : [];
  const fromAsk = R.countyFromAsk(list.map(messageText).join('\n'));
  if (fromAsk) return fromAsk;
  const wk = workupFacts(list);
  return (wk && wk.zip && R.countyForZip(wk.zip)) || '';
}

// Marketing names she types in a plan ask ("add Humana Choice Giveback", "run DrMax-Dade and Humana Gold Plus too"):
// each grid plan's carrier + name with the sheet's working notes taken out ("COMMISSIONABLE 2027", "**NEW 2027"),
// matched after the ask verb, longest name first. A name two grid plans share is ambiguous: she is asked for the ID.
const PLAN_NAME_ASK_RE = /\b(?:check|re-?check|re-?run|run|search|look\s*(?:up|at)|verify|add|include|plus|show|compare|price|try|see|put)\b([^.;?!\n]*)/gi;
function cleanGridPlanName(g) {
  const pn = String(g.planName || '');
  const full = carrierKey(pn) ? pn : `${g.carrier || ''} ${pn}`;
  return full.replace(/\*+/g, ' ').replace(/\b(?:non[-\s]?)?commissionable\b/gi, ' ').replace(/\b(?:new\s+)?20\d\d\b/gi, ' ').replace(/\bnew\b\s*$/i, ' ')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
/** "Health Advantage" and "HealthAdvantage" are the same grid token. */
function foldPlanNameTokens(s) {
  return String(s || '').replace(/\bhealth\s+advantage\b/g, 'healthadvantage');
}
function planNameClauses(seg) {
  return String(seg || '')
    .split(/\s+and\s+|,\s+(?=[A-Za-z])/i)
    .map((s) => s.trim())
    .filter(Boolean);
}
function planNamesInAsk(text, county) {
  const out = { ids: [], ambiguous: [] };
  // Typed IDs always stay. A clause that already has a contract-PBP does not also
  // pull the other-county twin of that marketing name ("add HealthSun Health Advantage Plus · H5431-018").
  // A different name in the same add still matches ("add H1032-196 and HealthSun HealthAdvantage").
  const typed = [...String(text || '').matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase().slice(0, 9));
  out.ids = [...new Set(typed)];
  // "doctors select" / "drs select" / "DrSelect" are nicknames for H4140-023, not the grid
  // marketing string "Doctors DrSelect-SFL".
  if (R.doctorsSelectAsked(text)) {
    const row = R.doctorsSelectPlanForCounty(county);
    if (row && !out.ids.includes(row.planId) && !out.ids.includes(row.planId.slice(0, 9))) out.ids.push(row.planId);
  }
  const segs = [...String(text || '').matchAll(PLAN_NAME_ASK_RE)].map((m) => m[1]);
  if (!segs.length) return out;
  const byName = new Map();
  for (const g of R.gridPlansForCounty(county || '')) {
    const nm = foldPlanNameTokens(cleanGridPlanName(g));
    if (nm.split(' ').length < 2) continue;
    const id = String(g.planId || g.id).toUpperCase();
    if (!byName.has(nm)) byName.set(nm, []);
    if (!byName.get(nm).includes(id)) byName.get(nm).push(id);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  for (const seg of segs) {
    for (const clause of planNameClauses(seg)) {
      if (/\b[HR]\d{4}-\d{3}/i.test(clause)) continue;
      let hay = ` ${foldPlanNameTokens(String(clause).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())} `;
      for (const nm of names) {
        if (!hay.includes(` ${nm} `)) continue;
        hay = hay.split(` ${nm} `).join(' | ');
        const ids = byName.get(nm);
        if (ids.length === 1) { if (!out.ids.includes(ids[0])) out.ids.push(ids[0]); } else if (!out.ambiguous.some((a) => a.name === nm)) out.ambiguous.push({ name: nm, ids });
      }
    }
  }
  return out;
}

/** Grid plans she names by marketing name ("UHC MedicareMax FL-0028") in her county — longest name first. */
function gridPlansByName(text, county) {
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const hay = ` ${norm(text)} `;
  const rows = R.gridPlansForCounty(county || '');
  const hits = [];
  for (const g of rows) {
    const name = norm(g.planName);
    const carrier = norm(g.carrier);
    const bare = carrier && name.startsWith(`${carrier} `) ? name.slice(carrier.length + 1) : name;
    // The distinctive part must carry a plan number ("FL-0028", "001") or be 3+ words — never just "Gold Plus".
    if (!/\d/.test(bare) && bare.split(' ').length < 3) continue;
    if (hay.includes(` ${name} `) || hay.includes(` ${bare} `)) hits.push({ id: String(g.planId || g.id).toUpperCase(), len: bare.length });
  }
  hits.sort((a, b) => b.len - a.len);
  return [...new Set(hits.map((h) => h.id))];
}

/** "the client's current plan (H1045-001) and the plan you asked to include (H5420-001)". */
function pinnedWhy(pinnedCols, ask) {
  const cur = ((String(ask || '').match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '').toUpperCase();
  const isCur = (c) => cur.includes(c.planId.slice(0, 9)) || !/^Include plans:/m.test(String(ask || ''));
  const a = pinnedCols.filter(isCur).map((c) => c.planId);
  const b = pinnedCols.filter((c) => !isCur(c)).map((c) => c.planId);
  return [a.length ? `the client's current plan (${a.join(', ')})` : '', b.length ? `the plan${b.length > 1 ? 's' : ''} you asked to include (${b.join(', ')})` : ''].filter(Boolean).join(' and ');
}

function bump(map, reason) {
  if (reason) map.set(reason, (map.get(reason) || 0) + 1);
}


/** True when the newest user message only confirms or removes doctors — columns stay as last shown. */
function isDoctorOnlyColumnFollowUp(t, msgs) {
  const text = String(t || '').trim();
  if (!text) return false;
  if (R.isExclusivePlanSet(text)) return false;
  if (RANK_ASK_RE.test(text) || CORE_ALL_RE.test(text) || FIND_ALL_PLANS_RE.test(text)) return false;
  if (R.csnpRunAsk && R.csnpRunAsk(text)) return false;
  if (/\brun\s+(?:other|more)\s+plans\b/i.test(text)) return false;
  if (WANTS_ALTERNATIVES_RE.test(text)) return false;
  if (planTypeAsk(text)) return false;
  if (/\b[HR]\d{4}-\d{3}/i.test(text)) return false;
  if (R.carriersRequested(text).length) return false;
  if (R.wantsOtherCarrier && R.wantsOtherCarrier(text)) return false;
  if (LW.isFirstLastDoctorRemoval(text)) return true;
  if (LW.isComparisonRemoval(text)) return false;
  if (typeof LW.workupPlanAddSet === 'function' && LW.workupPlanAddSet(text, msgs || []).length) return false;
  if (workupCarrierEditSet(text, msgs || []).length) return false;
  if (/^\s*(?:yes|yep|yeah|correct|right|ok(?:ay)?)\b/i.test(text)
    && /\b(?:right|correct|same)\s+doctors?\b/i.test(text)) return true;
  const prev = Array.isArray(msgs)
    ? [...msgs].slice(0, msgs.map((x) => x && x.role).lastIndexOf('user')).reverse().find((m) => m && m.role === 'assistant')
    : null;
  const prevT = prev ? messageText(prev) : '';
  if (/Confirm the (?:doctor )?match/i.test(prevT)
    && /\b(?:yes|yep|yeah|correct|right|confirm(?:ed)?|ok(?:ay)?)\b/i.test(text)
    && !/\b(?:no|not|wrong)\b/i.test(text)) return true;
  return false;
}

function priorDoctorNames(d, row) {
  const fromDoc = [shortDoctor(d), d && d.doctorName, d && d.requestedName, d && d.name].filter(Boolean);
  const fromRow = row ? [row.displayName, row.name].filter(Boolean) : [];
  return { fromDoc, fromRow };
}

function namesMatchDoctor(a, b) {
  const x = cleanAskedDoctorName(a) || a;
  const y = cleanAskedDoctorName(b) || b;
  if (!x || !y) return false;
  if (sameDoctorName(x, y) || looseSameDoctor(x, y) || fuzzySameDoctor(x, y)) return true;
  const fa = LW.firstLastName(x);
  const fb = LW.firstLastName(y);
  return Boolean(fa && fb && fa.first === fb.first && fa.last === fb.last);
}

function findPriorDoctorRow(d, prior) {
  const rows = (prior && prior.rows) || [];
  const npi = String((d && (d.npi || d.requestedNpi)) || '').replace(/\D/g, '');
  if (npi) {
    const byNpi = rows.find((r) => r.npi && r.npi === npi);
    if (byNpi) return byNpi;
  }
  const names = [shortDoctor(d), d && d.doctorName, d && d.requestedName, d && d.name].filter(Boolean);
  return rows.find((r) => names.some((nm) => namesMatchDoctor(nm, r.displayName || r.name))) || null;
}

function isRecheckDoctor(d, recheckDoctors) {
  const list = (recheckDoctors || []).map((n) => cleanAskedDoctorName(n) || n).filter(Boolean);
  if (!list.length) return false;
  const names = [shortDoctor(d), d && d.doctorName, d && d.requestedName, d && d.name].filter(Boolean);
  return names.some((nm) => list.some((r) => namesMatchDoctor(nm, r)));
}

function saidYesForDoctor(askText, d) {
  const who = shortDoctor(d);
  const matchedWords = significantNameWords(d && d.doctorName || '');
  const askedWords = significantNameWords(who);
  const lastOf = (ws) => (ws && ws.length ? ws[ws.length - 1] : '');
  return String(askText || '').split('\n').some((l) => {
    if (!/\b(?:yes|yeah|yep|correct|right|confirm(?:ed)?|same)\b/i.test(l) || /\b(?:no|not|wrong)\b/i.test(l)) return false;
    const lw = ` ${plainWords(l).join(' ')} `;
    const hit = (w) => w && lw.includes(` ${w} `);
    return hit(lastOf(matchedWords)) || hit(lastOf(askedWords))
      || namesMatchDoctor(l, who) || namesMatchDoctor(l, d && d.doctorName);
  });
}

function npiAssignmentsInAsk(askText) {
  const out = [];
  for (const line of String(askText || '').split('\n')) {
    if (/^Doctor NPIs/i.test(line) || /structured facts only/i.test(line)) continue;
    if (!/\bnpi\b/i.test(line) || !/\b\d{10}\b/.test(line)) continue;
    const ident = identityFromUserMessage(line);
    if (ident && ident.npi) {
      if (ident.name) ident.name = cleanAskedDoctorName(ident.name) || ident.name;
      out.push(ident);
    }
  }
  return out;
}

function stripNpiTail(s) {
  return String(s || '').replace(/\s*\((?:NPI\s*)?\d{10}\)\s*$/i, '').replace(/\s+NPI\s+\d{10}\s*$/i, '').trim();
}

function substitutionsFromAsk(askText) {
  return [...String(askText || '').matchAll(/Doctor substitution:\s*(.+?)\s*=>\s*(.+?)\.?$/gim)]
    .map((m) => ({ asked: m[1].trim(), name: stripNpiTail(m[2]), npi: (String(m[2]).match(/\b(\d{10})\b/) || [])[1] || '' }));
}

function doctorsToRecheckFromAsk(docs, askText) {
  const ask0 = String(askText || '');
  const confirmed = [...ask0.matchAll(/Doctor matches confirmed:\s*([^\n]+)/gi)]
    .flatMap((m) => m[1].split(/[,;]/)).map((x) => x.replace(/\.$/, '').trim()).filter(Boolean);
  const npisGiven = npiAssignmentsInAsk(ask0);
  const subs = substitutionsFromAsk(ask0);
  const names = [];
  const push = (who) => { if (who && !names.some((n) => namesMatchDoctor(n, who))) names.push(who); };
  for (const d of docs || []) {
    const who = shortDoctor(d);
    if (confirmed.some((nm) => namesMatchDoctor(nm, who) || namesMatchDoctor(nm, d.doctorName))) {
      push(who);
      continue;
    }
    if (saidYesForDoctor(ask0, d)) push(who);
    if (npisGiven.some((ident) => {
      if (ident.name && (namesMatchDoctor(ident.name, who) || namesMatchDoctor(ident.name, d.doctorName) || namesMatchDoctor(ident.name, d.requestedName))) return true;
      const npi = String((d && (d.npi || d.requestedNpi)) || '').replace(/\D/g, '');
      return Boolean(ident.npi && npi && ident.npi === npi);
    })) push(who);
    if (subs.some((s) => {
      const npi = String((d && (d.npi || d.requestedNpi)) || '').replace(/\D/g, '');
      return namesMatchDoctor(s.asked, who) || namesMatchDoctor(s.name, who)
        || namesMatchDoctor(s.asked, d.doctorName) || namesMatchDoctor(s.name, d.doctorName)
        || namesMatchDoctor(s.asked, d.requestedName) || namesMatchDoctor(s.name, d.requestedName)
        || (s.npi && npi && s.npi === npi);
    })) push(who);
  }
  return names;
}

/** Name grew from a candidate pick, or the NPI on the doctor changed from a different NPI. */
function identityNewlyResolved(d, prior) {
  const row = findPriorDoctorRow(d, prior);
  if (!row) return false;
  const newName = cleanAskedDoctorName((d && (d.doctorName || d.requestedName || d.name)) || '') || '';
  const oldName = cleanAskedDoctorName(row.displayName || row.name || '') || '';
  if (newName && oldName && plainWords(newName).length > plainWords(oldName).length && namesMatchDoctor(newName, oldName)) return true;
  const newNpi = String((d && (d.npi || d.requestedNpi)) || '').replace(/\D/g, '');
  const oldNpi = String(row.npi || '').replace(/\D/g, '');
  // A table row that omitted the NPI is not a new identity (Carol Anier / Ojeda wrap).
  if (newNpi && oldNpi && newNpi !== oldNpi) return true;
  return false;
}

function priorCellStatus(d, planId) {
  const cells = d && d.priorCells;
  if (!cells) return '';
  const want = String(planId || '').toUpperCase();
  if (cells[want]) return cells[want];
  const key = want.slice(0, 9);
  const hit = Object.keys(cells).find((id) => String(id).toUpperCase().slice(0, 9) === key);
  return hit ? cells[hit] : '';
}

function planLabelForPriorId(id, prior) {
  const want = String(id || '').toUpperCase();
  const head = String((prior && prior.header) || '');
  const cols = head.split('|').map((c) => c.trim()).filter(Boolean);
  const col = cols.find((h) => {
    const m = String(h).match(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/i);
    return m && m[1].toUpperCase() === want;
  });
  if (col && /\(([HR]\d{4}-\d{3}[A-Z]?)\)\s*$/i.test(col)) return col;
  const row = gridRowFor(want, '');
  const name = row
    ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim())
    : want;
  return `${name} (${want})`;
}

function applyPriorDoctorResults(docs, prior, opts = {}) {
  if (!prior || !prior.rows || !prior.rows.length) return docs;
  const recheck = opts.recheckDoctors || [];
  return (docs || []).map((d) => {
    if (isRecheckDoctor(d, recheck) || identityNewlyResolved(d, prior)) return d;
    const row = findPriorDoctorRow(d, prior);
    if (!row) return d;
    const inNetworkPlans = [];
    const outOfNetworkPlans = [];
    for (const [id, status] of Object.entries(row.cells || {})) {
      const label = planLabelForPriorId(id, prior);
      if (status === 'in' || status === 'in_carrier') inNetworkPlans.push(label);
      else if (status === 'out') outOfNetworkPlans.push(label);
    }
    const matchedName = row.displayName || cleanAskedDoctorName(row.name) || d.doctorName;
    const notConfirmedPlans = [];
    const timeoutPlans = [];
    for (const [id, status] of Object.entries(row.cells || {})) {
      const label = planLabelForPriorId(id, prior);
      if (status === 'not_confirmed') notConfirmedPlans.push(label);
      else if (status === 'timeout') timeoutPlans.push(label);
    }
    const hasCells = inNetworkPlans.length || outOfNetworkPlans.length || notConfirmedPlans.length || timeoutPlans.length;
    return {
      ...d,
      doctorName: d.doctorName || matchedName,
      npi: d.npi || row.npi || d.requestedNpi,
      status: ['timeout', 'error', 'not_found'].includes(d.status) && hasCells
        ? 'done'
        : (d.status || 'done'),
      // Keep a ❔ row ❔ even if a later identity pass would now clear the flag and
      // let a finished directory miss print as Out (Carol Anier / Ojeda, 2026-11-25).
      identityPending: inNetworkPlans.length || outOfNetworkPlans.length
        ? ''
        : (d.identityPending || ''),
      inNetworkPlans,
      outOfNetworkPlans,
      notConfirmedPlans,
      priorCells: { ...(row.cells || {}) },
    };
  });
}

function shouldReusePriorDoctor(d, prior, recheckDoctors) {
  if (!prior || !prior.rows || !prior.rows.length) return false;
  if (isRecheckDoctor(d, recheckDoctors)) return false;
  if (identityNewlyResolved(d, prior)) return false;
  return Boolean(findPriorDoctorRow(d, prior));
}

function structuredFromPriorDoctor(d, prior) {
  const row = findPriorDoctorRow(d, prior);
  const inNetworkPlans = [];
  const outOfNetworkPlans = [];
  if (row) {
    for (const [id, status] of Object.entries(row.cells || {})) {
      const label = planLabelForPriorId(id, prior);
      if (status === 'in' || status === 'in_carrier') inNetworkPlans.push(label);
      else if (status === 'out') outOfNetworkPlans.push(label);
    }
  }
  const requestedName = (d && (d.doctorName || d.name || d.requestedName)) || (row && (row.displayName || row.name)) || '';
  const doctorName = (row && row.displayName) || (d && d.doctorName) || requestedName;
  const npi = (d && (d.npi || d.requestedNpi)) || (row && row.npi) || '';
  return {
    requestedName,
    doctorName,
    npi,
    requestedNpi: (d && (d.npi || d.requestedNpi)) || npi,
    status: 'done',
    pending: [],
    failed: [],
    networks: [],
    inNetworkPlans,
    outOfNetworkPlans,
    carriersIn: [],
    preservedFromPriorTable: true,
  };
}

function priorLookupResult(d, prior) {
  const structured = structuredFromPriorDoctor(d, prior);
  return {
    doctorName: structured.requestedName,
    status: 'done',
    text: `${structured.doctorName} (preserved from last table)`,
    structured,
  };
}

/**
 * Doctor/Drug Comparison Table Rules, end to end:
 * eligibility filter → county pool from the THEI grid → doctor results for every
 * eligible plan → rank (in ↓, out ↑, drug cost ↑, premium ↑) → >half unchecked to
 * "Could not verify" → same-network twins out of the top 3 → "Why these plans".
 *
 * opts.named: plan list to use as the columns (compare mode); default = plans
 * named in the ask. opts.drugs: lookup_formulary results already finished.
 */
function selectComparison(doctors, askText, opts = {}) {
  const ask0 = String(askText || '');
  const groupYear = require('./planYear').detectPlanYear(ask0);
  // Rule 10: until she confirms a doctor match, its In/Out results do not count.
  const confirmedMatches = [...ask0.matchAll(/Doctor matches confirmed:\s*([^\n]+)/gi)]
    .flatMap((m) => m[1].split(/[,;]/)).map((x) => x.replace(/\.$/, '').trim()).filter(Boolean);
  const wrongMatches = [...ask0.matchAll(/Doctor matches wrong:\s*([^\n]+)/gi)]
    .flatMap((m) => m[1].split(/[,;]/)).map((x) => x.replace(/\.$/, '').trim()).filter(Boolean);
  const typedNpisText = ask0.split('\n').filter((l) => !/^Doctor NPIs/.test(l)).join('\n');
  let docs = (Array.isArray(doctors) ? doctors : []).map((d) => {
    const who = shortDoctor(d);
    // Her latest word wins: a wrong match is never counted, even if an older reply said yes.
    if (d.doctorName && wrongMatches.some((nm) => sameDoctorName(nm, who))) {
      return { ...d, identityPending: 'wrong', inNetworkPlans: [], outOfNetworkPlans: [], carriersIn: [] };
    }
    const issue = identityIssue(d);
    // She typed this exact NPI ("use this for Theresa 1306218243"): that is the confirmation. Her cells
    // were hidden as "not confirmed" behind a "different name" flag she had already settled (Paula Harris, 2026-10-13).
    const typedNpi = d.npi && new RegExp(`\\b${String(d.npi).replace(/\D/g, '')}\\b`).test(typedNpisText);
    // "yes Zubair Ansari" / "Zubair Ansari is correct": her own words naming the matched doctor with a yes confirm it,
    // whatever wording Max's question used (Melmoth Alexander, 2026-10-13).
    const matchedWords = significantNameWords(d.doctorName || '');
    const askedWords = significantNameWords(who);
    const lastOf = (ws) => (ws && ws.length ? ws[ws.length - 1] : '');
    const saidYes = ask0.split('\n').some((l) => {
      if (!/\b(?:yes|yeah|yep|correct|right|confirm(?:ed)?|same)\b/i.test(l) || /\b(?:no|not|wrong)\b/i.test(l)) return false;
      const lw = ` ${plainWords(l).join(' ')} `;
      const lastHit = (ws) => lastOf(ws) && lw.includes(` ${lastOf(ws)} `);
      // First + last of the matched name, or the last name she used ("Yes, Taubman and Ojeda Correal are the right doctors").
      if (matchedWords.length >= 2 && lw.includes(` ${matchedWords[0]} `) && lastHit(matchedWords) && l.length < 200) return true;
      if (lastHit(matchedWords) || lastHit(askedWords)) return true;
      return false;
    });
    if (!issue || typedNpi || saidYes || confirmedMatches.some((nm) => sameDoctorName(nm, who))) return { ...d, identityPending: '' };
    return { ...d, identityPending: issue, inNetworkPlans: [], outOfNetworkPlans: [], carriersIn: [] };
  }).map((d) => (d.identityPending ? d : GROUPS.applyGroupRuleToDoctor(d, ask0, (label) => carrierKey(label), groupYear)));
  // Confirm/remove follow-ups: restore In/Out/❔ from the last table for every doctor that was not just confirmed,
  // so a re-shop or a failed re-lookup cannot wipe Busse / Bostock / Valdes / Almerico, and a ❔ cannot flip
  // to Out (Carol Anier / Ojeda Correal, 2026-11-25).
  const priorTable = opts.priorTable
    || (opts.messages ? LW.lastDoctorTableResults(opts.messages) : null);
  const recheckDoctors = opts.recheckDoctors
    || (priorTable && priorTable.rows && priorTable.rows.length ? doctorsToRecheckFromAsk(docs, ask0) : []);
  if (priorTable && priorTable.rows && priorTable.rows.length) {
    docs = applyPriorDoctorResults(docs, priorTable, { recheckDoctors });
  }
  // Dentists are drawn in the grid but never counted ("No single plan has all the doctors", ranking, counts).
  const n = docs.filter((d) => !isDentalProvider(d)).length;
  // "Carriers requested: Doctors HealthCare, Solis, Devoted" (comparisonAskText) — newest wins.
  const carrierAsks = [...ask0.matchAll(/Carriers requested:\s*([^\n.]+)/gi)];
  const namedSetLine = (ask0.match(/^Named plan set: (.+)$/m) || [])[1];
  // Only the line comparisonAskText emits — never scan the whole ask for "only"
  // (loaded workups say "Only the 'Current plan' line").
  const exclusiveSet = /^Exclusive named plan set\.$/m.test(ask0);
  const carriers = carrierAsks.length && !/^Rank all eligible plans\.$/m.test(ask0) && !namedSetLine && !exclusiveSet
    ? carrierAsks[carrierAsks.length - 1][1].split(',').map((c) => c.trim()).filter(Boolean)
    : [];
  const excludedAsks = [...ask0.matchAll(/Carriers excluded:\s*([^\n.]+)/gi)];
  const excludedSet = new Set(excludedAsks.length ? excludedAsks[excludedAsks.length - 1][1].split(',').map((c) => c.trim()).filter(Boolean) : []);
  const wantsOther = /^Wants another carrier\.$/m.test(ask0);
  const rankAll = /^Rank all eligible plans\.$/m.test(ask0);
  const topN = Math.max(1, Math.min(5, Number((ask0.match(/^Top (\d)\.$/m) || [])[1]) || 3));
  const drugs = dropSupersededNameChecks((opts.drugs || []).filter(Boolean), ask0);
  const answered = Boolean(opts.answered);
  const ask = String(askText || '');
  const constraints = askConstraints(ask);
  const elig = R.eligibilityFromAsk(`${ask}\n${opts.eligibilityText || ''}`);
  if (constraints.noMedicaid) { elig.medicaid = 'none'; elig.levels = []; }
  const county = R.countyFromAsk(ask);
  const matrix = coverageMatrix(docs);
  // An excluded carrier ("drop UHC" / "remove uhc off the grid") never takes her current plan off unless she names it by H-number or plan name.
  const curAskIds = [...String((ask.match(/^Her current plan:\s*([^\n]+)$/m) || ['', ''])[1]).matchAll(/\b([HR]\d{4}-\d{3})/gi)].map((m) => m[1].toUpperCase());
  const offGridCurrent = LW.currentPlanRemovedBy(ask.replace(/^Her current plan:[^\n]*$/gm, ''), curAskIds, (id) => R.carrierOfPlan(gridRowFor(id, county) || { name: '' }));
  const carrierExcludes = (id) => {
    const key = String(id).toUpperCase().slice(0, 9);
    if (curAskIds.includes(key) && !offGridCurrent.has(key)) return false;
    return excludedSet.size > 0 && excludedSet.has(R.carrierOfPlan(gridRowFor(id, county) || { name: '' }));
  };
  let named = Array.isArray(opts.named) ? opts.named : (carriers.length ? [] : namedPlansFromAsk(ask, constraints));
  if (!Array.isArray(opts.named) && namedSetLine) {
    named = namedSetLine.replace(/\.$/, '').split(';').map((x) => {
      const m = x.match(/^\s*(.*?)\s*\(([HR]\d{4}-\d{3}[A-Z]?)\)\s*$/i);
      return m ? { planId: m[2].toUpperCase(), name: m[1] || m[2].toUpperCase() } : null;
    }).filter(Boolean);
    const gone = new Set([...ask0.matchAll(/^Confirmed plan removal:\s*([HR]\d{4}-\d{3})/gm)].map((m) => m[1].toUpperCase()));
    if (gone.size) named = named.filter((p) => !gone.has(p.planId.slice(0, 9)));
  }
  let pinFromAsk = [];
  if (!Array.isArray(opts.named) && !carriers.length && /Wants alternatives to the named plan\(s\)\./.test(ask) && named.length && !exclusiveSet && !namedSetLine) {
    pinFromAsk = named.map((p) => p.planId);
    named = [];
  }
  // "Humana won't work, check another plan": the plans she named before are not the columns
  // any more — re-check the county's eligible plans of the other carriers, her current plan first.
  if (!Array.isArray(opts.named) && wantsOther) {
    const current = (ask.match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '';
    const ids = pinFromAsk.length ? pinFromAsk : [...current.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase());
    pinFromAsk = ids.filter((id) => {
      const row = gridRowFor(id, county);
      if (curAskIds.includes(String(id).toUpperCase().slice(0, 9)) && !offGridCurrent.has(String(id).toUpperCase().slice(0, 9))) return true;
      return !excludedSet.has(R.carrierOfPlan(row || { name: (named.find((p) => p.planId.slice(0, 9) === id.slice(0, 9)) || {}).name || '' }));
    });
    named = [];
  }
  // County ranking ask: every eligible plan is ranked; the plans she said to include and her
  // current plan are pinned, then the top N by doctors in → fewest not in network → drug cost → premium.
  if (!Array.isArray(opts.named) && rankAll) {
    const ids = [];
    for (const lineRe of [/^Her current plan:\s*([^\n]+)$/m, /^Include plans:\s*([^\n]+)$/m]) {
      const line = (ask.match(lineRe) || [])[1] || '';
      for (const m of line.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)) if (!ids.includes(m[1].toUpperCase())) ids.push(m[1].toUpperCase());
    }
    pinFromAsk = ids.filter((id) => !carrierExcludes(id));
    named = [];
  }
  // Carrier ask ("show me Doctors HealthCare"): her current plan is still a column.
  // Mixed carrier + named Select ("Humana and doctors select"): pin Include plans too, or
  // H4140-023 would never join the Humana shop (Yahoska, 2026-12-01).
  if (!Array.isArray(opts.named) && !wantsOther && carriers.length) {
    const current = (ask.match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '';
    const include = (ask.match(/^Include plans:\s*([^\n]+)$/m) || [])[1] || '';
    const ids = [...pinFromAsk];
    for (const m of `${current} ${include}`.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)) {
      const id = m[1].toUpperCase();
      if (!ids.some((x) => x.slice(0, 9) === id.slice(0, 9))) ids.push(id);
    }
    pinFromAsk = ids;
  }
  // Her current plan is a column in every table, including "only A, B, C / no other plans".
  if (!Array.isArray(opts.named) && !wantsOther && !pinFromAsk.length) {
    const current = (ask.match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '';
    pinFromAsk = [...current.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)].map((m) => m[1].toUpperCase());
  }
  // A pinned plan she skipped / is terminating / whose carrier she excluded, or "without the current plan"
  // / "not that plan", is never pinned (it would lead the table anyway).
  const dropsCurrent = /\b(?:without|not|exclude|excluding|skip|drop|remove|no)\s+(?:her\s+|the\s+|my\s+|his\s+)?(?:current plan|that plan|this plan)\b/i.test(ask.replace(/^Her current plan:[^\n]*$/gm, ''));
  pinFromAsk = dropsCurrent ? [] : pinFromAsk.filter((id) => {
    const key = String(id).toUpperCase().slice(0, 9);
    if ([...constraints.skip].some((s) => s.slice(0, 9) === key)) return false;
    return !carrierExcludes(id);
  });
  // "only PPOs" with her current plan an HMO (or the other way round): it is left out, said in one line. Same type: it
  // stays first (Yahoska, 2026-10-19: the current HMO led every PPO-only table).
  const typeAskType = ((ask0.match(/^Plan-type ask: (HMO|PPO)s only\.$/m) || [])[1] || '').toLowerCase();
  const typeLeftOut = [];
  if (typeAskType && !Array.isArray(opts.named)) {
    pinFromAsk = pinFromAsk.filter((id) => {
      const row = gridRowFor(id, county);
      const net = R.networkType(row || { name: id });
      if (net === typeAskType || !curAskIds.includes(String(id).toUpperCase().slice(0, 9))) return true;
      const carrier = R.carrierOfPlan(row || { name: id });
      const short = carrier === 'UnitedHealthcare' ? 'UHC' : carrier;
      typeLeftOut.push(`Current plan (${[short, String(id).toUpperCase()].filter(Boolean).join(' ')}, ${net.toUpperCase()}) left out since you asked for ${typeAskType.toUpperCase()}s only.`);
      return false;
    });
  }
  // Looked-up names first ("Atorvastatin Calcium"), then anything listed but not looked up yet.
  const meds = [];
  for (const m of drugs.map(drugNameOf)) {
    const name = String(m || '').trim();
    if (name && !meds.some((x) => R.sameDrug(x, name))) meds.push(name);
  }
  for (const m of [...(opts.meds || []), ...R.medsFromAsk(ask)]) {
    const name = String(m || '').trim();
    // "rasuvostatin" is answered by the rosuvastatin lookup — not another med to check.
    if (name && !meds.some((x) => R.sameDrug(x, name)) && !drugs.some((r) => drugAnswers(r, name))) meds.push(name);
  }
  // Rule 3's drug-cost key only when something was priced: every lookup failing must not rank plans.
  // Never rank by drug cost while a med is still timed out (its cost is unknown, not $0).
  const pricedDrugs = allDrugLookupsFailed(drugs) || drugs.some((r) => r && r.timedOut) ? [] : drugs;

  const decorate = (cols) => cols.map((c) => {
    const grid = gridRowFor(c.planId, county);
    const bareId = /^[HR]\d{4}-\d{3}[A-Z]?$/i.test(String(c.name || '').trim());
    const gridName = grid ? String(grid.planName || '') : '';
    const name = grid && bareId && gridName ? (carrierKey(gridName) ? gridName : `${grid.carrier || ''} ${gridName}`.trim()) : c.name;
    const like = grid || { name: c.name };
    return { ...c, name, grid, snp: R.snpKind(like), premium: grid ? R.exactDollars(grid.premium) : null, drugCost: drugCostFor(c.planId, pricedDrugs) };
  });

  const out = {
    named: named.length > 0,
    carriers,
    doctors: docs,
    county,
    eligibility: elig,
    columns: [],
    ranked: [],
    couldNotVerify: [],
    couldNotVerifyCount: 0,
    sameNetwork: [],
    excluded: [],
    poolSize: 0,
    whyLine: '',
    header: '',
    flags: [],
    questions: [],
    needCounty: false,
    meds,
    medsToCheck: { drugs: [], planIds: [] },
  };

  let csnpInPlay = false;
  let snpUnknownKinds = new Set();

  // "compare without the current plan": her plan is not a named column either.
  if (dropsCurrent && !Array.isArray(opts.named)) {
    const cur = new Set([...(((ask.match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '').matchAll(/\b([HR]\d{4}-\d{3})/gi))].map((m) => m[1].toUpperCase()));
    named = named.filter((p) => !cur.has(String(p.planId).toUpperCase().slice(0, 9)));
  }
  // Current-plan mention is a baseline, not an exclusive candidate filter. Shop the county's
  // eligible plans unless she locked a named set ("only A, B, C" / 2+ typed IDs / in-network check).
  const pinKey = (id) => String(id || '').toUpperCase().slice(0, 9);
  const extrasBeyondCurrent = named.filter((p) => !pinFromAsk.some((id) => pinKey(id) === pinKey(p.planId)));
  const currentPlanBaseline = !exclusiveSet && !R.isSelectedPlanCheck(ask0) && !Array.isArray(opts.named)
    && pinFromAsk.length > 0 && extrasBeyondCurrent.length === 0
    && !rankAll && !wantsOther && !carriers.length && !typeAskType
    && !/^Run C-SNPs/m.test(ask0);
  if (currentPlanBaseline) named = [];
  const shopAround = rankAll || wantsOther || carriers.length || Boolean(typeAskType)
    || /Wants alternatives to the named plan\(s\)\./.test(ask)
    || /^Run C-SNPs/m.test(ask0)
    || currentPlanBaseline;
  if (!named.length && pinFromAsk.length && !shopAround && !Array.isArray(opts.named)) {
    named = pinFromAsk.map((id) => {
      const row = gridRowFor(id, county);
      const nm = row ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim()) : id;
      return { planId: id, name: nm || id };
    });
  }
  // 2026 PBPs that THEI remaps for 2027 become the 2027 column (H4140-012 → H4140-023 DrSelect-SFL).
  const year = /\b2026\b/.test(ask) && !/\b2027\b/.test(ask) ? 2026 : 2027;
  const remapNotices = [];
  const remapOne = (p) => {
    const mapped = yearPlanId(p.planId, year);
    if (!mapped.from || mapped.id.slice(0, 9) === String(p.planId || '').toUpperCase().slice(0, 9)) return p;
    if (mapped.notice && !remapNotices.includes(mapped.notice)) remapNotices.push(mapped.notice);
    const row = gridRowFor(mapped.id, county);
    return {
      ...p,
      planId: mapped.id,
      name: row
        ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim())
        : (p.name || mapped.id),
    };
  };
  named = named.map(remapOne);
  pinFromAsk = pinFromAsk.map((id) => {
    const mapped = yearPlanId(id, year);
    if (mapped.from && mapped.notice && !remapNotices.includes(mapped.notice)) remapNotices.push(mapped.notice);
    return mapped.id;
  });
  const askedIds = [...new Set([...named.map((p) => p.planId), ...pinFromAsk])];
  const needCounty = R.needsCountyAsk(ask, askedIds, { shopAround: shopAround && !named.length });
  if (named.length) {
    let cols = decorate(namedPlanColumns(named, matrix, docs));
    // A client grid never carries a pile of plans (5+ are cut to 3; up to 4 she typed herself stay): her CURRENT plan (if she has one) + the 1–2 best others
    // by doctors in network (Jackie Alexander, 2026-10-13: six columns, "no way I can send this to my client").
    // The rest are offered, not shown.
    let trimmed = 0;
    const curText = (ask.match(/^Her current plan:\s*([^\n]+)$/m) || [])[1] || '';
    const curIds = new Set([...curText.matchAll(/\b([HR]\d{4}-\d{3})/gi)].map((m) => m[1].toUpperCase()));
    const isCur = (c) => curIds.has(String(c.planId || '').toUpperCase().slice(0, 9));
    // Her current plan persists across follow-up turns: a later turn whose plan set came from the previous
    // table's other columns still leads with it (Jacqueline Alexander, 2026-10-13: answering the doctor
    // questions dropped H5420-001). Not when she skipped it / it is terminating / its carrier is excluded.
    if (!dropsCurrent) {
      for (const id of curIds) {
        if (cols.some((c) => String(c.planId || '').toUpperCase().slice(0, 9) === id)) continue;
        if ([...constraints.skip].some((x) => x.slice(0, 9) === id)) continue;
        if (carrierExcludes(id) || offGridCurrent.has(id)) continue;
        const row = gridRowFor(id, county);
        const nm = row ? (carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim()) : id;
        cols = [...decorate(namedPlanColumns([{ planId: (curText.match(new RegExp(`${id}[A-Z]?`, 'i')) || [id])[0].toUpperCase(), name: nm || id }], matrix, docs)), ...cols];
      }
    }
    // Plans she just added to the grid ("run this search for H7617-107 and H7617-110") join the plans already on it:
    // nothing is cut to make room for them, and they are never the ones cut (Robert and Andrea, 2026-10-19: the
    // 5-plan set was cut back to 3 and her saved Humana Gold / DrMax columns vanished).
    const addedIds = new Set([...String((ask0.match(/^Plans she added:\s*([^\n]+)$/m) || ['', ''])[1]).matchAll(/\b([HR]\d{4}-\d{3})/gi)].map((m) => m[1].toUpperCase()));
    const isAdded = (c) => addedIds.has(String(c.planId || '').toUpperCase().slice(0, 9));
    const cap = addedIds.size ? 6 : 4;
    if (cols.length > cap) {
      const score = (c) => ((c.in || []).length * 100) - ((c.out || []).length * 10) - ((c.unknown || []).length);
      const current = cols.filter(isCur).slice(0, 1);
      const pinned = [...current, ...cols.filter((c) => isAdded(c) && !current.includes(c))];
      const others = cols.filter((c) => !pinned.includes(c)).sort((a, b) => score(b) - score(a));
      const keep = new Set([...pinned, ...others.slice(0, Math.max(0, (addedIds.size ? cap : 3) - pinned.length))]);
      trimmed = cols.length - keep.size;
      cols = cols.filter((c) => keep.has(c));
    }
    // Her current plan is always the first column, like every other table.
    cols = [...cols.filter(isCur), ...cols.filter((c) => !isCur(c))];
    out.columns = cols;
    out.poolSize = cols.length;
    out.header = '**Doctors × top plans**';
    out.whyLine = trimmed
      ? `Why these plans: her current plan first, then the best ${cols.length - 1} of the other ${trimmed + cols.length - 1} in this case. ${trimmed} more available — say "add another".`
      : `Why these plans: the ${cols.length} plan${cols.length === 1 ? '' : 's'} you named — no plans added or swapped.`;
    // A plan or plan type she named is always a column — eligibility is confirmed at enrollment (one line).
    const snpNamed = [];
    for (const c of cols) {
      const e = R.planEligibility(c.grid || gridRowFor(c.planId, county) || { name: c.name }, elig);
      if (c.snp === 'csnp') csnpInPlay = true;
      if (e.status !== 'eligible') snpNamed.push(c.planId);
    }
    if (snpNamed.length) out.flags.push(`SNP eligibility (${snpNamed.join(', ')}) is confirmed at enrollment.`);
    if (n > 0 && cols.some((c) => c.carrier === 'Solis')) out.flags.push(solisFlag(docs));
    if (n > 0 && cols.some((c) => c.carrier === 'CarePlus')) out.flags.push(careplusFlag(docs));
    if (n > 0 && cols.some((c) => c.carrier === 'Wellcare')) out.flags.push(wellcareFlag());
  } else if (needCounty) {
    out.header = '**Doctors × top plans**';
    out.needCounty = true;
  } else if (n > 0 || carriers.length || shopAround) {
    const gridRows = R.gridPlansForCounty(county);
    const pool = gridRows.length
      ? gridRows.map((g) => {
        const planId = String(g.planId || g.id).toUpperCase();
        const row = matrix.find((m) => m.planId.slice(0, 9) === planId.slice(0, 9));
        // Carrier word first so carrierKey() finds it; header prefers the lookup's plan label.
        const gridName = String(g.planName || planId);
        return { planId, name: row ? row.name : (carrierKey(gridName) ? gridName : `${g.carrier || ''} ${gridName}`.trim()), grid: g };
      })
      : matrix.map((m) => ({ planId: m.planId, name: m.name, grid: null }));
    const excluded = new Map();
    const eligible = [];
    const carrierExcluded = new Map(); // carrier → Map(reason → count)
    for (const p of pool) {
      const key = p.planId.slice(0, 9);
      const planCarrier = R.carrierOfPlan(p.grid || { name: p.name });
      // She asked for specific carriers: other carriers are out of scope, not "excluded".
      if (carriers.length && !carriers.includes(planCarrier)) continue;
      // A carrier she ruled out ("Humana won't work") is out of scope too.
      if (excludedSet.has(planCarrier)) continue;
      // "run her drs on the C-SNPs": only C-SNPs are in scope (her other plans stay pinned).
      if (elig.csnpOnly && R.snpKind(p.grid || { name: p.name }) !== 'csnp') continue;
      if ([...constraints.skip].some((id) => id.slice(0, 9) === key)) { bump(excluded, 'plans you skipped / terminating'); continue; }
      const like = p.grid || { name: p.name };
      const net = R.networkType(like);
      if (constraints.onlyPpo && net !== 'ppo') { bump(excluded, 'HMOs — you said PPO only'); continue; }
      if (constraints.onlyHmo && net !== 'hmo') { bump(excluded, 'PPOs — HMO plans only unless you ask for PPO'); continue; }
      const kind = R.snpKind(like);
      if (kind === 'csnp') csnpInPlay = true;
      const e = R.planEligibility(like, elig);
      if (e.status !== 'eligible') {
        if (e.status === 'unknown') snpUnknownKinds.add(kind);
        bump(excluded, e.reason);
        if (carriers.length) {
          if (!carrierExcluded.has(planCarrier)) carrierExcluded.set(planCarrier, new Map());
          bump(carrierExcluded.get(planCarrier), e.reason);
        }
        continue;
      }
      eligible.push(p);
    }
    // Plans a lookup returned that are not on this county's grid are never candidates (rule 2) — say so.
    if (gridRows.length) {
      const poolKeys = new Set(pool.map((p) => p.planId.slice(0, 9)));
      matrix.filter((m) => !poolKeys.has(m.planId.slice(0, 9))).forEach(() => bump(excluded, `plans a lookup returned that are not on the THEI ${county || 'Miami-Dade/Broward'} grid`));
    }
    out.excluded = [...excluded.entries()].map(([reason, count]) => ({ reason, count }));
    out.poolSize = eligible.length;

    const cols = decorate(namedPlanColumns(eligible.map((p) => ({ planId: p.planId, name: p.name })), matrix, docs))
      .map((c) => {
        const k = countsOf(c, n);
        return { ...c, counts: k, verifiable: k.reallyUnchecked * 2 <= n };
      });
    const ranked = cols.filter((c) => c.verifiable).sort((a, b) => (
      b.counts.inN - a.counts.inN
      || a.counts.outN - b.counts.outN
      || cmpKnown(a.drugCost, b.drugCost)
      || cmpKnown(a.premium, b.premium)
      || a.planId.localeCompare(b.planId)
    ));
    out.ranked = ranked;
    const cnv = cols.filter((c) => !c.verifiable);
    out.couldNotVerifyCount = cnv.length;
    out.couldNotVerify = cnv
      .filter((c) => c.counts.inN + c.counts.star > 0)
      .sort((a, b) => (b.counts.inN + b.counts.star) - (a.counts.inN + a.counts.star) || a.planId.localeCompare(b.planId));

    if (carriers.length) {
      // She asked for these carriers: show them — the best eligible plan per carrier
      // (top 3 of one carrier when she named one). Never swapped for other carriers.
      const byCarrier = (c) => cols.filter((x) => R.carrierOfPlan(x.grid || { name: x.name }) === c).sort((a, b) => (
        b.counts.inN - a.counts.inN
        || b.counts.star - a.counts.star
        || a.counts.outN - b.counts.outN
        || cmpKnown(a.drugCost, b.drugCost)
        || cmpKnown(a.premium, b.premium)
        || a.planId.localeCompare(b.planId)
      ));
      const perCarrier = carriers.length === 1 ? 3 : 1;
      for (const c of carriers) {
        // HMO-tab (core) plans first, then the rest; each group keeps the usual ranking.
        let ranked_ = byCarrier(c);
        ranked_ = [...ranked_.filter(isHmoTab), ...ranked_.filter((x) => !isHmoTab(x))];
        const coreIds = corePlanIdsFor(c, county);
        const coreCols = ranked_.filter((x) => coreIds.includes(x.planId.slice(0, 9)));
        if (coreCols.length) {
          ranked_ = [...coreCols, ...ranked_.filter((x) => !coreCols.includes(x))];
          for (const coreCol of [...coreCols].reverse()) {
            if (coreCol.counts.inN + coreCol.counts.star === 0) {
              const solisNote = c === 'Solis'
                ? `Solis is checked by name in the 2027 county provider directory PDF (current as of ${solisAsOfLabel() || 'the PDF index date'}; the PDF has no NPIs) — In/Out is from that PDF, not a live plan-level directory.`
                : `${c}'s core plan leads, but its doctors could not be confirmed (the directory returned no plan-level result) — check it in the carrier's Find Care / directory.`;
              out.flags.unshift(`⚠️ ${shortPlanHeader(coreCol)}: ${solisNote}`);
            }
          }
        }
        // Every core plan of the carrier shows (Doctors HealthCare has two in Miami-Dade), then the best others up to the per-carrier count.
        const picks = ranked_.slice(0, Math.max(perCarrier, coreCols.length));
        out.columns.push(...picks);
        if (!picks.length) {
          const why = carrierExcluded.get(c);
          out.flags.push(`⚠️ ${c}: no eligible plan in ${county || 'Miami-Dade/Broward'}${why ? ` — ${[...why.entries()].map(([r, k]) => `${r} (${k})`).join('; ')}` : ' on the THEI grid'}.`);
        }
      }
      out.columns.filter((c) => !c.verifiable).forEach((c) => out.flags.push(`⚠️ ${shortPlanHeader(c)}: over half the doctors unchecked for this plan — shown because you asked for ${R.carrierOfPlan(c.grid || { name: c.name })}; verify in the carrier directory.`));
      if (carriers.includes('Solis')) out.flags.push(solisFlag(docs));
      if (carriers.includes('CarePlus')) out.flags.push(careplusFlag(docs));
      if (carriers.includes('Wellcare') || cols.some((c) => c.carrier === 'Wellcare')) out.flags.push(wellcareFlag());
      const where = county || 'Miami-Dade + Broward (no ZIP/county given)';
      const excludedText = out.excluded.length ? out.excluded.map((x) => `${x.reason} (${x.count})`).join('; ') : 'none';
      // "top 3 … from 2 eligible" claimed a top 3 that does not exist (Robin Forte, 2026-10-17): say what is there.
      const pool = out.poolSize;
      const picked = perCarrier === 1 ? 'best eligible plan per carrier'
        : pool <= perCarrier ? (pool === 1 ? `the only eligible ${carriers[0]} plan` : `all ${pool} eligible ${carriers[0]} plans`)
          : `top ${perCarrier} eligible ${carriers[0]} plans`;
      const fromPool = perCarrier !== 1 && pool <= perCarrier ? `in ${where}` : `from ${pool} eligible ${carriers.join(' / ')} plan${pool === 1 ? '' : 's'} in ${where}`;
      out.whyLine = `Why these plans: you asked for ${carriers.join(', ')} — ${picked} ${fromPool}. ${R.RANK_ORDER} Excluded: ${excludedText}.`;
      out.header = `**Doctors × ${carriers.join(', ')}**`;
      out.ranked = cols.filter((c) => out.columns.includes(c));
      out.couldNotVerify = [];
      out.couldNotVerifyCount = 0;
    }

    // Compare mode prices meds on a shortlist first; the table only draws from it (rule 8).
    const only = Array.isArray(opts.onlyPlanIds) ? new Set(opts.onlyPlanIds.map((id) => String(id).toUpperCase())) : null;
    // Her client's current plan(s) ("is there something better?"): always the first column(s), then the best of the county.
    const pinIds = [...(Array.isArray(opts.pinPlanIds) ? opts.pinPlanIds : []), ...pinFromAsk].map((id) => String(id).toUpperCase());
    const pinnedCols = [];
    if (pinIds.length) {
      for (const id of pinIds) {
        // Carrier ask + her current plan: the current plan leads, unless that carrier column already shows it.
        if (carriers.length && out.columns.some((c) => c.planId.slice(0, 9) === id.slice(0, 9))) continue;
        const found = cols.find((c) => c.planId.slice(0, 9) === id.slice(0, 9));
        // Name the pinned plan from the grid first: a bare ID has no carrier in it, and a column
        // with no carrier matches no doctor, so every cell came back unchecked (Yahoska, 2026-10-07).
        const pinRow = gridRowFor(id, county);
        const pinName = pinRow
          ? (carrierKey(String(pinRow.planName || '')) ? String(pinRow.planName) : `${pinRow.carrier || ''} ${pinRow.planName || ''}`.trim())
          : id;
        const col = found || decorate(namedPlanColumns([{ planId: id, name: pinName || id }], matrix, docs)).map((c) => {
          const k = countsOf(c, n);
          return { ...c, counts: k, verifiable: k.reallyUnchecked * 2 <= n };
        })[0];
        const e = R.planEligibility(col.grid || { name: col.name }, elig);
        const id9 = String(col.planId || id).toUpperCase().slice(0, 9);
        const isCurrent = curAskIds.includes(id9);
        if (e.status !== 'eligible' && !(elig.csnp === 'confirmed' && e.kind === 'csnp')) {
          out.flags.push(isCurrent
            ? `⚠️ ${shortPlanHeader(col)}: ${e.reason} — it is the client's current plan, so it stays; confirm eligibility before enrolling.`
            : `⚠️ ${shortPlanHeader(col)}: ${e.reason} — shown because you asked to compare this plan; confirm eligibility before enrolling.`);
        }
        if (!col.verifiable) out.flags.push(isCurrent
          ? `⚠️ ${shortPlanHeader(col)}: over half the doctors unchecked — shown because it is the client's current plan; verify in the carrier directory.`
          : `⚠️ ${shortPlanHeader(col)}: over half the doctors unchecked — shown because you asked to compare this plan; verify in the carrier directory.`);
        pinnedCols.push(col);
        if (carriers.length) out.columns.splice(pinnedCols.length - 1, 0, col); else out.columns.push(col);
      }
    }
    const isPinned = (c) => pinnedCols.some((p) => p.planId === c.planId);
    const maxCols = rankAll ? Math.min(6, pinnedCols.length + topN) : 3;
    // A plan-type ask in a county with 5 or fewer plans of that type (Miami-Dade: 4 regular PPOs): every one of them is
    // a column, ranked first, then the ones a directory could not confirm.
    const allOfType = Boolean(typeAskType) && !carriers.length && cols.filter((c) => !isPinned(c) && (!only || only.has(c.planId))).length <= topN;
    const fill = allOfType ? [...ranked, ...cols.filter((c) => !ranked.includes(c))] : ranked;
    for (const c of (carriers.length ? [] : fill)) {
      if (out.columns.length >= maxCols) break;
      if (isPinned(c)) continue;
      if (only && !only.has(c.planId)) continue;
      // A plan with no doctor In never fills a top-3 slot while another plan has one In.
      if (!allOfType && n > 0 && c.counts.inN + c.counts.star === 0 && ranked.some((r) => r.counts.inN + r.counts.star > 0)) continue;
      // A plan-type ask shows each plan as its own column: the three Humana Choice PPOs share a network, and folding them
      // into one column hid two of the four Dade PPOs she asked to see.
      const twin = c.carrier && !typeAskType ? out.columns.find((t) => signatureOf(t) === signatureOf(c)) : null;
      if (twin) out.sameNetwork.push({ plan: c, twin, diff: sameNetworkDiff(c, twin) });
      else out.columns.push(c);
    }

    // Rule: a comparison always shows at least 2 plans (she can't compare one). A plan set aside as a
    // same-network twin gets its own column when it is needed to reach 2; then any other ranked plan;
    // last, any eligible plan — flagged when its doctors are mostly unchecked.
    if (out.columns.length < 2) {
      const used = new Set(out.columns.map((c) => c.planId));
      const allowed = (c) => !used.has(c.planId) && (!only || only.has(c.planId));
      const take = (c) => { out.columns.push(c); used.add(c.planId); };
      for (const sn of [...out.sameNetwork]) {
        if (out.columns.length >= 2) break;
        if (allowed(sn.plan)) take(sn.plan);
      }
      out.sameNetwork = out.sameNetwork.filter((sn) => !used.has(sn.plan.planId));
      for (const c of ranked) { if (out.columns.length >= 2) break; if (allowed(c)) take(c); }
      const rest = cols.filter(allowed).sort((x, y) => (y.counts.inN + y.counts.star) - (x.counts.inN + x.counts.star) || x.counts.outN - y.counts.outN || x.planId.localeCompare(y.planId));
      for (const c of rest) {
        if (out.columns.length >= 2) break;
        take(c);
        if (!c.verifiable) out.flags.push(`⚠️ ${shortPlanHeader(c)}: over half the doctors unchecked — shown so the comparison has at least 2 plans; verify in the carrier directory.`);
      }
    }

    // Miami-Dade top-plan selection always includes Doctors HealthCare's core plan
    // (DrMax-Dade H4140-022) among the alternatives, unless she excluded that carrier
    // or asked for an exclusive / named-only set (Yahoska, 2026-11-25, Carol Anier).
    if (!carriers.length && !exclusiveSet && !namedSetLine && !only && !Array.isArray(opts.named)
        && /miami\s*-?\s*dade/i.test(String(county || ''))) {
      const docsCore = corePlanIdsFor('Doctors HealthCare', county);
      const prefer = docsCore.includes('H4140-022') ? ['H4140-022', ...docsCore.filter((id) => id !== 'H4140-022')] : docsCore;
      for (const id of prefer.slice(0, 1)) {
        if (out.columns.some((c) => c.planId.slice(0, 9) === id) || pinIds.some((p) => String(p).slice(0, 9) === id)) continue;
        const col = cols.find((c) => c.planId.slice(0, 9) === id);
        if (!col) continue;
        const e = R.planEligibility(col.grid || { name: col.name }, elig);
        if (e.status !== 'eligible') continue;
        out.columns.push(col);
        break;
      }
    }

    if (!carriers.length) {
    const where = gridRows.length
      ? (county || 'Miami-Dade + Broward (no ZIP/county given)')
      : `${county || 'the lookup results'} (THEI grid unavailable — only plans a doctor lookup returned)`;
    const excludedText = out.excluded.length ? out.excluded.map((x) => `${x.reason} (${x.count})`).join('; ') : 'none';
    const leftOut = excludedSet.size ? ` Left out: ${[...excludedSet].join(', ')} (you said it won't work).` : '';
    // One short line (Yahoska, 2026-10-13: "this is too long"): who is first, how many were checked,
    // and only the plan TYPES left out — the per-type counts and the ranking recipe are not for the agent's screen.
    const leftTypes = out.excluded.length ? [...new Set(out.excluded.map((x) => String(x.reason).split(/\s+[—-]\s+/)[0].trim()))].join(', ') : '';
    const leftTail = leftTypes ? ` Left out until confirmed: ${leftTypes}.` : '';
    out.whyLine = pinnedCols.length
      ? `Why these plans: ${pinnedWhy(pinnedCols, ask)} first, then the best of ${out.poolSize} checked in ${where}.${leftTail}${leftOut}`
      : `Why these plans: the best of ${out.poolSize} checked in ${where}.${leftTail}${leftOut}`;
    const majority = out.columns.some((c) => c.counts.inN * 2 > n);
    const anyIn = out.columns.some((c) => c.counts.inN + c.counts.star > 0);
    out.header = (n > 0 && !anyIn)
      ? '**Doctors × plans** (none confirmed in network)'
      : majority
      ? '**Doctors × top plans**'
      : '**Doctors × top plans**';
    }
  }

  if (out.columns.some((c) => c.carrier === 'Wellcare') && !out.flags.some((f) => /no 2027 WellCare directory/i.test(f))) {
    out.flags.push(wellcareFlag());
  }
  for (const line of typeLeftOut) out.flags.push(line);
  // C-SNP plans in the table: the condition list is per plan — say so, never assume.
  if (elig.csnp === 'confirmed') {
    // One short line for all of them, in the notes bubble (Gerry Cabrera, 2026-10-19: repeated once per plan).
    const csnpIds = out.columns.filter((c) => c.snp === 'csnp').map((c) => c.planId);
    if (csnpIds.length && !out.flags.some((f) => /confirmed at enrollment/i.test(f))) out.flags.push(`C-SNP eligibility (${csnpIds.join(', ')}) is confirmed at enrollment.`);
  }

  // Rule 11 — meds can suggest a C-SNP condition; never assume it.
  if (csnpInPlay && elig.csnp !== 'confirmed') {
    for (const h of R.csnpHintsFromMeds(meds)) {
      out.flags.push(`⚠️ ${titleCase(h.drug)} (${h.why}) → possible ${h.condition}. ${R.POSSIBLE_CSNP}`);
    }
  }

  // Rule 8 — every listed med on every table plan before anything is asked.
  const tableIds = out.columns.map((c) => c.planId);
  if (tableIds.length && meds.length) {
    const missingDrugs = meds.filter((m) => {
      const r = drugs.find((x) => drugAnswers(x, m));
      return !r || tableIds.some((id) => !drugRowFor(r, id));
    });
    out.medsToCheck = { drugs: missingDrugs, planIds: tableIds };
  }

  // Doctor questions (no match / wrong / confirm) — asked on a named-plan grid too: with plans she named, the server
  // asked nothing and the model wrote "Are Sandman and Taub the providers below?" with no providers under it
  // (Robert and Andrea, 2026-10-19).
  // Doctor questions (no match / wrong / confirm) share ONE numbered slot so eligibility always fits.
  const doctorQs = [];
  const missing = docs.filter((d) => d.status === 'not_found');
  if (missing.length) {
    // Each candidate with what she needs to tell them apart: specialty, city, NPI (Robert and Andrea, 2026-10-19).
    const fmt = (x) => { const bits = [x.specialty, x.city, x.npi ? `NPI ${x.npi}` : ''].filter(Boolean); return `${x.name}${bits.length ? ` (${bits.join(', ')})` : ''}`; };
    const priorAsk = String((opts.messages || []).filter((m) => m && m.role === 'assistant').map(messageText).join('\n'));
    const alreadyAsked = (d) => {
      const asked = `"${titleCase(shortDoctor(d))}"`;
      return /No exact match for:/.test(priorAsk) && priorAsk.includes(asked);
    };
    // One short bullet per doctor, newest-first reading order kept; the parts the answer parser reads
    // ("No exact match", "\"Name\" — did you mean X (", "closest:") are unchanged.
    const per = missing.filter((d) => !alreadyAsked(d)).map((d) => {
      const asked = `"${titleCase(shortDoctor(d))}"`;
      // Several real people with exactly this name (a PA and a dentist): all of them, never a silent pick (Jorge Rivero, 2026-10-20).
      if ((d.suggestions || []).some((x) => x && x.sameName)) return `${asked} — more than one provider with this name: ${d.suggestions.slice(0, 4).map(fmt).join('; ')}`;
      const sug = (d.suggestions || []).slice(0, 1);
      if (sug[0] && sug[0].spelling) return `${asked} — did you mean ${fmt(sug[0])}? (looks like a spelling difference)`;
      return `${asked}${sug.length ? ` — closest: ${sug.map(fmt).join('; ')}` : ' — not found. Spelling, or specialty / office?'}`;
    });
    if (per.length) {
      const anyTypo = missing.some((d) => d.suggestions && d.suggestions[0] && d.suggestions[0].spelling);
      const example = `${titleCase(shortDoctor(missing[0]))} = Dr. Full Name`;
      doctorQs.push(`No exact match for:\n${per.map((x) => `• ${x}`).join('\n')}\n${anyTypo ? 'Reply "yes" to use the spelling found, or' : 'Reply'} "${example}".`);
    }
  }
  const wrong = docs.filter((d) => d.identityPending === 'wrong');
  if (wrong.length) {
    doctorQs.push(`Which doctor did you mean for ${wrong.map((d) => titleCase(shortDoctor(d))).join(', ')}? The match${wrong.length > 1 ? 'es' : ''} I found ${wrong.length > 1 ? 'were' : 'was'} the wrong person, so ${wrong.length > 1 ? 'they stay' : 'it stays'} ❔ not confirmed — give the full name, specialty or office (no NPI needed).`);
  }
  const toConfirm = docs.filter((d) => d.identityPending && d.identityPending !== 'wrong');
  if (toConfirm.length) {
    doctorQs.push(`Confirm the doctor match (their In/Out stays ❔ not confirmed until you do): ${toConfirm.map((d) => {
      const base = `${titleCase(shortDoctor(d))} → ${cleanName(d.doctorName)}${d.npi ? ` (NPI ${d.npi})` : ''}`;
      const alias = d.directoryAlias;
      if (alias && alias.npi && String(alias.npi) !== String(d.npi || '')) {
        return `${base}; listed under NPI ${alias.npi}${alias.name ? ` (${alias.name})` : ''}, likely the same doctor?`;
      }
      return base;
    }).join('; ')}. Right doctor${toConfirm.length > 1 ? 's' : ''}? If not, tell me who (no NPI needed).`);
  }
  // Questions (max 3): eligibility first (rule 1), then identity (rule 10), then the rest.
  // Eligibility and identity are asked even after a reply — while they are open, SNP plans
  // stay out and unconfirmed doctors do not count, so they must never go quiet.
  // Named plans: the server writes this question itself, in the follow-up bubble, candidates and all (renderedAnswer).
  if (out.named && doctorQs.length) {
    out.questions = personalize([doctorQs.join(' Also: ')], ask);
    out.doctorQuestion = out.questions[0];
  }
  // Ranked / type-filtered tables ("top 5 PPOs", "only PPOs", "rank the HMOs"): the same server-written doctor-match
  // question, candidates and all, in the notes bubble — "only PPOs" showed Sandman and Taub as ❔ not confirmed with
  // no suggestions (Robert and Andrea, 2026-10-19). A doctor still unconfirmed counted for no plan: said in one line.
  if (!out.named && doctorQs.length) {
    out.doctorQuestion = personalize([doctorQs.join(' Also: ')], ask)[0];
    const pending = [...missing, ...wrong, ...toConfirm].map((d) => titleCase(shortDoctor(d)));
    if (pending.length && out.columns.length) {
      out.flags.push(`Ranking left out ${pending.join(', ').replace(/, ([^,]+)$/, ' and $1')} (not confirmed yet). Confirm ${pending.length > 1 ? 'them' : 'the doctor'} and I'll re-check every plan in the table and re-rank.`);
    }
  }
  if (!out.named) {
    const qs = [];
    const dualUnknown = snpUnknownKinds.has('dsnp') || snpUnknownKinds.has('qmb');
    if (dualUnknown && elig.medicaid === 'msp' && !elig.levels.length) {
      qs.push('Which MSP level does {client} have — QMB, SLMB, or QI? (D-SNP and QMB-only plans stay out until it is confirmed.)');
    } else if (dualUnknown && elig.medicaid === 'unknown') {
      qs.push('Does {client} have Medicaid or a Medicare Savings Program? — Yes, full Medicaid / Yes, MSP only (QMB, SLMB, QI) / No. (D-SNP and QMB-only plans stay out until confirmed.)');
    }
    if (snpUnknownKinds.has('csnp') && elig.csnp === 'unknown') {
      qs.push('Does {client} have a C-SNP qualifying chronic condition, confirmed by diagnosis? — Yes (which one) / No. (C-SNPs stay out until confirmed.)');
    }
    if (elig.medicaid === 'unsure' || elig.csnp === 'unsure') {
      if (!out.flags.some((f) => /D-SNP\/C-SNP plans left out/.test(f))) {
        out.flags.push('D-SNP/C-SNP plans left out until confirmed.');
      }
    }
    if (doctorQs.length) qs.push(doctorQs.join(' Also: '));
    const top = out.columns;
    if (!answered && !carriers.length && !ASKED.mustKeep.test(ask) && n > 2 && top.length
      && !top.some((p) => p.in.length === n)
      && top.some((p) => (p.out || []).length > 0)) {
      qs.push('No single plan has all the doctors. Which doctors are must-keep? (e.g. the PCP + cardiologist)');
    }
    if (!answered && !ASKED.network.test(ask) && top.some((p) => R.networkType(p.grid || { name: p.name }) === 'ppo') && top.some((p) => R.networkType(p.grid || { name: p.name }) === 'hmo')) {
      qs.push('HMO OK (referrals, in-network only), or do they need a PPO?');
    }
    if (!answered && !meds.length && !ASKED.rx.test(ask)) {
      qs.push('Any meds to check against the finalists? (names only)');
    }
    out.questions = personalize(qs.slice(0, 3), ask);
  }
  // County guard (Maura, 2026-10-07 / Carla Nguyen, 2026-10-26): a plan not offered in her county
  // per the grid's county column is never a comparison column — except her CURRENT plan, which
  // she named explicitly and must stay a column. Plans Max adds itself still drop when off-county.
  // A 2026 PBP that THEI remaps for 2027 (H4140-012 → H4140-023) becomes that 2027 column.
  // When county is unknown and a named plan is county-specific, ASK Broward vs Miami-Dade
  // instead of assuming Miami-Dade and dropping the plan (Yahoska / Ray Harris, 2026-11-12).
  const countyIds = new Set(R.gridPlansForCounty(county).map((g) => String(g.planId || g.id).toUpperCase().slice(0, 9)));
  if (needCounty) {
    out.needCounty = true;
    out.questions = [R.COUNTY_QUESTION];
  } else if (county && countyIds.size && !opts.skipCountyGuard) {
    const allRows = R.gridPlansForCounty('');
    const explicit = new Set([...named.map((p) => p.planId), ...pinFromAsk, ...(Array.isArray(opts.pinPlanIds) ? opts.pinPlanIds : []), ...(Array.isArray(opts.named) ? opts.named.map((p) => p.planId) : [])]
      .map((id) => String(id || '').toUpperCase().slice(0, 9)));
    const curKeys = new Set();
    for (const id of curAskIds) {
      const k = String(id || '').toUpperCase().slice(0, 9);
      if (k) curKeys.add(k);
      const mapped = yearPlanId(id, year);
      const mk = String(mapped.id || '').toUpperCase().slice(0, 9);
      if (mk) curKeys.add(mk);
    }
    const away = [];
    const unknown = [];
    const offGridCurrent2 = [];
    const remapped = [];
    const in2026 = (k) => R.gridPlansForCounty('', 2026).some((g) => String(g.planId || g.id).toUpperCase().slice(0, 9) === k);
    const adoptMapped = (c, mapped) => {
      const row = gridRowFor(mapped.id, county) || allRows.find((g) => String(g.planId || g.id).toUpperCase().slice(0, 9) === mapped.id.slice(0, 9));
      c.planId = mapped.id;
      if (row) {
        c.name = carrierKey(String(row.planName || '')) ? String(row.planName) : `${row.carrier || ''} ${row.planName || ''}`.trim();
        c.grid = row;
      }
      if (mapped.notice && !remapped.includes(mapped.notice)) remapped.push(mapped.notice);
    };
    out.columns = out.columns.filter((c) => {
      const k = String(c.planId || '').toUpperCase().slice(0, 9);
      if (countyIds.has(k)) return true;
      const mapped = yearPlanId(c.planId, year);
      const mk = String(mapped.id || '').toUpperCase().slice(0, 9);
      if (mk && mk !== k && countyIds.has(mk)) { adoptMapped(c, mapped); return true; }
      // Her CURRENT plan is never removed by this filter — even a 2026 ID or an off-grid PPO.
      if (curKeys.has(k) || curKeys.has(mk)) {
        if (mk && mk !== k) adoptMapped(c, mapped);
        const kept = String(c.planId || '').toUpperCase().slice(0, 9);
        if (countyIds.has(kept)) return true;
        const other = allRows.find((g) => String(g.planId || g.id).toUpperCase().slice(0, 9) === kept);
        if (!other && !in2026(kept)) { c.offGrid = true; offGridCurrent2.push(kept); return true; }
        c.offGrid = !other;
        offGridCurrent2.push(kept);
        return true;
      }
      if (!explicit.has(k) && !explicit.has(mk)) return false;
      const other = allRows.find((g) => String(g.planId || g.id).toUpperCase().slice(0, 9) === k);
      if (!other && !in2026(k)) { unknown.push(k); return false; }
      away.push(other ? `${k} (${other.county} grid)` : `${k} (not on the 2027 grid)`);
      return false;
    });
    if (out.ranked) out.ranked = out.ranked.filter((c) => out.columns.includes(c) || countyIds.has(String(c.planId || '').toUpperCase().slice(0, 9)));
    if (away.length) out.flags.push(`⚠️ Not offered in ${county}: ${away.join(', ')}.`);
    if (unknown.length) out.flags.push(`⚠️ ${unknown.join(', ')} ${unknown.length > 1 ? "aren't" : "isn't"} in Max's plan data, so ${unknown.length > 1 ? "they're" : "it's"} not on the grid. Check the plan ID.`);
    if (offGridCurrent2.length) out.flags.push(`Current plan ${offGridCurrent2.join(', ')} isn't on the THEI grid: it stays the first column; its benefits read "not on grid" (doctors and meds are still checked on it).`);
    remapped.forEach((n) => out.flags.push(n));
    remapNotices.forEach((n) => { if (!out.flags.includes(n)) out.flags.push(n); });
  } else {
    remapNotices.forEach((n) => { if (!out.flags.includes(n)) out.flags.push(n); });
  }
  // Medical-group carrier rules win over a directory In (BHMG / UM PCP — Yahoska).
  const cols = [...new Set([...(out.columns || []), ...(out.ranked || [])])];
  for (const line of GROUPS.applyGroupRulesToColumns(cols, docs, shortDoctor, groupYear)) out.flags.push(line);
  const keepNote = mustKeepCoverageNote(docs, out.columns, opts.messages);
  if (keepNote && !(out.flags || []).includes(keepNote)) (out.flags || (out.flags = [])).push(keepNote);
  // Standing rule: the client's current plan always comes first in every comparison table.
  out.columns = LW.currentPlanFirst(out.columns || [], curAskIds);
  if (out.ranked) out.ranked = LW.currentPlanFirst(out.ranked, curAskIds);
  return out;
}

function planLine(p, total) {
  const outs = p.out.length ? ` · Not in network: ${p.out.join(', ')}` : '';
  const ncNames = p.notConfirmed || [];
  const nc = ncNames.length ? ` · not confirmed: ${ncNames.join(', ')}` : '';
  const unkOnly = (p.unknown || []).filter((n) => !ncNames.includes(n));
  const unk = unkOnly.length ? ` · unchecked: ${unkOnly.join(', ')}` : '';
  return `- ${p.name} (${p.planId}) — ${countText(p, total)}${outs}${nc}${unk}`;
}

function mustKeepCoverageNote(doctors, columns, msgs) {
  if (inNetworkSearchOfferConsumed(msgs)) return '';
  const cols = columns || [];
  if (!cols.length) return '';
  const bits = [];
  for (const d of doctors || []) {
    const who = shortDoctor(d);
    const inN = cols.filter((p) => (p.in || []).includes(who)).length;
    const outN = cols.filter((p) => (p.out || []).includes(who)).length;
    const ncN = cols.filter((p) => (p.notConfirmed || []).includes(who)).length;
    if (outN && !inN) {
      bits.push(`${who} is not in network on ${outN} of ${cols.length} checked plan${cols.length === 1 ? '' : 's'}${ncN ? ` (${ncN} still not confirmed)` : ''}. I can search other 2027 plans where they ARE in network — want me to?`);
    }
  }
  return bits[0] || '';
}

function implantValueCovered(val) {
  const s = String(val == null ? '' : val).replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (/^(no|not covered|n\/?a|none|-)$/i.test(s)) return false;
  if (/^not listed$/i.test(s)) return false;
  if (/^yes\b/i.test(s) || /^\d/.test(s) || /\b\/\s*year\b/i.test(s)) return true;
  return false;
}

function implantPlanLabel(g) {
  const name = String((g && g.planName) || '');
  const carrier = (g && g.carrier) || R.carrierOfPlan(g || {}) || '';
  const shown = carrierKey(name) ? name : `${carrier} ${name}`.trim();
  const id = String((g && (g.planId || g.id)) || '').toUpperCase();
  return `${shown} (${id})`;
}

function implantDisplayValue(val) {
  const s = String(val == null ? '' : val).replace(/\s+/g, ' ').trim();
  if (/^yes\b/i.test(s)) return 'Yes';
  if (/^no\b/i.test(s)) return 'No';
  return s || 'Not listed';
}

/**
 * Side-by-side implant coverage from the THEI 2027 grid for the compared plans,
 * plus other county plans whose grid cell shows coverage. Does not add those plans.
 */
function implantCoverageAnswer(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const latest = messageText([...msgs].reverse().find((m) => m && m.role === 'user') || {});
  if (!/\bimplants?\b/i.test(latest)) return '';
  const county = countyFromWorkupOrAsk(msgs);
  const comparedIds = LW.lastTablePlanIds(msgs).map((id) => String(id).toUpperCase().slice(0, 9));
  const wk = workupFacts(msgs);
  const ids = comparedIds.length ? comparedIds : ((wk && wk.plans) || []).map((id) => String(id).toUpperCase().slice(0, 9));
  const lines = ['Implants on the compared plans (THEI 2027 grid):'];
  if (!ids.length) {
    lines.push('• No compared plans in this thread yet.');
  } else {
    for (const id of ids) {
      const g = gridRowFor(id, county);
      if (!g) {
        lines.push(`• ${id}: not on the THEI 2027 grid`);
        continue;
      }
      lines.push(`• ${implantPlanLabel(g)}: ${implantDisplayValue(g.dentalImplants)}`);
    }
  }
  const compared = new Set(ids);
  const others = county
    ? R.gridPlansForCounty(county).filter((g) => {
      const id = String(g.planId || g.id || '').toUpperCase().slice(0, 9);
      if (!id || compared.has(id)) return false;
      if (R.snpKind(g)) return false;
      return implantValueCovered(g.dentalImplants);
    })
    : [];
  if (others.length) {
    lines.push('');
    lines.push(`Other 2027 plans offered in ${county} whose grid shows implant coverage (not added — say if you want them on the table):`);
    for (const g of others) lines.push(`• ${implantPlanLabel(g)}: ${implantDisplayValue(g.dentalImplants)}`);
  } else if (county) {
    lines.push('');
    lines.push(`No other non-SNP 2027 plans in ${county} list implant coverage on the THEI grid.`);
  }
  return lines.join('\n');
}

function enforceImplantAnswer(replyText, implantNote) {
  if (!implantNote) return replyText;
  const reply = String(replyText || '');
  const cleaned = reply.split('\n').filter((l) => !/\bonly\b[\s\S]{0,80}\blists?\s+them\b/i.test(l)).join('\n').trim();
  if (cleaned.includes('Implants on the compared plans')) return cleaned;
  return cleaned ? `${implantNote}\n\n${cleaned}` : implantNote;
}

function extrasLines(sel) {
  const lines = [];
  if (sel.couldNotVerifyCount) {
    const names = sel.couldNotVerify.slice(0, 3).map((c) => `${shortPlanHeader(c)} (${countText(c, c.in.length + c.out.length + c.unknown.length + (c.inCarrier || []).length)})`);
    lines.push(`**Could not verify** (${sel.couldNotVerifyCount} eligible plan${sel.couldNotVerifyCount === 1 ? '' : 's'} with over half the doctors unchecked — not ranked)${names.length ? `: ${names.join('; ')}` : ''}`);
    const manual = manualCheckNotes(sel.couldNotVerify);
    if (manual) lines.push(manual);
  }
  if ((sel.columns || []).some((c) => c.carrier === 'Wellcare') && !lines.some((l) => /no 2027 WellCare directory/i.test(l))) {
    lines.push(wellcareFlag());
  }
  return lines;
}

/**
 * Compact text for the model (tool result): carriers per doctor, the rule-built
 * table to copy as-is, and what to do next.
 */
function batchSummaryForModel(doctors, askText, opts = {}) {
  const { answered = false, drugs = [] } = opts;
  const total = doctors.length;
  const sel = selectComparison(doctors, askText, opts);
  const lines = [];
  lines.push('DOCTORS → carriers in network (finished checks):');
  sel.doctors.forEach((d) => lines.push(doctorLine(d)));
  lines.push('');
  lines.push('Carrier-only hits (Florida Blue, HealthSun, Devoted FHIR) are directory facts without a plan ID. Cigna/HealthSpring is left out on purpose: it has NO 2027 Medicare Advantage plans (pulled out) — never mention Cigna as a 2027 option.');
  if (sel.columns.length) {
    lines.push('');
    lines.push(sel.named
      ? 'DOCTOR × PLAN TABLE (the plans the agent named — use exactly these columns; copy it as-is):'
      : 'DOCTOR × PLAN TABLE (selected by the Doctor/Drug Comparison Table Rules — copy the header and the table as-is):');
    lines.push(sel.header);
    lines.push('');
    lines.push(gridTable(sel.doctors, sel.columns, { askText }));
    lines.push(tableLegend(askText, sel.columns, opts.messages));
    lines.push('Top plans by count:');
    sel.columns.forEach((p) => lines.push(planLine(p, total)));
    extrasLines(sel).forEach((l) => lines.push(l));
  } else if (sel.whyLine) {
    lines.push('');
    lines.push(`No eligible plan has a verifiable doctor result yet${sel.couldNotVerifyCount ? ` (${sel.couldNotVerifyCount} could not be verified)` : ''}. Do not invent a top 3.`);
    extrasLines(sel).forEach((l) => lines.push(l));
  }
  sel.flags.forEach((f) => lines.push(f));
  lines.push('');
  lines.push('ANSWER FORMAT (required for multi-doctor asks — Doctor/Drug Comparison Table Rules):');
  lines.push('1) Lead with the header and the DOCTOR × PLAN TABLE above, exactly as given (never write a "Why these plans" line or an Excluded list) (cells ✅ In / ❌ Out / ❔ unchecked / ❔ not confirmed — never a bare ❔; count row "X in · Y out · Z unchecked" — never "X/N"). Doctor names as matched in the table. Then "Could not verify" / ⚠️ flags if present. Never add a "Same network as above" list. Never re-rank or swap plans.');
  if (sel.medsToCheck.drugs.length) {
    lines.push(`2) MEDS ALREADY GIVEN — before answering, call lookup_formulary once per drug (${sel.medsToCheck.drugs.join(', ')}) with planIds [${sel.medsToCheck.planIds.join(', ')}] (every table plan). Then add the meds table (Drug | same plan columns | "T1 $0" cells; ❔ unchecked / ❔ not confirmed for unknowns). Never ask for meds that are already listed.`);
  } else if (sel.meds.length) {
    lines.push('2) Meds are already checked on every table plan — add the meds table (Drug | same plan columns | "T1 $0" cells). Never ask for meds again.');
  }
  if (sel.needCounty) {
    lines.push(`3) COUNTY IS UNKNOWN — ask exactly this one question and STOP: ${R.COUNTY_QUESTION} Do not assume Miami-Dade. Do not drop a plan she named. Do not lead with a "not offered in Miami-Dade" warning until she answers.`);
  } else if (sel.named && sel.doctorQuestion) {
    lines.push('3) The agent named the plans — compare exactly those. Do not add or swap plans and do not ask narrowing questions. The server already shows the doctor-match question with every candidate (name, specialty, city, NPI) under the table — do not ask about those doctors yourself.');
  } else if (sel.questions.filter((q) => q !== sel.doctorQuestion).length) {
    lines.push('3) Still missing — ask these (numbered, short), then STOP and wait. Do not list more plans and do not add SNP plans until eligibility is confirmed.');
    sel.questions.filter((q) => q !== sel.doctorQuestion).forEach((q, i) => lines.push(`   Q${i + 1}. ${q}`));
    if (sel.doctorQuestion) lines.push('   The server already shows the doctor-match question with every candidate (name, specialty, city, NPI) under the table — do not ask about those doctors yourself.');
  } else if (sel.doctorQuestion) {
    lines.push('3) The server already shows the doctor-match question with every candidate (name, specialty, city, NPI) under the table — do not ask about those doctors yourself.');
  } else if (sel.named) {
    lines.push('3) The agent named the plans — compare exactly those. Do not add or swap plans and do not ask narrowing questions.');
  } else if (answered) {
    lines.push('3) The agent already answered the narrowing questions — present the table above (2–3 plans) with every doctor In / Out / unchecked / not confirmed. No other plans.');
  }
  lines.push('4) No benefits snapshot or Sources line; max 2 notes, 2 questions.');
  return { text: lines.join('\n'), matrix: sel.ranked, questions: sel.questions, selection: sel };
}

// Short form so long (strength-split) cells don't wrap; explained in the legend when used.
const PA_QL_UNKNOWN = 'PA/QL ?';
const PA_QL_LEGEND = 'PA / QL shown only when the carrier source reports one';
// A cell the source gave no PA / ST / QL for carries no marker (Yahoska, 2026-10-13: "if the formulary or
// medicare.gov don't show it, don't add it"); the legend says restrictions appear only when reported.
const quietRestrictionMarks = (table) => String(table || '').replace(new RegExp(`(?: · | )${PA_QL_UNKNOWN.replace('?', '\\?')}`, 'g'), '');

/** The meds legend, plus the "PA/QL ?" line only when a cell in this table uses it. QL stays off until she asks. */
function medsLegendFor(table, opts = {}) {
  if (opts.firstTable === false) return '';
  const base = opts.showQl === true ? R.MEDS_LEGEND_WITH_QL : R.MEDS_LEGEND;
  return String(table || '').includes(PA_QL_UNKNOWN) ? `${base} · ${PA_QL_LEGEND}` : base;
}

function rowHasQuantityLimit(row) {
  if (!row) return false;
  if (row.qlText || row.ql === true) return true;
  return Array.isArray(row.strengths) && row.strengths.some((s) => s && (s.qlText || s.ql === true));
}

function medsHaveQuantityLimits(drugResults, plans) {
  for (const r of drugResults || []) {
    if (plans && plans.length) {
      for (const p of plans) {
        if (rowHasQuantityLimit(drugRowFor(r, p.planId))) return true;
      }
    } else {
      const rows = [...(r.lookups || []), ...Object.values(r.byPlanId || {})];
      if (rows.some(rowHasQuantityLimit)) return true;
    }
  }
  return false;
}

function qlFlag(row, showQl) {
  if (showQl !== true || !row) return null;
  return row.qlText || (row.ql ? 'QL' : null);
}

/**
 * No strength asked and the plan's strengths differ: every strength, grouped, never one picked.
 * "2.5/5 mg: T4 40% · PA (verify indication) ‖ 10/20 mg: T6 $0 · QL 8/30 · supplemental".
 * "‖" separates groups — a "|" would split the markdown table cell.
 */
function strengthSplitCell(row, result, opts = {}) {
  const ed = Boolean(result && result.edDrug);
  const describe = (v) => {
    if (v.coverage === 'not_covered') return '❌ not covered';
    // Priced but not answered for this plan: shown, so the list never looks complete when it isn't.
    if (!v.verified || !v.coverage) return '❔ not found';
    const cost = v.costShare ? ` ${v.costShare}` : '';
    const bits = [`T${v.tier}${cost}`.trim()];
    if (v.pa) bits.push(ed && !v.indication ? 'PA (verify indication)' : 'PA');
    if (v.st) bits.push('ST');
    const ql = qlFlag(v, opts.showQl);
    if (ql) bits.push(ql);
    if (v.bdPa) bits.push('B/D PA');
    if (v.hrm) bits.push('HRM (PA 65+)');
    if (v.excludedDrug) bits.push('supplemental');
    // Across strengths, "varies by product" is noise when the covered tier · cost is the same (Gerry Cabrera,
    // 2026-10-19: "0.1/0.175/0.2 mg: T1 $0 · varies by product ‖ 0.3 mg: T1 $0"). ED drugs keep it (PAH vs ED products).
    if (v.mixedProducts && (ed || opts.keepMixed)) bits.push('varies by product');
    // Per strength: the source that answered this strength decides whether PA/QL are known.
    if (restrictionsUnknown(v)) bits.push(PA_QL_UNKNOWN);
    return bits.join(' ');
  };
  const groups = [];
  const sorted = [...row.strengths].sort((a, b) => parseFloat(a.strength) - parseFloat(b.strength));
  for (const v of sorted) {
    const text = describe(v);
    const key = `${text}|${v.indication || ''}`;
    const g = groups.find((x) => x.key === key);
    if (g) {
      if (!g.strengths.includes(v.strength)) g.strengths.push(v.strength);
    } else groups.push({ key, text, indication: v.indication, strengths: [v.strength] });
  }
  const label = (g) => {
    const units = [...new Set(g.strengths.map((s) => s.split(' ')[1]))];
    const nums = g.strengths.map((s) => s.split(' ')[0]).join('/');
    return `${units.length === 1 ? `${nums} ${units[0]}` : g.strengths.join('/')}${g.indication ? ` (${g.indication})` : ''}`;
  };
  // Every strength reads the same: just tier · cost, no "100/300/600/800 mg:" list (Yahoska, 2026-10-17).
  if (groups.length === 1 && !groups[0].indication && !opts.keepLabel) return groups[0].text;
  return groups.map((g) => `${label(g)}: ${g.text}`).join(' ‖ ');
}

// Usual strengths (mg) per drug, for the one line shown when no strength was asked.
const USUAL_STRENGTH_MG = {
  atorvastatin: 40, gabapentin: 300, levothyroxine: 0.05, metoprolol: 50, pantoprazole: 40, telmisartan: 40,
  lisinopril: 10, amlodipine: 5, metformin: 500, losartan: 50, sertraline: 50, omeprazole: 20, simvastatin: 20,
  rosuvastatin: 10, hydrochlorothiazide: 25, carvedilol: 12.5, furosemide: 20, montelukast: 10, escitalopram: 10,
};
const strengthMg = (str) => {
  const m = String(str || '').match(/([\d.]+)\s*(mcg|mg)/i);
  return m ? (/mcg/i.test(m[2]) ? Number(m[1]) / 1000 : Number(m[1])) : NaN;
};

/**
 * No strength asked and the strengths differ: ONE line per drug — the usual strength when it has a verified
 * covered answer, else the verified covered strength most plans' strengths share. "Not covered" / "not found"
 * from a split is never printed as the answer (Jackie Alexander, 2026-10-13: Medicare.gov showed gabapentin
 * 300 mg T2 $0 and levothyroxine 50 mcg T1 $0 where Max printed "not found" / "not covered").
 */
function oneStrengthCell(row, result, opts = {}) {
  const covered = row.strengths.filter((v) => v && v.verified && v.tier && v.coverage !== 'not_covered');
  if (!covered.length) {
    // The plan-level answer says covered but no single strength was confirmed: say the tier, flag the strength
    // (Paula Harris, 2026-10-13: gabapentin printed "check Medicare.gov" where the plan answered T2).
    if (row.verified && row.coverage === 'covered' && row.tier) return `T${row.tier}${row.costShare ? ` ${row.costShare}` : ''} — strength not confirmed — confirm dose`;
    return '❔ check Medicare.gov (strength not confirmed)';
  }
  const name = String(row.drugName || row.name || row.query || '').toLowerCase();
  const key = Object.keys(USUAL_STRENGTH_MG).find((k) => name.includes(k));
  let pick = null;
  if (key) pick = covered.find((v) => Math.abs(strengthMg(v.strength) - USUAL_STRENGTH_MG[key]) < 1e-6) || null;
  if (!pick) pick = covered.slice().sort((a, b) => Math.abs(Math.log((strengthMg(a.strength) || 1) / ((key && USUAL_STRENGTH_MG[key]) || strengthMg(covered[Math.floor(covered.length / 2)].strength) || 1))) - Math.abs(Math.log((strengthMg(b.strength) || 1) / ((key && USUAL_STRENGTH_MG[key]) || strengthMg(covered[Math.floor(covered.length / 2)].strength) || 1))))[0];
  const splitOpts = { keepLabel: true, showQl: opts.showQl };
  const cell = strengthSplitCell({ strengths: [pick] }, result, splitOpts);
  // Every strength the plan answered sits on the same tier and cost, and none was answered "not covered": that IS the
  // answer, whatever dose she takes (Jacqueline Alexander, 2026-10-17: "idk why gabapentin is such a diff drug for max" —
  // 100/300/600/800 mg all T2 $0 on H5420-001 and T1 $0 on H4140-022/-023 while the row read "check Medicare.gov").
  // Strengths medicare.gov did not answer are not a difference (and never "doesn't exist").
  const noneNotCovered = !row.strengths.some((v) => v && v.verified && v.coverage === 'not_covered');
  const sameAll = covered.length >= 2 && noneNotCovered
    && covered.every((v) => strengthSplitCell({ strengths: [v] }, result, splitOpts).replace(/^[^:]+:\s*/, '') === cell.replace(/^[^:]+:\s*/, ''));
  // Just tier · cost: no "cost same across strengths" note (Yahoska, 2026-10-17 — replaces the #231 note).
  if (sameAll) return cell.replace(/^[^:]+:\s*/, '');
  // The usual strength was not among the answered ones: the strength shown is a different one — say so
  // (Jackie, 2026-10-13: atorvastatin 80 mg and levothyroxine 0.3 mg read as the answer for her dose).
  const isUsual = key && Math.abs(strengthMg(pick.strength) - USUAL_STRENGTH_MG[key]) < 1e-6;
  if (key && !isUsual) return `${cell} — usual strength not confirmed — check Medicare.gov`;
  const differ = covered.some((v) => `${v.tier}|${v.costShare}` !== `${pick.tier}|${pick.costShare}`);
  return differ ? `${cell} — other strengths differ — confirm dose` : cell;
}

const OTC_SUPPLEMENT_CELL = 'Not on this plan\'s formulary — OTC vitamin — see the plan\'s OTC allowance';

function isExactProductAsk(name) {
  const s = String(name || '');
  if (/\d+(?:\.\d+)?\s*[\/-]\s*\d+(?:\.\d+)?/.test(s)) return true;
  if (/\bhfa\b/i.test(s) && /\d+(?:\.\d+)?\s*(?:mcg|mg)\b/i.test(s)) return true;
  return false;
}

function strengthLookupUnpriced(row, result) {
  const note = (row && row.strengthNote) || (result && result.strengthNote);
  if (!note) return false;
  const name = (result && (result.inputName || result.drugName)) || (row && (row.drugName || row.query)) || '';
  if (isExactProductAsk(name)) return true;
  if (row && row.verified && (row.tier != null || row.coverage === 'not_covered')) return false;
  return true;
}

function drugCell(row, unsureNotCovered, result, opts = {}) {
  const EXP = require('../artifacts/comparison-export.js');
  // Unresolved / typo'd names stay on the table as not confirmed — the "Did you mean" ask is one follow-up bubble.
  if (result && result.nameCheck) return R.NOT_CONFIRMED_CELL;
  // Combo / HFA exact-product miss: Confirm. A simple strength that fell back to a
  // successful drug-level lookup (Levothyroxine 25 mg → T1 $0) keeps the tier — the
  // "isn't a real strength" line is its own bubble (Theresa Chamberlain, 2026-12-04).
  if (strengthLookupUnpriced(row, result)) return R.NOT_CONFIRMED_CELL;
  if (!row) return R.UNCHECKED;
  if (Array.isArray(row.strengths) && row.strengths.length > 1) {
    // Every strength answered and covered (different cost / QL): the split is real information, keep it.
    // A split with "not found" / "not covered" strengths in it is lookup noise: one usual-strength line instead.
    const allAnswered = row.strengths.every((v) => v && v.verified && v.tier && v.coverage !== 'not_covered');
    return allAnswered || (result && result.edDrug)
      ? strengthSplitCell(row, result, { showQl: opts.showQl })
      : oneStrengthCell(row, result, { showQl: opts.showQl });
  }
  const unknown = restrictionsUnknown(row) ? ` ${PA_QL_UNKNOWN}` : '';
  const insulin = (typeof EXP.isInsulinDrug === 'function')
    && EXP.isInsulinDrug((result && (result.drugName || result.inputName)) || (row && (row.drugName || row.query)) || '');
  const mixed = (row.mixedProducts && !insulin) ? ' varies by product' : '';
  if (result && result.edDrug && row.edLabel) {
    if (!(row.verified && row.tier)) return row.edLabel;
    return `${row.edLabel} ${EXP.formatMedCell(row, null, { showQl: opts.showQl, drugName: (result && result.drugName) || '' })}${mixed}${unknown}`.replace(/\s+/g, ' ').trim();
  }
  if (row.verified && row.coverage === 'not_covered') {
    // Insulin: IRA $35 cap applies when covered. medicare.gov "not covered" on a device
    // NDC stays ⚠️ confirm in Sunfire. A carrier book that was actually parsed and has
    // no Toujeo row is Not covered (Yahoska / Mr. Paredes H4140-022, 2026-12-03).
    if (insulin) {
      return EXP.formatMedCell(row, null, {
        drugName: (result && (result.drugName || result.inputName)) || (row && (row.drugName || row.query)) || '',
      });
    }
    return unsureNotCovered ? R.NOT_CONFIRMED_CELL : 'Not covered';
  }
  if (row.verified && row.tier) {
    return `${EXP.formatMedCell(row, null, { showQl: opts.showQl, drugName: (result && (result.inputName || result.drugName)) || (row && (row.drugName || row.query)) || '' })}${mixed}${unknown}`.replace(/\s+/g, ' ').trim();
  }
  if (/form_not_found/.test(String(row.reason || ''))) return `${R.NOT_CONFIRMED_CELL} (form not found)`;
  if (/medicare_gov_blocked/.test(String(row.reason || ''))) return 'medicare.gov blocked, retry in a few min';
  return R.NOT_CONFIRMED_CELL;
}

/**
 * "80 mg: T1 $0" on some rows and "T1 $0" on others looked messy (Jackie Alexander, 2026-10-17): when every cell of a
 * row names the same single strength, the strength moves into the drug column ("Atorvastatin Calcium 80 mg") and the
 * cells read "T# $cost" like every other row. Different strengths per plan, or a split cell, stay as they are.
 */
const STRENGTH_PREFIX_RE = /^(\d[\d.,]*\s*(?:mg|mcg|g|ml|units?|iu)(?:\/[\d.,]*\s*(?:ml|mg|g|hr))?)\s*:\s*(.+)$/i;
function strengthInLabel(label, cells) {
  const parsed = cells.map((c) => String(c).match(STRENGTH_PREFIX_RE));
  const prefixed = parsed.filter(Boolean);
  if (!prefixed.length) return { label, cells };
  const strengths = new Set(prefixed.map((m) => m[1].toLowerCase().replace(/\s+/g, ' ')));
  if (strengths.size !== 1) return { label, cells };
  if (prefixed.some((m) => /\d\s*(?:mg|mcg|ml|g|iu)\s*:/i.test(m[2]))) return { label, cells };
  const out = cells.map((c, i) => (parsed[i] ? parsed[i][2].trim() : c));
  return { label: `${label} ${prefixed[0][1].replace(/\s+/g, ' ')}`, cells: out };
}

/** The drug column: the corrected name shown as a correction. Unclear names stay as typed — the ask is one follow-up bubble. */
function drugLabel(r, name) {
  const nc = r && r.nameCheck;
  if (nc) return titleCase(nc.input || name);
  if (r && r.nameCorrection) {
    const rest = name.toLowerCase().startsWith(r.nameCorrection.to.toLowerCase()) ? name.slice(r.nameCorrection.to.length).trim() : '';
    const shown = `${r.nameCorrection.to}${rest ? ` ${rest}` : ''}`;
    return `${shown} (from '${r.nameCorrection.from}')`;
  }
  // RxNorm was unreachable: priced as typed, spelling unchecked.
  if (r && r.nameUnverified) return `${titleCase(name)} (name not verified)`;
  // Priced at a starting strength she never typed (lookupFormularyCached): said in the row, never silent.
  if (r && r.strengthAssumed) return `${titleCase(r.inputName || name)} ${r.strengthAssumed} (strength assumed — confirm dose)`;
  return titleCase(name);
}

/** The listed med this lookup answers — by its looked-up name or the name the agent typed. */
function drugAnswers(r, med) {
  return R.sameDrug(drugNameOf(r), med) || Boolean(r && r.inputName && R.sameDrug(r.inputName, med));
}

const MED_STEM_FILLER = new Set(
  'product nasal spray susp suspension inhalation aerosol hfa did you mean the a an of for and with oral tablet tablets tab tabs capsule capsules'.split(' ')
);
const MED_INGREDIENT_ALIASES = { hctz: 'hydrochlorothiazide', hct: 'hydrochlorothiazide', farxiga: 'dapagliflozin' };

function canonicalMedTokens(name) {
  const s = String(name || '').toLowerCase()
    .replace(/[❓❔]/g, ' ')
    .replace(/did you mean/g, ' ')
    .replace(/\(([^)]+)\)/g, ' $1 ')
    .replace(/\b\d+(?:\.\d+)?(?:\s*[\/-]\s*\d+(?:\.\d+)?)*\s*(?:mg|mcg|µg|ug|g|ml|iu|units?|%)?/gi, ' ')
    .replace(/[^a-z\s]+/g, ' ');
  const out = [];
  for (const raw of s.split(/\s+/).filter(Boolean)) {
    if (raw.length < 3 || MED_STEM_FILLER.has(raw)) continue;
    const tok = MED_INGREDIENT_ALIASES[raw] || raw;
    if (!out.includes(tok)) out.push(tok);
  }
  return out.sort();
}

function nameHasTypedStrength(n) {
  const s = String(n || '');
  return /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|g|ml|%|units?)\b/i.test(s)
    || /\b\d+(?:\.\d+)?\s*[\/-]\s*\d+(?:\.\d+)?/i.test(s);
}

function sameMedProduct(a, b) {
  if (!a || !b) return false;
  if (R.sameDrug(a, b)) return true;
  const ta = canonicalMedTokens(a);
  const tb = canonicalMedTokens(b);
  if (!ta.length || !tb.length) return false;
  return ta.join('+') === tb.join('+');
}

function medRowPriced(r) {
  return [...(r.lookups || []), ...Object.values(r.byPlanId || {})].some(
    (l) => l && l.verified && (l.tier != null || l.coverage === 'not_covered')
  );
}

function medRowScore(r) {
  let s = 0;
  if (!r.nameCheck) s += 8;
  if (medRowPriced(r)) s += 16;
  if ([...(r.lookups || []), ...Object.values(r.byPlanId || {})].some((l) => l && l.verified)) s += 4;
  if (nameHasTypedStrength(r.inputName || drugNameOf(r))) s += 2;
  if ([...(r.lookups || []), ...Object.values(r.byPlanId || {})].some((l) => l && l.strengthNote)) s -= 8;
  return s;
}

/** One row per product: never Confirm next to a priced tier, never Confirm + Not confirmed. */
function collapseMedLookups(drugResults) {
  const list = (drugResults || []).filter(Boolean);
  const groups = [];
  for (const r of list) {
    const name = r.inputName || drugNameOf(r) || (r.nameCheck && (r.nameCheck.input || r.nameCheck.suggestion)) || '';
    const g = groups.find((x) => sameMedProduct(x.key, name) || sameMedProduct(drugNameOf(x.pick) || x.key, name));
    if (!g) groups.push({ key: name, members: [r], pick: r });
    else {
      g.members.push(r);
      if (nameHasTypedStrength(name) && !nameHasTypedStrength(g.key)) g.key = name;
    }
  }
  return groups.map((g) => {
    const members = g.members;
    if (members.length === 1) return members[0];
    const withStrength = members.filter((r) => nameHasTypedStrength(r.inputName || drugNameOf(r)));
    const without = members.filter((r) => !nameHasTypedStrength(r.inputName || drugNameOf(r)));
    // Entered strength is the product. Never fill that row from a name-only priced sibling.
    const pool = withStrength.length && without.length ? withStrength : members;
    return pool.slice().sort((a, b) => medRowScore(b) - medRowScore(a))[0];
  });
}

/** Drop a ❓ did-you-mean row once she accepted the alias or a priced lookup answers it. */
function dropSupersededNameChecks(drugResults, askText) {
  const list = (drugResults || []).filter(Boolean);
  if (!list.length) return list;
  const names = list.map((r) => r.inputName || drugNameOf(r)).filter(Boolean);
  const subs = [
    ...LW.medSubstitutionsIn(askText, names),
    ...[...String(askText || '').matchAll(/^Med substitution:\s*(.+?)\s*=>\s*(.+?)\.\s*$/gim)].map((m) => [m[1].trim(), m[2].trim()]),
  ];
  return list.filter((r) => {
    if (!r.nameCheck) return true;
    const input = r.nameCheck.input || r.inputName || drugNameOf(r);
    const suggestion = String(r.nameCheck.suggestion || '');
    if (subs.some(([from]) => R.sameDrug(from, input) || LW.medHead(from) === LW.medHead(input) || LW.medTypoAlias(from, input))) return false;
    return !list.some((o) => {
      if (!o || o === r || o.nameCheck) return false;
      const n = drugNameOf(o);
      const inName = String(o.inputName || '');
      if (suggestion && (R.sameDrug(n, suggestion) || suggestion.toLowerCase().includes(String(n).toLowerCase()) || (inName && suggestion.toLowerCase().includes(inName.toLowerCase())))) return true;
      if (LW.medTypoAlias(input, n) || LW.medTypoAlias(input, inName)) return true;
      if (typeof D.agentSpellingMatch === 'function' && (D.agentSpellingMatch(input, n) || D.agentSpellingMatch(input, inName))) return true;
      return subs.some(([, to]) => R.sameDrug(n, to) || R.sameDrug(inName, to) || LW.medHead(n) === LW.medHead(to));
    });
  });
}

/** True when meds were looked up and not one plan answered for any of them. */
function allDrugLookupsFailed(drugResults) {
  const all = (drugResults || []).filter(Boolean);
  // A med that only ran out of time did not fail: its cells read ❔ not confirmed. One brand with no answer among
  // meds that timed out is not "the lookup failed" either (Evelyn Nieves, 2026-10-20: Mounjaro alone raised the banner).
  const list = all.filter((r) => !r.timedOut);
  // Answers live in lookups[] and/or byPlanId (tool-result / export shapes carry only byPlanId).
  const answered = (r) => [...(r.lookups || []), ...Object.values(r.byPlanId || (r.drug && r.drug.byPlanId) || {})].some((l) => l && l.verified);
  if (list.length === 1 && all.length > 1) return false;
  return list.length > 0 && !list.some(answered);
}

/** Drug rows under the same plan columns. `drugs` = lookup_formulary outputs; `knownMeds` = listed but not looked up yet. */
function medsTable(drugResults, plans, knownMeds = [], opts = {}) {
  if (knownMeds && typeof knownMeds === 'object' && !Array.isArray(knownMeds)) {
    opts = knownMeds;
    knownMeds = opts.knownMeds || [];
  }
  if (!plans.length) return '';
  const cellOpts = { showQl: opts.showQl === true };
  drugResults = collapseMedLookups(dropSupersededNameChecks(drugResults, opts.askText || ''));
  knownMeds = LW.applyMedSubstitutions(opts.askText || '', knownMeds || []);
  const rows = [];
  const seen = new Set();
  for (const r of drugResults || []) {
    const name = drugNameOf(r);
    if (!name || [...seen].some((x) => sameMedProduct(x, name) || R.sameDrug(x, name))) continue;
    seen.add(name.toLowerCase());
    // "rasuvostatin" was looked up as rosuvastatin: the typed name is answered, not an unchecked row.
    if (r.inputName) seen.add(String(r.inputName).toLowerCase());
    if (r.nameCorrection && r.nameCorrection.from) seen.add(String(r.nameCorrection.from).toLowerCase());
    if (typeof D.agentSpellingMatch === 'function') {
      for (const [from, to] of Object.entries(D.AGENT_MED_SPELLINGS || {})) {
        if (D.agentSpellingMatch(from, name) || D.agentSpellingMatch(from, r.inputName)) seen.add(from);
        if (to && (String(name).toLowerCase().includes(to) || String(r.inputName || '').toLowerCase().includes(to))) seen.add(from);
      }
    }
    // A vitamin / supplement is OFTEN not on a formulary (OTC), but some plans do list it: a covered answer
    // always shows as-is; only a cell with no covered answer says "OTC vitamin" (Paula Harris, 2026-10-13).
    if (R.isOtcSupplement(r.inputName || name)) {
      const covered = (row) => Boolean(row && ((row.verified && row.tier) || (Array.isArray(row.strengths) && row.strengths.some((v) => v && v.verified && v.tier))));
      const cells = plans.map((p) => {
        const row = drugRowFor(r, p.planId);
        return covered(row) ? drugCell(row, Boolean(r.notCoveredNote), r, cellOpts) : OTC_SUPPLEMENT_CELL;
      });
      { const o = strengthInLabel(drugLabel(r, name), cells); rows.push(`| ${o.label} | ${o.cells.join(' | ')} |`); }
      continue;
    }
    const cells = plans.map((p) => {
      const row = drugRowFor(r, p.planId);
      // Ran out of time on this plan: "⏱ timed out", never a final-looking ❔.
      // A plan that already returned a row keeps that cell — only unfinished plan/drug
      // cells are ⏱, never the whole row (Maritza Paredes, 2026-12-02).
      if (r.timedOut && !row) return R.TIMED_OUT_CELL;
      return drugCell(row, Boolean(r.notCoveredNote), r, cellOpts);
    });
    // She asked for one drug and the lookup answered a combination product ("tramadol" -> "Tramadol-Acetaminophen"):
    // those tiers are not the drug she asked about (Melmoth Alexander, 2026-10-13).
    const lowName = name.toLowerCase();
    const asked = String(r.inputName || '').trim()
      || (knownMeds || []).map((m) => String(m || '').trim()).find((m) => m && !/[-\/+]/.test(m) && lowName.startsWith(m.toLowerCase()) && lowName.length > m.length) || '';
    if (asked && !/[-\/+]/.test(asked) && /^[A-Za-z]{4,}(?:\s+[A-Za-z]+)?\s*[-\/]\s*[A-Za-z]{4,}/.test(name)) {
      rows.push(`| ${titleCase(asked)} ⚠️ | ${plans.map(() => `❔ lookup matched ${name} — check ${titleCase(asked)} alone on Medicare.gov`).join(' | ')} |`);
      continue;
    }
    { const o = strengthInLabel(drugLabel(r, name), cells); rows.push(`| ${o.label} | ${o.cells.join(' | ')} |`); }
  }
  for (const m of knownMeds || []) {
    const name = String(m || '').trim();
    if (!name || [...seen].some((x) => R.sameDrug(x, name) || sameMedProduct(x, name) || (typeof D.agentSpellingMatch === 'function' && D.agentSpellingMatch(x, name)))) continue;
    seen.add(name.toLowerCase());
    rows.push(`| ${titleCase(name)} | ${plans.map(() => R.UNCHECKED).join(' | ')} |`);
  }
  if (!rows.length) return '';
  const head = `| Drug | ${plans.map(shortPlanHeader).join(' | ')} |`;
  const sep = `|---|${plans.map(() => '---').join('|')}|`;
  const table = [head, sep, ...rows].join('\n');
  // Every lookup failed: say so above the table — never just a legend under nothing.
  return allDrugLookupsFailed(drugResults) ? `${R.MEDS_FAILED_BANNER}\n\n${table}` : table;
}

/** Plain answer used when the model itself ran out of time. */
/**
 * The ONE fixed layout for every doctor/med network answer (1 plan or many, ranking or single
 * check): header, Doctor × Plan table with the counts row, legend, then the
 * Meds table. Built from tool data only, so the same lookup always renders the same cells — the
 * model never re-lays it out as bullets or flips a cell (Maura Soley, 2026-10-07).
 */
/**
 * "Search all Dade Core plans for Dr X": every regular (non-SNP) plan on the county grid, every carrier. A short list
 * of the plans where the doctor(s) are In, the rest counted by carrier — no grid of 40 columns, no narrowing questions.
 */
function coreAllAnswer(doctors, askText) {
  const county = R.countyFromAsk(askText);
  if (!county) return R.COUNTY_QUESTION;
  const docs = (doctors || []).filter(Boolean);
  const rows = R.gridPlansForCounty(county).filter((g) => !R.snpKind(g));
  const plans = rows.map((g) => ({ planId: String(g.planId || g.id).toUpperCase().slice(0, 9), name: carrierKey(String(g.planName || '')) ? String(g.planName) : `${g.carrier || ''} ${g.planName || ''}`.trim(), grid: g }));
  const cols = namedPlanColumns(plans, coverageMatrix(docs), docs);
  const who = docs.map((d) => shortDoctor(d));
  const cellOf = (p, d, k) => (p.in.includes(who[k]) ? 'in' : (p.inCarrier || []).includes(who[k]) ? 'in' : p.out.includes(who[k]) ? 'out' : 'unknown');
  const label = (p) => `${String(p.name || '').replace(/\s*\*\*.*$/, '').trim()} · ${p.planId}`;
  const carrierOf = (p) => R.carrierOfPlan(p.grid || { name: p.name }) || carrierKey(p.name) || 'Other';
  const title = docs.length === 1 ? `**${titleCase(who[0])} × ${county} core plans**` : `**Doctors × ${county} core plans**`;
  const lines = [title, `${cols.length} regular plans, all carriers (no C-SNP / D-SNP / QMB).`, ''];
  const inList = [];
  const outBy = new Map();
  const unkBy = new Map();
  for (const p of cols) {
    const cells = docs.map((d, k) => cellOf(p, d, k));
    const nIn = cells.filter((c) => c === 'in').length;
    if (nIn) inList.push({ p, nIn });
    else {
      const bucket = cells.every((c) => c === 'out') ? outBy : unkBy;
      const c = carrierOf(p);
      bucket.set(c, (bucket.get(c) || 0) + 1);
    }
  }
  inList.sort((a, b) => b.nIn - a.nIn || a.p.planId.localeCompare(b.p.planId));
  const carriers = [...new Set(cols.map(carrierOf).filter(Boolean))];
  lines[1] = `Searched ${cols.length} regular MA plans across ${carriers.length} carrier${carriers.length === 1 ? '' : 's'} in ${county} (no C-SNP / D-SNP / QMB).`;
  lines.push(`✅ **In network (${inList.length})**`);
  if (inList.length) for (const { p, nIn } of inList) lines.push(`- ${label(p)}${docs.length > 1 ? ` — ${nIn}/${docs.length} in` : ''}`);
  else lines.push('- none confirmed');
  const sum = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n})`).join(', ');
  const nOut = [...outBy.values()].reduce((a, b) => a + b, 0);
  const nUnk = [...unkBy.values()].reduce((a, b) => a + b, 0);
  const rest = cols.length - inList.length;
  if (rest) lines.push('', `${rest} other plan${rest === 1 ? '' : 's'}: ${[nOut ? `${nOut} not listed` : '', nUnk ? `${nUnk} not confirmed` : ''].filter(Boolean).join(', ')} — ❔ is not Out.`);
  if (nOut) lines.push('', `❌ Not listed (${nOut}): ${sum(outBy)}`);
  if (nUnk) lines.push('', `❔ Not confirmed (${nUnk}): ${sum(unkBy)} — never assume not in network`);
  return lines.join('\n');
}

/** "⏱ 3 meds ran out of time — re-checking…" — one line above the table, for chat, compare card and export. */
function timedOutNote(doctors, drugs, { recheck = false } = {}) {
  const medsN = (drugs || []).filter((r) => r && r.timedOut).length;
  const docsN = (doctors || []).filter((d) => d && (d.status === 'timeout' || (d.status === 'partial' && (d.pending || []).length))).length;
  if (!medsN && !docsN) return '';
  const parts = [
    docsN ? `${docsN} doctor check${docsN > 1 ? 's' : ''}` : '',
    medsN ? `${medsN} med${medsN > 1 ? 's' : ''}` : '',
  ].filter(Boolean).join(' and ');
  return `⏱ ${parts} ran out of time — ${recheck ? 're-checking… the table updates here when they finish' : 'send the same message again to re-check'}.`;
}
function withTimedOutNote(text, doctors, drugs, opts) {
  const note = timedOutNote(doctors, drugs, opts);
  if (!note) return text;
  const body = String(text || '');
  const legendAdded = /⏱ timed out/.test(body) ? body.replace(/(\n(?:✅ In|T = tier)[^\n]*)/, `$1 · ${R.TIMED_OUT_LEGEND}`) : body;
  return `${note}\n\n${legendAdded}`;
}
function renderedAnswer(doctors, askText, opts = {}) {
  const drugsIn = dropSupersededNameChecks(opts.drugs || [], askText);
  return withTimedOutNote(renderedAnswerRaw(doctors, askText, { ...opts, drugs: drugsIn }), doctors, drugsIn, { recheck: Boolean(opts.recheck) });
}
function tableLegend(askText, columns, messages) {
  // Yahoska / Mr. Paredes, 2026-12-03: one compact legend on the first table only — never repeat under every table.
  void askText;
  const later = LW.lastTablePlanIds(messages || []).length > 0;
  if (later) return '';
  const base = R.COMPACT_LEGEND;
  return base + ((columns || []).some((p) => (p.inCarrier || []).length) ? ` · ${R.IN_STAR_LEGEND}` : '');
}

function renderedAnswerRaw(doctors, askText, opts = {}) {
  const { answered = false, drugs = [], medsUnreadable = false } = opts;
  if (String(askText || '').includes(CORE_ALL_LINE)) {
    const list = coreAllAnswer(doctors, askText);
    const dup = duplicateQuestions(doctors);
    return dup.length ? `${list}\n\n${FOLLOW_UP_MARKER}\n${dup.join('\n')}` : list;
  }
  const sel = selectComparison(doctors, askText, opts);
  const top = sel.columns;
  if (sel.needCounty && !top.length) return R.COUNTY_QUESTION;
  if (!top.length) return '';
  // The grid message is the title, the grid, its legend and the meds — nothing else. "Why these plans" (and its
  // Excluded list) is gone; notes, warnings and questions go in a SEPARATE message after the grid (Yahoska,
  // 2026-10-17: "TOO MUCH TEXT … questions underneath the grid, I'm not looking at that … 2 separate messages").
  const firstTable = !LW.lastTablePlanIds(opts.messages || []).length;
  const legend = tableLegend(askText, top, opts.messages);
  const lines = [sel.header, '', gridTable(sel.doctors, top, { askText }), ...(legend ? ['', legend] : [])];
  const showQl = R.quantityLimitsChoice(askText) === true;
  const meds = medsTable(drugs, top, sel.meds, { showQl, askText });
  if (meds) {
    const ml = medsLegendFor(meds, { showQl, firstTable });
    lines.push('', '**Meds**', '', quietRestrictionMarks(meds), ...(ml ? ['', ml] : []), ...strengthNotes(drugs, top.map((p) => p.planId), { askText }));
  }
  // She typed drugs but no list could be read: say so, never drop the section silently.
  else if (medsUnreadable) lines.push('', '**Meds**', '', R.MEDS_UNREADABLE);
  const follow = [];
  if (sel.needCounty) follow.push(R.COUNTY_QUESTION);
  // Quantity-limit offer lives on the newest export card chip only — never a server follow-up line.
  // A checked plan with the same doctor results as a column (H1045-018 vs H1045-001) is named, not dropped —
  // but never on a plan set she named (twins are ranking-only).
  const twins = sel.named ? [] : (sel.sameNetwork || []).slice(0, 4).map((x) => `${x.plan.planId} = same doctor results as ${x.twin.planId}`);
  if (twins.length) follow.push(`Also checked: ${twins.join('; ')}.`);
  for (const l of extrasLines(sel)) follow.push(l);
  for (const l of impossibleStrengthNotes(drugs)) follow.push(l);
  for (const f of (sel.flags || []).filter((x) => /confirmed at enrollment|^⚠️ Not offered in |^⚠️ [^:\n]+: no eligible plan|in Max's plan data|left out since you asked for|^Ranking left out |D-SNP\/C-SNP plans left out|no 2027 WellCare directory|want me to|C-SNP|Eliquis|over half the doctors unchecked/.test(x))) follow.push(f);
  for (const name of [...String(askText || '').matchAll(/^Which plan:\s*(.+?)\.?$/gm)].map((m) => m[1].replace(/\.$/, '').trim()).filter(Boolean)) {
    follow.push(`⚠️ Which ${name} plan?`);
  }
  // A carrier name she typed that matches no carrier: said, never dropped silently.
  const notRecognized = ((String(askText || '').match(/^Carriers not recognized:\s*([^\n]+?)\.?$/gm) || []).pop() || '').replace(/^Carriers not recognized:\s*/, '').replace(/\.$/, '');
  for (const name of notRecognized.split(' | ').filter(Boolean)) follow.push(`⚠️ Couldn't match "${name}" to a carrier or plan — not included. Which carrier or plan did you mean?`);
  // A plan name two grid plans share ("Humana Choice Giveback" = H7617-110 and H7617-145): asked, never guessed.
  const unmatched = ((String(askText || '').match(/^Plan names not matched:\s*([^\n]+?)\.?$/gm) || []).pop() || '').replace(/^Plan names not matched:\s*/, '').replace(/\.$/, '');
  for (const x of unmatched.split(' | ').filter(Boolean)) {
    const m = x.match(/^(.*?)\s*\((.+)\)$/);
    follow.push(m ? `⚠️ "${m[1]}" could be ${m[2]}. Which plan ID should I add?` : `⚠️ Couldn't match "${x}" to one plan. Which plan ID should I add?`);
  }
  for (const q of planRemovalQuestions(askText)) follow.push(`⚠️ ${q}`);
  for (const q of drugSpellingQuestions(drugs, askText)) follow.push(q);
  for (const q of duplicateQuestions(doctors)) follow.push(q);
  if ((doctors || []).some((d) => d && d.medicareGovNoProviderCoverage)) {
    follow.push('⚠️ medicare.gov has no provider listings for this ZIP / plan year — In/Out for some plans is from the carrier directory only.');
  }
  // Named plans + a doctor with no exact match: the question and its candidates come from the server, never a
  // model paraphrase ("Are Sandman and Taub the providers below?" with nothing below — Robert and Andrea, 2026-10-19).
  if (sel.doctorQuestion) follow.push(sel.doctorQuestion);
  const grid = lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  return follow.length ? `${grid}\n\n${FOLLOW_UP_MARKER}\n${follow.join('\n')}` : grid;
}

// "Why these plans" lines (and a bare "Excluded: …" line) never go out in a reply, whoever wrote them — the server
// tables dropped them in PR #232 but the model and the compare-job card still printed one (Robin Forte, 2026-10-17).
const WHY_LINE_RE = /^[ \t>*_-]*(?:\*\*)?\s*(?:why these plans|excluded)\s*(?:\*\*)?\s*:.*(?:\r?\n|$)/gim;
// Drug cells are tier · cost only: the "cost same across strengths" note never shows, even copied from an old saved
// result (Yahoska, 2026-10-17).
const SAME_STRENGTH_NOTE_RE = /\s*[·,;-]?\s*\(?cost (?:is )?(?:the )?same across (?:all )?strengths\)?/gi;
function stripStrengthSameNote(text) {
  return String(text || '').replace(SAME_STRENGTH_NOTE_RE, '');
}
function stripWhyThesePlans(text) {
  return stripStrengthSameNote(String(text || '').replace(WHY_LINE_RE, '')).replace(/\n{3,}/g, '\n\n');
}

// Everything after this marker in a reply goes out as its own chat message, after the grid message.
const FOLLOW_UP_MARKER = '<!-- max:follow-up -->';
/** Split a reply into the grid message and the follow-up message (notes / warnings / questions). */
function splitFollowUp(text) {
  const t = String(text || '');
  const at = t.indexOf(FOLLOW_UP_MARKER);
  if (at < 0) return { grid: t, followUp: '' };
  return { grid: t.slice(0, at).replace(/\s+$/, ''), followUp: t.slice(at + FOLLOW_UP_MARKER.length).replace(new RegExp(FOLLOW_UP_MARKER, 'g'), '').trim() };
}

/**
 * Each distinct warning / question is its own short bubble (Yahoska / Mr. Paredes, 2026-12-03).
 * Spelling "Did you mean" lines stay one question; "No exact match" stays one question.
 */
function splitFollowUpItems(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const chunks = [];
  let buf = [];
  const flush = () => { if (buf.length) { chunks.push(buf.join('\n')); buf = []; } };
  for (const ln of t.split('\n')) {
    const s = ln.trim();
    if (!s) { flush(); continue; }
    if (/Want this comparison as Excel or PDF/i.test(s) || /Show quantity limits\?/i.test(s) || /Continuing from structured facts only/i.test(s)) continue;
    if (/^The original request named\b/i.test(s)) continue;
    if (/^No exact match for:/i.test(s) || /^Did you mean/i.test(s) || /^Confirm the doctor match/i.test(s) || /Which .+ is it\s*[?:]/i.test(s)) {
      flush();
      buf.push(s);
      continue;
    }
    if (buf.length && (/^•/.test(s) || /^Reply /i.test(s) || /^Which doctor did you mean/i.test(s))) {
      buf.push(s);
      continue;
    }
    flush();
    chunks.push(s);
  }
  flush();
  const seen = new Set();
  const items = [];
  for (const c of chunks) {
    const k = c.toLowerCase().slice(0, 80);
    if (seen.has(k)) continue;
    seen.add(k);
    const isQ = /\?\s*$/.test(c) || /^No exact match/i.test(c) || /^Did you mean/i.test(c) || /^Confirm the doctor match/i.test(c) || /Which .+ is it\s*[?:]/i.test(c) || /want me to\??\s*$/i.test(c);
    items.push({ type: isQ ? 'question' : 'note', text: c });
  }
  return items;
}

/**
 * The model's notes must say what the grid shows (Gerry Cabrera, 2026-10-19: "checked 4 plans" over a 3-plan grid, a
 * CarePlus note after CarePlus was removed, "meds checked" when the lookup failed, a Devoted "carrier-level only —
 * confirm exact plan with Devoted" warning, one C-SNP line per plan, and Coello asked again after she confirmed him).
 * A note that does not fit the rendered grid is dropped; the server's own follow-up lines are kept as they are.
 */
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
function noteFitsGrid(line, rendered) {
  const t = String(line || '').trim();
  if (!t) return false;
  const { grid, followUp } = splitFollowUp(rendered);
  // Don't claim no plan has all the doctors (or ask must-keep) unless a table cell is actually ❌.
  // The legend always contains ❌; ❔-only gaps are not enough (Yahoska / Mr. Paredes after PR #281).
  if (/No single plan has all the doctors|which doctors are must-keep/i.test(t)
    && !grid.split('\n').some((l) => /^\|/.test(l) && /❌/.test(l))) return false;
  const gridIds = [...new Set([...grid.matchAll(/\b([HR]\d{4}-\d{3})/gi)].map((m) => m[1].toUpperCase()))];
  // Devoted's directory answers for every Devoted plan: no carrier-level caveat. One server C-SNP line, never the model's.
  if (/carrier[-\s]level|confirm (?:the )?exact plan with/i.test(t)) return false;
  if (/\bc-?snp\b[^.\n]{0,60}\beligib|\beligib[^.\n]{0,60}\bconfirmed at enrollment/i.test(t)) return false;
  if (/Want this comparison as Excel or PDF/i.test(t) || /Show quantity limits\?/i.test(t)) return false;
  if (/Continuing from structured facts only/i.test(t)) return false;
  if (/^The original request named\b/i.test(t) || /Couldn't read[\s\S]{0,80}type each as first and last name/i.test(t)) return false;
  // A plan ID that is not a grid column.
  const ids = [...t.matchAll(/\b([HR]\d{4}-\d{3})/gi)].map((m) => m[1].toUpperCase());
  if (gridIds.length && ids.some((id) => !gridIds.includes(id))) return false;
  // "Checked 4 plans" over a grid of 3.
  const n = t.match(/\b(\d+|one|two|three|four|five|six|seven|eight)\s+(?:\w+\s+)?plans?\b/i);
  if (n && gridIds.length) { const k = /^\d+$/.test(n[1]) ? Number(n[1]) : NUM_WORDS[n[1].toLowerCase()]; if (k && k !== gridIds.length) return false; }
  // A carrier with no column (unless the note says it was taken out).
  // (A lookup that did not finish / a retry offer is about the check, not a column: kept.)
  if (gridIds.length && !/\b(?:remov|drop|took|taken|exclud|without|no longer|not included|retry|re-?try|didn'?t finish|did not finish|timed? out|still checking)/i.test(t)) {
    const gridCarriers = new Set(gridIds.map((id) => { const g = gridRowFor(id, ''); return g ? R.carrierOfPlan(g) : ''; }).filter(Boolean));
    const named = R.CARRIER_WORDS.filter(([, re]) => re.test(t)).map(([c]) => c);
    if (gridCarriers.size && named.some((c) => !gridCarriers.has(c))) return false;
  }
  // Meds claims when there is no meds table (or the lookup failed).
  const medsOk = /^\*\*Meds\*\*$/m.test(grid) && !grid.includes(R.MEDS_UNREADABLE) && /\|\s*T\d|\bTier\b|\$\d/.test(grid.slice(grid.indexOf('**Meds**')));
  if (!medsOk && /\b(?:meds?|medications?|drugs?|prescriptions?|formulary|tiers?|copays?)\b/i.test(t) && !/\?\s*$/.test(t)) return false;
  // Finished / timed-out counts come from the server ⏱ line, never the model's own tally
  // ("3 of 10 finished" disagreed with the table — Maritza Paredes, 2026-12-02).
  if (/\b\d+\s+of\s+\d+\b/.test(t) && /\b(?:finished|done|complete|completed|timed?\s*out|ran out of time)\b/i.test(t)) return false;
  // Never mention a lookup strength that is not on the Meds table ("Mounjaro … 2.5 mg" with no Mounjaro row —
  // Maritza Paredes / Yahoska, 2026-12-03).
  const assumed = t.match(/\b\d+(?:\.\d+)?\s*mg(?:\s*\/\s*\d+(?:\.\d+)?\s*mL)?/gi) || [];
  if (assumed.length && /\b(?:came back|assumed|starting|result(?:ed)?|looked up|lookup|strength)\b/i.test(t)) {
    const medsBlock = /\*\*Meds\*\*/.test(grid) ? grid.slice(grid.indexOf('**Meds**')) : '';
    const compact = medsBlock.toLowerCase().replace(/\s+/g, '');
    if (!medsBlock || assumed.some((s) => !compact.includes(s.toLowerCase().replace(/\s+/g, '')))) return false;
  }
  if (/\bmounjaro\b/i.test(t) && !/mounjaro/i.test(/\*\*Meds\*\*/.test(grid) ? grid.slice(grid.indexOf('**Meds**')) : '')) return false;
  if (/\b(?:only\s+)?\d+\s+(?:meds?|drugs?|lookups?|cells?)\s+(?:finished|timed?\s*out|completed|done)\b/i.test(t)) return false;
  // Re-asking her to confirm a doctor the server did not flag.
  if (/\b(?:confirm|is (?:this|that) (?:the )?(?:right|correct)|correct (?:match|doctor|provider|npi)|right (?:doctor|provider|match))\b/i.test(t)
      && /\b(?:doctor|dr\.?|provider|npi|match|he|she)\b/i.test(t)) {
    const flagged = followUp.split('\n').filter((l) => /\?\s*$/.test(l)).join(' ').toLowerCase();
    const words = (t.match(/\b[A-Z][a-z]{3,}\b/g) || []).map((w) => w.toLowerCase()).filter((w) => !/^(?:confirm|please|does|this|that|correct|right|match|doctor|provider|should|want|would|could|also|same)$/.test(w));
    if (!words.some((w) => flagged.includes(w))) return false;
  }
  return true;
}

// "Question: Are Sandman and Taub the providers below?" with nothing below it (Robert and Andrea, 2026-10-19): a line that
// points at a list ("below", "the following", "listed here") is dropped unless list items follow it.
const POINTS_AT_LIST_RE = /\b(?:below|the following|listed (?:here|under)|these (?:providers|doctors|candidates|options)(?: here)?:)/i;
const LIST_ITEM_RE = /^\s*(?:[-•*]\s+|\d+[.)]\s+|\|)|\bNPI\s*\d{10}\b/;
function dropDanglingListLines(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (POINTS_AT_LIST_RE.test(l) && !LIST_ITEM_RE.test(l) && /\?|:\s*$|^\s*\**question/i.test(l)) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j += 1;
      if (j >= lines.length || !LIST_ITEM_RE.test(lines[j])) continue;
    }
    // A header ending in ":" whose list items were filtered out (export fluff).
    if (/:\s*$/.test(l.trim()) && !LIST_ITEM_RE.test(l) && l.trim().length < 90 && !/https?:\/\//i.test(l)) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j += 1;
      if (j >= lines.length || !LIST_ITEM_RE.test(lines[j])) continue;
    }
    out.push(l);
  }
  return dropEmptySectionHeaders(out.join('\n'));
}
// An empty "Notes:" header straight over "Question: …" (Evelyn Nieves, 2026-10-20): a section header with nothing under it
// before the next header (or the end) is dropped.
const SECTION_HEADER_RE = /^\s*(?:#{1,4}\s*)?\**\s*(?:notes?|warnings?|flags?|notas?|heads[- ]up)\s*:?\s*\**\s*:?\s*$/i;
const NEXT_SECTION_RE = /^\s*(?:#{1,4}\s*)?\**\s*(?:questions?|preguntas?|notes?|warnings?|flags?|notas?)\b\s*\**\s*:/i;
function dropEmptySectionHeaders(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (SECTION_HEADER_RE.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || lines[j].trim() === FOLLOW_UP_MARKER)) j += 1;
      if (j >= lines.length || NEXT_SECTION_RE.test(lines[j]) || SECTION_HEADER_RE.test(lines[j])) continue;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}
// The model's own doctor-match lines when the server already asks it (with the candidates).
const MODEL_DOCTOR_MATCH_RE = /no exact match|did you mean|closest(?: real)? (?:match|providers?)?:?|providers? below|(?:is|are) .{0,40}\bthe (?:right |same )?(?:providers?|doctors?)\b/i;

/**
 * Server-rendered table first, then at most a few short lines of the model's own notes. Any
 * table, legend or per-doctor bullet the model wrote is dropped — the rendered table is the answer.
 */
const EXPORT_FLUFF_RE = /I can'?t create (?:the )?(?:file|excel|pdf)|refresh the page and ask again|cannot (?:generate|create|export) (?:an? )?(?:excel|pdf|spreadsheet|file)|I don'?t (?:have a way to|generate) (?:export|excel|pdf)|do not have a way to (?:create|generate|export)|I(?:'m| am) (?:not able|unable) to (?:create|generate|export)|here(?:'s| is) what you can do|download it yourself/i;

function selectModelNotes(blob, rendered) {
  const rowNames = [...String(rendered || '').matchAll(/^\| ([^|]+?) \|/gm)].map((m) => m[1].trim())
    .filter((n) => !/^(Doctor|Drug|Med|\*\*Doctors\*\*|---)/i.test(n))
    .map((n) => n.replace(/\s*·\s*NPI\b.*$/i, '').replace(/\*|\(.*$/g, '').trim().split(/\s+/).pop().toLowerCase()).filter((w) => w.length >= 3);
  const statusWord = /\b(in[-\s]?network|not in network|out(?:\s+of\s+network)?|not confirmed|unchecked|not listed|in\*?|tier|covered)\b|✅|❌|❔/i;
  const serverMeds = /^\*\*Meds\*\*$/m.test(rendered);
  const notes = String(blob || '').split('\n').filter((l) => {
    const t = l.trim();
    if (!t) return false;
    if (/^\|/.test(t)) return false;
    if (/^(\*\*)?(Doctors ×|Doctors x|Why these plans|Meds\b|Doctor network|DOCTOR × PLAN)/i.test(t)) return false;
    if (/^(✅ In|T = tier)/.test(t)) return false;
    if (/^(?:#+\s*)?\**\s*(?:medications?|meds|medicamentos?|medicinas?)\b[^|?]{0,50}$/i.test(t)) return false;
    if (!serverMeds && /^[❔✅❌]/u.test(t)) return false;
    if (/do you want the benefits or the excel\/?pdf export/i.test(t)) return false;
    if (EXPORT_FLUFF_RE.test(t)) return false;
    if (/Want this comparison as Excel or PDF/i.test(t) || /Show quantity limits\?/i.test(t)) return false;
    if (/Continuing from structured facts only/i.test(t)) return false;
    if (/^The original request named\b/i.test(t)) return false;
    if (/\bis removed,?\s+so only\b/i.test(t)) return false;
    if (/not confirmed[\s\S]{0,120}(?:don'?t|do not|never)\s+(?:read|assume|treat)[\s\S]{0,40}out of network/i.test(t)) return false;
    if (/\?\s*$/.test(t)) return true;
    if (/saved (?:in\/out )?results|fell back|re-?ran (?:a|the) comparison|server (?:re-?ran|comparison)/i.test(t)) return false;
    const mentionsRow = rowNames.some((w) => t.toLowerCase().includes(w)) || /\b[HR]\d{4}-\d{3}/i.test(t);
    if (/^[-•*]|^\d+[.)]\s/.test(t) && (mentionsRow || statusWord.test(t))) return false;
    if (mentionsRow && (statusWord.test(t) || /^\**[^a-z]*\b[HR]\d{4}-\d{3}[^|]{0,60}:?\**:?$/i.test(t) || t.length <= 90)) return false;
    return true;
  }).filter((l) => !/^\**\s*(?:why these plans|excluded:)/i.test(l.trim()))
    .filter((l) => noteFitsGrid(l, rendered))
    .filter((l) => !/do you want the benefits or the excel\/?pdf export/i.test(l))
    .filter((l) => {
      const server = String(splitFollowUp(rendered).followUp || '');
      const t = l.replace(/^⚠️\s*/, '').trim().toLowerCase();
      return !t || !server.toLowerCase().includes(t.slice(0, Math.min(40, t.length)));
    });
  notes.sort((a, b) => Number(/\?\s*$/.test(b.trim())) - Number(/\?\s*$/.test(a.trim())));
  return notes.slice(0, 2);
}

/** Export / Excel / PDF ask — even mixed with other words (Theresa Chamberlain, 2026-12-04). */
function isExportAsk(text) {
  const t = String(text || '');
  if (!/\b(?:export|excel|xlsx|spreadsheet)\b/i.test(t) && !/\bpdf\b/i.test(t)) return false;
  if (/\b(?:doctors?|drs?|providers?)\s*:/i.test(t) && /\b(?:meds?|medications?)\s*:/i.test(t)) return false;
  return true;
}

function exportReplyLine(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  let who = '';
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const t = messageText(msgs[i]);
    const m = t.match(/^Client:\s*(.+)$/m);
    if (m) { who = m[1].trim(); break; }
  }
  return `Got it — here's the side-by-side export for ${who || 'this comparison'}. Click Excel or PDF below.`;
}

function enforceRenderedTable(replyText, rendered) {
  if (!rendered) return dropDanglingListLines(replyText);
  const serverAsksDoctors = /No exact match for:/.test(splitFollowUp(rendered).followUp || '');
  const reply = dropDanglingListLines(String(replyText || '').split('\n')
    .filter((l) => !(serverAsksDoctors && !rendered.includes(l.trim()) && (MODEL_DOCTOR_MATCH_RE.test(l) || /^\s*[•]/.test(l))))
    .join('\n'));
  if (reply.includes(rendered)) {
    const rest = reply.slice(reply.indexOf(rendered) + rendered.length).trim();
    const before = reply.slice(0, reply.indexOf(rendered)).trim();
    const kept = selectModelNotes([before, rest].filter(Boolean).join('\n'), rendered);
    if (!kept.length) return rendered;
    return rendered.includes(FOLLOW_UP_MARKER) ? `${rendered}\n${kept.join('\n')}` : `${rendered}\n\n${FOLLOW_UP_MARKER}\n${kept.join('\n')}`;
  }
  const kept = selectModelNotes(reply, rendered);
  if (!kept.length) return rendered;
  return rendered.includes(FOLLOW_UP_MARKER) ? `${rendered}\n${kept.join('\n')}` : `${rendered}\n\n${FOLLOW_UP_MARKER}\n${kept.join('\n')}`;
}

function fallbackAnswer(doctors, askText, opts = {}) {
  const drugsIn = dropSupersededNameChecks(opts.drugs || [], askText);
  return withTimedOutNote(fallbackAnswerRaw(doctors, askText, { ...opts, drugs: drugsIn }), doctors, drugsIn, { recheck: Boolean(opts.recheck) });
}
function fallbackAnswerRaw(doctors, askText, opts = {}) {
  const { answered = false, drugs = [] } = opts;
  const sel = selectComparison(doctors, askText, opts);
  const top = sel.columns;
  if (sel.needCounty && !top.length) return R.COUNTY_QUESTION;
  const lines = [];
  if (top.length) {
    lines.push(sel.header);
    lines.push('');
    lines.push(gridTable(sel.doctors, top, { askText }));
    const legend = tableLegend(askText, top, opts.messages);
    if (legend) { lines.push(''); lines.push(legend); }
    const extras = extrasLines(sel);
    if (extras.length) { lines.push(''); extras.forEach((l) => lines.push(l)); }
    const showQl = R.quantityLimitsChoice(askText) === true;
    const firstTable = !LW.lastTablePlanIds(opts.messages || []).length;
    const meds = medsTable(drugs, top, sel.meds, { showQl, askText });
    if (meds) {
      lines.push('');
      lines.push('**Meds**');
      lines.push('');
      lines.push(quietRestrictionMarks(meds));
      const ml = medsLegendFor(meds, { showQl, firstTable });
      if (ml) { lines.push(''); lines.push(ml); }
      strengthNotes(drugs, top.map((p) => p.planId), { askText }).forEach((l) => lines.push(l));
      if (sel.medsToCheck.drugs.length) {
        lines.push(`Not checked yet on every plan: ${sel.medsToCheck.drugs.map(titleCase).join(', ')} — send the same ask again to finish the lookup.`);
      }
    }
  } else {
    lines.push('**Doctors — carriers in network**');
    doctors.forEach((d) => lines.push(doctorLine(d)));
    const extras = extrasLines(sel);
    if (extras.length) { lines.push(''); extras.forEach((l) => lines.push(l)); }
  }
  if (sel.flags.length) {
    lines.push('');
    sel.flags.forEach((f) => lines.push(f));
  }
  if (sel.questions.length) {
    lines.push('');
    lines.push('**To narrow to 2–3 plans:**');
    sel.questions.forEach((q, i) => lines.push(`${i + 1}. ${q}`));
  }
  return lines.join('\n');
}

module.exports = {
  carrierOf,
  carrierKey,
  gridRowFor,
  currentPlanOf,
  workupFacts,
  strengthInLabel,
  sameDoctorName,
  looseSameDoctor,
  doctorRemovalClauses,
  removedByClauses,
  renderedAnswer,
  enforceRenderedTable,
  isExportAsk,
  exportReplyLine,
  planNamesInAsk,
  dropDanglingListLines,
  noteFitsGrid,
  splitFollowUp,
  splitFollowUpItems,
  drugSpellingQuestions,
  stripWhyThesePlans,
  stripStrengthSameNote,
  coreAllAnswer,
  CORE_ALL_RE,
  FIND_ALL_PLANS_RE,
  CORE_ALL_LINE,
  inNetworkSearchOfferText,
  acceptedInNetworkSearchOffer,
  inNetworkSearchOfferConsumed,
  tableLegend,
  doctorLabel,
  FOLLOW_UP_MARKER,
  corePlanIdsFor,
  manualCheckNotes,
  planIdOf,
  planTypeOf,
  coverageMatrix,
  askConstraints,
  planTypeIn,
  planTypeAsk,
  planTypeLine,
  planTypeLineFor,
  planTypeAskLines,
  textPlanTypeAsk,
  doctorMatchCandidates,
  candidatePicks,
  solisFlag,
  identityNewlyResolved,
  sameDoctorName,
  allDrugLookupsFailed,
  timedOutNote,
  withTimedOutNote,
  planRemovalQuestions,
  planRemovalAskLines,
  dropEmptySectionHeaders,
  doctorEqualsCorrections,
  identityFromUserMessage,
  bindDoctorIdentity,
  threadDoctorResolutions,
  applyDoctorResolutions,
  rankAskAt,
  narrowingAnswered,
  comparisonAskText,
  comparisonFollowUp,
  isDoctorOnlyColumnFollowUp,
  applyPriorDoctorResults,
  shouldReusePriorDoctor,
  structuredFromPriorDoctor,
  priorLookupResult,
  doctorsToRecheckFromAsk,
  findPriorDoctorRow,
  currentPlanIdsIn,
  yearPlanId,
  applyYearPlanId,
  normalizeTypedPlanIds,
  excludedCarriers,
  substitutionsIn,
  numberedAnswers,
  selectComparison,
  batchSummaryForModel,
  gridTable,
  identityIssue,
  unknownCell,
  isDentalProvider,
  doctorIsOrg,
  countsOf,
  medsTable,
  collapseMedLookups,
  sameMedProduct,
  dropSupersededNameChecks,
  dedupeDoctorRows,
  duplicateQuestions,
  confirmedDuplicateRemovals,
  doctorCoreWords,
  strengthNotes,
  impossibleStrengthNotes,
  medsLegendFor,
  medsHaveQuantityLimits,
  rowHasQuantityLimit,
  quietRestrictionMarks,
  namedPlansFromAsk,
  namedPlanColumns,
  careplusFlag,
  wellcareFlag,
  countyFromWorkupOrAsk,
  implantCoverageAnswer,
  implantValueCovered,
  enforceImplantAnswer,
  fallbackAnswer,
  doctorLabel,
  drugLabel,
  mustKeepCoverageNote,
  displaySpecialty,
  countText,
  cellCountText,
  planLine,
  drugCell,
  statementsFor,
  shortDoctor,
  cleanAskedDoctorName,
  matchVerdicts,
};
