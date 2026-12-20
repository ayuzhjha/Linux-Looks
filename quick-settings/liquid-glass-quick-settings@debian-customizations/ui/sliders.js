import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {
    ACCENT_PALETTES,
    LiquidSurface,
    clamp,
    lerp,
    pillPath,
    sharedLiquidLoop,
    springStep,
    wrapWithLiquidSurface,
} from './liquidEffects.js';

const TRACK_HEIGHT = 24;
const THUMB_SIZE = 28;
const SCROLL_STEP = 0.05;

function loadIcon(extensionDir, filename) {
    const file = extensionDir.get_child('assets').get_child(filename);
    return Gio.FileIcon.new(file);
}

/**
 * Thick Liquid Glass pill slider with SVG gradient fill (waveform / dune),
 * live Cairo fluid-flow meniscus, velocity-reactive wave ribbons, viscous
 * pearl thumb squash/stretch, edge overscroll rubber-band, and click/drag/scroll.
 */
export const LiquidSliderRow = GObject.registerClass(
class LiquidSliderRow extends St.BoxLayout {
    _init({
        extensionDir,
        kind,
        iconFile,
        actionIconFile,
        actionTooltip,
        onValueChanged,
        onIconClicked,
        onActionClicked,
        onLiquidActivity = null,
    }) {
        super._init({
            style_class: 'lgqs-slider-row',
            vertical: false,
            x_expand: true,
        });

        this._extensionDir = extensionDir;
        this._kind = kind; // 'volume' | 'brightness'
        this._onValueChanged = onValueChanged;
        this._onLiquidActivity = onLiquidActivity;
        this._value = 0.5;
        this._displayValue = 0.5;
        this._displayVel = 0;
        this._dragging = false;
        this._hovered = false;
        this._grab = null;
        this._trackWidth = 280;
        this._available = true;
        this._destroyed = false;

        // Fluid simulation state
        this._phase = kind === 'volume' ? 0.0 : 2.1;
        this._hoverAmt = 0;
        this._hoverVel = 0;
        this._dragAmt = 0;
        this._dragVel = 0;
        this._slosh = 0;
        this._sloshVel = 0;
        this._energy = 0;
        this._overscroll = 0;
        this._overscrollVel = 0;
        this._targetOverscroll = 0;
        this._lastStageX = null;
        this._lastRippleTime = 0;
        this._pointerXNorm = 0.5;
        this._droplets = [];
        this._wakeRipples = [];

        this._initDroplets();
        this._tickFn = dt => this._tickLiquid(dt);

        // Glass capsule containing caustic sheen + icon + thick track
        this._capsuleShell = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: false,
        });
        this._capsuleShell.set_pivot_point(0.5, 0.5);
        this.add_child(this._capsuleShell);

        this._capsule = new St.BoxLayout({
            style_class: 'lgqs-slider-capsule',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._capsuleShell.add_child(this._capsule);

        this._capsuleSheen = new LiquidSurface({
            accent: kind === 'volume' ? 'volume' : 'brightness',
            sheenStrength: 0.62,
            rimStrength: 0.9,
            rippleStrength: 0.7,
        });
        this._capsuleShell.add_child(this._capsuleSheen);

        // Leading icon button (mute toggle for volume)
        this._icon = new St.Icon({
            gicon: loadIcon(extensionDir, iconFile),
            icon_size: 20,
            style_class: 'lgqs-slider-icon',
        });
        this._iconBtn = new St.Button({
            style_class: 'lgqs-slider-icon-btn',
            child: this._icon,
            reactive: Boolean(onIconClicked),
            can_focus: Boolean(onIconClicked),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._iconBtn.set_pivot_point(0.5, 0.5);
        if (onIconClicked) {
            this._iconBtn.connect('clicked', () => {
                this._pulseEnergy(0.7);
                this._spawnWakeRipple(0.08, 0.85);
                onIconClicked();
            });
        }
        this._capsule.add_child(this._iconBtn);

        // Interactive overlay container hosting track + live fluid canvas + floating pearl thumb
        this._trackArea = new St.Widget({
            style_class: 'lgqs-slider-track-area',
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            height: THUMB_SIZE + 6,
            reactive: true,
            track_hover: true,
        });
        this._capsule.add_child(this._trackArea);

        // Recessed glass track background
        this._trackBg = new St.Widget({
            style_class: `lgqs-slider-track lgqs-slider-track-${kind}`,
            height: TRACK_HEIGHT,
            y: Math.round((THUMB_SIZE + 6 - TRACK_HEIGHT) / 2),
            clip_to_allocation: true,
        });
        this._trackArea.add_child(this._trackBg);

        // Full-gradient artwork revealed smoothly by trackFill width
        const fillFile = kind === 'volume' ? 'volume-wave.svg' : 'brightness-dune.svg';
        this._fillClip = new St.Widget({
            style_class: `lgqs-slider-fill lgqs-slider-fill-${kind}`,
            height: TRACK_HEIGHT,
            width: 1,
            clip_to_allocation: true,
        });
        this._fillArt = new St.Widget({
            style_class: `lgqs-slider-fill-art lgqs-slider-fill-art-${kind}`,
            height: TRACK_HEIGHT,
            width: this._trackWidth,
        });
        const fillPath = extensionDir.get_child('assets').get_child(fillFile).get_uri();
        this._fillArt.set_style(
            `background-image: url("${fillPath}"); background-size: 100% 100%; background-repeat: no-repeat;`
        );
        this._fillClip.add_child(this._fillArt);
        this._trackBg.add_child(this._fillClip);

        // Live Cairo fluid flow layer (waves, meniscus crest, bubbles, wake trail)
        this._fluidCanvas = new St.DrawingArea({
            style_class: `lgqs-slider-fluid-canvas lgqs-slider-fluid-${kind}`,
            height: TRACK_HEIGHT,
            width: this._trackWidth,
            reactive: false,
        });
        this._fluidRepaintId = this._fluidCanvas.connect('repaint', area => this._drawFluid(area));
        this._trackBg.add_child(this._fluidCanvas);

        // Floating circular pearl thumb
        const thumbFile = kind === 'volume' ? 'thumb-volume.svg' : 'thumb-brightness.svg';
        const thumbPath = extensionDir.get_child('assets').get_child(thumbFile).get_uri();
        this._thumb = new St.Widget({
            style_class: `lgqs-slider-thumb lgqs-slider-thumb-${kind}`,
            width: THUMB_SIZE,
            height: THUMB_SIZE,
            y: 3,
        });
        this._thumb.set_pivot_point(0.5, 0.5);
        this._thumb.set_style(
            `background-image: url("${thumbPath}"); background-size: 100% 100%; background-repeat: no-repeat;`
        );
        this._trackArea.add_child(this._thumb);

        // Side circular glass action button (Sound / Display settings)
        this._actionBtn = new St.Button({
            style_class: 'lgqs-circle-btn lgqs-slider-action-btn',
            child: new St.Icon({
                gicon: loadIcon(extensionDir, actionIconFile),
                icon_size: 19,
            }),
            accessible_name: actionTooltip || '',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (onActionClicked) {
            this._actionBtn.connect('clicked', () => onActionClicked());
        }
        this._actionWrap = wrapWithLiquidSurface(this._actionBtn, {
            accent: kind === 'volume' ? 'volume' : 'brightness',
            isCircle: true,
            overlay: true,
            sheenStrength: 0.78,
            rimStrength: 0.92,
            buoyancyScale: 1.07,
            pressScale: 0.92,
            selfMagnetStrength: 2.2,
            onActivity: onLiquidActivity,
        });
        this.add_child(this._actionWrap);

        // Wire geometry & pointer events
        this._allocId = this._trackArea.connect('notify::allocation', () => {
            this._syncGeometry();
        });
        this._capsuleEnterId = this._capsule.connect('enter-event', (_a, event) => {
            if (!this._available) return Clutter.EVENT_PROPAGATE;
            const [sx, sy] = event.get_coords();
            this._setHovered(true, sx, sy);
            return Clutter.EVENT_PROPAGATE;
        });
        this._capsuleLeaveId = this._capsule.connect('leave-event', (_a, event) => {
            const [sx, sy] = event.get_coords();
            if (!this._dragging && !this._isStageInsideCapsule(sx, sy)) {
                this._setHovered(false, sx, sy);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._capsuleMotionId = this._capsule.connect('motion-event', (_a, event) => {
            if (!this._available) return Clutter.EVENT_PROPAGATE;
            const [sx, sy] = event.get_coords();
            this._capsuleSheen.setPointerStage(sx, sy);
            if (!this._hovered) this._setHovered(true, sx, sy);
            this._pointerXNorm = this._valueFromStageX(sx, false);
            this._onLiquidActivity?.(this._kind, this._dragging ? 0.85 : 0.28, sx, sy);
            return Clutter.EVENT_PROPAGATE;
        });
        this._enterId = this._trackArea.connect('enter-event', (_a, event) => {
            if (!this._available) return Clutter.EVENT_PROPAGATE;
            const [sx, sy] = event.get_coords();
            this._setHovered(true, sx, sy);
            return Clutter.EVENT_PROPAGATE;
        });
        this._leaveId = this._trackArea.connect('leave-event', (_a, event) => {
            const [sx, sy] = event.get_coords();
            if (!this._dragging && !this._isStageInsideCapsule(sx, sy)) {
                this._setHovered(false, sx, sy);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._pressId = this._trackArea.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            this._startDrag(event);
            return Clutter.EVENT_STOP;
        });
        this._motionId = this._trackArea.connect('motion-event', (_actor, event) => {
            const [mx, my] = event.get_coords();
            this._capsuleSheen.setPointerStage(mx, my);
            if (!this._dragging) {
                this._pointerXNorm = this._valueFromStageX(mx, false);
                this._onLiquidActivity?.(this._kind, 0.26, mx, my);
                return Clutter.EVENT_PROPAGATE;
            }
            this._handleDragMove(mx, my);
            return Clutter.EVENT_STOP;
        });
        this._releaseId = this._trackArea.connect('button-release-event', (_actor, event) => {
            if (!this._dragging || event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            const [rx, ry] = event.get_coords();
            this._handleDragMove(rx, ry);
            this._stopDrag();
            return Clutter.EVENT_STOP;
        });
        this._touchId = this._trackArea.connect('touch-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN) {
                this._startDrag(event);
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_UPDATE && this._dragging) {
                const [tx, ty] = event.get_coords();
                this._handleDragMove(tx, ty);
                return Clutter.EVENT_STOP;
            }
            if ((type === Clutter.EventType.TOUCH_END || type === Clutter.EventType.TOUCH_CANCEL) && this._dragging) {
                this._stopDrag();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._scrollId = this._trackArea.connect('scroll-event', (_actor, event) => {
            const dir = event.get_scroll_direction();
            let delta = 0;
            if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.RIGHT) {
                delta = SCROLL_STEP;
            } else if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.LEFT) {
                delta = -SCROLL_STEP;
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            const next = clamp(this._value + delta, 0, 1);
            this._injectImpulse(delta > 0 ? 1 : -1, next);
            this.setValue(next, false);
            this._onValueChanged?.(next);
            const [sx, sy] = event.get_coords();
            this._onLiquidActivity?.(this._kind, 0.55, sx, sy);
            return Clutter.EVENT_STOP;
        });

        this._syncGeometry();
    }

    _initDroplets() {
        this._droplets = [];
        for (let i = 0; i < 10; i++) {
            this._droplets.push({
                x: Math.random(),
                y: 0.22 + Math.random() * 0.56,
                r: 1.4 + Math.random() * 2.5,
                speed: 0.04 + Math.random() * 0.08,
                phase: Math.random() * Math.PI * 2,
                alpha: 0.18 + Math.random() * 0.30,
            });
        }
    }

    _isStageInsideCapsule(stageX, stageY) {
        const [ok, lx, ly] = this._capsule.transform_stage_point(stageX, stageY);
        if (!ok) return false;
        return lx >= 0 && ly >= 0 && lx <= this._capsule.width && ly <= this._capsule.height;
    }

    _setHovered(hovered, sx = null, sy = null) {
        this._hovered = hovered;
        this._capsuleSheen.setHovered(hovered, sx, sy);
        if (hovered) {
            this._capsule.add_style_pseudo_class('hover');
            this._thumb.add_style_pseudo_class('hover');
        } else {
            this._capsule.remove_style_pseudo_class('hover');
            this._thumb.remove_style_pseudo_class('hover');
        }
        this._ensureLiquidLoop();
    }

    _pulseEnergy(amount) {
        this._energy = Math.max(this._energy, clamp(amount, 0, 1.35));
        this._ensureLiquidLoop();
    }

    _spawnWakeRipple(normX, strength = 0.8) {
        this._wakeRipples.push({
            x: clamp(normX, 0, 1),
            age: 0,
            duration: 0.52,
            strength: clamp(strength, 0.2, 1.2),
        });
        if (this._wakeRipples.length > 5) this._wakeRipples.shift();
        this._ensureLiquidLoop();
    }

    _injectImpulse(direction, targetVal) {
        // Sloshing kick for scroll or sudden jump
        this._sloshVel += direction * 7.8;
        this._displayVel += direction * 0.85;
        this._pulseEnergy(0.82);
        this._spawnWakeRipple(targetVal, 0.72);
        if ((targetVal >= 1 && direction > 0) || (targetVal <= 0 && direction < 0)) {
            this._overscrollVel += direction * 42;
        }
    }

    _ensureLiquidLoop() {
        if (this._destroyed) return;
        sharedLiquidLoop.start(this._tickFn);
    }

    resetEffects() {
        this._stopDrag();
        this._hovered = false;
        this._hoverAmt = 0;
        this._hoverVel = 0;
        this._dragAmt = 0;
        this._dragVel = 0;
        this._slosh = 0;
        this._sloshVel = 0;
        this._energy = 0;
        this._overscroll = 0;
        this._overscrollVel = 0;
        this._targetOverscroll = 0;
        this._wakeRipples = [];
        this._displayValue = this._value;
        this._displayVel = 0;
        this._capsuleShell.translation_x = 0;
        this._capsuleShell.scale_x = 1;
        this._capsuleShell.scale_y = 1;
        this._thumb.scale_x = 1;
        this._thumb.scale_y = 1;
        this._thumb.rotation_angle_z = 0;
        this._iconBtn.scale_x = 1;
        this._iconBtn.scale_y = 1;
        this._capsule.remove_style_pseudo_class('hover');
        this._capsule.remove_style_pseudo_class('active');
        this._thumb.remove_style_pseudo_class('hover');
        this._thumb.remove_style_pseudo_class('active');
        this._capsuleSheen.resetImmediate();
        this._actionWrap._liquidSurface?.resetImmediate();
        sharedLiquidLoop.stop(this._tickFn);
        this._updateFillAndThumb();
        if (!this._destroyed && this._fluidCanvas.visible) {
            this._fluidCanvas.queue_repaint();
        }
    }

    setIcon(iconFile) {
        this._icon.gicon = loadIcon(this._extensionDir, iconFile);
    }

    setValue(value, ignoreIfDragging = true) {
        if (ignoreIfDragging && this._dragging) return;
        const next = clamp(Number(value) || 0, 0, 1);
        const delta = next - this._value;
        this._value = next;
        if (this._dragging) {
            this._displayValue = next;
        } else if (Math.abs(delta) > 0.002) {
            this._sloshVel += clamp(delta * 18, -8, 8);
            this._pulseEnergy(clamp(Math.abs(delta) * 2.2, 0.25, 0.85));
            this._ensureLiquidLoop();
        }
        this._updateFillAndThumb();
    }

    setAvailable(available) {
        this._available = available;
        this.reactive = available;
        this._trackArea.reactive = available;
        this.opacity = available ? 255 : 130;
        if (!available) this.resetEffects();
    }

    _syncGeometry() {
        const w = Math.round(this._trackArea.width);
        if (w < 40) return;
        this._trackWidth = w;
        this._trackBg.width = w;
        this._fillArt.width = w;
        this._fluidCanvas.width = w;
        this._updateFillAndThumb();
    }

    _updateFillAndThumb() {
        const w = Math.max(THUMB_SIZE, this._trackWidth);
        const usable = Math.max(1, w - THUMB_SIZE);
        const v = clamp(this._displayValue, 0, 1);
        const thumbX = Math.round(usable * v);
        // Extend fill slightly underneath the center of the pearl thumb
        const fillW = Math.max(12, Math.min(w, thumbX + Math.round(THUMB_SIZE * 0.58)));
        this._fillClip.width = fillW;
        this._thumb.x = thumbX;
    }

    _valueFromStageX(stageX, clamped = true) {
        const [trackX] = this._trackArea.get_transformed_position();
        const usable = Math.max(1, this._trackWidth - THUMB_SIZE);
        const rel = stageX - trackX - THUMB_SIZE / 2;
        const raw = rel / usable;
        return clamped ? clamp(raw, 0, 1) : raw;
    }

    _handleDragMove(stageX, stageY) {
        const raw = this._valueFromStageX(stageX, false);
        const clamped = clamp(raw, 0, 1);
        const prev = this._value;
        const dv = clamped - prev;

        // Viscous rubber-band overscroll past 0% or 100%
        if (raw < 0) {
            this._targetOverscroll = -clamp(Math.sqrt(-raw) * 10, 0, 6.5);
        } else if (raw > 1) {
            this._targetOverscroll = clamp(Math.sqrt(raw - 1) * 10, 0, 6.5);
        } else {
            this._targetOverscroll = 0;
        }

        // Sloshing impulse proportional to drag speed
        const speed = clamp(dv * 42, -9, 9);
        this._sloshVel += speed * 1.4;
        this._displayVel = lerp(this._displayVel, clamp(dv * 26, -3.5, 3.5), 0.55);

        const energyBump = clamp(Math.abs(dv) * 12, 0.2, 1.25);
        this._pulseEnergy(Math.max(0.45, energyBump));

        const now = Date.now();
        if (Math.abs(dv) > 0.032 && now - this._lastRippleTime > 85) {
            this._lastRippleTime = now;
            this._spawnWakeRipple(clamped, clamp(Math.abs(dv) * 9, 0.45, 1.0));
        }

        this._value = clamped;
        this._displayValue = clamped;
        this._updateFillAndThumb();

        if (Math.abs(dv) > 0.0001) {
            this._onValueChanged?.(clamped);
        }
        this._onLiquidActivity?.(this._kind, clamp(0.65 + Math.abs(dv) * 6, 0.65, 1.0), stageX, stageY);
        this._lastStageX = stageX;
    }

    _tickLiquid(dt) {
        if (this._destroyed) return false;

        // Smooth display value catch-up when not dragging
        if (!this._dragging) {
            [this._displayValue, this._displayVel] = springStep(
                this._displayValue,
                this._displayVel,
                this._value,
                210,
                18,
                dt
            );
            this._displayValue = clamp(this._displayValue, 0, 1);
        }

        // Hover & drag springs
        [this._hoverAmt, this._hoverVel] = springStep(
            this._hoverAmt,
            this._hoverVel,
            this._hovered || this._dragging ? 1 : 0,
            190,
            18,
            dt
        );
        this._hoverAmt = clamp(this._hoverAmt, 0, 1.2);

        [this._dragAmt, this._dragVel] = springStep(
            this._dragAmt,
            this._dragVel,
            this._dragging ? 1 : 0,
            260,
            19,
            dt
        );
        this._dragAmt = clamp(this._dragAmt, 0, 1.25);

        // Liquid meniscus slosh harmonic spring
        [this._slosh, this._sloshVel] = springStep(
            this._slosh,
            this._sloshVel,
            0,
            125,
            7.2,
            dt
        );
        this._slosh = clamp(this._slosh, -1.6, 1.6);

        // Edge overscroll rubber-band spring
        [this._overscroll, this._overscrollVel] = springStep(
            this._overscroll,
            this._overscrollVel,
            this._targetOverscroll,
            220,
            15,
            dt
        );

        // Flow energy decay
        const minEnergy = this._dragging ? 0.42 : (this._hovered ? 0.22 : 0);
        this._energy = lerp(this._energy, minEnergy, clamp(dt * 3.8, 0, 1));
        this._phase += dt * (1.5 + this._energy * 3.8 + this._dragAmt * 2.0);

        // Decay drag velocity slightly when finger holds still
        if (this._dragging) {
            this._displayVel *= Math.exp(-dt * 12);
        }

        // Advance floating bubbles inside liquid
        for (const d of this._droplets) {
            d.x += (d.speed * (0.6 + this._energy * 1.9)) * dt;
            if (d.x > 1.04) d.x -= 1.08;
        }

        // Advance expanding track ripples
        for (let i = this._wakeRipples.length - 1; i >= 0; i--) {
            this._wakeRipples[i].age += dt;
            if (this._wakeRipples[i].age >= this._wakeRipples[i].duration) {
                this._wakeRipples.splice(i, 1);
            }
        }

        // Apply tactile capsule buoyancy & rubber-band overscroll
        const capsuleScale = 1 + this._hoverAmt * 0.012 + this._dragAmt * 0.010;
        this._capsuleShell.scale_x = capsuleScale;
        this._capsuleShell.scale_y = capsuleScale;
        this._capsuleShell.translation_x = this._overscroll;
        this._capsuleShell.translation_y = -0.8 * this._hoverAmt;

        // Subtle icon breathing when dragging volume/brightness
        const iconPulse = 1 + this._dragAmt * 0.09 + Math.abs(this._slosh) * 0.04;
        this._iconBtn.scale_x = iconPulse;
        this._iconBtn.scale_y = iconPulse;

        // Pearl thumb viscous squash & stretch + slight tilt along motion
        const velMag = clamp(Math.abs(this._displayVel) * 0.14 + Math.abs(this._slosh) * 0.10, 0, 0.28);
        const baseThumb = 1 + this._hoverAmt * 0.10 + this._dragAmt * 0.06;
        const stretchX = baseThumb * (1 + velMag * 0.72);
        const squashY = baseThumb * (1 - velMag * 0.44);
        this._thumb.scale_x = stretchX;
        this._thumb.scale_y = squashY;
        this._thumb.rotation_angle_z = clamp(this._displayVel * 2.1 + this._slosh * 2.8, -5.5, 5.5);

        this._updateFillAndThumb();
        if (this._fluidCanvas.visible && this._fluidCanvas.width > 4) {
            this._fluidCanvas.queue_repaint();
        }

        const settled =
            !this._dragging &&
            !this._hovered &&
            this._hoverAmt < 0.006 &&
            this._dragAmt < 0.006 &&
            Math.abs(this._slosh) < 0.01 &&
            Math.abs(this._sloshVel) < 0.02 &&
            Math.abs(this._overscroll) < 0.04 &&
            Math.abs(this._value - this._displayValue) < 0.002 &&
            this._energy < 0.01 &&
            this._wakeRipples.length === 0;

        if (settled) {
            this._hoverAmt = 0;
            this._dragAmt = 0;
            this._slosh = 0;
            this._sloshVel = 0;
            this._overscroll = 0;
            this._overscrollVel = 0;
            this._energy = 0;
            this._displayValue = this._value;
            this._displayVel = 0;
            this._capsuleShell.scale_x = 1;
            this._capsuleShell.scale_y = 1;
            this._capsuleShell.translation_x = 0;
            this._capsuleShell.translation_y = 0;
            this._thumb.scale_x = 1;
            this._thumb.scale_y = 1;
            this._thumb.rotation_angle_z = 0;
            this._iconBtn.scale_x = 1;
            this._iconBtn.scale_y = 1;
            this._updateFillAndThumb();
            if (this._fluidCanvas.visible) this._fluidCanvas.queue_repaint();
        }
        return !settled;
    }

    _drawFluid(area) {
        const [w, h] = area.get_surface_size();
        const cr = area.get_context();
        try {
            if (w < 16 || h < 6) return;
            const vis = clamp(Math.max(this._hoverAmt * 0.72, this._dragAmt, this._energy), 0, 1.15);
            const hasMotion = vis > 0.01 || Math.abs(this._slosh) > 0.015 || this._wakeRipples.length > 0;
            if (!hasMotion) return;

            const pal = ACCENT_PALETTES[this._kind === 'volume' ? 'volume' : 'brightness'];
            const p = pal.primary;
            const s = pal.secondary;
            const rim = pal.rim;
            const usable = Math.max(1, w - THUMB_SIZE);
            const thumbCenter = usable * clamp(this._displayValue, 0, 1) + THUMB_SIZE * 0.5;
            const fillW = Math.max(12, Math.min(w, usable * clamp(this._displayValue, 0, 1) + THUMB_SIZE * 0.58));
            const sloshPx = clamp(this._slosh * 7.5, -10, 10);

            // Clip to pill track
            cr.save();
            pillPath(cr, 0.5, 0.5, w - 1, h - 1);
            cr.clip();

            // 1. Sloshing liquid fill wave mask + internal flowing ribbons
            cr.save();
            cr.newPath();
            const r = h / 2;
            cr.arc(r, r, r, Math.PI / 2, Math.PI * 1.5);
            cr.lineTo(fillW, 0);
            // Leading curved meniscus that bows forward/backward with drag velocity
            cr.curveTo(
                fillW + sloshPx * 1.35 + 4, h * 0.28,
                fillW - sloshPx * 0.85 + 4, h * 0.72,
                fillW, h
            );
            cr.closePath();
            cr.clip();

            // Luminous flowing horizontal wave sheen 1
            const bandCenter = ((this._phase * 0.34) % 1.45 - 0.2) * Math.max(fillW, 120);
            const band = new Cairo.LinearGradient(bandCenter - 70, 0, bandCenter + 70, h);
            band.addColorStopRGBA(0.0, 1, 1, 1, 0.0);
            band.addColorStopRGBA(0.4, rim[0], rim[1], rim[2], 0.20 * vis);
            band.addColorStopRGBA(0.5, 1, 1, 1, 0.34 * vis);
            band.addColorStopRGBA(0.62, s[0], s[1], s[2], 0.16 * vis);
            band.addColorStopRGBA(1.0, 1, 1, 1, 0.0);
            cr.setSource(band);
            cr.paint();

            // Animated harmonic liquid ribbon curving through the track
            const amp1 = (2.1 + Math.abs(this._slosh) * 2.2) * (0.45 + vis * 0.55);
            cr.newPath();
            for (let x = 0; x <= fillW + 6; x += 6) {
                const waveY = h * 0.52 + Math.sin(x * 0.055 - this._phase * 2.1) * amp1
                    + Math.cos(x * 0.025 + this._phase * 1.3) * (amp1 * 0.45);
                if (x === 0) cr.moveTo(x, waveY);
                else cr.lineTo(x, waveY);
            }
            cr.lineTo(fillW + 6, h + 2);
            cr.lineTo(0, h + 2);
            cr.closePath();
            const ribbonG = new Cairo.LinearGradient(0, 0, 0, h);
            ribbonG.addColorStopRGBA(0.0, 1, 1, 1, 0.26 * vis);
            ribbonG.addColorStopRGBA(0.55, s[0], s[1], s[2], 0.16 * vis);
            ribbonG.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.06 * vis);
            cr.setSource(ribbonG);
            cr.fill();

            // Second thinner bright crest ribbon (caustic thread)
            cr.newPath();
            for (let x = 0; x <= fillW + 6; x += 6) {
                const y = h * 0.40 + Math.sin(x * 0.07 - this._phase * 2.8 + 1.1) * (amp1 * 0.78);
                if (x === 0) cr.moveTo(x, y);
                else cr.lineTo(x, y);
            }
            cr.setSourceRGBA(1, 1, 1, 0.36 * vis);
            cr.setLineWidth(1.3);
            cr.stroke();

            // Drifting liquid micro-bubbles/droplets inside the filled section
            for (const d of this._droplets) {
                const bx = d.x * Math.max(fillW, 60);
                if (bx > fillW + 2) continue;
                const by = d.y * h + Math.sin(this._phase * 1.8 + d.phase) * 2.6;
                const br = d.r * (0.85 + this._energy * 0.35);
                const bg = new Cairo.RadialGradient(bx - br * 0.3, by - br * 0.3, 0, bx, by, br);
                bg.addColorStopRGBA(0.0, 1, 1, 1, d.alpha * vis * 1.35);
                bg.addColorStopRGBA(0.65, rim[0], rim[1], rim[2], d.alpha * vis * 0.6);
                bg.addColorStopRGBA(1.0, 1, 1, 1, 0.0);
                cr.setSource(bg);
                cr.newPath();
                cr.arc(bx, by, br, 0, Math.PI * 2);
                cr.fill();
            }

            // Glowing top glass specular ridge
            const topBevel = new Cairo.LinearGradient(0, 0, 0, h * 0.45);
            topBevel.addColorStopRGBA(0.0, 1, 1, 1, 0.32 * vis);
            topBevel.addColorStopRGBA(1.0, 1, 1, 1, 0.0);
            cr.setSource(topBevel);
            cr.rectangle(0, 0, fillW + 8, h * 0.45);
            cr.fill();

            cr.restore();

            // 2. Trailing wake comet behind the thumb while moving
            const wakeDir = this._displayVel + this._slosh * 0.3;
            if (Math.abs(wakeDir) > 0.06 || this._dragAmt > 0.1) {
                const wakeLen = clamp(24 + Math.abs(wakeDir) * 32, 24, 96);
                const dirSign = wakeDir >= 0 ? -1 : 1;
                const wx1 = thumbCenter;
                const wx2 = thumbCenter + dirSign * wakeLen;
                const wakeG = new Cairo.LinearGradient(wx1, h / 2, wx2, h / 2);
                wakeG.addColorStopRGBA(0.0, 1, 1, 1, 0.42 * vis);
                wakeG.addColorStopRGBA(0.42, s[0], s[1], s[2], 0.24 * vis);
                wakeG.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.0);
                cr.setSource(wakeG);
                cr.rectangle(Math.min(wx1, wx2), 0, wakeLen, h);
                cr.fill();
            }

            // 3. Expanding wake ripples emitted during press/drag surges/scroll
            for (const rp of this._wakeRipples) {
                const t = clamp(rp.age / rp.duration, 0, 1);
                const ease = 1 - Math.pow(1 - t, 3);
                const rx = usable * rp.x + THUMB_SIZE * 0.5;
                const rad = 4 + ease * 42;
                const alpha = (1 - t) * (1 - t) * 0.58 * rp.strength;
                cr.setSourceRGBA(1, 1, 1, alpha);
                cr.setLineWidth(1.6 * (1 - t * 0.5));
                cr.newPath();
                cr.arc(rx, h / 2, rad, 0, Math.PI * 2);
                cr.stroke();
            }

            // 4. Subtle empty-track caustic glow ahead of the thumb on hover/drag
            const aheadG = new Cairo.RadialGradient(thumbCenter, h / 2, 0, thumbCenter, h / 2, 64);
            aheadG.addColorStopRGBA(0.0, rim[0], rim[1], rim[2], 0.34 * vis);
            aheadG.addColorStopRGBA(0.45, p[0], p[1], p[2], 0.14 * vis);
            aheadG.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.0);
            cr.setSource(aheadG);
            cr.paint();

            cr.restore();

            // 5. Crisp track rim highlight tracking thumb
            cr.save();
            pillPath(cr, 0.75, 0.75, w - 1.5, h - 1.5);
            const rimG = new Cairo.RadialGradient(thumbCenter, h / 2, 0, thumbCenter, h / 2, 86);
            rimG.addColorStopRGBA(0.0, 1, 1, 1, 0.72 * vis);
            rimG.addColorStopRGBA(0.5, rim[0], rim[1], rim[2], 0.28 * vis);
            rimG.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.0);
            cr.setSource(rimG);
            cr.setLineWidth(1.3);
            cr.stroke();
            cr.restore();
        } finally {
            cr.$dispose();
        }
    }

    _startDrag(event) {
        this._stopDrag();
        this._dragging = true;
        this._thumb.add_style_pseudo_class('active');
        this._capsule.add_style_pseudo_class('active');
        try {
            this._grab = global.stage.grab(this._trackArea);
        } catch (_e) {
            this._grab = null;
        }
        const [stageX, stageY] = event.get_coords();
        this._lastStageX = stageX;
        const initial = this._valueFromStageX(stageX, true);
        const delta = initial - this._value;
        this._sloshVel += clamp(delta * 26, -10, 10);
        this._value = initial;
        this._displayValue = initial;
        this._spawnWakeRipple(initial, 1.0);
        this._capsuleSheen.triggerRipple(stageX, stageY, 0.85);
        this._pulseEnergy(0.95);
        this._updateFillAndThumb();
        this._onValueChanged?.(initial);
        this._onLiquidActivity?.(this._kind, 0.85, stageX, stageY);
        this._ensureLiquidLoop();
    }

    _stopDrag() {
        const wasDragging = this._dragging;
        this._dragging = false;
        this._targetOverscroll = 0;
        this._lastStageX = null;
        this._thumb?.remove_style_pseudo_class('active');
        this._capsule?.remove_style_pseudo_class('active');
        if (this._grab) {
            try {
                this._grab.dismiss();
            } catch (_e) {
                // ignore
            }
            this._grab = null;
        }
        if (wasDragging) {
            // Gentle settling shimmer after finger lifts
            this._sloshVel *= 0.85;
            this._ensureLiquidLoop();
        }
    }

    destroy() {
        this._destroyed = true;
        this._stopDrag();
        sharedLiquidLoop.stop(this._tickFn);
        if (this._fluidRepaintId) {
            try {
                this._fluidCanvas?.disconnect(this._fluidRepaintId);
            } catch (_e) {
                // ignore
            }
            this._fluidRepaintId = 0;
        }
        for (const [obj, key] of [
            [this._trackArea, '_allocId'],
            [this._trackArea, '_enterId'],
            [this._trackArea, '_leaveId'],
            [this._trackArea, '_pressId'],
            [this._trackArea, '_motionId'],
            [this._trackArea, '_releaseId'],
            [this._trackArea, '_touchId'],
            [this._trackArea, '_scrollId'],
            [this._capsule, '_capsuleEnterId'],
            [this._capsule, '_capsuleLeaveId'],
            [this._capsule, '_capsuleMotionId'],
        ]) {
            if (this[key]) {
                try {
                    obj?.disconnect(this[key]);
                } catch (_e) {
                    // ignore
                }
                this[key] = 0;
            }
        }
        super.destroy();
    }
});
