const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  DIRECTORY_PDF_SOURCES,
  CAREPLUS_PDF_URLS,
  checkDirectoryPdfFreshness,
} = require('./directoryFreshness');

describe('directory PDF freshness catalog', () => {
  it('covers CarePlus, Solis, HealthSun, and Doctors (not dental config)', () => {
    const carriers = [...new Set(DIRECTORY_PDF_SOURCES.map((s) => s.carrier))].sort();
    assert.deepEqual(carriers, ['careplus', 'doctors', 'healthsun', 'solis']);
    assert.equal(DIRECTORY_PDF_SOURCES.filter((s) => s.carrier === 'careplus').length, Object.keys(CAREPLUS_PDF_URLS).length);
    assert.ok(DIRECTORY_PDF_SOURCES.some((s) => s.carrier === 'doctors' && s.key === 'orlando'));
    assert.ok(DIRECTORY_PDF_SOURCES.some((s) => s.carrier === 'doctors' && s.key === 'polk'));
  });

  it('flags Last-Modified drift on every carrier with stored pdfMeta', async () => {
    const { changes, failures } = await checkDirectoryPdfFreshness({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: {
          get: (name) => {
            const n = String(name).toLowerCase();
            if (n === 'last-modified') return 'Tue, 01 Dec 2026 00:00:00 GMT';
            if (n === 'content-type') return 'application/pdf';
            if (n === 'content-length') return '1';
            return '';
          },
        },
      }),
    });
    assert.equal(failures.length, 0);
    const byCarrier = new Set(changes.map((c) => c.carrier));
    assert.ok(byCarrier.has('careplus'));
    assert.ok(byCarrier.has('solis'));
    assert.ok(byCarrier.has('healthsun'));
    assert.ok(byCarrier.has('doctors'));
  });

  it('is quiet when Last-Modified and size match stored pdfMeta', async () => {
    const careplus = require('../data/careplus-directory-2027.json');
    const { changes, failures } = await checkDirectoryPdfFreshness({
      carrier: 'careplus',
      fetchImpl: async (url) => {
        const key = Object.keys(CAREPLUS_PDF_URLS).find((k) => CAREPLUS_PDF_URLS[k] === url);
        const stored = careplus.pdfMeta[key];
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name) => {
              const n = String(name).toLowerCase();
              if (n === 'last-modified') return stored.lastModified;
              if (n === 'content-length') return String(stored.contentLength);
              if (n === 'etag') return stored.etag || '';
              if (n === 'content-type') return 'application/pdf';
              return '';
            },
          },
        };
      },
    });
    assert.deepEqual(changes, []);
    assert.equal(failures.length, 0);
  });
});
