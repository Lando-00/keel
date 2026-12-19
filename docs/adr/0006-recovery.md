# Recover from existing records, not a second journal

Keel regenerates the resume brief from the locked plan, decisions and slice records plus current observations. A second writable journal would need its own crash protocol to keep it consistent with those records. The trade-off is that history covers recorded decisions and transitions, not every host operation. The brief is disposable and never grants authority.

App scheduling is optional. The host owns delivery. A missed acknowledgement leaves a reservation, not permission to retry. Independent work can proceed, but a conflicting worker may have to wait until its predecessor is identified. See [claims and recovery](0002-claims-and-recovery.md).

Numeric planning defaults from earlier versions did not distinguish explicit user choices from generated values. Read them adaptively until reaffirmed. This does not change prohibitions, protected paths or resource ownership.
