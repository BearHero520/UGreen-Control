#!/usr/bin/env python3
"""Minimal Unix-socket client used by the non-root API layer to invoke
allowlisted hardware actions on priv_helper.py.
"""

from __future__ import annotations

import argparse
import json
import socket
import sys

MAX_RESPONSE_BYTES = 4 * 1024 * 1024


def main() -> int:
    parser = argparse.ArgumentParser(description="UGreenLED privileged helper client")
    parser.add_argument("--socket", required=True, help="AF_UNIX socket path")
    parser.add_argument("--action", required=True, help="Allowlisted action name")
    parser.add_argument("--request-id", default="", help="Optional X-Request-ID")
    parser.add_argument("--timeout", type=float, default=35.0, help="Socket timeout seconds")
    parser.add_argument(
        "--param",
        action="append",
        default=[],
        help="Parameter in key=value form (repeatable)",
    )
    args = parser.parse_args()

    params: dict[str, str] = {}
    for item in args.param:
        if "=" not in item:
            print('{"ok":false,"error":"invalid client parameter format"}')
            return 2
        key, value = item.split("=", 1)
        params[key] = value

    payload = (
        json.dumps(
            {
                "action": args.action,
                "request_id": args.request_id,
                "params": params,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        + "\n"
    ).encode("utf-8")

    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(args.timeout)
            sock.connect(args.socket)
            sock.sendall(payload)
            chunks: list[bytes] = []
            total = 0
            while total < MAX_RESPONSE_BYTES:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
                total += len(chunk)
                if b"\n" in chunk:
                    break
    except OSError:
        print('{"ok":false,"error":"privileged hardware helper unavailable"}')
        return 75

    raw = b"".join(chunks).split(b"\n", 1)[0]
    if not raw:
        print('{"ok":false,"error":"empty privileged helper response"}')
        return 72

    try:
        envelope = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        print('{"ok":false,"error":"invalid privileged helper response"}')
        return 72

    response = envelope.get("response")
    if not isinstance(response, str) or not response:
        response = '{"ok":false,"error":"empty privileged helper payload"}'
    print(response)

    rc = envelope.get("handler_rc", 0 if envelope.get("ok") else 1)
    try:
        return int(rc)
    except (TypeError, ValueError):
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
