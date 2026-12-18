import type { PluginSettingField, PluginSettingValue, PluginSummary } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { pluginsUpdateSettings, requestPluginRpc } from "../../plugins/rpc";
import { storedPluginKey, updateStoredSettings } from "../../plugins/storage";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow } from "./settingsLayout";

/** The settings a plugin's manifest declares, saved on its server as each field changes. */
export function PluginSettingsForm({
  environmentId,
  plugin,
  onSaved,
}: {
  readonly environmentId: string;
  readonly plugin: PluginSummary;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (key: string, value: PluginSettingValue | null) => {
    setSaving(true);
    setError(null);
    const failure = await requestPluginRpc(pluginsUpdateSettings, environmentId, {
      id: plugin.id,
      values: { [key]: value },
    }).then(
      (result) =>
        updateStoredSettings(
          storedPluginKey(environmentId, plugin.id),
          result.plugin.settings,
        ).then(() => null),
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    );
    setSaving(false);
    setError(failure);
    onSaved();
  };

  const fields = Object.entries(plugin.settingsSchema);
  if (fields.length === 0) return null;
  return (
    <>
      {fields.map(([key, field]) => (
        <SettingsRow
          key={`${plugin.id}:${key}`}
          className="pl-6 sm:pl-8"
          title={field.title}
          description={field.description}
          control={
            <FieldControl
              field={field}
              label={field.title}
              value={plugin.settings[key]}
              disabled={saving}
              onCommit={(value) => void save(key, value)}
            />
          }
        />
      ))}
      {error ? (
        <SettingsRow
          className="pl-6 sm:pl-8"
          title={gt`Could not save that setting`}
          description={error}
        />
      ) : null}
    </>
  );
}

function FieldControl({
  field,
  label,
  value,
  disabled,
  onCommit,
}: {
  readonly field: PluginSettingField;
  readonly label: string;
  readonly value: PluginSettingValue | undefined;
  readonly disabled: boolean;
  readonly onCommit: (value: PluginSettingValue | null) => void;
}) {
  if (field.type === "boolean") {
    return (
      <Switch
        aria-label={label}
        checked={value === true}
        disabled={disabled}
        onCheckedChange={(checked) => onCommit(checked)}
      />
    );
  }
  if (field.type === "string" && field.enum) {
    return (
      <Select
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        onValueChange={(next) => {
          if (typeof next === "string") onCommit(next);
        }}
      >
        <SelectTrigger aria-label={label} className="w-44" size="sm">
          <SelectValue>{typeof value === "string" ? value : ""}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {field.enum.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );
  }
  const text = value === undefined ? "" : String(value);
  const commit = (raw: string) => {
    if (raw === text) return;
    if (raw.trim() === "") return onCommit(null);
    if (field.type === "number") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) onCommit(parsed);
      return;
    }
    onCommit(raw);
  };
  if (field.multiline) {
    return (
      <Textarea
        // Remounts with the saved value, so a reset or another device's change shows.
        key={text}
        aria-label={label}
        className="w-72"
        defaultValue={text}
        disabled={disabled}
        onBlur={(event) => commit(event.currentTarget.value)}
      />
    );
  }
  return (
    <Input
      key={text}
      aria-label={label}
      className="w-56"
      size="sm"
      type={field.type === "number" ? "number" : "text"}
      defaultValue={text}
      disabled={disabled}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit(event.currentTarget.value);
      }}
    />
  );
}
