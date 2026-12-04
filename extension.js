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
'use strict';

import Meta from 'gi://Meta';
import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { createSettingsData } from './src/settings/data.js';
import { Logger } from './src/helpers/logger.js';
import { isEligibleWindow } from './src/helpers/window.js';
import { WindowStates } from './src/helpers/windowStates.js';

const EXTENSION_LOG_NAME = 'GNOME Window State Manager';
const LOG_LEVEL_DEFAULT = Logger.LOG_LEVELS.INFO;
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

function clampDelay(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

export default class WindowStateManager extends Extension {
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
    this.lastRefreshedSize = this.windowStates.getWindowSizeKey();

    // Bind handlers to avoid repeated closure creation
    this._onWindowCreated = this._handleWindowCreated.bind(this);
    this._onGrabOpEnd = this._scheduleSave.bind(this);
    this._onMonitorsChanged = this._handleMonitorsChanged.bind(this);
    this._onWindowDestroy = this._handleWindowDestroy.bind(this);
    this._onWindowStateChange = this._scheduleSave.bind(this);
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

  _connectSignals() {
    global.display.connectObject(
      // Watch for new windows being opened to restore their specific positions
      'window-created',
      this._onWindowCreated,
      // Watch for windows being moved/resized to save state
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

  _handleMonitorsChanged() {
    if (this._savePending) {
      GLib.source_remove(this._savePending);
      this._savePending = null;
    }
    this._scheduleRefresh(
      'Monitors Changed',
      MONITORS_CHANGED_REFRESH_DELAY_MS
    );
  }

  _handleWindowCreated(display, window) {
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
    this._creationTimeouts.add(monitorTimeoutId);

    Logger.timeEnd('_onWindowReady');
  }

  _disconnectSignals() {
    global.display.disconnectObject(this);
    Main.layoutManager.disconnectObject(this);
  }

  _disconnectWindowSignals() {
    if (this._monitoredWindows) {
      for (const window of this._monitoredWindows) {
        window.disconnectObject(this);
      }
      this._monitoredWindows.clear();
    }
  }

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
      'notify::monitor-changed',
      this._onWindowStateChange,
      'notify::on-all-workspaces',
      this._onWindowStateChange,
      'notify::rect',
      this._onWindowStateChange,
      // Workspace assignment changes
      'workspace-changed',
      this._onWindowStateChange,
      this
    );
  }

  _handleWindowDestroy(window) {
    if (this._monitoredWindows?.has(window)) {
      this._monitoredWindows.delete(window);
      window.disconnectObject(this);
    }
  }

  _clearTimeouts() {
    if (this._refreshPending) {
      GLib.source_remove(this._refreshPending);
      this._refreshPending = null;
    }
    if (this._savePending) {
      GLib.source_remove(this._savePending);
      this._savePending = null;
    }
    if (this._creationTimeouts) {
      this._creationTimeouts.forEach((id) => GLib.source_remove(id));
      this._creationTimeouts.clear();
    }
  }

  _clearCreationSignals() {
    if (this._creationActors) {
      for (const actor of this._creationActors) {
        actor.disconnectObject(this);
      }
      this._creationActors.clear();
    }
  }

  _scheduleRefresh(reason, delay = INITIAL_REFRESH_DELAY_MS) {
    Logger.debug('Reason: ' + reason);
    if (this._refreshPending) GLib.source_remove(this._refreshPending);

    const safeDelay = clampDelay(
      delay,
      0,
      DELAY_SAVE_TO_FILE_MAX,
      INITIAL_REFRESH_DELAY_MS
    );

    this._refreshPending = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      safeDelay,
      this._onRefreshTimeout
    );
  }

  _handleRefreshTimeout() {
    this._refreshPending = null;
    this._refreshState();
    return GLib.SOURCE_REMOVE;
  }

  _scheduleSave() {
    if (!this.windowStates) return;

    // Do not save post-hotplug or startup positions before a pending refresh completes
    if (
      this._refreshPending ||
      this.windowStates.getWindowSizeKey() !== this.lastRefreshedSize
    ) {
      if (this._savePending) {
        GLib.source_remove(this._savePending);
        this._savePending = null;
      }
      return;
    }

    Logger.time('_scheduleSave');

    // If a save is already queued, cancel it and restart the timer
    if (this._savePending) GLib.source_remove(this._savePending);

    this._savePending = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      this.delaySaveToFile,
      this._onSaveTimeout
    );

    Logger.timeEnd('_scheduleSave');
  }

  _handleSaveTimeout() {
    this._savePending = null;
    if (
      this.windowStates &&
      this.windowStates.getWindowSizeKey() === this.lastRefreshedSize
    ) {
      this.windowStates.saveWindowPositions();
    }
    return GLib.SOURCE_REMOVE;
  }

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
