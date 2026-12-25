import type {ReadingCoverage, ProcessingCoverage} from "./reading.mjs";
export type BucketKind =
  | "task"
  | "idea"
  | "habit"
  | "note"
  | "event"
  | "notice"
  | "other";
export interface Source {
  originalText?: string;
  id: string;
  name: string;
  text: string;
}
export interface BucketItem {
  dueCleared?: boolean;
  importance?: number;
  importanceReason?: string;
  group?: string;
  kind: BucketKind;
  title: string;
  summary: string;
  facts: string[];
  nextSteps: string[];
  uncertainties: string[];
  evidence: { sourceId: string; quote: string }[];
  sourceIds: string[];
  due: null | {
    date: string;
    time: string;
    anchor: string;
    sourceId: string;
    timeInferred?: boolean;
    timeReason?: string;
    startDate?: string;
    startTime?: string;
    dateInferred?: boolean;
    dateReason?: string;
  };
}
export interface BucketResult {
  summary: string;
  items: BucketItem[];
  warnings: string[];
}
export interface RelationLink {
  id: string;
  from: string;
  target: string;
  relation: "same" | "related";
  title: string;
  confidence: number;
  contextRefs?: string[];
}
export interface Association {
  state: "pending" | "ready" | "error";
  links: RelationLink[];
  warnings: string[];
}
export interface Coverage {
  attachmentId: string;
  name: string;
  state: "read" | "failed";
  detail: string;
  sourceIds: string[];
}
export interface Attachment {
  hash?: string;
  deletedAt?: string;
  restoredAt?: string;
  id: string;
  name: string;
  size: number;
  type: string;
  blob?: Blob;
}
export interface Packet {
  localVersion?:number|string;
  recordType?: 'board-workspace';
  defaultCardDisposition?: { choice: "kept" | "deleted"; at: string };
  worldLayout?: {
    groups: { id: string; name: string }[];
    hiddenKinds: string[];
  };
  syncVersion?: number;
  syncConflict?: boolean;
  syncAutoOrganize?: boolean;
  receipt?: {
    created: number;
    updated: number;
    merged: number;
    lastAction?: string;
  };
  proposedItems?: BucketItem[];
  retryUnread?: boolean;
  organizedSourceIds?: string[];
  coverage?: Coverage[];
  readingCoverage?: ReadingCoverage[];
  processingCoverage?: ProcessingCoverage;
  itemIds?: string[];
  itemState?: Record<string, ItemState>;
  id: string;
  text: string;
  sources: Source[];
  attachments: Attachment[];
  capturedAt: string;
  captureDate: string;
  captureTimezone?: string;
  status: "pending" | "processing" | "ready" | "error";
  result: BucketResult | null;
  error: string;
  doneIds: number[];
  updatedAt: string;
  remote?: boolean;
  remoteDirty?: boolean;
  deletedAt?: string;
  association?: Association;
}
export interface ItemState {
  chatCreations?: {
    mode: "create" | "split";
    packetId: string;
    itemId: string;
    patches: Record<string, unknown>[];
    beforeItem: BucketItem;
    beforeState: Record<string, unknown>;
    id: string;
  } | null;
  chatMerge?: {
    title: string;
    targets: {
      packetId: string;
      itemId: string;
      title: string;
      beforeItem: BucketItem;
    }[];
  } | null;
  mergedInto?: { packetId: string; itemId: string } | null;
  deletedByMerge?: string | null;
  mergedCard?: {
    sources: { packetId: string; itemId: string; title: string }[];
    initialItem: BucketItem;
    initialState: string;
  } | null;
  defaultDecision?: "pending" | "kept" | "deleted";
  groupIds?: string[];
  groupOrder?: Record<string, number>;
  chatProposals?: {
    id: string;
    items: {
      packetId: string;
      itemId: string;
      title: string;
      baseVersion: number;
      patch: Record<string, unknown>;
      beforeItem: BucketItem;
      beforeState: Record<string, unknown>;
    }[];
  } | null;
  chat?: { id: string; role: "user" | "assistant"; text: string; at: string }[];
  additions?: { id: string; text: string; at: string }[];
  history?: {
    at: string;
    field: string;
    before: string;
    after: string;
    source: string;
  }[];
  origin?: string;
  purgedAt?: string;
  status?: "active" | "progress" | "done";
  completedAt?: string;
  deletedAt?: string;
  starred?: boolean;
  pinned?: boolean;
  importance?: number;
  group?: string;
  order?: number;
  checkins?: string[];
  corrected?: boolean;
}
export interface BucketConfig {
  model: string;
  serviceUrl: string;
  rememberKey: boolean;
}
