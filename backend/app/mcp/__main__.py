"""`uv run python -m app.mcp`: the Psice MCP server on stdin / stdout (#430)."""

import logging
import sys

from app.mcp.tools import create_server


def main() -> None:
    # stdout carries the protocol only: the log goes to stderr, which the AI client keeps.
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING, format="psice-mcp: %(message)s")
    create_server().serve(sys.stdin.buffer, sys.stdout.buffer)


if __name__ == "__main__":
    main()
