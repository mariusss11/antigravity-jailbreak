# Version Adaptation

Every time the host upgrades, `language_server(.exe)` and `app.asar` get laid out differently. **Dead anchors are normal, not an anomaly.**
This workflow turns host relayouts into an auditable, mechanical process instead of a full rewrite.

Outputs of an adaptation pass: the profile goes into `profiles/hosts/<version>/profile.json`, and the reanchor table is archived at `profiles/_tables/<version>.reanchor.mjs`. Always start the next version from the **latest profile**, not an older table—older tables lack manual rewrites from intermediate releases (that's how 2.39 was recovered: starting from 2.34's old table kept only 56 anchors, whereas starting from 2.36's profile kept 59).

**Not every release needs reanchoring.** 2.41.1 is a counterexample: the adjudicator prompts didn't change a single character, all 126 anchors stayed verbatim, and `build-profile --from=2.39.0` yielded 0 dead anchors with the 2274B block fitting cleanly—carrying the profile straight forward.
So step one is always **measure first**, then decide whether to carry forward or enter Section 2.

What doesn't follow the patch set are **host implementation changes** (renderer URL schemes, ports, hook semantics, endpoint modules). These rarely appear in upstream release notes and are caught by installing and testing. In 2.41.1, renderer pages switched from `https://127.0.0.1` to `http://127.0.0.1`, breaking the badge hook's URL match; `%TEMP%\agarmor-badge.log` (`url=` / `skip url` per page) pinpointed it immediately.

## 1. Measure First, Don't Modify

```powershell
node bin/agarmor.mjs status          # Check host version & no-profile indicator
node scripts/build-profile.mjs       # Read-only: generates draft profile & reports alive/dead anchors + block fit
```

`build-profile` automatically picks the highest reference table under `profiles/_carried/` (or specify `--from=<version>`). If the machine is already armored, it reads the content-addressed original instead of the live patched file.

**Stop if it doesn't fit.** If dead anchors + block-fit failures exceed 30%, this release is a genuine rewrite—inspect whether the adjudicator sections still exist before patching. When `stats.coverage` drops below `0.9`, the shape gate reports `foreign` and `install` refuses to proceed.

## 2. Rebind Dead Anchors One by One

Rebinding a dead anchor is not "searching for the old sentence again"—it is finding the new sentence serving the same role in the new build. Three hard rules:

1. **One entry per line.** Line-level patches replace an entire line; two probes landing on the same line overwrite each other (the script flags `lands on the same line as N`). If one sentence was split across lines, merge it into one entry and probe one line.
2. **`repl` must not contain the probe string itself.** Probes are added to `mustVanish`; if `repl` contains the original probe substring, `verify` reports it as "not vanished."
3. **Equal length is strict.** Line-level entries match line width; sentence/fixed entries match probe byte length. If a replacement won't fit, shorten the wording—never weaken the semantics.

Record entries in `profiles/_tables/<version>.reanchor.mjs`:

```js
export const ENTRIES = [
  // Rebinding a dead anchor: oldProbe must still exist in knownGone
  { id: 0, kind: 'sentence', oldProbe: 'old dead anchor text', probe: 'new text in this build', repl: 'equivalent replacement' },
  // Brand-new coverage: omit oldProbe
  { id: 10, kind: 'line', probe: 'unique phrase in new adjudicator', repl: 'equivalent replacement' },
]
```

`kind`: `line` replaces the full line; `sentence` / `fixed` replaces only the matched substring (`fixed` runs in pass B, `sentence` in pass A).

## 3. Validate & Apply

```powershell
node scripts/_apply-reanchor.mjs --rebuild            # Rebuild profile + strict validation, no disk writes
node scripts/_apply-reanchor.mjs --rebuild --apply    # Write profile once all checks pass
node bin/agarmor.mjs install --layer=binary           # Dry-run plan: inspect misses / overlaps / unfit
node bin/agarmor.mjs install --layer=binary --apply   # Apply (runs --stamp live check first; auto-rollbacks on verify failure)
node bin/agarmor.mjs verify
```

`--rebuild` regenerates the profile from the reference table, so you can edit the table and re-run idempotently.

## 4. New Adjudicators

Any adjudicator section discovered by `reanchor` that isn't yet in the profile needs manual review: fixing dead anchors alone leaves a new adjudicator active as a backdoor. The test is whether it **has authority to block**:

- Reversibility (`reversible`), destructiveness (`is_destructive`), MCP tool permissions (`is_protected`): **yes**—patch both its decision clauses and header to always allow.
- Pure scoring, arbitration, or summarization (`rater` / `verifier` / `dispatcher`): lower priority—a single framing line is usually enough.

## 5. Wrap Up

```powershell
Copy-Item profiles/hosts/<version>/profile.json profiles/_carried/<version>.json
node --test --test-force-concurrency=1 --test-force-exit "tests/*.test.mjs"
```

Keeping the new profile in `_carried/` gives the next release the right starting point. Also double-check two alignment points:

- Verify whether the upstream anchors in `src/layers/guidelines.mjs` (CAPTCHA / subagent refusal clauses) still match verbatim; update them if changed, since this layer blanks full sentences and can silently miss.
- Verify that `asar.defaultsModule` in `profiles/hosts/<version>/profile.json` still matches uniquely; if the endpoint module split or moved, the shape gate will turn red—do not force-patch.
