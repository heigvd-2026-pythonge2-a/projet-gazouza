"""Formulas of the ngspice B source (#614): '2*v(in)', '1m*sin(2*pi*50*time)'.

The formula goes into the netlist as written, so it is checked first, with a message a
beginner can act on, instead of an ngspice error after the run:

- only the characters of a formula: no braces, quotes or semicolons, nothing that could
  start another SPICE line;
- balanced parentheses;
- known names only: the functions and constants of ngspice;
- `v(node)` and `v(node1, node2)` name nodes the schematic has (a label, or 0 for the
  ground), and `i(V1)` a voltage source of the schematic.
"""

import re

ALLOWED = re.compile(r"[A-Za-z0-9_.+\-*/^(),<>=!&|?: \t]*")
# A number with its SPICE suffix ('1k', '2.5meg', '1e-3', '.5'): read whole before the names.
NUMBER = re.compile(r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[A-Za-z]*")
NAME = re.compile(r"[A-Za-z_]\w*")
PROBE = re.compile(r"([vViI])\s*\(([^()]*)\)")

FUNCTIONS = {
    "abs", "acos", "acosh", "asin", "asinh", "atan", "atanh", "ceil", "cos", "cosh", "exp",
    "floor", "int", "ln", "log", "log10", "max", "min", "nint", "pow", "pwr", "sgn", "sin",
    "sinh", "sqrt", "tan", "tanh", "u", "u2", "uramp",
}  # fmt: skip
CONSTANTS = {"time", "pi", "temper", "hertz"}


class ExpressionError(ValueError):
    """A formula ngspice would refuse. `variant` and `params` go into the Diagnostic."""

    def __init__(self, variant: str, message: str, **params: str) -> None:
        super().__init__(message)
        self.variant = variant
        self.params = params


def check_expression(text: str, nodes: set[str], sources: set[str]) -> None:
    """Raise ExpressionError if `text` is not a formula ngspice can compute here.

    `nodes`: the node names of the schematic (labels), lower case, '0' included.
    `sources`: the names of its voltage sources, lower case.
    """
    if not ALLOWED.fullmatch(text):
        char = next(c for c in text if not ALLOWED.fullmatch(c))
        raise ExpressionError(
            "expression_char", f"le caractère « {char} » n'a pas sa place dans une formule.",
            char=char,
        )  # fmt: skip
    depth = 0
    for char in text:
        depth += {"(": 1, ")": -1}.get(char, 0)
        if depth < 0:
            break
    if depth != 0:
        raise ExpressionError("expression_parens", "les parenthèses ne vont pas par paires.")

    for match in PROBE.finditer(text):
        kind, args = match[1].lower(), [a.strip() for a in match[2].split(",")]
        if kind == "v":
            if not 1 <= len(args) <= 2:
                raise ExpressionError(
                    "expression_probe", f"« {match[0]} » : v() prend un ou deux nœuds.",
                    probe=match[0],
                )  # fmt: skip
            for node in args:
                if node.lower() not in nodes:
                    raise ExpressionError(
                        "expression_node",
                        f"le nœud « {node} » n'existe pas : nomme-le avec une étiquette.",
                        node=node,
                    )
        elif len(args) != 1 or args[0].lower() not in sources:
            raise ExpressionError(
                "expression_source",
                f"« {match[0]} » : i() prend le nom d'une source de tension du schéma.",
                probe=match[0],
            )
    _check_names(PROBE.sub("0", text))


def _check_names(text: str) -> None:
    """Every word is a number, a function followed by '(' or a constant."""
    position = 0
    while position < len(text):
        number = NUMBER.match(text, position)
        if number:
            position = number.end()
            continue
        name = NAME.match(text, position)
        if not name:
            position += 1
            continue
        word = name[0]
        called = text[name.end() :].lstrip().startswith("(")
        known = word.lower() in (FUNCTIONS if called else CONSTANTS)
        if not known:
            raise ExpressionError(
                "expression_name", f"« {word} » n'est pas connu dans une formule.", name=word
            )
        position = name.end()
