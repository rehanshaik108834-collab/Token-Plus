CREATE TABLE IF NOT EXISTS budgets(
    project text PRIMARY KEY, cap int NOT NULL CHECK(cap>=0),
    held int NOT NULL DEFAULT 0 CHECK(held>=0),
    spent int NOT NULL DEFAULT 0 CHECK(spent>=0),
    CHECK(held+spent<=cap));
CREATE TABLE IF NOT EXISTS attempts(
    id uuid PRIMARY KEY, project text REFERENCES budgets NOT NULL,
    maximum int NOT NULL CHECK(maximum>0), actual int CHECK(actual BETWEEN 0 AND maximum),
    processed boolean NOT NULL DEFAULT false);
