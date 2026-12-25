import type {Changes,SyncRecord} from "../contracts/sync.mjs";
export function hydrateReadingChanges(request:(method:"GET",path:string)=>Promise<unknown>,path:string):Promise<Changes>;
export function createPageCache(limit?:number):{clear():void;page(epoch:string,record:SyncRecord,offset?:number,size?:number):{offset:number;version:number;total:number;text:string}};
