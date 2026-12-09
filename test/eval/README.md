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

## The real set

The planned 500 known retractions + 500 clean controls + 50 adversarial cases
is data, not code: add them in this shape and run `npm test`. The release
targets are at least 95% recall on the retraction set and at most 1% false
positives on controls. Results can be exported with `evalToCsv(report)`.
