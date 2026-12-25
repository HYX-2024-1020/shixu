import type {ReadingTask,ReadingState,ReadingCoverage,ReadingStageRegistry as Registry} from "../contracts/index.mjs";
export * from "../shared/reading-view.mjs";
export {AICallRunner} from "./runner.mjs";
export function transitionTask<T extends ReadingTask>(task:T,state:ReadingState,generation?:number):Omit<T,"state"|"generation">&{state:ReadingState;generation:number};
export function createReadingStageRegistry():Registry;
export const ReadingStageRegistry:Registry;
export const registerStage:Registry["registerStage"];
export function summarizeCoverage(coverage?:ReadingCoverage[]):{attachments:number;covered:number;uncovered:number;partial:boolean};
interface WindowRange{start:number;end:number}
export function summarizeWindows(windows:readonly WindowRange[],total:number):{total:number;covered:number;pending:WindowRange[];complete:boolean};
