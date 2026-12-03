/**
 * Yahoska's plan-year rule for Max:
 * - Explicit 2026-only ask → 2026 summaries
 * - Unspecified year, 2027, or both years → 2027 (safer AEP default)
 * Do not guess when both years appear.
 */

const DEFAULT_PLAN_YEAR = 2027;
const ATTACHED_YEAR_RE = /ATTACHED_PLAN_YEAR\s*=\s*(2026|2027)/;

function hasYearToken(text, year) {
  return new RegExp(`\\b${year}\\b`).test(String(text || ''));
}

/** Calendar dates on a CRM print ("Jan 1, 2026", "01.01.2026") are not a 2026-only ask. */
function stripCalendarDates(text) {
  return String(text || '')
    .replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d{2}\b/gi, ' ')
    .replace(/\b\d{1,2}[./-]\d{1,2}[./-](?:20)?\d{2}\b/g, ' ');
}

function userMessageText(content) {
  if (typeof content === 'string') {
    return content.trim().startsWith('data:image/') ? '' : String(content || '');
  }
  if (!Array.isArray(content)) return content == null ? '' : String(content);
  return content
    .map((part) => {
      if (typeof part === 'string') return part.trim().startsWith('data:image/') ? '' : part;
      return part && (part.type === 'text' || typeof part.text === 'string') ? part.text || '' : '';
    })
    .filter(Boolean)
    .join('\n');
}

/** Last 4 user turns — same window the chat UI uses to attach PLAN DATA. */
function conversationAskText(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const users = msgs
    .filter((m) => m && m.role === 'user')
    .map((m) => userMessageText(m.content));
  const recent = users.slice(-4);
  // The facts never age out of the window: after 4+ follow-ups the loaded-workup message (its Medications block) and the
  // message that listed her meds fell off, so a re-run had no meds — no Meds table and an export with no meds (Evelyn
  // Nieves, 2026-10-20, 5th message "lets remove Doctors Dade Mac and add … H1036-121"). Older facts go first, so
  // anything she said in the last 4 messages still wins.
  const older = users.slice(0, -4);
  const keep = [];
  const wkAt = older.map((t) => /structured facts only/i.test(t)).lastIndexOf(true);
  if (wkAt >= 0) keep.push(older[wkAt]);
  const MEDS_LIST_RE = /\b(?:meds?|medications?|medicines?|rx|drugs?|prescriptions?|medicamentos?)\b\s*(?::|-\s)|\bmedications?\s+[a-z]/i;
  const MED_EDIT_RE = /\b(?:stopped(?:\s+taking)?|no\s+longer\s+(?:takes?|taking|on)|discontinued)\b|\b(?:remove|drop|delete)\b[^.;\n]{0,80}\b(?:meds?|medications?|pills?|mg|injector|capsule|tablet)\b|\b(?:replace|swap|change)\s+(?:with|wiht|for)\b|\b(?:add|include)\s+[A-Za-z][A-Za-z0-9'’ .-]{2,40}|^[^\n]{0,60}\b(?:is|=|dose\s+is)\s*\d+(?:\.\d+)?\s*(?:mg|mcg|ml|units?)\b|\b[A-Za-z][A-Za-z0-9-]{2,}\s*(?:=|→|->|\bis actually\b|\bshould be\b)\s*[A-Za-z]/im;
  older.forEach((t, k) => {
    if (k === wkAt) return;
    // Plan edits too ("remove careplus and add Doctors DrMax-Dade"): a removal or add never comes undone after 4 more
    // messages when the autosaved workup lags (Evelyn Nieves, 2026-10-20).
    const PLAN_EDIT_RE = /\b(?:remove|drop|delete|take\s+out|get\s+rid\s+of|exclude|swap|replace|add|include)\b[^\n]{0,80}(?:\b[HR]\d{4}-\d{1,3}|\b(?:humana|careplus|aetna|devoted|solis|wellcare|simply|uhc|united\s*healthcare|doctors|drmax|medicaremax)\b)/i;
    if (MEDS_LIST_RE.test(t) || MED_EDIT_RE.test(t) || PLAN_EDIT_RE.test(t)) keep.push(t);
  });
  return [...keep, ...recent].join('\n');
}

/**
 * Year from the agent's ask only. System prompts always mention 2027 and
 * must not be scanned here.
 *
 * 2026 and not 2027 → 2026
 * 2027 present (alone or with 2026) → 2027
 * neither → fallback (toggle / default)
 */
function detectPlanYear(text, fallback = DEFAULT_PLAN_YEAR) {
  const t = stripCalendarDates(text);
  const has26 = hasYearToken(t, 2026);
  const has27 = hasYearToken(t, 2027);
  if (has26 && !has27) return 2026;
  if (has27) return 2027;
  return Number(fallback) === 2026 ? 2026 : DEFAULT_PLAN_YEAR;
}

function yearFromPlans(plans) {
  const list = Array.isArray(plans) ? plans : [];
  const years = list
    .map((p) => Number(p && p.year))
    .filter((y) => y === 2026 || y === 2027);
  if (!years.length) return null;
  if (years.every((y) => y === 2026)) return 2026;
  if (years.every((y) => y === 2027)) return 2027;
  return null;
}

function attachedPlanYear(systemText) {
  const m = String(systemText || '').match(ATTACHED_YEAR_RE);
  return m ? Number(m[1]) : null;
}

/**
 * Resolve which year's SOB / EOC files to open.
 * An explicit 2026-only ask wins over a missing or 2027 tool year.
 * Both years in the ask → 2027. Unspecified → 2027 unless the UI attached 2026.
 */
function resolveDocumentYear({
  year,
  askText = '',
  systemText = '',
  plans = [],
} = {}) {
  const ask = stripCalendarDates(askText);
  const has26 = hasYearToken(ask, 2026);
  const has27 = hasYearToken(ask, 2027);
  if (has26 && has27) return DEFAULT_PLAN_YEAR;
  if (has26 && !has27) return 2026;
  if (has27) return DEFAULT_PLAN_YEAR;

  if (Number(year) === 2026) return 2026;
  if (Number(year) === 2027) return DEFAULT_PLAN_YEAR;

  const fromPlans = yearFromPlans(plans);
  if (fromPlans === 2026) return 2026;

  const fromSystem = attachedPlanYear(systemText);
  if (fromSystem === 2026) return 2026;

  return DEFAULT_PLAN_YEAR;
}

function urlYearHints(url) {
  const s = String(url || '');
  return {
    y26: /2026|SB26|SB_?2026|SB2026|EOC26|_Current\b/i.test(s),
    y27: /2027|SB27|SB_?2027|SB2027|EOC27|_Next\b/i.test(s),
  };
}

function urlLooksLikeWrongYear(url, year) {
  if (!url) return false;
  const { y26, y27 } = urlYearHints(url);
  const y = Number(year) || DEFAULT_PLAN_YEAR;
  if (y === 2026) return y27 && !y26;
  return y26 && !y27;
}

/** Prefer this year's wired URL. Never return a file that is clearly the other year. */
function resolveDocumentUrl(passed, wired, year) {
  const y = Number(year) || DEFAULT_PLAN_YEAR;
  const wiredUrl = String(wired || '').trim();
  const passedUrl = String(passed || '').trim();
  if (wiredUrl && !urlLooksLikeWrongYear(wiredUrl, y)) return wiredUrl;
  if (passedUrl && !urlLooksLikeWrongYear(passedUrl, y)) return passedUrl;
  return '';
}

module.exports = {
  DEFAULT_PLAN_YEAR,
  ATTACHED_YEAR_RE,
  conversationAskText,
  stripCalendarDates,
  detectPlanYear,
  resolveDocumentYear,
  resolveDocumentUrl,
  urlLooksLikeWrongYear,
  attachedPlanYear,
  yearFromPlans,
};
