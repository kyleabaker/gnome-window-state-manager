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
import Gio from 'gi://Gio';

import { Logger } from './logger.js';
import { Window, getWindowClass, isEligibleWindow } from './window.js';

const STATE_FILE_NAME = 'gnome-window-state-manager.json';
const MAX_STATE_FILE_BYTES = 1024 * 1024; // 1 MiB
const MAX_STORED_RESOLUTIONS = 16;
const MAX_ENTRIES_PER_RESOLUTION = 200;
const DISPLAY_SIZE_KEY_RE = /^\d+x\d+$/;

/**
 * Evicts the oldest keys from a null-prototype dictionary until its size
 * does not exceed `maxKeys`.
 *
 * @param {Record<string, unknown>} obj - Dictionary whose keys are ordered by recency.
 * @param {number} maxKeys - Maximum number of keys to retain.
 * @returns {boolean} `true` if one or more keys were evicted.
 */
function pruneToLimit(obj, maxKeys) {
  const keys = Object.keys(obj);
  if (keys.length <= maxKeys) return false;

  const evictCount = keys.length - maxKeys;
  for (let i = 0; i < evictCount; i++) {
    delete obj[keys[i]];
  }
  return true;
}

/**
 * Manages in-memory and on-disk window layout snapshots keyed by virtual display
 * size (`"<width>x<height>"`) and per-application instance slot (`"<wm_class>:<n>"`).
 */
export class WindowStates {
  /**
   * Initializes file paths, async cancellation state, and an empty in-memory layout store.
   */
  constructor() {
    this.savePath = GLib.build_filenamev([
      GLib.get_user_config_dir(),
      STATE_FILE_NAME,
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

  /**
   * Validates and normalizes parsed JSON into a null-prototype layout map,
   * dropping malformed entries and enforcing bounded LRU limits.
   *
   * @param {unknown} parsed - Untrusted output from `JSON.parse`.
   * @returns {Record<string, Record<string, Window>>} Validated layout map.
   */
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
      pruneToLimit(cleanLayout, MAX_ENTRIES_PER_RESOLUTION);
      sanitized[sizeKey] = cleanLayout;
    }

    pruneToLimit(sanitized, MAX_STORED_RESOLUTIONS);
    return sanitized;
  }

  /**
   * Cancels any in-flight asynchronous disk reads/writes and releases GIO resources.
   * Must be called from `Extension.disable()`.
   *
   * @returns {void}
   */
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

  /**
   * Returns all eligible normal desktop windows currently managed by GNOME Shell.
   *
   * @returns {Meta.Window[]} Eligible live windows.
   */
  _getWindows() {
    return global.display
      .get_tab_list(Meta.TabList.NORMAL_ALL, null)
      .filter((w) => isEligibleWindow(w));
  }

  /**
   * Returns eligible live windows paired with their `stable_sequence` and sorted ascending.
   *
   * @param {Meta.Window[]} [windows=this._getWindows()] - Windows to sort.
   * @returns {Array<{window: Meta.Window, seq: number}>} Sorted window entries.
   */
  _getSortedWindows(windows = this._getWindows()) {
    return windows
      .map((window) => ({
        window,
        seq: window.get_stable_sequence?.() ?? 0,
      }))
      .sort((a, b) => a.seq - b.seq);
  }

  /**
   * Restores a single live window if its saved layout slot exists and differs from current state.
   *
   * @param {Record<string, Window>} savedLayout - Persisted layout for the current display size.
   * @param {string} wmClass - Normalized `WM_CLASS` identifier.
   * @param {number} instanceNumber - 1-based instance index for this application.
   * @param {Meta.Window} window - Live window to restore.
   * @returns {void}
   */
  _restoreWindowSlot(savedLayout, wmClass, instanceNumber, window) {
    const persistentKey = `${wmClass}:${instanceNumber}`;
    const rawSaved = Object.hasOwn(savedLayout, persistentKey)
      ? savedLayout[persistentKey]
      : null;

    if (
      rawSaved &&
      Window.isValidSavedEntry(rawSaved) &&
      !Window.isStateEqual(rawSaved, window)
    ) {
      Logger.debug(`Restoring instance ${instanceNumber} of '${wmClass}'`);
      const savedState =
        rawSaved instanceof Window ? rawSaved : new Window(rawSaved);
      savedState.restore(window);
    }
  }

  /**
   * Builds the virtual display resolution key (`"<width>x<height>"`) for the active desktop.
   *
   * @returns {string} Current display size key.
   */
  getWindowSizeKey() {
    const size = global.display.get_size();
    return `${size[0]}x${size[1]}`;
  }

  /**
   * Snapshots all eligible open windows for the active display size, enforces LRU storage
   * bounds, and schedules an asynchronous write if any state changed.
   *
   * @returns {void}
   */
  saveWindowPositions() {
    if (this._destroyed || !this._loaded || !this.windowStates) return;

    Logger.debug(`Saving window positions to disk...`);
    const displaySizeKey = this.getWindowSizeKey();

    // Merge with existing data so we don't lose windows that are currently closed
    const currentLayout = Object.hasOwn(this.windowStates, displaySizeKey)
      ? this.windowStates[displaySizeKey]
      : Object.create(null);
    const appCounts = new Map();

    // Sort windows by stable_sequence so multi-window apps map deterministically
    const windows = this._getSortedWindows();

    let hasChanged = false;

    for (const { window } of windows) {
      const wmClass = getWindowClass(window);
      const count = (appCounts.get(wmClass) ?? 0) + 1;
      appCounts.set(wmClass, count);

      const persistentKey = `${wmClass}:${count}`;
      const existing = Object.hasOwn(currentLayout, persistentKey)
        ? currentLayout[persistentKey]
        : null;

      if (!existing || !Window.isStateEqual(existing, window)) {
        hasChanged = true;
        delete currentLayout[persistentKey];
        currentLayout[persistentKey] = new Window(window);

        Logger.debug(
          `Saved ${persistentKey} at ${currentLayout[persistentKey]._rect.x},${currentLayout[persistentKey]._rect.y}`
        );
      } else {
        // Refresh LRU recency so active windows are retained over closed ones
        delete currentLayout[persistentKey];
        currentLayout[persistentKey] = existing;
      }
    }

    if (pruneToLimit(currentLayout, MAX_ENTRIES_PER_RESOLUTION)) {
      hasChanged = true;
    }

    // Refresh resolution LRU order and enforce maximum stored display layouts
    delete this.windowStates[displaySizeKey];
    this.windowStates[displaySizeKey] = currentLayout;
    if (pruneToLimit(this.windowStates, MAX_STORED_RESOLUTIONS)) {
      hasChanged = true;
    }

    if (!hasChanged) {
      Logger.debug('No window state changes detected, skipping save to disk.');
      return;
    }

    this.saveToFile();
  }

  /**
   * Restores all eligible open windows against the saved layout for the active display size.
   *
   * @returns {void}
   */
  restoreWindowPositions() {
    if (this._destroyed || !this._loaded || !this.windowStates) return;

    Logger.debug(`Attempting to restore window positions...`);
    const displaySizeKey = this.getWindowSizeKey();
    const savedLayout = Object.hasOwn(this.windowStates, displaySizeKey)
      ? this.windowStates[displaySizeKey]
      : null;

    if (!savedLayout) {
      Logger.debug(`No saved layout found for resolution ${displaySizeKey}`);
      return;
    }

    // Group windows by class with pre-cached sequence numbers
    const windowsByClass = new Map();
    for (const entry of this._getSortedWindows()) {
      const wmClass = getWindowClass(entry.window);
      let group = windowsByClass.get(wmClass);
      if (!group) {
        group = [];
        windowsByClass.set(wmClass, group);
      }
      group.push(entry);
    }

    // Restore each application's windows in stable_sequence order
    for (const [wmClass, sameAppWindows] of windowsByClass) {
      for (let i = 0; i < sameAppWindows.length; i++) {
        this._restoreWindowSlot(
          savedLayout,
          wmClass,
          i + 1,
          sameAppWindows[i].window
        );
      }
    }
  }

  /**
   * Restores only the specified newly created window without disturbing other open windows.
   *
   * @param {Meta.Window} targetWindow - Eligible window to restore.
   * @returns {void}
   */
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

    const wmClass = getWindowClass(targetWindow);
    const sameAppWindows = this._getSortedWindows(
      this._getWindows().filter((w) => getWindowClass(w) === wmClass)
    );

    const idx = sameAppWindows.findIndex(
      (item) => item.window === targetWindow
    );
    if (idx === -1) return;

    this._restoreWindowSlot(savedLayout, wmClass, idx + 1, targetWindow);
  }

  /**
   * Serializes `this.windowStates` to disk asynchronously with private (`0600`) permissions,
   * coalescing concurrent write requests.
   *
   * @returns {void}
   */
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

  /**
   * Queries file type and byte size asynchronously without following symlinks.
   *
   * @param {Gio.Cancellable} cancellable - Active cancellation handle.
   * @returns {Promise<Gio.FileInfo>} Queried file metadata.
   */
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

  /**
   * Loads the raw byte contents of the persisted state file asynchronously.
   *
   * @param {Gio.Cancellable} cancellable - Active cancellation handle.
   * @returns {Promise<Uint8Array>} File contents bytes.
   */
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

  /**
   * Asynchronously loads and validates persisted window layouts from
   * `$XDG_CONFIG_HOME/gnome-window-state-manager.json` (regular files <= 1 MiB only).
   *
   * @returns {Promise<Record<string, Record<string, Window>> | null>} Validated layout map.
   */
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

      const decoder = new TextDecoder('utf-8');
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
      }

      this.windowStates = Object.create(null);
      this._loaded = true;
    }

    Logger.timeEnd('loadFromFile');
    return this.windowStates;
  }
}
