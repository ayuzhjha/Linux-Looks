import AccountsService from 'gi://AccountsService';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as KeyboardStatus from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

const UPOWER_BUS = 'org.freedesktop.UPower';
const UPOWER_DEVICE_PATH = '/org/freedesktop/UPower/devices/DisplayDevice';
const UPOWER_DEVICE_IFACE = 'org.freedesktop.UPower.Device';

const PPD_TARGETS = [
    {
        bus: 'org.freedesktop.UPower.PowerProfiles',
        path: '/org/freedesktop/UPower/PowerProfiles',
        iface: 'org.freedesktop.UPower.PowerProfiles',
    },
    {
        bus: 'net.hadess.PowerProfiles',
        path: '/net/hadess/PowerProfiles',
        iface: 'net.hadess.PowerProfiles',
    },
];

const GSD_POWER_BUS = 'org.gnome.SettingsDaemon.Power';
const GSD_POWER_PATH = '/org/gnome/SettingsDaemon/Power';
const GSD_SCREEN_IFACE = 'org.gnome.SettingsDaemon.Power.Screen';

const GSD_RFKILL_BUS = 'org.gnome.SettingsDaemon.Rfkill';
const GSD_RFKILL_PATH = '/org/gnome/SettingsDaemon/Rfkill';
const GSD_RFKILL_IFACE = 'org.gnome.SettingsDaemon.Rfkill';

const BLUEZ_BUS = 'org.bluez';

/**
 * Reads OS pretty name & codename from /etc/os-release.
 */
export function getOsBranding() {
    try {
        const [ok, bytes] = GLib.file_get_contents('/etc/os-release');
        if (ok) {
            const text = new TextDecoder('utf-8').decode(bytes);
            const map = {};
            for (const rawLine of text.split('\n')) {
                const line = rawLine.trim();
                if (!line || line.startsWith('#')) continue;
                const eq = line.indexOf('=');
                if (eq === -1) continue;
                const key = line.slice(0, eq);
                const val = line.slice(eq + 1).replace(/^"|"$/g, '');
                map[key] = val;
            }
            const name = map.NAME?.replace(/\s*GNU\/Linux\s*/i, '').trim() || 'Debian';
            const version = map.VERSION_ID || '';
            const title = version ? `${name} ${version}` : name;
            const codename = map.VERSION_CODENAME
                ? map.VERSION_CODENAME.charAt(0).toUpperCase() + map.VERSION_CODENAME.slice(1)
                : '';
            const subtitle = codename ? `${codename} · Linux` : (map.PRETTY_NAME || 'Linux');
            return {title, subtitle};
        }
    } catch (_e) {
        // Fallback below.
    }
    return {title: 'Debian 13', subtitle: 'Trixie · Linux'};
}

/**
 * Formats seconds into a short human-readable remaining duration.
 */
function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return '';
    const totalMinutes = Math.max(1, Math.round(seconds / 60));
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours > 0 && mins > 0) return `≈ ${hours} h ${mins} m`;
    if (hours > 0) return `≈ ${hours} h`;
    return `≈ ${mins} m`;
}

/**
 * Converts a GLib.Bytes SSID into a UTF-8 string.
 */
function ssidToString(ssidBytes) {
    if (!ssidBytes) return '';
    try {
        return NM.utils_ssid_to_utf8(ssidBytes.get_data());
    } catch (_e) {
        return '';
    }
}

function unpackVariant(val, fallback = null) {
    if (val === null || val === undefined) return fallback;
    if (val instanceof GLib.Variant) return val.deep_unpack();
    return val;
}

function getDBusProperty(proxy, name, fallback = null) {
    if (!proxy) return fallback;
    try {
        const val = proxy.get_cached_property(name);
        return val ? val.deep_unpack() : fallback;
    } catch (_e) {
        return fallback;
    }
}

function setDBusPropertyAsync(proxy, iface, name, variant) {
    if (!proxy) return;
    proxy.get_connection().call(
        proxy.get_name(),
        proxy.get_object_path(),
        'org.freedesktop.DBus.Properties',
        'Set',
        new GLib.Variant('(ssv)', [iface, name, variant]),
        null,
        Gio.DBusCallFlags.NONE,
        -1,
        null,
        (_conn, res) => {
            try {
                _conn.call_finish(res);
            } catch (e) {
                console.warn(`[LGQS] Failed setting ${iface}.${name}: ${e.message}`);
            }
        }
    );
}

/**
 * Aggregates real GNOME Shell 48 / DBus / NetworkManager / BlueZ / Gvc services
 * behind a clean listener interface with proper cleanup.
 */
export class SystemService {
    constructor(onChange) {
        this._onChange = onChange;
        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();
        this._signals = [];
        this._proxySignals = [];

        this._batteryProxy = null;
        this._ppdProxy = null;
        this._ppdIface = PPD_TARGETS[0].iface;
        this._screenProxy = null;
        this._rfkillProxy = null;
        this._nmClient = null;
        this._nmWifiDevice = null;
        this._nmWifiSignals = [];
        this._bluezAdapterPath = null;
        this._bluezWatchId = 0;
        this._btDevices = [];

        this._mixer = null;
        this._defaultSink = null;
        this._sinkSignals = [];

        this._interfaceSettings = null;
        this._colorSettings = null;
        this._inputSourceManager = null;
        this._systemActions = SystemActions.getDefault();
        this._user = null;

        this._initAll();
    }

    _emit(topic) {
        if (this._destroyed) return;
        try {
            this._onChange(topic);
        } catch (e) {
            console.error(`[LGQS] Listener error (${topic}): ${e.message}`);
        }
    }

    _trackSignal(obj, id) {
        if (obj && id) this._signals.push([obj, id]);
    }

    _initAll() {
        this._initUser();
        this._initGSettings();
        this._initVolume();
        this._initKeyboard();
        this._initBattery();
        this._initPowerProfiles();
        this._initBrightness();
        this._initRfkill();
        this._initNetworkManager();
        this._initBluez();
    }

    _initUser() {
        try {
            const manager = AccountsService.UserManager.get_default();
            this._user = manager.get_user(GLib.get_user_name());
            if (this._user) {
                this._trackSignal(this._user, this._user.connect('changed', () => {
                    this._emit('user');
                }));
            }
        } catch (e) {
            console.warn(`[LGQS] User avatar init failed: ${e.message}`);
        }
    }

    _initGSettings() {
        try {
            const ifaceSchema = Gio.SettingsSchemaSource.get_default()?.lookup(
                'org.gnome.desktop.interface',
                true
            );
            if (ifaceSchema?.has_key('color-scheme')) {
                this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
                this._trackSignal(
                    this._interfaceSettings,
                    this._interfaceSettings.connect('changed::color-scheme', () => this._emit('darkStyle'))
                );
            }
        } catch (e) {
            console.warn(`[LGQS] Interface GSettings unavailable: ${e.message}`);
        }

        try {
            const colorSchema = Gio.SettingsSchemaSource.get_default()?.lookup(
                'org.gnome.settings-daemon.plugins.color',
                true
            );
            if (colorSchema?.has_key('night-light-enabled')) {
                this._colorSettings = new Gio.Settings({
                    schema_id: 'org.gnome.settings-daemon.plugins.color',
                });
                this._trackSignal(
                    this._colorSettings,
                    this._colorSettings.connect('changed::night-light-enabled', () => this._emit('nightLight'))
                );
            }
        } catch (e) {
            console.warn(`[LGQS] Color GSettings unavailable: ${e.message}`);
        }
    }

    _initVolume() {
        try {
            this._mixer = Volume.getMixerControl();
            this._trackSignal(this._mixer, this._mixer.connect('default-sink-changed', () => {
                this._bindDefaultSink();
                this._emit('volume');
            }));
            this._trackSignal(this._mixer, this._mixer.connect('state-changed', () => {
                this._bindDefaultSink();
                this._emit('volume');
            }));
            this._bindDefaultSink();
        } catch (e) {
            console.warn(`[LGQS] Volume control init failed: ${e.message}`);
        }
    }

    _bindDefaultSink() {
        for (const id of this._sinkSignals) {
            try {
                this._defaultSink?.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._sinkSignals = [];
        this._defaultSink = this._mixer?.get_default_sink() ?? null;
        if (this._defaultSink) {
            this._sinkSignals.push(
                this._defaultSink.connect('notify::volume', () => this._emit('volume'))
            );
            this._sinkSignals.push(
                this._defaultSink.connect('notify::is-muted', () => this._emit('volume'))
            );
        }
    }

    _initKeyboard() {
        try {
            this._inputSourceManager = KeyboardStatus.getInputSourceManager();
            if (this._inputSourceManager) {
                this._trackSignal(
                    this._inputSourceManager,
                    this._inputSourceManager.connect('current-source-changed', () => this._emit('keyboard'))
                );
                this._trackSignal(
                    this._inputSourceManager,
                    this._inputSourceManager.connect('sources-changed', () => this._emit('keyboard'))
                );
            }
        } catch (e) {
            console.warn(`[LGQS] Keyboard input source manager unavailable: ${e.message}`);
        }
    }

    _createProxy(busType, busName, path, ifaceName, onReady) {
        Gio.DBusProxy.new_for_bus(
            busType,
            Gio.DBusProxyFlags.NONE,
            null,
            busName,
            path,
            ifaceName,
            this._cancellable,
            (_src, res) => {
                if (this._destroyed) return;
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(res);
                    onReady(proxy);
                } catch (e) {
                    console.warn(`[LGQS] Proxy ${busName} unavailable: ${e.message}`);
                    onReady(null);
                }
            }
        );
    }

    _initBattery() {
        this._createProxy(
            Gio.BusType.SYSTEM,
            UPOWER_BUS,
            UPOWER_DEVICE_PATH,
            UPOWER_DEVICE_IFACE,
            proxy => {
                this._batteryProxy = proxy;
                if (!proxy) return;
                this._proxySignals.push([
                    proxy,
                    proxy.connect('g-properties-changed', () => this._emit('battery')),
                ]);
                this._emit('battery');
            }
        );
    }

    _initPowerProfiles(index = 0) {
        if (index >= PPD_TARGETS.length) {
            this._emit('powerProfile');
            return;
        }
        const target = PPD_TARGETS[index];
        this._createProxy(
            Gio.BusType.SYSTEM,
            target.bus,
            target.path,
            target.iface,
            proxy => {
                const nameOwner = proxy?.get_name_owner();
                if (!proxy || !nameOwner) {
                    this._initPowerProfiles(index + 1);
                    return;
                }
                this._ppdProxy = proxy;
                this._ppdIface = target.iface;
                this._proxySignals.push([
                    proxy,
                    proxy.connect('g-properties-changed', () => this._emit('powerProfile')),
                ]);
                this._emit('powerProfile');
            }
        );
    }

    _initBrightness() {
        this._createProxy(
            Gio.BusType.SESSION,
            GSD_POWER_BUS,
            GSD_POWER_PATH,
            GSD_SCREEN_IFACE,
            proxy => {
                this._screenProxy = proxy;
                if (!proxy) {
                    this._emit('brightness');
                    return;
                }
                this._proxySignals.push([
                    proxy,
                    proxy.connect('g-properties-changed', () => this._emit('brightness')),
                ]);
                this._emit('brightness');
            }
        );
    }

    _initRfkill() {
        this._createProxy(
            Gio.BusType.SESSION,
            GSD_RFKILL_BUS,
            GSD_RFKILL_PATH,
            GSD_RFKILL_IFACE,
            proxy => {
                this._rfkillProxy = proxy;
                if (!proxy) {
                    this._emit('airplane');
                    this._emit('bluetooth');
                    return;
                }
                this._proxySignals.push([
                    proxy,
                    proxy.connect('g-properties-changed', () => {
                        this._emit('airplane');
                        this._emit('bluetooth');
                    }),
                ]);
                this._emit('airplane');
                this._emit('bluetooth');
            }
        );
    }

    _initNetworkManager() {
        NM.Client.new_async(this._cancellable, (_src, res) => {
            if (this._destroyed) return;
            try {
                this._nmClient = NM.Client.new_finish(res);
                this._trackSignal(
                    this._nmClient,
                    this._nmClient.connect('notify::wireless-enabled', () => this._emit('wifi'))
                );
                this._trackSignal(
                    this._nmClient,
                    this._nmClient.connect('notify::primary-connection', () => this._emit('wifi'))
                );
                this._trackSignal(
                    this._nmClient,
                    this._nmClient.connect('device-added', () => this._bindWifiDevice())
                );
                this._trackSignal(
                    this._nmClient,
                    this._nmClient.connect('device-removed', () => this._bindWifiDevice())
                );
                this._bindWifiDevice();
                this._emit('wifi');
            } catch (e) {
                console.warn(`[LGQS] NetworkManager unavailable: ${e.message}`);
            }
        });
    }

    _bindWifiDevice() {
        for (const id of this._nmWifiSignals) {
            try {
                this._nmWifiDevice?.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._nmWifiSignals = [];
        this._nmWifiDevice = null;
        if (!this._nmClient) return;

        const devices = this._nmClient.get_devices() || [];
        const wifiDev = devices.find(d => d.get_device_type() === NM.DeviceType.WIFI) || null;
        this._nmWifiDevice = wifiDev;
        if (wifiDev) {
            this._nmWifiSignals.push(
                wifiDev.connect('notify::active-access-point', () => this._emit('wifi'))
            );
            this._nmWifiSignals.push(
                wifiDev.connect('state-changed', () => this._emit('wifi'))
            );
            this._nmWifiSignals.push(
                wifiDev.connect('access-point-added', () => this._emit('wifi'))
            );
            this._nmWifiSignals.push(
                wifiDev.connect('access-point-removed', () => this._emit('wifi'))
            );
        }
        this._emit('wifi');
    }

    _initBluez() {
        this._refreshBluez();
        try {
            this._bluezWatchId = Gio.DBus.system.signal_subscribe(
                BLUEZ_BUS,
                'org.freedesktop.DBus.Properties',
                'PropertiesChanged',
                null,
                null,
                Gio.DBusSignalFlags.NONE,
                () => this._refreshBluez()
            );
        } catch (e) {
            console.warn(`[LGQS] BlueZ signal subscribe failed: ${e.message}`);
        }
    }

    _refreshBluez() {
        if (this._destroyed) return;
        Gio.DBus.system.call(
            BLUEZ_BUS,
            '/',
            'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            2500,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const reply = conn.call_finish(res);
                    const [objects] = reply.deep_unpack();
                    let adapterPath = null;
                    let adapterPowered = false;
                    const devices = [];

                    for (const [path, ifaces] of Object.entries(objects)) {
                        if (ifaces['org.bluez.Adapter1']) {
                            adapterPath = path;
                            adapterPowered = Boolean(
                                unpackVariant(ifaces['org.bluez.Adapter1'].Powered, false)
                            );
                        }
                        if (ifaces['org.bluez.Device1']) {
                            const dev = ifaces['org.bluez.Device1'];
                            const alias = unpackVariant(dev.Alias, '');
                            const name = unpackVariant(dev.Name, '');
                            devices.push({
                                path,
                                name: String(alias || name || 'Device'),
                                address: String(unpackVariant(dev.Address, '') || ''),
                                connected: Boolean(unpackVariant(dev.Connected, false)),
                                paired: Boolean(unpackVariant(dev.Paired, false)),
                                icon: String(unpackVariant(dev.Icon, '') || ''),
                            });
                        }
                    }

                    this._bluezAdapterPath = adapterPath;
                    this._bluezPowered = adapterPowered;
                    this._btDevices = devices
                        .filter(d => d.paired || d.connected)
                        .sort((a, b) => Number(b.connected) - Number(a.connected));
                    this._emit('bluetooth');
                } catch (_e) {
                    this._bluezAdapterPath = null;
                    this._bluezPowered = false;
                    this._btDevices = [];
                    this._emit('bluetooth');
                }
            }
        );
    }

    // ── Getters ─────────────────────────────────────────────────────────────────

    getUserAvatarFile() {
        try {
            const iconPath = this._user?.get_icon_file();
            if (iconPath && GLib.file_test(iconPath, GLib.FileTest.EXISTS)) {
                return iconPath;
            }
        } catch (_e) {
            // ignore
        }
        const homeFace = GLib.build_filenamev([GLib.get_home_dir(), '.face']);
        if (GLib.file_test(homeFace, GLib.FileTest.EXISTS)) return homeFace;
        return null;
    }

    getBatteryState() {
        const present = Boolean(getDBusProperty(this._batteryProxy, 'IsPresent', false));
        if (!present) {
            return {present: false, percentage: 100, charging: false, subtitle: 'AC Power'};
        }
        const percentage = Math.round(getDBusProperty(this._batteryProxy, 'Percentage', 0));
        const state = getDBusProperty(this._batteryProxy, 'State', 0);
        // UPower states: 1 = charging, 2 = discharging, 4 = fully charged, 5 = pending charge
        const charging = state === 1 || state === 5;
        const full = state === 4;
        const timeToEmpty = getDBusProperty(this._batteryProxy, 'TimeToEmpty', 0);
        const timeToFull = getDBusProperty(this._batteryProxy, 'TimeToFull', 0);

        let subtitle = 'On battery';
        if (full) {
            subtitle = 'Fully charged';
        } else if (charging) {
            const dur = formatDuration(timeToFull);
            subtitle = dur ? `Charging · ${dur}` : 'Charging';
        } else {
            const dur = formatDuration(timeToEmpty);
            subtitle = dur ? `${dur} remaining` : 'Discharging';
        }

        return {present: true, percentage, charging, full, subtitle};
    }

    getPowerProfileState() {
        const active = getDBusProperty(this._ppdProxy, 'ActiveProfile', 'balanced');
        const rawProfiles = getDBusProperty(this._ppdProxy, 'Profiles', []) || [];
        const available = rawProfiles
            .map(p => (typeof p === 'string' ? p : p?.Profile))
            .filter(Boolean);
        const profiles = available.length > 0 ? available : ['power-saver', 'balanced'];
        return {
            available: Boolean(this._ppdProxy?.get_name_owner()),
            active,
            profiles,
        };
    }

    setPowerProfile(profile) {
        if (!this._ppdProxy) return;
        setDBusPropertyAsync(
            this._ppdProxy,
            this._ppdIface,
            'ActiveProfile',
            new GLib.Variant('s', profile)
        );
    }

    getVolumeState() {
        if (!this._mixer || !this._defaultSink) {
            return {available: false, value: 0, muted: false};
        }
        const max = this._mixer.get_vol_max_norm() || 65536;
        const vol = this._defaultSink.get_volume() || 0;
        const muted = Boolean(this._defaultSink.get_is_muted());
        return {
            available: true,
            value: Math.max(0, Math.min(1, vol / max)),
            muted,
        };
    }

    setVolume(value) {
        if (!this._mixer || !this._defaultSink) return;
        const clamped = Math.max(0, Math.min(1, value));
        const max = this._mixer.get_vol_max_norm() || 65536;
        this._defaultSink.set_volume(Math.round(clamped * max));
        if (clamped > 0 && this._defaultSink.get_is_muted()) {
            this._defaultSink.change_is_muted(false);
        }
        this._defaultSink.push_volume();
    }

    toggleMute() {
        if (!this._defaultSink) return;
        this._defaultSink.change_is_muted(!this._defaultSink.get_is_muted());
    }

    getBrightnessState() {
        const val = getDBusProperty(this._screenProxy, 'Brightness', -1);
        if (typeof val !== 'number' || val < 0) {
            return {available: false, value: 0.7};
        }
        return {
            available: true,
            value: Math.max(0, Math.min(1, val / 100)),
        };
    }

    setBrightness(value) {
        if (!this._screenProxy) return;
        const pct = Math.max(1, Math.min(100, Math.round(value * 100)));
        setDBusPropertyAsync(
            this._screenProxy,
            GSD_SCREEN_IFACE,
            'Brightness',
            new GLib.Variant('i', pct)
        );
    }

    getWifiState() {
        if (!this._nmClient || !this._nmWifiDevice) {
            return {available: false, enabled: false, ssid: 'Unavailable', networks: []};
        }
        const enabled = Boolean(this._nmClient.wireless_enabled);
        const activeAp = this._nmWifiDevice.get_active_access_point();
        const activeSsid = activeAp ? ssidToString(activeAp.get_ssid()) : '';
        const subtitle = !enabled ? 'Off' : (activeSsid || 'On');

        // Build deduplicated strongest-signal access point list
        const bestBySsid = new Map();
        if (enabled) {
            const aps = this._nmWifiDevice.get_access_points() || [];
            for (const ap of aps) {
                const name = ssidToString(ap.get_ssid());
                if (!name) continue;
                const strength = ap.get_strength();
                const existing = bestBySsid.get(name);
                if (!existing || strength > existing.strength) {
                    bestBySsid.set(name, {
                        ap,
                        ssid: name,
                        strength,
                        active: name === activeSsid,
                    });
                }
            }
        }
        const networks = [...bestBySsid.values()]
            .sort((a, b) => Number(b.active) - Number(a.active) || b.strength - a.strength)
            .slice(0, 6);

        return {
            available: true,
            enabled,
            ssid: subtitle,
            activeSsid,
            networks,
        };
    }

    toggleWifi() {
        if (!this._nmClient) return;
        this._nmClient.wireless_enabled = !this._nmClient.wireless_enabled;
    }

    requestWifiScan() {
        if (!this._nmWifiDevice) return;
        try {
            this._nmWifiDevice.request_scan_async(null, null);
        } catch (_e) {
            // ignore rate-limit errors
        }
    }

    connectToWifi(ap) {
        if (!this._nmClient || !this._nmWifiDevice || !ap) return;
        const targetSsid = ssidToString(ap.get_ssid());
        const saved = (this._nmClient.get_connections() || []).find(conn => {
            const setting = conn.get_setting_wireless();
            return setting && ssidToString(setting.get_ssid()) === targetSsid;
        });
        if (saved) {
            this._nmClient.activate_connection_async(saved, this._nmWifiDevice, ap.get_path(), null, null);
        } else {
            this._nmClient.add_and_activate_connection_async(null, this._nmWifiDevice, ap.get_path(), null, null);
        }
    }

    getBluetoothState() {
        const airplane = Boolean(getDBusProperty(this._rfkillProxy, 'BluetoothAirplaneMode', false));
        const available = Boolean(this._bluezAdapterPath);
        const enabled = available && !airplane && Boolean(this._bluezPowered);
        const connected = this._btDevices.filter(d => d.connected);
        let subtitle = 'Off';
        if (!available) subtitle = 'Unavailable';
        else if (connected.length === 1) subtitle = connected[0].name;
        else if (connected.length > 1) subtitle = `${connected.length} connected`;
        else if (enabled) subtitle = 'On';

        return {
            available,
            enabled,
            subtitle,
            devices: this._btDevices.slice(0, 5),
        };
    }

    toggleBluetooth() {
        const current = this.getBluetoothState();
        const next = !current.enabled;
        if (this._rfkillProxy) {
            setDBusPropertyAsync(
                this._rfkillProxy,
                GSD_RFKILL_IFACE,
                'BluetoothAirplaneMode',
                new GLib.Variant('b', !next)
            );
        }
        if (this._bluezAdapterPath) {
            Gio.DBus.system.call(
                BLUEZ_BUS,
                this._bluezAdapterPath,
                'org.freedesktop.DBus.Properties',
                'Set',
                new GLib.Variant('(ssv)', [
                    'org.bluez.Adapter1',
                    'Powered',
                    new GLib.Variant('b', next),
                ]),
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null,
                () => this._refreshBluez()
            );
        }
    }

    toggleBluetoothDevice(device) {
        if (!device?.path) return;
        const method = device.connected ? 'Disconnect' : 'Connect';
        Gio.DBus.system.call(
            BLUEZ_BUS,
            device.path,
            'org.bluez.Device1',
            method,
            null,
            null,
            Gio.DBusCallFlags.NONE,
            10000,
            null,
            () => this._refreshBluez()
        );
    }

    getDarkStyleState() {
        if (!this._interfaceSettings) return {available: false, enabled: false};
        const scheme = this._interfaceSettings.get_string('color-scheme');
        return {available: true, enabled: scheme === 'prefer-dark'};
    }

    toggleDarkStyle() {
        if (!this._interfaceSettings) return;
        const current = this.getDarkStyleState().enabled;
        this._interfaceSettings.set_string('color-scheme', current ? 'default' : 'prefer-dark');
    }

    getNightLightState() {
        if (!this._colorSettings) return {available: false, enabled: false};
        return {
            available: true,
            enabled: this._colorSettings.get_boolean('night-light-enabled'),
        };
    }

    toggleNightLight() {
        if (!this._colorSettings) return;
        const current = this._colorSettings.get_boolean('night-light-enabled');
        this._colorSettings.set_boolean('night-light-enabled', !current);
    }

    getAirplaneState() {
        if (this._rfkillProxy) {
            return {
                available: true,
                enabled: Boolean(getDBusProperty(this._rfkillProxy, 'AirplaneMode', false)),
            };
        }
        return {available: false, enabled: false};
    }

    toggleAirplane() {
        if (!this._rfkillProxy) return;
        const next = !this.getAirplaneState().enabled;
        setDBusPropertyAsync(
            this._rfkillProxy,
            GSD_RFKILL_IFACE,
            'AirplaneMode',
            new GLib.Variant('b', next)
        );
    }

    getKeyboardState() {
        const mgr = this._inputSourceManager;
        if (!mgr) return {available: false, label: 'English (US)', sources: []};
        const current = mgr.currentSource;
        const rawSources = mgr.inputSources || {};
        const sources = Object.values(rawSources).sort((a, b) => a.index - b.index);
        return {
            available: sources.length > 0,
            label: current?.displayName || 'English (US)',
            currentIndex: current?.index ?? 0,
            sources,
        };
    }

    activateKeyboardSource(source) {
        try {
            source?.activate(true);
        } catch (e) {
            console.warn(`[LGQS] Keyboard switch failed: ${e.message}`);
        }
    }

    cycleKeyboardSource() {
        const state = this.getKeyboardState();
        if (state.sources.length < 2) return;
        const idx = state.sources.findIndex(s => s.index === state.currentIndex);
        const next = state.sources[(idx + 1) % state.sources.length];
        this.activateKeyboardSource(next);
    }

    // ── Header / Settings actions ───────────────────────────────────────────────

    openSettings(panel = '') {
        try {
            const cmd = panel ? ['gnome-control-center', panel] : ['gnome-control-center'];
            GLib.spawn_async(null, cmd, null, GLib.SpawnFlags.SEARCH_PATH, null);
        } catch (e) {
            console.warn(`[LGQS] Failed launching gnome-control-center: ${e.message}`);
        }
    }

    openApps() {
        try {
            if (Main.overview.visible) {
                Main.overview.hide();
            } else {
                Main.overview.showApps();
            }
        } catch (e) {
            console.warn(`[LGQS] Overview toggle failed: ${e.message}`);
        }
    }

    lockScreen() {
        try {
            this._systemActions?.activateLockScreen();
        } catch (_e) {
            Main.screenShield?.lock(true);
        }
    }

    powerOff() {
        try {
            this._systemActions?.activatePowerOff();
        } catch (e) {
            console.warn(`[LGQS] Power off action failed: ${e.message}`);
        }
    }

    restart() {
        try {
            this._systemActions?.activateRestart();
        } catch (e) {
            console.warn(`[LGQS] Restart action failed: ${e.message}`);
        }
    }

    suspend() {
        try {
            this._systemActions?.activateSuspend();
        } catch (e) {
            console.warn(`[LGQS] Suspend action failed: ${e.message}`);
        }
    }

    logout() {
        try {
            this._systemActions?.activateLogout();
        } catch (e) {
            console.warn(`[LGQS] Logout action failed: ${e.message}`);
        }
    }

    switchUser() {
        try {
            this._systemActions?.activateSwitchUser();
        } catch (e) {
            console.warn(`[LGQS] Switch user action failed: ${e.message}`);
        }
    }

    getSessionActions() {
        const sa = this._systemActions;
        const actions = [];
        if (sa?.canSuspend) {
            actions.push({id: 'suspend', label: 'Suspend', icon: 'icon-suspend.svg', run: () => this.suspend()});
        }
        if (sa?.canRestart) {
            actions.push({id: 'restart', label: 'Restart…', icon: 'icon-restart.svg', run: () => this.restart()});
        }
        if (sa?.canPowerOff) {
            actions.push({id: 'poweroff', label: 'Power Off…', icon: 'icon-power.svg', run: () => this.powerOff()});
        }
        if (sa?.canLockScreen) {
            actions.push({id: 'lock', label: 'Lock', icon: 'icon-lock.svg', run: () => this.lockScreen()});
        }
        if (sa?.canLogout) {
            actions.push({id: 'logout', label: 'Log Out…', icon: 'icon-logout.svg', run: () => this.logout()});
        }
        if (sa?.canSwitchUser) {
            actions.push({id: 'switch', label: 'Switch User…', icon: 'icon-grid.svg', run: () => this.switchUser()});
        }
        return actions;
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();

        if (this._bluezWatchId) {
            try {
                Gio.DBus.system.signal_unsubscribe(this._bluezWatchId);
            } catch (_e) {
                // ignore
            }
            this._bluezWatchId = 0;
        }

        for (const id of this._sinkSignals) {
            try {
                this._defaultSink?.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._sinkSignals = [];

        for (const id of this._nmWifiSignals) {
            try {
                this._nmWifiDevice?.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._nmWifiSignals = [];

        for (const [obj, id] of this._proxySignals) {
            try {
                obj.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        this._proxySignals = [];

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
