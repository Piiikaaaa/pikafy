// Monta la versión web (iPhone / navegador) en la carpeta _site a partir de la interfaz de la app.
// Uso: node web/build.js [carpeta de salida]
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, '_site'));
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'src', 'ui'))) if (/^[\w-]+\.(js|css|html)$/.test(f)) fs.copyFileSync(path.join(root, 'src', 'ui', f), path.join(out, f));
for (const f of ['shim.js', 'mobile.css', 'mobile.js', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) fs.copyFileSync(path.join(__dirname, f), path.join(out, f));
fs.copyFileSync(path.join(root, 'src', 'version.json'), path.join(out, 'version.json'));
fs.writeFileSync(path.join(out, 'manifest.webmanifest'), JSON.stringify({
  name: 'Pikafy', short_name: 'Pikafy', start_url: './', scope: './', display: 'standalone', orientation: 'portrait',
  background_color: '#000000', theme_color: '#000000',
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }],
}));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
const need = (s, what) => { if (!html.includes(s)) throw new Error(`index.html ya no tiene ${what}: hay que ajustar web/build.js`); };
need('<link rel="stylesheet" href="style.css">', 'la hoja de estilos'); need('<script src="app.js"></script>', 'app.js'); need('</body>', 'el cierre del body');
html = html
  .replace('<head>', '<head><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black"><meta name="apple-mobile-web-app-title" content="Pikafy"><meta name="theme-color" content="#000000"><link rel="manifest" href="manifest.webmanifest"><link rel="apple-touch-icon" href="apple-touch-icon.png">')
  .replace('<link rel="stylesheet" href="style.css">', '<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="mobile.css">')
  .replace('<script src="app.js"></script>', '<script src="shim.js"></script><script src="app.js"></script>')
  .replace('</body>', '<script src="mobile.js"></script></body>');
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log('Versión web montada en', out);
