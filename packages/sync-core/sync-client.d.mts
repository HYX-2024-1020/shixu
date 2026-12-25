import type {SyncRecord,SyncState,Conflict,BatchOperation,SyncOperation} from "../contracts/sync.mjs";
export interface SyncOptions {
 read():SyncState|null|undefined;
 /** Persist atomically and synchronously. Do not mutate shared snapshots. */
 write(state:Readonly<SyncState>):void;
 request(method:"GET"|"POST",path:string,body?:{epoch:string;operation:SyncOperation}):Promise<unknown>;
 makeId?():string;protocolVersion?:2|3;
}
export interface SyncClient {
 newId():string; applyBatch(operations:readonly BatchOperation[]):string[];putMany(entries:{id:string;patch:object}[]):void;
 put(id:string,data:object):string;remove(id:string):string;restore(id:string):string;purge(id:string):string;
 records():SyncRecord[];pendingCount():number;conflicts():Conflict[];acceptRemote(id:string):void;keepLocalCopy(id:string):string;
 sync():Promise<{pending:number;conflicts:number;capabilities:Record<string,unknown>;epoch:string}>;
}
export function createSyncClient(options:SyncOptions):SyncClient;
export function makeId():string;
