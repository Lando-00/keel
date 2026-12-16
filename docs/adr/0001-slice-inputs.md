# Require a proven base and explicit file ownership

Keel v0.3.0 will use one rule for the ready frontier, claims, and ticket packets. Each slice needs a branch and revision that include all its prerequisites. An open pull request alone proves neither inclusion nor verification.

| Dependencies | Slice base |
| --- | --- |
| None or all merged | Refreshed workstream base with confirmed merge results |
| One parent, still unmerged | Published parent branch at its currently verified head |
| Multiple parents, any unmerged | Wait for all parents to merge |

Waiting delays a join but avoids maintaining an extra integration branch. If a parent moves, block affected children until their bases match again. After a parent merges, flag its stacked children for retargeting to `baseBranch` on GitHub and Azure DevOps. Restack only the child's changes after a squash merge, then [verify again](0003-verification.md).

## Parallel ownership

Slices without a dependency path between them must have disjoint file fences. Compare the paths patterns can match, including paths that do not exist yet. For example, `src/**` overlaps `src/*.ts`. Order the slices or narrow the fences if Keel cannot prove separation.

Normalize repository-relative paths and separators consistently. Reject absolute paths, parent traversal, unsupported patterns, and empty fences. Tickets must name their tests in the fence. A matching test name grants no extra permission.

Check the actual changes from the merge base to the tested head before accepting a verdict. Include additions, deletions, and both paths of a rename. A move out of scope fails even if the original file belonged to the slice.
