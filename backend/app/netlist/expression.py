"""Formulas of the ngspice B source (#614): '2*v(in)', '1m*sin(2*pi*50*time)'.

The formula goes into the netlist as written, so it is checked first, with a message a
beginner can act on, instead of an ngspice error after the run:

- only the characters of a formula: no braces, quotes or semicolons, nothing that could
  start another SPICE line;
- not empty, and balanced parentheses;
- known names only: the functions and constants of ngspice;
- built like a formula: an operator between two terms, none at the end, a number written
  alone ('2*pi', not '2pi', which ngspice reads as 2 pico);
- `v(node)` and `v(node1, node2)` name nodes the schematic has (a label, or 0 for the
  ground), and `i(V1)` a voltage source of the schematic.

The same checks apply to a component value written as a formula between braces, `{2*Rbase}`,
and to the value of a parameter of the schematic (#612). ngspice computes these once, before
the simulation: no v(), i() or time, and fewer functions (checked with ngspice 47).
"""

import re

from app.netlist.values import InvalidValueError, parse_value

ALLOWED = re.compile(r"[A-Za-z0-9_.+\-*/^(),<>=!&|?: \t]*")
# A number with the letters stuck to it ('1k', '2.5meg', '1e-3', '.5', '2pi'): read whole
# before the names, then the letters are checked against the SPICE suffixes.
NUMBER = re.compile(r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?P<letters>[A-Za-z]*)")
SUFFIXES = {"", "f", "p", "n", "u", "m", "k", "meg", "g", "t", "mil"}
# ASCII only: `\w` would also match "é" or "µ" (review of #717).
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# v(...) or i(...), not the end of a longer name ('deriv(in)', 'div(in, 2)').
PROBE = re.compile(r"(?<![A-Za-z0-9_])([vViI])\s*\(([^()]*)\)")
# Operators between two terms. Two-character ones are read first ('<=' is not '<' then '=').
BINARY = ("**", "<=", ">=", "==", "!=", "&&", "||", "+", "-", "*", "/", "^", "<", ">", "?", ":")
UNARY = ("+", "-", "!")

FUNCTIONS = {
    "abs", "acos", "acosh", "asin", "asinh", "atan", "atanh", "ceil", "cos", "cosh", "exp",
    "floor", "int", "ln", "log", "log10", "max", "min", "nint", "pow", "pwr", "sgn", "sin",
    "sinh", "sqrt", "tan", "tanh", "u", "u2", "uramp",
}  # fmt: skip
CONSTANTS = {"time", "pi", "temper", "hertz"}
# What a .param formula knows besides its parameters: ngspice 47 refuses u(), u2(), uramp(),
# pi and temper there ("Paramètre « pi » non défini").
VALUE_FUNCTIONS = FUNCTIONS - {"u", "u2", "uramp"}
# A parameter cannot take these names: the formulas of the B sources would mix them up.
RESERVED_NAMES = FUNCTIONS | CONSTANTS


class ExpressionError(ValueError):
    """A formula ngspice would refuse. `variant` and `params` go into the Diagnostic."""

    def __init__(self, variant: str, message: str, **params: str) -> None:
        super().__init__(message)
        self.variant = variant
        self.params = params


def check_expression(
    text: str, nodes: set[str], sources: set[str], parameters: set[str] | None = None
) -> None:
    """Raise ExpressionError if `text` is not a formula ngspice can compute here.

    `nodes`: the node names of the schematic (labels), lower case, '0' included.
    `sources`: the names of its voltage sources, lower case.
    `parameters`: the names of its parameters (#612), lower case.
    """
    _check_text(text)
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
    _check_syntax(
        text,
        PROBE.sub(lambda m: "0".ljust(len(m[0])), text),
        FUNCTIONS,
        CONSTANTS | (parameters or set()),
    )


def check_value_formula(text: str, parameters: set[str]) -> None:
    """Raise ExpressionError if `text` (without its braces) is not a value ngspice can compute
    before the simulation: numbers, functions and the `parameters` (lower case) only."""
    _check_text(text)
    if probe := PROBE.search(text):
        raise ExpressionError(
            "expression_probe_value",
            f"« {probe[0]} » : une valeur se calcule avant la simulation et ne peut pas lire "
            "une tension ou un courant ; pour cela, utilise une source à formule (B).",
            probe=probe[0],
        )
    _check_syntax(text, text, VALUE_FUNCTIONS, parameters)


def formula_names(text: str) -> set[str]:
    """The names a formula reads (lower case), functions left out: 'max(a, 2*Rb)' -> {a, rb}.
    Numbers are matched first, so the suffix of '1k' is not a name."""
    names = set()
    for match in re.finditer(rf"{NUMBER.pattern}|{NAME.pattern}", text):
        word = match[0]
        called = text[match.end() :].lstrip().startswith("(")
        if not word[0].isdigit() and word[0] != "." and not called:
            names.add(word.lower())
    return names


def braced(value: str) -> str | None:
    """The formula of a component value written between braces ('{2*Rbase}' -> '2*Rbase'),
    None for a plain value ('1k')."""
    value = value.strip()
    return value[1:-1] if len(value) >= 2 and value[0] == "{" and value[-1] == "}" else None


def parameter_formula(value: str) -> str | None:
    """The formula of a parameter's value, None for a number: '1k' -> None,
    '2*Rbase' and '{2*Rbase}' -> '2*Rbase'. An empty value is an (empty) formula."""
    formula = braced(value)
    if formula is not None:
        return formula
    try:
        parse_value(value)
    except InvalidValueError:
        return value.strip()
    return None


def _check_text(text: str) -> None:
    """Not empty, only the characters of a formula, balanced parentheses."""
    if not text.strip():
        raise ExpressionError("expression_empty", "la formule est vide.")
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


def _syntax_error(near: str) -> ExpressionError:
    return ExpressionError(
        "expression_syntax",
        f"la formule est mal construite près de « {near} » : il faut un opérateur (+, -, *, /…) "
        "entre deux termes, et un terme après chaque opérateur.",
        near=near,
    )


def _check_syntax(original: str, text: str, functions: set[str], constants: set[str]) -> None:
    """Every word is a number, a function followed by '(' or a constant, and the terms and
    operators alternate. `text` is `original` with each probe replaced by '0' padded to the
    same length, so that a position is the same in both (for the message)."""
    position = 0
    want_term = True  # at the start, after '(', ',' or an operator
    # '1k - -500' is fine for ngspice, but the netlist writes the formula without spaces
    # ('{1k--500}'), which it refuses: two signs in a row are refused here (review of #717).
    after_sign = False
    while position < len(text):
        char = text[position]
        if char in " \t":
            position += 1
            continue
        number = NUMBER.match(text, position)
        name = None if number else NAME.match(text, position)
        if number or name:
            match = number or name
            assert match is not None
            end = match.end()
            while end < len(text) and text[end] == " " and original[end] != " ":
                end += 1  # a probe ('i(V1)') is a '0' padded with spaces in `text`
            word = original[match.start() : end]
            if not want_term:
                raise _syntax_error(word)
            if number and number["letters"].lower() not in SUFFIXES:
                raise ExpressionError(
                    "expression_number",
                    f"« {word} » : un nombre ne peut être suivi que d'un préfixe (k, m, u, "
                    "meg…) ; pour multiplier, écris * (2*pi).",
                    number=word,
                )
            position = match.end()
            if name:
                called = text[position:].lstrip().startswith("(")
                if name[0].lower() not in (functions if called else constants):
                    raise ExpressionError(
                        "expression_name",
                        f"« {word} » n'est pas connu dans une formule.",
                        name=word,
                    )
                if called:  # its '(' comes next, then a term
                    continue
            want_term = False
            continue
        if char == "(":
            if not want_term:
                raise _syntax_error("(")
            after_sign = False
            position += 1
            continue
        if char in "),":
            if want_term:
                raise _syntax_error(char)
            want_term = char == ","
            after_sign = False
            position += 1
            continue
        if want_term:
            if char not in UNARY or (after_sign and char in "+-"):
                raise _syntax_error(char)
            after_sign = char in "+-"
            position += 1
            continue
        operator = next((op for op in BINARY if text.startswith(op, position)), None)
        if operator is None:  # '!' or '=' or '&' alone between two terms
            raise _syntax_error(char)
        position += len(operator)
        want_term = True
        after_sign = operator in ("+", "-")
    if want_term:
        raise _syntax_error(original.strip()[-1])
