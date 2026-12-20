"""Pure-Python hand gesture recognition engine and interaction state machine.

Designed with zero OpenCV/MediaPipe imports so it can be unit-tested
deterministically and reused across camera backends.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
import math
from typing import Any


Point = tuple[float, float, float]


@dataclass
class EngineConfig:
    """Runtime-tunable thresholds pushed from GNOME Extension preferences."""

    dominant_hand: str = "any"  # any | left | right
    sensitivity: float = 1.0
    cursor_speed: float = 1.35
    smoothing_alpha: float = 0.28
    dead_zone: float = 0.008
    activation_delay_ms: int = 140
    gesture_cooldown_ms: int = 650
    require_neutral_pose: bool = True
    confidence_threshold: float = 0.70

    # Per-gesture enable flags
    enable_cursor: bool = True
    enable_click: bool = True
    enable_drag: bool = True
    enable_desktop_nav: bool = True
    enable_volume: bool = True
    enable_brightness: bool = True
    enable_scroll: bool = True
    enable_zoom: bool = True
    enable_window_switch: bool = True
    enable_workspace_swipe: bool = True
    enable_overview: bool = True
    enable_thumbs_up: bool = True
    enable_two_hand: bool = True

    def update_from_dict(self, data: dict[str, Any]) -> None:
        for key, value in data.items():
            if hasattr(self, key):
                expected = type(getattr(self, key))
                try:
                    if expected is bool:
                        setattr(self, key, bool(value))
                    elif expected is int:
                        setattr(self, key, int(value))
                    elif expected is float:
                        setattr(self, key, float(value))
                    elif expected is str:
                        setattr(self, key, str(value))
                except (TypeError, ValueError):
                    continue


@dataclass
class HandObservation:
    """Single detected hand normalized in [0, 1] image coordinates."""

    landmarks: list[Point]
    handedness: str = "Right"  # Left | Right
    score: float = 1.0


@dataclass
class GestureOutput:
    """State snapshot and discrete/continuous events produced for one frame."""

    hand_present: bool
    hand_count: int
    mode: str
    pose: str
    cursor: tuple[float, float] | None = None
    events: list[dict[str, Any]] = field(default_factory=list)


def _dist(a: Point, b: Point) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _palm_size(lm: list[Point]) -> float:
    return max(_dist(lm[0], lm[9]), 1e-4)


def _palm_center(lm: list[Point]) -> tuple[float, float]:
    ids = (0, 5, 9, 13, 17)
    x = sum(lm[i][0] for i in ids) / len(ids)
    y = sum(lm[i][1] for i in ids) / len(ids)
    return (x, y)


def _finger_extended(lm: list[Point], tip: int, pip: int, mcp: int) -> bool:
    wrist = lm[0]
    d_tip = _dist(wrist, lm[tip])
    d_pip = _dist(wrist, lm[pip])
    d_mcp = _dist(wrist, lm[mcp])
    return d_tip > d_pip * 1.12 and d_tip > d_mcp * 1.25


def _thumb_extended(lm: list[Point], scale: float) -> bool:
    pinky_mcp = lm[17]
    index_mcp = lm[5]
    far_from_pinky = _dist(lm[4], pinky_mcp) > _dist(lm[3], pinky_mcp) * 1.10
    far_from_index = _dist(lm[4], index_mcp) / scale > 0.55
    return far_from_pinky and far_from_index


def classify_pose(lm: list[Point]) -> dict[str, Any]:
    """Classifies a single hand pose from 21 normalized MediaPipe landmarks."""
    scale = _palm_size(lm)
    thumb = _thumb_extended(lm, scale)
    index = _finger_extended(lm, 8, 6, 5)
    middle = _finger_extended(lm, 12, 10, 9)
    ring = _finger_extended(lm, 16, 14, 13)
    pinky = _finger_extended(lm, 20, 18, 17)

    idx_mid_gap = _dist(lm[8], lm[12]) / scale
    thumb_idx_gap = _dist(lm[4], lm[8]) / scale
    thumb_mid_gap = _dist(lm[4], lm[12]) / scale
    pinch_gap = min(thumb_idx_gap, thumb_mid_gap)
    double_pinch = thumb_idx_gap < 0.42 and thumb_mid_gap < 0.46

    # Explicit priority avoids conflicting poses activating simultaneously.
    pose = "neutral"

    # Click/drag pinch: thumb touching both index & middle while not making a closed fist
    if double_pinch and (index or middle):
        pose = "pinch_click"
    # Zoom pinch (OK sign): thumb touching index while middle, ring, pinky stay extended
    elif thumb_idx_gap < 0.36 and middle and ring and pinky:
        pose = "pinch_zoom"
    # Thumbs up: thumb extended upward and all four fingers curled
    elif thumb and not index and not middle and not ring and not pinky and lm[4][1] < lm[3][1] - 0.02:
        pose = "thumbs_up"
    # Closed fist: all four fingers curled
    elif not index and not middle and not ring and not pinky and not thumb:
        pose = "fist"
    # Open palm: all four fingers extended
    elif index and middle and ring and pinky:
        pose = "open_palm"
    # Three fingers raised: index + middle + ring extended, pinky curled
    elif index and middle and ring and not pinky:
        pose = "three_fingers"
    # Index + middle extended (connected vs V gesture separated by hysteresis)
    elif index and middle and not ring and not pinky:
        if idx_mid_gap < 0.42:
            pose = "cursor"
        elif idx_mid_gap >= 0.52:
            pose = "v_gesture"
        else:
            pose = "cursor_or_v"
    # Index finger only
    elif index and not middle and not ring and not pinky:
        pose = "index_only"

    return {
        "pose": pose,
        "scale": scale,
        "thumb": thumb,
        "index": index,
        "middle": middle,
        "ring": ring,
        "pinky": pinky,
        "pinch_gap": pinch_gap,
        "thumb_idx_gap": thumb_idx_gap,
        "idx_mid_gap": idx_mid_gap,
    }


MODAL_STATES = frozenset({"SYSTEM", "DESKTOP_NAV", "ZOOM", "SCROLL", "TWO_HAND"})


class GestureEngine:
    """Stateful gesture recognizer with smoothing, hysteresis, and gating."""

    def __init__(self, config: EngineConfig | None = None) -> None:
        self.config = config or EngineConfig()

        self.mode = "IDLE"
        self._last_pose = "neutral"
        self._candidate_pose = "neutral"
        self._candidate_since_ms = 0.0
        self._neutral_seen_since_exit = True
        self._last_discrete_ms: dict[str, float] = {}

        # Cursor EMA state
        self._cursor_x: float | None = None
        self._cursor_y: float | None = None
        self._prev_raw_anchor: tuple[float, float] | None = None

        # Pinch / click / drag state
        self._pinching = False
        self._pinch_start_ms = 0.0
        self._pinch_start_pos: tuple[float, float] | None = None
        self._dragging = False

        # Modal anchors
        self._modal_anchor: tuple[float, float] | None = None
        self._system_axis: str | None = None  # "volume" | "brightness"
        self._zoom_prev_gap: float | None = None
        self._cube_active = False

        # Two-hand state
        self._two_hand_prev_dist: float | None = None

        # Swipe tracking history: (timestamp_ms, cx, cy)
        self._centroid_history: deque[tuple[float, float, float]] = deque(maxlen=12)

        # Tracking-loss grace counter
        self._lost_frames = 0

    def reset_tracking(self) -> list[dict[str, Any]]:
        """Cancels every active modal/drag action immediately on tracking loss."""
        events: list[dict[str, Any]] = []
        if self._dragging:
            events.append({"type": "drag_end"})
        if self._cube_active:
            events.append({"type": "cube_end"})
        if self.mode != "IDLE":
            events.append({"type": "mode_change", "mode": "IDLE", "label": "Idle"})

        self.mode = "IDLE"
        self._last_pose = "neutral"
        self._candidate_pose = "neutral"
        self._candidate_since_ms = 0.0
        self._neutral_seen_since_exit = True
        self._cursor_x = None
        self._cursor_y = None
        self._prev_raw_anchor = None
        self._pinching = False
        self._dragging = False
        self._pinch_start_pos = None
        self._modal_anchor = None
        self._system_axis = None
        self._zoom_prev_gap = None
        self._cube_active = False
        self._two_hand_prev_dist = None
        self._centroid_history.clear()
        return events

    def _cooldown_ready(self, action: str, now_ms: float) -> bool:
        last = self._last_discrete_ms.get(action, -1e9)
        if now_ms - last >= self.config.gesture_cooldown_ms:
            self._last_discrete_ms[action] = now_ms
            return True
        return False

    def _smooth_cursor(self, raw_x: float, raw_y: float) -> tuple[float, float]:
        # Clamp raw normalized coordinates into a comfortable active box
        margin = 0.12
        nx = min(1.0, max(0.0, (raw_x - margin) / (1.0 - 2 * margin)))
        ny = min(1.0, max(0.0, (raw_y - margin) / (1.0 - 2 * margin)))

        if self._cursor_x is None or self._cursor_y is None:
            self._cursor_x = nx
            self._cursor_y = ny
            return (nx, ny)

        dx = nx - self._cursor_x
        dy = ny - self._cursor_y
        if math.hypot(dx, dy) < self.config.dead_zone:
            return (self._cursor_x, self._cursor_y)

        alpha = min(0.95, max(0.05, self.config.smoothing_alpha))
        speed = self.config.cursor_speed
        target_x = min(1.0, max(0.0, self._cursor_x + dx * speed))
        target_y = min(1.0, max(0.0, self._cursor_y + dy * speed))

        self._cursor_x = self._cursor_x + alpha * (target_x - self._cursor_x)
        self._cursor_y = self._cursor_y + alpha * (target_y - self._cursor_y)
        return (self._cursor_x, self._cursor_y)

    def _select_primary_hand(self, hands: list[HandObservation]) -> HandObservation | None:
        valid = [h for h in hands if len(h.landmarks) >= 21 and h.score >= self.config.confidence_threshold]
        if not valid:
            return None
        pref = self.config.dominant_hand.lower()
        if pref in ("left", "right"):
            for hand in valid:
                if hand.handedness.lower() == pref:
                    return hand
        return max(valid, key=lambda h: h.score)

    def _transition_mode(self, new_mode: str, label: str, events: list[dict[str, Any]]) -> None:
        if self.mode == new_mode:
            return
        if self._cube_active and new_mode != "DESKTOP_NAV":
            self._cube_active = False
            events.append({"type": "cube_end"})
        if self._dragging and new_mode != "DRAG":
            self._dragging = False
            events.append({"type": "drag_end"})
        self._modal_anchor = None
        self._system_axis = None
        self._zoom_prev_gap = None
        self.mode = new_mode
        events.append({"type": "mode_change", "mode": new_mode, "label": label})

    def _detect_swipe(self, now_ms: float, cx: float, cy: float) -> str | None:
        self._centroid_history.append((now_ms, cx, cy))
        if len(self._centroid_history) < 4:
            return None
        t0, x0, y0 = self._centroid_history[0]
        dt_s = (now_ms - t0) / 1000.0
        if dt_s < 0.08 or dt_s > 0.45:
            return None
        dx = cx - x0
        dy = cy - y0
        vel_x = dx / dt_s
        min_dist = 0.16 / max(self.config.sensitivity, 0.3)
        min_vel = 0.55 / max(self.config.sensitivity, 0.3)
        if abs(dx) >= min_dist and abs(vel_x) >= min_vel and abs(dx) > abs(dy) * 1.8:
            self._centroid_history.clear()
            return "workspace_next" if dx > 0 else "workspace_prev"
        return None

    def process(self, hands: list[HandObservation], now_ms: float) -> GestureOutput:
        """Processes one frame of detected hands and emits state + events."""
        events: list[dict[str, Any]] = []
        valid_hands = [
            h for h in hands if len(h.landmarks) >= 21 and h.score >= self.config.confidence_threshold
        ]

        if not valid_hands:
            self._lost_frames += 1
            if self._lost_frames >= 2:
                events.extend(self.reset_tracking())
            return GestureOutput(
                hand_present=False,
                hand_count=0,
                mode=self.mode,
                pose="none",
                cursor=None,
                events=events,
            )

        self._lost_frames = 0

        # ── Highest priority: Two-hand zoom / overview scaling ───────────────
        if len(valid_hands) >= 2 and self.config.enable_two_hand:
            c1 = _palm_center(valid_hands[0].landmarks)
            c2 = _palm_center(valid_hands[1].landmarks)
            dist = math.hypot(c1[0] - c2[0], c1[1] - c2[1])
            self._transition_mode("TWO_HAND", "Two-Hand Scale", events)
            if self._two_hand_prev_dist is not None:
                delta = (dist - self._two_hand_prev_dist) * self.config.sensitivity
                if abs(delta) >= self.config.dead_zone:
                    events.append({
                        "type": "two_hand_scale",
                        "delta": round(delta, 4),
                        "label": "Scale In" if delta > 0 else "Scale Out",
                    })
            self._two_hand_prev_dist = dist
            return GestureOutput(
                hand_present=True,
                hand_count=len(valid_hands),
                mode=self.mode,
                pose="two_hand",
                cursor=None,
                events=events,
            )

        self._two_hand_prev_dist = None
        hand = self._select_primary_hand(valid_hands)
        if hand is None:
            return GestureOutput(
                hand_present=False,
                hand_count=0,
                mode=self.mode,
                pose="none",
                events=events,
            )

        lm = hand.landmarks
        info = classify_pose(lm)
        raw_pose = info["pose"]
        # Resolve hysteresis band between cursor and V gesture
        if raw_pose == "cursor_or_v":
            raw_pose = self._last_pose if self._last_pose in ("cursor", "v_gesture") else "cursor"

        cx, cy = _palm_center(lm)
        cursor_pos: tuple[float, float] | None = None

        # ── Handle active pinch / click / drag with hysteresis ───────────────
        if self._pinching:
            unpinch = info["pinch_gap"] > 0.44
            if unpinch:
                self._pinching = False
                self._last_pose = "cursor" if raw_pose == "cursor" else "neutral"
                self._candidate_pose = raw_pose
                self._candidate_since_ms = now_ms
                if self._dragging:
                    self._dragging = False
                    events.append({"type": "drag_end", "label": "Drop"})
                    self._transition_mode("CURSOR" if self.config.enable_cursor else "IDLE", "Cursor", events)
                elif self.config.enable_click and self._cooldown_ready("left_click", now_ms):
                    events.append({"type": "left_click", "label": "Click"})
                    self._transition_mode("CURSOR" if self.config.enable_cursor else "IDLE", "Cursor", events)
                self._pinch_start_pos = None
                return GestureOutput(
                    hand_present=True,
                    hand_count=1,
                    mode=self.mode,
                    pose=self._last_pose,
                    cursor=cursor_pos,
                    events=events,
                )
            else:
                anchor = ((lm[8][0] + lm[4][0]) * 0.5, (lm[8][1] + lm[4][1]) * 0.5)
                cursor_pos = self._smooth_cursor(anchor[0], anchor[1])
                events.append({"type": "cursor_move", "x": round(cursor_pos[0], 4), "y": round(cursor_pos[1], 4)})

                held_ms = now_ms - self._pinch_start_ms
                moved = (
                    math.hypot(anchor[0] - self._pinch_start_pos[0], anchor[1] - self._pinch_start_pos[1])
                    if self._pinch_start_pos
                    else 0.0
                )
                if not self._dragging and self.config.enable_drag and (held_ms >= 260 or moved >= 0.045):
                    self._dragging = True
                    self._transition_mode("DRAG", "Drag", events)
                    events.append({"type": "drag_start", "label": "Drag"})
                return GestureOutput(
                    hand_present=True,
                    hand_count=1,
                    mode=self.mode,
                    pose="pinch_click",
                    cursor=cursor_pos,
                    events=events,
                )

        # ── Debounce / activation delay for pose changes ─────────────────────
        if raw_pose != self._candidate_pose:
            self._candidate_pose = raw_pose
            self._candidate_since_ms = now_ms

        dwell_ms = now_ms - self._candidate_since_ms
        settled_pose = raw_pose if dwell_ms >= self.config.activation_delay_ms else self._last_pose

        if settled_pose == "neutral":
            self._neutral_seen_since_exit = True
            self._last_pose = "neutral"
            # Check rapid workspace swipe while hand is open/neutral and not locked in modal
            if self.config.enable_workspace_swipe and self.mode in ("IDLE", "CURSOR"):
                swipe = self._detect_swipe(now_ms, cx, cy)
                if swipe and self._cooldown_ready(swipe, now_ms):
                    events.append({
                        "type": swipe,
                        "label": "Next Workspace" if swipe == "workspace_next" else "Previous Workspace",
                    })
            return GestureOutput(
                hand_present=True,
                hand_count=1,
                mode=self.mode,
                pose="neutral",
                cursor=None,
                events=events,
            )

        self._last_pose = settled_pose

        # ── Start pinch click/drag directly from cursor or pinch_click pose ──
        if settled_pose == "pinch_click" and (self.config.enable_click or self.config.enable_drag):
            if self.mode in ("IDLE", "CURSOR") or not self.config.require_neutral_pose:
                self._pinching = True
                self._pinch_start_ms = now_ms
                self._pinch_start_pos = ((lm[8][0] + lm[4][0]) * 0.5, (lm[8][1] + lm[4][1]) * 0.5)
                cursor_pos = self._smooth_cursor(self._pinch_start_pos[0], self._pinch_start_pos[1])
                return GestureOutput(
                    hand_present=True,
                    hand_count=1,
                    mode=self.mode,
                    pose=settled_pose,
                    cursor=cursor_pos,
                    events=events,
                )

        # ── Discrete one-shot gestures ───────────────────────────────────────
        if settled_pose == "v_gesture" and self.config.enable_window_switch:
            if self._cooldown_ready("window_switch", now_ms):
                events.append({"type": "window_switch", "label": "Switch Window"})
            return GestureOutput(True, 1, self.mode, settled_pose, None, events)

        if settled_pose == "three_fingers" and self.config.enable_overview:
            if self._cooldown_ready("overview", now_ms):
                events.append({"type": "overview", "label": "Overview"})
            return GestureOutput(True, 1, self.mode, settled_pose, None, events)

        if settled_pose == "thumbs_up" and self.config.enable_thumbs_up:
            if self._cooldown_ready("thumbs_up", now_ms):
                events.append({"type": "thumbs_up", "label": "Quick Action"})
            return GestureOutput(True, 1, self.mode, settled_pose, None, events)

        # ── Check neutral-pose gating when switching between major modes ─────
        desired_mode = self.mode
        desired_label = "Idle"
        if settled_pose == "cursor" and self.config.enable_cursor:
            desired_mode, desired_label = "CURSOR", "Cursor"
        elif settled_pose == "index_only" and self.config.enable_scroll:
            desired_mode, desired_label = "SCROLL", "Scroll"
        elif settled_pose == "pinch_zoom" and self.config.enable_zoom:
            desired_mode, desired_label = "ZOOM", "Zoom"
        elif settled_pose == "fist" and self.config.enable_desktop_nav:
            desired_mode, desired_label = "DESKTOP_NAV", "Desktop Cube"
        elif settled_pose == "open_palm" and (self.config.enable_volume or self.config.enable_brightness):
            desired_mode, desired_label = "SYSTEM", "System Control"

        if desired_mode != self.mode:
            switching_between_modals = (
                self.mode in MODAL_STATES and desired_mode in MODAL_STATES
            )
            if switching_between_modals and self.config.require_neutral_pose and not self._neutral_seen_since_exit:
                # Hold current mode until user briefly returns to neutral pose.
                desired_mode = self.mode
            else:
                self._transition_mode(desired_mode, desired_label, events)
                if desired_mode in MODAL_STATES:
                    self._neutral_seen_since_exit = False

        # ── Continuous mode handlers ─────────────────────────────────────────
        if self.mode == "CURSOR" and settled_pose == "cursor" and self.config.enable_cursor:
            # Midpoint of index & middle fingertips gives rock-steady cursor control.
            anchor_x = (lm[8][0] + lm[12][0]) * 0.5
            anchor_y = (lm[8][1] + lm[12][1]) * 0.5
            cursor_pos = self._smooth_cursor(anchor_x, anchor_y)
            events.append({
                "type": "cursor_move",
                "x": round(cursor_pos[0], 4),
                "y": round(cursor_pos[1], 4),
            })

        elif self.mode == "SCROLL" and settled_pose == "index_only" and self.config.enable_scroll:
            tip = (lm[8][0], lm[8][1])
            if self._modal_anchor is None:
                self._modal_anchor = tip
            else:
                dx = (tip[0] - self._modal_anchor[0]) * self.config.sensitivity
                dy = (tip[1] - self._modal_anchor[1]) * self.config.sensitivity
                if abs(dy) >= self.config.dead_zone or abs(dx) >= self.config.dead_zone:
                    events.append({
                        "type": "scroll",
                        "dx": round(dx, 4),
                        "dy": round(dy, 4),
                        "label": "Scroll",
                    })
                    self._modal_anchor = tip

        elif self.mode == "ZOOM" and settled_pose == "pinch_zoom" and self.config.enable_zoom:
            gap = info["thumb_idx_gap"]
            if self._zoom_prev_gap is not None:
                delta = (gap - self._zoom_prev_gap) * self.config.sensitivity
                if abs(delta) >= self.config.dead_zone * 1.6:
                    events.append({
                        "type": "zoom",
                        "delta": round(delta, 4),
                        "label": "Zoom In" if delta > 0 else "Zoom Out",
                    })
                    self._zoom_prev_gap = gap
            else:
                self._zoom_prev_gap = gap

        elif self.mode == "DESKTOP_NAV" and settled_pose == "fist" and self.config.enable_desktop_nav:
            if self._modal_anchor is None:
                self._modal_anchor = (cx, cy)
                self._cube_active = True
                events.append({"type": "cube_begin", "label": "Desktop Cube"})
            else:
                dx = (cx - self._modal_anchor[0]) * self.config.sensitivity
                if abs(dx) >= self.config.dead_zone * 0.8:
                    events.append({
                        "type": "cube_rotate",
                        "delta_x": round(dx, 4),
                        "label": "Desktop Cube",
                    })
                    self._modal_anchor = (cx, cy)

        elif self.mode == "SYSTEM" and settled_pose == "open_palm":
            swipe = self._detect_swipe(now_ms, cx, cy) if self.config.enable_workspace_swipe else None
            if swipe and self._cooldown_ready(swipe, now_ms):
                self._modal_anchor = (cx, cy)
                self._system_axis = None
                events.append({
                    "type": swipe,
                    "label": "Next Workspace" if swipe == "workspace_next" else "Previous Workspace",
                })
            elif self._modal_anchor is None:
                self._modal_anchor = (cx, cy)
            else:
                dx = (cx - self._modal_anchor[0]) * self.config.sensitivity
                dy = (cy - self._modal_anchor[1]) * self.config.sensitivity
                if self._system_axis is None and math.hypot(dx, dy) >= 0.022:
                    if abs(dy) >= abs(dx) and self.config.enable_volume:
                        self._system_axis = "volume"
                    elif self.config.enable_brightness:
                        self._system_axis = "brightness"
                if self._system_axis == "volume" and abs(dy) >= self.config.dead_zone:
                    events.append({
                        "type": "volume_delta",
                        "delta": round(-dy, 4),  # moving hand UP raises volume
                        "label": "Volume",
                    })
                    self._modal_anchor = (cx, cy)
                elif self._system_axis == "brightness" and abs(dx) >= self.config.dead_zone:
                    events.append({
                        "type": "brightness_delta",
                        "delta": round(dx, 4),  # moving hand RIGHT brightens screen
                        "label": "Brightness",
                    })
                    self._modal_anchor = (cx, cy)

        return GestureOutput(
            hand_present=True,
            hand_count=1,
            mode=self.mode,
            pose=settled_pose,
            cursor=cursor_pos,
            events=events,
        )
