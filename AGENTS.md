# AGENTS.md

Engineering and code quality guidelines for `gnome-window-state-manager` (`gnome-window-state-manager@kyleabaker.github.com`), a native ESM GNOME Shell extension targeting GNOME Shell `49`, `50`, and `51` under `GPL-2.0-only`.

For system structure, process isolation, data flows, and persistence contracts, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Key Commands

Run all commands from the repository root:

- `npm test` — run the standalone headless GJS QA/fuzz harness (`gjs -m tests/fuzz/qa-fuzz-window-state.js`).
- `npm run lint` — run ESLint (`eslint .`, enforces Prettier via `eslint-plugin-prettier`).
- `npm run lint:fix` — auto-fix ESLint issues.
- `npm run format:check` — verify Prettier formatting across `js,ts,xml,html,json,css,scss,yaml,yml,md`.
- `npm run format` — format repository files in place with Prettier.
- `make -f tools/Makefile` — run checks, compile GSettings schemas, and build `dist/<uuid>.zip`.
- `make -f tools/Makefile install` — build, install locally, and enable via `gnome-extensions`.

## DRY Methodology & Code Organization

- **Single source of truth for window helpers:** Reuse `isEligibleWindow`, `getWindowClass`, `getWorkspaceIndex`, `rectsEqual`, and `UNKNOWN_WM_CLASS` from `src/helpers/window.js`. Do not duplicate window eligibility predicates, `WM_CLASS` fallbacks, workspace index extraction, or 4-field frame rectangle comparisons across files.
- **Shared discovery, sorting & slot restoration:** Reuse `WindowStates._getWindows()`, `_getSortedWindows()`, and `_restoreWindowSlot()` rather than repeating `get_tab_list`, `stable_sequence` sorting, or persistent-key lookup logic.
- **Reusable timers (`Debouncer`):** Use `Debouncer` (`src/helpers/debouncer.js`) for debounced `GLib.timeout_add` timers instead of duplicating `GLib.source_remove` / `GLib.timeout_add` / state-reset boilerplate. Name every `GLib` timeout source with `GLib.Source.set_name_by_id` using the `[gnome-window-state-manager] <name>` convention.
- **Data-driven patterns over copy-paste blocks:** Express repetitive boolean checks, settings key mappings (`src/settings/data.js`), and preferences row specs (`TIMING_ROWS` in `prefs.js`) declaratively in arrays/tables iterated with loops.
- **No magic numbers or scattered literals:** Extract numeric bounds, delays, limits, filenames, and fallback strings into named module-level constants. Keep GSettings key names, `<range>` limits, and defaults aligned across `schemas/*.gschema.xml`, `extension.js`, `prefs.js`, and `src/settings/data.js`.
- **Single build & CI pipeline:** Avoid duplicating build, lint, or packaging sequences across multiple shell scripts or workflow blocks. Keep `tools/Makefile` as the single packaging entrypoint.

## GNOME Shell & EGO Compliance

- **Session modes:** Keep `"session-modes": ["user"]` in `metadata.json`. Do not add `"unlock-dialog"` unless strictly required and gated by explicit `Main.sessionMode` handling.
- **Strict process isolation:**
  - Never import `gi://Gtk`, `gi://Gdk`, or `gi://Adw` in `extension.js` or `src/helpers/*`.
  - Never import `gi://Meta`, `gi://Clutter`, `gi://St`, or `resource:///org/gnome/shell/...` in `prefs.js`.
  - Keep shared modules (such as `src/settings/data.js`) free of process-specific GI imports.
- **Complete `enable()` / `disable()` teardown:** Everything created, connected, or initialized in `enable()` must be disconnected, cancelled, reset, and nulled in `disable()`—including `Gio.Settings` instances and `changed` listeners, display/layout/window/actor signals, pending GLib timers, `Gio.Cancellable` handles (via `WindowStates.destroy()`), bound handler closures, scalar state fields, and static `Logger` state (`Logger.destroy()`).
- **Idiomatic signal tracking:** Use GNOME Shell's `target.connectObject(..., this)` and `target.disconnectObject(this)` instead of manual signal ID arrays or maps.
- **Verified `notify::*` property names:** GObject silently accepts arbitrary detail strings on `notify::<prop>` without firing. Verify that every `notify::*` detail matches an actual registered GObject property across target GNOME Shell versions.
- **Safe window/actor creation races:** Always pair `Meta.WindowActor::first-frame` listeners with `destroy` cleanup. Inside deferred creation timeouts, verify `window.get_compositor_private?.()` (and extension liveness) before restoring or monitoring the window.
- **Protect the compositor main thread:**
  - Never perform synchronous filesystem I/O (such as `GLib.file_get_contents` or `GLib.file_test`) on the main thread; always use async, cancellable `Gio.File` APIs.
  - Guard high-frequency geometry signals (`position-changed`, `size-changed`) during active interactive grabs (`global.display.get_grab_op?.() !== Meta.GrabOp.NONE`), relying on `global.display::grab-op-end` for the final geometry.
  - Coalesce concurrent async disk writes (`_isSaving` / `_saveQueued`) and skip disk writes when no window state changed.
- **Declarative Libadwaita preferences (`prefs.js`):**
  - Use idiomatic `Adw.SpinRow`, `Adw.SwitchRow`, `Adw.ActionRow`, `settings.bind(..., Gio.SettingsBindFlags.DEFAULT)`, and `settings.reset(key)`.
  - Keep widget references local to `fillPreferencesWindow(window)`; do not attach GTK widgets to `this` on the `ExtensionPreferences` instance.
  - Never traverse private Libadwaita widget hierarchies (such as `Adw.HeaderBar` internals).
  - Avoid re-entrant signal mutations inside widget change handlers and prefer `notify::active` or property binding over `Gtk.Switch::state-set`.
  - Because `Adw.PreferencesRow:use-markup` defaults to `true`, disable markup (`use_markup: false`) or escape with `GLib.markup_escape_text()` if dynamic text is ever passed to a row title or subtitle.
- **Bundle hygiene:** Only package runtime files via `DIST_FILES` in `tools/Makefile` (`schemas`, `src`, `extension.js`, `LICENSE`, `metadata.json`, `prefs.js`). Do not include `assets/`, `README.md`, `tests/`, `tools/`, or repository documentation in release zips. Never mutate source files inside build targets (`build` runs `format-check`, not `format`).

## Data Integrity, Persistence & Mutter Conventions

- **Prototype-safe collections:** Use `Map` for runtime grouping/counting keyed by client-supplied strings (`WM_CLASS`), `Object.create(null)` for persisted layout dictionaries, and `Object.hasOwn()` for dictionary lookups.
- **Explicit field whitelisting:** Never deserialize JSON into class instances with `Object.assign(this, rawData)`. Explicitly whitelist and validate every field before storing or calling Mutter/GLib C bindings.
- **Numeric marshalling invariants:** Validate that geometry coordinates and dimensions are finite signed 32-bit integers (`[-2147483648, 2147483647]`) with `width > 0` and `height > 0`, and that workspace indices satisfy `Number.isInteger(idx) && idx >= 0 && idx < n_workspaces`. Clamp timer delays before calling `GLib.timeout_add`.
- **Safe, private, bounded persistence:**
  - Query file metadata with `Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS`, require `Gio.FileType.REGULAR`, and enforce the `1 MiB` (`MAX_STATE_FILE_BYTES`) cap before and after reading.
  - Write state files with `Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION` (`0600`).
  - Do not read or persist window titles (`window.get_title()`).
  - Preserve bounded LRU eviction limits (`16` resolutions, `200` entries per resolution).
  - Guard saves against pending refreshes and resolution mismatches (`getWindowSizeKey() !== lastRefreshedSize`) so monitor hotplug transitions restore rather than overwrite saved layouts.
- **Settings validation & live updates:** Every integer GSettings key must declare `<range>` bounds and a non-empty `<description>` in `schemas/*.gschema.xml`, plus runtime clamping via `clampDelay()`. Subscribe to `Gio.Settings::changed` so changes take effect immediately without reloading.
- **Mutter restoration behavior:**
  - Scope newly created window restoration to `restoreSingleWindow(window)` so existing windows and unsaved moves are not disturbed.
  - Do not activate workspaces unconditionally inside `workspace-changed` handlers.
  - Normalize maximization tracking to full maximization (`HORIZONTAL | VERTICAL` vs `0`) when calling zero-argument `window.maximize()` / `window.unmaximize()`.
  - Skip workspace index comparisons and workspace changes for sticky (`on-all-workspaces`) windows; unstick before moving a window transitioning to non-sticky.
  - Call `move_frame()` before `move_resize_frame()` to preserve reliable positioning during Wayland/Mutter initial configure events.
- **Logging discipline:** Keep default verbosity at `Logger.LOG_LEVELS.ERROR`, log expected absent states (such as no saved layout for a resolution) at `debug`, route errors through `console.error`, and sanitize or avoid logging raw multi-line control sequences if exposing untrusted strings.

## JavaScript Style, Licensing & Documentation

- **Native ESM:** Modules are strict by default; do not add `'use strict';` directives.
- **Strict equality:** Always use `===` and `!==`.
- **Formatting & lint rules:** Follow `.prettierrc` (`singleQuote: true`, `semi: true`, `tabWidth: 2`, `printWidth: 80`, `trailingComma: "es5"`, `@prettier/plugin-xml`) and `eslint.config.js` (`ecmaVersion: 2022`, ignores `dist/**`). Remember Prettier formats `**/*.md` files as well.
- **License consistency:** Keep all headers, `package.json`, `LICENSE`, and `README.md` aligned on `GPL-2.0-only`. Include the standard GPL-2.0 header block in new JS files.
- **JSDoc & comments:** Document exported classes, functions, and methods with accurate JSDoc `@param` and `@returns` annotations. Keep inline comments factual and synchronized with current schema defaults and GNOME Shell behavior.
- **Target shell API verification:** When modifying Mutter or Libadwaita calls, verify typelib compatibility against the versions declared in `metadata.json` (`49`, `50`, `51`).

## Dependencies & CI Hygiene

- Keep developer and lint tooling in `devDependencies` and install via `npm ci` in CI.
- Keep dependency updates (`tools/update`) strictly separate from routine builds (`tools/build` / `tools/Makefile`), and use `--ignore-scripts` for automated package update commands.
- Pin third-party GitHub Actions in `.github/workflows/*.yaml` to full commit SHAs with a trailing version comment (e.g., `# v7.0.1`).

## Verification Before Finishing

1. Run `npm run format:check` and `npm run lint`.
2. Run `npm test` — when changing `Window`, `WindowStates`, eligibility filtering, normalization, or persistence limits, add corresponding coverage in `tests/fuzz/qa-fuzz-window-state.js`.
3. When modifying packaging, `metadata.json`, or GSettings XML schemas, run `make -f tools/Makefile` to confirm clean schema compilation and zip creation.
