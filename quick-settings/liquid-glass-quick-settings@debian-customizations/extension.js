import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {SystemService} from './services/systemService.js';
import {LiquidGlassPanelView} from './ui/panelView.js';

/**
 * Custom Liquid Glass Quick Settings layout for Debian 13 GNOME Shell 48.
 * Preserves the native QuickSettingsMenu container so an existing Liquid Glass
 * blur extension continues to render frosted refraction underneath.
 */
export default class LiquidGlassQuickSettingsExtension extends Extension {
    enable() {
        this._qsMenu = Main.panel.statusArea.quickSettings?.menu;
        if (!this._qsMenu?.box) {
            console.warn('[LGQS] Native Quick Settings menu not found.');
            return;
        }

        this._savedVisibility = new Map();
        for (const child of this._qsMenu.box.get_children()) {
            this._savedVisibility.set(child, child.visible);
            child.hide();
        }

        this._qsMenu.box.add_style_class_name('lgqs-menu-content');
        this._qsMenu.actor?.add_style_class_name('lgqs-menu-actor');

        this._service = new SystemService(topic => {
            this._panelView?.refreshTopic(topic);
        });

        this._panelView = new LiquidGlassPanelView({
            extensionDir: this.dir,
            service: this._service,
            onCloseMenu: () => this._qsMenu?.close(true),
        });
        this._qsMenu.box.add_child(this._panelView);

        this._menuOpenId = this._qsMenu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._panelView?.refreshAll();
            } else {
                this._panelView?.pauseEffects();
                this._panelView?.collapseDrawers();
            }
        });
    }

    disable() {
        if (this._menuOpenId && this._qsMenu) {
            try {
                this._qsMenu.disconnect(this._menuOpenId);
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

        if (this._qsMenu) {
            this._qsMenu.box?.remove_style_class_name('lgqs-menu-content');
            this._qsMenu.actor?.remove_style_class_name('lgqs-menu-actor');

            if (this._savedVisibility) {
                for (const [child, wasVisible] of this._savedVisibility.entries()) {
                    try {
                        if (wasVisible) child.show();
                    } catch (_e) {
                        // child may have been destroyed by shell shutdown
                    }
                }
                this._savedVisibility.clear();
                this._savedVisibility = null;
            }
            this._qsMenu = null;
        }
    }
}
