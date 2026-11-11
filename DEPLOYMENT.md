# Publicación de ServiTec Pro 1.0.4

## Verificación de la versión

Usa Node 24 y las dependencias de package-lock.json: `npm ci`, `npm run check:syntax`, `npm test`, `npm run build:worker`. La compilación seca no despliega. Los PR deben integrarse en orden y comprobarse de nuevo sobre el commit final. No actualices dependencias durante el despliegue.

## Entorno de pruebas separado

Crea un Worker y D1 de pruebas con nombres distintos de producción. Su configuración debe apuntar exclusivamente a la base de pruebas; copia las migraciones, nunca datos reales ni credenciales productivas. Configura APP_SESSION_SECRET y APP_SETUP_KEY propios. Introduce las credenciales de Mercado Pago de pruebas como secretos del Worker y registra el webhook en la URL de pruebas. Las descargas solo se habilitan si hay un bucket R2 asociado.

Prueba instalación limpia, login/logout (la cookie anterior debe dejar de funcionar), CRUD y desasignación, búsqueda rápida, ingresos/gastos y utilidad estimada, recepción firmada de órdenes, creación y edición de proyectos con sus pagos, PWA actualizada y carcasa offline. Los datos necesitan conexión; la PWA no ofrece escritura offline.

Con Mercado Pago sandbox, prueba preferencia, importe bloqueado, aprobación firmada, intento rechazado, reembolso completo/parcial, duplicación de notificaciones y recuperación de una preferencia existente. No uses medios de pago ni tokens productivos para estas pruebas. Una creación con resultado incierto no debe reintentarse a ciegas.

## Copia previa y reversión

Antes de publicar, exporta D1 completo desde Cloudflare a un archivo SQL fuera de la base. Esa exportación conserva cuenta, sesiones, respaldos y datos de negocio. La exportación JSON de la aplicación contiene clientes, órdenes, proyectos, inventario, pagos, gastos y registros de recepción firmados. Guarda el SQL y los JSON en una ubicación privada externa y verifica su restauración en otra D1 de pruebas. No los incluyas en Git ni en artefactos públicos.

Las copias JSON aceptan como máximo 2.500 registros y 1.800.000 bytes y validan campos y asociaciones. La captura lee todas las tablas en una única consulta. Al restaurar, si el estado cambia entre la lectura y la transacción, la operación falla y se conserva todo; la copia previa y la sustitución se confirman juntas. Los pagos de Mercado Pago restaurados pasan a Revisión requerida para no sumar estados históricos sin conciliación.

Identifica el commit, la versión activa de Worker y el punto de recuperación de D1 antes de publicar. En caso de regresión de código, vuelve a la versión anterior de Worker. No restaures la base de datos automáticamente al revertir código: podrías perder cambios hechos después de la publicación. Restaurar datos requiere revisar cobros y conservar una copia del estado actual.

## Migración de gastos y recepción

Aplica `migrations/0002_expenses_and_intake_signatures.sql` en una D1 de pruebas antes de publicar la versión que incorpora gastos y registros de recepción. La firma se guarda como trazos de lápiz junto con el nombre, observaciones y hora del servidor; requiere consentimiento en pantalla, es de solo anexado y admite hasta cinco registros por orden. Sirve como constancia operativa de recepción y estado descrito, sin garantizar validez legal.

## Producción

Publica primero la versión validada en pruebas. Verifica base/bucket, migraciones pendientes y nombres de secretos sin imprimir sus valores. No apliques cambios de esquema o de datos no ensayados. Después del despliegue comprueba health, login, ingreso mensual, listado, copias y actualización de caché. Mantén una sesión administrativa para comprobar los flujos; no hagas cobros reales como prueba automática.

## Instaladores y descargas

Los workflows compilan Windows, macOS y Linux desde PR y producen artefactos para revisar. Android genera un APK debug de pruebas y no lo sube a una release productiva. La distribución Android final necesita firma de publicación y una prueba en dispositivo; la de escritorio requiere probar instalación y sesión persistente y decidir certificados de firma. Los instaladores abren la URL cloud de producción.

No publiques un enlace de descarga hasta que el paquete y su hash estén verificados y el objeto R2 esperado exista. Crear una release de GitHub no copia automáticamente los paquetes a R2. Cargo.lock está versionado y Rust está fijado en 1.99.0. Las compilaciones verifican el grafo bloqueado y fallan si modifican Cargo.lock. Los cambios de dependencias deben revisarse en una rama antes de publicar.

## Servidor Node detrás de un proxy

Configura APP_TRUST_PROXY con las IP/CIDR explícitas de proxies confiables (por ejemplo loopback si aplica). No uses confianza global. Cookies Secure dependen de HTTPS reconocido por Express. Las instalaciones nuevas no reciben clientes ni ingresos ficticios; SERVITEC_DEMO_MODE=true habilita datos de ejemplo únicamente para demostraciones aisladas.

La plantilla wrangler.staging.jsonc apunta a servitec-pro-staging, desactiva las tareas programadas y no usa el bucket de producción. Sustituye únicamente REPLACE_WITH_STAGING_D1_ID por el identificador de la D1 de pruebas recién creada. Usa siempre --config wrangler.staging.jsonc al aplicar migraciones, introducir secretos o desplegar pruebas. El identificador incompleto impide un despliegue accidental antes de crear la base.

## Publicación web primero (decisión del propietario, 2026-10-05)

Esta versión no incluye el binding DOWNLOADS en producción. La capacidad downloads queda desactivada y la interfaz oculta los enlaces de instaladores; los objetos existentes de R2 no se borran. La distribución de escritorio y Android queda pendiente de pruebas en dispositivos y revisión de firma/hashes.

Cloudflare Builds ejecuta `npx wrangler preview` para las ramas; el comando de producción continúa siendo `npx wrangler deploy`. El bloque previews apunta únicamente a D1 de staging, sin R2 productivo. Las vistas previas no reciben secretos productivos y no sustituyen las pruebas funcionales del Worker staging. El intento de configurar una compilación seca se guardó en la interfaz pero los registros de ejecución siguieron usando preview; se volvió al comando explícito de previews y a su configuración aislada. Staging es el entorno separado para pruebas funcionales. Integrar main puede disparar automáticamente el despliegue productivo, por lo que debe ocurrir solo después de aprobar la publicación concreta.
