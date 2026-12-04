/*
 * GNOME Window State Manager for GNOME Shell
 *
 * Copyright (C) 2025
 *     Kishor Viswanathan <https://github.com/kishorviswanathan/window-state-manager>
 * Copyright (C) 2026
 *     Kyle Baker <https://github.com/kyleabaker/gnome-window-state-manager>
 *
 * This file is part of the gnome-shell extension GNOME Window State Manager.
 *
 * gnome-shell extension GNOME Window State Manager is free software: you can
 * redistribute it and/or modify it under the terms of the GNU
 * General Public License as published by the Free Software
 * Foundation, version 2 of the License.
 *
 * gnome-shell extension GNOME Window State Manager is distributed in the hope that it
 * will be useful, but WITHOUT ANY WARRANTY; without even the
 * implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
 * PURPOSE.  See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with gnome-shell extension GNOME Window State Manager.  If not, see
 * <http://www.gnu.org/licenses/>.
 */
import Meta from 'gi://Meta';
import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { createSettingsData } from './src/settings/data.js';
import { Debouncer } from './src/helpers/debouncer.js';
import { Logger } from './src/helpers/logger.js';
import { isEligibleWindow } from './src/helpers/window.js';
import { WindowStates } from './src/helpers/windowStates.js';

const EXTENSION_LOG_NAME = 'GNOME Window State Manager';
const LOG_LEVEL_DEFAULT = Logger.LOG_LEVELS.ERROR;
const LOG_LEVEL_EVERYTHING = Logger.LOG_LEVELS.EVERYTHING;

const DELAY_WINDOW_CREATED_REFRESH_MIN = 0;
const DELAY_WINDOW_CREATED_REFRESH_MAX = 1000;
const DELAY_WINDOW_CREATED_REFRESH_DEFAULT = 0;

const DELAY_WINDOW_RESIZE_SIGNALS_MIN = 0;
const DELAY_WINDOW_RESIZE_SIGNALS_MAX = 1000;
const DELAY_WINDOW_RESIZE_SIGNALS_DEFAULT = 200;

const DELAY_SAVE_TO_FILE_MIN = 100;
const DELAY_SAVE_TO_FILE_MAX = 600000;
const DELAY_SAVE_TO_FILE_DEFAULT = 5000;

const INITIAL_REFRESH_DELAY_MS = 2000;
const MONITORS_CHANGED_REFRESH_DELAY_MS = 500;

/**
 * Clamps a numeric delay value into `[min, max]`, falling back when non-finite.
 *
 * @param {number} value - Raw setting value.
 * @param {number} min - Minimum allowed delay in milliseconds.
 * @param {number} max - Maximum allowed delay in milliseconds.
 * @param {number} fallback - Default value used when `value` is not finite.
 * @returns {number} Clamped integer delay in milliseconds.
 */
function clampDelay(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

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
export default class WindowStateManager extends Extension {
  /**
   * Initializes settings, logging, compositor signal listeners, and asynchronous state loading.
   *
   * @returns {void}
   */
  enable() {
    this._settings = this.getSettings();
    this.settingsData = createSettingsData(this._settings);
    this._syncSettings();
    this._settings.connectObject('changed', () => this._syncSettings(), this);
    Logger.info('Extension enabled.');

    const windowStates = new WindowStates();
    this.windowStates = windowStates;
    this._monitoredWindows = new Set();
    this._creationTimeouts = new Set();
    this._creationActors = new Set();
    this._refreshDebouncer = new Debouncer('refresh');
    this._saveDebouncer = new Debouncer('save');
    this.lastRefreshedSize = this.windowStates.getWindowSizeKey();

    // Bind handlers to avoid repeated closure creation
    this._onWindowCreated = this._handleWindowCreated.bind(this);
    this._onGrabOpEnd = this._scheduleSave.bind(this);
    this._onMonitorsChanged = this._handleMonitorsChanged.bind(this);
    this._onWindowDestroy = this._handleWindowDestroy.bind(this);
    this._onWindowStateChange = this._handleWindowStateChange.bind(this);
    this._onSaveTimeout = this._handleSaveTimeout.bind(this);
    this._onRefreshTimeout = this._handleRefreshTimeout.bind(this);

    this._connectSignals();

    // Attach signals to existing windows
    global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).forEach((w) => {
      this._monitorWindow(w);
    });

    // Load persisted state asynchronously before running initial restore
    windowStates
      .loadFromFile()
      .then(() => {
        if (this.windowStates !== windowStates) return;
        this._scheduleRefresh('Initial Load', INITIAL_REFRESH_DELAY_MS);
      })
      .catch((e) => {
        Logger.error(`Unexpected error loading saved state: ${e.message}`);
      });
  }

  /**
   * Disconnects all compositor and settings signals, cancels active timers and async I/O,
   * and clears all instance references.
   *
   * @returns {void}
   */
  disable() {
    this._settings?.disconnectObject(this);
    this._disconnectSignals();
    this._disconnectWindowSignals();
    this._clearTimeouts();
    this._clearCreationSignals();

    this.windowStates?.destroy();
    this.windowStates = null;
    this._settings = null;
    this.settingsData = null;
    this._monitoredWindows = null;
    this._creationTimeouts = null;
    this._creationActors = null;
    this._refreshDebouncer = null;
    this._saveDebouncer = null;
    this.lastRefreshedSize = null;
    this.delayWindowCreatedRefresh = null;
    this.delayWindowResizeSignals = null;
    this.delaySaveToFile = null;
    this._onWindowCreated = null;
    this._onGrabOpEnd = null;
    this._onMonitorsChanged = null;
    this._onWindowDestroy = null;
    this._onWindowStateChange = null;
    this._onSaveTimeout = null;
    this._onRefreshTimeout = null;
    Logger.info('Extension disabled.');
    Logger.destroy();
  }

  /**
   * Reads and clamps all GSettings values and updates the logger verbosity level.
   *
   * @returns {void}
   */
  _syncSettings() {
    if (!this.settingsData) return;

    this.delayWindowCreatedRefresh = clampDelay(
      this.settingsData.DELAY_WINDOW_CREATED_REFRESH.get(),
      DELAY_WINDOW_CREATED_REFRESH_MIN,
      DELAY_WINDOW_CREATED_REFRESH_MAX,
      DELAY_WINDOW_CREATED_REFRESH_DEFAULT
    );
    this.delayWindowResizeSignals = clampDelay(
      this.settingsData.DELAY_WINDOW_RESIZE_SIGNALS.get(),
      DELAY_WINDOW_RESIZE_SIGNALS_MIN,
      DELAY_WINDOW_RESIZE_SIGNALS_MAX,
      DELAY_WINDOW_RESIZE_SIGNALS_DEFAULT
    );
    this.delaySaveToFile = clampDelay(
      this.settingsData.DELAY_SAVE_TO_FILE.get(),
      DELAY_SAVE_TO_FILE_MIN,
      DELAY_SAVE_TO_FILE_MAX,
      DELAY_SAVE_TO_FILE_DEFAULT
    );

    const logLevel = this.settingsData.ENABLE_LOGGING.get()
      ? LOG_LEVEL_EVERYTHING
      : LOG_LEVEL_DEFAULT;

    Logger.init(EXTENSION_LOG_NAME, logLevel);
  }

  /**
   * Connects display-level and monitor-layout signals managed by this extension.
   *
   * @returns {void}
   */
  _connectSignals() {
    global.display.connectObject(
      // Watch for new windows being opened to restore their specific positions
      'window-created',
      this._onWindowCreated,
      // Watch for windows finishing interactive moves/resizes to save state
      'grab-op-end',
      this._onGrabOpEnd,
      this
    );

    // Watch for monitor hotplug/layout changes to restore saved layouts
    Main.layoutManager.connectObject(
      'monitors-changed',
      this._onMonitorsChanged,
      this
    );
  }

  /**
   * Cancels pending saves and schedules a full layout restoration after monitor topology changes.
   *
   * @returns {void}
   */
  _handleMonitorsChanged() {
    this._saveDebouncer?.cancel();
    this._scheduleRefresh(
      'Monitors Changed',
      MONITORS_CHANGED_REFRESH_DELAY_MS
    );
  }

  /**
   * Handles `Meta.Display::window-created`, waiting for the window actor's `first-frame`
   * (with `destroy` cleanup) before restoring and monitoring the window.
   *
   * @param {Meta.Display} _display - Compositor display emitting the signal.
   * @param {Meta.Window} window - Newly created window.
   * @returns {void}
   */
  _handleWindowCreated(_display, window) {
    if (!isEligibleWindow(window)) return;

    Logger.time('_handleWindowCreated');

    const actor = window.get_compositor_private();
    if (actor) {
      if (this._creationActors.has(actor)) {
        Logger.timeEnd('_handleWindowCreated');
        return;
      }

      const cleanup = () => {
        if (!this._creationActors?.has(actor)) return;
        this._creationActors.delete(actor);
        actor.disconnectObject(this);
      };

      this._creationActors.add(actor);
      actor.connectObject(
        'first-frame',
        () => {
          cleanup();
          this._onWindowReady(window);
        },
        'destroy',
        () => {
          cleanup();
        },
        this
      );
    } else {
      Logger.debug(
        'Window first-frame signal not available, using fallback instead.'
      );
      this._onWindowReady(window);
    }

    Logger.timeEnd('_handleWindowCreated');
  }

  /**
   * Schedules targeted restoration and delayed signal monitoring for a newly mapped window.
   *
   * @param {Meta.Window} window - Newly mapped eligible window.
   * @returns {void}
   */
  _onWindowReady(window) {
    if (!this.windowStates) return;

    Logger.time('_onWindowReady');

    // Restore only the newly created window without disturbing other windows
    const restoreTimeoutId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      this.delayWindowCreatedRefresh,
      () => {
        this._creationTimeouts?.delete(restoreTimeoutId);
        if (this.windowStates && window.get_compositor_private?.()) {
          this.windowStates.restoreSingleWindow(window);
        }
        return GLib.SOURCE_REMOVE;
      }
    );
    GLib.Source.set_name_by_id(
      restoreTimeoutId,
      '[gnome-window-state-manager] restore-window'
    );
    this._creationTimeouts.add(restoreTimeoutId);

    // Attach state change listeners after initial creation settles
    const monitorTimeoutId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      this.delayWindowResizeSignals,
      () => {
        this._creationTimeouts?.delete(monitorTimeoutId);
        if (this.windowStates && window.get_compositor_private?.()) {
          this._monitorWindow(window);
        }
        return GLib.SOURCE_REMOVE;
      }
    );
    GLib.Source.set_name_by_id(
      monitorTimeoutId,
      '[gnome-window-state-manager] monitor-window'
    );
    this._creationTimeouts.add(monitorTimeoutId);

    Logger.timeEnd('_onWindowReady');
  }

  /**
   * Disconnects global display and layout-manager signals.
   *
   * @returns {void}
   */
  _disconnectSignals() {
    global.display.disconnectObject(this);
    Main.layoutManager.disconnectObject(this);
  }

  /**
   * Disconnects per-window signal listeners from all currently monitored windows.
   *
   * @returns {void}
   */
  _disconnectWindowSignals() {
    if (this._monitoredWindows) {
      for (const window of this._monitoredWindows) {
        window.disconnectObject(this);
      }
      this._monitoredWindows.clear();
    }
  }

  /**
   * Attaches geometry, workspace, and window-state change listeners to an eligible window.
   *
   * @param {Meta.Window} window - Live window to monitor.
   * @returns {void}
   */
  _monitorWindow(window) {
    if (!isEligibleWindow(window)) return;
    if (!window.get_compositor_private?.()) return;
    if (this._monitoredWindows.has(window)) return;

    this._monitoredWindows.add(window);
    window.connectObject(
      // Clean up our tracking if the window is destroyed
      'unmanaged',
      this._onWindowDestroy,
      // Direct geometry signals
      'position-changed',
      this._onWindowStateChange,
      'size-changed',
      this._onWindowStateChange,
      // GObject property notifications
      'notify::above',
      this._onWindowStateChange,
      'notify::fullscreen',
      this._onWindowStateChange,
      'notify::maximized-horizontally',
      this._onWindowStateChange,
      'notify::maximized-vertically',
      this._onWindowStateChange,
      'notify::minimized',
      this._onWindowStateChange,
      'notify::on-all-workspaces',
      this._onWindowStateChange,
      // Workspace assignment changes
      'workspace-changed',
      this._onWindowStateChange,
      this
    );
  }

  /**
   * Handles `Meta.Window::unmanaged` by removing the window from tracking and disconnecting signals.
   *
   * @param {Meta.Window} window - Unmanaged window.
   * @returns {void}
   */
  _handleWindowDestroy(window) {
    if (this._monitoredWindows?.has(window)) {
      this._monitoredWindows.delete(window);
      window.disconnectObject(this);
    }
  }

  /**
   * Handles per-window state/geometry notifications, suppressing high-frequency timer churn
   * during active interactive grab operations (captured on `grab-op-end`).
   *
   * @returns {void}
   */
  _handleWindowStateChange() {
    const grabOp = global.display.get_grab_op?.();
    if (grabOp !== undefined && grabOp !== Meta.GrabOp.NONE) return;

    this._scheduleSave();
  }

  /**
   * Cancels all pending debouncers and per-window creation timeouts.
   *
   * @returns {void}
   */
  _clearTimeouts() {
    this._refreshDebouncer?.cancel();
    this._saveDebouncer?.cancel();
    if (this._creationTimeouts) {
      this._creationTimeouts.forEach((id) => GLib.source_remove(id));
      this._creationTimeouts.clear();
    }
  }

  /**
   * Disconnects pending `first-frame`/`destroy` listeners from tracked window actors.
   *
   * @returns {void}
   */
  _clearCreationSignals() {
    if (this._creationActors) {
      for (const actor of this._creationActors) {
        actor.disconnectObject(this);
      }
      this._creationActors.clear();
    }
  }

  /**
   * Schedules a debounced full-layout restoration pass.
   *
   * @param {string} reason - Diagnostic reason logged at debug verbosity.
   * @param {number} [delay=INITIAL_REFRESH_DELAY_MS] - Delay in milliseconds before restoring.
   * @returns {void}
   */
  _scheduleRefresh(reason, delay = INITIAL_REFRESH_DELAY_MS) {
    Logger.debug('Reason: ' + reason);

    const safeDelay = clampDelay(
      delay,
      0,
      DELAY_SAVE_TO_FILE_MAX,
      INITIAL_REFRESH_DELAY_MS
    );

    this._refreshDebouncer?.schedule(
      safeDelay,
      this._onRefreshTimeout,
      DELAY_SAVE_TO_FILE_MAX
    );
  }

  /**
   * Executes the scheduled refresh callback.
   *
   * @returns {void}
   */
  _handleRefreshTimeout() {
    this._refreshState();
  }

  /**
   * Schedules a debounced state save unless a layout refresh is pending or the display
   * resolution has changed since the last refresh.
   *
   * @returns {void}
   */
  _scheduleSave() {
    if (!this.windowStates || !this._saveDebouncer) return;

    // Do not save post-hotplug or startup positions before a pending refresh completes
    if (
      this._refreshDebouncer?.isPending ||
      this.windowStates.getWindowSizeKey() !== this.lastRefreshedSize
    ) {
      this._saveDebouncer.cancel();
      return;
    }

    Logger.time('_scheduleSave');

    this._saveDebouncer.schedule(
      this.delaySaveToFile,
      this._onSaveTimeout,
      DELAY_SAVE_TO_FILE_MAX
    );

    Logger.timeEnd('_scheduleSave');
  }

  /**
   * Persists current window positions when the display resolution matches the last refresh.
   *
   * @returns {void}
   */
  _handleSaveTimeout() {
    if (
      this.windowStates &&
      this.windowStates.getWindowSizeKey() === this.lastRefreshedSize
    ) {
      this.windowStates.saveWindowPositions();
    }
  }

  /**
   * Restores saved window positions for the active display size and updates `lastRefreshedSize`.
   *
   * @returns {void}
   */
  _refreshState() {
    Logger.time('_refreshState');

    if (!this.windowStates) return;

    const currentSize = this.windowStates.getWindowSizeKey();

    // Always attempt restore when triggered by monitor layout change or startup
    this.windowStates.restoreWindowPositions();
    this.lastRefreshedSize = currentSize;

    Logger.timeEnd('_refreshState');
  }
}
