from __future__ import annotations

import argparse

from harness.server import run_server


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="python3 -m harness",
        description="H.E.L.I.O.S. — Local Superintelligence Shell",
    )
    sub = parser.add_subparsers(dest="cmd")

    ui_p = sub.add_parser("ui", help="启动 H.E.L.I.O.S. 本地全息界面")
    ui_p.add_argument("--host", default="127.0.0.1")
    ui_p.add_argument("--port", type=int, default=8787)

    args = parser.parse_args()
    host = getattr(args, "host", "127.0.0.1")
    port = getattr(args, "port", 8787)
    run_server(host=host, port=port)


if __name__ == "__main__":
    main()
