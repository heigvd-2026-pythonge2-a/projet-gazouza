"""Component library as served by `GET /api/library` (docs/format-schema.md, section 5).

Owner: Damien. Consumer: Noé (palette and inspector of the editor).
Only what the editor needs is public: pins, parameters and labels. The SPICE templates and the
models stay inside the backend (`app.netlist.library.ComponentType`, which also checks every
library file when it is loaded), so changing them never changes the contract.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class PinDef(BaseModel):
    """A pin, with its position relative to the component at rotation 0 (grid units)."""

    model_config = ConfigDict(extra="forbid")

    name: str
    x: int
    y: int


class ParamOption(BaseModel):
    """One allowed value of a 'choice' parameter."""

    model_config = ConfigDict(extra="forbid")

    value: str = Field(description="Stored in `params` (e.g. 'pulse').")
    label: str = Field(description="Shown to the user, in French (e.g. 'Impulsion').")


class ParamDef(BaseModel):
    """A parameter the user can edit."""

    model_config = ConfigDict(extra="forbid")

    name: str
    label: str = Field(description="Shown to the user, in French.")
    unit: str = ""
    default: str = Field(description="Written into `params` by the editor on placement.")
    kind: Literal["value", "text", "choice", "points", "expression"] = Field(
        default="value",
        description="'value': SPICE number ('1k'); 'text': free text (label name); "
        "'choice': one of `options`; 'points': (time, value) pairs of a PWL source, SPICE "
        "numbers separated by spaces, commas or new lines ('0 0 1m 5', #616); 'expression': "
        "formula of an ngspice B source ('2*v(in)', #614), reading the voltage of a labelled "
        "node v(in), the current of a voltage source i(V1) and the time.",
    )
    options: list[ParamOption] = Field(
        default_factory=list, description="Allowed values, for 'choice'."
    )
    waveforms: list[str] = Field(
        default_factory=list,
        description="Sources only: the waveforms that use this parameter (e.g. ['pulse', 'sin']). "
        "Empty: always shown.",
    )
    optional: bool = Field(
        default=False,
        description="The value may be left empty, which means 'none' (the initial voltage of a "
        "label, #653). Its `default` is then ''. A parameter that is not optional must be filled.",
    )


class LibraryComponent(BaseModel):
    """One component type, as the editor sees it."""

    model_config = ConfigDict(extra="forbid")

    type: str = Field(description="Library id (e.g. 'resistor'), used in `Component.type`.")
    label: str = Field(description="Name shown to the user, in French.")
    prefix: str | None = Field(
        description="SPICE prefix ('R', 'C'...), first letter of `Component.name`, except for "
        "subcircuits ('X', op-amps): their name is free ('U1') and the netlist writes 'X' + name "
        "when it does not start with X (#417). None for 'ground' and 'label', which have no name."
    )
    pins: list[PinDef] = Field(min_length=1)
    params: list[ParamDef] = Field(default_factory=list)
