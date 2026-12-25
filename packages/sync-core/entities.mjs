import {createRegistry} from "../contracts/registries.mjs";
import {isBoardRecord,isLayoutRecord} from "../domain/world-layout.mjs";
export function createSyncEntityRegistry(){
 const registry=createRegistry([
 {id:"board-workspace",matches:isBoardRecord,system:true},
 {id:"world-layout",matches:isLayoutRecord,system:true},
 {id:"packet",matches:r=>!!r && typeof r==="object" && !!(r.data??r).id && !r.purged && r.data!==null,system:false}
 ]);
 function registerEntity(spec){
 if(typeof spec?.matches!=="function"||typeof spec.system!=="boolean") throw TypeError("Invalid entity");
 registry.register(spec);
 }
 function classifyRecord(record){
 for(const spec of registry.list())if(spec.id!=="packet"&&spec.matches(record))return spec.id;
 return registry.get("packet").matches(record)?"packet":null;
 }
 return {...registry,register:registerEntity,registerEntity,classifyRecord,
 isSystemRecord:r=>registry.get(classifyRecord(r))?.system===true,
 isUserPacket:r=>classifyRecord(r)==="packet"};
}
export const SyncEntityRegistry=createSyncEntityRegistry();
export const {registerEntity,classifyRecord,isSystemRecord,isUserPacket}=SyncEntityRegistry;
