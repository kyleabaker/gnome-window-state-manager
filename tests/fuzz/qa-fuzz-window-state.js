#!/usr/bin/env -S gjs -m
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

// Defensive CI/QA property-testing & fuzz harness for Window and WindowStates invariants.
// Run locally or in CI: gjs -m tests/fuzz/qa-fuzz-window-state.js

import Gio from 'gi://Gio';
import GIRepository from 'gi://GIRepository';
import GLib from 'gi://GLib';
import system from 'system';

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const WORKSPACE_COUNT = 4;

/**
 * Prepends a candidate directory to GIRepository's typelib search path across GI versions.
 *
 * @param {GIRepository.Repository | null | undefined} repo - Default repository instance.
 * @param {string} candidate - Directory path containing mutter typelibs.
 * @returns {void}
 */
function prependTypelibSearchPath(repo, candidate) {
  if (typeof repo?.prepend_search_path === 'function') {
    repo.prepend_search_path(candidate);
  } else if (
    typeof GIRepository.Repository.prepend_search_path === 'function'
  ) {
    GIRepository.Repository.prepend_search_path(candidate);
  }
}

/**
 * Registers any `mutter-*` subdirectories directly under `root` as typelib search paths.
 *
 * @param {GIRepository.Repository | null | undefined} repo - Default repository instance.
 * @param {string} root - Parent library directory to scan.
 * @returns {void}
 */
function registerMutterTypelibsInRoot(repo, root) {
  const dir = Gio.File.new_for_path(root);
  if (!dir.query_exists(null)) return;

  let enumerator;
  try {
    enumerator = dir.enumerate_children(
      'standard::name,standard::type',
      Gio.FileQueryInfoFlags.NONE,
      null
    );
  } catch {
    return;
  }

  let info;
  while ((info = enumerator.next_file(null)) !== null) {
    const name = info.get_name();
    if (
      info.get_file_type() === Gio.FileType.DIRECTORY &&
      name.startsWith('mutter-')
    ) {
      prependTypelibSearchPath(repo, GLib.build_filenamev([root, name]));
    }
  }
  enumerator.close(null);
}

/**
 * Discovers installed mutter typelib directories and prepends them to GIRepository
 * so `gi://Meta` can be imported cleanly outside a live GNOME Shell process.
 *
 * @returns {void}
 */
function registerMutterTypelibPath() {
  const repo =
    typeof GIRepository.Repository.dup_default === 'function'
      ? GIRepository.Repository.dup_default()
      : GIRepository.Repository.get_default();

  const searchRoots = [
    '/usr/lib/x86_64-linux-gnu',
    '/usr/lib/aarch64-linux-gnu',
    '/usr/lib64',
    '/usr/lib',
  ];

  for (const root of searchRoots) {
    registerMutterTypelibsInRoot(repo, root);
  }
}

registerMutterTypelibPath();

const { default: Meta } = await import('gi://Meta');
const { Logger } = await import('../../src/helpers/logger.js');
const { Window, isEligibleWindow } =
  await import('../../src/helpers/window.js');
const { WindowStates } = await import('../../src/helpers/windowStates.js');

Logger.init('QA-Fuzz', Logger.LOG_LEVELS.NOTHING);

/**
 * Deterministic PRNG for reproducible CI property runs.
 *
 * @param {number} [seed=0x5eedcafe] - Initial 32-bit seed.
 * @returns {() => number} Next pseudorandom float in `[0, 1)`.
 */
function createRng(seed = 0x5eedcafe) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * Safely formats an arbitrary value for diagnostic error messages.
 *
 * @param {unknown} val - Value to format.
 * @returns {string} Human-readable string representation.
 */
function formatValue(val) {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (
    typeof val === 'string' ||
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint'
  ) {
    return String(val);
  }
  if (typeof val === 'symbol') return val.toString();
  try {
    return JSON.stringify(val) ?? typeof val;
  } catch {
    return typeof val;
  }
}

/**
 * Asserts a value satisfies signed 32-bit integer C marshalling invariants.
 *
 * @param {string} name - Parameter identifier for diagnostics.
 * @param {unknown} val - Value passed to a mock Mutter C binding.
 * @returns {void}
 */
function assertInt32(name, val) {
  if (!Number.isInteger(val) || val < INT32_MIN || val > INT32_MAX) {
    throw new RangeError(
      `${name} failed int32 marshalling invariant: ${formatValue(val)}`
    );
  }
}

/**
 * Minimal assertion helper throwing on invariant failure.
 *
 * @param {boolean} condition - Condition expected to be truthy.
 * @param {string} message - Failure description.
 * @returns {void}
 */
function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

/**
 * Creates a stateful mock `Meta.Window` enforcing C marshalling invariants.
 *
 * @param {object} [overrides={}] - Initial property overrides.
 * @returns {object} Mock `Meta.Window` object with `_calls` telemetry.
 */
function createMockMetaWindow(overrides = {}) {
  const state = {
    x: 100,
    y: 100,
    width: 800,
    height: 600,
    wmClass: 'org.gnome.Terminal',
    title: 'Secret Email Subject - Do Not Persist',
    seq: 1,
    workspaceIndex: 0,
    windowType: Meta.WindowType.NORMAL,
    skipTaskbar: false,
    transientFor: null,
    maximized_horizontally: false,
    maximized_vertically: false,
    minimized: false,
    fullscreen: false,
    above: false,
    onAllWorkspaces: false,
    ...overrides,
  };

  const calls = {
    moveFrame: 0,
    moveResizeFrame: 0,
    changeWorkspace: 0,
    workspaceActivate: 0,
    windowActivate: 0,
  };

  return {
    _state: state,
    _calls: calls,
    get maximized_horizontally() {
      return state.maximized_horizontally;
    },
    get maximized_vertically() {
      return state.maximized_vertically;
    },
    get minimized() {
      return state.minimized;
    },
    get fullscreen() {
      return state.fullscreen;
    },
    get_window_type: () => state.windowType,
    get_transient_for: () => state.transientFor,
    is_skip_taskbar: () => state.skipTaskbar,
    get_frame_rect: () => ({
      x: state.x,
      y: state.y,
      width: state.width,
      height: state.height,
    }),
    is_above: () => state.above,
    is_on_all_workspaces: () => state.onAllWorkspaces,
    get_stable_sequence: () => state.seq,
    get_title: () => state.title,
    get_wm_class: () => state.wmClass,
    get_workspace: () =>
      state.workspaceIndex === null
        ? null
        : {
            index: () => state.workspaceIndex,
            activate: () => {
              calls.workspaceActivate++;
            },
          },
    move_frame: (_userOp, x, y) => {
      assertInt32('move_frame.x', x);
      assertInt32('move_frame.y', y);
      calls.moveFrame++;
      state.x = x;
      state.y = y;
    },
    move_resize_frame: (_userOp, x, y, w, h) => {
      assertInt32('move_resize_frame.x', x);
      assertInt32('move_resize_frame.y', y);
      assertInt32('move_resize_frame.w', w);
      assertInt32('move_resize_frame.h', h);
      if (w <= 0 || h <= 0) {
        throw new RangeError(`Non-positive frame size: ${w}x${h}`);
      }
      calls.moveResizeFrame++;
      state.x = x;
      state.y = y;
      state.width = w;
      state.height = h;
    },
    change_workspace_by_index: (idx) => {
      assertInt32('workspaceIndex', idx);
      if (idx < 0 || idx >= WORKSPACE_COUNT) {
        throw new RangeError(`Out-of-bounds workspaceIndex: ${idx}`);
      }
      calls.changeWorkspace++;
      state.workspaceIndex = idx;
    },
    maximize: () => {
      state.maximized_horizontally = true;
      state.maximized_vertically = true;
    },
    unmaximize: () => {
      state.maximized_horizontally = false;
      state.maximized_vertically = false;
    },
    minimize: () => {
      state.minimized = true;
    },
    unminimize: () => {
      state.minimized = false;
    },
    make_fullscreen: () => {
      state.fullscreen = true;
    },
    unmake_fullscreen: () => {
      state.fullscreen = false;
    },
    make_above: () => {
      state.above = true;
    },
    unmake_above: () => {
      state.above = false;
    },
    stick: () => {
      state.onAllWorkspaces = true;
    },
    unstick: () => {
      state.onAllWorkspaces = false;
    },
    activate: () => {
      calls.windowActivate++;
    },
  };
}

let activeMockWindows = [];
let activeDisplaySize = [1920, 1080];

globalThis.global = {
  display: {
    get_size: () => activeDisplaySize,
    get_tab_list: () => activeMockWindows,
  },
  workspace_manager: {
    n_workspaces: WORKSPACE_COUNT,
  },
  get_current_time: () => 0,
};

/**
 * Instantiates a `WindowStates` controller with disk writes stubbed out.
 *
 * @returns {WindowStates} Configured test instance.
 */
function createTestWindowStates() {
  const ws = new WindowStates();
  ws._loaded = true;
  ws.saveToFile = () => {};
  return ws;
}

const ADVERSARIAL_JSON_CORPUS = [
  'null',
  'true',
  '42',
  '"string"',
  '[]',
  '{bad json',
  '{"1920x1080": null}',
  '{"1920x1080": []}',
  '{"__proto__": {"1920x1080": {}}}',
  '{"constructor": {"org.gnome.Terminal:1": {"_rect": {"x": 0, "y": 0, "width": 500, "height": 500}}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": null}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"get_frame_rect": true}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"__proto__": {"restore": 123}, "_rect": {"x": 0, "y": 0, "width": 500, "height": 500}}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"restore": "shadowed", "_rect": {"x": 10, "y": 20, "width": 500, "height": 500}}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"_rect": {"x": 999999999999, "y": null, "width": -10, "height": 0}, "_workspace": -1}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"_rect": {"x": 10, "y": 20, "width": 800, "height": 600}, "_workspace": -1, "_maximized": 1}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"_rect": {"x": 10, "y": 20, "width": 800, "height": 600}, "_workspace": 99999}}}',
  '{"1920x1080": {"org.gnome.Terminal:1": {"_rect": {"x": 10, "y": 20, "width": 800, "height": 600}, "_workspace": false}}}',
];

const ADVERSARIAL_WM_CLASSES = [
  null,
  '',
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'app:1',
  'org.example.App\n[FAKE LOG]',
];

let failures = 0;

/**
 * Runs a named test case and records any thrown error.
 *
 * @param {string} name - Test description.
 * @param {() => void} fn - Test body.
 * @returns {void}
 */
function runTest(name, fn) {
  try {
    fn();
  } catch (err) {
    failures++;
    console.error(`[FAIL] ${name}: ${err.stack || err.message}`);
  }
}

runTest('Adversarial JSON corpus & prototype-key restoration', () => {
  const rng = createRng();
  for (const payload of ADVERSARIAL_JSON_CORPUS) {
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      parsed = null;
    }

    const sanitized = WindowStates.sanitizeState(parsed);
    assert(
      Object.getPrototypeOf(sanitized) === null,
      'sanitizeState must return a null-prototype object'
    );

    const ws = createTestWindowStates();
    ws.windowStates = sanitized;

    const win = createMockMetaWindow({
      wmClass:
        ADVERSARIAL_WM_CLASSES[
          Math.floor(rng() * ADVERSARIAL_WM_CLASSES.length)
        ],
    });
    activeMockWindows = [win];
    activeDisplaySize = [1920, 1080];

    ws.restoreWindowPositions();
    ws.restoreSingleWindow(win);
    ws.destroy();
  }
});

runTest('Hostile WM_CLASS prototype collisions during save & restore', () => {
  const ws = createTestWindowStates();
  activeDisplaySize = [1920, 1080];
  activeMockWindows = ADVERSARIAL_WM_CLASSES.map((wmClass, idx) =>
    createMockMetaWindow({
      wmClass,
      seq: idx + 1,
      x: 50 + idx * 10,
      y: 60 + idx * 10,
    })
  );

  ws.saveWindowPositions();

  for (const win of activeMockWindows) {
    win._state.x = 0;
    win._state.y = 0;
  }

  ws.restoreWindowPositions();
  for (let i = 0; i < activeMockWindows.length; i++) {
    assert(
      activeMockWindows[i]._state.x === 50 + i * 10,
      `Window ${i} x position did not restore cleanly`
    );
  }

  ws.destroy();
});

runTest('No window titles persisted in serialized Window snapshots', () => {
  const win = createMockMetaWindow({ title: 'Top Secret Vault' });
  const snap = new Window(win);
  const serialized = JSON.stringify(snap);
  assert(
    !serialized.includes('Top Secret Vault') && !('_title' in snap),
    'Window snapshot must not store or serialize _title'
  );
});

runTest(
  'Eligibility filtering excludes dialogs, transients, skip-taskbar',
  () => {
    assert(isEligibleWindow(createMockMetaWindow()), 'Normal window eligible');
    assert(
      !isEligibleWindow(
        createMockMetaWindow({ windowType: Meta.WindowType.DIALOG })
      ),
      'Dialog window excluded'
    );
    assert(
      !isEligibleWindow(createMockMetaWindow({ skipTaskbar: true })),
      'skip-taskbar window excluded'
    );
    assert(
      !isEligibleWindow(createMockMetaWindow({ transientFor: {} })),
      'Transient window excluded'
    );
    assert(!isEligibleWindow(null), 'null excluded');
  }
);

runTest(
  'Partial maximization normalization & sticky workspace invariance',
  () => {
    const partialEntry = new Window({
      _rect: { x: 100, y: 120, width: 640, height: 480 },
      _maximized: Meta.MaximizeFlags.HORIZONTAL,
      _workspace: 0,
    });
    assert(
      partialEntry._maximized === 0,
      'Partial maximize bitmask must normalize to 0'
    );

    const stickyWin = createMockMetaWindow({
      x: 100,
      y: 120,
      width: 640,
      height: 480,
      workspaceIndex: 2,
      onAllWorkspaces: true,
    });
    const stickySaved = new Window({
      _rect: { x: 100, y: 120, width: 640, height: 480 },
      _workspace: 0,
      _on_all_workspaces: true,
    });
    assert(
      Window.isStateEqual(stickySaved, stickyWin),
      'Sticky window on another workspace must still compare equal'
    );
    stickySaved.restore(stickyWin);
    assert(
      stickyWin._calls.changeWorkspace === 0 &&
        stickyWin._calls.workspaceActivate === 0,
      'Restoring sticky window must not change or activate workspaces'
    );
  }
);

runTest(
  'Bounded LRU caps enforced on sanitizeState and saveWindowPositions',
  () => {
    const oversized = {};
    for (let r = 0; r < 25; r++) {
      const layout = {};
      for (let w = 0; w < 230; w++) {
        layout[`app.Test:${w + 1}`] = {
          _rect: { x: w, y: r, width: 400, height: 300 },
          _workspace: 0,
        };
      }
      oversized[`${1000 + r}x800`] = layout;
    }

    const sanitized = WindowStates.sanitizeState(oversized);
    const resKeys = Object.keys(sanitized);
    assert(
      resKeys.length === 16,
      `Expected 16 resolutions after sanitize, got ${resKeys.length}`
    );
    for (const key of resKeys) {
      const entryCount = Object.keys(sanitized[key]).length;
      assert(
        entryCount === 200,
        `Expected 200 entries for ${key}, got ${entryCount}`
      );
    }

    const ws = createTestWindowStates();
    ws.windowStates = sanitized;
    activeDisplaySize = [3840, 2160];
    activeMockWindows = [createMockMetaWindow({ wmClass: 'org.gnome.Files' })];
    ws.saveWindowPositions();
    assert(
      Object.keys(ws.windowStates).length === 16,
      'saveWindowPositions must enforce 16-resolution LRU cap'
    );
    assert(
      Object.hasOwn(ws.windowStates, '3840x2160'),
      'Most recently saved resolution must be retained'
    );
    ws.destroy();
  }
);

runTest('Randomized property fuzzing (200 iterations)', () => {
  const rng = createRng(0xcafebabe);
  const weirdValues = [
    null,
    undefined,
    true,
    false,
    0,
    -1,
    1,
    2,
    3,
    99,
    Number.NaN,
    Infinity,
    -Infinity,
    INT32_MAX + 1,
    INT32_MIN - 1,
    '',
    'str',
    {},
    [],
  ];
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  for (let iter = 0; iter < 200; iter++) {
    const raw = {
      _rect:
        rng() < 0.7
          ? {
              x: pick(weirdValues),
              y: pick(weirdValues),
              width: pick(weirdValues),
              height: pick(weirdValues),
            }
          : pick(weirdValues),
      _workspace: pick(weirdValues),
      _maximized: pick(weirdValues),
      _minimized: pick(weirdValues),
      _fullscreen: pick(weirdValues),
      _above: pick(weirdValues),
      _on_all_workspaces: pick(weirdValues),
      _wm_class: pick(ADVERSARIAL_WM_CLASSES),
      _stable_sequence: pick(weirdValues),
    };

    const win = createMockMetaWindow({
      wmClass: pick(ADVERSARIAL_WM_CLASSES),
      workspaceIndex: rng() < 0.2 ? null : Math.floor(rng() * WORKSPACE_COUNT),
    });

    Window.isStateEqual(raw, win);
    const snap = new Window(raw);
    snap.restore(win);
  }
});

if (failures > 0) {
  console.error(`QA fuzz harness failed with ${failures} violation(s).`);
  system.exit(1);
}

console.log('QA fuzz harness passed all invariant checks.');
system.exit(0);
