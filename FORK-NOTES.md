# Notas del fork — diegoesolorzano/orca

Fork **permanente** de [stablyai/orca](https://github.com/stablyai/orca): base para desarrollo
de producto propio encima de Orca (licencia MIT, atribucion requerida). No es un fork temporal —
sobrevive al merge del PR #4626.

> Este archivo vive SOLO en la rama `personal/build`. Nunca debe llegar a una rama de PR.

## Estrategia de fork de producto

- **Upstream-first:** todo parche que upstream pueda aceptar (fixes, mejoras genericas) va por
  PR upstream — cada merge alla es mantenimiento que nos quitamos. El fork guarda SOLO la
  diferenciacion de producto que upstream no aceptaria.
- **Parches pequenos y modulares:** cada feature propia en su rama `feat/*`, mergeada a
  `personal/build`. Minimiza superficie de conflicto en cada sync con upstream.
- **Docs de producto:** en `docs-fork/` (separado de `docs/` upstream para evitar conflictos).

## Por que existe este fork

`git worktree add` falla en repos con git-crypt: las keys viven en el git dir del repo
principal (`.git/git-crypt/`), pero el worktree nuevo tiene su propio git dir sin keys,
y el smudge filter aborta durante el checkout del add. Orca creaba worktrees con
`git worktree add` directo, asi que en repos encriptados (ej. nodo-ia, multi-key
`default` + `agente`) la creacion nunca completaba. Un setup script post-create no
puede arreglarlo porque el fallo ocurre ANTES de que corra.

## El fix

`src/main/git/worktrees/creation/worktree-add.ts` llama a `planGitCryptWorktreeAdd` y
`finishGitCryptWorktreeCheckout` de `worktree-git-crypt-keys.ts` (mismo directorio), espejo del
patron ya existente en `addSparseWorktree`:

1. Detecta `git-crypt/` en el git dir del repo (probe de filesystem, layouts normal y bare)
2. Si existe → `git worktree add --no-checkout`
3. Copia `.git/git-crypt/` completo (todas las keys) al git dir del worktree
4. `git checkout <branch>` en el worktree
5. Si el checkout diferido falla → rollback (worktree remove + branch -D)

Tests: `src/main/git/worktrees/creation/worktree-git-crypt.test.ts` (6 casos).
Limitacion conocida: solo path local; el relay SSH (`src/relay/git-handler-worktree-ops.ts`)
quedo sin cambios porque solo dispone de un ejecutor `git` (sin file ops remotas).

## Parche de producto: aviso de repos anidados al crear worktree

`src/main/git/nested-repo-warning.ts` (`detectUntrackedNestedRepos`) escanea con
`createLocalNestedRepoScanFilesystem` (exportado por el fork desde
`project-groups/nested-repo-discovery.ts`) y devuelve `nestedRepos` en `CreateWorktreeResult`.
El scan arranca al inicio de `performLocalWorktreeCreate` en
`src/main/workspaces/creation/local/create-local-worktree.ts` (flujo IPC de escritorio) y se
agrega al resultado de `buildLocalCreateResult`. El renderer lo muestra con
`store/slices/worktrees/create/nested-repos-toast.ts` (llamado en `create-worktree.ts`).
Limitación: el twin del runtime (`runtime/workspaces/creation/runtime-local-worktree-create.ts`)
no lleva el aviso.

## Parche de producto: agentes `minimax` / `zai` (y wrapper `kimi`)

Reconocimiento en Orca de "agentes" que en realidad son **Claude Code apuntando a
otro backend** vía wrappers en `~/.local/bin`:

- `kimi` → `exec -a kimi claude` (backend api.kimi.com)
- `minimax` → `exec -a minimax claude` (backend api.minimax.io, modelo MiniMax-M3)
- `zai` → `exec -a zai claude` (backend api.z.ai, modelo GLM)

Clave: Orca reconoce el agente por el **nombre del proceso en foreground**
(`getForegroundProcess` → `recognizeAgentProcess`). `exec -a <nombre>` fija `argv[0]`,
así el proceso se llama `kimi`/`minimax`/`zai` en vez de `claude` y Orca los distingue.

- `kimi` ya existe en el catálogo upstream (`TUI_AGENT_CONFIG.kimi`) — no requirió código.
- `minimax` y `zai` son parche del fork. Para agregar OTRO wrapper igual, replica el
  patrón en estos archivos (el typecheck caza los `Record<TuiAgent>` exhaustivos que falten):
  `src/shared/types.ts` (union `TuiAgent`), `src/shared/tui-agent-config.ts`
  (`promptInjectionMode:'argv'` + `--prefill`, porque por debajo ES Claude Code),
  `src/shared/agent-kind.ts`, `src/shared/telemetry-events.ts` (`AGENT_KIND_VALUES`),
  `src/shared/tui-agent-selection.ts`, `src/renderer/src/lib/agent-catalog.tsx`,
  `src/renderer/src/lib/agent-status.ts` (record de iconos),
  `src/shared/tui-agent-display-names.ts`, y `src/shared/skills-cli-agent-keys.ts`
  (`Record<TuiAgent, string|null>`; para los wrappers va **`null`**: cada uno apunta
  `CLAUDE_CONFIG_DIR` a su propio dir, así que el target `claude-code` escribiría las
  skills donde nunca las leen).
- El ícono NO se empaqueta: `agent-catalog.tsx` declara `faviconDomain` (ej. `z.ai`) y
  Orca arma `https://www.google.com/s2/favicons?domain=<dominio>` — el logo lo sirve el
  sitio del proveedor. Requiere red; sin ella cae al placeholder.
- **Ojo con los `switch` sin `default`:** el fork agrega la acción `redrawActivePane`
  (Mod+Alt+L) a `TerminalShortcutAction`. Archivos nuevos de upstream que hacen switch
  exhaustivo sobre esa unión SIN `default` (hoy
  `components/dashboard-popout/preview-terminal-key-handler.ts`) rompen el typecheck
  hasta clasificar la acción del fork. El typecheck lo caza; no es opcional.
- NO se tocó el subsistema de rate-limits/cuotas (fetcher propio de cada proveedor):
  MiniMax no expone esa API, así que no aparece en el panel de uso del status bar.
- Genera conflicto menor de merge en `types.ts`/`tui-agent-config.ts` al traer upstream;
  reaplicar la entrada `minimax`.

### Para que aparezcan en el panel de Actividad/agentes (hooks)

El ícono del tab (reconocimiento por proceso) es INDEPENDIENTE del panel de
Actividad. El panel se alimenta de `agentStatusByPaneKey`, que para una sesión
lanzada a mano se llena SOLO cuando el hook de Claude de Orca hace POST al
servidor loopback. Orca instala ese hook únicamente en `~/.claude/settings.json`
(`src/main/claude/hook-settings.ts` — hardcoded, ignora `CLAUDE_CONFIG_DIR`).

Los wrappers exportan `CLAUDE_CONFIG_DIR=~/.claude-<provider>`, así que el Claude
que arrancan lee OTRO `settings.json` sin el hook → nunca postea → la sesión no
aparece en Actividad (aunque el ícono del tab sí salga). El hook es env-driven
(`ORCA_PANE_KEY` / `ORCA_AGENT_HOOK_PORT` / `ORCA_AGENT_HOOK_TOKEN`, ya inyectadas
en toda terminal de Orca), así que basta con REPLICAR sus entradas en el
`settings.json` de cada provider dir.

- Script: `scripts/fork-sync-provider-hooks.sh` — copia (idempotente,
  drift-proof) solo los hooks de Orca de `~/.claude/settings.json` a
  `~/.claude-{zai,kimi,minimax}/settings.json`, preservando los settings propios
  de cada provider. Correr tras cada update de Orca (por si cambia el set de
  hooks) y reiniciar las sesiones de wrapper para que lo tomen.
- El hook postea `agentType: 'claude'` (siempre). El fork luego lo re-etiqueta al
  wrapper real (`zai`/`kimi`/`minimax`) al agrupar por Agente vía
  `effectiveActivityAgentType` + `paneForegroundAgentByPaneKey` (ver el parche del
  panel de Actividad más abajo). Los dos arreglos se complementan: el hook lo hace
  APARECER; el override lo muestra con su nombre real.
- Limitación: solo panes locales. El foreground read (que da el nombre real) no
  corre sobre SSH, así que un wrapper remoto agruparía como Claude.

## Parche de producto: panel de Actividad (agrupar, selector, renombrar)

Tres ajustes en `src/renderer/src/components/activity/ActivityPrototypePage.tsx`:

1. **Wrappers propios (kimi/minimax/zai) aparecen en "group by Agent".** El panel
   agrupaba por `entry.agentType`, que viene del hook de Claude Code — y como los
   wrappers SON `claude` por debajo, el hook reporta `agentType: 'claude'` y todos
   caían en el mismo grupo "Claude". Fix: `effectiveActivityAgentType()` prefiere la
   identidad del proceso en foreground (`paneForegroundAgentByPaneKey`, que sí
   reconoce `zai`/`kimi`/`minimax` por `exec -a <nombre>`) cuando el hook solo conoce
   el `claude` genérico. `buildActivityEvents` recibe ese map y lo aplica en los tres
   sitios de `agentType` (live, migration-unsupported, retained).
   - Limitación: el foreground read es solo para panes LOCALES (`isTrackablePtyId`
     excluye SSH), así que un wrapper sobre SSH sigue agrupando como Claude.
   - Tests: `ActivityPrototypePage.test.ts` ("groups a Claude Code wrapper under its
     foreground process identity").
2. **El selector Status/Project/Worktree/Agent persiste.** Era `useState('status')`
   puro → se reseteaba al desmontar/montar el panel. Ahora se guarda en `localStorage`
   (`orca.activity.groupBy`) vía `readPersistedActivityGroupBy`/`writePersistedActivityGroupBy`.
3. **Renombrar la sesión desde la fila.** Doble clic en la línea del _task title_ de
   una fila (`ThreadRow`) abre un input inline; Enter confirma vía
   `setTabCustomTitle(tab.id, …, { recordInteraction: true })`, Escape cancela. Reusa
   el mismo `customTitle` que ya gana en `paneTitleForEntry` (y en el tab bar).
   Copia i18n: `fork.activity.renameSession`.
   - **`ThreadRow` es de upstream y lo rediseñan seguido** (en 1.4.176 pasó a
     workspaceTitle como línea principal + taskTitle secundaria + `ActivityProjectLabel`).
     Estrategia de merge: **tomar el `ThreadRow` de upstream completo** y reaplicar
     encima solo los hooks de rename y el bloque del taskTitle. No intentar conservar
     el layout viejo del fork.
   - Upstream renderiza la línea de taskTitle solo si difiere del workspaceTitle; el
     fork la renderiza también mientras `isRenaming`, si no el rename desaparecería
     justo en las filas donde coinciden.

### Prerrequisito: los wrappers deben emitir hooks

El ícono del tab (reconocimiento por proceso) es INDEPENDIENTE de aparecer en el panel.
Ver la sección de agentes: sin `scripts/fork-sync-provider-hooks.sh` los wrappers NO
aparecen en Actividad aunque el agrupado por Agente esté bien resuelto.

## Parche de producto: sidebar — sin branch duplicado en título y subtítulo

En `src/renderer/src/components/sidebar/WorktreeCard.tsx`, sin título custom el
`displayName` se auto-siembra al branch, así que la tarjeta mostraba el branch
como TÍTULO y otra vez como SUBTÍTULO (identity) — redundante. Upstream lo hace a
propósito (test `WorktreeCard.compact-hover` esperaba 3× el branch).

- Fix: `branchMatchesVisibleTitle` (título visible === branch) apaga el subtítulo
  del branch. Un booleano único `showIdentitySubtitleInNewCard` alimenta tanto el
  render como `hasDetailedMetaRowContent` (si no, quedaba una meta-row vacía).
  También se filtra el path legacy `showBranch`.
- NO se afectan: títulos custom, títulos de PR/Linear/issue, ni el detached HEAD
  (`Detached HEAD @ <sha>`), porque todos difieren del branch — ahí el subtítulo
  sigue aportando.
- El título YA es renombrable (doble clic en la tarjeta, o el atajo
  `workspace.rename`) → se guarda en `worktree.displayName` vía `updateWorktreeMeta`.
- Conflicto de merge probable con upstream: se ajustaron 3 aserciones de tests
  upstream que fijaban la conducta redundante (`WorktreeCard.compact-hover` 3→2,
  y dos en `WorktreeCard.quick-actions` con títulos custom para desacoplarlos del
  caso de deduplicación). Al traer upstream, reaplicar la conducta del fork.

## Parche de producto: confirmación al salir (Cmd+Q)

Upstream salta a propósito el diálogo de cierre en Cmd+Q (`isQuitting`) — solo confirma
al cerrar la ventana con la X y únicamente si hay procesos locales corriendo. El fork hace
que **Cmd+Q siempre pida confirmación**, con **cancelación segura**.

- Flujo: `app before-quit` → `window 'close'` (preventDefault) → IPC `window:close-requested`
  `{isQuitting}` → el renderer muestra el diálogo → `window:confirm-close` (cerrar) o
  `window:close-cancelled` (cancelar; canal de upstream desde 2026-11).
- Cancelación segura: desde el merge 2026-12-10 la da **upstream** (#60508, #61253):
  `fenceDesktopCore` en `before-quit` solo hace pasos reversibles y keep-awake/cloud se apagan
  en `will-quit`. `main-process-quit.ts` es 100% upstream; el fork ya no lo parchea.
  - **Al mergear upstream:** si vuelve a aparecer teardown irreversible en `before-quit`,
    moverlo a `will-quit` (cancelar Cmd+Q debe dejar Orca 100% funcional).
- Archivos: `use-terminal-editor-close-foundation.ts` (`proceedToNativeWindowClose` abre el
  diálogo con kind `'quit'` aunque no haya nada corriendo; la decisión vive en
  `terminal/workspace-files/fork-quit-confirm.ts`), `TerminalWorkspaceDialogs.tsx`
  (textos "Quit Orca?"). El test de upstream `use-terminal-window-close-unsaved-files.test.ts`
  mockea `fork-quit-confirm` para fijar el quit silencioso de upstream; el prompt del fork
  lo cubre `use-terminal-editor-close-foundation.window-close.test.tsx`.
  Desde el merge 2026-11-11 el fork ya NO tiene `abortWindowClose` ni `window:quit-aborted`:
  usa el `cancelWindowClose` de upstream.
- Desde 1.4.176 el fork ADOPTA `confirmNativeWindowClose` de upstream (dispara un
  `beforeunload` cancelable y aborta si un guard lo veta) y solo conserva su
  `proceedToNativeWindowClose` propio, que abre el diálogo siempre que
  `isQuitting || hasRunningProcesses`. No volver a despachar el `beforeunload`
  no-cancelable que tenía el fork antes: se pierde el veto de los guards.

## Parche de producto: time tracking humano (`src/main/time-tracker/`)

Feature propia del fork: reporta actividad humana (foco/idle por worktree) a un
servicio local de time tracking, para distinguir en su Timeline las sesiones de Orca
de las de VS Code (`sourceName: 'orca'`).

- Wiring: `wireTimeTracker(store)` en `src/main/index.ts`, **fuera** de
  `registerCoreHandlers` a propósito (esa función está once-guarded y con firma muy
  ancha; pasarle el tracker maximizaría los conflictos de merge).
- Flujo: el renderer (`hooks/useTimeTrackerActivity.ts`) manda pings por
  `ipcMain.on('timeTracker:activity')` (fire-and-forget, `.on` no `.handle`) →
  `buildCtx` resuelve repo/worktree/branch → `client.ts` postea al servicio.
- Servicio: `http://localhost:47321` por defecto; configurable con
  `TIME_TRACKER_BASE_URL` / `TIME_TRACKER_SERVICE_PATH` /
  `TIME_TRACKER_IDLE_MS` / `TIME_TRACKER_BLUR_GRACE_MS` / `TIME_TRACKER_HEARTBEAT_MS`.
  `service-spawn.ts` hace health-check y, si está caído, lo levanta detached.
- Si el servicio no está corriendo, TODO es un no-op silencioso: `client.ts` nunca
  rechaza. Nunca debe bloquear ni romper Orca.
- **Invariante (crash real, no teórico):** `client.ts` usa `fetch` global (undici) y solo
  lee `res.ok`. Un response body sin consumir puede **tumbar el proceso entero**
  (orca#8695), así que cada llamada hace `await cancelUnreadResponseBody(res)` antes de
  leer `res.ok`. Upstream borró el guard `global-fetch-call-site-audit.test.ts` (#25791):
  ya no hay test que lo vigile, así que revisar a mano al tocar una llamada a `fetch` aquí.
- Copias i18n nuevas usan claves `fork.terminal.quitConfirm.*` con fallback en inglés
  (`translate` cae al fallback si la clave no existe; no rompe el pipeline i18n).

## Estado upstream

- Issue original: stablyai/orca#4566 (de otro usuario, mismo problema)
- Nuestro PR: **stablyai/orca#4626** (`Fixes #4566`) — sigue **OPEN** al 2026-08-07.
- **Novedad (2026-07-20):** el maintainer `brennanb2025` tomó la rama, la rebaseó sobre
  `main` y endureció la implementación: comparte el estado git-crypt del repo (con copia
  no-clobber cuando no hay symlinks), resuelve layouts linked/separate/bare, **cubre la
  ruta del relay SSH** (que era limitación conocida nuestra) y hace rollback tanto del
  setup como del checkout. O sea: está en manos de ellos, no nuestras — no tocar la rama.
  - CodeRabbit dejó 2 warnings abiertos: que el PR no implementa el "pre-create hook"
    que pedía el issue #4566, y que el alcance creció al relay SSH. Si piden acción,
    es ahí.
- **Verificado el 2026-09-22 (merge a 1.4.197):** PR #4626 sigue **OPEN**; upstream/main
  NO tiene git-crypt en `src/` (`worktree-add.ts` no lo maneja). El fork DEBE seguir
  cargando el parche. No asumir que ya se mergeó solo porque el PR lleva meses abierto —
  verificar con `git grep -l "git-crypt" upstream/main -- src/`.
- Nota: la idea de "volver al Orca oficial y abandonar este build" quedó derogada — el
  fork es base de producto permanente (ver "Estrategia de fork de producto").

## Ramas

| Rama                            | Proposito                                                 | Regla                                                           |
| ------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------- |
| `fix/git-crypt-worktree-create` | Rama del PR upstream                                      | NO tocar salvo feedback de maintainers; sin archivos personales |
| `personal/build`                | Build local (fix + estas notas + futuros parches propios) | Aqui se compila; aqui se integran updates de upstream           |
| `main`                          | Espejo de upstream/main                                   | Solo fast-forward desde upstream                                |

Remotes: `origin` = diegoesolorzano/orca · `upstream` = stablyai/orca

## Build e instalacion (macOS arm64)

```bash
pnpm install
# build: ver la receta arm64 en "Flujo de actualizacion" (build:mac falla en Apple Silicon)
./scripts/fork-swap-app.sh                             # swap del .app en /Applications
```

`scripts/fork-swap-app.sh` (fork-only, portatil: resuelve el repo relativo a si
mismo) hace el swap con validaciones: falla si no existe el build ANTES de borrar
el .app instalado, imprime la version, y avisa si el build no lleva la firma
`Orca Fork Local Signing` (evita re-pedir permisos). Equivale al swap manual:

```bash
osascript -e 'quit app "Orca"' ; sleep 2
rm -rf /Applications/Orca.app   # (el build anterior del fork; el oficial 1.4.30 esta respaldado)
cp -R dist/mac-arm64/Orca.app /Applications/Orca.app
xattr -dr com.apple.quarantine /Applications/Orca.app
open -a Orca
```

- Backup del oficial 1.4.30: `dist/Orca-1.4.30-official-backup.app`
- Los datos de Orca (repos, worktrees, settings, accounts) viven en
  `~/Library/Application Support/orca/` y `~/.orca/` — sobreviven cualquier swap del .app.

## Consideraciones del build propio

- **Firma local estable (TCC no re-pide permisos en cada rebuild).** El build dev
  se firmaba ad-hoc (`identityName=-`), y macOS liga los permisos de privacidad
  (Accesibilidad, pantalla, micrófono, automatización) al cdhash de la firma —
  que cambia en cada compilación, por eso re-preguntaba. Solución: firmar cada
  build con un certificado autofirmado **estable** de code-signing.
  - Certificado (creado una vez, vive en el llavero `login`):
    `Orca Fork Local Signing` (autofirmado, EKU Code Signing, 10 años, trust de
    usuario via `security add-trusted-cert -p codeSign`). NO requiere Apple
    Developer ni notarización.
  - Recrearlo si se pierde: `openssl req -x509` con EKU codeSigning →
    `openssl pkcs12 -export` → `security import -T /usr/bin/codesign` →
    `security add-trusted-cert -r trustRoot -p codeSign -k login.keychain`.
  - El build lo usa vía `config/electron-builder.config.cjs` →
    `identity: isMacRelease ? undefined : 'Orca Fork Local Signing'`. Compilar con
    `CSC_IDENTITY_AUTO_DISCOVERY=false` para que no busque un Developer ID.
  - Tras cambiar a la firma estable, hay que conceder los permisos UNA vez más
    (la firma nueva ≠ la ad-hoc anterior); a partir de ahí persisten entre swaps.
  - La primera firma puede abrir un diálogo del llavero ("codesign quiere usar la
    clave") → elegir **Permitir siempre**.

- **Auto-updater: neutralizado funcionalmente (parche del fork).** El build SI
  recibe el feed oficial y muestra "Update Available" — se conserva a proposito
  como NOTIFICACION de releases upstream — pero NO descarga ni instala. Flag
  unica: `src/shared/fork-build.ts` → `FORK_SELF_UPDATE_DISABLED`. Capas:
  - `src/main/updater/lifecycle/updater-setup.ts`: el flag entra como primer término de
    `quitTimeInstall.setSupported(!FORK_SELF_UPDATE_DISABLED && …)`: nada se instala al
    salir. Al mergear, upstream reescribe esa línea seguido; reaplicar el término, no
    restaurar la asignación vieja del fork.
  - `src/main/updater/lifecycle/updater-ipc-handlers.ts`: IPC `updater:download` y
    `updater:quitAndInstall` no-opean en modo fork (limite de entrada; la logica
    core del updater queda intacta para sus tests).
  - UI: `maintenance/update-card/UpdateCard.tsx` (`handleUpdate` no-op y early-return a
    `ForkUpdateAvailableCard.tsx`, archivo propio) y
    `GeneralUpdateSettingsSection.tsx` (oculta "Install Update"/"Restart to
    Update", texto fork-aware).
  - **`ForkUpdateAvailableCard` es un componente APARTE, a propósito.** Antes el fork
    reescribía `SimpleCardContent` in situ, pero esa es la tarjeta de instalación de
    upstream (botón "Update", copy "is ready") — chocaba en cada merge y rompía su
    contrato de props. Hoy `SimpleCardContent` queda idéntico a upstream y el fork
    hace early-return a su propia tarjeta (solo notifica, sin botón de install).
    No volver a mezclarlas.
  - Los builds locales (`status.source === 'local'`) no llevan link de release notes:
    su versión no existe en GitHub. La tarjeta del fork respeta `isLocalBuild`.
  - Tests de upstream que asumen descarga (`updater.test.ts`,
    `updater.headless-serve-install.test.ts`, `UpdateCard.error-card.test.tsx`) están
    hechos fork-aware con `FORK_SELF_UPDATE_DISABLED`, no desactivados.
    Historico: la neutralizacion previa era SOLO el texto `ForkUpdateNotice`; el
    boton de Settings seguia descargando (de ahi el "1.4.64 is ready"). Si quedo
    algo staged, limpiar `~/Library/Caches/com.stablyai.orca.ShipIt`.
    Actualizar SIEMPRE via skill `orca-fork-update` (merge + rebuild).
- **Sin firma/notarizacion de Stably**: primera apertura puede requerir aprobacion en
  Ajustes → Privacidad y Seguridad (por eso el `xattr -dr com.apple.quarantine`).
- **Version**: el build hereda la version del package.json upstream al momento del merge
  (ej. 1.4.45) — no confundir con releases oficiales de la misma version.
- **Setup script por repo** (Settings → Repository): para nodo-ia basta `pnpm install`;
  el fix ya copia las keys durante la creacion del worktree.
- **Borrar worktrees desde Orca NO re-homea transcripts de Claude** — si el worktree tuvo
  sesiones de Claude que valgan, usar el skill `worktree-remove` en su lugar.
- **Verificacion pendiente menor**: leer un archivo de la key `default` (ej. `secrets/`)
  en un worktree real creado por Orca (la key `agente` ya se verifico empiricamente).

## Flujo de actualizacion sin romper el build

```bash
git checkout main
git fetch upstream
git merge --ff-only upstream/main      # espejo limpio
git checkout personal/build
git merge main                          # integra upstream al build personal
corepack pnpm install --frozen-lockfile # deps NUEVAS antes de tests. corepack: upstream fija
                                        # pnpm@12 y el launcher local no auto-switchea (ENOEXEC)
corepack pnpm --dir mobile install      # OBLIGATORIO desde 1.4.197: build:desktop termina en
                                        # build:mobile-web, y mobile/ es un workspace SEPARADO
                                        # (lockfile propio, sin node_modules tras el install raíz).
                                        # Sin esto el build:mac falla con 425 errores de
                                        # "Could not resolve react-native-web/expo-router/…"
corepack pnpm run typecheck             # caza los Record<TuiAgent> y switches nuevos
corepack pnpm run build:cli             # deja out/cli/index.js fresco (test de orchestration)
corepack pnpm exec vitest run --config config/vitest.config.ts src/main/git/   # el fix de git-crypt

# Build SOLO arm64. El mac target de upstream es arch: ['x64','arm64'] (dmg+zip de release),
# así que `build:mac` intenta empaquetar darwin/x64 y FALLA en Apple Silicon: "Packaging
# darwin/x64 requires native variants that are not installed (@parcel/watcher-darwin-x64,
# sherpa-onnx-darwin-x64)". No corras `install:release` (baja binarios x64 que no usas), y el
# flag `--arm64` NO basta (electron-builder igual procesa la entrada x64 del target y aborta).
# Usa el override fork-owned `config/electron-builder.arm64-local.cjs`.
#
# IMPORTANTE: electron-builder SOLO empaqueta; necesita `out/` ya construido. `build:mac` corre
# build:desktop + helpers macOS ANTES del electron-builder, así que hay que correr esa cadena
# (todo build:mac MENOS el build-mac-local.mjs final, hoy en config/scripts/desktop-distribution/macos/) y luego el electron-builder arm64.
# `mobile/` es un workspace pnpm aparte: build:desktop empaqueta su bundle web y falla con
# "Could not resolve '@tiptap/core'" si no se instalaron sus dependencias (desde 2026-12).
# Rust: upstream fija la version en `native/rust-toolchain.toml` (1.101 desde #81870, por `trim-paths`);
# con Cargo anterior los sidecars fallan con "feature `trim-paths` is required". Mantener Homebrew rust >= ese pin.
# `build:native` incluye helpers macOS, menu bar y los sidecars Rust (requiere Rust reciente; ver merge 2026-12-10):
ID=$(node -e "import('./config/scripts/desktop-distribution/macos/build-mac-local.mjs').then(m=>{const i=m.getLocalBuildIdentity();console.log(i.commit+'|'+i.version)})")
COMMIT=${ID%%|*}; VERSION=${ID##*|}
corepack pnpm --dir mobile install --frozen-lockfile \
  && corepack pnpm run build:desktop \
  && corepack pnpm run build:native \
  && corepack pnpm run ensure:electron-runtime \
  && ORCA_BUILD_COMMIT=$COMMIT ORCA_LOCAL_BUILD_VERSION=$VERSION CSC_IDENTITY_AUTO_DISCOVERY=false \
     corepack pnpm exec electron-builder --config config/electron-builder.arm64-local.cjs --mac
# -> genera dist/mac-arm64/Orca.app (lo que usa fork-swap-app.sh)
#
# FIRMA: si el build dice "skipped macOS application code signing ... Orca Fork Local
# Signing (CSSMERR_TP_NOT_TRUSTED)" y cae a adhoc, el cert perdió el trust o su clave
# privada (find-identity -v -p codesigning ya no lo lista). El .app adhoc FUNCIONA pero
# el cdhash cambia en cada build, así que macOS re-pide permisos TCC cada vez. Para
# recuperar la firma estable: verificar que la clave privada siga en el llavero y
# re-trustear (security add-trusted-cert -r trustRoot -p codeSign -k login.keychain),
# o recrear cert+clave con los pasos openssl de "Consideraciones del build propio".
# Ambos exigen auth de llavero (prompt GUI), así que los corre el usuario, no el agente.

./scripts/fork-swap-app.sh              # en una terminal FUERA de Orca
./scripts/fork-sync-provider-hooks.sh   # re-sincroniza hooks de kimi/minimax/zai
```

### Merge 2026-12-10 → 2026-12-31 (15992 commits): 14 conflictos

- **Creación de worktree en main:** upstream borró `src/main/ipc/worktrees/worktree-remote.ts`
  (#83554) y movió el flujo a `src/main/workspaces/creation/local/create-local-worktree.ts`; el
  `nestedReposPromise` del fork se re-cableó ahí (el resultado se arma en `local-create-result.ts`,
  que queda 100% upstream). Ver la sección del aviso de repos anidados.
- `worktree-add.ts`: upstream agregó la creación por plantilla CoW (`addWorktreeWithCowTemplate`).
  En repos git-crypt `useCowTemplate` queda en `false` (`!gitCrypt.deferCheckout`), porque la
  plantilla materializa archivos antes de que existan las keys; el `noCheckout || deferCheckout`
  va a `runWorktreeAddWithMissingRegistrationRecovery`. Upstream ahora resuelve la base con
  `for-each-ref` exacto, fija el start point como `<oid>^{commit}` y el rollback usa
  `worktree remove --force -- <path>` sin `prune`: `worktree-git-crypt.test.ts` se ajustó a esas
  formas (base `refs/remotes/origin/main`, OID de 40 chars); la conducta del parche no cambió.
- `nested-repo-discovery.ts`: `createLocalNestedRepoScanFilesystem` sigue exportado y adopta la
  detección nueva de upstream (`inspectGitRepoForRegistrationAsync(path).isRepo`, sin el fallback
  `hasGitMarker`).
- **Updater:** `implicitInstallOnQuit` pasó a `QuitTimeInstall` (`install/quit-time-install.ts`);
  el guard va en `quitTimeInstall.setSupported(!FORK_SELF_UPDATE_DISABLED && …)`. El IPC
  `updater:quitAndInstall` ahora recibe `{ afterDownload }` y sigue con el gate; el nuevo
  `updater:getInstallReadiness` es solo lectura y no se gatea. `fork-update-status-row-policy.ts`
  deriva `UpdateStatusActionKind` del modelo (upstream dejó de exportarlo).
  Efecto: como `canDownloadAutomatically` exige `quitTimeInstall.isSupported`, el guard también
  apaga las descargas automáticas nuevas; `update-downloads.test.ts` quedó fork-aware por eso.
- `UpdateCard.tsx`: `ForkUpdateNotice` + `ForkUpdateAvailableCard` salieron a
  `maintenance/update-card/ForkUpdateAvailableCard.tsx` para dejar el archivo de upstream con solo
  el early-return. `GeneralUpdateSettingsSection.tsx`: la nota del fork va dentro del nuevo bloque
  "Check for updates" (upstream lo envolvió en `isWebClientLocation()` y sumó `AutomaticUpdatesSetting`).
- **Activity:** `sameActivityProjectionStoreInputs` ahora recorre `activityProjectionKeys`; el fork
  agrega `paneForegroundAgentByPaneKey` a esa lista. `activity-event-builder.ts`: solo imports (`#shared`).
- **Redraw:** `terminal-shortcut-policy.ts` pasó a tablas de bindings; el fork agrega
  `['terminal.redraw', { type: 'redrawActivePane' }]` a `FIRST_PRESS_ACTION_BINDINGS`. El test
  `*.redraw.test.ts` usa la firma nueva `(event, context)`.
- **Cmd+Q:** upstream agregó `endWindowClose`/`PendingWindowClose`; el fork solo conserva el kind
  `'quit'`, ahora decidido por `fork-quit-confirm.ts` (`forkConfirmsIdleClose`). El test nuevo de
  upstream `use-terminal-window-close-unsaved-files.test.ts` mockea ese archivo para fijar el quit
  silencioso de upstream. El mock del test del fork pasó a parcial (`WINDOW_CLOSE_PROBE_TIMEOUT_MS`).
- `create-worktree.ts` (renderer): imports + `showNestedReposToast` junto a
  `showWorktreeCreateWarningToast(result)`.
- `electron-builder.config.cjs`: `notarize: isMacRelease && !hourlyMacDaemon` de upstream + la
  `identity` de firma local del fork.
- **max-lines:** upstream subió el límite a 500 (líneas no vacías ni de comentario) para `*.ts(x)`.
- `nested-repo-warning.test.ts`: `depth: 1 + index * 0` → `depth: 1` (regla nueva `erasing-op`).
- **Cubierto por upstream:** #82984 (commit 3827198443c) reanuda una terminal de Claude restaurada
  en la carpeta de config donde vive su transcript; eso arregla el resume de sesiones de wrappers
  con `CLAUDE_CONFIG_DIR` (zai/kimi/minimax) en la cuenta equivocada.

### Merge 2026-12-07 → 2026-12-10 (1040 commits): 2 conflictos

- `main-process-quit.ts`: upstream resolvió la cancelación segura de Cmd+Q por su cuenta; se tomó su
  versión completa y el fork dejó de parchear ese archivo (ver sección Cmd+Q).
- `GeneralUpdateSettingsSection.tsx`: solo imports; conviven la política del fork y la búsqueda nueva de upstream.
- Build: Rust de Homebrew 1.94 generaba proc-macros que macOS 27 no carga ("mis-aligned LINKEDIT
  string pool") y upstream hizo obligatorio `orca-terminal-host`. Con Rust 1.100.1 + `cargo clean`
  compilan ambos sidecars.

### Merge 2026-12-04 → 2026-12-07 (1191 commits): 5 conflictos

- `worktree-add.ts`: upstream envolvió el `git worktree add` en `runWorktreeAddWithMissingRegistrationRecovery`
  (`worktree-add-missing-registration.ts`). El fork le pasa `noCheckout: noCheckout || gitCrypt.deferCheckout`
  para que la admisión `checkout` siga yendo al checkout diferido de git-crypt. Upstream ahora fija el worktree
  al OID probado de la base: el test de git-crypt espera `abc123` en vez de `refs/remotes/origin/main`.
- `main-process-quit.ts`: en `will-quit` conviven el `fenceDesktopCore` del fork y el nuevo
  `shutdownGitCatFileBatchPool` de upstream.
- `App.tsx`: upstream subió `useGlobalKeybindings`; queda solo `useTimeTrackerActivity` del fork.
- `tui-agent-config.ts`: upstream agregó el agente `minimax-code` (clave distinta al wrapper `minimax` del fork;
  conviven). Para seguir bajo max-lines, `resolveTuiAgentConfig` pasó a `tui-agent-config-resolution.ts`.
- `worktree-remote.ts`: el warning de repos anidados del fork convive con el nuevo `staleBaseWarning`.

### Merge 2026-11-11 → 2026-12-04 (7350 commits): 21 conflictos

Trae **Orca Bots** (`feat(bots)`, decenas de PRs) y otra reorganización masiva de carpetas.
Reubicaciones y decisiones:

- **Cmd+Q:** el quit vive en `src/main/startup/quit/main-process-quit.ts`. Upstream juntó el
  desmontaje en `fenceDesktopCore()` (`core-desktop/desktop-core-quit-fence.ts`) y lo llama en
  `before-quit`; el fork lo llama en `will-quit` justo después de `quitTeardownStartGate.tryStart`,
  y `before-quit` solo marca `isQuitting`. Upstream podó `main-process-quit-update-veto.test.ts`.
  `confirmNativeWindowClose` ahora espera `prepareWindowCloseCheckpoint()`; el test del fork
  (`terminal/workspace-files/*.window-close.test.tsx`) lo mockea.
- **Updater:** `autoInstallOnAppQuit` quedó en `false` fijo y la intención pasó a
  `this.implicitInstallOnQuit`; el guard del fork va ahí (`updater-setup.ts`). Los IPC
  `updater:download`/`quitAndInstall` están en `updater/lifecycle/updater-ipc-handlers.ts`.
  La sección About usa un modelo (`update-status-row-model.ts`); el fork lo filtra con
  `settings/updates/fork-update-status-row-policy.ts` (`applyForkUpdatePolicy`: ninguna acción
  de descarga/instalación, solo Check) y muestra una nota `fork.settings.update.available`.
  `UpdateCard.tsx` está en `maintenance/update-card/`.
- **Activity:** el store está en `activity/threads/use-agent-pane-thread-store-data.ts` (selector
  `selectAllAgentPaneThreadStoreData` + gate `sameActivityProjectionStoreInputs`, ambos con
  `paneForegroundAgentByPaneKey`) y el builder en `activity/events/`. La regla del wrapper está en
  `events/activity-fork-wrapper-agent-type.ts` y se aplica en `activity-live-pane-builder.ts`.
  Límite conocido: el caché del builder reconstruye un pane cuando cambia su estado, no cuando
  cambia solo el agente en primer plano.
- **Redraw (Mod+Alt+L):** ahora reutiliza `manager.resetWebglTextureAtlases()` de upstream
  (limpia el atlas y repinta los panes del tab). Se eliminaron `redrawActivePane`,
  `redrawPaneById` y `redrawPane`, y con ellos la deuda de `max-lines` de `pane-manager.ts`.
  La definición del atajo se agrega en `keybindings/definitions.ts`, no en `definitions-core-3.ts`.
- **git-crypt:** `planGitCryptWorktreeAdd(repoPath, noCheckout, args, options)` agrega
  `--no-checkout` a los args (así `worktree-add.ts` queda bajo 300 líneas) y
  `finishGitCryptWorktreeCheckout(plan, worktreePath, branch, checkoutWorkersArgs)`. Upstream
  agregó `admissionClass: 'checkout'`; en repos git-crypt va en el checkout diferido, no en el
  `worktree add --no-checkout`.
- **Otras rutas:** `time-tracker` se cablea en `startup/main-window/main-window-core-services.ts`;
  `AGENT_KIND_VALUES` en `shared/telemetry/schemas/telemetry-property-schemas.ts`.
- **Test de upstream dependiente del entorno:** `worktree-preparation-checkout-identity.test.ts`
  falla con el `TMPDIR` por defecto de macOS (`/var/folders`, symlink a `/private/var`) y pasa
  con otro `TMPDIR`. No lo toca el fork.

### Merge 2026-10-19 → 2026-11-11 (5688 commits): 30 conflictos

Upstream reorganizó carpetas a gran escala (agent-launch, agent-status, git, updater,
pane-manager). Casi todos los conflictos fueron reubicaciones de archivos parcheados:

- **Borrados por upstream (poda de tests):** se aceptó el borrado de los tests de upstream que
  el fork solo había hecho fork-aware. Los tests propios del fork se rescataron en archivos
  `*.redraw.test.ts` / `window-close.test.tsx` junto al código nuevo.
- **Rutas nuevas:** `TuiAgent` en `shared/agent-launch/catalog/tui-agent.ts`; iconos en
  `shared/agent-status/presentation/agent-type-icon-agent.ts`; `worktree-add.ts` en
  `main/git/worktrees/creation/`; updater en `main/updater/lifecycle/`; redraw en
  `pane-manager/terminal-rendering/`; store del panel de Actividad en
  `use-agent-pane-thread-store-data.ts` (campo `paneForegroundAgentByPaneKey`).
- **Cmd+Q:** upstream agregó su propio cancel (`cancelWindowClose`); el fork dejó el suyo.
  Upstream volvió a meter teardown en `before-quit` (incluido `desktopConnectorCloud()?.fence()`):
  todo se movió a `will-quit`, después de `flushPaneGrids()`.
- **max-lines (300, sin disable):** las partes del fork salieron a archivos propios:
  `worktree-git-crypt-keys.ts`, `tui-agent-config-fork-wrappers.ts` (`withForkClaudeWrappers`)
  y `definitions-fork-terminal-redraw.ts`.
- **PR upstream #38581 (cuenta de Claude/Codex por proyecto):** NO se integró. Su base quedó
  1497 commits atrás y choca con upstream/main en 23 archivos; se espera a que upstream lo
  mergee. El brief propio (`docs-fork/specs/orca-30567-...`) queda reemplazado por ese PR.

### Merge 2026-10-11 → 2026-10-19 (1470 commits): 3 conflictos

La versión de upstream sigue en 1.4.214. Conflictos y reubicaciones:

- **Updater:** el guard `FORK_SELF_UPDATE_DISABLED` lo movió git solo, siguiendo a upstream:
  `autoInstallOnAppQuit` está ahora en `src/main/updater/updater-setup.ts` y los IPC
  `updater:download`/`quitAndInstall` en `src/main/window/main-window-updater.ts`.
- **`worktree-remote.ts`:** upstream agregó `provisionedByHost` (automations) y
  `notifyLineageRepos`. Se conservó el `nestedReposPromise` del fork y `nestedRepos` en el
  resultado, junto al spread condicional de upstream.
- **`main-process-quit.ts`:** upstream agregó `flushUnsavedCloudSessions()` en `before-quit`.
  Se quedó ahí porque es un reintento de escrituras e inofensivo si se cancela el quit. El
  desmontaje de servicios sigue en `will-quit` (fix Cmd+Q).
- **Tests que ya fallaban antes del merge, ahora adaptados al fork:**
  `main-process-quit-update-veto.test.ts` (el desmontaje no ocurre en un before-quit permitido)
  y `main-window-core-services.test.ts` (mock de `../time-tracker/wire`).
- **Commit del merge:** el pre-commit corre oxlint sobre todo lo staged y lo matan en un
  merge grande. Se corrió oxlint a mano sobre los archivos resueltos y luego `--no-verify`.
  El hook necesita `pnpm` 12: usar un shim de PATH que ejecute `corepack pnpm`.

### Merge 1.4.197 → 2026-10-11 (~2007 commits): OpenCode v2 + reubicaciones

Motivo: la integración OpenCode v2 estaba a medias en 1.4.197 (opencode no salía en
Activity, ni cargaba bien plugins como Claura). Upstream la maduró: status por pane
(#23722, #24962), instala los hooks en la config dir de la terminal (#25296), y deja de
cargar el plugin stale de la "retired shared hooks dir" (#23500). También `@orca/process-host`
(#26963), structured chat sobre ACP, y muchos agentes nuevos.

Solo **6 conflictos** (vs 29 el merge anterior); los parches del fork ya asientan limpio.
Reubicaciones de este merge:

- **Catálogo de agentes:** `agent-catalog.tsx` es barrel; las entradas se partieron en
  `agent-catalog-entries-primary.ts` y `-secondary.ts`. minimax/zai van en **secondary**
  (junto a kimi).
- **Atajo redraw:** `terminal-shortcut-policy.ts` ahora usa un helper `matches(action)` en vez
  de `keybindingMatchesAction(...)`; el bloque `terminal.redraw` del fork usa `matches('terminal.redraw')`.
- **nested-repo:** `createLocalNestedRepoScanFilesystem` usa `isGitRepoAsync` (upstream lo hizo
  async). En `worktree-remote.ts`, `performLocalWorktreeCreate` recibe `timing` como PARÁMETRO
  (se quitó el `const timing` local del fork; se conservó el `nestedReposPromise`).
  `create-worktree.ts`: se conservó el import de `showNestedReposToast` y se descartó
  `settingsForRepoOwner` (upstream retiró su uso).
- **Agrupado de wrappers en Activity:** `PaneForegroundAgentEntry.agent` ahora es `TerminalAgent`
  (= `TuiAgent | 'dsb'`), así que `activity-event-builder.ts` del fork usa `TerminalAgent`, no `TuiAgent`.
- **Nuevos `Record<TuiAgent>` que exigen minimax/zai** (el typecheck los caza): tests
  `tui-agent-rest-signal.test.ts` (→ `'none'`, como kimi) y
  `launched-agent-composer-readiness.test.ts` (→ `'tui-idle'`). Al agregar agentes al fork,
  correr el typecheck y rellenar cada `Record<TuiAgent>` nuevo.
- **Auditoría global-fetch:** upstream borró `global-fetch-call-site-audit.test.ts` (#25791,
  "low-value test inventories"). Se aceptó el borrado; el patrón real `cancelUnreadResponseBody`
  sigue vivo en `src/main/lib/unread-response-body.ts` y `time-tracker/client.ts` lo usa.
- **Tooling:** pnpm subió a `12.8.1`, vitest a `5.0.3`. Mismo flujo (`corepack pnpm`, deps de
  mobile, build arm64-only). La deuda de `max-lines` en `pane-manager.ts` (307/300) sigue igual.

### Merge 1.4.176 → 1.4.197 (3437 commits, 2026-09-22): reubicaciones y decisiones

Upstream hizo refactors masivos que MOVIERON casi todos los puntos de parche. Dónde viven
ahora (para el próximo merge):

- **git-crypt fix:** `src/main/git/worktree.ts` es ahora un barrel; el fix vive en
  `src/main/git/worktree-add.ts` (`performAddWorktree` + helpers `getGitCryptKeysDir` /
  `copyGitCryptKeysToWorktree`). `removeWorktree` se importa de `./worktree-removal`.
- **Agentes minimax/zai:** la unión `TuiAgent` está en `src/shared/tui-agent.ts`;
  `AGENT_KIND_VALUES` en `src/shared/telemetry-property-schemas.ts` (ya NO en
  `telemetry-events.ts`). El barrel `src/shared/types.ts` fue ELIMINADO por upstream
  (#14397/#14437/#14447); `NestedRepoWarning` se movió a `shared/worktree/create-types.ts`.
- **Atajo redraw (orca-5031):** `terminal.redraw` en la unión `shared/keybindings/types.ts` +
  registro en `shared/keybindings/definitions-core-3.ts`. El handler pasó a
  `terminal-keyboard-action-dispatch.ts` (`redrawActivePane`). `keybindings.ts` es barrel.
- **Auto-updater neutralizado:** el término `!FORK_SELF_UPDATE_DISABLED` del
  `autoInstallOnAppQuit` vive ahora en `src/main/updater/updater-setup.ts`; el no-op de
  `updater:download`/`quitAndInstall` en `src/main/window/main-window-updater.ts`.
  `UpdateCard.tsx` delega a `UpdateCardStateContent`; el early-return a
  `ForkUpdateAvailableCard` se reaplicó en el componente (ChangelogData ahora de
  `shared/update-status-types`).
- **Cmd+Q:** upstream CONVERGIÓ la infra (`getIsQuitting`/`onQuitAborted` en
  `main-window-contracts.ts` + `startup/main-window-controller.ts`; el handshake en
  `main-window-close-lifecycle.ts`). El fork solo conserva: (a) el teardown movido de
  `before-quit` a `will-quit` en `startup/main-process-quit.ts` (upstream lo mantenía en
  before-quit); (b) el handler IPC `window:quit-aborted` en `main-window-close-lifecycle.ts`;
  (c) `cancelWindowClose` (llama `abortWindowClose`) en `use-terminal-editor-close-foundation.ts`,
  cableado en `TerminalWorkspaceDialogs.tsx`. `abortWindowClose` en `preload/api/ui-window-api.ts`
  (tipo) + `ui-bridge-clipboard-and-window-controls.ts` (impl) + `web-ui-api.ts` (stub).
  (d) **Cmd+Q siempre confirma** (restaurado 2026-10-11; el merge del 2026-09-22 lo había dejado
  fuera SIN documentarlo y un Cmd+Q accidental cerró Orca). Upstream, en un quit
  (`isQuitting`), solo revisa terminales REMOTOS (`window-close-running-work.ts`, #524), así que
  con terminales locales cierra sin preguntar. El fork, en `proceedToNativeWindowClose`
  (`use-terminal-editor-close-foundation.ts`), abre el diálogo también cuando
  `isQuitting && kind === 'none'`, con `windowCloseDialogKind = 'quit'` y la copy
  `fork.terminal.quitConfirm.{title,idle,confirm}` en `TerminalWorkspaceDialogs.tsx`. Un cierre
  de ventana normal sin trabajo corriendo sigue cerrando directo. Tests fork-aware en
  `use-terminal-editor-close-foundation.window-close.test.tsx` (el de upstream "asks the
  running-work policy…" se cambió para afirmar el diálogo, no el cierre directo).
  Nota: con `experimentalTerminalDaemon` los PTYs sobreviven al quit (el daemon sigue vivo y
  Orca los readjunta al relanzar), así que un Cmd+Q accidental no mata sesiones, solo cierra la UI.
- **time-tracking:** `wireTimeTracker(store)` se llama en `startup/main-window-core-services.ts`
  (window-only, junto a registerCoreHandlers). NO en ready-foundation: rompe tests que no
  mockean ipcMain. `timeTracker.reportActivity` en `preload/api-types.ts` + `preload/index.ts`.
  El hook `useTimeTrackerActivity()` en `App.tsx`.
- **nested-repo warning:** `createLocalNestedRepoScanFilesystem` exportado desde
  `nested-repo-discovery.ts`; el toast se movió a un archivo fork-owned
  `store/slices/worktrees/create/nested-repos-toast.ts` (llamado en `create-worktree.ts`).
- **Activity panel — agrupar wrappers:** `effectiveActivityAgentType` + el arg
  `paneForegroundAgentByPaneKey` se reaplicaron en `activity-event-builder.ts` (un solo sitio
  `agentType:` ahora) + `use-agent-pane-threads.ts`. `paneForegroundAgentByPaneKey` ya existe
  en el store (upstream convergió).

**Features CONVERGIDAS (dropeadas sin pérdida):**

- Persistencia del selector group-by del panel Actividad: upstream la guarda en el store
  (`agentsGroupBy`, sincronizado a disco). Se eliminó la persistencia localStorage del fork.

**Features DIFERIDAS (NO están en este build — decisión pendiente del usuario):**

- **Renombrar sesión desde la fila de Actividad** (doble clic → input inline). Upstream
  rediseñó `ThreadRow` a `activity-thread-row.tsx`; reaplicarlo son ~100 líneas de estado+input
  en un componente que upstream cambia seguido. Alternativa funcional: renombrar desde el tab
  bar / atajo `workspace.rename`. Para reponerlo: estado `isRenaming`/`renameValue` +
  input inline + `onDoubleClick` en el span del taskTitle + `setTabCustomTitle`, i18n
  `fork.activity.renameSession`.
- **Sidebar: suprimir el subtítulo de branch redundante** (`WorktreeCard`). Upstream
  convergió PARCIALMENTE (deduplica el hover identity en `worktree-card-presentation.tsx`:
  `identityDisplay !== trimmedVisibleCardTitle`), pero el subtítulo del meta-row
  (`showIdentityInNewCard` en `use-worktree-card-review-details.ts`) todavía puede repetir el
  branch. Reponerlo exige threadear `visibleCardTitle` a ese hook o computar el gate en
  `worktree-card-presentation.tsx` + pasarlo a `worktree-card-meta-row.tsx`. Cosmético.

**Tooling:** upstream fijó `pnpm@12.0.0` (`packageManager`), TypeScript 7.0.2 y vitest 4.1.11.
Instalar con `corepack pnpm install` (el launcher local de pnpm no puede auto-switchear a v12).

### Qué esperar en un merge grande (referencia: 1.4.122 → 1.4.176, 2170 commits)

- ~18 conflictos, TODOS en archivos con parches del fork. La mayoría son uniones
  triviales de imports; los caros son `Terminal.tsx`, `UpdateCard.tsx`,
  `ActivityPrototypePage.tsx` e `index.ts`.
- **Regla general:** cuando upstream reestructura un componente/función que el fork
  parchea, **tomar la versión de upstream completa y reaplicar el parche encima**, en
  vez de conservar la estructura vieja del fork. Sale más barato y evita perderse fixes
  de upstream (ej. en 1.4.176 upstream eliminó un override de `verifyUpdateCodeSignature`
  que desactivaba la verificación Authenticode — un fix de seguridad).
- **El typecheck es el mejor detector de integración**, no solo de tipos: caza los
  `Record<TuiAgent>` nuevos (`skills-cli-agent-keys.ts`) y los `switch` sin `default`
  sobre uniones que el fork extiende (`preview-terminal-key-handler.ts`).
- **Tests que fallan tras el merge, clasificados:**
  - _Mocks desactualizados_ del fork (ej. upstream envolvió `addWorktree` en
    `runWithGitReadCacheInvalidation`, o agregó `timeout` a un exec) → actualizar el
    mock/aserción; es mantenimiento.
  - _Tests de upstream que asumen conducta que el fork cambia a propósito_ (descargar
    updates) → hacerlos fork-aware con `FORK_SELF_UPDATE_DISABLED`, NO borrarlos.
  - _Guards de upstream que cazan un bug real del fork_ → arreglar el código del fork
    (así salió el crash de undici en `time-tracker/client.ts`).
  - _Ambientales en macOS_: `config/scripts/check-root-directory-entries.test.mjs`
    falla siempre en local — su script usa `declare -A`, que necesita bash 4+ y macOS
    trae 3.2. No es del fork; el CI de upstream corre Linux. Ignorable.
  - `src/main/runtime/orchestration-cli-subprocess.test.ts` usa `out/cli/index.js`; si
    está viejo falla. Correr `pnpm run build:cli` antes.
- El commit del merge puede necesitar `--no-verify`: lint-staged intenta lintear los
  ~9000 archivos del merge y oxlint muere. Correr typecheck completo + `npx oxlint`
  sobre los archivos editados a mano ANTES de saltarse el hook.

- Conflicto probable: `src/main/git/worktree.ts` si upstream toca esa zona.
  - Si el conflicto es porque **mergearon nuestro PR**: resolver quedandose con la
    version de upstream (el fix ya viene incluido). El fork sigue vivo — solo se
    simplifica: un parche menos que cargar en los merges.
  - Si es otro cambio: resolver conservando el fix (defer checkout + copia de keys).
- Nunca rebasear `fix/git-crypt-worktree-create` despues de abierto el PR salvo
  que los maintainers lo pidan.
- El backup `dist/Orca-1.4.30-official-backup.app` y la nota de "volver al oficial"
  aplicaban a la etapa de fork temporal; con el fork como base de producto, el build
  propio es el permanente.
