-- 019: сотрудники из консоли (раздел «Сотрудники и права»): администратор добавляет и удаляет сотрудников, выдаёт
-- временный пароль, меняет должность и права, загружает список из Excel.
-- Права по-прежнему живут в документах TM Forum (TMF632 Individual, TMF669 PartyRole, TMF672 PermissionSet); эта таблица —
-- источник, из которого они строятся заново после сброса демо-данных (wipe очищает res, но не сотрудников).
ALTER TABLE credential ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0;   -- 1 = временный пароль: сменить при входе
CREATE TABLE staff_member (
  login TEXT PRIMARY KEY,
  given_name TEXT NOT NULL,
  family_name TEXT NOT NULL,
  job TEXT NOT NULL,                       -- ключ должности (JOBS в src/domain/staff.ts) = TMF672 PermissionSpecificationSet PSS-<job>
  phone TEXT,
  reads TEXT,                              -- JSON-список прав на просмотр, если заданы вручную (иначе — по должности)
  functions TEXT,                          -- JSON-список прав на изменения, если заданы вручную
  tech TEXT,                               -- логин в техучёте (OSS/УТО); пусто — по должности
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  created TEXT NOT NULL,
  created_by TEXT,
  removed TEXT,
  removed_by TEXT
);
