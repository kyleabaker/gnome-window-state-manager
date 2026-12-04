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

import { Logger } from './logger.js';

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function isInt32(value) {
  return Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX;
}

export function isEligibleWindow(window) {
  return Boolean(
    window &&
    typeof window.get_window_type === 'function' &&
    window.get_window_type() === Meta.WindowType.NORMAL &&
    !window.is_skip_taskbar?.() &&
    !window.get_transient_for?.()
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

function getMaximizeBothMask() {
  return Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL;
}

function isFullyMaximizedFlags(flags) {
  const both = getMaximizeBothMask();
  return Number.isInteger(flags) && (flags & both) === both;
}

export class Window {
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

  constructor(windowData) {
    // If we passed a MetaWindow object
    if (windowData && typeof windowData.get_frame_rect === 'function') {
      const rect = windowData.get_frame_rect();

      this._above = windowData.is_above();
      this._fullscreen = windowData.fullscreen;
      this._maximized = isFullyMaximizedFlags(
        Window.getMaximizedFlags(windowData)
      )
        ? getMaximizeBothMask()
        : 0;
      this._minimized = windowData.minimized;
      this._on_all_workspaces = windowData.is_on_all_workspaces();
      // Manually map rect properties so JSON.stringify can see them
      this._rect = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
      this._stable_sequence =
        typeof windowData.get_stable_sequence === 'function'
          ? windowData.get_stable_sequence()
          : null;
      this._wm_class =
        typeof windowData.get_wm_class === 'function'
          ? windowData.get_wm_class() || 'unknown'
          : windowData.wm_class || 'unknown';
      const workspaceIndex = windowData.get_workspace?.()?.index?.();
      this._workspace =
        Number.isInteger(workspaceIndex) && workspaceIndex >= 0
          ? workspaceIndex
          : 0;
    } else {
      // Explicitly whitelist primitive fields to prevent prototype/method shadowing
      const hasValidRect = Window.isValidSavedEntry(windowData);

      this._above = Boolean(windowData?._above);
      this._fullscreen = Boolean(windowData?._fullscreen);
      this._maximized = isFullyMaximizedFlags(windowData?._maximized)
        ? getMaximizeBothMask()
        : 0;
      this._minimized = Boolean(windowData?._minimized);
      this._on_all_workspaces = Boolean(windowData?._on_all_workspaces);
      this._rect = hasValidRect
        ? {
            x: windowData._rect.x,
            y: windowData._rect.y,
            width: windowData._rect.width,
            height: windowData._rect.height,
          }
        : null;
      this._stable_sequence = Number.isInteger(windowData?._stable_sequence)
        ? windowData._stable_sequence
        : null;
      this._wm_class =
        typeof windowData?._wm_class === 'string' &&
        windowData._wm_class.length > 0
          ? windowData._wm_class
          : 'unknown';
      this._workspace =
        Number.isInteger(windowData?._workspace) && windowData._workspace >= 0
          ? windowData._workspace
          : 0;
    }
  }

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
      const currentWorkspace = metaWindow.get_workspace();
      if (
        savedState._workspace !==
        (currentWorkspace ? currentWorkspace.index() : 0)
      )
        return false;
    }

    if (
      savedState._minimized !== undefined &&
      savedState._minimized !== metaWindow.minimized
    )
      return false;

    if (
      savedState._fullscreen !== undefined &&
      savedState._fullscreen !== metaWindow.fullscreen
    )
      return false;

    if (
      savedState._above !== undefined &&
      savedState._above !== metaWindow.is_above()
    )
      return false;

    if (
      savedState._on_all_workspaces !== undefined &&
      savedState._on_all_workspaces !== metaWindow.is_on_all_workspaces()
    )
      return false;

    return true;
  }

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

  _equalRect(window) {
    if (!this._rect) return true;
    return rectsEqual(this._rect, window.get_frame_rect());
  }

  _moveResizeFrame(window) {
    if (!Window.isValidSavedEntry(this)) return;

    Logger.debug(`Resizing window: ${this._rect.x},${this._rect.y}`);

    // Call move_frame first to prime the window position. This fixes issue
    // where move_resize_frame is ignored in GNOME 45-49 during load.
    window.move_frame(true, this._rect.x, this._rect.y);

    // Now apply the full move and resize
    window.move_resize_frame(
      true,
      this._rect.x,
      this._rect.y,
      this._rect.width,
      this._rect.height
    );
  }

  _setMaximized(window) {
    const wantMaximized = isFullyMaximizedFlags(this._maximized);
    const isMaximized = isFullyMaximizedFlags(Window.getMaximizedFlags(window));
    if (isMaximized !== wantMaximized) {
      if (wantMaximized) window.maximize();
      else window.unmaximize();
    }
  }

  _setMinimized(window) {
    if (window.minimized !== this._minimized) {
      if (this._minimized) window.minimize();
      else window.unminimize();
    }
  }

  static getMaximizedFlags(window) {
    let flags = 0;
    if (window.maximized_horizontally) flags |= Meta.MaximizeFlags.HORIZONTAL;
    if (window.maximized_vertically) flags |= Meta.MaximizeFlags.VERTICAL;
    return flags;
  }

  _setFullscreen(window) {
    if (window.fullscreen !== this._fullscreen) {
      if (this._fullscreen) window.make_fullscreen();
      else window.unmake_fullscreen();
    }
  }

  _setIsAbove(window) {
    if (window.is_above() !== this._above) {
      if (this._above) window.make_above();
      else window.unmake_above();
    }
  }

  _setIsOnAllWorkspaces(window) {
    if (window.is_on_all_workspaces() !== this._on_all_workspaces) {
      if (this._on_all_workspaces) window.stick();
      else window.unstick();
    }
  }

  _configureWorkspace(window, workspaceIndex) {
    // FIX: Access n_workspaces via workspace_manager
    const wsCount = global.workspace_manager.n_workspaces;

    const currentWorkspace = window.get_workspace();
    if (
      Number.isInteger(workspaceIndex) &&
      workspaceIndex >= 0 &&
      workspaceIndex < wsCount &&
      (!currentWorkspace || workspaceIndex !== currentWorkspace.index())
    ) {
      window.change_workspace_by_index(workspaceIndex, true);
    }
  }
}
