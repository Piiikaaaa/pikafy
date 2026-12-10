// Instala un archivo .pikaupdate (el código nuevo de la app en un solo JSON).
const { app, dialog, net } = require('electron');
const fs = require('fs');
const path = require('path');

const ALLOWED = /^(main\.js|preload\.js|updater\.js|version\.json|ui\/[\w-]+\.(js|css|html))$/;
const REQUIRED = ['main.js', 'preload.js', 'updater.js', 'version.json', 'ui/index.html'];
const REPO = 'Piiikaaaa/pikafy';
// La versión en marcha se lee al arrancar: instalar otra no la cambia hasta reabrir.
const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8')).version;
const current = () => VERSION;

function parse(text) {
  const data = JSON.parse(text);
  const names = Object.keys(data.files || {});
  if (data.app !== 'pikafy' || !/^\d+\.\d+\.\d+$/.test(data.version) || !REQUIRED.every((n) => names.includes(n)) ||
      !names.every((n) => ALLOWED.test(n) && typeof data.files[n] === 'string')) throw new Error('No es una actualización válida de Pikafy.');
  return data;
}

async function install(win) {
  const pick = await dialog.showOpenDialog(win, { title: 'Elegir actualización', properties: ['openFile'], filters: [{ name: 'Actualización de Pikafy', extensions: ['pikaupdate', 'json'] }] });
  if (pick.canceled) return '';
  let data;
  try { data = parse(fs.readFileSync(pick.filePaths[0], 'utf8')); } catch { return 'Ese archivo no es una actualización válida de Pikafy.'; }
  if (!isNewer(data)) return `Ya tienes la versión ${current()} y ese archivo es la ${data.version}.`;
  return apply(win, data);
}

const isNewer = (data) => data.version.localeCompare(current(), undefined, { numeric: true }) > 0;

// Descarga latest.pikaupdate de la rama main del repositorio de la app.
async function download() {
  const r = await net.fetch(`https://raw.githubusercontent.com/${REPO}/main/latest.pikaupdate`, { cache: 'no-store', signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!r) throw new Error('No se pudo conectar con GitHub.');
  if (!r.ok) throw new Error(`GitHub respondió con el error ${r.status}.`);
  try { return parse(await r.text()); } catch { throw new Error('El archivo del repositorio no es una actualización válida.'); }
}

// Instala sola la versión nueva; se aplica la próxima vez que se abra la app.
// manual = true cuando se pulsa el botón: entonces también se informa de errores.
async function check(manual) {
  let data;
  try { data = await download(); } catch (e) { return manual ? e.message : ''; }
  if (!isNewer(data)) return manual ? `Ya tienes la última versión (${current()}).` : '';
  // Una versión ya instalada automáticamente no se repite: si falló, evita un bucle.
  const mark = path.join(app.getPath('userData'), 'update-auto');
  let done = '';
  try { done = fs.readFileSync(mark, 'utf8'); } catch {}
  if (!manual && done === data.version) return '';
  try {
    write(data);
    fs.writeFileSync(mark, data.version);
  } catch { return manual ? 'No se pudo instalar la actualización.' : ''; }
  return `Actualización ${data.version} lista: cierra y vuelve a abrir Pikafy.`;
}

function write(data) {
  const base = app.getPath('userData');
  const tmp = path.join(base, 'update.tmp');
  const dir = path.join(base, 'update');
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [name, text] of Object.entries(data.files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, name)), { recursive: true });
    fs.writeFileSync(path.join(tmp, name), text);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  fs.rmSync(path.join(base, 'update-tries'), { force: true });
}

async function apply(win, data) {
  const ok = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Instalar y cerrar', 'Cancelar'], cancelId: 1,
    message: `Instalar Pikafy ${data.version}`,
    detail: `${data.notes || ''}\n\nInstala solo actualizaciones de un origen en el que confíes: contienen código que se ejecuta en tu PC.\n\nPikafy se cerrará; vuelve a abrirlo.`,
  });
  if (ok.response !== 0) return '';
  write(data);
  setTimeout(() => app.quit(), 300);
  return 'Instalada. Vuelve a abrir Pikafy.';
}

module.exports = { install, check, current };
