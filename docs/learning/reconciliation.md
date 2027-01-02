# Recovering a missing usage receipt

A customer gets a complete answer. The AI provider leaves the price out of the response. Token Plus has already reserved ₹8. Repeating the AI call could create a second charge. Releasing the ₹8 could let the customer overspend.

## Follow the money

1. **Reserve.** PostgreSQL assigns a unique billing reference in the same statement that reserves the maximum. Every fallback gets its own reference. The gateway passes it to the simulator.
2. **Look up.** When the request deadline plus five seconds has elapsed, an [independent worker](../../backend/src/reconcile.ts) can look up the amount by reference. The worker sends only that reference to the original mock provider. It never submits another prompt.
3. **Verify.** The provider and reference must match. The amount must be an integer between zero and the reserved maximum in units of ₹0.0001. A missing record is inconclusive. Only an explicit zero confirms no charge.
4. **Settle.** A valid ₹3 statement sets the actual usage to 30,000 units. The regular settlement transaction releases the ₹8 hold and adds ₹3 to spent exactly once. ₹5 becomes available again.
5. **Escalate.** After failed lookups, PostgreSQL schedules retries after 5 and 10 seconds. Three completed failures move the attempt to the dead-letter queue. It stays in the attempts table with its full hold and stops automatic retries. No second queue needs to stay in sync.

## Why two workers cannot settle the same receipt twice

[Migration 017](../../backend/migrations/017_reconciliation.sql) locks one due row with `FOR UPDATE SKIP LOCKED`. The claim commits before the network call. The worker has a two-second HTTP timeout and a 15-second lease. If it dies, another worker can claim the row after expiry. Crashed lookups do not count as completed failures.

Only a matching, unexpired claim with no recorded charge can finish. A late owner decision or worker result cannot replace an existing amount. Settlement remains a separate transaction. If the worker stops between recording usage and settlement, the next worker can finish the outstanding receipt.

## Operator guide

- Open the project budget and choose **Refresh budget**. The oldest 50 due holds appear first. Review the request ID, provider, amount held and last lookup result.
- A worker logs `usage_dead_letter` on the third failed lookup. Once a minute it logs `usage_overdue` with the total number of unresolved attempts at least five minutes past review time, if any. These are local structured warnings. No external paging service is connected.
- After correcting a provider problem, an owner can select **Retry receipt lookup** for another three checks. The API records the latest requeue actor. Requeuing leaves the money reserved.
- An owner with independent evidence can enter a confirmed charge and receipt ID. Verify the evidence before submitting. Token Plus records the owner's decision and does not independently authenticate a manually supplied receipt ID. If an amount is already recorded, a conflicting submission returns 409.
- Pre-migration attempts without a billing reference require manual review. For demo tenants the normal demo expiry policy still applies.

## Verification and boundaries

The [integration test](../../backend/tests/reconcile.integration.ts) runs with the default worker stopped on a disposable database. It covers competing claims, expired leases, invalid evidence, backoff, overdue warnings, role checks, zero charges and a race with owner resolution.

The [end-to-end drill](../../scripts/check-reconciliation.mjs) runs on the [recovery stack](resilience.md) with the worker running. It requests a missing stream receipt, checks the full ₹8 hold, advances only the synthetic tenant's review time, then requires one attempt, one lookup, ₹3 spent and zero held. Run `node scripts/check-reconciliation.mjs` before the outage drill.

Only Mock A and Mock B implement this lookup. Each keeps up to 10,000 statements in memory for up to an hour. A restart, eviction or expiry may leave no record. The worker keeps the hold in those cases. This simulation does not establish that a live provider offers per-request billing evidence.
