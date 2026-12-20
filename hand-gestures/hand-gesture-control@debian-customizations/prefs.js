import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function makeSpinRow(title, subtitle, settings, key, lower, upper, step, digits = 0) {
    const adj = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: step,
        page_increment: step * 5,
        value: digits > 0 ? settings.get_double(key) : settings.get_int(key),
    });
    const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment: adj,
        digits,
    });
    adj.connect('value-changed', () => {
        if (digits > 0) settings.set_double(key, adj.value);
        else settings.set_int(key, Math.round(adj.value));
    });
    return row;
}

function makeSwitchRow(title, subtitle, settings, key) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function makeComboRow(title, subtitle, settings, key, options) {
    const model = Gtk.StringList.new(options.map(o => o.label));
    const row = new Adw.ComboRow({title, subtitle, model});
    const current = settings.get_string(key);
    const idx = Math.max(0, options.findIndex(o => o.id === current));
    row.selected = idx;
    row.connect('notify::selected', () => {
        const picked = options[row.selected];
        if (picked) settings.set_string(key, picked.id);
    });
    return row;
}

function detectVideoDevices() {
    const devices = [];
    try {
        const dir = Gio.File.new_for_path('/dev');
        const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (/^video\d+$/.test(name)) {
                const idx = parseInt(name.replace('video', ''), 10);
                devices.push({idx, label: `/dev/${name}`});
            }
        }
        devices.sort((a, b) => a.idx - b.idx);
    } catch (_e) {
        // Fallback below.
    }
    return devices.length > 0 ? devices : [{idx: 0, label: '/dev/video0 (default)'}];
}

export default class HandGesturePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(640, 720);

        // ── Page 1: General & Privacy ───────────────────────────────────────
        const generalPage = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'camera-web-symbolic',
        });

        const statusGroup = new Adw.PreferencesGroup({
            title: 'Gesture Control & Privacy',
            description: 'Frames are processed locally in memory and never saved or uploaded. Camera opens only while enabled.',
        });
        statusGroup.add(makeSwitchRow(
            'Enable Hand Gesture Control',
            'Start webcam hand tracking and screen-corner glow indicators',
            settings,
            'enabled'
        ));
        statusGroup.add(makeSwitchRow(
            'Start Service Automatically',
            'Launch and stop the local Python vision daemon automatically',
            settings,
            'auto-start-service'
        ));
        statusGroup.add(makeSwitchRow(
            'Show Camera Privacy Indicator',
            'Display status icon in the GNOME top bar',
            settings,
            'show-privacy-indicator'
        ));

        const pythonRow = new Adw.EntryRow({
            title: 'Custom Python Executable (optional)',
        });
        pythonRow.text = settings.get_string('python-executable');
        pythonRow.connect('changed', () => settings.set_string('python-executable', pythonRow.text.trim()));
        statusGroup.add(pythonRow);
        generalPage.add(statusGroup);

        const cameraGroup = new Adw.PreferencesGroup({title: 'Camera & Tracking'});
        const devices = detectVideoDevices();
        const camModel = Gtk.StringList.new(devices.map(d => d.label));
        const camRow = new Adw.ComboRow({
            title: 'Camera Device',
            subtitle: 'Select the webcam used for hand detection',
            model: camModel,
        });
        const curCam = settings.get_int('camera-index');
        camRow.selected = Math.max(0, devices.findIndex(d => d.idx === curCam));
        camRow.connect('notify::selected', () => {
            const dev = devices[camRow.selected];
            if (dev) settings.set_int('camera-index', dev.idx);
        });
        cameraGroup.add(camRow);
        cameraGroup.add(makeSwitchRow('Mirror Camera', 'Flip horizontally for natural cursor movement', settings, 'mirror-camera'));
        cameraGroup.add(makeComboRow('Preferred Hand', 'Choose dominant hand when multiple hands are seen', settings, 'dominant-hand', [
            {id: 'any', label: 'Any hand'},
            {id: 'right', label: 'Right hand'},
            {id: 'left', label: 'Left hand'},
        ]));
        cameraGroup.add(makeSpinRow('Confidence Threshold', 'Minimum MediaPipe hand confidence', settings, 'confidence-threshold', 0.3, 0.98, 0.02, 2));
        generalPage.add(cameraGroup);

        const feelGroup = new Adw.PreferencesGroup({title: 'Sensitivity & Stability'});
        feelGroup.add(makeSpinRow('Gesture Sensitivity', 'Movement multiplier for volume, brightness, scroll & cube', settings, 'sensitivity', 0.3, 2.5, 0.05, 2));
        feelGroup.add(makeSpinRow('Cursor Speed', 'Pointer speed multiplier in Cursor mode', settings, 'cursor-speed', 0.4, 3.0, 0.05, 2));
        feelGroup.add(makeSpinRow('EMA Smoothing Factor', 'Higher = more responsive, lower = smoother', settings, 'smoothing-alpha', 0.05, 0.9, 0.02, 2));
        feelGroup.add(makeSpinRow('Dead Zone', 'Ignore tiny hand tremor below this radius', settings, 'dead-zone', 0.0, 0.05, 0.002, 3));
        feelGroup.add(makeSpinRow('Activation Delay (ms)', 'Hold time before entering a new mode', settings, 'activation-delay-ms', 0, 600, 20, 0));
        feelGroup.add(makeSpinRow('Gesture Cooldown (ms)', 'Minimum interval between discrete triggers', settings, 'gesture-cooldown-ms', 150, 2000, 50, 0));
        feelGroup.add(makeSwitchRow('Require Neutral Pose', 'Prevents jumping directly between conflicting modal states', settings, 'require-neutral-pose'));
        generalPage.add(feelGroup);

        window.add(generalPage);

        // ── Page 2: Gestures & Mappings ─────────────────────────────────────
        const gesturePage = new Adw.PreferencesPage({
            title: 'Gestures',
            icon_name: 'input-touchpad-symbolic',
        });

        const toggleGroup = new Adw.PreferencesGroup({
            title: 'Gesture Controls',
            description: 'Enable or disable individual gestures. Pinching index+middle clicks/drags; thumb+index OK pinch zooms.',
        });
        toggleGroup.add(makeSwitchRow('Cursor Control', 'Index and middle fingers connected', settings, 'enable-cursor'));
        toggleGroup.add(makeSwitchRow('Left Click', 'Thumb touching index/middle fingers', settings, 'enable-click'));
        toggleGroup.add(makeSwitchRow('Click & Drag', 'Maintain pinch while moving', settings, 'enable-drag'));
        toggleGroup.add(makeSwitchRow('Desktop Cube / Navigation', 'Closed fist + horizontal movement', settings, 'enable-desktop-nav'));
        toggleGroup.add(makeSwitchRow('Volume Control', 'Open palm moving vertically', settings, 'enable-volume'));
        toggleGroup.add(makeSwitchRow('Brightness Control', 'Open palm moving horizontally', settings, 'enable-brightness'));
        toggleGroup.add(makeSwitchRow('Scroll', 'Index finger only', settings, 'enable-scroll'));
        toggleGroup.add(makeSwitchRow('Zoom Control', 'Thumb & index pinch (middle/ring/pinky extended)', settings, 'enable-zoom'));
        toggleGroup.add(makeSwitchRow('Window Switching', 'V gesture (index & middle separated)', settings, 'enable-window-switch'));
        toggleGroup.add(makeSwitchRow('Workspace Swipe', 'Fast swipe left/right', settings, 'enable-workspace-swipe'));
        toggleGroup.add(makeSwitchRow('GNOME Overview', 'Three fingers raised', settings, 'enable-overview'));
        toggleGroup.add(makeSwitchRow('Thumbs-Up Quick Action', 'Configurable action mapped below', settings, 'enable-thumbs-up'));
        toggleGroup.add(makeSwitchRow('Two-Hand Scaling', 'Move both hands apart/together', settings, 'enable-two-hand'));
        gesturePage.add(toggleGroup);

        const mappingGroup = new Adw.PreferencesGroup({title: 'Mappings'});
        mappingGroup.add(makeComboRow('Thumbs-Up Action', 'Quick action executed on thumbs up', settings, 'thumbs-up-action', [
            {id: 'toggle-dnd', label: 'Toggle Do Not Disturb'},
            {id: 'screenshot', label: 'Open Screenshot Tool'},
            {id: 'lock-screen', label: 'Lock Screen'},
            {id: 'toggle-overview', label: 'Toggle Overview'},
            {id: 'open-terminal', label: 'Open Terminal'},
            {id: 'custom', label: 'Custom Command'},
        ]));
        const customCmd = new Adw.EntryRow({title: 'Custom Thumbs-Up Command'});
        customCmd.text = settings.get_string('thumbs-up-custom-command');
        customCmd.connect('changed', () => settings.set_string('thumbs-up-custom-command', customCmd.text));
        mappingGroup.add(customCmd);

        mappingGroup.add(makeComboRow('Two-Hand Gesture Mode', 'Action mapped to inter-hand distance change', settings, 'two-hand-mode', [
            {id: 'zoom', label: 'Zoom In / Out'},
            {id: 'overview', label: 'Open / Close Overview'},
        ]));
        mappingGroup.add(makeSwitchRow('Use Desktop Cube Adapter', 'Rotate desktop-cube@schneegans.github.com when enabled', settings, 'prefer-desktop-cube'));
        mappingGroup.add(makeSwitchRow('Invert Scroll Direction', 'Reverse vertical/horizontal gesture scrolling', settings, 'invert-scroll'));
        gesturePage.add(mappingGroup);

        window.add(gesturePage);

        // ── Page 3: Appearance ──────────────────────────────────────────────
        const visualPage = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });

        const glowGroup = new Adw.PreferencesGroup({title: 'Edge Lighting & HUD'});
        glowGroup.add(makeSpinRow('Edge Glow Intensity', 'Opacity of the four cyan/violet corner glows', settings, 'glow-intensity', 0.0, 1.0, 0.05, 2));
        glowGroup.add(makeSpinRow('Animation Duration (ms)', 'Fade and glow transition speed', settings, 'animation-duration-ms', 80, 700, 20, 0));
        glowGroup.add(makeSwitchRow('Show Mode Status Pill', 'Small floating pill indicating active gesture mode', settings, 'show-status-pill'));
        glowGroup.add(makeSwitchRow('Show Cursor Tracking Trail', 'Subtle fading cyan/violet dots along cursor path', settings, 'show-cursor-trail'));
        visualPage.add(glowGroup);

        window.add(visualPage);
    }
}
