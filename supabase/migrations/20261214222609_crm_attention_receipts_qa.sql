-- QA-only private operation receipts. No client or service-role grants.
CREATE TABLE IF NOT EXISTS public.crm_qa_attention_receipts (
 actor_id uuid NOT NULL REFERENCES auth.users(id),case_type text NOT NULL CHECK(case_type IN ('form','whatsapp')),case_id uuid NOT NULL,operation_id uuid NOT NULL,
 request_hash text NOT NULL CHECK(length(request_hash)=64),outcome text NOT NULL CHECK(outcome IN ('committed','rejected')),result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,case_type,case_id,operation_id)
);
ALTER TABLE public.crm_qa_attention_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_qa_attention_receipts FROM PUBLIC,anon,authenticated,service_role;
