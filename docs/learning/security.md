# Credential security in Token Plus

Imagine two developers press Rotate on the same project key. Only one should receive a usable replacement. Later, the owner should be able to tell who changed it without being able to retrieve either secret from the history.

## How a change works

1. Express verifies the identity. A database transaction selects the organization, checks membership and checks project grants for developers. Provider credentials require an owner.
2. Creating a key, rotating a key and saving a provider secret share a rolling allowance of 30 successful changes per minute per organization and identity. A PostgreSQL transaction lock makes simultaneous writers for that identity take turns. Each checks the committed history in a separate statement after acquiring the lock. This works across gateway processes sharing PostgreSQL.
3. Rotation updates only an active, unexpired row. If another transaction already revoked the key, the update matches no rows and returns 404. The winner issues a replacement with the same purpose. The API returns the new secret once.
4. The same transaction inserts a [credential event](../../backend/migrations/016_security_events.sql). A failed insert rolls back the change. The event stores identifiers, provider name where applicable, actor issuer and subject, action and database time. It has no field for request bodies, key digests, provider ciphertext or raw credentials.
5. At the limit, creation, rotation and provider saves return 429. An owner can still remove a provider credential. Authorized users can still revoke a key. This limit controls successful changes only. Rejected traffic still needs request limits at the ingress.

## Reading the history

Owners and auditors can request `GET /v1/organizations/:org/security-events` with their identity token. The API returns up to 50 events ordered by descending database ID. Pass the returned `next` string as `?before=...` until it is null. Preserve IDs as strings. Concurrent commits may become visible out of sequence, so refresh the first page to see recent activity.

Row-level security scopes reads and inserts to the transaction's organization. The access role can append events but cannot edit or delete individual entries. Database administrators retain control, and deleting an organization cascades to its history. A compromised writer could append false records. The history covers successful management credential changes since migration 016. It excludes demo creation, failed attempts, invitations, grants and budget edits. Actor identifiers are sensitive. Define retention and independent storage before relying on this for compliance.

## Reproduce locally

With the local Compose stack running on the current image, run these checks against disposable data and simulated providers.

```sh
docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/members.integration.ts
docker compose exec -T -e TEST_SERVICE=gateway gateway node --import tsx --test backend/tests/runtime.integration.ts
docker compose exec -T -e TEST_SERVICE=worker worker node --import tsx --test backend/tests/runtime.integration.ts
```

The membership test stubs identity verification and uses real PostgreSQL and Redis. It races rotations and submits 31 key requests after one provider save. Expect 29 keys, two rejections and successful cleanup at the limit. The 30 writes and 30 removals form two pages with 60 distinct IDs. The role checks verify that the gateway login before role selection and the worker cannot read the history directly.
