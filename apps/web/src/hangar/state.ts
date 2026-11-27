import { Atom } from "effect/reactivity";
import { createHangarAtoms } from "@t3tools/client-runtime/hangar";

import { connectionAtomRuntime } from "../connection/runtime";

export const hangar = createHangarAtoms(connectionAtomRuntime);

/** Whether the "New thread in a cloud environment" dialog is open; the command palette opens it. */
export const cloudThreadDialogOpenAtom = Atom.make(false).pipe(Atom.keepAlive);
