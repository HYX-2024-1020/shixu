export const SYNC_PROTOCOLS:readonly [2,3];
export const OPERATION_TYPES:readonly ["put","delete","restore","purge"];
export type OperationType=typeof OPERATION_TYPES[number];
export interface RecordData {id:string; recordType?:string;worldLayout?:unknown;[key:string]:unknown}
export interface SyncRecord<T=RecordData>{id:string;version:number;data:T|null;deletedAt:string|null;purged:boolean;pending?:boolean;conflict?:boolean}
export type BatchOperation={id:string}&({type:"put";patch:object}|{type:"put";data:object}|{type:Exclude<OperationType,"put">});
export interface SyncOperation {id:string;type:OperationType;baseVersion:number;opId:string;data?:object;resultPatch?:{fields:object;items:{index:number;value:unknown}[]}}
export interface Pending {operation:SyncOperation;dependsOn:string|null;local:SyncRecord}
export interface Conflict {id:string;local:SyncRecord;code:string}
export interface SyncState {version:1;epoch:string|null;cursor:number;records:Record<string,SyncRecord>;outbox:Pending[];conflicts:Conflict[]}
export interface Changes {epoch:string;cursor:number;more:boolean;records:SyncRecord[]}
export interface SyncAck {opId:string;acceptedVersion:number;record:SyncRecord}
