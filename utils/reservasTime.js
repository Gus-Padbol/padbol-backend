export function parsePositiveIntReserva(value) {
  if (value == null || value === '') return null;
  const parsed = parseInt(value, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/** "HH:MM" o "HH:MM - HH:MM" → inicio HH:MM */
export function normalizeHoraInicioReserva(raw) {
  const h = String(raw ?? '').trim();
  if (!h) return '';
  if (h.includes(' - ')) return h.split(' - ')[0].trim().slice(0, 5);
  return h.slice(0, 5);
}

/** Inicio HH:MM + duración en minutos → fin HH:MM (default 90). */
export function computeHoraFinDesdeDuracion(horaInicio, duracionMinutos = 90) {
  const inicio = normalizeHoraInicioReserva(horaInicio);
  if (!inicio) return null;
  const dur = parsePositiveIntReserva(duracionMinutos) ?? 90;
  const [hh, mm] = inicio.split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const totalMinutes = hh * 60 + mm + dur;
  const endH = Math.floor(totalMinutes / 60) % 24;
  const endM = totalMinutes % 60;
  return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

export function resolveHoraInicioYFinReserva({
  hora,
  hora_inicio,
  hora_fin,
  duracion_minutos,
}) {
  const inicio = normalizeHoraInicioReserva(hora_inicio ?? hora);
  const duracion = parsePositiveIntReserva(duracion_minutos) ?? 90;
  let fin = hora_fin != null && String(hora_fin).trim() !== ''
    ? String(hora_fin).trim().slice(0, 5)
    : null;
  if (!fin && inicio) {
    fin = computeHoraFinDesdeDuracion(inicio, duracion);
  }
  return {
    hora_inicio: inicio || null,
    hora_fin: fin,
    duracion_minutos: duracion,
  };
}

export function reservaLegacyHoraText(horaInicio, horaFin) {
  const hi = horaInicio ? String(horaInicio).trim().slice(0, 5) : '';
  const hf = horaFin ? String(horaFin).trim().slice(0, 5) : '';
  if (hi && hf) return `${hi} - ${hf}`;
  return hi || null;
}

/** Validate explicit end time against the duration before booking; never rewrite old rows. */
export function assertReservaIntervalConsistent({hora,hora_inicio,hora_fin,duracion_minutos}) {
 const valid=v=>/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
 const start=normalizeHoraInicioReserva(hora_inicio??hora);
 const fromHora=normalizeHoraInicioReserva(hora);
 const duration=Number(duracion_minutos);
 if(!valid(start)||!valid(fromHora)||start!==fromHora||!Number.isSafeInteger(duration)||duration<15||duration>=1440) throw Object.assign(new Error('Revisá el horario y la duración elegidos.'),{status:400,code:'INTERVALO_RESERVA_INVALIDO'});
 const expected=computeHoraFinDesdeDuracion(start,duration);
 let end=hora_fin==null||String(hora_fin).trim()===''?null:String(hora_fin).trim().slice(0,5);
 if(!end&&String(hora).includes(' - '))end=String(hora).split(' - ')[1]?.trim().slice(0,5);
 const rangeEnd=String(hora).includes(' - ')?String(hora).split(' - ')[1]?.trim().slice(0,5):null;
 if(rangeEnd&&(!valid(rangeEnd)||rangeEnd!==expected))throw Object.assign(new Error('El horario final no coincide con la duración elegida.'),{status:400,code:'DURACION_HORA_FIN_INCONSISTENTE'});
 if(end&&(!valid(end)||end!==expected))throw Object.assign(new Error('El horario final no coincide con la duración elegida.'),{status:400,code:'DURACION_HORA_FIN_INCONSISTENTE'});
 return{inicio:start,fin:expected,duracion_minutos:duration};
}
