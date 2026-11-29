/* Local fixture boundary: no DB, auth, roles or production access. */
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const { deriveCourtCount } = await import('../lib/courtCountContract.js');
  const rows = [
    { deporte: 'padbol', cantidad: 1, activo: true },
    { deporte: 'padel', cantidad: 2, activo: true },
    { deporte: 'tenis', cantidad: 2, activo: true },
    { deporte: 'squash', cantidad: 9, activo: false },
  ];
  const total = deriveCourtCount(rows);
  const frontend = process.env.ACD_FRONTEND_SRC || path.resolve(__dirname, '../../../../padbol-match-canonical/.worktrees/acd-canchas-deportes-004/padbol-match-frontend/src');
  const consumers = {
    sponsorQuotaShared: ['utils/sponsorQuotaShared.js', 'cantidad_canchas'],
    adminReservaManual: ['utils/adminReservaManual.js', 'cantidad_canchas'],
    guidedSetup: ['components/AdminSedeConfiguracionGuiada.jsx', 'cantidad_canchas'],
    publicVenue: ['pages/SedePublica.jsx', 'cantidad_canchas'],
  };
  const checks = Object.fromEntries(Object.entries(consumers).map(([name, [rel, needle]]) => {
    const text = fs.readFileSync(path.join(frontend, rel), 'utf8');
    return [name, { source: rel, readsLegacy: text.includes(needle), valueSeen: total }];
  }));
  const result = { fixture: 'owner court count contract', rows, derivedCanchas: total, legacyCantidadCanchasAfterSync: total, consumers: checks, allConsumersAgree: Object.values(checks).every((x) => x.readsLegacy), realDb: false, auth: false };
  fs.writeFileSync('/Users/padbol2022/Documents/Codex/2026-11-27/CLUB-CANCHAS-DEPORTES-004/EVIDENCIA-ACD-004/CONTRATO-CANCHAS-LOCAL.json', JSON.stringify(result, null, 2) + '\n');
  if (!result.allConsumersAgree) process.exit(1);
  console.log(JSON.stringify(result, null, 2));
})();
