/*
 * GNOME Window State Manager for GNOME Shell
 *
 * Copyright (C) 2025
 *     Kyle Baker <https://github.com/kyleabaker/gnome-window-state-manager>
 *
 * This file is part of the gnome-shell extension gnome-window-state-manager.
 *
 * gnome-shell extension gnome-window-state-manager is free software: you can
 * redistribute it and/or modify it under the terms of the GNU
 * General Public License as published by the Free Software
 * Foundation, version 2 of the License.
 *
 * gnome-shell extension gnome-window-state-manager is distributed in the hope that it
 * will be useful, but WITHOUT ANY WARRANTY; without even the
 * implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
 * PURPOSE.  See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with gnome-shell extension gnome-window-state-manager.  If not, see
 * <http://www.gnu.org/licenses/>.
 */
/**
 * Creates typed getter/setter accessors backed by a `Gio.Settings` instance
 * for reading and writing extension configuration keys.
 *
 * @param {import('gi://Gio').default.Settings} settings - Extension GSettings object.
 * @returns {Record<string, {get: () => number | boolean, set: (value: number | boolean) => void}>}
 *   Map of setting identifiers to getter/setter pairs.
 */
export function createSettingsData(settings) {
  const integerKeys = [
    ['DELAY_WINDOW_CREATED_REFRESH', 'delay-window-created-refresh'],
    ['DELAY_WINDOW_RESIZE_SIGNALS', 'delay-window-resize-signals'],
    ['DELAY_SAVE_TO_FILE', 'delay-save-to-file'],
  ];

  const booleanKeys = [['ENABLE_LOGGING', 'enable-logging']];

  const data = {};

  for (const [prop, key] of integerKeys) {
    data[prop] = {
      get: () => settings.get_int(key),
      set: (v) => settings.set_int(key, v),
    };
  }

  for (const [prop, key] of booleanKeys) {
    data[prop] = {
      get: () => settings.get_boolean(key),
      set: (v) => settings.set_boolean(key, v),
    };
  }

  return data;
}
