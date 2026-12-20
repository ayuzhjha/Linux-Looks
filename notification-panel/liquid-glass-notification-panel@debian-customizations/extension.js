import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {NotificationService} from './services/notificationService.js';
import {LiquidGlassNotificationView} from './ui/panelView.js';

/**
 * Custom Liquid Glass Notification Panel for Debian 13 GNOME Shell 48.
 * Hooks into Main.panel.statusArea.dateMenu.menu while keeping the native
 * popup container intact for an existing Liquid Glass blur extension.
 */
export default class LiquidGlassNotificationPanelExtension extends Extension {
    enable() {
        this._dateMenu = Main.panel.statusArea.dateMenu?.menu;
        if (!this._dateMenu?.box) {
            console.warn('[LGNP] Native DateMenu not found.');
            return;
        }

        this._savedVisibility = new Map();
        for (const child of this._dateMenu.box.get_children()) {
            this._savedVisibility.set(child, child.visible);
            child.hide();
        }

        this._dateMenu.box.add_style_class_name('lgnp-menu-content');
        this._dateMenu.actor?.add_style_class_name('lgnp-menu-actor');

        this._service = new NotificationService(topic => {
            this._panelView?.refreshTopic(topic);
        });

        this._panelView = new LiquidGlassNotificationView({
            extensionDir: this.dir,
            service: this._service,
            onCloseMenu: () => this._dateMenu?.close(true),
        });
        this._dateMenu.box.add_child(this._panelView);

        this._menuOpenId = this._dateMenu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._panelView?.refreshAll();
                this._panelView?.playEnterAnimation();
            } else {
                this._panelView?.playExitAnimation();
            }
        });
    }

    disable() {
        if (this._menuOpenId && this._dateMenu) {
            try {
                this._dateMenu.disconnect(this._menuOpenId);
            } catch (_e) {
                // ignore
            }
            this._menuOpenId = 0;
        }

        if (this._panelView) {
            try {
                this._panelView.get_parent()?.remove_child(this._panelView);
                this._panelView.destroy();
            } catch (_e) {
                // ignore
            }
            this._panelView = null;
        }

        if (this._service) {
            this._service.destroy();
            this._service = null;
        }

        if (this._dateMenu) {
            this._dateMenu.box?.remove_style_class_name('lgnp-menu-content');
            this._dateMenu.actor?.remove_style_class_name('lgnp-menu-actor');

            if (this._savedVisibility) {
                for (const [child, wasVisible] of this._savedVisibility.entries()) {
                    try {
                        if (wasVisible) child.show();
                    } catch (_e) {
                        // ignore
                    }
                }
                this._savedVisibility.clear();
                this._savedVisibility = null;
            }
            this._dateMenu = null;
        }
    }
}
