# Run the checks instead of asking about them

Keel tied results to exact revisions, but the result itself was a claim. A worker could send `testsPassed: true` without running anything, and the audit reported the work complete.

Keel now runs each planned check in the ticket's checkout. It records the exit code against a fingerprint of the files, taken before and after the run. Finishing requires the newest run of every planned check to have passed on the current fingerprint.

Two consequences shaped the design:

- **Only the command line runs checks.** Copilot asks for approval, and local hooks inspect commands, at the shell. A tool action that ran commands would bypass both. The check stays visible in the command, and Keel refuses package installs and inline shells because hooks see only the outer command.
- **The checkout identifies the worker.** The command already runs in one ticket's checkout, so workers no longer pass attempt IDs, revisions or delivery keys. The records still use them.

Workers on another machine cannot be observed. Their results are accepted as reports, and the audit names them. The same applies when a plan chooses `proof: "reported"`.

This proves that a check passed. It cannot prove that the check was worth running, so plans should name commands that fail without the change.