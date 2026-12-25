import type { Packet } from "../contracts/index.mjs";
export declare class CardOperationError extends Error {
}
export declare function mergeCardDeletion(packets: Packet[], target: CardTarget, deletedAt: string): Packet[];
export type CardTarget = {
    packetId: string;
    itemId: string;
};
export declare function undoCardMerge(packets: Packet[], target: CardTarget, preserveEdited?: boolean): Packet[];
