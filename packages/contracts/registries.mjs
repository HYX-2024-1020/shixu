// Registration order is stable. Reject duplicate keys instead of replacing built-ins.
export function createRegistry(initial=[]){
 const specs=new Map();
 function register(spec){
 if(typeof spec?.id!=="string" || !spec.id.trim() || specs.has(spec.id))throw Error("Invalid or duplicate registration: "+spec?.id);
 specs.set(spec.id,Object.freeze({...spec}));
 }
 initial.forEach(register);
 return {register,get:id=>specs.get(id),list:()=>[...specs.values()]};
}
export const createAttachmentReaderRegistry=()=>createRegistry();
export const createWorkspaceViewRegistry=()=>createRegistry();
export {DesktopCommandRegistry} from "./ipc.mjs";
