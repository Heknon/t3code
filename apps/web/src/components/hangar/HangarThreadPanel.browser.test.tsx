import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { HangarZone } from "@t3tools/hangar/protocol";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { HangarZoneCountSuffix } from "./HangarMapZones";
import { ThreadCloudZonesRows } from "./ThreadCloudZonesRows";
import { useRightPanelStore } from "~/rightPanelStore";
import { HangarThreadPanel } from "./HangarThreadPanel";

const withoutHandle = ({ handle: _handle, ...rest }: HangarZone): HangarZone => rest;

const zone = (fields: Partial<HangarZone>): HangarZone => ({
  zoneId: "z-1",
  envId: "env-1",
  kind: "namespace",
  size: { cpus: 4, memory: "8gb" },
  state: "ready",
  handle: "hangar-z-1",
  reason: "Load-test the new cache at 200 rps",
  createdAt: "2026-11-27T10:00:00.000Z",
  expiresAt: "2026-11-28T10:00:00.000Z",
  pending: [],
  ...fields,
});

const zones: ReadonlyArray<HangarZone> = [
  zone({}),
  zone({
    zoneId: "z-2",
    kind: "android-device",
    size: { units: { devices: 2 } },
    options: { android: "14" },
    provider: "lab",
    kindInfo: { description: "Android devices leased from the lab, reached over ADB", apps: false },
    handle: "sahara/z-2",
    reason: "Run the checkout UI tests on two phones",
  }),
  withoutHandle(
    zone({
      zoneId: "z-3",
      state: "pending",
      size: { cpus: 12, memory: "16gb" },
      reason: "Soak test overnight against a production-sized dataset",
      pending: [
        {
          id: "zr-1",
          zoneId: "z-3",
          envId: "env-1",
          owner: "alice",
          type: "create",
          reason: "Soak test overnight",
          exceeds:
            "12 CPUs is over the 4 CPUs granted without approval; 16 GB is over the 8 GB granted without approval",
          rule: "perf-testing",
          state: "pending",
          createdAt: "2026-11-27T10:00:00.000Z",
          decideBy: "2026-11-28T10:00:00.000Z",
        },
      ],
    }),
  ),
  zone({ zoneId: "z-4", state: "released", handle: "hangar-z-4", message: "released by alice" }),
];

const released: Array<string> = [];
const decided: Array<string> = [];
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: async () => true }));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand:
    () =>
    async (input: {
      readonly zoneId?: string;
      readonly requestId?: string;
      readonly approve?: boolean;
    }) => {
      if (input.zoneId) released.push(input.zoneId);
      if (input.requestId) decided.push(`${input.requestId}:${input.approve ? "approve" : "deny"}`);
      return AsyncResult.success(undefined);
    },
}));
vi.mock("~/hangar/state", () => ({
  hangar: {
    connectionIsHangarAtom: (environmentId: string) => Atom.make(environmentId === "cloud"),
    connectionZonesAtom: (environmentId: string) =>
      Atom.make(environmentId === "cloud" ? { serverId: "s1", envId: "env-1", zones } : null),
    environmentAtom: () =>
      Atom.make(
        AsyncResult.success({
          envId: "env-1",
          owner: "alice",
          state: "ready",
          provider: "kubernetes",
          template: "perf",
          createdAt: "2026-11-27T10:00:00.000Z",
          lastActiveAt: "2026-11-27T10:00:00.000Z",
        }),
      ),
    zoneAppsAtom: () =>
      Atom.make(
        AsyncResult.success([
          {
            name: "checkout-api",
            state: "ready",
            objects: [
              { kind: "Deployment", name: "checkout-api" },
              { kind: "Service", name: "checkout-api" },
            ],
          },
        ]),
      ),
    approvalsAtom: () => Atom.make({ approver: true, items: [{ id: "zr-1" }] }),
    releaseZone: {},
    keepZone: {},
    extendZone: {},
  },
}));

describe("HangarThreadPanel", () => {
  it("shows the thread's cloud environment and its zones: apps, devices, approvals, history", async () => {
    await using screen = await render(
      <div style={{ width: 420, height: 900 }}>
        <HangarThreadPanel environmentId={EnvironmentId.make("cloud")} />
      </div>,
    );
    await expect.element(screen.getByText("perf")).toBeVisible();
    await expect.element(screen.getByText("hangar-z-1")).toBeVisible();
    await expect.element(screen.getByText("checkout-api")).toBeVisible();
    await expect.element(screen.getByText(/2 devices · android 14 · from lab/)).toBeVisible();
    await expect.element(screen.getByText(/hangar-zone connect/)).toBeVisible();
    await expect
      .element(screen.getByText("12 CPUs is over the 4 CPUs granted without approval"))
      .toBeVisible();
    await expect.element(screen.getByText("Past zones (1)")).toBeVisible();

    // An approver decides right here.
    await expect.element(screen.getByText(/Needs your approval by/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await vi.waitFor(() => expect(decided).toEqual(["zr-1:approve"]));

    // Release asks first, then releases that zone.
    await userEvent.click(screen.getByRole("button", { name: "Release" }).first());
    await vi.waitFor(() => expect(released).toEqual(["z-1"]));
  });

  it("says a thread outside Hangar has no zones", async () => {
    await using screen = await render(
      <HangarThreadPanel environmentId={EnvironmentId.make("local")} />,
    );
    await expect
      .element(screen.getByText(/does not run in a Hangar cloud environment/))
      .toBeVisible();
  });

  it("adds the zone count to a Hangar environment's status on the map, and nothing elsewhere", async () => {
    await using screen = await render(
      <p>
        Connected
        <HangarZoneCountSuffix environmentId={EnvironmentId.make("cloud")} />|
        <HangarZoneCountSuffix environmentId={EnvironmentId.make("local")} />
      </p>,
    );
    await expect.element(screen.getByText("Connected · 3 zones, 1 waiting|")).toBeVisible();
  });

  it("lists a cloud thread's live zones in its details, and a row opens the Cloud tab", async () => {
    const threadId = ThreadId.make("thread-1");
    await using screen = await render(
      <ThreadCloudZonesRows environmentId={EnvironmentId.make("cloud")} threadId={threadId} />,
    );
    await expect.element(screen.getByText(/hangar-z-1 · namespace/)).toBeVisible();
    await expect.element(screen.getByText("waiting for approval")).toBeVisible();
    await expect.element(screen.getByText(/hangar-z-4/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByText(/hangar-z-1 · namespace/));
    await vi.waitFor(() =>
      expect(JSON.stringify(useRightPanelStore.getState().byThreadKey)).toContain('"cloud"'),
    );
  });
});
