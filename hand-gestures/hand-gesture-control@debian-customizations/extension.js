import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {GestureIpcServer, getDefaultSocketPath} from './lib/ipcServer.js';
import {WaylandInputBackend} from './lib/inputBackend.js';
import {DesktopCubeAdapter} from './lib/desktopCubeAdapter.js';
import {GestureSystemActions} from './lib/systemActions.js';
import {GestureOverlay} from './lib/overlay.js';
import {GestureIndicator} from './lib/indicator.js';

const EVENT_ICONS = {
    left_click: 'icon-click.svg',
    drag_start: 'icon-click.svg',
    drag_end: 'icon-click.svg',
    scroll: 'icon-scroll.svg',
    zoom: 'icon-zoom.svg',
    volume_delta: 'icon-volume.svg',
    brightness_delta: 'icon-brightness.svg',
    window_switch: 'icon-window.svg',
    workspace_next: 'icon-workspace.svg',
    workspace_prev: 'icon-workspace.svg',
    overview: 'icon-overview.svg',
    thumbs_up: 'icon-thumb.svg',
    cube_begin: 'icon-cube.svg',
    two_hand_scale: 'icon-zoom.svg',
};

function resolveRealDir(file) {
    try {
        let current = file.get_path();
        for (let i = 0; i < 6 && GLib.file_test(current, GLib.FileTest.IS_SYMLINK); i++) {
            const target = GLib.file_read_link(current);
            if (!target) break;
            current = GLib.path_is_absolute(target)
                ? target
                : GLib.build_filenamev([GLib.path_get_dirname(current), target]);
        }
        return current;
    } catch (_e) {
        return file.get_path();
    }
}

export default class HandGestureControlExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settingsChangedId = 0;
        this._subprocess = null;
        this._lastZoomFeedbackMs = 0;
        this._lastScaleFeedbackMs = 0;

        this._input = new WaylandInputBackend();
        this._cube = new DesktopCubeAdapter();
        this._actions = new GestureSystemActions();
        this._overlay = new GestureOverlay(this.dir, this._settings);

        this._ipc = new GestureIpcServer({
            socketPath: getDefaultSocketPath(),
            onConnect: () => {
                this._indicator?.updateState('starting', 'Service connected');
                this._pushConfig();
            },
            onDisconnect: () => {
                this._cancelAllActiveActions();
                if (this._settings?.get_boolean('enabled')) {
                    this._indicator?.updateState('disconnected', 'Python service disconnected');
                }
            },
            onMessage: msg => this._handleMessage(msg),
        });

        this._buildIndicator();

        this._settingsChangedId = this._settings.connect('changed', (_s, key) => {
            if (key === 'enabled') {
                this._applyEnabledState();
            } else if (key === 'show-privacy-indicator') {
                this._syncIndicatorVisibility();
            } else if (key === 'glow-intensity' || key === 'show-status-pill') {
                this._pushConfig();
            } else {
                this._pushConfig();
            }
        });

        this._applyEnabledState();
    }

    _buildIndicator() {
        this._indicator = new GestureIndicator({
            extensionDir: this.dir,
            settings: this._settings,
            onToggleEnabled: enabled => {
                this._settings?.set_boolean('enabled', enabled);
            },
            onOpenPrefs: () => this.openPreferences(),
            onRestartService: () => {
                if (this._settings?.get_boolean('enabled')) {
                    this._stopService();
                    this._startService();
                } else {
                    this._settings?.set_boolean('enabled', true);
                }
            },
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._syncIndicatorVisibility();
    }

    _syncIndicatorVisibility() {
        if (!this._indicator || !this._settings) return;
        this._indicator.visible = this._settings.get_boolean('show-privacy-indicator');
    }

    _collectEngineConfig() {
        const s = this._settings;
        return {
            camera_index: s.get_int('camera-index'),
            mirror_camera: s.get_boolean('mirror-camera'),
            dominant_hand: s.get_string('dominant-hand'),
            sensitivity: s.get_double('sensitivity'),
            cursor_speed: s.get_double('cursor-speed'),
            smoothing_alpha: s.get_double('smoothing-alpha'),
            dead_zone: s.get_double('dead-zone'),
            activation_delay_ms: s.get_int('activation-delay-ms'),
            gesture_cooldown_ms: s.get_int('gesture-cooldown-ms'),
            require_neutral_pose: s.get_boolean('require-neutral-pose'),
            confidence_threshold: s.get_double('confidence-threshold'),
            enable_cursor: s.get_boolean('enable-cursor'),
            enable_click: s.get_boolean('enable-click'),
            enable_drag: s.get_boolean('enable-drag'),
            enable_desktop_nav: s.get_boolean('enable-desktop-nav'),
            enable_volume: s.get_boolean('enable-volume'),
            enable_brightness: s.get_boolean('enable-brightness'),
            enable_scroll: s.get_boolean('enable-scroll'),
            enable_zoom: s.get_boolean('enable-zoom'),
            enable_window_switch: s.get_boolean('enable-window-switch'),
            enable_workspace_swipe: s.get_boolean('enable-workspace-swipe'),
            enable_overview: s.get_boolean('enable-overview'),
            enable_thumbs_up: s.get_boolean('enable-thumbs-up'),
            enable_two_hand: s.get_boolean('enable-two-hand'),
        };
    }

    _pushConfig() {
        if (!this._ipc?.connected || !this._settings) return;
        this._ipc.send({type: 'config', config: this._collectEngineConfig()});
    }

    _applyEnabledState() {
        const enabled = this._settings?.get_boolean('enabled') ?? false;
        this._indicator?.setEnabledSwitch(enabled);

        if (enabled) {
            if (!this._ipc.start()) {
                this._indicator?.updateState('error', 'Failed to open Unix IPC socket');
                return;
            }
            if (this._settings.get_boolean('auto-start-service')) {
                this._startService();
            } else {
                this._indicator?.updateState('starting', `Waiting on ${this._ipc.socketPath}`);
            }
        } else {
            this._cancelAllActiveActions();
            this._stopService();
            this._ipc.stop();
            this._indicator?.updateState('off', 'Camera released · no frames stored');
        }
    }

    _resolveServicePaths() {
        const realExtDir = resolveRealDir(this.dir);
        const projectRoot = GLib.path_get_dirname(realExtDir);
        const script = GLib.build_filenamev([projectRoot, 'service', 'hand_service.py']);
        const venvPython = GLib.build_filenamev([projectRoot, '.venv', 'bin', 'python3']);
        const customPython = this._settings.get_string('python-executable').trim();

        let python = 'python3';
        if (customPython && GLib.file_test(customPython, GLib.FileTest.IS_EXECUTABLE)) {
            python = customPython;
        } else if (GLib.file_test(venvPython, GLib.FileTest.IS_EXECUTABLE)) {
            python = venvPython;
        }
        return {python, script};
    }

    _startService() {
        this._stopService();
        const {python, script} = this._resolveServicePaths();
        if (!GLib.file_test(script, GLib.FileTest.EXISTS)) {
            this._indicator?.updateState('error', `Service script not found: ${script}`);
            return;
        }

        const argv = [
            python,
            script,
            '--socket', this._ipc.socketPath,
            '--camera', String(this._settings.get_int('camera-index')),
        ];
        if (!this._settings.get_boolean('mirror-camera')) argv.push('--no-mirror');

        try {
            this._subprocess = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
            this._indicator?.updateState('starting', 'Launching vision service…');
            this._subprocess.wait_async(null, (proc, res) => {
                try {
                    proc.wait_finish(res);
                } catch (_e) {
                    // ignore
                }
                if (this._subprocess === proc) {
                    this._subprocess = null;
                }
            });
        } catch (e) {
            this._indicator?.updateState('error', `Failed to start Python service: ${e.message}`);
            console.error(`[HGC] Subprocess launch failed: ${e.message}`);
        }
    }

    _stopService() {
        if (this._ipc?.connected) {
            this._ipc.send({type: 'stop'});
        }
        if (this._subprocess) {
            try {
                this._subprocess.send_signal(15); // SIGTERM lets Python release /dev/videoN cleanly
            } catch (_e) {
                try {
                    this._subprocess.force_exit();
                } catch (_e2) {
                    // ignore
                }
            }
            this._subprocess = null;
        }
    }

    _cancelAllActiveActions() {
        this._input?.endDrag();
        this._cube?.endRotation(false);
        this._overlay?.hideAll();
    }

    _handleMessage(msg) {
        if (msg.type === 'status') {
            this._indicator?.updateState(msg.state || 'starting', msg.message || '');
            if (msg.state === 'error' && msg.message) {
                this._overlay?.showFeedback(msg.message, 'icon-hand.svg');
            }
            return;
        }

        if (msg.type !== 'frame') return;

        const present = Boolean(msg.hand_present);
        const mode = msg.mode || 'IDLE';
        this._overlay?.setHandPresence(present, mode);
        this._indicator?.updateState(present ? 'hand' : 'tracking');

        if (Array.isArray(msg.events)) {
            for (const ev of msg.events) {
                this._handleEvent(ev);
            }
        }
    }

    _handleEvent(ev) {
        if (!ev?.type) return;
        const nowMs = GLib.get_monotonic_time() / 1000;

        switch (ev.type) {
        case 'cursor_move': {
            const pos = this._input.moveCursorNormalized(ev.x, ev.y);
            if (pos) this._overlay?.addTrailPoint(pos.x, pos.y);
            break;
        }
        case 'left_click':
            this._input.leftClick();
            this._overlay?.showFeedback('Click', EVENT_ICONS.left_click);
            break;
        case 'drag_start':
            this._input.startDrag();
            this._overlay?.showFeedback('Drag', EVENT_ICONS.drag_start);
            break;
        case 'drag_end':
            this._input.endDrag();
            this._overlay?.showFeedback('Drop', EVENT_ICONS.drag_end);
            break;
        case 'scroll':
            this._input.scroll(ev.dx || 0, ev.dy || 0, this._settings.get_boolean('invert-scroll'));
            break;
        case 'zoom':
            this._input.zoom(ev.delta || 0);
            if (nowMs - this._lastZoomFeedbackMs > 300) {
                this._lastZoomFeedbackMs = nowMs;
                this._overlay?.showFeedback(ev.delta > 0 ? 'Zoom In' : 'Zoom Out', EVENT_ICONS.zoom);
            }
            break;
        case 'cube_begin':
            this._cube.beginRotation(this._settings.get_boolean('prefer-desktop-cube'));
            this._overlay?.showFeedback(
                this._cube.isDesktopCubeEnabled() ? 'Desktop Cube' : 'Workspaces',
                EVENT_ICONS.cube_begin
            );
            break;
        case 'cube_rotate':
            this._cube.rotateBy(ev.delta_x || 0);
            break;
        case 'cube_end':
            this._cube.endRotation(true);
            break;
        case 'volume_delta': {
            const pct = this._actions.adjustVolume(ev.delta || 0);
            if (pct !== null) {
                this._overlay?.showFeedback(`Volume ${pct}%`, EVENT_ICONS.volume_delta);
            }
            break;
        }
        case 'brightness_delta': {
            const pct = this._actions.adjustBrightness(ev.delta || 0);
            if (pct !== null) {
                this._overlay?.showFeedback(`Brightness ${pct}%`, EVENT_ICONS.brightness_delta);
            }
            break;
        }
        case 'window_switch':
            this._input.switchWindow();
            this._overlay?.showFeedback('Switch Window', EVENT_ICONS.window_switch);
            break;
        case 'workspace_next':
            this._cube.switchWorkspace(1);
            this._overlay?.showFeedback('Next Workspace', EVENT_ICONS.workspace_next);
            break;
        case 'workspace_prev':
            this._cube.switchWorkspace(-1);
            this._overlay?.showFeedback('Previous Workspace', EVENT_ICONS.workspace_prev);
            break;
        case 'overview':
            this._actions.toggleOverview();
            this._overlay?.showFeedback('Overview', EVENT_ICONS.overview);
            break;
        case 'thumbs_up': {
            const action = this._settings.get_string('thumbs-up-action');
            const custom = this._settings.get_string('thumbs-up-custom-command');
            const msg = this._actions.runQuickAction(action, custom);
            this._overlay?.showFeedback(msg, EVENT_ICONS.thumbs_up);
            break;
        }
        case 'two_hand_scale': {
            const mode = this._settings.get_string('two-hand-mode');
            if (mode === 'overview') {
                const msg = this._actions.scaleOverview(ev.delta || 0);
                if (msg) this._overlay?.showFeedback(msg, EVENT_ICONS.overview);
            } else {
                this._input.zoom(ev.delta || 0);
                if (nowMs - this._lastScaleFeedbackMs > 320) {
                    this._lastScaleFeedbackMs = nowMs;
                    this._overlay?.showFeedback(ev.delta > 0 ? 'Zoom In' : 'Zoom Out', EVENT_ICONS.two_hand_scale);
                }
            }
            break;
        }
        case 'mode_change':
            if (ev.label && ev.mode !== 'IDLE') {
                this._overlay?.showFeedback(ev.label, 'icon-hand.svg');
            }
            break;
        default:
            break;
        }
    }

    disable() {
        this._cancelAllActiveActions();

        if (this._settingsChangedId && this._settings) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }

        this._stopService();
        this._ipc?.stop();
        this._ipc = null;

        this._input?.destroy();
        this._input = null;

        this._cube?.destroy();
        this._cube = null;

        this._actions?.destroy();
        this._actions = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._indicator?.destroy();
        this._indicator = null;

        this._settings = null;
    }
}
