/** Профиль скорости по тарифу заказа (без зависимостей — используется сидом, OSS и WFM). */
/** целевой профиль тарифа для проверки совместимости ONT: «WELCOME-1M>BB-500» → BB-500 (линия до оплаты на Welcome, 14.12) */
export const targetProfileOf = (tariff?: string | null) => { const t = String(tariff ?? ''); const m = /^WELCOME[^>]*>\s*(\S+)/i.exec(t); return m ? m[1].toUpperCase() : profileForTariff(t); };
export const profileForTariff = (tariff?: string | null) => {
  // аванс до оплаты (решение 13.12): биллинг регистрирует заказ с WELCOME-1M — линия поднимается на 1 Мбит/с, тариф — после оплаты (profile_change)
  if (/^WELCOME/i.test(String(tariff ?? ''))) return 'WELCOME-1M';
  const m = String(tariff ?? '').match(/(1000|500|300|200|100)/);
  return m ? `BB-${m[1]}` : null;
};
