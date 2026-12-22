import type { EditorDoc } from "../store";

/** The points of a PWL source as LTspice or a script writes them, with all their digits. */
export const pwlPoints = (count: number): string =>
  Array.from({ length: count }, (_, i) => `${(i + 1) * 1.2345678e-6} ${Math.sin(i / 7) * 5}`).join(
    " ",
  );

/** A schematic with one voltage source V1 (id `c1`) whose PWL points are `points`. */
export const pwlDoc = (points: string): EditorDoc => ({
  components: [
    {
      id: "c1",
      type: "voltage_source",
      name: "V1",
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: false,
      params: { waveform: "pwl", points },
    },
  ],
  wires: [],
  junctions: [],
  texts: [],
  parameters: [],
});
