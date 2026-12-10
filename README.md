# Melodizador web

Versión liviana para practicar desde el celular o cualquier navegador: piano roll con las notas y sílabas,
voz original + guía, ciclo, metrónomo, tecla que suena, y edición de notas (mismo formato de correcciones que el plugin).
Sin servidor ni dependencias externas: HTML + JS (módulos ES) estáticos, publicados con GitHub Pages:
**https://srivillasm.github.io/Plugin-WEB/**

El código vive en `web/` del repo privado del plugin; `tools/web/publicar.ps1` copia esta carpeta (y solo esta)
al repo público `Plugin-WEB`, cuyo workflow (`.github/workflows/pages.yml`) la publica.

La web **no analiza audio** (eso lo hace el plugin, con su DSP en C++ y el modelo fonético): carga el análisis ya hecho.

## Estructura

```
web/
├─ index.html, css/app.css, manifest.webmanifest, sw.js (sin conexión), icon*.{svg,png}
├─ js/
│  ├─ app.js        ← estado, controles, menús, guardado en localStorage
│  ├─ pianoroll.js  ← dibujo en <canvas> + gestos (ratón y táctil)
│  ├─ audio.js      ← Web Audio: voz, guía (4 armónicos), metrónomo, tecla, ciclo
│  ├─ edits.js      ← capa de correcciones (port de src/NoteEdits.h, mismo JSON)
│  ├─ song.js       ← MÓDULO DE CARGA DE PISTAS (lista publicada / paquete local) + validación
│  ├─ theory.js     ← escala (Krumhansl) y fase del metrónomo
│  └─ midi.js       ← exportar .mid con las sílabas
└─ songs/
   ├─ index.json            ← lista: { "songs": [ { "id": "te-necesito", "title": "Te necesito" } ] }
   └─ <id>/song.json + audio.mp3
```

## Agregar una canción

1. En el plugin: **♪ Canciones → Exportar para la versión web…** y elige la carpeta `web\songs` del proyecto.
   Crea `web\songs\<nombre>\` con `song.json` (análisis + tus correcciones + ajustes) y `audio.mp3`
   (mono 96 kbps, necesita `ffmpeg` en el PATH; si no, deja `audio.wav`), y la añade a `songs/index.json`.
2. `git add web && git commit -m "Canción X" && git push` y luego `.\tools\web\publicar.ps1` → en ~1 minuto está en línea.

Sin el plugin abierto (desde la terminal):
`melodizador_snapshot <voz.wav> x.png --lyrics letra.txt --title "Mi canción" --export-web web\songs\mi-cancion`
(o `--song "Documentos\Melodizador\canciones\Mi canción.json"` en vez de `<voz.wav> --lyrics`).

Para probar una canción sin publicarla: botón **Abrir…** en la web → elegir `song.json` + el audio juntos
(se lee en el navegador, no se sube a ningún lado).

## Seguridad

- Sitio 100 % estático: sin backend, sin cuentas, sin secretos, sin scripts de terceros (CSP `default-src 'self'`).
- Los datos de las canciones se validan y se muestran solo como texto (nunca como HTML).
- El workflow tiene permisos mínimos y las acciones fijadas por hash.
- Lo publicado es público para quien tenga el enlace: no subas audio que no quieras compartir.

## Probar en local

`python -m http.server 8000` dentro de `web/` y abrir http://localhost:8000 (con `?debug`, `window.__mldz` expone el estado).
