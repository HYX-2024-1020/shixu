import { useEffect, useState } from "react";

export default function GroupMembership({
  name,
  checked,
  change,
  notify,
}: {
  name: string;
  checked: boolean;
  change: (checked: boolean) => Promise<boolean | undefined>;
  notify: (message: string) => void;
}) {
  const [pending, setPending] = useState<boolean | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => setPending(null), [checked]);
  return (
    <label>
      <input
        type="checkbox"
        checked={pending ?? checked}
        disabled={busy}
        aria-busy={busy}
        onChange={async (e) => {
          const desired = e.target.checked;
          setPending(desired);
          setBusy(true);
          try {
            if (!(await change(desired))) setPending(null);
          } catch (error) {
            setPending(null);
            notify((error as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      />
      {name}
      {busy && <span aria-hidden="true"> · 保存中…</span>}
    </label>
  );
}
