import { wrap } from './db.js';

// Append-only record of who did what. It must never break the action being recorded, so
// failures are only logged. Never put passwords or tokens in `detail`.
export async function audit(c, action, target, detail, actorOverride) {
  try {
    const user = c.get('user');
    const actor = actorOverride || (user ? { id: user.id, email: user.email } : {});
    await wrap(c.env.DB).prepare(
      'INSERT INTO audit_log (actor_id, actor_email, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      actor.id ?? null,
      actor.email ?? null,
      action,
      target == null ? null : String(target).slice(0, 200),
      detail ? JSON.stringify(detail).slice(0, 1000) : null,
      c.req.header('cf-connecting-ip') || null
    );
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'audit write failed', action, error: String(e && e.message) }));
  }
}
