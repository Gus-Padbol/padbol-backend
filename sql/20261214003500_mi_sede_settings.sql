BEGIN;
CREATE TABLE IF NOT EXISTS public.sedes_mi_sede_settings (
 sede_id bigint PRIMARY KEY REFERENCES public.sedes(id),
 revision integer NOT NULL CHECK(revision>0),
 settings jsonb NOT NULL CHECK(jsonb_typeof(settings)='object' AND octet_length(settings::text)<=40000),
 updated_by uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.sedes_mi_sede_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sedes_mi_sede_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.sedes_mi_sede_settings FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.sedes_mi_sede_settings TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
