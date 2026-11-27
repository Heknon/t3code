import { useAtom } from "@effect/atom-react";

import { cloudThreadDialogOpenAtom } from "~/hangar/state";
import { HangarCloudDialog } from "./HangarCloudDialog";

export function HangarCloudDialogHost() {
  const [open, setOpen] = useAtom(cloudThreadDialogOpenAtom);
  return open ? <HangarCloudDialog open onOpenChange={setOpen} startThread /> : null;
}
