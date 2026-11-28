import { createHangarAtoms, createHangarCloudPicks } from "@t3tools/client-runtime/hangar";

import { connectionAtomRuntime } from "../connection/runtime";

export const hangar = createHangarAtoms(connectionAtomRuntime);

/** Each draft's move to a cloud template, kept while the person leaves the draft. */
export const cloudPicks = createHangarCloudPicks(hangar);

/** The templates each signed-in Hangar server offers, for "Run on". */
export const cloudTemplateGroupsAtom = cloudPicks.templateGroupsAtom;
