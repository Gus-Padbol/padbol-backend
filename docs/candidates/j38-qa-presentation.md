# J38 QA: presentación preparada en el transporte existente

`tournamentPromotionPresentation.js` transforma una lectura vigente de torneo, sede, inscripción y zona IANA del destinatario en un descriptor interno. Exige el mismo destinatario y recibo de campana del contrato v1; los torneos oficiales requieren aprobación FIPA comprobada por el llamador. No lee la base, activa una ruta, abre inscripciones ni envía mensajes por sí solo.

El emisor Expo existente conserva su comportamiento legado. Para v1 QA requiere la fuente `qa_tournament_notice_transport_v1`, clave OS separada, categoría marketing y un único destinatario exacto. Vuelve a comprobar el reloj inmediatamente antes del transporte, acepta como máximo un lote de dispositivos propios sin duplicados y realiza un solo intento HTTP. Un ACK perdido conserva el job existente y una nueva invocación no lo vuelve a enviar. No se afirma entrega exactamente una vez por APNs/FCM.

La categoría `PADBOL_TOURNAMENT_V1` y el canal `padbol_torneos_clubes` coinciden con el cliente nativo. Se proyectan `richContent.image`, `mutableContent`, `categoryId`, `channelId`, `collapseId`, `tag`, `ttl` y `expiration`; la zona del jugador no entra al mensaje. La retención vence al cerrar la inscripción o a las 22:00 locales, lo que ocurra primero. Eso limita la cola del proveedor, pero no certifica el instante de presentación del sistema operativo.

La portada procede de filas públicas actuales del torneo o sede, sin imagen inventada. Sólo se admiten imágenes públicas del Supabase QA y las carpetas de imágenes del DEV existentes; se rechazan URLs firmadas, credenciales, query, fragmentos y recorridos de ruta. Sin portada válida se conserva el aviso de texto y sus acciones. No se descargan imágenes desde el backend.

Estado: fuente preparada y pruebas con almacenamiento/transporte ficticios. La migración aditiva QA sigue sin aplicar, el planificador/cola no está conectado a aperturas ni a un scheduler, los flags de salida siguen apagados y no se creó una notificación/token/consentimiento real. La extensión iOS permanece fuera de targets. Recepción, portada y acciones en dispositivos físicos siguen pendientes. No se modifican producción, servicios, credenciales, permisos o perfiles.

Referencias verificadas:

- [Campos del servicio Expo Push](https://docs.expo.dev/push-notifications/sending-notifications/).
- [Expo SDK54, notificaciones](https://raw.githubusercontent.com/expo/expo/sdk-54/docs/pages/versions/v54.0.0/sdk/notifications.mdx).
- Contrato nativo contrastado: `src/lib/approvedTournamentPush.cjs` del repositorio canónico `padbol-match-native-canonical`.

Los tickets/receipts del proveedor y la lectura humana son evidencias diferentes; los tests locales no acreditan ninguna de ellas.
