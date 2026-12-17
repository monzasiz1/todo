// Test-Helfer: Vercel-artige req/res-Objekte und Modul-Stubs.
const path = require('path');

const API_DIR = path.resolve(__dirname, '../../api');

function stubModule(rel, exports) {
  const file = require.resolve(path.join(API_DIR, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
    end() { return this; },
  };
}

async function invoke(handler, { method = 'GET', path: subPath = '', query = {}, body, headers = {}, ip = '203.0.113.7' } = {}) {
  const req = {
    method,
    query: { __path: subPath, ...query },
    body,
    headers: { 'x-forwarded-for': ip, ...headers },
    socket: {},
  };
  const res = makeRes();
  res.req = req;
  await handler(req, res);
  return res;
}

module.exports = { API_DIR, stubModule, makeRes, invoke };
