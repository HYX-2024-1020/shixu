import { type RequestOptions } from "../shared/bucket-engine.mjs";
import type { BucketItem, ItemState } from "../contracts/index.mjs";
export type ItemPatch = Partial<Pick<BucketItem, "title" | "summary" | "kind" | "due" | "facts" | "dueCleared">> & Partial<Pick<ItemState, "group" | "importance" | "status" | "starred" | "pinned">>;
export declare function validateChat(value: unknown, instruction: string, today: string, currentDue?: BucketItem["due"]): {
    reply: string;
    patch: ItemPatch;
};
export declare function chatWithItem(item: BucketItem, meta: ItemState, instruction: string, sources: string, options: RequestOptions): Promise<{
    reply: string;
    patch: ItemPatch;
}>;
export declare function validateChatUpdate(value: unknown, item: BucketItem, instruction: string, today: string): {
    reply: string;
    patch: ItemPatch;
};
