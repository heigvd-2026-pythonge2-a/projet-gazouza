"""`.param` of an LTspice file: replace `{R}` or `{2*R}` in the values by a number.

A lab file often writes `.param R=10k` and `{R}` as the value of several resistors: the import
computes each value once and writes the number in the component, so the circuit still simulates.
The parameters themselves are not kept, though a Psice schematic can have some (#612).

Only plain arithmetic is understood: SPICE numbers ("4.7k"), other parameters, `+ - * /` and
brackets. Anything else (functions, `time`, a parameter set by `.step`) is left as it is, and
the netlist then reports the value as invalid, as before.
"""

import math
import re

from app.netlist.values import InvalidValueError, parse_value

MAX_EXPRESSION = 200  # characters: a value of a student schematic is short
TOKEN = re.compile(
    r"\s*(?:(?P<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[A-Za-zµμ]*)"
    r"|(?P<name>[A-Za-z_]\w*)|(?P<op>[-+*/()]))"
)
BRACES = re.compile(r"\{([^{}]*)\}")
DEFINITION = re.compile(r"([A-Za-z_]\w*)=(\{[^{}]*\}|[^\s{}]+)")


class UnresolvedError(ValueError):
    """The expression uses something else than numbers, parameters and + - * /."""


def _tokens(text: str) -> list[tuple[str, str]]:
    if len(text) > MAX_EXPRESSION:
        raise UnresolvedError(text)
    tokens, position = [], 0
    text = text.rstrip()
    while position < len(text):
        match = TOKEN.match(text, position)
        if match is None:
            raise UnresolvedError(text)
        kind = match.lastgroup or ""
        tokens.append((kind, match[kind]))
        position = match.end()
    return tokens


def evaluate(text: str, params: dict[str, float]) -> float:
    """'2*R + 1k' with R = 10e3 -> 21000.0. Names ignore the case. Raises UnresolvedError."""
    tokens = _tokens(text)
    by_name = {name.lower(): value for name, value in params.items()}
    position = 0

    def peek() -> str:
        return tokens[position][1] if position < len(tokens) else ""

    def take() -> tuple[str, str]:
        nonlocal position
        if position >= len(tokens):
            raise UnresolvedError(text)
        position += 1
        return tokens[position - 1]

    def expression() -> float:
        value = term()
        while peek() in ("+", "-"):
            value = value + term() if take()[1] == "+" else value - term()
        return value

    def term() -> float:
        value = factor()
        while peek() in ("*", "/"):
            if take()[1] == "*":
                value *= factor()
            else:
                divisor = factor()
                if divisor == 0:
                    raise UnresolvedError(text)
                value /= divisor
        return value

    def factor() -> float:
        kind, token = take()
        if token in ("+", "-"):
            return factor() if token == "+" else -factor()
        if token == "(":
            value = expression()
            if take()[1] != ")":
                raise UnresolvedError(text)
            return value
        if kind == "number":
            try:  # LTspice accepts 'µ' (micro sign) and 'μ' (Greek mu) for micro
                return parse_value(token.replace("µ", "u").replace("μ", "u"))
            except InvalidValueError:
                raise UnresolvedError(text) from None
        if kind == "name" and token.lower() in by_name:
            return by_name[token.lower()]
        raise UnresolvedError(text)

    value = expression()
    if position != len(tokens) or not math.isfinite(value):
        raise UnresolvedError(text)
    return value


def read_params(directives: list[str]) -> tuple[dict[str, float], list[str]]:
    """The `.param` directives -> {name: value}, and the definitions not understood.

    `.param R=10k C = 1n` and `.param G={2*R}` are accepted; a parameter may use the ones
    defined before it, as in LTspice.
    """
    params: dict[str, float] = {}
    unresolved: list[str] = []
    for directive in directives:
        command, _, rest = directive.partition(" ")
        if command.lower() not in (".param", ".params"):
            continue
        # "R = 10k" -> "R=10k"; a value is one word or "{...}", spaces allowed inside.
        rest = re.sub(r"\s*=\s*", "=", rest)
        for match in DEFINITION.finditer(rest):
            try:
                params[match[1]] = evaluate(match[2].strip("{}"), params)
            except UnresolvedError:
                unresolved.append(match[0])
        if DEFINITION.sub("", rest).strip():  # words that are not "name=value"
            unresolved.append(DEFINITION.sub("", rest).strip())
    return params, unresolved


def number_text(value: float) -> str:
    """21000.0 -> '21000', 1e-08 -> '1e-08': a text parse_value reads back exactly."""
    return repr(int(value)) if value.is_integer() and abs(value) < 1e15 else repr(value)


def substitute(text: str, params: dict[str, float]) -> str:
    """'{R}' -> '10000', 'SINE(0 {A} 1k)' -> 'SINE(0 2 1k)'. Unknown braces stay as they are."""

    def replace(match: re.Match[str]) -> str:
        try:
            return number_text(evaluate(match[1], params))
        except UnresolvedError:
            return match[0]

    return BRACES.sub(replace, text)
