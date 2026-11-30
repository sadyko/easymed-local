// REC_CLOSE_ON_BILL_V1 (ревью выпуска 3.29.1) — рекомендация врача закрывается, когда её услугу
// выставили в счёт, через какую бы дверь регистратура её ни оформила.
//
// Зачем. DOCTOR_RECOMMEND_V1 ставит открытую рекомендацию в смету регистратуры отмеченной строкой,
// а закрывал её только referral_recommendation_attach — и только для строки, которую экран
// только что вставил. Услуга, пришедшая из записи на сегодня (календарь, колл-центр), из
// заготовки карточки CRM или из «Быстрой регистрации» с остановкой на записи, выставлялась в
// счёт, а рекомендация оставалась открытой — и на следующем визите снова стояла отмеченной и
// попадала во второй счёт. Ревью доказало пробами: одна запись + одна рекомендация = два счёта.
//
// Правило. Строка визита, у которой есть услуга, попала в счёт → самая старая открытая
// рекомендация ТОГО ЖЕ пациента на ТУ ЖЕ услугу закрывается этой строкой ('done', время
// закрытия). Одна строка закрывает одну рекомендацию; строка, уже закрывшая рекомендацию
// (attach экрана), другой не закрывает. Строка из другого здания — не наша, не трогаем.
//
// Деньги не меняются. Направившего у строки (referred_by_source_id) ставит только attach со
// всеми своими проверками; здесь — нет. Связь с строкой (visit_service_id, по ней
// «Мои направления» и «Внутренние врачи» считают рекомендацию исполненной) ставится, лишь
// если рекомендация не моложе строки — то же правило, что у attach (ревью U10 HIGH-1):
// рекомендация, написанная после записи, причиной строки не была. Тогда рекомендация
// закрывается без связи — она выполнена, но направлением этой строки не считается.

export function closeRecommendationsForLines(db, lineIds) {
  const ids = [...new Set((lineIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return [];
  const lineStmt = db.prepare(`SELECT vs.id, vs.service_id, vs.status, vs.created_at, vs.sync_origin,
                                      v.patient_id, v.sync_origin AS visit_origin, v.status AS visit_status
                                 FROM visit_services vs JOIN visits v ON v.id = vs.visit_id WHERE vs.id = ?`);
  const linkedStmt = db.prepare('SELECT 1 FROM recommended_services WHERE visit_service_id = ? LIMIT 1');
  const openStmt = db.prepare(`SELECT id, created_at FROM recommended_services
                                WHERE patient_id = ? AND service_id = ? AND closed_at IS NULL
                                  AND COALESCE(status, '') NOT IN ('done', 'cancelled') AND visit_service_id IS NULL
                                ORDER BY created_at, id LIMIT 1`);
  const notNewer = db.prepare('SELECT julianday(?) <= julianday(?) AS ok');
  const close = db.prepare(`UPDATE recommended_services
                               SET status = 'done', closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), visit_service_id = ?
                             WHERE id = ? AND closed_at IS NULL AND COALESCE(status, '') NOT IN ('done', 'cancelled')`);
  const closed = [];
  for (const id of ids) {
    const line = lineStmt.get(id);
    if (!line || line.service_id == null || line.patient_id == null) continue;
    if (line.sync_origin != null || line.visit_origin != null) continue;
    if (line.status === 'cancelled' || line.status === 'removed') continue;
    if (line.visit_status === 'cancelled' || line.visit_status === 'no_show') continue;
    if (linkedStmt.get(id)) continue;
    const rec = openStmt.get(line.patient_id, line.service_id);
    if (!rec) continue;
    const link = rec.created_at && line.created_at && notNewer.get(rec.created_at, line.created_at).ok === 1 ? id : null;
    if (close.run(link, rec.id).changes) closed.push({ recommendation_id: Number(rec.id), visit_service_id: id, linked: link != null });
  }
  return closed;
}
