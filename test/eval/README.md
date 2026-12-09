# Gold-set evaluation harness

`cases.ts` parses a JSON array of cases; `runner.ts` replays each case through
`computeVerdict` and reports precision, recall and false-positive rate. The
synthetic set in `synthetic.ts` covers every verdict path, mixed-tier ordering,
a disputed pair and a same-work alias; `eval.test.ts` runs it as part of
`npm test`.

## Case format

```json
[
  {
    "id": "unique-case-id",
    "query": "10.5555/paper",
    "expected": "do-not-cite",
    "disputed": false,
    "tags": ["retraction"],
    "notices": [
      {
        "subject": "10.5555/paper",
        "kind": "retraction",
        "date": "2024-01-10",
        "evidenceUrl": "https://doi.org/10.5555/notice",
        "issuerKind": "publisher",
        "issuerId": "issuer:press",
        "recordedAt": "2024-02-01T00:00:00.000Z"
      }
    ],
    "aliases": [
      {
        "from": "https://doi.org/10.5555/paper",
        "to": "https://pubmed.ncbi.nlm.nih.gov/100/",
        "kind": "same-work"
      }
    ]
  }
]
```

`expected` is one of `do-not-cite`, `caution`, `no-active-notice`,
`not-in-register`. `disputed` is optional; when present the result must match.
`aliases` is optional.

## Real run

`real.ts` is a script, not part of `npm test` (it needs the Retraction Watch
CSV and network access for PubMed controls). It builds 500 RW retractions, 500
PubMed controls, 12 synthetic cases, up to 28 quarantined RW rows and up to 10
real alias cases, then writes `report.json`, `report.csv` and `summary.md`.

```bash
npm run build
node dist/test/eval/real.js /path/to/retraction_watch.csv .recant/eval
```

The local run on 2026-12-09 produced 1,050 cases with 100% precision, 100%
recall and a 0% false-positive rate. See `docs/evaluation.md`.

