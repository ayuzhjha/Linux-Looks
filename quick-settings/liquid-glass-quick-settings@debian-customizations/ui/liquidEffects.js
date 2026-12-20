import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

export const ACCENT_PALETTES = {
    neutral: {
        primary: [0.85, 0.78, 1.0],
        secondary: [0.64, 0.85, 1.0],
        rim: [0.95, 0.91, 1.0],
    },
    green: {
        primary: [0.29, 0.87, 0.50],
        secondary: [0.20, 0.83, 0.60],
        rim: [0.73, 0.97, 0.82],
    },
    cyan: {
        primary: [0.13, 0.83, 0.93],
        secondary: [0.38, 0.65, 0.98],
        rim: [0.65, 0.95, 0.99],
    },
    flame: {
        primary: [0.98, 0.57, 0.24],
        secondary: [0.98, 0.36, 0.36],
        rim: [1.0, 0.84, 0.67],
    },
    blue: {
        primary: [0.38, 0.65, 0.98],
        secondary: [0.51, 0.55, 0.97],
        rim: [0.75, 0.86, 1.0],
    },
    purple: {
        primary: [0.75, 0.52, 0.99],
        secondary: [0.93, 0.44, 0.79],
        rim: [0.91, 0.84, 1.0],
    },
    amber: {
        primary: [0.98, 0.75, 0.14],
        secondary: [0.98, 0.57, 0.24],
        rim: [1.0, 0.94, 0.68],
    },
    volume: {
        primary: [0.58, 0.42, 0.99],
        secondary: [0.95, 0.44, 0.71],
        rim: [0.86, 0.91, 1.0],
    },
    brightness: {
        primary: [0.99, 0.76, 0.20],
        secondary: [0.98, 0.52, 0.18],
        rim: [1.0, 0.95, 0.76],
    },
};

export function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

export function lerp(a, b, t) {
    return a + (b - a) * t;
}

export function lerpRgb(a, b, t) {
    return [
        lerp(a[0], b[0], t),
        lerp(a[1], b[1], t),
        lerp(a[2], b[2], t),
    ];
}

/**
 * Critically/under-damped semi-implicit Euler spring step.
 */
export function springStep(value, velocity, target, stiffness, damping, dt) {
    const force = (target - value) * stiffness;
    const nextVel = (velocity + force * dt) * Math.exp(-damping * dt);
    const nextVal = value + nextVel * dt;
    return [nextVal, nextVel];
}

export function roundedRectPath(cr, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newPath();
    cr.arc(x + w - radius, y + radius, radius, -Math.PI / 2, 0);
    cr.arc(x + w - radius, y + h - radius, radius, 0, Math.PI / 2);
    cr.arc(x + radius, y + h - radius, radius, Math.PI / 2, Math.PI);
    cr.arc(x + radius, y + radius, radius, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

export function pillPath(cr, x, y, w, h) {
    roundedRectPath(cr, x, y, w, h, Math.min(w, h) / 2);
}

/**
 * Single shared ~60fps GLib frame loop that automatically shuts itself down
 * whenever no liquid effect needs ticking (0% CPU at idle).
 */
class LiquidFrameLoop {
    constructor() {
        this._subscribers = new Set();
        this._sourceId = 0;
        this._lastTimeUs = 0;
    }

    start(callback) {
        this._subscribers.add(callback);
        if (!this._sourceId) {
            this._lastTimeUs = GLib.get_monotonic_time();
            this._sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                const now = GLib.get_monotonic_time();
                const dt = clamp((now - this._lastTimeUs) / 1e6, 0.004, 0.05);
                this._lastTimeUs = now;

                for (const cb of [...this._subscribers]) {
                    let keep = false;
                    try {
                        keep = Boolean(cb(dt));
                    } catch (_e) {
                        keep = false;
                    }
                    if (!keep) this._subscribers.delete(cb);
                }

                if (this._subscribers.size === 0) {
                    this._sourceId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    stop(callback) {
        this._subscribers.delete(callback);
        if (this._subscribers.size === 0 && this._sourceId) {
            GLib.source_remove(this._sourceId);
            this._sourceId = 0;
        }
    }
}

export const sharedLiquidLoop = new LiquidFrameLoop();

export function wellClassToAccent(wellClass) {
    if (!wellClass) return 'neutral';
    if (wellClass.includes('green')) return 'green';
    if (wellClass.includes('cyan')) return 'cyan';
    if (wellClass.includes('flame')) return 'flame';
    if (wellClass.includes('blue')) return 'blue';
    if (wellClass.includes('purple')) return 'purple';
    if (wellClass.includes('amber')) return 'amber';
    return 'neutral';
}

function getLocalCoords(actor, stageX, stageY) {
    const [ok, lx, ly] = actor.transform_stage_point(stageX, stageY);
    if (ok) return [lx, ly];
    const [ax, ay] = actor.get_transformed_position();
    return [stageX - ax, stageY - ay];
}

function isStagePointInside(actor, stageX, stageY, pad = 2) {
    const [lx, ly] = getLocalCoords(actor, stageX, stageY);
    return lx >= -pad && ly >= -pad && lx <= actor.width + pad && ly <= actor.height + pad;
}

/**
 * Non-reactive Cairo liquid sheen, cursor-following caustic glow, flowing wave
 * band, and expanding click-ripple overlay clipped to a pill or rounded rect.
 */
export const LiquidSurface = GObject.registerClass(
class LiquidSurface extends St.DrawingArea {
    _init({
        accent = 'neutral',
        cornerRadius = null, // null = full pill
        isCircle = false,
        sheenStrength = 1.0,
        rimStrength = 0.85,
        rippleStrength = 1.0,
        styleClass = 'lgqs-liquid-surface',
    } = {}) {
        super._init({
            style_class: styleClass,
            reactive: false,
            x_expand: true,
            y_expand: true,
        });

        this._cornerRadius = cornerRadius;
        this._isCircle = isCircle;
        this._sheenStrength = sheenStrength;
        this._rimStrength = rimStrength;
        this._rippleStrength = rippleStrength;

        const initial = ACCENT_PALETTES[accent] || ACCENT_PALETTES.neutral;
        this._primary = [...initial.primary];
        this._secondary = [...initial.secondary];
        this._rim = [...initial.rim];
        this._targetPalette = initial;
        this._accentName = accent;

        this._hovered = false;
        this._pressed = false;
        this._hoverAmt = 0;
        this._hoverVel = 0;
        this._pressAmt = 0;
        this._pressVel = 0;
        this._phase = Math.random() * Math.PI * 2;

        // Pointer target & spring-trailed liquid light position (normalized 0..1)
        this._tx = 0.5;
        this._ty = 0.5;
        this._fx = 0.5;
        this._fy = 0.5;
        this._fvx = 0;
        this._fvy = 0;

        // Secondary slower caustic lobe for organic fluid parallax
        this._sx = 0.35;
        this._sy = 0.65;

        this._ripples = [];
        this._destroyed = false;
        this._onTickExtra = null;

        this._tickFn = dt => this._tick(dt);
        this._repaintId = this.connect('repaint', area => this._draw(area));
    }

    setAccent(name) {
        const pal = ACCENT_PALETTES[name] || ACCENT_PALETTES.neutral;
        if (this._accentName === name) return;
        this._accentName = name;
        this._targetPalette = pal;
        this._ensureRunning();
    }

    setExtraTicker(fn) {
        this._onTickExtra = fn;
    }

    setHovered(hovered, stageX = null, stageY = null) {
        if (this._destroyed) return;
        this._hovered = hovered;
        if (stageX !== null && stageY !== null) {
            this.setPointerStage(stageX, stageY, !hovered);
        }
        this._ensureRunning();
    }

    setPressed(pressed) {
        if (this._destroyed) return;
        this._pressed = pressed;
        this._ensureRunning();
    }

    setPointerStage(stageX, stageY, snap = false) {
        if (this._destroyed) return;
        const w = Math.max(1, this.width);
        const h = Math.max(1, this.height);
        const [lx, ly] = getLocalCoords(this, stageX, stageY);
        const nx = clamp(lx / w, 0, 1);
        const ny = clamp(ly / h, 0, 1);
        this._tx = nx;
        this._ty = ny;
        if (snap || this._hoverAmt < 0.04) {
            this._fx = nx;
            this._fy = ny;
            this._sx = nx;
            this._sy = ny;
            this._fvx = 0;
            this._fvy = 0;
        }
        if (this._hovered) this._ensureRunning();
    }

    triggerRipple(stageX = null, stageY = null, strength = 1.0) {
        if (this._destroyed) return;
        let nx = this._fx;
        let ny = this._fy;
        if (stageX !== null && stageY !== null && this.width > 0 && this.height > 0) {
            const [lx, ly] = getLocalCoords(this, stageX, stageY);
            nx = clamp(lx / this.width, 0, 1);
            ny = clamp(ly / this.height, 0, 1);
            this._tx = nx;
            this._ty = ny;
        }
        this._ripples.push({
            x: nx,
            y: ny,
            age: 0,
            duration: 0.62,
            strength: strength * this._rippleStrength,
        });
        if (this._ripples.length > 4) this._ripples.shift();
        this._ensureRunning();
    }

    resetImmediate() {
        this._hovered = false;
        this._pressed = false;
        this._hoverAmt = 0;
        this._hoverVel = 0;
        this._pressAmt = 0;
        this._pressVel = 0;
        this._ripples = [];
        sharedLiquidLoop.stop(this._tickFn);
        if (!this._destroyed && this.visible) this.queue_repaint();
    }

    _ensureRunning() {
        if (this._destroyed) return;
        sharedLiquidLoop.start(this._tickFn);
    }

    _tick(dt) {
        if (this._destroyed) return false;

        this._phase += dt * (this._hovered ? 1.85 : 0.9);

        const targetHover = this._hovered ? 1 : 0;
        [this._hoverAmt, this._hoverVel] = springStep(
            this._hoverAmt,
            this._hoverVel,
            targetHover,
            this._hovered ? 180 : 120,
            this._hovered ? 17 : 15,
            dt
        );
        this._hoverAmt = clamp(this._hoverAmt, 0, 1.25);

        const targetPress = this._pressed ? 1 : 0;
        [this._pressAmt, this._pressVel] = springStep(
            this._pressAmt,
            this._pressVel,
            targetPress,
            340,
            24,
            dt
        );
        this._pressAmt = clamp(this._pressAmt, 0, 1.2);

        // Spring-follow cursor for main caustic lobe
        [this._fx, this._fvx] = springStep(this._fx, this._fvx, this._tx, 145, 16, dt);
        [this._fy, this._fvy] = springStep(this._fy, this._fvy, this._ty, 145, 16, dt);

        // Slower drift lobe creates liquid depth/refraction feel
        const driftX = this._fx + Math.sin(this._phase * 0.9) * 0.14;
        const driftY = this._fy + Math.cos(this._phase * 0.7) * 0.18;
        this._sx = lerp(this._sx, driftX, clamp(dt * 4.5, 0, 1));
        this._sy = lerp(this._sy, driftY, clamp(dt * 4.5, 0, 1));

        // Smooth palette morphing
        const colorStep = clamp(dt * 7.5, 0, 1);
        this._primary = lerpRgb(this._primary, this._targetPalette.primary, colorStep);
        this._secondary = lerpRgb(this._secondary, this._targetPalette.secondary, colorStep);
        this._rim = lerpRgb(this._rim, this._targetPalette.rim, colorStep);

        // Advance ripples
        for (let i = this._ripples.length - 1; i >= 0; i--) {
            this._ripples[i].age += dt;
            if (this._ripples[i].age >= this._ripples[i].duration) {
                this._ripples.splice(i, 1);
            }
        }

        let extraActive = false;
        if (this._onTickExtra) {
            extraActive = Boolean(this._onTickExtra({
                dt,
                hover: this._hoverAmt,
                press: this._pressAmt,
                fx: this._fx,
                fy: this._fy,
                phase: this._phase,
            }));
        }

        const colorDiff =
            Math.abs(this._primary[0] - this._targetPalette.primary[0]) +
            Math.abs(this._primary[1] - this._targetPalette.primary[1]) +
            Math.abs(this._primary[2] - this._targetPalette.primary[2]);

        const active =
            this._hovered ||
            this._pressed ||
            this._hoverAmt > 0.008 ||
            Math.abs(this._hoverVel) > 0.01 ||
            this._pressAmt > 0.008 ||
            Math.abs(this._pressVel) > 0.01 ||
            this._ripples.length > 0 ||
            colorDiff > 0.006 ||
            extraActive;

        if (!active) {
            this._hoverAmt = 0;
            this._pressAmt = 0;
            this._hoverVel = 0;
            this._pressVel = 0;
            this._primary = [...this._targetPalette.primary];
            this._secondary = [...this._targetPalette.secondary];
            this._rim = [...this._targetPalette.rim];
        }

        if (this.visible && this.width > 1 && this.height > 1) {
            this.queue_repaint();
        }
        return active;
    }

    _clipShape(cr, w, h) {
        if (this._isCircle) {
            const cx = w / 2;
            const cy = h / 2;
            const r = Math.max(1, Math.min(w, h) / 2 - 0.5);
            cr.newPath();
            cr.arc(cx, cy, r, 0, Math.PI * 2);
            cr.closePath();
        } else if (this._cornerRadius !== null) {
            roundedRectPath(cr, 0.75, 0.75, w - 1.5, h - 1.5, this._cornerRadius);
        } else {
            pillPath(cr, 0.75, 0.75, w - 1.5, h - 1.5);
        }
    }

    _draw(area) {
        const [w, h] = area.get_surface_size();
        const cr = area.get_context();
        try {
            if (w < 4 || h < 4) return;
            const hoverVis = clamp(this._hoverAmt, 0, 1.15);
            const hasContent = hoverVis > 0.005 || this._pressAmt > 0.005 || this._ripples.length > 0;
            if (!hasContent) return;

            const p = this._primary;
            const s = this._secondary;
            const rim = this._rim;
            const maxDim = Math.max(w, h);
            const cx = this._fx * w;
            const cy = this._fy * h;

            cr.save();
            this._clipShape(cr, w, h);
            cr.clip();

            // 1. Primary cursor-following liquid caustic bloom
            if (hoverVis > 0.005) {
                const rad1 = Math.max(w, h * 1.45) * 0.72;
                const g1 = new Cairo.RadialGradient(cx, cy, 0, cx, cy, rad1);
                g1.addColorStopRGBA(0.0, rim[0], rim[1], rim[2], 0.24 * hoverVis * this._sheenStrength);
                g1.addColorStopRGBA(0.32, p[0], p[1], p[2], 0.20 * hoverVis * this._sheenStrength);
                g1.addColorStopRGBA(0.70, s[0], s[1], s[2], 0.08 * hoverVis * this._sheenStrength);
                g1.addColorStopRGBA(1.0, s[0], s[1], s[2], 0.0);
                cr.setSource(g1);
                cr.paint();

                // 2. Secondary slower counter-drifting caustic lobe (water refraction feel)
                const sx = this._sx * w;
                const sy = this._sy * h;
                const rad2 = maxDim * 0.62;
                const g2 = new Cairo.RadialGradient(sx, sy, 0, sx, sy, rad2);
                g2.addColorStopRGBA(0.0, s[0], s[1], s[2], 0.16 * hoverVis * this._sheenStrength);
                g2.addColorStopRGBA(0.55, p[0], p[1], p[2], 0.06 * hoverVis * this._sheenStrength);
                g2.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.0);
                cr.setSource(g2);
                cr.paint();

                // 3. Flowing diagonal specular wave band drifting across the glass
                const flowPos = (Math.sin(this._phase * 0.85) * 0.5 + 0.5) * 1.3 - 0.15;
                const bandX = flowPos * w;
                const bandW = Math.max(36, w * 0.34);
                const wave = new Cairo.LinearGradient(bandX - bandW, 0, bandX + bandW, h);
                wave.addColorStopRGBA(0.0, 1, 1, 1, 0.0);
                wave.addColorStopRGBA(0.42, rim[0], rim[1], rim[2], 0.09 * hoverVis * this._sheenStrength);
                wave.addColorStopRGBA(0.5, 1, 1, 1, 0.17 * hoverVis * this._sheenStrength);
                wave.addColorStopRGBA(0.58, s[0], s[1], s[2], 0.08 * hoverVis * this._sheenStrength);
                wave.addColorStopRGBA(1.0, 1, 1, 1, 0.0);
                cr.setSource(wave);
                cr.paint();

                // 4. Subtle top meniscus highlight (liquid glass bevel)
                const topH = Math.min(18, h * 0.42);
                const topG = new Cairo.LinearGradient(0, 0, 0, topH);
                topG.addColorStopRGBA(0.0, 1, 1, 1, 0.22 * hoverVis * this._sheenStrength);
                topG.addColorStopRGBA(1.0, 1, 1, 1, 0.0);
                cr.setSource(topG);
                cr.rectangle(0, 0, w, topH);
                cr.fill();
            }

            // 5. Expanding liquid ripples on click/press
            for (const r of this._ripples) {
                const t = clamp(r.age / r.duration, 0, 1);
                const ease = 1 - Math.pow(1 - t, 3);
                const rx = r.x * w;
                const ry = r.y * h;
                const radius = 6 + ease * (maxDim * 0.95);
                const alpha = (1 - t) * (1 - t) * 0.42 * r.strength;

                const fillG = new Cairo.RadialGradient(rx, ry, Math.max(0, radius * 0.35), rx, ry, radius);
                fillG.addColorStopRGBA(0.0, rim[0], rim[1], rim[2], 0.0);
                fillG.addColorStopRGBA(0.75, p[0], p[1], p[2], alpha * 0.55);
                fillG.addColorStopRGBA(0.95, 1, 1, 1, alpha * 0.95);
                fillG.addColorStopRGBA(1.0, s[0], s[1], s[2], 0.0);
                cr.setSource(fillG);
                cr.newPath();
                cr.arc(rx, ry, radius, 0, Math.PI * 2);
                cr.fill();

                // Crisp leading crest ring
                cr.setSourceRGBA(1, 1, 1, alpha * 0.72);
                cr.setLineWidth(1.4 * (1 - t * 0.5));
                cr.newPath();
                cr.arc(rx, ry, radius * 0.92, 0, Math.PI * 2);
                cr.stroke();
            }

            // 6. Press flash glow
            if (this._pressAmt > 0.02) {
                const pressG = new Cairo.RadialGradient(cx, cy, 0, cx, cy, maxDim * 0.7);
                pressG.addColorStopRGBA(0.0, 1, 1, 1, 0.22 * this._pressAmt);
                pressG.addColorStopRGBA(0.6, p[0], p[1], p[2], 0.12 * this._pressAmt);
                pressG.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.0);
                cr.setSource(pressG);
                cr.paint();
            }

            cr.restore();

            // 7. Iridescent liquid rim glow focused near the cursor
            if (hoverVis > 0.01 && this._rimStrength > 0.01) {
                cr.save();
                this._clipShape(cr, w, h);
                const rimRad = Math.max(w, h) * 0.85;
                const rimG = new Cairo.RadialGradient(cx, cy, 0, cx, cy, rimRad);
                rimG.addColorStopRGBA(0.0, 1, 1, 1, 0.72 * hoverVis * this._rimStrength);
                rimG.addColorStopRGBA(0.38, rim[0], rim[1], rim[2], 0.40 * hoverVis * this._rimStrength);
                rimG.addColorStopRGBA(0.75, p[0], p[1], p[2], 0.22 * hoverVis * this._rimStrength);
                rimG.addColorStopRGBA(1.0, s[0], s[1], s[2], 0.08 * hoverVis * this._rimStrength);
                cr.setSource(rimG);
                cr.setLineWidth(1.5);
                cr.stroke();
                cr.restore();
            }
        } finally {
            cr.$dispose();
        }
    }

    /**
     * Attaches hover/motion/press listeners to a host actor and optional
     * child actors (for magnetic drift & buoyancy). Returns a detach() cleanup fn.
     */
    attachPointer(host, {
        extraMotionActors = [],
        magneticActor = null,
        magneticStrength = 2.6,
        buoyancyScale = 1.018,
        pressScale = 0.972,
        liftY = -1.2,
        chevronActor = null,
        chevronOffsetX = 0,
        chevronOffsetY = 0,
        selfMagnetStrength = 0,
        onActivity = null,
    } = {}) {
        const connections = [];
        const actors = [host, ...extraMotionActors].filter(Boolean);

        host.set_pivot_point(0.5, 0.5);
        if (magneticActor) magneticActor.set_pivot_point(0.5, 0.5);
        if (chevronActor) chevronActor.set_pivot_point(0.5, 0.5);

        this.setExtraTicker(({hover, press, fx, fy, phase}) => {
            const h = clamp(hover, 0, 1.15);
            const pr = clamp(press, 0, 1.1);

            const targetScale = 1 + (buoyancyScale - 1) * h + (pressScale - buoyancyScale) * pr;
            host.scale_x = targetScale;
            host.scale_y = targetScale;

            const magX = selfMagnetStrength ? (fx - 0.5) * 2 * selfMagnetStrength * h : 0;
            const magY = selfMagnetStrength ? (fy - 0.5) * 2 * selfMagnetStrength * h : 0;
            host.translation_x = magX;
            host.translation_y = liftY * h + 1.2 * pr + magY;

            if (magneticActor) {
                magneticActor.translation_x = (fx - 0.5) * 2 * magneticStrength * h;
                magneticActor.translation_y = (fy - 0.5) * 2 * magneticStrength * h + Math.sin(phase * 1.1) * 0.45 * h;
                const iconScale = 1 + 0.055 * h - 0.04 * pr;
                magneticActor.scale_x = iconScale;
                magneticActor.scale_y = iconScale;
            }

            if (chevronActor) {
                chevronActor.translation_x = chevronOffsetX * h;
                chevronActor.translation_y = chevronOffsetY * h;
            }

            const settled = h < 0.005 && pr < 0.005;
            if (settled) {
                host.scale_x = 1;
                host.scale_y = 1;
                host.translation_x = 0;
                host.translation_y = 0;
                if (magneticActor) {
                    magneticActor.translation_x = 0;
                    magneticActor.translation_y = 0;
                    magneticActor.scale_x = 1;
                    magneticActor.scale_y = 1;
                }
                if (chevronActor) {
                    chevronActor.translation_x = 0;
                    chevronActor.translation_y = 0;
                }
            }
            return !settled;
        });

        const handleEnter = (_actor, event) => {
            const [sx, sy] = event.get_coords();
            const wasHovered = this._hovered;
            this.setHovered(true, sx, sy);
            if (!wasHovered && onActivity) onActivity(this._accentName, 0.35, sx, sy);
            return Clutter.EVENT_PROPAGATE;
        };

        const handleMotion = (_actor, event) => {
            const [sx, sy] = event.get_coords();
            if (!this._hovered) this.setHovered(true, sx, sy);
            else this.setPointerStage(sx, sy);
            if (onActivity) onActivity(this._accentName, 0.25, sx, sy);
            return Clutter.EVENT_PROPAGATE;
        };

        const handleLeave = (_actor, event) => {
            const [sx, sy] = event.get_coords();
            // Avoid flicker when crossing between child buttons inside the same card
            if (!isStagePointInside(host, sx, sy, 1)) {
                this.setHovered(false, sx, sy);
                this.setPressed(false);
            }
            return Clutter.EVENT_PROPAGATE;
        };

        const handlePress = (_actor, event) => {
            if (event.get_button() === 1) {
                const [sx, sy] = event.get_coords();
                this.setPressed(true);
                this.triggerRipple(sx, sy, 1.0);
                if (onActivity) onActivity(this._accentName, 0.75, sx, sy);
            }
            return Clutter.EVENT_PROPAGATE;
        };

        const handleRelease = () => {
            this.setPressed(false);
            return Clutter.EVENT_PROPAGATE;
        };

        for (const a of actors) {
            connections.push([a, a.connect('enter-event', handleEnter)]);
            connections.push([a, a.connect('motion-event', handleMotion)]);
            connections.push([a, a.connect('leave-event', handleLeave)]);
            connections.push([a, a.connect('button-press-event', handlePress)]);
            connections.push([a, a.connect('button-release-event', handleRelease)]);
        }

        return () => {
            for (const [a, id] of connections) {
                try {
                    a.disconnect(id);
                } catch (_e) {
                    // ignore
                }
            }
            connections.length = 0;
        };
    }

    destroy() {
        this._destroyed = true;
        sharedLiquidLoop.stop(this._tickFn);
        if (this._repaintId) {
            try {
                this.disconnect(this._repaintId);
            } catch (_e) {
                // ignore
            }
            this._repaintId = 0;
        }
        super.destroy();
    }
});

/**
 * Ambient panel-wide liquid caustic light-wake behind Quick Settings cards.
 * Gently trails pointer motion and blooms with slider color during drags.
 */
export const LiquidPanelBackdrop = GObject.registerClass(
class LiquidPanelBackdrop extends St.DrawingArea {
    _init() {
        super._init({
            style_class: 'lgqs-panel-backdrop',
            reactive: false,
            x_expand: true,
            y_expand: true,
        });

        this._primary = [...ACCENT_PALETTES.purple.primary];
        this._secondary = [...ACCENT_PALETTES.cyan.primary];
        this._targetPrimary = [...this._primary];
        this._targetSecondary = [...this._secondary];

        this._intensity = 0;
        this._targetIntensity = 0;
        this._energy = 0;
        this._tx = 0.5;
        this._ty = 0.35;
        this._fx = 0.5;
        this._fy = 0.35;
        this._fvx = 0;
        this._fvy = 0;
        this._trailX = 0.5;
        this._trailY = 0.35;
        this._phase = 0;
        this._destroyed = false;

        this._tickFn = dt => this._tick(dt);
        this._repaintId = this.connect('repaint', area => this._draw(area));
    }

    pulse(accentName, intensity, stageX, stageY) {
        if (this._destroyed) return;
        const pal = ACCENT_PALETTES[accentName] || ACCENT_PALETTES.purple;
        this._targetPrimary = [...pal.primary];
        this._targetSecondary = [...pal.secondary];
        this._targetIntensity = Math.max(this._targetIntensity * 0.9, clamp(intensity, 0.1, 1.0));
        this._energy = Math.max(this._energy, clamp(intensity, 0, 1));

        if (stageX !== null && stageY !== null && this.width > 0 && this.height > 0) {
            const [lx, ly] = getLocalCoords(this, stageX, stageY);
            this._tx = clamp(lx / this.width, 0, 1);
            this._ty = clamp(ly / this.height, 0, 1);
            if (this._intensity < 0.04) {
                this._fx = this._tx;
                this._fy = this._ty;
                this._trailX = this._tx;
                this._trailY = this._ty;
            }
        }
        sharedLiquidLoop.start(this._tickFn);
    }

    fadeOut() {
        this._targetIntensity = 0;
        sharedLiquidLoop.start(this._tickFn);
    }

    resetImmediate() {
        this._intensity = 0;
        this._targetIntensity = 0;
        this._energy = 0;
        sharedLiquidLoop.stop(this._tickFn);
        if (!this._destroyed && this.visible) this.queue_repaint();
    }

    _tick(dt) {
        if (this._destroyed) return false;
        this._phase += dt * 1.15;

        // Smooth decay so the caustic wake lingers softly after motion stops
        this._targetIntensity = Math.max(0, this._targetIntensity - dt * 0.42);
        this._energy = Math.max(0, this._energy - dt * 0.9);
        this._intensity = lerp(this._intensity, this._targetIntensity, clamp(dt * 4.5, 0, 1));

        [this._fx, this._fvx] = springStep(this._fx, this._fvx, this._tx, 58, 11, dt);
        [this._fy, this._fvy] = springStep(this._fy, this._fvy, this._ty, 58, 11, dt);
        this._trailX = lerp(this._trailX, this._fx, clamp(dt * 3.0, 0, 1));
        this._trailY = lerp(this._trailY, this._fy, clamp(dt * 3.0, 0, 1));

        const cStep = clamp(dt * 4.0, 0, 1);
        this._primary = lerpRgb(this._primary, this._targetPrimary, cStep);
        this._secondary = lerpRgb(this._secondary, this._targetSecondary, cStep);

        const active = this._intensity > 0.006 || this._targetIntensity > 0.006;
        if (!active) {
            this._intensity = 0;
            this._targetIntensity = 0;
            this._energy = 0;
        }
        if (this.visible && this.width > 1 && this.height > 1) {
            this.queue_repaint();
        }
        return active;
    }

    _draw(area) {
        const [w, h] = area.get_surface_size();
        const cr = area.get_context();
        try {
            if (w < 10 || h < 10 || this._intensity < 0.005) return;

            const a = this._intensity * (0.14 + this._energy * 0.14);
            const p = this._primary;
            const s = this._secondary;
            const x1 = this._fx * w;
            const y1 = this._fy * h;
            const x2 = this._trailX * w + Math.sin(this._phase) * 28;
            const y2 = this._trailY * h + Math.cos(this._phase * 0.8) * 22;

            cr.save();
            roundedRectPath(cr, 0, 0, w, h, 24);
            cr.clip();

            const g1 = new Cairo.RadialGradient(x1, y1, 0, x1, y1, Math.max(w, h) * 0.44);
            g1.addColorStopRGBA(0.0, p[0], p[1], p[2], a);
            g1.addColorStopRGBA(0.55, p[0], p[1], p[2], a * 0.35);
            g1.addColorStopRGBA(1.0, p[0], p[1], p[2], 0.0);
            cr.setSource(g1);
            cr.paint();

            const g2 = new Cairo.RadialGradient(x2, y2, 0, x2, y2, Math.max(w, h) * 0.5);
            g2.addColorStopRGBA(0.0, s[0], s[1], s[2], a * 0.72);
            g2.addColorStopRGBA(0.6, s[0], s[1], s[2], a * 0.22);
            g2.addColorStopRGBA(1.0, s[0], s[1], s[2], 0.0);
            cr.setSource(g2);
            cr.paint();

            cr.restore();
        } finally {
            cr.$dispose();
        }
    }

    destroy() {
        this._destroyed = true;
        sharedLiquidLoop.stop(this._tickFn);
        if (this._repaintId) {
            try {
                this.disconnect(this._repaintId);
            } catch (_e) {
                // ignore
            }
            this._repaintId = 0;
        }
        super.destroy();
    }
});

/**
 * Wraps any button/widget in a BinLayout container with a LiquidSurface layer
 * behind/over it without altering layout sizing.
 */
export function wrapWithLiquidSurface(child, {
    accent = 'neutral',
    isCircle = false,
    cornerRadius = null,
    overlay = true,
    sheenStrength = 0.9,
    rimStrength = 0.85,
    rippleStrength = 1.0,
    buoyancyScale = 1.07,
    pressScale = 0.93,
    liftY = -1.0,
    selfMagnetStrength = 2.0,
    xExpand = false,
    onActivity = null,
} = {}) {
    const wrapper = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        x_expand: xExpand,
        y_align: Clutter.ActorAlign.CENTER,
        clip_to_allocation: false,
    });
    const surface = new LiquidSurface({
        accent,
        isCircle,
        cornerRadius,
        sheenStrength,
        rimStrength,
        rippleStrength,
    });
    if (overlay) {
        wrapper.add_child(child);
        wrapper.add_child(surface);
    } else {
        wrapper.add_child(surface);
        wrapper.add_child(child);
    }
    const detach = surface.attachPointer(wrapper, {
        extraMotionActors: [child],
        buoyancyScale,
        pressScale,
        liftY,
        selfMagnetStrength,
        onActivity,
    });
    wrapper._liquidSurface = surface;
    wrapper.connect('destroy', () => detach());
    return wrapper;
}
