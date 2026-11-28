import { describe, expect, it } from "vite-plus/test";

import { hangarZoneStateLabel, hangarZoneSummary } from "./hangarPresentation";

describe("hangarZoneSummary", () => {
  it("names built-in kinds and counts CPUs, memory and pods", () => {
    expect(
      hangarZoneSummary({ kind: "namespace", size: { cpus: 1, memory: "512mb", pods: 4 } }),
    ).toBe("Kubernetes namespace · 1 CPU · 512 MB · 4 pods");
  });

  it("uses a plugin's own words for its kind and units, with the options asked", () => {
    expect(
      hangarZoneSummary({
        kind: "android-device",
        kindInfo: { description: "Android devices from the lab" },
        size: { units: { devices: 1 } },
        options: { android: "14" },
      }),
    ).toBe("Android devices from the lab · 1 device · android 14");
  });

  it("keeps a state it does not know as Hangar sent it", () => {
    expect(hangarZoneStateLabel("checkpoint")).toBe("Needs an answer");
    expect(hangarZoneStateLabel("hibernating")).toBe("hibernating");
  });
});
