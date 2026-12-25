import type {SyncEntityRegistry as Registry} from "../contracts/registries.mjs";
export function createSyncEntityRegistry():Registry;
export const SyncEntityRegistry:Registry;
export const registerEntity:Registry["registerEntity"], classifyRecord:Registry["classifyRecord"],isSystemRecord:Registry["isSystemRecord"],isUserPacket:Registry["isUserPacket"];
