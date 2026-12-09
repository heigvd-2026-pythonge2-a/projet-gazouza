"""Simulation request and results.

DRAFT — owners: Antoine (results), Damien (request/API). Consumer: Noémi (plots).
All numeric values are plain SI floats (seconds, hertz, volts, amperes).
"""

from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.models.netlist import Diagnostic
from app.models.schematic import Schematic


class OpAnalysis(BaseModel):
    kind: Literal["op"] = "op"


class TranAnalysis(BaseModel):
    kind: Literal["tran"] = "tran"
    stop_time: float = Field(gt=0, description="Simulation end, in seconds.")
    start_time: float | None = Field(
        default=None,
        ge=0,
        description="Optional advanced setting, in seconds (#654): the simulation still starts "
        "at 0, but only the times from start_time to stop_time are kept (`tstart` of SPICE). "
        "Must be smaller than stop_time (BAD_VALUE otherwise). None: from 0.",
    )
    points: int | None = Field(
        default=None,
        gt=0,
        description="Optional: at least this many time points (#334) between start_time and "
        "stop_time; the maximum step is (stop_time - start_time) / points. ngspice may give "
        "more points (adaptive step), never fewer. None: about 1000.",
    )
    max_step: float | None = Field(
        default=None,
        gt=0,
        description="Optional advanced setting, in seconds. With `points` too, the smaller "
        "step of the two is used.",
    )

    def recorded_time(self) -> float:
        """Length of the part kept: stop_time - start_time (stop_time without a start)."""
        return self.stop_time - (self.start_time or 0)


class AcAnalysis(BaseModel):
    kind: Literal["ac"] = "ac"
    input_source_id: str = Field(description="Component id of the source used as AC input.")
    start_frequency: float = Field(gt=0)
    stop_frequency: float = Field(gt=0)
    points_per_decade: int = Field(default=20, gt=0)


class DcAnalysis(BaseModel):
    kind: Literal["dc"] = "dc"
    source_id: str = Field(description="Component id of the swept source.")
    start: float
    stop: float
    step: float = Field(gt=0)


Analysis = Annotated[
    OpAnalysis | TranAnalysis | AcAnalysis | DcAnalysis, Field(discriminator="kind")
]


class SimulationRequest(BaseModel):
    schematic: Schematic
    analysis: Analysis


class Axis(BaseModel):
    """Independent variable (time, frequency or swept value). Absent for `.op`."""

    name: str = Field(description="'time', 'frequency' or the swept source name.")
    unit: str = Field(description="'s', 'Hz', 'V' or 'A'.")
    values: list[float]


class Trace(BaseModel):
    """One node voltage or branch current."""

    name: str = Field(description="ngspice vector name, e.g. 'v(out)' or 'i(R1)'.")
    kind: Literal["voltage", "current"]
    unit: Literal["V", "A"]
    net: str | None = Field(default=None, description="SPICE node name, for voltages.")
    component_id: str | None = Field(default=None, description="Schematic id, for currents.")
    pin: str | None = Field(
        default=None,
        description="Pin name of the component (e.g. 'C', 'B', 'E') for a current flowing INTO "
        "that pin, named like 'i(Q1:C)' (#289). None for two-pin components, whose current keeps "
        "its usual direction.",
    )
    values: list[float] = Field(description="Real part; one value per axis point (1 for .op).")
    imag: list[float] | None = Field(default=None, description="Imaginary part, `.ac` only.")


class SimulationResult(BaseModel):
    analysis: Literal["op", "tran", "ac", "dc"]
    axis: Axis | None = None
    traces: list[Trace] = Field(default_factory=list)
    errors: list[Diagnostic] = Field(default_factory=list)
    warnings: list[Diagnostic] = Field(default_factory=list)


class SimulationProgress(BaseModel):
    """Live progress reported while ngspice is running (#242, #548)."""

    fraction: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description="Progress between 0 and 1, or None when the total is unknown.",
    )
    value: float | None = Field(
        default=None,
        description="Current simulated axis value in SI units (e.g. time in s for .tran).",
    )
    target: float | None = Field(
        default=None,
        description="Axis value at which the analysis ends, in SI units (e.g. stop_time for "
        ".tran).",
    )
    unit: str | None = Field(
        default=None, description="Unit of `value` and `target`: 's', 'Hz', 'V' or 'A'."
    )


class SimulationProgressEvent(BaseModel):
    """One line of POST /api/simulate/stream while ngspice runs."""

    type: Literal["progress"] = "progress"
    progress: SimulationProgress


class SimulationResultEvent(BaseModel):
    """Last line of POST /api/simulate/stream: the same result as POST /api/simulate."""

    type: Literal["result"] = "result"
    result: SimulationResult


SimulationEvent = Annotated[
    SimulationProgressEvent | SimulationResultEvent, Field(discriminator="type")
]
