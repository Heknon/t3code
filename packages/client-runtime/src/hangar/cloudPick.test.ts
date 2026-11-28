import { EnvironmentId } from "@t3tools/contracts";
import type { HangarEnvironment } from "@t3tools/hangar/protocol";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  type HangarCloudPick,
  type HangarCloudPickSteps,
  hangarCloudLabel,
  hangarCloudPickText,
  hangarCloudRepositoryUrl,
  preferredHangarCloudChoice,
  runHangarCloudPick,
} from "./cloudPick.ts";

const environment = (fields: Partial<HangarEnvironment>): HangarEnvironment => ({
  envId: "env-1",
  owner: "user",
  state: "ready",
  createdAt: "2026-11-27T00:00:00.000Z",
  lastActiveAt: "2026-11-27T00:00:00.000Z",
  provider: "kubernetes",
  ...fields,
});

const choice = { serverId: "s1", template: "default", repoUrl: "https://github.com/acme/app" };
const cloudId = EnvironmentId.make("cloud-1");

/** Steps whose results the test settles, recording each state the pick writes. */
const makeSteps = (overrides: Partial<HangarCloudPickSteps> = {}) => {
  let current: HangarCloudPick | null = null;
  const written: Array<HangarCloudPick["_tag"]> = [];
  const remembered: Array<string> = [];
  const steps: HangarCloudPickSteps = {
    provision: async () =>
      AsyncResult.success({ environment: environment({ state: "pending" }), reused: false }),
    connect: async () => AsyncResult.success(cloudId),
    remember: (input) => void remembered.push(`${input.serverId}/${input.template}`),
    read: () => current,
    write: (pick) => {
      current = pick;
      written.push(pick._tag);
    },
    ...overrides,
  };
  return { steps, written, remembered, current: () => current };
};

describe("runHangarCloudPick", () => {
  it("creates the environment, adds it to T3 Code and remembers the template", async () => {
    const provisioned: Array<unknown> = [];
    const harness = makeSteps({
      provision: async (input) => {
        provisioned.push(input);
        return AsyncResult.success({ environment: environment({ envId: "env-9" }), reused: true });
      },
    });
    await runHangarCloudPick(choice, harness.steps);
    expect(provisioned).toEqual([choice]);
    expect(harness.written).toEqual(["provisioning", "waiting", "connected"]);
    expect(harness.current()).toMatchObject({ envId: "env-9", environmentId: cloudId });
    expect(harness.remembered).toEqual(["s1/default"]);
  });

  it("says why it failed and stays put", async () => {
    const harness = makeSteps({
      connect: async () => AsyncResult.failure(Cause.fail(new Error("Bootstrap failed: no disk"))),
    });
    await runHangarCloudPick(choice, harness.steps);
    expect(harness.current()).toMatchObject({
      _tag: "failed",
      template: "default",
      message: "Bootstrap failed: no disk",
    });
    expect(harness.remembered).toEqual([]);
  });

  it("stops writing once the person chose something else", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const harness = makeSteps({
      provision: async () => {
        await gate;
        return AsyncResult.success({ environment: environment({}), reused: false });
      },
    });
    const run = runHangarCloudPick(choice, harness.steps);
    // Choosing a machine clears the pick; a newer pick replaces it.
    harness.steps.write({ _tag: "failed", serverId: "s1", template: "gpu", message: "" });
    release();
    await run;
    expect(harness.written).toEqual(["provisioning", "failed"]);
    expect(harness.remembered).toEqual([]);
  });
});

describe("hangarCloudPickText", () => {
  it("follows the environment while it comes up", () => {
    const waiting: HangarCloudPick = {
      _tag: "waiting",
      serverId: "s1",
      template: "default",
      envId: "env-1",
      reused: false,
    };
    expect(hangarCloudPickText(waiting, environment({ state: "bootstrapping" })).detail).toBe(
      "Waking the environment… (bootstrapping)",
    );
    expect(hangarCloudPickText(waiting, environment({})).detail).toBe(
      "Connecting to the cloud environment…",
    );
  });
});

describe("cloud naming", () => {
  it("names a cloud environment by its template, never its id", () => {
    expect(hangarCloudLabel("default")).toBe("Cloud · default");
    expect(hangarCloudLabel(undefined)).toBe("Cloud");
  });

  it("offers the template used last, else the first one offered", () => {
    const templates = (serverId: string) => (serverId === "s2" ? [{ name: "gpu" }] : []);
    expect(preferredHangarCloudChoice([{ id: "s1" }, { id: "s2" }], templates)).toEqual({
      serverId: "s2",
      template: "gpu",
    });
    expect(
      preferredHangarCloudChoice([{ id: "s1" }, { id: "s2", lastTemplate: "big" }], templates),
    ).toEqual({ serverId: "s2", template: "big" });
    expect(preferredHangarCloudChoice([{ id: "s1" }], () => [])).toBeNull();
  });

  it("clones the person's own remote, without its login", () => {
    expect(
      hangarCloudRepositoryUrl({
        repositoryIdentity: {
          canonicalKey: "github.com/acme/app",
          locator: {
            source: "git-remote",
            remoteName: "upstream",
            remoteUrl: "https://github.com/acme/app",
          },
          origin: {
            canonicalKey: "github.com/me/app",
            remoteUrl: "https://me:secret@github.com/me/app",
          },
        },
      }),
    ).toBe("https://github.com/me/app");
    expect(hangarCloudRepositoryUrl({ repositoryIdentity: null })).toBeNull();
  });
});
