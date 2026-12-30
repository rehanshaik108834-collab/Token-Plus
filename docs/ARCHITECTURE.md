# Token Plus architecture

A React inspector sends a support question to the Express gateway. The gateway validates the shared schema and streams events from Mock A. Before output starts it may switch once to Mock B. The client requires a completion marker.

The settlement worker runs independently. It claims reported usage in PostgreSQL and converts a hold into spending. Today the SQL module is exercised separately. The gateway has no authorization or billing enforcement yet. Keep it local.

See [process boundaries](decisions/001-processes.md) and the [integration review](integration-review.md).
