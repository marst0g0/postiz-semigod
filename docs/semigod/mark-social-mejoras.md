# Mark (mark-social) + Postiz: qué falló el 16-dic-2026 y qué implementar

Emmanuel aprobó 19 videos de Erick con este esquema: **1 video por día hábil = 4 posts a las 12:00**
(IG Reel, IG de prueba, YT Shorts, LinkedIn). Mark los programó mal y quedó en un estado a medias.
Esto documenta la corrección hecha a mano y lo que hay que construir para que Mark lo haga solo.

## Qué pasó

| Problema | Causa |
| --- | --- |
| 2 videos por día (el 22-dic llegó a tener 3) | Mark interpretó "4 posts por día" como 2 videos × (IG+YT+LI). No había una regla explícita de 1 video = 1 día |
| No se programó el IG de prueba | La regla de `mark-social` "cada `video_source` una sola vez" bloquea el segundo post de IG |
| 429 y 8 items fantasma (E-028 a E-035) | `API_LIMIT=30` POST `/public/v1/posts` por hora y por org. Al superarlo, el bloqueo dura 1 hora (clave `…:blocked` en Redis), aunque se suba el límite. mark-social marcó los items como programados sin que Postiz respondiera 2xx |
| La reprogramación quedó a medias y Mark informó cosas que no pasaron | La API pública no tiene endpoint para cambiar la fecha: reprogramar = crear de nuevo (consume el límite) + borrar. Mark no verificó con `GET /posts` antes de responder |
| #1 "El mapa del tesoro" aprobado y nunca programado | Se perdió entre los lotes |
| Post de prueba "Hola este es mi primer post" programado el 30-dic en las redes reales | Creado desde la web el 7-dic y olvidado |

## Corrección aplicada (17-dic-2026)

- Respaldo: `/opt/postiz/backup/posts-before-reschedule-20261217-0214.sql`.
- `API_LIMIT` 30 → **150** en `/opt/postiz/.env`. Se reinició `postiz` y se borró la clave de bloqueo del throttler en Redis.
- Por cada video se creó un grupo nuevo IG+YT+LI con la fecha correcta, más un grupo IG con
  `settings.is_trial_reel = true, graduation_strategy = "SS_PERFORMANCE"` (igual que los IG de prueba
  hechos a mano el 14 y 15-dic). Después se borró el grupo viejo. Los workflows `post_<id>` viejos quedaron `TERMINATED`.
- Se borró el post de prueba del 30-dic.
- Calendario resultante (lun–vie, 12:00 Chile, 4 posts por día): 17 y 18-dic E-016/E-017 (+IG prueba);
  **21-dic libre para #1 Mapa del tesoro**; #2→22-dic, #3→23, #4→24, #5→25, #6→28, #7→29, #8→30, #9→31-dic,
  #10→1-ene, #11→4, #12→5, #13→6, #14→7, #15→8, #16→11, #17→12, #18→13, #19→14-ene.
- Los IDs de Postiz cambiaron: los items E-018 a E-043 de mark-social apuntan a posts borrados.

Nota: en algunos videos IG usa otro archivo (versión 1080p, más liviana) que YT/LI (4K). Es intencional; ffprobe da la misma duración.

## Qué implementar en mark-social: estado al 17-dic-2026

Todo implementado en `marst0g0/mark-social-mcp` (rama `main`), con pruebas contra un Postiz simulado (`npm test`, 22 casos).
Mark lo usa desde el 17-dic (`openclaw mcp reload`; el MCP expone 16 herramientas).

| # | Mejora | Estado | Commit |
|---|---|---|---|
| 1 | Regla 1 video = 1 día hábil = IG + IG prueba + YT + LI | Hecha: guardrail en el MCP y regla escrita en el skill `erick-social` (workspace `c54bdc9`) | `559cc80`, `013c468` |
| 2 | IG prueba nativo (`ig_trial`, por defecto `true`) y unicidad video + canal + variante | Hecha | `f2a03b0`, `013c468` |
| 3 | Estado transaccional | Hecho | `dec2d43`, `6c6b802` |
| 4 | `social_retry`, `social_delete` y `social_reschedule` | Hechas | `dec2d43`, `559cc80` |
| 5 | Límite de llamadas: backoff ante 429 y una llamada por video | Hecho | `8e65389` |
| 6 | Verificar con `GET /posts` antes de informar | Hecho | `559cc80`, `6c6b802` |
| 7 | Limpieza: IDs de E-016 a E-043, fantasmas E-028 a E-035 y #1 "El mapa del tesoro" | Hecha | `25ebb6f`, `c2d8956` |

### Cómo funciona ahora

- **Datos.** La tabla `posts` tiene `variant` (`main` / `trial`) y es única por item + canal + variante.
  Las filas existentes quedaron en `main`. Por cada post se guardan el ID del post y el del grupo.
  En Postiz **cada post tiene su propio grupo**, aunque IG, YT y LI se creen en la misma llamada (se comprobó con #1).
- **Programar** (`social_schedule_post`):
  - Antes de llamar a Postiz se registra cada post como `PENDING`.
  - **Llamada A:** IG + YT + LI en un solo `POST /posts`. **Llamada B:** IG prueba
    (`is_trial_reel: true`, `graduation_strategy: "SS_PERFORMANCE"`, mismo video y caption que el IG).
  - Un post pasa a `QUEUE` solo si Postiz respondió 2xx con su ID. Si no, queda `FAILED` con el motivo.
  - El item pasa por `pendiente` y termina en `programado` solo si los 4 posts existen **y** aparecen en
    `GET /posts` con la fecha y el estado esperados. Si no, termina en `error` con el detalle.
- **Regla de calendario.** El MCP bloquea un segundo video el mismo día y los fines de semana.
  `allow_shared_day: true` solo se usa con el OK explícito de un humano.
  El IG prueba no cuenta para el tope diario por canal.
- **Límite de Postiz.**
  - Presupuesto propio de 140 `POST /posts` por hora (`SOCIAL_POSTIZ_CREATE_BUDGET`). Al agotarse,
    mark-social no llama a Postiz y deja el post `FAILED` con la hora en que se libera cupo.
  - Ante un 429: pausas crecientes de 60 s, ×2 cada vez, con tope de 1 h, respetando `Retry-After`.
    Son a lo sumo 3 intentos y 10 min de espera por llamada.
  - La pausa queda guardada en sqlite, así que ninguna otra llamada toca la API mientras dure.
    Lo pendiente se completa con `social_retry`, nunca con otro `social_schedule_post`.
- **`social_retry`** reenvía solo los posts `FAILED`, con una llamada para los `main` y otra para el IG prueba.
  No reintenta si Postiz pudo haber creado un post sin devolver su ID.
- **`social_reschedule`** usa `PUT /posts/:id/date`: un PUT por post, por canal y variante, sin borrar ni recrear.
  - Si un canal falla, devuelve los ya movidos a su fecha original, para que el video no quede en dos días.
  - Un 404 marca el post como `MISSING`. Lo publicado no se mueve, y `republish` nunca se envía.
  - Termina verificando con `GET /posts`.
  - `social_update_post` con solo una fecha delega en `social_reschedule`. Cambiar el caption de IG recrea el Reel y el IG prueba.
- **`social_delete`** borra en Postiz (un 404 cuenta como ya borrado) y marca el item `borrado`. Solo se usa por pedido humano y no toca lo publicado.
- **Informe.** Cada respuesta trae `report` y `verification`. Mark le dice al humano solo lo que dice `report`,
  que está armado con lo verificado en `GET /posts`.

### Pendientes de la corrección

1. **Verificar vetar, restaurar y borrar con `GET /posts`: resuelto y probado con un post real** (`df10bf3`, `48aa99e`).
   `GET /public/v1/posts` devuelve también los borradores (no filtra por estado) y excluye los borrados.
   - `social_reject` pasa el post a borrador y verifica `state: DRAFT`. Si no coincide, el `report` dice que no se confirme el veto.
   - `social_restore` verifica que el post vuelva a `QUEUE` con su fecha. Si no, el item queda en `error`.
   - `social_delete` verifica que el post ya no aparezca. Si sigue apareciendo, no se da por borrado.
   - `GET /posts` devuelve siempre los posts recurrentes (`intervalInDays`), aunque caigan fuera del rango.
     mark-social los descarta en todas las comparaciones: verificación y `social_sync`.
   - **Protecciones de `social_restore`** (`PUT /posts/:id/status` no las tiene):
     - Antes de llamar, lee el estado y la fecha **reales** en `GET /posts`.
     - Si el post no está en `DRAFT`, no lo toca: con `PUBLISHED` lo volvería a publicar.
     - Si la fecha ya pasó, o falta menos de 1 h, no lo toca: lo publicaría de inmediato. Pide al humano una
       fecha nueva y usa `social_reschedule` con `restore_vetoed: true` (`PUT /date` con `action: schedule`, que lo mueve y lo deja en cola).
   - **`social_reschedule` no quita vetos:** con `action: schedule`, un post en borrador pasa a cola. Si se mueve un item
     con redes vetadas, esas redes vuelven a borrador, salvo que se pase `restore_vetoed: true` con OK humano.
   - **Prueba real, 17-dic-2026**, con el LinkedIn de E-043 (`cmxqxkyp10020jt7c718j7dn4`, grupo `eeaf2806-…`):
     - Veto: `PUT …/status` `draft` entre las 03:35:11.71Z y las 03:35:11.98Z. `GET /posts` mostró DRAFT el 14-ene a las 15:00Z.
     - Restauración: `PUT …/status` `schedule` entre las 03:35:16.00Z y las 03:35:16.08Z. `GET /posts` mostró QUEUE el 14-ene a las 15:00Z.
     - El post conservó su ID y su grupo. Después de la prueba, la base y Postiz siguen coincidiendo (84 = 84).
   - Pruebas con el Postiz simulado: 33.
2. **Archivo de video al recrear un post: resuelto** (`df10bf3`).
   - Se mantiene el `media_json` que ya tenía mark-social.
   - Para recrear un post (cambiar el texto), se usa el archivo que informe `GET /posts` para ese post, nunca el de la base.
   - **Limitación:** hoy `GET /public/v1/posts` no devuelve el media de los posts, y la API pública no tiene
     `GET /posts/:id` ni `GET /posts/group/:group` (responden `Cannot GET`). Por eso, mientras Postiz no lo
     informe, cambiar el texto de un post **queda bloqueado**: el cambio se hace en la UI de Postiz, o se
     recrea con el archivo de mark-social solo con OK humano explícito (`media_from_db: true`).
   - Opción en el fork: que `GET /public/v1/posts` incluya `image` (o `value[0].image`) de cada post.
     mark-social ya lo lee si viene (`mediaOf`).

## Incidente 17-dic-2026: se publicó un video sin terminar (E-016)

- **Qué salió:** E-016 "Ganas bien, pero sigues sin tener nada", 17-dic 12:00, en IG, IG prueba, YT y LI. El equipo lo eliminó a mano de las redes.
- **Causa:** el 7-dic Mark lo tomó de `Reels/2. Grabados` (archivo `SEMI_20261126_0023.MP4`, 1,3 GB, clip de cámara), lo llamó "el video final" y tomó como aprobación un "está bien, pero…" que respondía sobre fechas. La skill ya prohibía `2. Grabados`, pero mark-social no lo verificaba. Además, el cron "Sync + digest", que envía el video a revisión antes de publicar, estaba apagado desde el 30-nov.
- **Arreglo:**
  - mark-social (`a8dc0d6`): `social_schedule_post` comprueba con rclone que `video_source` esté en `Reels/4. Listos` o en `YouTube/4. Listos`, y bloquea los nombres de clip de cámara. Solo se salta la comprobación con `allow_not_listos`, que requiere el OK humano explícito para ese archivo. Si Drive no responde, no programa.
  - Skill (`6acec87`): explica la regla de forma explícita.
  - Se reactivó el cron "Sync + digest" (09:00 y 18:00).
  - E-016 quedó como "borrado" en mark-social.
- **Revisión del resto:** los 20 items programados desde el 18-dic (E-017 a E-027, E-036 a E-043 y E-044) vienen de `Reels/4. Listos/Reels terminados jornada 7`.

## Qué implementar en el fork de Postiz

- **`PUT /public/v1/posts/:id/date`** (hecho, parche `[semigod-patch] API pública: PUT …/date`).
  **Desplegado y probado el 17-dic-2026** con el LinkedIn de E-043 (`cmxqxkyp10020jt7c718j7dn4`), 14-ene → 15-ene → 14-ene:
  cada PUT respondió 200, `GET /posts` confirmó cada fecha, y el post conservó su ID, su grupo y el estado `QUEUE`.
  En el servidor, cada PUT canceló la publicación programada anterior y creó una nueva; quedó una sola activa. Body: `{ "date": "2026-12-22T15:00:00.000Z", "action"?: "schedule" | "update", "republish"?: boolean }`.
  Usa `PostsService.changeDate`, igual que el drag & drop del calendario: mueve la fecha y reinicia el workflow de Temporal.
  `action` por defecto es `schedule`. Los posts ya publicados responden 400, salvo `republish: true`. Si el post no existe o está borrado, responde 404.
  No pasa por el throttler (que solo limita `POST /public/v1/posts`). Se llama **una vez por post** (por canal), no por grupo.
- Documentar `API_LIMIT=150` en `deploy/ergon_2/.env.example` (hecho).
