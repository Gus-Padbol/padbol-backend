import { canReadQaCatalogRow, pickPlayerSedeSummary } from '../lib/qaCatalogVisibility.js';
import { canEditSedeAlta, selectWithAltaLifecycle } from '../lib/jefe26SedeLifecycle.js';
import { normalizeSedeAmenities } from '../utils/sedeAmenities.js';
import { enrichSedesWithCourtCatalog } from '../lib/sedeCourtCatalog.js';
import {
  enrichSedeWithHeroPhoto,
  capSedeFotoUrls,
  capSedeFotosDestacadas,
  MAX_FOTOS_SEDE,
  normalizeSedeFotoUrls,
  resolveSedeHeroFotoUrl,
} from '../utils/sedeHero.js';
import { fetchSedeUpcomingPartidos } from './partidos.js';
import { SEDE_PERFIL_SELECT, buildSedePagosIndicadores, pickPublicSedeRow } from '../utils/sedePublicSelect.js';
import { filterSedePatchForRole, requireSedeAdminForId } from '../lib/authAccess.js';
import { sedeOperationAuditEnabled, boundedPublicName } from '../lib/sedeOperationAudit.js';
import { updateSedeProfileAudited } from '../lib/sedeProfileAuditStore.js';
import { mapTorneoPublicRow, TORNEO_PUBLIC_SELECT } from '../lib/dto/legacyPublic.js';
import { pickPublicManualVenueLocation } from '../lib/miSedeSettings.js';

function parseSedeId(raw) {
  const sedeId = parseInt(raw, 10);
  if (Number.isNaN(sedeId)) return null;
  return sedeId;
}

/**
 * Update sede by PK; avoid .single() when PostgREST may return multiple rows.
 * Selecciona además mp_access_token/stripe_account_id SOLO para calcular los
 * indicadores booleanos de pagos; la fila cruda nunca se devuelve al cliente:
 * toda respuesta pasa por pickPublicSedeRow (whitelist sin secretos).
 */
const SEDE_UPDATE_SELECT = `${SEDE_PERFIL_SELECT}, mp_access_token, stripe_account_id`;

async function updateSedeById(supabaseAdmin, sedeId, patch) {
  const { data, error } = await supabaseAdmin
    .from('sedes')
    .update(patch)
    .eq('id', sedeId)
    .select(selectWithAltaLifecycle(SEDE_UPDATE_SELECT))
    .limit(1);

  if (error) throw error;
  if (Array.isArray(data)) return data[0] ?? null;
  return data ?? null;
}

async function selectSedeById(supabaseAdmin, sedeId) {
  const { data, error } = await supabaseAdmin
    .from('sedes')
    .select(selectWithAltaLifecycle(SEDE_UPDATE_SELECT))
    .eq('id', sedeId)
    .limit(1);
  if (error) throw error;
  if (Array.isArray(data)) return data[0] ?? null;
  return data ?? null;
}

function getTodayDateStr() {
  const nowAR = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));
  const year = nowAR.getFullYear();
  const month = String(nowAR.getMonth() + 1).padStart(2, '0');
  const day = String(nowAR.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatHorario(hora) {
  if (!hora) return null;
  return String(hora).slice(0, 5);
}

function buildHorarios(sede) {
  const apertura = formatHorario(sede?.horario_apertura);
  const cierre = formatHorario(sede?.horario_cierre);
  let label = null;

  if (apertura && cierre) label = `${apertura} – ${cierre}`;
  else if (apertura) label = `Desde ${apertura}`;
  else if (cierre) label = `Hasta ${cierre}`;

  return { apertura, cierre, label };
}

function buildCoords(sede) {
  const lat = sede?.latitud ?? sede?.latitude;
  const lng = sede?.longitud ?? sede?.longitude;
  if (lat == null || lng == null) return null;

  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  return { latitude, longitude };
}

function collectSedeFotos(sede, hubImageUrl = null) {
  const urls = [];

  const destacadas = normalizeSedeFotoUrls(sede?.fotos_destacadas);
  for (const url of destacadas) urls.push(url);

  if (sede?.foto_portada) urls.push(String(sede.foto_portada).trim());

  const hero = resolveSedeHeroFotoUrl(sede);
  if (hero) urls.push(hero);

  if (hubImageUrl) urls.push(hubImageUrl);
  if (sede?.foto_url) urls.push(sede.foto_url);

  for (const url of normalizeSedeFotoUrls(sede?.fotos_urls)) {
    urls.push(url);
  }

  for (const item of sede?.imagenes ?? []) {
    const url = typeof item === 'string' ? item : item?.url;
    if (url) urls.push(url);
  }

  return [...new Set(urls.filter(Boolean))];
}

async function fetchHubHeroImage(supabaseAdmin, deporte = 'padbol') {
  try {
    const { data, error } = await supabaseAdmin
      .from('hub_deporte_config')
      .select('imagen_url')
      .eq('deporte', deporte)
      .eq('card_key', 'reservar')
      .limit(1)
      .maybeSingle();

    if (error) throw error;
    return data?.imagen_url ?? null;
  } catch {
    return null;
  }
}

export function mountSedesProfileRoutes(app, {
  qaCatalogAudience = async () => null,
  supabase,
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
  decorateVisibleSedeCovers = async rows => rows,
  readManualVenueLocation = async () => null,
  env = process.env,
}) {
  /** Sesión opcional: lectura pública; con Bearer se enriquecen flags en partidos. */
  async function optionalAuthUser(req) {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7);
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return null;
    return data.user;
  }

  app.get('/api/sedes/:id/perfil', async (req, res) => {
    try {
      const sedeId = parseSedeId(req.params.id);
      if (sedeId == null) {
        return res.status(400).json({ error: 'ID de sede inválido' });
      }

      const { data: sede, error } = await supabase
        .from('sedes')
        .select(selectWithAltaLifecycle(`${SEDE_PERFIL_SELECT},es_prueba`))
        .eq('id', sedeId)
        .maybeSingle();

      if (error) throw error;
      if (!sede || !canReadQaCatalogRow(sede, await qaCatalogAudience(req))) {
        return res.status(404).json({ error: 'Sede no encontrada' });
      }

      // Both enrichments start from the already-authorized same venue row and
      // are independent. Resolve them concurrently, then merge only confirmed
      // fields; the sport-specific hub hero still runs after the catalog choice.
      const [catalogRows, coverRows, manualLocation] = await Promise.all([
        enrichSedesWithCourtCatalog(supabaseAdmin, [sede]),
        decorateVisibleSedeCovers([sede]),
        readManualVenueLocation(sedeId),
      ]);
      const withCatalog = catalogRows?.[0] || sede;
      const coverRow = coverRows?.[0];
      const withCover = { ...withCatalog };
      // The cover read started from the original row: never let its stale
      // base fields overwrite the independently verified court catalogue.
      for (const key of ['foto_portada', 'hero_foto_url', 'cover_qa_expires_in']) {
        if (coverRow && Object.prototype.hasOwnProperty.call(coverRow, key)) withCover[key] = coverRow[key];
      }
      if(withCover.cover_qa_expires_in)res.set('Cache-Control','private, no-store');
      const sedeEnriched = enrichSedeWithHeroPhoto(withCover);
      const deporte = (sedeEnriched.deportes_disponibles?.[0] ?? 'padbol').toLowerCase();
      const hubHero = await fetchHubHeroImage(supabaseAdmin, deporte);
      const fotos = collectSedeFotos(sedeEnriched, hubHero);
      const horarios = buildHorarios(sedeEnriched);
      const coords = buildCoords(sedeEnriched);
      const deportesDisponibles = sedeEnriched.canchas_por_deporte.map(({ deporte, cantidad }) => ({ deporte, canchas_count: cantidad }));
      const canchasCount = sedeEnriched.canchas_activas.length;

      const tagline = sedeEnriched.slogan ?? sedeEnriched.descripcion ?? null;
      const amenities = normalizeSedeAmenities(sedeEnriched.amenities ?? []);
      const historia = sedeEnriched.historia ?? sedeEnriched.descripcion_larga ?? null;

      res.json({
        sede: {
          ...pickPlayerSedeSummary(pickPublicSedeRow(sedeEnriched)),
          catalogo_canchas_configurado: sedeEnriched.catalogo_canchas_configurado,
          canchas_activas: sedeEnriched.canchas_activas,
          canchas_por_deporte: sedeEnriched.canchas_por_deporte,
        },
        hero_foto_url: sedeEnriched.hero_foto_url ?? null,
        foto_portada: sedeEnriched.foto_portada ?? null,
        fotos_destacadas: sedeEnriched.fotos_destacadas ?? [],
        fotos,
        slogan: tagline,
        logo_url: sedeEnriched.logo_url ?? null,
        descripcion: historia,
        historia,
        amenities,
        horarios,
        canchas_count: canchasCount,
        deportes_disponibles: deportesDisponibles,
        coords,
        ubicacion_manual: pickPublicManualVenueLocation(manualLocation,sedeEnriched),
      });
    } catch (err) {
      console.error('❌ Error GET /api/sedes/:id/perfil:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/sedes/:id/torneos', async (req, res) => {
    try {
      const { user, status, error: authError } = await getAuthenticatedUser(req);
      if (!user) {
        return res.status(status).json({ error: authError });
      }

      const sedeId = parseSedeId(req.params.id);
      if (sedeId == null) {
        return res.status(400).json({ error: 'ID de sede inválido' });
      }

      const upcoming = String(req.query.upcoming ?? '').toLowerCase() === 'true';
      const today = getTodayDateStr();

      let query = supabase
        .from('torneos')
        .select(`${TORNEO_PUBLIC_SELECT},es_prueba`)
        .eq('sede_id', sedeId);

      if (upcoming) {
        query = query
          .gte('fecha_inicio', today)
          .neq('estado', 'finalizado')
          .order('fecha_inicio', { ascending: true })
          .limit(3);
      } else {
        query = query.order('fecha_inicio', { ascending: false }).limit(10);
      }

      const { data, error } = await query;
      if (error) throw error;

      const audience = await qaCatalogAudience(req);
      res.json({ torneos: (data ?? []).filter(row => canReadQaCatalogRow(row, audience)).map(mapTorneoPublicRow) });
    } catch (err) {
      console.error('❌ Error GET /api/sedes/:id/torneos:', err.message);
      res.json({ torneos: [] });
    }
  });

  app.get('/api/sedes/:id/partidos', async (req, res) => {
    try {
      const sedeId = parseSedeId(req.params.id);
      if (sedeId == null) {
        return res.status(400).json({ error: 'ID de sede inválido' });
      }

      const upcoming = String(req.query.upcoming ?? '').toLowerCase() === 'true';
      if (!upcoming) {
        return res.status(400).json({ error: 'Usá upcoming=true para listar partidos próximos' });
      }

      const limitRaw = parseInt(String(req.query.limit ?? '3'), 10);
      const limit = Number.isFinite(limitRaw) ? limitRaw : 3;

      const user = await optionalAuthUser(req);
      const partidos = await fetchSedeUpcomingPartidos(supabaseAdmin, sedeId, user, { limit });
      res.json({ partidos });
    } catch (err) {
      console.error('❌ Error GET /api/sedes/:id/partidos:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.patch('/api/sedes/:id', async (req, res) => {
    try {
      const sedeId = parseSedeId(req.params.id);
      if (sedeId == null) {
        return res.status(400).json({ error: 'ID de sede inválido' });
      }

      const auth = await requireSedeAdminForId(req, res, sedeId, {
        getAuthenticatedUser,
        fetchUserRoleRowForAuthUser,
        legacySuperAdminEmails,
      });
      if (!auth) return;

      const body = req.body ?? {};
      if (auth.role.rol !== 'super_admin' && !await canEditSedeAlta({supabaseAdmin,sedeId})) {
        return res.status(403).json({error:'La sede no está habilitada para esta operación'});
      }
      const patch = {};
      const hop = (key) => Object.prototype.hasOwnProperty.call(body, key);

      if (hop('amenities')) {
        patch.amenities = normalizeSedeAmenities(body.amenities);
      }
      if (hop('descripcion')) {
        const text = String(body.descripcion ?? '').trim();
        patch.descripcion = text ? text.slice(0, 300) : null;
      }
      if (hop('slogan')) {
        const text = String(body.slogan ?? '').trim();
        patch.slogan = text ? text.slice(0, 300) : null;
      }
      if (hop('historia')) {
        const text = String(body.historia ?? '').trim();
        patch.historia = text ? text.slice(0, 500) : null;
      }
      if (hop('fotos_destacadas')) {
        const raw = Array.isArray(body.fotos_destacadas) ? body.fotos_destacadas : [];
        patch.fotos_destacadas = capSedeFotosDestacadas(raw);
      }
      if (hop('fotos_urls')) {
        patch.fotos_urls = capSedeFotoUrls(Array.isArray(body.fotos_urls) ? body.fotos_urls : []);
      }
      if (hop('foto_portada')) {
        if (body.foto_portada == null || body.foto_portada === '') {
          patch.foto_portada = null;
        } else {
          const u = String(body.foto_portada).trim();
          if (!/^https?:\/\//i.test(u)) {
            return res.status(400).json({ error: 'foto_portada debe ser una URL http(s) válida' });
          }
          patch.foto_portada = u.slice(0, 2048);
        }
      }

      const passthrough = [
        'nombre', 'direccion', 'ciudad', 'provincia', 'pais', 'telefono', 'email_contacto',
        'horario_apertura', 'horario_cierre', 'moneda', 'metodo_pago', 'pago_manual_instrucciones',
        'instagram', 'facebook', 'tiktok', 'twitter', 'youtube', 'website',
        'color_fondo_logo', 'color_hero_primario', 'color_hero_secundario', 'color_borde_hero',
      ];
      if (auth.role.rol === 'super_admin') {
        passthrough.push('mp_access_token', 'stripe_account_id', 'mp_public_key');
      }
      for (const key of passthrough) {
        if (hop(key)) patch[key] = body[key];
      }
      if (hop('latitud')) patch.latitud = body.latitud == null || body.latitud === '' ? null : Number(body.latitud);
      if (hop('longitud')) patch.longitud = body.longitud == null || body.longitud === '' ? null : Number(body.longitud);

      /** Precios por duración (columnas en `sedes`; ver sedes_precios_por_duracion.sql). */
      const parsePrecioDuracion = (raw, fieldName) => {
        if (raw === null || raw === '') return null;
        const p = Number(String(raw).replace(/\./g, '').replace(',', '.'));
        if (!Number.isFinite(p) || p < 0) {
          throw Object.assign(new Error(`${fieldName} inválido`), { statusCode: 400 });
        }
        return Math.round(p);
      };
      const precioKeys = [
        ['precio_60min', 'precio_60'],
        ['precio_90min', 'precio_90'],
        ['precio_120min', 'precio_120'],
        ['precio_turno', null],
      ];
      for (const [canonical, alias] of precioKeys) {
        const sourceKey = hop(canonical) ? canonical : alias && hop(alias) ? alias : null;
        if (!sourceKey) continue;
        try {
          patch[canonical] = parsePrecioDuracion(body[sourceKey], canonical);
        } catch (e) {
          const st = e.statusCode || 400;
          return res.status(st).json({ error: e.message || String(e) });
        }
      }
      if (
        Object.prototype.hasOwnProperty.call(patch, 'precio_90min') &&
        patch.precio_90min != null
      ) {
        patch.precio_turno = patch.precio_90min;
      }

      if (hop('surge_activo')) {
        patch.surge_activo = body.surge_activo === true || body.surge_activo === 'true' || body.surge_activo === 1;
      }
      for (const surgeKey of ['surge_precio_minimo', 'surge_precio_maximo']) {
        if (!hop(surgeKey)) continue;
        const raw = body[surgeKey];
        if (raw === null || raw === '') {
          patch[surgeKey] = null;
          continue;
        }
        try {
          patch[surgeKey] = parsePrecioDuracion(raw, surgeKey);
        } catch (e) {
          const st = e.statusCode || 400;
          return res.status(st).json({ error: e.message || String(e) });
        }
      }

      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ error: 'Ningún campo reconocido para actualizar' });
      }

      const safePatch = filterSedePatchForRole(patch, auth.role);
      let updated;
      if (sedeOperationAuditEnabled(env)) {
        if (!pgPool?.connect) throw Object.assign(new Error('QA_AUDIT_POOL_UNAVAILABLE'), { status: 503 });
        await updateSedeProfileAudited(pgPool, { sedeId, actorId: auth.user.id, actorName: boundedPublicName(auth.user), patch: safePatch, env });
        updated = await selectSedeById(supabaseAdmin, sedeId);
      } else {
        updated = await updateSedeById(supabaseAdmin, sedeId, safePatch);
      }

      if (!updated) return res.status(404).json({ error: 'Sede no encontrada' });

      // Nunca ecoar la fila cruda ni el secreto guardado: DTO público +
      // indicadores booleanos de pagos (sin valores ni máscaras).
      res.json({
        sede: pickPublicSedeRow(enrichSedeWithHeroPhoto(updated)),
        pagos: buildSedePagosIndicadores(updated),
      });
    } catch (err) {
      const auditErrors={PROFILE_FORBIDDEN:[403,'El permiso de edición cambió. Actualiza la sesión.'],PROFILE_SENSITIVE_FORBIDDEN:[403,'El permiso de edición cambió. Actualiza la sesión.'],VENUE_OWNED_ALTA_UNAVAILABLE:[409,'La sede no está habilitada para esta operación.'],QA_AUDIT_POOL_UNAVAILABLE:[503,'El registro de cambios no está disponible.'],QA_RUNTIME_UNAVAILABLE:[503,'El servicio de QA no está disponible.'],SEDE_NOT_FOUND:[404,'Sede no encontrada'],PROFILE_PATCH_INVALID:[400,'Revisa los datos de la sede.'],PROFILE_PATCH_FIELD_INVALID:[400,'Revisa los datos de la sede.']};
      const known=auditErrors[err.code||err.message];
      if(known)return res.status(known[0]).json({error:known[1]});
      console.error('❌ Error PATCH /api/sedes/:id:', err.message);
      res.status(500).json({ error: 'Error interno al actualizar la sede' });
    }
  });

  app.post('/api/sedes/:id/fotos', async (req, res) => {
    try {
      const sedeId = parseSedeId(req.params.id);
      if (sedeId == null) {
        return res.status(400).json({ error: 'ID de sede inválido' });
      }

      const auth = await requireSedeAdminForId(req, res, sedeId, {
        getAuthenticatedUser,
        fetchUserRoleRowForAuthUser,
        legacySuperAdminEmails,
      });
      if (!auth) return;

      const { foto_base64, mime_type } = req.body ?? {};
      if (!foto_base64) {
        return res.status(400).json({ error: 'foto_base64 es requerido' });
      }

      const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
      const normalizedMime = String(mime_type || 'image/jpeg').toLowerCase();
      if (!allowedMimeTypes.includes(normalizedMime)) {
        return res.status(400).json({ error: 'mime_type de imagen no soportado' });
      }

      const { data: sedeRow, error: fetchErr } = await supabaseAdmin
        .from('sedes')
        .select('id, fotos_urls')
        .eq('id', sedeId)
        .maybeSingle();

      if (fetchErr) throw fetchErr;
      if (!sedeRow) {
        return res.status(404).json({ error: 'Sede no encontrada' });
      }

      const currentFotos = normalizeSedeFotoUrls(sedeRow.fotos_urls);
      if (currentFotos.length >= MAX_FOTOS_SEDE) {
        return res.status(409).json({
          error: `La sede ya tiene el máximo de ${MAX_FOTOS_SEDE} fotos`,
          max_fotos: MAX_FOTOS_SEDE,
        });
      }

      const base64Data = String(foto_base64).replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');
      if (!buffer.length) {
        return res.status(400).json({ error: 'Imagen inválida' });
      }

      const maxBytes = 2 * 1024 * 1024;
      if (buffer.length > maxBytes) {
        return res.status(400).json({ error: 'La imagen supera el tamaño máximo permitido (2 MB)' });
      }

      const ext = normalizedMime.includes('png')
        ? 'png'
        : normalizedMime.includes('webp')
          ? 'webp'
          : 'jpg';
      const storagePath = `${sedeId}/fotos/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;

      const { error: uploadError } = await supabaseAdmin.storage
        .from('sedes')
        .upload(storagePath, buffer, {
          contentType: normalizedMime,
          upsert: false,
        });

      if (uploadError) throw uploadError;

      const { data: publicUrlData } = supabaseAdmin.storage.from('sedes').getPublicUrl(storagePath);
      const fotoUrl = publicUrlData?.publicUrl;
      if (!fotoUrl) {
        return res.status(500).json({ error: 'No se pudo obtener la URL pública de la foto' });
      }

      const fotos_urls = capSedeFotoUrls([...currentFotos, fotoUrl]);

      const updated = await updateSedeById(supabaseAdmin, sedeId, { fotos_urls });

      if (!updated) {
        return res.status(404).json({ error: 'Sede no encontrada' });
      }

      console.log(`✓ POST /api/sedes/${sedeId}/fotos — ${fotos_urls.length}/${MAX_FOTOS_SEDE}`);
      return res.status(201).json({
        ok: true,
        foto_url: fotoUrl,
        fotos_urls,
        sede: pickPublicSedeRow(enrichSedeWithHeroPhoto(updated)),
      });
    } catch (err) {
      console.error('❌ POST /api/sedes/:id/fotos:', err.message);
      return res.status(500).json({ error: err.message || 'Error al subir foto' });
    }
  });
}
