/**
 * Groups created from the Agent Max "Create Group" page. The Nora
 * collaboration backend is the source of truth: groups with a durable
 * `remoteGroupId` read and write through `noraApi`, and the local list only
 * mirrors the remote rows so the UI can render while offline. Members
 * reference durable backend bot ids.
 */

import { MODEL_LEVELS, type ModelLevel } from "./botSettingsStore";
import { botClient, NoraApiError } from "./botClient";

export interface BotGroup {
  id: string;
  name: string;
  memberIds: string[];
  adminIds: string[];
  mutedIds: string[];
  supervisorId: string | null;
  /** Collaboration group id on the Nora backend once synced. */
  remoteGroupId?: string;
  modelId: string;
  modelLevel: ModelLevel;
  memberModels: Record<string, string>;
  settings: {
    muteNotifications: boolean;
    onlyAdminsAdd: boolean;
  };
  createdAt: string;
}

const GROUPS_KEY = "agentmax:groups";

function readAll(): BotGroup[] {
  try {
    const raw = window.localStorage.getItem(GROUPS_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is BotGroup => {
        if (typeof entry !== "object" || entry === null) return false;
        const candidate = entry as Partial<BotGroup>;
        return typeof candidate.id === "string" && typeof candidate.name === "string" && Array.isArray(candidate.memberIds);
      })
      .map((entry) => ({
        ...entry,
        supervisorId: typeof entry.supervisorId === "string" ? entry.supervisorId : null,
        modelId: typeof entry.modelId === "string" ? entry.modelId : "",
        modelLevel: MODEL_LEVELS.some((level) => level.id === entry.modelLevel) ? entry.modelLevel : "medium",
        memberModels: typeof entry.memberModels === "object" && entry.memberModels !== null ? entry.memberModels : {},
      }));
  } catch {
    return [];
  }
}

function writeAll(groups: BotGroup[]): void {
  try {
    window.localStorage.setItem(GROUPS_KEY, JSON.stringify(groups));
  } catch {
    // Storage unavailable: groups stay in memory for this session only.
  }
}

function configOf(group: BotGroup): Record<string, unknown> {
  const memberModels: Record<string, string> = {};
  for (const [id, modelId] of Object.entries(group.memberModels)) {
    if (modelId.length > 0) memberModels[id] = modelId;
  }
  const botIds = (ids: string[]) => ids.filter((id) => id.startsWith("bot_"));
  return {
    ...(group.modelId.length > 0 && { modelId: group.modelId }),
    modelLevel: group.modelLevel,
    memberModels,
    ...(group.supervisorId !== null && { supervisorBotId: group.supervisorId }),
    adminBotIds: botIds(group.adminIds),
    mutedBotIds: botIds(group.mutedIds),
    muteNotifications: group.settings.muteNotifications,
    onlyAdminsAdd: group.settings.onlyAdminsAdd,
  };
}

function fromRemote(raw: Record<string, unknown>, fallback: BotGroup | undefined): BotGroup {
  const config = (raw["config"] ?? {}) as Record<string, unknown>;
  const legacySettings =
    typeof config["settings"] === "object" && config["settings"] !== null
      ? (config["settings"] as Record<string, unknown>)
      : {};
  const modelLevel = MODEL_LEVELS.some((level) => level.id === config["modelLevel"])
    ? (config["modelLevel"] as ModelLevel)
    : fallback?.modelLevel ?? "medium";
  const stringArray = (value: unknown): string[] | null =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;
  const adminIds = stringArray(config["adminBotIds"]) ?? fallback?.adminIds ?? [];
  const mutedIds = stringArray(config["mutedBotIds"]) ?? fallback?.mutedIds ?? [];
  return {
    id: fallback?.id ?? `grp_${String(raw["groupId"] ?? Date.now().toString(36))}`,
    remoteGroupId: typeof raw["groupId"] === "string" ? raw["groupId"] : fallback?.remoteGroupId,
    name: typeof raw["name"] === "string" ? raw["name"] : fallback?.name ?? "",
    memberIds:
      fallback?.memberIds ??
      (Array.isArray(raw["memberBotIds"]) ? (raw["memberBotIds"] as string[]) : []),
    adminIds,
    mutedIds,
    supervisorId:
      typeof config["supervisorBotId"] === "string" ? config["supervisorBotId"] : fallback?.supervisorId ?? null,
    modelId: typeof config["modelId"] === "string" ? config["modelId"] : fallback?.modelId ?? "",
    modelLevel,
    memberModels:
      typeof config["memberModels"] === "object" && config["memberModels"] !== null
        ? { ...(config["memberModels"] as Record<string, string>) }
        : fallback?.memberModels ?? {},
    settings: {
      muteNotifications:
        typeof config["muteNotifications"] === "boolean"
          ? config["muteNotifications"]
          : legacySettings["muteNotifications"] === true,
      onlyAdminsAdd:
        typeof config["onlyAdminsAdd"] === "boolean"
          ? config["onlyAdminsAdd"]
          : legacySettings["onlyAdminsCanAddMembers"] === true,
    },
    createdAt: typeof raw["createdAt"] === "string" ? raw["createdAt"] : fallback?.createdAt ?? new Date().toISOString(),
  };
}

function persistLocal(groups: BotGroup[]): void {
  // Only groups without a durable backend row are kept locally; synced rows
  // are re-read from the backend so there is no second source of truth.
  writeAll(groups.filter((group) => group.remoteGroupId === undefined));
}

/** Remote groups first (newest first), then any local-only rows. */
export async function loadGroups(): Promise<BotGroup[]> {
  let remote: BotGroup[] = [];
  let failed = false;
  try {
    const client = botClient();
    const rows = await client.listGroups();
    remote = await Promise.all(
      rows
        .filter((row) => typeof row["groupId"] === "string")
        .map(async (row) => {
          const group = fromRemote(row, undefined);
          const groupId = group.remoteGroupId;
          if (groupId === undefined) return group;
          // The list row carries no members; read them so the chat screen and
          // mention routing resolve the real agents of the group.
          const members = await client.groupMembers(groupId).catch(() => []);
          const memberIds = members
            .map((entry) => (typeof entry["botId"] === "string" ? entry["botId"] : null))
            .filter((id): id is string => id !== null);
          const coordinator = members.find((entry) => entry["role"] === "coordinator");
          const coordinatorId =
            coordinator !== undefined && typeof coordinator["botId"] === "string" ? coordinator["botId"] : null;
          return {
            ...group,
            memberIds: memberIds.length > 0 ? memberIds : group.memberIds,
            supervisorId: group.supervisorId ?? coordinatorId,
          };
        }),
    );
  } catch (error) {
    failed = error instanceof NoraApiError || error instanceof Error;
  }
  const local = readAll().filter((group) => group.remoteGroupId === undefined);
  if (failed && remote.length === 0) return [...remote, ...local];
  return [...remote, ...local];
}

export async function createGroup(input: {
  name: string;
  memberIds: string[];
  adminIds: string[];
  mutedIds: string[];
}): Promise<BotGroup> {
  const localId = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const draft: BotGroup = {
    id: localId,
    name: input.name.trim(),
    memberIds: [...new Set(input.memberIds)],
    adminIds: [...new Set(input.adminIds)],
    mutedIds: [...new Set(input.mutedIds)],
    supervisorId: null,
    modelId: "",
    modelLevel: "medium",
    memberModels: {},
    settings: { muteNotifications: false, onlyAdminsAdd: false },
    createdAt: new Date().toISOString(),
  };
  const client = botClient();
  // The create contract is name + memberBotIds + coordinatorBotId; settings
  // ride on a follow-up PATCH because the create route takes no config.
  const created = (await client.createGroup({
    name: draft.name,
    memberBotIds: draft.memberIds.filter((id) => id.startsWith("bot_")),
    coordinatorBotId: draft.memberIds.find((id) => id.startsWith("bot_")) ?? "",
  })) as { readonly group?: { readonly groupId?: unknown } };
  const rawGroup = created["group"];
  const remoteGroupId =
    typeof rawGroup === "object" && rawGroup !== null && typeof (rawGroup as Record<string, unknown>)["groupId"] === "string"
      ? ((rawGroup as Record<string, unknown>)["groupId"] as string)
      : null;
  if (remoteGroupId !== null) {
    await client.updateGroupRemote(remoteGroupId, { config: configOf(draft) });
  }
  const group: BotGroup = {
    ...draft,
    ...(remoteGroupId !== null && { remoteGroupId }),
  };
  persistLocal([...readAll(), group]);
  return group;
}

export async function updateGroup(group: BotGroup): Promise<BotGroup> {
  if (group.remoteGroupId !== undefined) {
    const client = botClient();
    await client.updateGroupRemote(group.remoteGroupId, { name: group.name, config: configOf(group) });
    return group;
  }
  persistLocal(readAll().map((entry) => (entry.id === group.id ? group : entry)));
  return group;
}
