import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DESKTOP_CUBE_UUID = 'desktop-cube@schneegans.github.com';

/**
 * Dedicated adapter for desktop-cube@schneegans.github.com and native GNOME
 * workspace switching. Drives GNOME Shell's own WorkspaceAnimationController
 * when supported so Desktop Cube rotates live without monkey-patching it.
 */
export class DesktopCubeAdapter {
    constructor() {
        this._rotating = false;
        this._accumDelta = 0;
        this._startIndex = 0;
    }

    isDesktopCubeEnabled() {
        try {
            const ext = Main.extensionManager?.lookup(DESKTOP_CUBE_UUID);
            return Boolean(ext && ext.state === 1 /* ENABLED */);
        } catch (_e) {
            return false;
        }
    }

    _getWorkspaceInfo() {
        const mgr = global.workspace_manager;
        return {
            mgr,
            count: mgr.n_workspaces,
            active: mgr.get_active_workspace_index(),
        };
    }

    switchWorkspace(delta) {
        const {mgr, count, active} = this._getWorkspaceInfo();
        if (count < 2) return false;
        const nextIdx = (active + delta + count) % count;
        const target = mgr.get_workspace_by_index(nextIdx);
        if (!target) return false;
        target.activate(global.get_current_time());
        return true;
    }

    beginRotation(preferCube = true) {
        this.endRotation(false);
        const {active, count} = this._getWorkspaceInfo();
        if (count < 2) return false;

        this._rotating = true;
        this._accumDelta = 0;
        this._startIndex = active;

        if (preferCube && this.isDesktopCubeEnabled()) {
            const anim = Main.wm?._workspaceAnimation;
            if (anim && typeof anim.prepareSwitch === 'function') {
                try {
                    const monitor = Main.layoutManager.primaryIndex;
                    anim.prepareSwitch(Meta.MotionDirection.RIGHT, monitor);
                    this._usingLiveAnim = true;
                } catch (_e) {
                    this._usingLiveAnim = false;
                }
            }
        }
        return true;
    }

    rotateBy(deltaX) {
        if (!this._rotating) return;
        this._accumDelta += deltaX;

        if (this._usingLiveAnim) {
            const anim = Main.wm?._workspaceAnimation;
            if (anim && typeof anim.updateSwitch === 'function') {
                try {
                    const monitor = Main.layoutManager.primaryMonitor;
                    const span = monitor?.width ? monitor.width * 0.45 : 640;
                    const progress = Math.max(-1, Math.min(1, -this._accumDelta * 2.2));
                    anim.updateSwitch(progress * span);
                    return;
                } catch (_e) {
                    this._usingLiveAnim = false;
                }
            }
        }

        // Discrete fallback: switch a face each time fist crosses threshold.
        if (Math.abs(this._accumDelta) >= 0.14) {
            const dir = this._accumDelta > 0 ? -1 : 1;
            this._accumDelta = 0;
            this.switchWorkspace(dir);
        }
    }

    endRotation(commit = true) {
        if (!this._rotating) return;
        this._rotating = false;

        if (this._usingLiveAnim) {
            this._usingLiveAnim = false;
            const anim = Main.wm?._workspaceAnimation;
            if (anim && typeof anim.finishSwitch === 'function') {
                try {
                    const targetDelta = !commit || Math.abs(this._accumDelta) < 0.08
                        ? 0
                        : (this._accumDelta > 0 ? -1 : 1);
                    const {count, active} = this._getWorkspaceInfo();
                    const nextIdx = (active + targetDelta + count) % count;
                    anim.finishSwitch(targetDelta === 0 ? Meta.MotionDirection.RIGHT : (targetDelta > 0 ? Meta.MotionDirection.RIGHT : Meta.MotionDirection.LEFT), nextIdx);
                } catch (_e) {
                    // fall back cleanly
                }
            }
        } else if (commit && Math.abs(this._accumDelta) >= 0.10) {
            this.switchWorkspace(this._accumDelta > 0 ? -1 : 1);
        }
        this._accumDelta = 0;
    }

    destroy() {
        this.endRotation(false);
    }
}
