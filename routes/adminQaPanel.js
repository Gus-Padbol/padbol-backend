import multer from 'multer';
import { requireAdminUser, requireContentEditorUser, requireSuperAdminUser } from '../lib/authAccess.js';
import { mountSuperadminResumenRoutes } from './superadminResumen.js';

const ACTIVE_RESERVATION_STATES = new Set(['confirmada', 'completada', 'pagada', 'finalizada']);

function startOfCurrentMonthIso(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

function normalizedSport(row) {
  return String(row?.deporte || row?.sport || 'padbol').trim().toLowerCase() || 'padbol';
}

function sportLabel(value) {
  if (value === 'futbol') return 'Fútbol';
  if (value === 'padel') return 'Pádel';
  if (value === 'tenis') return 'Tenis';
  return value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : '—';
}

function countBy(rows, keyFn) {
  const counts = new Map();
  for (const row of rows || []) {
    const key = keyFn(row);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

function normalizedCountry(value) {
  return String(value || '').replace(/^[\u{1F1E6}-\u{1F1FF}]+\s*/u, '').trim();
}

async function rowsOrThrow(query) {
  const { data, error } = await query;
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

async function profilesForAnalytics(supabaseAdmin) {
  const primary = await supabaseAdmin.from('jugadores_perfil').select('id,created_at,es_prueba');
  if (!primary.error) {
    if (!Array.isArray(primary.data)) throw new Error('Respuesta inválida de perfiles');
    return { rows: primary.data, testFlagAvailable: true };
  }
  const message = String(primary.error.message || '');
  if (!/es_prueba/i.test(message) || !/does not exist|not found|schema cache/i.test(message)) throw primary.error;
  const fallback = await supabaseAdmin.from('jugadores_perfil').select('id,created_at');
  if (fallback.error) throw fallback.error;
  if (!Array.isArray(fallback.data)) throw new Error('Respuesta inválida de perfiles');
  return { rows: fallback.data, testFlagAvailable: false };
}

export async function buildGlobalAdminAnalytics(supabaseAdmin, now = new Date()) {
  const monthStart = startOfCurrentMonthIso(now);
  const today = now.toISOString().slice(0,10);
  const thirtyDaysStart = new Date(now.getTime()-29*86400000).toISOString().slice(0,10);
  const [profileRead, activeVenues, tournaments, recentReservations, venues, courts] = await Promise.all([
    profilesForAnalytics(supabaseAdmin),
    rowsOrThrow(supabaseAdmin.from('sedes').select('id,pais,licencia_activa,numero_licencia,es_prueba')),
    rowsOrThrow(supabaseAdmin.from('torneos').select('id,deporte,estado,fecha_fin,es_prueba')),
    rowsOrThrow(supabaseAdmin.from('reservas').select('id,estado,fecha,created_at,deporte,cancha_id,sede_id')),
    rowsOrThrow(supabaseAdmin.from('sedes').select('id,pais,estado,es_prueba')),
    optionalRows(supabaseAdmin.from('canchas').select('id,deporte')),
  ]);

  const profiles = profileRead.rows;
  const eligibleProfiles = profileRead.testFlagAvailable ? profiles.filter(row => row.es_prueba !== true) : profiles;
  const newProfiles = eligibleProfiles.filter((row) => String(row?.created_at || '') >= monthStart).length;
  const qaVenueIds = new Set(venues.filter(v => v.es_prueba === true).map(v => String(v.id)));
  const activeVenueRows = activeVenues.filter((row) => row.es_prueba !== true && row.licencia_activa === true && String(row.numero_licencia ?? '').trim() !== '');
  const finishedTournaments = tournaments.filter((row) => {
    const state = String(row?.estado || '').toLowerCase();
    return row.es_prueba !== true && ['finalizado', 'finalizada', 'completado', 'completada'].includes(state);
  });
  const reservationsLastMonth = recentReservations.filter((row) => {
    const created = String(row?.fecha || row?.created_at || '').slice(0,10);
    const state = String(row?.estado || '').toLowerCase();
    return created >= thirtyDaysStart && created <= today && !qaVenueIds.has(String(row.sede_id)) && row?.cancelada !== true && ACTIVE_RESERVATION_STATES.has(state);
  });
  const courtSport = new Map(courts.map((court) => [String(court.id), normalizedSport(court)]));
  const completedReservations = reservationsLastMonth;
  const sportRanking = countBy(completedReservations, (row) => {
    const direct = String(row?.deporte || '').trim();
    return direct ? normalizedSport(row) : courtSport.get(String(row?.cancha_id || '')) || 'padbol';
  });
  const topSport = sportRanking[0] || [null, 0];
  const countryLabels = new Map();
  for (const venue of venues.filter(v => v.es_prueba !== true)) {
    const label = normalizedCountry(venue.pais);
    const key = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (key && !countryLabels.has(key)) countryLabels.set(key, label);
  }
  const countries = countBy(venues.filter(v => v.es_prueba !== true), (row) => normalizedCountry(row.pais)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() || null)
    .slice(0, 5)
    .map(([key, sedes_total]) => ({ pais: countryLabels.get(key), cantidad: sedes_total, sedes_total }));

  return {
    jugadores_registrados_total: eligibleProfiles.length,
    jugadores_nuevos_este_mes: newProfiles,
    sedes_activas_total: activeVenueRows.length,
    torneos_finalizados_total: finishedTournaments.length,
    reservas_ultimo_mes_total: reservationsLastMonth.length,
    deporte_mas_popular: {
      deporte: topSport[0],
      label: sportLabel(topSport[0]),
      reservas_realizadas: topSport[1],
      // Alias temporal para clientes previos; el valor ya representa reservas,
      // no torneos creados.
      torneos_creados: topSport[1],
    },
    sedes_por_pais_top5: countries,
    generated_at: now.toISOString(),
    reservas_periodo: {desde: thirtyDaysStart, hasta: today, dias:30},
    sedes_activas_criterio: 'licencia_activa_con_numero',
  };
}

function isMissingRelation(error) {
  return error?.code === '42P01' || /does not exist|not found|schema cache/i.test(String(error?.message || ''));
}

async function optionalRows(query) {
  const { data, error } = await query;
  if (error && !isMissingRelation(error)) throw error;
  return Array.isArray(data) ? data : [];
}

export function mountAdminQaPanelRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails = [],
}) {
  const authDeps = { getAuthenticatedUser, fetchUserRoleRowForAuthUser, legacySuperAdminEmails };

  app.get('/api/admin/analytics-globales', async (req, res) => {
    try {
      const auth = await requireSuperAdminUser(req, res, authDeps);
      if (!auth) return;
      return res.json(await buildGlobalAdminAnalytics(supabaseAdmin));
    } catch (error) {
      console.error('GET /api/admin/analytics-globales:', error.message);
      return res.status(500).json({ error: 'No se pudieron cargar las métricas globales', retryable: true });
    }
  });

  app.get('/api/contratos-sedes', async (req, res) => {
    try {
      const auth = await requireSuperAdminUser(req, res, authDeps);
      if (!auth) return;
      const ids = String(req.query?.sede_ids || '').split(',').map(Number).filter(Number.isFinite);
      if (!ids.length) return res.json([]);
      const rows = await optionalRows(supabaseAdmin.from('contratos_sedes').select('*').in('sede_id', ids));
      return res.json(rows);
    } catch (error) {
      console.error('GET /api/contratos-sedes:', error.message);
      return res.status(500).json({ error: 'No se pudieron cargar los contratos de las sedes', retryable: true });
    }
  });

  app.get('/api/hub-config', async (_req, res) => {
    try {
      return res.json(await optionalRows(supabaseAdmin.from('hub_config').select('*').order('id')));
    } catch (error) {
      return res.status(500).json({ error: 'No se pudo cargar la configuración general del Hub', retryable: true });
    }
  });

  app.get('/api/hub-config/inicio-cards', async (_req, res) => {
    try {
      const rows = await optionalRows(supabaseAdmin.from('hub_config').select('*').in('id', [
        'inicio_reservar', 'inicio_jugar', 'inicio_competir', 'inicio_clases',
      ]));
      return res.json(rows);
    } catch (error) {
      return res.status(500).json({ error: 'No se pudieron cargar las tarjetas de inicio', retryable: true });
    }
  });

  app.patch('/api/hub-config/:id', async (req, res) => {
    try {
      const auth = await requireAdminUser(req, res, authDeps);
      if (!auth) return;
      const id = String(req.params?.id || '').trim();
      if (!id || !/^[a-z0-9_-]{1,80}$/i.test(id)) return res.status(400).json({ error: 'Tarjeta inválida' });
      const allowed = ['titulo', 'subtitulo', 'foto_url', 'chivi_imagen_url'];
      const payload = { id };
      for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) payload[key] = String(req.body[key] || '').trim();
      }
      if (Object.keys(payload).length === 1) return res.status(400).json({ error: 'No hay cambios para guardar' });
      const { data, error } = await supabaseAdmin.from('hub_config')
        .upsert(payload, { onConflict: 'id' }).select('*').single();
      if (error) throw error;
      return res.json(data);
    } catch (error) {
      return res.status(error?.status || 500).json({ error: error?.message || 'No se pudo guardar la tarjeta del Hub' });
    }
  });

  app.get('/api/hub-deporte-config', async (req, res) => {
    try {
      let query = supabaseAdmin.from('hub_deporte_config').select('*').order('deporte').order('card_key');
      if (req.query?.deporte) query = query.eq('deporte', String(req.query.deporte).trim().toLowerCase());
      return res.json(await optionalRows(query));
    } catch (error) {
      return res.status(500).json({ error: 'No se pudo cargar la configuración deportiva del Hub', retryable: true });
    }
  });



// El MIME que declara el cliente se puede falsificar: se valida la firma real del archivo.
function firmaImagen(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.slice(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  return null;
}


// Claves de ruta: sin separadores ni traversal, largo acotado. No se valida contra
// catálogo porque el endpoint no tiene uno.
const CLAVE_MAX = 64;
function claveValida(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= CLAVE_MAX
    && !v.includes('/') && !v.includes('\\') && !v.includes('..')
    && !/^[.]/.test(v) && !/[\s]/.test(v);
}

const hubFotoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

app.post('/api/hub-deporte-config/foto', hubFotoUpload.single('foto'), async (req, res) => {
  try {
    let auth;
    try { auth = await requireContentEditorUser(req, res, authDeps); }
    catch { return res.status(401).json({ error: 'No autorizado' }); }
    if (!auth) return;
    const deporte = String(req.body?.deporte || req.query?.deporte || '').trim().toLowerCase();
    const cardKey = String(req.body?.card_key || req.query?.card_key || '').trim();
    if (!deporte || !cardKey) return res.status(400).json({ error: 'Deporte y tarjeta son obligatorios' });
    if (!claveValida(deporte) || !claveValida(cardKey)) return res.status(400).json({ error: 'Deporte o tarjeta con formato inválido' });
    const file = req.file;
    const real = firmaImagen(file?.buffer);
    if (!file || !real || !/^image\//i.test(String(file.mimetype || ''))) return res.status(400).json({ error: 'El archivo no es una imagen válida' });
    if (file.buffer.length > 2 * 1024 * 1024) return res.status(400).json({ error: 'La imagen supera 2 MB' });
    const ext = (file.originalname.split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const objectPath = `deporte/${deporte}/${cardKey}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error: uploadError } = await supabaseAdmin.storage.from('hub-images').upload(objectPath, file.buffer, { contentType: real, upsert: false });
    if (uploadError) throw uploadError;
    const { data: urlData } = supabaseAdmin.storage.from('hub-images').getPublicUrl(objectPath);
    if (!urlData?.publicUrl) throw new Error('No se obtuvo URL pública');
    const { data, error } = await supabaseAdmin.from('hub_deporte_config')
      .upsert({ deporte, card_key: cardKey, imagen_url: urlData.publicUrl }, { onConflict: 'deporte,card_key' })
      .select('*').single();
    if (error) { await supabaseAdmin.storage.from('hub-images').remove([objectPath]).catch(() => {}); throw error; }
    return res.status(201).json(data);
  } catch (error) {
    return res.status(error?.status || 500).json({ error: error?.message || 'No se pudo guardar la foto del deporte' });
  }
});
// Multer lanza antes del handler: sin esto un archivo grande corta la peticion
// sin respuesta clara para el modal.
app.use('/api/hub-deporte-config/foto', (err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'La imagen supera 2 MB' : 'No se pudo leer la imagen' });
  }
  return next(err);
});


  app.patch('/api/hub-deporte-config', async (req, res) => {
    try {
      // Contenido editorial global del Hub: editor_contenido o super_admin, no admin de club.
      const auth = await requireContentEditorUser(req, res, authDeps);
      if (!auth) return;
      const deporte = String(req.body?.deporte || '').trim().toLowerCase();
      const cardKey = String(req.body?.card_key || '').trim();
      if (!deporte || !cardKey) return res.status(400).json({ error: 'Deporte y tarjeta son obligatorios' });
      const payload = {
        deporte,
        card_key: cardKey,
        titulo: String(req.body?.titulo || '').trim(),
        subtitulo: String(req.body?.subtitulo || '').trim(),
      };
      const { data, error } = await supabaseAdmin.from('hub_deporte_config')
        .upsert(payload, { onConflict: 'deporte,card_key' }).select('*').single();
      if (error) throw error;
      return res.json(data);
    } catch (error) {
      return res.status(error?.status || 500).json({ error: error?.message || 'No se pudo guardar la tarjeta del Hub' });
    }
  });

  mountSuperadminResumenRoutes(app, {
    supabaseAdmin,
    getAuthenticatedUser,
    fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails,
  });
}
