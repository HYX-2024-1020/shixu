export {DesktopCommandRegistry} from "./ipc.mjs";
export interface Registry<T extends {id:string}> {register(spec:T):void; get(id:string):Readonly<T>|undefined;list():Readonly<T>[]}
export function createRegistry<T extends {id:string}>(initial?:readonly T[]):Registry<T>;
export interface EntitySpec {id:string;system:boolean;matches(record:unknown):boolean}
export interface SyncEntityRegistry extends Registry<EntitySpec>{registerEntity(spec:EntitySpec):void; classifyRecord(record:unknown):string|null;isSystemRecord(record:unknown):boolean;isUserPacket(record:unknown):boolean}
export interface StageSpec {id:string;run?:(input:unknown,signal:AbortSignal)=>Promise<unknown>}
export interface ReadingStageRegistry extends Registry<StageSpec>{registerStage(spec:StageSpec):void}
export interface AttachmentReaderRegistry extends Registry<{id:string;supports(name:string):boolean;read(bytes:Uint8Array,signal:AbortSignal):Promise<unknown>}>{}
export interface WorkspaceViewRegistry extends Registry<{id:string;project(records:readonly unknown[],options?:unknown):unknown}>{}
export function createAttachmentReaderRegistry():AttachmentReaderRegistry;
export function createWorkspaceViewRegistry():WorkspaceViewRegistry;
