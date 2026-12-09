# MIDI Magic 🎹🎺

Saca la melodía de cualquier canción a **MIDI**, cámbiale el tempo y el tono, y ármale un arreglo de
**balada, bolero, mariachi, pop o cristiano** con piano de cola y trompetas de verdad. Todo corre en tu
celular o compu: la música no se sube a ningún lado.

**Ábrela aquí:** https://18-afk.github.io/MIDI_MAGIC/ (en iPhone: Compartir → Agregar a inicio).

## Qué hace

1. **Canción**: subes un MP3/M4A/WAV o video.
   - *Limpiar la voz*: **IA** (Demucs, la misma de "Quitar voz" en AutoMix; si ya la bajaste ahí no se baja otra vez),
     **Rápido** (se queda con el centro del estéreo) o **No hace falta** (si subes la voz sola).
   - *Qué sacar*: **la melodía** (una sola línea, lo que canta la voz) o **todas las notas** (para piano o guitarra solos).
   - Te dice el **tono**, el **tempo (BPM)**, el **compás** y los **acordes**.
2. **Editor**: piano roll para mover, alargar, dibujar (✏️) y borrar notas. Cuantizar (acomodar al ritmo),
   limpiar notas cortitas, transponer ±12, cambiar BPM y compás, deshacer. Toca un acorde para cambiarlo.
   En "Pistas": volumen, mute/solo y el instrumento de cada pista.
3. **Arreglo**: escoges estilo y la app arma las pistas:
   - **Balada romántica**: piano de cola en arpegios (tipo Luis Miguel), violines, chelos, bajo, batería con aro y cornos.
   - **Bolero**: piano y cuerdas estilo *Romance*, requinto con corridas, guitarra, contrabajo, bongós, maracas, güiro y clave.
   - **Mariachi**: trompetas **a dos voces** (en terceras), violines, vihuela, guitarra y guitarrón. En 3/4 sale ranchera valseada.
   - **Pop**: batería, bajo, piano rítmico y pad.
   - **Cristiano / alabanza**: pad, piano en arpegios, bajo largo, batería que va creciendo, cuerdas y coro.
4. **Exportar**: MIDI con tempo (todas las pistas o solo la melodía), MP3 o WAV de todo, de la
   **pista sin melodía (para cantar)** o de la melodía sola, con o sin la canción original.

## Sobre los "plugins"

Los plugins comerciales (Keyscape, Sample Modeling, etc.) no se pueden meter en una app web. Por eso la app
trae samples libres de buena calidad y el **MIDI lleva el tempo**: lo abres en FL Studio, Logic, GarageBand o
Cubase y ahí le pones los plugins que tengas.

## Cómo subirla / actualizarla

Es una página estática: todo está en la raíz del repo (index.html, css/, js/, vendor/, samples/, icons/).
GitHub Pages: Settings → Pages → Deploy from a branch → `main` / root. Cada vez que cambie algo, sube
el número de `CACHE` en `sw.js`.

## Créditos y licencias

- Melodía a notas: [Basic Pitch](https://github.com/spotify/basic-pitch-ts) de Spotify (Apache-2.0) con TensorFlow.js.
- Separar la voz: Demucs v4 (Meta) vía demucs-js de Kevin Gibbons (MIT) y ONNX Runtime Web. El modelo se baja de npm la primera vez.
- MIDI: @tonejs/midi (MIT). MP3: lamejs (LGPL).
- Sonidos: ver `samples/LICENCIAS.txt` (Salamander Grand Piano CC-BY, tonejs-instruments CC-BY, VSCO-2 y VCSL CC0, FluidR3 MIT).
