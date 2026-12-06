# Carve Playbook

## 1. Slice Ordering

Order carved slices so each PR proves itself without taking later PRs on faith:
1. **Prefactor / Seam extraction** (`refactor`): behavior-preserving structural prep.
2. **Domain core** (`feat`): pure state/logic + `mattpocock-skills:tdd` seam tests.
3. **Boundary adapters** (`feat`): storage, API, or CLI wiring + contract tests.
4. **Surface & enablement** (`feat`): UI/CLI exposure and end-to-end verification.

## 2. Shared Files, Split Hunks & Bridge Shims

- **Distinct hunks in one file**: assign `H004` to `01-seam` and `H005` to `03-api`, applying only `H004` in Slice 1.
- **Single hunk spanning two stacked slices**: assign both slice IDs with a concrete `splitNote` stating which lines land in each slice; Step 4's `stack-top` audit verifies full convergence.
- **Green intermediate PRs**: keep unexposed work behind default parameters, internal seams, or small temporary adapter files until the final wiring slice lands.

## 3. `rewrite` vs. `drop` Discipline

- **`drop`**: code whose behavior belongs only in the throwaway spike (debug traces, mock harnesses).
- **`rewrite`**: behavior that belongs in production in a cleaner shape. Pair every `rewrite` entry with a behavioral test covering the prototype's edge case plus explicit two-axis `code-review` inspection.
- **Independent non-stacked slices**: merge all slice branches into a temporary local ref (`git checkout -B tmp/carve-verify main && git merge --no-edit ...`), run `keel_carve` (`audit`, `mode: "stack-top"`, `headRef: "tmp/carve-verify"`), then delete the temporary branch.
