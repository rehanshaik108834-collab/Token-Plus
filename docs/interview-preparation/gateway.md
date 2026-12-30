# Gateway interview prompts

**Why keep a reservation after a timeout?** The provider may have processed the request. With ₹15 available and ₹8 pending, a ₹5 backup leaves ₹2 available. Count both attempts independently.

**Does the embedded budget test prove horizontal scaling?** No. It verifies the SQL on one embedded instance. The release check requires independent gateway processes against the same PostgreSQL budget.

**Why stop after partial output?** A second model could contradict the first. The client should mark the incomplete reply and preserve the request ID.
