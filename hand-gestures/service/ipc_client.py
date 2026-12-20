"""Resilient non-blocking Unix domain socket JSON-lines client."""

from __future__ import annotations

import json
import os
import socket
from typing import Any


def default_socket_path() -> str:
    runtime = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    return os.path.join(runtime, "hand-gesture-control.sock")


class UnixIpcClient:
    """Connects to the GNOME Shell extension Unix socket server."""

    def __init__(self, socket_path: str | None = None) -> None:
        self.socket_path = socket_path or default_socket_path()
        self._sock: socket.socket | None = None
        self._rx_buf = b""

    @property
    def connected(self) -> bool:
        return self._sock is not None

    def connect(self, timeout: float = 0.5) -> bool:
        self.close()
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        try:
            sock.connect(self.socket_path)
            sock.setblocking(False)
            self._sock = sock
            self._rx_buf = b""
            return True
        except OSError:
            sock.close()
            return False

    def send(self, payload: dict[str, Any]) -> bool:
        if not self._sock:
            return False
        data = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        try:
            self._sock.sendall(data)
            return True
        except BlockingIOError:
            return False
        except OSError:
            self.close()
            return False

    def poll_messages(self) -> list[dict[str, Any]]:
        """Reads all complete JSON-line messages currently available."""
        if not self._sock:
            return []
        messages: list[dict[str, Any]] = []
        while True:
            try:
                chunk = self._sock.recv(4096)
                if not chunk:
                    self.close()
                    break
                self._rx_buf += chunk
            except BlockingIOError:
                break
            except OSError:
                self.close()
                break

        while b"\n" in self._rx_buf:
            line, self._rx_buf = self._rx_buf.split(b"\n", 1)
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line.decode("utf-8"))
                if isinstance(msg, dict):
                    messages.append(msg)
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue
        return messages

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None
            self._rx_buf = b""
