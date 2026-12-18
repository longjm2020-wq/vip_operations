-- One opt-in desktop per owner. Never persist CLI credentials, profile names or plaintext.
CREATE UNLOGGED TABLE IF NOT EXISTS public.subscription_inference (
  owner_id bigint PRIMARY KEY,
  client_id uuid NOT NULL,
  engine text NOT NULL CHECK (engine IN ('codex','antigravity')),
  online_until timestamptz NOT NULL,
  job_id uuid,
  deadline timestamptz,
  request_cipher text,
  answer_cipher text
);
