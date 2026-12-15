"""Simulation request and results.

DRAFT — owners: Antoine (results), Damien (request/API). Consumer: Noémi (plots).
All numeric values are plain SI floats (seconds, hertz, volts, amperes).
"""

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.netlist import Diagnostic, PinTarget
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


class TfAnalysis(BaseModel):
    """DC small-signal transfer function (`.tf`, #609): gain, input and output resistances.

    The output is either a voltage (`output_pin`, optionally against `output_ref_pin`) or the
    current through a voltage source (`output_source_id`): exactly one of the two. A voltage is
    given by a pin, not a node name: the editor knows the pins, while the automatic node names
    (n1, n2...) are only made by the backend and change when the schematic changes.
    """

    kind: Literal["tf"] = "tf"
    input_source_id: str = Field(description="Component id of the input source (V or I).")
    output_pin: PinTarget | None = Field(
        default=None,
        description="A pin on the output node ({comp, pin}): its voltage is the output.",
    )
    output_ref_pin: PinTarget | None = Field(
        default=None,
        description="Optional pin on the reference node, for a differential output. None: "
        "against the ground. Only with `output_pin`.",
    )
    output_source_id: str | None = Field(
        default=None,
        description="Component id of a voltage source whose current is the output.",
    )

    @model_validator(mode="after")
    def _one_output(self) -> Self:
        if (self.output_pin is None) == (self.output_source_id is None):
            raise ValueError("a .tf needs exactly one of output_pin and output_source_id")
        if self.output_ref_pin is not None and self.output_pin is None:
            raise ValueError("output_ref_pin goes with output_pin")
        return self


class NoiseAnalysis(BaseModel):
    """Small-signal noise (`.noise`, #610): noise density at the output and referred to the
    input, over a frequency sweep (per decade, like `.ac`)."""

    model_config = ConfigDict(allow_inf_nan=False)  # 1e999 or NaN: 422, not a crash

    kind: Literal["noise"] = "noise"
    input_source_id: str = Field(description="Component id of the input source (V or I).")
    output_pin: PinTarget = Field(
        description="A pin on the output node ({comp, pin}), as for `TfAnalysis` (#729)."
    )
    output_ref_pin: PinTarget | None = Field(
        default=None,
        description="Optional pin on the reference node. None: against the ground.",
    )
    start_frequency: float = Field(gt=0)
    stop_frequency: float = Field(gt=0, description="Above start_frequency (NOISE_INVALID).")
    points_per_decade: int = Field(default=20, gt=0)


Analysis = Annotated[
    OpAnalysis | TranAnalysis | AcAnalysis | DcAnalysis | TfAnalysis | NoiseAnalysis,
    Field(discriminator="kind"),
]


class StepList(BaseModel):
    """`.step` values given one by one (R1 = 1k, 2.2k, 4.7k)."""

    model_config = ConfigDict(allow_inf_nan=False)  # 1e999 or NaN: 422, not a crash

    kind: Literal["list"] = "list"
    values: list[float] = Field(min_length=1, description="In SI units, in this order.")


class StepLinear(BaseModel):
    """`.step` from `start` to `stop` by `step` (both ends included)."""

    model_config = ConfigDict(allow_inf_nan=False)  # 1e999 or NaN: 422, not a crash

    kind: Literal["linear"] = "linear"
    start: float
    stop: float
    step: float = Field(gt=0)


class StepDecade(BaseModel):
    """`.step dec`: `points` values per decade from `start` to `stop`."""

    model_config = ConfigDict(allow_inf_nan=False)  # 1e999 or NaN: 422, not a crash

    kind: Literal["decade"] = "decade"
    start: float = Field(gt=0)
    stop: float = Field(gt=0)
    points: int = Field(gt=0, description="Values per decade.")


class StepOctave(BaseModel):
    """`.step oct`: `points` values per octave from `start` to `stop`."""

    model_config = ConfigDict(allow_inf_nan=False)  # 1e999 or NaN: 422, not a crash

    kind: Literal["octave"] = "octave"
    start: float = Field(gt=0)
    stop: float = Field(gt=0)
    points: int = Field(gt=0, description="Values per octave.")


StepValues = Annotated[StepList | StepLinear | StepDecade | StepOctave, Field(discriminator="kind")]


class ParameterStep(BaseModel):
    """Run the analysis once per value (`.step`, #608, #611): at most 100 values.

    `component`: the main value of `component_id` (resistance, capacitance, inductance, or the
    DC value of a source). `temperature`: the circuit temperature, in degrees Celsius.
    """

    target: Literal["component", "temperature"]
    component_id: str | None = Field(
        default=None,
        description="Schematic id of the swept component: required for `component`, absent "
        "for `temperature`.",
    )
    values: StepValues

    @model_validator(mode="after")
    def _component_id_matches_target(self) -> Self:
        if self.target == "component" and not self.component_id:
            raise ValueError("a component step needs component_id")
        if self.target == "temperature" and self.component_id is not None:
            raise ValueError("a temperature step takes no component_id")
        return self


class SimulationRequest(BaseModel):
    schematic: Schematic
    analysis: Analysis
    step: ParameterStep | None = Field(
        default=None, description="Optional: run the analysis for several values (`.step`)."
    )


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


class StepResult(BaseModel):
    """The result of one value of a `.step`. Each step has its own axis: the time points of a
    `.tran` differ from one value to the next."""

    value: float = Field(description="The swept value, in `SweepInfo.unit`.")
    axis: Axis | None = None
    traces: list[Trace] = Field(default_factory=list)


class SweepInfo(BaseModel):
    """What a `.step` swept, to label each curve (R1 = 2.2 kΩ)."""

    target: Literal["component", "temperature"]
    component_id: str | None = None
    name: str = Field(description="'R1', or 'temp' for the temperature.")
    unit: str = Field(description="'Ω', 'F', 'H', 'V', 'A' or '°C'.")


class TransferFunction(BaseModel):
    """Result of a `.tf` (#609). `gain_unit` says what the gain is: 'V/V' (voltage in and
    out), 'A/A' (current in and out), 'Ω' (current in, voltage out: transresistance) or 'S'
    (voltage in, current out: transconductance)."""

    gain: float
    gain_unit: Literal["V/V", "A/A", "Ω", "S"]
    input_resistance: float = Field(description="Seen by the input source, in ohms.")
    output_resistance: float = Field(description="Seen at the output, in ohms.")
    output: str = Field(description="The output measured: 'v(out)', 'v(a,b)' or 'i(V2)'.")
    input_source: str = Field(description="SPICE name of the input source ('V1').")


class NoiseSpectrum(BaseModel):
    """Result of a `.noise` (#610). The spectra have one value per frequency of
    `SimulationResult.axis`. The input noise is in A/√Hz when the input is a current source."""

    output_spectrum: list[float] = Field(description="Output noise density, in V/√Hz.")
    input_spectrum: list[float] = Field(description="Noise referred to the input.")
    input_unit: Literal["V/√Hz", "A/√Hz"]
    output_total: float | None = Field(
        default=None, description="Output noise integrated over the sweep, in V (rms)."
    )
    input_total: float | None = Field(
        default=None, description="Input noise integrated over the sweep, in `input_total_unit`."
    )
    input_total_unit: Literal["V", "A"]
    output: str = Field(description="The output measured: 'v(out)' or 'v(a,b)'.")
    input_source: str = Field(description="SPICE name of the input source ('V1').")


class SimulationResult(BaseModel):
    analysis: Literal["op", "tran", "ac", "dc", "tf", "noise"]
    axis: Axis | None = None
    traces: list[Trace] = Field(
        default_factory=list,
        description="With a `.step`: the traces of the first value, also in `steps[0]`.",
    )
    sweep: SweepInfo | None = Field(default=None, description="Set only with a `.step`.")
    steps: list[StepResult] = Field(
        default_factory=list,
        description="One entry per swept value, in order; empty without a `.step`. All or "
        "nothing: if one value fails, `steps` is empty and `errors` explains why.",
    )
    transfer: TransferFunction | None = Field(
        default=None, description="Set only for a `.tf`, when it succeeded (#609)."
    )
    noise: NoiseSpectrum | None = Field(
        default=None,
        description="Set only for a `.noise`, when it succeeded (#610); `axis` holds the "
        "frequencies, `traces` stays empty.",
    )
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
    step: int | None = Field(
        default=None, ge=1, description="With a `.step`: the value being simulated, from 1."
    )
    step_count: int | None = Field(
        default=None, ge=1, description="With a `.step`: the number of values."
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
