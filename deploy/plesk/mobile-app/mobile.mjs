// Plesk: the app subdomain needs its OWN Application Root, as the stand (stand-app/stand.mjs): Passenger groups apps by
// root folder, so with the same /dalacom as app.<domain> both would be one process proxying to itself.
// Application Root /dalacom/deploy/plesk/mobile-app, Document Root .../mobile-app/public, Startup File mobile.mjs.
import "../mobile.mjs";
