# Security, Architecture & EGO Compliance Audit: `gnome-window-state-manager`

- **Extension UUID:** `gnome-window-state-manager@kyleabaker.github.com` (`metadata.json:5`)
- **Declared GNOME Shell Versions:** `["49", "50", "51"]` (`metadata.json:7`)
- **Declared Session Modes:** `["user", "unlock-dialog"]` (`metadata.json:9`)
- **Audit Scope:** Full repository single-pass adversarial security, GNOME Shell lifecycle, EGO (`extensions.gnome.org`) compliance, DRY architecture, and documentation review.

---

## 1. Executive Threat Model & Attack Surface Map

### 1.1 Trust Boundaries

`extension.js` executes in-process inside the privileged `gnome-shell` Wayland compositor/window manager (`gi://Meta`, `global.display`, `global.workspace_manager`), which owns full user-session privileges, controls window stacking/focus/geometry across all workspaces, and remains resident across lock-screen transitions when `"unlock-dialog"` is enabled (`metadata.json:9`). Four concrete trust boundaries exist in the codebase:

1. **Client Window Metadata Boundary (Untrusted / Sandboxed Wayland & X11 Clients -> Privileged `gnome-shell` Compositor):**
   - Sandboxed Flatpak/Snap applications, containerized GUI apps sharing the Wayland/XWayland socket, remote SSH X11-forwarded clients, and web pages altering browser window titles control `Meta.Window` properties consumed directly by the extension: `window.get_wm_class()` (`src/helpers/windowStates.js:74`, `src/helpers/windowStates.js:115`, `src/helpers/window.js:57`), `window.get_title()` (`src/helpers/window.js:54`), `window.get_frame_rect()` (`src/helpers/window.js:36`, `src/helpers/window.js:67`, `src/helpers/window.js:141`), `window.get_stable_sequence()` (`src/helpers/window.js:52`, `src/helpers/windowStates.js:68`, `src/helpers/windowStates.js:119`), and window state signals (`extension.js:100-107`, `extension.js:201-221`).
2. **Persistent State File Boundary (`~/.config/gnome-window-state-manager.json` <-> `gnome-shell` Main Thread):**
   - `WindowStates` reads and parses `$XDG_CONFIG_HOME/gnome-window-state-manager.json` synchronously on the compositor main thread via `GLib.file_get_contents` + `JSON.parse` (`src/helpers/windowStates.js:37-43`, `src/helpers/windowStates.js:186-195`) and writes serialized state back asynchronously via `Gio.File.prototype.replace_contents_async` (`src/helpers/windowStates.js:158-163`). Any local process or sandbox escape with write access to `~/.config` (or read access when `umask` is permissive) crosses this boundary.
3. **Configuration & Preferences IPC Boundary (`dconf` / `Gio.Settings` <-> `prefs.js` & `extension.js`):**
   - `prefs.js` runs in an isolated `gjs` GTK4/Libadwaita child process (`org.gnome.Shell.Extensions`) and communicates with `extension.js` exclusively through `Gio.Settings` schema `org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager` (`metadata.json:6`, `prefs.js:46`, `extension.js:43`, `src/settings/data.js:32-58`). Unsandboxed local user processes can also write arbitrary signed 32-bit `gint` values directly via `dconf` / `gsettings`.
4. **Lock-Screen Session Mode Boundary (`user` <-> `unlock-dialog`):**
   - Because `metadata.json:9` declares `"session-modes": ["user", "unlock-dialog"]`, GNOME Shell does **not** call `disable()` when locking the screen. All compositor signal hooks, pending timers, window geometry/focus/workspace mutators, and state file writers remain active while the session is locked.
5. **Developer & CI Build Supply-Chain Boundary (`tools/` & `.github/workflows/`):**
   - Developer build helpers (`tools/build`, `tools/update`, `tools/Makefile`, `tools/build-deprecated`, `tools/setup-dev-symlink`) and GitHub Actions workflows (`.github/workflows/ci.yaml`, `.github/workflows/release.yaml`) execute `npm`, `ncu`, `jq`, `glib-compile-schemas`, `zip`, and third-party GitHub Actions.

### 1.2 External Entry Points Inventory

| Category                                                   | Presence                        | Exact Locations & Symbols                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Trust Level & Notes                                                                                                                                                          |
| :--------------------------------------------------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D-Bus Interfaces / Signals**                             | Indirect only                   | `this.getSettings()` (`extension.js:43`, `prefs.js:46`) via `dconf` D-Bus backend                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | No custom `Gio.DBusExportedObject` or `Gio.DBusProxy` declared.                                                                                                              |
| **`GSettings` Keys**                                       | Present (4 keys)                | `delay-window-created-refresh` (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:7`, `src/settings/data.js:34`), `delay-window-resize-signals` (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:13`, `src/settings/data.js:35`), `delay-save-to-file` (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:19`, `src/settings/data.js:36`), `enable-logging` (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:25`, `src/settings/data.js:39`) | Integer keys use unconstrained `type="i"` without `<range>` bounds (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:7-23`). |
| **Filesystem Reads**                                       | Present (Sync)                  | `GLib.file_test(this.savePath, GLib.FileTest.EXISTS)` (`src/helpers/windowStates.js:186`), `GLib.file_get_contents(this.savePath)` (`src/helpers/windowStates.js:187`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Runs synchronously on compositor main thread during `enable()`; parses untrusted JSON without schema validation (`src/helpers/windowStates.js:191`).                         |
| **Filesystem Writes**                                      | Present (Async)                 | `this._file.replace_contents_async(...)` (`src/helpers/windowStates.js:158-163`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Uses `Gio.FileCreateFlags.REPLACE_DESTINATION` without `Gio.FileCreateFlags.PRIVATE`; passes `null` `Gio.Cancellable`.                                                       |
| **Subprocess / Shell Spawn**                               | None in JS; present in `tools/` | `tools/build:3`, `tools/update:7-19`, `tools/Makefile:52,66-116`, `tools/build-deprecated:15-81`, `tools/logs:4-7`, `tools/setup-dev-symlink:4-5`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Zero `Gio.Subprocess` or `GLib.spawn_*` calls in runtime JS. Build scripts invoke `ncu -u` and `npm install`.                                                                |
| **HTTP / WebSocket (`Soup`)**                              | None                            | N/A                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Zero network imports (`gi://Soup` absent).                                                                                                                                   |
| **Environment Variables**                                  | Indirect                        | `GLib.get_user_config_dir()` (`src/helpers/windowStates.js:38`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Resolves `$XDG_CONFIG_HOME` (or `$HOME/.config`).                                                                                                                            |
| **Window Metadata (`WM_CLASS`, Title, Geometry, Signals)** | Present                         | `window.get_wm_class()` (`src/helpers/window.js:57`, `src/helpers/windowStates.js:74,115`), `window.get_title()` (`src/helpers/window.js:54`), `window.get_frame_rect()` (`src/helpers/window.js:36,67,141`), `global.display` signals (`extension.js:100-107`), `Meta.Window` signals (`extension.js:197-221`), `Meta.WindowActor` `'first-frame'` (`extension.js:117`)                                                                                                                                                                                                                                                                     | Controlled or influenced by unprivileged/sandboxed client applications.                                                                                                      |
| **Notifications / Clipboard**                              | None                            | N/A                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Not accessed.                                                                                                                                                                |
| **`prefs.js` IPC**                                         | Present                         | `createSettingsData(this.getSettings())` (`prefs.js:46`), `.set(...)` calls (`prefs.js:112-115,166,194`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Properly isolated via `Gio.Settings`, but `extension.js` never subscribes to `changed` signals.                                                                              |

### 1.3 Session Mode Exposure (`unlock-dialog` Evaluation)

`metadata.json:9` explicitly opts the extension into running on the lock screen:

```json
  "session-modes": ["user", "unlock-dialog"]
```

Because `extension.js` contains **zero** `Main.sessionMode` checks:

1. `disable()` is **not** called when the user locks the screen; `WindowStateManager` remains enabled with active listeners on `global.display` (`'window-created'`, `'grab-op-end'` at `extension.js:100-107`) and on every open `Meta.Window` (`extension.js:197-221`).
2. Any window created while locked (e.g., background chat/calendar client, scheduled job, USB helper, XWayland/Wayland client) triggers `_handleWindowCreated` (`extension.js:110`) -> `_onWindowReady` (`extension.js:141`) -> `_scheduleRefresh` (`extension.js:147`) -> `restoreWindowPositions` (`src/helpers/windowStates.js:99`) -> `Window.prototype.restore` (`src/helpers/window.js:113-138`), which executes `window.unminimize()` (`src/helpers/window.js:178`), `window.make_fullscreen()` (`src/helpers/window.js:191`), `window.make_above()` (`src/helpers/window.js:198`), `workspace.activate(currentTime)` (`src/helpers/window.js:134`), and `currentWindow.activate(currentTime)` (`src/helpers/window.js:136`) underneath the lock screen.
3. Any `'workspace-changed'` event while locked executes `_handleWorkspaceChanged` (`extension.js:133-139`), unconditionally calling `workspace.activate(global.get_current_time())` (`extension.js:136`).
4. Any state mutation while locked triggers `_scheduleSave()` (`extension.js:271`) -> `saveWindowPositions()` (`src/helpers/windowStates.js:57`), serializing plaintext `window.get_title()` (`src/helpers/window.js:54`) for newly opened or updated windows to `~/.config/gnome-window-state-manager.json` without `0600` (`Gio.FileCreateFlags.PRIVATE`) permissions (`src/helpers/windowStates.js:162`).
5. Ironically, keeping `"unlock-dialog"` enabled **prevents** `enable()` (`extension.js:80`, `this._scheduleRefresh('Initial Load')`) from firing upon screen unlock after docking/undocking while locked, and because no monitor-change signal is connected (`[MED-02]`), `"unlock-dialog"` provides zero functional benefit while violating EGO Session Mode policy.

---

## 2. Adversarial Security Audit (Attacker's Perspective)

### 2.1 Injection & Command Execution

- **Runtime Extension Code (`extension.js`, `prefs.js`, `src/`):**
  - **Shell / Subprocess Injection:** None. Neither `GLib.spawn_*` nor `Gio.Subprocess` is imported or called.
  - **Dynamic Code Execution:** None. No `eval()`, `new Function()`, or dynamic `import()` exists.
  - **Pango Markup / CSS / SQL / Regex Injection:** None. The extension creates no `St` actors, loads no stylesheet, constructs no dynamic `RegExp`, and passes `labelText` in `prefs.js:172,199` only to `Adw.ActionRow.prototype.set_title` with hardcoded string literals (note that `Adw.PreferencesRow:use-markup` defaults to `true` in Libadwaita, so if dynamic strings are ever passed to `row.set_title` in future changes, `GLib.markup_escape_text` or `row.set_use_markup(false)` must be enforced).
  - **Log Injection (`src/helpers/logger.js:60-78`, `src/helpers/windowStates.js:84-86,138`):** `wmClass` (`window.get_wm_class()`) is interpolated unescaped into `Logger.debug` messages (`Saved ${persistentKey}...` at `src/helpers/windowStates.js:85`, `Restoring instance ${i + 1} of '${wmClass}'` at `src/helpers/windowStates.js:138`). When `ENABLE_LOGGING` is `true`, a client window setting embedded newlines or ANSI escape sequences in `WM_CLASS` can forge multi-line entries in `journalctl` output (`tools/logs:7`).
- **Developer Build Supply Chain (`tools/build:3` -> `tools/update:7-16`):**
  - Invoking `./tools/build` executes `./tools/update` before `make`, which runs `ncu -u` (`npm-check-updates -u`) followed immediately by `npm install` without lockfile pinning or `--ignore-scripts` (`[MED-11]`). Any compromised upstream release of a transitive npm dependency automatically executes arbitrary `preinstall`/`postinstall` shell commands on the developer workstation during a routine local build.

### 2.2 Auth, Privilege & Boundary Bypasses

1. **Lock-Screen (`unlock-dialog`) Boundary Violation (`metadata.json:9`, `extension.js:133-139`, `src/helpers/window.js:113-138`):** Active window management, workspace switching, fullscreen/above promotion, and window activation continue unhindered during `unlock-dialog` mode (`[HIGH-01]`).
2. **Sensitive Window Title Exfiltration to Non-Private Config File (`src/helpers/window.js:54`, `src/helpers/windowStates.js:62,158-163`):**
   - `this._title = windowData.get_title();` (`src/helpers/window.js:54`) records full window titles (commonly containing email subject lines, password vault names, private browsing page titles, internal URLs, or CLI arguments) into `~/.config/gnome-window-state-manager.json`.
   - `this._title` is **never read** anywhere in the codebase.
   - `WindowStates.prototype.saveWindowPositions` merges into `this.windowStates[displaySizeKey]` without ever deleting closed windows (`src/helpers/windowStates.js:62`), turning the JSON file into an append-only historical log of window titles across resolutions.
   - `saveToFile()` passes `Gio.FileCreateFlags.REPLACE_DESTINATION` instead of `Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION` (`src/helpers/windowStates.js:162`), creating the file with `0666 & ~umask` (typically `0644` or `0664`), exposing sensitive historical window titles to any process or local user able to traverse `~/.config` (`[HIGH-01]`).
3. **Symlink / FIFO File Replacement Exposure (`src/helpers/windowStates.js:37-41,158-163,186-187`):**
   - Neither `loadFromFile()` nor `saveToFile()` verifies file type (`Gio.FileType.REGULAR`) or `Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS`. Replacing `~/.config/gnome-window-state-manager.json` with a FIFO freezes `gnome-shell` on startup (`GLib.file_get_contents` at `src/helpers/windowStates.js:187`), and `Gio.FileCreateFlags.REPLACE_DESTINATION` unlinks and replaces destination targets without `0600` permissions (`[HIGH-03]`).

### 2.3 Malformed & Hostile Inputs

1. **Prototype Property Collision via Untrusted `WM_CLASS` (`src/helpers/windowStates.js:63,74-77,113-130`):**
   - `const windowsByClass = {};` (`src/helpers/windowStates.js:113`) and `const appCounts = {};` (`src/helpers/windowStates.js:63`) inherit from `Object.prototype`.
   - A sandboxed Wayland/X11 client setting `app_id` / `WM_CLASS` to `"constructor"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"`, `"isPrototypeOf"`, `"propertyIsEnumerable"`, `"toLocaleString"`, or `"__proto__"` bypasses `if (!windowsByClass[wmClass])` (`src/helpers/windowStates.js:116`) because `Object.prototype[wmClass]` is truthy, causing `windowsByClass[wmClass].push(...)` (`src/helpers/windowStates.js:117`) to throw `TypeError: windowsByClass[wmClass].push is not a function` on the compositor main thread (`[HIGH-02]`).
   - In `saveWindowPositions()`, `(appCounts[wmClass] || 0) + 1` (`src/helpers/windowStates.js:75`) coerces `Object.prototype.toString` to `"function toString() {\n    [native code]\n}1"`, polluting the persisted JSON keys (`[HIGH-02]`).
2. **`Object.assign(this, windowData)` Prototype Mutation & Method Shadowing (`src/helpers/window.js:61-63`):**
   - `new Window(rawSaved)` executes `Object.assign(this, windowData)` (`src/helpers/window.js:62`) on unvalidated `JSON.parse` output.
   - If `rawSaved` contains an own `"__proto__"` property (which `JSON.parse` creates as an own enumerable property), `Object.assign` invokes the `Object.prototype.__proto__` setter on `this`, detaching `Window.prototype` so `savedState.restore(window)` (`src/helpers/windowStates.js:140`) immediately throws `TypeError: savedState.restore is not a function`.
   - If `rawSaved` contains keys `"restore"`, `"_equalRect"`, `"_moveResizeFrame"`, `"_setMaximized"`, `"_setMinimized"`, `"_setFullscreen"`, `"_setIsAbove"`, `"_setIsOnAllWorkspaces"`, or `"_configureWorkspace"`, `Object.assign` overwrites `Window` methods on the instance (`[HIGH-03]`).
3. **Null / Primitive Root JSON & Missing `_rect` Crashes (`src/helpers/windowStates.js:62,102,137,191`, `src/helpers/window.js:68-74`):**
   - If `~/.config/gnome-window-state-manager.json` contains `"null"` or a JSON primitive/array, `loadFromFile()` returns `null`/primitive (`src/helpers/windowStates.js:191-194`), causing `this.windowStates[displaySizeKey]` (`src/helpers/windowStates.js:62,102`) to throw `TypeError` or misbehave.
   - If an entry lacks `_rect` or `_rect` is `null`, `savedState._rect.x` in `Window.isStateEqual` (`src/helpers/window.js:69`) throws an uncaught `TypeError` (`[HIGH-03]`).
4. **Integer Boundary & Type Marshalling Violations in Mutter C Calls & GLib Timers:**
   - `_configureWorkspace` (`src/helpers/window.js:215-220`) checks `workspaceIndex < wsCount` without checking `Number.isInteger(workspaceIndex) && workspaceIndex >= 0`. Negative integers (`-1`), `null` (`null < wsCount` coerces `0 < wsCount` -> `true`), booleans (`false < wsCount` -> `true`), or empty strings (`"" < wsCount` -> `true`) pass the guard and invoke `window.change_workspace_by_index(workspaceIndex, true)` (`[HIGH-03]`).
   - `_moveResizeFrame` (`src/helpers/window.js:155-164`) passes unvalidated `_rect.x`, `_rect.y`, `_rect.width`, `_rect.height` directly to C `gint` parameters (`move_frame`, `move_resize_frame`); `NaN`, `Infinity`, non-numbers, `width <= 0`, or values outside `[-2147483648, 2147483647]` throw GJS marshalling exceptions or place windows at unreachable coordinates (`[HIGH-03]`).
   - GSettings keys `delay-window-created-refresh`, `delay-window-resize-signals`, and `delay-save-to-file` have signed `type="i"` with no `<range>` (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:7-23`); negative values written via `dconf`/`gsettings` cause `GLib.timeout_add` (`guint32` interval at `extension.js:150,258,277`) to throw out-of-range GJS marshalling errors (`[MED-06]`).

### 2.4 Race Conditions & Async Lifecycle Flaws

1. **TOCTOU & Blocking Read in `loadFromFile()` (`src/helpers/windowStates.js:186-187`):** `GLib.file_test(this.savePath, GLib.FileTest.EXISTS)` followed by `GLib.file_get_contents(this.savePath)` introduces a check-then-use race and blocks the compositor frame clock (`[HIGH-03]`).
2. **Uncancelled `replace_contents_async` Post-`disable()` Execution & Cross-Instance Write Race (`extension.js:89`, `src/helpers/windowStates.js:146-177`):** `replace_contents_async` passes `null` for `Gio.Cancellable` (`src/helpers/windowStates.js:163`). If `disable()` runs while a write is in flight (or rapidly cycles `disable()` -> `enable()`), the stale `WindowStates` callback still executes after `disable()`, can trigger a second `this.saveToFile()` via `this._saveQueued` (`src/helpers/windowStates.js:172-175`), and races directly against the new `WindowStates` instance's synchronous `loadFromFile()` and subsequent `saveToFile()` (`[MED-05]`).
3. **Window/Actor Unmanaged Races During Creation Pipeline (`extension.js:115-123,150-159,245-252`):**
   - Between `window-created` and `'first-frame'`, `actor` (`Meta.WindowActor`) is stored in `this._creationSignalIds` (`extension.js:122`) with no `'destroy'` / `'unmanaged'` cleanup. If the window closes before painting a first frame, the disposed `actor` stays in `this._creationSignalIds` until `disable()` calls `actor.disconnect(id)` (`extension.js:248`) on a disposed C object (`[HIGH-04]`).
   - Between `'first-frame'` and the 200ms `delayWindowResizeSignals` timeout (`extension.js:150-159`), if `window` is unmanaged/closed, the timeout still calls `this._monitorWindow(window)` (`extension.js:155`) on an already-unmanaged `Meta.Window` whose `'unmanaged'` signal will never fire again (`[HIGH-04]`).
4. **Re-Entrant `Gtk.Scale::value-changed` Signal Emission (`prefs.js:162-169`):** `scale.set_value(rounded)` (`prefs.js:167`) is called synchronously inside `scale.connect('value-changed', ...)` (`[LOW-04]`).

### 2.5 Vulnerability Chaining Analysis

#### Chain 1: Sandboxed Client `WM_CLASS` Collision -> Unsanitized Persistence -> Session-Wide Compositor Restoration DoS (`HIGH`)

1. **Hop 1 (`extension.js:100-102` -> `extension.js:110-128` -> `extension.js:150-158`):** Any normal window opened by an unprivileged or sandboxed Wayland/X11 client triggers `_handleWindowCreated` -> `_onWindowReady` -> `_monitorWindow` and `_scheduleSave` (`extension.js:271`).
2. **Hop 2 (`src/helpers/windowStates.js:57-96`):** Assuming at least one legitimate window layout is saved for `displaySizeKey` (or created via `saveWindowPositions()` at `src/helpers/windowStates.js:74-75`, where `wmClass = window.get_wm_class() || 'unknown'` corrupts `appCounts[wmClass]` when `wmClass` is `"constructor"` or `"toString"`), `this.windowStates[displaySizeKey]` is non-empty.
3. **Hop 3 (`extension.js:147` -> `extension.js:254-269` -> `extension.js:292-301`):** Every subsequent window creation schedules `_handleRefreshTimeout` on the GNOME Shell main loop, invoking `this.windowStates.restoreWindowPositions()` (`extension.js:300`).
4. **Hop 4 (`src/helpers/windowStates.js:113-120`):** `restoreWindowPositions()` iterates over all open windows (`_getWindows()`), reads `const wmClass = window.get_wm_class() || 'unknown'` (`line 115`), checks `if (!windowsByClass[wmClass])` (`line 116` — evaluates to `false` because ` ({})["constructor"] === Object`), and calls `windowsByClass["constructor"].push(...)` (`line 117`), throwing an uncaught `TypeError` before reaching the restoration loop (`lines 129-143`). As long as the hostile client keeps that single window open, **window restoration is completely disabled for every application in the user's GNOME session**.

#### Chain 2: Overbroad `unlock-dialog` Session Mode -> Active Lock-Screen Window Hooks -> Focus Manipulation & Non-Private Window Title Exfiltration (`HIGH`)

1. **Hop 1 (`metadata.json:9`):** `"session-modes": ["user", "unlock-dialog"]` keeps `WindowStateManager` active when the screen locks instead of invoking `disable()`.
2. **Hop 2 (`extension.js:100-107`, `extension.js:133-139`, `extension.js:141-147`):** Background application windows created or moved across workspaces while the screen is locked fire `_handleWindowCreated` and `_handleWorkspaceChanged` inside the locked compositor.
3. **Hop 3 (`src/helpers/window.js:113-138`):** `Window.prototype.restore` unminimizes, fullscreens, raises (`make_above`), switches active workspaces (`workspace.activate(currentTime)` at `line 134`), and activates windows (`currentWindow.activate(currentTime)` at `line 136`) while locked, triggering monitored `notify::*` / `position-changed` / `size-changed` signals (`extension.js:201-221`) -> `_scheduleSave()` (`extension.js:271`).
4. **Hop 4 (`src/helpers/window.js:54` -> `src/helpers/windowStates.js:62,82,155-163`):** `new Window(window)` captures `windowData.get_title()` (including sensitive notification/subject titles that arrived while the user was away from a locked workstation) and writes them cumulatively to `~/.config/gnome-window-state-manager.json` using `Gio.FileCreateFlags.REPLACE_DESTINATION` without `Gio.FileCreateFlags.PRIVATE` (`0600`).

#### Chain 3: Local State File Tampering / Corruption -> Unvalidated Sync Load + `Object.assign` Prototype Shadowing -> Main-Thread Freeze or `Meta.Window` Marshalling Failure (`HIGH`)

1. **Hop 1 (`src/helpers/windowStates.js:37-43` -> `src/helpers/windowStates.js:186-195`):** On `enable()`, `loadFromFile()` synchronously reads `~/.config/gnome-window-state-manager.json` via `GLib.file_get_contents` (freezing the entire Wayland compositor if replaced by a FIFO or multi-hundred-MB file) and returns raw `JSON.parse` output without structural validation.
2. **Hop 2 (`src/helpers/windowStates.js:134-140` -> `src/helpers/window.js:61-63`):** During `restoreWindowPositions()`, `new Window(rawSaved)` passes the unvalidated object into `Object.assign(this, windowData)` (`src/helpers/window.js:62`), allowing `"__proto__"` or own method keys (`"restore"`, `"_moveResizeFrame"`) to clobber `Window.prototype` dispatch, or propagating malformed `_rect` / negative `_workspace` fields.
3. **Hop 3 (`src/helpers/window.js:155-164`, `src/helpers/window.js:215-220`):** Unvalidated `_rect` coordinates (`NaN`, strings, `> INT32_MAX`) or negative `_workspace` (`-1 < wsCount`) reach Mutter C bindings `move_frame`, `move_resize_frame`, and `change_workspace_by_index`, throwing unhandled GJS marshalling exceptions on the compositor main loop or banishing user windows off-screen.

---

## 3. Fuzzing & Edge-Case Input Analysis

### 3.1 High-Risk Fuzz Targets

| Target Function & Location                                                                                     | Signature                                                                   | Why It Is Fuzz-Worthy                                                                                                                                  | Malformed Input Classes to Test                                                                                                                                                                                                                                                  |
| :------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WindowStates.prototype.loadFromFile` (`src/helpers/windowStates.js:182-204`)                                  | `loadFromFile(): Object`                                                    | Deserializes untrusted UTF-8 bytes from disk synchronously into `this.windowStates` with zero schema validation.                                       | Invalid UTF-8 sequences, embedded NUL bytes (`\x00`), truncated JSON, JSON primitives (`null`, `true`, `0`, `""`), top-level arrays `[]`, 10,000-deep nested objects, `__proto__`/`constructor` keys, multi-megabyte payloads.                                                   |
| `Window.constructor` (`src/helpers/window.js:33-64`)                                                           | `new Window(windowData: Meta.Window \| Object)`                             | Branches on duck-typing (`if (windowData.get_frame_rect)`) and calls `Object.assign(this, windowData)` on plain objects.                               | `null`/`undefined`, JSON object containing `"get_frame_rect": true` (triggers `windowData.get_frame_rect()` `TypeError`!), `"__proto__": {}`, shadowed method names (`"restore": null`, `"_equalRect": 0`), missing `get_workspace`/`get_wm_class`/`get_title` returning `null`. |
| `Window.isStateEqual` (`src/helpers/window.js:66-111`)                                                         | `static isStateEqual(savedState: Object, metaWindow: Meta.Window): boolean` | Dereferences `savedState._rect.x` unconditionally before checking existence or types.                                                                  | `savedState` as `null`, primitive, `{}` (no `_rect`), `{"_rect": null}`, `NaN` coordinates (`NaN !== NaN` is always `true`, causing infinite inequality loops!), `metaWindow.get_workspace()` returning `null`.                                                                  |
| `Window.prototype.restore` & helpers (`src/helpers/window.js:113-221`)                                         | `restore(currentWindow: Meta.Window): void`                                 | Feeds deserialized numbers/booleans directly into Mutter C bindings (`move_frame`, `move_resize_frame`, `change_workspace_by_index`, `maximize`).      | `_rect` values `< -2147483648` or `> 2147483647`, `0` or negative `width`/`height`, `Infinity`/`-Infinity`/`NaN`, `_workspace` values `-1`, `null`, `""`, `false`, `99999`, partial `_maximized` bitmasks (`1`, `2`, `3`, `99`).                                                 |
| `WindowStates.prototype.saveWindowPositions` & `restoreWindowPositions` (`src/helpers/windowStates.js:57-144`) | `saveWindowPositions(): void`, `restoreWindowPositions(): void`             | Indexes plain `{}` maps (`appCounts`, `windowsByClass`, `currentLayout`, `savedLayout`) with untrusted `WM_CLASS` strings and sorts `stable_sequence`. | `WM_CLASS` values `""`, `null`, `"__proto__"`, `"constructor"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"`, strings containing `":"` (e.g. `"app:1"` colliding with `${wmClass}:${index}`!), 100KB `WM_CLASS`/`_title` strings, `seq` returning `NaN` or `null`.              |
| `createSettingsData` & `Prefs.prototype.addSlider` (`src/settings/data.js:32-58`, `prefs.js:145-177`)          | `createSettingsData(settings: Gio.Settings): Object`                        | Bridges `gint` GSettings values to `GLib.timeout_add` (`guint32`) and `Gtk.Scale` rounding math (`Math.round(newval / step) * step`).                  | Negative `gint` (`-1`, `-2147483648`), `0`, `INT32_MAX` (`2147483647`), `step = 0` (`DivisionByZero` -> `NaN` passed to `settings.set_int`), rapid slider changes under locked `dconf` keys.                                                                                     |

### 3.2 Defensive Standalone GJS Property-Testing / Fuzzing Harness (Local CI/QA)

The following standalone ESM GJS script (`tools/qa-fuzz-window-state.js`, runnable via `gjs -m tools/qa-fuzz-window-state.js` in headless CI without a running GNOME Shell session) stubs `Meta` and `global` invariants to fuzz `Window` and `WindowStates` parsing, prototype-key handling, and numeric boundary safety defensively:

```js
#!/usr/bin/env -S gjs -m
// Defensive CI/QA property-testing harness for Window & WindowStates invariants.
// Run locally or in CI: gjs -m tools/qa-fuzz-window-state.js

import GLib from 'gi://GLib';

// Minimal deterministic PRNG for reproducible CI property runs
function createRng(seed = 0x5eedcafe) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function assertInt32(name, val) {
  if (!Number.isInteger(val) || val < -2147483648 || val > 2147483647) {
    throw new RangeError(`${name} failed int32 marshalling invariant: ${val}`);
  }
}

function createMockMetaWindow(overrides = {}) {
  const state = {
    x: 100,
    y: 100,
    width: 800,
    height: 600,
    wmClass: 'org.gnome.Terminal',
    title: 'Terminal',
    seq: 1,
    workspaceIndex: 0,
    maximized_horizontally: false,
    maximized_vertically: false,
    minimized: false,
    fullscreen: false,
    above: false,
    onAllWorkspaces: false,
    ...overrides,
  };

  return {
    get maximized_horizontally() {
      return state.maximized_horizontally;
    },
    get maximized_vertically() {
      return state.maximized_vertically;
    },
    get minimized() {
      return state.minimized;
    },
    get fullscreen() {
      return state.fullscreen;
    },
    get_frame_rect: () => ({
      x: state.x,
      y: state.y,
      width: state.width,
      height: state.height,
    }),
    is_above: () => state.above,
    is_on_all_workspaces: () => state.onAllWorkspaces,
    is_skip_taskbar: () => false,
    get_stable_sequence: () => state.seq,
    get_title: () => state.title,
    get_wm_class: () => state.wmClass,
    get_workspace: () =>
      state.workspaceIndex === null
        ? null
        : { index: () => state.workspaceIndex, activate: () => {} },
    move_frame: (_userOp, x, y) => {
      assertInt32('move_frame.x', x);
      assertInt32('move_frame.y', y);
    },
    move_resize_frame: (_userOp, x, y, w, h) => {
      assertInt32('move_resize_frame.x', x);
      assertInt32('move_resize_frame.y', y);
      assertInt32('move_resize_frame.w', w);
      assertInt32('move_resize_frame.h', h);
      if (w <= 0 || h <= 0) {
        throw new RangeError(`Non-positive frame size: ${w}x${h}`);
      }
    },
    change_workspace_by_index: (idx, _append) => {
      assertInt32('workspaceIndex', idx);
      if (idx < 0) throw new RangeError(`Negative workspaceIndex: ${idx}`);
    },
    maximize: () => {},
    unmaximize: () => {},
    minimize: () => {},
    unminimize: () => {},
    make_fullscreen: () => {},
    unmake_fullscreen: () => {},
    make_above: () => {},
    unmake_above: () => {},
    stick: () => {},
    unstick: () => {},
    activate: () => {},
  };
}

const ADVERSARIAL_JSON_CORPUS = [
  'null',
  'true',
  '42',
  '"string"',
  '[]',
  '{bad json',
  '{"1920x1080": null}',
  '{"1920x1080": {"org.gnome.Terminal:1": null}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"get_frame_rect": true}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"__proto__": {"restore": 123}, "_rect": {"x": 0, "y": 0, "width": 500, "height": 500}}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"restore": "shadowed", "_rect": {"x": 0, "y": 0, "width": 500, "height": 500}}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"_rect": {"x": 999999999999, "y": null, "width": -10, "height": 0}, "_workspace": -1}}}',
];

const ADVERSARIAL_WM_CLASSES = [
  null,
  '',
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'app:1',
  'org.example.App\n[FAKE LOG]',
];

export function runCorpusChecks(validateAndLoadFn, restoreFn) {
  let failures = 0;
  const rng = createRng();

  for (const payload of ADVERSARIAL_JSON_CORPUS) {
    try {
      const state = validateAndLoadFn(payload);
      const win = createMockMetaWindow({
        wmClass:
          ADVERSARIAL_WM_CLASSES[
            Math.floor(rng() * ADVERSARIAL_WM_CLASSES.length)
          ],
      });
      restoreFn(state, [win], '1920x1080');
    } catch (err) {
      failures++;
      console.error(`[FAIL] Payload=${payload} -> ${err.stack || err.message}`);
    }
  }

  if (failures > 0) {
    console.error(`QA fuzz harness detected ${failures} invariant violations.`);
    GLib.setenv('QA_FAILED', '1', true);
  }
  return failures === 0;
}
```

---

## 4. Consolidated Findings by Severity

### CRITICAL

No standalone arbitrary code/command execution, lock-screen authentication bypass, or host privilege escalation was confirmed in the runtime extension files.

---

### HIGH

#### `[HIGH-01]` Active Privileged Compositor Hooks on Lock Screen (`unlock-dialog`) Combined with Unconditional Window Activation and Non-Private Window Title Persistence

- **Location:** `metadata.json:9`, `extension.js:100-107`, `extension.js:133-139`, `src/helpers/window.js:54`, `src/helpers/window.js:130-138`, `src/helpers/windowStates.js:62`, `src/helpers/windowStates.js:158-163`
- **Verbatim Evidence:**
  ```json
    "session-modes": ["user", "unlock-dialog"]
  ```
  ```js
    _handleWorkspaceChanged(window) {
      const workspace = window.get_workspace();
      if (workspace) {
        workspace.activate(global.get_current_time());
      }
      this._scheduleSave();
    }
  ```
  ```js
  this._title = windowData.get_title();
  ```
  ```js
  // Focus the restored window, necessary for multi-workspace support
  if (!this._minimized) {
    const workspace = currentWindow.get_workspace();
    const currentTime = global.get_current_time();
    if (workspace) workspace.activate(currentTime);

    currentWindow.activate(currentTime);
  }
  ```
  ```js
      this._file.replace_contents_async(
        bytes.get_data(),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null,
  ```
- **Mechanism & Impact:**
  1. Declaring `"unlock-dialog"` in `metadata.json:9` prevents GNOME Shell from calling `disable()` when the user locks the screen. All `global.display` and `Meta.Window` signal handlers remain live during screen lock, and neither `extension.js` nor `src/helpers/` checks `Main.sessionMode.isLocked`.
  2. Any background window created or moved across workspaces while locked invokes `Window.prototype.restore` (`src/helpers/window.js:113-138`) or `_handleWorkspaceChanged` (`extension.js:133-139`), executing `unminimize()`, `make_fullscreen()`, `make_above()`, `workspace.activate()`, and `currentWindow.activate()` while the screen is locked.
  3. Under EGO Review Guidelines, extensions that manage normal desktop windows must use `"session-modes": ["user"]` only; unjustified `"unlock-dialog"` inclusion is an immediate EGO rejection.
  4. Furthermore, `new Window(window)` records `windowData.get_title()` (`src/helpers/window.js:54`) — which is **never used anywhere in state comparison or restoration** — and `saveToFile()` persists cumulative historical window titles for every app ever opened (even while locked) into `~/.config/gnome-window-state-manager.json` without `Gio.FileCreateFlags.PRIVATE` (`0600`), exposing potentially sensitive titles (email subjects, vault names, private URLs) under permissive `umask` defaults (`0644`/`0664`).
- **Remediation:**
  Remove `"unlock-dialog"` from `metadata.json:9` (which also automatically triggers `disable()` on lock and `enable()` + initial restore on unlock), stop serializing unused `_title`, and enforce `Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION` (`0600`):
  ```diff
  --- a/metadata.json
  +++ b/metadata.json
  @@ -6,5 +6,5 @@
     "settings-schema": "org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager",
     "shell-version": ["49", "50", "51"],
     "version": 1,
  -  "session-modes": ["user", "unlock-dialog"]
  +  "session-modes": ["user"]
   }
  ```
  ```diff
  --- a/src/helpers/window.js
  +++ b/src/helpers/window.js
  @@ -51,7 +51,6 @@ export class Window {
           typeof windowData.get_stable_sequence === 'function'
             ? windowData.get_stable_sequence()
             : null;
  -      this._title = windowData.get_title();
         this._wm_class =
           typeof windowData.get_wm_class === 'function'
             ? windowData.get_wm_class()
  ```
  ```diff
  --- a/src/helpers/windowStates.js
  +++ b/src/helpers/windowStates.js
  @@ -159,7 +159,8 @@ export class WindowStates {
         bytes.get_data(),
         null,
         false,
  -      Gio.FileCreateFlags.REPLACE_DESTINATION,
  +      Gio.FileCreateFlags.PRIVATE |
  +        Gio.FileCreateFlags.REPLACE_DESTINATION,
         this._cancellable,
         (file, res) => {
  ```

---

#### `[HIGH-02]` Unprotected Plain-Object Prototype Key Collision via Untrusted `WM_CLASS` (`app_id`) Causes Session-Wide Restoration DoS (`TypeError`)

- **Location:** `src/helpers/windowStates.js:63`, `src/helpers/windowStates.js:74-78`, `src/helpers/windowStates.js:113-135`
- **Verbatim Evidence:**
  ```js
  const currentLayout = this.windowStates[displaySizeKey] || {};
  const appCounts = {};
  ```
  ```js
      for (const { window } of windows) {
        const wmClass = window.get_wm_class() || 'unknown';
        appCounts[wmClass] = (appCounts[wmClass] || 0) + 1;

        const persistentKey = `${wmClass}:${appCounts[wmClass]}`;
        const existing = currentLayout[persistentKey];
  ```
  ```js
  // Group windows by class with pre-cached sequence numbers
  const windowsByClass = {};
  for (const window of allWindows) {
    const wmClass = window.get_wm_class() || 'unknown';
    if (!windowsByClass[wmClass]) windowsByClass[wmClass] = [];
    windowsByClass[wmClass].push({
      window,
      seq: window.get_stable_sequence?.() ?? 0,
    });
  }
  ```
- **Mechanism & Impact:**
  `window.get_wm_class()` is controlled by any unprivileged or sandboxed Wayland (`xdg_toplevel.set_app_id`) or X11 (`WM_CLASS`) client. Because `windowsByClass` (`line 113`) and `appCounts` (`line 63`) are ordinary `{}` objects inheriting from `Object.prototype`:
  - Setting `WM_CLASS` to `"constructor"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"`, `"isPrototypeOf"`, `"propertyIsEnumerable"`, `"toLocaleString"`, or `"__proto__"` makes `windowsByClass[wmClass]` evaluate to the inherited `Object.prototype` function/object (truthy), skipping `windowsByClass[wmClass] = []` (`line 116`) and throwing `TypeError: windowsByClass[wmClass].push is not a function` (`line 117`) on the GNOME Shell main thread during every `restoreWindowPositions()` call, breaking restoration for all windows in the session (Chain 1).
  - In `saveWindowPositions()` (`line 75`), `appCounts[wmClass]` resolves to the inherited function/object and concatenates `"1"` (`"function toString() { [native code] }1"`).
  - Additionally, `wmClass` containing `":"` (e.g., `"foo:1"` index `1` -> `"foo:1:1"`) or `Object.prototype` lookups on `currentLayout` / `savedLayout` (`lines 78, 134`) lack `Object.hasOwn` / null-prototype protection.
- **Remediation:**
  Use `Map` for dynamic `wmClass` grouping/counting and `Object.hasOwn` (or `Object.create(null)`) for dictionary lookups:
  ```diff
  --- a/src/helpers/windowStates.js
  +++ b/src/helpers/windowStates.js
  @@ -59,8 +59,10 @@ export class WindowStates {
       const displaySizeKey = this.getWindowSizeKey();

       // Merge with existing data so we don't lose windows that are currently closed
  -    const currentLayout = this.windowStates[displaySizeKey] || {};
  -    const appCounts = {};
  +    const currentLayout = Object.hasOwn(this.windowStates, displaySizeKey)
  +      ? this.windowStates[displaySizeKey]
  +      : Object.create(null);
  +    const appCounts = new Map();

       // Get windows and SORT them by stable_sequence
       // Pre-cache sequence numbers to avoid repeated GObject introspection calls during sorting
  @@ -72,10 +74,11 @@ export class WindowStates {

       for (const { window } of windows) {
         const wmClass = window.get_wm_class() || 'unknown';
  -      appCounts[wmClass] = (appCounts[wmClass] || 0) + 1;
  +      const count = (appCounts.get(wmClass) ?? 0) + 1;
  +      appCounts.set(wmClass, count);

  -      const persistentKey = `${wmClass}:${appCounts[wmClass]}`;
  -      const existing = currentLayout[persistentKey];
  +      const persistentKey = `${wmClass}:${count}`;
  +      const existing = Object.hasOwn(currentLayout, persistentKey) ? currentLayout[persistentKey] : null;

         if (!existing || !Window.isStateEqual(existing, window)) {
  @@ -99,7 +102,9 @@ export class WindowStates {
     restoreWindowPositions() {
       Logger.debug(`Attempting to restore window positions...`);
       const displaySizeKey = this.getWindowSizeKey();
  -    const savedLayout = this.windowStates[displaySizeKey];
  +    const savedLayout = Object.hasOwn(this.windowStates, displaySizeKey)
  +      ? this.windowStates[displaySizeKey]
  +      : null;

       if (!savedLayout) {
         Logger.debug(`No saved layout found for resolution ${displaySizeKey}`);
  @@ -110,28 +115,24 @@ export class WindowStates {
       const allWindows = this._getWindows();

       // Group windows by class with pre-cached sequence numbers
  -    const windowsByClass = {};
  +    const windowsByClass = new Map();
       for (const window of allWindows) {
         const wmClass = window.get_wm_class() || 'unknown';
  -      if (!windowsByClass[wmClass]) windowsByClass[wmClass] = [];
  -      windowsByClass[wmClass].push({
  +      let group = windowsByClass.get(wmClass);
  +      if (!group) {
  +        group = [];
  +        windowsByClass.set(wmClass, group);
  +      }
  +      group.push({
           window,
           seq: window.get_stable_sequence?.() ?? 0,
         });
       }

  -    // Sort each group by stable sequence in pure JS
  -    for (const wmClass in windowsByClass) {
  -      windowsByClass[wmClass].sort((a, b) => a.seq - b.seq);
  -    }
  -
  -    // Iterate directly through grouped windows to avoid secondary search loops and indexOf lookups
  -    for (const wmClass in windowsByClass) {
  -      const sameAppWindows = windowsByClass[wmClass];
  +    for (const [wmClass, sameAppWindows] of windowsByClass) {
  +      sameAppWindows.sort((a, b) => a.seq - b.seq);
         for (let i = 0; i < sameAppWindows.length; i++) {
           const { window } = sameAppWindows[i];
           const persistentKey = `${wmClass}:${i + 1}`;
  -        const rawSaved = savedLayout[persistentKey];
  +        const rawSaved = Object.hasOwn(savedLayout, persistentKey) ? savedLayout[persistentKey] : null;
  ```

---

#### `[HIGH-03]` Unvalidated Synchronous State Deserialization, `Object.assign` Prototype/Method Clobbering, and Unbounded/FIFO File Read Freeze on Compositor Main Thread

- **Location:** `src/helpers/windowStates.js:43`, `src/helpers/windowStates.js:182-204`, `src/helpers/window.js:33-35`, `src/helpers/window.js:61-63`, `src/helpers/window.js:66-75`, `src/helpers/window.js:155-164`, `src/helpers/window.js:210-221`
- **Verbatim Evidence:**
  ```js
      try {
        if (GLib.file_test(this.savePath, GLib.FileTest.EXISTS)) {
          const [success, contents] = GLib.file_get_contents(this.savePath);
          if (success) {
            // GLib returns a Uint8Array/Bytes in some environments, ensure it's a string
            const decoder = new TextDecoder(); // eslint-disable-line
            const parsedContents = JSON.parse(decoder.decode(contents));

            Logger.timeEnd('loadFromFile');
            return parsedContents;
          }
        }
      } catch (e) {
  ```
  ```js
      if (windowData.get_frame_rect) {
        ...
      } else {
        // If we passed a plain object (loaded from JSON)
        Object.assign(this, windowData);
      }
  ```
  ```js
  const currentWorkspace = window.get_workspace();
  if (
    workspaceIndex < wsCount &&
    (!currentWorkspace || workspaceIndex !== currentWorkspace.index())
  ) {
    window.change_workspace_by_index(workspaceIndex, true);
  }
  ```
- **Mechanism & Impact:**
  1. **Compositor Main-Thread Freeze / OOM (`src/helpers/windowStates.js:186-187`):** `GLib.file_test` + `GLib.file_get_contents` runs synchronously on the Mutter compositor thread during `enable()`, with a TOCTOU race and no file-type (`REGULAR`), symlink (`NOFOLLOW_SYMLINKS`), or size cap check. If `~/.config/gnome-window-state-manager.json` is a FIFO (`mkfifo`) or oversized file, `gnome-shell` freezes completely.
  2. **Root/Entry Schema Absence (`src/helpers/windowStates.js:191-194`, `src/helpers/window.js:68-74`):** `JSON.parse("null")` or `JSON.parse("[]")` returns `null` or an `Array` to `this.windowStates`, crashing `this.windowStates[displaySizeKey]` (`src/helpers/windowStates.js:62,102`). An entry missing `_rect` crashes `savedState._rect.x` (`src/helpers/window.js:69`). An entry containing `"get_frame_rect": true` enters the `Meta.Window` branch (`src/helpers/window.js:35`) and throws `TypeError: windowData.get_frame_rect is not a function`.
  3. **Prototype & Method Clobbering (`src/helpers/window.js:62`):** `Object.assign(this, windowData)` copies `"__proto__"` (invoking the `Object.prototype.__proto__` setter on `this`, detaching `Window.prototype`) and overwrites any own property matching `Window.prototype` methods (`"restore"`, `"_moveResizeFrame"`, `"_equalRect"`, `"_configureWorkspace"`).
  4. **C Binding Marshalling Violations (`src/helpers/window.js:155-164, 215-220`):** `_moveResizeFrame` passes unvalidated coordinates/dimensions (`NaN`, strings, `<= 0` width/height, `> INT32_MAX`) to `move_frame` / `move_resize_frame`, and `_configureWorkspace` allows negative or non-integer `workspaceIndex` (`-1 < wsCount`, `null < wsCount`) into `window.change_workspace_by_index`.
- **Remediation:**
  Replace synchronous `GLib.file_get_contents` with bounded async `Gio.File` loading (verifying `Gio.FileType.REGULAR` and max byte size, e.g., 1 MiB) before scheduling initial refresh, and strictly whitelist/validate deserialized fields in `Window`:
  ```diff
  --- a/src/helpers/window.js
  +++ b/src/helpers/window.js
  @@ -32,9 +32,21 @@ import { Logger } from './logger.js';
   export class Window {
  +  static isValidSavedEntry(entry) {
  +    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  +    const r = entry._rect;
  +    if (!r || typeof r !== 'object') return false;
  +    const isInt32 = (n) =>
  +      Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
  +    return (
  +      isInt32(r.x) &&
  +      isInt32(r.y) &&
  +      isInt32(r.width) &&
  +      isInt32(r.height) &&
  +      r.width > 0 &&
  +      r.height > 0
  +    );
  +  }
  +
     constructor(windowData) {
       // If we passed a MetaWindow object
  -    if (windowData.get_frame_rect) {
  +    if (windowData && typeof windowData.get_frame_rect === 'function') {
         const rect = windowData.get_frame_rect();
  @@ -60,13 +72,26 @@ export class Window {
         this._workspace = windowData.get_workspace?.()?.index?.() ?? 0;
       } else {
  -      // If we passed a plain object (loaded from JSON)
  -      Object.assign(this, windowData);
  +      // Explicitly whitelist primitive fields to prevent prototype/method shadowing
  +      this._above = Boolean(windowData?._above);
  +      this._fullscreen = Boolean(windowData?._fullscreen);
  +      this._maximized = Number.isInteger(windowData?._maximized)
  +        ? windowData._maximized & (Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL)
  +        : 0;
  +      this._minimized = Boolean(windowData?._minimized);
  +      this._on_all_workspaces = Boolean(windowData?._on_all_workspaces);
  +      this._rect = {
  +        x: Math.trunc(windowData._rect.x),
  +        y: Math.trunc(windowData._rect.y),
  +        width: Math.trunc(windowData._rect.width),
  +        height: Math.trunc(windowData._rect.height),
  +      };
  +      this._stable_sequence = Number.isInteger(windowData?._stable_sequence)
  +        ? windowData._stable_sequence
  +        : null;
  +      this._wm_class = typeof windowData?._wm_class === 'string' ? windowData._wm_class : 'unknown';
  +      this._workspace =
  +        Number.isInteger(windowData?._workspace) && windowData._workspace >= 0
  +          ? windowData._workspace
  +          : 0;
       }
     }

     static isStateEqual(savedState, metaWindow) {
  +    if (!Window.isValidSavedEntry(savedState)) return false;
       const rect = metaWindow.get_frame_rect();
  @@ -212,6 +237,8 @@ export class Window {
       const wsCount = global.workspace_manager.n_workspaces;

       const currentWorkspace = window.get_workspace();
       if (
  +      Number.isInteger(workspaceIndex) &&
  +      workspaceIndex >= 0 &&
         workspaceIndex < wsCount &&
         (!currentWorkspace || workspaceIndex !== currentWorkspace.index())
       ) {
  ```
  And in `src/helpers/windowStates.js`, load asynchronously via `query_info_async` (`Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS`, checking `info.get_file_type() === Gio.FileType.REGULAR` and `info.get_size() <= 1048576`) + `load_contents_async` with `this._cancellable`, sanitizing the parsed root into a `Object.create(null)` map containing only valid `WxH` objects and `Window.isValidSavedEntry` entries.

---

#### `[HIGH-04]` Pre-`first-frame` and Pre-Timeout Unmanaged Window/Actor Race Leaks `Meta.WindowActor` & `Meta.Window` References and Disconnects Disposed Actors in `disable()`

- **Location:** `extension.js:115-123`, `extension.js:150-159`, `extension.js:190-224`, `extension.js:245-252`
- **Verbatim Evidence:**
  ```js
  const actor = window.get_compositor_private();
  if (actor) {
    const signalId = actor.connect('first-frame', () => {
      this._creationSignalIds.delete(actor);
      actor.disconnect(signalId);
      this._onWindowReady(window);
    });
    this._creationSignalIds.set(actor, signalId);
  }
  ```
  ```js
  const timeoutId = GLib.timeout_add(
    GLib.PRIORITY_DEFAULT,
    this.delayWindowResizeSignals,
    () => {
      this._creationTimeouts.delete(timeoutId);
      this._monitorWindow(window);
      return GLib.SOURCE_REMOVE;
    }
  );
  this._creationTimeouts.add(timeoutId);
  ```
  ```js
    _clearCreationSignals() {
      if (this._creationSignalIds) {
        for (const [actor, id] of this._creationSignalIds) {
          actor.disconnect(id);
        }
        this._creationSignalIds.clear();
      }
    }
  ```
- **Mechanism & Impact:**
  1. **Pre-`first-frame` Destroy Leak & Disposed Disconnect:** Short-lived X11/Wayland windows (clipboard utilities, splash checks, aborted startups) frequently close/unmanage before painting a `'first-frame'`. Because neither `actor` `'destroy'` nor `window` `'unmanaged'` is connected in `_handleWindowCreated`, `'first-frame'` never fires and `[actor, signalId]` leaks permanently in `this._creationSignalIds`. When `disable()` subsequently runs `_clearCreationSignals()` (`extension.js:248`), calling `actor.disconnect(id)` on already-disposed `Meta.WindowActor` instances triggers critical GJS disposed-object errors. Moreover, if `_handleWindowCreated` runs twice for the same `actor`, `this._creationSignalIds.set(actor, signalId)` (`line 122`) silently overwrites the previous `signalId`.
  2. **Post-`first-frame` 200ms Unmanaged Window Race:** If `window` closes during the `delayWindowResizeSignals` (default `200` ms) timeout (`lines 150-159`), `'unmanaged'` has **already fired**. When the timeout callback runs `this._monitorWindow(window)` (`line 155`), it either calls `Meta.Window` methods on a disposed C object or attaches 12 signals (`lines 197-221`) to an unmanaged window whose `'unmanaged'` cleanup handler (`line 197`) will never fire again, leaking the dead `Meta.Window` in `this._windowSignals` for the remainder of the session.
- **Remediation:**
  Clean up creation tracking on `actor` `'destroy'`, and track `'unmanaged'` before the `delayWindowResizeSignals` timeout (or verify `window.get_compositor_private() !== null` before monitoring):
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -114,12 +114,22 @@ export default class WindowStateManager extends Extension {

       const actor = window.get_compositor_private();
       if (actor) {
  -      const signalId = actor.connect('first-frame', () => {
  +      if (this._creationSignalIds.has(actor)) return;
  +      const cleanup = () => {
  +        const ids = this._creationSignalIds.get(actor);
  +        if (!ids) return;
           this._creationSignalIds.delete(actor);
  -        actor.disconnect(signalId);
  +        actor.disconnect(ids.firstFrameId);
  +        actor.disconnect(ids.destroyId);
  +      };
  +      const firstFrameId = actor.connect('first-frame', () => {
  +        cleanup();
           this._onWindowReady(window);
         });
  -      this._creationSignalIds.set(actor, signalId);
  +      const destroyId = actor.connect('destroy', () => {
  +        cleanup();
  +      });
  +      this._creationSignalIds.set(actor, { firstFrameId, destroyId });
       } else {
         Logger.debug(
           'Window first-frame signal not available, using fallback instead.'
  @@ -152,7 +162,9 @@ export default class WindowStateManager extends Extension {
         this.delayWindowResizeSignals,
         () => {
           this._creationTimeouts.delete(timeoutId);
  -        this._monitorWindow(window);
  +        if (window.get_compositor_private()) {
  +          this._monitorWindow(window);
  +        }
           return GLib.SOURCE_REMOVE;
         }
       );
  @@ -245,8 +257,9 @@ export default class WindowStateManager extends Extension {
     _clearCreationSignals() {
       if (this._creationSignalIds) {
  -      for (const [actor, id] of this._creationSignalIds) {
  -        actor.disconnect(id);
  +      for (const [actor, ids] of this._creationSignalIds) {
  +        actor.disconnect(ids.firstFrameId);
  +        actor.disconnect(ids.destroyId);
         }
         this._creationSignalIds.clear();
       }
  ```

---

### MEDIUM

#### `[MED-01]` Broken Reset Button in Preferences Throws Uncaught `TypeError: this.enableLoggingSwitch.set_value is not a function`

- **Location:** `prefs.js:88-92`, `prefs.js:111-127`, `prefs.js:186-204`
- **Verbatim Evidence:**
  ```js
  this.enableLoggingSwitch = this.addBooleanSwitch(
    group2,
    'Enable Logging',
    settingsData.ENABLE_LOGGING
  );
  ```
  ```js
        this.saveToFileDelaySlider.set_value(
          settingsData.DELAY_SAVE_TO_FILE.get()
        );
        this.enableLoggingSwitch.set_value(settingsData.ENABLE_LOGGING.get());
      });
  ```
- **Mechanism & Impact:**
  `addBooleanSwitch` returns a `Gtk.Switch` instance (`prefs.js:187,203`), which exposes `set_active(boolean)` (`prefs.js:188`), **not** `set_value(...)`. Clicking the Reset button in the Preferences header bar unconditionally throws `TypeError: this.enableLoggingSwitch.set_value is not a function` and leaves the switch visually out of sync with GSettings. Additionally, lines `112-115` hardcode magic defaults (`0`, `200`, `5000`, `false`) instead of calling `settings.reset(key)`.
- **Remediation:**
  Use `set_active(...)` (or preferably bind `Adw.SwitchRow` via `Gio.Settings.bind` and call `settings.reset(key)`):
  ```diff
  --- a/prefs.js
  +++ b/prefs.js
  @@ -123,7 +123,7 @@ export default class Prefs extends ExtensionPreferences {
         this.saveToFileDelaySlider.set_value(
           settingsData.DELAY_SAVE_TO_FILE.get()
         );
  -      this.enableLoggingSwitch.set_value(settingsData.ENABLE_LOGGING.get());
  +      this.enableLoggingSwitch.set_active(settingsData.ENABLE_LOGGING.get());
       });
  ```

---

#### `[MED-02]` Monitor Hotplug / Display Layout Change (`monitors-changed`) Never Connected; Hotplug Events Overwrite Saved Layouts Instead of Restoring Them

- **Location:** `extension.js:61`, `extension.js:96-108`, `extension.js:201-219`, `extension.js:292-304`
- **Verbatim Evidence:**
  ```js
  this.lastRefreshedSize = this.windowStates.getWindowSizeKey();
  ```
  ```js
    _connectSignals() {
      this._signals = [];

      // Watch for new windows being opened to restore their specific positions
      this._signals.push(
        global.display.connect('window-created', this._onWindowCreated)
      );

      // Watch for windows being moved/resized to save state
      this._signals.push(
        global.display.connect('grab-op-end', this._onGrabOpEnd)
      );
    }
  ```
  ```js
    _refreshState() {
      Logger.time('_refreshState');

      if (!this.windowStates) return;

      const currentSize = this.windowStates.getWindowSizeKey();

      // Always attempt restore when triggered by window creation or startup
      this.windowStates.restoreWindowPositions();
      this.lastRefreshedSize = currentSize;

      Logger.timeEnd('_refreshState');
    }
  ```
- **Mechanism & Impact:**
  Despite the extension's core purpose (`README.md:10` — restoring window positions when a laptop is docked/undocked), **no monitor-change or display-size-change signal is connected anywhere**. `this.lastRefreshedSize` is written at `extension.js:61` and `extension.js:301` and **never read**. Worse: when a monitor is connected or disconnected, Mutter automatically relocates open windows onto the new monitor geometry, emitting `'position-changed'` and `'size-changed'` on each monitored `Meta.Window` (`extension.js:203-204`). Those signals call `_scheduleSave()` (`extension.js:271`), which after `delaySaveToFile` (default 5s) **overwrites the saved layout for the new `displaySizeKey` with Mutter's post-hotplug positions** without ever calling `restoreWindowPositions()`.
- **Remediation:**
  Connect `Main.layoutManager.connect('monitors-changed', ...)` (disconnecting it in `disable()`), cancel any pending save when `getWindowSizeKey()` !== `this.lastRefreshedSize`, and schedule `_scheduleRefresh('Monitors Changed')`:
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -30,6 +30,7 @@ import Meta from 'gi://Meta';
   import GLib from 'gi://GLib';

   import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
  +import * as Main from 'resource:///org/gnome/shell/ui/main.js';
  @@ -105,6 +106,15 @@ export default class WindowStateManager extends Extension {
       this._signals.push(
         global.display.connect('grab-op-end', this._onGrabOpEnd)
       );
  +
  +    this._monitorsChangedId = Main.layoutManager.connect(
  +      'monitors-changed',
  +      () => {
  +        if (this._savePending) {
  +          GLib.source_remove(this._savePending);
  +          this._savePending = null;
  +        }
  +        this._scheduleRefresh('Monitors Changed', 500);
  +      }
  +    );
     }
  @@ -168,6 +178,10 @@ export default class WindowStateManager extends Extension {
         }
         this._signals = null;
       }
  +    if (this._monitorsChangedId) {
  +      Main.layoutManager.disconnect(this._monitorsChangedId);
  +      this._monitorsChangedId = null;
  +    }
     }
  ```

---

#### `[MED-03]` Opening Any New Window Re-Restores All Open Windows Against Unsaved In-Memory State, Reverting User Moves and Stealing Focus/Workspaces

- **Location:** `extension.js:48`, `extension.js:146-147`, `src/helpers/windowStates.js:99-144`, `src/helpers/window.js:131-137`, `prefs.js:75-83`
- **Verbatim Evidence:**
  ```js
  // Restore position immediately (200ms delay for stability)
  this._scheduleRefresh('Window Created', this.delayWindowCreatedRefresh);
  ```
  ```js
  // Match against saved layout; avoid allocating Window instance if state is already equal
  if (rawSaved && !Window.isStateEqual(rawSaved, window)) {
    Logger.debug(`Restoring instance ${i + 1} of '${wmClass}'`);
    const savedState = new Window(rawSaved);
    savedState.restore(window);
  }
  ```
- **Mechanism & Impact:**
  `delaySaveToFile` defaults to `5000` ms (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:20`) and can be set up to `600000` ms (10 minutes, `prefs.js:80`). During that entire debounce window after a user moves, resizes, maximizes, or switches workspaces of Window A, `this.windowStates` in memory still holds Window A's **old** state. If the user opens any unrelated Window B before `_handleSaveTimeout` fires, `_onWindowReady` (`extension.js:147`) runs a global `restoreWindowPositions()` across **all open windows**, snapping Window A back to its stale saved position and calling `currentWindow.activate(currentTime)` (`src/helpers/window.js:136`) — **stealing keyboard focus and switching workspaces away from the newly opened Window B**, while resetting the save timer so the user's manual move is permanently lost.
- **Remediation:**
  Add a targeted `restoreWindow(targetWindow)` method on `WindowStates` invoked from `_onWindowReady(window)` so newly created windows only restore their own saved slot (`${wmClass}:${instanceIndex}`) rather than re-applying stale layouts to already-open windows:
  ```diff
  --- a/src/helpers/windowStates.js
  +++ b/src/helpers/windowStates.js
  @@ -99,6 +99,28 @@ export class WindowStates {
       this.saveToFile();
     }

  +  restoreSingleWindow(targetWindow) {
  +    const displaySizeKey = this.getWindowSizeKey();
  +    const savedLayout = Object.hasOwn(this.windowStates, displaySizeKey)
  +      ? this.windowStates[displaySizeKey]
  +      : null;
  +    if (!savedLayout) return;
  +
  +    const wmClass = targetWindow.get_wm_class() || 'unknown';
  +    const sameAppWindows = this._getWindows()
  +      .filter((w) => (w.get_wm_class() || 'unknown') === wmClass)
  +      .map((w) => ({ window: w, seq: w.get_stable_sequence?.() ?? 0 }))
  +      .sort((a, b) => a.seq - b.seq);
  +
  +    const idx = sameAppWindows.findIndex((item) => item.window === targetWindow);
  +    if (idx === -1) return;
  +
  +    const persistentKey = `${wmClass}:${idx + 1}`;
  +    const rawSaved = Object.hasOwn(savedLayout, persistentKey) ? savedLayout[persistentKey] : null;
  +    if (rawSaved && !Window.isStateEqual(rawSaved, targetWindow)) {
  +      new Window(rawSaved).restore(targetWindow);
  +    }
  +  }
  ```

---

#### `[MED-04]` `_handleWorkspaceChanged` Unconditionally Activates Destination Workspace on Any Window Workspace Change

- **Location:** `extension.js:133-139`, `extension.js:221`
- **Verbatim Evidence:**
  ```js
    _handleWorkspaceChanged(window) {
      const workspace = window.get_workspace();
      if (workspace) {
        workspace.activate(global.get_current_time());
      }
      this._scheduleSave();
    }
  ```
- **Mechanism & Impact:**
  Whenever a user moves a window to another workspace without intending to follow it (e.g., dragging a window onto another workspace thumbnail in the GNOME Overview, using "Move to Workspace Above/Below" from the window titlebar menu, or dynamic workspace compaction in Mutter), `'workspace-changed'` fires and `workspace.activate(global.get_current_time())` forcibly switches the user's active desktop to that workspace.
- **Remediation:**
  Remove the forced `workspace.activate(...)` call from `_handleWorkspaceChanged` and connect `'workspace-changed'` directly to `this._onWindowStateChange`:
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -65,7 +65,6 @@ export default class WindowStateManager extends Extension {
       this._onGrabOpEnd = this._scheduleSave.bind(this);
       this._onWindowDestroy = this._handleWindowDestroy.bind(this);
       this._onWindowStateChange = this._scheduleSave.bind(this);
  -    this._onWorkspaceChanged = this._handleWorkspaceChanged.bind(this);
       this._onSaveTimeout = this._handleSaveTimeout.bind(this);
       this._onRefreshTimeout = this._handleRefreshTimeout.bind(this);
  @@ -130,13 +129,6 @@ export default class WindowStateManager extends Extension {
       Logger.timeEnd('_handleWindowCreated');
     }

  -  _handleWorkspaceChanged(window) {
  -    const workspace = window.get_workspace();
  -    if (workspace) {
  -      workspace.activate(global.get_current_time());
  -    }
  -    this._scheduleSave();
  -  }
  -
     _onWindowReady(window) {
  @@ -218,7 +210,7 @@ export default class WindowStateManager extends Extension {
         signals.push(window.connect(signal, this._onWindowStateChange));
       });

  -    signals.push(window.connect('workspace-changed', this._onWorkspaceChanged));
  +    signals.push(window.connect('workspace-changed', this._onWindowStateChange));

       this._windowSignals.set(window, signals);
     }
  ```

---

#### `[MED-05]` Incomplete `disable()` Cleanup Retains `Gio.Settings` Closure Reference (`this.settingsData`), Bound Closures, Static Logger State, and Uncancelled Async File Writes (EGO Blocker)

- **Location:** `extension.js:43-71`, `extension.js:83-94`, `extension.js:169`, `src/helpers/windowStates.js:146-180`, `src/helpers/logger.js:30-48`
- **Verbatim Evidence:**
  ```js
    disable() {
      this._disconnectSignals();
      this._disconnectWindowSignals();
      this._clearTimeouts();
      this._clearCreationSignals();

      this.windowStates = null;
      this._windowSignals = null;
      this._creationTimeouts = null;
      this._creationSignalIds = null;
      Logger.info('Extension disabled.');
    }
  ```
  ```js
      this._file.replace_contents_async(
        bytes.get_data(),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null,
        (file, res) => {
  ```
- **Mechanism & Impact:**
  1. **Retained `Gio.Settings` GObject (`extension.js:43`):** `this.settingsData` stores closures capturing the `Gio.Settings` instance returned by `this.getSettings()` (`src/settings/data.js:44-55`) and is **not nulled in `disable()`**. Retaining `Gio.Settings` references after `disable()` is a standard EGO review rejection.
  2. **Uncancelled Async Write & Race Across `disable()`/`enable()` (`src/helpers/windowStates.js:163, 171-176`):** `WindowStates` passes `null` instead of a `Gio.Cancellable` to `replace_contents_async`. If `disable()` runs while a write is in flight, the callback runs after `disable()`, can initiate another `this.saveToFile()` when `this._saveQueued` is `true`, and races with a newly enabled `WindowStates` instance reading/writing the same file.
  3. **Residual Instance & Static Properties:** `this._signals` (left as `[]` at `extension.js:169`), `this.lastRefreshedSize`, `this.delayWindowCreatedRefresh`, `this.delayWindowResizeSignals`, `this.delaySaveToFile`, all bound callbacks (`this._onWindowCreated`, `this._onGrabOpEnd`, `this._onWindowDestroy`, `this._onWindowStateChange`, `this._onWorkspaceChanged`, `this._onSaveTimeout`, `this._onRefreshTimeout` at `extension.js:64-70`), and `Logger.LOG_NAME` / `Logger.LOG_LEVEL` (`src/helpers/logger.js:30-33`) remain set after `disable()`.
- **Remediation:**
  Add `WindowStates.prototype.destroy()` with a `Gio.Cancellable`, call `this.windowStates?.destroy()` in `disable()`, null out `this._settings`, `this.settingsData`, `this._signals`, and all bound handlers, and reset `Logger` static fields:
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -86,10 +86,25 @@ export default class WindowStateManager extends Extension {
       this._clearTimeouts();
       this._clearCreationSignals();

  +    this.windowStates?.destroy();
       this.windowStates = null;
  +    this._settings = null;
  +    this.settingsData = null;
  +    this._signals = null;
       this._windowSignals = null;
       this._creationTimeouts = null;
       this._creationSignalIds = null;
  +    this.lastRefreshedSize = null;
  +    this._onWindowCreated = null;
  +    this._onGrabOpEnd = null;
  +    this._onWindowDestroy = null;
  +    this._onWindowStateChange = null;
  +    this._onWorkspaceChanged = null;
  +    this._onSaveTimeout = null;
  +    this._onRefreshTimeout = null;
       Logger.info('Extension disabled.');
  +    Logger.destroy();
     }
  ```
  And in `src/helpers/windowStates.js`: instantiate `this._cancellable = new Gio.Cancellable()` in `constructor()`, pass `this._cancellable` to `replace_contents_async`, guard `if (this._cancellable?.is_cancelled()) return;` before queued re-saves, and cancel/null `this._cancellable` in `destroy()`.

---

#### `[MED-06]` Signed Integer `GSettings` Delay Keys Lack `<range>` Constraints and Runtime Validation, Allowing `guint32` Marshalling Exceptions in `GLib.timeout_add`

- **Location:** `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:7-23`, `extension.js:44-48`, `extension.js:150-158`, `extension.js:258-262`, `extension.js:277-281`
- **Verbatim Evidence:**
  ```xml
      <key type="i" name="delay-window-created-refresh">
        <default>0</default>
        <summary>Window Created Refresh Delay (ms)</summary>
        <description />
      </key>

      <key type="i" name="delay-window-resize-signals">
        <default>200</default>
        <summary>Window Resize Signals Delay (ms)</summary>
        <description />
      </key>

      <key type="i" name="delay-save-to-file">
        <default>5000</default>
        <summary>Save to File Delay (ms)</summary>
        <description />
      </key>
  ```
- **Mechanism & Impact:**
  All three delay keys are declared as unconstrained signed 32-bit integers (`type="i"`). While `prefs.js:57-83` restricts its sliders to `0..1000` and `100..600000`, `dconf` / `gsettings` accepts any negative integer down to `-2147483648`. Passing a negative integer into `GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, ...)` (`extension.js:150,258,277`), which requires an unsigned 32-bit `guint` interval, throws a GJS marshalling `Error: value is out of range for guint32` on every window creation or state-change signal.
- **Remediation:**
  Add `<range min="..." max="..."/>` elements in the schema XML matching `prefs.js` bounds and clamp values defensively in JS (`Math.clamp` / `Math.min(Math.max(...))`):
  ```diff
  --- a/schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml
  +++ b/schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml
  @@ -5,19 +5,22 @@
       path="/org/gnome/shell/extensions/com/github/kyleabaker/gnome-window-state-manager/"
     >
       <key type="i" name="delay-window-created-refresh">
  +      <range min="0" max="1000" />
         <default>0</default>
         <summary>Window Created Refresh Delay (ms)</summary>
  -      <description />
  +      <description>Delay in milliseconds after window creation before restoring geometry.</description>
       </key>

       <key type="i" name="delay-window-resize-signals">
  +      <range min="0" max="1000" />
         <default>200</default>
         <summary>Window Resize Signals Delay (ms)</summary>
  -      <description />
  +      <description>Delay in milliseconds after window readiness before attaching state listeners.</description>
       </key>

       <key type="i" name="delay-save-to-file">
  +      <range min="100" max="600000" />
         <default>5000</default>
         <summary>Save to File Delay (ms)</summary>
  -      <description />
  +      <description>Debounce delay in milliseconds before writing updated window states to disk.</description>
       </key>
  ```

---

#### `[MED-07]` `GSettings` Values Read Only Once in `enable()`; Runtime Preferences Changes Have Zero Effect Until Extension Reload

- **Location:** `extension.js:43-55`, `prefs.js:57-93`
- **Verbatim Evidence:**
  ```js
  this.settingsData = createSettingsData(this.getSettings());
  this.delayWindowCreatedRefresh =
    this.settingsData.DELAY_WINDOW_CREATED_REFRESH.get();
  this.delayWindowResizeSignals =
    this.settingsData.DELAY_WINDOW_RESIZE_SIGNALS.get();
  this.delaySaveToFile = this.settingsData.DELAY_SAVE_TO_FILE.get();

  const LOG_LEVEL = this.settingsData.ENABLE_LOGGING.get()
    ? LOG_LEVEL_EVERYTHING
    : LOG_LEVEL_DEFAULT;

  Logger.init(EXTENSION_LOG_NAME, LOG_LEVEL);
  ```
- **Mechanism & Impact:**
  `extension.js` never connects to `this._settings.connect('changed', ...)`. Adjusting any slider or toggling "Enable Logging" in `prefs.js` writes to `Gio.Settings`, but `WindowStateManager` continues using the stale values cached during `enable()` until the user manually disables and re-enables the extension.
- **Remediation:**
  Store `this._settings = this.getSettings()`, extract `_syncSettings()`, connect `this._settingsChangedId = this._settings.connect('changed', () => this._syncSettings())`, and disconnect + null `this._settingsChangedId` and `this._settings` in `disable()`:
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -40,18 +40,9 @@ const LOG_LEVEL_EVERYTHING = Logger.LOG_LEVELS.EVERYTHING;

   export default class WindowStateManager extends Extension {
     enable() {
  -    this.settingsData = createSettingsData(this.getSettings());
  -    this.delayWindowCreatedRefresh =
  -      this.settingsData.DELAY_WINDOW_CREATED_REFRESH.get();
  -    this.delayWindowResizeSignals =
  -      this.settingsData.DELAY_WINDOW_RESIZE_SIGNALS.get();
  -    this.delaySaveToFile = this.settingsData.DELAY_SAVE_TO_FILE.get();
  -
  -    const LOG_LEVEL = this.settingsData.ENABLE_LOGGING.get()
  -      ? LOG_LEVEL_EVERYTHING
  -      : LOG_LEVEL_DEFAULT;
  -
  -    Logger.init(EXTENSION_LOG_NAME, LOG_LEVEL);
  +    this._settings = this.getSettings();
  +    this.settingsData = createSettingsData(this._settings);
  +    this._syncSettings();
  +    this._settingsChangedId = this._settings.connect('changed', () =>
  +      this._syncSettings()
  +    );
       Logger.info('Extension enabled.');
  ```

---

#### `[MED-08]` Partial Maximization Bitmask Mismatch (`HORIZONTAL` vs `VERTICAL` vs `BOTH`) Causes Perpetual State Inequality and Repeated Full-Maximize Loops

- **Location:** `src/helpers/window.js:76-77`, `src/helpers/window.js:118`, `src/helpers/window.js:167-173`, `src/helpers/window.js:182-187`
- **Verbatim Evidence:**
  ```js
    _setMaximized(window) {
      const current = Window.getMaximizedFlags(window);
      if (current !== this._maximized) {
        if (this._maximized) window.maximize();
        else window.unmaximize();
      }
    }
  ```
  ```js
    static getMaximizedFlags(window) {
      let flags = 0;
      if (window.maximized_horizontally) flags |= Meta.MaximizeFlags.HORIZONTAL;
      if (window.maximized_vertically) flags |= Meta.MaximizeFlags.VERTICAL;
      return flags;
    }
  ```
- **Mechanism & Impact:**
  `Window.getMaximizedFlags(window)` records a 2-bit bitmask (`1` = `HORIZONTAL`, `2` = `VERTICAL`, `3` = `BOTH`), and `Window.isStateEqual` (`line 76`) compares `savedState._maximized !== Window.getMaximizedFlags(metaWindow)`. However, `_setMaximized(window)` (`lines 170-171`) calls `window.maximize()` (0 arguments — full horizontal+vertical maximize in GNOME 49+) whenever `this._maximized` is **any non-zero value** (`1` or `2`). Consequently:
  1. Saving a window that is only vertically or horizontally maximized (`_maximized === 2` or `1`) and later restoring it forces full maximization (`getMaximizedFlags === 3`).
  2. Because `2 !== 3`, `Window.isStateEqual` **permanently returns `false`** on every subsequent refresh until overwritten, repeatedly re-running `restore()` and calling `currentWindow.activate(currentTime)` (`line 136`).
  3. `[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]` Confirm whether `Meta.MaximizeFlags` and `Meta.Window.prototype.set_maximize_flags` / `unmaximize_with_flags` (or boolean full-maximization `window.is_maximized()`) are exposed in GNOME Shell 50 and 51 typelibs; in GNOME 49+, `window.maximize()` and `window.unmaximize()` take zero arguments and only represent full (`BOTH`) maximization.
- **Remediation:**
  Normalize maximization tracking to full maximization (`BOTH` = `maximized_horizontally && maximized_vertically`) unless directional maximize APIs are confirmed across all target Shell versions (`49`, `50`, `51`):
  ```diff
  --- a/src/helpers/window.js
  +++ b/src/helpers/window.js
  @@ -165,11 +165,10 @@ export class Window {
     }

     _setMaximized(window) {
  -    const current = Window.getMaximizedFlags(window);
  -    if (current !== this._maximized) {
  -      if (this._maximized) window.maximize();
  -      else window.unmaximize();
  -    }
  +    const both = Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL;
  +    const wantMaximized = (this._maximized & both) === both;
  +    const isMaximized = (Window.getMaximizedFlags(window) & both) === both;
  +    if (isMaximized !== wantMaximized) {
  +      if (wantMaximized) window.maximize();
  +      else window.unmaximize();
  +    }
     }
  ```
  (And apply the same `(savedState._maximized & both) === (Window.getMaximizedFlags(metaWindow) & both)` comparison in `Window.isStateEqual` at `src/helpers/window.js:76`.)

---

#### `[MED-09]` Asymmetric Window Filtering Between `extension.js` and `WindowStates._getWindows()` Corrupts Multi-Window Indexing with Dialogs and Transients

- **Location:** `extension.js:75-77`, `extension.js:182-188`, `src/helpers/windowStates.js:46-50`
- **Verbatim Evidence:**
  ```js
    _isValidWindow(window) {
      if (!window || typeof window.get_window_type !== 'function') return false;
      if (window.get_window_type() !== Meta.WindowType.NORMAL) return false;
      if (window.is_skip_taskbar?.()) return false;
      if (window.get_transient_for?.()) return false;
      return true;
    }
  ```
  ```js
    _getWindows() {
      return global.display
        .get_tab_list(Meta.TabList.NORMAL_ALL, null)
        .filter((w) => !w.is_skip_taskbar());
    }
  ```
- **Mechanism & Impact:**
  `Meta.TabList.NORMAL_ALL` includes `DIALOG`, `MODAL_DIALOG`, and transient child windows (e.g., "Open File", "Save As", "Preferences" dialogs) that do not set `skip_taskbar`. While `extension.js:_isValidWindow` excludes non-`NORMAL` and transient windows (`lines 184, 186`), `WindowStates._getWindows()` (`lines 46-50`) includes them! When a modal dialog sharing its parent's `wm_class` is open during `saveWindowPositions()` or `restoreWindowPositions()`, `_getWindows()` treats the dialog as `${wmClass}:2`, either overwriting a main window's saved state with a small dialog rectangle or resizing a small dialog up to full-window dimensions (and shifting real windows from `:2` to `:3`).
- **Remediation:**
  Extract a single shared `isEligibleWindow(window)` predicate in `src/helpers/window.js` and use it in both `extension.js` and `WindowStates._getWindows()`:
  ```diff
  --- a/src/helpers/windowStates.js
  +++ b/src/helpers/windowStates.js
  @@ -44,8 +44,12 @@ export class WindowStates {
     }

     _getWindows() {
       return global.display
         .get_tab_list(Meta.TabList.NORMAL_ALL, null)
  -      .filter((w) => !w.is_skip_taskbar());
  +      .filter(
  +        (w) =>
  +          w.get_window_type?.() === Meta.WindowType.NORMAL &&
  +          !w.is_skip_taskbar?.() &&
  +          !w.get_transient_for?.()
  +      );
     }
  ```

---

#### `[MED-10]` Distribution Zip Bundles 4.03 MB of Unused Marketing Assets, `README.md`, and Precompiled Schemas (EGO Rejection Blocker)

- **Location:** `tools/Makefile:30`, `tools/Makefile:80-109`, `tools/build-deprecated:38-72`
- **Verbatim Evidence:**
  ```makefile
  DIST_FILES := assets schemas src extension.js LICENSE metadata.json prefs.js README.md
  ```
  ```bash
  DIST_PATHS=("assets" "schemas" "src" "extension.js" "LICENSE" "metadata.json" "prefs.js" "README.md")
  ```
- **Mechanism & Impact:**
  `tools/Makefile:30` and `tools/build-deprecated:53` copy the entire `assets/` directory (`assets/video.webp` = 2,861,954 bytes; `assets/screenshot.png` = 1,163,335 bytes; `assets/get-it-on-ego.png` = 9,915 bytes; `assets/favicon.svg` = 1,341 bytes; `assets/favicon.png` = 416 bytes), `README.md`, and `schemas/gschemas.compiled` into the release `.zip` (4.09 MB uncompressed, 98.3% unused media). None of `assets/*` are referenced by extension code. EGO reviewers strictly reject bundles containing screenshots, screencast videos, and repository documentation bloat.
- **Remediation:**
  Remove `assets` and `README.md` from `DIST_FILES` (and prefer `gnome-extensions pack --extra-source=src --extra-source=LICENSE --out-dir=dist`):
  ```diff
  --- a/tools/Makefile
  +++ b/tools/Makefile
  @@ -27,7 +27,7 @@ GNOME_EXTENSIONS := gnome-extensions
   METADATA := metadata.json
   DIST_DIR := ./dist
   SCHEMAS_DIR := schemas
  -DIST_FILES := assets schemas src extension.js LICENSE metadata.json prefs.js README.md
  +DIST_FILES := schemas src extension.js LICENSE metadata.json prefs.js
  ```

---

#### `[MED-11]` Unpinned Automatic Major-Version Dependency Upgrade (`ncu -u && npm install`) Executed Inside `tools/build` Supply-Chain Script

- **Location:** `tools/build:1-3`, `tools/update:1-19`, `package.json:32-34`
- **Verbatim Evidence:**
  ```bash
  #!/bin/bash

  ./tools/update && make -f tools/Makefile && make -f tools/Makefile install
  ```
  ```bash
  # Update npm packages
  # npm install -g npm-check-updates
  ncu -u

  # Update dependencies
  npm install
  ```
  ```json
    "dependencies": {
      "npm-check-updates": "^23.1.1"
    }
  ```
- **Mechanism & Impact:**
  Running `./tools/build` invokes `./tools/update` (which lacks `set -euo pipefail`), executing `ncu -u` (`npm-check-updates -u`) to rewrite `package.json` to the newest published major versions of all dependencies, followed immediately by `npm install` (executing lifecycle scripts of freshly published upstream packages without review). Additionally, `npm-check-updates` is placed in runtime `dependencies` rather than `devDependencies` (`package.json:32-34`).
- **Remediation:**
  Decouple dependency upgrades from `tools/build`, add `set -euo pipefail` to `tools/build` and `tools/update`, pass `--ignore-scripts` in `tools/update`, and move `npm-check-updates` to `devDependencies`:
  ```diff
  --- a/tools/build
  +++ b/tools/build
  @@ -1,3 +1,4 @@
   #!/bin/bash
  +set -euo pipefail

  -./tools/update && make -f tools/Makefile && make -f tools/Makefile install
  +make -f tools/Makefile install
  ```

---

#### `[MED-12]` Contradictory Licensing Declarations Across `LICENSE` (GPLv2), `package.json` (`GPL-2.0-only`), and Source/README Headers (`GPL-3.0-or-later`) (EGO Blocker)

- **Location:** `LICENSE:1-2`, `package.json:19`, `README.md:6`, `README.md:111-113`, `extension.js:11-16`, `prefs.js:9-14`, `src/helpers/window.js:11-16`, `src/helpers/windowStates.js:11-16`, `src/helpers/logger.js:11-16`, `src/settings/data.js:9-14`
- **Verbatim Evidence:**
  ```text
  		    GNU GENERAL PUBLIC LICENSE
  		       Version 2, June 1991
  ```
  ```json
    "license": "GPL-2.0-only",
  ```
  ```js
   * gnome-shell extension GNOME Window State Manager is free software: you can
   * redistribute it and/or modify it under the terms of the GNU
   * General Public License as published by the Free Software
   * Foundation, either version 3 of the License, or (at your option)
   * any later version.
  ```
- **Mechanism & Impact:**
  Every JS source header (`extension.js:11-16`, `prefs.js:9-14`, `src/helpers/window.js:11-16`, `src/helpers/windowStates.js:11-16`, `src/helpers/logger.js:11-16`, `src/settings/data.js:9-14`) and `README.md:6,111-113` declare `GPL-3.0-or-later`, whereas `LICENSE:1-2` contains the text of GNU GPL **Version 2** and `package.json:19` declares `"GPL-2.0-only"`. Note also that upstream attribution in `extension.js:5`, `src/helpers/window.js:5`, `src/helpers/windowStates.js:5`, and `src/helpers/logger.js:5` derives from Kishor Viswanathan's `window-state-manager` — verify upstream's original license compatibility (GPLv2-or-later allows upgrading to GPLv3-or-later; `GPL-2.0-only` does **not**!) and unify `LICENSE`, `package.json`, `README.md`, and source headers accordingly.
- **Remediation:**
  Verify the upstream project's exact GPL clause (`GPL-2.0-or-later` vs `GPL-3.0-or-later`). If GPLv3+ is valid and intended, replace `LICENSE` with the official FSF GNU GPL v3 text and update `package.json:19`:
  ```diff
  --- a/package.json
  +++ b/package.json
  @@ -16,7 +16,7 @@
     "keywords": [],
     "author": "",
  -  "license": "GPL-2.0-only",
  +  "license": "GPL-3.0-or-later",
     "bugs": {
  ```

---

### LOW

#### `[LOW-01]` Non-Existent GObject Property Detail Names `'notify::monitor-changed'` and `'notify::rect'` Silently Never Fire

- **Location:** `extension.js:201-219`
- **Verbatim Evidence:**
  ```js
  const stateSignals = [
    // Direct signals
    'position-changed',
    'size-changed',

    // Notify Signals
    'notify::above',
    'notify::fullscreen',
    'notify::maximized-horizontally',
    'notify::maximized-vertically',
    'notify::minimized',
    'notify::monitor-changed',
    'notify::on-all-workspaces',
    'notify::rect',
  ];
  ```
- **Mechanism & Impact:**
  In GObject, `'notify::<detail>'` accepts any arbitrary quark detail without error, but only emits when a registered GObject property with that exact name changes. `'monitor-changed'` (`line 212`) mistakes a signal-style name for a GObject property, and `'rect'` (`line 214`) duplicates geometry tracking already handled by the direct `'position-changed'` and `'size-changed'` signals (`lines 203-204`). (`[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]` Verify `Meta.Window` GObject property list on GNOME Shell 50/51 if retaining `notify::*` listeners.) Connecting dead signal handlers allocates 2 unnecessary GObject signal closures per open window.
- **Remediation:**
  Remove `'notify::monitor-changed'` and `'notify::rect'` from `stateSignals` (`extension.js:212,214`), and listen to `global.display.connect('window-entered-monitor', ...)` if per-window monitor transitions beyond `'position-changed'` are needed:
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -209,9 +209,7 @@ export default class WindowStateManager extends Extension {
         'notify::maximized-horizontally',
         'notify::maximized-vertically',
         'notify::minimized',
  -      'notify::monitor-changed',
         'notify::on-all-workspaces',
  -      'notify::rect',
       ];
  ```

---

#### `[LOW-02]` Sticky (`on_all_workspaces`) Windows Trigger Spurious Workspace-Mismatch Restorations Across Active Workspaces

- **Location:** `src/helpers/window.js:42`, `src/helpers/window.js:59`, `src/helpers/window.js:79-85`, `src/helpers/window.js:104-109`, `src/helpers/window.js:115`, `src/helpers/window.js:128`
- **Verbatim Evidence:**
  ```js
  const currentWorkspace = metaWindow.get_workspace();
  if (
    savedState._workspace !== (currentWorkspace ? currentWorkspace.index() : 0)
  )
    return false;
  ```
  ```js
    restore(currentWindow) {
      // Workspace check must come before movement/resize
      this._configureWorkspace(currentWindow, this._workspace);
      ...
      this._setIsOnAllWorkspaces(currentWindow);
  ```
- **Mechanism & Impact:**
  For a sticky window (`is_on_all_workspaces() === true`), `metaWindow.get_workspace()` can return either `null` or the currently active workspace in Mutter. When the user switches from Workspace 0 to Workspace 1, `savedState._workspace` (`0`) differs from `currentWorkspace.index()` (`1`), causing `Window.isStateEqual` (`lines 79-84`) to return `false` even though the window is sticky! `restore()` then calls `change_workspace_by_index(0, true)` (`line 115`) before re-calling `window.stick()` (`line 128`) and activates Workspace 0 (`line 134`).
- **Remediation:**
  Skip workspace index comparison and `_configureWorkspace` when `_on_all_workspaces` is `true`:
  ```diff
  --- a/src/helpers/window.js
  +++ b/src/helpers/window.js
  @@ -77,11 +77,13 @@ export class Window {
       if (savedState._maximized !== Window.getMaximizedFlags(metaWindow))
         return false;

  -    const currentWorkspace = metaWindow.get_workspace();
  -    if (
  -      savedState._workspace !==
  -      (currentWorkspace ? currentWorkspace.index() : 0)
  -    )
  -      return false;
  +    if (!savedState._on_all_workspaces && !metaWindow.is_on_all_workspaces()) {
  +      const currentWorkspace = metaWindow.get_workspace();
  +      if (
  +        savedState._workspace !==
  +        (currentWorkspace ? currentWorkspace.index() : 0)
  +      )
  +        return false;
  +    }
  @@ -112,7 +114,9 @@ export class Window {
     restore(currentWindow) {
       // Workspace check must come before movement/resize
  -    this._configureWorkspace(currentWindow, this._workspace);
  +    if (!this._on_all_workspaces) {
  +      this._configureWorkspace(currentWindow, this._workspace);
  +    }
  ```

---

#### `[LOW-03]` Unbounded Monotonic Growth of `~/.config/gnome-window-state-manager.json` Across Closed Apps and Transient Resolutions

- **Location:** `src/helpers/windowStates.js:61-63`, `src/helpers/windowStates.js:95-96`, `src/helpers/windowStates.js:155`
- **Verbatim Evidence:**
  ```js
  // Merge with existing data so we don't lose windows that are currently closed
  const currentLayout = this.windowStates[displaySizeKey] || {};
  ```
- **Mechanism & Impact:**
  `this.windowStates` never evicts uninstalled applications, transient high-cardinality window instances (e.g., opening 50 terminal windows once leaves `org.gnome.Terminal:1` through `org.gnome.Terminal:50` forever), or transient display resolutions (e.g., VM window resizing under Wayland creates dozens of `WxH` keys). Over months of use, `JSON.stringify(this.windowStates, null, 2)` (`src/helpers/windowStates.js:155`) serializes an ever-larger object graph on the GNOME Shell main thread during every save.
- **Remediation:**
  Cap total stored `displaySizeKey` layouts (e.g., LRU of 16 resolutions) and cap entries per `displaySizeKey` (e.g., 200 window keys):
  ```diff
  --- a/src/helpers/windowStates.js
  +++ b/src/helpers/windowStates.js
  @@ -93,6 +93,12 @@ export class WindowStates {
       }

       this.windowStates[displaySizeKey] = currentLayout;
  +    const resolutionKeys = Object.keys(this.windowStates);
  +    while (resolutionKeys.length > 16) {
  +      delete this.windowStates[resolutionKeys.shift()];
  +    }
       this.saveToFile();
     }
  ```

---

#### `[LOW-04]` `ExtensionPreferences` Retains Widget References on `this`, Uses Re-Entrant `Gtk.Scale` Handler, Misuses `Gtk.Switch::state-set`, and Walks Internal `Adw.HeaderBar` Tree

- **Location:** `prefs.js:57-93`, `prefs.js:107-133`, `prefs.js:162-169`, `prefs.js:191-196`, `prefs.js:212-220`
- **Verbatim Evidence:**
  ```js
  scale.connect('value-changed', (sw) => {
    const newval = sw.get_value();
    const rounded = Math.round(newval / step) * step;
    if (rounded != settingsData.get()) {
      settingsData.set(rounded);
      scale.set_value(rounded);
    }
  });
  ```
  ```js
  gtkSwitch.connect('state-set', (sw) => {
    const newval = sw.get_active();
    if (newval != settingsData.get()) {
      settingsData.set(newval);
    }
  });
  ```
  ```js
    findWidgetByType(parent, type) {
      for (const child of [...parent]) {
        if (child instanceof type) return child;
  ```
- **Mechanism & Impact:**
  1. Storing `Gtk.Scale` and `Gtk.Switch` widgets on `this` (`prefs.js:57,66,75,88`) retains GTK widget references on the `ExtensionPreferences` singleton after `window` closes.
  2. `scale.set_value(rounded)` (`line 167`) re-emits `'value-changed'` synchronously inside its own handler, and uses loose `!=` (`lines 165, 193`).
  3. `gtkSwitch.connect('state-set', (sw) => ...)` (`line 191`) ignores the `state` second parameter of `Gtk.Switch::state-set` and reads `sw.get_active()` instead of connecting `notify::active` or using `Adw.SwitchRow` + `Gio.Settings.bind`.
  4. `findWidgetByType(window.get_content(), Adw.HeaderBar)` (`lines 129, 212-220`) crashes with `TypeError` if `parent` is `null`, relies on internal Libadwaita widget hierarchy (`[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]` internal `Adw.PreferencesWindow` content tree is private across Libadwaita versions in GNOME 49-51), and packs an icon-only `Gtk.Button` with `vexpand: true, valign: Gtk.Align.END` and no `tooltip_text` or accessible label.
- **Remediation:**
  Keep widget references local to `fillPreferencesWindow` (or use `Adw.SpinRow` / `Adw.SwitchRow` with `settings.bind`), place a labeled "Reset to Defaults" `Adw.ActionRow` button in a dedicated `Adw.PreferencesGroup` instead of walking private `Adw.HeaderBar` internals, and guard `if (!parent)` if `findWidgetByType` is retained:
  ```diff
  --- a/prefs.js
  +++ b/prefs.js
  @@ -188,10 +188,8 @@ export default class Prefs extends ExtensionPreferences {
       gtkSwitch.set_active(settingsData.get());
       gtkSwitch.set_valign(Gtk.Align.CENTER);

  -    gtkSwitch.connect('state-set', (sw) => {
  -      const newval = sw.get_active();
  -      if (newval != settingsData.get()) {
  -        settingsData.set(newval);
  -      }
  +    gtkSwitch.connect('notify::active', (sw) => {
  +      const newval = sw.get_active();
  +      if (newval !== settingsData.get()) settingsData.set(newval);
       });
  ```

---

#### `[LOW-05]` Spurious `[ERROR]` Journal Spam When No Layout Exists for Current Resolution and Active Logging When `enable-logging` Is `false`

- **Location:** `extension.js:38`, `extension.js:50-55`, `extension.js:93`, `src/helpers/windowStates.js:104-107`, `src/helpers/logger.js:65-78`
- **Verbatim Evidence:**
  ```js
  const LOG_LEVEL_DEFAULT = Logger.LOG_LEVELS.INFO;
  ```
  ```js
  if (!savedLayout) {
    Logger.error(`No saved layout found for resolution ${displaySizeKey}`);
    return;
  }
  ```
  ```js
    static error(...args) {
      if (this.LOG_LEVEL > this.LOG_LEVELS.NOTHING)
        console.log(`[${this.LOG_NAME}] [ERROR]`, ...args);
    }
  ```
- **Mechanism & Impact:**
  1. When `enable-logging` is `false` (default), `LOG_LEVEL_DEFAULT` is `Logger.LOG_LEVELS.INFO` (`2`), which still prints `Extension enabled.`, `Extension disabled.`, and all `Logger.error(...)` messages to the user's journal on every session start/lock/unlock (discouraged by EGO review guidelines).
  2. Absence of a saved layout on first boot or on a newly connected monitor is a normal condition, yet `restoreWindowPositions()` logs it via `Logger.error(...)` (`src/helpers/windowStates.js:105`), spamming false `[ERROR]` lines into `journalctl` while logging is disabled.
  3. `Logger.error` (`src/helpers/logger.js:72`) calls `console.log` instead of `console.error`.
- **Remediation:**
  Change `LOG_LEVEL_DEFAULT` to `Logger.LOG_LEVELS.ERROR` (suppressing routine `Extension enabled/disabled` noise when `enable-logging` is `false`), downgrade `No saved layout found...` to `Logger.debug`, and route `Logger.error` through `console.error`:
  ```diff
  --- a/extension.js
  +++ b/extension.js
  @@ -35,7 +35,7 @@ import { Logger } from './src/helpers/logger.js';
   import { WindowStates } from './src/helpers/windowStates.js';

   const EXTENSION_LOG_NAME = 'GNOME Window State Manager';
  -const LOG_LEVEL_DEFAULT = Logger.LOG_LEVELS.INFO;
  +const LOG_LEVEL_DEFAULT = Logger.LOG_LEVELS.ERROR;
   const LOG_LEVEL_EVERYTHING = Logger.LOG_LEVELS.EVERYTHING;
  ```
  ```diff
  --- a/src/helpers/windowStates.js
  +++ b/src/helpers/windowStates.js
  @@ -102,7 +102,7 @@ export class WindowStates {
       const savedLayout = this.windowStates[displaySizeKey];

       if (!savedLayout) {
  -      Logger.error(`No saved layout found for resolution ${displaySizeKey}`);
  +      Logger.debug(`No saved layout found for resolution ${displaySizeKey}`);
         return;
       }
  ```
  ```diff
  --- a/src/helpers/logger.js
  +++ b/src/helpers/logger.js
  @@ -69,7 +69,7 @@ export class Logger {

     static error(...args) {
       if (this.LOG_LEVEL > this.LOG_LEVELS.NOTHING)
  -      console.log(`[${this.LOG_NAME}] [ERROR]`, ...args);
  +      console.error(`[${this.LOG_NAME}] [ERROR]`, ...args);
     }
  ```

---

#### `[LOW-06]` Redundant `'use strict';` Directives in Native ES Modules, `.gitignore` / `package-lock.json` Conflict, Missing `dist/` ESLint Ignore, and Unpinned GitHub Action Tags

- **Location:** `extension.js:26`, `prefs.js:24`, `src/helpers/window.js:26`, `src/helpers/windowStates.js:26`, `src/helpers/logger.js:26`, `src/settings/data.js:24`, `.gitignore:3`, `eslint.config.js:6-33`, `tools/Makefile:70-79`, `tools/Makefile:93`, `tools/setup-dev-symlink:1-5`, `.github/workflows/ci.yaml:14-38`, `.github/workflows/release.yaml:16-49`
- **Verbatim Evidence:**
  ```js
  'use strict';
  ```
  ```gitignore
  package-lock.json
  ```
  ```makefile
  format: check
  	@$(call log_info, "Formatting code...")
  	$(NPM) run format

  # Lint code
  lint: format
  	@$(call log_info, "Running lint...")
  	$(NPM) run lint
  ...
  build: lint schemas clean
  ```
- **Mechanism & Impact:**
  1. All 6 JavaScript files (`extension.js:26`, `prefs.js:24`, `src/helpers/window.js:26`, `src/helpers/windowStates.js:26`, `src/helpers/logger.js:26`, `src/settings/data.js:24`) include `'use strict';` even though ES modules (`"type": "module"` in `package.json:6` and GNOME 45+ ESM) are always strict by specification.
  2. `.gitignore:3` ignores `package-lock.json` even though `package-lock.json` is tracked in git and required by `npm ci` (`.github/workflows/ci.yaml:28`, `.github/workflows/release.yaml:30`), preventing developers from staging lockfile updates without `git add -f`.
  3. `eslint.config.js:6-33` lacks `{ ignores: ['dist/**', 'node_modules/**'] }`, and `tools/Makefile:93` (`build: lint schemas clean`) runs `lint` (which triggers `format` = `prettier --write`, mutating source files during builds!) _before_ `clean`, scanning stale `dist/` artifacts.
  4. `tools/setup-dev-symlink:1-5` lacks `set -euo pipefail` and `ln -sfn` (`ln -s "$PWD" target` nests a symlink inside `target` if `target` already exists).
  5. `.github/workflows/ci.yaml:14,17,37` and `.github/workflows/release.yaml:16,19,48` (`softprops/action-gh-release@v3` with `contents: write`) reference mutable tags instead of full 40-char commit SHAs.
- **Remediation:**
  Remove `'use strict';` from all 6 ESM files, remove `package-lock.json` from `.gitignore:3`, add `{ ignores: ['dist/**'] }` to `eslint.config.js`, use `prettier --check` (non-mutating) in `Makefile` `lint` after `clean`, use `ln -sfn` in `tools/setup-dev-symlink`, and pin GitHub Actions to commit SHAs:
  ```diff
  --- a/.gitignore
  +++ b/.gitignore
  @@ -1,6 +1,5 @@
   # === Node & JavaScript tools ===
   node_modules/
  -package-lock.json
   .package-lock.json
  ```
  ```diff
  --- a/eslint.config.js
  +++ b/eslint.config.js
  @@ -4,6 +4,7 @@ import prettierPlugin from 'eslint-plugin-prettier';
   import prettierConfig from 'eslint-config-prettier';

   export default defineConfig([
  +  { ignores: ['dist/**'] },
     {
       files: ['**/*.js'],
  ```

---

#### `[LOW-07]` Metadata Trailing Newlines, Unverified GNOME 51 Target Version, Broken Issue Tracker URL in `README.md`, and Stale Comments

- **Location:** `metadata.json:3`, `metadata.json:7`, `README.md:28`, `README.md:33`, `extension.js:146`, `extension.js:149`, `src/helpers/logger.js:44`, `src/helpers/windowStates.js:199`
- **Verbatim Evidence:**
  ```json
    "description": "GNOME Window State Manager for GNOME Shell. This extension restores window positions for single and multi-screen configurations.\n\n\n",
    ...
    "shell-version": ["49", "50", "51"],
  ```
  ```markdown
  [Open an issue on GitHub](https://github.com/kyleabaker/night-light-slider/issues) or submit a **pull request**.
  ```
  ```js
      // Restore position immediately (200ms delay for stability)
      this._scheduleRefresh('Window Created', this.delayWindowCreatedRefresh);

      // Use GObject property notifications instead of window-state-changed
      const timeoutId = GLib.timeout_add(
  ```
- **Mechanism & Impact:**
  1. `metadata.json:3` repeats the extension name (`"GNOME Window State Manager for GNOME Shell."` — discouraged by EGO guidelines) and ends with three trailing newlines (`\n\n\n`).
  2. `metadata.json:7` declares `"shell-version": ["49", "50", "51"]`. `[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]` Verify full runtime compatibility on GNOME Shell 51 and ensure EGO currently accepts `"51"` in `shell-version` before submission.
  3. `README.md:33` links issues to the wrong repository (`https://github.com/kyleabaker/night-light-slider/issues` instead of `https://github.com/kyleabaker/gnome-window-state-manager/issues`).
  4. `README.md:28` instructs users to press `Alt+F2, type r` without qualifying that GNOME 49-51 sessions are Wayland-first/Wayland-only where `Alt+F2, r` is unavailable.
  5. `extension.js:146` comments `(200ms delay for stability)` when `delayWindowCreatedRefresh` defaults to `0` ms (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:8`), and `extension.js:149` misdescribes the `timeout_add` block.
- **Remediation:**
  Trim `metadata.json:3`, fix `README.md:33` URL, and update stale inline comments:
  ```diff
  --- a/metadata.json
  +++ b/metadata.json
  @@ -1,6 +1,6 @@
   {
     "name": "GNOME Window State Manager",
  -  "description": "GNOME Window State Manager for GNOME Shell. This extension restores window positions for single and multi-screen configurations.\n\n\n",
  +  "description": "Monitors and restores window positions, sizes, and workspace assignments across single and multi-monitor configurations.",
     "url": "https://github.com/kyleabaker/gnome-window-state-manager",
  ```
  ```diff
  --- a/README.md
  +++ b/README.md
  @@ -30,7 +30,7 @@ curl -s https://api.github.com/repos/kyleabaker/gnome-window-state-manager/relea
   ### Contributions

   Got ideas, suggestions, or found a bug?
  -[Open an issue on GitHub](https://github.com/kyleabaker/night-light-slider/issues) or submit a **pull request**.
  +[Open an issue on GitHub](https://github.com/kyleabaker/gnome-window-state-manager/issues) or submit a **pull request**.
  ```

---

## 5. GNOME Shell Best Practices & EGO Compliance

### 5.1 Lifecycle & Resource Cleanup Audit (`enable()` / `disable()`)

| Resource / Allocation                                                                                                                                                                                                                                              | Created At                                       | Cleaned Up At                                | EGO / Lifecycle Status                                                                                                                                                                                                                            |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `this.getSettings()` / `this.settingsData` (`Gio.Settings` closures)                                                                                                                                                                                               | `extension.js:43` (`src/settings/data.js:43-55`) | **Not cleaned up**                           | **FAIL (`[MED-05]`)** — `this.settingsData` retains a live `Gio.Settings` instance across `disable()`. EGO rejection blocker.                                                                                                                     |
| `global.display` `'window-created'` & `'grab-op-end'`                                                                                                                                                                                                              | `extension.js:100-107`                           | `extension.js:84,164-170`                    | **PARTIAL (`[MED-05]`)** — Disconnected in `_disconnectSignals()`, but `this._signals` is reset to `[]` (`line 169`) instead of `null`. Prefer `global.display.connectObject(..., this)` + `disconnectObject(this)`.                              |
| `Meta.Window` per-window signals (12 signals per window)                                                                                                                                                                                                           | `extension.js:197-221`                           | `extension.js:85,173-180,226-228`            | **FAIL (`[HIGH-04]`)** — Disconnected for live windows, but if a window unmanages during the 200ms `delayWindowResizeSignals` timeout (`lines 150-158`), `_monitorWindow` attaches 12 signals to a dead window whose `'unmanaged'` already fired. |
| `Meta.WindowActor` `'first-frame'` signal                                                                                                                                                                                                                          | `extension.js:117-122`                           | `extension.js:87,118-119,245-252`            | **FAIL (`[HIGH-04]`)** — No `actor` `'destroy'` listener; windows destroyed prior to `'first-frame'` stay in `this._creationSignalIds` and cause `actor.disconnect(id)` on disposed actors in `disable()`.                                        |
| `GLib.timeout_add` (`_refreshPending`, `_savePending`, `_creationTimeouts`)                                                                                                                                                                                        | `extension.js:150-159,258-262,277-281`           | `extension.js:86,230-243`                    | **PASS (Timers)** — Removed via `GLib.source_remove` and nulled/cleared in `_clearTimeouts()`. Consider adding `GLib.Source.set_name_by_id` for GNOME Shell profiler visibility.                                                                  |
| `Gio.File.prototype.replace_contents_async`                                                                                                                                                                                                                        | `src/helpers/windowStates.js:158-163`            | **Not cancelled** (`null` `Gio.Cancellable`) | **FAIL (`[MED-05]`)** — Callback executes after `disable()`, can re-invoke `saveToFile()` via `this._saveQueued`, and races across `disable()`/`enable()`.                                                                                        |
| Bound handler closures (`this._onWindowCreated`, `this._onGrabOpEnd`, `this._onWindowDestroy`, `this._onWindowStateChange`, `this._onWorkspaceChanged`, `this._onSaveTimeout`, `this._onRefreshTimeout`) & scalar fields (`this.lastRefreshedSize`, `this.delay*`) | `extension.js:44-48,61,64-70`                    | **Not nulled**                               | **FAIL (`[MED-05]`)** — Instance properties remain attached to `WindowStateManager` after `disable()`.                                                                                                                                            |
| Static `Logger.LOG_NAME` & `Logger.LOG_LEVEL`                                                                                                                                                                                                                      | `extension.js:54`, `src/helpers/logger.js:30-48` | **Not reset**                                | **PARTIAL (`[MED-05]`)** — Static module state persists after `disable()`.                                                                                                                                                                        |
| UI Actors / Keybindings / D-Bus Exports / FileMonitors / Prototype Monkey-Patches                                                                                                                                                                                  | None                                             | N/A                                          | **PASS** — None registered or patched.                                                                                                                                                                                                            |

### 5.2 Process Isolation (`extension.js` vs `prefs.js`)

- **`extension.js` (`extension.js:28-35`):** Imports `gi://Meta`, `gi://GLib`, `resource:///org/gnome/shell/extensions/extension.js`, `./src/settings/data.js`, `./src/helpers/logger.js`, and `./src/helpers/windowStates.js` (`gi://Meta`, `gi://GLib`, `gi://Gio`). Zero `gi://Gtk`, `gi://Gdk`, or `gi://Adw` imports. **PASS.**
- **`prefs.js` (`prefs.js:26-31`):** Imports `gi://Adw`, `gi://Gtk`, `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js`, and `./src/settings/data.js`. Zero `gi://Meta`, `gi://Clutter`, `gi://St`, or `resource:///org/gnome/shell/...` (lowercase Shell runtime) imports. **PASS.**
- **Shared Module (`src/settings/data.js:1-58`):** Pure JavaScript wrapper around an injected `Gio.Settings` instance with zero GI imports. **PASS.**

### 5.3 Main Thread Health

1. **Blocking Synchronous File I/O (`src/helpers/windowStates.js:43,186-187`):** `GLib.file_test` + `GLib.file_get_contents` runs synchronously inside `new WindowStates()` during `enable()`, stalling the Mutter compositor main loop (`[HIGH-03]`).
2. **Main-Thread Full-State Serialization (`src/helpers/windowStates.js:155`):** `JSON.stringify(this.windowStates, null, 2)` runs synchronously on the main thread for the entire accumulated history of all resolutions and closed windows (`[LOW-03]`).
3. **High-Frequency Interactive Drag/Resize Timer Churn (`extension.js:203-204,214,271-284`):** During interactive window dragging or resizing, `'position-changed'` and `'size-changed'` fire on every compositor frame (60-240 Hz), repeatedly calling `GLib.source_remove(this._savePending)` + `GLib.timeout_add(...)` and `Logger.time` / `Logger.timeEnd` (`extension.js:272,283`) hundreds of times per second even though `'grab-op-end'` (`extension.js:106`) is already connected to capture the final post-drag geometry! Ignoring `'position-changed'` / `'size-changed'` while `global.display.get_grab_op?.()` is active (or coalescing with a boolean `_saveScheduled` flag instead of tearing down and recreating a `GSource` on every frame) eliminates main-loop `GSource` churn during window drags.

### 5.4 ESM, Packaging & Modern GJS Idioms

- **Base Classes (`extension.js:31,41`, `prefs.js:29,39`):** Correctly subclasses ESM `Extension` and `ExtensionPreferences` and uses `this.getSettings()`.
- **Redundant Strict Directives (`[LOW-06]`):** Remove `'use strict';` from `extension.js:26`, `prefs.js:24`, `src/helpers/window.js:26`, `src/helpers/windowStates.js:26`, `src/helpers/logger.js:26`, and `src/settings/data.js:24`.
- **`connectObject` Idiom:** GNOME Shell injects `connectObject` / `disconnectObject` onto `GObject.Object.prototype` inside the Shell process; replacing manual signal ID arrays/maps (`this._signals`, `this._windowSignals`, `this._creationSignalIds` at `extension.js:58,60,97`) with `target.connectObject('signal', handler, this)` and `target.disconnectObject(this)` eliminates manual ID tracking errors (`[HIGH-04]`).
- **`Gio.Settings.bind` & Libadwaita Rows:** `prefs.js:145-204` manually constructs `Gtk.Scale` and `Gtk.Switch` inside `Adw.ActionRow` instead of idiomatic `Adw.SpinRow` and `Adw.SwitchRow` bound via `settings.bind(...)`.
- **Bundle Hygiene (`[MED-10]`):** Replace manual `cp -r assets ... && zip -r` (`tools/Makefile:30,96-108`) with `gnome-extensions pack`, excluding `assets/`, `README.md`, and precompiled `schemas/gschemas.compiled`.
- **Translations (`gettext`):** `eslint.config.js:13` declares `_` as a global, yet neither `gettext` (`_` from `Extension` / `ExtensionPreferences`) nor `gettext-domain` in `metadata.json` / `schemas/*.gschema.xml` is wired up (`prefs.js:53,59,68,77,90` uses untranslated English strings). Optional for EGO, but recommended for localization readiness.

---

## 6. DRY Methodology, Maintainability & Architecture

### 6.1 Enumerated Duplications & Architectural Smells

1. **Duplicated Window Discovery, Filtering, `wm_class` Fallback & `stable_sequence` Sorting:**
   - `extension.js:75-77` (`global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)`), `extension.js:182-188` (`_isValidWindow`), and `src/helpers/windowStates.js:46-50` (`_getWindows`) duplicate window enumeration with divergent filter predicates (`[MED-09]`).
   - `src/helpers/window.js:50-58`, `src/helpers/windowStates.js:68-75`, and `src/helpers/windowStates.js:115-126` repeat `window.get_wm_class() || 'unknown'` and `window.get_stable_sequence?.() ?? 0` + `(a, b) => a.seq - b.seq` sorting three times.
2. **Duplicated Geometry & Workspace Index Comparisons in `Window`:**
   - `Window.isStateEqual` (`src/helpers/window.js:67-74`) and `Window.prototype._equalRect` (`src/helpers/window.js:140-148`) implement identical 4-field rectangle comparisons (`x`, `y`, `width`, `height`).
   - Workspace index extraction `(currentWorkspace ? currentWorkspace.index() : 0)` is repeated across `src/helpers/window.js:59`, `src/helpers/window.js:79-83`, and `src/helpers/window.js:214-217`.
3. **Repetitive Boolean State Mutators & Equality Guards in `Window`:**
   - `src/helpers/window.js:86-109` repeats four identical `if (savedState._prop !== undefined && savedState._prop !== ...) return false;` blocks.
   - `src/helpers/window.js:175-208` (`_setMinimized` at `175-180`, `_setFullscreen` at `189-194`, `_setIsAbove` at `196-201`, `_setIsOnAllWorkspaces` at `203-208`) repeats four identical check-then-toggle methods.
4. **Duplicated Debounce Timer Lifecycle in `extension.js`:**
   - `_scheduleRefresh` (`extension.js:254-263`), `_scheduleSave` (`extension.js:271-284`), and `_clearTimeouts` (`extension.js:230-243`) repeat manual `GLib.source_remove` + `GLib.timeout_add` + `null` reset boilerplate.
5. **Triplicated Settings Schema Metadata & Defaults:**
   - Key names, types, bounds, and defaults are split across `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:7-29`, `src/settings/data.js:33-56`, `prefs.js:57-93`, and `prefs.js:112-115` (`0`, `200`, `5000`, `false`).
6. **Duplicated Build & CI Pipelines:**
   - `tools/Makefile:19-117` and `tools/build-deprecated:15-83` duplicate the exact same dependency check, format, lint, schema compilation, file copy, zip, and install pipeline (`tools/build-deprecated` should be deleted).
   - `.github/workflows/ci.yaml:13-35` and `.github/workflows/release.yaml:15-37` duplicate identical setup, `apt-get install`, `npm ci`, `prettier --check`, and `make` steps.
7. **Magic Constants:**
   - `extension.js:254`: `delay = 2000` (initial load refresh delay in ms).
   - `prefs.js:48-49`: `width = 750`, `height = 580`.
   - `prefs.js:61-64,70-73,79-82`: slider bounds `0, 1000, 10, 0` and `100, 600000, 250, 0`.
   - `prefs.js:160`: `scale.set_size_request(400, 15)`.
   - `src/helpers/windowStates.js:39`: `'gnome-window-state-manager.json'`.
   - `src/helpers/window.js:58`, `src/helpers/windowStates.js:74,115`: `'unknown'` fallback `wm_class`.

### 6.2 Proposed Idiomatic GJS Abstractions

#### 1. Reusable `Debouncer` Utility (`src/helpers/debouncer.js`)

Eliminates repeated `GLib.source_remove` / `GLib.timeout_add` bookkeeping across `_refreshPending`, `_savePending`, and `_creationTimeouts` while enforcing `guint32` bounds and profiler source names:

```js
import GLib from 'gi://GLib';

export class Debouncer {
  #sourceId = 0;
  #name;

  constructor(name) {
    this.#name = name;
  }

  schedule(delayMs, callback) {
    this.cancel();
    const safeDelay = Math.min(
      Math.max(0, Math.trunc(Number(delayMs) || 0)),
      600000
    );
    this.#sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, safeDelay, () => {
      this.#sourceId = 0;
      callback();
      return GLib.SOURCE_REMOVE;
    });
    GLib.Source.set_name_by_id(
      this.#sourceId,
      `[gnome-window-state-manager] ${this.#name}`
    );
  }

  get isPending() {
    return this.#sourceId !== 0;
  }

  cancel() {
    if (this.#sourceId !== 0) {
      GLib.source_remove(this.#sourceId);
      this.#sourceId = 0;
    }
  }
}
```

#### 2. Declarative `Gio.Settings` + Libadwaita Preferences (`prefs.js`)

Replaces `src/settings/data.js` closures, `addSlider`, `addBooleanSwitch`, `findWidgetByType`, and hardcoded reset values in `prefs.js:45-220` (~175 lines -> ~55 lines) with native `Gio.Settings.bind` and `settings.reset`:

```js
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SLIDER_SPECS = [
  [
    'delay-window-created-refresh',
    'Window Created Refresh Delay (ms)',
    0,
    1000,
    10,
  ],
  [
    'delay-window-resize-signals',
    'Window Resize Signals Delay (ms)',
    0,
    1000,
    10,
  ],
  ['delay-save-to-file', 'Save to File Delay (ms)', 100, 600000, 250],
];

export default class Prefs extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    window.set_default_size(750, 580);

    const page = new Adw.PreferencesPage({
      title: 'GNOME Window State Manager',
    });
    const timingGroup = new Adw.PreferencesGroup({
      title: 'Timing & Debounce',
    });

    for (const [key, title, lower, upper, step] of SLIDER_SPECS) {
      const adjustment = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: step,
        page_increment: step * 5,
      });
      const row = new Adw.SpinRow({ title, adjustment });
      settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
      timingGroup.add(row);
    }

    const debugGroup = new Adw.PreferencesGroup({ title: 'Diagnostics' });
    const loggingRow = new Adw.SwitchRow({ title: 'Enable Logging' });
    settings.bind(
      'enable-logging',
      loggingRow,
      'active',
      Gio.SettingsBindFlags.DEFAULT
    );
    debugGroup.add(loggingRow);

    const resetButton = new Gtk.Button({
      label: 'Reset to Defaults',
      valign: Gtk.Align.CENTER,
    });
    resetButton.connect('clicked', () => {
      for (const [key] of SLIDER_SPECS) settings.reset(key);
      settings.reset('enable-logging');
    });
    const resetRow = new Adw.ActionRow({
      title: 'Restore Default Configuration',
    });
    resetRow.add_suffix(resetButton);
    debugGroup.add(resetRow);

    page.add(timingGroup);
    page.add(debugGroup);
    window.add(page);
  }
}
```

#### 3. Unified Window Eligibility & Geometry Helpers (`src/helpers/window.js`)

Consolidates `extension.js:182-188`, `src/helpers/windowStates.js:46-50`, and `src/helpers/window.js:67-74,140-148`:

```js
export function isEligibleWindow(window) {
  return Boolean(
    window &&
    typeof window.get_window_type === 'function' &&
    window.get_window_type() === Meta.WindowType.NORMAL &&
    !window.is_skip_taskbar?.() &&
    !window.get_transient_for?.() &&
    window.get_compositor_private?.()
  );
}

export function rectsEqual(a, b) {
  return (
    Boolean(a && b) &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}
```

---

## 7. Documentation & Maintainability Audit

### 7.1 `metadata.json` & GSettings Schema Gaps

1. **`metadata.json:9` (`session-modes`):** Includes `"unlock-dialog"` without justification or lock-screen safety guards (`[HIGH-01]`). Must be `["user"]`.
2. **`metadata.json:3` (`description`):** Contains redundant title prefix `"GNOME Window State Manager for GNOME Shell."` and trailing `"\n\n\n"` (`[LOW-07]`).
3. **`metadata.json:7` (`shell-version`):** Lists `"51"` alongside `"49"` and `"50"` (`[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]`).
4. **`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:10,16,22`:** Empty `<description />` elements on `delay-window-created-refresh`, `delay-window-resize-signals`, and `delay-save-to-file`, and no `<range>` bounds on any integer key (`[MED-06]`).

### 7.2 Code Documentation (JSDoc & Inline Comments)

- **Completely Undocumented Modules (0 JSDoc blocks):**
  - `extension.js:41-305` (`WindowStateManager` and all 15 methods).
  - `src/helpers/window.js:32-222` (`Window` and all 11 methods).
  - `src/helpers/windowStates.js:35-205` (`WindowStates` and all 7 methods).
  - `src/helpers/logger.js:28-79` (`Logger` and all 7 static methods; `line 44` has typo `// Initlization function`).
- **Incomplete / Inaccurate Existing JSDoc:**
  - `prefs.js:135-144`: `addSlider` JSDoc omits `@param {number} step` and `@returns {Gtk.Scale}`.
  - `prefs.js:206-211`: `findWidgetByType` types `parent` and `type` as `{object}` instead of `{Gtk.Widget|null}` and `{Function}`, and omits `@returns {Gtk.Widget|null}`.
  - `src/settings/data.js:26-31`: `createSettingsData` types `settings` as `{*}` instead of `{Gio.Settings}`, omits return type `{Record<string, {get: Function, set: Function}>}`, and states _"for the extension preferences window"_ despite also being used in `extension.js:43`.
- **Stale / Contradictory Inline Comments:**
  - `extension.js:146`: `// Restore position immediately (200ms delay for stability)` contradicts the `0` ms schema default for `delay-window-created-refresh` (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:8`).
  - `extension.js:149`: `// Use GObject property notifications instead of window-state-changed` sits above `GLib.timeout_add` calling `_monitorWindow`, which registers both direct signals (`position-changed`, `size-changed`, `workspace-changed`, `unmanaged`) and `notify::*` signals (`extension.js:197-221`).
  - `src/helpers/window.js:153-154`: `// Call move_frame first to prime the window position. This fixes issue / where move_resize_frame is ignored in GNOME 45-49 during load.` — lacks context for declared target versions `49`, `50`, `51` (`metadata.json:7`) and Wayland configure behavior.
  - `src/helpers/windowStates.js:199`: Unresolved `//TODO look for a backup file before falling back to an empty state.`

### 7.3 Project Documentation (`README.md`, `LICENSE`, `package.json`)

1. **License Conflict (`[MED-12]`):** `LICENSE:1-2` (GPLv2), `package.json:19` (`GPL-2.0-only`), and `README.md:6,113` + all 6 JS headers (`GPL-3.0-or-later`) disagree.
2. **Broken Issue Tracker Link (`README.md:33`, `[LOW-07]`):** Points to `https://github.com/kyleabaker/night-light-slider/issues`.
3. **Missing Data Storage & Privacy Disclosure:** `README.md` does not document that window layouts are persisted in `~/.config/gnome-window-state-manager.json`, how multi-window matching (`WM_CLASS` + `stable_sequence`) behaves, or how to reset corrupted state (`rm ~/.config/gnome-window-state-manager.json`).
4. **Missing Wayland / External Tooling Notes:** `README.md:28` suggests `Alt+F2` -> `r` without clarifying it only applies to legacy Xorg sessions (unavailable on Wayland in GNOME 49-51). `README.md:41-43` omits `gnome-extensions` (`gnome-shell` / `gnome-shell-extension-tool`) from build prerequisites despite `tools/Makefile:24,66` checking `command -v gnome-extensions`.

### 7.4 Ready-to-Paste JSDoc Snippets for Priority Components

#### `extension.js` (`WindowStateManager`)

```js
/**
 * Main GNOME Shell extension lifecycle controller for GNOME Window State Manager.
 *
 * Tracks eligible normal desktop windows (`Meta.WindowType.NORMAL`), restores saved
 * per-resolution geometries when windows map or monitor layouts change, and debounces
 * asynchronous state persistence to `$XDG_CONFIG_HOME/gnome-window-state-manager.json`.
 *
 * Runs strictly in the `"user"` session mode; all compositor signal connections,
 * pending GLib main-loop sources, cancellables, and `Gio.Settings` references are
 * torn down in {@link WindowStateManager#disable}.
 */
```

#### `src/helpers/windowStates.js` (`WindowStates`)

```js
/**
 * Manages in-memory and on-disk window layout snapshots keyed by virtual display
 * size (`"<width>x<height>"`) and per-application instance slot (`"<wm_class>:<n>"`).
 */
export class WindowStates {
  /**
   * Asynchronously loads and validates persisted window layouts from
   * `$XDG_CONFIG_HOME/gnome-window-state-manager.json` (regular files <= 1 MiB only).
   *
   * @returns {Promise<Record<string, Record<string, object>>>} Validated layout map.
   */
  async loadFromFile() {
    /* ... */
  }

  /**
   * Cancels any in-flight asynchronous disk reads/writes and releases GIO resources.
   * Must be called from `Extension.disable()`.
   *
   * @returns {void}
   */
  destroy() {
    /* ... */
  }
}
```

#### `src/helpers/window.js` (`Window`)

```js
/**
 * Serializable snapshot of a single normal `Meta.Window` geometry and window-manager state.
 *
 * Security invariant: Plain-object construction strictly whitelists primitive fields
 * and validates 32-bit signed integer bounds before invoking Mutter C bindings.
 */
export class Window {
  /**
   * @param {Meta.Window | object} windowData - Live `Meta.Window` to snapshot or validated JSON record.
   */
  constructor(windowData) {
    /* ... */
  }

  /**
   * Compares a persisted state record against a live `Meta.Window` without mutating state.
   *
   * @param {object} savedState - Persisted window snapshot.
   * @param {Meta.Window} metaWindow - Live compositor window.
   * @returns {boolean} `true` when geometry, workspace, and state flags already match.
   */
  static isStateEqual(savedState, metaWindow) {
    /* ... */
  }
}
```

---

## 8. Prioritized Remediation Roadmap

### Phase 1: Immediate Blockers (Fix Before Release / EGO Submission)

1. **`[HIGH-01]` Remove `"unlock-dialog"` & Harden State File Privacy:** Change `metadata.json:9` to `"session-modes": ["user"]`, remove unused `this._title = windowData.get_title()` (`src/helpers/window.js:54`), and add `Gio.FileCreateFlags.PRIVATE` (`0600`) to `replace_contents_async` (`src/helpers/windowStates.js:162`).
2. **`[MED-10]` Strip Bloat from Extension Bundle:** Remove `assets` and `README.md` from `DIST_FILES` in `tools/Makefile:30` (reducing the zip from 4.09 MB to < 40 KB) and delete `tools/build-deprecated`.
3. **`[MED-12]` Resolve GPLv2 vs GPLv3+ License Contradiction:** Confirm upstream license compatibility (`GPL-2.0-or-later` vs `GPL-3.0-or-later`) and align `LICENSE`, `package.json:19`, `README.md`, and all 6 JS file headers.
4. **`[MED-05]` Complete `disable()` Resource Teardown:** Null `this.settingsData` / `this._settings` and all bound closures in `extension.js:83-94`, and add `Gio.Cancellable` + `WindowStates.prototype.destroy()` to cancel in-flight async file operations on `disable()`.
5. **`[HIGH-02]` Eliminate Prototype Key Collisions on `WM_CLASS`:** Replace plain `{}` objects (`windowsByClass`, `appCounts`) with `Map` and guard JSON dictionary lookups with `Object.hasOwn` in `src/helpers/windowStates.js:62-140`.
6. **`[HIGH-03]` Replace Sync `GLib.file_get_contents` & `Object.assign` Deserialization:** Switch `loadFromFile()` (`src/helpers/windowStates.js:182-204`) to bounded async `Gio.File` I/O (`Gio.FileType.REGULAR`, `NOFOLLOW_SYMLINKS`, `<= 1 MiB`), replace `Object.assign(this, windowData)` (`src/helpers/window.js:62`) with explicit field whitelisting + `int32` bounds validation, and guard `workspaceIndex >= 0` (`src/helpers/window.js:215`).
7. **`[MED-01]` Fix Preferences Reset Button Crash:** Replace `this.enableLoggingSwitch.set_value(...)` (`prefs.js:126`) with `set_active(...)` or `Gio.Settings.prototype.reset`.

### Phase 2: Hardening & Stability (Next Milestone)

8. **`[HIGH-04]` Fix Pre-`first-frame` & 200ms Timeout Unmanaged Races:** Track `actor` `'destroy'` alongside `'first-frame'` (`extension.js:116-123`) and verify `window.get_compositor_private()` before `_monitorWindow(window)` (`extension.js:150-159`), migrating signal tracking to GNOME Shell's `connectObject` / `disconnectObject`.
9. **`[MED-02]` & `[MED-03]` Fix Core Restoration Semantics:** Connect `Main.layoutManager.connect('monitors-changed', ...)` so dock/undock transitions actually restore saved layouts instead of overwriting them, and scope `_onWindowReady` restoration to `restoreSingleWindow(window)` so opening a new app never reverts or steals focus from existing windows.
10. **`[MED-04]` Stop Unconditional Workspace Switching:** Remove `workspace.activate(...)` from `_handleWorkspaceChanged` (`extension.js:133-139`).
11. **`[MED-06]` & `[MED-07]` Harden & Live-Bind `GSettings`:** Add `<range>` constraints and `<description>` text to `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml:7-23`, clamp delay values in JS, and subscribe to `this._settings.connect('changed', ...)` in `extension.js`.
12. **`[MED-08]` & `[MED-09]` Unify Window Filtering & Maximization Handling:** Share `isEligibleWindow(window)` across `extension.js` and `WindowStates._getWindows()`, and align maximization comparison with 0-arg `window.maximize()` / `window.unmaximize()` (`[LOW-02]` sticky workspace skip included).
13. **`[MED-11]` Secure Build Scripts:** Remove `./tools/update` (`ncu -u && npm install`) from `tools/build`, move `npm-check-updates` to `devDependencies`, and pin GitHub Actions to commit SHAs (`[LOW-06]`).

### Phase 3: Refactoring, DRY & Documentation (Ongoing Hygiene)

14. **`[LOW-01]`, `[LOW-03]`, `[LOW-05]` Signal, Storage & Logging Cleanup:** Remove dead `'notify::monitor-changed'` and `'notify::rect'` connections (`extension.js:212,214`), add LRU bounds to `this.windowStates`, set `LOG_LEVEL_DEFAULT = Logger.LOG_LEVELS.ERROR`, downgrade missing-layout logs to `Logger.debug`, and use `console.error` in `Logger.error`.
15. **`[LOW-04]` Modernize `prefs.js`:** Migrate `prefs.js` to `Adw.SpinRow` + `Adw.SwitchRow` + `Gio.Settings.bind`, removing widget references from `this` and removing private `Adw.HeaderBar` tree traversal.
16. **`[LOW-06]` & `[LOW-07]` Repo Hygiene, JSDoc & CI:** Remove `'use strict';` from all 6 ESM files, fix `.gitignore:3` (`package-lock.json`) and `eslint.config.js` (`ignores: ['dist/**']`), stop mutating files during `make build` (`prettier --check`), fix the `night-light-slider` link in `README.md:33`, add JSDoc contracts across `extension.js` and `src/helpers/`, and wire the standalone GJS QA fuzz harness (Section 3.2) into `.github/workflows/ci.yaml`.
