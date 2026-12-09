# Real gold-set evaluation

Run on 2026-12-09 against the Retraction Watch CSV distributed by Crossref
(74,469 rows, 68,991 retractions, 68.7 MB). The CSV itself is not committed;
the generated cases and reports stay under `.recant/eval/`.

## Composition

- **500 retractions** from Retraction Watch, unique subjects, imported through
  the real streaming importer and trusted as `importer:retraction-watch`
  tier-1.
- **500 controls** from PubMed: recent journal articles not marked
  `Retracted Publication`, excluding every subject and alias endpoint in the
  500-notice register. These are false-positive controls, not a curated clean
  bibliography.
- **50 adversarial cases**: 12 synthetic cases (mixed tiers, disputed,
  reinstatement, alias, correction, fact-check, control), 28 quarantined
  Retraction Watch rows (missing evidence/date or unknown nature), and 10 real
  DOI–PMID alias cases from the same CSV.

## Result

```text
cases 1050
tp 521 fp 0 fn 0 tn 529
precision 100.0%
recall 100.0%
false positive rate 0.0%
```

The result is a property of the 500-notice eval register, not a claim that the
full Retraction Watch dataset is complete. It does show that the verdict
engine, the streaming importer, the trust scope, the quarantine behaviour and
the alias path all hold on real records.

## Reproduce

```bash
npm run build
node dist/test/eval/real.js /path/to/retraction_watch.csv .recant/eval
```

`report.json`, `report.csv` and `summary.md` are written to the output
directory. The script never writes to the register and never sends a notice to
the network.
