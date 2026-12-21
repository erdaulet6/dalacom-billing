// Plesk: the stand needs its OWN Application Root. Passenger groups apps by root folder, so with the same /dalacom
// as app.<domain> both subdomains were served by one process and the stand proxied to itself (504, 21.12.2026).
// Application Root /dalacom/deploy/plesk/stand-app, Document Root .../stand-app/public, Startup File stand.mjs.
import "../stand.mjs";
