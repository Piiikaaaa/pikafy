// Instala un archivo .pikaupdate (el código nuevo de la app en un solo JSON).
const { app, dialog, net } = require('electron');
const fs = require('fs');
const path = require('path');

const ALLOWED = /^(main\.js|preload\.js|updater\.js|version\.json|ui\/[\w-]+\.(js|css|html))$/;
const REQUIRED = ['main.js', 'preload.js', 'updater.js', 'version.json', 'ui/index.html'];
const REPO = 'Piiikaaaa/pikafy';
// La versión en marcha se lee al arrancar: instalar otra no la cambia hasta reabrir.
const INFO = JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8'));
const VERSION = INFO.version;
const current = () => VERSION;
const notesOf = (n) => (Array.isArray(n) ? n : String(n || '').split('\n')).map((x) => String(x).trim()).filter(Boolean).slice(0, 30);
// Versión en marcha y lista de cambios que trae (para el aviso de novedades).
const info = () => ({ version: VERSION, notes: notesOf(INFO.notes) });
let pending = null; // actualización encontrada y lista para instalar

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

// Busca una versión nueva. No instala nada: devuelve lo que hay para que la pantalla lo ofrezca.
// manual = true cuando se pulsa el botón de Ajustes: entonces también se informa de errores.
async function check(manual) {
  let data;
  try { data = await download(); } catch (e) { return manual ? { message: e.message } : {}; }
  if (!isNewer(data)) { pending = null; return manual ? { message: `Ya tienes la última versión (${current()}).` } : {}; }
  pending = data;
  return { available: { version: data.version, notes: notesOf(data.notes) } };
}

// Reinicia Pikafy. En la versión portable se vuelve a abrir el .exe original, no la copia temporal.
function restart() {
  if (process.env.PIKAFY_NO_RELAUNCH) return setTimeout(() => app.exit(0), 300);
  const portable = process.env.PORTABLE_EXECUTABLE_FILE;
  app.releaseSingleInstanceLock(); // si no, la nueva ventana se cerraría al ver la antigua
  app.relaunch(portable ? { execPath: portable, args: [] } : {});
  app.exit(0);
}

// Instala la versión encontrada y reinicia. Devuelve un texto solo si falla.
async function installPending() {
  try {
    if (!pending) pending = await download();
    if (!isNewer(pending)) return 'Ya tienes esta versión.';
    write(pending);
  } catch (e) { return e.message || 'No se pudo instalar la actualización.'; }
  setTimeout(restart, 400);
  return '';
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
    type: 'warning', buttons: ['Instalar y reiniciar', 'Cancelar'], cancelId: 1,
    message: `Instalar Pikafy ${data.version}`,
    detail: `${notesOf(data.notes).join('\n')}\n\nInstala solo actualizaciones de un origen en el que confíes: contienen código que se ejecuta en tu PC.\n\nPikafy se reiniciará.`,
  });
  if (ok.response !== 0) return '';
  write(data);
  setTimeout(restart, 300);
  return 'Instalada. Reiniciando…';
}

module.exports = { install, check, installPending, current, info };
