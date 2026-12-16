// CASHBACK_BY_GROUP_V1 — какое правило кэшбэка действует для пациента.
//   • у пациента есть группа, и у группы есть ДЕЙСТВУЮЩЕЕ правило — только
//     правила группы (наибольший процент). Правило группы с 0 % — явное «этой
//     группе кэшбэка нет»: общее правило его не перебивает;
//   • иначе (группы нет или у неё нет правил) — правила «для всех»
//     (category_id IS NULL), наибольший процент. Старые правила — «для всех».
//
// CASHBACK_LIMIT_V1 — вынесено из rpc/cashback.js: по этому же правилу баланс
// (domain/wallet.js) решает, сколько кэшбэка можно потратить.
export function cashbackRuleFor(db, patientId) {
  const p = patientId ? db.prepare('SELECT category_id FROM patients WHERE id = ?').get(patientId) : null;
  const cat = p && p.category_id != null ? p.category_id : null;
  if (cat != null) {
    const own = db.prepare('SELECT * FROM cashback_rules WHERE active = 1 AND category_id = ? ORDER BY percent DESC, id LIMIT 1').get(cat);
    if (own) return own;
  }
  return db.prepare('SELECT * FROM cashback_rules WHERE active = 1 AND category_id IS NULL ORDER BY percent DESC, id LIMIT 1').get() || null;
}
