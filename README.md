# TecPhone Pro

Aplicación web progresiva para registrar y organizar trabajos de técnico y programador. Está construida con Node.js, Express y SQLite; guarda los datos en `data/tecphone.db` dentro del proyecto.

## Requisitos

- Node.js 20 o posterior.
- npm.

## Iniciar la aplicación

```bash
npm install
npm start
```

Abre [http://localhost:3000](http://localhost:3000). Para elegir otro puerto, configura la variable `PORT`. En desarrollo puedes usar `npm run dev`.

La aplicación crea automáticamente una base de datos vacía. Para una demostración aislada, SERVITEC_DEMO_MODE=true habilita datos ficticios; no lo uses en producción.

### Inicio de sesión y perfil

Para una base nueva sin cuenta, configura `APP_SETUP_KEY` y `APP_SESSION_SECRET` en `.env` (local) o como secretos del Worker (Cloudflare); la primera pantalla permitirá crear un único usuario. Conserva `APP_SESSION_SECRET`; la clave de instalación solo se usa al registrar una cuenta nueva.

## Links de pago de Mercado Pago

TecPhone Pro puede crear links de Checkout Pro desde **Pagos** y cambiar el registro a **Pagado** cuando el webhook de Mercado Pago confirme el cobro. El estado de retorno del navegador no se usa como confirmación.

1. Crea una aplicación en [Mercado Pago Developers](https://www.mercadopago.cl/developers/panel) y obtén su Access Token de prueba para comenzar.
2. Copia `.env.example` como `.env` y añade el Access Token en `MERCADOPAGO_ACCESS_TOKEN`.
3. Para recibir avisos automáticos, aloja el servidor en una dirección HTTPS pública, configura `PUBLIC_BASE_URL` con esa URL y registra `/api/payments/webhook` como URL de Webhooks para el evento **Pagos** en la aplicación de Mercado Pago. Copia el secreto generado en `MERCADOPAGO_WEBHOOK_SECRET`.
4. Reinicia el servidor. Crea primero un registro en **Pagos** y pulsa el icono ↗ en su fila para crear el link; aparecerá **Abrir pago** para compartirlo.

Prueba primero con credenciales de prueba y transacciones de prueba. Para recibir pagos reales, cambia al Access Token de producción y completa los requisitos que Mercado Pago solicite para tu cuenta. El depósito bancario, disponibilidad y comisiones dependen de la configuración y condiciones de esa cuenta.

**Seguridad:** la API administrativa requiere inicio de sesión. La clave Access Token y el secreto webhook deben permanecer solo en `.env`; nunca los envíes por el chat ni los pongas en el código del navegador.

## Desplegar en Cloudflare Workers + D1

La versión Cloudflare usa `worker.js` para la API y los links de pago, `public/` para los archivos de la PWA y D1 para la base de datos. La versión local `server.js` sigue disponible.

1. Instala Node.js y abre una terminal en la carpeta del proyecto. Inicia sesión en Cloudflare: `npx wrangler login`.
2. Crea la base de datos: `npx wrangler d1 create tecphone-pro`. Copia el `database_id` que entrega el comando en `wrangler.jsonc`, reemplazando `REPLACE_WITH_D1_DATABASE_ID`.
3. Aplica el esquema a D1: `npx wrangler d1 migrations apply tecphone-pro --remote`.
4. Publica con `npx wrangler deploy` para crear el Worker y obtener su dirección HTTPS `*.workers.dev`.
5. Añade `APP_SESSION_SECRET` con `npx wrangler secret put APP_SESSION_SECRET` y aplica las migraciones nuevas con `npx wrangler d1 migrations apply tecphone-pro --remote`. `APP_SETUP_KEY` solo se necesita para crear una cuenta desde la pantalla de configuración cuando no hay ninguna cuenta.
6. Si vas a habilitar pagos, añade `MERCADOPAGO_ACCESS_TOKEN` y `MERCADOPAGO_WEBHOOK_SECRET` con `npx wrangler secret put` para cada uno.
7. Abre la dirección del Worker y crea tu usuario con la clave de instalación. Para pagos, configura después el evento **Pagos** en Mercado Pago Developers y apúntalo a esa dirección terminada en `/api/payments/webhook`.

Para ejecutar localmente contra la base D1 de desarrollo, copia `.dev.vars.example` como `.dev.vars`, añade valores aleatorios propios para `APP_SETUP_KEY` y `APP_SESSION_SECRET` (y credenciales de prueba si quieres probar pagos), y ejecuta `npx wrangler dev`. Los cambios de esquema locales se aplican con `npx wrangler d1 migrations apply tecphone-pro --local`.

La primera ejecución de D1 empieza sin los registros de demostración que usa SQLite local. La migración crea las tablas e índices. D1 es compatible con SQL de SQLite y se conecta al Worker mediante el binding `DB` configurado en `wrangler.jsonc`.

La API administrativa requiere sesión autenticada; el webhook de Mercado Pago queda disponible públicamente y valida la firma antes de aceptar cambios de pago. Conserva los secretos fuera del repositorio. Si se usa la cuenta temporal **Aron**, la primera sesión queda limitada al cambio de contraseña.

## Módulos

- Resumen de trabajos, clientes, proyectos, pagos pendientes e inventario bajo.
- Clientes y órdenes de trabajo con fechas, prioridades, estado y monto.
- Proyectos con cliente, presupuesto y avance.
- Inventario con cantidades, nivel mínimo y costo unitario.
- Pagos asociados a clientes u órdenes.
- Búsqueda, altas, edición y eliminación de registros.
- Interfaz adaptable, modo oscuro y recursos para instalar como PWA.

## API

La API JSON está disponible bajo `/api`: `dashboard`, `clients`, `jobs`, `projects`, `inventory`, `payments` y `health`. Cada módulo de registros admite `GET`, `POST`, `PUT /:id` y `DELETE /:id`.

## Estructura

```text
server.js            Servidor Express, esquema SQLite y API
public/index.html    Interfaz principal
public/styles.css    Estilos adaptables en modo oscuro
public/app.js        Navegación, dashboard y formularios
public/manifest.json Configuración de instalación PWA
public/sw.js         Caché de recursos estáticos
data/                Base SQLite (se crea al iniciar)
```

La caché de la PWA permite mostrar la carcasa de la app sin conexión; las operaciones y datos requieren que el servidor esté disponible. Para publicar fuera de localhost, sirve el sitio sobre HTTPS para habilitar la instalación PWA.

## Validación y diferencias entre instalaciones

Las altas y ediciones usan el mismo contrato de validación en Node y Cloudflare. Los importes en CLP, cantidades y porcentajes deben ser números enteros no negativos; el avance está limitado a 100. Se validan fechas reales, estados permitidos, longitudes de texto y referencias existentes. Los campos desconocidos se rechazan. Para quitar un cliente o una orden asociada, envía `null` en `client_id` o `job_id`. Esta versión no migra ni elimina datos históricos.

Los pagos vinculados a Mercado Pago conservan el estado, método y fecha informados por el proveedor: esos campos son de solo lectura en el formulario y no se pueden cambiar manualmente por la API. La descripción y las asociaciones siguen siendo editables. El importe queda bloqueado al generar el enlace; la revisión de intentos está disponible desde Pagos.

Node y Cloudflare incluyen el informe de ingresos por mes, el resumen mensual y consulta/revisión de Mercado Pago. Cloudflare incluye además copias de seguridad, descargas privadas y creación de pagos de proyectos. `/api/capabilities` describe qué funciones existen en cada instalación; la interfaz local oculta copias y descargas. Una ruta API desconocida devuelve 404 JSON, no una página HTML.

Para verificar regresiones con Node 24, instala las dependencias bloqueadas con `npm ci` y ejecuta `node --test tests/frontend.test.cjs tests/api-contract.test.cjs`. Las pruebas Node usan SQLite real; las del Worker usan un adaptador SQLite en memoria y no sustituyen una comprobación con D1 en un entorno de pruebas.
# Integridad de cobros de Mercado Pago

El importe de un pago queda fijado desde que empieza a generarse su enlace. Para cobrar otro importe, crea otro registro de pago. Los registros asociados a Mercado Pago no se eliminan, para conservar la correlación de sus notificaciones y reembolsos. Cambiar el presupuesto de un proyecto no modifica un enlace ya generado.

La creación del enlace reserva el registro antes de llamar al proveedor. Dos solicitudes simultáneas no generan dos preferencias desde la aplicación. Un rechazo HTTP 4xx libera la reserva; una desconexión, respuesta 5xx o respuesta incompleta la conserva, porque el resultado remoto puede ser incierto. Un administrador debe comprobar en Mercado Pago si existe una preferencia y resolver la reserva antes de reintentar; La pantalla Revisar cobro permite introducir una preferencia existente: el servidor la verifica y recupera su enlace sin crear una preferencia nueva. No permite borrar reservas ni reintentar automáticamente un resultado incierto. Nunca borres la reserva sin revisar el resultado remoto.

La conciliación exige coincidencia de referencia, moneda CLP e importe. Los reembolsos parciales, múltiples intentos con resultados financieros incompatibles, resultados incompletos y aprobaciones sin fecha del proveedor se marcan como `Revisión requerida` y no se suman a ingresos. Este estado requiere revisión en Mercado Pago; la pantalla Revisar cobro muestra los intentos y permite consultar su estado, pero la app todavía no calcula ingresos netos de reembolsos parciales ni permite resolverlos sobrescribiendo estados manualmente. La consulta busca como máximo 20 resultados y trata un resultado paginado incompleto como revisión, sin asumir que todo el historial fue consultado.

Pruebas adicionales: `node --test tests/payment-integrity.test.cjs`. Usan respuestas simuladas y datos temporales; no realizan cobros ni consultan credenciales reales.

### Revisión y recuperación de enlaces

En Pagos, pulsa **Revisar cobro** para ver los intentos que Mercado Pago devuelve para la referencia, incluidos importes y reembolsos. **Consultar estado** está disponible también para pagos confirmados o reembolsados, tanto en Node como en Worker. La consulta nunca crea cobros.

Si la creación del enlace quedó sin confirmar, busca en Mercado Pago el identificador de la preferencia existente e introdúcelo en **Verificar y recuperar enlace**. El servidor comprueba referencia, moneda CLP, suma de ítems e importe, y recupera únicamente el enlace HTTPS verificado. Una preferencia ajena, inaccesible o incompatible no libera la reserva. La recuperación no altera el estado financiero ni el importe. Si no encuentras una preferencia, el pago sigue reservado y requiere investigación; no se ofrece un botón para desbloquear a ciegas.

## Publicación y recuperación

Consulta DEPLOYMENT.md. Cerrar sesión revoca todas las sesiones de la cuenta única; los intentos de acceso e instalación tienen un límite atómico. Las copias se validan antes de aceptarse y pueden exportarse/importarse como JSON. El respaldo completo de D1 se guarda aparte para recuperar también la cuenta.
