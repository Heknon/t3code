import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import type { EnvironmentId } from "@t3tools/contracts";
import { hangarCloudLabel } from "@t3tools/client-runtime/hangar";
import { CloudIcon, PlusIcon, ScaleIcon } from "lucide-react";
import { memo } from "react";
import { T, useGT, useMessages } from "gt-react";

import {
  ADD_TO_MACHINE_LABEL_CLASS,
  type CloudRunOn,
  cloudTemplateValue,
  type EnvironmentOption,
  machineEnvironmentOptions,
  parseCloudTemplateValue,
  resolveActiveCloudChoice,
} from "./BranchToolbar.logic";
import { CloudTemplateItemContent, cloudGroupLabel } from "./CloudTemplateItemContent";
import { Spinner } from "./ui/spinner";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { useComposerMenuProps } from "./chat/composerEventScope";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectValue,
} from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

interface BranchToolbarEnvironmentSelectorProps {
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onAddToMachine?: (() => void) | undefined;
  cloud?: CloudRunOn | undefined;
}

// Action values cannot collide with server-minted environment IDs.
const AUTO_VALUE = "action:auto";
const ADD_MACHINE_VALUE = "action:add-machine";
const environmentValue = (id: EnvironmentId) => `env:${id}`;

export const BranchToolbarEnvironmentSelector = memo(function BranchToolbarEnvironmentSelector({
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  environmentId,
  availableEnvironments,
  onEnvironmentChange,
  onAddToMachine,
  cloud,
}: BranchToolbarEnvironmentSelectorProps) {
  const gt = useGT();
  const messages = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.host",
  );
  const activeEnvironment =
    availableEnvironments.find((env) => env.environmentId === environmentId) ?? null;
  const machines = machineEnvironmentOptions(availableEnvironments);
  const cloudChoice = resolveActiveCloudChoice(activeEnvironment, cloud?.pending ?? null);
  const cloudBusy = cloud?.pending != null;
  const activeLabel = cloud?.pending
    ? hangarCloudLabel(cloud.pending.template, messages)
    : activeEnvironment?.label;

  const environmentItems = [
    ...(onAutoEnvironment
      ? [{ value: AUTO_VALUE, label: autoEnvironmentLabel ?? gt("Auto balance") }]
      : []),
    ...machines.map((env) => ({
      value: environmentValue(env.environmentId),
      label: env.label,
    })),
    ...(cloud?.groups ?? []).flatMap((group) =>
      group.templates.map((template) => ({
        value: cloudTemplateValue({ serverId: group.serverId, template: template.name }),
        label: hangarCloudLabel(template.name, messages),
      })),
    ),
    // The instance a started cloud thread runs on, whatever its server offers now.
    ...(activeEnvironment?.cloud
      ? [
          {
            value: environmentValue(activeEnvironment.environmentId),
            label: activeEnvironment.label,
          },
        ]
      : []),
    ...(onAddToMachine ? [{ value: ADD_MACHINE_VALUE, label: gt("Add to another machine") }] : []),
  ];
  const selectedValue = autoEnvironmentLabel
    ? AUTO_VALUE
    : cloudChoice !== null &&
        environmentItems.some((item) => item.value === cloudTemplateValue(cloudChoice))
      ? cloudTemplateValue(cloudChoice)
      : environmentValue(environmentId);
  const triggerIcon = cloudBusy ? (
    <Spinner className="size-3 shrink-0" />
  ) : activeEnvironment?.cloud || cloud?.pending ? (
    <CloudIcon className="size-3 shrink-0" aria-hidden="true" />
  ) : (
    <EnvironmentMachineIcon
      kind={activeEnvironment?.machine ?? "server"}
      className="size-3 shrink-0"
    />
  );

  // Match the xs control's height and padding: the composer strip has no min-height,
  // and its glass seam assumes that height even when this label is the only control.
  if (envLocked || (onEnvironmentChange === undefined && onAddToMachine === undefined)) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        {triggerIcon}
        <ComposerContextLabel>{activeLabel ?? gt("Run on")}</ComposerContextLabel>
      </span>
    );
    return (
      <SharedTooltipTrigger
        render={lockedRow}
        label={
          activeEnvironment?.cloud
            ? `${activeEnvironment.label} · ${activeEnvironment.cloud.envId}`
            : (activeLabel ?? gt("Run on"))
        }
      />
    );
  }

  return (
    <Select
      modal={false}
      value={selectedValue}
      onValueChange={(value) => {
        const cloudPick = value ? parseCloudTemplateValue(value) : null;
        if (value === ADD_MACHINE_VALUE) {
          onAddToMachine?.();
        } else if (value === AUTO_VALUE) {
          onAutoEnvironment?.();
        } else if (cloudPick !== null) {
          cloud?.onPick(cloudPick);
        } else if (value?.startsWith("env:")) {
          onEnvironmentChange?.(value.slice(4) as EnvironmentId);
        }
      }}
      items={environmentItems}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 max-w-full"
            aria-label={gt("Run on")}
            data-composer-shortcut="composer.host"
            data-composer-context-control
          />
        }
        label={
          <>
            {autoEnvironmentLabel ?? activeLabel ?? gt("Run on")}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {autoEnvironmentLabel ? (
          <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          triggerIcon
        )}
        <ComposerContextLabel>
          <SelectValue />
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup alignItemWithTrigger={false} {...composerFloatingLayerProps}>
        <SelectGroup>
          <SelectGroupLabel>
            <T>Run on</T>
          </SelectGroupLabel>
          {onAutoEnvironment && (
            <SelectItem
              value={AUTO_VALUE}
              onClick={() => {
                if (autoEnvironmentLabel) onAutoEnvironment?.();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <ScaleIcon className="size-3" aria-hidden="true" />
                {autoEnvironmentLabel ?? gt("Auto balance")}
              </span>
            </SelectItem>
          )}
          {machines.map((env) => (
            <SelectItem
              key={env.environmentId}
              value={environmentValue(env.environmentId)}
              disabled={onEnvironmentChange === undefined && env.environmentId !== environmentId}
            >
              <span className="inline-flex items-center gap-1.5">
                <EnvironmentMachineIcon kind={env.machine} className="size-3" />
                {env.label}
              </span>
            </SelectItem>
          ))}
          {activeEnvironment?.cloud &&
          selectedValue === environmentValue(activeEnvironment.environmentId) ? (
            <SelectItem value={environmentValue(activeEnvironment.environmentId)}>
              <span className="inline-flex items-center gap-1.5">
                <CloudIcon className="size-3" aria-hidden="true" />
                {activeEnvironment.label}
              </span>
            </SelectItem>
          ) : null}
          {onAddToMachine ? (
            <SelectItem value={ADD_MACHINE_VALUE}>
              <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                <PlusIcon aria-hidden="true" className="size-3" />
                <T>Add to another machine</T>
              </span>
            </SelectItem>
          ) : null}
        </SelectGroup>
        {(cloud?.groups ?? []).map((group) => (
          <SelectGroup key={group.serverId}>
            <SelectGroupLabel>
              {cloudGroupLabel(group, cloud?.groups.length ?? 0, gt)}
            </SelectGroupLabel>
            {group.templates.map((template) => (
              <SelectItem
                key={template.name}
                value={cloudTemplateValue({ serverId: group.serverId, template: template.name })}
              >
                <CloudTemplateItemContent template={template} />
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectPopup>
    </Select>
  );
});
