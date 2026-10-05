# Windows session persistence candidate

The 1.0.4 Windows installer loses its login when closed with X, including after waiting one minute. The server issues a persistent HttpOnly session cookie with a 30-day lifetime; no window-close handler calls logout.

The shared config overrides Tauri's application-specific data directory with `webview2`. Tauri 2.12.1 resolves this to `%LOCALAPPDATA%/main/webview2`, outside the app identifier's directory. The Windows platform config removes that override and uses Tauri's default `%LOCALAPPDATA%/cl.servitec.pro.desktop` profile. Other platforms retain their existing configuration.

This is a diagnostic candidate, not a confirmed resolution. Existing cookies are not migrated or exported. Users must log in once in the new profile. Do not delete either profile or change server authentication protections.

## Required acceptance checks

1. Build the PR's Windows NSIS installer and MSI with the locked dependencies.
2. Install the candidate on the affected Windows device and sign in without signing out on other devices.
3. Wait one minute, close with X, reopen, and confirm authenticated access. Repeat three times, including one immediate close and one Windows restart.
4. Open Summary, orders, payments, and income without modifying business data.
5. Explicitly sign out, close and reopen, and verify authentication is required.
6. Confirm Android retains its existing behavior.

Until these checks pass, keep the PR in draft and do not replace production downloads. Signing is separately deferred by the owner.
