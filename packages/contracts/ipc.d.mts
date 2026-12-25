import type {Packet} from "./packet.mjs";
export const DesktopCommands:{readonly store:readonly ["packets","savePackets","removePacket","usage","saveUsage","draft","saveDraft","cleanup","readAttachment","readAttachments"],
readonly board:readonly ["load","save","addFiles","resource","openSource","openResource","show","hide","configureWindow","windowState","resizeStart","resizeEnd"],
readonly cloud:readonly ["status","connect","activate","recoverFailedDraft","local","sync","resolve","cardOperation","taskPreview","materialConsent","purgeAttachment","moreOriginals","renewOriginal","deleteOriginal","downloadOriginal","capabilities","register","login","logout","claim","revokeDevice","password","stopPacket","taskAction","ai","resume"],
readonly update:readonly ["status","check","download"],
readonly key:readonly ["read"],
readonly backup:readonly ["export","import"],
readonly archive:readonly ["archive"],
readonly office:readonly ["office"],
readonly workspace:readonly ["workspace"],
readonly boardLease:readonly ["boardLease"]};
export type Channel=keyof typeof DesktopCommands;
export type DesktopCommand={ [C in Channel]:`${C}.${typeof DesktopCommands[C][number]}` }[Channel];
export interface AttachmentRef {packetId:string;attachmentId:string;hash?:string}
export interface StoreCalls {
 packets:[void,Packet[]];savePackets:[Packet[],Packet[]];removePacket:[string,void];
 usage:[void,unknown[]];saveUsage:[object,void];draft:[void,object|null];saveDraft:[object|null,object|null];cleanup:[void,unknown];
 readAttachment:[AttachmentRef,Uint8Array]; readAttachments:[AttachmentRef[],Uint8Array[]];
}
export type LeaseMetadata={lease:"workspace"|"boardLease";value:string};
export type StoreRequest<K extends keyof StoreCalls>={method:K;value:StoreCalls[K][0];lease:string};
export type StoreInvoke=<K extends keyof StoreCalls>(request:StoreRequest<K>)=>Promise<StoreCalls[K][1]>;
export interface CommandSpec {readonly channel:string;readonly action:string;readonly lease:"workspace"|"boardLease"|"none"}
export interface DesktopCommandRegistry {register(spec:CommandSpec):void;get(key:string):CommandSpec|undefined;list():CommandSpec[]}
export function createDesktopCommandRegistry():DesktopCommandRegistry;
export const DesktopCommandRegistry:DesktopCommandRegistry;
