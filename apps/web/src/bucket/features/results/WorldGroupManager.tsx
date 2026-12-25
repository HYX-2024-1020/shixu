import type { RefObject } from "react";
import { categories } from "../../client-ui";
import { layoutPacket } from "../../world-layout";
import type { Packet } from "../../types";

export interface WorldLayoutState {
  groups: { id: string; name: string }[];
  hiddenKinds: string[];
}

export default function WorldGroupManager({
  layout,
  latestPackets,
  newGroup,
  setNewGroup,
  activeGroup,
  setActiveGroup,
  kind,
  setKind,
  save,
  notify,
}: {
  layout: WorldLayoutState;
  latestPackets: RefObject<Packet[]>;
  newGroup: string;
  setNewGroup: (v: string) => void;
  activeGroup: string;
  setActiveGroup: (v: string) => void;
  kind: string;
  setKind: (v: string) => void;
  save: (packet: Packet) => Promise<void>;
  notify: (message: string) => void;
}) {
  return (
    <section className="world-group-manager">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await save(
              layoutPacket(latestPackets.current, {
                ...layout,
                groups: [
                  ...layout.groups,
                  { id: crypto.randomUUID(), name: newGroup.trim() },
                ],
              }),
            );
            setNewGroup("");
          } catch (e) {
            notify((e as Error).message);
          }
        }}
      >
        <input
          aria-label="新小组名称"
          value={newGroup}
          maxLength={80}
          onChange={(e) => setNewGroup(e.target.value)}
        />
        <button disabled={!newGroup.trim()}>建立小组</button>
      </form>
      {layout.groups.map((g, i) => (
        <div key={g.id}>
          <b>{g.name}</b>
          <button
            onClick={async () => {
              const name = prompt("小组新名称", g.name);
              if (name?.trim())
                try {
                  await save(
                    layoutPacket(latestPackets.current, {
                      ...layout,
                      groups: layout.groups.map((x) =>
                        x.id === g.id ? { ...x, name: name.trim() } : x,
                      ),
                    }),
                  );
                } catch (e) {
                  notify((e as Error).message);
                }
            }}
          >
            改名
          </button>
          <button
            disabled={!i}
            onClick={async () => {
              const groups = [...layout.groups];
              [groups[i - 1], groups[i]] = [groups[i], groups[i - 1]];
              try {
                await save(
                  layoutPacket(latestPackets.current, {
                    ...layout,
                    groups,
                  }),
                );
              } catch (e) {
                notify((e as Error).message);
              }
            }}
          >
            上移
          </button>
          <button
            onClick={async () => {
              if (!confirm("删除小组？组内卡片保留，其他小组不受影响。"))
                return;
              try {
                await save(
                  layoutPacket(latestPackets.current, {
                    ...layout,
                    groups: layout.groups.filter((x) => x.id !== g.id),
                  }),
                );
                if (activeGroup === g.id) setActiveGroup("");
              } catch (e) {
                notify((e as Error).message);
              }
            }}
          >
            删除小组
          </button>
        </div>
      ))}
      <p>显示类型入口（隐藏不删除内容）</p>
      {Object.entries(categories).map(([k, label]) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={!layout.hiddenKinds.includes(k)}
            onChange={async (e) => {
              try {
                await save(
                  layoutPacket(latestPackets.current, {
                    ...layout,
                    hiddenKinds: e.target.checked
                      ? layout.hiddenKinds.filter((x) => x !== k)
                      : [...layout.hiddenKinds, k],
                  }),
                );
                if (kind === k) setKind("all");
              } catch (e) {
                notify((e as Error).message);
              }
            }}
          />
          {label}
        </label>
      ))}
    </section>
  );
}
