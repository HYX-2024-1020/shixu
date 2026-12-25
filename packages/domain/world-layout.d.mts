import type { Packet } from "../contracts/index.mjs";
export declare const LAYOUT_ID = "shixu_world_layout";
export declare function worldLayout(packets: Packet[]): NonNullable<Packet["worldLayout"]>;
export declare function layoutPacket(packets: Packet[], layout: NonNullable<Packet["worldLayout"]>): Packet;

export function isBoardRecord(record:unknown):boolean;
export function isLayoutRecord(record:unknown):boolean;
export function isSystemRecord(record:unknown):boolean;
