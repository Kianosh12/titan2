/**
 * Collaboration persistence contract (Phase 5). Every read and write is
 * owner-scoped; adapters must never return another owner's records.
 */

import type {
  BotId,
  EvidenceId,
  GroupId,
  MessageId,
  OwnerId,
  TaskId,
} from '../../domain/identifiers.js'
import type {
  CollaborationGroup,
  DelegationRecord,
  GroupMember,
  GroupMessage,
  GroupSettings,
  GroupTask,
  GroupTaskStatus,
  DelegationStatus,
  SharedEvidence,
} from '../../domain/collaboration/collaboration.js'

export interface CollaborationStore {
  saveDelegation(record: DelegationRecord): Promise<void>
  getDelegation(delegationId: string, ownerId: OwnerId): Promise<DelegationRecord | null>
  findDelegationByKey(ownerId: OwnerId, idempotencyKey: string): Promise<DelegationRecord | null>
  updateDelegation(record: DelegationRecord, expectedStatus?: DelegationStatus): Promise<DelegationRecord | null>
  listDelegations(ownerId: OwnerId, options?: { readonly parentBotId?: BotId }): Promise<readonly DelegationRecord[]>

  saveGroup(group: CollaborationGroup): Promise<void>
  getGroup(groupId: GroupId, ownerId: OwnerId): Promise<CollaborationGroup | null>
  listGroups(ownerId: OwnerId): Promise<readonly CollaborationGroup[]>
  updateGroupName(groupId: GroupId, ownerId: OwnerId, name: string): Promise<CollaborationGroup | null>
  getGroupSettings(groupId: GroupId, ownerId: OwnerId): Promise<GroupSettings | null>
  saveGroupSettings(settings: GroupSettings): Promise<void>
  listGroupSettings(ownerId: OwnerId): Promise<readonly GroupSettings[]>
  addMember(member: GroupMember): Promise<void>
  getMember(groupId: GroupId, botId: BotId, ownerId: OwnerId): Promise<GroupMember | null>
  listMembers(groupId: GroupId, ownerId: OwnerId): Promise<readonly GroupMember[]>

  saveTask(task: GroupTask): Promise<void>
  getTask(taskId: TaskId, ownerId: OwnerId): Promise<GroupTask | null>
  findTaskByDedupe(groupId: GroupId, ownerId: OwnerId, dedupeKey: string): Promise<GroupTask | null>
  listTasks(groupId: GroupId, ownerId: OwnerId): Promise<readonly GroupTask[]>
  updateTask(task: GroupTask, expectedStatus?: GroupTaskStatus): Promise<GroupTask | null>

  appendMessage(message: GroupMessage): Promise<{ readonly message: GroupMessage; readonly appended: boolean }>
  getMessageByDedupe(groupId: GroupId, ownerId: OwnerId, dedupeKey: string): Promise<GroupMessage | null>
  listMessages(groupId: GroupId, ownerId: OwnerId, options?: { readonly limit?: number }): Promise<readonly GroupMessage[]>

  saveEvidence(evidence: SharedEvidence): Promise<void>
  listEvidence(groupId: GroupId, ownerId: OwnerId, options?: { readonly sharedOnly?: boolean }): Promise<readonly SharedEvidence[]>
}

export type CollaborationIds = {
  readonly newDelegationId: () => string
  readonly newGroupId: () => GroupId
  readonly newTaskId: () => TaskId
  readonly newMessageId: () => MessageId
  readonly newEvidenceId: () => EvidenceId
}
