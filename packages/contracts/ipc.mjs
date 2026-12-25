export const DesktopCommands=Object.freeze({store:Object.freeze(["packets","savePackets","removePacket","usage","saveUsage","draft","saveDraft","cleanup","readAttachment","readAttachments"]),
board:Object.freeze(["load","save","addFiles","resource","openSource","openResource","show","hide","configureWindow","windowState","resizeStart","resizeEnd"]),
cloud:Object.freeze(["status","connect","activate","recoverFailedDraft","local","sync","resolve","cardOperation","taskPreview","materialConsent","purgeAttachment","moreOriginals","renewOriginal","deleteOriginal","downloadOriginal","capabilities","register","login","logout","claim","revokeDevice","password","stopPacket","taskAction","ai","resume"]),
update:Object.freeze(["status","check","download","install"]),
key:Object.freeze(["read"]),
backup:Object.freeze(["export","import"]),
archive:Object.freeze(["archive"]),
office:Object.freeze(["office"]),
workspace:Object.freeze(["workspace"]),
boardLease:Object.freeze(["boardLease"])});
export function createDesktopCommandRegistry(){
 const entries=new Map();
 function register({channel,action,lease="none"}){
 const key=channel+"."+action;
 if(!channel||!action||entries.has(key))throw Error("Invalid or duplicate command: "+key);
 entries.set(key,Object.freeze({channel,action,lease}));
 }
 for(const [channel,names] of Object.entries(DesktopCommands))
 for(const action of names) register({channel,action,lease:channel==="board"?"boardLease":channel==="store"?"workspace":"none"});
 return {register,get:key=>entries.get(key),list:()=>[...entries.values()]};
}
export const DesktopCommandRegistry=createDesktopCommandRegistry();
