import { openDb, dbPath } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { createService } from '../core/service.ts';

const db = openDb();
resetDemo(db, { prune: true });
const s = createService(db).checkAddress('ADDR-MNS-027') as any;
console.log(`✔ Демо-данные сброшены: ${dbPath()}`);
console.log(`  ADDR-MNS-027 → ${s.label}; физ. портов ${s.counts?.physical}, в линии ${s.counts?.lit}, доступно ${s.available_ports}, занято ${s.counts?.occupied}, не заведено ${s.counts?.not_lit}`);
db.close();
