// LIFF UA OS token for device ANDROIDSECONDARY, registered before
// liff-bridge.js (see src/ui/Liff.tsx liffUaOsFile). The bridge
// reads and deletes this global, then appends the token plus
// " Line/<version> LIFF" to navigator.userAgent. Without a mobile
// OS token, LIFF apps that branch on UA (e.g. w.line.me poll:
// desktop = no ios/iphone/ipad/ipod/android token) take their
// desktop path (poll: dtLogin/token code exchange, chatId from
// query) instead of the in-client LIFF path, and getOS() stays
// "web". Side effect: the page is treated as mobile/Android for
// layout and feature branching.
window.__linejsAppLiffUaOs = "Android 14";
