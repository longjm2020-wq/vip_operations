-- The desktop lease stays owner-exclusive. Only a capable client may consume
-- employee work. Separate mailboxes keep ordinary chats backwards compatible.
ALTER TABLE public.subscription_inference ADD COLUMN agent_slots smallint
  NOT NULL DEFAULT 0 CHECK (agent_slots BETWEEN 0 AND 4);

CREATE UNLOGGED TABLE public.subscription_agent_jobs (
  job_id uuid PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES public.subscription_inference(owner_id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline timestamptz NOT NULL,
  request_cipher text,
  answer_cipher text,
  CHECK (request_cipher IS NULL OR answer_cipher IS NULL)
);
CREATE INDEX subscription_agent_queue ON public.subscription_agent_jobs(owner_id, client_id, queued_at);
