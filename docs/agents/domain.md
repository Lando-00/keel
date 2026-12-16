# Domain documentation

This repository uses a single-context domain layout:

- `GLOSSARY.md` at the repository root defines ubiquitous domain terms (zero implementation details).
- `docs/adr/NNNN-<slug>.md` records architectural decisions that are hard to reverse, surprising without context, and genuine trade-offs.

Read `GLOSSARY.md` before naming types, functions, specs, or tickets, and update it inline when `domain-modeling` / `grill-docs` resolves a new or overloaded term.
