import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

const GSD_POWER_BUS = 'org.gnome.SettingsDaemon.Power';
const GSD_POWER_PATH = '/org/gnome/SettingsDaemon/Power';
const GSD_SCREEN_IFACE = 'org.gnome.SettingsDaemon.Power.Screen';

/**
 * Native GNOME desktop controls for volume, brightness, overview, and
 * configurable thumbs-up quick actions.
 */
export class GestureSystemActions {
    constructor() {
        this._mixer = null;
        this._screenProxy = null;
        this._notifSettings = null;
        this._systemActions = SystemActions.getDefault();
        this._cancellable = new Gio.Cancellable();

        try {
            this._mixer = Volume.getMixerControl();
        } catch (e) {
            console.warn(`[HGC] Volume mixer unavailable: ${e.message}`);
        }

        try {
            const schema = Gio.SettingsSchemaSource.get_default()?.lookup(
                'org.gnome.desktop.notifications',
                true
            );
            if (schema?.has_key('show-banners')) {
                this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
            }
        } catch (_e) {
            // optional
        }

        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SESSION,
            Gio.DBusProxyFlags.NONE,
            null,
            GSD_POWER_BUS,
            GSD_POWER_PATH,
            GSD_SCREEN_IFACE,
            this._cancellable,
            (_src, res) => {
                try {
                    this._screenProxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch (_e) {
                    this._screenProxy = null;
                }
            }
        );
    }

    adjustVolume(delta) {
        const sink = this._mixer?.get_default_sink();
        if (!sink) return null;
        const max = this._mixer.get_vol_max_norm() || 65536;
        const current = sink.get_volume() / max;
        const next = Math.max(0, Math.min(1, current + delta * 1.4));
        sink.set_volume(Math.round(next * max));
        if (next > 0 && sink.get_is_muted()) sink.change_is_muted(false);
        sink.push_volume();
        return Math.round(next * 100);
    }

    adjustBrightness(delta) {
        if (!this._screenProxy) return null;
        const prop = this._screenProxy.get_cached_property('Brightness');
        const current = prop ? prop.deep_unpack() : 50;
        if (typeof current !== 'number' || current < 0) return null;
        const next = Math.max(5, Math.min(100, Math.round(current + delta * 140)));
        this._screenProxy.get_connection().call(
            GSD_POWER_BUS,
            GSD_POWER_PATH,
            'org.freedesktop.DBus.Properties',
            'Set',
            new GLib.Variant('(ssv)', [GSD_SCREEN_IFACE, 'Brightness', new GLib.Variant('i', next)]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            null
        );
        return next;
    }

    toggleOverview() {
        try {
            Main.overview.toggle();
            return true;
        } catch (_e) {
            return false;
        }
    }

    scaleOverview(delta) {
        if (delta > 0.035 && !Main.overview.visible) {
            Main.overview.show();
            return 'Overview Opened';
        }
        if (delta < -0.035 && Main.overview.visible) {
            Main.overview.hide();
            return 'Overview Closed';
        }
        return null;
    }

    runQuickAction(actionId, customCommand = '') {
        switch (actionId) {
        case 'toggle-dnd': {
            if (!this._notifSettings) return 'DND Unavailable';
            const next = !this._notifSettings.get_boolean('show-banners');
            this._notifSettings.set_boolean('show-banners', next);
            return next ? 'Notifications On' : 'Do Not Disturb On';
        }
        case 'screenshot':
            this._spawn(['gnome-screenshot', '-i']);
            return 'Screenshot';
        case 'lock-screen':
            this._systemActions?.activateLockScreen();
            return 'Locked';
        case 'toggle-overview':
            this.toggleOverview();
            return 'Overview';
        case 'open-terminal':
            this._spawn(['gnome-terminal']);
            return 'Terminal';
        case 'custom':
            if (customCommand.trim()) {
                this._spawn(['sh', '-c', customCommand]);
                return 'Custom Action';
            }
            return 'No Command Set';
        default:
            return 'Quick Action';
        }
    }

    _spawn(argv) {
        try {
            GLib.spawn_async(null, argv, null, GLib.SpawnFlags.SEARCH_PATH, null);
        } catch (e) {
            console.warn(`[HGC] Failed to spawn ${argv.join(' ')}: ${e.message}`);
        }
    }

    destroy() {
        this._cancellable.cancel();
        this._screenProxy = null;
        this._mixer = null;
        this._notifSettings = null;
    }
}
