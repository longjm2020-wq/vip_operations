CREATE TABLE public.personal_assistant_employee_workflows (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 48),
  goal text NOT NULL CHECK (length(goal) BETWEEN 2 AND 8000),
  employee_id uuid,
  review_mode text NOT NULL CHECK (review_mode IN ('adaptive','fast','final_only','strict')),
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (employee_id, user_id) REFERENCES public.personal_assistant_employees(id,user_id)
);
CREATE INDEX employee_workflows_by_owner ON public.personal_assistant_employee_workflows(user_id,updated_at DESC);
