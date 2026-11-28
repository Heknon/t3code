import { createHangarAtoms } from "@t3tools/client-runtime/hangar";

import { connectionAtomRuntime } from "../connection/runtime";

export const hangar = createHangarAtoms(connectionAtomRuntime);
