import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Top-bar camera privacy & gesture status indicator.
 */
export const GestureIndicator = GObject.registerClass(
class GestureIndicator extends PanelMenu.Button {
    _init({extensionDir, settings, onToggleEnabled, onOpenPrefs, onRestartService}) {
        super._init(0.0, 'Hand Gesture Control', false);

        this._settings = settings;
        this._icon = new St.Icon({
            gicon: Gio.FileIcon.new(extensionDir.get_child('assets').get_child('icon-hand.svg')),
            icon_size: 16,
            style_class: 'system-status-icon hgc-panel-icon',
        });
        this.add_child(this._icon);

        this._statusItem = new PopupMenu.PopupMenuItem('Status: Off', {reactive: false});
        this.menu.addMenuItem(this._statusItem);

        this._detailItem = new PopupMenu.PopupMenuItem('Camera released · local processing only', {
            reactive: false,
        });
        this._detailItem.label.add_style_class_name('hgc-menu-detail');
        this.menu.addMenuItem(this._detailItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._toggleItem = new PopupMenu.PopupSwitchMenuItem(
            'Enable Gesture Control',
            settings.get_boolean('enabled')
        );
        this._toggleItem.connect('toggled', (_item, state) => onToggleEnabled?.(state));
        this.menu.addMenuItem(this._toggleItem);

        const restartItem = new PopupMenu.PopupMenuItem('Restart Vision Service');
        restartItem.connect('activate', () => onRestartService?.());
        this.menu.addMenuItem(restartItem);

        const prefsItem = new PopupMenu.PopupMenuItem('Preferences…');
        prefsItem.connect('activate', () => onOpenPrefs?.());
        this.menu.addMenuItem(prefsItem);

        this.updateState('off', 'Camera released');
    }

    setEnabledSwitch(enabled) {
        this._toggleItem.setToggleState(enabled);
    }

    updateState(state, message = '') {
        this._icon.remove_style_class_name('active');
        this._icon.remove_style_class_name('tracking');
        this._icon.remove_style_class_name('error');

        const labels = {
            off: 'Status: Off',
            starting: 'Status: Starting…',
            paused: 'Status: Paused',
            tracking: 'Status: Camera Active',
            hand: 'Status: Hand Detected',
            error: 'Status: Error',
            disconnected: 'Status: Disconnected',
        };
        this._statusItem.label.text = labels[state] || `Status: ${state}`;

        if (message) {
            this._detailItem.label.text = message;
        } else if (state === 'off' || state === 'paused') {
            this._detailItem.label.text = 'Camera released · no frames stored';
        } else if (state === 'tracking' || state === 'hand') {
            this._detailItem.label.text = 'Local webcam active · frames stay in memory';
        } else {
            this._detailItem.label.text = 'Waiting for Python vision service';
        }

        if (state === 'hand') this._icon.add_style_class_name('active');
        else if (state === 'tracking' || state === 'starting') this._icon.add_style_class_name('tracking');
        else if (state === 'error') this._icon.add_style_class_name('error');
    }
});
