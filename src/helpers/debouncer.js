/*
 * GNOME Window State Manager for GNOME Shell
 *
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

import GLib from 'gi://GLib';

const DEFAULT_MAX_DELAY_MS = 600000;

/**
 * Reusable GLib main-loop debouncer that clamps delays to safe unsigned bounds
 * and assigns descriptive profiler names to active timeout sources.
 */
export class Debouncer {
  #sourceId = 0;
  #name;

  /**
   * @param {string} name - Descriptive name shown in GLib/GNOME Shell profiler traces.
   */
  constructor(name) {
    this.#name = name;
  }

  /**
   * Schedules a debounced callback, replacing any previously queued timeout.
   *
   * @param {number} delayMs - Delay in milliseconds before invoking `callback`.
   * @param {Function} callback - Function executed once when the timer fires.
   * @param {number} [maxDelayMs=600000] - Upper bound for clamping `delayMs`.
   * @returns {void}
   */
  schedule(delayMs, callback, maxDelayMs = DEFAULT_MAX_DELAY_MS) {
    this.cancel();

    const parsed = Number(delayMs);
    const safeDelay = Number.isFinite(parsed)
      ? Math.min(Math.max(0, Math.trunc(parsed)), maxDelayMs)
      : 0;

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

  /**
   * Whether a timeout is currently scheduled and awaiting execution.
   *
   * @returns {boolean} `true` if a timeout source is pending.
   */
  get isPending() {
    return this.#sourceId !== 0;
  }

  /**
   * Cancels any active GLib timeout source and clears internal state.
   *
   * @returns {void}
   */
  cancel() {
    if (this.#sourceId !== 0) {
      GLib.source_remove(this.#sourceId);
      this.#sourceId = 0;
    }
  }
}
