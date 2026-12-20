import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {getOsBranding} from '../services/systemService.js';
import {
    LiquidPanelBackdrop,
    LiquidSurface,
    clamp,
    sharedLiquidLoop,
    springStep,
    wellClassToAccent,
    wrapWithLiquidSurface,
} from './liquidEffects.js';
import {LiquidSliderRow} from './sliders.js';

function assetUri(extensionDir, filename) {
    return extensionDir.get_child('assets').get_child(filename).get_uri();
}

function assetIcon(extensionDir, filename) {
    return Gio.FileIcon.new(extensionDir.get_child('assets').get_child(filename));
}

function cardStyle(extensionDir, cardSvg) {
    const uri = assetUri(extensionDir, cardSvg);
    return `background-image: url("${uri}"); background-size: 100% 100%; background-repeat: no-repeat;`;
}

function circleBtnStyle(extensionDir) {
    const uri = assetUri(extensionDir, 'circle-glass.svg');
    return `background-image: url("${uri}"); background-size: 100% 100%; background-repeat: no-repeat;`;
}

const POWER_PROFILE_META = {
    'power-saver': {
        label: 'Power Saver',
        icon: 'icon-leaf.svg',
        card: 'card-green.svg',
        wellClass: 'lgqs-well-green',
    },
    balanced: {
        label: 'Balanced',
        icon: 'icon-gauge.svg',
        card: 'card-cyan.svg',
        wellClass: 'lgqs-well-cyan',
    },
    performance: {
        label: 'Performance',
        icon: 'icon-flame.svg',
        card: 'card-flame.svg',
        wellClass: 'lgqs-well-flame',
    },
};

/**
 * Reusable pill-shaped Liquid Glass tile matching the target control center.
 */
const GlassTile = GObject.registerClass(
class GlassTile extends St.Widget {
    _init({
        extensionDir,
        iconFile,
        title,
        subtitle = '',
        hasChevron = false,
        chevronFile = 'icon-chevron-right.svg',
        onMainClick,
        onChevronClick,
        isInfoCard = false,
        onLiquidActivity = null,
    }) {
        super._init({
            style_class: isInfoCard ? 'lgqs-card lgqs-info-card' : 'lgqs-card lgqs-toggle-card',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            track_hover: true,
            clip_to_allocation: false,
        });

        this._extensionDir = extensionDir;
        this._currentWellClass = 'lgqs-well-neutral';

        // Full-bleed liquid sheen, flowing caustic wave & ripple layer behind content
        this._liquidSurface = new LiquidSurface({
            accent: 'neutral',
            sheenStrength: 1.0,
            rimStrength: 0.92,
            rippleStrength: 1.0,
        });
        this.add_child(this._liquidSurface);

        // Foreground tile row
        const rowBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgqs-card-inner',
        });
        this.add_child(rowBox);

        // Main clickable body
        const mainBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgqs-tile-body',
        });

        this._icon = new St.Icon({
            gicon: assetIcon(extensionDir, iconFile),
            icon_size: isInfoCard ? 22 : 20,
        });
        this._iconWell = new St.Bin({
            style_class: `lgqs-icon-well ${this._currentWellClass}`,
            child: this._icon,
            y_align: Clutter.ActorAlign.CENTER,
        });
        mainBox.add_child(this._iconWell);

        const textCol = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgqs-tile-text',
        });
        this._titleLabel = new St.Label({
            text: title,
            style_class: isInfoCard ? 'lgqs-info-title' : 'lgqs-tile-title',
        });
        this._subtitleLabel = new St.Label({
            text: subtitle,
            style_class: isInfoCard ? 'lgqs-info-subtitle' : 'lgqs-tile-subtitle',
        });
        this._subtitleLabel.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
        textCol.add_child(this._titleLabel);
        textCol.add_child(this._subtitleLabel);
        mainBox.add_child(textCol);

        this._mainBtn = new St.Button({
            style_class: 'lgqs-tile-main-btn',
            child: mainBox,
            x_expand: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (onMainClick) {
            this._mainBtn.connect('clicked', () => onMainClick());
        }
        rowBox.add_child(this._mainBtn);

        this._chevronBtn = null;
        this._chevronIcon = null;
        if (hasChevron) {
            this._chevronIcon = new St.Icon({
                gicon: assetIcon(extensionDir, chevronFile),
                icon_size: 16,
            });
            this._chevronBtn = new St.Button({
                style_class: 'lgqs-tile-chevron-btn',
                child: this._chevronIcon,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._chevronBtn.connect('clicked', () => {
                if (onChevronClick) onChevronClick();
                else if (onMainClick) onMainClick();
            });
            rowBox.add_child(this._chevronBtn);
        } else {
            // Reserve matching trailing space so non-chevron rows align with chevron rows
            rowBox.add_child(new St.Widget({width: 14, height: 1}));
        }

        const chevronDown = chevronFile.includes('down');
        this._detachLiquid = this._liquidSurface.attachPointer(this, {
            extraMotionActors: [this._mainBtn, this._chevronBtn].filter(Boolean),
            magneticActor: this._iconWell,
            magneticStrength: 2.8,
            buoyancyScale: 1.018,
            pressScale: 0.972,
            liftY: -1.3,
            chevronActor: this._chevronIcon,
            chevronOffsetX: chevronDown ? 0 : 2.5,
            chevronOffsetY: chevronDown ? 2.2 : 0,
            onActivity: onLiquidActivity,
        });

        this.setVisualState({cardSvg: 'card-glass.svg', wellClass: 'lgqs-well-neutral'});
    }

    setTitle(text) {
        this._titleLabel.text = text;
    }

    setSubtitle(text) {
        this._subtitleLabel.text = text || '';
        this._subtitleLabel.visible = Boolean(text);
    }

    setIcon(filename) {
        this._icon.gicon = assetIcon(this._extensionDir, filename);
    }

    setVisualState({cardSvg, wellClass, active = false}) {
        this.set_style(cardStyle(this._extensionDir, cardSvg));
        if (this._currentWellClass !== wellClass) {
            this._iconWell.remove_style_class_name(this._currentWellClass);
            this._currentWellClass = wellClass;
            this._iconWell.add_style_class_name(wellClass);
        }
        this._liquidSurface.setAccent(wellClassToAccent(wellClass));
        if (active) this.add_style_pseudo_class('checked');
        else this.remove_style_pseudo_class('checked');
    }

    resetEffects() {
        this._liquidSurface.resetImmediate();
        this.scale_x = 1;
        this.scale_y = 1;
        this.translation_x = 0;
        this.translation_y = 0;
        this._iconWell.translation_x = 0;
        this._iconWell.translation_y = 0;
        this._iconWell.scale_x = 1;
        this._iconWell.scale_y = 1;
        if (this._chevronIcon) {
            this._chevronIcon.translation_x = 0;
            this._chevronIcon.translation_y = 0;
        }
    }

    destroy() {
        if (this._detachLiquid) {
            this._detachLiquid();
            this._detachLiquid = null;
        }
        super.destroy();
    }
});

/**
 * Full custom Quick Settings panel view matching the Debian 13 Liquid Glass design.
 */
export const LiquidGlassPanelView = GObject.registerClass(
class LiquidGlassPanelView extends St.Widget {
    _init({extensionDir, service, onCloseMenu}) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            reactive: true,
            track_hover: true,
            clip_to_allocation: false,
        });

        this._extensionDir = extensionDir;
        this._service = service;
        this._onCloseMenu = onCloseMenu;
        this._expandedDrawer = null; // 'power' | 'wifi' | 'bluetooth' | 'keyboard' | null
        this._liquidWrappers = [];
        this._tiles = [];
        this._handleTickFn = dt => this._tickHandle(dt);
        this._handleGrab = null;
        this._handleDragging = false;
        this._handleHovered = false;
        this._handleDragX = 0;
        this._handleDragY = 0;
        this._handleOffX = 0;
        this._handleOffY = 0;
        this._handleVelX = 0;
        this._handleVelY = 0;
        this._handleTargetX = 0;
        this._handleTargetY = 0;
        this._handleHoverAmt = 0;
        this._handleHoverVel = 0;
        this._handleDragAmt = 0;
        this._handleDragVel = 0;

        this._onLiquidActivity = (accent, intensity, sx, sy) => {
            this._backdrop?.pulse(accent, intensity, sx, sy);
        };

        // Ambient liquid caustic wake behind the cards
        this._backdrop = new LiquidPanelBackdrop();
        this.add_child(this._backdrop);

        // Main vertical layout container
        this._content = new St.BoxLayout({
            style_class: 'lgqs-root',
            vertical: true,
            x_expand: true,
        });
        this.add_child(this._content);

        this._leaveId = this.connect('leave-event', (_a, event) => {
            const [sx, sy] = event.get_coords();
            const [ok, lx, ly] = this.transform_stage_point(sx, sy);
            if (!ok || lx < 0 || ly < 0 || lx > this.width || ly > this.height) {
                this._backdrop?.fadeOut();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._motionId = this.connect('motion-event', (_a, event) => {
            const [sx, sy] = event.get_coords();
            this._backdrop?.pulse('purple', 0.18, sx, sy);
            return Clutter.EVENT_PROPAGATE;
        });

        this._buildHeader();
        this._buildInfoRow();
        this._buildSliders();
        this._buildToggleGrid();
        this._buildFooterHandle();

        this._renderDrawers();
        this.refreshAll();
    }

    _registerTile(tile) {
        this._tiles.push(tile);
        return tile;
    }

    _makeCircleButton(iconFile, tooltip, onClick, accent = 'neutral') {
        const btn = new St.Button({
            style_class: 'lgqs-circle-btn lgqs-header-btn',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, iconFile),
                icon_size: 18,
            }),
            accessible_name: tooltip,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        btn.set_style(circleBtnStyle(this._extensionDir));
        btn.connect('clicked', () => onClick());
        const wrapped = wrapWithLiquidSurface(btn, {
            accent,
            isCircle: true,
            overlay: true,
            sheenStrength: 0.78,
            rimStrength: 0.92,
            buoyancyScale: 1.08,
            pressScale: 0.92,
            selfMagnetStrength: 2.2,
            onActivity: this._onLiquidActivity,
        });
        this._liquidWrappers.push(wrapped);
        return wrapped;
    }

    _buildHeader() {
        const header = new St.BoxLayout({
            style_class: 'lgqs-header',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Debian logo + OS branding
        const brand = new St.BoxLayout({
            style_class: 'lgqs-brand',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const logo = new St.Icon({
            gicon: assetIcon(this._extensionDir, 'debian-logo.svg'),
            icon_size: 38,
            style_class: 'lgqs-debian-logo',
            y_align: Clutter.ActorAlign.CENTER,
        });
        brand.add_child(logo);

        const osInfo = getOsBranding();
        const brandText = new St.BoxLayout({
            vertical: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgqs-brand-text',
        });
        brandText.add_child(new St.Label({
            text: osInfo.title,
            style_class: 'lgqs-brand-title',
        }));
        brandText.add_child(new St.Label({
            text: osInfo.subtitle,
            style_class: 'lgqs-brand-subtitle',
        }));
        brand.add_child(brandText);
        header.add_child(brand);

        // Action icons cluster
        const actions = new St.BoxLayout({
            style_class: 'lgqs-header-actions',
            vertical: false,
            y_align: Clutter.ActorAlign.CENTER,
        });

        actions.add_child(this._makeCircleButton('icon-grid.svg', 'Applications', () => {
            this._onCloseMenu?.();
            this._service.openApps();
        }, 'blue'));
        actions.add_child(this._makeCircleButton('icon-settings.svg', 'Settings', () => {
            this._onCloseMenu?.();
            this._service.openSettings();
        }, 'cyan'));
        actions.add_child(this._makeCircleButton('icon-lock.svg', 'Lock Screen', () => {
            this._onCloseMenu?.();
            this._service.lockScreen();
        }, 'purple'));
        actions.add_child(this._makeCircleButton('icon-power.svg', 'Power Options', () => {
            this._toggleDrawer('session');
        }, 'flame'));

        // User avatar ring button
        this._avatarChild = new St.Bin({
            style_class: 'lgqs-avatar-img',
            width: 38,
            height: 38,
        });
        this._avatarBtn = new St.Button({
            style_class: 'lgqs-avatar-btn',
            child: this._avatarChild,
            can_focus: true,
            accessible_name: 'User Account',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._avatarBtn.connect('clicked', () => {
            this._onCloseMenu?.();
            this._service.openSettings('system');
        });
        const avatarWrap = wrapWithLiquidSurface(this._avatarBtn, {
            accent: 'purple',
            isCircle: true,
            overlay: true,
            sheenStrength: 0.72,
            rimStrength: 1.0,
            buoyancyScale: 1.08,
            pressScale: 0.93,
            selfMagnetStrength: 2.4,
            onActivity: this._onLiquidActivity,
        });
        this._liquidWrappers.push(avatarWrap);
        actions.add_child(avatarWrap);

        header.add_child(actions);
        this._content.add_child(header);

        this._sessionDrawer = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            visible: false,
        });
        this._content.add_child(this._sessionDrawer);
    }

    _makeGridRow(extraClass = '') {
        return new St.Widget({
            style_class: extraClass ? `lgqs-grid-row ${extraClass}` : 'lgqs-grid-row',
            layout_manager: new Clutter.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                homogeneous: true,
                spacing: 12,
            }),
            x_expand: true,
        });
    }

    _buildInfoRow() {
        const row = this._makeGridRow('lgqs-info-row');

        this._batteryCard = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-battery.svg',
            title: '—%',
            subtitle: 'Battery',
            hasChevron: true,
            isInfoCard: true,
            onMainClick: () => {
                this._onCloseMenu?.();
                this._service.openSettings('power');
            },
            onLiquidActivity: this._onLiquidActivity,
        }));

        this._powerCard = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-leaf.svg',
            title: 'Power Mode',
            subtitle: 'Balanced',
            hasChevron: true,
            chevronFile: 'icon-chevron-down.svg',
            isInfoCard: true,
            onMainClick: () => this._toggleDrawer('power'),
            onChevronClick: () => this._toggleDrawer('power'),
            onLiquidActivity: this._onLiquidActivity,
        }));

        row.add_child(this._batteryCard);
        row.add_child(this._powerCard);
        this._content.add_child(row);

        this._powerDrawer = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            visible: false,
        });
        this._content.add_child(this._powerDrawer);
    }

    _buildSliders() {
        const sliderGroup = new St.BoxLayout({
            style_class: 'lgqs-slider-group',
            vertical: true,
            x_expand: true,
        });

        this._volumeRow = new LiquidSliderRow({
            extensionDir: this._extensionDir,
            kind: 'volume',
            iconFile: 'icon-volume-high.svg',
            actionIconFile: 'icon-sliders.svg',
            actionTooltip: 'Sound Settings',
            onValueChanged: val => this._service.setVolume(val),
            onIconClicked: () => this._service.toggleMute(),
            onActionClicked: () => {
                this._onCloseMenu?.();
                this._service.openSettings('sound');
            },
            onLiquidActivity: this._onLiquidActivity,
        });
        this._volumeRow._actionBtn.set_style(circleBtnStyle(this._extensionDir));
        sliderGroup.add_child(this._volumeRow);

        this._brightnessRow = new LiquidSliderRow({
            extensionDir: this._extensionDir,
            kind: 'brightness',
            iconFile: 'icon-sun.svg',
            actionIconFile: 'icon-monitor.svg',
            actionTooltip: 'Display Settings',
            onValueChanged: val => this._service.setBrightness(val),
            onActionClicked: () => {
                this._onCloseMenu?.();
                this._service.openSettings('display');
            },
            onLiquidActivity: this._onLiquidActivity,
        });
        this._brightnessRow._actionBtn.set_style(circleBtnStyle(this._extensionDir));
        sliderGroup.add_child(this._brightnessRow);

        this._content.add_child(sliderGroup);
    }

    _buildToggleGrid() {
        // Row 1: Wi-Fi & Bluetooth
        const row1 = this._makeGridRow();
        this._wifiTile = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-wifi.svg',
            title: 'Wi-Fi',
            subtitle: 'Off',
            hasChevron: true,
            onMainClick: () => this._service.toggleWifi(),
            onChevronClick: () => {
                if (this._expandedDrawer !== 'wifi') this._service.requestWifiScan();
                this._toggleDrawer('wifi');
            },
            onLiquidActivity: this._onLiquidActivity,
        }));
        this._btTile = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-bluetooth.svg',
            title: 'Bluetooth',
            subtitle: 'Off',
            hasChevron: true,
            onMainClick: () => this._service.toggleBluetooth(),
            onChevronClick: () => this._toggleDrawer('bluetooth'),
            onLiquidActivity: this._onLiquidActivity,
        }));
        row1.add_child(this._wifiTile);
        row1.add_child(this._btTile);
        this._content.add_child(row1);

        this._networkDrawer = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            visible: false,
        });
        this._content.add_child(this._networkDrawer);

        // Row 2: Dark Style & Night Light
        const row2 = this._makeGridRow();
        this._darkTile = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-moon.svg',
            title: 'Dark Style',
            subtitle: 'Off',
            hasChevron: true,
            onMainClick: () => this._service.toggleDarkStyle(),
            onChevronClick: () => {
                this._onCloseMenu?.();
                this._service.openSettings('background');
            },
            onLiquidActivity: this._onLiquidActivity,
        }));
        this._nightTile = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-nightlight.svg',
            title: 'Night Light',
            subtitle: 'Off',
            hasChevron: true,
            onMainClick: () => this._service.toggleNightLight(),
            onChevronClick: () => {
                this._onCloseMenu?.();
                this._service.openSettings('display');
            },
            onLiquidActivity: this._onLiquidActivity,
        }));
        row2.add_child(this._darkTile);
        row2.add_child(this._nightTile);
        this._content.add_child(row2);

        // Row 3: Airplane Mode & Keyboard
        const row3 = this._makeGridRow();
        this._airplaneTile = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-plane.svg',
            title: 'Airplane Mode',
            subtitle: 'Off',
            hasChevron: false,
            onMainClick: () => this._service.toggleAirplane(),
            onLiquidActivity: this._onLiquidActivity,
        }));
        this._keyboardTile = this._registerTile(new GlassTile({
            extensionDir: this._extensionDir,
            iconFile: 'icon-keyboard.svg',
            title: 'Keyboard',
            subtitle: 'English (US)',
            hasChevron: false,
            onMainClick: () => {
                const kb = this._service.getKeyboardState();
                if (kb.sources.length > 1) this._toggleDrawer('keyboard');
                else {
                    this._onCloseMenu?.();
                    this._service.openSettings('keyboard');
                }
            },
            onLiquidActivity: this._onLiquidActivity,
        }));
        row3.add_child(this._airplaneTile);
        row3.add_child(this._keyboardTile);
        this._content.add_child(row3);

        this._keyboardDrawer = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            visible: false,
        });
        this._content.add_child(this._keyboardDrawer);
    }

    _buildFooterHandle() {
        this._handleBar = new St.Widget({
            style_class: 'lgqs-handle-bar',
            width: 82,
            height: 4,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._handleBar.set_pivot_point(0.5, 0.5);

        this._handleZone = new St.Bin({
            style_class: 'lgqs-footer',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            track_hover: true,
            child: this._handleBar,
        });

        this._handleZone.connect('enter-event', (_a, event) => {
            this._handleHovered = true;
            this._handleBar.add_style_pseudo_class('hover');
            const [sx, sy] = event.get_coords();
            this._backdrop?.pulse('purple', 0.35, sx, sy);
            sharedLiquidLoop.start(this._handleTickFn);
            return Clutter.EVENT_PROPAGATE;
        });
        this._handleZone.connect('leave-event', () => {
            if (!this._handleDragging) {
                this._handleHovered = false;
                this._handleBar.remove_style_pseudo_class('hover');
                sharedLiquidLoop.start(this._handleTickFn);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._handleZone.connect('button-press-event', (_a, event) => {
            if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            this._stopHandleDrag(false);
            this._handleDragging = true;
            this._handleBar.add_style_pseudo_class('active');
            const [sx, sy] = event.get_coords();
            this._handleDragX = sx;
            this._handleDragY = sy;
            try {
                this._handleGrab = global.stage.grab(this._handleZone);
            } catch (_e) {
                this._handleGrab = null;
            }
            this._backdrop?.pulse('purple', 0.72, sx, sy);
            sharedLiquidLoop.start(this._handleTickFn);
            return Clutter.EVENT_STOP;
        });
        this._handleZone.connect('motion-event', (_a, event) => {
            if (!this._handleDragging) return Clutter.EVENT_PROPAGATE;
            const [sx, sy] = event.get_coords();
            const dx = sx - this._handleDragX;
            const dy = sy - this._handleDragY;
            // Viscous rubber-band follow
            this._handleTargetX = clamp(dx * 0.28, -28, 28);
            this._handleTargetY = clamp(dy * 0.36, -18, 10);
            this._backdrop?.pulse('purple', 0.75, sx, sy);
            sharedLiquidLoop.start(this._handleTickFn);
            return Clutter.EVENT_STOP;
        });
        this._handleZone.connect('button-release-event', (_a, event) => {
            if (!this._handleDragging || event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            const [, sy] = event.get_coords();
            const dy = sy - this._handleDragY;
            const shouldClose = dy < -20 || Math.abs(dy) < 5;
            this._stopHandleDrag(shouldClose);
            return Clutter.EVENT_STOP;
        });

        this._content.add_child(this._handleZone);
    }

    _stopHandleDrag(closeMenu = false) {
        this._handleDragging = false;
        this._handleTargetX = 0;
        this._handleTargetY = 0;
        this._handleBar?.remove_style_pseudo_class('active');
        if (this._handleGrab) {
            try {
                this._handleGrab.dismiss();
            } catch (_e) {
                // ignore
            }
            this._handleGrab = null;
        }
        sharedLiquidLoop.start(this._handleTickFn);
        if (closeMenu) this._onCloseMenu?.();
    }

    _tickHandle(dt) {
        [this._handleHoverAmt, this._handleHoverVel] = springStep(
            this._handleHoverAmt,
            this._handleHoverVel,
            this._handleHovered || this._handleDragging ? 1 : 0,
            210,
            18,
            dt
        );
        [this._handleDragAmt, this._handleDragVel] = springStep(
            this._handleDragAmt,
            this._handleDragVel,
            this._handleDragging ? 1 : 0,
            250,
            18,
            dt
        );
        [this._handleOffX, this._handleVelX] = springStep(
            this._handleOffX,
            this._handleVelX,
            this._handleTargetX,
            220,
            14,
            dt
        );
        [this._handleOffY, this._handleVelY] = springStep(
            this._handleOffY,
            this._handleVelY,
            this._handleTargetY,
            220,
            14,
            dt
        );

        const stretch = 1 + this._handleHoverAmt * 0.16 + this._handleDragAmt * 0.22 + Math.abs(this._handleOffX) * 0.012;
        const thick = 1 + this._handleHoverAmt * 0.22 + this._handleDragAmt * 0.28 - Math.abs(this._handleOffX) * 0.008;
        this._handleBar.scale_x = clamp(stretch, 0.85, 1.65);
        this._handleBar.scale_y = clamp(thick, 0.78, 1.55);
        this._handleBar.translation_x = this._handleOffX;
        this._handleBar.translation_y = this._handleOffY;

        const settled =
            !this._handleHovered &&
            !this._handleDragging &&
            this._handleHoverAmt < 0.01 &&
            this._handleDragAmt < 0.01 &&
            Math.abs(this._handleOffX) < 0.08 &&
            Math.abs(this._handleOffY) < 0.08;

        if (settled) {
            this._handleHoverAmt = 0;
            this._handleDragAmt = 0;
            this._handleOffX = 0;
            this._handleOffY = 0;
            this._handleBar.scale_x = 1;
            this._handleBar.scale_y = 1;
            this._handleBar.translation_x = 0;
            this._handleBar.translation_y = 0;
        }
        return !settled;
    }

    pauseEffects() {
        this._stopHandleDrag(false);
        this._handleHovered = false;
        this._handleBar?.remove_style_pseudo_class('hover');
        sharedLiquidLoop.stop(this._handleTickFn);
        this._handleHoverAmt = 0;
        this._handleDragAmt = 0;
        this._handleOffX = 0;
        this._handleOffY = 0;
        if (this._handleBar) {
            this._handleBar.scale_x = 1;
            this._handleBar.scale_y = 1;
            this._handleBar.translation_x = 0;
            this._handleBar.translation_y = 0;
        }
        this._backdrop?.resetImmediate();
        this._volumeRow?.resetEffects();
        this._brightnessRow?.resetEffects();
        for (const tile of this._tiles) tile.resetEffects();
        for (const wrap of this._liquidWrappers) wrap._liquidSurface?.resetImmediate();
    }

    destroy() {
        this.pauseEffects();
        for (const key of ['_leaveId', '_motionId']) {
            if (this[key]) {
                try {
                    this.disconnect(this[key]);
                } catch (_e) {
                    // ignore
                }
                this[key] = 0;
            }
        }
        super.destroy();
    }

    _toggleDrawer(name) {
        this._expandedDrawer = this._expandedDrawer === name ? null : name;
        this._renderDrawers();
    }

    collapseDrawers() {
        if (!this._expandedDrawer) return;
        this._expandedDrawer = null;
        this._renderDrawers();
    }

    _makeDrawerRow({label, subtitle = '', active = false, iconFile = null, onClick}) {
        const content = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgqs-drawer-row-inner',
        });
        if (iconFile) {
            content.add_child(new St.Icon({
                gicon: assetIcon(this._extensionDir, iconFile),
                icon_size: 16,
                style_class: 'lgqs-drawer-row-icon',
            }));
        }
        const text = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titleLbl = new St.Label({
            text: label,
            style_class: active ? 'lgqs-drawer-row-title active' : 'lgqs-drawer-row-title',
            x_expand: true,
        });
        titleLbl.clutter_text.ellipsize = 3;
        text.add_child(titleLbl);
        if (subtitle) {
            text.add_child(new St.Label({
                text: subtitle,
                style_class: 'lgqs-drawer-row-meta',
            }));
        }
        content.add_child(text);
        if (active) {
            content.add_child(new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-check.svg'),
                icon_size: 15,
            }));
        }

        const btn = new St.Button({
            style_class: active ? 'lgqs-drawer-row active' : 'lgqs-drawer-row',
            child: content,
            x_expand: true,
            can_focus: true,
        });
        btn.connect('clicked', () => onClick?.());
        return wrapWithLiquidSurface(btn, {
            accent: active ? 'purple' : 'neutral',
            cornerRadius: 14,
            overlay: false,
            sheenStrength: 0.72,
            rimStrength: 0.65,
            buoyancyScale: 1.012,
            pressScale: 0.982,
            liftY: 0,
            selfMagnetStrength: 0,
            xExpand: true,
            onActivity: this._onLiquidActivity,
        });
    }

    _setDrawerOpen(drawer, open) {
        drawer.destroy_all_children();
        if (open) {
            drawer.add_style_class_name('lgqs-drawer');
            drawer.show();
        } else {
            drawer.remove_style_class_name('lgqs-drawer');
            drawer.hide();
        }
    }

    _renderDrawers() {
        const showSession = this._expandedDrawer === 'session';
        const showPower = this._expandedDrawer === 'power';
        const showNetwork = this._expandedDrawer === 'wifi' || this._expandedDrawer === 'bluetooth';
        const showKeyboard = this._expandedDrawer === 'keyboard';

        this._setDrawerOpen(this._sessionDrawer, showSession);
        this._setDrawerOpen(this._powerDrawer, showPower);
        this._setDrawerOpen(this._networkDrawer, showNetwork);
        this._setDrawerOpen(this._keyboardDrawer, showKeyboard);

        if (showSession) {
            const actions = this._service.getSessionActions();
            for (const act of actions) {
                this._sessionDrawer.add_child(this._makeDrawerRow({
                    label: act.label,
                    iconFile: act.icon,
                    onClick: () => {
                        this._expandedDrawer = null;
                        this._renderDrawers();
                        this._onCloseMenu?.();
                        act.run();
                    },
                }));
            }
        } else if (showPower) {
            const state = this._service.getPowerProfileState();
            for (const id of state.profiles) {
                const meta = POWER_PROFILE_META[id] || {
                    label: id,
                    icon: 'icon-gauge.svg',
                };
                this._powerDrawer.add_child(this._makeDrawerRow({
                    label: meta.label,
                    iconFile: meta.icon,
                    active: state.active === id,
                    onClick: () => {
                        this._service.setPowerProfile(id);
                        this._expandedDrawer = null;
                        this._renderDrawers();
                    },
                }));
            }
        } else if (this._expandedDrawer === 'wifi') {
            const wifi = this._service.getWifiState();
            if (!wifi.enabled) {
                this._networkDrawer.add_child(this._makeDrawerRow({
                    label: 'Turn on Wi-Fi',
                    iconFile: 'icon-wifi.svg',
                    onClick: () => this._service.toggleWifi(),
                }));
            } else if (wifi.networks.length === 0) {
                this._networkDrawer.add_child(new St.Label({
                    text: 'Scanning for networks…',
                    style_class: 'lgqs-drawer-empty',
                }));
            } else {
                for (const net of wifi.networks) {
                    this._networkDrawer.add_child(this._makeDrawerRow({
                        label: net.ssid,
                        subtitle: `${net.strength}%`,
                        iconFile: 'icon-wifi.svg',
                        active: net.active,
                        onClick: () => this._service.connectToWifi(net.ap),
                    }));
                }
            }
            this._networkDrawer.add_child(this._makeDrawerRow({
                label: 'All Wi-Fi Settings',
                iconFile: 'icon-settings.svg',
                onClick: () => {
                    this._onCloseMenu?.();
                    this._service.openSettings('wifi');
                },
            }));
        } else if (this._expandedDrawer === 'bluetooth') {
            const bt = this._service.getBluetoothState();
            if (bt.devices.length === 0) {
                this._networkDrawer.add_child(new St.Label({
                    text: bt.enabled ? 'No paired devices' : 'Bluetooth is off',
                    style_class: 'lgqs-drawer-empty',
                }));
            } else {
                for (const dev of bt.devices) {
                    this._networkDrawer.add_child(this._makeDrawerRow({
                        label: dev.name,
                        subtitle: dev.connected ? 'Connected' : 'Paired',
                        iconFile: 'icon-bluetooth.svg',
                        active: dev.connected,
                        onClick: () => this._service.toggleBluetoothDevice(dev),
                    }));
                }
            }
            this._networkDrawer.add_child(this._makeDrawerRow({
                label: 'Bluetooth Settings',
                iconFile: 'icon-settings.svg',
                onClick: () => {
                    this._onCloseMenu?.();
                    this._service.openSettings('bluetooth');
                },
            }));
        } else if (this._expandedDrawer === 'keyboard') {
            const kb = this._service.getKeyboardState();
            for (const source of kb.sources) {
                this._keyboardDrawer.add_child(this._makeDrawerRow({
                    label: source.displayName,
                    iconFile: 'icon-keyboard.svg',
                    active: source.index === kb.currentIndex,
                    onClick: () => {
                        this._service.activateKeyboardSource(source);
                        this._expandedDrawer = null;
                        this._renderDrawers();
                    },
                }));
            }
            this._keyboardDrawer.add_child(this._makeDrawerRow({
                label: 'Keyboard Settings',
                iconFile: 'icon-settings.svg',
                onClick: () => {
                    this._onCloseMenu?.();
                    this._service.openSettings('keyboard');
                },
            }));
        }
    }

    refreshTopic(topic) {
        switch (topic) {
        case 'user':
            this._updateUser();
            break;
        case 'battery':
            this._updateBattery();
            break;
        case 'powerProfile':
            this._updatePowerProfile();
            if (this._expandedDrawer === 'power') this._renderDrawers();
            break;
        case 'volume':
            this._updateVolume();
            break;
        case 'brightness':
            this._updateBrightness();
            break;
        case 'wifi':
            this._updateWifi();
            if (this._expandedDrawer === 'wifi') this._renderDrawers();
            break;
        case 'bluetooth':
            this._updateBluetooth();
            if (this._expandedDrawer === 'bluetooth') this._renderDrawers();
            break;
        case 'darkStyle':
            this._updateDarkStyle();
            break;
        case 'nightLight':
            this._updateNightLight();
            break;
        case 'airplane':
            this._updateAirplane();
            break;
        case 'keyboard':
            this._updateKeyboard();
            if (this._expandedDrawer === 'keyboard') this._renderDrawers();
            break;
        default:
            this.refreshAll();
        }
    }

    refreshAll() {
        this._updateUser();
        this._updateBattery();
        this._updatePowerProfile();
        this._updateVolume();
        this._updateBrightness();
        this._updateWifi();
        this._updateBluetooth();
        this._updateDarkStyle();
        this._updateNightLight();
        this._updateAirplane();
        this._updateKeyboard();
    }

    _updateUser() {
        const avatarPath = this._service.getUserAvatarFile();
        if (avatarPath) {
            const uri = GLib.filename_to_uri(avatarPath, null);
            this._avatarChild.set_style(
                `background-image: url("${uri}"); background-size: cover; background-position: center; border-radius: 99px;`
            );
            this._avatarChild.child = null;
        } else {
            this._avatarChild.set_style('border-radius: 99px;');
        }
    }

    _updateBattery() {
        const bat = this._service.getBatteryState();
        this._batteryCard.setTitle(`${bat.percentage}%`);
        this._batteryCard.setSubtitle(bat.subtitle);
        this._batteryCard.setIcon(bat.charging ? 'icon-battery-charging.svg' : 'icon-battery.svg');
        this._batteryCard.setVisualState({
            cardSvg: bat.percentage <= 20 && !bat.charging ? 'card-amber.svg' : 'card-green.svg',
            wellClass: bat.percentage <= 20 && !bat.charging ? 'lgqs-well-amber' : 'lgqs-well-green',
            active: true,
        });
    }

    _updatePowerProfile() {
        const state = this._service.getPowerProfileState();
        const meta = POWER_PROFILE_META[state.active] || POWER_PROFILE_META.balanced;
        this._powerCard.setSubtitle(state.available ? meta.label : 'Unavailable');
        this._powerCard.setIcon(meta.icon);
        this._powerCard.setVisualState({
            cardSvg: meta.card,
            wellClass: meta.wellClass,
            active: true,
        });
    }

    _updateVolume() {
        const vol = this._service.getVolumeState();
        this._volumeRow.setAvailable(vol.available);
        this._volumeRow.setValue(vol.muted ? 0 : vol.value);
        if (vol.muted || vol.value <= 0.001) {
            this._volumeRow.setIcon('icon-volume-mute.svg');
        } else if (vol.value < 0.5) {
            this._volumeRow.setIcon('icon-volume-med.svg');
        } else {
            this._volumeRow.setIcon('icon-volume-high.svg');
        }
    }

    _updateBrightness() {
        const br = this._service.getBrightnessState();
        this._brightnessRow.setAvailable(br.available);
        this._brightnessRow.setValue(br.value);
    }

    _updateWifi() {
        const wifi = this._service.getWifiState();
        this._wifiTile.setSubtitle(wifi.ssid);
        this._wifiTile.setVisualState({
            cardSvg: wifi.enabled ? 'card-blue.svg' : 'card-glass.svg',
            wellClass: wifi.enabled ? 'lgqs-well-blue' : 'lgqs-well-neutral',
            active: wifi.enabled,
        });
    }

    _updateBluetooth() {
        const bt = this._service.getBluetoothState();
        this._btTile.setSubtitle(bt.subtitle);
        this._btTile.setVisualState({
            cardSvg: bt.enabled ? 'card-blue.svg' : 'card-glass.svg',
            wellClass: bt.enabled ? 'lgqs-well-blue' : 'lgqs-well-neutral',
            active: bt.enabled,
        });
    }

    _updateDarkStyle() {
        const dark = this._service.getDarkStyleState();
        this._darkTile.setSubtitle(dark.enabled ? 'Enabled' : 'Off');
        this._darkTile.setVisualState({
            cardSvg: dark.enabled ? 'card-purple.svg' : 'card-glass.svg',
            wellClass: dark.enabled ? 'lgqs-well-purple' : 'lgqs-well-neutral',
            active: dark.enabled,
        });
    }

    _updateNightLight() {
        const nl = this._service.getNightLightState();
        this._nightTile.setSubtitle(nl.enabled ? 'On' : 'Off');
        this._nightTile.setVisualState({
            cardSvg: nl.enabled ? 'card-amber.svg' : 'card-glass.svg',
            wellClass: nl.enabled ? 'lgqs-well-amber' : 'lgqs-well-neutral',
            active: nl.enabled,
        });
    }

    _updateAirplane() {
        const air = this._service.getAirplaneState();
        this._airplaneTile.setSubtitle(air.enabled ? 'On' : 'Off');
        this._airplaneTile.setVisualState({
            cardSvg: air.enabled ? 'card-purple.svg' : 'card-glass.svg',
            wellClass: air.enabled ? 'lgqs-well-purple' : 'lgqs-well-neutral',
            active: air.enabled,
        });
    }

    _updateKeyboard() {
        const kb = this._service.getKeyboardState();
        this._keyboardTile.setSubtitle(kb.label);
        this._keyboardTile.setVisualState({
            cardSvg: 'card-glass.svg',
            wellClass: 'lgqs-well-neutral',
            active: false,
        });
    }
});
