"""Read a formula like a student does, and write it so that ngspice reads it the same way (#765).

`read_formula()` goes through a formula once and gives two things:

- its **value**, so that a value written `{2*Rbase}` passes the same checks as a number: an
  impossible result (`1/0`), a transformer ratio of 0, a source too fast for the step...
- its **text for the netlist**. The `.param` calculator of ngspice 47 answers a wrong number,
  without a word, for some correct formulas:

  | formula             | ngspice      | right |
  |---------------------|--------------|-------|
  | `2*-a^2`   (a = 5)  | 0.08         | -50   |
  | `1 ? -a : 0`        | 5            | -5    |
  | `1 ? 0 ? 4 : 5 : 6` | 4            | 5     |
  | `max(1, 2, 0)`      | 1            | 2     |
  | `1mil`              | 0.001        | 25.4u |

  Brackets around the signed or nested term (`2*(-a^2)`), or one `max` inside another, are
  enough to get the right one.

Powers follow ngspice on purpose, as before: from left to right (`2^3^2` is 64) and on the
absolute value of the base (`(-2)^3` is 8; `pow(-2, 3)` is -8).
"""

import math
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from app.netlist.values import InvalidValueError, parse_value

# A number with the letters stuck to it ('1k', '2.5meg', '1e-3', '.5', '2pi'): read whole
# before the names, then the letters are checked against the SPICE suffixes.
NUMBER = re.compile(r"(?P<digits>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?P<letters>[A-Za-z]*)")
# ASCII only: `\w` would also match "é" or "µ" (review of #717).
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# v(...) or i(...), not the end of a longer name ('deriv(in)', 'div(in, 2)').
PROBE = re.compile(r"(?<![A-Za-z0-9_])([vViI])\s*\(([^()]*)\)")

MIL = 25.4e-6  # a thousandth of an inch, in metres
# Brackets, signs and '?' inside one another: far more than a formula needs, and few enough
# for the recursion below.
MAX_DEPTH = 50

# Binary operators from the loosest to the tightest, all read from left to right.
LEVELS: tuple[tuple[str, ...], ...] = (
    ("||",),
    ("&&",),
    ("==", "!=", "<=", ">=", "<", ">"),  # one level for ngspice, not two as in C
    ("+", "-"),
    ("*", "/"),
    ("**", "^"),
)
POWER_LEVEL = len(LEVELS) - 1


class ExpressionError(ValueError):
    """A formula ngspice would refuse. `variant` and `params` go into the Diagnostic."""

    def __init__(self, variant: str, message: str, **params: str) -> None:
        super().__init__(message)
        self.variant = variant
        self.params = params


@dataclass(frozen=True)
class Formula:
    """`value`: None when it is only known during the simulation (it reads v(), i() or time),
    infinite or NaN when it has no result ('1/0', 'sqrt(-1)'). `text`: for the netlist."""

    value: float | None
    text: str

    @property
    def impossible(self) -> bool:
        return self.value is not None and not math.isfinite(self.value)


def read_formula(
    text: str, values: Mapping[str, float | None] | None = None, *, many: bool = True
) -> Formula:
    """Compute `text`, whose words are already checked (expression.py). `values`: the known
    names, lower case (the parameters); a name left out has an unknown value. `many`: max() and
    min() take more than two values; not in a B source, which ngspice then cannot simulate.

    Raises ExpressionError for what the word by word check cannot see: a '?' without its ':',
    a function with the wrong number of arguments.
    """
    return _Reader(text, values or {}, many).read()


# --- Arithmetic of ngspice -------------------------------------------------------------------
# Like a C program: a division by zero gives infinity or NaN and the calculation goes on, so
# '1 ? 2 : 1/0' is 2.


def _safe(function: Callable[..., float], *args: float) -> float:
    if any(math.isnan(a) for a in args):
        return math.nan
    try:
        return float(function(*args))
    except OverflowError:
        return math.inf
    except ValueError:  # out of domain, or int(inf)
        return math.nan


def _divide(a: float, b: float) -> float:
    if b != 0:
        return a / b
    return math.nan if a == 0 or math.isnan(a) else math.copysign(math.inf, a)


def _power(a: float, b: float) -> float:
    if a == 0 and b < 0:
        return math.inf
    return _safe(math.pow, abs(a), b)


def _logarithm(function: Callable[[float], float]) -> Callable[[float], float]:
    return lambda x: -math.inf if x == 0 else function(x)


def _pow(a: float, b: float) -> float:
    return math.inf if a == 0 and b < 0 else math.pow(a, b)


def _atanh(x: float) -> float:
    return math.copysign(math.inf, x) if abs(x) == 1 else math.atanh(x)


OPERATORS: dict[str, Callable[[float, float], float]] = {
    "||": lambda a, b: float(a != 0 or b != 0),
    "&&": lambda a, b: float(a != 0 and b != 0),
    "==": lambda a, b: float(a == b),
    "!=": lambda a, b: float(a != b),
    "<=": lambda a, b: float(a <= b),
    ">=": lambda a, b: float(a >= b),
    "<": lambda a, b: float(a < b),
    ">": lambda a, b: float(a > b),
    "+": lambda a, b: a + b,
    "-": lambda a, b: a - b,
    "*": lambda a, b: a * b,
    "/": _divide,
    "**": _power,
    "^": _power,
}

_ONE: dict[str, Callable[[float], float]] = {
    "abs": abs, "acos": math.acos, "acosh": math.acosh, "asin": math.asin, "asinh": math.asinh,
    "atan": math.atan, "atanh": _atanh, "ceil": math.ceil, "cos": math.cos, "cosh": math.cosh,
    "exp": math.exp, "floor": math.floor, "int": math.trunc, "ln": _logarithm(math.log),
    "log": _logarithm(math.log), "log10": _logarithm(math.log10), "nint": round,
    "sgn": lambda x: (x > 0) - (x < 0), "sin": math.sin, "sinh": math.sinh, "sqrt": math.sqrt,
    "tan": math.tan, "tanh": math.tanh, "u": lambda x: x > 0,
    "u2": lambda x: min(max(x, 0.0), 1.0), "uramp": lambda x: max(x, 0.0),
}  # fmt: skip
_TWO: dict[str, Callable[[float, float], float]] = {"pow": _pow, "pwr": _power}
_MANY: dict[str, Callable[[float, float], float]] = {"max": max, "min": min}


def _apply(function: Callable[..., float], *args: float | None) -> float | None:
    known = [a for a in args if a is not None]
    return _safe(function, *known) if len(known) == len(args) else None


def _binary(operator: str, a: float | None, b: float | None) -> float | None:
    if a is None or b is None:
        # 'v(in)/0' and 'v(in) + ln(0)' have no result, whatever v(in) is.
        broken = [x for x in (a, b) if x is not None and not math.isfinite(x)]
        if (operator == "/" and b == 0) or (operator in ("+", "-", "*") and broken):
            return math.nan
        return None
    return OPERATORS[operator](a, b)


# --- Reading ---------------------------------------------------------------------------------


class _Reader:
    """Recursive descent, one method per kind of term. The words were checked before: this only
    has to find the structure."""

    def __init__(self, text: str, values: Mapping[str, float | None], many: bool) -> None:
        self.text = text
        self.many = many
        self.values = values
        self.position = 0
        self.depth = 0

    def read(self) -> Formula:
        formula = self.ternary()
        if self.peek():
            raise self.error()  # a ':' without its '?', for example
        return formula

    def peek(self) -> str:
        while self.position < len(self.text) and self.text[self.position] in " \t":
            self.position += 1
        return self.text[self.position : self.position + 1]

    def skip(self, token: str) -> bool:
        self.peek()
        if not self.text.startswith(token, self.position):
            return False
        self.position += len(token)
        return True

    def expect(self, token: str) -> None:
        if not self.skip(token):
            raise self.error()

    def error(self) -> ExpressionError:
        return syntax_error(self.peek() or self.text.strip()[-1:])

    def ternary(self) -> Formula:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise _too_deep()
        condition = self.binary(0)
        result = condition
        if self.skip("?"):
            yes = self.ternary()
            if not self.skip(":"):
                raise ExpressionError(
                    "expression_ternary",
                    "un « ? » va avec un « : », comme dans « condition ? valeur1 : valeur2 ».",
                )
            no = self.ternary()
            if condition.value is None:
                both = yes.impossible and no.impossible
                value = math.nan if both else None
            elif math.isnan(condition.value):
                value = math.nan
            else:
                value = yes.value if condition.value != 0 else no.value
            result = Formula(value, f"{condition.text}?{_operand(yes)}:{_operand(no)}")
        self.depth -= 1
        return result

    def operator(self, level: int) -> str | None:
        """The operator of this level that comes next, taken. '*' is not the start of '**'."""
        self.peek()
        for candidate in LEVELS[level]:
            if self.text.startswith(candidate, self.position):
                if candidate == "*" and self.text.startswith("**", self.position):
                    return None
                self.position += len(candidate)
                return candidate
        return None

    def binary(self, level: int) -> Formula:
        if level > POWER_LEVEL:
            return self.primary()
        if level == POWER_LEVEL and self.peek() in ("+", "-"):
            return self.signed(lambda: self.binary(POWER_LEVEL))  # '-a^2' is -(a^2)
        left = self.binary(level + 1)
        while operator := self.operator(level):
            if level == POWER_LEVEL and self.peek() in ("+", "-"):
                right = self.signed(self.primary)  # '2^-a^2' is (2^-a)^2: from left to right
            else:
                right = self.binary(level + 1)
            value = _binary(operator, left.value, right.value)
            left = Formula(value, f"{left.text}{operator}{_operand(right)}")
        return left

    def signed(self, read_term: Callable[[], Formula]) -> Formula:
        minus = self.peek() == "-"
        self.position += 1
        term = read_term()
        if not minus:
            return term
        value = None if term.value is None else -term.value
        return Formula(value, f"-{_operand(term)}")

    def primary(self) -> Formula:
        char = self.peek()
        if char == "!":
            self.position += 1
            self.depth += 1
            if self.depth > MAX_DEPTH:
                raise _too_deep()
            term = self.signed(self.primary) if self.peek() in ("+", "-") else self.primary()
            self.depth -= 1
            value = _apply(lambda x: x == 0, term.value)
            return Formula(value, f"!{_operand(term)}")
        if self.skip("("):
            inside = self.ternary()
            self.expect(")")
            return Formula(inside.value, f"({inside.text})")
        if probe := PROBE.match(self.text, self.position):
            self.position = probe.end()
            return Formula(None, "".join(probe[0].split()))
        if number := NUMBER.match(self.text, self.position):
            self.position = number.end()
            return _number(number["digits"], number["letters"])
        name = NAME.match(self.text, self.position)
        if name is None:
            raise self.error()
        self.position = name.end()
        if self.skip("("):
            return self.call(name[0])
        return Formula(self.values.get(name[0].lower()), name[0])

    def call(self, name: str) -> Formula:
        args = [self.ternary()]
        while self.skip(","):
            args.append(self.ternary())
        self.expect(")")
        key = name.lower()
        wanted = 1 if key in _ONE else 2
        if len(args) != wanted and not (self.many and key in _MANY and len(args) > wanted):
            raise ExpressionError(
                "expression_args",
                f"{name}() attend {wanted} valeur{'s' if wanted > 1 else ''} entre ses "
                f"parenthèses, pas {len(args)}.",
                name=name,
                expected=str(wanted),
                found=str(len(args)),
            )
        values = [a.value for a in args]
        if key in _MANY:
            result = args[0]
            for arg in args[1:]:  # max(a,b,c) -> max(max(a,b),c)
                value = _apply(_MANY[key], result.value, arg.value)
                result = Formula(value, f"{name}({result.text},{arg.text})")
            return result
        function = _ONE[key] if key in _ONE else _TWO[key]
        return Formula(_apply(function, *values), f"{name}({','.join(a.text for a in args)})")


def _operand(term: Formula) -> str:
    """The text of a term after an operator, between brackets if ngspice would misread it."""
    if term.text.startswith("-") or _has_open_ternary(term.text):
        return f"({term.text})"
    return term.text


def _has_open_ternary(text: str) -> bool:
    """A '?' that is not already between brackets."""
    depth = 0
    for char in text if "?" in text else "":
        depth += {"(": 1, ")": -1}.get(char, 0)
        if char == "?" and depth == 0:
            return True
    return False


def _number(digits: str, letters: str) -> Formula:
    if letters.lower() == "mil":
        value = float(digits) * MIL
        return Formula(value, repr(value))
    try:
        value = parse_value(digits + letters)
    except InvalidValueError:  # the letters are checked: only '1e999' is left
        value = math.inf
    return Formula(value, digits + letters)


def _too_deep() -> ExpressionError:
    return ExpressionError(
        "expression_deep",
        "la formule a trop de parenthèses ou de conditions les unes dans les autres.",
    )


def syntax_error(near: str) -> ExpressionError:
    return ExpressionError(
        "expression_syntax",
        f"la formule est mal construite près de « {near} » : il faut un opérateur (+, -, *, /…) "
        "entre deux termes, et un terme après chaque opérateur.",
        near=near,
    )
