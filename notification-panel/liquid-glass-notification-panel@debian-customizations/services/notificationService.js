import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const UPDATE_REGEX = /\b(update|updates|upgrade|upgraded|software|apt|dpkg|flatpak|snap|package|firmware|reboot required)\b/i;
const SYSTEM_REGEX = /\b(gnome|system|network|wi-fi|wifi|bluetooth|battery|power|screen|screenshot|recording|disk|storage|mount|usb|audio|volume|brightness|security|firewall|notification)\b/i;

function unpackVariant(val, fallback = null) {
    if (val === null || val === undefined) return fallback;
    if (val instanceof GLib.Variant) return val.deep_unpack();
    return val;
}

function classifyNotification(source, notification) {
    const haystack = `${source?.title || ''} ${notification?.title || ''} ${notification?.body || ''}`;
    if (UPDATE_REGEX.test(haystack)) return 'updates';
    if (SYSTEM_REGEX.test(haystack)) return 'system';
    return 'apps';
}

function formatRelativeTime(timestamp) {
    if (!timestamp) return 'Now';
    const nowSec = Math.floor(Date.now() / 1000);
    const tsSec = timestamp > 1e12 ? Math.floor(timestamp / 1000) : Math.floor(timestamp);
    const diff = Math.max(0, nowSec - tsSec);
    if (diff < 60) return 'Now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
    return `${Math.floor(diff / 86400)}d`;
}

/**
 * Connects to native GNOME Shell 48 MessageTray, GSettings DND, World Clocks,
 * and Weather settings with full signal cleanup.
 */
export class NotificationService {
    constructor(onChange) {
        this._onChange = onChange;
        this._destroyed = false;
        this._signals = [];
        this._sourceSignals = new Map();
        this._notifSettings = null;
        this._clocksSettings = null;
        this._weatherSettings = null;

        this._initNotifications();
        this._initDnd();
        this._initWidgets();
    }

    _emit(topic) {
        if (this._destroyed) return;
        try {
            this._onChange?.(topic);
        } catch (e) {
            console.error(`[LGNP] Listener error (${topic}): ${e.message}`);
        }
    }

    _track(obj, id) {
        if (obj && id) this._signals.push([obj, id]);
    }

    _initNotifications() {
        const tray = Main.messageTray;
        if (!tray) return;

        this._track(tray, tray.connect('source-added', (_t, source) => {
            this._watchSource(source);
            this._emit('notifications');
        }));
        this._track(tray, tray.connect('source-removed', (_t, source) => {
            this._unwatchSource(source);
            this._emit('notifications');
        }));

        for (const source of tray.getSources() || []) {
            this._watchSource(source);
        }
    }

    _watchSource(source) {
        if (!source || this._sourceSignals.has(source)) return;
        const ids = [];
        try {
            ids.push(source.connect('notification-added', () => this._emit('notifications')));
            ids.push(source.connect('notification-removed', () => this._emit('notifications')));
            ids.push(source.connect('destroy', () => {
                this._unwatchSource(source);
                this._emit('notifications');
            }));
        } catch (_e) {
            // ignore
        }
        this._sourceSignals.set(source, ids);
    }

    _unwatchSource(source) {
        const ids = this._sourceSignals.get(source);
        if (!ids) return;
        for (const id of ids) {
            try {
                source.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._sourceSignals.delete(source);
    }

    _initDnd() {
        try {
            const schema = Gio.SettingsSchemaSource.get_default()?.lookup(
                'org.gnome.desktop.notifications',
                true
            );
            if (schema?.has_key('show-banners')) {
                this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
                this._track(
                    this._notifSettings,
                    this._notifSettings.connect('changed::show-banners', () => this._emit('dnd'))
                );
            }
        } catch (e) {
            console.warn(`[LGNP] DND settings unavailable: ${e.message}`);
        }
    }

    _initWidgets() {
        try {
            const clockSchema = Gio.SettingsSchemaSource.get_default()?.lookup(
                'org.gnome.clocks',
                true
            );
            if (clockSchema?.has_key('world-clocks')) {
                this._clocksSettings = new Gio.Settings({schema_id: 'org.gnome.clocks'});
                this._track(
                    this._clocksSettings,
                    this._clocksSettings.connect('changed::world-clocks', () => this._emit('clocks'))
                );
            }
        } catch (_e) {
            // optional
        }

        try {
            const weatherSchema = Gio.SettingsSchemaSource.get_default()?.lookup(
                'org.gnome.Weather',
                true
            );
            if (weatherSchema?.has_key('locations')) {
                this._weatherSettings = new Gio.Settings({schema_id: 'org.gnome.Weather'});
                this._track(
                    this._weatherSettings,
                    this._weatherSettings.connect('changed::locations', () => this._emit('weather'))
                );
            }
        } catch (_e) {
            // optional
        }
    }

    getNotifications(filter = 'all') {
        const tray = Main.messageTray;
        if (!tray) return [];

        const items = [];
        for (const source of tray.getSources() || []) {
            const list = source.notifications || [];
            for (const notif of list) {
                const category = classifyNotification(source, notif);
                if (filter !== 'all' && category !== filter) continue;

                let ts = null;
                try {
                    const dt = notif.datetime;
                    ts = dt ? dt.to_unix() : null;
                } catch (_e) {
                    ts = null;
                }

                items.push({
                    source,
                    notification: notif,
                    title: notif.title || source.title || 'Notification',
                    body: notif.body || '',
                    appName: source.title || '',
                    gicon: notif.gicon || source.icon || null,
                    category,
                    timeLabel: formatRelativeTime(ts),
                    timestamp: ts || 0,
                });
            }
        }

        return items.sort((a, b) => b.timestamp - a.timestamp);
    }

    activateNotification(item) {
        try {
            item?.notification?.activate();
        } catch (e) {
            console.warn(`[LGNP] Failed to activate notification: ${e.message}`);
        }
    }

    dismissNotification(item) {
        try {
            item?.notification?.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
        } catch (e) {
            console.warn(`[LGNP] Failed to dismiss notification: ${e.message}`);
        }
    }

    clearAll(filter = 'all') {
        const list = this.getNotifications(filter);
        for (const item of list) {
            this.dismissNotification(item);
        }
    }

    getDoNotDisturb() {
        if (!this._notifSettings) return false;
        return !this._notifSettings.get_boolean('show-banners');
    }

    setDoNotDisturb(enabled) {
        if (!this._notifSettings) return;
        this._notifSettings.set_boolean('show-banners', !enabled);
    }

    toggleDoNotDisturb() {
        this.setDoNotDisturb(!this.getDoNotDisturb());
    }

    getWorldClocks() {
        if (!this._clocksSettings) return [];
        try {
            const raw = this._clocksSettings.get_value('world-clocks').deep_unpack() || [];
            return raw.slice(0, 3).map(entry => {
                const locVar = unpackVariant(entry?.location, null);
                const label = Array.isArray(locVar) && typeof locVar[1] === 'string'
                    ? locVar[1]
                    : 'World Clock';
                return {label};
            });
        } catch (_e) {
            return [];
        }
    }

    getWeatherLocationName() {
        if (!this._weatherSettings) return 'Bhubaneswar';
        try {
            const raw = this._weatherSettings.get_value('locations').deep_unpack() || [];
            if (raw.length > 0) {
                const first = unpackVariant(raw[0], null);
                if (Array.isArray(first) && first.length >= 2) {
                    const inner = unpackVariant(first[1], null);
                    if (Array.isArray(inner) && typeof inner[0] === 'string') {
                        return inner[0].split(',')[0].trim();
                    }
                }
            }
        } catch (_e) {
            // fallback below
        }
        return 'Bhubaneswar';
    }

    spawn(cmd) {
        try {
            GLib.spawn_async(null, cmd, null, GLib.SpawnFlags.SEARCH_PATH, null);
        } catch (e) {
            console.warn(`[LGNP] Failed to launch ${cmd.join(' ')}: ${e.message}`);
        }
    }

    openNotificationSettings() {
        this.spawn(['gnome-control-center', 'notifications']);
    }

    openCalendar() {
        this.spawn(['gnome-calendar']);
    }

    openClocks() {
        this.spawn(['gnome-clocks']);
    }

    openWeather() {
        this.spawn(['gnome-weather']);
    }

    destroy() {
        this._destroyed = true;
        for (const source of [...this._sourceSignals.keys()]) {
            this._unwatchSource(source);
        }
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._signals = [];
    }
}
