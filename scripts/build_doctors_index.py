#!/usr/bin/env python3
"""Build Max's Doctors HealthCare Plans (H4140) NPI index from the 2027 county directory PDFs.

Each listing prints "ID: PC0048778 / NPI: 1407095615" right under the provider name, so unlike
Solis/CarePlus this is an exact NPI match. Output: data/doctors-directory-2027.json, read by
services/doctorsHcp.js before it calls the live site (which Railway cannot always reach).

Usage (needs poppler's pdftotext):
  python3 scripts/build_doctors_index.py
      downloads the 2027 county PDFs (cookie + Referer; Orlando may 404/WAF) and rebuilds
  python3 scripts/build_doctors_index.py miamiDade=dade.pdf broward=broward.pdf tampa=tampa.pdf orlando=orlando.pdf [polk=polk.pdf]
Re-run when Doctors republishes ("current as of ...") and commit the JSON.
"""
import http.cookiejar
import json
import re
import ssl
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'data' / 'doctors-directory-2027.json'
CACHE = ROOT / 'data' / 'directory-pdfs'
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
LISTING = 'https://www.doctorshcp.com/2027providers/'
PDF_URLS = {
    'miamiDade': 'https://www.doctorshcp.com/wp-content/uploads/2027_DADE_PROVIDER_DIRECTORY.pdf',
    'broward': 'https://www.doctorshcp.com/wp-content/uploads/2027_BROWARD_PROVIDER_DIRECTORY.pdf',
    'tampa': 'https://www.doctorshcp.com/wp-content/uploads/2027_TAMPA_PROVIDER_DIRECTORY.pdf',
    'orlando': 'https://www.doctorshcp.com/wp-content/uploads/2027_ORLANDO_PROVIDER_DIRECTORY.pdf',
    'polk': 'https://www.doctorshcp.com/wp-content/uploads/2027_POLK_COUNTY_PROVIDER_DIRECTORY.pdf',
}
NPI_RE = re.compile(r'NPI:\s*(\d{10})')
ASOF_RE = re.compile(r'current as of ([A-Z][a-z]+ \d{1,2}, \d{4})')


def pages_of(pdf):
    out = subprocess.run(['pdftotext', str(pdf), '-'], check=True, capture_output=True, text=True).stdout
    return out.split('\f')


def download_pdfs():
    ctx = ssl.create_default_context()
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx), urllib.request.HTTPCookieProcessor(cj))
    listing = urllib.request.Request(LISTING, headers={'User-Agent': UA})
    with opener.open(listing, timeout=45) as r:
        r.read()
    CACHE.mkdir(parents=True, exist_ok=True)
    metas, pairs = {}, []
    for key, url in PDF_URLS.items():
        dest = CACHE / f'doctors-{key}.pdf'
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': LISTING})
        print(f'downloading {key} from {url}', file=sys.stderr)
        try:
            with opener.open(req, timeout=180) as resp:
                data = resp.read()
                if not data.startswith(b'%PDF'):
                    print(f'  skip {key}: not a PDF ({resp.headers.get("Content-Type")})', file=sys.stderr)
                    metas[key] = {'url': url, 'lastModified': None, 'etag': None, 'contentLength': None, 'unavailable': True}
                    continue
                dest.write_bytes(data)
                metas[key] = {
                    'url': url,
                    'etag': resp.headers.get('ETag') or None,
                    'lastModified': resp.headers.get('Last-Modified') or None,
                    'contentLength': int(resp.headers.get('Content-Length') or 0) or dest.stat().st_size,
                }
                pairs.append((key, dest))
        except Exception as err:
            print(f'  FAIL {key}: {err}', file=sys.stderr)
            metas[key] = {'url': url, 'lastModified': None, 'etag': None, 'contentLength': None, 'unavailable': True}
    return pairs, metas


def main(args):
    prev = json.loads(OUT.read_text()) if OUT.exists() else {}
    counties = dict(prev.get('counties') or {})
    metas = dict(prev.get('pdfMeta') or {})
    if not args:
        pairs, downloaded = download_pdfs()
        metas.update(downloaded)
    else:
        pairs = []
        for arg in args:
            key, _, path = arg.partition('=')
            pairs.append((key, Path(path)))
    for key, path in pairs:
        pages = pages_of(path)
        m = ASOF_RE.search('\n'.join(pages[:3]))
        npis = {}
        for i, pg in enumerate(pages, start=1):
            for line in pg.split('\n'):
                for npi in NPI_RE.findall(line):
                    if npi not in npis:
                        npis[npi] = i  # PDF page number (not the printed page)
        counties[key] = {'asOf': m.group(1) if m else None, 'source': Path(path).name, 'npis': npis}
        print(f'{key}: {len(npis)} NPIs, as of {counties[key]["asOf"]}', file=sys.stderr)
    payload = {'plan': 'Doctors HealthCare Plans (H4140)', 'counties': counties}
    if metas:
        payload['pdfMeta'] = metas
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(payload, separators=(',', ':')))


if __name__ == '__main__':
    main(sys.argv[1:])
