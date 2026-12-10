// Arranque fijo del programa: usa la actualización instalada si es válida y más nueva.
// Este archivo va dentro del .exe y las actualizaciones no lo cambian.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const dir = path.join(app.getPath('userData'), 'update');
  const tries = path.join(app.getPath('userData'), 'update-tries');
  const discard = () => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(tries, { force: true }); };
  let entry = './main.js';
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
    let failed = 0;
    try { failed = Number(fs.readFileSync(tries, 'utf8')); } catch {}
    // Si dos veces seguidas no llegó a cargar la pantalla, se descarta.
    if (!newer(version, require('./version.json').version) || failed >= 2) discard();
    else {
      fs.writeFileSync(tries, String(failed + 1));
      entry = path.join(dir, 'main.js');
    }
  } catch {}
  try { require(entry); } catch (e) {
    console.error(e);
    discard();
    require('./main.js');
  }
}
