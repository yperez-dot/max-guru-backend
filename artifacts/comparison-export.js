/**
 * Max client plan comparison export (Yahoska / Arias Lazo layout).
 * Works in the browser (window.MaxComparisonExport) and in Node tests.
 * Benefit dollars always come from plan objects — never from chat prose.
 */
(function (root, factory) {
  // Doctor names go through the one normalizer (artifacts/doctor-name.js; window.MaxDoctorName in the page).
  const DN = typeof module === "object" && module.exports ? require("./doctor-name.js") : root && root.MaxDoctorName;
  // Plan names go through artifacts/plan-name.js (window.MaxPlanName): no "**NEW 2027" grid tag on an export header.
  const PN = typeof module === "object" && module.exports ? require("./plan-name.js") : root && root.MaxPlanName;
  const api = factory(DN, PN);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.MaxComparisonExport = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (DN, PN) {
  "use strict";
  const cleanPlanName = PN && typeof PN.cleanPlanName === "function" ? PN.cleanPlanName : (s) => String(s == null ? "" : s);
  if (!DN) throw new Error("MaxDoctorName (doctor-name.js) must load before comparison-export.js");
  const { isOrganizationName, stripDegreeSuffix, formatDoctorExportName } = DN;
  const looksLikeOrganization = DN.looksLikeOrganizationDisplay;

  const PURPLE = "5B2C8B";
  const PURPLE_FONT = "FFFFFF";
  const GREEN = "1B7A3A";
  const RED = "9B1C3C";
  const YELLOW = "FFF2A8";
  const TITLE_COLOR = "2A1540";
  const LINK_BLUE = "0563C1";
  const SECTION_FILL = "F3EEF7";

  // Sample labels and order. Keys map to THEI #plan-data fields.
  const FIELD_ROWS = [
    ["Premium", "premium"],
    ["Part B Rebate", "partBGiveback"],
    ["Referrals Needed?", "referral"],
    ["MSP Levels", "mspLevels"],
    ["Max Out of Pocket", "moop"],
    ["Medical Deductible", "planDeductible"],
    ["Inpatient Hospital", "inpatientHospital"],
    ["Outpatient Hospital", "outpatientHospital"],
    ["PCP", "pcpCopay"],
    ["Specialist", "specialistCopay"],
    ["ER", "erCopay"],
    ["Urgent Care", "urgentCareCopay"],
    ["Advanced Imaging (MRI, CT, PET)", "advancedImaging"],
    ["Hearing Services", "hearing"],
    ["Dental", "dental"],
    ["Deep Cleaning", "dentalDeepCleaning"],
    ["Dentures", "dentalDentures"],
    ["Fillings", "dentalFillings"],
    ["Root Canals", "dentalRootCanals"],
    ["Extractions", "dentalExtractions"],
    ["Crowns", "dentalCrowns"],
    ["Bridges", "dentalBridges"],
    ["Implants", "dentalImplants"],
    ["Vision Allowance", "vision"],
    ["Ambulance", "ambulance"],
    ["Transportation", "transportation"],
    ["Companionship", "companionship"],
    ["Custodial Care", "custodialCare"],
    ["RX Deductible", "rxDeductible"],
    ["Tier 1", "tier1"],
    ["Tier 2", "tier2"],
    ["Tier 3", "tier3"],
    ["Tier 4", "tier4"],
    ["Tier 5", "tier5"],
    ["Tier 6", "tier6"],
    ["OTC", "otc"],
    ["Grocery Card", "groceryCardDetail"],
    ["Acupuncture", "acupuncture"],
    ["Fitness", "fitness"],
    ["Chiropractic", "chiropractic"],
    ["Other", "other"],
    ["SSBCI Chronic Conditions", "ssbciChronicConditions"],
  ];

  const HIGHLIGHT_KEYS = { hearing: true, otc: true };
  const SOB_EXTRA_AFTER = {
    inpatientHospital: [
      ["Skilled Nursing Facility (days 1–20)", "snfDays1to20"],
      ["Skilled Nursing Facility (days 21–100)", "snfDays21to100"],
    ],
    hearing: [["Hearing Aids", "hearingAids"]],
    advancedImaging: [
      ["DME", "dme"],
      ["DME", "dmeHospitalBed"],
    ],
  };
  const PLACED_SOB_EXPORT_KEYS = {
    snfDays1to20: true,
    snfDays21to100: true,
    dmeHospitalBed: true,
    hearingAids: true,
  };
  const GRID_TOPIC_RE =
    /\b(premium|part b(?:\s+(?:rebate|giveback|reduction))?|giveback|referrals?|msp levels?|moop|max out of pocket|out of pocket|inpatient hospital|outpatient hospital|pcp|primary care|specialist|emergency room|\ber\b|urgent care|advanced imaging|\bmri\b|\bct\b|\bpet\b|hearing services|hearing exam|dental|deep clean|denture|filling|root canal|extraction|crown|bridge|implant|vision|ambulance|transport(?:ation)?|companionship|custodial|rx deductible|tier\s*[1-6]|otc|grocery|food card|acupuncture|fitness|silver sneakers)\b/i;
  const KNOWN_OFF_GRID = [
    {
      benefits: ["skilled_nursing"],
      fieldKeys: ["snfDays1to20", "snfDays21to100"],
      re: /\b(snf|skilled nursing)\b/i,
      rows: [
        ["Skilled Nursing Facility (days 1–20)", "snfDays1to20"],
        ["Skilled Nursing Facility (days 21–100)", "snfDays21to100"],
      ],
    },
    {
      benefits: ["dme"],
      fieldKeys: ["dmeHospitalBed"],
      re: /\b(dme|hospital[-\s]?grade bed|hospital bed|durable medical)\b/i,
      rows: [["DME", "dmeHospitalBed"]],
    },
    {
      benefits: ["hearing_aids"],
      fieldKeys: ["hearingAids"],
      re: /\bhearing\s+aids?\b/i,
      rows: [["Hearing Aids", "hearingAids"]],
    },
    {
      benefits: ["chemotherapy"],
      fieldKeys: ["chemotherapy"],
      re: /\b(chemo(?:therapy)?|infusion therapy)\b/i,
      rows: [["Chemotherapy", "chemotherapy"]],
    },
    {
      benefits: ["home_health"],
      fieldKeys: ["homeHealth"],
      re: /\bhome health\b/i,
      rows: [["Home Health", "homeHealth"]],
    },
    {
      benefits: ["dialysis"],
      fieldKeys: ["dialysis"],
      re: /\bdialysis\b/i,
      rows: [["Dialysis", "dialysis"]],
    },
    {
      benefits: ["physical_therapy"],
      fieldKeys: ["physicalTherapy"],
      re: /\bphysical therapy\b/i,
      rows: [["Physical Therapy", "physicalTherapy"]],
    },
    {
      benefits: ["worldwide_emergency"],
      fieldKeys: ["worldwideEmergency"],
      re: /\b(worldwide emergency|foreign travel)\b/i,
      rows: [["Worldwide Emergency", "worldwideEmergency"]],
    },
    {
      benefits: ["post_discharge_meals"],
      fieldKeys: ["postDischargeMeals"],
      re: /\b(post[-\s]?discharge meals?|healthy meals?)\b/i,
      rows: [["Post-discharge Meals", "postDischargeMeals"]],
    },
  ];

  function slugBenefitKey(raw) {
    return String(raw || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 40);
  }

  function titleFromSlug(slug) {
    return String(slug || "")
      .split("_")
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  function askedOffGridBenefits(text) {
    const src = String(text || "");
    const benefits = [];
    const fieldKeys = [];
    const rows = [];
    const seen = {};
    const add = (item) => {
      (item.benefits || []).forEach((b) => {
        if (b && benefits.indexOf(b) < 0) benefits.push(b);
      });
      (item.fieldKeys || []).forEach((k) => {
        if (k && fieldKeys.indexOf(k) < 0) fieldKeys.push(k);
      });
      (item.rows || []).forEach((r) => {
        if (!r || !r[1] || seen[r[1]]) return;
        seen[r[1]] = true;
        rows.push(r);
      });
    };
    const NEG_BEFORE = /(?:don'?t|dont|do not|doesn'?t|does not|never|no|not|without|skip|leave out|remove|drop)\s+[^.!?\n,;]{0,40}$/i;
    KNOWN_OFF_GRID.forEach((item) => {
      // "dont add SNFs" / "no dialysis" turns the benefit off; only a non-negated mention counts.
      const re = new RegExp(item.re.source, item.re.flags.replace("g", "") + "g");
      let hit;
      let live = false;
      while ((hit = re.exec(src))) {
        const before = src.slice(Math.max(0, hit.index - 30), hit.index);
        const after = src.slice(hit.index + hit[0].length, hit.index + hit[0].length + 14);
        // "dont add SNFs", "left SNF out", "no dialysis", "SNF not needed" turn the benefit off.
        const negated = NEG_BEFORE.test(before) || /(?:left|leave|leaving|skip|skipped|drop|dropped|removed?)\s+(?:\w+\s+){0,2}$/i.test(before) || /^s?\s*(?:out\b|off\b|not needed|isn'?t needed)/i.test(after);
        if (!negated) { live = true; break; }
        if (hit[0] === "") re.lastIndex += 1;
      }
      if (live) add(item);
    });
    const genericRe =
      /\b(?:need|needs|what's|whats|what is|does (?:it|this|the plan) cover|cover(?:age|ed)?(?: for)?|copay(?: for)?|cost (?:of|for)|how much (?:is|for))\s+([a-z][a-z0-9\s\-\/]{2,50})/gi;
    let m;
    while ((m = genericRe.exec(src))) {
      // "i dont need those" / "no need for" / "without coverage" is a negation, not a benefit she asked for.
      if (/(?:don'?t|dont|do not|doesn'?t|does not|didn'?t|never|no|not|without|skip)\s+(?:really\s+|even\s+)?$/i.test(src.slice(Math.max(0, m.index - 24), m.index))) continue;
      const phrase = m[1].replace(/\s+/g, " ").trim().replace(/[?.!,;:]+$/, "").replace(/^(?:a|an|the|her|his|their|those|these|that|this|any|some|more|all)\s+/i, "");
      if (!phrase || GRID_TOPIC_RE.test(phrase)) continue;
      // "does she need a PPO?" / "cover the official October 1 SoB" are not benefits (they became "aPpo" rows).
      if (/\b(ppo|hmo|pos|sob|eoc|pdf|snp|medicaid|msp|official|october|january|document|summary|directory|understood|noted|okay|thanks|please|snfs?)\b/i.test(phrase)) continue;
      if (KNOWN_OFF_GRID.some((item) => item.re.test(phrase))) continue;
      if (/^(the|a|an|this|that|her|his|their|plan|plans|benefit|benefits|for|on)$/i.test(phrase)) continue;
      // "need the client's full name", "need the NPI", "need more info" — not a benefit.
      if (/\b(client|name|npi|doctor|doctors|info|information|answer|confirm|title|plan|plans|meds?)\b/i.test(phrase)) continue;
      const key = slugBenefitKey(phrase);
      if (!key || seen[key]) continue;
      add({
        benefits: [key],
        fieldKeys: [key],
        rows: [[titleFromSlug(key), key]],
      });
    }
    return {
      asked: fieldKeys.length > 0,
      benefits,
      fieldKeys,
      rows,
      query: rows.map((r) => r[0]).join(", "),
    };
  }

  function askedExportSobBenefits(text) {
    return askedOffGridBenefits(text).asked;
  }

  const ASKED_SOB_EXPORT_KEYS = ["snfDays1to20", "snfDays21to100", "dmeHospitalBed"];
  const EXPORT_SOB_BENEFITS = ["skilled_nursing", "dme"];

  function resolveAskedOffGrid(meta) {
    if (meta && meta.askedInfo && typeof meta.askedInfo === "object") return meta.askedInfo;
    return askedOffGridBenefits((meta && (meta.threadText || meta.text)) || "");
  }

  function isDualOrDsnpPlan(plan) {
    if (!plan) return false;
    const dual = plan.dualLevel || {};
    if (dual.full || dual.partial) return true;
    const type = String(plan.type || "")
      .replace(/\s+/g, "")
      .toUpperCase();
    if (type === "DSNP" || type === "D-SNP" || type === "DUAL" || type.indexOf("DSNP") >= 0) {
      return true;
    }
    const blob = [plan.type, plan.planName, plan.carrier].join(" ");
    return /\bD[\s-]?SNP\b|\bDSNP\b|\bdual\b/i.test(blob);
  }

  function comparisonIncludesDual(plans) {
    return (plans || []).some(isDualOrDsnpPlan);
  }
  const NETWORK_IN = "In network";
  const NETWORK_OUT = "Not in network (not listed)";
  const NETWORK_NOT_CONFIRMED = "Not confirmed";
  // Ran out of time: not an answer, and never a blank cell (Yahoska, 2026-10-20).
  const NETWORK_TIMED_OUT = "Timed out — re-check";
  const NETWORK_NEED_MORE = "Need more info";
  const GENERIC_ONLY_NOTE = "*Brand not covered — these three plans cover the generic only.";
  // Names only — never invent a generic tier from this map.
  const BRAND_TO_GENERIC = {
    lipitor: "Atorvastatin",
    benicar: "Olmesartan",
    crestor: "Rosuvastatin",
    zocor: "Simvastatin",
    pravachol: "Pravastatin",
    nexium: "Esomeprazole",
    prilosec: "Omeprazole",
    protonix: "Pantoprazole",
    plavix: "Clopidogrel",
    norvasc: "Amlodipine",
    cozaar: "Losartan",
    diovan: "Valsartan",
    lyrica: "Pregabalin",
    farxiga: "Dapagliflozin",
    xanax: "Alprazolam",
    klonopin: "Clonazepam",
    ativan: "Lorazepam",
    valium: "Diazepam",
    synthroid: "Levothyroxine",
    wellbutrin: "Bupropion",
    elavil: "Amitriptyline",
    zoloft: "Sertraline",
    lexapro: "Escitalopram",
    neurontin: "Gabapentin",
    lotrel: "Amlodipine/Benazepril",
  };
  const MUSKAT_PLAN_IDS = ["H1036-054C", "H4140-023", "H5420-014"];
  const CMS_PLAN_ID_RE = /\b[HR]\d{3,4}[\s-]?\d{2,4}[A-Z]?(?:\s*\/\s*-?\d{2,4})?\b/gi;
  const CMS_PLAN_ID_RE_ONE = /\b[HR]\d{4}-\d{2,3}/i;
  const PREFERRED_COLUMN_IDS = ["H1036-054C", "H4140-023", "H5420-001", "H5420-014"];
  const DOCTORS_PBP_2027 = { "H4140-001": "H4140-022", "H4140-012": "H4140-023" };
  const CARRIER_AS_DRUG = /^(doctors?|uhc|united|unitedhealthcare|humana|careplus|care\s*plus|devoted|wellcare|well\s*care|aetna|simply|solis|healthsun|health\s*sun|healthspring|health\s*spring|medicaremax|medicare\s*max|preferred|cigna|anthem|elevance|floridablue|florida\s*blue|goldkidney|gold\s*kidney|gold\s*plus|drselect|drmax)$/i;

  const CLIENT_NAME_BLOCK = /^(miami|dade|broward|florida|medicare|humana|united|uhc|careplus|devoted|wellcare|aetna|simply|solis|healthsun|healthspring|doctors?|client|clients|export|excel|compare|comparison|plan|plans|dual|complete|preferred|summary|benefits|thei|max|pdf|sheet|name|household|both|network|zip|county|in|on|at|is|are|the|and|or|for|with|from|this|that)$/i;

  // Placeholder text from Max's own replies ('Reply like "X = Dr. Full Name"') — never a doctor row.
  const DOCTOR_TEMPLATE_RE = /^(?:dr\.?\s+|doctor\s+)?(?:(?:the\s+)?(?:full|first|last|doctor'?s?|provider'?s?)\s+name(?:\s+(?:here|last\s+name))?|first\s+last|name|full\s+name\s+here|john\s+doe|jane\s+doe)$/i;

  // Words an agent types in a reply ("both", "yes", "same") — never a medication row.
  const NON_DRUG_WORDS = new Set(
    "both all none no nope yes yeah yep ok okay sure same correct right wrong those these them they it this that either neither each other others another any meds med medication medications drug drugs rx generic brand unknown na idk she he her his their unchanged covered".split(" ")
  );

  function isChatPromptDrugName(name) {
    const s = String(name || "");
    return /[❓❔]|did you mean|check name|not a drug name|check spelling|name not confirmed|auto-corrected, verify|\(from '|^confirm$/i.test(s);
  }

  function isNonDrugName(name) {
    if (isChatPromptDrugName(name)) return true;
    const words = String(name || "")
      .toLowerCase()
      .replace(/\*+$/, "")
      .replace(/[^a-z0-9/\s-]+/g, " ")
      .split(/[\s/]+/)
      .filter(Boolean);
    if (!words.length) return true;
    return words.every((w) => NON_DRUG_WORDS.has(w));
  }

  // Salt / dosage-form / packaging words: "Amlodipine Besy-Benazepril HCL" and
  // "Amlodipine/Benazepril" are one drug; "Levothyroxine Sodium" is "Levothyroxine".
  const DRUG_SALT_WORDS = new Set(
    "besy besylate hcl hydrochloride hcl. hbr hydrobromide sodium na potassium calcium magnesium maleate mesylate succinate tartrate fumarate citrate sulfate acetate bromide phosphate hyclate monohydrate dihydrate trihydrate anhydrous dipropionate propionate valerate oral tablet tablets tab tabs capsule capsules cap caps caplet caplets chewable solution suspension pen injector injection auto autoinjector sureclick prefilled syringe generic mg mcg ml g unit units iu lotion lot cream ointment gel diprop dipr topical product nasal spray susp".split(" ")
  );
  const INGREDIENT_ALIASES = { hctz: "hydrochlorothiazide", hct: "hydrochlorothiazide", farxiga: "dapagliflozin" };

  /** Active-ingredient list for dedupe/matching ("Amlodipine Besy-Benazepril HCL 10-40mg" → ["amlodipine","benazepril"]). */
  function drugIngredients(name) {
    let s = String(name || "")
      .toLowerCase()
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\((?:generic|brand)\)/g, " ")
      .replace(/\(([^)]+)\)/g, " $1 ")
      .replace(/\*+/g, " ")
      .replace(/\b\d+(?:\.\d+)?(?:\s*[-\/]\s*\d+(?:\.\d+)?)*\s*(?:mg|mcg|µg|ug|g|ml|iu|units?|%)?(?:\s*\/\s*(?:ml|act|actuation|hr|h))?\b/g, " ");
    const parts = s.split(/\s*(?:\/|\+|-|&|,|\band\b|\bwith\b|\bw\/)\s*/);
    const out = [];
    parts.forEach((part) => {
      const words = part
        .replace(/[^a-z\s]+/g, " ")
        .split(/\s+/)
        .map((w) => INGREDIENT_ALIASES[w] || w)
        .filter((w) => w && w.length > 1 && w !== "and" && w !== "with" && !DRUG_SALT_WORDS.has(w));
      if (!words.length) return;
      const unique = [];
      words.forEach((w) => { if (unique.indexOf(w) < 0) unique.push(w); });
      if (unique.indexOf("hydrochlorothiazide") >= 0 && unique.length > 1) {
        unique.forEach((w) => { if (out.indexOf(w) < 0) out.push(w); });
        return;
      }
      const ing = unique.join(" ");
      if (out.indexOf(ing) < 0) out.push(ing);
    });
    return out;
  }

  function nameHasTypedStrength(n) {
    const s = String(n || "");
    return /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|g|ml|%|units?)\b/i.test(s)
      || /\b\d+(?:\.\d+)?\s*[\/-]\s*\d+(?:\.\d+)?/i.test(s);
  }

  /** Dedupe key for a medication row: ingredients + form + strength. Never first-token only. */
  function drugIdentityKey(name) {
    const ings = drugIngredients(name);
    const n = String(name || "").toLowerCase();
    const form = (n.match(/\b(gel|ointment|cream|lotion|patch|transdermal|solution|injection|spray)\b/) || [])[1] || "";
    const ing = ings.length ? ings.slice().sort().join("+") : n.replace(/[^a-z0-9]+/g, "");
    return [ing, form].filter(Boolean).join("|");
  }

  const AGENT_MED_SPELLINGS = { diatalezen: "diltiazem", troujeo: "toujeo" };
  function agentMedHead(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)[0] || "";
  }
  function sameAgentMedSpelling(a, b) {
    const ha = agentMedHead(a);
    const hb = agentMedHead(b);
    if (!ha || !hb || ha === hb) return false;
    if (AGENT_MED_SPELLINGS[ha] === hb || AGENT_MED_SPELLINGS[hb] === ha) return true;
    if (AGENT_MED_SPELLINGS[ha] && String(b || "").toLowerCase().indexOf(AGENT_MED_SPELLINGS[ha]) >= 0) return true;
    if (AGENT_MED_SPELLINGS[hb] && String(a || "").toLowerCase().indexOf(AGENT_MED_SPELLINGS[hb]) >= 0) return true;
    return false;
  }

  /** One row per requested med: combo variants and "did you mean" fragments collapse. */
  function foldExportDrugs(drugs) {
    const list = (drugs || []).filter((d) => d && !isChatPromptDrugName(d && d.name));
    const ingsOf = (d) => drugIngredients(d.name);
    const keepLotion = (n) => /\blot(?:ion)?\b/i.test(String(n || ""));
    const out = [];
    list.forEach((d) => {
      const ings = ingsOf(d);
      const hit = out.find((x) => {
        if (sameAgentMedSpelling(x.name, d.name)) return true;
        const o = ingsOf(x);
        const firstTokName = (n) => String(n || "").toLowerCase().replace(/[^a-z\s]/g, " ").trim().split(/\s+/)[0] || "";
        const fa = firstTokName(x.name); const fb = firstTokName(d.name);
        if (fa.length >= 4 && fb.length >= 4 && Math.abs(fa.length - fb.length) <= 2) {
          let dist = 0;
          const aa = fa.length >= fb.length ? fa : fb; const bb = fa.length >= fb.length ? fb : fa;
          if (aa.startsWith(bb) || bb.startsWith(aa)) dist = Math.abs(aa.length - bb.length);
          else {
            const m = [];
            for (let i = 0; i <= aa.length; i += 1) m[i] = [i];
            for (let j = 0; j <= bb.length; j += 1) m[0][j] = j;
            for (let i = 1; i <= aa.length; i += 1) for (let j = 1; j <= bb.length; j += 1) m[i][j] = Math.min(m[i-1][j]+1, m[i][j-1]+1, m[i-1][j-1] + (aa[i-1] === bb[j-1] ? 0 : 1));
            dist = m[aa.length][bb.length];
          }
          if (dist === 1) {
            const formOf = (n) => (String(n || "").toLowerCase().match(/\b(gel|ointment|cream|lotion|patch|transdermal|solution|injection|spray)\b/) || [])[1] || "";
            const fx = formOf(x.name); const fd = formOf(d.name);
            if (fx && fd && fx !== fd) return false;
            return true;
          }
        }
        if (!o.length || !ings.length) {
          const core = (n) => String(n || "").toLowerCase().replace(/[^a-z]/g, "");
          const a = core(x.name); const b = core(d.name);
          if (a && b && (a === b || a.indexOf(b) === 0 || b.indexOf(a) === 0 || a.indexOf(b) >= 0 || b.indexOf(a) >= 0) && Math.min(a.length, b.length) >= 4) return true;
          return drugIdentityKey(x.name) === drugIdentityKey(d.name);
        }
        if (o.slice().sort().join("+") === ings.slice().sort().join("+")) return true;
        if (o.length >= 2 && ings.length === 1 && o.indexOf(ings[0]) >= 0) return true;
        if (ings.length >= 2 && o.length === 1 && ings.indexOf(o[0]) >= 0) return true;
        return false;
      });
      if (!hit) { out.push(d); return; }
      const dStr = nameHasTypedStrength(d.name);
      const hitStr = nameHasTypedStrength(hit.name);
      if (dStr && !hitStr) {
        // Incoming row has the entered strength; the existing one is name-only. Keep the
        // strength name and its cells — never copy name-only T1 $0 onto 160-12.5.
        hit.name = d.name;
        hit.byPlanId = Object.assign({}, d.byPlanId || {});
        if (d.screen) hit.screen = d.screen;
        return;
      }
      if (hitStr && !dStr) {
        return;
      }
      if (ings.length > ingsOf(hit).length || (keepLotion(d.name) && !keepLotion(hit.name))) hit.name = d.name;
      else hit.name = preferredDrugName(hit.name, d.name);
      Object.keys(d.byPlanId || {}).forEach((id) => mergeDrugPlanStatus(hit.byPlanId || (hit.byPlanId = {}), id, d.byPlanId[id], null));
      if (d.screen) hit.screen = Object.assign({}, hit.screen || {}, d.screen);
    });
    const firstTok = (name) => drugIdentityKey(name);
    const levTok = (a, b) => {
      const x = String(a || "");
      const y = String(b || "");
      let row = Array.from({ length: y.length + 1 }, (_, j) => j);
      for (let i = 1; i <= x.length; i += 1) {
        const cur = [i];
        for (let j = 1; j <= y.length; j += 1) cur[j] = Math.min(row[j] + 1, cur[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
        row = cur;
      }
      return row[y.length];
    };
    const verifiedDrug = (d) => Object.values((d && d.byPlanId) || {}).some((v) => v && (v.verified || v.coverage === "not_covered"));
    const collapsed = [];
    out.forEach((d) => {
      const tok = firstTok(d.name);
      const hit = collapsed.find((x) => {
        if (sameAgentMedSpelling(x.name, d.name)) return true;
        const t = firstTok(x.name);
        if (!t || !tok) return false;
        if (t === tok) return true;
        if (tok.length >= 5 && t.length >= 5 && Math.abs(tok.length - t.length) <= 2 && levTok(tok, t) <= 1) return true;
        return false;
      });
      if (!hit) { collapsed.push(d); return; }
      const dOk = verifiedDrug(d);
      const hOk = verifiedDrug(hit);
      if (dOk && !hOk) {
        hit.name = d.name;
        Object.keys(d.byPlanId || {}).forEach((id) => mergeDrugPlanStatus(hit.byPlanId || (hit.byPlanId = {}), id, d.byPlanId[id], null));
        if (d.screen) hit.screen = Object.assign({}, hit.screen || {}, d.screen);
      } else if (!dOk && hOk) {
        return;
      } else {
        hit.name = preferredDrugName(hit.name, d.name);
        Object.keys(d.byPlanId || {}).forEach((id) => mergeDrugPlanStatus(hit.byPlanId || (hit.byPlanId = {}), id, d.byPlanId[id], null));
        if (d.screen) hit.screen = Object.assign({}, hit.screen || {}, d.screen);
      }
    });
    return collapsed;
  }

  /** Cleaner display between two aliases of one drug: no salt abbreviations, then shorter. */
  function preferredDrugName(a, b) {
    const noisy = (n) => {
      const words = String(n || "").toLowerCase().replace(/[^a-z\s]+/g, " ").split(/\s+/).filter(Boolean);
      return words.filter((w) => DRUG_SALT_WORDS.has(w)).length;
    };
    const keepMark = (n) => /\*$|\(generic\)/i.test(String(n || ""));
    if (AGENT_MED_SPELLINGS[agentMedHead(a)] && !AGENT_MED_SPELLINGS[agentMedHead(b)]) return b;
    if (AGENT_MED_SPELLINGS[agentMedHead(b)] && !AGENT_MED_SPELLINGS[agentMedHead(a)]) return a;
    if (keepMark(a) !== keepMark(b)) return keepMark(a) ? a : b;
    const na = noisy(a);
    const nb = noisy(b);
    if (na !== nb) return na < nb ? a : b;
    return a || b;
  }

  function escapeRe(s) {
    return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function safeExportPlanId(id) {
    return String(id || "")
      .replace(/\s+/g, "")
      .replace(/[\\/?%*:|"<>]/g, "-");
  }

  // Dedupe KEY only (never shown to the client). Collapses the known copy shapes of one
  // contract-PBP: H1036-054C-000-2027, H4140-023-000, H5420-001/0028. Anything else keeps its
  // THEI form (H5471-077-00, H5420-003 FL-0029) so distinct IDs never merge and never get mangled.
  const CONTRACT_PBP_COPY_RE = /^([HR]\d{3,4}-\d{2,4}[A-Z]?)(?:-000(?:-20\d{2})?|-20\d{2}|\/\d{2,4})?$/;
  // Same plan, two spellings in the catalog / threads.
  const CONTRACT_PBP_SAME_PLAN = { "H1036-054": "H1036-054C", "H4140-012": "H4140-023" };

  function compactContractPbp(raw) {
    const s = String(raw || "").toUpperCase().replace(/\s+/g, "");
    if (!s) return "";
    const m = s.match(CONTRACT_PBP_COPY_RE);
    const key = m ? m[1] : s.split("/")[0].replace(/-000$/i, "");
    return CONTRACT_PBP_SAME_PLAN[key] || key;
  }

  function displayContractPbp(plan) {
    let id = String((plan && (plan.planId || plan.id)) || "").replace(/\s+/g, "");
    id = id.replace(/-000-20\d{2}$/i, "").replace(/-000$/i, "").replace(/\/000$/i, "");
    return id;
  }

  function formatPlanMarketingName(plan) {
    if (!plan) return "";
    const rawId = String(plan.planId || plan.id || "").replace(/\s+/g, "");
    const dispId = displayContractPbp(plan);
    const stripIds = (s) => {
      let out = String(s || "");
      if (rawId) out = out.replace(new RegExp(escapeRe(rawId), "ig"), " ");
      if (dispId && dispId !== rawId) out = out.replace(new RegExp(escapeRe(dispId), "ig"), " ");
      return out.replace(/\s+/g, " ").trim();
    };
    let name = stripIds(cleanPlanName(plan.planName));
    let carrier = stripIds(plan.carrier);
    if (!name) name = carrier;
    else if (carrier) {
      const n = name.toLowerCase();
      const c = carrier.toLowerCase();
      if (c === n) {
        /* already the same */
      } else if (n.startsWith(c) || c.includes(n)) {
        if (c.length > n.length && c.includes(n)) name = carrier;
      } else if (!c.startsWith(n) && !n.includes(c)) {
        name = (carrier + " " + name).replace(/\s+/g, " ").trim();
      }
    }
    return String(name || "").replace(/\s+/g, " ").trim();
  }

  function formatPlanColumnHeader(plan) {
    const name = formatPlanMarketingName(plan);
    const id = displayContractPbp(plan);
    return id ? name + "\n" + id : name;
  }

  function isBlankish(v) {
    if (v === undefined || v === null) return true;
    const s = String(v).trim();
    return s === "" || /^["'\s*]+$/.test(s);
  }

  function normalizeGapToken(s) {
    const t = String(s).trim();
    if (/^not\s*listed$/i.test(t)) return "Not listed";
    if (/^n\/a$/i.test(t)) return "N/A";
    if (/^sob\s*pending$/i.test(t)) return "SOB pending";
    if (/^eoc\s*pending$/i.test(t)) return "EOC pending";
    return t;
  }

  function sobFieldValue(plan, sobBenefits, key) {
    const id = displayContractPbp(plan) || String((plan && (plan.planId || plan.id)) || "");
    const map = sobBenefits && typeof sobBenefits === "object" ? sobBenefits : {};
    const aliases = [id, plan && plan.planId, plan && plan.id].filter(Boolean);
    let hit = null;
    aliases.forEach((alias) => {
      if (hit) return;
      const row = map[alias] || map[String(alias).toUpperCase()];
      if (row && row[key]) hit = row[key];
    });
    if (hit && typeof hit === "object") return usableSobCell(hit.value);
    if (typeof hit === "string") return usableSobCell(hit);
    if (plan && plan[key]) return usableSobCell(plan[key]);
    return null;
  }

  // PDF text scraped mid-sentence ("scription hearing aid…", "cal DME (e.g., …", bullets,
  // trailing ellipsis) must not print on a client sheet — show Unverified instead.
  function looksLikePdfFragment(s) {
    if (/[•]|\u2026$|\.\.\.$/.test(s)) return true;
    if (/^[a-z]/.test(s) && !/^(no|yes|up to|not|covered|included|days?)\b/.test(s)) return true;
    if (/\be\.g\.,|\(e\.g\./i.test(s)) return true;
    if ((s.match(/ · /g) || []).length >= 3) return true;
    return false;
  }

  function usableSobCell(raw) {
    if (raw == null) return null;
    const s = String(raw).replace(/\s+/g, " ").trim();
    if (!s || /^(not listed|n\/a|unverified|pending)$/i.test(s)) return null;
    if (looksLikePdfFragment(s)) return null;
    return s;
  }

  function anySobField(plans, sobBenefits, key) {
    return (plans || []).some((p) => Boolean(sobFieldValue(p, sobBenefits, key)));
  }

  function mergeSobBenefitMaps(base, incoming) {
    const out = Object.assign({}, base && typeof base === "object" ? base : {});
    if (!incoming || typeof incoming !== "object") return out;
    Object.keys(incoming).forEach((id) => {
      const row = incoming[id] && incoming[id].fields ? incoming[id].fields : incoming[id];
      if (!row || typeof row !== "object") return;
      out[id] = Object.assign({}, out[id] || {}, row);
    });
    return out;
  }

  function plansNeedingExportSob(plans, sobBenefits, fieldKeys) {
    const keys = fieldKeys && fieldKeys.length ? fieldKeys : ASKED_SOB_EXPORT_KEYS;
    return (plans || []).filter((p) => keys.some((key) => !sobFieldValue(p, sobBenefits, key)));
  }

  // When she asked for an off-grid benefit and chat never stored lookup_sob_benefit,
  // export looks those rows up itself from each plan's sobUrl (then EOC). Never invent dollars.
  // If she did not ask, do not fetch and do not add the rows. Grid rows stay as they are.
  async function fillExportSobBenefits(plans, sobBenefits, lookupFn, meta) {
    const askedInfo = resolveAskedOffGrid(meta);
    const asked =
      meta && meta.asked != null ? Boolean(meta.asked) : askedInfo.asked;
    const merged = mergeSobBenefitMaps({}, sobBenefits);
    if (!asked) return merged;
    const fieldKeys = (meta && meta.fieldKeys) || askedInfo.fieldKeys;
    const benefits = (meta && meta.benefits) || askedInfo.benefits;
    const query = (meta && meta.query) || askedInfo.query;
    const need = plansNeedingExportSob(plans, merged, fieldKeys);
    if (!need.length || typeof lookupFn !== "function") return merged;
    const planIds = need
      .map((p) => displayContractPbp(p) || (p && (p.planId || p.id)) || "")
      .map((id) => String(id).trim())
      .filter(Boolean);
    let incoming = {};
    try {
      const result = await lookupFn({
        planIds,
        plans: need,
        benefits: benefits && benefits.length ? benefits.slice() : EXPORT_SOB_BENEFITS.slice(),
        query: query || "asked off-grid benefits",
      });
      incoming = (result && (result.sobBenefits || result.byPlanId || result)) || {};
    } catch (_) {
      incoming = {};
    }
    return mergeSobBenefitMaps(merged, incoming);
  }

  // Doctors DrSelect etc. store dental procedure rows as bare COUNTS of covered services
  // (Fillings 2, Root Canals 1, Extractions 4) with no unit. They are not dollars.
  const DENTAL_COUNT_KEYS = {
    dentalDeepCleaning: true,
    dentalDentures: true,
    dentalFillings: true,
    dentalRootCanals: true,
    dentalExtractions: true,
    dentalCrowns: true,
    dentalBridges: true,
    dentalImplants: true,
  };

  function formatBenefitValue(v, key) {
    if (isBlankish(v)) return "Not listed";
    if (DENTAL_COUNT_KEYS[key] && (typeof v === "number" || /^\d+$/.test(String(v).trim()))) {
      const n = Number(v);
      return n > 0 ? n + " covered" : "Not covered";
    }
    if (key === "partBGiveback" && typeof v === "number") {
      return v === 0 ? "$0" : "$" + v;
    }
    if (typeof v === "number") {
      if (v > 0 && v < 1) return Math.round(v * 1000) / 10 + "%";
      return "$" + v;
    }
    if (Array.isArray(v)) return v.length ? v.join("; ") : "Not listed";
    return normalizeGapToken(v);
  }

  function formatSobCell(plan) {
    const url = plan && plan.sobUrl ? String(plan.sobUrl).trim() : "";
    if (url) return { text: "Summary of Benefits", url };
    return { text: "SOB pending" };
  }

  function formatEocCell(plan) {
    const url = plan && plan.eocUrl ? String(plan.eocUrl).trim() : "";
    if (url) return { text: "Evidence of Coverage", url };
    return { text: "EOC pending" };
  }

  function looksLikePersonName(name) {
    const parts = String(name || "").trim().split(/\s+/);
    if (parts.length < 2 || parts.length > 4) return false;
    if (/\d/.test(name)) return false;
    return parts.every((p) => {
      if (CLIENT_NAME_BLOCK.test(p)) return false;
      return /^(?:[A-Z][A-Za-z.'-]+|de|del|la|le|da|van|von)$/i.test(p);
    });
  }

  function looksLikeLabeledClientName(name) {
    const cleaned = String(name || "").replace(/[.,;:!?]+$/, "").replace(/\s+/g, " ").trim();
    if (!cleaned || /\d/.test(cleaned)) return "";
    const parts = cleaned.split(/\s+/);
    if (!parts.length || parts.length > 4) return "";
    if (parts.some((p) => CLIENT_NAME_BLOCK.test(p))) return "";
    if (parts.length === 1) {
      return /^[A-Za-z][A-Za-z'.-]{1,40}$/.test(parts[0]) && parts[0].length >= 2 ? cleaned : "";
    }
    return looksLikePersonName(cleaned) ? cleaned : "";
  }

  // Names that belong to doctors in the text: "Dr. X", the "Doctors:" list, and lines that carry a
  // specialty / NPI ("Cheryl L Case-Diaz (PCP)"). A client name is never one of them
  // (Maura's workup was saved as "Cheryl Case" — 2026-10-07).
  const DOCTOR_LINE_RE = /\b(?:pcp|primary\s+care|cardiolog\w*|dermatolog\w*|neurolog\w*|ophthalmolog\w*|gyn\w*|ob\/?gyn|oncolog\w*|urolog\w*|orthop\w*|gastro\w*|endocrin\w*|rheumat\w*|pulmon\w*|nephrolog\w*|podiatr\w*|psychiatr\w*|specialist|npi|m\.?d\.?|d\.?o\.?|aprn|arnp|np)\b/i;
  function doctorNamesIn(text) {
    const out = [];
    const t = String(text || "");
    for (const m of t.matchAll(/\bDr\.?\s+([A-Z][A-Za-z'.-]+(?:\s+[A-Z][A-Za-z'.-]+){0,3})/g)) out.push(m[1]);
    for (const m of t.matchAll(/\b(?:doctors?|drs?|providers?)\s*:\s*([^\n]+)/gi)) {
      m[1].split(/[,;]|\band\b/).forEach((x) => out.push(x));
    }
    t.split(/\n/).forEach((line) => { if (DOCTOR_LINE_RE.test(line)) out.push(line); });
    return out.map((x) => String(x).toLowerCase());
  }
  function isDoctorName(candidate, doctorNames) {
    const words = String(candidate || "").toLowerCase().split(/[\s-]+/).filter((w) => w.length > 1);
    if (!words.length) return false;
    return doctorNames.some((d) => {
      const dw = d.split(/[^a-z']+/);
      return words.every((w) => dw.includes(w));
    });
  }

  function extractClientName(text) {
    if (!text) return "";
    const doctorNames = doctorNamesIn(text);
    // Do not use the /i flag: it makes [A-Z] match lowercase and grabs "for both plans".
    const name = "([A-Z][a-zA-Z'-]+(?:\\s+[A-Z][a-zA-Z'-]+){1,3})";
    const patterns = [
      new RegExp("\\b[Cc]lient(?:\\s+[Nn]ame)?\\s*[:=]\\s*" + name, "g"),
      new RegExp("\\b[Cc]lient(?:\\s+[Nn]ame)?\\s+is\\s+" + name, "g"),
      new RegExp("\\bfor\\s+" + name + "(?:\\s+in\\b|\\s*[,.]|\\s*$)", "g"),
    ];
    let found = "";
    for (const re of patterns) {
      let m;
      while ((m = re.exec(text))) {
        const candidate = m[1].replace(/\s+/g, " ").trim();
        if (looksLikePersonName(candidate) && !isDoctorName(candidate, doctorNames)) found = candidate;
      }
    }
    // Labeled household / last name — colon or "is", including Client's / Clients.
    // e.g. Client: Muskat · Client name is Muskat · Clients name is Muskat · Household: Muskat
    const labeled = /\b(?:client(?:'s|s)?(?:[ \t]+name)?|household(?:[ \t]+name)?)\s*(?:[:=]|is)\s*([A-Za-z][A-Za-z'.-]{1,40}(?:[ \t]+[A-Za-z][A-Za-z'.-]{1,40}){0,3})/gi;
    let m;
    while ((m = labeled.exec(text))) {
      const candidate = looksLikeLabeledClientName(m[1]);
      if (candidate) found = candidate;
    }
    // Ask that opens with the household: "Maria & Gaspar Padron, ZIP 33332 …" / "Gaspar and Maria Padron: …"
    if (!found) {
      // The surname ends at a real delimiter — "Case-Diaz" is never cut to "Case" at its hyphen.
      const lead = String(text).match(/(?:^|\n)\s*([A-Z][a-z]+(?:\s*(?:&|and|y)\s*[A-Z][a-z]+)?\s+[A-Z][A-Za-z'-]*[A-Za-z])\s*(?:[,:.]|\s-\s)/);
      // "Add Dr. Mario del Cid, …" is an instruction naming a doctor, not a client (Martha Muraglia, 2026-10-20: the
      // Excel title read "Add Dr").
      if (lead && !/\b(Medicare|Humana|Aetna|Devoted|Compare|Current|Plan|Doctors?|Meds?|Drs?|Dras?|Doc|Doctora?|Add|Remove|Drop|Delete|Check|Please|Pls|Run|Rerun|Update|Change|Swap|Use|Replace|Also|Show|Export|Include)\b/.test(lead[1]) && !isDoctorName(lead[1], doctorNames)) {
        found = lead[1].replace(/\s+/g, " ").trim();
      }
    }
    return found;
  }

  function looksLikeTerminatingPlanName(value) {
    const v = String(value || "").replace(/\s+/g, " ").trim();
    if (v.length < 3 || v.length > 80) return false;
    if (/^(row|rows|unless|never|do not|don't|omit)\b/i.test(v)) return false;
    if (/\b(msp(\s+levels?)?|not dual|no msp|unless she|do not|don't|never become|hmo,\s*not dual)\b/i.test(v)) return false;
    if (/\bis\s+hmo\b/i.test(v)) return false;
    if (/\b(plan\s+terminating|terminating\s+row)\b/i.test(v)) return false;
    return /[A-Za-z]/.test(v);
  }

  function isInstructionalTerminatingChunk(chunk) {
    const t = String(chunk || "").replace(/\s+/g, " ").trim();
    if (!t) return true;
    if (/\b(do\s+not|don't|never|omit|unless)\b/i.test(t) && /\b(plan\s+terminat|terminating\s+plan|current\s+plan)/i.test(t)) {
      return true;
    }
    if (/\b(msp(\s+levels?)?|not dual|no msp)\b/i.test(t) && !/\bplan\s+terminating\s*[:\-–]\s*[A-Za-z]/i.test(t)) {
      return true;
    }
    return false;
  }

  function hasExplicitTerminatingLanguage(text) {
    const chunks = String(text || "").split(/(?<=[.!?])\s+|\n+/);
    for (const chunk of chunks) {
      if (isInstructionalTerminatingChunk(chunk)) continue;
      const t = chunk.replace(/\s+/g, " ").trim();
      if (/\bcurrent\s+plan\s+(?:is\s+)?(?:terminat|ending)\b/i.test(t)) return true;
      if (/\b(?:her|his|their)\s+(?:current\s+)?plan\s+is\s+(?:terminat|ending)\b/i.test(t)) return true;
      if (/(?:^|[^\w])plan\s+terminating\s*[:\-–]\s*\S/i.test(t)) return true;
      if (/\bterminating\s+plan\s*(?:is\s*)?[:\-–]\s*\S/i.test(t)) return true;
      // "Current plan H5420-014 terminating 2027"
      if (/\bcurrent\s+plan\s+[HR]\d{4}-\d{3}[A-Z]?\b[^.\n]{0,20}?\b(?:terminat|ending)/i.test(t)) return true;
    }
    return false;
  }

  function sanitizeTerminatingPlan(value, text) {
    const v = String(value || "").replace(/\s+/g, " ").trim();
    if (!v || !looksLikeTerminatingPlanName(v)) return "";
    if (text && !hasExplicitTerminatingLanguage(text)) return "";
    return v;
  }

  function extractTerminatingPlan(text) {
    if (!hasExplicitTerminatingLanguage(text)) return "";
    const patterns = [
      /(?:plan\s+)?terminat(?:ing|es|ed|ion)\s*(?:plan)?\s*[:\-–]\s*([^\n]{3,90})/i,
      /terminating\s+plan\s+(?:is\s+)?([A-Z][^\n]{2,90})/i,
      // "Current plan H5420-014 terminating 2027"
      /(?:current\s+plan\s+)?\b([HR]\d{4}-\d{3}[A-Z]?)\b[^.\n]{0,20}?\bterminat/i,
    ];
    for (const re of patterns) {
      const m = String(text || "").match(re);
      if (!m) continue;
      let value = String(m[1] || "").replace(/\s+/g, " ").trim();
      value = value.replace(/\s*[.]$/, "");
      value = value.replace(/\s+(and|for|in|on|with|who|which)\s+$/i, "").trim();
      const clean = sanitizeTerminatingPlan(value, text);
      if (clean) return clean;
    }
    return "";
  }

  // Dentist cells (services/dentalDirectory.js): the vendor stays in the text, like the chat table.
  function dentalStatusText(s) {
    const m = String(s || "").match(/check dental directory\s*(\([^)]*\))?/i);
    if (m) return "Check dental directory" + (m[1] ? " " + m[1] : "");
    if (/no dental network/i.test(String(s || ""))) return "No dental network (reimbursed)";
    return "";
  }

  function normalizeNetworkStatus(raw) {
    if (raw === true) return NETWORK_IN;
    if (raw === false) return NETWORK_OUT;
    const s = String(raw || "").trim();
    if (!s) return "";
    const dental = dentalStatusText(s);
    if (dental) return dental;
    if (/need\s*more\s*info/i.test(s)) return NETWORK_NEED_MORE;
    if (/not\s*confirmed/i.test(s)) return NETWORK_NOT_CONFIRMED;
    if (/timed\s*out|^⏱/i.test(s)) return NETWORK_TIMED_OUT;
    // "❌ Not in network (not listed)" contains "in network" — read it as Out before the In test.
    if (/\bnot\s+(?:in[-\s]?network|listed)\b/i.test(s)) return NETWORK_OUT;
    if (/^(in[-\s]?network|inn|in|true|yes|✅)$/i.test(s) || /^IN$/i.test(s) || /\bin[-\s]?network\b/i.test(s)) {
      return NETWORK_IN;
    }
    if (
      /^(out(?:\s+of)?[-\s]?network|oon|out|false|no|❌)$/i.test(s) ||
      /^OUT$/i.test(s) ||
      /\bout(?:\s+of)?[-\s]?network\b/i.test(s)
    ) {
      return NETWORK_OUT;
    }
    return "";
  }

  // Doctor names scraped from chat text can pick up saved-result lines ("Name: H1045-005 IN"),
  // bare plan IDs ("Dr. H1036-065c Not Confirmed") and sentence runs ("Dr. Sarkell. Dr. Aguiar").
  // Clean what can be cleaned (cut at ":"), drop what cannot.
  function cleanDoctorName(raw) {
    let name = String(raw || "").replace(/\s+/g, " ").trim();
    name = name.replace(/\s*\[saved:[^\]]*\]/gi, "").replace(/\s*:.*$/, "").trim();
    name = name.replace(/\s+(?:in|out|in[-\s]?network|out(?:\s+of)?[-\s]?network|not\s+confirmed|need\s+more\s+info)$/i, "").trim();
    if (!name) return "";
    // "Mehta. Two questions" — a sentence ended; keep only what came before it (initials like "Jorge G. Ruiz" stay).
    if (/\.\s+Dr\.?\b/i.test(name) || /\bDr\.?\s+Dr\b/i.test(name)) return "";
    {
      const lead = (name.match(/^(?:Dr\.?|Doctor)\s+/i) || [""])[0];
      const body = name.slice(lead.length).replace(/(?<!\b[A-Za-z])(?<!\b(?:Jr|Sr|Mr|Ms|Mrs))\.\s+[A-Z].*$/, "").trim();
      name = (lead + body).trim();
    }
    if (!name) return "";
    if (/\b[HRS]\d{4}\s*-\s*\d{3}/i.test(name)) return "";
    if (/\.\s+Dr\.?\b/i.test(name) || /\bDr\.?\s+Dr\b/i.test(name)) return "";
    if (/\b(?:not\s+confirmed|out\s+of\s+network|in\s+network|need\s+more\s+info)\b/i.test(name)) return "";
    if (DOCTOR_TEMPLATE_RE.test(name)) return "";
    return name;
  }

  function findDoctorNames(text) {
    const names = [];
    const seen = new Set();
    const add = (raw) => {
      let name = cleanDoctorName(raw);
      name = name.replace(/[.,;:]+$/, "");
      if (!name || /^(Max|Select|Plus|Flex|Extra|Complete)$/i.test(name)) return;
      const parts = name.split(/\s+/);
      if (parts.length < 2) return;
      const display = /^dr\.?\s/i.test(name) ? name.replace(/^dr\.?\s+/i, "Dr. ") : "Dr. " + name;
      const key = doctorIdentityKey(display) || display.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      names.push(display);
    };
    const addClinic = (raw) => {
      let name = String(raw || "").replace(/\s+/g, " ").trim();
      name = name.replace(/[.,;:]+$/, "");
      if (!name || name.split(/\s+/).length < 2) return;
      const key = doctorIdentityKey(name) || name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      names.push(name);
    };
    const drRe = /\b(?:Dr\.?|Doctor)\s+([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3})/g;
    const mdRe = /\b([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,2}),?\s+M\.?D\.?\b/g;
    const clinicRe =
      /\b(Miami Neurology(?:\s*(?:&|and)\s+Rehab(?:ilitation)?)?(?:\s*(?:&|and)?\s*Specialists)?|MNRS(?:\s+Physical\s+Therapy)?)\b/gi;
    let m;
    while ((m = drRe.exec(text))) add(m[1]);
    while ((m = mdRe.exec(text))) add(m[1]);
    while ((m = clinicRe.exec(text))) addClinic(m[1]);
    return names;
  }

  function planMentionedIn(window, plan) {
    const id = String(plan.planId || plan.id || "").replace(/\s+/g, "");
    const disp = displayContractPbp(plan);
    const hay = String(window || "").toUpperCase().replace(/\s+/g, "");
    if (id && hay.includes(id.toUpperCase().replace(/\s+/g, ""))) return true;
    if (disp && disp !== id && hay.includes(disp.toUpperCase().replace(/\s+/g, ""))) return true;
    return false;
  }

  function statusTokens(window) {
    const tokens = [];
    const re =
      /need\s*more\s*info|not\s*confirmed|failed\s*check|not\s+in[-\s]?network(?:\s*\(not\s+listed\))?|not\s+listed|out(?:\s+of)?[-\s]?network|in[-\s]?network|\bOON\b|\bINN\b|✅|❌/gi;
    let t;
    while ((t = re.exec(window))) {
      const raw = t[0];
      if (/need\s*more\s*info|failed\s*check/i.test(raw)) tokens.push(NETWORK_NEED_MORE);
      else if (/not\s*confirmed/i.test(raw)) tokens.push(NETWORK_NOT_CONFIRMED);
      else tokens.push(/out|oon|❌|^not\s/i.test(raw) ? NETWORK_OUT : NETWORK_IN);
    }
    return tokens;
  }

  function applyStatusesFromWindow(window, plans, statuses) {
    const tokens = statusTokens(window);
    if (!tokens.length) return;
    const hits = plans.map((p) => planMentionedIn(window, p));
    const anyPlan = hits.some(Boolean);
    const both = /\bboth\b|\ball\s+(?:plans|of\s+them)\b/i.test(window);

    if (tokens.length === plans.length && !anyPlan) {
      tokens.forEach((s, i) => {
        statuses[i] = s;
      });
      return;
    }
    // "both" means both plans of a two-plan answer; on a 4-plan export it says nothing about
    // which columns, so it must not paint every column.
    if (tokens.length === 1 && ((both && plans.length <= 2) || hits.filter(Boolean).length === plans.length)) {
      statuses.forEach((_, i) => {
        statuses[i] = tokens[0];
      });
      return;
    }
    if (anyPlan) {
      plans.forEach((p, i) => {
        if (!hits[i]) return;
        const id = displayContractPbp(p);
        const upper = window.toUpperCase();
        const idx = upper.indexOf(id.toUpperCase());
        // Prefer the status after the ID on its own line ("- H1036-121: Out"); a ±48-char
        // window alone picks up the previous bullet's status first.
        const lineEnd = idx >= 0 ? window.indexOf("\n", idx) : -1;
        const after = idx >= 0 ? window.slice(idx + id.length, lineEnd >= 0 ? lineEnd : undefined) : "";
        const local = idx >= 0 ? window.slice(Math.max(0, idx - 48), idx + id.length + 48) : window;
        const afterTokens = statusTokens(after);
        const localTokens = afterTokens.length ? afterTokens : statusTokens(local);
        if (localTokens.length) statuses[i] = localTokens[0];
        else if (tokens.length === 1) statuses[i] = tokens[0];
      });
    }
  }

  // The text a doctor's status is read from: the rest of the line the name is on. Only when
  // that line has no status ("Dr. X:" then "- H1045-012: In") do the following lines count,
  // and only while each names a plan. A 420-char run used to bleed the NEXT bullet into this
  // doctor ("✅ In on both: Rincon … \n❌ Out on both: Menendez" painted Rincon Out on a plan
  // that was never checked — Gail, H1045-018).
  function doctorStatusWindow(text, at) {
    const t = String(text || "");
    const lineEnd = t.indexOf("\n", at);
    const first = t.slice(at, lineEnd < 0 ? t.length : lineEnd).slice(0, 420);
    if (statusTokens(first).length || lineEnd < 0) return first;
    const lines = [first];
    let pos = lineEnd + 1;
    let used = first.length;
    while (pos < t.length && used < 420) {
      const next = t.indexOf("\n", pos);
      const line = t.slice(pos, next < 0 ? t.length : next);
      if (!CMS_PLAN_ID_RE_ONE.test(line) || /\b(?:Dr\.?|Doctor)\s+[A-Z]/.test(line)) break;
      lines.push(line);
      used += line.length + 1;
      if (next < 0) break;
      pos = next + 1;
    }
    return lines.join("\n");
  }

  function extractDoctors(text, plans) {
    if (!text || !plans || !plans.length) return [];
    const names = findDoctorNames(text);
    const doctors = [];
    for (const name of names) {
      const statuses = plans.map(() => "");
      const bare = name.replace(/^Dr\.?\s+/i, "");
      const re = new RegExp("(?:Dr\\.?\\s+)?" + escapeRe(bare), "ig");
      let m;
      while ((m = re.exec(text))) {
        applyStatusesFromWindow(doctorStatusWindow(text, m.index), plans, statuses);
      }
      doctors.push({
        name,
        statuses: statuses.map((s) => s || NETWORK_NOT_CONFIRMED),
      });
    }
    return doctors;
  }

  const DRUG_NAME_BLOCK = /^(the|and|for|with|from|plan|gold|plus|giveback|premium|deductible|hospital|client|miami|dade|broward|humana|tier|medicare|complete|dual|select|choice|preferred|summary|benefits|thei|max|otc|grocery|vision|dental|doctors?|network|uhc|united|careplus|devoted|aetna|simply|solis|wellcare|are|is|was|were|be|been|being|which|that|these|those|this|all|both|each|every|two|three|four|five|six|meds?|medications?|drugs?|prescriptions?|plans?|verified|unverified|covered|so|also|her|his|their|its|it|them|they|still|now|only|same|other|others|on|in|at|of|to|by|but|or|not|no|yes)$/i;

  function isCarrierAsDrugName(name) {
    const s = String(name || "").replace(/\s+/g, " ").trim();
    if (!s) return true;
    if (CARRIER_AS_DRUG.test(s)) return true;
    if (
      /^(doctors(\s+healthcare(\s+plans?)?)?|humana(\s+gold(\s+plus)?)?(\s+giveback)?|uhc(\s+medicaremax)?|united(\s+health(\s*care)?)?|medicare\s*max|care\s*plus|florida\s*blue|health\s*sun|health\s*spring|gold\s*plus|dr\.?\s*(max|select|plus|flex|extra)([- ]sfl)?)$/i.test(
        s
      )
    ) {
      return true;
    }
    const parts = s.split(/\s+/);
    return parts.length > 0 && parts.every((p) => CARRIER_AS_DRUG.test(p) || DRUG_NAME_BLOCK.test(p));
  }

  function looksLikeDrugName(name) {
    const s = String(name || "").replace(/\s+/g, " ").trim();
    if (isChatPromptDrugName(s)) return false;
    if (s.length < 3 || s.length > 48) return false;
    if (/\d{5,}/.test(s)) return false;
    if (isCarrierAsDrugName(s)) return false;
    if (isNonDrugName(s)) return false;
    const parts = s.split(/\s+/);
    if (parts.length > 4) return false;
    if (parts.some((p) => DRUG_NAME_BLOCK.test(p))) return false;
    return /[A-Za-z]{3,}/.test(s);
  }

  function normalizeDrugName(raw) {
    return String(raw || "")
      .replace(/\s+/g, " ")
      .replace(/[.,;:]+$/, "")
      .trim();
  }

  function drugNameKey(name) {
    return String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  }

  function knownGenericFor(drugName) {
    const key = drugNameKey(drugName);
    if (!key) return null;
    if (BRAND_TO_GENERIC[key]) return BRAND_TO_GENERIC[key];
    const stripped = key.replace(/generic$/, "");
    return BRAND_TO_GENERIC[stripped] || null;
  }

  function brandHasNotCovered(drug) {
    if (!drug) return false;
    if (drug.brandNotCovered) return true;
    const map = drug.byPlanId || {};
    return Object.keys(map).some((id) => {
      const row = map[id];
      return row && row.verified && row.coverage === "not_covered";
    });
  }

  function isGenericRowFor(drug, brandName, genericName) {
    if (!drug) return false;
    const k = drugNameKey(drug.name);
    const gKey = drugNameKey(genericName);
    const bKey = drugNameKey(String(brandName || "").replace(/\*+$/, ""));
    return (
      k === gKey ||
      k === gKey + "generic" ||
      drugIdentityKey(drug.name) === drugIdentityKey(genericName) ||
      (drug.genericOf && drugNameKey(drug.genericOf) === bKey)
    );
  }

  function applyKnownGenericSuggestions(drugs, plans) {
    if (!Array.isArray(drugs) || !drugs.length) return drugs || [];
    const out = [];
    drugs.forEach((d) => {
      const generic = knownGenericFor(d && d.name);
      if (generic && brandHasNotCovered(d)) {
        d.brandNotCovered = true;
        if (!/\*$/.test(String(d.name || ""))) {
          d.name = String(d.name).replace(/\*+$/, "") + "*";
        }
      }
      out.push(d);
      if (!generic || !brandHasNotCovered(d)) return;
      const existing = drugs.find((x) => x !== d && isGenericRowFor(x, d.name, generic)) ||
        out.find((x) => x !== d && isGenericRowFor(x, d.name, generic));
      if (existing) {
        existing.genericOf = existing.genericOf || String(d.name || "").replace(/\*+$/, "");
        if (!/\(generic\)/i.test(existing.name || "")) {
          existing.name = generic + " (generic)";
        }
        return;
      }
      out.push({
        name: generic + " (generic)",
        genericOf: String(d.name || "").replace(/\*+$/, ""),
        byPlanId: emptyPlanDrugStatuses(plans),
      });
    });
    return out;
  }

  function parseFormularyLookupLine(line) {
    line = stripStrengthSameNote(line);
    if (!/FORMULARY_LOOKUP/i.test(line || "")) return null;
    const get = (key) => {
      const m = String(line).match(new RegExp("(?:^|\\s)" + key + "=([^\\s]+)", "i"));
      return m ? m[1] : "";
    };
    const drug = normalizeDrugName((get("drug") || "").replace(/_/g, " "));
    const planId = get("plan");
    if (!drug || !planId) return null;
    const verifiedNo = /verified=no/i.test(line);
    const tier = parseInt(get("verified_tier"), 10);
    const coverage = get("coverage");
    return {
      name: drug,
      planId,
      verified: !verifiedNo && ((tier >= 1 && tier <= 6) || coverage === "not_covered"),
      tier: tier >= 1 && tier <= 6 ? tier : null,
      coverage: coverage || (tier ? "covered" : null),
      costShare: (get("cost_share") || "").replace(/_/g, " ") || null,
      pa: get("pa") === "yes" ? true : get("pa") === "no" ? false : null,
      st: get("st") === "yes" ? true : get("st") === "no" ? false : null,
      source: get("source") || null,
      year: parseInt(get("year"), 10) || null,
    };
  }

  function extractClaimedMeds(text) {
    const meds = [];
    const seen = new Set();
    const re =
      /\b([A-Za-z][A-Za-z0-9'\/.+-]{2,}(?:\s+(?:\d+(?:\.\d+)?\s*(?:mg|mcg)|[A-Za-z][A-Za-z0-9'\/.+-]{2,})){0,3})\s+[\(:]?\s*(?:T(?:ier)?\s*)([1-6])\b/gi;
    let m;
    while ((m = re.exec(text || ""))) {
      // Prose before "Tier N" ("all three meds are Tier 1", "Rosuvastatin is Tier 1"): drop filler
      // words at both ends; a phrase with no drug left is not a med (Maura export, 2026-10-07).
      const words = String(m[1]).split(/\s+/);
      while (words.length && DRUG_NAME_BLOCK.test(words[words.length - 1])) words.pop();
      while (words.length && DRUG_NAME_BLOCK.test(words[0])) words.shift();
      if (!words.length) continue;
      const name = normalizeDrugName(words.join(" "));
      if (!looksLikeDrugName(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      meds.push({ name });
    }
    return meds;
  }

  function extractVerifiedLookups(text) {
    const rows = [];
    String(text || "")
      .split(/\n/)
      .forEach((line) => {
        const parsed = parseFormularyLookupLine(line);
        if (parsed) rows.push(parsed);
      });
    return rows;
  }

  function emptyPlanDrugStatuses(plans) {
    const byPlanId = {};
    (plans || []).forEach((p) => {
      const id = displayContractPbp(p) || String(p.planId || p.id || "");
      byPlanId[id] = { verified: false, tier: null, costShare: null };
    });
    return byPlanId;
  }

  function mergeDrugPlanStatus(target, planId, incoming, plans) {
    if (!incoming) return;
    const want = String(planId || "").replace(/\s+/g, "").toUpperCase().split("/")[0];
    // Exact contract-PBP column wins. Only fall back to alias/slot matching when the looked-up
    // ID is not itself a column (e.g. a 014 lookup must never fill a separate 001 column).
    const wantKey = compactContractPbp(planId);
    const exact = (plans || []).find((p) => planColumnId(p) === wantKey);
    const match =
      exact ||
      (plans || []).find((p) => {
        const aliases = planIdAliases(p).map((id) => String(id || "").replace(/\s+/g, "").toUpperCase().split("/")[0]);
        if (aliases.includes(want)) return true;
        return planColumnSlot(want) === planColumnSlot(planColumnId(p)) && planColumnSlot(want) !== want;
      });
    const key = match ? displayContractPbp(match) || String(match.planId || match.id || "") : planId;
    if (!key) return;
    const prev = target[key] || { verified: false, tier: null };
    const incomingLive = incoming.verified && incoming.source && incoming.source !== "yahoska_verified_2027";
    const prevLock = prev.verified && prev.source === "yahoska_verified_2027";
    if (incoming.verified && (!prev.verified || (prevLock && incomingLive))) {
      target[key] = {
        verified: true,
        tier: incoming.tier || null,
        coverage: incoming.coverage || null,
        costShare: incoming.costShare || null,
        pa: incoming.pa,
        st: incoming.st,
        ql: incoming.ql,
        qlText: incoming.qlText || null,
        bdPa: incoming.bdPa,
        hrm: incoming.hrm,
        restrictionsKnown: typeof incoming.restrictionsKnown === "boolean" ? incoming.restrictionsKnown : undefined,
        source: incoming.source || null,
        unsure: Boolean(incoming.unsure),
      };
    } else if (!target[key]) {
      target[key] = { verified: false, tier: null, costShare: incoming.costShare || null };
    }
  }

  function extractDrugs(text, plans) {
    const byName = new Map();
    const add = (name) => {
      const n = normalizeDrugName(name);
      if (!looksLikeDrugName(n)) return null;
      const key = drugIdentityKey(n);
      if (!byName.has(key)) {
        byName.set(key, { name: n, byPlanId: emptyPlanDrugStatuses(plans) });
      } else {
        const row = byName.get(key);
        row.name = preferredDrugName(row.name, n);
      }
      return byName.get(key);
    };
    extractClaimedMeds(text).forEach((med) => {
      add(med.name);
    });
    extractVerifiedLookups(text).forEach((hit) => {
      const row = add(hit.name);
      if (!row) return;
      mergeDrugPlanStatus(row.byPlanId, hit.planId, hit, plans);
    });
    return settleBrandNotCovered(applyKnownGenericSuggestions([...byName.values()], plans));
  }

  // One row per drug: "Amlodipine/Benazepril" and the catalog's "Amlodipine Besy-Benazepril HCL"
  // merge (verified tier wins per plan). Stray reply words ("both") are never a row.
  function normalizeDrugs(drugs, plans) {
    if (!Array.isArray(drugs) || !drugs.length || !plans || !plans.length) return [];
    const byName = new Map();
    const add = (name) => {
      const n = normalizeDrugName(name);
      if (!n || isNonDrugName(n) || isCarrierAsDrugName(n)) return null;
      const key = drugIdentityKey(n);
      if (!byName.has(key)) {
        byName.set(key, { name: n, byPlanId: emptyPlanDrugStatuses(plans) });
      } else {
        const row = byName.get(key);
        row.name = preferredDrugName(row.name, n);
      }
      return byName.get(key);
    };
    drugs.forEach((d) => {
      if (!d || typeof d === "string") {
        if (typeof d === "string") add(d);
        return;
      }
      const row = add(d.name || d.drug || d.drugName);
      if (!row) return;
      if (d.brandNotCovered) row.brandNotCovered = true;
      if (d.timedOut) row.timedOut = true;
      if (d.genericOf) row.genericOf = d.genericOf;
      // The on-screen wording per plan ("80 mg: T1 $0") wins over a recomputed "Tier 1 · $0".
      if (d.screen && typeof d.screen === "object") row.screen = Object.assign({}, row.screen || {}, d.screen);
      const map = d.byPlanId || d.statusByPlanId || {};
      Object.keys(map).forEach((planId) => {
        const incoming = map[planId] || {};
        mergeDrugPlanStatus(row.byPlanId, planId, incoming, plans);
      });
      if (Array.isArray(d.lookups)) {
        d.lookups.forEach((hit) => mergeDrugPlanStatus(row.byPlanId, hit.planId, hit, plans));
      }
    });
    return settleBrandNotCovered(applyKnownGenericSuggestions([...byName.values()], plans));
  }

  // A brand the formulary lists as not covered, with its generic on its own row, reads
  // "Not covered" (the generic row carries the tier) — not "Confirm in Sunfire" (Gail / Xanax).
  function settleBrandNotCovered(drugs) {
    (drugs || []).forEach((d) => {
      if (!d || !d.byPlanId) return;
      const brand = String(d.name || "").replace(/\*+$/, "");
      const generic = knownGenericFor(brand);
      if (!generic) return;
      const gKey = drugIdentityKey(generic);
      const bKey = drugIdentityKey(brand);
      const hasGenericRow = drugs.some(
        (x) => x && x !== d && (drugIdentityKey(x.name) === gKey || (x.genericOf && drugIdentityKey(x.genericOf) === bKey))
      );
      if (!hasGenericRow) return;
      Object.keys(d.byPlanId).forEach((id) => {
        const cell = d.byPlanId[id];
        if (cell && cell.verified && cell.coverage === "not_covered" && cell.unsure) {
          d.byPlanId[id] = Object.assign({}, cell, { unsure: false });
        }
      });
    });
    return drugs;
  }

  // A source that reports no restrictions (medicare.gov; Sunfire / FHIR without the fields) is
  // "PA/QL ?" — never a silent cell that reads as "no prior auth" (2026-10-09).
  function restrictionsUnknown(status) {
    if (!status || !status.verified || status.coverage === "not_covered") return false;
    if (typeof status.restrictionsKnown === "boolean") return !status.restrictionsKnown;
    if (/medicare_gov/i.test(String(status.source || ""))) return true;
    return ![status.pa, status.st, status.ql].some((v) => typeof v === "boolean");
  }

  // Tier · cost only: no "cost same across strengths" note in Excel / PDF (Yahoska, 2026-10-17).
  function stripStrengthSameNote(text) {
    return String(text == null ? "" : text).replace(/\s*[·,;-]?\s*\(?cost (?:is )?(?:the )?same across (?:all )?strengths\)?/gi, "");
  }
  function stripQuantityLimits(text) {
    return String(text == null ? "" : text)
      .replace(/\s*QL(?:\s+\S+)?/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  /** Copay/coinsurance token: "$30" or "33%". Never "Tier", never a middot. */
  function formatMedCost(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s || /^not listed$/i.test(s)) return "";
    const pct = s.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pct) return pct[1].replace(/\.0+$/, "") + "%";
    if (/^0\.\d+$/.test(s)) return Math.round(Number(s) * 1000) / 10 + "%";
    const dol = s.match(/\$\s*(\d+(?:\.\d+)?)/);
    if (dol) return "$" + dol[1].replace(/\.0+$/, "");
    if (/^\$/.test(s)) return s.replace(/\s+/g, "");
    return s.replace(/\s+/g, " ");
  }
  const INSULIN_RE = /\b(?:insulin|toujeo|lantus|basaglar|tresiba|levemir|humalog|novolog|fiasp|apidra|admelog|semglee|rezvoglar|lyumjev|soliqua|xultophy|glargine|lispro|aspart|detemir|degludec|glulisine)\b/i;
  const IRA_INSULIN_CAP = 35;
  function isInsulinDrug(name) {
    return INSULIN_RE.test(String(name || ""));
  }
  /** Carrier book / Sunfire actually answered not covered — not a medicare.gov insulin miss. */
  function insulinBookVerified(source) {
    return /doctors_formulary|solis|healthsun|^sunfire$/i.test(String(source || ""));
  }
  function capInsulinCost(cost) {
    const m = String(cost || "").match(/\$\s*(\d+(?:\.\d+)?)/);
    if (!m) return cost;
    if (Number(m[1]) > IRA_INSULIN_CAP) return String(cost).replace(/\$\s*\d+(?:\.\d+)?/, "$" + IRA_INSULIN_CAP);
    return cost;
  }
  /**
   * ONE med-cell formatter for chat, Excel and PDF.
    * Covered: "T# $X" or "T# X%" (single spaces). Unpriced: "Not covered" or "Not confirmed".
   * Never "Tier 2 · $0" or "Tier 3 - 15%". Lookup status.tier / status.costShare is the
   * source of truth (HealthSun 2027 book has no Prolia/denosumab row — do not guess T5 from the grid).
   */
  function formatMedCell(status, plan, opts) {
    if (!status || !status.verified) return "Not confirmed";
    const askedName = (opts && opts.drugName) || status.drugName || status.query || "";
    const exactProduct = /\d+(?:\.\d+)?\s*[\/-]\s*\d+(?:\.\d+)?/.test(askedName)
      || (/\bhfa\b/i.test(askedName) && /\d+(?:\.\d+)?\s*(?:mcg|mg)\b/i.test(askedName));
    // Combo / HFA exact-product miss stays Not confirmed (never a sibling tier).
    // A simple unmatched strength with a verified drug-level tier prints that
    // tier — the "isn't a real strength" note is a chat bubble.
    if (status.strengthNote || status.tierScope === "drug_level") {
      if (exactProduct || !(status.tier || status.coverage === "not_covered")) return "Not confirmed";
    }
    const insulin = isInsulinDrug((opts && opts.drugName) || status.drugName || status.query || "");
    if (status.coverage === "not_covered") {
      if (insulin && !insulinBookVerified(status.source)) return "⚠️ confirm in Sunfire";
      return "Not covered";
    }
    if (!status.tier) return "Not confirmed";
    const showQl = opts && opts.showQl === true;
    let cost = formatMedCost(
      status.costShare || formatBenefitValue(plan && plan["tier" + status.tier], "tier" + status.tier)
    );
    if (insulin) cost = capInsulinCost(cost);
    const flags = [
      status.pa ? "PA" : "",
      status.st ? "ST" : "",
      showQl ? (status.qlText || (status.ql ? "QL" : "")) : "",
      status.bdPa ? "B/D PA" : "",
      status.hrm ? "HRM (PA 65+)" : "",
    ].filter(Boolean);
    return stripStrengthSameNote(["T" + status.tier, cost].filter(Boolean).concat(flags).join(" "));
  }
  function formatDrugCell(status, plan, opts) {
    return formatMedCell(status, plan, opts);
  }

  function planIdAliases(plan) {
    const id = displayContractPbp(plan);
    const raw = String((plan && (plan.planId || plan.id)) || "");
    const compact = compactContractPbp(raw || id);
    const aliases = [id, raw, compact, String((plan && plan.id) || "")].filter(Boolean);
    const base = String(id || compact || "").split("/")[0];
    if (base) aliases.push(base);
    if (base === "H4140-023" || compact === "H4140-023") aliases.push("H4140-012");
    if (base === "H4140-012" || compact === "H4140-012") aliases.push("H4140-023");
    if (base === "H5420-001" || compact === "H5420-001") aliases.push("H5420-014", "H5420-001/0028");
    if (base === "H5420-014" || compact === "H5420-014") aliases.push("H5420-001", "H5420-001/0028");
    if (base === "H1036-054C" || compact === "H1036-054C") aliases.push("H1036-054");
    if (base === "H1036-054" || compact === "H1036-054") aliases.push("H1036-054C");
    return [...new Set(aliases)];
  }

  function planStatusKey(plan) {
    return compactContractPbp(plan && (plan.planId || plan.id)) || displayContractPbp(plan);
  }

  function lookupPlanStatus(map, plan) {
    if (!map || !plan) return "";
    for (const key of planIdAliases(plan)) {
      if (map[key] != null && map[key] !== "") return map[key];
      const compact = compactContractPbp(key);
      if (compact && map[compact] != null && map[compact] !== "") return map[compact];
    }
    return "";
  }

  function byPlanIdFromStatuses(statuses, plans) {
    const map = {};
    (plans || []).forEach((p, i) => {
      const key = planStatusKey(p);
      const s = normalizeNetworkStatus(statuses && statuses[i]);
      if (key && s) map[key] = s;
    });
    return map;
  }

  function mergeByPlanIdMaps(target, incoming) {
    const out = Object.assign({}, target || {});
    Object.keys(incoming || {}).forEach((id) => {
      const key = compactContractPbp(id) || id;
      const next = normalizeNetworkStatus(incoming[id]);
      if (!next) return;
      out[key] = mergeStatusPair(normalizeNetworkStatus(out[key]) || out[key], next);
    });
    return out;
  }


  function normalizeDoctors(doctors, plans) {
    if (!Array.isArray(doctors) || !doctors.length || !plans || !plans.length) return [];
    const out = [];
    const seen = new Set();
    for (const d of doctors) {
      if (!d) continue;
      const cleaned = cleanDoctorName(typeof d === "string" ? d : d.name || d.doctor || "");
      if (!cleaned) continue;
      const name = formatDoctorExportName(cleaned, typeof d === "string" ? null : { organization: d.organization === true || d.isOrganization === true, entityType: d.entityType || d.enumerationType });
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let map = {};
      if (typeof d !== "string") {
        map = mergeByPlanIdMaps(map, d.byPlanId || d.statusByPlanId || {});
        if (Array.isArray(d.statuses)) {
          map = mergeByPlanIdMaps(map, byPlanIdFromStatuses(d.statuses, plans));
        }
      }
      const statuses = plans.map((p, i) => {
        const fromMap = normalizeNetworkStatus(lookupPlanStatus(map, p));
        const existing = typeof d !== "string"
          ? normalizeNetworkStatus(Array.isArray(d.statuses) ? d.statuses[i] : "")
          : "";
        // Chat / saved In or Out is never downgraded to Not confirmed by a later empty lookup.
        if (fromMap === NETWORK_IN || fromMap === NETWORK_OUT) {
          return mergeStatusPair(existing === NETWORK_NOT_CONFIRMED ? "" : existing, fromMap) || fromMap;
        }
        if (existing === NETWORK_IN || existing === NETWORK_OUT) return existing;
        const fromNet =
          typeof d !== "string" && d.networks
            ? statusFromProviderNetworks(p, d.networks, { missIsUnknown: looksLikeOrganization(name) })
            : "";
        const merged = mergeStatusPair(fromMap, fromNet);
        return merged || NETWORK_NOT_CONFIRMED;
      });
      const row = {
        name,
        statuses,
        byPlanId: mergeByPlanIdMaps(map, byPlanIdFromStatuses(statuses, plans)),
      };
      if (typeof d !== "string") {
        const npi = String(d.npi || "").replace(/\D/g, "");
        if (npi.length === 10) row.npi = npi;
        if (Array.isArray(d.aliases) && d.aliases.length) row.aliases = d.aliases.slice();
      }
      out.push(row);
    }
    return out;
  }

  // "ERNESTO PADRON M.D" → "Dr. Ernesto Padron"; "EYE SURGERY ASSOCIATES LLC" → "Eye Surgery Associates".
  function cleanProviderDisplayName(raw) {
    let n = String(raw || "").replace(/\s+/g, " ").trim().replace(/^(dr|doctor)\.?\s+/i, "");
    let credFromPhrase = "";
    if (/\bphysician assistant\b/i.test(n)) credFromPhrase = "PA";
    else if (/\bnurse practitioner\b/i.test(n)) credFromPhrase = "NP";
    n = n.replace(/\bphysician assistant\b/ig, " ").replace(/\bnurse practitioner\b/ig, " ").replace(/\s+/g, " ").trim();
    const parts = n.split(/[\s,]+/).filter(Boolean);
    const CRED = /^(MD|DO|NP|PA|PAC|RN|APRN|ARNP|DDS|DMD|DPM|OD|DC|PHARMD|PHD|FNP|DNP|FACC|FACP|FACS|LLC|INC|PLLC|CORP)$/i;
    const NON_PHYS = /^(NP|PA|PAC|RN|APRN|ARNP|FNP|DNP)$/i;
    const creds = [];
    while (parts.length > 1 && CRED.test(parts[parts.length - 1].replace(/[.\-/]/g, ""))) {
      creds.unshift(parts.pop().replace(/[.\-/]/g, ""));
    }
    n = parts.join(" ");
    if (n === n.toUpperCase() && /[A-Z]/.test(n)) n = n.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
    if (looksLikeOrganization(n)) return n;
    const nonPhys = creds.find((c) => NON_PHYS.test(c)) || credFromPhrase;
    if (nonPhys) {
      const shown = /^(PAC|PA)$/i.test(nonPhys) ? "PA" : nonPhys.toUpperCase();
      return n + ", " + shown;
    }
    return "Dr. " + n;
  }

  /** Plan IDs the agent said are ending or to skip — never an export column. */
  function excludedPlanIdsFromText(text) {
    const t = String(text || "");
    const out = new Set();
    for (const m of t.matchAll(/\b(?:skip|exclude|drop|remove|without|not)\s+([HR]\d{4}-\d{3})/gi)) out.add(m[1].toUpperCase());
    for (const m of t.matchAll(/([HR]\d{4}-\d{3})[A-Z]?[^.\n]{0,40}?\b(terminating|ending|going away|non-?commissionable)/gi)) out.add(m[1].toUpperCase());
    return out;
  }


  function carrierMatchesPlan(carrierLabel, plan) {
    const c = String(carrierLabel || "").toLowerCase();
    const hay = [plan && plan.carrier, plan && plan.planName, displayContractPbp(plan)].join(" ").toLowerCase();
    if (/humana/.test(c)) return /humana/.test(hay);
    if (/uhc|united|medicaremax|preferred/.test(c)) return /uhc|united|medicaremax|preferred/.test(hay);
    if (/doctors/.test(c)) return /doctors/.test(hay);
    if (/aetna/.test(c)) return /aetna/.test(hay);
    if (/simply/.test(c)) return /simply/.test(hay);
    if (/devoted/.test(c)) return /devoted/.test(hay);
    if (/healthsun/.test(c)) return /healthsun/.test(hay);
    if (/careplus/.test(c)) return /careplus/.test(hay);
    if (/solis/.test(c)) return /solis/.test(hay);
    return false;
  }

  function blobHasPlanId(blob, plan) {
    const hay = String(blob || "").toUpperCase().replace(/\s+/g, "");
    if (!hay) return false;
    return planIdAliases(plan).some((id) => {
      const raw = String(id || "").toUpperCase().replace(/\s+/g, "");
      if (raw && hay.includes(raw)) return true;
      const compact = compactContractPbp(id);
      return Boolean(compact && hay.includes(compact));
    });
  }

  const SHARED_NETWORK_PLAN_IDS = { doctors: ["H4140-022", "H4140-023", "H4140-001", "H4140-012"] };

  function isPartialDirectoryCarrier(carrierLabel) {
    return /healthsun|careplus/.test(String(carrierLabel || "").toLowerCase());
  }

  function carrierHitIsPlanHit(carrierLabel, plan) {
    const c = String(carrierLabel || "").toLowerCase();
    if (!carrierMatchesPlan(carrierLabel, plan)) return false;
    // Same single-network list as the chat table (doctorPlanNarrow.SINGLE_NETWORK_CARRIERS):
    // one county directory covers every HMO plan — Devoted, Solis, CarePlus, HealthSun.
    // Doctors DrMax-Dade / DrSelect-SFL share one network; C-SNP/D-SNP stay In*.
    if (/solis|careplus|healthsun/.test(c)) return true;
    if (/doctors/.test(c)) {
      const id = String((plan && (plan.planId || plan.id)) || "").toUpperCase().slice(0, 9);
      return SHARED_NETWORK_PLAN_IDS.doctors.indexOf(id) >= 0;
    }
    return false;
  }

  function statusFromProviderNetworks(plan, networks, opts) {
    let fallback = "";
    const missIsUnknown = Boolean(opts && opts.missIsUnknown);
    for (const net of networks || []) {
      if (!net) continue;
      const inBlob = (net.plans || []).join(" ");
      const outBlob = (net.outOfNetworkPlans || []).join(" ");
      if (blobHasPlanId(inBlob, plan)) return NETWORK_IN;
      if (blobHasPlanId(outBlob, plan)) {
        const needsSecond = /unitedhealthcare|\buhc\b|solis|humana|doctors/i.test(String(net.carrier || ""));
        if (!needsSecond || net.bothSourcesMiss) return NETWORK_OUT;
      }
      if (net.locationOon && carrierMatchesPlan(net.carrier, plan)) return NETWORK_OUT;
      if (!carrierMatchesPlan(net.carrier, plan)) continue;
      if (net.status === "pending") {
        // Still answering when the chat turn ended: a timeout, not "need more info".
        fallback = fallback || NETWORK_TIMED_OUT;
        continue;
      }
      if (net.status === "failed") {
        fallback = fallback || NETWORK_NEED_MORE;
        continue;
      }
      // A carrier-level hit (no plan IDs) counts as In on a single-network carrier — the same
      // list as the chat table, including HealthSun's 2027 county PDF index.
      if (net.inNetwork === true && !(net.plans && net.plans.length) && carrierHitIsPlanHit(net.carrier, plan)) return NETWORK_IN;
      const missApplies = carrierHitIsPlanHit(net.carrier, plan)
        || (/devoted/i.test(String(net.carrier || "")) && carrierMatchesPlan(net.carrier, plan));
      if (net.inNetwork === false && net.status === "checked" && missApplies) {
        // HealthSun clinics: Organization?identifier=NPI is a real check — empty = Out.
        // CarePlus guest Find Care (partialList false / source findcare) is complete: empty = Out.
        // HealthSun people and the CarePlus PDF name index stay Not confirmed (partial lists).
        if (/healthsun/i.test(String(net.carrier)) && missIsUnknown) return NETWORK_OUT;
        if (net.partialList === false || String(net.source || "").toLowerCase() === "findcare") return NETWORK_OUT;
        if (net.bothSourcesMiss) return NETWORK_OUT;
        if (isPartialDirectoryCarrier(net.carrier) || net.partialList) continue;
        // UHC / Solis / Humana / Doctors: ❌ only when medicare.gov was also checked
        // (Mr. Paredes / Yahoska, 2026-12-03). A skipped second source stays Not confirmed.
        if (/unitedhealthcare|\buhc\b|solis|humana|doctors/i.test(String(net.carrier || ""))) continue;
        if (!missIsUnknown) return NETWORK_OUT;
      }
      // Everything else is not an Out: an In for a DIFFERENT plan of the same carrier, a
      // carrier-level miss on a plan with its own network, or a clinic/org stays "Not confirmed".
    }
    return fallback;
  }

  const ID_TITLE_RE = /\b(dr|md|m\.d|do|d\.o|np|pa|aprn|arnp|dpm|od|phd|pcp|doctor)\b\.?/gi;
  function nameWords(n) {
    return String(n || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(ID_TITLE_RE, " ").split(/[^a-z']+/).filter(Boolean);
  }
  function askedWordsIn(asked, registry) {
    const a = nameWords(asked).filter((w) => w.length > 1);
    const r = nameWords(registry);
    return a.length > 0 && a.every((w) => r.includes(w));
  }
  function exportIdentityMismatch(asked, registry) {
    const a = nameWords(asked).filter((w) => w.length > 1);
    if (a.length < 2) return false;
    const rAll = nameWords(registry);
    const r = rAll.filter((w) => w.length > 1);
    if (!r.includes(a[0])) return true;
    const initials = new Set(rAll.filter((w) => w.length === 1));
    return a.slice(1, -1).some((w) => w.length >= 3 && !r.includes(w) && !initials.has(w[0]));
  }

  function doctorsFromProviderLookups(lookups, plans) {
    if (!Array.isArray(lookups) || !lookups.length || !plans || !plans.length) return [];
    const out = [];
    lookups.forEach((raw) => {
      const src = raw && raw.output ? raw.output : raw;
      if (!src || typeof src !== "object") return;
      const providers = Array.isArray(src.providers)
        ? src.providers
        : src.doctorName || src.name
          ? [src]
          : [];
      providers.forEach((pr) => {
        const name = String(pr.doctorName || pr.name || "").trim();
        if (!name) return;
        const networks = pr.networks || src.networks || [];
        const missIsUnknown = looksLikeOrganization(name);
        // Same identity rule as the chat table (doctorPlanNarrow.identityIssue): a match whose first
        // name, or a full middle word she gave, is not in the registry name is a different person —
        // its In/Out never counts ("Carlos Santa Cruz" → CARLOS A CRUZ, Victor 2026-10-08).
        const mismatch = !looksLikeOrganization(name) && !looksLikeOrganization(pr.requestedName || "") && exportIdentityMismatch(pr.requestedName, name);
        // A dentist: the server already decided each contract's dental cell (dental.cellsByContract) —
        // the same words as the chat grid, never the medical directories (Gerry Cabrera, 2026-10-19).
        const dentalCells = pr.dental && pr.dental.cellsByContract;
        const statuses = dentalCells
          ? plans.map((p) => {
            const c = (String(p.planId || p.id || "").toUpperCase().match(/^([HR]\d{4})/) || [])[1] || "";
            const cell = dentalCells[c] || "❔ check dental directory";
            const hit = CHAT_CELL_STATUS.find(([re]) => re.test(cell));
            return (hit ? (typeof hit[1] === "function" ? hit[1](cell) : hit[1]) : "") || NETWORK_NOT_CONFIRMED;
          })
          : plans.map(
            (p) => (mismatch ? "" : statusFromProviderNetworks(p, networks, { missIsUnknown })) || (pr.status === "timeout" ? NETWORK_TIMED_OUT : NETWORK_NOT_CONFIRMED)
          );
        const askedLabel = cleanProviderDisplayName(pr.requestedName || name);
        const registryLabel = cleanProviderDisplayName(name);
        // She typed part of the name ("Marcus St") and the registry has all of it → show the full name.
        // A different person → "Dr. Carlos A Cruz (asked: Carlos Santa Cruz)", never her name on his NPI.
        const display = !pr.requestedName ? registryLabel
          : mismatch ? `${registryLabel} (you asked ${askedLabel.replace(/^Dr\. /, "")}) — confirm match`
            : askedWordsIn(pr.requestedName, name) ? registryLabel : askedLabel;
        const row = {
          name: display,
          statuses,
          byPlanId: byPlanIdFromStatuses(statuses, plans),
          // A different person's directory hits must not be re-read into In/Out further down.
          networks: mismatch ? [] : networks,
        };
        if (mismatch) row.identityPending = "mismatch";
        const npi = String(pr.npi || "").replace(/\D/g, "");
        if (npi.length === 10) row.npi = npi;
        // The registry's name for the requested one ("Rawan Jumean-Haddad" → RAWAN H JUMEAN) is an alias.
        row.aliases = [...new Set([registryLabel, askedLabel].filter((a) => a && a !== display))];
        if (!row.aliases.length) delete row.aliases;
        out.push(row);
      });
    });
    // Lookups arrive oldest first: a re-run of the same doctor (or the corrected spelling)
    // supersedes the earlier run plan by plan (Gail: Rincon Buendia re-run → In on Humana).
    let rows = [];
    out.forEach((r) => {
      const one = normalizeDoctors([r], plans)[0];
      if (one) rows = foldDoctorsLatestWins(rows, [one], plans);
    });
    return rows;
  }

  function personNameParts(name) {
    let s = String(name || "")
      .replace(/^(dr\.?|doctor)\s+/i, "")
      .replace(/,?\s*(m\.?d\.?|d\.?o\.?|ph\.?d\.?)\.?$/i, "")
      .replace(/\bnpi[:\s]*\d+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!s) return { first: "", last: "" };
    if (s.includes(",")) {
      const bits = s.split(",");
      const last = (bits[0] || "").toLowerCase().replace(/[^a-z]/g, "");
      const first = (bits[1] || "").trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
      return { first, last };
    }
    const parts = s.split(/\s+/).filter(Boolean);
    const last = (parts[parts.length - 1] || "").toLowerCase().replace(/[^a-z]/g, "");
    // "Dr. Krajewski" has no first name — not first initial "k".
    const first = parts.length > 1 ? (parts[0] || "").toLowerCase().replace(/[^a-z]/g, "") : "";
    return { first, last };
  }

  function doctorIdentityKey(name) {
    const raw = String(name || "");
    const clinic = raw.toLowerCase();
    if (/miami\s+neurology|neurology.*rehab|mnrs/.test(clinic)) return "clinic:miami-neurology-rehab";
    const { first, last } = personNameParts(raw);
    if (!last || last.length < 3) return "";
    return "person:" + last + (first ? ":" + first[0] : "");
  }

  function preferredDoctorName(a, b) {
    const score = (n) => {
      const s = String(n || "");
      let pts = 0;
      if (/^Dr\.\s+[A-Z][a-z]+\s+[A-Z][a-z]+/.test(s)) pts += 6;
      if (/^Dr\.\s+[A-Z][a-z]/.test(s)) pts += 3;
      if (/[a-z]/.test(s)) pts += 2;
      if (/,/.test(s) && !/[a-z]/.test(s)) pts -= 4;
      if (/neurology|rehab/i.test(s) && s.length < 48) pts += 2;
      if (s.length > 48) pts -= 2;
      return pts;
    };
    return score(a) >= score(b) ? a : b;
  }

  // ─── one row per doctor: aliases, spelling fixes, NPI ─────────────────────────
  const DOCTOR_CRED_RE = /^(md|do|np|pa|pac|rn|aprn|arnp|dds|dmd|dpm|od|dc|pharmd|phd|fnp|dnp|facc|facp|facs|mph|mba|jr|sr|ii|iii|iv)$/i;

  function doctorNameWords(name) {
    let s = String(name || "")
      .replace(/^\s*(?:dr\.?|doctor)\s*/i, "")
      .replace(/\bnpi\b[\s#:]*\d*/gi, " ")
      .replace(/\b\d+\b/g, " ")
      .replace(/\([^)]*\)/g, " ");
    if (s.indexOf(",") >= 0) {
      const bits = s.split(",").map((b) => b.trim()).filter(Boolean);
      const isCred = (b) => b.split(/\s+/).every((w) => DOCTOR_CRED_RE.test(w.replace(/[.\-]/g, "")));
      const rest = bits.slice(1).filter((b) => !isCred(b));
      // "MARGOLESKY, JASON" → "JASON MARGOLESKY"; "Jerry Martel, M.P.H." → "Jerry Martel".
      s = rest.length && bits[0].split(/\s+/).length === 1 ? rest.join(" ") + " " + bits[0] : [bits[0]].concat(rest).join(" ");
    }
    return s
      .split(/\s+/)
      .map((w) => w.replace(/[^A-Za-z'\-.]/g, "").replace(/^[.'-]+|[.'-]+$/g, ""))
      .filter((w) => w && !DOCTOR_CRED_RE.test(w.replace(/[.\-]/g, "")));
  }

  function doctorIdentity(name, npi) {
    const words = doctorNameWords(name).map((w) => w.toLowerCase().replace(/[.']/g, ""));
    const first = words.length > 1 ? words[0] : "";
    const surnames = [];
    const initials = [];
    words.slice(words.length > 1 ? 1 : 0).forEach((w) => {
      if (w.length === 1) {
        initials.push(w);
        return;
      }
      w.split("-").filter((x) => x.length >= 2).forEach((x) => surnames.push(x));
    });
    const n = String(npi || "").replace(/\D/g, "");
    return { first, surnames, initials, npi: n.length === 10 ? n : "", org: looksLikeOrganization(name) };
  }

  function editDistanceAtMost1(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        i += 1;
        j += 1;
        continue;
      }
      edits += 1;
      if (edits > 1) return false;
      if (a.length > b.length) i += 1;
      else if (b.length > a.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }

  // "Eli" ~ "Elie", "Rowan" ~ "Rawan" (one-letter typo), "J" ~ "Jason". "Jose" vs "Josefina" stays apart.
  function firstNamesCompatible(a, b) {
    if (!a || !b) return true;
    if (a === b) return true;
    if (a.length === 1 || b.length === 1) return a[0] === b[0];
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    if (short.length >= 3 && long.indexOf(short) === 0 && long.length - short.length <= 2) return true;
    return short.length >= 4 && editDistanceAtMost1(a, b);
  }

  /** Same person? NPI decides when both rows have one; else a shared surname part + compatible first name. */
  function sameDoctorIdentity(a, b) {
    if (!a || !b) return false;
    if (a.npi && b.npi) return a.npi === b.npi;
    if (a.org || b.org) return false;
    const shared = a.surnames.some((x) => x.length >= 3 && b.surnames.indexOf(x) >= 0);
    if (!shared) return false;
    return firstNamesCompatible(a.first, b.first);
  }

  function doctorDisplayScore(name) {
    const s = String(name || "").replace(/^\s*(?:dr\.?|doctor)\s+/i, "");
    const words = doctorNameWords(s);
    let pts = 0;
    if (/[a-z]/.test(s)) pts += 4;
    if (/,/.test(s) && !/[a-z]/.test(s)) pts -= 4;
    words.forEach((w) => {
      if (w.length === 1 || /^[A-Za-z]\.$/.test(w)) pts += 0.5;
      else pts += w.split("-").filter(Boolean).length;
    });
    if (s.length > 48) pts -= 2;
    return pts;
  }

  /** Index of the existing row this doctor belongs to, or -1. A last-name-only row merges only when unambiguous. */
  function findDoctorGroup(rows, doc) {
    const ident = doctorIdentity(doc.name, doc.npi);
    if (ident.org || !ident.surnames.length) {
      const key = doctorIdentityKey(doc.name) || String(doc.name || "").toLowerCase();
      return rows.findIndex((r) => (doctorIdentityKey(r.name) || String(r.name || "").toLowerCase()) === key);
    }
    const hits = [];
    rows.forEach((r, i) => {
      if (sameDoctorIdentity(ident, doctorIdentity(r.name, r.npi))) hits.push(i);
      else if (Array.isArray(r.aliases) && r.aliases.some((a) => sameDoctorIdentity(ident, doctorIdentity(a, r.npi)))) hits.push(i);
    });
    if (!hits.length) return -1;
    if (hits.length === 1) return hits[0];
    // NPI match beats a fuzzy name match; otherwise ambiguous → its own row.
    const byNpi = hits.filter((i) => ident.npi && rows[i].npi === ident.npi);
    return byNpi.length === 1 ? byNpi[0] : -1;
  }

  function mergeStatusPair(prev, incoming) {
    // Two sources disagree (one In, one Out) → never pick one silently.
    if ((prev === NETWORK_IN && incoming === NETWORK_OUT) || (prev === NETWORK_OUT && incoming === NETWORK_IN)) {
      return NETWORK_NEED_MORE;
    }
    if (prev === NETWORK_IN || prev === NETWORK_OUT) return prev;
    if (incoming === NETWORK_IN || incoming === NETWORK_OUT) return incoming;
    if (prev === NETWORK_NEED_MORE || incoming === NETWORK_NEED_MORE) {
      return prev === NETWORK_NEED_MORE ? prev : incoming;
    }
    return prev || incoming;
  }

  function mergeDoctorLists(lists, plans) {
    const rows = [];
    (lists || []).forEach((list) => {
      normalizeDoctors(list, plans).forEach((doc) => {
        const idx = findDoctorGroup(rows, doc);
        if (idx < 0) {
          doc.aliases = [doc.name];
          rows.push(doc);
          return;
        }
        const prev = rows[idx];
        prev.aliases = (prev.aliases || [prev.name]).concat(doc.name);
        const pick = preferredDoctorName(prev.name, doc.name);
        // Same person under two spellings: keep the fuller name ("Elie R Haddad" over "Eli Haddad").
        prev.name =
          doctorIdentityKey(prev.name) === doctorIdentityKey(doc.name) || looksLikeOrganization(prev.name)
            ? pick
            : doctorDisplayScore(doc.name) > doctorDisplayScore(prev.name)
              ? doc.name
              : prev.name;
        if (!prev.npi && doc.npi) prev.npi = doc.npi;
        prev.byPlanId = mergeByPlanIdMaps(prev.byPlanId, doc.byPlanId);
        prev.statuses = plans.map((p, i) => {
          const fromMap = normalizeNetworkStatus(lookupPlanStatus(prev.byPlanId, p));
          return mergeStatusPair(mergeStatusPair(prev.statuses[i], doc.statuses[i]), fromMap) || NETWORK_NOT_CONFIRMED;
        });
        prev.byPlanId = mergeByPlanIdMaps(prev.byPlanId, byPlanIdFromStatuses(prev.statuses, plans));
      });
    });
    return rows;
  }

  /**
   * Fold doctor rows where the LATER result wins per plan (a re-run supersedes an earlier
   * run of the same doctor). A later Not confirmed / timeout never erases an earlier In/Out.
   */
  function foldDoctorsLatestWins(base, incoming, plans, opts) {
    // opts.conflict === "needMore": rows from DIFFERENT sources (saved payload / chat text vs a
    // live lookup) keep the old rule — an In-vs-Out disagreement exports as Need more info.
    const conflictRule = Boolean(opts && opts.conflict === "needMore");
    const rows = (base || []).slice();
    (incoming || []).forEach((doc) => {
      if (!doc || !doc.name) return;
      const idx = findDoctorGroup(rows, doc);
      if (idx < 0) {
        rows.push(Object.assign({}, doc, { aliases: [doc.name].concat(doc.aliases || []) }));
        return;
      }
      const prev = rows[idx];
      prev.aliases = (prev.aliases || [prev.name]).concat(doc.name);
      if (doctorDisplayScore(doc.name) > doctorDisplayScore(prev.name)) prev.name = doc.name;
      if (!prev.npi && doc.npi) prev.npi = doc.npi;
      prev.statuses = plans.map((p, i) => {
        const was = normalizeNetworkStatus(prev.statuses && prev.statuses[i]) || NETWORK_NOT_CONFIRMED;
        const now = normalizeNetworkStatus(doc.statuses && doc.statuses[i]);
        if (conflictRule) return mergeStatusPair(was === NETWORK_NOT_CONFIRMED ? "" : was, now) || NETWORK_NOT_CONFIRMED;
        if (now === NETWORK_IN || now === NETWORK_OUT) return now;
        if (now === NETWORK_NEED_MORE && was === NETWORK_NOT_CONFIRMED) return now;
        return was;
      });
      prev.byPlanId = byPlanIdFromStatuses(prev.statuses, plans);
    });
    return rows;
  }

  // ─── names the AGENT typed (never Max's replies) ─────────────────────────────
  const SPECIALTY_WORD_RE = /\b(?:pcp|primary\s+care|primary|neuro\w*|endo\w*|rheum\w*|cardio\w*|gastro\w*|gi|derm\w*|ophthal\w*|onco\w*|uro\w*|nephro\w*|pulmo\w*|podiat\w*|psych\w*|ortho\w*|ent|ob\/?gyn|gyn\w*|allerg\w*|hemat\w*|internist|surgeon|specialist|dentist|optometrist|doctor|dr)\b\.?/gi;

  /** Doctor names (and NPIs) from her own messages, oldest first. Used to back and name rows. */
  function userDoctorAliases(userText) {
    const out = [];
    const t = String(userText || "");
    // "Elie R Haddad, NPI 1740242361" — tie the NPI to the name before it.
    const npiFor = {};
    for (const m of t.matchAll(/([A-Za-z][A-Za-z'.\- ]{2,60}?)\s*,?\s*\bNPI\b\s*#?:?\s*(\d{10})/gi)) {
      const key = doctorNameWords(m[1].replace(SPECIALTY_WORD_RE, " ").replace(/^.*\b(?:correct|is|=)\s*:?\s*/i, "")).join(" ").toLowerCase();
      if (key) npiFor[key] = m[2];
    }
    let pos = 0;
    t.split(/(\n|,|;|=|:|\bis\s+correct\b|\band\b|\bor\b)/i).forEach((seg) => {
      const at = pos;
      pos += seg.length;
      const cleaned = seg
        .replace(/\bnpi\b[\s#:]*\d*/gi, " ")
        .replace(/\d+/g, " ")
        .replace(/^\s*(?:this|that|it)\s+(?:is|was)\s+(?:the\s+)?(?:correct|right)(?:\s+one)?\s*/i, " ")
        .replace(/\b(?:dr|dra|doctor)\.?\s*/gi, " ")
        .replace(SPECIALTY_WORD_RE, " ")
        .replace(/\s+/g, " ")
        .trim();
      const words = cleaned.split(/\s+/).filter(Boolean);
      if (words.length < 2 || words.length > 4) return;
      if (!words.every((w) => /^[A-Za-z][A-Za-z'.-]*$/.test(w))) return;
      if (DOCTOR_TEMPLATE_RE.test(cleaned)) return;
      const key = doctorNameWords(cleaned).join(" ").toLowerCase();
      out.push({ name: cleaned, npi: npiFor[key] || "", at });
    });
    return out;
  }

  function doctorUserBacked(doc, aliases) {
    const ident = doctorIdentity(doc && doc.name, doc && doc.npi);
    return (aliases || []).some((a) => sameDoctorIdentity(ident, doctorIdentity(a.name, a.npi)));
  }

  function titleCaseName(name) {
    const s = String(name || "").trim();
    if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
    return s.toLowerCase().replace(/(^|[\s\-'])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  }

  /** Her correction names the row: when she typed 2+ spellings of one doctor, her latest wins ("rawan jumean-haddad"). */
  function applyUserDoctorNames(doctors, aliases) {
    (doctors || []).forEach((doc) => {
      if (!doc || looksLikeOrganization(doc.name)) return;
      const ident = doctorIdentity(doc.name, doc.npi);
      const mine = (aliases || []).filter((a) => {
        const ai = doctorIdentity(a.name, a.npi);
        if (sameDoctorIdentity(ident, ai)) return true;
        return (doc.aliases || []).some((x) => sameDoctorIdentity(doctorIdentity(x, doc.npi), ai));
      });
      const distinct = [...new Set(mine.map((a) => doctorNameWords(a.name).join(" ").toLowerCase()))];
      if (distinct.length < 2) return;
      const latest = mine.slice().sort((a, b) => a.at - b.at)[mine.length - 1];
      doc.name = "Dr. " + titleCaseName(doctorNameWords(latest.name).join(" "));
    });
    return doctors;
  }

  // Doctor `statuses` arrays are positional (one per plan column). When copies of the same
  // contract-PBP collapse, fold each group's statuses into the surviving column so In/Out
  // stays on the right plan instead of shifting left.
  function realignDoctorStatuses(doctors, originalPlans, keptPlans) {
    if (!Array.isArray(doctors) || !doctors.length) return doctors;
    const orig = originalPlans || [];
    const kept = keptPlans || [];
    const origKeys = orig.map((p) => planColumnId(p));
    const keptKeys = kept.map((p) => planColumnId(p));
    // Same length is not the same set: dropping CarePlus and adding Humana kept 3 columns
    // and mapped CarePlus's In/Out onto Humana (Joan Benjamin, 2026-11-19).
    if (origKeys.length === keptKeys.length && origKeys.every((k, i) => k === keptKeys[i])) return doctors;
    const groupIdx = kept.map((k) => {
      const key = planColumnId(k);
      return orig.map((p, i) => (planColumnId(p) === key ? i : -1)).filter((i) => i >= 0);
    });
    return doctors.map((d) => {
      if (!d || typeof d === "string") return d;
      const hasPositional = Array.isArray(d.statuses) && d.statuses.length === orig.length;
      const statuses = hasPositional
        ? groupIdx.map((idxs) =>
            idxs.reduce((acc, i) => mergeStatusPair(acc, normalizeNetworkStatus(d.statuses[i]) || d.statuses[i]), "") || ""
          )
        : d.statuses;
      return Object.assign({}, d, {
        statuses,
        byPlanId: d.byPlanId || d.statusByPlanId || {},
      });
    });
  }

  function normalizeExportPayload(plansOrPayload, meta) {
    const extra = meta && typeof meta === "object" ? meta : {};
    const uniq = (list) => uniquePlansByContractPbp(list);
    if (Array.isArray(plansOrPayload)) {
      return { plans: uniq(plansOrPayload), ...extra };
    }
    if (plansOrPayload && typeof plansOrPayload === "object") {
      const plans = Array.isArray(plansOrPayload.plans) ? plansOrPayload.plans : [];
      // A payload built from the table on screen keeps that column order (UHC, DrMax, DrSelect); the
      // preferred-order sort re-ordered it and then mapped the doctors' positional statuses onto the wrong plans.
      const ordered = plansOrPayload.keepPlanOrder === true ? uniquePlansKeepOrder(plans) : uniq(plans);
      // Her CURRENT plan is always the first column, in every export (Edward Kennedy, 2026-10-17: current UHC
      // H5420-001 came out after Humana H1036-054C because the preferred-order sort / saved order won).
      const kept = currentPlanFirst(ordered, plansOrPayload.currentPlanIds || extra.currentPlanIds);
      const aligned = realignDoctorStatuses(plansOrPayload.doctors, plans, kept);
      const out = {
        ...plansOrPayload,
        plans: kept,
        doctors: normalizeDoctors(aligned, kept),
        ...extra,
      };
      out.terminatingPlan = sanitizeTerminatingPlan(out.terminatingPlan, out.threadText || extra.threadText);
      if (isMuskatContext(out.threadText, out) && !out.skipMuskatLock) {
        applyMuskatLockedFacts(out);
        out.terminatingPlan = sanitizeTerminatingPlan(out.terminatingPlan, out.threadText);
      }
      return out;
    }
    return { plans: [], ...extra };
  }

  function isMuskatContext(text, extras) {
    const t = [text, extras && extras.clientName, extras && extras.lockedClient].filter(Boolean).join(" ");
    return /\bmuskat\b/i.test(t);
  }

  function pickCatalogPlan(catalog, id, county) {
    const list = Array.isArray(catalog) ? catalog : [];
    const want = String(id || "").toUpperCase().replace(/\s+/g, "").split("/")[0];
    const match = (p) => {
      const pid = String(p.planId || "").toUpperCase().replace(/\s+/g, "").split("/")[0];
      const raw = String(p.id || "").toUpperCase().replace(/\s+/g, "").split("/")[0];
      return pid === want || raw === want;
    };
    if (county) {
      const hit = list.find((p) => match(p) && p.county === county);
      if (hit) return hit;
    }
    return list.find(match) || null;
  }

  function exportCountyFromText(text) {
    const t = String(text || "");
    const lines = t.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      const zips = [...String(line).matchAll(/\b(3\d{4})\b/g)].map((x) => x[1]);
      for (let z = zips.length - 1; z >= 0; z--) {
        const n = Number(zips[z]);
        if (n === 33004 || n === 33009 || (n >= 33019 && n <= 33029) || (n >= 33060 && n <= 33077) || (n >= 33301 && n <= 33394) || (n >= 33441 && n <= 33443)) return "Broward";
        if ((n >= 33010 && n <= 33018) || (n >= 33030 && n <= 33039) || (n >= 33054 && n <= 33056) || (n >= 33090 && n <= 33092) || (n >= 33101 && n <= 33299)) return "Miami-Dade";
      }
      if (/\bbroward\b/i.test(line) && !/miami|dade/i.test(line)) return "Broward";
      if (/\bmiami[- ]?dade\b/i.test(line) && !/broward/i.test(line)) return "Miami-Dade";
    }
    return "";
  }

  function canonicalize2027ComparisonPlans(plans, text, catalog) {
    const t = String(text || "");
    const county = exportCountyFromText(t);
    const muskat = isMuskatContext(t);
    const coreHumana = muskat || /\bcore\s+humana\b/i.test(t);
    const wantsGiveback = /\bgive\s*back\b/i.test(t) && !muskat && !coreHumana;
    let out = (plans || []).map((p) => {
      const id = displayContractPbp(p);
      const mapped = DOCTORS_PBP_2027[id];
      if (mapped) {
        return pickCatalogPlan(catalog, mapped, p.county || county) || Object.assign({}, p, {
          planId: mapped,
          id: mapped,
          planName: mapped === "H4140-023" ? "Doctors DrSelect-SFL" : p.planName,
        });
      }
      if (coreHumana && id === "H1036-305" && !wantsGiveback) {
        return pickCatalogPlan(catalog, "H1036-054C", p.county || county) || p;
      }
      const base = String(id || "").split("/")[0];
      if (base && base !== id) {
        return pickCatalogPlan(catalog, base, p.county || county) || Object.assign({}, p, { planId: base, id: base });
      }
      return p;
    });
    return out;
  }

  function currentPlansMatchMuskatLock(plans) {
    const have = (plans || []).map((p) => String(displayContractPbp(p) || "").toUpperCase());
    if (have.length !== MUSKAT_PLAN_IDS.length) return false;
    return MUSKAT_PLAN_IDS.every((id) => have.includes(id));
  }

  function muskatComparisonUhcId(plans) {
    const have = [
      ...new Set((plans || []).map((p) => compactContractPbp(p && (p.planId || p.id))).filter(Boolean)),
    ];
    const humana = have.includes("H1036-054C") || have.includes("H1036-054");
    const doctors = have.includes("H4140-023") || have.includes("H4140-012");
    if (!humana || !doctors) return "";
    if (have.includes("H5420-001")) return "H5420-001";
    if (have.includes("H5420-014")) return "H5420-014";
    return "";
  }

  function remapLockedDrugPlanIds(drugs, uhcId) {
    const dest = String(uhcId || "H5420-014").toUpperCase();
    return (drugs || []).map((d) => {
      const map = Object.assign({}, d.byPlanId || {});
      if (dest !== "H5420-014" && map["H5420-014"] && !map[dest]) {
        map[dest] = map["H5420-014"];
      }
      return Object.assign({}, d, { byPlanId: map });
    });
  }

  function sameExportPlanSet(a, b) {
    const ids = (list) =>
      dedupeComparisonPlans(list)
        .map((p) => String(displayContractPbp(p) || p.planId || p.id || "").toUpperCase().replace(/\s+/g, "").split("/")[0])
        .filter(Boolean)
        .sort()
        .join("|");
    const left = ids(a);
    return Boolean(left) && left === ids(b);
  }

  function planColumnId(plan) {
    return compactContractPbp(plan && (plan.planId || plan.id));
  }

  function planColumnSlot(id) {
    const s = String(id || "").toUpperCase();
    if (s === "H5420-001" || s === "H5420-014") return "H5420-UHC";
    if (s === "H4140-023" || s === "H4140-012") return "H4140-DOCTORS";
    if (s === "H1036-054C" || s === "H1036-054") return "H1036-HUMANA";
    return s;
  }

  function citedPlanIdsFromText(text) {
    const re = new RegExp(CMS_PLAN_ID_RE.source, "gi");
    return [
      ...new Set(
        (String(text || "").match(re) || []).map((s) => s.replace(/\s+/g, "").toUpperCase().split("/")[0])
      ),
    ];
  }

  function preferPlanForSlot(a, b) {
    const raw = (p) => String((p && (p.planId || p.id)) || "");
    const slashy = (p) => /[\/]/.test(raw(p));
    if (slashy(a) !== slashy(b)) return slashy(a) ? b : a;
    const ia = planColumnId(a);
    const ib = planColumnId(b);
    const rank = (id) => {
      const i = PREFERRED_COLUMN_IDS.indexOf(id);
      return i === -1 ? 50 : i;
    };
    if (rank(ia) !== rank(ib)) return rank(ia) < rank(ib) ? a : b;
    // Do not prefer Miami-Dade when county is unknown — that made Broward-only
    // plans look "not offered" (Ray Harris, 2026-11-12).
    return a || b;
  }

  // One column per distinct contract-PBP. Only a second copy of the SAME ID is dropped;
  // different plans (even same carrier family, e.g. H5420-001 vs H5420-014) all stay.
  /** Her current plan(s) first, everything else in the order given. */
  function currentPlanFirst(plans, currentPlanIds) {
    const list = Array.isArray(plans) ? plans.slice() : [];
    const cur = (Array.isArray(currentPlanIds) ? currentPlanIds : []).map((x) => String(x || "").toUpperCase().slice(0, 9)).filter(Boolean);
    if (!cur.length) return list;
    const key = (p) => String((p && (p.planId || p.id)) || "").toUpperCase().replace(/\s+/g, "").slice(0, 9);
    const first = [];
    cur.forEach((id) => list.forEach((p) => { if (key(p) === id && !first.includes(p)) first.push(p); }));
    return [...first, ...list.filter((p) => !first.includes(p))];
  }

  function uniquePlansByContractPbp(plans, orderIds) {
    const byPbp = new Map();
    (plans || []).forEach((p) => {
      const id = planColumnId(p);
      if (!id) return;
      const prev = byPbp.get(id);
      byPbp.set(id, prev ? preferPlanForSlot(prev, p) : p);
    });
    const list = [...byPbp.values()];
    const hint = (Array.isArray(orderIds) ? orderIds : []).map((id) => String(id || "").toUpperCase().replace(/\s+/g, "").split("/")[0]).filter(Boolean);
    if (hint.length) {
      const rank = (p) => {
        const id = planColumnId(p);
        const i = hint.findIndex((h) => h === id || h.slice(0, 9) === String(id || "").slice(0, 9));
        return i === -1 ? 1000 : i;
      };
      list.sort((a, b) => rank(a) - rank(b));
      return list;
    }
    // Keep first-seen order (the user's input / chat table). Do not reshuffle by PREFERRED_COLUMN_IDS
    // (Zaida: H5420-001, H1036-054C, H4140-023, H4140-022, H1609-093).
    return list;
  }

  // Same de-duplication, but the columns stay in the order given (the order on her screen).
  function uniquePlansKeepOrder(plans) {
    const byPbp = new Map();
    (plans || []).forEach((p) => {
      const id = planColumnId(p);
      if (!id) return;
      const prev = byPbp.get(id);
      byPbp.set(id, prev ? preferPlanForSlot(prev, p) : p);
    });
    return [...byPbp.values()];
  }

  function dedupeComparisonPlans(plans) {
    return uniquePlansByContractPbp(plans);
  }

  function orderComparisonPlans(plans) {
    const list = (plans || []).slice();
    const rank = (p) => {
      const id = planColumnId(p);
      const i = PREFERRED_COLUMN_IDS.indexOf(id);
      return i === -1 ? 100 : i;
    };
    list.sort((a, b) => rank(a) - rank(b));
    return list;
  }

  function keepCurrentComparisonPlans(latest, prior) {
    const current = uniquePlansByContractPbp(latest);
    const remembered = uniquePlansByContractPbp(prior);
    if (!remembered.length) return current;
    if (!current.length) return remembered;
    const slotOf = (p) => planColumnSlot(planColumnId(p));
    const currentSlots = new Set(current.map(slotOf));
    const priorSlots = new Set(remembered.map(slotOf));
    const currentIsSubset = [...currentSlots].every((s) => priorSlots.has(s));
    const overlap = [...currentSlots].filter((s) => priorSlots.has(s)).length;
    const useMemory =
      (currentIsSubset && remembered.length > current.length) ||
      (overlap >= 1 && (currentIsSubset || overlap >= 2));
    if (!useMemory) return current;
    // Carry remembered columns forward, except one superseded by a DIFFERENT plan of the same
    // family that the current thread cites (stale 014 -> stay-put 001). A remembered plan the
    // current thread also cites is kept (current copy preferred), so 001 + 014 together survive.
    const currentById = new Map(current.map((c) => [planColumnId(c), c]));
    const merged = [];
    remembered.forEach((p) => {
      const same = currentById.get(planColumnId(p));
      if (same) {
        merged.push(preferPlanForSlot(p, same));
        return;
      }
      if (currentSlots.has(slotOf(p))) return;
      merged.push(p);
    });
    const have = new Set(merged.map(planColumnId));
    current.forEach((c) => {
      if (!have.has(planColumnId(c))) merged.push(c);
    });
    return uniquePlansByContractPbp(merged);
  }

  function verifiedCell(tier, costShare, coverage) {
    if (coverage === "not_covered") {
      return { verified: true, tier: null, coverage: "not_covered", costShare: null, source: "yahoska_verified_2027" };
    }
    return {
      verified: true,
      tier: tier,
      coverage: "covered",
      costShare: costShare,
      source: "yahoska_verified_2027",
    };
  }

  function muskatLockedDrugs() {
    const nc = {
      "H1036-054C": verifiedCell(null, null, "not_covered"),
      "H4140-023": verifiedCell(null, null, "not_covered"),
      "H5420-014": verifiedCell(null, null, "not_covered"),
    };
    const t1 = {
      "H1036-054C": verifiedCell(1, "$0"),
      "H4140-023": verifiedCell(1, "$0"),
      "H5420-014": verifiedCell(1, "$0"),
    };
    return [
      { name: "Lipitor*", brandNotCovered: true, byPlanId: nc },
      { name: "Atorvastatin (generic)", genericOf: "Lipitor", byPlanId: t1 },
      { name: "Benicar*", brandNotCovered: true, byPlanId: nc },
      { name: "Olmesartan (generic)", genericOf: "Benicar", byPlanId: t1 },
      {
        name: "Lorazepam",
        byPlanId: {
          "H1036-054C": verifiedCell(4, "40%"),
          "H4140-023": verifiedCell(1, "$0"),
          "H5420-014": verifiedCell(2, "$0"),
        },
      },
      {
        name: "Gabapentin",
        byPlanId: {
          "H1036-054C": verifiedCell(2, "$0"),
          "H4140-023": verifiedCell(1, "$0"),
          "H5420-014": verifiedCell(2, "$0"),
        },
      },
      {
        name: "Trintellix",
        byPlanId: {
          "H1036-054C": verifiedCell(4, "40%"),
          "H4140-023": verifiedCell(4, "$55"),
          "H5420-014": verifiedCell(3, "$0"),
        },
      },
      {
        name: "Memantine",
        byPlanId: {
          "H1036-054C": verifiedCell(2, "$0"),
          "H4140-023": verifiedCell(2, "$0"),
          "H5420-014": verifiedCell(2, "$0"),
        },
      },
    ];
  }

  function muskatLockedDoctors() {
    const uhc = { "H5420-001": NETWORK_IN, "H5420-014": NETWORK_IN };
    return [
      { name: "Dr. Alejandro Roca", byPlanId: { "H1036-054C": NETWORK_OUT, "H4140-023": NETWORK_IN, ...uhc } },
      { name: "Dr. Charles J. Kaiser", byPlanId: { "H1036-054C": NETWORK_OUT, "H4140-023": NETWORK_IN, ...uhc } },
      { name: "Dr. William Trattler", byPlanId: { "H1036-054C": NETWORK_OUT, "H4140-023": NETWORK_IN, ...uhc } },
      { name: "Dr. Neeta Jane Erinjeri", byPlanId: { "H1036-054C": NETWORK_IN, "H4140-023": NETWORK_IN, ...uhc } },
    ];
  }

  function applyMuskatLockedFacts(payload, catalog) {
    const uhcId = muskatComparisonUhcId(payload.plans);
    if (!uhcId) {
      return payload;
    }
    payload.clientName = "Mr. and Mrs. Muskat";
    payload.zip = payload.zip || "33176";
    payload.county = payload.county || "Miami-Dade";
    payload.doctors = mergeDoctorLists([muskatLockedDoctors(), payload.doctors], payload.plans);
    // Margolesky + Miami Neurology & Rehab always get a row. If no lookup result reached the
    // export they show "Not confirmed" — never a guessed In/Out.
    [
      ["Dr. Jason Margolesky", /margolesky/i],
      ["Miami Neurology & Rehab", /miami\s+neurology/i],
    ].forEach(([label, re]) => {
      if ((payload.doctors || []).some((d) => re.test(String(d.name || "")))) return;
      const byPlanId = {};
      payload.plans.forEach((p) => {
        byPlanId[displayContractPbp(p)] = NETWORK_NOT_CONFIRMED;
      });
      payload.doctors.push({
        name: label,
        statuses: payload.plans.map(() => NETWORK_NOT_CONFIRMED),
        byPlanId,
      });
    });
    const live = normalizeDrugs(payload.drugs, payload.plans);
    let lockedSrc = muskatLockedDrugs();
    if (uhcId === "H5420-001") {
      lockedSrc = lockedSrc.filter((d) => /lipitor|atorvastatin|benicar|olmesartan/i.test(String(d.name || "")));
    }
    const lockedDrugs = normalizeDrugs(remapLockedDrugPlanIds(lockedSrc, uhcId), payload.plans);
    if (!live.length) {
      payload.drugs = lockedDrugs;
    } else {
      lockedDrugs.forEach((d) => {
        const hit = live.find((x) => {
          const a = String(x.name || "").toLowerCase().replace(/\*+$/, "");
          const b = String(d.name || "").toLowerCase().replace(/\*+$/, "");
          return a === b || (x.genericOf && d.genericOf && String(x.genericOf).toLowerCase() === String(d.genericOf).toLowerCase());
        });
        if (!hit) {
          live.push(d);
          return;
        }
        Object.keys(d.byPlanId || {}).forEach((id) => {
          mergeDrugPlanStatus(hit.byPlanId, id, d.byPlanId[id], payload.plans);
        });
        if (d.brandNotCovered) hit.brandNotCovered = true;
        if (d.genericOf) hit.genericOf = hit.genericOf || d.genericOf;
      });
      payload.drugs = applyKnownGenericSuggestions(live, payload.plans);
    }
    payload.genericOnlyNote = GENERIC_ONLY_NOTE;
    payload.terminatingPlan = sanitizeTerminatingPlan(payload.terminatingPlan, payload.threadText);
    return payload;
  }

  function buildExportPayload(plans, threadText, extras) {
    const extra = extras && typeof extras === "object" ? extras : {};
    const text = String(threadText || extra.threadText || "");
    const catalog = extra.catalog || extra.planCatalog || [];
    const excluded = excludedPlanIdsFromText(text);
    const allResolved = resolveExportPlans(plans, text, extra);
    const kept = allResolved.filter((p) => !excluded.has(String(p.planId || p.id || "").toUpperCase().slice(0, 9)));
    const resolvedPlans = kept.length ? kept : allResolved;
    const clientName = extra.clientName || extractClientName(text);
    const terminatingPlan = extra.explicitTerminating
      ? sanitizeTerminatingPlan(extra.terminatingPlan || extractTerminatingPlan(text), text)
      : extractTerminatingPlan(text);
    const fromLookups = doctorsFromProviderLookups(
      extra.providerLookups || extra.toolResults || extra.doctorsFromTools || [],
      resolvedPlans
    );
    // Doctor rows come from names SHE typed. Names that only appear in Max's replies — his own
    // 'Reply like "X = Dr. Full Name"' template, a candidate he floated — are not rows. Her
    // messages are only known when the chat passes them (userMessages); otherwise unchanged.
    const userMsgs = Array.isArray(extra.userMessages) ? extra.userMessages.map((m) => String(m || "")) : null;
    const userAliases = userMsgs ? userDoctorAliases(userMsgs.join("\n")) : [];
    let textDoctors = extractDoctors(text, resolvedPlans);
    let rememberedDoctors = extra.doctors;
    if (userAliases.length) {
      textDoctors = textDoctors.filter((d) => doctorUserBacked(d, userAliases));
      rememberedDoctors = (Array.isArray(rememberedDoctors) ? rememberedDoctors : []).filter(
        (d) => d && (typeof d === "string" ? doctorUserBacked({ name: d }, userAliases) : doctorUserBacked(d, userAliases))
      );
    }
    // Aliases of one doctor (saved rows, chat text, live lookups) collapse into one row. Within
    // the lookups the latest run already won per plan; across sources In-vs-Out stays Need more info.
    let doctors = foldDoctorsLatestWins(
      mergeDoctorLists([rememberedDoctors, textDoctors], resolvedPlans),
      fromLookups,
      resolvedPlans,
      { conflict: "needMore" }
    );
    if (userAliases.length) applyUserDoctorNames(doctors, userAliases);
    doctors = doctors.map((d) => {
      const row = Object.assign({}, d);
      delete row.aliases;
      return row;
    });
    if (extra.savedDoctors || extra.chatTable) {
      doctors = finalizeExportDoctors(doctors, resolvedPlans, { savedDoctors: extra.savedDoctors, table: extra.chatTable });
    }
    // Drug checks from any earlier turn in the session count too (the meds turn
    // and the final plan answer are often different turns).
    const toolDrugs = [];
    (extra.toolResults || []).forEach((tr) => {
      if (!tr || (tr.tool !== "lookup_formulary" && tr.tool !== "search_drug")) return;
      const o = tr.output || {};
      if (o.drug) toolDrugs.push(o.drug);
      if (Array.isArray(o.drugs)) toolDrugs.push(...o.drugs);
    });
    const fromExtras = normalizeDrugs([...(Array.isArray(extra.drugs) ? extra.drugs : []), ...toolDrugs], resolvedPlans);
    const fromThread = extractDrugs(text, resolvedPlans);
    let drugs = fromExtras.length ? fromExtras : fromThread;
    if (fromExtras.length && fromThread.length) {
      fromThread.forEach((t) => {
        const hit = drugs.find((d) => drugIdentityKey(d.name) === drugIdentityKey(t.name));
        if (!hit) drugs.push(t);
        else {
          Object.keys(t.byPlanId || {}).forEach((id) => {
            mergeDrugPlanStatus(hit.byPlanId, id, t.byPlanId[id], resolvedPlans);
          });
        }
      });
    }
    drugs = foldExportDrugs(settleBrandNotCovered(applyKnownGenericSuggestions(drugs, resolvedPlans)));
    // The on-screen Meds table is the truth (Paula Harris, 2026-10-13: the sheet said "Confirm in Sunfire" /
    // "Not covered" where the screen said "check Medicare.gov"). Chat rows and cells ARE the sheet
    // when the table has real meds — extra lookup rows (generic follow-up, name-only combo) must not
    // appear beside them (Yahoska, 2026-12-01).
    if (extra.chatTable && Array.isArray(extra.chatTable.meds) && extra.chatTable.meds.length) {
      const chatMeds = extra.chatTable.meds.filter((m) => m && !isChatPromptDrugName(m.name) && !isNonDrugName(m.name) && !/^check name$/i.test(String(m.name || "")));
      if (chatMeds.length) {
        drugs = foldExportDrugs(chatMeds.map((m) => {
          const key = drugIdentityKey(m.name);
          const hit = drugs.find((d) => drugIdentityKey(d.name) === key
            || (drugIngredients(d.name).length && drugIngredients(m.name).length
              && drugIngredients(d.name).slice().sort().join("+") === drugIngredients(m.name).slice().sort().join("+")));
          return {
            name: m.name,
            byPlanId: (hit && hit.byPlanId) || {},
            screen: m.byPlan,
          };
        }));
      } else {
        extra.chatTable.meds.forEach((m) => {
          if (!m || isChatPromptDrugName(m.name)) return;
          const key = drugIdentityKey(m.name);
          let hit = drugs.find((d) => drugIdentityKey(d.name) === key);
          if (!hit) { hit = { name: m.name, byPlanId: {} }; drugs.push(hit); }
          hit.screen = m.byPlan;
          if (m.name && hit.name && m.name.length > hit.name.length && m.name.toLowerCase().startsWith(String(hit.name).toLowerCase())) hit.name = m.name;
        });
        drugs = foldExportDrugs(drugs);
      }
    }
    const mineText = (Array.isArray(extra.userMessages) ? extra.userMessages.join("\n") : "") + "\n" + String(extra.latestUserText || "");
    const payload = {
      plans: resolvedPlans,
      clientName: clientName || "",
      terminatingPlan: terminatingPlan || "",
      // Her current plan: the saved workup's, else what she said ("current plan … H5420-001"). First column.
      currentPlanIds: (Array.isArray(extra.currentPlanIds) && extra.currentPlanIds.length ? extra.currentPlanIds : currentPlanIdsFromText(mineText)).map((x) => String(x).toUpperCase().slice(0, 9)),
      doctors,
      drugs,
      zip: extra.zip || "",
      county: extra.county || "",
      threadText: text,
      // What SHE typed (not Max's replies): the only text that can ask for an extra benefit row.
      askText: extra.askText != null ? String(extra.askText) : text,
      sobBenefits: extra.sobBenefits || extra.sobExtras || {},
      keepPlanOrder: extra.planSetFixed === true,
      askedExportSob: extra.askedExportSob === true || askedExportSobBenefits(extra.askText != null ? extra.askText : text),
      showQl: extra.showQl === true || /\bshow quantity limits\b/i.test(mineText),
    };
    if (drugs.some((d) => d.brandNotCovered || /\*$/.test(d.name || "") || d.genericOf)) {
      payload.genericOnlyNote = GENERIC_ONLY_NOTE;
    }
    if (isMuskatContext(text, extra) && !extra.skipMuskatLock) {
      applyMuskatLockedFacts(payload, catalog.length ? catalog : resolvedPlans);
    }
    return payload;
  }

  function comparisonExportFilename(payload, ext) {
    const plans = (payload && payload.plans) || [];
    const ids = plans.map((p) => safeExportPlanId(displayContractPbp(p))).filter(Boolean).join("_");
    const name = payload && payload.clientName
      ? safeExportPlanId(String(payload.clientName).replace(/\s+/g, "_"))
      : "";
    const base = name
      ? name + "_Plan_Comparison" + (ids ? "_" + ids : "")
      : "Plan_Comparison" + (ids ? "_" + ids : "");
    return base + "." + (ext || "xlsx");
  }

  function makeStyle(partial) {
    return partial;
  }

  function buildComparisonModel(plansOrPayload, meta) {
    const payload = normalizeExportPayload(plansOrPayload, meta);
    const plans = payload.plans || [];
    const doctors = normalizeDoctors(payload.doctors, plans);
    const drugs = normalizeDrugs(payload.drugs, plans).length
      ? normalizeDrugs(payload.drugs, plans)
      : extractDrugs(
          typeof payload.threadText === "string" ? payload.threadText : "",
          plans
        );
    const headers = ["", ...plans.map(formatPlanColumnHeader)];
    const aoa = [];
    const merges = [];
    const hyperlinks = [];
    const styles = {};
    const kinds = []; // parallel to aoa: row of cell kinds
    const colCount = headers.length;

    const push = (row, rowKinds, rowStyles) => {
      const r = aoa.length;
      aoa.push(row);
      kinds.push(rowKinds || row.map(() => "text"));
      if (rowStyles) {
        rowStyles.forEach((s, c) => {
          if (s) styles[r + "," + c] = s;
        });
      }
      return r;
    };

    const title = payload.clientName || "";
    if (title) {
      const r = push([title, ...plans.map(() => "")], ["title", ...plans.map(() => "title")]);
      if (colCount > 1) merges.push({ s: { r, c: 0 }, e: { r, c: colCount - 1 } });
      styles[r + ",0"] = makeStyle({
        font: { bold: true, sz: 16, color: { rgb: TITLE_COLOR } },
        alignment: { vertical: "center" },
      });
    }

    if (payload.terminatingPlan) {
      push(
        ["Plan Terminating", payload.terminatingPlan, ...plans.slice(1).map(() => "")],
        ["label", "text", ...plans.slice(1).map(() => "text")]
      );
      const r = aoa.length - 1;
      if (colCount > 2) merges.push({ s: { r, c: 1 }, e: { r, c: colCount - 1 } });
      styles[r + ",0"] = makeStyle({ font: { bold: true } });
    }

    const headerStyle = makeStyle({
      font: { bold: true, color: { rgb: PURPLE_FONT }, sz: 11 },
      fill: { patternType: "solid", fgColor: { rgb: PURPLE } },
      alignment: { wrapText: true, vertical: "center", horizontal: "center" },
    });

    const pushPlanHeaders = () => {
      const r = push(headers, ["label", ...plans.map(() => "header")]);
      for (let c = 1; c < colCount; c++) styles[r + "," + c] = headerStyle;
      styles[r + ",0"] = makeStyle({
        fill: { patternType: "solid", fgColor: { rgb: PURPLE } },
        font: { bold: true, color: { rgb: PURPLE_FONT } },
      });
      return r;
    };

    pushPlanHeaders();

    const pushDoctorSection = () => {
      if (!doctors.length) return;
      const r = push(["Doctors", ...plans.map(() => "")], ["section", ...plans.map(() => "section")]);
      styles[r + ",0"] = makeStyle({
        font: { bold: true, sz: 12 },
        fill: { patternType: "solid", fgColor: { rgb: SECTION_FILL } },
      });
      for (let c = 1; c < colCount; c++) {
        styles[r + "," + c] = makeStyle({ fill: { patternType: "solid", fgColor: { rgb: SECTION_FILL } } });
      }
      doctors.forEach((doc) => {
        const values = [doctorExportLabel(doc), ...doc.statuses];
        const rowKinds = ["label", ...doc.statuses.map((s) => (s === NETWORK_IN || s === "In network*" ? "in" : s === NETWORK_OUT ? "out" : "text"))];
        const rowStyles = [makeStyle({ font: { bold: true } })];
        doc.statuses.forEach((s) => {
          if (s === NETWORK_IN || s === "In network*") {
            rowStyles.push(makeStyle({ font: { color: { rgb: GREEN }, bold: true } }));
          } else if (s === NETWORK_OUT) {
            rowStyles.push(makeStyle({ font: { color: { rgb: RED } } }));
          } else {
            rowStyles.push(null);
          }
        });
        push(values, rowKinds, rowStyles);
      });
    };

    const pushMedicationSection = () => {
      if (!drugs.length) return;
      const r = push(["Medications", ...plans.map(() => "")], ["section", ...plans.map(() => "section")]);
      styles[r + ",0"] = makeStyle({
        font: { bold: true, sz: 12 },
        fill: { patternType: "solid", fgColor: { rgb: SECTION_FILL } },
      });
      for (let c = 1; c < colCount; c++) {
        styles[r + "," + c] = makeStyle({ fill: { patternType: "solid", fgColor: { rgb: SECTION_FILL } } });
      }
      const note = payload.genericOnlyNote || (drugs.some((d) => d.brandNotCovered || /\*$/.test(d.name) || d.genericOf) ? GENERIC_ONLY_NOTE : "");
      if (note) {
        const nr = push([note, ...plans.map(() => "")], ["note", ...plans.map(() => "note")]);
        if (colCount > 1) merges.push({ s: { r: nr, c: 0 }, e: { r: nr, c: colCount - 1 } });
        styles[nr + ",0"] = makeStyle({ font: { italic: true, sz: 9 } });
      }
      drugs.forEach((drug) => {
        const statuses = plans.map((p) => {
          const id = displayContractPbp(p);
          const rawId = String(p.planId || p.id || "");
          return (drug.byPlanId && (drug.byPlanId[id] || drug.byPlanId[rawId] || lookupPlanStatus(drug.byPlanId, p))) || { verified: false };
        });
        const cells = statuses.map((s, i) => {
          const shown = drug.screen && drug.screen[String(displayContractPbp(plans[i]) || "").toUpperCase().slice(0, 9)];
          if (shown && /^⏱|timed\s*out/i.test(String(shown))) return NETWORK_TIMED_OUT;
          if (!shown && drug.timedOut && !(s && (s.verified || s.reason || s.source || s.planId))) return NETWORK_TIMED_OUT;
          const showQl = payload.showQl === true;
          const formatted = formatMedCell(s, plans[i], { showQl: showQl, drugName: drug.name });
          const text = shown && !/Tier|·/.test(String(shown)) ? String(shown) : formatted;
          return showQl ? text : stripQuantityLimits(text);
        });
        const values = [drug.name, ...cells];
        const rowKinds = ["label", ...cells.map((c) => (c === "Unverified" || c === NETWORK_TIMED_OUT ? "pending" : "text"))];
        const rowStyles = [makeStyle({ font: { bold: true } })];
        cells.forEach((c) => {
          rowStyles.push(
            c === "Unverified" || c === NETWORK_TIMED_OUT
              ? makeStyle({ font: { color: { rgb: RED } } })
              : makeStyle({ alignment: { wrapText: true, vertical: "top" } })
          );
        });
        push(values, rowKinds, rowStyles);
      });
    };

    pushDoctorSection();
    pushMedicationSection();
    if (doctors.length || drugs.length) pushPlanHeaders();

    const sobBenefits = payload.sobBenefits || {};
    const askedInfo = askedOffGridBenefits(payload.askText != null ? payload.askText : payload.threadText);
    const askedKeys = {};
    askedInfo.fieldKeys.forEach((k) => {
      askedKeys[k] = true;
    });
    // One "DME" row, whichever field the SOB filled — but only when she asked about DME / a hospital bed.
    if (askedKeys.dmeHospitalBed && anySobField(plans, sobBenefits, "dme")) askedKeys.dme = true;
    const printedExtras = {};
    const printedLabels = {};
    const pushBenefitRow = (label, values, highlight) => {
      // A hospital bed IS durable medical equipment: one "DME" row, never a separate bed row.
      if (printedLabels[label]) return;
      printedLabels[label] = true;
      // No yellow highlight on client sheets (Yahoska 10/5) — plain cells only.
      void highlight;
      const rowKinds = ["label", ...values.slice(1).map((c) => (c === "Unverified" || c === NETWORK_TIMED_OUT ? "pending" : "text"))];
      const rowStyles = [makeStyle({ font: { bold: true } })];
      values.slice(1).forEach((c) => {
        rowStyles.push(
          c === "Unverified"
            ? makeStyle({ font: { color: { rgb: RED } } })
            : makeStyle({ alignment: { wrapText: true, vertical: "top" } })
        );
      });
      push(values, rowKinds, rowStyles);
    };

    FIELD_ROWS.forEach(([label, key]) => {
      if (key === "mspLevels" && !comparisonIncludesDual(plans)) return;
      // Her current plan off the THEI grid (non-commissionable H5216-311): a column, its benefits "Not on grid".
      const values = [label, ...plans.map((p) => (p && p.offGrid ? "Not on grid" : formatBenefitValue(p[key], key)))];
      pushBenefitRow(label, values, HIGHLIGHT_KEYS[key]);
      (SOB_EXTRA_AFTER[key] || []).forEach((extra) => {
        const extraLabel = extra[0];
        const extraKey = extra[1];
        // Only rows she asked for. A lookup that happened to return SNF / hearing aids must not add rows (Yahoska 2026-10-07).
        if (!askedKeys[extraKey]) return;
        printedExtras[extraKey] = true;
        const extraValues = [
          extraLabel,
          ...plans.map((p) => sobFieldValue(p, sobBenefits, extraKey) || "Unverified"),
        ];
        pushBenefitRow(extraLabel, extraValues, false);
      });
    });

    askedInfo.rows.forEach((extra) => {
      const extraLabel = extra[0];
      const extraKey = extra[1];
      if (!extraKey || printedExtras[extraKey]) return;
      printedExtras[extraKey] = true;
      const extraValues = [
        extraLabel,
        ...plans.map((p) => sobFieldValue(p, sobBenefits, extraKey) || "Unverified"),
      ];
      pushBenefitRow(extraLabel, extraValues, false);
    });

    const sobRow = ["Summary of Benefits"];
    const sobKinds = ["label"];
    const sobStyles = [makeStyle({ font: { bold: true } })];
    plans.forEach((p) => {
      const cell = formatSobCell(p);
      sobRow.push(cell.text);
      if (cell.url) {
        sobKinds.push("link");
        sobStyles.push(makeStyle({ font: { color: { rgb: LINK_BLUE }, underline: true } }));
        hyperlinks.push({ r: aoa.length, c: sobRow.length - 1, url: cell.url, text: cell.text });
      } else {
        sobKinds.push("pending");
        sobStyles.push(null);
      }
    });
    push(sobRow, sobKinds, sobStyles);

    const eocRow = ["Evidence of Coverage"];
    const eocKinds = ["label"];
    const eocStyles = [makeStyle({ font: { bold: true } })];
    plans.forEach((p) => {
      const cell = formatEocCell(p);
      eocRow.push(cell.text);
      if (cell.url) {
        eocKinds.push("link");
        eocStyles.push(makeStyle({ font: { color: { rgb: LINK_BLUE }, underline: true } }));
        hyperlinks.push({ r: aoa.length, c: eocRow.length - 1, url: cell.url, text: cell.text });
      } else {
        eocKinds.push("pending");
        eocStyles.push(null);
      }
    });
    push(eocRow, eocKinds, eocStyles);

    return {
      payload,
      title,
      aoa,
      kinds,
      merges,
      hyperlinks,
      styles,
      headers,
      doctors,
      drugs,
      genericOnlyNote: payload.genericOnlyNote || "",
      filenameXlsx: comparisonExportFilename(payload, "xlsx"),
      filenamePdf: comparisonExportFilename(payload, "pdf"),
      cols: [{ wch: 28 }, ...plans.map(() => ({ wch: 36 }))],
    };
  }

  function applySheetExtras(ws, model) {
    ws["!cols"] = model.cols;
    ws["!merges"] = model.merges;
    const rowHeights = model.aoa.map((row, r) => {
      const header = (model.kinds[r] || []).includes("header");
      const wrapped = row.some((cell) => String(cell || "").includes("\n"));
      if (header) return { hpt: 36 };
      if (r === 0 && model.title) return { hpt: 24 };
      // Cells wrap now, so give each row enough lines for its longest cell (column ≈ 34 characters wide).
      const lines = row.reduce((mx, cell, c) => {
        const perLine = c === 0 ? 26 : 34;
        const n = String(cell == null ? "" : cell)
          .split("\n")
          .reduce((sum, part) => sum + Math.max(1, Math.ceil(part.length / perLine)), 0);
        return Math.max(mx, n);
      }, 1);
      if (lines > 1) return { hpt: Math.min(15 * lines + 4, 150) };
      void wrapped;
      return { hpt: 18 };
    });
    ws["!rows"] = rowHeights;
    model.hyperlinks.forEach((h) => {
      const addr = (typeof XLSX !== "undefined" && XLSX.utils ? XLSX.utils.encode_cell({ r: h.r, c: h.c }) : null);
      if (!addr || !ws[addr]) return;
      ws[addr].l = { Target: h.url, Tooltip: h.text || h.url };
    });
    Object.keys(model.styles).forEach((key) => {
      const parts = key.split(",");
      const r = Number(parts[0]);
      const c = Number(parts[1]);
      const addr = typeof XLSX !== "undefined" && XLSX.utils ? XLSX.utils.encode_cell({ r, c }) : null;
      if (!addr || !ws[addr]) return;
      ws[addr].s = model.styles[key];
    });
    applyGridAndCenter(ws, model);
  }

  // Thin grid lines on every table cell and centered text (Yahoska 2026-10-07). The client-name title row keeps its look.
  // Column A (title, section headers, doctor / drug names, benefit labels) is left-aligned (Yahoska, 2026-10-19).
  function applyGridAndCenter(ws, model) {
    if (typeof XLSX === "undefined" || !XLSX.utils) return;
    const cols = (model.headers || []).length;
    const edge = { style: "thin", color: { rgb: "9A9A9A" } };
    model.aoa.forEach((row, r) => {
      if ((model.kinds[r] || [])[0] === "title") {
        const a1 = XLSX.utils.encode_cell({ r, c: 0 });
        if (ws[a1]) ws[a1].s = Object.assign({}, ws[a1].s || {}, { alignment: Object.assign({}, (ws[a1].s || {}).alignment, { horizontal: "left" }) });
        return;
      }
      for (let c = 0; c < cols; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: "s", v: "" };
        const prev = ws[addr].s || {};
        ws[addr].s = Object.assign({}, prev, {
          border: { top: edge, bottom: edge, left: edge, right: edge },
          alignment: Object.assign({}, prev.alignment, { horizontal: c === 0 ? "left" : "center", vertical: "center", wrapText: true }),
        });
      }
    });
    const ref = XLSX.utils.decode_range(ws["!ref"] || "A1");
    ref.e.c = Math.max(ref.e.c, cols - 1);
    ref.e.r = Math.max(ref.e.r, model.aoa.length - 1);
    ws["!ref"] = XLSX.utils.encode_range(ref);
  }

  function getXlsx() {
    if (typeof XLSX !== "undefined") return XLSX;
    if (typeof window !== "undefined" && window.XLSX) return window.XLSX;
    return null;
  }

  function exportComparisonToExcel(plansOrPayload, meta) {
    const X = getXlsx();
    if (!X) {
      if (typeof alert === "function") alert("Export library didn't load -- please refresh and try again.");
      return null;
    }
    const model = buildComparisonModel(plansOrPayload, meta);
    if (!model.payload.plans.length) return null;
    const ws = X.utils.aoa_to_sheet(model.aoa);
    applySheetExtras(ws, model);
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, "Comparison");
    X.writeFile(wb, model.filenameXlsx);
    return model;
  }

  function getJsPdf() {
    const g = typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : {};
    if (g.jspdf && g.jspdf.jsPDF) return g.jspdf.jsPDF;
    if (g.jsPDF) return g.jsPDF;
    return null;
  }

  function exportComparisonToPdf(plansOrPayload, meta) {
    const JsPDF = getJsPdf();
    if (!JsPDF) {
      if (typeof alert === "function") alert("PDF library didn't load -- please refresh and try again.");
      return null;
    }
    const model = buildComparisonModel(plansOrPayload, meta);
    if (!model.payload.plans.length) return null;
    const planCount = model.payload.plans.length;
    const landscape = planCount >= 2;
    const doc = new JsPDF({ orientation: landscape ? "landscape" : "portrait", unit: "pt", format: "letter" });
    const margin = 28;
    let y = 36;
    if (model.title) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(16);
      doc.setTextColor(42, 21, 64);
      doc.text(model.title, margin, y);
      y += 18;
    }
    if (model.payload.terminatingPlan) {
      doc.setFontSize(10);
      doc.setTextColor(40, 40, 40);
      doc.setFont("helvetica", "bold");
      doc.text("Plan Terminating", margin, y);
      doc.setFont("helvetica", "normal");
      doc.text(String(model.payload.terminatingPlan), margin + 110, y);
      y += 14;
    }

    // Use rows from first plan-header onward
    let start = 0;
    for (let i = 0; i < model.aoa.length; i++) {
      if ((model.kinds[i] || [])[1] === "header") {
        start = i;
        break;
      }
    }
    const tableRows = model.aoa.slice(start + 1);
    const tableKinds = model.kinds.slice(start + 1);

    if (typeof doc.autoTable !== "function") {
      // Fallback: simple text table so PDF still downloads
      doc.setFontSize(9);
      model.aoa.forEach((row) => {
        if (y > 560) {
          doc.addPage();
          y = 36;
        }
        doc.text(row.map((c) => String(c || "").replace(/\n/g, " · ")).join("   |   "), margin, y, { maxWidth: 720 });
        y += 14;
      });
      doc.save(model.filenamePdf);
      return model;
    }

    doc.autoTable({
      startY: y + 4,
      head: [model.headers.map((h) => String(h || ""))],
      body: tableRows.map((row) => row.map((c) => String(c == null ? "" : c))),
      theme: "grid",
      styles: { fontSize: 8, cellPadding: 3, valign: "top", overflow: "linebreak" },
      headStyles: { fillColor: [91, 44, 139], textColor: 255, fontStyle: "bold", halign: "center" },
      columnStyles: { 0: { cellWidth: 120, fontStyle: "bold", halign: "left" } },
      didParseCell: function (data) {
        // The first column reads left-aligned, header cell included (matches the Excel column A, 2026-10-19).
        if (data.column.index === 0) data.cell.styles.halign = "left";
        if (data.section !== "body") return;
        const kindRow = tableKinds[data.row.index] || [];
        const kind = kindRow[data.column.index];
        if (kind === "in") {
          data.cell.styles.textColor = [27, 122, 58];
          data.cell.styles.fontStyle = "bold";
        } else if (kind === "out") {
          data.cell.styles.textColor = [155, 28, 60];
        } else if (kind === "highlight") {
          data.cell.styles.fillColor = [255, 242, 168];
        } else if (kind === "section") {
          data.cell.styles.fillColor = [243, 238, 247];
          data.cell.styles.fontStyle = "bold";
        } else if (kind === "header") {
          data.cell.styles.fillColor = [91, 44, 139];
          data.cell.styles.textColor = 255;
          data.cell.styles.fontStyle = "bold";
        } else if (kind === "link") {
          data.cell.styles.textColor = [5, 99, 193];
        }
      },
      didDrawCell: function (data) {
        if (data.section !== "body") return;
        const kindRow = tableKinds[data.row.index] || [];
        if (kindRow[data.column.index] !== "link") return;
        const aoaRow = start + 1 + data.row.index;
        const link = model.hyperlinks.find((h) => h.r === aoaRow && h.c === data.column.index);
        if (link) {
          doc.link(data.cell.x, data.cell.y, data.cell.width, data.cell.height, { url: link.url });
        }
      },
      margin: { left: margin, right: margin },
    });

    doc.save(model.filenamePdf);
    return model;
  }

  function wantsComparisonExport(text) {
    const t = String(text || "");
    return (
      /\b(excel|xlsx|spreadsheet|pdf)\b/i.test(t) ||
      /\bexport\s+(this|it|that|to|as|in)\b/i.test(t) ||
      (/\bside[-\s]?by[-\s]?side\b/i.test(t) && /\b(excel|export|sheet|pdf)\b/i.test(t))
    );
  }

  function wantsExcelExport(text) {
    return wantsComparisonExport(text);
  }

  // "Find the plans that cover the most of her doctors … then the Excel" is a search, not an
  // export: only a message that is mainly an export request may skip the model and re-export the
  // last plans (Maura Soley, 2026-10-07). Everything else runs the full chat; export chips follow.
  const EXPORT_WORK_RE = /\b(find|search|look\s*(?:up|for)|lookup|compare|comparing|suggest|recommend|rank|ranked|ranking|top\s+\d|best|cover(?:s|ing)?|which\s+plans?|what\s+plans?|check|run|show\s+(?:me\s+)?(?:the\s+)?(?:top|best|plans?|other)|include|exclude|instead|switch|swap|add|remove|drop)\b/i;
  function isExportShortcutAsk(text) {
    const t = String(text || "");
    if (!wantsComparisonExport(t)) return false;
    if (citedPlanIdsFromText(t).length > 0) return false;
    if (CARRIER_ASK_RE.test(t)) return false; // names a carrier → new plans, not a re-export
    // Strip the export words themselves ("export this to excel", "side by side pdf") before
    // looking for any other work in the message.
    const rest = t
      .replace(/\b(?:then\s+)?(?:the\s+)?(?:excel|xlsx|spreadsheet|pdf|export(?:\s+(?:this|it|that|to|as|in))?|side[-\s]?by[-\s]?side|download|file|sheet)\b/gi, " ")
      .replace(/\b(?:please|pls|can you|could you|give me|send|make|create|generate|and|or|the|a|an|me|it|this|that|of|for|to|as|in|with|now|thanks?|ok(?:ay)?)\b/gi, " ")
      .replace(/[^A-Za-z0-9]+/g, " ")
      .trim();
    if (EXPORT_WORK_RE.test(t.replace(/\bexport\s+(?:this|it|that)\b/gi, " "))) return false;
    // Long messages carry more than an export ask (doctors, meds, a ZIP …).
    return rest.split(/\s+/).filter(Boolean).length <= 6;
  }

  /** "UHC Preferred Care Preferred MA (H1045-001)" — never "UHC UHC …" when the plan name already starts with the carrier. */
  function planChatLabel(p) {
    const carrier = String((p && p.carrier) || "").trim();
    const name = cleanPlanName((p && (p.planName || p.name)) || "").trim();
    const id = String((p && (p.planId || p.id)) || "").trim();
    const first = (x) => x.toLowerCase().split(/\s+/)[0] || "";
    const carrierShown = !carrier || !name || name.toLowerCase().startsWith(carrier.toLowerCase()) || first(name) === first(carrier) ? "" : carrier + " ";
    return (carrierShown + name).trim() + (id ? " (" + id + ")" : "");
  }

  // ─── the latest chat table is the export's truth (Maura export, 2026-10-07 4:43 PM) ───────────
  const CHAT_CELL_STATUS = [
    [/^✅\s*In\*/, "In network*"],
    [/^✅\s*In\b/, NETWORK_IN],
    [/^❌/, NETWORK_OUT],
    [/^❔\s*unchecked/i, NETWORK_NOT_CONFIRMED],
    [/^❔\s*not confirmed/i, NETWORK_NOT_CONFIRMED],
    [/^❔\s*not in CarePlus/i, NETWORK_NOT_CONFIRMED],
    [/^⏱/, NETWORK_TIMED_OUT],
    [/^❔\s*check dental directory/i, dentalStatusText],
    [/^ℹ️?\s*no dental network/i, dentalStatusText],
  ];
  const ROLE_WORD_RE = /^(?:pcp|primary|care|physician|internist|internal|medicine|family|cardiologist|cardiology|dermatologist|dermatology|ophthalmologist|ophthalmology|optometrist|gynecologist|gynecology|obgyn|ob\/gyn|ob|gyn|neurologist|neurology|endocrinologist|rheumatologist|gastroenterologist|urologist|oncologist|nephrologist|pulmonologist|podiatrist|psychiatrist|orthopedist|orthopedic|surgeon|specialist|dentist|allergist|hematologist|ent)$/i;

  /** Newest assistant message with a doctor × plan table: plan IDs (header order) and each row's cells. */
  function parseChatTables(messages, textFn) {
    const toText = typeof textFn === "function" ? textFn : messageContentToText;
    const list = Array.isArray(messages) ? messages : [];
    const found = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (!m || m.role !== "assistant") continue;
      const t = toText(m.content);
      if (!hasComparisonTable(t)) continue;
      const lines = t.split("\n");
      const h = lines.findIndex((l) => /^\s*\|\s*\**Doctor\**\s*\|/i.test(l));
      if (h < 0) {
        const ids = [...new Set((t.match(/\b[HR]\d{4}-\d{3}[A-Z]?\b/gi) || []).map((x) => x.toUpperCase()))];
        found.push({ at: i, planIds: ids, rows: [] });
        continue;
      }
      const cellsOf = (l) => l.split("|").slice(1, -1).map((c) => c.trim());
      const planIds = cellsOf(lines[h]).slice(1).map((c) => ((c.match(/\b[HR]\d{4}-\d{3}[A-Z]?\b/i) || [])[0] || "").toUpperCase());
      const rows = [];
      for (let k = h + 1; k < lines.length; k++) {
        const l = lines[k];
        if (!/^\s*\|/.test(l)) break;
        if (/^\s*\|\s*-{3}/.test(l)) continue;
        const cells = cellsOf(l);
        if (/^\**Doctors\**$/i.test(cells[0])) break;
        const label = cells[0].replace(/⚠️.*$/, "").trim();
        const npi = (label.match(/\bNPI\s*(\d{10})\b/i) || [])[1] || "";
        const name = label.split(" · ")[0].replace(/\(asked:[^)]*\)/i, "").trim();
        const byPlan = {};
        planIds.forEach((id, j) => {
          const c = cells[j + 1] || "";
          const hit = CHAT_CELL_STATUS.find(([re]) => re.test(c));
          if (id && hit) byPlan[id] = typeof hit[1] === "function" ? hit[1](c) : hit[1];
        });
        rows.push({ name, npi, byPlan });
      }
      // The Meds table in the same reply: the export prints these words, not its own re-read of the lookups.
      const meds = [];
      const mh = lines.findIndex((l) => /^\s*\|\s*\**Drug\**\s*\|/i.test(l));
      if (mh >= 0) {
        const mPlanIds = cellsOf(lines[mh]).slice(1).map((c) => ((c.match(/\b[HR]\d{4}-\d{3}[A-Z]?\b/i) || [])[0] || "").toUpperCase());
        for (let k = mh + 1; k < lines.length; k++) {
          const l = lines[k];
          if (!/^\s*\|/.test(l)) break;
          if (/^\s*\|\s*-{3}/.test(l)) continue;
          const cells = cellsOf(l);
          const byPlan = {};
          mPlanIds.forEach((id, j) => {
            const c = String(cells[j + 1] || "").replace(/^[✅❌❔❓⚠️\s]+/u, "").replace(/\s+/g, " ").trim();
            if (id && c) byPlan[id.slice(0, 9)] = c.charAt(0).toUpperCase() + c.slice(1);
          });
          const medName = cells[0] ? cells[0].replace(/\*+$/, "").trim() : "";
          if (medName && !isChatPromptDrugName(medName) && !/^check name$/i.test(String(cells[1] || ""))) {
            meds.push({ name: medName, byPlan });
          }
        }
      }
      found.push({ at: i, planIds: planIds.filter(Boolean), rows, meds });
    }
    return found;
  }

  /**
   * The table the export prints. A narrow follow-up ("Try Alan Dal Pra" -> one doctor row) must not replace the
   * full table: base = the latest table with the most doctors; later narrower tables only overwrite the rows
   * (same doctor) and plan cells they actually show.
   */
  function latestChatTable(messages, textFn) {
    const found = parseChatTables(messages, textFn);
    if (!found.length) return null;
    const latest = found[0];
    const most = Math.max.apply(null, found.map((f) => f.rows.length));
    if (latest.rows.length >= most) return latest;
    const base = found.find((f) => f.rows.length === most);
    // A newer table over a different plan set (the HMO table, then "only PPOs") is its own table: never merged with
    // the older, wider one — that put the HMO columns back into the PPO export (Robert and Andrea, 2026-10-19).
    if (latest.planIds.length && !latest.planIds.some((id) => id && base.planIds.includes(id))) return latest;
    // She removed doctors after the wide table ("remove Dr. C and D", "without Dr. X"): the newer, smaller table is the truth.
    // Only wording that names a doctor counts ("remove Dr. X", "without Dr. X", "drop Kaiser" where Kaiser is a row
    // in the wide table). Carrier / plan words ("exclude Humana, try Alan Dal Pra") are not a doctor removal.
    const baseNameWords = new Set();
    base.rows.forEach((r) => String(r.name || "").toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z]+/)
      .forEach((w) => { if (w.length >= 3 && !/^(?:asked|npi|confirm|match|dds|dc|md|arnp|aprn|the|and)$/.test(w)) baseNameWords.add(w); }));
    const REMOVE_WORD = /\b(?:remove|removed|drop|dropped|delete|without|take (?:off|out)|get rid of|exclude|no longer(?: seeing)?|not seeing)\s+((?:dr\.?|doctor)\s+)?([a-z][a-z'\-]*)/gi;
    const namesDoctor = (text) => {
      for (const m of String(text || "").matchAll(REMOVE_WORD)) {
        if (m[1]) return true;
        if (baseNameWords.has(m[2].toLowerCase())) return true;
      }
      return false;
    };
    const removedAfter = (messages || []).some((m, idx) => idx > base.at && m && m.role === "user"
      && namesDoctor((typeof textFn === "function" ? textFn : messageContentToText)(m.content)));
    if (removedAfter) return latest;
    // A later "create a comparison with Aetna, Devoted, MedicareMax" / "remove all CarePlus, add Aetna"
    // is a new plan set even when it shares the current-plan ID with the wider workup table. Merging
    // kept the old CarePlus columns on Export / Show benefits (Vilches-Olivera, 2026-11-18).
    const replacedAfter = (messages || []).some((m, idx) => idx > base.at && m && m.role === "user"
      && userReplacesPlanSet((typeof textFn === "function" ? textFn : messageContentToText)(m.content)));
    if (replacedAfter && latest.planIds.length) return latest;
    const key = (r) => String(r.npi || r.name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const rows = base.rows.map((r) => Object.assign({}, r, { byPlan: Object.assign({}, r.byPlan) }));
    found.filter((f) => f.at > base.at).reverse().forEach((f) => {
      f.rows.forEach((nr) => {
        const hit = rows.find((r) => key(r) === key(nr) || (r.npi && r.npi === nr.npi));
        if (hit) Object.assign(hit.byPlan, nr.byPlan);
      });
    });
    const meds = latest.meds && latest.meds.length ? latest.meds : base.meds;
    const planIds = base.planIds.slice();
    latest.planIds.forEach((id) => { if (!planIds.includes(id)) planIds.push(id); });
    return { at: latest.at, planIds: latest.planIds.every((id) => base.planIds.includes(id)) ? base.planIds : planIds, rows, meds };
  }

  /**
   * After the table at `afterIndex`, apply later "create a comparison" / "remove all CarePlus, add Aetna"
   * edits. User IDs first; otherwise the following assistant's cited IDs (chat named the new set).
   */
  function applyThreadPlanSetEdits(ids, messages, toText, afterIndex, o) {
    let set = (ids || []).slice();
    const after = Number(afterIndex) || 0;
    const list = messages || [];
    const nextAssistantIds = (from) => {
      for (let j = from + 1; j < list.length; j++) {
        if (list[j] && list[j].role === "assistant") {
          return citedPlanIdsFromText(toText(list[j].content)).map((x) => normalizeTypedPlanId(x)).filter(Boolean);
        }
      }
      return [];
    };
    const pushIds = (addIds) => {
      (addIds || []).forEach((id) => {
        const n = String(id || "").toUpperCase().slice(0, 9);
        if (n && !set.some((x) => String(x).toUpperCase().slice(0, 9) === n)) set.push(n);
      });
    };
    for (let i = after + 1; i < list.length; i++) {
      const m = list[i];
      if (!m || m.role !== "user") continue;
      const t = toText(m.content);
      const userIds = citedPlanIdsFromText(t).map((x) => normalizeTypedPlanId(x)).filter(Boolean);
      if (userReplacesPlanSet(t) && !PLAN_REMOVE_RE.test(t)) {
        const next = userIds.length ? userIds : nextAssistantIds(i);
        if (next.length) set = next.slice();
        continue;
      }
      if (PLAN_REMOVE_RE.test(t)) {
        const edit = removeAddPlanIds(t);
        if (userIds.length && !PLAN_ADD_RE.test(t)) {
          set = set.filter((id) => !userIds.some((x) => String(id).slice(0, 9) === String(x).slice(0, 9)));
        } else if (PLAN_ADD_RE.test(t)) {
          // Drop only the remove-clause IDs/carrier, then add only the add-clause IDs.
          // Whole-message prefixes used to drop Humana (named as the add) and then
          // pushIds(userIds) put CarePlus back (Joan Benjamin, 2026-11-19).
          if (edit.removeIds.length) {
            set = set.filter((id) => !edit.removeIds.some((x) => String(id).slice(0, 9) === String(x).slice(0, 9)));
          } else if (edit.removePrefixes.length) {
            set = set.filter((id) => !edit.removePrefixes.some((p) => String(id).toUpperCase().indexOf(p) === 0));
          }
          const addIds = edit.addIds.length ? edit.addIds : nextAssistantIds(i);
          pushIds(addIds.filter((id) => !edit.removeIds.some((x) => String(id).slice(0, 9) === String(x).slice(0, 9))));
          continue;
        } else if (carrierPrefixesIn(t).length) {
          set = set.filter((id) => !carrierPrefixesIn(t).some((p) => String(id).toUpperCase().indexOf(p) === 0));
        }
        continue;
      }
      if (PLAN_ADD_RE.test(t)) pushIds(userIds.length ? userIds : nextAssistantIds(i));
    }
    return set;
  }

  /**
   * Plan set to export for "yes all three on the excel" / "add X too": the latest chat table's columns,
   * plus plans she adds in her newest message, with the current plan first. [] when there is no table.
   */
  function exportPlanIdsFromThread(messages, textFn, opts) {
    const o = opts || {};
    const toText = typeof textFn === "function" ? textFn : messageContentToText;
    const tbl = latestChatTable(messages, toText);
    if (!tbl || !tbl.planIds.length) return [];
    const ids = applyThreadPlanSetEdits(tbl.planIds.slice(), messages, toText, tbl.at, o);
    const lastUser = [...(messages || [])].reverse().find((m) => m && m.role === "user");
    const ut = lastUser ? toText(lastUser.content) : "";
    if (/\b(add|include|plus|also|too|as well)\b/i.test(ut)) {
      const edit = removeAddPlanIds(ut);
      const added = (edit.addIds.length ? edit.addIds : citedPlanIdsFromText(ut).map((x) => normalizeTypedPlanId(x)))
        .filter((id) => !edit.removeIds.some((x) => String(id).slice(0, 9) === String(x).slice(0, 9)));
      const addText = (ut.match(/\b(?:add|also|include|too|as\s+well)\b[\s\S]*/i) || [ut])[0];
      const hay = " " + addText.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
      (Array.isArray(o.catalog) ? o.catalog : []).forEach((p) => {
        if (o.county && p.county && p.county !== o.county) return;
        const nm = String(p.planName || "").toLowerCase().replace(/\*+.*$/, "").replace(/[^a-z0-9]+/g, " ").trim();
        if (nm.split(" ").length >= 3 && hay.includes(" " + nm + " ")) added.push(String(p.planId || p.id).toUpperCase().slice(0, 9));
      });
      added.forEach((id) => { if (id && !ids.some((x) => x.slice(0, 9) === id.slice(0, 9))) ids.push(id.slice(0, 9)); });
    }
    const userText = (messages || []).filter((m) => m && m.role === "user").map((m) => toText(m.content)).join("\n");
    let current = (Array.isArray(o.currentPlanIds) && o.currentPlanIds.length ? o.currentPlanIds : currentPlanIdsFromText(userText)).map((x) => String(x).toUpperCase().slice(0, 9)).filter(Boolean);
    // "Current plan (UHC H5420-001, HMO) left out since you asked for PPOs only.": that table has no current-plan
    // column, and neither does its export.
    const leftOut = (messages || []).slice(tbl.at).some((m) => m && m.role === "assistant" && /left out since you asked for/i.test(toText(m.content)));
    if (leftOut) current = current.filter((id) => ids.some((x) => x.slice(0, 9) === id));
    const rest = ids.filter((id) => !current.includes(id.slice(0, 9)));
    return [...current, ...rest];
  }

  /**
   * The chat up to the Export buttons she clicked: that table is the one exported, never a newer table further down
   * (Yahoska, 2026-10-19: the HMO table's Export gave the PPO table). offer = the offer message (matched by tableId,
   * else by identity) or its index. Unknown offer → the whole chat (the newest table, as before).
   */
  function historyForExportOffer(messages, offer) {
    const list = Array.isArray(messages) ? messages : [];
    let at = -1;
    if (typeof offer === "number") at = offer;
    else if (offer && offer.tableId) at = list.findIndex((m) => m && m.role === "offer" && m.tableId === offer.tableId);
    if (at < 0 && offer && typeof offer === "object") at = list.indexOf(offer);
    return at >= 0 && at <= list.length ? list.slice(0, at) : list.slice();
  }

  /**
   * Export doctor rows: saved name / NPI / role (role never inside the name, never "( )"), and the latest
   * chat table's cells for every plan it covers — never recomputed to blanks.
   */
  function finalizeExportDoctors(doctors, plans, opts) {
    const o = opts || {};
    const saved = Array.isArray(o.savedDoctors) ? o.savedDoctors : [];
    const tbl = o.table || null;
    const titleCaseWords = (ws) => ws.map((w) => (w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w)).join(" ");
    const all = (Array.isArray(doctors) ? doctors : []).map((d) => {
      const row = Object.assign({}, d);
      const raw = String(row.name || "");
      const npiInName = (raw.match(/\b(\d{10})\b/) || [])[1] || "";
      let npi = String(row.npi || npiInName || "").replace(/\D/g, "");
      if (npi.length !== 10) npi = "";
      if (looksLikeOrganization(raw)) {
        row.name = raw.replace(/\(\s*(?:npi[\s#:]*\d*)?\s*\)/gi, " ").replace(/\s+/g, " ").trim();
      } else {
        const cleaned = raw.replace(/\(\s*(?:npi[\s#:]*\d*)?\s*\)/gi, " ").replace(/\s+/g, " ").trim();
        const words = doctorNameWords(cleaned);
        const roleWords = [];
        while (words.length > 2 && ROLE_WORD_RE.test(words[words.length - 1].replace(/\.$/, ""))) roleWords.unshift(words.pop());
        if (roleWords.length && !row.role) row.role = roleWords.join(" ");
        row.name = formatDoctorExportName(cleaned, { credential: row.role || row.credential });
      }
      const ident = doctorIdentity(row.name, npi);
      const match = saved.find((s) => s && ((npi && String(s.npi || "") === npi) || sameDoctorIdentity(ident, doctorIdentity(s.name, s.npi))));
      if (match) {
        const sw = doctorNameWords(match.name);
        if (sw.length >= 2) row.name = formatDoctorExportName(match.name, { credential: match.role || match.credential || row.role });
        if (!npi && /^\d{10}$/.test(String(match.npi || ""))) npi = String(match.npi);
        if (match.role) row.role = match.role;
      }
      if (npi) row.npi = npi; else delete row.npi;
      if (tbl && Array.isArray(tbl.rows) && tbl.rows.length) {
        const ident2 = doctorIdentity(row.name, npi);
        const tr = tbl.rows.find((r) => (npi && r.npi === npi) || sameDoctorIdentity(ident2, doctorIdentity(r.name, r.npi)));
        if (tr) {
          row.statuses = (plans || []).map((p, i) => {
            const id = String(p.planId || p.id || "").toUpperCase().slice(0, 9);
            const key = Object.keys(tr.byPlan || {}).find((k) => String(k).toUpperCase().slice(0, 9) === id);
            const chat = key ? tr.byPlan[key] : "";
            const was = (row.statuses || [])[i];
            if (!chat) return was;
            const chatN = normalizeNetworkStatus(chat) || chat;
            const wasN = normalizeNetworkStatus(was);
            // Chat table is the truth — never replace a chat In with Not confirmed.
            if (chatN === NETWORK_NOT_CONFIRMED && wasN === NETWORK_IN) return was;
            return chatN || chat;
          });
          row.byPlanId = Object.assign({}, row.byPlanId || {});
          (plans || []).forEach((p, i) => {
            const id = p.planId || p.id;
            if (id && row.statuses[i]) row.byPlanId[id] = row.statuses[i];
          });
        }
      }
      return row;
    }).concat(tableOnlyRows());
    // The table on screen is the truth: its doctors, in its order, once each. Stale saved rows (a name she corrected,
    // "Yes" / "Confirm Match" glued onto a name) never reach the sheet (Jackie Alexander, 2026-10-13: 12 rows for 10 doctors).
    if (!tbl || !Array.isArray(tbl.rows) || !tbl.rows.length) return all;
    const out = [];
    tbl.rows.forEach((r) => {
      const ident = doctorIdentity(r.name, r.npi);
      const hit = all.find((d) => out.indexOf(d) < 0 && ((r.npi && String(d.npi || "") === r.npi) || sameDoctorIdentity(doctorIdentity(d.name, d.npi), ident)));
      if (!hit) return;
      if (r.npi) {
        const tw = doctorNameWords(r.name);
        if (tw.length >= 2) hit.name = "Dr. " + titleCaseWords(tw);
      }
      out.push(hit);
    });
    return out.length ? out : all;

    // A doctor in the latest chat table that no other source carried still gets its row.
    function tableOnlyRows() {
      if (!tbl || !Array.isArray(tbl.rows)) return [];
      const have = (Array.isArray(doctors) ? doctors : []).map((d) => doctorIdentity(String(d.name || "").replace(/\(\s*\)/g, ""), d.npi));
      return tbl.rows.filter((r) => !have.some((h) => (r.npi && h.npi === r.npi) || sameDoctorIdentity(h, doctorIdentity(r.name, r.npi)))).map((r) => {
        const s0 = saved.find((sv) => sv && ((r.npi && String(sv.npi || "") === r.npi) || sameDoctorIdentity(doctorIdentity(r.name, r.npi), doctorIdentity(sv.name, sv.npi))));
        const words = doctorNameWords((s0 && s0.name) || r.name);
        const row = { name: "Dr. " + titleCaseWords(words), statuses: (plans || []).map((p) => {
          const id = String(p.planId || p.id || "").toUpperCase().slice(0, 9);
          const key = Object.keys(r.byPlan).find((k) => k.slice(0, 9) === id);
          return key ? r.byPlan[key] : NETWORK_NOT_CONFIRMED;
        }) };
        row.byPlanId = {};
        (plans || []).forEach((p, i) => { row.byPlanId[p.planId || p.id] = row.statuses[i]; });
        const npi = r.npi || (s0 && /^\d{10}$/.test(String(s0.npi || "")) ? String(s0.npi) : "");
        if (npi) row.npi = npi;
        if (s0 && s0.role) row.role = s0.role;
        return row;
      });
    }
  }

  /** Sheet label for a doctor row: name + specialty only (never NPI). */
  function doctorExportLabel(doc) {
    const name = String((doc && doc.name) || "").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim();
    const role = String((doc && (doc.role || doc.specialty)) || "").trim();
    const intake = String((doc && (doc.requestedSpecialty || doc.intakeSpecialty)) || "").trim();
    const shown = (role && !/^unknown$/i.test(role)) ? role : (intake || role);
    return name + (shown ? " — " + shown : "");
  }

  // "Show benefits for these plans": every column, looked up by contract-PBP across the WHOLE grid
  // (the client's county copy first), never just the county slice or the ranked subset — H1045-001
  // (her current plan) came back missing on the first try (Maura, 2026-10-07).
  function benefitPlansFor(ids, pool, county) {
    const norm = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    const rows = Array.isArray(pool) ? pool : [];
    const out = [];
    (Array.isArray(ids) ? ids : []).forEach((raw) => {
      const id = String((raw && (raw.planId || raw.id)) || raw || "");
      const key = norm(id);
      if (!key || out.some((p) => norm(p.planId || p.id) === key)) return;
      const hits = rows.filter((p) => norm(p.planId || p.id) === key);
      const mine = county ? hits.filter((p) => p.county === county) : [];
      const row = mine[0] || hits[0];
      if (row) out.push(row);
      else out.push({ planId: id.toUpperCase().slice(0, 9), planName: (raw && raw.planName) || "", carrier: (raw && raw.carrier) || "", missing: true });
    });
    return out;
  }

  const BENEFIT_ROWS = [
    ["Premium", "premium"], ["Part B giveback", "partBGiveback"], ["MOOP", "moop"],
    ["Medical Deductible", "planDeductible"], ["PCP", "pcpCopay"],
    ["Specialist", "specialistCopay"], ["ER", "erCopay"], ["Urgent care", "urgentCareCopay"],
    ["Inpatient", "inpatientHospital"], ["Dental", "dental"], ["Vision", "vision"], ["Hearing", "hearing"],
    ["OTC", "otc"], ["Food / grocery card", "groceryCardDetail"], ["Referral", "referral"],
    ["Chiropractic", "chiropractic"], ["Other", "other"],
    ["SSBCI Chronic Conditions", "ssbciChronicConditions"],
  ];

  /** One side-by-side benefit table for every column (same rows for all plans), from the grid. */
  function benefitsTable(plans, county) {
    const cols = (Array.isArray(plans) ? plans : []).filter(Boolean);
    if (!cols.length) return "";
    const cell = (v) => String(v == null || v === "" ? "—" : v).replace(/\s*\n\s*/g, " · ").replace(/\|/g, "/");
    const head = "| Benefit | " + cols.map((p) => planChatLabel(p).replace(/\|/g, "/")).join(" | ") + " |";
    const sep = "|---|" + cols.map(() => "---").join("|") + "|";
    const rows = BENEFIT_ROWS.map(([label, key]) => "| " + label + " | " + cols.map((p) => (p.missing ? "not on the grid" : cell(p[key]))).join(" | ") + " |");
    const notes = [];
    const away = county ? cols.filter((p) => !p.missing && p.county && p.county !== county) : [];
    if (away.length) notes.push("⚠️ Not offered in " + county + ": " + away.map((p) => (p.planId || p.id) + " (" + p.county + " grid)").join(", ") + ".");
    const missing = cols.filter((p) => p.missing);
    if (missing.length) notes.push("⚠️ Not on the 2027 grid: " + missing.map((p) => p.planId).join(", ") + ".");
    return ["**Benefits — THEI 2027 grid**", "", head, sep].concat(rows, notes.length ? [""].concat(notes) : [], ["", "Full benefits are in the Excel / PDF export."]).join("\n");
  }

  // Lookup results (doctors, formulary, SOB benefits like SNF / DME / hearing aids) arrive on
  // whatever turn Max ran them, often NOT the turn that cites 2+ plan IDs. The UI keeps every
  // result for the whole chat with this helper so the export can still use them.
  function mergeToolResults(prior, incoming, cap) {
    const max = cap > 0 ? cap : 300;
    const out = Array.isArray(prior) ? prior.slice() : [];
    (Array.isArray(incoming) ? incoming : []).forEach((tr) => {
      if (tr && typeof tr === "object") out.push(tr);
    });
    return out.length > max ? out.slice(out.length - max) : out;
  }

  function messageContentToText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part === "string" ? part : (part && part.text) || ""))
        .filter(Boolean)
        .join("\n");
    }
    return String(content || "");
  }

  // Max listing candidates and asking narrowing questions (Medicaid / must-keep /
  // HMO vs PPO) is not a finished comparison — no export offer, no autosave.
  // A reply that draws a doctor / med / benefit × plan table is a finished comparison: the export chips
  // always follow it, even when it also asks a question (Maura, 2026-10-07: Aetna grid had no chips).
  function hasComparisonTable(text) {
    const t = String(text || "");
    return /^\s*\|\s*\**(Doctor|Drug|Med|Medication|Benefit)s?\**\s*\|/im.test(t) && /\b[HR]\d{4}-\d{3}/i.test(t);
  }

  function isNarrowingReply(text) {
    const t = String(text || "");
    if (!/\?/.test(t)) return false;
    if (hasComparisonTable(t)) return false;
    return /medicaid or (an? )?(msp|medicare savings)|must-keep|hmo ok,? or do they need a ppo|once i have (those|these|your answers)|to narrow (it )?(down |to 2)/i.test(t);
  }

  function isExportOnlyAsk(text) {
    const t = String(text || "");
    if (!t || !wantsComparisonExport(t)) return false;
    return citedPlanIdsFromText(t).length < 1 && !askedExportSobBenefits(t);
  }

  function requestUpdatesComparison(text) {
    const t = String(text || "");
    if (!t) return false;
    if (citedPlanIdsFromText(t).length > 0) return true;
    if (askedExportSobBenefits(t)) return true;
    if (/\b(add|also|include|check|look\s*up|lookup|new)\b/i.test(t) && /\b(doctor|dr\.|clinic|drug|meds?|medication|rx|plan)\b/i.test(t)) {
      return true;
    }
    return false;
  }

  function lastUserComparisonAsk(messages, userMessageTextFn) {
    const toText = typeof userMessageTextFn === "function" ? userMessageTextFn : messageContentToText;
    let lastUser = "";
    for (let i = (messages || []).length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.role !== "user") continue;
      const t = toText(m.content);
      if (!t) continue;
      if (!lastUser) lastUser = t;
      if (isExportOnlyAsk(t)) continue;
      return t;
    }
    return lastUser;
  }

  const CARRIER_ASK_RE = /\bdoc?to?r?s?'?\s*(?:health\s*care|healthcare|health|hc|plans?|select)\b|\bdrs?\s*select\b|\bdrmax\b|\bdrselect\b|\bsol[iy]s\b|\b[cd]evoted\b|\bhumana\b|\baetna\b|\buhc\b|\bunited\s*health|\bmedicaremax\b|\bsimply\b|\bwell\s*care\b|\bcare\s*plus\b|\bflorida blue\b|\bhealth\s*sun\b/i;
  const PLAN_SET_VERB_RE = /\b(show|compare|instead|use|switch|swap|look at|what about|how about|wants?|prefers?|only|give me|pull|run|try|create|make|build|did you)\b/i;

  function switchesPlanSet(latest) {
    const t = String(latest || "").replace(/\b(?:doctors?|drs?|providers?)\s*:[^\n]*/gi, " ");
    return /\binstead of (?:these|those|the) plans\b/i.test(t) || (PLAN_SET_VERB_RE.test(t) && CARRIER_ASK_RE.test(t));
  }

  /** She named a new comparison set (or remove-all-X + add-Y), not a doctor-row trim of the same table. */
  function userReplacesPlanSet(text) {
    const t = String(text || "");
    if (!t) return false;
    if (isExclusivePlanSet(t)) return true;
    if (/\binstead of (?:these|those|the) plans\b/i.test(t)) return true;
    if (/\b(?:create|make|build|start)\s+(?:a\s+)?(?:new\s+)?comparison\b/i.test(t)) return true;
    if (/\blet'?s\s+(?:use|do|create|make|compare|go\s+with)\b/i.test(t)) return true;
    if (PLAN_REMOVE_RE.test(t) && PLAN_ADD_RE.test(t)) return true;
    if (/\bremove\s+all\b/i.test(t) && PLAN_ADD_RE.test(t)) return true;
    // Carrier swap of the comparison — not "exclude Humana, try Alan Dal Pra" (doctor lookup).
    if (/\b(?:show|compare|switch|swap|look at|what about|how about|give me|pull|run)\b/i.test(t)
      && CARRIER_ASK_RE.test(t) && !/\b(?:try|dr\.?)\b/i.test(t)) return true;
    return false;
  }

  // "H5420-14-0" / "H5420-14" as agents type them → "H5420-014".
  function normalizeTypedPlanId(raw) {
    const s = String(raw || "").toUpperCase().replace(/\s+/g, "").split("/")[0];
    const m = s.match(/^([HR]\d{4})-?(\d{1,3})([A-Z]?)(?:-\d{1,3})?$/);
    if (!m) return s;
    return m[1] + "-" + m[2].padStart(3, "0") + m[3];
  }

  function typedPlanIds(text) {
    const re = /\b([HR]\d{4})-(\d{1,3})([A-Z]?)(?:-\d{1,3})?\b/gi;
    const out = [];
    for (const m of String(text || "").matchAll(re)) {
      const id = normalizeTypedPlanId(m[0]);
      if (out.indexOf(id) < 0) out.push(id);
    }
    return out;
  }

  const PLAN_ADD_RE = /\b(add|also|include|plus|too|as\s+well|another)\b/i;
  const PLAN_USE_RE = /\b(use|go\s+with|pick|choose|want)\b/i;
  const PLAN_REMOVE_RE = /\b(remove|drop|take\s+off|take\s+out|without|skip|exclude|delete|no\s+longer)\b/i;
  const CARRIER_PREFIXES = [
    { re: /\bhumana\b/i, prefixes: ["H1036", "H7617", "H5216"] },
    { re: /\bhealth\s*sun\b/i, prefixes: ["H5431"] },
    { re: /\bcare\s*plus\b/i, prefixes: ["H1019"] },
    { re: /\bdevoted\b/i, prefixes: ["H1290"] },
    { re: /\bsol[iy]s\b/i, prefixes: ["H0982"] },
    { re: /\baetna\b/i, prefixes: ["H1609"] },
    { re: /\bsimply\b/i, prefixes: ["H5422"] },
    { re: /\bwell\s*care\b/i, prefixes: ["H1032"] },
    { re: /\b(?:uhc|united\s*health)\b/i, prefixes: ["H1045", "H5420"] },
    { re: /\bdoctors?\s+(?:healthcare|health\s*care|drmax|drselect|select|plan)|\bdrs?\s*select\b|\bdrselect\b/i, prefixes: ["H4140"] },
  ];
  function carrierPrefixesIn(text) {
    const t = String(text || "");
    const out = [];
    for (const row of CARRIER_PREFIXES) {
      if (row.re.test(t)) row.prefixes.forEach((p) => { if (out.indexOf(p) < 0) out.push(p); });
    }
    return out;
  }

  /** Split "Remove CarePlus … H1019-006 and add Humana … H1036-054C instead" into drop vs add IDs.
   *  Do not split on "plus" — that is the product suffix in CareOne Plus / Gold Plus. */
  function removeAddPlanIds(text) {
    const t = String(text || "");
    const addVerb = /\b(?:add|also|include|too|as\s+well)\b/i;
    const removeClause = (t.match(/(?:remove|drop|take\s+off|take\s+out|without|skip|exclude|delete|no\s+longer)[\s\S]*?(?=\b(?:add|also|include|too|as\s+well)\b|$)/i) || [""])[0];
    const addAt = t.search(addVerb);
    const addClause = addAt >= 0 ? t.slice(addAt) : "";
    return {
      removeIds: typedPlanIds(removeClause),
      addIds: typedPlanIds(addClause),
      removePrefixes: carrierPrefixesIn(removeClause),
    };
  }

  /** Same exclusive-set wording as comparisonRules.isExclusivePlanSet (kept local so the HTML bundle stays standalone). */
  function isExclusivePlanSet(text) {
    const t = String(text || "");
    if (/\bno other plans\b|\bning[uú]n\s+otro\s+plan\b/i.test(t)) return true;
    const n = (t.match(/\b[HR]\d{4}-\d{3}/gi) || []).length;
    if (/\breplace(?:\s+\w+)?\s+with\b/i.test(t) && n >= 1) return true;
    if (/\bnada\s+m[aá]s\b/i.test(t) && (n >= 1 || /\bplanes?\b/i.test(t))) return true;
    const limit = "(?:only|just|exclusively|sol(?:o|amente)|sólo|ú?nicamente)";
    const filler = "(?:(?:look(?:ing)?|check(?:ing)?|compare|run|show|use|keep|see|at|on|the|these|those|this|that|estos?|esas?)\\s+)*";
    const target = "(?:[HR]\\d{4}-\\d{3}|(?:these|those|the|estos?|esas?)\\s+plans?\\b|planes\\b)";
    if (new RegExp("\\b" + limit + "\\s+" + filler + target, "i").test(t)) return true;
    if (new RegExp("\\b(?:look(?:ing)?|check(?:ing)?|compare|run|show|use|keep|see)\\s+" + limit + "\\s+(?:at\\s+|on\\s+)?" + filler + target, "i").test(t)) return true;
    return false;
  }

  function prependCurrentIds(ids, current) {
    const out = [];
    const add = (id) => {
      const key = String(id || "").toUpperCase();
      if (!key || out.some((x) => x.slice(0, 9) === key.slice(0, 9))) return;
      out.push(id);
    };
    (current || []).forEach(add);
    (ids || []).forEach(add);
    return out;
  }

  /**
   * The plans she is working with NOW, from her own messages only: the latest message that
   * lists 2+ plan IDs sets the columns; later "add/also/too … H…" adds, "remove/drop H…"
   * removes. "look only at A, B, C. No other plans" is current plan + exactly those IDs.
   * A first paste that only names the current plan is not a lock — callers fall back to the
   * table that ranked geographically available alternatives. [] when her messages never listed plans.
   */
  function workingPlanIdsFromUserMessages(messages) {
    let set = null;
    let current = [];
    (messages || []).forEach((raw) => {
      const t = String(raw || "");
      const ids = typedPlanIds(t);
      const curHere = currentPlanIdsFromText(t);
      if (curHere.length) current = curHere;
      const curKeys = current.map((id) => String(id).toUpperCase().slice(0, 9));
      const isCurId = (id) => curKeys.indexOf(String(id).toUpperCase().slice(0, 9)) >= 0;
      if (PLAN_REMOVE_RE.test(t) && set) {
        const edit = removeAddPlanIds(t);
        if (edit.removeIds.length) {
          set = set.filter((id) => edit.removeIds.indexOf(id) < 0);
        } else if (edit.removePrefixes.length) {
          set = set.filter((id) => isCurId(id) || !edit.removePrefixes.some((p) => String(id).toUpperCase().indexOf(p) === 0));
        } else if (ids.length && !PLAN_ADD_RE.test(t)) {
          set = set.filter((id) => ids.indexOf(id) < 0);
        } else {
          const prefixes = carrierPrefixesIn(t);
          if (prefixes.length) {
            set = set.filter((id) => isCurId(id) || !prefixes.some((p) => String(id).toUpperCase().indexOf(p) === 0));
          }
        }
        if (!PLAN_ADD_RE.test(t)) return;
      }
      if (isExclusivePlanSet(t) && ids.length) {
        set = prependCurrentIds(ids, current);
        return;
      }
      if (!ids.length) return;
      if (PLAN_ADD_RE.test(t) && set) {
        const edit = removeAddPlanIds(t);
        const toAdd = edit.addIds.length ? edit.addIds : ids.filter((id) => edit.removeIds.indexOf(id) < 0);
        toAdd.forEach((id) => {
          if (set.indexOf(id) < 0) set.push(id);
        });
        return;
      }
      if (ids.length >= 2) {
        set = ids.slice();
        return;
      }
      if (PLAN_ADD_RE.test(t) || PLAN_USE_RE.test(t)) {
        set = set || [];
        if (set.indexOf(ids[0]) < 0) set.push(ids[0]);
        return;
      }
      // A single current-plan ID is a baseline, not an exclusive working set.
    });
    return set || [];
  }

  /** "Also checked: H4140-023 = same doctor results as H4140-022" — the twin is not its own column. */
  function sameNetworkTwinIds(text) {
    const out = [];
    const re = /\b([HR]\d{4}-\d{3}[A-Z]?)\b[^;.\n]{0,80}?=\s*same doctor results as\b/gi;
    let m;
    while ((m = re.exec(String(text || "")))) out.push(m[1].toUpperCase().slice(0, 9));
    return out;
  }

  /** The plan she is ON ("current plan UHC MedicareMax H5420-001"), from her own words. */
  function currentPlanIdsFromText(text) {
    const ids = [];
    const add = (id) => {
      const k = String(id || "").toUpperCase().slice(0, 9);
      if (k && !ids.includes(k)) ids.push(k);
    };
    // "Current plan: H5420-001" on a loaded workup, plus "Currently on UHC … H5420-001".
    const re = /\b(?:current(?:ly)?(?:\s+plan)?|is\s+on|stay(?:ing)?\s+on|her\s+plan|his\s+plan)\b[^.\n]{0,80}?\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi;
    let m;
    while ((m = re.exec(String(text || "")))) {
      if (/\b(?:with|vs\.?|versus|against|to|and|or|instead)\b/i.test(m[0].slice(0, m[0].length - m[1].length))) continue;
      add(m[1]);
    }
    const line = (String(text || "").match(/^Current plan(?:\(s\))?:\s*(.+)$/m) || [])[1] || "";
    for (const x of line.matchAll(/\b([HR]\d{4}-\d{3}[A-Z]?)\b/gi)) add(x[1]);
    return ids.slice(0, 3);
  }

  /** Drop same-network twins she did not name, and put her current plan first. */
  function tidyExportPlans(resolved, threadText, meta) {
    let list = Array.isArray(resolved) ? resolved.slice() : [];
    const mine = (Array.isArray(meta.userMessages) ? meta.userMessages.join("\n") : "") + "\n" + String(meta.latestUserText || "");
    const key = (p) => String(p.planId || p.id || "").toUpperCase().slice(0, 9);
    const named = new Set(citedPlanIdsFromText(mine).map((x) => String(x).toUpperCase().slice(0, 9)));
    const twins = new Set(sameNetworkTwinIds(threadText));
    if (twins.size) list = list.filter((p) => !twins.has(key(p)) || named.has(key(p)));
    const cur = (Array.isArray(meta.currentPlanIds) && meta.currentPlanIds.length ? meta.currentPlanIds : currentPlanIdsFromText(mine + "\n" + String(threadText || ""))).map((x) => String(x).toUpperCase().slice(0, 9));
    // Standing rule: current plan always first in Excel and PDF, even when the catalog or a later table shuffled the columns.
    if (cur.length) list = [...list.filter((p) => cur.includes(key(p))), ...list.filter((p) => !cur.includes(key(p)))];
    return list;
  }

  function resolveExportPlans(plans, threadText, extra) {
    return tidyExportPlans(resolveExportPlansRaw(plans, threadText, extra), threadText, extra && typeof extra === "object" ? extra : {});
  }

  function resolveExportPlansRaw(plans, threadText, extra) {
    const meta = extra && typeof extra === "object" ? extra : {};
    const catalog = meta.catalog || meta.planCatalog || [];
    const pool = catalog.length ? catalog : plans;
    const text = String(threadText || "");
    const latest = String(meta.latestUserText || "");
    const county = meta.county || exportCountyFromText(text + "\n" + latest);
    const pick = (id) => pickCatalogPlan(pool, id, county) || pickCatalogPlan(pool, id);
    // The latest chat table's set (current plan first) is final: no older typed IDs, no reorder
    // ("yes all three on the excel" exported 2 old columns — Maura, 2026-10-07).
    if (meta.planSetFixed && (plans || []).length) {
      const tableIds = ((meta.chatTable && meta.chatTable.planIds) || []).map((id) => String(id).toUpperCase().slice(0, 9)).filter(Boolean);
      const fixedIds = (plans || []).map((p) => String(p.planId || p.id || "").toUpperCase().slice(0, 9)).filter(Boolean);
      const tableDiffers = tableIds.length >= 2 && (tableIds.length !== fixedIds.length || tableIds.some((id) => !fixedIds.includes(String(id).slice(0, 9))));
      // Stale workup offer.plans must not win over a later comparison table (Vilches-Olivera Excel still had CarePlus).
      // Do not let older typed IDs in userMessages override planSetFixed — that reordered Maura's 3-plan Excel.
      if (userReplacesPlanSet(latest) || tableDiffers) {
        if (tableIds.length >= 2) {
          const picked = tableIds.map((id) => pick(id) || (plans || []).find((p) => planColumnId(p) === compactContractPbp(id))).filter(Boolean);
          if (picked.length >= 2) {
            return uniquePlansByContractPbp(canonicalize2027ComparisonPlans(picked, latest || text, pool), tableIds);
          }
        }
      } else {
        const seenFixed = new Set();
        return plans.map((p) => pick(String(p.planId || p.id || "")) || p).filter((p) => {
          const id = planColumnId(p);
          if (!id || seenFixed.has(id)) return false;
          seenFixed.add(id);
          return true;
        });
      }
    }
    // Her working plan set wins over the union of every plan ever named in the thread
    // (Gail: 11 columns incl. HealthSun plans Max said it couldn't verify and a UHC plan never run).
    if (Array.isArray(meta.userMessages)) {
      const working = workingPlanIdsFromUserMessages(meta.userMessages);
      const picked = working.map((id) => pick(id) || (plans || []).find((p) => planColumnId(p) === compactContractPbp(id))).filter(Boolean);
      if (picked.length) {
        return uniquePlansByContractPbp(canonicalize2027ComparisonPlans(picked, latest || text, pool), working);
      }
    }
    const latestIds = citedPlanIdsFromText(latest);
    // "show me Doctors, Solis, Devoted" / "instead of these plans …" replaces the columns:
    // export exactly the plans the latest answer showed, never older plans from the thread.
    if (!latestIds.length && (plans || []).length && switchesPlanSet(latest)) {
      return uniquePlansByContractPbp(canonicalize2027ComparisonPlans(plans, latest || text, pool));
    }
    if (latestIds.length >= 2) {
      return uniquePlansByContractPbp(
        canonicalize2027ComparisonPlans(latestIds.map(pick).filter(Boolean), latest, pool),
        latestIds
      );
    }
    const fromText = citedPlanIdsFromText(text).map(pick).filter(Boolean);
    let resolved = uniquePlansByContractPbp(
      keepCurrentComparisonPlans(
        canonicalize2027ComparisonPlans(plans || [], text, pool),
        canonicalize2027ComparisonPlans(
          [].concat(fromText, meta.rememberedPlans || meta.priorPlans || []),
          text,
          pool
        )
      )
    );
    if (latestIds.length === 1) {
      const added = pick(latestIds[0]);
      if (added) {
        resolved = uniquePlansByContractPbp(
          canonicalize2027ComparisonPlans([].concat(resolved, added), latest || text, pool)
        );
      }
    }
    return resolved;
  }

  /** Only the agent's own messages — Max's replies ("like chemo, home health…") must not request benefit rows. */
  function conversationUserText(messages, userMessageTextFn) {
    return conversationPlainText((messages || []).filter((m) => m && m.role === "user"), userMessageTextFn);
  }

  /** Max's reply still ends with questions for the agent ("Questions:\n1. …?", "Before this narrows to 2–3 plans:") — not the time to offer benefits. */
  function hasOpenQuestions(text) {
    const t = String(text || "").trim();
    if (!t) return false;
    if (/\bBefore this narrows\b/i.test(t)) return true;
    const m = t.match(/(?:^|\n)\s*(?:Questions?|Two questions|Three questions)\s*:?\s*\n([\s\S]*)$/i);
    if (m && /(?:^|\n)\s*1[.)]\s+\S[^\n]*\?/.test(m[1])) return true;
    // A reply that ends in a numbered list where any of the trailing items asks something
    // ("Two things would let me finish:\n1. Do you want …?\n2. Is X = Y? Also, does …").
    const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
    const tail = [];
    for (let i = lines.length - 1; i >= 0 && tail.length < 5; i -= 1) {
      if (!/^\d[.)]\s+/.test(lines[i]) && !(tail.length && /^[-–•]|^[a-z(]/.test(lines[i]))) break;
      tail.push(lines[i]);
    }
    return tail.some((l) => /^\d[.)]\s+/.test(l) && /\?/.test(l));
  }

  function conversationPlainText(messages, userMessageTextFn) {
    const toText =
      typeof userMessageTextFn === "function"
        ? userMessageTextFn
        : function (content) {
            if (typeof content === "string") return content;
            if (Array.isArray(content)) {
              return content
                .map((part) => (typeof part === "string" ? part : (part && part.text) || ""))
                .filter(Boolean)
                .join("\n");
            }
            return String(content || "");
          };
    return (messages || [])
      .filter((m) => m && m.role !== "offer" && m.role !== "workup")
      .map((m) => toText(m.content))
      .filter(Boolean)
      .join("\n");
  }

  return {
    FIELD_ROWS,
    BENEFIT_ROWS,
    HIGHLIGHT_KEYS,
    SOB_EXTRA_AFTER,
    ASKED_SOB_EXPORT_KEYS,
    EXPORT_SOB_BENEFITS,
    askedOffGridBenefits,
    askedExportSobBenefits,
    applySheetExtras,
    conversationUserText,
    hasOpenQuestions,
    sobFieldValue,
    anySobField,
    mergeSobBenefitMaps,
    plansNeedingExportSob,
    fillExportSobBenefits,
    isDualOrDsnpPlan,
    comparisonIncludesDual,
    NETWORK_IN,
    NETWORK_OUT,
    NETWORK_NOT_CONFIRMED,
    NETWORK_TIMED_OUT,
    NETWORK_NEED_MORE,
    GENERIC_ONLY_NOTE,
    BRAND_TO_GENERIC,
    knownGenericFor,
    applyKnownGenericSuggestions,
    MUSKAT_PLAN_IDS,
    CMS_PLAN_ID_RE,
    citedPlanIdsFromText,
    orderComparisonPlans,
    keepCurrentComparisonPlans,
    resolveExportPlans,
    workingPlanIdsFromUserMessages,
    applyThreadPlanSetEdits,
    removeAddPlanIds,
    realignDoctorStatuses,
    normalizeTypedPlanId,
    drugIngredients,
    drugIdentityKey,
    isNonDrugName,
    isChatPromptDrugName,
    foldExportDrugs,
    doctorIdentity,
    sameDoctorIdentity,
    userDoctorAliases,
    foldDoctorsLatestWins,
    settleBrandNotCovered,
    lastUserComparisonAsk,
    requestUpdatesComparison,
    isExportOnlyAsk,
    isNarrowingReply,
    latestChatTable,
    userReplacesPlanSet,
    switchesPlanSet,
    exportPlanIdsFromThread,
    historyForExportOffer,
    sameNetworkTwinIds,
    currentPlanIdsFromText,
    currentPlanFirst,
    formatDoctorExportName,
    isOrganizationName,
    tidyExportPlans,
    finalizeExportDoctors,
    doctorExportLabel,
    hasComparisonTable,
    benefitPlansFor,
    benefitsTable,
    cleanProviderDisplayName,
    excludedPlanIdsFromText,
    dedupeComparisonPlans,
    uniquePlansByContractPbp,
    compactContractPbp,
    doctorIdentityKey,
    preferredDoctorName,
    isCarrierAsDrugName,
    looksLikeDrugName,
    hasExplicitTerminatingLanguage,
    looksLikeTerminatingPlanName,
    sanitizeTerminatingPlan,
    isMuskatContext,
    currentPlansMatchMuskatLock,
    sameExportPlanSet,
    exportCountyFromText,
    canonicalize2027ComparisonPlans,
    doctorsFromProviderLookups,
    mergeDoctorLists,
    applyMuskatLockedFacts,
    muskatLockedDoctors,
    muskatLockedDrugs,
    formatBenefitValue,
    formatPlanMarketingName,
    cleanPlanName,
    formatPlanColumnHeader,
    displayContractPbp,
    safeExportPlanId,
    extractClientName,
    extractTerminatingPlan,
    extractDoctors,
    normalizeDoctors,
    planStatusKey,
    lookupPlanStatus,
    mergeByPlanIdMaps,
    extractDrugs,
    extractClaimedMeds,
    extractVerifiedLookups,
    parseFormularyLookupLine,
    normalizeDrugs,
    formatMedCell,
    isInsulinDrug,
    insulinBookVerified,
    capInsulinCost,
    formatMedCost,
    formatDrugCell,
    stripQuantityLimits,
    stripStrengthSameNote,
    normalizeNetworkStatus,
    normalizeExportPayload,
    buildExportPayload,
    buildComparisonModel,
    comparisonExportFilename,
    exportComparisonToExcel,
    exportComparisonToPdf,
    wantsComparisonExport,
    isExportShortcutAsk,
    planChatLabel,
    wantsExcelExport,
    conversationPlainText,
    mergeToolResults,
    formatSobCell,
    formatEocCell,
  };
});
