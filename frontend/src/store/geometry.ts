// Grid geometry primitives and component coordinate transforms.

export interface GridPoint {
  x: number;
  y: number;
}

/** Axis-aligned rectangle in grid units (not necessarily on grid points). */
export interface GridRect {
  min: GridPoint;
  max: GridPoint;
}

/**
 * Clockwise, in degrees: quarter turns, or a diagonal (45, 135, 225, 315, #161). On a diagonal
 * the pins are put back on the grid (`toWorld`), so their leads grow a little.
 */
export type Rotation = 0 | 45 | 90 | 135 | 180 | 225 | 270 | 315;

export interface GridPlacement {
  position: GridPoint;
  rotation: Rotation;
  mirror: boolean;
}

/** True for 45, 135, 225 and 315. */
export const isDiagonalRotation = (r: Rotation): boolean => r % 90 !== 0;

/**
 * A point of the component's own frame, mirrored (x -> -x) then turned clockwise, exactly: on a
 * diagonal the result is not on the grid. Written with the integers s = x + y and d = x - y
 * rather than cos and sin, as docs/format-schema.md asks, so that a 0 stays exactly 0.
 */
export function turnPoint(local: GridPoint, rotation: Rotation, mirror: boolean): GridPoint {
  const x = mirror ? -local.x : local.x;
  const y = local.y;
  const s = (x + y) / Math.SQRT2;
  const d = (x - y) / Math.SQRT2;
  switch (rotation) {
    case 0:
      return { x, y };
    case 45:
      return { x: d, y: s };
    case 90:
      return { x: -y, y: x };
    case 135:
      return { x: -s, y: d };
    case 180:
      return { x: -x, y: -y };
    case 225:
      return { x: -d, y: -s };
    case 270:
      return { x: y, y: -x };
    case 315:
      return { x: s, y: -d };
  }
}

/** Rounding of a diagonal pin coordinate (docs/format-schema.md): away from zero, 0 stays 0. */
const awayFromZero = (v: number): number => (v === 0 ? 0 : Math.sign(v) * Math.ceil(Math.abs(v)));

/**
 * Local symbol coordinates of a grid point (a pin) -> grid coordinates.
 * Convention (same as Konva): mirror (x -> -x) first, then clockwise rotation, then translate.
 * On a diagonal, each coordinate is rounded away from zero, as the backend does
 * (docs/format-schema.md): the pins stay on the grid, a little further from the body.
 */
export function toWorld(local: GridPoint, c: GridPlacement): GridPoint {
  const r = turnPoint(local, c.rotation, c.mirror);
  const x = isDiagonalRotation(c.rotation) ? awayFromZero(r.x) : r.x;
  const y = isDiagonalRotation(c.rotation) ? awayFromZero(r.y) : r.y;
  // `+ 0` turns -0 into 0, which keeps positions clean when compared or serialized.
  return { x: x + c.position.x + 0, y: y + c.position.y + 0 };
}

/** Like `toWorld`, without the rounding of the diagonals: for drawings, boxes and texts. */
export function toWorldExact(local: GridPoint, c: GridPlacement): GridPoint {
  const r = turnPoint(local, c.rotation, c.mirror);
  return { x: r.x + c.position.x + 0, y: r.y + c.position.y + 0 };
}

/** The box `local` of the component's frame, turned like the component, on the grid. */
export function turnedRect(local: GridRect, c: GridPlacement): GridRect {
  const { min, max } = local;
  const corners = [min, max, { x: min.x, y: max.y }, { x: max.x, y: min.y }].map((p) =>
    toWorldExact(p, c),
  );
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys) },
    max: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}

export const samePoint = (a: GridPoint, b: GridPoint): boolean => a.x === b.x && a.y === b.y;
