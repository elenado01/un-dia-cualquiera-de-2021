import test from "node:test";
import assert from "node:assert/strict";
import worker from "./index.mjs";

const origin = "https://album.example";

function fixture() {
  const reads = [];
  const env = {
    ALLOWED_ORIGIN: origin,
    ALBUM_PASSWORD: crypto.randomUUID(),
    SESSION_SECRET: crypto.randomUUID(),
    LOGIN_LIMITER: { limit: async () => ({ success: true }) },
    PHOTOS: {
      async get(key) {
        reads.push(key);
        return key === "2.jpg" ? null : { body: new Uint8Array([255, 216, 255, 217]) };
      },
    },
  };
  function request(path, { method = "GET", token, body, headers = {} } = {}) {
    return worker.fetch(new Request(`https://worker.example${path}`, {
      method,
      headers: {
        Origin: origin,
        "CF-Connecting-IP": "192.0.2.1",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    }), env);
  }
  async function login() {
    const response = await request("/session", { method: "POST", body: { password: env.ALBUM_PASSWORD } });
    assert.equal(response.status, 200);
    return response.json();
  }
  return { env, reads, request, login };
}

test("photos require a signed session; public and query-token URLs do not work", async () => {
  const { request, login, reads } = fixture();
  const { token } = await login();
  for (const path of ["/photos/1.jpg", `/photos/1.jpg?token=${token}`, "/1.jpg"]) {
    const response = await request(path);
    assert.ok([401, 404].includes(response.status));
    assert.match(response.headers.get("Cache-Control"), /no-store/);
  }
  const signatureStart = token.lastIndexOf(".") + 1;
  const modified = token.slice(0, signatureStart) +
    (token[signatureStart] === "A" ? "B" : "A") + token.slice(signatureStart + 1);
  assert.equal((await request("/photos/1.jpg", { token: modified })).status, 401);
  assert.equal((await request("/photos/1.jpg", { token: "not-a-token" })).status, 401);
  assert.deepEqual(reads, []);
});

test("login, private image delivery and missing images", async () => {
  const { request, login, reads, env } = fixture();
  assert.equal((await request("/session", { method: "POST", body: { password: "wrong" } })).status, 401);
  const { token, expiresAt } = await login();
  assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 3600000);
  assert.ok(!token.includes(env.ALBUM_PASSWORD));
  const image = await request("/photos/365.jpg", { token });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Content-Type"), "image/jpeg");
  assert.equal(image.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(image.headers.get("Cache-Control"), /private, no-store/);
  assert.equal(image.headers.get("CDN-Cache-Control"), "no-store");
  assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal((await image.arrayBuffer()).byteLength, 4);
  assert.equal((await request("/photos/2.jpg", { token })).status, 404);
  for (const path of ["/photos/0.jpg", "/photos/366.jpg", "/photos/01.jpg", "/photos/secret.txt", "/photos/1.jpg/extra"]) {
    assert.equal((await request(path, { token })).status, 404);
  }
  assert.equal((await request("/photos/1.jpg", { method: "DELETE", token })).status, 405);
  assert.deepEqual(reads, ["365.jpg", "2.jpg"]);
});

test("nonempty short passwords and session secrets allow authenticated access", async () => {
  const { request, login, env } = fixture();
  env.ALBUM_PASSWORD = "a";
  env.SESSION_SECRET = "b";
  assert.equal((await request("/session", { method: "POST", body: { password: "wrong" } })).status, 401);
  assert.equal((await request("/photos/1.jpg")).status, 401);
  const { token } = await login();
  assert.equal((await request("/photos/1.jpg", { token })).status, 200);
});

test("empty passwords or session secrets still fail closed", async t => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  for (const secret of ["ALBUM_PASSWORD", "SESSION_SECRET"]) {
    const { request, env, reads } = fixture();
    env[secret] = "";
    assert.equal((await request("/session", { method: "POST", body: { password: "a" } })).status, 503);
    assert.equal((await request("/photos/1.jpg")).status, 503);
    assert.deepEqual(reads, []);
  }
  assert.equal(logs.length, 4);
});

test("expired sessions and rotated secrets cannot read R2", async t => {
  const { request, login, reads, env } = fixture();
  const { token, expiresAt } = await login();
  const clock = t.mock.method(Date, "now", () => expiresAt);
  assert.equal((await request("/photos/1.jpg", { token })).status, 401);
  clock.mock.restore();
  const originalPassword = env.ALBUM_PASSWORD;
  env.ALBUM_PASSWORD = crypto.randomUUID();
  assert.equal((await request("/photos/1.jpg", { token })).status, 401);
  env.ALBUM_PASSWORD = originalPassword;
  env.SESSION_SECRET = crypto.randomUUID();
  assert.equal((await request("/photos/1.jpg", { token })).status, 401);
  assert.deepEqual(reads, []);
});

test("CORS preflight permits only the configured origin, never a substitute for auth", async () => {
  const { request, reads } = fixture();
  const preflight = await request("/photos/1.jpg", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /Authorization/);
  for (const untrusted of ["https://other.example", "null", `${origin}.attacker.example`, ""]) {
    const denied = await request("/photos/1.jpg", { headers: { Origin: untrusted } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
  }
  assert.equal((await request("/photos/1.jpg")).status, 401);
  assert.deepEqual(reads, []);
});

test("login is rate limited and malformed or oversized bodies are rejected", async () => {
  const { request, env, reads } = fixture();
  const keys = [];
  env.LOGIN_LIMITER.limit = async ({ key }) => { keys.push(key); return { success: false }; };
  const limited = await request("/session", { method: "POST", body: { password: env.ALBUM_PASSWORD } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  assert.deepEqual(keys, ["login:192.0.2.1"]);
  env.LOGIN_LIMITER.limit = async () => ({ success: true });
  for (const body of ["not JSON", "null", {}, { password: 12 }, { password: "x".repeat(1025) }]) {
    assert.equal((await request("/session", { method: "POST", body })).status, 400);
  }
  assert.equal((await request("/session", { method: "POST", body: "x".repeat(4097) })).status, 413);
  assert.equal((await request("/session", { method: "POST", body: "password", headers: { "Content-Type": "text/plain" } })).status, 415);
  assert.equal((await request("/session")).status, 405);
  assert.deepEqual(reads, []);
});

test("missing configuration and infrastructure failures fail closed", async t => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));
  for (const missing of ["ALBUM_PASSWORD", "SESSION_SECRET", "ALLOWED_ORIGIN", "PHOTOS", "LOGIN_LIMITER"]) {
    const { request, env, reads } = fixture();
    delete env[missing];
    assert.equal((await request("/photos/1.jpg")).status, 503);
    assert.deepEqual(reads, []);
  }
  const { request, login, env } = fixture();
  const { token } = await login();
  env.PHOTOS.get = async () => { throw new Error("Storage unavailable"); };
  const failure = await request("/photos/1.jpg", { token });
  assert.equal(failure.status, 500);
  assert.equal((await failure.json()).error, "No se ha podido completar la solicitud.");
  assert.ok(logs.length >= 6);
  assert.ok(logs.every(line => !line.includes(token) && !line.includes(env.ALBUM_PASSWORD)));
});
