import type { SyncRecord } from "../contracts/sync.mjs";

export interface ProjectedTask {
  id: string;
  packetId: string;
  kind: string;
  state: string;
  active: boolean;
  error: string;
  processing: unknown;
  reading: unknown;
  actions: string[];
  hasPreview: boolean;
}

export interface TaskProjectionResult {
  items: ProjectedTask[];
  activeCount: number;
  byPacket: Map<string, ProjectedTask>;
}

export function taskProjection(
  jobs?: Record<string, any>[],
  records?: SyncRecord[],
): TaskProjectionResult;
