# Separate workflow depth from host capabilities

Keel v0.3.0 will distinguish what the user requests from what the host can run. A live Companion Teach session cannot be a delivery requirement because the CLI can complete work without creating an App session.

`quick`, `standard`, and `full` vary the amount of planning and review. Each delivery profile requires the same file fences, claims, and current verdicts. `explore` can stop at findings without claiming delivery. `learn` requests teaching, which users can also add to delivery.

Resolve available tools once for advice, packets, launch, and completion. Use App sessions when available and isolated worktrees with CLI workers otherwise. Offer a Teach packet when the user requests learning without a session host. Select companion skills only when relevant and available. If no tool can perform a required check, report the blocked check instead of reducing the exit condition.
