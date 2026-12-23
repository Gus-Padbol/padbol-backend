/** Read-only startup guard. Never creates/alters tables or enables a module. */
export async function assertAltaSedeSchemaReady(pool) {
  if(typeof pool?.query!=='function')throw new TypeError('Explicit PostgreSQL pool required');
  try {
    for (const sql of [
      `SELECT id,nombre,pais,ciudad,direccion,telefono,email_contacto,cantidad_canchas,numero_licencia,estado,tipo_sede,licencia_activa,alta_estado,provisoria_hasta,alta_en,horario_apertura,horario_cierre,precio_por_reserva,precio_60min,precio_90min,precio_120min,whatsapp_contacto,habilitada_en,revocada_en,actualizado_en FROM public.sedes LIMIT 0`,
      'SELECT sede_id,titular_user_id,titular_nombre,titular_email,titular_telefono,idempotency_key,idempotency_payload_hash,motivo_revocacion FROM public.sedes_altas_privadas LIMIT 0',
      'SELECT id,sede_id,nombre,deporte,estado FROM public.canchas LIMIT 0',
      'SELECT id,user_id,email,role,alcance,sede_id FROM public.user_roles LIMIT 0',
      'SELECT id,sede_id,accion,principal_user_id,estado_anterior,estado_nuevo,idempotency_key,payload_hash,provisoria_hasta,motivo,created_at FROM public.sedes_altas_auditoria LIMIT 0',
    ]) await pool.query(sql);
    const {rows}=await pool.query(`SELECT c.relrowsecurity AS rls,
      has_table_privilege('anon','public.sedes_altas_auditoria','SELECT,INSERT,UPDATE,DELETE') AS anon_access,
      has_table_privilege('authenticated','public.sedes_altas_auditoria','SELECT,INSERT,UPDATE,DELETE') AS authenticated_access
      FROM pg_class c WHERE c.oid='public.sedes_altas_auditoria'::regclass`);
    if(rows.length!==1||rows[0].rls!==true||rows[0].anon_access!==false||rows[0].authenticated_access!==false)throw Error('Unsafe audit access');
    const privateAccess=await pool.query(`SELECT c.relrowsecurity AS rls,
      has_table_privilege('anon','public.sedes_altas_privadas','SELECT,INSERT,UPDATE,DELETE') AS anon_access,
      has_table_privilege('authenticated','public.sedes_altas_privadas','SELECT,INSERT,UPDATE,DELETE') AS authenticated_access
      FROM pg_class c WHERE c.oid='public.sedes_altas_privadas'::regclass`);
    if(privateAccess.rows.length!==1||privateAccess.rows[0].rls!==true||privateAccess.rows[0].anon_access!==false||privateAccess.rows[0].authenticated_access!==false)throw Error('Unsafe private access');
    const leaked=await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='sedes' AND column_name IN ('titular_user_id','titular_nombre','titular_email','titular_telefono','idempotency_key','idempotency_payload_hash','motivo_revocacion')`);
    if(leaked.rows.length)throw Error('Private columns on public table');
    const guards=await pool.query(`SELECT t.tgname FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND ((t.tgrelid='public.sedes'::regclass AND t.tgname='pm_sede_alta_lifecycle_guard') OR (t.tgrelid='public.reservas'::regclass AND t.tgname='pm_reserva_sede_alta_guard'))`);
    if(guards.rows.length!==2)throw Error('Lifecycle guards missing');
    return true;
  } catch {throw new Error('ALTA_SCHEMA_NOT_READY');}
}
