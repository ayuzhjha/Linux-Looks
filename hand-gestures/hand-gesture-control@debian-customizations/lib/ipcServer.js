import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

export function getDefaultSocketPath() {
    const runtime = GLib.get_user_runtime_dir() || `/run/user/${GLib.get_user_name()}`;
    return GLib.build_filenamev([runtime, 'hand-gesture-control.sock']);
}

/**
 * User-private Unix domain socket server (JSON-lines protocol).
 * Runs inside GNOME Shell without blocking the main loop.
 */
export class GestureIpcServer {
    constructor({socketPath, onMessage, onConnect, onDisconnect}) {
        this._socketPath = socketPath || getDefaultSocketPath();
        this._onMessage = onMessage;
        this._onConnect = onConnect;
        this._onDisconnect = onDisconnect;

        this._service = null;
        this._incomingId = 0;
        this._activeConn = null;
        this._dataStream = null;
        this._cancellable = null;
        this._destroyed = false;
    }

    get socketPath() {
        return this._socketPath;
    }

    get connected() {
        return this._activeConn !== null;
    }

    start() {
        this.stop();
        this._destroyed = false;

        try {
            if (GLib.file_test(this._socketPath, GLib.FileTest.EXISTS)) {
                GLib.unlink(this._socketPath);
            }

            const addr = Gio.UnixSocketAddress.new(this._socketPath);
            this._service = new Gio.SocketService();
            this._service.add_address(
                addr,
                Gio.SocketType.STREAM,
                Gio.SocketProtocol.DEFAULT,
                null
            );

            // Restrict socket access to the current user (0600).
            try {
                GLib.chmod(this._socketPath, 0o600);
            } catch (e) {
                console.warn(`[HGC] Could not chmod socket: ${e.message}`);
            }

            this._incomingId = this._service.connect('incoming', (_svc, conn) => {
                this._acceptConnection(conn);
                return true;
            });
            this._service.start();
            return true;
        } catch (e) {
            console.error(`[HGC] Failed to start IPC server: ${e.message}`);
            this.stop();
            return false;
        }
    }

    _acceptConnection(conn) {
        this._closeClient(false);

        this._activeConn = conn;
        this._cancellable = new Gio.Cancellable();
        this._dataStream = new Gio.DataInputStream({
            base_stream: conn.get_input_stream(),
            close_base_stream: false,
        });

        this._onConnect?.();
        this._readNextLine();
    }

    _readNextLine() {
        if (this._destroyed || !this._dataStream || !this._cancellable) return;
        this._dataStream.read_line_async(
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (stream, res) => {
                if (this._destroyed || stream !== this._dataStream) return;
                try {
                    const [bytes] = stream.read_line_finish(res);
                    if (bytes === null) {
                        this._closeClient(true);
                        return;
                    }
                    const line = decoder.decode(bytes).trim();
                    if (line) {
                        try {
                            const msg = JSON.parse(line);
                            if (msg && typeof msg === 'object') {
                                this._onMessage?.(msg);
                            }
                        } catch (parseErr) {
                            console.warn(`[HGC] Ignoring malformed IPC JSON: ${parseErr.message}`);
                        }
                    }
                    this._readNextLine();
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        this._closeClient(true);
                    }
                }
            }
        );
    }

    send(payload) {
        if (!this._activeConn || this._activeConn.is_closed()) return false;
        try {
            const out = this._activeConn.get_output_stream();
            const raw = encoder.encode(`${JSON.stringify(payload)}\n`);
            out.write_all(raw, null);
            return true;
        } catch (_e) {
            this._closeClient(true);
            return false;
        }
    }

    _closeClient(notify) {
        const hadConn = this._activeConn !== null;
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        if (this._dataStream) {
            try {
                this._dataStream.close(null);
            } catch (_e) {
                // ignore
            }
            this._dataStream = null;
        }
        if (this._activeConn) {
            try {
                this._activeConn.close(null);
            } catch (_e) {
                // ignore
            }
            this._activeConn = null;
        }
        if (notify && hadConn) {
            this._onDisconnect?.();
        }
    }

    stop() {
        this._destroyed = true;
        this._closeClient(false);

        if (this._service) {
            if (this._incomingId) {
                try {
                    this._service.disconnect(this._incomingId);
                } catch (_e) {
                    // ignore
                }
                this._incomingId = 0;
            }
            try {
                this._service.stop();
                this._service.close();
            } catch (_e) {
                // ignore
            }
            this._service = null;
        }

        try {
            if (GLib.file_test(this._socketPath, GLib.FileTest.EXISTS)) {
                GLib.unlink(this._socketPath);
            }
        } catch (_e) {
            // ignore
        }
    }
}
