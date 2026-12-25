import type { BucketItem } from "../contracts/index.mjs";
export declare function cardCopy(item: Pick<BucketItem, "title" | "summary" | "facts">): {
    title: string;
    summary: string;
};
