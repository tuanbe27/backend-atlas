CREATE TABLE checkpoints (
  stream text PRIMARY KEY,
  token text NOT NULL
);

-- Token bytes are opaque. Do not split or sort fields in a resume token.
CREATE TABLE applied_tokens (
  stream text NOT NULL,
  token text NOT NULL,
  PRIMARY KEY (stream, token)
);

CREATE TABLE totals (
  stream text PRIMARY KEY,
  amount integer NOT NULL
);

CREATE TABLE projected (
  stream text NOT NULL,
  id text NOT NULL,
  version integer NOT NULL,
  PRIMARY KEY (stream, id)
);
