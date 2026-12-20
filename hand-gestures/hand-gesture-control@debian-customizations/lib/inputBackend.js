import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Wayland-native virtual pointer & keyboard backend running directly inside
 * the GNOME Shell 48 compositor process via Clutter virtual devices.
 *
 * Requires zero root access, zero /dev/uinput permissions, and zero xdotool.
 */
export class WaylandInputBackend {
    constructor() {
        this._pointer = null;
        this._keyboard = null;
        this._dragging = false;
        this._available = false;
        this._error = '';
        this._initDevices();
    }

    get available() {
        return this._available;
    }

    get error() {
        return this._error;
    }

    _initDevices() {
        try {
            const seat = Clutter.get_default_backend()?.get_default_seat();
            if (!seat) {
                this._error = 'No Clutter seat available for virtual input.';
                return;
            }
            this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
            this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            this._available = Boolean(this._pointer);
        } catch (e) {
            this._available = false;
            this._error = `Clutter virtual input unavailable: ${e.message}`;
            console.warn(`[HGC] ${this._error}`);
        }
    }

    _nowUs() {
        return GLib.get_monotonic_time();
    }

    moveCursorNormalized(normX, normY) {
        if (!this._pointer) return false;
        const monitor = Main.layoutManager.primaryMonitor || {
            x: 0,
            y: 0,
            width: global.stage.width || 1920,
            height: global.stage.height || 1080,
        };
        const x = monitor.x + Math.max(0, Math.min(1, normX)) * Math.max(1, monitor.width - 1);
        const y = monitor.y + Math.max(0, Math.min(1, normY)) * Math.max(1, monitor.height - 1);
        try {
            this._pointer.notify_absolute_motion(this._nowUs(), x, y);
            return {x, y};
        } catch (e) {
            console.warn(`[HGC] Pointer motion failed: ${e.message}`);
            return false;
        }
    }

    leftClick() {
        if (!this._pointer) return false;
        const t = this._nowUs();
        try {
            this._pointer.notify_button(t, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            this._pointer.notify_button(t + 12000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            return true;
        } catch (e) {
            console.warn(`[HGC] Left click failed: ${e.message}`);
            return false;
        }
    }

    startDrag() {
        if (!this._pointer || this._dragging) return false;
        try {
            this._pointer.notify_button(this._nowUs(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            this._dragging = true;
            return true;
        } catch (e) {
            console.warn(`[HGC] Drag start failed: ${e.message}`);
            return false;
        }
    }

    endDrag() {
        if (!this._pointer || !this._dragging) return false;
        this._dragging = false;
        try {
            this._pointer.notify_button(this._nowUs(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            return true;
        } catch (e) {
            console.warn(`[HGC] Drag end failed: ${e.message}`);
            return false;
        }
    }

    scroll(dx, dy, invert = false) {
        if (!this._pointer) return false;
        const sign = invert ? -1 : 1;
        // Scale normalized hand delta into smooth wheel scroll units.
        const sdx = dx * 26 * sign;
        const sdy = dy * 32 * sign;
        const t = this._nowUs();
        try {
            this._pointer.notify_scroll_continuous(t, sdx, sdy, Clutter.ScrollSource.WHEEL, Clutter.ScrollFinishFlags.NONE);
            return true;
        } catch (_e) {
            // Fallback to discrete scroll steps.
            try {
                const dir = sdy >= 0 ? Clutter.ScrollDirection.DOWN : Clutter.ScrollDirection.UP;
                this._pointer.notify_discrete_scroll(t, dir, Clutter.ScrollSource.WHEEL);
                return true;
            } catch (_e2) {
                return false;
            }
        }
    }

    zoom(delta) {
        if (!this._keyboard) return false;
        const keyval = delta > 0 ? Clutter.KEY_plus : Clutter.KEY_minus;
        const t = this._nowUs();
        try {
            this._keyboard.notify_keyval(t, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            this._keyboard.notify_keyval(t + 6000, keyval, Clutter.KeyState.PRESSED);
            this._keyboard.notify_keyval(t + 12000, keyval, Clutter.KeyState.RELEASED);
            this._keyboard.notify_keyval(t + 18000, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
            return true;
        } catch (e) {
            console.warn(`[HGC] Zoom keystroke failed: ${e.message}`);
            return false;
        }
    }

    switchWindow() {
        // Prefer activating the next MRU window directly (works cleanly on Wayland),
        // or send Alt+Tab if a single workspace has multiple windows.
        try {
            const ws = global.workspace_manager.get_active_workspace();
            const windows = global.display.get_tab_list(Meta.TabList.NORMAL, ws);
            if (windows.length >= 2) {
                windows[1].activate(global.get_current_time());
                return true;
            }
        } catch (_e) {
            // fall through to Alt+Tab
        }

        if (!this._keyboard) return false;
        const t = this._nowUs();
        try {
            this._keyboard.notify_keyval(t, Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
            this._keyboard.notify_keyval(t + 8000, Clutter.KEY_Tab, Clutter.KeyState.PRESSED);
            this._keyboard.notify_keyval(t + 16000, Clutter.KEY_Tab, Clutter.KeyState.RELEASED);
            this._keyboard.notify_keyval(t + 24000, Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
            return true;
        } catch (_e) {
            return false;
        }
    }

    destroy() {
        // Always release stuck drag buttons before dropping devices.
        this.endDrag();
        this._pointer = null;
        this._keyboard = null;
        this._available = false;
    }
}
