import { describe, expect, it } from "vitest";

import { resolveVersion } from "./appVersion";
import { version } from "./version";

describe("resolveVersion (#363)", () => {
  it("takes the version of a release tag, with or without the v", () => {
    expect(resolveVersion("v0.4.0", "0.1.0")).toBe("0.4.0");
    expect(resolveVersion("1.2.3", "0.1.0")).toBe("1.2.3");
    expect(resolveVersion(" v1.0.0-rc.1 ", "0.1.0")).toBe("1.0.0-rc.1");
  });

  it("marks any other build as a dev one, whatever the file version", () => {
    expect(resolveVersion(undefined, "0.1.0")).toBe("0.1.0-dev");
    expect(resolveVersion("", "0.1.0")).toBe("0.1.0-dev");
    expect(resolveVersion("main", "0.1.0")).toBe("0.1.0-dev");
    expect(resolveVersion("v1.2", "0.1.0")).toBe("0.1.0-dev");
    expect(resolveVersion(undefined, "0.1.0-dev")).toBe("0.1.0-dev");
  });

  it("is injected into the app as a version number", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
