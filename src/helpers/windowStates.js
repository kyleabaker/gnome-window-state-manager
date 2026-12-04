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
import Gio from 'gi://Gio';

import { Logger } from './logger.js';
import { Window, isEligibleWindow } from './window.js';

const MAX_STATE_FILE_BYTES = 1024 * 1024; // 1 MiB
const DISPLAY_SIZE_KEY_RE = /^\d+x\d+$/;

export class WindowStates {
  constructor() {
    this.savePath = GLib.build_filenamev([
      GLib.get_user_config_dir(),
      'gnome-window-state-manager.json',
    ]);
    this._file = Gio.File.new_for_path(this.savePath);
    this._cancellable = new Gio.Cancellable();
    this._destroyed = false;
    this._loaded = false;
    this._isSaving = false;
    this._saveQueued = false;
    // windowStates structure: { "1920x1080": { "wm_class:index": WindowObject } }
    this.windowStates = Object.create(null);
  }

  static sanitizeState(parsed) {
    const sanitized = Object.create(null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return sanitized;
    }

    for (const sizeKey of Object.keys(parsed)) {
      if (!DISPLAY_SIZE_KEY_RE.test(sizeKey)) continue;
      const rawLayout = parsed[sizeKey];
      if (
        !rawLayout ||
        typeof rawLayout !== 'object' ||
        Array.isArray(rawLayout)
      ) {
        continue;
      }

      const cleanLayout = Object.create(null);
      for (const persistentKey of Object.keys(rawLayout)) {
        const rawEntry = rawLayout[persistentKey];
        if (!Window.isValidSavedEntry(rawEntry)) continue;
        cleanLayout[persistentKey] = new Window(rawEntry);
      }
      sanitized[sizeKey] = cleanLayout;
    }

    return sanitized;
  }

  destroy() {
    this._destroyed = true;
    this._loaded = false;
    this._saveQueued = false;
    if (this._cancellable) {
      this._cancellable.cancel();
      this._cancellable = null;
    }
    this._file = null;
    this.windowStates = null;
  }

  _getWindows() {
    return global.display
      .get_tab_list(Meta.TabList.NORMAL_ALL, null)
      .filter((w) => isEligibleWindow(w));
  }

  getWindowSizeKey() {
    const size = global.display.get_size();
    return `${size[0]}x${size[1]}`;
  }

  saveWindowPositions() {
    if (this._destroyed || !this._loaded || !this.windowStates) return;

    Logger.debug(`Saving window positions to disk...`);
    const displaySizeKey = this.getWindowSizeKey();

    // Merge with existing data so we don't lose windows that are currently closed
    const currentLayout = Object.hasOwn(this.windowStates, displaySizeKey)
      ? this.windowStates[displaySizeKey]
      : Object.create(null);
    const appCounts = new Map();

    // Get windows and SORT them by stable_sequence
    // Pre-cache sequence numbers to avoid repeated GObject introspection calls during sorting
    const windows = this._getWindows()
      .map((w) => ({ window: w, seq: w.get_stable_sequence?.() ?? 0 }))
      .sort((a, b) => a.seq - b.seq);

    let hasChanged = false;

    for (const { window } of windows) {
      const wmClass = window.get_wm_class() || 'unknown';
      const count = (appCounts.get(wmClass) ?? 0) + 1;
      appCounts.set(wmClass, count);

      const persistentKey = `${wmClass}:${count}`;
      const existing = Object.hasOwn(currentLayout, persistentKey)
        ? currentLayout[persistentKey]
        : null;

      if (!existing || !Window.isStateEqual(existing, window)) {
        hasChanged = true;
        currentLayout[persistentKey] = new Window(window);

        Logger.debug(
          `Saved ${persistentKey} at ${currentLayout[persistentKey]._rect.x},${currentLayout[persistentKey]._rect.y}`
        );
      }
    }

    if (!hasChanged) {
      Logger.debug('No window state changes detected, skipping save to disk.');
      return;
    }

    this.windowStates[displaySizeKey] = currentLayout;
    this.saveToFile();
  }

  restoreWindowPositions() {
    if (this._destroyed || !this._loaded || !this.windowStates) return;

    Logger.debug(`Attempting to restore window positions...`);
    const displaySizeKey = this.getWindowSizeKey();
    const savedLayout = Object.hasOwn(this.windowStates, displaySizeKey)
      ? this.windowStates[displaySizeKey]
      : null;

    if (!savedLayout) {
      Logger.error(`No saved layout found for resolution ${displaySizeKey}`);
      return;
    }

    // Get all active windows once to avoid repeated filtering
    const allWindows = this._getWindows();

    // Group windows by class with pre-cached sequence numbers
    const windowsByClass = new Map();
    for (const window of allWindows) {
      const wmClass = window.get_wm_class() || 'unknown';
      let group = windowsByClass.get(wmClass);
      if (!group) {
        group = [];
        windowsByClass.set(wmClass, group);
      }
      group.push({
        window,
        seq: window.get_stable_sequence?.() ?? 0,
      });
    }

    // Iterate directly through grouped windows to avoid secondary search loops and indexOf lookups
    for (const [wmClass, sameAppWindows] of windowsByClass) {
      sameAppWindows.sort((a, b) => a.seq - b.seq);
      for (let i = 0; i < sameAppWindows.length; i++) {
        const { window } = sameAppWindows[i];
        const persistentKey = `${wmClass}:${i + 1}`;
        const rawSaved = Object.hasOwn(savedLayout, persistentKey)
          ? savedLayout[persistentKey]
          : null;

        // Match against saved layout; avoid allocating Window instance if state is already equal
        if (
          rawSaved &&
          Window.isValidSavedEntry(rawSaved) &&
          !Window.isStateEqual(rawSaved, window)
        ) {
          Logger.debug(`Restoring instance ${i + 1} of '${wmClass}'`);
          const savedState =
            rawSaved instanceof Window ? rawSaved : new Window(rawSaved);
          savedState.restore(window);
        }
      }
    }
  }

  restoreSingleWindow(targetWindow) {
    if (this._destroyed || !this._loaded || !this.windowStates) return;
    if (!isEligibleWindow(targetWindow)) return;

    const displaySizeKey = this.getWindowSizeKey();
    const savedLayout = Object.hasOwn(this.windowStates, displaySizeKey)
      ? this.windowStates[displaySizeKey]
      : null;

    if (!savedLayout) {
      Logger.debug(`No saved layout found for resolution ${displaySizeKey}`);
      return;
    }

    const wmClass = targetWindow.get_wm_class() || 'unknown';
    const sameAppWindows = this._getWindows()
      .filter((w) => (w.get_wm_class() || 'unknown') === wmClass)
      .map((w) => ({ window: w, seq: w.get_stable_sequence?.() ?? 0 }))
      .sort((a, b) => a.seq - b.seq);

    const idx = sameAppWindows.findIndex(
      (item) => item.window === targetWindow
    );
    if (idx === -1) return;

    const persistentKey = `${wmClass}:${idx + 1}`;
    const rawSaved = Object.hasOwn(savedLayout, persistentKey)
      ? savedLayout[persistentKey]
      : null;

    if (
      rawSaved &&
      Window.isValidSavedEntry(rawSaved) &&
      !Window.isStateEqual(rawSaved, targetWindow)
    ) {
      Logger.debug(`Restoring instance ${idx + 1} of '${wmClass}'`);
      const savedState =
        rawSaved instanceof Window ? rawSaved : new Window(rawSaved);
      savedState.restore(targetWindow);
    }
  }

  saveToFile() {
    if (
      this._destroyed ||
      !this._cancellable ||
      this._cancellable.is_cancelled()
    ) {
      return;
    }

    Logger.time('saveToFile');

    if (this._isSaving) {
      this._saveQueued = true;
      Logger.timeEnd('saveToFile');
      return;
    }
    this._isSaving = true;

    const cancellable = this._cancellable;
    const contents = JSON.stringify(this.windowStates, null, 2);
    const bytes = new GLib.Bytes(contents);

    this._file.replace_contents_async(
      bytes.get_data(),
      null,
      false,
      Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
      cancellable,
      (file, res) => {
        try {
          file.replace_contents_finish(res);
          Logger.debug(`Saved state to ${this.savePath}`);
        } catch (e) {
          if (!e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
            Logger.error(`Failed to save state to disk: ${e.message}`);
          }
        }
        this._isSaving = false;
        if (
          this._saveQueued &&
          !this._destroyed &&
          this._cancellable &&
          !this._cancellable.is_cancelled()
        ) {
          this._saveQueued = false;
          this.saveToFile();
        } else {
          this._saveQueued = false;
        }
      }
    );

    Logger.timeEnd('saveToFile');
  }

  _queryFileInfoAsync(cancellable) {
    return new Promise((resolve, reject) => {
      this._file.query_info_async(
        'standard::type,standard::size',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_DEFAULT,
        cancellable,
        (file, res) => {
          try {
            resolve(file.query_info_finish(res));
          } catch (e) {
            reject(e);
          }
        }
      );
    });
  }

  _loadContentsAsync(cancellable) {
    return new Promise((resolve, reject) => {
      this._file.load_contents_async(cancellable, (file, res) => {
        try {
          const [, contents] = file.load_contents_finish(res);
          resolve(contents);
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  async loadFromFile() {
    Logger.time('loadFromFile');
    const cancellable = this._cancellable;
    if (this._destroyed || !cancellable || cancellable.is_cancelled()) {
      Logger.timeEnd('loadFromFile');
      return this.windowStates;
    }

    try {
      const info = await this._queryFileInfoAsync(cancellable);
      if (this._destroyed || cancellable.is_cancelled()) {
        Logger.timeEnd('loadFromFile');
        return this.windowStates;
      }

      if (info.get_file_type() !== Gio.FileType.REGULAR) {
        Logger.error(
          `Refusing to load non-regular state file: ${this.savePath}`
        );
        this.windowStates = Object.create(null);
        this._loaded = true;
        Logger.timeEnd('loadFromFile');
        return this.windowStates;
      }

      if (info.get_size() > MAX_STATE_FILE_BYTES) {
        Logger.error(
          `Refusing to load state file exceeding ${MAX_STATE_FILE_BYTES} bytes: ${this.savePath}`
        );
        this.windowStates = Object.create(null);
        this._loaded = true;
        Logger.timeEnd('loadFromFile');
        return this.windowStates;
      }

      const contents = await this._loadContentsAsync(cancellable);
      if (this._destroyed || cancellable.is_cancelled()) {
        Logger.timeEnd('loadFromFile');
        return this.windowStates;
      }

      if (contents.byteLength > MAX_STATE_FILE_BYTES) {
        Logger.error(
          `Refusing to parse state file exceeding ${MAX_STATE_FILE_BYTES} bytes: ${this.savePath}`
        );
        this.windowStates = Object.create(null);
        this._loaded = true;
        Logger.timeEnd('loadFromFile');
        return this.windowStates;
      }

      const decoder = new TextDecoder('utf-8'); // eslint-disable-line
      const parsedContents = JSON.parse(decoder.decode(contents));
      this.windowStates = WindowStates.sanitizeState(parsedContents);
      this._loaded = true;
    } catch (e) {
      if (
        this._destroyed ||
        cancellable.is_cancelled() ||
        e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)
      ) {
        Logger.timeEnd('loadFromFile');
        return this.windowStates;
      }

      if (e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
        Logger.debug(`State file not found, starting with empty state.`);
      } else {
        Logger.error(`Failed to load state from disk: ${e.message}`);
        //TODO look for a backup file before falling back to an empty state.
      }

      this.windowStates = Object.create(null);
      this._loaded = true;
    }

    Logger.timeEnd('loadFromFile');
    return this.windowStates;
  }
}
