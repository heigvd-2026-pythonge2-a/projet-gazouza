"""MCP server: lets an AI assistant (Claude Code, Claude Desktop...) use the Psice backend (#430).

Owner: Damien. Run with `uv run python -m app.mcp` (from `backend/`); the AI client starts it
and talks to it over stdin / stdout (`stdio` transport).

No business logic here: the tools call the same functions as the HTTP routes and return their
answers (`Diagnostic`, netlist...), so the API contract is unchanged. The protocol (JSON-RPC
2.0, one message per line) is implemented with the standard library only: no `mcp` dependency.
"""
