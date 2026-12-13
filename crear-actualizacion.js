// Uso: node crear-actualizacion.js "Novedad 1" "Novedad 2" ...   (antes, sube la versión en src/version.json)
// Cada texto es una línea de la lista de novedades que verá el usuario.
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, 'src');
const notes = process.argv.slice(2).map((n) => n.trim()).filter(Boolean);
const versionFile = path.join(src, 'version.json');
const { version } = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
if (notes.length) fs.writeFileSync(versionFile, JSON.stringify({ version, notes }, null, 2) + '\n');
const names = ['main.js', 'preload.js', 'updater.js', 'version.json', ...fs.readdirSync(path.join(src, 'ui')).map((f) => `ui/${f}`)];
const files = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(src, n), 'utf8')]));
fs.writeFileSync(`Pikafy-${version}.pikaupdate`, JSON.stringify({ app: 'pikafy', version, notes, files }));
console.log(`Pikafy-${version}.pikaupdate`);
