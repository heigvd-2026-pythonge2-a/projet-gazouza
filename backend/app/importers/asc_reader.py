"""Step 20a: read an LTspice `.asc` file into simple Python objects (no interpretation yet).

An `.asc` file is plain text, one element per line:

    Version 4
    SHEET 1 880 680
    WIRE 96 64 208 64              <- a straight wire segment (x1 y1 x2 y2)
    FLAG 96 176 0                  <- a net name at a point ("0" = ground)
    SYMBOL res 192 48 R90          <- a component: symbol name, origin, orientation
    SYMATTR InstName R1            <- attributes of the symbol above
    SYMATTR Value 1k
    TEXT 64 200 Left 2 !.tran 5m   <- text; "!" = SPICE directive, ";" = comment

Coordinates are in LTspice units (16 per grid step), y axis pointing down.
"""

from dataclasses import dataclass, field

MAX_FILE_BYTES = 1_048_576  # a student schematic is a few kilobytes


class AscFormatError(ValueError):
    """The file is not a readable LTspice schematic. The message is in French; `params` says
    which case it is (`variant`, and `line` when known), so the editor can translate it."""

    def __init__(self, message: str, variant: str, **params: str | float | int) -> None:
        super().__init__(message)
        self.params: dict[str, str | float | int] = {"variant": variant, **params}


@dataclass
class AscWire:
    x1: int
    y1: int
    x2: int
    y2: int


@dataclass
class AscFlag:
    x: int
    y: int
    name: str


@dataclass
class AscIopin:
    x: int
    y: int
    direction: str  # "In", "Out" or "BiDir", as written in the file


@dataclass
class AscSymbol:
    name: str  # e.g. "res", "voltage", "Misc\\EuropeanResistor"
    x: int
    y: int
    orientation: str  # R0, R90, R180, R270, M0, M90, M180, M270
    attributes: dict[str, str] = field(default_factory=dict)  # InstName, Value, Value2...


@dataclass
class AscText:
    """A comment of the schematic (a TEXT line starting with ";")."""

    x: int
    y: int
    alignment: str  # Left, Center, Right, Top, Bottom; a leading "V" = vertical text
    size: int  # LTspice size index, 2 by default
    content: str  # without the ";"; LTspice's literal "\n" becomes a real line break


@dataclass
class AscFile:
    wires: list[AscWire] = field(default_factory=list)
    flags: list[AscFlag] = field(default_factory=list)
    iopins: list[AscIopin] = field(default_factory=list)  # direction of the flag at that point
    symbols: list[AscSymbol] = field(default_factory=list)
    directives: list[str] = field(default_factory=list)  # ".tran 5m", without the "!"
    texts: list[AscText] = field(default_factory=list)  # comments (";"), shown on the schematic


def decode(data: bytes) -> str:
    """LTspice saves either UTF-16 (LTspice XVII and later) or an 8-bit encoding."""
    if len(data) > MAX_FILE_BYTES:
        raise AscFormatError("Le fichier est trop volumineux pour un schéma LTspice.", "too_large")
    try:
        if data.startswith((b"\xff\xfe", b"\xfe\xff")):
            return data.decode("utf-16")
        if b"\x00" in data[:200]:  # UTF-16 without BOM: every other byte is zero
            return data.decode("utf-16-le")
    except UnicodeDecodeError:  # cut in the middle of a character, or not text at all
        raise AscFormatError(
            "Ce fichier n'est pas un schéma LTspice (.asc) lisible.", "not_asc"
        ) from None
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("latin-1")  # older LTspice versions (Windows-1252)


def _ints(values: list[str], line_number: int) -> list[int]:
    try:
        return [int(v) for v in values]
    except ValueError:
        raise AscFormatError(
            f"Ligne {line_number} : coordonnées invalides.", "bad_coordinates", line=line_number
        ) from None


def read_asc(text: str) -> AscFile:
    """Parse the lines of an `.asc` file. Unknown lines (WINDOW, SHEET...) are skipped."""
    # The route POST /api/import/asc receives text already decoded by the editor: decode()
    # never sees it, so the size is checked here too.
    if len(text) > MAX_FILE_BYTES:
        raise AscFormatError("Le fichier est trop volumineux pour un schéma LTspice.", "too_large")
    text = text.removeprefix("\ufeff")  # a UTF-8 BOM left by the editor's decoding
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    first = next((line.strip() for line in lines if line.strip()), "")  # skip blank lines
    if not first.startswith("Version"):
        raise AscFormatError(
            "Ce fichier n'est pas un schéma LTspice (.asc) : « Version » attendu.", "not_asc"
        )

    asc = AscFile()
    current: AscSymbol | None = None
    for number, raw in enumerate(lines, start=1):
        line = raw.strip()
        if not line:
            continue
        keyword, _, rest = line.partition(" ")
        parts = rest.split()
        if keyword == "WIRE":
            if len(parts) < 4:
                raise AscFormatError(
                    f"Ligne {number} : fil incomplet.", "incomplete_wire", line=number
                )
            asc.wires.append(AscWire(*_ints(parts[:4], number)))
        elif keyword == "FLAG":
            if len(parts) < 3:
                raise AscFormatError(
                    f"Ligne {number} : étiquette incomplète.", "incomplete_flag", line=number
                )
            x, y = _ints(parts[:2], number)
            asc.flags.append(AscFlag(x, y, " ".join(parts[2:])))
        elif keyword == "IOPIN":
            # IOPIN x y In|Out|BiDir: an incomplete or unreadable one only loses a drawing
            # detail, never the whole import.
            if len(parts) >= 3:
                try:
                    x, y = _ints(parts[:2], number)
                except AscFormatError:
                    continue
                asc.iopins.append(AscIopin(x, y, parts[2]))
        elif keyword == "SYMBOL":
            if len(parts) < 4:
                raise AscFormatError(
                    f"Ligne {number} : symbole incomplet.", "incomplete_symbol", line=number
                )
            x, y = _ints(parts[1:3], number)
            current = AscSymbol(parts[0], x, y, parts[3])
            asc.symbols.append(current)
        elif keyword == "SYMATTR" and current is not None:
            name, _, value = rest.partition(" ")
            current.attributes[name] = value.strip()
        elif keyword == "TEXT":
            # TEXT x y alignment size text
            fields = rest.split(maxsplit=4)
            if len(fields) == 5 and fields[4].startswith("!"):
                # Several directives in one text are separated by a literal "\n".
                for directive in fields[4][1:].split("\\n"):
                    if directive.strip():
                        asc.directives.append(directive.strip())
            elif len(fields) == 5 and fields[4].startswith(";"):
                x, y = _ints(fields[0:2], number)
                size = int(fields[3]) if fields[3].isdigit() else 2
                content = fields[4][1:].replace("\\n", "\n")
                asc.texts.append(AscText(x, y, fields[2], size, content))
    return asc
