"""Component library: one JSON file per component type, in `app/netlist/library/`.

Owner: Damien. Format: docs/format-schema.md, section 5.

`ComponentType` is the full, internal description of a type: the public part served to the
editor (`app.models.LibraryComponent`: pins, parameters) plus the SPICE templates. It checks
every file when it is loaded, so a broken library never starts. Adding a component needs no
code. Loading happens once; the netlist functions then receive the library as an argument and
stay pure.

Model files (#416) add choices to the 'model' list of an existing type (a real op-amp, a
transistor...), usually written by Claude from a datasheet: the bundled ones in
`library/models/`, and the user's in `%APPDATA%\\Psice\\models\\`, read at start-up without
rebuilding the application, like the `lib` folder of LTspice.
"""

import json
import logging
import os
import re
import threading
from functools import cache
from pathlib import Path

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    ValidationError,
    model_validator,
)

from app.models.library import LibraryComponent, ParamDef, ParamOption, PinDef
from app.netlist.expression import check_expression
from app.netlist.pwl import parse_points

__all__ = [
    "LIBRARY_DIR",
    "MODELS_DIR_ENV",
    "PLACEHOLDER",
    "SPICE_NUMBER",
    "check_model",
    "ComponentType",
    "ModelEntry",
    "ModelFile",
    "ParamDef",
    "ParamOption",
    "PinDef",
    "add_models",
    "get_library",
    "install_model_file",
    "load_library",
    "load_model_files",
    "safe_file_name",
    "user_models_dir",
]

logger = logging.getLogger(__name__)

LIBRARY_DIR = Path(__file__).parent / "library"
# Sub-folder of a library directory with its bundled model files.
MODELS_SUBDIR = "models"
# Overrides the user's model folder; set to "" to read none (tests, fixture export).
MODELS_DIR_ENV = "PSICE_MODELS_DIR"

# Matches the placeholders of a template: "{name} {pin:1} {resistance}" -> name, pin:1, resistance
PLACEHOLDER = re.compile(r"\{([^{}]+)\}")

# A SPICE number as written in the library defaults: "5", "-1.5", "1e-3", "4.7u", "10Meg".
# Deliberately strict (no trailing letters, unlike SPICE): a typo such as "1kk" is refused.
# User input is read by `app.netlist.values.parse_value`.
SPICE_NUMBER = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?(meg|[fpnumkgt])?", re.IGNORECASE)


MODEL_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
# Directives allowed inside a model text. Everything else (.include, .lib, .control...) is
# refused: the library must not be able to do more than describe a model.
MODEL_DIRECTIVES = {".model", ".subckt", ".ends", ".param"}
# Printable ASCII and "\n" only. This one rule refuses every other way of starting a new SPICE
# line or hiding a directive: "\r", the Unicode line breaks (U+0085, U+2028, U+2029), DEL
# (0x7f) and the BOM (U+FEFF, which `str.strip()` keeps: "﻿.control" would not start
# with "."). Our models are written in ASCII, so nothing useful is lost.
MODEL_TEXT = re.compile(r"[\x20-\x7e\n]*")


def check_model(component_type: str, name: str, text: str) -> None:
    """A model is one '.model' line (with '+' continuations) or one '.subckt' ... '.ends' block.

    Raises ValueError, never another exception, for anything else.
    """
    where = f"{component_type}: model {name!r}"
    if not MODEL_NAME.fullmatch(name):
        raise ValueError(f"{where}: invalid name")
    if not MODEL_TEXT.fullmatch(text):
        raise ValueError(f"{where}: only printable ASCII characters and '\\n' are allowed")
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    if not lines:
        raise ValueError(f"{where}: the model text is empty")

    first = lines[0].split()
    kind = first[0].lower()
    if kind not in (".model", ".subckt") or len(first) < 2 or first[1].lower() != name.lower():
        raise ValueError(f"{where}: must start with '.model {name}' or '.subckt {name}'")
    tokens = [line.split()[0].lower() for line in lines]
    for token in tokens:
        if token.startswith(".") and token not in MODEL_DIRECTIVES:
            raise ValueError(f"{where}: directive {token!r} is not allowed")

    if kind == ".model":
        # A '*' comment between the '+' lines is kept, as in check_engine_rules (#710).
        if not all(line.startswith(("+", "*")) for line in lines[1:]):
            raise ValueError(f"{where}: a .model is one line (continuations start with '+')")
        return
    # Exactly one block: '.subckt' on the first line only and '.ends' on the last line only.
    # A second or nested '.subckt', or an '.ends' in the middle (which would close the block
    # early and let the next lines out), is refused. A '.model' inside the block is fine: it is
    # local to the subcircuit (the real op-amp uses one for its clamp diodes).
    if len(lines) < 2 or tokens[-1] != ".ends":
        raise ValueError(f"{where}: a .subckt block must end with '.ends'")
    if any(token in (".subckt", ".ends") for token in tokens[1:-1]):
        raise ValueError(f"{where}: one .subckt block only, with one '.ends' on its last line")
    ends = lines[-1].split()
    if len(ends) > 2 or (len(ends) == 2 and ends[1].lower() != name.lower()):
        raise ValueError(f"{where}: '.ends' must be followed by nothing or by {name!r}")


class ComponentType(LibraryComponent):
    """One library file: the public part (`LibraryComponent`) plus the SPICE side."""

    spice: str | None = Field(description="SPICE line template. None when `prefix` is None.")
    waveforms: dict[str, str] = Field(
        default_factory=dict,
        description="Sources only: template of each waveform, selected by the 'waveform' param.",
    )
    models: dict[str, str] = Field(
        default_factory=dict,
        description="SPICE models by name: a '.model' line or a '.subckt' ... '.ends' block. "
        "Written once in the netlist when a line of this type uses the name. Never `.include`: "
        "the runner forbids it (no file read), decided in PR #131.",
    )
    # used_params() of each waveform, computed once (#534): it is asked 3 times per component.
    # Filled from the fields only, so two equal types still compare equal.
    _params_by_waveform: dict[str, list[ParamDef]] = PrivateAttr(default_factory=dict)

    @model_validator(mode="after")
    def fill_params_by_waveform(self) -> "ComponentType":
        for waveform in ("", *self.waveforms):
            self._params_by_waveform[waveform] = self._params_of(waveform)
        return self

    @model_validator(mode="after")
    def check_consistency(self) -> "ComponentType":
        for name, text in self.models.items():
            check_model(self.type, name, text)
        lowered = [name.lower() for name in self.models]
        if len(set(lowered)) != len(lowered):  # SPICE ignores the case: D1 and d1 collide
            raise ValueError(f"{self.type}: two models differ only by case {sorted(self.models)}")
        # Every option of a 'model' choice must have its text, and every text must be reachable
        # (an option of a choice, or a name written as is in the template). Another choice may
        # also pick a model: the 'state' of a switch picks SW_OPEN or SW_CLOSED (#43).
        model_param = next((p for p in self.params if p.name == "model"), None)
        options = {o.value for o in model_param.options} if model_param else set()
        if self.models and options - set(self.models):
            missing = sorted(options - set(self.models))
            raise ValueError(f"{self.type}: model options {missing} have no text in `models`")
        options |= {o.value for p in self.params if p.kind == "choice" for o in p.options}
        fixed = self.fixed_tokens()
        for name in self.models:
            if name not in options and name.lower() not in fixed:
                raise ValueError(f"{self.type}: model {name!r} is never used")

        for param in self.params:
            values = [o.value for o in param.options]
            if param.kind == "choice" and param.default not in values:
                raise ValueError(f"{param.name}: default {param.default!r} is not in {values}")
            if param.kind != "choice" and param.options:
                raise ValueError(f"{param.name}: only a 'choice' parameter has options")
            if param.optional and param.kind != "value":
                raise ValueError(f"{param.name}: only a 'value' parameter can be optional")
            empty_allowed = param.optional and param.default == ""
            if (
                param.kind == "value"
                and not empty_allowed
                and not SPICE_NUMBER.fullmatch(param.default)
            ):
                raise ValueError(f"{param.name}: default {param.default!r} is not a SPICE number")
            if param.kind == "points":
                parse_points(param.default)  # PointsError is a ValueError
            if param.kind == "expression":  # ExpressionError is a ValueError
                check_expression(param.default, nodes={"0"}, sources=set())

        pin_names = [p.name for p in self.pins]
        param_names = [p.name for p in self.params]
        if len(set(pin_names)) != len(pin_names):
            raise ValueError(f"{self.type}: duplicate pin names {pin_names}")
        if len(set(param_names)) != len(param_names):
            raise ValueError(f"{self.type}: duplicate parameter names {param_names}")
        if "name" in param_names:
            raise ValueError(f"{self.type}: 'name' is reserved for the component name")

        if (self.prefix is None) != (self.spice is None):
            raise ValueError(f"{self.type}: `prefix` and `spice` must both be set or both None")

        if self.spice is not None:
            for placeholder in PLACEHOLDER.findall(self.spice):
                self._check_placeholder(placeholder, pin_names, param_names)
        for name, template in self.waveforms.items():
            for placeholder in PLACEHOLDER.findall(template):
                if placeholder not in param_names:
                    raise ValueError(f"{self.type}: waveform {name!r} uses unknown {placeholder!r}")

        # The 'waveform' parameter and the `waveforms` templates go together.
        waveform = next((p for p in self.params if p.name == "waveform"), None)
        if (waveform is None) != (not self.waveforms):
            raise ValueError(f"{self.type}: a 'waveform' parameter needs `waveforms`, and back")
        if waveform is not None and {o.value for o in waveform.options} != set(self.waveforms):
            raise ValueError(f"{self.type}: 'waveform' options must match `waveforms`")

        # Each parameter lists the waveforms that use it, and the list must say exactly what
        # the templates use: the editor shows only the fields of the selected waveform.
        for param in self.params:
            used_by = {
                name
                for name, template in self.waveforms.items()
                if param.name in PLACEHOLDER.findall(template)
            }
            if set(param.waveforms) != used_by:
                raise ValueError(
                    f"{self.type}: {param.name!r} lists waveforms {param.waveforms}, "
                    f"but is used by {sorted(used_by)}"
                )
        return self

    def fixed_tokens(self) -> set[str]:
        """The words written as is in the SPICE template (no placeholder), in lower case."""
        return {token.lower() for token in PLACEHOLDER.sub(" ", self.spice or "").split()}

    def used_params(self, values: dict[str, str]) -> list[ParamDef]:
        """The parameters a component uses: for a source, only those of its waveform.

        Only these are checked, and only these may reach the netlist: any other key of
        `params` is ignored (it could hide SPICE lines). The list is shared: do not modify it.
        """
        waveform = values.get("waveform", "").strip()
        known = self._params_by_waveform.get(waveform)
        return known if known is not None else self._params_of(waveform)

    def _params_of(self, waveform: str) -> list[ParamDef]:
        return [p for p in self.params if not p.waveforms or waveform in p.waveforms]

    def _check_placeholder(self, placeholder: str, pins: list[str], params: list[str]) -> None:
        if placeholder == "name":
            return
        if placeholder == "waveform" and self.waveforms:
            return
        if placeholder.startswith("pin:"):
            if placeholder[4:] not in pins:
                raise ValueError(f"{self.type}: {{{placeholder}}} refers to an unknown pin")
            return
        if placeholder not in params:
            raise ValueError(f"{self.type}: {{{placeholder}}} refers to an unknown parameter")


def load_library(directory: Path = LIBRARY_DIR) -> dict[str, ComponentType]:
    """Read and validate every `*.json` file of the library, keyed by type.

    The model files of its `models/` sub-folder, if any, are part of it: one broken file stops
    the loading, like a broken component file.
    """
    library: dict[str, ComponentType] = {}
    models: dict[str, tuple[str, str]] = {}  # model name (lower case) -> (file, text)
    for path in sorted(directory.glob("*.json")):
        component_type = ComponentType.model_validate(json.loads(path.read_text("utf-8")))
        if component_type.type != path.stem:
            raise ValueError(f"{path.name}: type {component_type.type!r} must match the file name")
        # The netlist writes each model once by name: two files must not give one name two
        # different texts (one of them would silently win).
        for name, text in component_type.models.items():
            other = models.setdefault(name.lower(), (path.name, text.strip()))
            if other[1] != text.strip():
                raise ValueError(f"{path.name}: model {name!r} is also defined in {other[0]}")
        library[component_type.type] = component_type
    load_model_files(library, directory / MODELS_SUBDIR, strict=True)
    return library


def user_models_dir() -> Path | None:
    """The user's model folder: `%APPDATA%\\Psice\\models`, or `PSICE_MODELS_DIR` if set.

    None when there is none (`PSICE_MODELS_DIR` empty, or no `APPDATA` outside Windows).
    """
    override = os.environ.get(MODELS_DIR_ENV)
    if override is not None:
        return Path(override) if override.strip() else None
    app_data = os.environ.get("APPDATA", "").strip()
    return Path(app_data) / "Psice" / "models" if app_data else None


# Prefix of the subcircuits (op-amps): their name is free, like 'U1' in LTspice (#417).
SUBCIRCUIT_PREFIX = "X"
# A name SPICE reads as one word: a letter, then letters, digits or "_" (net labels, op-amps).
LABEL_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]*")


def spice_name(name: str, prefix: str | None) -> str:
    """The element name in the netlist: the component's name, with 'X' in front for a
    subcircuit whose name does not start with X ('U1' -> 'XU1', 'X1' -> 'X1')."""
    if prefix == SUBCIRCUIT_PREFIX and not name.upper().startswith(SUBCIRCUIT_PREFIX):
        return SUBCIRCUIT_PREFIX + name
    return name


@cache
def get_library() -> dict[str, ComponentType]:
    """The library, read once and then reused: the bundled one plus the user's model files.

    A broken user file is left out and logged: it must not stop the application.
    """
    library = load_library()
    user_dir = user_models_dir()
    if user_dir is not None:
        for problem in load_model_files(library, user_dir, strict=False):
            logger.warning("Model file ignored: %s", problem)
    return library


# ---------------------------------------------------------------------------------------------
# Model files (#416)
# ---------------------------------------------------------------------------------------------

# What the engine accepts inside a netlist (app/engines/runner.py, owned by Antoine): checked
# here too so that a model file is refused when it is loaded, with a clear reason, and not at
# the first simulation. Keep both lists in step.
ENGINE_ELEMENTS = frozenset("rclvidqmjbefghkswx")
ENGINE_MODEL_TYPES = frozenset(
    {"r", "c", "l", "d", "npn", "pnp", "nmos", "pmos", "njf", "pjf", "sw", "csw"}
)
# Dot lines a model text may hold: the engine accepts more (.tran, .ic...), but those have no
# place in a model and must not slip into every netlist that uses it.
MODEL_DIRECTIVES = frozenset({".model", ".subckt", ".ends", ".param"})
# ngspice runs 'shell <command>' as a system command: refused even though 's' (switch) is an
# element letter.
SHELL_COMMAND = "shell"
MODEL_TYPE = re.compile(r"[a-z0-9_]+")
# Largest model file read: a manufacturer's op-amp macro-model is a few kB.
MAX_MODEL_FILE_BYTES = 256 * 1024


class ModelEntry(BaseModel):
    """One model of a model file: a new choice in the 'model' list of its type."""

    model_config = ConfigDict(extra="forbid")

    value: str = Field(description="Model name, stored in `params` (e.g. 'NJM4565').")
    label: str = Field(min_length=1, max_length=80, description="Shown in the list, in French.")
    text: str = Field(description="The '.model' line or '.subckt' ... '.ends' block.")
    source: str = Field(default="", description="Where the model comes from (link, page).")


class ModelFile(BaseModel):
    """A model file: models added to one component type of the library."""

    model_config = ConfigDict(extra="forbid")

    type: str = Field(description="Component type the models are added to (e.g. 'npn').")
    models: list[ModelEntry] = Field(min_length=1)


def model_shape(text: str) -> tuple[str, str | int]:
    """What a model text can replace: ('model', its SPICE type) or ('subckt', its pin count).

    A diode model replaces a diode model, a 5-pin subcircuit a 5-pin subcircuit. The first line
    is read with its '+' continuations: some manufacturers write the pins of a long `.subckt`
    on several lines.
    """
    # Read like check_engine_rules: a comment or blank line does not end the header.
    first = _logical_lines(text)[0][0].split()
    if first[0].lower() == ".model":
        rest = " ".join(first[2:]).lower().lstrip("(")
        match = MODEL_TYPE.match(rest)
        return ("model", match.group(0) if match else "")
    pins = 0
    for token in first[2:]:
        if "=" in token or token.lower() == "params:":
            break
        pins += 1
    return ("subckt", pins)


def _logical_lines(text: str) -> tuple[list[str], list[str]]:
    """The lines of a SPICE text, each with its '+' continuations joined to it, without blank
    lines. A comment line does not end a continued line (manufacturers put some inside).

    Like `_unfold_spice_lines` in runner.py, two joins are returned: with a space, and
    "compact" (no space when nothing follows the '+'), so that a word cut in two
    ('sh' / '+ell') is seen whole. A '+' line with nothing before it starts a line.
    """
    spaced: list[str] = []
    compact: list[str] = []
    for raw in text.splitlines():  # like runner.py: a lone CR ends a line too
        line = raw.strip()
        if not line or line[0] == "*":
            continue
        if line[0] != "+":
            spaced.append(line)
            compact.append(line)
            continue
        rest = line[1:].strip()
        if not rest:
            continue
        if not spaced:
            spaced.append(rest)
            compact.append(rest)
            continue
        spaced[-1] += " " + rest
        compact[-1] += (" " if line[1].isspace() else "") + rest
    return spaced, compact


def check_engine_rules(where: str, text: str) -> None:
    """Refuse what the engine would refuse: other elements (A...), model types, directives
    (.include, .control...) or the 'shell' command. A line continued on '+' lines is checked
    whole: a '.model' may give its type on its second line ('.model QX' / '+ NPN(...)')."""
    spaced, compact = _logical_lines(text)
    for line in (*spaced, *compact):
        first = line.split()[0]
        word = first.lower().split(";", 1)[0]
        if word.startswith("."):
            if word not in MODEL_DIRECTIVES:
                raise ValueError(f"{where}: directive {first!r} is not allowed")
            if word == ".model":
                kind = model_shape(line)[1]
                if kind not in ENGINE_MODEL_TYPES:
                    raise ValueError(f"{where}: model type {kind!r} is not allowed")
            continue
        if word == SHELL_COMMAND or not word or word[0] not in ENGINE_ELEMENTS:
            raise ValueError(f"{where}: element {first!r} is not allowed")


def add_models(
    library: dict[str, ComponentType],
    model_file: ModelFile,
    where: str,
    taken: set[str] | None = None,
) -> dict[str, ComponentType]:
    """A copy of `library` where the models of `model_file` are choices of their type.

    Raises ValueError, with `where` (the file name) in the message, if one model is refused:
    then nothing of the file is added.
    `taken`: the model names of `library` in lower case, when the caller keeps them (#534: not
    gathered again for each file). It gets the new names only if the whole file is added.
    """
    target = library.get(model_file.type)
    if target is None:
        raise ValueError(f"{where}: unknown component type {model_file.type!r}")
    choice = next((p for p in target.params if p.name == "model" and p.kind == "choice"), None)
    if choice is None:
        raise ValueError(f"{where}: type {model_file.type!r} has no 'model' list")
    expected = model_shape(target.models[choice.default])

    if taken is None:
        taken = model_names(library)
    new_names: set[str] = set()
    data = target.model_dump()
    model_param = next(p for p in data["params"] if p["name"] == "model")
    for entry in model_file.models:
        name = f"{where}: model {entry.value!r}"
        if entry.value.lower() in taken or entry.value.lower() in new_names:
            raise ValueError(f"{name}: this name is already used, choose another one")
        try:
            check_model(model_file.type, entry.value, entry.text)
        except ValueError as error:
            raise ValueError(f"{where}: {error}") from error
        check_engine_rules(name, entry.text)
        shape = model_shape(entry.text)
        if shape != expected:
            raise ValueError(f"{name}: {describe(shape)} cannot replace {describe(expected)}")
        new_names.add(entry.value.lower())
        model_param["options"].append({"value": entry.value, "label": entry.label})
        data["models"][entry.value] = entry.text.strip()
    try:
        extended = ComponentType.model_validate(data)
    except ValidationError as error:
        raise ValueError(f"{where}: {error}") from error
    taken |= new_names
    return {**library, model_file.type: extended}


def model_names(library: dict[str, ComponentType]) -> set[str]:
    """Every model name of the library, in lower case (two models cannot share a name)."""
    return {name.lower() for component in library.values() for name in component.models}


def describe(shape: tuple[str, str | int]) -> str:
    kind, detail = shape
    return f"a '.model' of type {detail}" if kind == "model" else f"a .subckt with {detail} pins"


def _read_json(text: str) -> object:
    """json.loads(), with a ValueError for brackets nested too deep: a RecursionError would stop
    the application when it reads the user's files (#765)."""
    try:
        return json.loads(text)
    except RecursionError:
        raise ValueError("too many brackets inside one another") from None


def read_model_file(path: Path) -> ModelFile:
    """Read one model file. Raises ValueError (the file name in the message) if it is broken."""
    try:
        if path.stat().st_size > MAX_MODEL_FILE_BYTES:
            raise ValueError(f"larger than {MAX_MODEL_FILE_BYTES // 1024} kB")
        return ModelFile.model_validate(_read_json(path.read_text("utf-8")))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValidationError) as error:
        raise ValueError(f"{path.name}: {error}") from error
    except ValueError as error:
        raise ValueError(f"{path.name}: {error}") from error


def load_model_files(
    library: dict[str, ComponentType], directory: Path, *, strict: bool, skip: str = ""
) -> list[str]:
    """Add the models of every `*.json` file of `directory` to `library` (in place).

    Strict (bundled files): the first broken file raises ValueError. Not strict (the user's
    files): a broken file is left out entirely and its problem returned; the others are added.
    `skip`: a file name left out (case ignored), the one being replaced by install_model_file.
    """
    problems: list[str] = []
    if not directory.is_dir():
        return problems
    taken = model_names(library)
    for path in sorted(directory.glob("*.json")):
        if path.name.lower() == skip.lower():
            continue
        try:
            updated = add_models(library, read_model_file(path), path.name, taken)
        except ValueError as error:
            if strict:
                raise
            problems.append(str(error))
            continue
        library.update(updated)
    return problems


# Characters kept in the name of an installed model file; the others become "_".
SAFE_FILE_CHAR = re.compile(r"[^A-Za-z0-9_.-]")
# Names Windows refuses for a file, whatever the extension (CON.json cannot be written).
RESERVED_FILE_STEMS = {"CON", "PRN", "AUX", "NUL"} | {
    f"{d}{n}" for d in ("COM", "LPT") for n in range(1, 10)
}


def safe_file_name(file_name: str) -> str:
    """The name an installed model file is saved under: no folder, only safe characters,
    ending in `.json` ('../x/NJM 4565.JSON' -> 'NJM_4565.json'), on any OS."""
    name = re.split(r"[\\/]", file_name)[-1].strip()
    stem = name[:-5] if name.lower().endswith(".json") else name
    stem = SAFE_FILE_CHAR.sub("_", stem).strip("._") or "modeles"
    if stem.split(".")[0].upper() in RESERVED_FILE_STEMS:
        stem = "_" + stem  # 'CON' -> '_CON.json'
    return stem[:80] + ".json"


# Requests run in a thread pool: two installs at once must not both check the folder before
# either writes, nor clear the cache in the middle of the other one.
_install_lock = threading.Lock()


def install_model_file(text: str, file_name: str) -> tuple[ModelFile, Path]:
    """Check a model file sent by the editor and write it in the user's model folder (#472).

    The file is checked like at start-up, against the bundled library and the user's other
    files: a user file with the same name is replaced, so it is left out of the check. Raises
    ValueError (nothing written) if the file is refused. The cached library is then cleared:
    the next get_library() has the new models.
    """
    directory = user_models_dir()
    if directory is None:
        raise ValueError("no user model folder (APPDATA or PSICE_MODELS_DIR)")
    name = safe_file_name(file_name)
    if len(text.encode("utf-8")) > MAX_MODEL_FILE_BYTES:
        raise ValueError(f"{name}: larger than {MAX_MODEL_FILE_BYTES // 1024} kB")
    try:
        model_file = ModelFile.model_validate(_read_json(text))
    except ValueError as error:  # JSONDecodeError and ValidationError are ValueErrors
        raise ValueError(f"{name}: {error}") from error
    with _install_lock:
        library = load_library()
        load_model_files(library, directory, strict=False, skip=name)
        add_models(library, model_file, name)  # raises ValueError if a model is refused
        # Replace a file whose name differs only by case, keeping its name, on any OS.
        existing = directory.is_dir() and [
            p for p in directory.iterdir() if p.name.lower() == name.lower()
        ]
        path = existing[0] if existing else directory / name
        try:
            directory.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        except OSError as error:
            raise ValueError(f"{name}: cannot write {path}: {error.strerror or error}") from error
        get_library.cache_clear()
    return model_file, path
