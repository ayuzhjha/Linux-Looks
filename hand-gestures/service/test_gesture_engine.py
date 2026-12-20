"""Unit tests for the pure-Python gesture engine (no camera or MediaPipe required)."""

from __future__ import annotations

import unittest

from gesture_engine import EngineConfig, GestureEngine, HandObservation, classify_pose


def _base_hand(cx: float = 0.5, cy: float = 0.65) -> list[tuple[float, float, float]]:
    """Constructs a neutral curled fist centered near (cx, cy)."""
    lm = [(cx, cy, 0.0) for _ in range(21)]
    lm[0] = (cx, cy + 0.14, 0.0)  # wrist
    # Knuckles (MCP)
    lm[5] = (cx - 0.06, cy + 0.01, 0.0)
    lm[9] = (cx - 0.01, cy + 0.00, 0.0)
    lm[13] = (cx + 0.04, cy + 0.01, 0.0)
    lm[17] = (cx + 0.08, cy + 0.03, 0.0)
    # Thumb tucked close to palm
    lm[1] = (cx - 0.08, cy + 0.10, 0.0)
    lm[2] = (cx - 0.08, cy + 0.06, 0.0)
    lm[3] = (cx - 0.06, cy + 0.04, 0.0)
    lm[4] = (cx - 0.04, cy + 0.03, 0.0)
    # Curled finger joints
    for mcp, pip, dip, tip in (
        (5, 6, 7, 8),
        (9, 10, 11, 12),
        (13, 14, 15, 16),
        (17, 18, 19, 20),
    ):
        mx, my, _ = lm[mcp]
        lm[pip] = (mx, my - 0.01, 0.0)
        lm[dip] = (mx, my + 0.02, 0.0)
        lm[tip] = (mx, my + 0.04, 0.0)
    return lm


def _extend_finger(lm: list[tuple[float, float, float]], mcp: int, pip: int, dip: int, tip: int, dx: float = 0.0) -> None:
    mx, my, _ = lm[mcp]
    lm[pip] = (mx + dx * 0.3, my - 0.08, 0.0)
    lm[dip] = (mx + dx * 0.65, my - 0.15, 0.0)
    lm[tip] = (mx + dx, my - 0.22, 0.0)


def _extend_thumb(lm: list[tuple[float, float, float]], up: bool = False) -> None:
    wx, wy, _ = lm[0]
    if up:
        lm[2] = (wx - 0.09, wy - 0.08, 0.0)
        lm[3] = (wx - 0.09, wy - 0.15, 0.0)
        lm[4] = (wx - 0.09, wy - 0.23, 0.0)
    else:
        lm[2] = (wx - 0.11, wy - 0.06, 0.0)
        lm[3] = (wx - 0.16, wy - 0.09, 0.0)
        lm[4] = (wx - 0.21, wy - 0.12, 0.0)


def make_cursor_hand(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    _extend_finger(lm, 5, 6, 7, 8, dx=0.015)
    _extend_finger(lm, 9, 10, 11, 12, dx=-0.015)
    return HandObservation(lm)


def make_v_hand(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    _extend_finger(lm, 5, 6, 7, 8, dx=-0.06)
    _extend_finger(lm, 9, 10, 11, 12, dx=0.06)
    return HandObservation(lm)


def make_index_hand(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    _extend_finger(lm, 5, 6, 7, 8)
    return HandObservation(lm)


def make_three_hand(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    _extend_finger(lm, 5, 6, 7, 8)
    _extend_finger(lm, 9, 10, 11, 12)
    _extend_finger(lm, 13, 14, 15, 16)
    return HandObservation(lm)


def make_open_palm(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    _extend_thumb(lm)
    _extend_finger(lm, 5, 6, 7, 8)
    _extend_finger(lm, 9, 10, 11, 12)
    _extend_finger(lm, 13, 14, 15, 16)
    _extend_finger(lm, 17, 18, 19, 20)
    return HandObservation(lm)


def make_fist(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    return HandObservation(_base_hand(cx, cy))


def make_thumbs_up(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    _extend_thumb(lm, up=True)
    return HandObservation(lm)


def make_pinch_click(cx: float = 0.5, cy: float = 0.6) -> HandObservation:
    lm = _base_hand(cx, cy)
    px, py = cx - 0.04, cy - 0.04
    lm[4] = (px, py, 0.0)
    lm[8] = (px + 0.01, py, 0.0)
    lm[12] = (px + 0.015, py + 0.005, 0.0)
    return HandObservation(lm)


def make_pinch_zoom(cx: float = 0.5, cy: float = 0.6, gap: float = 0.02) -> HandObservation:
    lm = make_open_palm(cx, cy)
    lm.landmarks[4] = (cx - 0.06, cy - 0.14, 0.0)
    lm.landmarks[8] = (cx - 0.06 + gap, cy - 0.14, 0.0)
    return lm


class GestureEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = EngineConfig(activation_delay_ms=100, gesture_cooldown_ms=500, dead_zone=0.005)
        self.engine = GestureEngine(self.cfg)

    def _feed(self, hands: list[HandObservation], t0: float, step: float = 60.0, count: int = 3):
        last = None
        for i in range(count):
            last = self.engine.process(hands, t0 + i * step)
        return last

    def test_pose_classification(self) -> None:
        self.assertEqual(classify_pose(make_cursor_hand().landmarks)["pose"], "cursor")
        self.assertEqual(classify_pose(make_v_hand().landmarks)["pose"], "v_gesture")
        self.assertEqual(classify_pose(make_index_hand().landmarks)["pose"], "index_only")
        self.assertEqual(classify_pose(make_three_hand().landmarks)["pose"], "three_fingers")
        self.assertEqual(classify_pose(make_open_palm().landmarks)["pose"], "open_palm")
        self.assertEqual(classify_pose(make_fist().landmarks)["pose"], "fist")
        self.assertEqual(classify_pose(make_thumbs_up().landmarks)["pose"], "thumbs_up")
        self.assertEqual(classify_pose(make_pinch_click().landmarks)["pose"], "pinch_click")
        self.assertEqual(classify_pose(make_pinch_zoom().landmarks)["pose"], "pinch_zoom")

    def test_cursor_smoothing_and_dead_zone(self) -> None:
        self._feed([make_cursor_hand(0.45, 0.5)], 0)
        out = self.engine.process([make_cursor_hand(0.451, 0.501)], 200)
        self.assertEqual(out.mode, "CURSOR")
        self.assertTrue(any(e["type"] == "cursor_move" for e in out.events))

    def test_click_and_drag_with_tracking_loss_release(self) -> None:
        # Enter pinch -> quick release triggers left_click
        self._feed([make_pinch_click(0.5, 0.6)], 0)
        out = self.engine.process([make_cursor_hand(0.5, 0.6)], 180)
        self.assertTrue(any(e["type"] == "left_click" for e in out.events))

        # Enter pinch and move -> drag_start -> tracking loss forces drag_end
        self._feed([make_pinch_click(0.5, 0.6)], 1000)
        drag_out = self.engine.process([make_pinch_click(0.58, 0.6)], 1400)
        self.assertTrue(any(e["type"] == "drag_start" for e in drag_out.events))
        self.engine.process([], 1450)
        lost_out = self.engine.process([], 1500)
        self.assertTrue(any(e["type"] == "drag_end" for e in lost_out.events))
        self.assertEqual(lost_out.mode, "IDLE")

    def test_fist_desktop_cube_rotation(self) -> None:
        self._feed([make_fist(0.4, 0.6)], 0)
        self.assertEqual(self.engine.mode, "DESKTOP_NAV")
        out = self.engine.process([make_fist(0.5, 0.6)], 200)
        self.assertTrue(any(e["type"] == "cube_rotate" for e in out.events))
        self.engine.process([], 260)
        end_out = self.engine.process([], 320)
        self.assertTrue(any(e["type"] == "cube_end" for e in end_out.events))

    def test_open_palm_volume_and_brightness(self) -> None:
        self._feed([make_open_palm(0.5, 0.6)], 0)
        vol_out = self.engine.process([make_open_palm(0.5, 0.50)], 200)
        vol_ev = next(e for e in vol_out.events if e["type"] == "volume_delta")
        self.assertGreater(vol_ev["delta"], 0)

        # Reset and test horizontal brightness
        self.engine.reset_tracking()
        self._feed([make_open_palm(0.4, 0.6)], 1000)
        br_out = self.engine.process([make_open_palm(0.52, 0.6)], 1200)
        br_ev = next(e for e in br_out.events if e["type"] == "brightness_delta")
        self.assertGreater(br_ev["delta"], 0)

    def test_discrete_gestures_and_cooldown(self) -> None:
        out1 = self._feed([make_v_hand()], 1000)
        self.assertTrue(any(e["type"] == "window_switch" for e in out1.events))
        out2 = self.engine.process([make_v_hand()], 1250)
        self.assertFalse(any(e["type"] == "window_switch" for e in out2.events))

        out3 = self._feed([make_three_hand()], 2000)
        self.assertTrue(any(e["type"] == "overview" for e in out3.events))

        out4 = self._feed([make_thumbs_up()], 3000)
        self.assertTrue(any(e["type"] == "thumbs_up" for e in out4.events))

    def test_two_hand_scaling(self) -> None:
        h1, h2 = make_open_palm(0.3, 0.5), make_open_palm(0.7, 0.5)
        self.engine.process([h1, h2], 0)
        h1b, h2b = make_open_palm(0.22, 0.5), make_open_palm(0.78, 0.5)
        out = self.engine.process([h1b, h2b], 60)
        self.assertEqual(out.mode, "TWO_HAND")
        self.assertTrue(any(e["type"] == "two_hand_scale" and e["delta"] > 0 for e in out.events))

    def test_neutral_pose_required_between_modals(self) -> None:
        self._feed([make_fist(0.5, 0.6)], 0)
        self.assertEqual(self.engine.mode, "DESKTOP_NAV")
        # Attempt jumping straight to open_palm without neutral pose
        self._feed([make_open_palm(0.5, 0.6)], 200)
        self.assertEqual(self.engine.mode, "DESKTOP_NAV")


if __name__ == "__main__":
    unittest.main()
