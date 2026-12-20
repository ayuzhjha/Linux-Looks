import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CORNER_SIZE = 210;
const TRAIL_POOL_SIZE = 6;

function assetUri(extensionDir, filename) {
    return extensionDir.get_child('assets').get_child(filename).get_uri();
}

function assetIcon(extensionDir, filename) {
    return Gio.FileIcon.new(extensionDir.get_child('assets').get_child(filename));
}

/**
 * GPU-friendly, non-reactive screen overlay for:
 * - Four animated cyan/violet screen-corner liquid-glass glow arcs
 * - Small active mode status pill with hand-tracking indicator
 * - Transient gesture recognition feedback card (icon + label)
 * - Optional fading cursor tracking trail
 *
 * Uses event-driven Clutter.ease transitions with zero idle rendering loops.
 */
export class GestureOverlay {
    constructor(extensionDir, settings) {
        this._extensionDir = extensionDir;
        this._settings = settings;
        this._corners = [];
        this._trailDots = [];
        this._trailIdx = 0;
        this._lastTrailTime = 0;
        this._feedbackTimerId = 0;
        this._glowVisible = false;
        this._currentMode = 'IDLE';

        this._buildCorners();
        this._buildStatusPill();
        this._buildFeedbackCard();
        this._buildTrailPool();
        this._relayout();

        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
            this._relayout();
        });
    }

    _getAnimMs() {
        return Math.max(80, Math.min(700, this._settings.get_int('animation-duration-ms') || 240));
    }

    _getGlowOpacity() {
        const intensity = Math.max(0, Math.min(1, this._settings.get_double('glow-intensity')));
        return Math.round(intensity * 255);
    }

    _buildCorners() {
        const defs = [
            {name: 'tl', file: 'corner-tl.svg'},
            {name: 'tr', file: 'corner-tr.svg'},
            {name: 'bl', file: 'corner-bl.svg'},
            {name: 'br', file: 'corner-br.svg'},
        ];
        for (const def of defs) {
            const actor = new St.Widget({
                style_class: `hgc-corner hgc-corner-${def.name}`,
                width: CORNER_SIZE,
                height: CORNER_SIZE,
                reactive: false,
                visible: false,
                opacity: 0,
            });
            actor.set_style(
                `background-image: url("${assetUri(this._extensionDir, def.file)}"); background-size: 100% 100%; background-repeat: no-repeat;`
            );
            Main.layoutManager.uiGroup.add_child(actor);
            this._corners.push({name: def.name, actor});
        }
    }

    _buildStatusPill() {
        this._statusDot = new St.Widget({
            style_class: 'hgc-status-dot',
            width: 9,
            height: 9,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusLabel = new St.Label({
            text: 'Tracking',
            style_class: 'hgc-status-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusPill = new St.BoxLayout({
            style_class: 'hgc-status-pill',
            vertical: false,
            reactive: false,
            visible: false,
            opacity: 0,
        });
        this._statusPill.add_child(this._statusDot);
        this._statusPill.add_child(this._statusLabel);
        Main.layoutManager.uiGroup.add_child(this._statusPill);
    }

    _buildFeedbackCard() {
        this._fbIcon = new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-hand.svg'),
            icon_size: 22,
            style_class: 'hgc-fb-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fbLabel = new St.Label({
            text: '',
            style_class: 'hgc-fb-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fbCard = new St.BoxLayout({
            style_class: 'hgc-feedback-card',
            vertical: false,
            reactive: false,
            visible: false,
            opacity: 0,
        });
        this._fbCard.add_child(this._fbIcon);
        this._fbCard.add_child(this._fbLabel);
        Main.layoutManager.uiGroup.add_child(this._fbCard);
    }

    _buildTrailPool() {
        for (let i = 0; i < TRAIL_POOL_SIZE; i++) {
            const dot = new St.Widget({
                style_class: 'hgc-trail-dot',
                width: 14,
                height: 14,
                reactive: false,
                visible: false,
                opacity: 0,
            });
            Main.layoutManager.uiGroup.add_child(dot);
            this._trailDots.push(dot);
        }
    }

    _relayout() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m) return;

        for (const {name, actor} of this._corners) {
            if (name === 'tl') actor.set_position(m.x, m.y);
            else if (name === 'tr') actor.set_position(m.x + m.width - CORNER_SIZE, m.y);
            else if (name === 'bl') actor.set_position(m.x, m.y + m.height - CORNER_SIZE);
            else if (name === 'br') actor.set_position(m.x + m.width - CORNER_SIZE, m.y + m.height - CORNER_SIZE);
        }

        const pillW = Math.max(110, this._statusPill.width || 120);
        this._statusPill.set_position(
            Math.round(m.x + (m.width - pillW) / 2),
            m.y + 44
        );

        const fbW = Math.max(150, this._fbCard.width || 170);
        this._fbCard.set_position(
            Math.round(m.x + (m.width - fbW) / 2),
            m.y + m.height - 118
        );
    }

    setHandPresence(present, mode = 'IDLE') {
        const modeChanged = mode !== this._currentMode;
        this._currentMode = mode;
        const duration = this._getAnimMs();
        const targetOpacity = this._getGlowOpacity();

        if (present && targetOpacity > 0) {
            if (!this._glowVisible) {
                this._glowVisible = true;
                for (const {actor} of this._corners) {
                    actor.remove_all_transitions();
                    actor.show();
                    actor.ease({
                        opacity: targetOpacity,
                        duration,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                }
            } else {
                for (const {actor} of this._corners) {
                    if (actor.opacity !== targetOpacity) {
                        actor.ease({
                            opacity: targetOpacity,
                            duration: 120,
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        });
                    }
                }
            }

            if (this._settings.get_boolean('show-status-pill')) {
                const modeText = {
                    IDLE: 'Hand Detected',
                    CURSOR: 'Cursor',
                    DRAG: 'Drag',
                    SCROLL: 'Scroll',
                    ZOOM: 'Zoom',
                    SYSTEM: 'System Control',
                    DESKTOP_NAV: 'Desktop Cube',
                    TWO_HAND: 'Two-Hand Scale',
                }[mode] || mode;
                this._statusLabel.text = modeText;
                this._statusPill.show();
                this._relayout();
                if (modeChanged || this._statusPill.opacity === 0) {
                    this._statusPill.remove_all_transitions();
                    this._statusPill.ease({
                        opacity: 255,
                        duration: Math.min(duration, 200),
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                }
            } else {
                this._statusPill.hide();
            }
        } else {
            this.hideAll(duration);
        }
    }

    showFeedback(label, iconFile = 'icon-hand.svg') {
        if (!label) return;
        this._fbIcon.gicon = assetIcon(this._extensionDir, iconFile);
        this._fbLabel.text = label;
        this._fbCard.show();
        this._relayout();

        this._fbCard.remove_all_transitions();
        this._fbCard.translation_y = 8;
        this._fbCard.ease({
            opacity: 255,
            translation_y: 0,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });

        if (this._feedbackTimerId) {
            GLib.Source.remove(this._feedbackTimerId);
            this._feedbackTimerId = 0;
        }
        this._feedbackTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1050, () => {
            this._feedbackTimerId = 0;
            this._fbCard.ease({
                opacity: 0,
                translation_y: 8,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._fbCard?.hide(),
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    addTrailPoint(x, y) {
        if (!this._settings.get_boolean('show-cursor-trail')) return;
        const now = GLib.get_monotonic_time();
        if (now - this._lastTrailTime < 28000) return; // cap at ~35Hz for low overhead
        this._lastTrailTime = now;

        const dot = this._trailDots[this._trailIdx];
        this._trailIdx = (this._trailIdx + 1) % TRAIL_POOL_SIZE;
        dot.remove_all_transitions();
        dot.set_position(Math.round(x - 7), Math.round(y - 7));
        dot.opacity = 185;
        dot.show();
        dot.ease({
            opacity: 0,
            duration: 260,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => dot.hide(),
        });
    }

    hideAll(duration = null) {
        const ms = duration ?? this._getAnimMs();
        this._glowVisible = false;
        for (const {actor} of this._corners) {
            actor.remove_all_transitions();
            if (actor.visible) {
                actor.ease({
                    opacity: 0,
                    duration: ms,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => actor.hide(),
                });
            }
        }
        this._statusPill.remove_all_transitions();
        if (this._statusPill.visible) {
            this._statusPill.ease({
                opacity: 0,
                duration: ms,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._statusPill.hide(),
            });
        }
    }

    destroy() {
        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = 0;
        }
        if (this._feedbackTimerId) {
            GLib.Source.remove(this._feedbackTimerId);
            this._feedbackTimerId = 0;
        }
        for (const {actor} of this._corners) {
            actor.get_parent()?.remove_child(actor);
            actor.destroy();
        }
        this._corners = [];

        for (const dot of this._trailDots) {
            dot.get_parent()?.remove_child(dot);
            dot.destroy();
        }
        this._trailDots = [];

        this._statusPill?.get_parent()?.remove_child(this._statusPill);
        this._statusPill?.destroy();
        this._statusPill = null;

        this._fbCard?.get_parent()?.remove_child(this._fbCard);
        this._fbCard?.destroy();
        this._fbCard = null;
    }
}
