#!/usr/bin/env python3
"""Local webcam hand-tracking & gesture daemon for Hand Gesture Control.

Architecture:
- Captures frames strictly in memory via OpenCV (never saved or uploaded).
- Extracts 21 hand landmarks per hand using MediaPipe Hands.
- Feeds landmarks into the pure-Python GestureEngine.
- Streams compact JSON-line state/event messages over a user-only Unix socket
  to the GNOME Shell extension.
- Releases the camera immediately when disabled, paused, or disconnected.
"""

from __future__ import annotations

import argparse
import glob
import os
import signal
import sys
import time
from typing import Any

from gesture_engine import EngineConfig, GestureEngine, HandObservation
from ipc_client import UnixIpcClient, default_socket_path


class HandGestureDaemon:
    def __init__(
        self,
        socket_path: str,
        camera_index: int = 0,
        mirror: bool = True,
        dry_run: bool = False,
        benchmark: bool = False,
        target_fps: int = 30,
    ) -> None:
        self.ipc = UnixIpcClient(socket_path)
        self.config = EngineConfig()
        self.engine = GestureEngine(self.config)

        self.camera_index = camera_index
        self.mirror = mirror
        self.dry_run = dry_run
        self.benchmark = benchmark
        self.target_fps = max(10, min(60, target_fps))

        self._running = True
        self._active = True
        self._cap = None
        self._hands = None
        self._landmarker = None
        self._backend = None  # "tasks" | "solutions"
        self._last_video_ts_ms = -1
        self._cv2 = None
        self._mp = None
        self._model_path = os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "models", "hand_landmarker.task"
        )

        self._last_hand_present = False
        self._last_heartbeat = 0.0
        self._frames = 0
        self._bench_start = time.monotonic()

    def stop(self, *_args: Any) -> None:
        self._running = False

    def _send_status(self, state: str, message: str = "") -> None:
        self.ipc.send({
            "type": "status",
            "state": state,
            "message": message,
            "camera": self.camera_index,
        })

    def _load_vision_stack(self) -> tuple[bool, str]:
        try:
            import cv2  # type: ignore
            import mediapipe as mp  # type: ignore
        except ImportError as exc:
            return (
                False,
                f"Missing Python package ({exc.name}). Run hand-gestures/setup.sh to install OpenCV and MediaPipe.",
            )
        self._cv2 = cv2
        self._mp = mp
        return (True, "")

    def _open_camera(self) -> tuple[bool, str]:
        self._close_camera()
        ok, err = self._load_vision_stack()
        if not ok:
            return (False, err)

        try:
            cap = self._cv2.VideoCapture(self.camera_index, self._cv2.CAP_V4L2)
            if not cap.isOpened():
                cap.release()
                cap = self._cv2.VideoCapture(self.camera_index)
            if not cap.isOpened():
                cap.release()
                return (
                    False,
                    f"Unable to open camera /dev/video{self.camera_index}. Check permissions or select another camera.",
                )

            # Keep capture resolution modest for low CPU usage and low latency.
            cap.set(self._cv2.CAP_PROP_FRAME_WIDTH, 640)
            cap.set(self._cv2.CAP_PROP_FRAME_HEIGHT, 480)
            cap.set(self._cv2.CAP_PROP_FPS, self.target_fps)
            cap.set(self._cv2.CAP_PROP_BUFFERSIZE, 1)

            tasks_vision = None
            tasks_base_options = None
            try:
                from mediapipe.tasks.python import BaseOptions as _BaseOptions, vision as _vision  # type: ignore
                tasks_base_options = _BaseOptions
                tasks_vision = _vision
            except ImportError:
                pass

            if tasks_vision is not None and tasks_base_options is not None:
                if not os.path.exists(self._model_path):
                    cap.release()
                    return (
                        False,
                        f"Missing MediaPipe model: {self._model_path}. Re-run hand-gestures/setup.sh.",
                    )

                options = tasks_vision.HandLandmarkerOptions(
                    base_options=tasks_base_options(model_asset_path=self._model_path),
                    running_mode=tasks_vision.RunningMode.VIDEO,
                    num_hands=2,
                    min_hand_detection_confidence=self.config.confidence_threshold,
                    min_hand_presence_confidence=max(0.4, self.config.confidence_threshold - 0.1),
                    min_tracking_confidence=max(0.4, self.config.confidence_threshold - 0.1),
                )
                self._landmarker = tasks_vision.HandLandmarker.create_from_options(options)
                self._backend = "tasks"
                self._last_video_ts_ms = -1
            elif hasattr(self._mp, "solutions"):
                mp_hands = self._mp.solutions.hands
                self._hands = mp_hands.Hands(
                    static_image_mode=False,
                    max_num_hands=2,
                    model_complexity=0,
                    min_detection_confidence=self.config.confidence_threshold,
                    min_tracking_confidence=max(0.4, self.config.confidence_threshold - 0.1),
                )
                self._backend = "solutions"
            else:
                cap.release()
                return (False, "Unsupported MediaPipe API version installed.")

            self._cap = cap
            return (True, "")
        except Exception as exc:
            self._close_camera()
            return (False, f"Camera/MediaPipe init failed: {exc}")

    def _close_camera(self) -> None:
        if self._landmarker is not None:
            try:
                self._landmarker.close()
            except Exception:
                pass
            self._landmarker = None
        if self._hands is not None:
            try:
                self._hands.close()
            except Exception:
                pass
            self._hands = None
        self._backend = None
        if self._cap is not None:
            try:
                self._cap.release()
            except Exception:
                pass
            self._cap = None

    def _handle_incoming(self) -> None:
        for msg in self.ipc.poll_messages():
            msg_type = msg.get("type")
            if msg_type == "config":
                cfg = msg.get("config", {})
                if isinstance(cfg, dict):
                    cam = cfg.get("camera_index")
                    mirror = cfg.get("mirror_camera")
                    if isinstance(mirror, bool):
                        self.mirror = mirror
                    self.config.update_from_dict(cfg)
                    if isinstance(cam, int) and cam != self.camera_index:
                        self.camera_index = cam
                        if not self.dry_run and self._active:
                            ok, err = self._open_camera()
                            self._send_status("tracking" if ok else "error", err)
            elif msg_type == "pause":
                self._active = False
                cancel_events = self.engine.reset_tracking()
                if cancel_events:
                    self._emit_frame(False, 0, "IDLE", "none", None, cancel_events)
                self._close_camera()
                self._send_status("paused", "Camera released")
            elif msg_type == "resume":
                self._active = True
                if not self.dry_run:
                    ok, err = self._open_camera()
                    self._send_status("tracking" if ok else "error", err)
                else:
                    self._send_status("tracking", "Dry-run active")
            elif msg_type == "stop":
                self._running = False

    def _emit_frame(
        self,
        hand_present: bool,
        hand_count: int,
        mode: str,
        pose: str,
        cursor: tuple[float, float] | None,
        events: list[dict[str, Any]],
    ) -> None:
        # Event-driven emission avoids flooding the shell when nothing changes.
        now = time.monotonic()
        should_send = (
            bool(events)
            or hand_present != self._last_hand_present
            or (now - self._last_heartbeat >= 0.6)
        )
        if not should_send:
            return
        self._last_hand_present = hand_present
        self._last_heartbeat = now

        payload: dict[str, Any] = {
            "type": "frame",
            "hand_present": hand_present,
            "hand_count": hand_count,
            "mode": mode,
            "pose": pose,
            "events": events,
        }
        if cursor is not None:
            payload["cursor"] = [round(cursor[0], 4), round(cursor[1], 4)]
        self.ipc.send(payload)

    def _run_dry_run_step(self, t_ms: float) -> None:
        # Emits a gentle periodic hand-present & mode preview without a webcam.
        phase = int(t_ms / 2500.0) % 4
        if phase == 0:
            self._emit_frame(True, 1, "CURSOR", "cursor", (0.5, 0.5), [
                {"type": "mode_change", "mode": "CURSOR", "label": "Cursor (dry-run)"},
            ])
        elif phase == 1:
            self._emit_frame(True, 1, "SYSTEM", "open_palm", None, [
                {"type": "mode_change", "mode": "SYSTEM", "label": "System Control (dry-run)"},
            ])
        elif phase == 2:
            self._emit_frame(True, 1, "DESKTOP_NAV", "fist", None, [
                {"type": "mode_change", "mode": "DESKTOP_NAV", "label": "Desktop Cube (dry-run)"},
            ])
        else:
            self._emit_frame(False, 0, "IDLE", "none", None, [
                {"type": "mode_change", "mode": "IDLE", "label": "Idle"},
            ])
        time.sleep(0.25)

    def _run_camera_step(self) -> None:
        if self._cap is None or (self._landmarker is None and self._hands is None):
            time.sleep(0.2)
            return

        t0 = time.perf_counter()
        ok, frame = self._cap.read()
        if not ok or frame is None:
            self._send_status("error", "Camera frame read failed; retrying…")
            time.sleep(0.25)
            return

        if self.mirror:
            frame = self._cv2.flip(frame, 1)

        rgb = self._cv2.cvtColor(frame, self._cv2.COLOR_BGR2RGB)
        observations: list[HandObservation] = []

        try:
            if self._backend == "tasks" and self._landmarker is not None:
                ts_ms = int(time.monotonic() * 1000.0)
                if ts_ms <= self._last_video_ts_ms:
                    ts_ms = self._last_video_ts_ms + 1
                self._last_video_ts_ms = ts_ms
                mp_image = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
                result = self._landmarker.detect_for_video(mp_image, ts_ms)
                if result.hand_landmarks:
                    handed_list = result.handedness or []
                    for idx, hand_lm in enumerate(result.hand_landmarks):
                        label = "Right"
                        score = 1.0
                        if idx < len(handed_list) and handed_list[idx]:
                            cls = handed_list[idx][0]
                            label = getattr(cls, "category_name", None) or getattr(cls, "display_name", None) or "Right"
                            score = float(getattr(cls, "score", 1.0))
                        points = [(float(p.x), float(p.y), float(p.z)) for p in hand_lm]
                        observations.append(HandObservation(landmarks=points, handedness=label, score=score))
            elif self._hands is not None:
                rgb.flags.writeable = False
                result = self._hands.process(rgb)
                if result.multi_hand_landmarks:
                    handed_list = result.multi_handedness or []
                    for idx, hand_lm in enumerate(result.multi_hand_landmarks):
                        label = "Right"
                        score = 1.0
                        if idx < len(handed_list) and handed_list[idx].classification:
                            cls = handed_list[idx].classification[0]
                            label = cls.label or "Right"
                            score = float(cls.score)
                        points = [(p.x, p.y, p.z) for p in hand_lm.landmark]
                        observations.append(HandObservation(landmarks=points, handedness=label, score=score))
        except Exception as exc:
            self._send_status("error", f"Tracking error: {exc}")
            time.sleep(0.25)
            return

        now_ms = time.monotonic() * 1000.0
        output = self.engine.process(observations, now_ms)
        self._emit_frame(
            output.hand_present,
            output.hand_count,
            output.mode,
            output.pose,
            output.cursor,
            output.events,
        )

        self._frames += 1
        if self.benchmark and self._frames % 60 == 0:
            elapsed = max(time.monotonic() - self._bench_start, 1e-3)
            fps = self._frames / elapsed
            lat_ms = (time.perf_counter() - t0) * 1000.0
            print(f"[benchmark] fps={fps:.1f} frame_latency={lat_ms:.1f}ms hands={output.hand_count} mode={output.mode}", flush=True)

        # Rate-limit loop to target FPS so laptop CPU stays cool.
        min_period = 1.0 / self.target_fps
        remaining = min_period - (time.perf_counter() - t0)
        if remaining > 0.001:
            time.sleep(remaining)

    def run(self) -> int:
        signal.signal(signal.SIGINT, self.stop)
        signal.signal(signal.SIGTERM, self.stop)

        try:
            while self._running:
                if not self.ipc.connected:
                    self._close_camera()
                    if not self.ipc.connect(timeout=0.5):
                        time.sleep(0.6)
                        continue
                    self._send_status("starting", "Connected to GNOME Shell")
                    if self.dry_run:
                        self._send_status("tracking", "Dry-run active")
                    elif self._active:
                        ok, err = self._open_camera()
                        self._send_status("tracking" if ok else "error", err)

                self._handle_incoming()
                if not self._running:
                    break

                if not self._active:
                    time.sleep(0.15)
                    continue

                if self.dry_run:
                    self._run_dry_run_step(time.monotonic() * 1000.0)
                else:
                    self._run_camera_step()
        finally:
            self._close_camera()
            self.ipc.send({"type": "status", "state": "stopped", "message": "Service stopped"})
            self.ipc.close()
        return 0


def list_cameras() -> list[str]:
    devices = sorted(glob.glob("/dev/video*"))
    for dev in devices:
        print(dev)
    return devices


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Hand Gesture Control vision daemon")
    parser.add_argument("--socket", default=default_socket_path(), help="Unix socket path")
    parser.add_argument("--camera", type=int, default=0, help="Camera index (/dev/videoN)")
    parser.add_argument("--fps", type=int, default=30, help="Max capture FPS (10-60)")
    parser.add_argument("--no-mirror", action="store_true", help="Disable horizontal mirror")
    parser.add_argument("--dry-run", action="store_true", help="Send synthetic test events without a webcam")
    parser.add_argument("--benchmark", action="store_true", help="Print FPS and frame latency every 60 frames")
    parser.add_argument("--list-cameras", action="store_true", help="List detected /dev/video* devices and exit")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.list_cameras:
        list_cameras()
        return 0
    daemon = HandGestureDaemon(
        socket_path=args.socket,
        camera_index=args.camera,
        mirror=not args.no_mirror,
        dry_run=args.dry_run,
        benchmark=args.benchmark,
        target_fps=args.fps,
    )
    return daemon.run()


if __name__ == "__main__":
    sys.exit(main())
