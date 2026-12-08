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

import { Logger } from './logger.js';

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

/** Fallback WM_CLASS used when a window does not expose one. */
export const UNKNOWN_WM_CLASS = 'unknown';

/**
 * Checks whether a value is a signed 32-bit integer safe for GLib/Mutter C marshalling.
 *
 * @param {unknown} value - Candidate value to validate.
 * @returns {boolean} `true` if `value` is an integer within `[INT32_MIN, INT32_MAX]`.
 */
function isInt32(value) {
  return Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX;
}

/**
 * Determines whether a `Meta.Window` is an eligible normal top-level desktop window
 * that should be monitored, saved, and restored.
 *
 * @param {Meta.Window | null | undefined} window - Candidate window.
 * @returns {boolean} `true` for non-transient, non-skip-taskbar `NORMAL` windows.
 */
export function isEligibleWindow(window) {
  return Boolean(
    window &&
    typeof window.get_window_type === 'function' &&
    window.get_window_type() === Meta.WindowType.NORMAL &&
    !window.is_skip_taskbar?.() &&
    !window.get_transient_for?.()
  );
}

/**
 * Returns the normalized `WM_CLASS` identifier for a window.
 *
 * @param {Meta.Window | {wm_class?: string} | null | undefined} window - Window object.
 * @returns {string} Non-empty `WM_CLASS` string or {@link UNKNOWN_WM_CLASS}.
 */
export function getWindowClass(window) {
  if (typeof window?.get_wm_class === 'function') {
    return window.get_wm_class() || UNKNOWN_WM_CLASS;
  }
  return typeof window?.wm_class === 'string' && window.wm_class.length > 0
    ? window.wm_class
    : UNKNOWN_WM_CLASS;
}

/**
 * Returns the non-negative workspace index for a live `Meta.Window`.
 *
 * @param {Meta.Window | null | undefined} window - Live window object.
 * @returns {number} Zero-based workspace index, defaulting to `0` if unavailable.
 */
export function getWorkspaceIndex(window) {
  const index = window?.get_workspace?.()?.index?.();
  return Number.isInteger(index) && index >= 0 ? index : 0;
}

/**
 * Compares two frame rectangles for exact geometric equality.
 *
 * @param {{x: number, y: number, width: number, height: number} | null | undefined} a - First rectangle.
 * @param {{x: number, y: number, width: number, height: number} | null | undefined} b - Second rectangle.
 * @returns {boolean} `true` when both rectangles exist and share identical `x`, `y`, `width`, and `height`.
 */
export function rectsEqual(a, b) {
  return (
    Boolean(a && b) &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

/**
 * Returns the combined horizontal and vertical `Meta.MaximizeFlags` bitmask.
 *
 * @returns {number} Bitmask representing full maximization.
 */
function getMaximizeBothMask() {
  return Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL;
}

/**
 * Checks whether a maximize bitmask represents full (horizontal + vertical) maximization.
 *
 * @param {unknown} flags - Candidate bitmask value.
 * @returns {boolean} `true` when both horizontal and vertical maximize flags are set.
 */
function isFullyMaximizedFlags(flags) {
  const both = getMaximizeBothMask();
  return Number.isInteger(flags) && (flags & both) === both;
}

/**
 * Normalizes a maximize bitmask to either full maximization or `0`.
 *
 * @param {unknown} flags - Candidate bitmask value.
 * @returns {number} Full maximization bitmask or `0`.
 */
function normalizeMaximizedFlags(flags) {
  return isFullyMaximizedFlags(flags) ? getMaximizeBothMask() : 0;
}

/**
 * Copies a frame rectangle into a plain JSON-serializable object.
 *
 * @param {{x: number, y: number, width: number, height: number}} rect - Source rectangle.
 * @returns {{x: number, y: number, width: number, height: number}} Plain rectangle snapshot.
 */
function copyRect(rect) {
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Serializable snapshot of a single normal `Meta.Window` geometry and window-manager state.
 *
 * Security invariant: Plain-object construction strictly whitelists primitive fields
 * and validates 32-bit signed integer bounds before invoking Mutter C bindings.
 */
export class Window {
  /**
   * Validates that a deserialized state entry contains a safe, positive int32 frame rectangle.
   *
   * @param {unknown} entry - Candidate saved window record.
   * @returns {boolean} `true` if the entry has valid `_rect` bounds.
   */
  static isValidSavedEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return false;
    }

    const rect = entry._rect;
    if (!rect || typeof rect !== 'object' || Array.isArray(rect)) {
      return false;
    }

    return (
      isInt32(rect.x) &&
      isInt32(rect.y) &&
      isInt32(rect.width) &&
      isInt32(rect.height) &&
      rect.width > 0 &&
      rect.height > 0
    );
  }

  /**
   * Creates a snapshot from a live `Meta.Window` or a validated plain JSON record.
   *
   * @param {Meta.Window | object} windowData - Live `Meta.Window` to capture or saved state record.
   */
  constructor(windowData) {
    if (typeof windowData?.get_frame_rect === 'function') {
      this._initFromMetaWindow(windowData);
    } else {
      this._initFromSavedData(windowData);
    }
  }

  /**
   * Populates snapshot fields from a live `Meta.Window`.
   *
   * @param {Meta.Window} metaWindow - Live compositor window.
   * @returns {void}
   */
  _initFromMetaWindow(metaWindow) {
    const rect = metaWindow.get_frame_rect();

    this._above = metaWindow.is_above();
    this._fullscreen = metaWindow.fullscreen;
    this._maximized = normalizeMaximizedFlags(
      Window.getMaximizedFlags(metaWindow)
    );
    this._minimized = metaWindow.minimized;
    this._on_all_workspaces = metaWindow.is_on_all_workspaces();
    // Manually map rect properties so JSON.stringify can see them
    this._rect = copyRect(rect);
    this._stable_sequence =
      typeof metaWindow.get_stable_sequence === 'function'
        ? metaWindow.get_stable_sequence()
        : null;
    this._wm_class = getWindowClass(metaWindow);
    this._workspace = getWorkspaceIndex(metaWindow);
  }

  /**
   * Populates snapshot fields from a deserialized plain record using explicit whitelisting
   * to prevent prototype or method shadowing.
   *
   * @param {object} windowData - Candidate saved window record.
   * @returns {void}
   */
  _initFromSavedData(windowData) {
    const hasValidRect = Window.isValidSavedEntry(windowData);

    this._above = Boolean(windowData?._above);
    this._fullscreen = Boolean(windowData?._fullscreen);
    this._maximized = normalizeMaximizedFlags(windowData?._maximized);
    this._minimized = Boolean(windowData?._minimized);
    this._on_all_workspaces = Boolean(windowData?._on_all_workspaces);
    this._rect = hasValidRect ? copyRect(windowData._rect) : null;
    this._stable_sequence = Number.isInteger(windowData?._stable_sequence)
      ? windowData._stable_sequence
      : null;
    this._wm_class =
      typeof windowData?._wm_class === 'string' &&
      windowData._wm_class.length > 0
        ? windowData._wm_class
        : UNKNOWN_WM_CLASS;
    this._workspace =
      Number.isInteger(windowData?._workspace) && windowData._workspace >= 0
        ? windowData._workspace
        : 0;
  }

  /**
   * Compares a persisted state record against a live `Meta.Window` without mutating state.
   *
   * @param {object} savedState - Persisted window snapshot.
   * @param {Meta.Window} metaWindow - Live compositor window.
   * @returns {boolean} `true` when geometry, workspace, and state flags already match.
   */
  static isStateEqual(savedState, metaWindow) {
    if (!Window.isValidSavedEntry(savedState)) return false;

    const rect = metaWindow.get_frame_rect();
    if (!rectsEqual(savedState._rect, rect)) return false;

    const wantMaximized = isFullyMaximizedFlags(savedState._maximized);
    const isMaximized = isFullyMaximizedFlags(
      Window.getMaximizedFlags(metaWindow)
    );
    if (wantMaximized !== isMaximized) return false;

    if (!savedState._on_all_workspaces && !metaWindow.is_on_all_workspaces()) {
      if (savedState._workspace !== getWorkspaceIndex(metaWindow)) return false;
    }

    const booleanChecks = [
      ['_minimized', metaWindow.minimized],
      ['_fullscreen', metaWindow.fullscreen],
      ['_above', metaWindow.is_above()],
      ['_on_all_workspaces', metaWindow.is_on_all_workspaces()],
    ];
    for (const [key, currentVal] of booleanChecks) {
      if (savedState[key] !== undefined && savedState[key] !== currentVal) {
        return false;
      }
    }

    return true;
  }

  /**
   * Computes the `Meta.MaximizeFlags` bitmask for a live `Meta.Window`.
   *
   * @param {Meta.Window} window - Live window object.
   * @returns {number} Combined maximize flags bitmask.
   */
  static getMaximizedFlags(window) {
    let flags = 0;
    if (window.maximized_horizontally) flags |= Meta.MaximizeFlags.HORIZONTAL;
    if (window.maximized_vertically) flags |= Meta.MaximizeFlags.VERTICAL;
    return flags;
  }

  /**
   * Applies this snapshot's workspace, geometry, and state flags onto a live `Meta.Window`.
   *
   * @param {Meta.Window} currentWindow - Live compositor window to update.
   * @returns {void}
   */
  restore(currentWindow) {
    // Unstick before workspace placement if window should no longer be sticky
    if (!this._on_all_workspaces && currentWindow.is_on_all_workspaces()) {
      currentWindow.unstick();
    }

    // Workspace check must come before movement/resize (skip for sticky windows)
    if (!this._on_all_workspaces) {
      this._configureWorkspace(currentWindow, this._workspace);
    }

    if (this._rect && !this._equalRect(currentWindow)) {
      if (Window.getMaximizedFlags(currentWindow)) currentWindow.unmaximize();

      this._moveResizeFrame(currentWindow);
    }

    this._setMaximized(currentWindow);
    this._setMinimized(currentWindow);
    this._setFullscreen(currentWindow);
    this._setIsAbove(currentWindow);
    this._setIsOnAllWorkspaces(currentWindow);

    // Focus the restored window, necessary for multi-workspace support
    if (!this._minimized) {
      const workspace = currentWindow.get_workspace();
      const currentTime = global.get_current_time();
      if (!this._on_all_workspaces && workspace) {
        workspace.activate(currentTime);
      }

      currentWindow.activate(currentTime);
    }
  }

  /**
   * Checks whether the live window's frame rectangle matches this snapshot's `_rect`.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {boolean} `true` if rectangles match or no target rectangle is stored.
   */
  _equalRect(window) {
    if (!this._rect) return true;
    return rectsEqual(this._rect, window.get_frame_rect());
  }

  /**
   * Moves and resizes a live window to match this snapshot's validated `_rect`.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {void}
   */
  _moveResizeFrame(window) {
    if (!Window.isValidSavedEntry(this)) return;

    Logger.debug(`Resizing window: ${this._rect.x},${this._rect.y}`);

    // Prime the target position with move_frame before move_resize_frame so
    // Wayland/Mutter initial configure events reliably honor both position and size.
    window.move_frame(true, this._rect.x, this._rect.y);

    // Apply the full move and resize
    window.move_resize_frame(
      true,
      this._rect.x,
      this._rect.y,
      this._rect.width,
      this._rect.height
    );
  }

  /**
   * Reconciles full-maximization state on the live window.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {void}
   */
  _setMaximized(window) {
    const wantMaximized = isFullyMaximizedFlags(this._maximized);
    const isMaximized = isFullyMaximizedFlags(Window.getMaximizedFlags(window));
    if (isMaximized !== wantMaximized) {
      if (wantMaximized) window.maximize();
      else window.unmaximize();
    }
  }

  /**
   * Reconciles minimized state on the live window.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {void}
   */
  _setMinimized(window) {
    if (window.minimized !== this._minimized) {
      if (this._minimized) window.minimize();
      else window.unminimize();
    }
  }

  /**
   * Reconciles fullscreen state on the live window.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {void}
   */
  _setFullscreen(window) {
    if (window.fullscreen !== this._fullscreen) {
      if (this._fullscreen) window.make_fullscreen();
      else window.unmake_fullscreen();
    }
  }

  /**
   * Reconciles always-on-top (`above`) state on the live window.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {void}
   */
  _setIsAbove(window) {
    if (window.is_above() !== this._above) {
      if (this._above) window.make_above();
      else window.unmake_above();
    }
  }

  /**
   * Reconciles sticky (`on-all-workspaces`) state on the live window.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @returns {void}
   */
  _setIsOnAllWorkspaces(window) {
    if (window.is_on_all_workspaces() !== this._on_all_workspaces) {
      if (this._on_all_workspaces) window.stick();
      else window.unstick();
    }
  }

  /**
   * Moves a live window to `workspaceIndex` when valid and different from its current workspace.
   *
   * @param {Meta.Window} window - Live compositor window.
   * @param {number} workspaceIndex - Target zero-based workspace index.
   * @returns {void}
   */
  _configureWorkspace(window, workspaceIndex) {
    const wsCount = global.workspace_manager.n_workspaces;
    const currentWorkspace = window.get_workspace();
    if (
      Number.isInteger(workspaceIndex) &&
      workspaceIndex >= 0 &&
      workspaceIndex < wsCount &&
      workspaceIndex !== currentWorkspace?.index()
    ) {
      window.change_workspace_by_index(workspaceIndex, true);
    }
  }
}
