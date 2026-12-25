import { useState, type ChangeEvent } from "react";
import {
  absoluteItem,
  setDeadline,
  deadlineLabel,
  parseDeadline,
} from "../../../../../../packages/shared/deadlines.mjs";
import { categories } from "../../client-ui";
import { errorMessage } from "../../error-message";
import { localDate } from "../../local-date";
import type { BucketKind, Packet } from "../../types";
import type { ResultRow } from "./results-model";

export default function ItemEditor({
  row,
  save,
  notify,
  onSaved,
  editing,
}: {
  editing: boolean;
  row: ResultRow;
  save: (packet: Packet) => Promise<void>;
  notify: (message: string) => void;
  onSaved: () => void;
}) {
  const { p, item, index, id, meta } = row;
  const values = {
    title: item.title ?? "",
    summary: item.summary ?? "",
    facts: item.facts.join("\n"),
    uncertainties: item.uncertainties.join("\n"),
    kind: item.kind ?? "",
    date:
      (item.due?.startDate
        ? deadlineLabel(item.due).replace(" → ", " 至 ")
        : item.due?.date) ?? "",
    time: (item.due?.startDate ? "" : item.due?.time) ?? "",
    importance: meta.importance ?? item.importance ?? 1,
    group: meta.group ?? "",
    order: meta.order ?? index,
  };
  // Only override fields the user touched. Sync can still refresh the others.
  const [draft, setDraft] = useState<
    Partial<Record<keyof typeof values, string>>
  >({});
  function field(name: keyof typeof values) {
    return {
      value: draft[name] ?? values[name],
      onChange: (
        event: ChangeEvent<
          HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
        >,
      ) => {
        const value = event.currentTarget.value;
        setDraft((previous) => ({ ...previous, [name]: value }));
      },
    };
  }
  return (
    <section className="item-editor" hidden={!editing}>
      <h3>编辑内容与分组</h3>
      <form
        key={id}
        onSubmit={async (e) => {
          e.preventDefault();
          const data = { ...values, ...draft };
          const date = data.date;
          const deadlineChanged =
            draft.date !== undefined || draft.time !== undefined;
          let parsedDue = item.due;
          try {
            if (deadlineChanged)
              parsedDue = date
                ? parseDeadline(date, localDate(), String(data.time || ""))
                : null;
          } catch (error) {
            notify((error as Error).message);
            return;
          }
          const items = [...p.result!.items];
          items[index] = {
            ...item,
            title: String(data.title).trim(),
            kind: String(data.kind) as BucketKind,
            due: parsedDue,
          };
          items[index] = {
            ...items[index],
            summary: String(data.summary || ""),
            facts: String(data.facts || "")
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean),
            uncertainties: String(data.uncertainties || "")
              .split("\n")
              .filter(Boolean),
          };
          const normalized = {
            ...absoluteItem(items[index], localDate()),
            due: item.due,
          };
          items[index] = deadlineChanged
            ? setDeadline(normalized, items[index].due, p.captureDate)
            : normalized;
          const edits = [
            ["标题", item.title, items[index].title],
            ["分类", item.kind, items[index].kind],
            ["日期", item.due?.date || "", items[index].due?.date || ""],
            ["总结", item.summary, items[index].summary],
          ]
            .filter(([, before, after]) => before !== after)
            .map(([field, before, after]) => ({
              at: new Date().toISOString(),
              field,
              before,
              after,
              source: "人工确认",
            }));
          try {
            await save({
              ...p,
              result: { ...p.result!, items },
              itemState: {
                ...p.itemState,
                [id]: {
                  ...meta,
                  corrected: true,
                  history: [...(meta.history || []), ...edits],
                  importance: Number(data.importance),
                  group: String(data.group || ""),
                  order: Number(data.order),
                },
              },
            });
          } catch (error) {
            notify(errorMessage(error));
            return;
          }
          setDraft({});
          notify("修改已保存，原始来源保留");
          onSaved();
        }}
      >
        <label>
          标题
          <input name="title" required maxLength={150} {...field("title")} />
        </label>
        <label>
          总结
          <textarea name="summary" aria-label="总结" {...field("summary")} />
        </label>
        <label>
          关键要求（每行一项）
          <textarea
            name="facts"
            aria-label="关键要求（每行一项）"
            {...field("facts")}
          />
        </label>
        <label>
          备注（每行一项）
          <textarea
            name="uncertainties"
            aria-label="备注（每行一项）"
            {...field("uncertainties")}
          />
        </label>
        <label>
          分类
          <select name="kind" {...field("kind")}>
            {Object.entries(categories).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          日期
          <input
            type="text"
            name="date"
            placeholder="26号 / 26-28 / 明天14:00到16:00"
            {...field("date")}
          />
        </label>
        <label>
          时间
          <input type="time" name="time" {...field("time")} />
        </label>
        <label>
          重要程度
          <select name="importance" {...field("importance")}>
            <option value="0">低</option>
            <option value="1">普通</option>
            <option value="2">高</option>
          </select>
        </label>
        <label>
          课程 / 项目
          <input name="group" {...field("group")} list="project-groups" />
        </label>
        <label>
          自定义位置
          <input name="order" type="number" {...field("order")} />
        </label>
        <button type="submit">保存修改</button>
      </form>
    </section>
  );
}
