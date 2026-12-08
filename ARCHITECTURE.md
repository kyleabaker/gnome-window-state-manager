# Architecture: GNOME Window State Manager

## Overview

`gnome-window-state-manager` is a native ES module (`ESM`) GNOME Shell extension that monitors top-level desktop windows, persists per-resolution window layouts to disk, and restores window geometry, workspace assignments, and window-manager state flags on startup, new window creation, and monitor topology changes.

| Property                 | Value                                                                           |
| :----------------------- | :------------------------------------------------------------------------------ |
| **Extension UUID**       | `gnome-window-state-manager@kyleabaker.github.com`                              |
| **GSettings Schema ID**  | `org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager`   |
| **GSettings Path**       | `/org/gnome/shell/extensions/com/github/kyleabaker/gnome-window-state-manager/` |
| **GNOME Shell Versions** | `49`, `50`, `51`                                                                |
| **Session Modes**        | `["user"]`                                                                      |
| **Runtime**              | GJS (ECMAScript Modules, `"type": "module"`)                                    |
| **State File**           | `$XDG_CONFIG_HOME/gnome-window-state-manager.json` (fallback: `~/.config/...`)  |
| **License**              | `GPL-2.0-only`                                                                  |

---

## Process Isolation & System Boundaries

The extension executes across two isolated GJS processes that never share runtime modules containing process-specific GObject Introspection (`GI`) imports. All configuration exchange passes exclusively through `Gio.Settings` backed by `dconf`.

```mermaid
flowchart LR
  subgraph Clients["Wayland & X11 Applications"]
    App["Client Windows (Meta.Window / Meta.WindowActor)"]
  end

  subgraph Shell["gnome-shell Process (user session mode)"]
    Ext["extension.js (WindowStateManager)"]
    WS["src/helpers/windowStates.js (WindowStates)"]
    Win["src/helpers/window.js (Window + helpers)"]
    Deb["src/helpers/debouncer.js (Debouncer)"]
    Log["src/helpers/logger.js (Logger)"]
    Data["src/settings/data.js (createSettingsData)"]
    Ext --> WS
    Ext --> Win
    Ext --> Deb
    Ext --> Log
    Ext --> Data
    WS --> Win
    WS --> Log
    Win --> Log
  end

  subgraph PrefsProc["org.gnome.Shell.Extensions Process (GTK4 / Libadwaita)"]
    Prefs["prefs.js (Prefs)"]
  end

  subgraph System["System Services & Storage"]
    Dconf[("dconf / Gio.Settings")]
    Disk[("$XDG_CONFIG_HOME/gnome-window-state-manager.json")]
    Journal[("systemd journal (console)")]
  end

  App <-->|"Mutter signals & frame APIs"| Ext
  Ext <-->|"live changed signals & reads"| Dconf
  Prefs <-->|"Gio.Settings.bind & reset"| Dconf
  WS <-->|"async Gio.File I/O (0600)"| Disk
  Log -->|"console.log / console.error"| Journal
```

### Runtime Import Separation

- **Shell process (`extension.js` and `src/helpers/*`):** Imports `gi://Meta`, `gi://GLib`, `gi://Gio`, `resource:///org/gnome/shell/extensions/extension.js`, and `resource:///org/gnome/shell/ui/main.js`. Contains no `gi://Gtk`, `gi://Gdk`, or `gi://Adw` imports.
- **Preferences process (`prefs.js`):** Imports `gi://Adw`, `gi://Gio`, `gi://Gtk`, and `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js`. Contains no `gi://Meta`, `gi://Clutter`, `gi://St`, or `resource:///org/gnome/shell/...` imports.
- **GI-independent shared module (`src/settings/data.js`):** Wraps an injected `Gio.Settings` instance with zero GI imports.

### System Boundaries

1. **Client Window Metadata Boundary:** Wayland, XWayland, Flatpak/Snap, and X11 client applications supply `Meta.Window` properties (`get_wm_class()`, `get_frame_rect()`, `get_stable_sequence()`, state flags) and trigger compositor signals inside `gnome-shell`.
2. **Persistent State File Boundary:** `WindowStates` performs asynchronous, cancellable `Gio.File` reads and writes against `$XDG_CONFIG_HOME/gnome-window-state-manager.json` with file type, symlink, size, and schema validation.
3. **Configuration IPC Boundary:** `prefs.js` and `extension.js` communicate solely via the `Gio.Settings` schema backed by `dconf`. Integer keys are range-constrained in the GSettings schema and clamped at runtime before scheduling GLib timers.
4. **Session Mode Boundary:** Declaring `"session-modes": ["user"]` ensures GNOME Shell calls `disable()` when transitioning to the lock screen (`unlock-dialog`) and calls `enable()` again upon unlock (which reloads state and runs the initial restoration pass).
5. **Build & CI Pipeline Boundary:** Test suites in `tests/`, local build/maintenance scripts in `tools/`, and GitHub Actions workflows in `.github/workflows/` manage formatting checks, linting, headless GJS QA testing, GSettings schema compilation, packaging, and releases.

---

## Module Structure

| Path                                                                                              | Role                                                                                                                          |
| :------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------- |
| `extension.js`                                                                                    | `WindowStateManager` (`Extension` subclass); manages lifecycle, settings sync, compositor signals, and debounced scheduling.  |
| `prefs.js`                                                                                        | `Prefs` (`ExtensionPreferences` subclass); declarative Libadwaita preferences UI bound directly to `Gio.Settings`.            |
| `src/helpers/windowStates.js`                                                                     | `WindowStates`; in-memory layout store, multi-window slot matching, JSON sanitization, LRU pruning, and async `Gio.File` I/O. |
| `src/helpers/window.js`                                                                           | `Window` snapshot model and shared helpers (`isEligibleWindow`, `getWindowClass`, `getWorkspaceIndex`, `rectsEqual`).         |
| `src/helpers/debouncer.js`                                                                        | `Debouncer`; reusable `GLib.timeout_add` wrapper with bounds clamping and named profiler `GSource` entries.                   |
| `src/helpers/logger.js`                                                                           | `Logger`; static verbosity-gated wrapper over `console.log`, `console.error`, `console.time`, and `console.timeEnd`.          |
| `src/settings/data.js`                                                                            | `createSettingsData`; pure-JS factory producing typed `get`/`set` accessors over an injected `Gio.Settings` object.           |
| `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-window-state-manager.gschema.xml` | GSettings schema defining types, `<range>` bounds, defaults, summaries, and descriptions.                                     |
| `metadata.json`                                                                                   | Extension manifest consumed by GNOME Shell and EGO (`uuid`, `settings-schema`, `shell-version`, `session-modes`, `version`).  |
| `tests/fuzz/qa-fuzz-window-state.js`                                                              | Standalone headless GJS property-testing and fuzz harness for `Window` and `WindowStates` invariants.                         |
| `tools/Makefile`                                                                                  | Build, format-check, lint, schema compilation, zip packaging, and local installation targets.                                 |
| `tools/build`, `tools/setup-dev-symlink`, `tools/logs`, `tools/update`                            | Developer convenience scripts for building/installing, dev symlinking, tailing journal logs, and manual npm updates.          |
| `.github/workflows/ci.yaml`, `.github/workflows/release.yaml`                                     | GitHub Actions workflows for continuous verification and tag-triggered release publishing.                                    |

---

## External Interfaces & Entry Points

| Category                  | Presence                        | Locations & Symbols                                                                                                                                                      | Characteristics                                                                                   |
| :------------------------ | :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| **D-Bus Interfaces**      | Indirect only                   | `this.getSettings()` (`extension.js`, `prefs.js`) via `dconf` backend                                                                                                    | No custom `Gio.DBusExportedObject` or `Gio.DBusProxy` exports.                                    |
| **`GSettings` Keys**      | Present (4 keys)                | `delay-window-created-refresh`, `delay-window-resize-signals`, `delay-save-to-file`, `enable-logging`                                                                    | Integer keys define `<range>` bounds in XML and are clamped via `clampDelay()` in `extension.js`. |
| **Filesystem Reads**      | Present (Async)                 | `WindowStates.prototype.loadFromFile` (`_queryFileInfoAsync`, `_loadContentsAsync` in `src/helpers/windowStates.js`)                                                     | Non-blocking `Gio.File` I/O, `NOFOLLOW_SYMLINKS`, `REGULAR` files only, `<= 1 MiB`, cancellable.  |
| **Filesystem Writes**     | Present (Async)                 | `WindowStates.prototype.saveToFile` (`replace_contents_async` in `src/helpers/windowStates.js`)                                                                          | `PRIVATE \| REPLACE_DESTINATION` (`0600`), single-flight coalesced, cancellable.                  |
| **Subprocess Execution**  | None in runtime JS; dev scripts | `tools/Makefile`, `tools/build`, `tools/logs`, `tools/setup-dev-symlink`, `tools/update`                                                                                 | No `Gio.Subprocess` or `GLib.spawn_*` calls in extension or prefs runtime code.                   |
| **Network (`Soup`)**      | None                            | N/A                                                                                                                                                                      | Zero network imports or sockets.                                                                  |
| **Environment Variables** | Indirect                        | `GLib.get_user_config_dir()` (`src/helpers/windowStates.js`)                                                                                                             | Resolves `$XDG_CONFIG_HOME` (defaults to `~/.config`).                                            |
| **Compositor Signals**    | Present                         | `global.display` (`window-created`, `grab-op-end`), `Main.layoutManager` (`monitors-changed`), `Meta.Window` (10 signals), `Meta.WindowActor` (`first-frame`, `destroy`) | Connected and removed via GNOME Shell's `connectObject` / `disconnectObject`.                     |
| **Window Metadata**       | Present                         | `get_wm_class()`, `get_frame_rect()`, `get_stable_sequence()`, `get_workspace()`, `get_window_type()`, `is_skip_taskbar()`, `get_transient_for()`, state flags           | Window titles (`get_title()`) are never read or persisted.                                        |
| **UI / Notifications**    | Preferences window only         | `Prefs.prototype.fillPreferencesWindow` (`prefs.js`)                                                                                                                     | No GNOME Shell panel indicators, `St` actors, keybindings, notifications, or clipboard access.    |

---

## Configuration Schema (`GSettings`)

| Key                            | Type | Range             | Default | Step (Prefs) | Runtime Effect                                                             |
| :----------------------------- | :--- | :---------------- | :------ | :----------- | :------------------------------------------------------------------------- |
| `delay-window-created-refresh` | `i`  | `0` .. `1000`     | `0`     | `10` ms      | Delay after `first-frame` before calling `restoreSingleWindow(window)`.    |
| `delay-window-resize-signals`  | `i`  | `0` .. `1000`     | `200`   | `10` ms      | Delay after `first-frame` before attaching per-window change signals.      |
| `delay-save-to-file`           | `i`  | `100` .. `600000` | `5000`  | `250` ms     | Debounce interval before snapshotting and writing changed layouts to disk. |
| `enable-logging`               | `b`  | —                 | `false` | —            | Switches `Logger` between `ERROR` (`1`) and `EVERYTHING` (`4`).            |

`extension.js` subscribes to `this._settings.connectObject('changed', () => this._syncSettings(), this)` so preference edits take effect immediately without reloading the extension. `prefs.js` uses `Adw.SpinRow` and `Adw.SwitchRow` bound via `settings.bind(..., Gio.SettingsBindFlags.DEFAULT)` and resets keys via `settings.reset(key)`.

---

## Core Event & Data Flows

### 1. Startup, Monitor Hotplug, and Window Creation

```mermaid
sequenceDiagram
  participant Shell as GNOME Shell / Mutter
  participant Mgr as WindowStateManager
  participant WS as WindowStates
  participant Disk as State JSON File

  Note over Shell,Mgr: Extension Enable
  Shell->>Mgr: enable()
  Mgr->>Mgr: Sync GSettings & connect signals
  Mgr->>Mgr: Monitor existing eligible windows
  Mgr->>WS: loadFromFile() (async)
  WS->>Disk: query_info_async (NOFOLLOW_SYMLINKS)
  WS->>Disk: load_contents_async (<= 1 MiB)
  Disk-->>WS: UTF-8 JSON bytes
  WS->>WS: JSON.parse + sanitizeState()
  WS-->>Mgr: Promise resolved
  Mgr->>Mgr: Schedule full restore (2000 ms)

  Note over Shell,Mgr: New Window Mapped
  Shell->>Mgr: display::window-created(window)
  Mgr->>Shell: Connect actor::first-frame & actor::destroy
  Shell-->>Mgr: actor::first-frame
  Mgr->>Mgr: Disconnect actor listeners
  Mgr->>WS: After delayWindowCreatedRefresh: restoreSingleWindow(window)
  Mgr->>Mgr: After delayWindowResizeSignals: _monitorWindow(window)

  Note over Shell,Mgr: Monitor Topology Change
  Shell->>Mgr: layoutManager::monitors-changed
  Mgr->>Mgr: Cancel pending save debouncer
  Mgr->>Mgr: Schedule full restore (500 ms)
  Mgr->>WS: restoreWindowPositions()
  Mgr->>Mgr: Update lastRefreshedSize
```

Key scheduling constants in `extension.js`:

- `INITIAL_REFRESH_DELAY_MS = 2000` — delay after async state load completes before running the initial full layout restoration.
- `MONITORS_CHANGED_REFRESH_DELAY_MS = 500` — delay after `Main.layoutManager::monitors-changed` before restoring the layout for the new virtual display resolution.

### 2. Per-Window Signal Monitoring & Save Guarding

Each eligible live `Meta.Window` has 10 signals registered through `window.connectObject(..., this)`:

- **Lifecycle:** `unmanaged` -> removes the window from `_monitoredWindows` and calls `window.disconnectObject(this)`.
- **Direct geometry:** `position-changed`, `size-changed`.
- **GObject property notifications:** `notify::above`, `notify::fullscreen`, `notify::maximized-horizontally`, `notify::maximized-vertically`, `notify::minimized`, `notify::on-all-workspaces`.
- **Workspace assignment:** `workspace-changed` (schedules a save without changing the active workspace).

To avoid main-loop timer churn during interactive dragging or resizing, `_handleWindowStateChange()` checks `global.display.get_grab_op?.()` and returns early whenever a grab operation other than `Meta.GrabOp.NONE` is active. The final post-drag geometry is captured by `global.display::grab-op-end`.

Before scheduling or executing a disk save, `WindowStateManager` verifies both of the following conditions:

1. No layout refresh is pending (`!this._refreshDebouncer.isPending`).
2. The active virtual display resolution matches the last completed restoration pass (`windowStates.getWindowSizeKey() === this.lastRefreshedSize`).

If either check fails (for example, while Mutter repositions windows immediately after a monitor hotplug), any pending save timer is cancelled rather than overwriting the destination resolution's layout.

### 3. Single-Window Restoration Sequence

`Window.prototype.restore(currentWindow)` applies persisted state in a fixed order to respect Mutter and Wayland configure semantics:

```mermaid
flowchart TD
  Start["Window.restore(currentWindow)"] --> Unstick{"Saved non-sticky AND currently sticky?"}
  Unstick -->|Yes| DoUnstick["currentWindow.unstick()"]
  Unstick -->|No| WsCheck
  DoUnstick --> WsCheck{"Saved non-sticky?"}
  WsCheck -->|Yes| SetWs["_configureWorkspace(): change_workspace_by_index(idx, true)"]
  WsCheck -->|No| RectCheck
  SetWs --> RectCheck{"_rect differs from get_frame_rect()?"}
  RectCheck -->|Yes| Unmax{"Currently maximized?"}
  Unmax -->|Yes| DoUnmax["currentWindow.unmaximize()"]
  Unmax -->|No| MoveResize
  DoUnmax --> MoveResize["move_frame(true, x, y) then move_resize_frame(true, x, y, w, h)"]
  RectCheck -->|No| Flags
  MoveResize --> Flags["Reconcile maximize, minimize, fullscreen, above, on_all_workspaces"]
  Flags --> Focus{"!this._minimized?"}
  Focus -->|Yes| DoFocus["Activate workspace (if non-sticky) + currentWindow.activate(time)"]
  Focus -->|No| Done["Done"]
  DoFocus --> Done
```

- **Two-step move/resize:** `move_frame()` primes the target position before `move_resize_frame()` so initial Wayland/Mutter configure events reliably apply both position and size.
- **Maximization normalization:** `Window` normalizes maximization to full maximization (`Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL` vs `0`) to align with the zero-argument `window.maximize()` / `window.unmaximize()` API in GNOME Shell 49+.
- **Sticky window handling:** When either the saved state or live window has `_on_all_workspaces` / `is_on_all_workspaces()` set, workspace index comparison and workspace switching are skipped.
- **Targeted vs. full restoration:** Newly opened windows call `restoreSingleWindow(window)` so existing windows (including any with unsaved debounced moves) are left undisturbed. Full `restoreWindowPositions()` runs on initial load and after `monitors-changed`.

---

## State Persistence & Data Model

### On-Disk JSON Structure

State is persisted as pretty-printed UTF-8 JSON (`JSON.stringify(..., null, 2)`) inside `$XDG_CONFIG_HOME/gnome-window-state-manager.json` with `0600` permissions (`Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION`).

```json
{
  "3840x2160": {
    "org.gnome.Terminal:1": {
      "_above": false,
      "_fullscreen": false,
      "_maximized": 0,
      "_minimized": false,
      "_on_all_workspaces": false,
      "_rect": { "x": 100, "y": 100, "width": 1200, "height": 800 },
      "_stable_sequence": 4,
      "_wm_class": "org.gnome.Terminal",
      "_workspace": 0
    }
  }
}
```

- **Outer dictionary key:** Virtual desktop resolution `"<width>x<height>"` from `global.display.get_size()`, validated against `/^\d+x\d+$/`.
- **Inner dictionary key:** `"<wm_class>:<instanceNumber>"` where `instanceNumber` is 1-based after sorting eligible windows of the same `WM_CLASS` by ascending `stable_sequence`.
- **Dictionary implementation:** Both dictionary levels are stored as null-prototype objects (`Object.create(null)`), queried with `Object.hasOwn()`, and runtime per-class grouping uses `Map`.

### `Window` Snapshot Fields

| Field                | Type                                                    | Validation / Normalization Rule                                             |
| :------------------- | :------------------------------------------------------ | :-------------------------------------------------------------------------- |
| `_above`             | `boolean`                                               | Coerced via `Boolean(...)`.                                                 |
| `_fullscreen`        | `boolean`                                               | Coerced via `Boolean(...)`.                                                 |
| `_maximized`         | `number` (`0` or `HORIZONTAL \| VERTICAL`)              | Non-full bitmasks normalize to `0`.                                         |
| `_minimized`         | `boolean`                                               | Coerced via `Boolean(...)`.                                                 |
| `_on_all_workspaces` | `boolean`                                               | Coerced via `Boolean(...)`.                                                 |
| `_rect`              | `{ x, y, width, height }` (`int32`, `width/height > 0`) | Required for `Window.isValidSavedEntry()`; all fields validated as `int32`. |
| `_stable_sequence`   | `number \| null`                                        | Retained if `Number.isInteger(...)`, otherwise `null`.                      |
| `_wm_class`          | `string`                                                | Non-empty string or fallback `'unknown'` (`UNKNOWN_WM_CLASS`).              |
| `_workspace`         | `number`                                                | Non-negative integer; defaults to `0`. Checked `< n_workspaces` on restore. |

Window titles (`Meta.Window.get_title()`) are excluded from `Window` snapshots and never written to disk.

### Window Eligibility & Slot Matching

`isEligibleWindow(window)` (`src/helpers/window.js`) defines the single predicate shared by `extension.js` and `WindowStates._getWindows()`:

- `window.get_window_type() === Meta.WindowType.NORMAL`
- `!window.is_skip_taskbar?.()`
- `!window.get_transient_for?.()`

Dialogs, modal dialogs, skip-taskbar surfaces, and transient child windows are excluded from monitoring, counting, saving, and restoration.

### Storage Bounds, Eviction & Async I/O

| Constant                     | Value             | Behavior                                                                                    |
| :--------------------------- | :---------------- | :------------------------------------------------------------------------------------------ |
| `MAX_STATE_FILE_BYTES`       | `1048576` (1 MiB) | Checked against `Gio.FileInfo.get_size()` before read and `contents.byteLength` after read. |
| `MAX_STORED_RESOLUTIONS`     | `16`              | Oldest resolution keys are evicted via insertion-order LRU (`pruneToLimit`).                |
| `MAX_ENTRIES_PER_RESOLUTION` | `200`             | Oldest window slots per resolution are evicted; active windows refresh recency on save.     |

On save, `WindowStates.saveWindowPositions()` merges open windows into the existing layout for the active resolution so closed applications retain their slots until evicted by the LRU cap. Disk writes are skipped completely when no window snapshot or eviction changed state. Concurrent calls to `saveToFile()` coalesce behind `_isSaving` / `_saveQueued` flags so at most one `replace_contents_async` operation is in flight at a time.

---

## Lifecycle & Resource Management

All resources allocated during `WindowStateManager.enable()` are explicitly released during `WindowStateManager.disable()`.

| Resource / Allocation                                            | Created / Connected In                        | Released / Disconnected In                                  | Mechanism                                                                     |
| :--------------------------------------------------------------- | :-------------------------------------------- | :---------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `Gio.Settings` instance & `changed` listener                     | `extension.js` (`enable()`)                   | `extension.js` (`disable()`)                                | `_settings.disconnectObject(this)`, `_settings = null`, `settingsData = null` |
| `global.display` (`window-created`, `grab-op-end`)               | `extension.js` (`_connectSignals()`)          | `extension.js` (`_disconnectSignals()`)                     | `global.display.disconnectObject(this)`                                       |
| `Main.layoutManager` (`monitors-changed`)                        | `extension.js` (`_connectSignals()`)          | `extension.js` (`_disconnectSignals()`)                     | `Main.layoutManager.disconnectObject(this)`                                   |
| `Meta.Window` per-window listeners (10 signals/window)           | `extension.js` (`_monitorWindow()`)           | `_handleWindowDestroy()` & `_disconnectWindowSignals()`     | `window.disconnectObject(this)` + `_monitoredWindows.clear()`                 |
| `Meta.WindowActor` creation listeners (`first-frame`, `destroy`) | `extension.js` (`_handleWindowCreated()`)     | Inline `cleanup()` & `_clearCreationSignals()`              | `actor.disconnectObject(this)` + `_creationActors.clear()`                    |
| Debounced timers (`refresh`, `save`)                             | `extension.js` (`enable()` -> `Debouncer`)    | `extension.js` (`_clearTimeouts()` -> `Debouncer.cancel()`) | `GLib.source_remove()` + profiler labels via `set_name_by_id`                 |
| Per-window creation timers (`restore-window`, `monitor-window`)  | `extension.js` (`_onWindowReady()`)           | Timer callback removal & `_clearTimeouts()`                 | `GLib.source_remove()` + `_creationTimeouts.clear()`                          |
| Async `Gio.File` reads & writes                                  | `src/helpers/windowStates.js` (`constructor`) | `WindowStates.prototype.destroy()`                          | `_cancellable.cancel()`, flags reset, references nulled                       |
| Bound handlers & scalar configuration fields                     | `extension.js` (`enable()`)                   | `extension.js` (`disable()`)                                | Explicit assignment to `null`                                                 |
| Static `Logger` prefix & verbosity                               | `extension.js` (`_syncSettings()`)            | `extension.js` (`disable()`) -> `Logger.destroy()`          | `LOG_NAME = null`, `LOG_LEVEL = LOG_LEVELS.NOTHING`                           |

All GLib timeout sources are named for GNOME Shell profiler inspection using `GLib.Source.set_name_by_id`:

- `[gnome-window-state-manager] refresh`
- `[gnome-window-state-manager] save`
- `[gnome-window-state-manager] restore-window`
- `[gnome-window-state-manager] monitor-window`

---

## Logging Levels

`Logger` (`src/helpers/logger.js`) emits prefixed entries (`[GNOME Window State Manager] [<TAG>]`) to the GNOME Shell systemd journal (`journalctl /usr/bin/gnome-shell -f`):

| Level Constant | Value | Enabled Methods                                                                             |
| :------------- | :---- | :------------------------------------------------------------------------------------------ |
| `NOTHING`      | `0`   | None (state after `Logger.destroy()`)                                                       |
| `ERROR`        | `1`   | `error` (`console.error`), `log` (`console.log`) — default when `enable-logging` is `false` |
| `INFO`         | `2`   | Above + `info`                                                                              |
| `DEBUG`        | `3`   | Above + `debug`, `time`, `timeEnd`                                                          |
| `EVERYTHING`   | `4`   | All methods — active when `enable-logging` is `true`                                        |

---

## Build, Testing & CI Architecture

### Packaging Pipeline (`tools/Makefile`)

Running `make -f tools/Makefile` executes:

`check` -> `clean` -> `format-check` -> `lint` -> `schemas` (`glib-compile-schemas`) -> `build` -> `zip`

Only runtime files listed in `DIST_FILES` are copied into `dist/` and archived into `dist/gnome-window-state-manager@kyleabaker.github.com.zip`:

- `extension.js`
- `prefs.js`
- `metadata.json`
- `LICENSE`
- `src/`
- `schemas/`

Repository assets (`assets/`), documentation (`README.md`, `ARCHITECTURE.md`, `AGENTS.md`), test suites (`tests/`), and developer tooling (`tools/`) are excluded from the distributable package.

### Headless QA Harness (`tests/fuzz/qa-fuzz-window-state.js`)

Invoked via `npm test` (`gjs -m tests/fuzz/qa-fuzz-window-state.js`), the harness runs outside a live GNOME Shell session by discovering installed `mutter-*` typelib directories via `GIRepository` before dynamically importing `gi://Meta`, `Window`, `WindowStates`, and `Logger`. It stubs `global` and constructs stateful mock `Meta.Window` objects enforcing signed 32-bit integer C marshalling invariants, covering:

- Malformed JSON corpus parsing and null-prototype `WindowStates.sanitizeState()` checks
- Prototype-property `WM_CLASS` collision save/restore round-trips
- Absence of window titles (`_title`) in serialized `Window` snapshots
- `isEligibleWindow()` filtering for dialogs, `skip-taskbar`, transient, and `null` windows
- Partial maximization bitmask normalization and sticky window workspace invariance
- Bounded LRU eviction caps (`16` resolutions, `200` entries per resolution)
- Deterministic seeded randomized property fuzzing (`200` iterations)

### Continuous Integration & Releases

- **CI (`.github/workflows/ci.yaml`):** Runs on all branch pushes and pull requests to `main`. Installs system dependencies (`jq`, `glib2.0-dev`, `zip`, `gnome-shell`), runs `npm ci`, checks Prettier formatting and ESLint, executes `npm test`, runs `make -f tools/Makefile`, and uploads `dist/*.zip` as a build artifact.
- **Release (`.github/workflows/release.yaml`):** Triggers on `v*` tags. Installs dependencies, verifies Prettier formatting, builds `dist/<uuid>.zip` via `make -f tools/Makefile`, and publishes a GitHub Release with the bundle attached.
- Third-party GitHub Actions in both workflows are pinned to full commit SHAs.
