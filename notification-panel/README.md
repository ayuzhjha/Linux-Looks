# Liquid Glass Notification Panel (Debian 13 / GNOME 48)

A custom two-column deep navy Liquid Glass notification center for GNOME Shell 48. It replaces the layout inside `dateMenu` while keeping the native popup container intact for your existing Liquid Glass blur extension, and uses unique `lgnp-*` styles so it never conflicts with your `liquid-glass-quick-settings` extension.

## Features

- **Deep Navy Liquid Glass Surface:** Translucent layered frosted gradients, cyan/violet iridescent edge lighting, and soft ambient wave glow.
- **Smooth Animations:**
  - Panel entrance: slide-down + slight scale-up + fade-in (`EASE_OUT_CUBIC`).
  - Panel exit: fade-out + upward slide + slight scale-down.
  - Notifications: slide-in/fade when added; slide-out/fade when dismissed or cleared.
  - Calendar: horizontal slide + fade when switching months.
  - Do Not Disturb toggle: gliding circular knob.
- **Notifications (Left Column):**
  - Filter tabs: **All**, **Apps**, **System**, **Updates** + Settings button.
  - Live integration with `Main.messageTray` (click to open, `×` to dismiss, **Clear All**).
  - Real **Do Not Disturb** switch synced with `org.gnome.desktop.notifications show-banners`.
- **Calendar & Widgets (Right Column):**
  - Interactive month calendar with glowing violet today indicator and selectable days.
  - **Today** card (opens `gnome-calendar`).
  - **World Clocks** card (reads configured `org.gnome.clocks` cities or opens `gnome-clocks`).
  - **Weather** card (reads saved location from `org.gnome.Weather` and opens `gnome-weather`).

## Setup Instructions

### 1. Symlink the extension

```bash
mkdir -p ~/.local/share/gnome-shell/extensions
ln -sfn /home/kaizen/Documents/DebianCustomizations/notification-panel/liquid-glass-notification-panel@debian-customizations \
  ~/.local/share/gnome-shell/extensions/liquid-glass-notification-panel@debian-customizations
```

### 2. Reload GNOME Shell

- **Wayland (Debian 13 default):** Log out and log back in.
- **X11:** Press `Alt+F2`, type `r`, and press `Enter`.

### 3. Enable the extension

```bash
gnome-extensions enable liquid-glass-notification-panel@debian-customizations
```

*(You can also toggle it in the **Extensions** app.)*

## Disable or Uninstall

```bash
gnome-extensions disable liquid-glass-notification-panel@debian-customizations
rm -rf ~/.local/share/gnome-shell/extensions/liquid-glass-notification-panel@debian-customizations
```

## File Layout

```text
notification-panel/
├── README.md
└── liquid-glass-notification-panel@debian-customizations/
    ├── metadata.json
    ├── extension.js
    ├── stylesheet.css
    ├── services/
    │   └── notificationService.js
    ├── ui/
    │   └── panelView.js
    └── assets/
        ├── panel-bg.svg
        ├── empty-bell.svg
        ├── widget-card.svg
        ├── weather-card.svg
        └── icon-*.svg
```

## Troubleshooting

```bash
journalctl -f /usr/bin/gnome-shell | grep -iE "LGNP|notification-panel|error"
```
