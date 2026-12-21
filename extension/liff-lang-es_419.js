// LIFF app-language hand-off for UI locale "es_419", registered
// before liff-bridge.js (see src/ui/Liff.tsx liffLangFile). The
// LIFF SDK's getAppLanguage() on iOS (Line >= 14.11) calls
// window.prompt("LIFF:GET_APP_LANGUAGE") and expects the native
// WebView to intercept it and return the app language
// synchronously; without interception the browser shows a prompt
// dialog (observed on square-api.line.me/sf/main). The bridge
// reads and deletes this global and answers that prompt with it,
// no dialog. Read-only, so no user confirmation.
window.__linejsAppLiffLang = "es_419";
