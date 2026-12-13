// Display controls never alter teams, scoring, court identity or reservation config.
export function pickScoreboardPresentationPatch(body = {}) {
  const patch = {};
  if (Object.hasOwn(body, 'tv_plate_off')) {
    if (typeof body.tv_plate_off !== 'boolean') throw Object.assign(new Error('tv_plate_off inválido'), {status:400});
    patch.tv_plate_off = body.tv_plate_off;
  }
  if (Object.hasOwn(body, 'tv_pause_reason')) {
    if (typeof body.tv_pause_reason !== 'string' || body.tv_pause_reason.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(body.tv_pause_reason)) throw Object.assign(new Error('Motivo de pausa inválido'), {status:400});
    patch.tv_pause_reason = body.tv_pause_reason.trim();
  }
  return patch;
}
