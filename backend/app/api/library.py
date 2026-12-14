"""GET /api/library: the component library, for the editor's palette and inspector."""

import threading
from typing import Any

from fastapi import APIRouter, Response
from pydantic import TypeAdapter

from app.models import LibraryComponent
from app.netlist.library import ComponentType, get_library

router = APIRouter()

PUBLIC_FIELDS = set(LibraryComponent.model_fields)
PUBLIC_LIBRARY = TypeAdapter(list[LibraryComponent])

# The public view of the last library seen, built once (#534): get_library() is cached and
# returns a new dict only when a model file is installed (its cache is cleared then).
_public: tuple[dict[str, ComponentType], bytes, list[Any]] | None = None
# Requests run in a thread pool: the view is built and stored by one thread at a time.
_public_lock = threading.Lock()


def _public_view() -> tuple[bytes, list[Any]]:
    """The public components of the current library: as JSON, and as JSON-ready values."""
    global _public
    with _public_lock:
        current = get_library()
        public = _public
        if public is None or public[0] is not current:
            components = [
                LibraryComponent.model_validate(component.model_dump(include=PUBLIC_FIELDS))
                for component in current.values()
            ]
            public = (
                current,
                PUBLIC_LIBRARY.dump_json(components),
                PUBLIC_LIBRARY.dump_python(components, mode="json"),
            )
            _public = public
    return public[1], public[2]


def library_json_ready() -> list[Any]:
    """GET /api/library as plain JSON values (for the MCP server). Cached: do not modify it."""
    return _public_view()[1]


# Returning the JSON already built skips FastAPI's validation of the response at each call;
# `response_model` keeps the schema of the route in the OpenAPI document.
@router.get("/api/library", response_model=list[LibraryComponent])
def library() -> Response:
    """Every component type: pins and parameters (with defaults and labels), sorted by type.

    The SPICE templates and models stay in the backend: they are not part of the contract.
    """
    return Response(content=_public_view()[0], media_type="application/json")
