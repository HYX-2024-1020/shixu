import {READING_STAGES,ReadingErrors,createRegistry} from "../contracts/index.mjs";
export * from "../shared/reading-view.mjs";
export {AICallRunner} from "./runner.mjs";

const active=["queued","running","applying"];
const transitions={
 queued:["running","paused","interrupted","cancelled","error"],
 running:["queued","applying","paused","interrupted","cancelled","error","conflict"],
 applying:["done","partial","paused","interrupted","cancelled","error","conflict"],
 paused:["queued","purged","cancelled","applying"],
 interrupted:["queued","purged","cancelled","applying"],
 error:["queued","purged","cancelled","applying"],
 conflict:["purged","cancelled","applying"],
 cancelled:["queued","purged"],done:["purged"],partial:["purged"],purged:[]
};
export function transitionTask(task,state,generation=task.generation){
 if(generation!==task.generation)throw failure(ReadingErrors.STALE_TASK);
 if(!Object.hasOwn(transitions,task.state)||!transitions[task.state].includes(state))
 throw failure(ReadingErrors.INVALID_TASK_TRANSITION);
 const invalidate=!active.includes(state)||!active.includes(task.state);
 return {...task,state,generation:(task.generation??0)+Number(invalidate)};
}
function failure(code){return Object.assign(Error(code),{code})}

export function createReadingStageRegistry(){
 const registry=createRegistry(READING_STAGES.map(id=>({id})));
 return {...registry,registerStage:registry.register};
}
export const ReadingStageRegistry=createReadingStageRegistry();
export const registerStage=ReadingStageRegistry.registerStage;
export function summarizeCoverage(coverage=[]){
 return coverage.reduce((s,c)=>{
 s.attachments++;s.covered+=c.covered.length;s.uncovered+=c.uncovered.length;
 if(c.uncovered.length||!c.covered.length)s.partial=true;
 return s;
 },{attachments:0,covered:0,uncovered:0,partial:false});
}
// Windows are half-open offsets in the same material. Union overlaps before counting.
export function summarizeWindows(windows,total){
 if(!Number.isSafeInteger(total)||total<0)throw failure(ReadingErrors.INVALID_READER_WINDOW);
 const pending=[];
 let cursor=0,covered=0;
 for(const {start,end} of [...windows].sort((a,b)=>a.start-b.start)){
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>total)
 throw failure(ReadingErrors.INVALID_READER_WINDOW);
 if(start>cursor)pending.push({start:cursor,end:start});
 covered+=Math.max(0,end-Math.max(cursor,start));
 cursor=Math.max(cursor,end);
 }
 if(cursor<total)pending.push({start:cursor,end:total});
 return {total,covered,pending,complete:!pending.length};
}
