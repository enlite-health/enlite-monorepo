// Spec 134 (F13-19): the two doors of the local stack, on 127.0.0.1 only. Nothing that passes through is logged.
//   5180  token swap between chat-service and worker-functions (`startProxy` of 134-chat-case-group.e2e.test.ts)
//   5191  the browser's edge, as the stage's: /v1/me/* to chat-service, the rest to the engine, WebSocket included
//   5192  control of 5191: POST /cut, /restore, /mute, /delay?ms=N; GET /counts
import http from 'node:http';
import net from 'node:net';

const SECRET = 'test-secret-for-e2e-only';
const CALLER = 'test-caller:caller@demo-project.iam.gserviceaccount.com';
const API = 8434;
const CHAT = 5170;
const ENGINE = 16170;
const HOST = '127.0.0.1';

const counts = { personsRoot: 0, chatPush: 0, me: 0, upgrades: 0, destroyed: 0 };
const sockets = new Set();
let cut = false;
let muted = false;
let delayMs = 0;

function forward(req, res, port, headers, wait = 0) {
  const out = http.request({ host: HOST, port, path: req.url, method: req.method, headers, agent: false }, (answer) => {
    const send = () => {
      if (res.destroyed) return answer.destroy();
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    };
    if (wait > 0) setTimeout(send, wait);
    else send();
  });
  out.on('error', () => res.destroy()); // the other side is down
  req.pipe(out);
}

http
  .createServer((req, res) => {
    const toWorkerFunctions = req.url.startsWith('/v1/persons/');
    const { authorization: _fake, host: _host, ...headers } = req.headers;
    if (req.url.startsWith('/v1/persons/root')) counts.personsRoot += 1;
    if (req.url.includes('/chat-push')) counts.chatPush += 1;
    const auth = toWorkerFunctions ? { 'x-internal-secret': SECRET } : { authorization: `Bearer ${CALLER}` };
    forward(req, res, toWorkerFunctions ? API : CHAT, { ...headers, ...auth });
  })
  .listen(5180, HOST);

const edge = http.createServer((req, res) => {
  const mine = req.url.startsWith('/v1/me/');
  if (mine) counts.me += 1;
  const list = req.method === 'GET' && req.url === '/v1/me/conversations';
  forward(req, res, mine ? CHAT : ENGINE, req.headers, list ? delayMs : 0);
});
edge.on('connection', (socket) => {
  if (cut) return socket.destroy();
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
edge.on('upgrade', (req, socket, head) => {
  counts.upgrades += 1;
  const up = net.connect(ENGINE, HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    up.write(head);
    socket.pipe(up);
    // `mute`: the engine gets what is sent and the browser gets no answer. Only `cut` follows it.
    up.on('data', (chunk) => {
      if (!muted) socket.write(chunk);
    });
  });
  const close = () => {
    up.destroy();
    socket.destroy();
  };
  up.on('error', close);
  up.on('close', close);
  socket.on('error', close);
  socket.on('close', close);
});
edge.listen(5191, HOST);

const controls = {
  '/cut': () => {
    cut = true;
    muted = false;
    const destroyed = sockets.size;
    sockets.forEach((socket) => socket.destroy());
    counts.destroyed += destroyed;
    return { destroyed };
  },
  '/restore': () => {
    cut = false;
    muted = false;
    return {};
  },
  '/mute': () => {
    muted = true;
    return {};
  },
  '/delay': (url) => {
    delayMs = Number(url.searchParams.get('ms') ?? 0);
    return { delayMs };
  },
  '/counts': () => counts,
};

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    const control = controls[url.pathname];
    if (!control) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(control(url)));
  })
  .listen(5192, HOST, () => console.log('edge up'));
