ALTER TABLE attempts DROP CONSTRAINT attempts_provider_check,
  ADD CONSTRAINT attempts_provider_check CHECK(provider IN ('mock-a','mock-b','groq','gemini')),
  ADD COLUMN input_tokens integer,
  ADD COLUMN output_tokens integer,
  ADD CONSTRAINT provider_tokens CHECK(
    (input_tokens IS NULL AND output_tokens IS NULL) OR
    (input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND input_tokens BETWEEN 1 AND 4096
      AND output_tokens BETWEEN 1 AND 256 AND actual IS NOT NULL));
GRANT UPDATE(input_tokens,output_tokens) ON attempts TO tp_access;
