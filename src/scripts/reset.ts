import { openDb, dbPath } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { createService } from '../core/service.ts';

const db = openDb();
resetDemo(db);
const s = createService(db).checkAddress('ADDR-01') as any;
console.log(`✔ Демо-данные сброшены: ${dbPath()}`);
console.log(`  ADDR-01 → ${s.label}; физ. портов ${s.counts?.physical}, в линии ${s.counts?.lit}, доступно ${s.available_ports}, занято ${s.counts?.occupied}, не заведено ${s.counts?.not_lit}`);
db.close();
