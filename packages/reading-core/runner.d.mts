export interface UsageEvent {stage:string;call:number;status:"ok"|"error"|"cancelled";usage?:unknown}
export class AICallRunner{
 constructor(options?:{maxCalls?:number;onUsage?:(event:UsageEvent)=>unknown;guard?:(stage:string)=>"budget"|"circuit"|undefined});
 readonly calls:number;
 run<T>(stage:string,invoke:(signal:AbortSignal)=>Promise<T>|T,options?:{signal?:AbortSignal}):Promise<T>;
}
