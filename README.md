# Pikafy

Reproductor de música personal para Windows (Electron): YouTube (reproductor oficial), Audius, radios, música local y letras (archivo .lrc local, LRCLIB, descripción del vídeo y lyrics.ovh).

## Actualizaciones

La app descarga `latest.pikaupdate` de la rama `main` al abrirse y cada hora, lo instala sola y lo aplica al volver a abrirla. El repositorio está fijado en `src/updater.js`.

Para publicar una versión:

1. Cambia el código en `src/`.
2. Sube el número en `src/version.json`.
3. `node crear-actualizacion.js "Qué cambia"` y copia el archivo generado a `latest.pikaupdate`.
4. Haz commit y push a `main`.

`src/boot.js` solo va dentro del `.exe`: si cambia, hay que volver a generarlo con `npm run dist`.
