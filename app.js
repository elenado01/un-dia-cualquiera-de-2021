(() => {
  "use strict";

  const photoCount = 365;
  const grid = document.getElementById("photo-grid");
  const loginPanel = document.getElementById("login-panel");
  const loginForm = document.getElementById("login-form");
  const loginStatus = document.getElementById("login-status");
  const loginButton = document.getElementById("login-button");
  const passwordInput = document.getElementById("album-password");
  const albumContent = document.getElementById("album-content");
  const viewer = document.getElementById("viewer");
  const viewerImage = document.getElementById("viewer-image");
  const viewerStatus = document.getElementById("viewer-status");
  const viewerComment = document.getElementById("viewer-comment");
  const commentsStatus = document.getElementById("comments-status");
  const previousButton = document.getElementById("previous-photo");
  const nextButton = document.getElementById("next-photo");
  let currentPhoto = 1;
  let activeSession = null;

  function showConfigurationError(message) {
    document.getElementById("configuration-message").textContent = message;
    document.getElementById("configuration-notice").hidden = false;
  }

  const configuredUrl = window.albumConfig?.workerBaseUrl;
  if (typeof configuredUrl !== "string" || !configuredUrl.trim()) {
    showConfigurationError("Falta añadir la URL del Worker de Cloudflare en workerBaseUrl, dentro de config.js. No uses la URL pública del bucket.");
    return;
  }

  let baseUrl;
  try {
    baseUrl = new URL(configuredUrl.trim());
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    showConfigurationError("La URL de config.js no es válida. Usa la dirección HTTPS de tu Worker.");
    return;
  }
  const localHosts = ["localhost", "127.0.0.1"];
  const localDevelopment = localHosts.includes(location.hostname) &&
    localHosts.includes(baseUrl.hostname) && baseUrl.protocol === "http:";
  if ((baseUrl.protocol !== "https:" && !localDevelopment) ||
      baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash || baseUrl.pathname !== "/") {
    showConfigurationError("Usa la URL HTTPS del Worker, sin rutas, credenciales, parámetros ni fragmentos.");
    return;
  }
  if (location.protocol === "file:") {
    showConfigurationError("Esta versión necesita un servidor web. Usa GitHub Pages o un servidor local; no abras index.html directamente.");
    return;
  }
  loginForm.hidden = false;

  function lockAlbum(message = "") {
    const session = activeSession;
    activeSession = null;
    if (session) {
      clearTimeout(session.timer);
      session.controller.abort();
      session.observer.disconnect();
      session.queue.length = 0;
      for (const url of session.urls.values()) URL.revokeObjectURL(url);
    }
    viewer.close();
    viewerImage.removeAttribute("src");
    viewerImage.hidden = true;
    viewerComment.textContent = "";
    viewerComment.hidden = true;
    commentsStatus.textContent = "";
    commentsStatus.hidden = true;
    grid.replaceChildren();
    albumContent.hidden = true;
    loginPanel.hidden = false;
    loginForm.reset();
    loginStatus.textContent = message;
    passwordInput.focus();
  }

  async function photoUrl(number, session) {
    if (activeSession !== session) throw new DOMException("Session closed", "AbortError");
    if (Date.now() >= session.expiresAt) {
      lockAlbum("Tu sesión ha caducado. Introduce de nuevo la contraseña.");
      throw new DOMException("Session expired", "AbortError");
    }
    if (session.urls.has(number)) return session.urls.get(number);
    if (session.pending.has(number)) return session.pending.get(number);
    const pending = (async () => {
      const response = await fetch(new URL(`photos/${number}.jpg`, baseUrl), {
        headers: { Authorization: `Bearer ${session.token}` },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(30000)]),
      });
      if (response.status === 401) {
        if (activeSession === session) lockAlbum("Tu sesión ha caducado. Introduce de nuevo la contraseña.");
        throw new DOMException("Session rejected", "AbortError");
      }
      if (!response.ok) {
        throw new Error(response.status === 404
          ? "Esta fotografía no está en el bucket."
          : "No se ha podido cargar la fotografía. Comprueba la conexión y la configuración del Worker.");
      }
      const blob = await response.blob();
      if (!blob.type.startsWith("image/")) throw new Error("El servidor no ha devuelto una imagen válida.");
      if (activeSession !== session) throw new DOMException("Session closed", "AbortError");
      const url = URL.createObjectURL(blob);
      session.urls.set(number, url);
      return url;
    })();
    session.pending.set(number, pending);
    try {
      return await pending;
    } finally {
      session.pending.delete(number);
    }
  }

  function imageError(error) {
    if (error instanceof TypeError || error.name === "TimeoutError") {
      return "No se ha podido conectar. Comprueba la conexión y la configuración del Worker.";
    }
    return error.message;
  }

  function showComment(session) {
    const comment = session.comments[currentPhoto] || "";
    viewerComment.textContent = comment;
    viewerComment.hidden = !comment;
  }

  function parseComments(csv) {
    const rows = [];
    let row = [];
    const field = /(?:"((?:[^"]|"")*)"|([^";\r\n]*))(;|\r\n|\n|\r|$)/gy;
    csv = csv.replace(/^\uFEFF/, "");
    while (true) {
      const match = field.exec(csv);
      if (!match) throw new Error("El formato de comments.csv no es válido.");
      row.push(match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'));
      if (match[3] !== ";") {
        if (row.some(value => value.trim())) rows.push(row);
        row = [];
      }
      if (match[3] === "") break;
    }
    if (rows[0]?.length !== 2 || rows[0][0] !== "day" || rows[0][1] !== "comment") {
      throw new Error("comments.csv debe tener la cabecera day;comment.");
    }
    const comments = {};
    const days = new Set();
    for (const [index, values] of rows.slice(1).entries()) {
      const [day, comment] = values;
      if (values.length !== 2 || !/^[1-9][0-9]{0,2}$/.test(day) ||
          Number(day) > photoCount || days.has(day)) {
        throw new Error(`La fila ${index + 2} de comments.csv no es válida: usa días únicos del 1 al ${photoCount}.`);
      }
      days.add(day);
      if (comment.trim()) comments[day] = comment;
    }
    return comments;
  }

  async function loadComments(session) {
    commentsStatus.textContent = "Cargando comentarios…";
    commentsStatus.hidden = false;
    try {
      const response = await fetch("./comments.csv", {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(15000)]),
      });
      if (activeSession !== session) return;
      if (!response.ok) {
        throw new Error("No se ha podido cargar comments.csv. Comprueba que esté publicado junto a la web.");
      }
      const comments = parseComments(await response.text());
      if (activeSession !== session) return;
      session.comments = comments;
      for (const [day, comment] of Object.entries(comments)) {
        const caption = document.createElement("p");
        caption.className = "photo-comment";
        caption.id = `photo-comment-${day}`;
        caption.textContent = comment;
        const item = grid.children[Number(day) - 1];
        item.firstElementChild.setAttribute("aria-describedby", caption.id);
        item.append(caption);
      }
      if (viewer.open) showComment(session);
      commentsStatus.textContent = "";
      commentsStatus.hidden = true;
    } catch (error) {
      if (activeSession === session) {
        commentsStatus.textContent = `Comentarios no disponibles. ${imageError(error)} Cierra sesión y vuelve a entrar para reintentar.`;
      }
    }
  }

  async function showPhoto(number) {
    const session = activeSession;
    if (!session) return;
    currentPhoto = number;
    showComment(session);
    document.getElementById("viewer-title").textContent = `Fotografía ${number}`;
    document.getElementById("viewer-counter").textContent = `${number} / ${photoCount}`;
    previousButton.disabled = number === 1;
    nextButton.disabled = number === photoCount;
    viewerImage.hidden = true;
    viewerImage.removeAttribute("src");
    viewerStatus.textContent = "Cargando fotografía…";
    viewerImage.alt = `Fotografía ${number} del álbum de 2021`;
    try {
      const url = await photoUrl(number, session);
      if (activeSession === session && currentPhoto === number && viewer.open) {
        viewerImage.src = url;
      }
    } catch (error) {
      if (activeSession === session && currentPhoto === number) {
        viewerStatus.textContent = imageError(error);
      }
    }
  }

  viewerImage.addEventListener("load", () => {
    viewerImage.hidden = false;
    viewerStatus.textContent = "";
  });
  viewerImage.addEventListener("error", () => {
    if (!viewerImage.hasAttribute("src")) return;
    viewerImage.hidden = true;
    viewerStatus.textContent = "No se ha podido mostrar la imagen recibida.";
  });

  async function loadThumbnail(job, session) {
    try {
      const url = await photoUrl(job.number, session);
      if (activeSession !== session) return;
      job.image.src = url;
    } catch (error) {
      if (activeSession === session) {
        job.status.textContent = `${imageError(error)} Pulsa para volver a intentarlo.`;
      }
    }
  }

  function pumpThumbnails(session) {
    while (activeSession === session && session.loading < 4 && session.queue.length) {
      const job = session.queue.shift();
      session.loading++;
      loadThumbnail(job, session).finally(() => {
        session.loading--;
        pumpThumbnails(session);
      });
    }
  }

  function buildGallery(session) {
    const jobs = new Map();
    session.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        session.observer.unobserve(entry.target);
        session.queue.push(jobs.get(entry.target));
      }
      pumpThumbnails(session);
    }, { rootMargin: "300px" });

    const fragment = document.createDocumentFragment();
    for (let number = 1; number <= photoCount; number++) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "photo-card";
      button.setAttribute("aria-label", `Ver fotografía ${number}`);
      button.setAttribute("aria-haspopup", "dialog");
      const frame = document.createElement("span");
      frame.className = "photo-frame";
      const image = document.createElement("img");
      image.alt = "";
      image.hidden = true;
      image.decoding = "async";
      image.width = 400;
      image.height = 500;
      const status = document.createElement("span");
      status.className = "photo-error";
      status.textContent = "Cargando fotografía…";
      image.addEventListener("load", () => {
        image.hidden = false;
        status.hidden = true;
      });
      image.addEventListener("error", () => {
        image.hidden = true;
        status.hidden = false;
        status.textContent = "No se ha podido mostrar la imagen recibida.";
      });
      frame.append(image, status);
      const caption = document.createElement("span");
      caption.className = "photo-caption";
      const label = document.createElement("span");
      label.textContent = `Foto ${String(number).padStart(3, "0")}`;
      const year = document.createElement("span");
      year.textContent = "2021";
      caption.append(label, year);
      button.append(frame, caption);
      button.addEventListener("click", () => {
        if (!activeSession) return;
        viewer.showModal();
        showPhoto(number);
      });
      item.append(button);
      fragment.append(item);
      jobs.set(item, { number, image, status });
      session.observer.observe(item);
    }
    grid.append(fragment);
  }

  loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    loginButton.disabled = true;
    loginStatus.textContent = "Comprobando contraseña…";
    const body = JSON.stringify({ password: passwordInput.value });
    passwordInput.value = "";
    try {
      const response = await fetch(new URL("session", baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const messages = {
          401: "Contraseña incorrecta.",
          429: "Demasiados intentos. Espera un minuto antes de volver a probar.",
          503: "El Worker no está configurado. Revisa sus secretos y bindings en Cloudflare.",
        };
        throw new Error(messages[response.status] || "No se ha podido iniciar sesión. Revisa la configuración del Worker.");
      }
      const data = await response.json();
      if (typeof data.token !== "string" || !/^[0-9]{10}\.[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/.test(data.token) ||
          !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now() ||
          data.expiresAt > Date.now() + 3660000) {
        throw new Error("El Worker ha devuelto una sesión no válida.");
      }
      const session = {
        token: data.token, expiresAt: data.expiresAt,
        controller: new AbortController(), urls: new Map(), pending: new Map(),
        queue: [], loading: 0, observer: null, timer: null, comments: {},
      };
      activeSession = session;
      buildGallery(session);
      loginPanel.hidden = true;
      albumContent.hidden = false;
      session.timer = setTimeout(() => {
        if (activeSession === session) lockAlbum("Tu sesión ha caducado. Introduce de nuevo la contraseña.");
      }, session.expiresAt - Date.now());
      loadComments(session);
      document.getElementById("logout-button").focus({ preventScroll: true });
    } catch (error) {
      loginStatus.textContent = imageError(error);
      passwordInput.focus();
    } finally {
      loginButton.disabled = false;
    }
  });

  document.getElementById("logout-button").addEventListener("click", () => lockAlbum("Has cerrado la sesión."));
  document.addEventListener("visibilitychange", () => {
    if (activeSession && Date.now() >= activeSession.expiresAt) {
      lockAlbum("Tu sesión ha caducado. Introduce de nuevo la contraseña.");
    }
  });
  document.getElementById("close-viewer").addEventListener("click", () => viewer.close());
  previousButton.addEventListener("click", () => showPhoto(currentPhoto - 1));
  nextButton.addEventListener("click", () => showPhoto(currentPhoto + 1));
  viewer.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      viewer.close();
    } else if (event.key === "ArrowLeft" && currentPhoto > 1) {
      event.preventDefault();
      showPhoto(currentPhoto - 1);
    } else if (event.key === "ArrowRight" && currentPhoto < photoCount) {
      event.preventDefault();
      showPhoto(currentPhoto + 1);
    }
  });
  viewer.addEventListener("click", event => {
    if (event.target !== viewer) return;
    const bounds = viewer.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) {
      viewer.close();
    }
  });
})();
