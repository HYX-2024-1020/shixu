export const READING_STATES:readonly ["queued","running","applying","done","partial","cancelled","interrupted","paused","error","conflict","purged"];
export const READING_STAGES:readonly ["block","merge","association","visual-review","chat"];
export type ReadingState=typeof READING_STATES[number];
export type ReadingStage=typeof READING_STAGES[number];
export interface ReadingTask {id:string; packetId:string; state:ReadingState; generation?:number; reason?:string; kind?:string; coverage?:ReadingCoverage[]; processing?:ProcessingCoverage;}
export interface ReadingRange {
  sourceId?: string;
  kind?: string;
  start?: number;
  end?: number;
  row?: number;
  rowEnd?: number;
  code?: string;
}
export interface ReadingCoverage {
  attachmentId: string;
  name: string;
  state: string;
  covered: ReadingRange[];
  uncovered: ReadingRange[];
  reasons: string[];
}
export interface ProcessingCoverage {
  partial: boolean;
  processed: ReadingRange[];
  pending: ReadingRange[];
  unread?: ReadingRange[];
}
