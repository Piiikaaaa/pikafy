// Uso: node crear-actualizacion.js "Qué cambia"   (antes, sube la versión en src/version.json)
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, 'src');
const { version } = require('./src/version.json');
const names = ['main.js', 'preload.js', 'updater.js', 'version.json', ...fs.readdirSync(path.join(src, 'ui')).map((f) => `ui/${f}`)];
const files = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(src, n), 'utf8')]));
fs.writeFileSync(`Pikafy-${version}.pikaupdate`, JSON.stringify({ app: 'pikafy', version, notes: process.argv[2] || '', files }));
console.log(`Pikafy-${version}.pikaupdate`);
