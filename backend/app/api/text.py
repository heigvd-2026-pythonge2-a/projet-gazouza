"""Text no answer could carry: half of a UTF-16 pair alone ("\\ud800"), which JSON lets through
but UTF-8 cannot write. Refused in the request, instead of a crash when the answer, or the
netlist file, quotes it (#765)."""

import json
import re

from fastapi import HTTPException, Request

# How such a character reaches json.loads(): escaped, as the bytes ED A0 80 to ED BF BF (never in
# valid UTF-8), or in a UTF-16 body, which has zero bytes (never in a JSON text in UTF-8). A valid
# pair ("\ud83d\ude00") matches too, so this only says where a closer look is needed.
MAYBE_SURROGATE = re.compile(rb"\\u[dD][89a-fA-F]|\xed[\xa0-\xbf]|\x00")


def has_invalid_text(body: bytes) -> bool:
    """True if the JSON `body` has a text that UTF-8 cannot write. False if it is not JSON:
    the reader of the body says it."""
    if not MAYBE_SURROGATE.search(body):
        return False
    try:
        json.dumps(json.loads(body), ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError:
        return True
    except (ValueError, RecursionError):
        return False
    return False


async def refuse_invalid_text(request: Request) -> None:
    """For every route: HTTP 422 for a body with such a text. A GET has none: do not wait for it."""
    if request.method == "POST" and has_invalid_text(await request.body()):
        raise HTTPException(422, "Le texte contient un caractère Unicode invalide.")
