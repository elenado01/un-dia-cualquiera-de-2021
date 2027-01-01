# Un día cualquiera de 2021

Galería de 365 fotografías con contraseña: la web está en **GitHub Pages**,
las imágenes en **R2 privado** y un **Cloudflare Worker** verifica cada acceso.
No hace falta comprar un dominio. La web no necesita compilación.

Clonar el repositorio no da acceso a las fotos: aquí no hay imágenes, contraseñas
ni claves de sesión. El HTML y el código de la web sí son públicos.

## 1. Cerrar el acceso público a R2

Antes de publicar:

1. En el bucket de Cloudflare, abre **Settings**.
2. **Desactiva Public Development URL (`r2.dev`)**.
3. Elimina cualquier dominio público conectado al bucket y cualquier otro Worker
   o servicio que lo exponga sin autenticación.
4. Comprueba en una ventana privada que las antiguas URL de las fotos ya no funcionan.
   Si usabas un dominio con caché, purga también esa caché.
5. Conserva las fotos en la raíz del bucket, con nombres `1.jpg` a `365.jpg`.

**Una contraseña en la web no protege un bucket público.** No se puede retirar
una copia que alguien ya hubiera descargado.

## 2. Configurar y desplegar el Worker

Instala [Node.js LTS](https://nodejs.org/) para disponer de `node` y `npx`.
Los siguientes comandos se ejecutan desde la raíz de este repositorio.

Edita [worker/wrangler.toml](./worker/wrangler.toml):

- El bucket ya está configurado como `album-2021`; cámbialo solo si usas otro.
- `ALLOWED_ORIGIN` debe ser el origen de GitHub Pages, **sin la ruta del repositorio
  ni barra final**. Para este repositorio: `https://elenado01.github.io`.
- El identificador `namespace_id` del limitador debe ser único en tu cuenta si ya
  utilizas otros limitadores; no es un secreto.

```powershell
npx wrangler login
npx wrangler deploy --config .\worker\wrangler.toml
npx wrangler secret put ALBUM_PASSWORD --config .\worker\wrangler.toml
npx wrangler secret put SESSION_SECRET --config .\worker\wrangler.toml
```

Cada comando `secret put` pide el valor de forma interactiva:

- **ALBUM_PASSWORD**: contraseña no vacía, de como máximo 1024 caracteres.
  Es la que compartirás con las personas autorizadas.
- **SESSION_SECRET**: otro valor no vacío e independiente.
  No lo compartas con los visitantes.

No se exigen los mínimos de 16 y 32 caracteres. Por seguridad, sigue siendo
recomendable generar valores largos y aleatorios con un gestor de contraseñas,
especialmente para `SESSION_SECRET`.

**No escribas estos valores en Git, en `config.js`, en comandos con el secreto
como argumento ni en el chat.** Se guardan como secretos de Cloudflare.
El Worker responde con un error y no entrega fotos mientras falte su configuración.
Los bindings `PHOTOS` (R2) y `LOGIN_LIMITER` se crean mediante la configuración.

Guarda la URL HTTPS que imprime el despliegue, por ejemplo
`https://un-dia-cualquiera-de-2021.elena-d-o-2012.workers.dev`.

## 3. Conectar la web

Edita [config.js](./config.js):

```js
window.albumConfig = {
  workerBaseUrl: "https://un-dia-cualquiera-de-2021.elena-d-o-2012.workers.dev",
};
```

Esta dirección no es secreta. Conocerla **no permite descargar imágenes sin una
sesión válida**. No introduzcas la antigua URL pública de R2.

## 4. Publicar en GitHub Pages

1. En GitHub, abre **Settings → Pages** y selecciona **GitHub Actions** en **Source**.
2. Si Actions está desactivado, habilítalo en **Settings → Actions → General**.
   Deben estar permitidas las acciones oficiales de `actions`.
3. Haz commit y push de los archivos a `main`, **sin fotos ni secretos**.
4. En **Actions → Publish GitHub Pages**, espera a que el despliegue termine.
   También puedes iniciarlo mediante **Run workflow**, seleccionando `main`.
5. Abre `https://elenado01.github.io/un-dia-cualquiera-de-2021/` e introduce
   la contraseña para ver el álbum.

El workflow [.github/workflows/pages.yml](./.github/workflows/pages.yml) se ejecuta
con cada push a `main` y publica únicamente `index.html`, `styles.css`, `app.js`,
`config.js` y `comments.csv`. No publica las fotos, el código del Worker ni archivos de secretos.
No necesita Node.js en tu ordenador ni secretos de Cloudflare en GitHub Actions.
El despliegue del Worker en Cloudflare es independiente.

Los recursos usan rutas relativas y funcionan bajo la ruta del repositorio.
No abras `index.html` como archivo local: la autenticación necesita un origen HTTP(S).

## Vistas del álbum

Al abrir la web solo aparece un cuadro con **Introduce contraseña**, sobre un
fondo vacío. El contenido permanece oculto hasta que la contraseña es correcta.

- **Calendario** (vista inicial): los doce meses de 2021, con las semanas de
  lunes a domingo. Cada día abre su fotografía: el 1 de enero es la foto 1,
  el 1 de febrero la 32 y el 31 de diciembre la 365. Las fechas se calculan en
  UTC para que no cambien según la zona horaria del visitante.
- **Lista**: la cuadrícula de fotos numeradas del 001 al 365, con el día y mes
  bajo cada foto y sus comentarios.
- Ambas vistas comparten el visor, con la fecha, el comentario cuando lo haya
  y los controles anterior/siguiente. También se puede navegar con las flechas
  del teclado y cerrar el visor con Escape.
- **Cerrar sesión** vacía ambas vistas y vuelve al cuadro de contraseña.

## Comentarios de las fotos

Edita [comments.csv](./comments.csv) en el repositorio. La cabecera es `day;comment`:
el día `1` corresponde a `1.jpg`, y así hasta el `365`. Usa una fila por día;
los días sin comentario o con texto vacío no muestran ninguna leyenda.
Si un comentario contiene punto y coma, saltos de línea o comillas, encierra
el campo entre comillas dobles y duplica las comillas interiores.

La web carga este archivo después de iniciar sesión y muestra cada comentario
debajo de su foto y al ampliarla. Al cerrar sesión se retiran los comentarios.
Si el CSV no se puede cargar o no es válido, aparece un aviso y las fotos
siguen disponibles.

**Los comentarios son públicos en el repositorio y en GitHub Pages**: ocultarlos
en la pantalla de acceso no protege el CSV. No incluyas información privada.
No hace falta modificar ni desplegar el Worker para actualizar los comentarios.

## Comprobar la protección

- En una ventana privada, la web solo muestra el formulario y no pide fotos.
- Una contraseña incorrecta no abre el álbum.
- Abrir directamente `https://TU-WORKER.workers.dev/photos/1.jpg` no entrega la foto.
- Las antiguas URL públicas de R2 deben seguir bloqueadas.
- Tras iniciar sesión, se ven las fotos. **Cerrar sesión** retira las imágenes de
  la página y cancela las descargas pendientes.
- Recargar la página pide de nuevo la contraseña.

Pruebas automatizadas del Worker, sin cuenta Cloudflare ni dependencias:

```powershell
node --test .\worker\worker.test.mjs
```

Estas pruebas usan R2 y el limitador simulados; verifica también el despliegue
real con las comprobaciones anteriores.

## Desarrollo local opcional

1. Crea `worker/.dev.vars` con valores **solo de prueba** para `ALBUM_PASSWORD`,
   `SESSION_SECRET` y `ALLOWED_ORIGIN="http://localhost:8000"`. Este archivo está
   excluido de Git; ambos secretos deben tener valores no vacíos.
2. Ejecuta `npx wrangler dev --config .\worker\wrangler.toml --port 8787`.
   Usa R2 local, no las fotos reales del bucket.
3. Para añadir una imagen de prueba al R2 local:

   ```powershell
   npx wrangler r2 object put "album-2021/1.jpg" --file .\fotos\1.jpg --local --config .\worker\wrangler.toml
   ```

4. Temporalmente, configura `workerBaseUrl: "http://localhost:8787"`.
5. Sirve la web en `http://localhost:8000`, por ejemplo con
   `py -m http.server 8000 --bind 127.0.0.1` si tienes Python instalado.
6. Restaura la URL HTTPS de producción antes de publicar.

## Cómo se protegen las fotos

- La contraseña se comprueba **en el Worker**, no en JavaScript público.
- El Worker entrega una sesión aleatoria firmada con HMAC-SHA-256, válida una hora.
  Cada lectura de R2 exige una firma válida y no caducada.
- El navegador guarda la sesión solo en memoria, no en cookies ni en
  `localStorage`. Envía el token en `Authorization`, nunca en la URL.
  Esto evita depender de cookies de terceros entre GitHub Pages y Cloudflare.
- Las fotos se descargan con `fetch` autenticado y se muestran mediante URL
  `blob:` temporales. Se cargan al acercarse a la zona visible, con un máximo
  de cuatro descargas de miniaturas simultáneas.
- Las respuestas llevan `Cache-Control: private, no-store`. No añadas reglas
  de caché que se salten la autenticación.
- CORS permite el origen configurado, pero **CORS no es la protección**:
  la verificación de la sesión lo es.
- El inicio de sesión tiene un límite de cinco intentos por minuto e IP. El
  limitador de Cloudflare es aproximado y por ubicación; no impide todos los
  ataques distribuidos. Usa una contraseña realmente aleatoria y larga.
- Cerrar sesión borra el acceso en ese navegador. Un token previamente copiado
  sigue siendo válido hasta caducar; para invalidar todas las sesiones, cambia
  `ALBUM_PASSWORD` o `SESSION_SECRET` con `wrangler secret put`.
- Cualquiera que conozca la contraseña puede descargar y compartir las fotos.
  No hay cuentas individuales ni forma de impedir que un visitante autorizado
  conserve copias.
- [fotos/](./fotos/), archivos de secretos locales y cachés de desarrollo están
  excluidos mediante [.gitignore](./.gitignore). Esto no borra archivos que ya
  estuvieran en el historial de Git.

La contraseña no cifra las fotos en el navegador: controla quién puede obtenerlas
del servidor. `noindex` solo pide a los buscadores que no indexen la web, no sustituye
esta protección.
