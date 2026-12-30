import {
  Button,
  Field,
  Input,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  TextArea,
} from "@earendil-works/elanor-react";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  ErrorLine,
  RowHeading,
  type ThingSettingsProps,
  useAction,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import type { ArbiterRun, ProfileModelMap, RunConfig } from "./contract.ts";
import { messages } from "./messages.ts";

/** State members watched by the native `igouss.arbiter.run` Settings face. */
export const RUN_SETTINGS_READ = ["config"] as const;

interface SettingsDraft {
  readonly verifyMachine: string;
  readonly allowLocalVerify: boolean;
  readonly autoDispatchAgents: boolean;
  readonly doctrineText: string;
  readonly profileModels: ProfileModelMap;
}

function draftFromConfig(config: RunConfig): SettingsDraft {
  return {
    verifyMachine: config.verifyMachine ?? "",
    allowLocalVerify: config.allowLocalVerify,
    autoDispatchAgents: config.autoDispatchAgents,
    doctrineText: config.doctrineText ?? "",
    profileModels: structuredClone(config.profileModels),
  };
}

function removeProfileKey(models: ProfileModelMap, target: string): ProfileModelMap {
  const next: ProfileModelMap = {};
  for (const [key, value] of Object.entries(models)) {
    if (key !== target) {
      next[key] = value;
    }
  }
  return next;
}

/** Native Pi Roam Settings face for editing `ArbiterRun` dispatch policy and `profileModels`. */
export function RunSettingsPart({
  held,
  readOnly,
  workspace,
}: ThingSettingsProps<typeof ArbiterRun, typeof RUN_SETTINGS_READ>) {
  const { t } = useMessages(messages);
  const machines = useMachines(workspace);
  const sessionModels = useSessionModels(workspace, "new");
  const { config } = held.data;
  const govern = readOnly ? undefined : held.can.govern;
  const saveAction = useAction(held);
  const [draft, setDraft] = useState<SettingsDraft>();
  const [saved, setSaved] = useState(false);
  const [newProfileId, setNewProfileId] = useState("");
  const [newChoice, setNewChoice] = useState<ModelChoice | null>(null);

  const shown = draft ?? draftFromConfig(config);
  const disabled = govern === undefined || saveAction.pending;
  const machineRows = machines.kind === "ready" ? machines.rows : [];
  const modelRows = sessionModels.kind === "ready" ? sessionModels.rows : undefined;

  const updateDraft = (patch: Partial<SettingsDraft>) => {
    setSaved(false);
    setDraft({ ...shown, ...patch });
  };

  const handleAddProfile = () => {
    const trimmed = newProfileId.trim();
    if (trimmed.length === 0 || newChoice === null) {
      return;
    }
    updateDraft({
      profileModels: { ...shown.profileModels, [trimmed]: newChoice },
    });
    setNewProfileId("");
    setNewChoice(null);
  };

  const handleSave = async () => {
    if (govern === undefined) {
      return;
    }
    const result = await saveAction.run((ctx) =>
      govern.configure(
        {
          verifyMachine:
            shown.verifyMachine.length > 0
              ? (shown.verifyMachine as RunConfig["verifyMachine"])
              : null,
          allowLocalVerify: shown.allowLocalVerify,
          autoDispatchAgents: shown.autoDispatchAgents,
          doctrineText: shown.doctrineText.trim().length > 0 ? shown.doctrineText.trim() : null,
          profileModels: shown.profileModels,
        },
        ctx,
      ),
    );
    if (result.kind === "done") {
      setDraft(undefined);
      setSaved(true);
    }
  };

  const profileEntries = Object.entries(shown.profileModels).sort(([a], [b]) => a.localeCompare(b));

  return (
    <Stack align="stretch" data-arbiter-settings gap="small">
      <RowHeading>{t("dispatchPolicyHeading")}</RowHeading>
      <Field.Root>
        <Field.Label>{t("verifyMachineLabel")}</Field.Label>
        <SegmentedControl.Root
          disabled={disabled}
          onValueChange={(values) => {
            updateDraft({ verifyMachine: values[0] ?? "" });
          }}
          value={[shown.verifyMachine]}
        >
          <SegmentedControl.Item value="">{t("verifyMachineNone")}</SegmentedControl.Item>
          {machineRows.map((row) => (
            <SegmentedControl.Item key={row.machine} value={row.machine}>
              {row.name}
            </SegmentedControl.Item>
          ))}
        </SegmentedControl.Root>
      </Field.Root>

      <Stack align="center" direction="row" gap="small">
        <Switch.Root
          aria-label={t("allowLocalVerifyLabel")}
          checked={shown.allowLocalVerify}
          disabled={disabled}
          onCheckedChange={(checked) => updateDraft({ allowLocalVerify: checked })}
        >
          <Switch.Thumb />
        </Switch.Root>
        <Text>{t("allowLocalVerifyLabel")}</Text>
      </Stack>

      <Stack align="center" direction="row" gap="small">
        <Switch.Root
          aria-label={t("autoDispatchAgentsLabel")}
          checked={shown.autoDispatchAgents}
          disabled={disabled}
          onCheckedChange={(checked) => updateDraft({ autoDispatchAgents: checked })}
        >
          <Switch.Thumb />
        </Switch.Root>
        <Text>{t("autoDispatchAgentsLabel")}</Text>
      </Stack>

      <Field.Root>
        <Field.Label>{t("doctrineTextLabel")}</Field.Label>
        <TextArea
          disabled={disabled}
          onValueChange={(value) => updateDraft({ doctrineText: value })}
          placeholder="Optional pinned AGENTS.md revision notes"
          rows={3}
          value={shown.doctrineText}
        />
      </Field.Root>

      <RowHeading>{t("profileModelsLabel")}</RowHeading>
      {profileEntries.length === 0 ? (
        <Text>{t("noProfileModels")}</Text>
      ) : (
        <Stack align="stretch" gap="xSmall">
          {profileEntries.map(([profileId, choice]) => (
            <Stack align="center" direction="row" gap="small" key={profileId} wrap="wrap">
              <Text>{profileId}</Text>
              <ModelPicker
                addProvidersAt={workspace}
                models={modelRows}
                onChange={
                  disabled
                    ? undefined
                    : (nextChoice) =>
                        updateDraft({
                          profileModels: { ...shown.profileModels, [profileId]: nextChoice },
                        })
                }
                value={choice}
              />
              {disabled ? null : (
                <Button
                  hierarchy="tertiary"
                  onClick={() =>
                    updateDraft({ profileModels: removeProfileKey(shown.profileModels, profileId) })
                  }
                >
                  {t("removeProfileModelButton")}
                </Button>
              )}
            </Stack>
          ))}
        </Stack>
      )}

      {disabled ? null : (
        <Stack align="center" direction="row" gap="small" wrap="wrap">
          <Input
            onValueChange={setNewProfileId}
            placeholder={t("profileIdPlaceholder")}
            value={newProfileId}
          />
          <ModelPicker
            addProvidersAt={workspace}
            models={modelRows}
            onChange={setNewChoice}
            value={newChoice}
          />
          <Button
            disabled={newProfileId.trim().length === 0 || newChoice === null}
            hierarchy="tertiary"
            onClick={handleAddProfile}
          >
            {t("addProfileModelButton")}
          </Button>
        </Stack>
      )}

      {govern === undefined ? null : (
        <Stack align="stretch" gap="xSmall">
          <ErrorLine text={saveAction.error} />
          {saved ? <Text>{t("settingsSaved")}</Text> : null}
          <Stack align="end">
            <Button
              disabled={draft === undefined}
              hierarchy="primary"
              onClick={() => {
                handleSave().catch(() => undefined);
              }}
              pending={saveAction.pending}
            >
              {t("saveSettingsButton")}
            </Button>
          </Stack>
        </Stack>
      )}
    </Stack>
  );
}
