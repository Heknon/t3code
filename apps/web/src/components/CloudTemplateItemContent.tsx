import type { useGT } from "gt-react";
import { CloudIcon } from "lucide-react";

import type { CloudTemplateGroup } from "./BranchToolbar.logic";

/** A Hangar template in "Run on": its name, and what it is for underneath. */
export function CloudTemplateItemContent({
  template,
}: {
  readonly template: CloudTemplateGroup["templates"][number];
}) {
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <CloudIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
      <span className="flex min-w-0 flex-col">
        <span className="min-w-0 truncate">{template.name}</span>
        {template.description ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs">
            {template.description}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/** "Cloud", or each Hangar server's name once there is more than one. */
export const cloudGroupLabel = (
  group: CloudTemplateGroup,
  groupCount: number,
  gt: ReturnType<typeof useGT>,
) =>
  groupCount > 1
    ? group.serverName
    : gt("Cloud", { $context: "where a thread runs: a cloud environment" });
