const SESSION_SECONDS = 3600;
const encoder = new TextEncoder();

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}

function configured(env) {
  if (typeof env.ALBUM_PASSWORD !== "string" || env.ALBUM_PASSWORD.length < 16 || env.ALBUM_PASSWORD.length > 1024 ||
      typeof env.SESSION_SECRET !== "string" || env.SESSION_SECRET.length < 32 ||
      !env.PHOTOS || !env.LOGIN_LIMITER || typeof env.ALLOWED_ORIGIN !== "string") {
    return false;
  }
  let origin;
  try {
    origin = new URL(env.ALLOWED_ORIGIN);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
  return origin.origin === env.ALLOWED_ORIGIN &&
    (origin.protocol === "https:" ||
      (origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname)));
}

function signingKey(env) {
  // Rotating either secret also invalidates all existing sessions.
  return crypto.subtle.importKey(
    "raw", encoder.encode(JSON.stringify([env.SESSION_SECRET, env.ALBUM_PASSWORD])),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createSession(key) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const payload = `${expires}.${nonce}`;
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`session:${payload}`));
  return { token: `${payload}.${base64url(signature)}`, expiresAt: expires * 1000 };
}

async function authenticated(request, key) {
  const authorization = request.headers.get("Authorization") || "";
  const match = /^Bearer ([0-9]{10})\.([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/.exec(authorization);
  if (!match) return false;
  const expires = Number(match[1]);
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + SESSION_SECONDS) return false;
  const signature = Uint8Array.from(
    atob(match[3].replace(/-/g, "+").replace(/_/g, "/") + "="),
    character => character.charCodeAt(0),
  );
  return crypto.subtle.verify(
    "HMAC", key, signature, encoder.encode(`session:${match[1]}.${match[2]}`),
  );
}

async function readLogin(request) {
  if (!request.body) return { error: "Falta la contraseña.", status: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) {
      await reader.cancel();
      return { error: "Solicitud demasiado grande.", status: 413 };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { error: "Solicitud JSON no válida.", status: 400 };
  }
  if (typeof data?.password !== "string" || !data.password.length || data.password.length > 1024) {
    return { error: "Falta una contraseña válida.", status: 400 };
  }
  return { password: data.password };
}

export default {
  async fetch(request, env) {
    const headers = {
      "Cache-Control": "private, no-store",
      "CDN-Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Vary": "Origin",
    };
    try {
      if (!configured(env)) {
        console.error("Album Worker: missing or invalid secrets/bindings/origin.");
        return json({ error: "El servicio no está configurado." }, 503, headers);
      }
      const origin = request.headers.get("Origin");
      if (origin !== env.ALLOWED_ORIGIN) {
        return json({ error: "Origen no permitido." }, 403, headers);
      }
      headers["Access-Control-Allow-Origin"] = env.ALLOWED_ORIGIN;
      headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers });
      }

      const url = new URL(request.url);
      if (url.pathname === "/session") {
        if (request.method !== "POST") {
          return json({ error: "Método no permitido." }, 405, { ...headers, Allow: "POST, OPTIONS" });
        }
        const ip = request.headers.get("CF-Connecting-IP");
        if (!ip) {
          console.error("Album Worker: missing client IP for login rate limiting.");
          return json({ error: "No se ha podido verificar la conexión." }, 503, headers);
        }
        const { success } = await env.LOGIN_LIMITER.limit({ key: `login:${ip}` });
        if (!success) {
          return json({ error: "Demasiados intentos. Espera un minuto." }, 429,
            { ...headers, "Retry-After": "60" });
        }
        if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
          return json({ error: "Se requiere JSON." }, 415, headers);
        }
        const login = await readLogin(request);
        if (login.error) return json({ error: login.error }, login.status, headers);
        const key = await signingKey(env);
        const expected = await crypto.subtle.sign("HMAC", key, encoder.encode(`password:${env.ALBUM_PASSWORD}`));
        const valid = await crypto.subtle.verify("HMAC", key, expected, encoder.encode(`password:${login.password}`));
        if (!valid) return json({ error: "Contraseña incorrecta." }, 401, headers);
        return json(await createSession(key), 200, headers);
      }

      const photo = /^\/photos\/([1-9][0-9]{0,2})\.jpg$/.exec(url.pathname);
      if (!photo || Number(photo[1]) > 365) {
        return json({ error: "No encontrado." }, 404, headers);
      }
      if (request.method !== "GET") {
        return json({ error: "Método no permitido." }, 405, { ...headers, Allow: "GET, OPTIONS" });
      }
      if (!await authenticated(request, await signingKey(env))) {
        return json({ error: "La sesión no es válida o ha caducado." }, 401, headers);
      }
      const object = await env.PHOTOS.get(`${photo[1]}.jpg`);
      if (!object) return json({ error: "Fotografía no encontrada." }, 404, headers);
      return new Response(object.body, {
        headers: { ...headers, "Content-Type": "image/jpeg" },
      });
    } catch (error) {
      // Do not log requests, passwords, tokens, or secret values.
      console.error("Album Worker: request failed.", error instanceof Error ? error.name : "UnknownError");
      return json({ error: "No se ha podido completar la solicitud." }, 500, headers);
    }
  },
};
