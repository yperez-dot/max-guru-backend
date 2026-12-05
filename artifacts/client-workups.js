/**
 * Structured client workups (Yahoska / Muskat-style comps).
 * Browser (window.MaxClientWorkups) + Node tests.
 * Never stores or resumes a full chat transcript.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.MaxClientWorkups = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Saved workups can carry a grid tag from before the 2027 sync cleaned it ("Humana Choice Giveback **NEW 2027").
  function planNameLib() {
    if (typeof globalThis !== "undefined" && globalThis.MaxPlanName) return globalThis.MaxPlanName;
    if (typeof require === "function") {
      try {
        return require("./plan-name.js");
      } catch (_) {
        /* browser without the cleaner */
      }
    }
    return null;
  }
  function cleanPlanName(name) {
    const lib = planNameLib();
    return lib ? lib.cleanPlanName(name) : String(name == null ? "" : name);
  }

  const WORKUP_CONTEXT_PREFIX = "LOADED CLIENT WORKUP";
  const NETWORK_IN = "IN";
  const NETWORK_OUT = "OUT";
  const NETWORK_NOT_CONFIRMED = "NOT CONFIRMED";
  const NETWORK_NEED_MORE = "NEED MORE INFO";

  function clip(value, max) {
    const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    return s.slice(0, max);
  }

  function displayPlanId(plan) {
    let id = String((plan && (plan.planId || plan.id)) || "").replace(/\s+/g, "");
    id = id.replace(/-000$/i, "").replace(/\/000$/i, "");
    return id;
  }

  function comparisonExportApi() {
    return (
      (typeof globalThis !== "undefined" && globalThis.MaxComparisonExport) ||
      (typeof window !== "undefined" && window.MaxComparisonExport) ||
      null
    );
  }

  function statusPlanKey(plan) {
    const exp = comparisonExportApi();
    if (exp && typeof exp.compactContractPbp === "function") {
      return exp.compactContractPbp(plan && (plan.planId || plan.id)) || displayPlanId(plan);
    }
    return String(displayPlanId(plan) || "").split("/")[0];
  }

  function sanitizeWorkupTerminating(value, thread) {
    const exp = comparisonExportApi();
    if (exp && typeof exp.sanitizeTerminatingPlan === "function") {
      return exp.sanitizeTerminatingPlan(value, thread);
    }
    const s = clip(value, 90);
    if (/\b(msp|not dual|no msp|is hmo)\b/i.test(s)) return "";
    if (/^(row|unless|never|do not|don't|omit)\b/i.test(s)) return "";
    return s;
  }

  function marketingLabel(plan) {
    if (!plan) return "";
    // "UHC" + "UHC MedicareMax FL-0028" is "UHC MedicareMax FL-0028", never "UHC UHC …" (golden suite, 2026-10-17).
    const carrier = String(plan.carrier || "").trim();
    const pname = cleanPlanName(plan.planName || "").trim();
    const first = carrier.toLowerCase().split(/\s+/)[0];
    const name = (first && pname.toLowerCase().startsWith(first) ? pname : [carrier, pname].filter(Boolean).join(" ")).replace(/\s+/g, " ").trim();
    const id = displayPlanId(plan);
    if (name && id) return name + " (" + id + ")";
    return name || id;
  }

  function normalizeNetworkBucket(raw) {
    if (raw === true) return NETWORK_IN;
    if (raw === false) return NETWORK_OUT;
    const s = String(raw || "").trim();
    if (!s) return "";
    const upper = s.toUpperCase();
    if (upper === NETWORK_IN || upper === NETWORK_OUT || upper === NETWORK_NOT_CONFIRMED || upper === NETWORK_NEED_MORE) {
      return upper;
    }
    if (/need\s*more\s*info/i.test(s)) return NETWORK_NEED_MORE;
    if (/not\s*confirmed/i.test(s)) return NETWORK_NOT_CONFIRMED;
    if (/\bnot\s+(?:in[-\s]?network|listed)\b/i.test(s)) return NETWORK_OUT;
    if (/^(in[-\s]?network|inn|in|true|yes)$/i.test(s) || /\bin[-\s]?network\b/i.test(s)) return NETWORK_IN;
    if (/^(out(?:\s+of)?[-\s]?network|oon|out|false|no)$/i.test(s) || /\bout(?:\s+of)?[-\s]?network\b/i.test(s)) {
      return NETWORK_OUT;
    }
    return "";
  }

  function bucketToExportStatus(bucket) {
    if (bucket === NETWORK_IN) return "In network";
    if (bucket === NETWORK_OUT) return "Out of network";
    if (bucket === NETWORK_NOT_CONFIRMED) return "Not confirmed";
    if (bucket === NETWORK_NEED_MORE) return "Need more info";
    return "";
  }

  function extractZip(text) {
    const t = String(text || "");
    const fl = t.match(/\b(3[0-4]\d{3})(?:-\d{4})?\b/);
    if (fl) return fl[1];
    const any = t.match(/\b(\d{5})(?:-\d{4})?\b/);
    return any ? any[1] : "";
  }

  function extractCounty(text) {
    const t = String(text || "");
    if (/\bmiami[- ]?dade\b|\bdade\b/i.test(t)) return "Miami-Dade";
    if (/\bbroward\b/i.test(t)) return "Broward";
    if (/\bpalm\s*beach\b/i.test(t)) return "Palm Beach";
    return "";
  }

  /**
   * County for the two counties THEI's plan grid covers, from a FL ZIP.
   * Returns "Miami-Dade", "Broward", or "" (unknown / outside the grid — e.g. Palm Beach).
   */
  function gridCountyForZip(zip) {
    const m = String(zip || "").match(/^(\d{5})/);
    if (!m) return "";
    const n = Number(m[1]);
    if (n === 33004 || n === 33009) return "Broward"; // Dania Beach, Hallandale Beach
    if (n >= 33019 && n <= 33029) return "Broward"; // Hollywood, Pembroke Pines, Miramar
    if (n >= 33060 && n <= 33077) return "Broward"; // Pompano, Margate, Coral Springs, Coconut Creek
    if (n >= 33301 && n <= 33394) return "Broward"; // Fort Lauderdale, Sunrise, Plantation, Weston, Davie
    if (n >= 33441 && n <= 33443) return "Broward"; // Deerfield Beach
    if (n >= 33010 && n <= 33018) return "Miami-Dade"; // Hialeah
    if (n >= 33030 && n <= 33039) return "Miami-Dade"; // Homestead, Florida City, Key Largo edge
    if (n >= 33054 && n <= 33056) return "Miami-Dade"; // Opa-locka, Miami Gardens
    if (n >= 33090 && n <= 33092) return "Miami-Dade";
    if (n >= 33101 && n <= 33299) return "Miami-Dade"; // Miami, Doral, Kendall, Coral Gables, ...
    return "";
  }

  /**
   * Which grid county does this conversation put the client in?
   * Newest user message wins; inside a message a ZIP beats a county word. The loaded-workup
   * context message ("ZIP/county: 33332 / Broward") is a user message too, so it is covered.
   * Returns { counties: [] | ["Broward"] | ["Miami-Dade"], via: "zip" | "text" | "" }.
   */
  function inferGridCountyFromHistory(history) {
    const msgs = Array.isArray(history) ? history : [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m || m.role !== "user") continue;
      const text = typeof m.content === "string" ? m.content : Array.isArray(m.content)
        ? m.content.map((p) => (typeof p === "string" ? p : p && typeof p.text === "string" ? p.text : "")).join("\n")
        : "";
      if (!text || text.trim().startsWith("data:image/")) continue;
      const zipCounty = gridCountyForZip(extractZip(text));
      if (zipCounty) return { counties: [zipCounty], via: "zip" };
      const c = extractCounty(text);
      if (c === "Miami-Dade" || c === "Broward") return { counties: [c], via: "text" };
    }
    return { counties: [], via: "" };
  }

  function extractContacts(text) {
    const t = String(text || "");
    const labeled = t.match(/\bcontacts?\s*[:=]\s*([^\n]{3,200})/i);
    if (labeled) return clip(labeled[1], 200);
    const phone = t.match(/\b(\d{3}[-.\s]\d{3}[-.\s]\d{4})\b/);
    return phone ? phone[1] : "";
  }

  function extractNeeds(text) {
    const t = String(text || "");
    const labeled = t.match(/\b(?:needs?|looking for|priorities)\s*[:=]\s*([^\n]{3,300})/i);
    if (!labeled) return [];
    return labeled[1]
      .split(/[;,•]/)
      .map((s) => clip(s, 120))
      .filter(Boolean)
      .slice(0, 8);
  }

  function extractClientNameFromThread(thread) {
    const exp =
      (typeof globalThis !== "undefined" && globalThis.MaxComparisonExport) ||
      (typeof window !== "undefined" && window.MaxComparisonExport) ||
      null;
    if (!exp || typeof exp.extractClientName !== "function") return "";
    return clip(exp.extractClientName(thread), 80);
  }

  function slimPlan(plan) {
    if (!plan || typeof plan !== "object") return null;
    const planId = clip(plan.planId || plan.id || "", 40);
    if (!planId) return null;
    return {
      planId: planId,
      id: clip(plan.id || plan.planId || "", 40),
      planName: clip(cleanPlanName(plan.planName || ""), 120),
      carrier: clip(plan.carrier || "", 80),
      county: clip(plan.county || "", 40),
    };
  }

  function doctorsFromExport(payload) {
    const plans = (payload && payload.plans) || [];
    const doctors = (payload && payload.doctors) || [];
    const out = [];
    doctors.forEach((d) => {
      if (!d || typeof d !== "object") return;
      const name = clip(d.name || "", 80);
      if (!name) return;
      const byPlanId = {};
      const writeBucket = (id, bucket) => {
        if (!id || !bucket) return;
        const exp = comparisonExportApi();
        const key = exp && typeof exp.compactContractPbp === "function" ? exp.compactContractPbp(id) || id : String(id).split("/")[0];
        const prev = byPlanId[key];
        if (prev === NETWORK_IN || prev === NETWORK_OUT) {
          if (bucket !== NETWORK_IN && bucket !== NETWORK_OUT) return;
          return;
        }
        byPlanId[key] = bucket;
      };
      if (d.byPlanId && typeof d.byPlanId === "object") {
        Object.keys(d.byPlanId).forEach((id) => writeBucket(id, normalizeNetworkBucket(d.byPlanId[id])));
      }
      if (Array.isArray(d.statuses)) {
        d.statuses.forEach((status, i) => {
          const plan = plans[i];
          if (plan) writeBucket(statusPlanKey(plan), normalizeNetworkBucket(status));
        });
      }
      const row = { name: name, byPlanId: byPlanId };
      // NPI and role ride along so a reopened workup looks up the SAME doctor (Enrique Soley, 2026-10-07).
      const npi = String(d.npi || "").trim();
      if (/^\d{10}$/.test(npi)) row.npi = npi;
      const role = clip(d.role || d.specialty || "", 40);
      if (role) row.role = role;
      out.push(row);
    });
    return out;
  }

  function medicationsFromExport(payload) {
    const drugs = (payload && payload.drugs) || [];
    const out = [];
    drugs.forEach((d) => {
      if (!d || typeof d !== "object") return;
      if (d.claimedTier != null) {
        /* discarded forever — never copy Daisy / client-stated tiers */
      }
      const name = clip(d.name || d.drug || "", 48);
      // A role word ("PCP" from "Cheryl Diaz PCP") is never a med.
      if (!name || /^(?:pcp|primary(?:\s+care)?|cardiolog\w*|dermatolog\w*|neurolog\w*|specialist|doctors?|both|none|n\/a)$/i.test(name)) return;
      if (/\b[HR]\d{4}-\d{3}\b/i.test(name) || /\b(?:drselect(?:[- ]sfl)?|drmax(?:[- ]dade)?|health\s*advantage|healthy\s+living|preferred\s+ma|gold\s+plus)\b/i.test(name)) return;
      const map = d.byPlanId || {};
      const byPlanId = {};
      Object.keys(map).forEach((id) => {
        const incoming = map[id] || {};
        if (!incoming.verified) return;
        const tier = Number(incoming.tier);
        const coverage = incoming.coverage === "not_covered" ? "not_covered" : incoming.coverage || null;
        if (!(tier >= 1 && tier <= 6) && coverage !== "not_covered") return;
        byPlanId[id] = {
          verified: true,
          tier: tier >= 1 && tier <= 6 ? tier : null,
          coverage: coverage,
          costShare: incoming.costShare ? clip(incoming.costShare, 40) : null,
          pa: incoming.pa === true ? true : incoming.pa === false ? false : null,
          st: incoming.st === true ? true : incoming.st === false ? false : null,
          source: incoming.source ? clip(incoming.source, 40) : null,
        };
      });
      // Every med is kept (verified tiers only) — an unverified med used to vanish on save.
      const row = { name: name, byPlanId: byPlanId };
      // Keep the on-screen wording per plan so a reopened workup exports what the screen showed.
      if (d.screen && typeof d.screen === "object") {
        const screen = {};
        Object.keys(d.screen).slice(0, 8).forEach((id) => {
          const v = clip(d.screen[id], 120);
          if (v) screen[clip(id, 12)] = v;
        });
        if (Object.keys(screen).length) row.screen = screen;
      }
      out.push(row);
    });
    return out;
  }

  // The plan she said she is ON ("current plan UHC Preferred H1045-001"). "compare her current plan
  // with Humana H1036-054C" — that ID is the other side. Comparison columns are never her plan.
  function extractCurrentPlanIds(text) {
    const ids = [];
    const re = /\b(?:current(?:ly)?(?:\s+plan)?|is\s+on|stay(?:ing)?\s+on|her\s+plan|his\s+plan)\b[^.\n]{0,60}?\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi;
    let m;
    while ((m = re.exec(String(text || "")))) {
      if (/\b(?:with|vs\.?|versus|against|to|and|or|instead)\b/i.test(m[0].slice(0, m[0].length - m[1].length))) continue;
      const id = m[1].toUpperCase();
      if (!ids.some((x) => x.slice(0, 9) === id.slice(0, 9))) ids.push(id);
    }
    return ids.slice(0, 3);
  }

  function buildWorkupFromExport(payload, extras) {
    const extra = extras && typeof extras === "object" ? extras : {};
    const src = payload && typeof payload === "object" ? payload : {};
    const thread = extra.threadText || "";
    const plans = (Array.isArray(src.plans) ? src.plans : []).map(slimPlan).filter(Boolean).slice(0, 6);
    // Prefer a labeled name just stated in the thread over an empty/stale export payload.
    const extractedName = extractClientNameFromThread(thread);
    const clientName = clip(extractedName || extra.clientName || src.clientName || "", 80);
    const zip = clip(extra.zip || src.zip || extractZip(thread), 10);
    // ZIP is the authoritative county for the two counties the grid covers (a plan row's county is
    // only a guess — plans exist in both counties).
    // Never guess Miami-Dade from the first plan row — dual-county plans sit on both
    // grids, and that guess dropped Broward-only IDs (Ray Harris, 2026-11-12).
    const county = clip(gridCountyForZip(zip) || extra.county || src.county || extractCounty(thread) || "", 40);
    const contacts = clip(extra.contacts || src.contacts || extractContacts(thread), 200);
    const needs = Array.isArray(extra.needs) && extra.needs.length ? extra.needs.map((n) => clip(n, 120)).filter(Boolean).slice(0, 8) : extractNeeds(thread);
    const terminatingPlan = sanitizeWorkupTerminating(extra.terminatingPlan || src.terminatingPlan || "", thread);
    return {
      id: extra.id || src.id || "",
      clientName: clientName,
      zip: zip,
      county: county,
      contacts: contacts,
      plans: plans,
      planIds: plans.map((p) => p.planId),
      doctors: doctorsFromExport(src),
      medications: medicationsFromExport(src),
      needs: needs,
      terminatingPlan: terminatingPlan,
      currentPlanIds: (Array.isArray(extra.currentPlanIds) && extra.currentPlanIds.length ? extra.currentPlanIds : extractCurrentPlanIds(thread)).slice(0, 3),
      eligibility: extra.eligibility || src.eligibility || undefined,
      showQl: extra.showQl === true || src.showQl === true ? true : extra.showQl === false || src.showQl === false ? false : undefined,
    };
  }

  function planIdKey(value) {
    return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function planMatches(catalogPlan, slim) {
    const want = planIdKey(slim.planId || slim.id);
    if (!want) return false;
    const pid = planIdKey(catalogPlan.planId);
    const id = planIdKey(catalogPlan.id);
    const hit = (pid && (pid === want || pid.indexOf(want) >= 0 || want.indexOf(pid) >= 0)) || (id && (id === want || id.indexOf(want) >= 0 || want.indexOf(id) >= 0));
    if (!hit) return false;
    if (slim.county && catalogPlan.county && slim.county !== catalogPlan.county) return false;
    return true;
  }

  function rehydratePlans(workupPlans, catalog) {
    const slims = Array.isArray(workupPlans) ? workupPlans : [];
    const list = Array.isArray(catalog) ? catalog : [];
    return slims.map((slim) => {
      const match = list.find((p) => planMatches(p, slim));
      return match || slim;
    });
  }

  function workupToExportPayload(workup, catalog) {
    const w = workup && typeof workup === "object" ? workup : {};
    const plans = rehydratePlans(w.plans, catalog);
    const doctors = (w.doctors || []).map((d) => ({
      name: d.name,
      npi: d.npi || undefined,
      role: d.role || undefined,
      byPlanId: Object.fromEntries(
        Object.entries(d.byPlanId || {}).map(([id, bucket]) => [id, bucketToExportStatus(bucket)])
      ),
    }));
    const drugs = (w.medications || []).map((m) => ({
      name: m.name,
      byPlanId: m.byPlanId || {},
      screen: m.screen || undefined,
    }));
    return {
      plans: plans,
      clientName: w.clientName || "",
      terminatingPlan: w.terminatingPlan || "",
      // Her current plan is the first export column (Edward Kennedy, 2026-10-17).
      currentPlanIds: Array.isArray(w.currentPlanIds) ? w.currentPlanIds.slice(0, 3) : [],
      doctors: doctors,
      drugs: drugs,
      eligibility: w.eligibility || undefined,
      showQl: w.showQl === true,
    };
  }

  function compactWorkupContext(workup) {
    const w = workup && typeof workup === "object" ? workup : {};
    const lines = [
      WORKUP_CONTEXT_PREFIX + " (structured facts only — not a prior chat transcript). Resume these saved facts as a starting point. If the agent later asks for different plans, doctors, drugs, or a benefit that is not on the grid, follow that NEW request for chat and Excel/PDF. Do not lock the export to this snapshot. Only the 'Current plan' line is the client's current plan (if there is no such line and one plan is listed, that one is); every other plan below is a comparison column — never call it her current plan. When the agent asks for other, comparable or better plans, compare alternatives against her current plan, keep it as a column, and never ask which plan she has. Do not ask to re-paste Daisy. Discard any client-stated Rx tiers. Call lookup_formulary for any unverified drug × named plan.",
    ];
    if (w.clientName) lines.push("Client: " + w.clientName);
    // The ZIP's county wins over a saved county guessed from a plan row (33323 is Broward, not Miami-Dade).
    const place = [w.zip, gridCountyForZip(w.zip) || w.county].filter(Boolean).join(" / ");
    if (place) lines.push("ZIP/county: " + place);
    if (w.contacts) lines.push("Contacts: " + w.contacts);
    const plans = w.plans || [];
    const current = (w.currentPlanIds || []).filter(Boolean);
    if (current.length) lines.push("Current plan: " + current.join(", "));
    if (plans.length) {
      lines.push("Plans:");
      plans.forEach((p) => lines.push("- " + marketingLabel(p)));
    }
    const doctors = w.doctors || [];
    if (doctors.length) {
      // Names alone first: when a lookup is needed, pass ONLY these names (never the status text next to them).
      lines.push("Doctors (names only — pass exactly these names to lookup_provider_network): " + doctors.map((d) => d.name).join("; "));
      const ids = doctors.filter((d) => d.npi || d.role);
      if (ids.length) lines.push("Doctor NPIs (pass npi= so the same doctor is checked): " + ids.map((d) => d.name + (d.role ? " (" + d.role + ")" : "") + (d.npi ? " NPI " + d.npi : "")).join("; "));
      const saved = doctors.filter((d) => Object.keys(d.byPlanId || {}).length);
      if (saved.length) {
        // Older saved rows are history, not a result: a live check this turn always wins, and a
        // carrier-level In is never downgraded by a stale plan-level row (Maura, 2026-10-07 5:20 PM).
        lines.push("Saved In/Out results from EARLIER checks (reference only — may be stale; any live lookup this turn wins: never downgrade a live ✅ In / ✅ In* to not confirmed or Out because of these, and never answer from these instead of the server table; the text after the name is a result, NOT part of the doctor's name):");
        saved.forEach((d) => {
          const bits = Object.keys(d.byPlanId || {})
            .filter((id) => !/not confirmed|unchecked|need more/i.test(String(d.byPlanId[id])))
            .map((id) => id + " " + d.byPlanId[id]);
          if (bits.length) lines.push("- " + d.name + " [saved: " + bits.join("; ") + "]");
        });
      }
    }
    const meds = w.medications || [];
    if (meds.length) {
      lines.push("Medications (tiers shown are verified formulary only; a med with no tier still needs lookup_formulary):");
      meds.forEach((m) => {
        const bits = Object.keys(m.byPlanId || {}).map((id) => {
          const st = m.byPlanId[id] || {};
          if (st.coverage === "not_covered") return id + " Not covered";
          const cost = st.costShare ? " · " + st.costShare : "";
          return id + " Tier " + (st.tier || "?") + cost;
        });
        lines.push("- " + m.name + (bits.length ? ": " + bits.join("; ") : ""));
      });
    }
    const needs = w.needs || [];
    if (needs.length) {
      lines.push("Needs:");
      needs.forEach((n) => lines.push("- " + n));
    }
    if (w.terminatingPlan) lines.push("Plan Terminating: " + w.terminatingPlan);
    const el = w.eligibility && typeof w.eligibility === "object" ? w.eligibility : {};
    if (el.medicaid === "none") lines.push("No Medicaid.");
    else if (el.medicaid === "full") lines.push("Full Medicaid" + (el.levels && el.levels.length ? " (" + el.levels.join(", ") + ")" : "") + ".");
    else if (el.medicaid === "msp") lines.push(el.levels && el.levels.length ? "MSP only: " + el.levels.join(", ") + "." : "MSP only.");
    else if (el.medicaid === "unsure") lines.push("Medicaid: not sure yet.");
    if (el.csnp === "confirmed") {
      const conds = Array.isArray(el.conditions) && el.conditions.length ? el.conditions.join(", ") : "yes";
      lines.push("C-SNP qualifying condition confirmed: " + conds + ".");
    } else if (el.csnp === "none") lines.push("No C-SNP qualifying condition.");
    else if (el.csnp === "unsure") lines.push("C-SNP: not sure yet.");
    if (el.mustKeep) lines.push("Must-keep doctors: " + el.mustKeep + ".");
    if (w.showQl === true) lines.push("Show quantity limits.");
    return lines.join("\n");
  }

  function isWorkupContextMessage(content) {
    const text = typeof content === "string" ? content : "";
    return text.indexOf(WORKUP_CONTEXT_PREFIX) === 0;
  }

  /**
   * The compare card's questions as the assistant turn the chat server reads. Max asked "No exact match for:
   * "Priscila Escalona" — closest: …" on the CARD, she answered in chat, and the server never saw the question, so her
   * pick was dropped and the card asked again (Evelyn Nieves, 2026-10-20). "" when the card asked nothing.
   */
  function compareCardTurnText(result) {
    const r = result && typeof result === "object" ? result : {};
    const lines = compareFollowUpLines(r).questions;
    if (!lines.length) return "";
    const head = Array.isArray(r.planIds) && r.planIds.length ? "Comparison results (" + r.planIds.join(", ") + ")" : "Comparison results";
    return head + "\n" + lines.join("\n");
  }

  function messagesForApi(history, loadedWorkup) {
    // A grid and its follow-up bubble (notes / questions) are ONE assistant turn for the server.
    const chat = [];
    for (const m0 of history || []) {
      // A compare card in the thread ({ role: "queueResult", result }) is an assistant turn when it asked something.
      const cardText = m0 && (m0.role === "queueResult" || m0.role === "clientWs") ? compareCardTurnText(m0.result) : "";
      const m = cardText ? { role: "assistant", content: cardText } : m0;
      if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
      const prev = chat[chat.length - 1];
      if (m.role === "assistant" && prev && prev.role === "assistant" && typeof prev.content === "string" && typeof m.content === "string") {
        prev.content = prev.content + "\n\n" + m.content;
        continue;
      }
      chat.push({ role: m.role, content: m.content });
    }
    if (!loadedWorkup) return chat;
    const compact = compactWorkupContext(loadedWorkup);
    if (!compact) return chat;
    if (chat[0] && chat[0].role === "user" && isWorkupContextMessage(chat[0].content)) return chat;
    return [{ role: "user", content: compact }].concat(chat);
  }

  function workupListLabel(workup) {
    if (workup && workup.clientName) return workup.clientName;
    const ids = ((workup && workup.planIds) || []).slice(0, 2).join(" / ");
    return ids ? "Unnamed — " + ids : "Unnamed workup";
  }

  /**
   * Saved plans a saved comparison grid is missing (empty = the grid still fits the workup). Robin Forte, 2026-10-17:
   * the first New-client run's 1-plan grid (H5420-001) reopened under her 4 saved plans every time she loaded her.
   */
  function stalePlansForResult(workup, result) {
    const key = (x) => String(x || "").toUpperCase().slice(0, 9);
    const saved = [...new Set(((workup && workup.planIds && workup.planIds.length) ? workup.planIds : ((workup && workup.plans) || []).map((p) => p && p.planId)).map((x) => String(x || "").toUpperCase().trim()).filter(Boolean))];
    const had = ((result && result.planIds) || []).map(key).filter(Boolean);
    if (!had.length || !saved.length) return [];
    return saved.filter((id) => !had.includes(key(id)));
  }

  /** Doctors the original request named that the saved facts had lost, put back on load (server: withRecoveredDoctors). */
  // A bare "export" / "export excel" / "pdf" in the chat: the Excel/PDF chips for the table on screen, right away —
  // never sent to the server, never queued behind a re-run still in flight (Yahoska, 2026-10-20 6:12 AM ET: "export"
  // sat under "Type the next question — it will queue…").
  function isBareExportAsk(text) {
    const t = String(text || '').trim();
    if (!/\b(?:export|excel|xlsx|pdf|download|spreadsheet)\b/i.test(t)) return false;
    // Plan / doctor edits still go to the server. Extra words around export
    // ("please export this comparison for Theresa Chamberlain") stay on-page.
    if (/\b(?:add|remove|drop|delete|replace|rerun|re-run)\b/i.test(t)
      && /\b(?:dr\.?|doctor|plan|med|carrier|careplus)\b/i.test(t)) return false;
    if (/\b(?:doctors?|drs?|providers?)\s*:/i.test(t)) return false;
    if (/\b(?:meds?|medications?)\s*:/i.test(t)) return false;
    return true;
  }
  // The finished background re-check (GET /chat/recheck/:id) as chat bubbles: a one-line header, the updated grid,
  // then its notes/questions (the same split as a normal reply).
  function recheckReply(result) {
    const r = result || {};
    const text = String(r.rendered || "");
    const marker = "<!-- max:follow-up -->";
    const at = text.indexOf(marker);
    const grid = (at >= 0 ? text.slice(0, at) : text).trim();
    const followUp = at >= 0 ? text.slice(at + marker.length).trim() : "";
    const n = (Number(r.doctorsRechecked) || 0) + (Number(r.medsRechecked) || 0);
    const head = Number(r.stillTimedOut) > 0
      ? "⏱ Re-check finished — " + r.stillTimedOut + " still timed out (send the same message again to re-check those):"
      : "✅ Re-check finished — " + (n ? n + " timed-out check" + (n > 1 ? "s" : "") + " " : "") + "updated:";
    return { grid: head + "\n\n" + grid, followUp };
  }
  /**
   * Pin a finished background re-check to the workup that started it. Opening another
   * workup mid-recheck must not drop the table — park it on the original id so it is
   * there when she returns (Maritza Paredes, 2026-12-02).
   */
  function parkRecheckUpdate({ currentWorkupId, startWorkupId, parked, history, msgs, recheckId }) {
    const key = startWorkupId || "__new";
    if (startWorkupId && startWorkupId === currentWorkupId) {
      return { live: true, key, messages: msgs || [] };
    }
    if (!startWorkupId && !currentWorkupId) {
      return { live: true, key, messages: msgs || [] };
    }
    const base = parked && Array.isArray(parked.messages) ? parked.messages : (history || []);
    return {
      live: false,
      key,
      messages: [...base.filter((m) => m && m.recheckOf !== recheckId && !m.pendingFor), ...(msgs || [])],
    };
  }
  function recoveredDoctorsNote(workup) {
    const w = workup || {};
    const names = (Array.isArray(w.recoveredDoctors) ? w.recoveredDoctors : []).filter(Boolean);
    const card = (Array.isArray(w.doctors) ? w.doctors : []).map((d) => String((d && d.name) || "").trim()).filter(Boolean);
    const onCard = (x) => {
      const k = String(x || "").toLowerCase().replace(/\bdr\.?\s+/g, "").trim();
      if (!k) return true;
      return card.some((n) => {
        const c = n.toLowerCase().replace(/\bdr\.?\s+/g, "").trim();
        return c === k || (k.length >= 5 && (c.includes(k) || k.includes(c)));
      });
    };
    // Counts come from the same list the card shows. A first+last name already on the card is not "unreadable".
    const unread = (Array.isArray(w.unreadDoctors) ? w.unreadDoctors : []).filter((x) => x && !onCard(x));
    const unsure = (Array.isArray(w.unsureDoctors) ? w.unsureDoctors : []).filter(Boolean);
    if (!names.length && !unread.length && !unsure.length) return "";
    const n = card.length || names.length;
    const lines = [];
    if (names.length) {
      lines.push("Added back " + names.join(", ") + " from the original request (the saved list had dropped " + (names.length === 1 ? "this doctor" : "them") + "). Checking all " + n + " doctors now.");
    }
    if (unread.length) {
      lines.push("⚠️ The original request named " + (n + unread.length) + " doctors and I could read " + n + ". Couldn't read: " + unread.map((x) => '"' + x + '"').join(", ") + " — type each as first and last name.");
    }
    unsure.forEach((x) => lines.push('Is "' + x + '" a doctor? (yes / no)'));
    return lines.join("\n");
  }

  /** On load: doctors added back from the original request are checked right away (no "ask me to check"). */
  function recoveredDoctorsRunAsk(workup) {
    const w = workup || {};
    const names = (Array.isArray(w.recoveredDoctors) ? w.recoveredDoctors : []).filter(Boolean);
    if (!names.length) return "";
    const n = (w.doctors || []).length || names.length;
    const meds = (w.medications || []).length;
    return "Check all " + n + " doctors" + (meds ? " and the " + meds + " meds" : "") + " on the saved plans.";
  }

  function staleResultNote(workup, result) {
    const key = (x) => String(x || "").toUpperCase().slice(0, 9);
    const n = new Set(((workup && workup.planIds && workup.planIds.length) ? workup.planIds : ((workup && workup.plans) || []).map((p) => p && p.planId)).map(key).filter(Boolean)).size;
    return "That last grid only had " + ((result && result.planIds) || []).map((x) => String(x || "").toUpperCase()).join(", ") + ". Ask me to check the doctors and I'll run all " + n + " saved plans.";
  }

  /**
   * Her ORIGINAL request for this client, shown when she opens the workup: the saved originalQuery, else the
   * "New client" paste this browser kept for that workup. Nothing else is ever passed off as the original.
   */
  function originalQueryFor(workup, wsEntry) {
    const saved = workup && typeof workup.originalQuery === "string" ? workup.originalQuery.trim() : "";
    if (saved) return saved;
    const raw = wsEntry && typeof wsEntry.rawText === "string" ? wsEntry.rawText.trim() : "";
    return raw;
  }

  /** First message she typed in a chat thread (images and the loaded-workup context skipped). */
  function firstUserQuery(messages, textOf) {
    const read = typeof textOf === "function" ? textOf : (c) => (typeof c === "string" ? c : "");
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || m.role !== "user") continue;
      const t = String(read(m.content) || "").trim();
      if (!t || isWorkupContextMessage(t)) continue;
      return t;
    }
    return "";
  }

  // The ORIGINAL request is long when it is over 3 lines or 220 characters: the banner shows it collapsed.
  function originalQueryIsLong(text) {
    const t = String(text || "");
    return t.length > 220 || t.split("\n").length > 3;
  }

  /**
   * Comparison-card notes that go in their OWN bubble after the grid — never above or under it in the card
   * (Edward Kennedy, 2026-10-17: "Answer these first" box sat above the grid). Questions first, then brief notes.
   */
  function compareFollowUpLines(result, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const r = result && typeof result === "object" ? result : {};
    const skipQ = o.skipQuestion instanceof RegExp ? o.skipQuestion : null;
    const questions = (Array.isArray(r.questions) ? r.questions : []).map((q) => String(q || "").trim()).filter((q) => q && !(skipQ && skipQ.test(q)));
    const notes = [];
    if (r.timedOutNote && String(r.timedOutNote).trim()) notes.push(String(r.timedOutNote).trim());
    const cnv = r.couldNotVerify;
    // Only plans in the grid: a plan outside the comparison set never gets a note (Tony & Gerry Cabrera, 2026-10-19).
    const gridIds = (Array.isArray(r.planIds) ? r.planIds : []).map((x) => String(x || "").toUpperCase().slice(0, 9));
    const cnvIds = (cnv && Array.isArray(cnv.plans) ? cnv.plans : []).map((p) => p && p.planId).filter(Boolean)
      .filter((id) => !gridIds.length || gridIds.includes(String(id).toUpperCase().slice(0, 9)));
    if (cnv && cnv.count > 0 && (cnvIds.length || !gridIds.length)) {
      const n = gridIds.length ? cnvIds.length : cnv.count;
      notes.push("Could not verify " + n + " plan" + (n === 1 ? "" : "s") + " (most doctors unchecked)" + (cnvIds.length ? ": " + cnvIds.join(", ") : "") + ".");
    }
    for (const f of Array.isArray(r.flags) ? r.flags : []) if (String(f || "").trim()) notes.push(String(f).trim());
    return { questions: questions, notes: notes };
  }

  /**
   * One short bubble per distinct note / question (Yahoska / Mr. Paredes, 2026-12-03).
   * Spelling "Did you mean" lines stay one question bubble; "No exact match" stays one.
   */
  function compareFollowUpItems(result, opts) {
    const { questions, notes } = compareFollowUpLines(result, opts);
    const items = [];
    const spelling = questions.filter((q) => /Did you mean/i.test(q));
    const restQ = questions.filter((q) => !/Did you mean/i.test(q));
    if (spelling.length) items.push({ type: "question", text: spelling.join("\n") });
    for (const q of restQ) items.push({ type: "question", text: q });
    for (const n of notes) {
      if (/Want this comparison as Excel or PDF/i.test(n) || /Show quantity limits\?/i.test(n)) continue;
      if (/Continuing from structured facts only/i.test(n)) continue;
      if (/^The original request named\b/i.test(n)) continue;
      items.push({ type: "note", text: n });
    }
    return items;
  }

  function splitFollowUpItems(text) {
    const t = String(text || "").trim();
    if (!t) return [];
    const chunks = [];
    let buf = [];
    const flush = () => { if (buf.length) { chunks.push(buf.join("\n")); buf = []; } };
    t.split("\n").forEach((ln) => {
      const s = ln.trim();
      if (!s) { flush(); return; }
      if (/Want this comparison as Excel or PDF/i.test(s) || /Show quantity limits\?/i.test(s) || /Continuing from structured facts only/i.test(s)) return;
      if (/^The original request named\b/i.test(s)) return;
      if (/^No exact match for:/i.test(s) || /^Did you mean/i.test(s) || /^Confirm the doctor match/i.test(s) || /Which .+ is it\s*[?:]/i.test(s)) {
        flush();
        buf.push(s);
        return;
      }
      if (buf.length && (/^•/.test(s) || /^Reply /i.test(s))) { buf.push(s); return; }
      flush();
      chunks.push(s);
    });
    flush();
    const seen = {};
    return chunks.filter((c) => {
      const k = c.toLowerCase().slice(0, 80);
      if (seen[k]) return false;
      seen[k] = true;
      return true;
    }).map((c) => ({
      type: (/\?\s*$/.test(c) || /^No exact match/i.test(c) || /^Did you mean/i.test(c) || /^Confirm the doctor match/i.test(c) || /Which .+ is it\s*[?:]/i.test(c) || /want me to\??\s*$/i.test(c)) ? "question" : "note",
      text: c,
    }));
  }

  function followUpChatMessages(fu, time) {
    const mk = (text) => ({ role: "assistant", content: text, time: time, followUpOf: true });
    if (!fu) return [];
    if (typeof fu === "object" && Array.isArray(fu.items) && fu.items.length) {
      return fu.items.map((it) => mk(it.text || it));
    }
    const raw = typeof fu === "string" ? fu : (fu && fu.text);
    if (!raw || !String(raw).trim()) return [];
    const items = splitFollowUpItems(raw);
    return items.length ? items.map((it) => mk(it.text)) : [mk(String(raw).trim())];
  }

  /** The card's "Plans:" line: the grid's columns once it ran, else what she typed. */
  function comparePlansLine(result, typedPlans) {
    const r = result && typeof result === "object" ? result : {};
    if (Array.isArray(r.planLabels) && r.planLabels.length) return r.planLabels.join(", ");
    if (Array.isArray(r.planIds) && r.planIds.length) return r.planIds.join(", ");
    return (Array.isArray(typedPlans) ? typedPlans : []).join(", ");
  }

  function formatUpdatedAt(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "";
      return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    } catch (_) {
      return "";
    }
  }

  // ─── A new paste / PDF on a saved client (live bug, 2026-10-21) ───────────────────────────────────────
  // Her paste named one plan (her current H5420-014) and the loaded workup had 4: the card ran only H5420-014. The saved
  // plan set stays unless she says otherwise ("only …", "just …", "instead", "remove …").
  function pastePlanSet(typedPlans, currentPlans, workup, rawText) {
    const key = (x) => String(x || "").toUpperCase().slice(0, 9);
    const typed = (typedPlans || []).map((x) => String(x || "").toUpperCase()).filter(Boolean);
    const w = workup && typeof workup === "object" ? workup : {};
    const saved = ((w.planIds && w.planIds.length) ? w.planIds : (w.plans || []).map((p) => p && p.planId)).map((x) => String(x || "").toUpperCase()).filter(Boolean);
    const t = String(rawText || "");
    if (!saved.length) return typed;
    if (typed.length && /\b(?:only|just|instead|exclusively|replace\s+(?:the\s+)?plans|new\s+plans?|different\s+plans?)\b/i.test(t)) return typed;
    const removed = new Set();
    for (const m of t.matchAll(/\b(?:remove|drop|delete|without|exclude|take\s+out)\b([^.;\n]*)/gi)) for (const id of m[1].match(/\b[HR]\d{4}-\d{3}[A-Z]?\b/gi) || []) removed.add(key(id));
    const current = [...(currentPlans || []), ...(w.currentPlanIds || [])].map((x) => String(x || "").toUpperCase());
    const out = [];
    const push = (id) => { if (id && !removed.has(key(id)) && !out.some((x) => key(x) === key(id))) out.push(id); };
    current.filter((id) => typed.some((x) => key(x) === key(id)) || saved.some((x) => key(x) === key(id))).forEach(push);
    saved.forEach(push);
    typed.forEach(push);
    return out.slice(0, 6);
  }

  // A full new list ("Doctors: … Meds: …", her paste or a PDF import): it replaces the saved doctors and meds.
  function isFullClientList(text) {
    const t = String(text || "");
    if (t.indexOf(WORKUP_CONTEXT_PREFIX) === 0) return false;
    return /\b(?:doctors?|providers?)\s*:/i.test(t) && /\b(?:meds?|medications?|prescriptions?)\s*:/i.test(t);
  }

  // A complete new client ask in chat or on the card (labels optional): name, ZIP, 2+ doctors, plus meds or a plan.
  function isFullClientRequest(text) {
    const t = String(text || "");
    if (t.indexOf(WORKUP_CONTEXT_PREFIX) === 0) return false;
    if (isFullClientList(t)) return true;
    const zip = /\b3[0-4]\d{3}\b/.test(t);
    const named = /^\s*[A-Z][a-z]+(?:\s+(?:and|&)\s+[A-Z][a-z]+)?\s+[A-Z][A-Za-z'-]+/.test(t);
    // "Mr. Paredes, 33126, …" — a dotted title is the lead, not a missing first name.
    const titledLead = /^\s*(?:(?:mr|mrs|ms|miss)\.?\s+)+(?:and\s+(?:(?:mr|mrs|ms)\.?\s+)?)?[A-Z][A-Za-z'-]+/i.test(t);
    const docs = (t.match(/\b(?:dr|dra|doctor|doctora)\b\.?\s+[A-Za-z]/gi) || []).length >= 2
      || /\b(?:doctors?|providers?)\s*:/i.test(t);
    const extras = /\b(?:meds?|medications?|rx)\s*:/i.test(t) || /\b[HR]\d{4}-\d{1,3}/i.test(t)
      || /\bgiveback\b/i.test(t) || /\b(?:meds?|medications?)\b/i.test(t);
    return Boolean(zip && (named || titledLead) && docs && extras);
  }

  // The client's ZIP from her newest message that states one ("Ana Ruiz, 33196" / "ZIP 33196") — never a doctor's
  // or pharmacy's address ZIP, and never the older original request once she gave a new one.
  function newestClientZip(messages, textFn) {
    const toText = typeof textFn === "function" ? textFn : (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p && p.text) || "").join("\n") : "");
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i];
      if (!m || m.role !== "user") continue;
      const t = String(toText(m.content) || "");
      if (t.indexOf(WORKUP_CONTEXT_PREFIX) === 0) continue;
      const labeled = t.match(/\bzip(?:\s*code)?\s*:?\s*(\d{5})\b/i);
      if (labeled) return labeled[1];
      const lead = t.split("\n")[0].match(/^[^\d\n]{2,80}?[,;\s]\s*(\d{5})\b/);
      if (lead && !/\b(?:st|street|ave|avenue|hwy|blvd|rd|road|ste|suite|fl|florida)\b[^\d]*$/i.test(t.split("\n")[0].slice(0, lead.index + lead[0].length - 5))) return lead[1];
    }
    return "";
  }

  function zipStatedIn(text) {
    const t = String(text || "");
    const labeled = t.match(/\bzip(?:\s*code)?\s*:?\s*(\d{5})\b/i);
    if (labeled) return labeled[1];
    const lead = t.split("\n")[0].match(/^[^\d\n]{2,80}?[,;\s]\s*(\d{5})\b/);
    return (lead && lead[1]) || "";
  }

  // "ZIP 33196 (latest) — the original request said 33156" on the loaded-workup card.
  // The newest explicit user ZIP (latestQuery, then the saved zip) is what "latest" means — never an older saved value.
  function workupZipLine(workup) {
    const w = workup && typeof workup === "object" ? workup : {};
    const newest = zipStatedIn(w.latestQuery) || w.zip || "";
    if (!newest) return "";
    const county = gridCountyForZip(newest) || w.county || "";
    const orig = zipStatedIn(w.originalQuery);
    const was = orig && orig !== newest ? " — latest; the original request said " + orig : "";
    return "ZIP " + newest + (county ? " (" + county + ")" : "") + was;
  }

  /** Same person? First names must agree. "Maya Ortega" never matches "Jordan Hale" or a spouse lead. */
  function sameClientLead(savedName, lead) {
    const a = String(savedName || "").toLowerCase().replace(/[^a-z\s&]/g, " ").trim();
    const b = String(lead || "").toLowerCase().replace(/\bzip(?:\s*code)?\s*:?\s*\d{5}.*$/i, "").replace(/[^a-z\s&,]/g, " ").trim();
    if (!a || !b) return false;
    if (a === b) return true;
    if (b === a || b.startsWith(a + " ") || b.startsWith(a + ",") || b.startsWith(a + "\n")) return true;
    const first = (n) => n.split(/\s+/).filter((w) => w && !["mr", "mrs", "ms", "and", "the"].includes(w))[0] || "";
    const last = (n) => {
      const w = n.split(/\s+/).filter((x) => x && !["mr", "mrs", "ms", "and", "the"].includes(x));
      return w.length >= 2 ? w[w.length - 1] : "";
    };
    return first(a) && first(a) === first(b) && last(a) && last(a) === last(b);
  }

  // Drug cells are tier · cost only: an old saved meds table loses its "cost same across strengths" notes (Yahoska, 2026-10-17).
  function stripStrengthSameNote(text) {
    return String(text == null ? '' : text).replace(/\s*[·,;-]?\s*\(?cost (?:is )?(?:the )?same across (?:all )?strengths\)?/gi, '');
  }

  function csnpIndicesFromEligibility(el) {
    const src = el && typeof el === "object" ? el : {};
    const c = String(src.csnp || src.csnpStatus || "").toLowerCase();
    if (c === "none" || c === "no") return [0];
    if (c === "unsure" || /not sure/.test(c)) return [5];
    const conds = Array.isArray(src.conditions) ? src.conditions : [];
    const mapped = [];
    const seen = {};
    conds.forEach((raw) => {
      const s = String(raw || "").toLowerCase();
      const i = /diabet/.test(s) ? 1 : (/chf|heart/.test(s) ? 2 : (/copd|lung/.test(s) ? 3 : (s ? 4 : null)));
      if (i != null && !seen[i]) { seen[i] = true; mapped.push(i); }
    });
    if (mapped.length) return mapped;
    if (c === "confirmed" || c === "yes") return [4];
    if (/diabet/.test(c)) return [1];
    if (/chf|heart/.test(c)) return [2];
    if (/copd|lung/.test(c)) return [3];
    if (src.csnpIndex != null) return Array.isArray(src.csnpIndex) ? src.csnpIndex.slice() : [src.csnpIndex];
    return undefined;
  }

  function answersFromEligibility(workup) {
    const el = (workup && workup.eligibility && typeof workup.eligibility === "object") ? workup.eligibility : {};
    const med = String(el.medicaid || el.medicaidStatus || "").toLowerCase();
    const medicaid = med === "none" || med === "no" ? 0
      : med === "full" ? 1
        : med === "qmb" || /qmb/.test(med) ? 2
          : med === "slmb" || /slmb/.test(med) ? 3
            : med === "qi" || med === "msp" ? (med === "qi" ? 4 : 2)
              : (med === "unsure" || /not sure/.test(med) ? 5
                : (el.medicaidIndex != null ? el.medicaidIndex : undefined));
    const csnp = csnpIndicesFromEligibility(el);
    const names = Array.isArray(el.mustKeep) ? el.mustKeep : (typeof el.mustKeep === "string" && el.mustKeep ? el.mustKeep.split(/;|,/) : []);
    const docs = ((workup && workup.doctors) || []).map((d) => String((d && d.name) || d || "").toLowerCase());
    const mustPick = names.map((n) => docs.findIndex((d) => d && String(n).toLowerCase().trim() && d.indexOf(String(n).toLowerCase().trim()) >= 0)).filter((i) => i >= 0);
    const out = {};
    if (medicaid != null && medicaid !== "") out.medicaid = medicaid;
    if (csnp != null && csnp !== "") out.csnp = csnp;
    if (mustPick.length) out.mustPick = mustPick;
    else if (el.mustKeep === "none" || el.must === "none") out.must = "none";
    return out;
  }

  /**
   * Reopening a saved workup must restore tables, rankings, and eligibility answers.
   * A leftover local "questions" / "running" card never wins over a finished compareResult.
   */
  function restoreWorkspaceFromWorkup(workup, wsHere) {
    const answers = answersFromEligibility(workup);
    const cr = workup && workup.compareResult;
    const live = wsHere && (wsHere.stage === "running" || wsHere.stage === "starting")
      && wsHere.job && ["queued", "running", "starting"].indexOf(String(wsHere.job.status || "")) >= 0;
    if (live) return { preferSnapshot: false, ws: wsHere, answers: answers };
    if (cr && !stalePlansForResult(workup, cr).length) {
      return {
        preferSnapshot: true,
        ws: Object.assign({}, wsHere || {}, {
          stage: "done",
          result: cr,
          seen: true,
          answers: Object.assign({}, (wsHere && wsHere.answers) || {}, answers),
        }),
        answers: answers,
      };
    }
    return { preferSnapshot: false, ws: wsHere, answers: answers };
  }

  return {
    WORKUP_CONTEXT_PREFIX,
    NETWORK_IN,
    NETWORK_OUT,
    NETWORK_NOT_CONFIRMED,
    NETWORK_NEED_MORE,
    normalizeNetworkBucket,
    bucketToExportStatus,
    extractZip,
    extractCounty,
    gridCountyForZip,
    inferGridCountyFromHistory,
    extractContacts,
    extractNeeds,
    buildWorkupFromExport,
    workupToExportPayload,
    compactWorkupContext,
    isWorkupContextMessage,
    messagesForApi,
    compareCardTurnText,
    recoveredDoctorsNote,
    recoveredDoctorsRunAsk,
    isBareExportAsk,
    recheckReply,
    parkRecheckUpdate,
    workupListLabel,
    formatUpdatedAt,
    rehydratePlans,
    stalePlansForResult,
    stripStrengthSameNote,
    staleResultNote,
    originalQueryFor,
    firstUserQuery,
    originalQueryIsLong,
    compareFollowUpLines,
    compareFollowUpItems,
    splitFollowUpItems,
    followUpChatMessages,
    comparePlansLine,
    pastePlanSet,
    isFullClientList,
    isFullClientRequest,
    sameClientLead,
    newestClientZip,
    workupZipLine,
    csnpIndicesFromEligibility,
    answersFromEligibility,
    restoreWorkspaceFromWorkup,
  };
});
