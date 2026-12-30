# 001 · One core, two processes

The API and worker share TypeScript modules and a database. Separate entry points let a worker restart while the API streams a response. Moving budget admission to another service would add a network dependency before every paid request.

The tradeoff is coordinated database migrations. Keep changes compatible with both processes during rollout. The planned sandbox order service owns its records independently so a lost confirmation can be checked against the service that applied the refund.
