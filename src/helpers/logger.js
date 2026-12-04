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
/**
 * Static logger utility with configurable verbosity levels for GNOME Shell journal output.
 */
export class Logger {
  /** @type {string | null | undefined} */
  static LOG_NAME;

  /** @type {number | undefined} */
  static LOG_LEVEL;

  /**
   * Supported logging verbosity thresholds.
   *
   * @readonly
   * @enum {number}
   */
  static LOG_LEVELS = {
    NOTHING: 0,
    ERROR: 1,
    INFO: 2,
    DEBUG: 3,
    EVERYTHING: 4,
  };

  /**
   * Configures the logger prefix and active verbosity threshold.
   *
   * @param {string} logname - Display prefix included in every log entry.
   * @param {number} level - Verbosity level from {@link Logger.LOG_LEVELS}.
   * @returns {void}
   */
  static init(logname, level) {
    this.LOG_NAME = logname;
    this.LOG_LEVEL = level;
  }

  /**
   * Resets static logger state on extension disable.
   *
   * @returns {void}
   */
  static destroy() {
    this.LOG_NAME = null;
    this.LOG_LEVEL = this.LOG_LEVELS.NOTHING;
  }

  /**
   * Starts a console timer when debug logging is enabled.
   *
   * @param {...unknown} args - Timer label parts.
   * @returns {void}
   */
  static time(...args) {
    if (this.LOG_LEVEL > this.LOG_LEVELS.INFO)
      console.time(`[${this.LOG_NAME}] [TIME] ${args}`);
  }

  /**
   * Ends a console timer started by {@link Logger.time}.
   *
   * @param {...unknown} args - Timer label parts.
   * @returns {void}
   */
  static timeEnd(...args) {
    if (this.LOG_LEVEL > this.LOG_LEVELS.INFO)
      console.timeEnd(`[${this.LOG_NAME}] [TIME] ${args}`);
  }

  /**
   * Logs verbose diagnostic messages when debug logging is enabled.
   *
   * @param {...unknown} args - Values to print.
   * @returns {void}
   */
  static debug(...args) {
    if (this.LOG_LEVEL > this.LOG_LEVELS.INFO)
      console.log(`[${this.LOG_NAME}] [DEBUG]`, ...args);
  }

  /**
   * Logs informational lifecycle messages when verbosity is above `ERROR`.
   *
   * @param {...unknown} args - Values to print.
   * @returns {void}
   */
  static info(...args) {
    if (this.LOG_LEVEL > this.LOG_LEVELS.ERROR)
      console.log(`[${this.LOG_NAME}] [INFO]`, ...args);
  }

  /**
   * Logs error messages via `console.error` when logging is not silenced.
   *
   * @param {...unknown} args - Error details to print.
   * @returns {void}
   */
  static error(...args) {
    if (this.LOG_LEVEL > this.LOG_LEVELS.NOTHING)
      console.error(`[${this.LOG_NAME}] [ERROR]`, ...args);
  }

  /**
   * Logs general messages whenever logging is not silenced.
   *
   * @param {...unknown} args - Values to print.
   * @returns {void}
   */
  static log(...args) {
    if (this.LOG_LEVEL > this.LOG_LEVELS.NOTHING)
      console.log(`[${this.LOG_NAME}] [LOG]`, ...args);
  }
}
