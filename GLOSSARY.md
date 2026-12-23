# Keel workstreams

Keel coordinates changes that several workers can deliver and reviewers can assess independently.

## Language

**Workstream**:
One delivery goal and the **Tickets** needed to reach it.

**Ticket**:
A unit of work with a defined scope and exit condition. It targets one pull request unless the user requests **Local completion**.
_Avoid_: Slice, except in saved records and tool fields such as `sliceId`. Call an entry in a tracker an issue.

**File fence**:
The complete set of files a **Ticket** may change, including tests.

**Workstream base**:
The branch that ultimately receives the **Workstream** changes.

**Ticket base**:
The branch and revision that supply a **Ticket** with its prerequisites.

**Ready frontier**:
The **Tickets** whose prerequisites are available on a known **Ticket base** and that can compete for a **Claim**.
_Avoid_: Running queue.

**Claim**:
The exclusive reservation of a **Ticket** and its required resources for one **Attempt**.

**Attempt**:
One worker's assignment to a **Ticket**, including any recovery of that same assignment after an interruption.

**Evidence owner**:
The worker responsible for collecting and reporting a **Ticket**'s check results. A required independent review remains separate.

**Local completion**:
Acceptance of a **Ticket** in the tested checkout without publication. It gives no **Verdict** for a pull request. Another local **Ticket** may build on it once it is committed.

**Observed check**:
A check that Keel ran itself, tied to the exact files it ran against.
_Avoid_: Test result, when the result was only reported by a worker.

**Agent test**:
A result that needed judgement, reported by an agent with evidence and tied to the exact files. An **independent test** is one by an agent that did not write the change.
_Avoid_: Observed check. Keel did not see this result.

**Verdict**:
The result of checking a **Ticket** against its exit condition and **File fence** at a specific **Ticket base** and head revision.
_Avoid_: Pull request status.

**Reconciliation**:
Comparison of the recorded **Workstream** with observable work to determine what can safely resume.

**Parked ticket**:
Work set aside with a reason, an owner and a condition for continuing. Parking does not prove that a worker stopped.

**Completion audit**:
A check of the entire agreed outcome against current evidence. A queue with no eligible work can still be waiting.

**Workflow profile**:
The requested depth and purpose of a **Workstream**, independent of the tools available to the coordinator.

**Capability**:
A task the team needs to perform, such as diagnosing a regression or teaching a change.

**Provider**:
A skill or tool that supplies a **Capability**. Installation alone does not mean the current session can invoke it.

**Companion**:
An optional plugin that supplies **Providers** without taking ownership of the **Workstream**.
