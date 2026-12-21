// LIFF UA OS token for device DESKTOPMAC, registered before
// liff-bridge.js (see src/ui/Liff.tsx liffUaOsFile). The bridge
// reads and deletes this global, then appends the token plus
// " Line/<version> LIFF" to navigator.userAgent. This stays a
// desktop UA on purpose (device setting alignment): getOS() is
// "web" and UA-branching apps take their desktop path (w.line.me
// poll: dtLogin/token code exchange, which needs a launch code
// this hash-token launch does not carry, so poll does not work
// under a desktop device setting; use IOSIPAD/ANDROIDSECONDARY).
window.__linejsAppLiffUaOs = "Macintosh; Intel Mac OS X 10_15_7";
