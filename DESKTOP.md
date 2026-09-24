# ServiTec Pro para escritorio

Esta carpeta configura una aplicación de escritorio ligera con Tauri. Abre el mismo ServiTec Pro alojado en Cloudflare; no copia ni migra la base de datos. Se necesita conexión a internet y se inicia sesión con la cuenta habitual.

## Generar instaladores

1. Abre **Actions** en GitHub.
2. Selecciona **Build desktop installers**.
3. Pulsa **Run workflow** en la rama `main`.
4. Cuando termine, abre el borrador **ServiTec Pro para escritorio 1.0.0** en Releases para descargar los archivos.

El flujo produce instaladores Windows `.exe` y `.msi`, un instalador macOS universal `.dmg`, y paquetes Linux `.AppImage` y `.deb`. La versión se define en `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` y en el flujo de GitHub Actions; hay que actualizar los tres valores al preparar una versión nueva.

## Firma de los instaladores

La primera versión se puede generar sin certificados. Windows puede mostrar SmartScreen; macOS puede pedir autorización en Privacidad y seguridad. Para una distribución fluida habrá que configurar certificados de firma de Windows y Apple Developer ID/notarización en los secretos de GitHub Actions.
