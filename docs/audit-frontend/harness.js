// Frontend audit (#458): timing harness pasted into the browser console of `pnpm dev`.
// Each step dispatches one event, as the user's mouse or keyboard would.
// The browser may slow its frames when the window is hidden: instead of waiting for frames, each
// step measures the main-thread work it causes, in two parts. "react": from the event to the end
// of the work React schedules for it (two macrotasks later). "draw": a synchronous redraw of the
// Konva stage, the work of the next frame. Their sum is the cost of one frame (60 fps = 16.7 ms).
const tick = () =>
  new Promise((r) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => r();
    c.port2.postMessage(0);
  });
window.raf2 = async () => {
  await tick();
  await tick();
};
const drawTime = () => {
  const t = performance.now();
  window.Konva.stages[0].draw();
  return performance.now() - t;
};
window.__rafTimeout = 0;
const med = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a[a.length >> 1];
};
const r1 = (x) => Math.round(x * 10) / 10;
// Median of each part, and the worst whole step.
const stats = (react, draw) => ({
  react: r1(med(react)),
  draw: r1(med(draw)),
  frame: r1(med(react.map((x, i) => x + draw[i]))),
  worst: r1(Math.max(...react.map((x, i) => x + draw[i]))),
});
const canvas = () => document.querySelector(".konvajs-content");
window.audit = {
  // Opens a generated schematic through the launcher's entry point.
  async open(n) {
    const text = await fetch(`/audit-tmp/ladder-${n}.psice`).then((r) =>
      r.text(),
    );
    const t0 = performance.now();
    await window.psiceOpenFile(`ladder-${n}.psice`, text);
    await raf2();
    return Math.round(performance.now() - t0);
  },
  async fit() {
    [...document.querySelectorAll("button")]
      .find((b) =>
        (b.getAttribute("aria-label") || b.title || "").startsWith(
          "Ajuster la vue",
        ),
      )
      ?.click();
    await raf2();
  },
  // Mouse wheel over the middle of the schematic, alternately in and out.
  async zoom(k = 10) {
    const el = canvas();
    const r = el.getBoundingClientRect();
    const react = [];
    const draw = [];
    for (let i = 0; i < k; i++) {
      const t = performance.now();
      el.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: i % 2 ? 100 : -100,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
      await raf2();
      react.push(performance.now() - t);
      draw.push(drawTime());
    }
    return stats(react, draw);
  },
  // Middle button held down and moved: the view follows the mouse.
  async pan(k = 15) {
    const el = canvas();
    const r = el.getBoundingClientRect();
    const cx = r.left + 200;
    const cy = r.top + 200;
    const react = [];
    const draw = [];
    el.querySelector("canvas").dispatchEvent(
      new MouseEvent("mousedown", {
        button: 1,
        buttons: 4,
        clientX: cx,
        clientY: cy,
        bubbles: true,
      }),
    );
    for (let i = 1; i <= k; i++) {
      const t = performance.now();
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          button: 1,
          buttons: 4,
          clientX: cx + i * 5,
          clientY: cy + i * 3,
          bubbles: true,
        }),
      );
      await raf2();
      react.push(performance.now() - t);
      draw.push(drawTime());
    }
    window.dispatchEvent(
      new MouseEvent("mouseup", {
        button: 1,
        clientX: cx,
        clientY: cy,
        bubbles: true,
      }),
    );
    return stats(react, draw);
  },
  // The pointer crosses the schematic (wires and pins light their node).
  async hover(k = 15) {
    const c = canvas().querySelector("canvas");
    const r = c.getBoundingClientRect();
    const react = [];
    const draw = [];
    for (let i = 0; i < k; i++) {
      const t = performance.now();
      c.dispatchEvent(
        new MouseEvent("mousemove", {
          clientX: r.left + 50 + i * 23,
          clientY: r.top + 60 + (i % 7) * 41,
          bubbles: true,
        }),
      );
      await raf2();
      react.push(performance.now() - t);
      draw.push(drawTime());
    }
    return stats(react, draw);
  },
  // Ctrl+A, then the whole schematic moved with the arrow keys. Held-down arrows merge into one
  // undo step, which is undone at the end so the file stays unchanged.
  async moveAll(k = 6) {
    const key = (o) =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, ...o }),
      );
    key({ key: "a", ctrlKey: true });
    await raf2();
    const react = [];
    const draw = [];
    for (let i = 0; i < k; i++) {
      const t = performance.now();
      key({ key: i % 2 ? "ArrowLeft" : "ArrowRight" });
      await raf2();
      react.push(performance.now() - t);
      draw.push(drawTime());
    }
    key({ key: "Escape" });
    key({ key: "z", ctrlKey: true });
    await raf2();
    return stats(react, draw);
  },
  // Six separate edits (the value of six resistors), then each one undone with Ctrl+Z.
  async undo() {
    const { useEditorStore } = await import("/src/store/index.ts");
    const s = () => useEditorStore.getState();
    const resistors = s()
      .doc.components.filter((c) => c.type === "resistor")
      .slice(0, 6);
    resistors.forEach((c, i) => {
      s().setParam(c.id, "resistance", `${i + 2}k`);
      s().sealHistory();
    });
    await raf2();
    const react = [];
    const draw = [];
    for (let i = 0; i < resistors.length; i++) {
      const t = performance.now();
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
        }),
      );
      await raf2();
      react.push(performance.now() - t);
      draw.push(drawTime());
    }
    return stats(react, draw);
  },
  async all(n) {
    const res = { n };
    if (n) res.open = await this.open(n);
    await this.fit();
    res.zoom = await this.zoom();
    res.pan = await this.pan();
    res.hover = await this.hover();
    res.moveAll = await this.moveAll();
    res.undo = await this.undo();
    return res;
  },
};
("harness ready");
