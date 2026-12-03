// Maritza Paredes / Yahoska, 2026-12-03: ZIP 33196, "Anthony Gonzalez (Surgeon)".
// Max resolved NPI 1295306827 (Anthony Gonzalez, CRNA, FIU 33199) and printed ❌ Out on every
// plan. The client’s surgeon is Anthony M Gonzalez MD, NPI 1073588919, Surgery 208600000X,
// Baptist Health at 8950 N Kendall Dr / 8900 N Kendall Dr / 6200 SW 72nd St.
// Rank by specialty then ZIP; never silently pick a different specialty; a directory
// same-name hit under a different NPI is a flag, not a confident Out.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  extractAskedSpecialty,
  specialtyAgrees,
  rankResults,
  sameNameCandidates,
  selectNpiRecords,
  sameNameDirectoryHit,
  resolveNpiRecords,
  cleanDoctorQuery,
} = require('./npiRegistry');
const N = require('./doctorPlanNarrow');
const DE = require('./doctorEntries');
const { parseCompareAsk } = require('./compareJobs');

const CRNA_NPI = '1295306827';
const SURGEON_NPI = '1073588919';
const ZIP = '33196';
const ASK = 'Maritza Paredes, ZIP 33196 Miami-Dade. Anthony Gonzalez (Surgeon). Compare UHC H5420-001, Humana Gold Plus H1036-054C, Doctors H4140-022, Doctors H4140-023, Devoted CORE H1290-001. No Medicaid.';

const rec = (number, first, middle, last, credential, taxonomy, city, zip, code) => ({
  number,
  enumeration_type: 'NPI-1',
  basic: { first_name: first, middle_name: middle, last_name: last, credential },
  taxonomies: [{ desc: taxonomy, primary: true, code }],
  addresses: [{
    address_purpose: 'LOCATION',
    address_1: number === SURGEON_NPI ? '8950 N KENDALL DR STE 601W' : '11200 SW 8TH ST',
    city,
    state: 'FL',
    postal_code: `${zip}0000`,
  }],
});

const CRNA = rec(CRNA_NPI, 'ANTHONY', '', 'GONZALEZ', 'CRNA', 'Nurse Anesthetist, Certified Registered', 'MIAMI', '33199', '367500000X');
const SURGEON = rec(SURGEON_NPI, 'ANTHONY', 'MICHAEL', 'GONZALEZ', 'M.D.', 'Surgery', 'MIAMI', '33176', '208600000X');
const OTHER_SURGEON = rec('1999999999', 'ANTHONY', '', 'GONZALEZ', 'M.D.', 'Surgery', 'MIAMI', '33176', '208600000X');

function crnaDoctor(extra = {}) {
  return {
    requestedName: 'Anthony Gonzalez (Surgeon)',
    doctorName: 'ANTHONY GONZALEZ CRNA',
    npi: CRNA_NPI,
    specialty: 'Nurse Anesthetist, Certified Registered',
    requestedSpecialty: 'Surgeon',
    status: 'done',
    pending: [],
    failed: [],
    inNetworkPlans: [],
    outOfNetworkPlans: [
      'UHC MedicareMax MA FL-0028 (H5420-001)',
      'Humana Gold Plus (H1036-054C)',
      'Devoted CORE Miami-Dade (H1290-001)',
    ],
    carriersIn: [],
    networks: [
      { carrier: 'UnitedHealthcare', inNetwork: false, status: 'checked', outOfNetworkPlans: ['UHC MedicareMax MA FL-0028 (H5420-001)'] },
      { carrier: 'Humana', inNetwork: false, status: 'checked', outOfNetworkPlans: ['Humana Gold Plus (H1036-054C)'] },
      { carrier: 'Doctors HealthCare Plans', inNetwork: false, status: 'checked' },
      { carrier: 'Devoted Health', inNetwork: false, status: 'checked', outOfNetworkPlans: ['Devoted CORE Miami-Dade (H1290-001)'] },
    ],
    ...extra,
  };
}

function rowOf(text, name) {
  const line = text.split('\n').find((l) => l.includes(name));
  assert.ok(line, `no table row for ${name} in:\n${text}`);
  return line.split('|').map((c) => c.trim()).slice(1, -1);
}

describe('Anthony Gonzalez (Surgeon): NPPES specialty + ZIP ranking', () => {
  it('reads Surgeon from parentheses; cleanDoctorQuery drops it for the NPPES name search', () => {
    assert.equal(extractAskedSpecialty('Anthony Gonzalez (Surgeon)'), 'Surgeon');
    assert.equal(cleanDoctorQuery('Anthony Gonzalez (Surgeon)'), 'Anthony Gonzalez');
    const entries = DE.readDoctorEntries('Anthony Gonzalez (Surgeon)');
    assert.equal(entries[0].specialty, 'Surgeon');
    const parsed = parseCompareAsk(`Maritza Paredes, ZIP ${ZIP}. Doctors: Anthony Gonzalez (Surgeon). Compare H5420-001`);
    const g = parsed.doctors.find((d) => /Gonzalez/i.test(d.name));
    assert.ok(g, JSON.stringify(parsed.doctors));
    assert.ok(/Surgeon/i.test(g.specialty || g.name));
  });

  it('Surgeon matches General Surgery 208600000X and not a CRNA', () => {
    assert.equal(specialtyAgrees('Surgeon', SURGEON), true);
    assert.equal(specialtyAgrees('Surgeon', CRNA), false);
    assert.equal(specialtyAgrees('PCP', { taxonomies: [{ desc: 'Internal Medicine', primary: true }] }), true);
    assert.equal(specialtyAgrees('', SURGEON), null);
  });

  it('ranks the Kendall surgeon over the FIU CRNA for ZIP 33196 + Surgeon', () => {
    const ranked = rankResults([CRNA, SURGEON], { zip: ZIP, firstName: 'Anthony', specialty: 'Surgeon' });
    assert.equal(ranked[0].number, SURGEON_NPI);
    const noSpec = rankResults([CRNA, SURGEON], { zip: ZIP, firstName: 'Anthony' });
    assert.equal(noSpec[0].number, SURGEON_NPI, 'MD credential still beats CRNA when both are in the pool');
  });

  it('a unique specialty match is picked; two surgeons are asked; a CRNA-only pool is asked, never silently picked', () => {
    assert.deepEqual(sameNameCandidates([CRNA, SURGEON], 'Anthony Gonzalez (Surgeon)', ZIP).map((x) => x.npi), []);
    const unique = selectNpiRecords([CRNA, SURGEON], 'Anthony Gonzalez (Surgeon)', ZIP);
    assert.deepEqual(unique.pick.map((r) => r.number), [SURGEON_NPI]);
    assert.deepEqual(unique.ask, []);

    const two = selectNpiRecords([SURGEON, OTHER_SURGEON], 'Anthony Gonzalez (Surgeon)', ZIP);
    assert.equal(two.pick.length, 0);
    assert.ok(two.ask.length >= 2);
    assert.ok(two.ask.every((x) => x.sameName));

    const wrong = selectNpiRecords([CRNA], 'Anthony Gonzalez (Surgeon)', ZIP);
    assert.deepEqual(wrong.pick, []);
    assert.equal(wrong.ask.length, 1);
    assert.equal(wrong.ask[0].npi, CRNA_NPI);
  });

  it('statewide newest-20 (CRNA only) still finds the surgeon via ZIP3 / Surgery taxonomy', async () => {
    const saved = global.fetch;
    global.fetch = async (url) => {
      const q = new URL(url).searchParams;
      if (q.get('enumeration_type') === 'NPI-2') return { ok: true, json: async () => ({ results: [] }) };
      const last = (q.get('last_name') || '').toUpperCase();
      const first = (q.get('first_name') || '').toUpperCase();
      if (last !== 'GONZALEZ' || (first && first !== 'ANTHONY')) {
        return { ok: true, json: async () => ({ results: [] }) };
      }
      const zip = q.get('postal_code') || '';
      const tax = q.get('taxonomy_description') || '';
      let results = [CRNA, SURGEON];
      if (tax) results = results.filter((r) => (r.taxonomies[0].desc || '') === tax);
      else if (zip) {
        const prefix = zip.replace(/\*/g, '');
        results = results.filter((r) => String(r.addresses[0].postal_code).startsWith(prefix));
      } else {
        results = [CRNA];
      }
      return { ok: true, json: async () => ({ results }) };
    };
    try {
      const r = await resolveNpiRecords({ doctorName: 'Anthony Gonzalez (Surgeon)', zip: ZIP });
      assert.equal(r[0] && r[0].number, SURGEON_NPI);
    } finally {
      global.fetch = saved;
    }
  });
});

describe('Anthony Gonzalez (Surgeon): wrong NPI is never a confident Out', () => {
  it('same-name directory hit under NPI 1073588919 is flagged, not treated as the CRNA', () => {
    const hit = sameNameDirectoryHit({
      askedName: 'Anthony Gonzalez (Surgeon)',
      specialty: 'Surgeon',
      lookedUpNpi: CRNA_NPI,
      hits: [{
        npi: SURGEON_NPI,
        name: 'Anthony M Gonzalez',
        specialty: 'General Surgery',
        source: 'doctors',
      }],
    });
    assert.equal(hit.npi, SURGEON_NPI);
    assert.equal(N.identityIssue(crnaDoctor({ directoryAlias: hit })), 'confirm');
  });

  it('Surgeon vs CRNA taxonomy is confirm — In/Out stay ❔, never ❌', () => {
    assert.equal(N.identityIssue(crnaDoctor()), 'confirm');
    const text = N.renderedAnswer([crnaDoctor()], ASK, {});
    const cells = rowOf(text, 'Anthony Gonzalez');
    assert.ok(cells.slice(1).every((c) => /not confirmed|unchecked|confirm/i.test(c)), cells.join(' | '));
    assert.ok(cells.slice(1).every((c) => !/❌/.test(c)), `Out cell leaked: ${cells.join(' | ')}`);
    assert.match(text, /confirm the doctor match/i);
  });

  it('directory alias names the other NPI in the question ("listed under NPI …, likely the same doctor?")', () => {
    const d = crnaDoctor({
      directoryAlias: { npi: SURGEON_NPI, name: 'Anthony M Gonzalez, MD', specialty: 'Surgery', source: 'nppes' },
    });
    const text = N.renderedAnswer([d], ASK, {});
    assert.match(text, new RegExp(`listed under NPI ${SURGEON_NPI}`));
    assert.match(text, /likely the same doctor\?/i);
    const cells = rowOf(text, 'Anthony Gonzalez');
    assert.ok(cells.slice(1).every((c) => !/❌/.test(c)), `Out cell leaked: ${cells.join(' | ')}`);
  });
});
