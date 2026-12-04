/*
 * GNOME Window State Manager for GNOME Shell
 *
 * Copyright (C) 2026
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
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const DEFAULT_WINDOW_WIDTH = 750;
const DEFAULT_WINDOW_HEIGHT = 580;

const ENABLE_LOGGING_KEY = 'enable-logging';

/** @type {Array<{key: string, title: string, subtitle: string, lower: number, upper: number, step: number}>} */
const TIMING_ROWS = [
  {
    key: 'delay-window-created-refresh',
    title: 'Window Created Refresh Delay (ms)',
    subtitle: 'Delay after window creation before restoring saved geometry.',
    lower: 0,
    upper: 1000,
    step: 10,
  },
  {
    key: 'delay-window-resize-signals',
    title: 'Window Resize Signals Delay (ms)',
    subtitle: 'Delay after window readiness before attaching state listeners.',
    lower: 0,
    upper: 1000,
    step: 10,
  },
  {
    key: 'delay-save-to-file',
    title: 'Save to File Delay (ms)',
    subtitle: 'Debounce delay before writing updated window states to disk.',
    lower: 100,
    upper: 600000,
    step: 250,
  },
];

/**
 * Preferences window implementation for GNOME Window State Manager.
 *
 * Uses declarative Libadwaita rows bound directly to `Gio.Settings` without
 * retaining widget references on the `ExtensionPreferences` instance or walking
 * private header-bar internals.
 */
export default class Prefs extends ExtensionPreferences {
  /**
   * Populates the preferences window with timing, logging, and reset controls.
   *
   * @param {Adw.PreferencesWindow} window - Preferences window provided by GNOME Shell.
   * @returns {void}
   */
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    window.set_default_size(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT);

    const page = new Adw.PreferencesPage({
      title: 'GNOME Window State Manager',
    });

    const timingGroup = new Adw.PreferencesGroup({
      title: 'Timing & Debounce',
    });

    for (const { key, title, subtitle, lower, upper, step } of TIMING_ROWS) {
      const adjustment = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: step,
        page_increment: step * 5,
      });
      const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment,
        numeric: true,
        digits: 0,
      });
      settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
      timingGroup.add(row);
    }

    const diagnosticsGroup = new Adw.PreferencesGroup({
      title: 'Diagnostics',
    });

    const loggingRow = new Adw.SwitchRow({
      title: 'Enable Logging',
      subtitle: 'Write verbose debug logs to the GNOME Shell journal.',
    });
    settings.bind(
      ENABLE_LOGGING_KEY,
      loggingRow,
      'active',
      Gio.SettingsBindFlags.DEFAULT
    );
    diagnosticsGroup.add(loggingRow);

    const resetButton = new Gtk.Button({
      label: 'Reset to Defaults',
      valign: Gtk.Align.CENTER,
    });
    resetButton.add_css_class('destructive-action');
    resetButton.connect('clicked', () => {
      for (const { key } of TIMING_ROWS) {
        settings.reset(key);
      }
      settings.reset(ENABLE_LOGGING_KEY);
    });

    const resetRow = new Adw.ActionRow({
      title: 'Restore Default Configuration',
      subtitle: 'Reset all timing and logging preferences to their defaults.',
    });
    resetRow.add_suffix(resetButton);
    resetRow.set_activatable_widget(resetButton);
    diagnosticsGroup.add(resetRow);

    page.add(timingGroup);
    page.add(diagnosticsGroup);
    window.add(page);
  }
}
