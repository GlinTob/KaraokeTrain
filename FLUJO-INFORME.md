# Informe de Flujos — KaraokeTrain

Este documento nombra cada flujo importante de la aplicación, lista todos los archivos que participan, explica qué hace en lenguaje sencillo y señala solo los problemas o fallas que se encontraron.

Cada flujo tiene un nombre propio y descriptivo (no genérico). Ningún flujo se omite.

---

## Grupo 1: Arranque y navegación

### 1. Arranque de la aplicación y pantalla de bienvenida

**Archivos:** `script.js`, `utils.js`, `config.js`, `index.html`

**Qué hace:** Enciende la app, intenta conectar con la base de datos (Supabase), lee el tema guardado, muestra el tour de bienvenida la primera vez y abre la pestaña de Configuración.

**Problemas conocidos:** Ninguno detectado.

---

### 2. Navegación entre pestañas y carga bajo demanda (lazy import)

**Archivos:** `script.js`, `modules/utils.js`, `modules/config.js`, `modules/biblioteca.js`, `modules/estudio.js`, `modules/afinador.js`, `modules/cambiar-tono.js`, `modules/karaoke.js`, `style.css`

**Qué hace:** Cuando el usuario hace clic en la barra lateral, limpia la pestaña anterior, activa la nueva y carga solo el código que necesita esa pestaña (nunca todo de golpe).

**Problemas conocidos:** Ninguno detectado.

---

### 3. Limpieza al salir de cada pestaña (destrucción de recursos)

**Archivos:** `script.js`, `modules/estudio.js`, `modules/karaoke.js`, `modules/afinador.js`, `modules/cambiar-tono.js`, `modules/config.js`, `modules/biblioteca.js`

**Qué hace:** Antes de cambiar de pestaña detiene audios, cierra micrófonos, suelta el teclado de taps y cancela animaciones para que nada siga funcionando en segundo plano.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 2: Configuración

### 4. Tema de la aplicación, micrófonos y avatares

**Archivos:** `modules/config.js`, `script.js`, `style.css`, `assets/avatares/`

**Qué hace:** Permite elegir el color de la app (oscuro, claro, neón, otoño), el escenario de karaoke, seleccionar y probar micrófonos, ajustar el volumen de cada micrófono y elegir el avatar de cada usuario.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 3: Biblioteca (subir, ver, borrar)

### 5. Subir un archivo a la biblioteca (de la PC a la nube)

**Archivos:** `modules/biblioteca.js`, `modules/cloudflare-storage.js`, `cloudflare-worker.js`, `modules/utils.js`, `modules/estudio.js`

**Qué hace:** El usuario elige un archivo de audio o texto desde su computadora, lo sube a la nube (R2) y guarda su información en la base de datos (Supabase). Muestra una barra de progreso y un cronómetro mientras sube.

**Problemas conocidos:** Ninguno detectado.

---

### 6. Explorar, buscar y previsualizar archivos en la biblioteca

**Archivos:** `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** Muestra la lista de archivos guardados, permite buscar por nombre, filtrar por tipo (pista, voz, letra, karaoke) y reproducir un audio de prueba uno a la vez.

**Problemas conocidos:** Ninguno detectado.

---

### 7. Eliminar un archivo de la biblioteca y de la nube

**Archivos:** `modules/biblioteca.js`, `modules/cloudflare-storage.js`, `cloudflare-worker.js`, `modules/utils.js`

**Qué hace:** Pide confirmación al usuario, borra el registro de la base de datos y, si ningún otro archivo usa el mismo audio, también borra el archivo de la nube para no dejar basura.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 4: Estudio (tap-sync y karaokes)

### 8. Cargar pista, voz y letra en el Estudio

**Archivos:** `modules/estudio.js`, `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** El usuario selecciona desde la biblioteca la pista musical, la voz de referencia y el texto de la canción. El Estudio los prepara para comenzar la sincronización.

**Problemas conocidos:** Ninguno detectado.

---

### 9. Sincronizar la letra con taps (manos al ritmo)

**Archivos:** `modules/estudio.js` (clase `TapSyncManager`), `modules/utils.js`, `script.js`

**Qué hace:** El usuario marca el momento exacto de cada línea de la letra tocando al ritmo de la música. La app guarda esos tiempos y permite deshacer, cancelar o reintentar antes de crear el karaoke.

**Problemas conocidos:** Ninguno detectado.

---

### 10. Detectar el tono musical de cada palabra (pitch)

**Archivos:** `modules/estudio.js`, `modules/afinador.js`, `modules/audio-controller.js`, `modules/audio-processor-worker.js`, `modules/utils.js`

**Qué hace:** Analiza el audio de la voz para asignar una nota musical a cada palabra, agrupa las palabras en segmentos de karaoke y corrige automáticamente tiempos mal colocados o solapados.

**Problemas conocidos:**
- Cuando no logra detectar el tono de una palabra, usa la nota Do4 (MIDI 60) como respaldo, lo que puede crear notas "fantasma" que no corresponden a la canción.

---

### 11. Crear y guardar un karaoke nuevo

**Archivos:** `modules/estudio.js`, `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** Une los tiempos de los taps con los tonos detectados, crea un registro de karaoke con su letra y lo guarda en la base de datos para que aparezca en la pestaña Karaoke.

**Problemas conocidos:** Ninguno detectado.

---

### 12. Convertir karaokes de "línea" a "palabra"

**Archivos:** `modules/estudio.js`, `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** Toma karaokes antiguos que solo tenían el inicio de cada línea y les calcula el tiempo de cada palabra por separado, usando el tramo realmente cantado de la voz como referencia.

**Problemas conocidos:** Ninguno detectado.

---

### 13. Auditar y corregir tiempos de karaokes guardados

**Archivos:** `modules/estudio.js`, `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** Revisa todos los karaokes guardados, detecta problemas de tiempo (negativos, desordenados, muy cortos o solapados), los corrige cuando es posible y avisa cuáles necesitan revisión manual.

**Problemas conocidos:** Ninguno detectado.

---

### 14. Reprocesar muchos karaokes a la vez

**Archivos:** `modules/estudio.js`, `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** Busca karaokes viejos con análisis de tono inexacto, les vuelve a calcular los tiempos y las notas usando la voz de la biblioteca (o el audio del propio karaoke si no hay voz) y guarda los resultados.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 5: Karaoke (cantar y grabar)

### 15. Cargar una canción en el monitor de karaoke

**Archivos:** `modules/karaoke.js`, `script.js`, `modules/config.js`, `modules/utils.js`

**Qué hace:** Selecciona un karaoke de la biblioteca, dibuja su letra en el monitor visual y prepara el pentagrama para seguir la canción mientras suena.

**Problemas conocidos:** Ninguno detectado.

---

### 16. Grabar la voz sincronizada (P1 y P2)

**Archivos:** `modules/karaoke.js`, `modules/audio-controller.js`, `modules/worklets.js`, `modules/vocal-gate-processor.js`, `modules/utils.js`

**Qué hace:** Graba la voz del usuario mientras canta con la pista. Soporta dos cantantes (P1 y P2), limpia el audio de la voz y guarda la grabación para mezclarla después.

**Problemas conocidos:** Ninguno detectado.

---

### 17. Mezclar la voz con la pista final

**Archivos:** `modules/karaoke.js`, `modules/audio-controller.js`, `modules/audio-processor-worker.js`, `modules/biblioteca.js`, `modules/utils.js`

**Qué hace:** Une la voz grabada con la pista musical, ajusta el volumen de la voz, codifica el resultado en WAV y lo guarda como un nuevo archivo en la biblioteca.

**Problemas conocidos:** Ninguno detectado.

---

### 18. Puntuación de afinación al cantar

**Archivos:** `modules/karaoke.js`, `modules/karaoke-scoring.js`, `modules/utils.js`

**Qué hace:** Compara la nota que el usuario canta con la nota objetivo de cada palabra, calcula cuánto se acierta y muestra un resumen con estrellas y la mejor y peor línea.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 6: Cambiar tono y afinador

### 19. Cambiar el tono de una canción (previsualizar, renderizar y guardar)

**Archivos:** `modules/cambiar-tono.js`, `modules/worklets.js`, `modules/pitch-shifter-processor.js`, `modules/biblioteca.js`, `modules/karaoke.js`, `modules/audio-controller.js`, `modules/utils.js`

**Qué hace:** Permite subir o bajar el tono de una canción en semitonos, escucharlo antes de guardar, renderizar una versión nueva y guardarla en la biblioteca o enviarla al monitor de karaoke.

**Problemas conocidos:** Ninguno detectado.

---

### 20. Afinador vocal en tiempo real

**Archivos:** `modules/afinador.js`, `modules/audio-controller.js`, `modules/config.js`, `modules/utils.js`

**Qué hace:** Escucha el micrófono y muestra en pantalla la nota que está cantando el usuario, con indicación de si está desafinada, justo o pasada, y una nota guía para ayudar.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 7: Procesamiento de audio en segundo plano (DSP y workers)

### 21. Cambiador de tono en tiempo real (AudioWorklet)

**Archivos:** `modules/pitch-shifter-processor.js`, `modules/worklets.js`

**Qué hace:** Procesa el audio en un hilo separado del navegador para cambiar el tono sin interrumpir la reproducción, usado por la pestaña de Cambiar Tono.

**Problemas conocidos:** Ninguno detectado.

---

### 22. Puerta de voz / vocal-gate (AudioWorklet)

**Archivos:** `modules/vocal-gate-processor.js`, `modules/worklets.js`

**Qué hace:** Silencia los ruidos de fondo y deja pasar solo la voz cuando el usuario está cantando, usado durante la grabación de karaoke.

**Problemas conocidos:** Ninguno detectado.

---

### 23. Controlador maestro de audio (Web Worker)

**Archivos:** `modules/audio-controller.js`, `modules/audio-processor-worker.js`

**Qué hace:** Es el "chef de cocina" del audio: recibe órdenes de mezclar, codificar, detectar tono o aplicar filtros y las ejecuta en un hilo aparte para no trabar la app.

**Problemas conocidos:** Ninguno detectado.

---

## Grupo 8: Mantenimiento de la nube

### 24. Auditoría y limpieza de archivos huérfanos en R2

**Archivos:** `modules/mantenimiento-r2.js`, `modules/biblioteca.js`, `modules/cloudflare-storage.js`, `modules/utils.js`

**Qué hace:** Compara qué archivos hay en la nube contra qué archivos tienen un registro en la base de datos, detecta archivos huérfanos o duplicados y permite borrarlos para liberar espacio.

**Problemas conocidos:** Ninguno detectado.

---

## Resumen de problemas encontrados

Solo se encontró una falla real:

**Nota de respaldo "fantasma":** en `modules/estudio.js`, la función `analyzePitchForTimedWords` usa la nota Do4 (MIDI 60) cuando no puede detectar el tono de una palabra, lo que puede generar notas incorrectas en el karaoke.

---

*Documento generado a partir del código fuente de `modules/`, `script.js`, `TABLA-FLUJOS.md`, `AGENTS.md` y `ARQUITECTURA.md`.*
