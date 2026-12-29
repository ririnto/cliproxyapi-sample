"""Run FreeHand and report the foreground interactive session to Herdr."""

import json
import os
import re
import socket
import sys
import threading
import time
from contextlib import ExitStack
from functools import partial, wraps
from pathlib import Path

SOURCE = "freehand"


def request(socket_path, method, params):
    try:
        with socket.socket(socket.AF_UNIX) as stream:
            stream.settimeout(0.15)
            stream.connect(socket_path)
            message = {"id": SOURCE, "method": method, "params": params}
            stream.sendall(json.dumps(message).encode() + b"\n")
            with stream.makefile("rb") as response:
                reply = json.loads(response.readline(65536))
                return isinstance(reply, dict) and "result" in reply
    except (OSError, ValueError, RecursionError):
        return False


def pane_name(cwd, pane_id):
    suffix = re.sub(r"[^a-z0-9]+", "-", pane_id.lower()).strip("-")
    room = 32 - len("freehand--") - len(suffix)
    directory = re.sub(r"[^a-z0-9]+", "-", cwd.name.lower()).strip("-")
    return f"freehand-{directory[:room].rstrip('-') or 'root'}-{suffix}"


def interactive(original, *args, **kwargs):
    try:
        from freehand import tui, ui

        open_session = ui.Interactive.open
        handlers = (
            (ui.Interactive, "send", "working"),
            (tui.InputArea, "read", "idle"),
            (tui, "wait", "working"),
            (tui, "select", "blocked"),
            (tui, "ask", "blocked"),
        )
        for owner, attr, _ in handlers:
            getattr(owner, attr)
    except (ImportError, AttributeError):
        print("freehand: This FreeHand UI does not support Herdr reporting.", file=sys.stderr)
        return original(*args, **kwargs)

    pane_id = os.environ["HERDR_PANE_ID"]
    socket_path = os.environ["HERDR_SOCKET_PATH"]
    identity = {"source": SOURCE, "agent": "freehand", "pane_id": pane_id}
    name = pane_name(Path.cwd(), pane_id)
    gate = threading.Lock()
    active = {"blocked": 0, "working": 0, "idle": 0}
    closed = display_reported = False
    session_dir = last = None
    seq = 0

    def report(state):
        nonlocal last, seq, display_reported
        if closed or (state is None and not seq):
            return
        current = (state, session_dir)
        if current != last:
            seq = max(time.time_ns(), seq + 1)
            params = {**identity, "seq": seq}
            if state is None:
                request(socket_path, "pane.release_agent", params)
                return
            params["state"] = state
            if session_dir is not None:
                params.update(
                    agent_session_id=session_dir.name,
                    agent_session_path=str(session_dir),
                    resume_argv=["freehand", "--resume", session_dir.name],
                )
            last = current if request(socket_path, "pane.report_agent", params) else None
        if last and session_dir and not display_reported:
            display_reported = request(socket_path, "pane.report_metadata", {
                **identity, "source": SOURCE + ":display", "applies_to_source": SOURCE,
                "display_agent": name,
            })

    def update():
        for state, count in active.items():
            if count:
                report(state)
                return
        if last is not None:
            report("unknown")

    def during(func, state):
        @wraps(func)
        def wrapped(*a, **kw):
            with gate:
                active[state] += 1
                update()
            try:
                return func(*a, **kw)
            finally:
                with gate:
                    active[state] -= 1
                    update()

        return wrapped

    @wraps(open_session)
    def selected(app, *a, **kw):
        nonlocal session_dir
        result = open_session(app, *a, **kw)
        with gate:
            session_dir = Path(app.dir).absolute()
            update()
        return result

    with ExitStack() as patches:
        patches.callback(setattr, ui.Interactive, "open", open_session)
        ui.Interactive.open = selected
        for owner, attr, state in handlers:
            func = getattr(owner, attr)
            patches.callback(setattr, owner, attr, func)
            setattr(owner, attr, during(func, state))
        try:
            return original(*args, **kwargs)
        finally:
            with gate:
                report(None)
                closed = True


def foreground():
    try:
        return sys.stdin.isatty() and sys.stdout.isatty() and os.tcgetpgrp(0) == os.getpgrp()
    except OSError:
        return False


def main():
    launcher = Path(sys.executable).with_name("freehand")
    if not foreground():
        os.execv(launcher, ["freehand", *sys.argv[1:]])

    try:
        from freehand import cli
        from freehand.pip_updates import using_installation
    except ImportError:
        os.execv(launcher, ["freehand", *sys.argv[1:]])

    with using_installation():
        original = getattr(cli, "run_interactive", None)
        if original is None:
            return cli.main()
        cli.run_interactive = partial(interactive, original)
        try:
            return cli.main()
        finally:
            cli.run_interactive = original


if __name__ == "__main__":
    sys.exit(main())
