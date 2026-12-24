<img src="assets/icon.svg" width="64" height="64" alt="">

# waxseal

Marked copies of your Spanish DNI, one per recipient. waxseal covers the parts nobody needs
(signature, support number, CAN), prints who the copy is for across the whole card, and hides
a code in the image. If a copy turns up somewhere it shouldn't, *Rastrear* reads it back and
tells you who you gave it to.

It is a zero-backend PWA with a Spanish interface. Nothing leaves the device. The page's CSP
(`connect-src 'none'`) forbids network access, and you can confirm that in DevTools.

## Privacy model

- **No network.** `connect-src 'none'` in a `<meta>` CSP and, where the host supports it, as
  a response header too. The engine worker starts from a `blob:` URL, so it inherits the page
  policy on any host. The WASM is inlined, so not even the engine is fetched. The service
  worker is the only code allowed to fetch: it precaches same-origin files and nothing else.
  Visit counts, if any, come from the host's request logs, never from the page.
- **No framing.** `frame-ancestors 'none'` where headers are available, and the app refuses
  to run inside a frame anyway.
- **Clean output.** Exports are re-encoded from canvas pixels, so no EXIF, GPS or thumbnails
  from the original photo survive.
- **Local records, encrypted.** The *registro* (optional) is an IndexedDB vault:
  PBKDF2-SHA-256 (600 000 iterations) → AES-256-GCM, with each record bound to its slot as
  additional data. It holds the secret that derives every copy's ID and, if you allow it, the
  source photos.
- **Backups stay encrypted.** "Descargar copia de seguridad" (Registro view) saves the
  registro exactly as stored: the header with its KDF parameters, the sealed passphrase check
  and the sealed identity secret, plus every sealed entry. Nothing is decrypted to make it, so
  the file is unreadable without the passphrase, and no recipient or copy ID appears in it. The
  saved DNI photo is left out. Restoring checks the passphrase and every entry before writing
  anything, then writes in one transaction: on a device with no registro the backup becomes it;
  on one with the same registro, missing entries are added; another registro is replaced only
  after a warning, because two can't be merged (each copy's ID and hidden-code layout come from
  its own registro's secret). The Registro view counts copies made since the last backup. See
  `web/src/storage/backup.ts`.
- **Wiped when locked.** Locking (by hand or after 15 minutes idle), erasing or finishing a
  copy drops every photo, preview, result and decrypted record from the tab, and terminates
  the worker together with its WASM memory.
- **Camera inside the page.** On phones, "Hacer foto" shows the camera in the page instead of
  handing off to the camera app, which sends the browser to the background where Android may
  kill it. `Permissions-Policy` allows the camera for this origin only; the stream is drawn to
  a canvas on capture and stopped when the view closes or the page is hidden. With multiple
  rear cameras the main lens is chosen (the ultra-wide often can't focus on a card up close),
  and a camera picked by hand is remembered in `localStorage` until "Borrar todo". If there
  is no permission or no camera API, the camera app and the gallery are offered instead.
- **Survives a reload, briefly.** Phones kill background tabs to free memory, for example
  while the camera app is open. So while photos are loaded, an encrypted draft
  (AES-256-GCM, photos plus framing and settings) is kept in IndexedDB. Its key is random and
  lives in `sessionStorage`: only this tab can read it, across reloads but not after the tab
  is closed. The draft is deleted on finishing, locking or erasing, and any draft older than
  30 minutes is deleted at the next start. See `web/src/storage/draft.ts`.

## Layout

```
Cargo.toml, rust-toolchain.toml   workspace, size-tuned release profile, pinned toolchain
crates/waxseal-core/              Rust → WASM engine (RGBA in, RGBA out; no image codecs)
  src/lib.rs                      pipeline + wasm-bindgen API
  src/ident.rs                    HMAC-SHA256 → short ID, seed, payload, layout key
  src/geometry.rs                 seeded non-periodic text field + wavy micro-lines
  src/font.rs                     single-stroke vector font (no TTF in the binary)
  src/raster.rs                   AA thick-line coverage masks, box blur
  src/filters.rs                  grayscale/normalize, redaction, non-uniform blend, grain
  src/hash.rs                     exact box resampler, dHash, pHash
  src/stego.rs                    invisible 64-bit DCT payload (embed / extract)
  tests/pipeline.rs               JPEG + resize leak path, keyed layout, malformed input
  tests/memory.rs                 peak heap budget of the pipeline (counting allocator)
  tests/stego_bench.rs            robustness benchmark on real cards (ignored by default)
scripts/build-wasm.sh             cargo → wasm-bindgen (→ wasm-opt if installed)
scripts/hash-dist.sh              SHA-256 of every built file, to check a deploy
.github/workflows/deploy.yml      test, build, browser tests, deploy (live or preview), verify
playwright.config.ts, e2e/        browser tests (desktop and phone profiles, fake camera)
vite.config.ts                    WASM-as-base64 plugin, dev CSP relax, SW precache list,
                                  _headers served by `vite preview` for the tests
web/
  index.html                      strict CSP meta, app shell
  sw-template.js                  cache-first offline service worker
  public/_headers                 response headers (CSP, frame-ancestors, …)
  src/main.ts                     boot, navigation, frame check, SW registration
  src/presets.ts                  per-model DNI cover and anchor rectangles
  src/verify.ts                   ranking and the honest verdict for Rastrear
  src/assets/                     official DNI 4.0 specimen (see "Sample card")
  src/engine/worker.ts            decode → frame → WASM → EXIF-free JPEG; analysis
  src/engine/pdf.ts               PDF export (card size or A4); JPEG extraction for Rastrear
  src/engine/client.ts            typed promise RPC to the inlined worker
  src/storage/                    crypto, IndexedDB wrapper, vault, reload draft
  src/ui/                         Nueva copia, Registro, Rastrear, onboarding, vault dialogs
```

## Build

```sh
# Rust 1.95.0 with the wasm32 target and clippy is installed from rust-toolchain.toml.
cargo install wasm-bindgen-cli --version 0.2.130 --locked   # must match the crate pin
npm install
npm run dev        # builds WASM, then Vite dev server (CSP relaxed for HMR)
npm run build      # WASM → typecheck → dist/
npm test           # Rust unit + integration tests
npm run test:e2e   # WASM → test-mode bundle → Playwright (first: npx playwright install chromium)
```

The browser tests run the production bundle built with `--mode test` into `dist-test/`: the
same code, CSP and headers (`web/public/_headers`), plus a `window.__waxseal` hook to read engine memory and inject failures.
They cover, on a desktop and a touch-phone profile:

- both sides: adding the back keeps the front; replacing or switching sides keeps both;
- camera (phone profile, Chromium's fake camera with three devices): both sides taken in the
  page with no file picker and no page hide, front saved and engine empty while the back is
  taken, retake, close and Escape, tracks stopped on close and when the page is hidden, no
  permission or no camera API falls back to the camera app or gallery, the picked camera is
  remembered; lens ranking for Android, iOS and Spanish labels;
- reloads: a tab killed while the camera is open gets its photos, framing, step and settings
  back; other tabs don't; finishing, locking and the 30-minute expiry delete the draft;
- memory: two 48 MP photos through previews and exports stay within budget (sources at most
  3200 px, WASM heap at most 48 MiB), the engine holds no photos while the picker is open,
  and out-of-memory errors restart the engine and retry, or explain themselves;
- the whole loop: records on, copies for two recipients, the leaked PDF traced to the right one;
- the registro choice: a locked registro is flagged on step 1 and at "Crear copia"
  ("Desbloquear y crear" records, "Crear sin anotar" doesn't), and the result says which;
- backups: the file holds no readable recipient or ID; a second browser profile restores it
  and traces a PDF made on the first; the same registro merges, another is replaced only after
  a warning; non-backup files are refused and a tampered entry is skipped.

Optional: [binaryen](https://github.com/WebAssembly/binaryen) `wasm-opt` on the `PATH`
shrinks the engine from ~133 KB to ~123 KB (~54 KB gzipped). CI uses `version_134.a`.

The whole app is one ~680 KB script (~280 KB gzipped), mostly the inlined worker: WASM as
base64 plus pdf-lib. The sample card adds two JPEGs (~256 KB). The service worker precaches
everything, so the app works offline after the first visit.

## Deploy

`dist/` is plain static files and runs from any HTTPS host. The workflow in
`.github/workflows/deploy.yml` deploys to Cloudflare Pages, which applies `_headers`:

1. Don't create anything in Cloudflare: the first deploy creates the Pages project. Don't
   connect the repo through Cloudflare's Git integration either; its build image can't
   provide the pinned toolchain, so CI builds and uploads.
2. Add repository secrets `CLOUDFLARE_API_TOKEN` (permission "Cloudflare Pages: Edit", this
   account only) and `CLOUDFLARE_ACCOUNT_ID`.
3. Optionally set repository variables `CF_PAGES_PROJECT` (default `waxseal`) and `SITE_URL`
   (a custom domain). Without `SITE_URL`, the workflow uses the `pages.dev` address Cloudflare
   assigned, which gets a suffix if another account already took the name.
4. Create an environment named `production`. Add required reviewers to it if a deploy should
   wait for approval.

Every push and pull request runs `cargo fmt --check`, clippy with `-D warnings`, the tests and
the build. Pushes to `main` also deploy. The deploy job then fetches the deployed site and fails
unless the CSP and `nosniff` headers are present, `sw.js` is served `no-cache`, and **every
file matches the hash of the build it just uploaded**. Anything that rewrites responses
(Web Analytics, Email Obfuscation, Rocket Loader, Bot Fight Mode's JavaScript detections)
fails the check with a message naming it; it would add third-party scripts the CSP blocks.

**Custom domain.** Add the domain to Cloudflare (or register it there), then in the Pages
project → Custom domains add it, and set the repository variable `SITE_URL` to it
(`gh variable set SITE_URL --body https://example.com`). Keep the `pages.dev` address serving
too, without a redirect: an installed PWA belongs to the origin it was installed from, with its
registro, and browsers refuse a service worker update that redirects to another origin, so a
redirect would leave those installs on their old version for good. The deploy job verifies both
addresses and fails if either redirects. Traffic numbers come from the zone's own analytics
(domain → Analytics & Logs), computed from Cloudflare's request logs: no script in the page,
and nothing the page sends. They cover the custom domain only, and since the app opens from its
offline cache, they mostly count first visits plus daily update checks of `sw.js`.

**Previews.** Push to a branch named `staging` (or use "Run workflow" on any branch) to
deploy a preview to `https://<branch>.<project>.pages.dev` instead of the live site: same
project, same headers and checks, not indexed by search engines. The run's summary shows the
address. Previews on `pages.dev` are public to anyone with the link; put them behind
Cloudflare Access (project → Settings → General → Access policy) to restrict them.

**Checking a deploy yourself.** Each run's summary lists the SHA-256 of every file, and the
build is kept as an artifact for 90 days. Compare the live site with:

```sh
scripts/hash-dist.sh dist        # on a local build, or a downloaded artifact
curl -s https://<site>/sw.js | shasum -a 256
```

All third-party code in CI is pinned (actions by commit SHA, wasm-bindgen and binaryen by
version and SHA-256, wrangler by version). A byte-identical local rebuild is not guaranteed
yet: Rust embeds build paths in the `.wasm`, so compare against the CI artifact.

## How it works

**Pipeline** (in place on the RGBA buffer, all randomness from the per-copy seed):
grayscale + contrast stretch → opaque covers → text field + micro-line masks → non-uniform
blend → mask-correlated grain → invisible payload → pHash/dHash of the final pixels.

**Why the visible mark is hard to remove:**
- The opacity is never flat. It is `mask × fbm noise × two oblique sinusoids`, the ink tone
  follows local luminance, and in colour mode each channel is modulated separately. Undoing
  the blend needs a per-pixel, per-channel alpha that can't be recovered from the output.
- Nothing repeats. Every line of text has its own angle, scale, tracking, offset and baseline
  curve, and every glyph its own rotation and jitter (the stroke font exists for this), so
  there is no template to learn and subtract.
- Wavy hairlines built from incommensurate sine sums cross the photo, the fields and the MRZ.
- Grain gathers around the strokes, so inpainting leaves a seam.

**Identity.** `HMAC-SHA256(vault secret, "waxseal/v1" ‖ recipient ‖ timestamp)`. Bytes 0–7
are the hidden payload, whose top 40 bits *are* the printed copy ID (Crockford base32,
`XXXX-XXXX`). Bytes 8–15 seed the geometry. Nobody can predict or forge an ID without the
secret.

**Hidden code.** The image is viewed at a fixed 256×160 resolution; each 8×8 block carries
one bit in the sign of `D[2][3] − D[3][2]`, every bit is repeated in 10 blocks, and the
decoder takes a vote clipped per block at the embedding strength. Which blocks carry which
bit comes from a **layout key derived from the vault secret** (`"waxseal/layout/v1"`), so
without the vault nobody can find the bits to strip them or to move another copy's code onto
this one. Copies made without a vault use the public legacy layout, since there is no record
to protect. Benchmarked on a real DNI: 0 failed reads in 24 after shrinking to 35 % and JPEG
quality 60. It does **not** survive cropping, rotation or photographing a screen.

**Rastrear.** Accepts an image or the PDF as received (its embedded JPEGs are extracted and
analysed one by one). With the vault unlocked it tries the vault's layout and the legacy one.
The verdict says only what the evidence supports:

| verdict | when |
|---|---|
| *Es la copia que hiciste para …* | hidden code within 6 bits of a recorded copy |
| *Probablemente / Podría ser …* | no code, a visual match, and no other recorded copy of that card |
| *Es una copia de tu DNI, pero no se puede saber de cuál* | no code and several copies of the same card fit; lists them |
| *Desbloquea el registro…* | locked, no code readable without the vault |
| *Sin coincidencias* | nothing fits |

Visual hashes identify the card, not the recipient: copies made from the same photo differ
only by a thin semi-transparent mark, so without the hidden code they can't be told apart.

## DNI models

| model | issued | covered by default | notes |
|---|---|---|---|
| DNI 4.0 | 2021– | signature, support number (field, laser window, MRZ), CAN | measured on the official specimen |
| DNI 3.0 | 2015–2021 | same | measured on the official specimen |
| DNIe | 2006–2015 | same | approximate; the app says so |

Address, birthplace, parents' names and the whole MRZ can be covered with one tap; any other
area can be covered by hand. Positions assume the card is framed edge to edge in step 1.

## Sample card

*Probar con un DNI de ejemplo* and the onboarding demo use the official DNI 4.0 specimen
(Carmen Española Española, 99999999R, marked ESPECIMEN). The images are the Government of
Spain's, published on Wikimedia Commons as public domain ("Spanish ID card (front side)" and
"(back side)"), cropped to the card edge and upscaled from 473 px wide.

## Limits

- The hidden code is lost to cropping, rotation, perspective and screen photos. Rastrear then
  falls back to visual hashes, which can name the card but not always the copy. The printed
  copy ID is the backstop.
- *Suave* strength keeps the mark subtle at the cost of robustness: its hidden code often
  doesn't survive a screenshot plus recompression.
- Rastrear analyses the image as given: no manual framing or search over crop and rotation.
- Photos are kept at most 3200 px on the long side. That is a full 2000 px export when the
  card fills 60 % of the photo, less when it is smaller in the frame. Decoding still happens
  at full resolution first, so a very large photo briefly needs a lot of memory.
- The in-page camera captures a video frame (up to 4K, as the browser allows), not a full
  sensor still: a bit softer than the camera app, which stays one tap away. Lens choice relies
  on the labels the browser reports; "Cambiar de cámara" covers phones that label oddly.
- HEIC decoding depends on the browser (Safari yes, Chrome no).
- Canvas anti-fingerprinting (e.g. Firefox `resistFingerprinting`) can perturb pixel reads.
- The watermark font has no `ß`; it prints as `S`.
