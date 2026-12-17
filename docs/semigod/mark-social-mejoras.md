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

## Qué implementar en mark-social

1. **Regla de calendario explícita** en el prompt o la configuración del agente: 1 video = 1 día hábil =
   IG + IG prueba + YT + LI. Que pregunte antes de poner más de un video por día.
2. **IG de prueba nativo**: un parámetro `ig_trial: true` (por defecto en Erick) crea un segundo grupo
   solo IG con `is_trial_reel` / `graduation_strategy`. La regla de `video_source` debe contar por
   *video + canal + variante*, no solo por video. Opcional: `allow_duplicate: true` cuando el humano lo pida.
3. **Estado transaccional**: un item pasa a "programado" solo si Postiz respondió 2xx, y se guardan los
   IDs de post y grupo que devolvió. Si no, queda en `error` con el motivo.
4. **Herramientas nuevas**: `social_retry(item)`, `social_delete(item)` (borra en Postiz y en
   mark-social) y `social_reschedule(item, fecha)`.
5. **Límite de llamadas**: leer el 429, esperar y reintentar con backoff (no rendirse ni reintentar en loop,
   porque cada intento extiende el bloqueo). Agrupar IG+YT+LI en una sola llamada `POST /posts`: 1 llamada por grupo.
6. **Verificar antes de informar**: después de programar o mover, `GET /public/v1/posts` en la ventana
   afectada y comparar con lo planeado. Informar al usuario solo lo verificado.
7. **Limpieza pendiente**: items fantasma E-028 a E-035; actualizar E-016 a E-043 con los IDs y fechas
   nuevos (consultar `GET /posts`); programar #1 "El mapa del tesoro" el 21-dic con los captions ya aprobados.

## Qué implementar en el fork de Postiz

- **`PUT /public/v1/posts/:id/date`** (hecho, parche `[semigod-patch] API pública: PUT …/date`; disponible
  cuando se construya y despliegue la imagen). Body: `{ "date": "2026-12-22T15:00:00.000Z", "action"?: "schedule" | "update", "republish"?: boolean }`.
  Usa `PostsService.changeDate`, igual que el drag & drop del calendario: mueve la fecha y reinicia el workflow de Temporal.
  `action` por defecto es `schedule`. Los posts ya publicados responden 400, salvo `republish: true`. Si el post no existe o está borrado, responde 404.
  No pasa por el throttler (que solo limita `POST /public/v1/posts`). Se llama **una vez por post** (por canal), no por grupo.
- Documentar `API_LIMIT=150` en `deploy/ergon_2/.env.example` (hecho).
