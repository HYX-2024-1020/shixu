export declare function habitCheckin(meta: {
    checkins?: string[];
}, day: string): {
    status: "active";
    completedAt: string;
    checkins: string[];
};
export interface RankedItem {
    id: string;
    date?: string;
    importance: number;
    pinned: boolean;
    createdAt: string;
    order: number;
    kind?: string;
    time?: string;
}
export declare function compareItems(a: RankedItem, b: RankedItem, sort: string, day: string): number;
