# Keep local completion separate from a Git verdict

A user can ask for checked changes without authorizing a commit or push. The head revision misses uncommitted work, while a clean-tree requirement would reject unrelated edits. Bind local completion to the attempt, pinned base, required inputs, file fence and evidence file instead.

Keep hashes and paths, never source contents. Show unrelated changes without reopening the slice. Treat missing or changed proof as stale. A dependent checkout cannot use uncommitted files as a Git prerequisite. Since v0.7, another local slice may build on a finished slice that is committed on its own branch. Publication still requires the SHA checks in [ADR 0003](0003-verification.md).
