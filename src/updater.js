// Instala un archivo .pikaupdate (el código nuevo de la app en un solo JSON).
const { app, dialog, net } = require('electron');
const fs = require('fs');
const path = require('path');

const ALLOWED = /^(main\.js|preload\.js|updater\.js|version\.json|ui\/[\w-]+\.(js|css|html))$/;
const REQUIRED = ['main.js', 'preload.js', 'updater.js', 'version.json', 'ui/index.html'];
const current = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8')).version;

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

// Descarga latest.pikaupdate de la rama main de un repositorio público de GitHub.
async function download(repo) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo)) throw new Error('Escribe el repositorio como usuario/nombre.');
  const r = await net.fetch(`https://raw.githubusercontent.com/${repo}/main/latest.pikaupdate`, { cache: 'no-store', signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!r) throw new Error('No se pudo conectar con GitHub.');
  if (r.status === 404) throw new Error('No se encuentra latest.pikaupdate. Comprueba el nombre y que el repositorio sea público.');
  if (!r.ok) throw new Error(`GitHub respondió con el error ${r.status}.`);
  try { return parse(await r.text()); } catch { throw new Error('El archivo del repositorio no es una actualización válida.'); }
}

// install = false: solo avisa de si hay una versión nueva.
async function check(win, repo, install) {
  let data;
  try { data = await download(repo); } catch (e) { return install ? e.message : ''; }
  if (!isNewer(data)) return install ? `Ya tienes la última versión (${current()}).` : '';
  return install ? apply(win, data) : `Hay una versión nueva (${data.version}). Instálala desde Ajustes.`;
}

async function apply(win, data) {
  const ok = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Instalar y cerrar', 'Cancelar'], cancelId: 1,
    message: `Instalar Pikafy ${data.version}`,
    detail: `${data.notes || ''}\n\nInstala solo actualizaciones de un origen en el que confíes: contienen código que se ejecuta en tu PC.\n\nPikafy se cerrará; vuelve a abrirlo.`,
  });
  if (ok.response !== 0) return '';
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
  setTimeout(() => app.quit(), 300);
  return 'Instalada. Vuelve a abrir Pikafy.';
}

module.exports = { install, check, current };
