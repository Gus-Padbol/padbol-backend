BEGIN;
DO $patch$
DECLARE source text; patched text;
BEGIN
 source:=pg_get_functiondef('public.preparar_marcador_antes_ocupacion_candidate(bigint,bigint,uuid,bigint)'::regprocedure);
 IF md5(source)<>'13df572a03052cde2e2905dbc9910a25' THEN RAISE EXCEPTION 'Unexpected tournament allocator definition';END IF;
 patched:=replace(source,$old$lower(coalesce(s.estado,'')) NOT IN('terminado','finalizado','cancelado')$old$,$new$lower(coalesce(s.estado,'')) NOT IN('terminado','finalizado','cancelado','suspendido')$new$);
 IF patched=source THEN RAISE EXCEPTION 'Allocator predicate unchanged';END IF;
 EXECUTE patched;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
