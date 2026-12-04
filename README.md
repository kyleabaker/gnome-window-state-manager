# GNOME Window State Manager for GNOME Shell

[![Build and Release Extension](https://github.com/kyleabaker/gnome-window-state-manager/actions/workflows/release.yaml/badge.svg)](https://github.com/kyleabaker/gnome-window-state-manager/actions)
![CI Status](https://github.com/kyleabaker/gnome-window-state-manager/actions/workflows/ci.yaml/badge.svg)
[![Latest Release](https://img.shields.io/github/v/release/kyleabaker/gnome-window-state-manager)](https://github.com/kyleabaker/gnome-window-state-manager/releases)
[![License: GPL v2](https://img.shields.io/badge/License-GPL_v2-blue.svg)](https://www.gnu.org/licenses/old-licenses/gpl-2.0.en.html)

GNOME Window State Manager for GNOME Shell. This extension restores window positions for single and multi-screen configurations.

Window State Manager is a GNOME Shell extension to monitor window states (position on monitor, location, size, etc.) and restore them automatically to their previous positions when a change in layout occurs. It was created to solve an issue with GNOME on wayland where some programs won't remember their positions when device is docked and undocked.

This implementation introduces significant enhancements, optimizations and bugfixes to the original implementation by [Kishor Viswanathan](https://github.com/kishorviswanathan/window-state-manager).

[<img src="assets/video.webp" width="100%">](https://www.kyleabaker.com/goodies/linux/gnome-window-state-manager-for-gnome-shell/)

### Quick Install (One-Liner)

If you have `curl` and `jq` installed, you can install the latest release directly without cloning the repository:

```bash
curl -s https://api.github.com/repos/kyleabaker/gnome-window-state-manager/releases/latest \
| jq -r '.assets[] | select(.name | endswith(".zip")) | .browser_download_url' \
| xargs curl -L -o extension.zip \
&& gnome-extensions install --force extension.zip \
&& rm extension.zip
```

> **Note:** After running this, you must restart your GNOME session for the extension to appear in your list (on Wayland — the default for GNOME 49–51 — log out and log back in; on legacy Xorg sessions, press `Alt+F2`, type `r`, and press `Enter`). Then, enable it via the "Extensions" app.

### Contributions

Got ideas, suggestions, or found a bug?  
[Open an issue on GitHub](https://github.com/kyleabaker/gnome-window-state-manager/issues) or submit a **pull request**.

### Build from Source

To build and install this extension from source, ensure you have the standard build utilities and GNOME development tools installed (including `gnome-extensions` from `gnome-shell`).

#### 1. Install Build Tools

- **Ubuntu/Debian:** `sudo apt install build-essential libglib2.0-bin gnome-shell zip jq npm`
- **Fedora:** `sudo dnf install make gcc glib2 gnome-shell zip jq npm`
- **Arch:** `sudo pacman -S base-devel glib2 gnome-shell zip jq npm`

#### 2. Compilation & Installation

Run these commands from the project root directory:

- **Build the package:** Creates a distributable `.zip` file in the `dist/` folder.
  ```bash
  make -f tools/Makefile
  ```
- **Install locally:** Compiles schemas and deploys the extension to your local GNOME folder.
  ```bash
  make -f tools/Makefile install
  ```

#### 3. Activate the Extension

GNOME requires a session refresh to detect new local extensions:

- **Xorg:** Press `Alt` + `F2`, type `r`, and press `Enter`.
- **Wayland:** Log out and log back in.
- **Enable:** Use the **Extensions** app or run:
  ```bash
  gnome-extensions enable gnome-window-state-manager@kyleabaker.github.com
  ```

### Release Process

To share a new version on the GitHub Releases tab:

1.  **Update Version:** Increment the `version` field in `metadata.json`.
2.  **Generate Bundle:** Run `make -f tools/Makefile` to generate the latest `.zip` in the `dist/` directory.
3.  **Publish on GitHub:**
    - Navigate to **Releases** > **Draft a new release**.
    - Tag the version (e.g., `v1.0.0`).
    - Upload the `.zip` file located in the `dist/` folder.
    - Click **Publish release**.

### Automated Release Process

This project uses GitHub Actions to automate the creation of releases. When you are ready to publish a new version, follow these steps:

1. **Update Version:** Increment the `version` field in `metadata.json` (and ensure your changes are committed).
2. **Tag the Release:** Create a new git tag and push it to GitHub.

```bash
# Replace v1.0.1 with your new version number
git add .
git commit -m "Update to version 1.0.1"
git tag v1.0.1
git push origin main --tags
```

3. **Automated Build:** GitHub Actions will automatically:
   - Detect the new tag.
   - Install build dependencies and run the `Makefile`.
   - Generate the extension bundle.
   - Create a new GitHub Release with the `.zip` file attached as a downloadable asset.

4. **Verify:** After about 60 seconds, check your **Releases** tab on GitHub to see the new version and its compiled extension package.

## Data Storage & Reset

Window geometry, state flags (maximized, minimized, fullscreen, always-on-top, sticky), and workspace assignments are persisted locally in `~/.config/gnome-window-state-manager.json` with private (`0600`) file permissions. Window titles are not stored. Layouts are keyed by virtual display resolution (`<width>x<height>`, up to 16 most recently used resolutions) and matched per application using `WM_CLASS` ordered by `stable_sequence` (up to 200 entries per resolution).

To clear saved layouts and start fresh:

```bash
rm -f ~/.config/gnome-window-state-manager.json
```

## Troubleshooting

In case of update error please restart GNOME Shell via:

- **Xorg:** Press `Alt` + `F2`, type `r`, and press `Enter`.
- **Wayland:** Log out and log back in.

## License

This extension is distributed under the GNU General Public License, version 2 (GPL-2.0-only), as published by the Free Software Foundation. See the [LICENSE](LICENSE) file for details.
