"""Points of a PWL source (#616): the text '0 0 1m 5' <-> (time, value) pairs.

The text is written as in LTspice: SPICE numbers separated by spaces, commas or new lines,
times in seconds. ngspice wants times that start at 0 or later and strictly increase; it
says so after a whole run, in English. These checks say it before, in French.
"""

import re

from app.netlist.values import InvalidValueError, format_value, parse_value

MAX_POINTS = 1000  # far more than anyone types; keeps a pasted file out of the netlist
SEPARATORS = re.compile(r"[\s,]+")


class PointsError(ValueError):
    """Points that ngspice would refuse. `variant` and `params` go into the Diagnostic."""

    def __init__(self, variant: str, message: str, **params: str | int) -> None:
        super().__init__(message)
        self.variant = variant
        self.params = params


def parse_points(text: str) -> list[tuple[float, float]]:
    """'0 0 1m 5' -> [(0.0, 0.0), (0.001, 5.0)]. Raises PointsError."""
    tokens = [token for token in SEPARATORS.split(text.strip()) if token]
    if len(tokens) > 2 * MAX_POINTS:  # said before reading thousands of numbers
        count = (len(tokens) + 1) // 2
        raise PointsError(
            "points_too_many", f"{count} points, {MAX_POINTS} au plus.", count=count, max=MAX_POINTS
        )
    numbers = []
    for token in tokens:
        try:
            numbers.append(parse_value(token))
        except InvalidValueError:
            raise PointsError(
                "points_value", f"« {token} » n'est pas un nombre.", value=token
            ) from None
    if len(numbers) % 2:
        raise PointsError(
            "points_odd",
            f"{len(numbers)} nombres : il faut des couples « temps valeur », donc un nombre pair.",
            count=len(numbers),
        )
    pairs = list(zip(numbers[::2], numbers[1::2], strict=True))
    if len(pairs) > MAX_POINTS:
        raise PointsError(
            "points_too_many",
            f"{len(pairs)} points, {MAX_POINTS} au plus.",
            count=len(pairs),
            max=MAX_POINTS,
        )
    times = tokens[::2]
    if pairs and pairs[0][0] < 0:
        raise PointsError(
            "points_negative",
            f"le premier temps (« {times[0]} ») est négatif : la simulation commence à 0.",
            value=times[0],
        )
    # Compared as written in the netlist (12 digits): 1.0000000000001 and 1.0000000000002 differ
    # here but would be the same time for ngspice.
    written = [_as_written(time) for time, _ in pairs]
    for i in range(1, len(pairs)):
        if written[i] <= written[i - 1]:
            raise PointsError(
                "points_order",
                f"les temps doivent croître : « {times[i]} » vient après « {times[i - 1]} ».",
                before=times[i - 1],
                after=times[i],
            )
    return pairs


def _as_written(time: float) -> float:
    """The time as ngspice reads it from the netlist (format_points)."""
    try:
        return parse_value(format_value(time))
    except InvalidValueError:  # not finite: kept, the netlist refuses it later
        return time


def format_points(pairs: list[tuple[float, float]]) -> str:
    """[(0.0, 0.0), (0.001, 5.0)] -> '0 0 1m 5': only numbers reach the netlist."""
    return " ".join(f"{format_value(time)} {format_value(value)}" for time, value in pairs)
