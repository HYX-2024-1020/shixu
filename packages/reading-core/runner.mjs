import {RunnerErrors as codes} from "../contracts/errors.mjs";
const failure=(code,cause)=>Object.assign(Error(code,{cause}),{code});
const cancelled=signal=>Object.assign(failure(codes.AI_CANCELLED,signal.reason),{name:"AbortError"});

// Scope a runner to one task, including all retries and stages. There is no receipt lock.
export class AICallRunner {
 #calls=0;
 #limit;
 #usage;
 #guard;
 constructor({maxCalls=64,onUsage,guard}={}){
 if(!Number.isSafeInteger(maxCalls)||maxCalls<1)throw RangeError("maxCalls");
 this.#limit=maxCalls;this.#usage=onUsage;this.#guard=guard;
 }
 get calls(){return this.#calls}
 async run(stage,invoke,{signal=new AbortController().signal}={}){
 if(signal.aborted)throw cancelled(signal);
 if(this.#calls>=this.#limit)throw failure(codes.AI_CALL_LIMIT);
 const blocked=this.#guard?.(stage);
 if(blocked)throw failure(blocked==="budget"?codes.AI_BUDGET_EXCEEDED:codes.AI_CIRCUIT_OPEN);
 const call=++this.#calls;
 let abort;
 const stop=new Promise((_,reject)=>{
 abort=()=>reject(cancelled(signal));
 signal.addEventListener("abort",abort,{once:true});
 });
 let status="error",usage;
 try{
 const result=await Promise.race([stop,Promise.resolve().then(()=>{
 if(signal.aborted)throw cancelled(signal);
 return invoke(signal);
 })]);
 if(signal.aborted)throw cancelled(signal);
 usage=result?.usage;
 status="ok";
 return result;
 }catch(error){
 if(signal.aborted||error?.name==="AbortError"){
 status="cancelled";throw cancelled(signal);
 }
 throw error;
 }finally{
 signal.removeEventListener("abort",abort);
 // Neither a throwing observer nor a pending receipt can block the next call.
 if(this.#usage)void Promise.resolve().then(()=>this.#usage({stage,call,status,usage})).catch(()=>{});
 }
 }
}
