# Two Express gateways behind one HTTPS endpoint

Horizontal scaling adds another process that runs the same gateway code. Each request still goes to one process. The client keeps one URL, and either process can verify the same key and use the same budget. The worker still settles usage independently.

```mermaid
flowchart TD
    Browser -->|HTTPS| Caddy
    Caddy -->|least connections| A[Gateway 1]
    Caddy -->|least connections| B[Gateway 2]
    A & B --> PG[(PostgreSQL)]
    A & B --> R[(Redis)]
    A & B --> M[Mock providers]
    W[Worker] --> PG
```

## Why state placement matters

| State | Owner | What happens when the next request switches gateways? |
|---|---|---|
| Keys, budgets, attempts, activity | PostgreSQL | Both replicas see one ledger. The atomic reservation protects the cap. |
| Rate limits, FAQ entries, circuit state | Redis | A different process can replay the approved answer and still count that request. |
| Waiting requests, open streams, database pool | Each Express process | Each process has its own limits. An open stream cannot migrate. The default two-gateway overlay splits [ten application connections](pools.md) into two pools of five. |

Caddy checks each upstream's `/ready` every two seconds with a one-second timeout. The route requires HTTP 200. Health checks can take time to detect a failure. A request sent in that window can fail. The proxy forwards chunks promptly and does not retry POST requests. Replaying a request whose charge is unknown could create a duplicate attempt. The gateway's own provider fallback still follows its separate reservation rules.

Caddy waits for two consecutive failed readiness checks before removing a gateway. This tolerates an isolated delayed response at the cost of a longer outage detection window. The edge retires idle upstream sockets after two seconds.

### Why least connections

The [earlier CI run](https://github.com/rehanshaik108834-collab/Token-Plus/actions/runs/53102697974) returned HTTP 503 without a gateway ID during the outage drill. With Caddy 2.11.9 and round robin, taking one replica offline locally yielded 30 successful serial readiness checks, then 28 failures in 600 concurrent probes. Caddy logged “no upstreams available” with a healthy survivor.

Least connections favors an available gateway with fewer active requests. This helps when stream lengths differ. Ties can send adjacent requests to the same gateway. Test that both processes serve traffic and every request has one owner. Exact halves are unnecessary. With the new policy, all 600 concurrent probes succeeded at widths 4, 12 and 4 after readiness stabilized. The test also sends real chat POSTs with retries disabled. This finding concerns replica loss. It does not explain older burst errors with all gateways online.

## Run the local exercise

Use a clean, disposable `tp-drill10` project. Follow the [release setup](../RELEASE.md) through the image build, using a fresh tag. Use the default Compose container names and loopback bindings, a 40 ms mock delay and no competing clients. Do not use an invited or customer environment. The exercise stops the second gateway and restarts it in a finally block.

After scaling down, Compose can keep gateway 2. Before scaling back up, run `docker compose down` only on that disposable project, without removing volumes. This prevents Compose assigning 2 and 3 when the proxy expects 1 and 2.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml;compose.scale.yaml'
$env:DEADLINE_MS='5000'
docker compose up --no-build -d --wait --wait-timeout 120
node scripts/check-isolation.mjs
node scripts/check-edge.mjs
node scripts/check-scale.mjs
```

The [overlay](../../compose.scale.yaml) explicitly names two upstreams using the Compose project name. Adding more containers requires updating the upstream list too. Only the HTTPS edge and its HTTP redirect publish ports. The [check](../../scripts/check-scale.mjs) matches the HTTPS request IDs against container logs, so no internal addresses need to be exposed in response headers.

## Verified outcomes

- With an 80,000-unit cap, eight uncached calls reached both gateways. One reserved 80,000 and settled 30,000. Seven received HTTP 402. The remaining 50,000 cannot cover another maximum reservation.
- A fresh session made 60 FAQ calls. Both replicas served cache hits. There was one provider call and the 61st request received HTTP 429.
- A simulated stream interruption delivered partial primary text without a completion marker, backup attempt or proxy replay.
- After the second gateway stopped and readiness probes stabilized, the survivor handled four new streams using an existing demo key. Once the stopped replica recovered, the next four reached both processes. The project recorded eight calls, 240,000 spent and zero held.

These checks demonstrate traffic distribution and recovery on one machine. They do not measure throughput gains or guarantee uninterrupted access during a host, proxy, PostgreSQL or Redis failure. Admission queues and fairness are per process. A shared proxy also means the local demo creation limit applies to all visitors together.

## Return to one gateway

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml'
docker compose up --no-build -d --scale gateway=1 --wait --wait-timeout 120
node scripts/check-isolation.mjs
node scripts/check-edge.mjs
```

Only run the [database restore and rollback drill](../RELEASE.md#rehearse-recovery) after this scale-down. Use `docker compose stop` to stop the disposable stack when finished.
