// Stand-in for "our chat-service verifies the Firebase ID token". Token format is fake: fbtoken:<fbuid>:<role>[:<STUB_SECRET>]
// STUB_ROOT_PASSWORD enables the secret root:<password> (account chat-root). Never log a received secret.
import http from 'node:http';
const PORT = Number(process.env.PORT_STUB || 5155);
const BIND = process.env.STUB_BIND || '0.0.0.0';
const { STUB_SECRET, STUB_ROOT_PASSWORD } = process.env;
const uidByFb = new Map(); const calls = [];
// Returns { fb, role, authlvl } for a valid secret, null otherwise.
const parse = (secret) => {
  const tok = Buffer.from(secret || '', 'base64').toString();
  if (STUB_ROOT_PASSWORD && tok === `root:${STUB_ROOT_PASSWORD}`) return { fb: 'chat-root', role: 'svc', authlvl: 'root' };
  const m = /^fbtoken:([a-z0-9-]+):(human|bot|svc)(?::(.*))?$/.exec(tok);
  if (!m || (STUB_SECRET && m[3] !== STUB_SECRET) || (!STUB_SECRET && m[3] !== undefined)) return null;
  return { fb: m[1], role: m[2], authlvl: 'auth' };
};
const handlers = {
  auth: (b) => {
    const who = parse(b.secret);
    if (!who) return { err: 'failed' };
    const { fb, role, authlvl } = who;
    if (uidByFb.has(fb)) return { rec: { uid: uidByFb.get(fb), authlvl, state: 'ok' } };
    return { rec: { authlvl, state: 'ok', tags: [] },
      newacc: { auth: role === 'human' ? 'J' : 'JRWPA', anon: 'N', public: { fn: fb } } };
  },
  link: (b) => {
    const who = parse(b.secret); if (!who) return { err: 'failed' };
    uidByFb.set(who.fb, b.rec.uid); return { ok: true };
  },
  add: (b) => {
    const who = parse(b.secret); if (!who || !b.rec?.uid) return { err: 'failed' };
    uidByFb.set(who.fb, b.rec.uid); return { rec: b.rec };
  },
  // The engine asks this before `acc user:"new"`; without it account creation by root answers 501.
  checkunique: (b) => { const who = parse(b.secret); return who ? { boolval: !uidByFb.has(who.fb) } : { err: 'failed' }; },
  rtagns: () => ({ strarr: ['basic', 'email', 'tel', 'rest'] }),
};
http.createServer((req, res) => {
  if (req.url === '/calls') return res.end(JSON.stringify(calls));
  let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => {
    let b = {}; try { b = JSON.parse(d); } catch {}
    const h = handlers[b.endpoint]; const out = h ? h(b) : { err: 'unsupported' };
    calls.push({ endpoint: b.endpoint, err: out.err || null });
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(out));
  });
}).listen(PORT, BIND, () => console.log(`auth-stub on ${BIND}:${PORT}`));
