# Liquid Glass Quick Settings (Debian 13 / GNOME 48)

A custom GNOME Shell Quick Settings layout inspired by the Liquid Glass aesthetic. It keeps your **existing Liquid Glass blur extension** intact and redesigns the Quick Settings structure, cards, icons, sliders, and interactions with real native GNOME controls.

## What's Included

- **Header:** Auto-detected Debian logo and version (`Debian 13 · Trixie · Linux`), quick action buttons (Applications, Settings, Lock Screen, Power Off), and your circular user avatar.
- **System Info Row:** Live Battery percentage/remaining time (UPower) and expandable Power Mode selector (`Power Saver`, `Balanced`, `Performance` via `power-profiles-daemon`).
- **Custom Sliders:**
  - **Volume:** Thick blue → violet → pink waveform slider with pearl thumb, click-icon mute toggle, drag & scroll support, and Sound Settings button (native `Gvc` mixer), with live sloshing liquid meniscus, flowing caustic ribbons, micro-bubbles, wake ripples, viscous thumb squash/stretch, and edge overscroll bounce.
  - **Brightness:** Thick warm amber dune slider with glowing thumb, drag & scroll support, and Display Settings button (`org.gnome.SettingsDaemon.Power.Screen`), with golden molten-light liquid flow and spring-settled meniscus physics.
- **Liquid Hover & Drag Effects:**
  - Cursor-following iridescent caustic glow, drifting specular glass bands, click ripples, subtle buoyancy lift, press squish, and magnetic icon drift on cards, header buttons, avatar, and drawer rows.
  - Ambient panel-wide caustic light wake that trails pointer movement and tints to match active slider drags.
  - Interactive bottom pill handle with droplet hover expansion and rubber-band drag (drag up or tap to close).
- **Quick Toggle Grid:**
  - **Wi-Fi** (toggle + expandable inline network list via `NM.Client`)
  - **Bluetooth** (toggle + expandable paired/connected devices via BlueZ)
  - **Dark Style** (`org.gnome.desktop.interface color-scheme`)
  - **Night Light** (`org.gnome.settings-daemon.plugins.color night-light-enabled`)
  - **Airplane Mode** (`org.gnome.SettingsDaemon.Rfkill`)
  - **Keyboard** (shows active input source + inline switcher when multiple layouts exist)

## Compatibility

- **OS:** Debian 13 (Trixie)
- **GNOME Shell:** 47 / 48 / 49 (built for your installed **GNOME Shell 48.7**)
- **Works with:** Your existing Liquid Glass extension — it leaves the native `.popup-menu-content` container in place so the frosted blur/refraction shows directly behind the translucent glass cards.

## Setup Instructions

### 1. Link (or copy) the extension into GNOME's extensions folder

Using a symlink is recommended so any edits you make in this repo take effect on reload:

```bash
mkdir -p ~/.local/share/gnome-shell/extensions
ln -s /home/kaizen/Documents/DebianCustomizations/quick-settings/liquid-glass-quick-settings@debian-customizations \
  ~/.local/share/gnome-shell/extensions/liquid-glass-quick-settings@debian-customizations
```

*(If you prefer a copy instead of a symlink, replace `ln -s` with `cp -r`.)*

### 2. Reload GNOME Shell

- **Wayland (Debian 13 default):** Log out and log back in.
- **X11:** Press `Alt+F2`, type `r`, and press `Enter`.

### 3. Enable the extension

```bash
gnome-extensions enable liquid-glass-quick-settings@debian-customizations 
```

You can also toggle it anytime inside the **Extensions** app (`gnome-extensions-app`).

> **Tip:** Make sure your existing Liquid Glass extension stays enabled alongside this one. This extension adds only a light translucent tint (`rgba(16, 12, 34, 0.28)`) and iridescent rim borders so your Liquid Glass blur stays clearly visible.

## Disable or Uninstall

Disable without removing:

```bash
gnome-extensions disable liquid-glass-quick-settings@debian-customizations
```

Fully uninstall (restores stock GNOME Quick Settings immediately):

```bash
gnome-extensions disable liquid-glass-quick-settings@debian-customizations
rm -rf ~/.local/share/gnome-shell/extensions/liquid-glass-quick-settings@debian-customizations
```

## Customization & File Layout

```text
quick-settings/
├── README.md
└── liquid-glass-quick-settings@debian-customizations/
    ├── metadata.json          # Extension UUID & GNOME Shell version compatibility
    ├── extension.js           # Lifecycle hook into Main.panel.statusArea.quickSettings
    ├── stylesheet.css         # Liquid Glass tint, spacing, typography & glows (St CSS)
    ├── services/
    │   └── systemService.js   # Real UPower, PPD, Gvc, Brightness, NM, BlueZ & GSettings APIs
    ├── ui/
    │   ├── liquidEffects.js   # Shared 60fps idle-zero Cairo fluid, caustic, ripple & spring engine
    │   ├── sliders.js         # Thick waveform / dune glass sliders with liquid-flow drag physics
    │   └── panelView.js       # Header, info cards, toggle grid, inline drawers & interactive handle
    └── assets/                # Debian logo, SVG icons, card glows, waveform & dune graphics
```

### Quick Tweaks

- **More or less panel transparency:** Edit `background-color: rgba(16, 12, 34, 0.28);` in `.lgqs-menu-content` inside `stylesheet.css`.
- **Panel width:** Adjust `min-width` / `max-width` in `.lgqs-menu-content`.
- **Reload after CSS/JS edits:** Log out and back in on Wayland (or `Alt+F2` → `r` on X11).

## Troubleshooting

Check live GNOME Shell logs filtered to this extension:

```bash
journalctl -f /usr/bin/gnome-shell | grep -iE "LGQS|liquid-glass|error"
```

If a control shows `Unavailable`:
- **Power Mode:** Confirm `power-profiles-daemon` is installed and running (`systemctl status power-profiles-daemon`).
- **Brightness:** External desktop monitors without backlight control won't expose `org.gnome.SettingsDaemon.Power.Screen`.
- **Bluetooth:** Requires a Bluetooth adapter and `bluez` service (`systemctl status bluetooth`).
