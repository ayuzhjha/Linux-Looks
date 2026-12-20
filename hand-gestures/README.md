# Hand Gesture Control (Debian 13 / GNOME 48 Wayland)

A hybrid, privacy-first hand gesture control system for Debian GNOME. Computer vision runs completely **outside** GNOME Shell in a local Python process (OpenCV + MediaPipe Hands) communicating over a user-private Unix domain socket (`$XDG_RUNTIME_DIR/hand-gesture-control.sock`, mode `0600`) with a GJS GNOME Shell 48 extension.

## Architecture

```text
Webcam (/dev/video0)
   │
   ▼  (strictly in memory — never saved or uploaded)
service/hand_service.py   (Python + OpenCV + MediaPipe Hands)
   │
   ▼  (21 normalized hand landmarks)
service/gesture_engine.py (EMA smoothing, dead zone, hysteresis, neutral-pose gating)
   │
   ▼  (JSON-lines over Unix domain socket, 0600)
hand-gesture-control@debian-customizations/
   ├── lib/ipcServer.js          # Gio.SocketService Unix socket server
   ├── lib/inputBackend.js       # Wayland-native Clutter virtual pointer/keyboard
   ├── lib/desktopCubeAdapter.js # Adapter for desktop-cube@schneegans.github.com
   ├── lib/systemActions.js      # Native Gvc volume, gsd-power brightness, overview, quick action
   ├── lib/overlay.js            # 4 cyan/violet corner glows, status pill, HUD card, optional trail
   ├── lib/indicator.js          # Top-bar camera privacy & status menu
   ├── extension.js              # Lifecycle, subprocess management, cleanup
   └── prefs.js                  # GTK4 / Adwaita Preferences UI
```

## Gesture Mappings & Conflict Prevention

To prevent conflicting triggers, the engine runs explicit interaction modes (`IDLE`, `CURSOR`, `DRAG`, `SCROLL`, `ZOOM`, `SYSTEM`, `DESKTOP_NAV`, `TWO_HAND`) with confidence thresholds, activation delays, cooldowns, dead zones, and optional neutral-pose gating between major modes.

| Gesture | Action | Notes / Disambiguation |
| --- | --- | --- |
| Index + middle connected | **Cursor control** | Midpoint tracked with EMA smoothing & dead zone |
| Thumb touching index & middle | **Left click** | Quick release clicks |
| Maintain pinch while moving | **Click & drag** | Auto-releases on unpinch or tracking loss |
| Closed fist + horizontal move | **Desktop Cube / workspaces** | Uses `desktopCubeAdapter.js` |
| Open palm + vertical move | **Volume control** | Native `Gvc` audio mixer (axis-locked) |
| Open palm + horizontal move | **Brightness control** | `org.gnome.SettingsDaemon.Power.Screen` (axis-locked) |
| Index finger only | **Scroll** | Continuous scroll via virtual pointer |
| Thumb + index pinch (OK sign) | **Zoom control** | Middle/ring/pinky stay extended to avoid conflicting with click pinch |
| V gesture (index + middle apart) | **Window switching** | Gap hysteresis separates it from connected cursor pose |
| Rapid swipe left / right | **Workspace navigation** | Switches GNOME workspace |
| Three fingers raised | **GNOME overview** | `Main.overview.toggle()` |
| Thumbs up | **Quick action** | Configurable: DND, Screenshot, Lock, Overview, Terminal, Custom |
| Two-hand distance change | **Zoom or Overview scaling** | Configurable in Preferences |

## Wayland Input & Desktop Cube Notes

- **Why not `xdotool`?** `xdotool` does not work on Wayland. Because this extension runs inside GNOME Shell 48's Wayland compositor process, `lib/inputBackend.js` uses **`Clutter.Seat.create_virtual_device()`** for zero-root, native Wayland pointer movement, clicks, drag, scroll, zoom shortcuts, and window switching. No `/dev/uinput` permissions or `sudo` required.
- **Desktop Cube integration:** Your installed `desktop-cube@schneegans.github.com` hooks GNOME Shell's `WorkspacesView` / `WorkspaceAnimationController`. `lib/desktopCubeAdapter.js` detects Desktop Cube automatically and drives `Main.wm._workspaceAnimation` when available (without monkey-patching Desktop Cube), falling back cleanly to discrete workspace switching if the controller API differs or Desktop Cube is disabled.
- **Known Limitations:**
  - MediaPipe official wheels can lag the newest Python release. Debian 13 ships **Python 3.13.5** — if `pip install mediapipe` reports no wheel on your architecture, create `.venv` with Python 3.11 or 3.12 (`PYTHON_BIN=python3.12 ./setup.sh`) or point **Custom Python Executable** in Preferences at it.
  - External desktop monitors without backlight control won't expose `org.gnome.SettingsDaemon.Power.Screen`, so brightness gestures become a safe no-op.
  - Live continuous Desktop Cube angle rotation depends on GNOME Shell's internal `_workspaceAnimation` signatures; if unavailable, the adapter automatically falls back to switching workspace faces cleanly.
  - Standalone non-extension clients would require `xdg-desktop-portal` RemoteDesktop + `libei` (`libei1` and `Xdp-1.0.typelib` are installed on this system).

## Setup Instructions

```bash
cd /home/kaizen/Documents/DebianCustomizations/hand-gestures
chmod +x setup.sh
./setup.sh
```

Then:
1. **Log out and log back in** (Wayland) so GNOME Shell loads the newly linked extension.
2. Enable it:
   ```bash
   gnome-extensions enable hand-gesture-control@debian-customizations
   ```
3. Click the **hand icon** in the top bar (or open Preferences via `gnome-extensions prefs hand-gesture-control@debian-customizations`) and toggle **Enable Gesture Control**.

## Testing & Benchmarking

### 1. Run Gesture Engine Unit Tests (no webcam required)

```bash
python3 -m unittest discover -s /home/kaizen/Documents/DebianCustomizations/hand-gestures/service -v
```

### 2. Test IPC & Corner Glow Overlay Without a Webcam (`--dry-run`)

1. Disable **Start Service Automatically** in Preferences and enable **Gesture Control**.
2. Run:
   ```bash
   python3 /home/kaizen/Documents/DebianCustomizations/hand-gestures/service/hand_service.py --dry-run
   ```
   The four cyan/violet corner glows, status pill, and HUD cards will cycle through modes live.

### 3. Benchmark Real Camera FPS & Latency

```bash
.venv/bin/python3 service/hand_service.py --benchmark --camera 0
```

### 4. List Detected Cameras

```bash
python3 service/hand_service.py --list-cameras
```

## Privacy & Security

- All camera capture and MediaPipe inference run locally in memory.
- No frames are written to disk, logged, or sent over the network.
- Camera opens **only** when Gesture Control is enabled and is immediately released on disable, pause, disconnect, `SIGINT`, or `SIGTERM`.
- The Unix socket lives in `$XDG_RUNTIME_DIR/hand-gesture-control.sock` with `0600` (user-only) permissions.

## Troubleshooting

```bash
journalctl -f /usr/bin/gnome-shell | grep -iE "HGC|hand-gesture|error"
```

## Uninstall

```bash
gnome-extensions disable hand-gesture-control@debian-customizations
rm -rf ~/.local/share/gnome-shell/extensions/hand-gesture-control@debian-customizations
```
