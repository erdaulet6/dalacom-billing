/**
 * Лицевой счёт по услуге — из биллинга, по запросу (15.12). OSS не хранит базу лицевых счетов: спрашивает биллинг
 * GET {BILLING_URL}/dalacom/v1/accounts/by-tech-order/{заказ техучёта} от имени системного пользователя SYS-oss (токен OSS),
 * биллинг находит продукт TMF637 с характеристикой techOrderId и его billingAccount (TMF666).
 * Кэш — только в памяти процесса на 60 с (не в базе), чтобы карточки атласа не дёргали биллинг на каждый клик.
 */
const BASE = (process.env.BILLING_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const TOKEN = process.env.BILLING_OSS_TOKEN ?? process.env.OSS_EVENT_TOKEN ?? 'demo-oss-token';
type Out = { ok: true; account: { id: string | null; name: string | null; state: string | null }; product: { id: string; name: string | null; status: string } } | { ok: false; reason: string; code: 'NOT_LINKED' | 'UNAVAILABLE' };
const cache = new Map<string, { at: number; v: Out }>();

export async function accountOfOrder(orderId: string): Promise<Out> {
  const hit = cache.get(orderId);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  let v: Out;
  try {
    const r = await fetch(`${BASE}/dalacom/v1/accounts/by-tech-order/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(2500) });
    if (r.status === 404) v = { ok: false, code: 'NOT_LINKED', reason: 'Заказ не связан с лицевым счётом в биллинге' };
    else if (!r.ok) v = { ok: false, code: 'UNAVAILABLE', reason: `Биллинг ответил ${r.status}` };
    else { const j = await r.json() as { account: any; product: any }; v = { ok: true, account: j.account, product: j.product }; }
  } catch { v = { ok: false, code: 'UNAVAILABLE', reason: 'Биллинг недоступен' }; }
  if (v.ok || v.code === 'NOT_LINKED') cache.set(orderId, { at: Date.now(), v });
  return v;
}
