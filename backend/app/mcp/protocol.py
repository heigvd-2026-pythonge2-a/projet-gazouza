"""The MCP protocol over stdio: JSON-RPC 2.0 messages, one per line, UTF-8.

Only what a tools-and-resources server needs: `initialize`, `ping`, `tools/list`, `tools/call`,
`resources/list`, `resources/read`. Notifications (no `id`) get no answer. Spec:
https://modelcontextprotocol.io/specification (transport "stdio", lifecycle, tools, resources).
"""

import contextlib
import json
import logging
import math
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import IO, Any

from app.api.text import has_invalid_text

logger = logging.getLogger(__name__)

# Newest first: the server answers with the client's version if it knows it, else the newest.
PROTOCOL_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
RESOURCE_NOT_FOUND = -32002

# A line longer than this is refused without being parsed (a schematic is a few hundred kB).
MAX_MESSAGE_BYTES = 16 * 1024 * 1024


class ToolError(Exception):
    """A tool could not do its work: the message goes back to the AI (`isError: true`)."""


@dataclass
class Tool:
    name: str
    title: str
    description: str
    input_schema: dict[str, Any]
    handler: Callable[[dict[str, Any]], dict[str, Any]]
    read_only: bool = True

    def describe(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "inputSchema": self.input_schema,
            "annotations": {"readOnlyHint": self.read_only, "openWorldHint": False},
        }


@dataclass
class Resource:
    uri: str
    name: str
    description: str
    mime_type: str
    read: Callable[[], str]


@dataclass
class Server:
    name: str
    version: str
    instructions: str
    tools: dict[str, Tool] = field(default_factory=dict)
    resources: dict[str, Resource] = field(default_factory=dict)

    def add_tool(self, tool: Tool) -> None:
        self.tools[tool.name] = tool

    def add_resource(self, resource: Resource) -> None:
        self.resources[resource.uri] = resource

    # --- One message ---------------------------------------------------------------------

    def handle_line(self, line: bytes) -> dict[str, Any] | None:
        """The answer to one line of input, or None (a notification, or an empty line)."""
        if not line.strip():
            return None
        if len(line) > MAX_MESSAGE_BYTES:
            return error(None, INVALID_REQUEST, "Message too large")
        try:
            message = json.loads(line.decode("utf-8"))
        except (ValueError, RecursionError) as exc:
            # Not UTF-8, not JSON, a number of thousands of digits, or brackets nested too deep:
            # none of them may stop the server (#765).
            return error(None, PARSE_ERROR, f"Parse error: {exc}")
        if has_invalid_text(line):  # the answer could not quote it
            return error(
                _writable_id(message), INVALID_REQUEST, "Invalid Unicode character in the message"
            )
        return self.handle(message)

    def handle(self, message: Any) -> dict[str, Any] | None:
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            return error(None, INVALID_REQUEST, "Expected one JSON-RPC 2.0 object per line")
        method = message.get("method")
        if "id" not in message:  # a notification ("notifications/initialized"...): no answer
            return None
        request_id = message["id"]
        if not isinstance(method, str):
            return error(request_id, INVALID_REQUEST, "Missing method")
        params = message.get("params") or {}
        if not isinstance(params, dict):
            return error(request_id, INVALID_PARAMS, "params must be an object")
        handlers: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
            "initialize": self._initialize,
            "ping": lambda _: {},
            "tools/list": lambda _: {"tools": [t.describe() for t in self.tools.values()]},
            "tools/call": self._call_tool,
            "resources/list": self._list_resources,
            "resources/read": self._read_resource,
        }
        handler = handlers.get(method)
        if handler is None:
            return error(request_id, METHOD_NOT_FOUND, f"Method not found: {method}")
        try:
            return {"jsonrpc": "2.0", "id": request_id, "result": handler(params)}
        except _ProtocolError as exc:
            return error(request_id, exc.code, str(exc))
        except Exception:  # never let one request stop the server
            logger.exception("Request %r failed", method)
            return error(request_id, INTERNAL_ERROR, "Internal error (see the server log)")

    def _initialize(self, params: dict[str, Any]) -> dict[str, Any]:
        asked = params.get("protocolVersion")
        version = asked if asked in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0]
        return {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": False}, "resources": {}},
            "serverInfo": {"name": self.name, "version": self.version},
            "instructions": self.instructions,
        }

    def _call_tool(self, params: dict[str, Any]) -> dict[str, Any]:
        name = params.get("name")
        if not isinstance(name, str):  # a list is not even a key of the dict (TypeError)
            raise _ProtocolError(INVALID_PARAMS, "name must be a string")
        tool = self.tools.get(name)
        if tool is None:
            raise _ProtocolError(INVALID_PARAMS, f"Unknown tool: {params.get('name')!r}")
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            raise _ProtocolError(INVALID_PARAMS, "arguments must be an object")
        try:
            result = tool.handler(arguments)
        except ToolError as exc:
            # An error the AI can act on (wrong argument, unreadable file): a tool result, so
            # that the model reads it, not a protocol error.
            return {"content": [{"type": "text", "text": str(exc)}], "isError": True}
        try:
            text = to_json(result)
        except ValueError:  # JSON has no NaN: a diverging simulation must not break it
            result = json_safe(result)
            text = to_json(result)
        # structuredContent is the tool's own object, not a copy (list_components gives its
        # cached list, #541): do not modify it, the JSON already written would be wrong too.
        return _ToolResult(
            {
                "content": [{"type": "text", "text": text}],
                "structuredContent": result,
                "isError": False,
            },
            text,
        )

    def _list_resources(self, _params: dict[str, Any]) -> dict[str, Any]:
        return {
            "resources": [
                {
                    "uri": r.uri,
                    "name": r.name,
                    "description": r.description,
                    "mimeType": r.mime_type,
                }
                for r in self.resources.values()
            ]
        }

    def _read_resource(self, params: dict[str, Any]) -> dict[str, Any]:
        uri = params.get("uri")
        if not isinstance(uri, str):
            raise _ProtocolError(INVALID_PARAMS, "uri must be a string")
        resource = self.resources.get(uri)
        if resource is None:
            raise _ProtocolError(RESOURCE_NOT_FOUND, f"Resource not found: {params.get('uri')!r}")
        return {
            "contents": [
                {"uri": resource.uri, "mimeType": resource.mime_type, "text": resource.read()}
            ]
        }

    # --- The loop ------------------------------------------------------------------------

    def serve(self, stdin: IO[bytes], stdout: IO[bytes]) -> None:
        """Answer each line of `stdin` on `stdout` until the client closes `stdin`.

        Only protocol messages may go to stdout: anything a library prints while a tool runs
        is sent to stderr instead.
        """
        while line := stdin.readline(MAX_MESSAGE_BYTES + 1):  # never more in memory
            if len(line) > MAX_MESSAGE_BYTES and not line.endswith(b"\n"):
                _skip_rest_of_line(stdin)
                answer: dict[str, Any] | None = error(None, INVALID_REQUEST, "Message too large")
            else:
                with contextlib.redirect_stdout(sys.stderr):
                    answer = self.handle_line(line)
            if answer is not None:
                stdout.write(encode(answer) + b"\n")
                stdout.flush()


def _writable_id(message: Any) -> int | str | None:
    """The `id` of a message with an invalid character, so that the client finds its request.
    None if it is not an id (true is an int for Python), or has that character itself."""
    request_id = message.get("id") if isinstance(message, dict) else None
    if isinstance(request_id, str):
        try:
            request_id.encode("utf-8")
        except UnicodeEncodeError:
            return None
        return request_id
    if isinstance(request_id, int) and not isinstance(request_id, bool):
        return request_id
    return None


def _skip_rest_of_line(stdin: IO[bytes]) -> None:
    """Read and drop what is left of a line too long to keep, up to its line break."""
    while chunk := stdin.readline(MAX_MESSAGE_BYTES):
        if chunk.endswith(b"\n"):
            return


class _ToolResult(dict[str, Any]):
    """The result of a tool, with `structuredContent` already written as JSON (`text`, which
    is also the text content): `encode` copies it instead of serializing the result again."""

    def __init__(self, result: dict[str, Any], text: str) -> None:
        super().__init__(result)
        self.text = text


class _ProtocolError(Exception):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code


def json_safe(value: Any) -> Any:
    """`value` with every NaN or infinity replaced by None: JSON has neither."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {key: json_safe(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [json_safe(item) for item in value]
    return value


def to_json(value: Any) -> str:
    """`value` as JSON text, as every answer writes it. allow_nan=False: never write NaN, which
    is not JSON (raises ValueError)."""
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def encode(message: dict[str, Any]) -> bytes:
    """One answer as UTF-8 JSON.

    The result of a tool is serialized once (#534): its `structuredContent` is left out of the
    message, then its JSON, already written for the text content, is put back in its place.
    The bytes are the same as serializing the whole message. "replace": a character UTF-8 cannot
    write (from a file name, for example) becomes '?' rather than stopping the server.
    """
    result = message.get("result")
    if not isinstance(result, _ToolResult):
        return to_json(message).encode("utf-8", "replace")
    # The message is written with an empty object in place of structuredContent, then the JSON
    # is put in that hole: the last `"structuredContent": {}` of the text, since only
    # `"isError"` follows it (a dict keeps its order) and the quotes inside the text content
    # are escaped (").
    hole = {**result, "structuredContent": {}}
    head, _, tail = to_json({**message, "result": hole}).rpartition('"structuredContent": {}')
    return (head + '"structuredContent": ' + result.text + tail).encode("utf-8", "replace")


def error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}
