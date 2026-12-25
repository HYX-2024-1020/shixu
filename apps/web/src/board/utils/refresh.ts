// Coalesce focus, visibility and IPC signals. A slow read can have at most
// one trailing refresh. Hidden windows resume on their next visibility event.
export function refreshSchedule(
  refresh: () => Promise<void>,
  visible: () => boolean,
  interval: number,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let queued = false;
  let stopped = false;

  function schedule(delay: number) {
    clearTimeout(timer);
    if (!stopped && visible()) timer = setTimeout(run, delay);
  }
  async function run() {
    if (stopped || !visible()) return;
    running = true;
    try {
      await refresh();
    } finally {
      running = false;
      schedule(queued ? 180 : interval);
      queued = false;
    }
  }
  function request() {
    if (running) queued = true;
    else schedule(180);
  }
  schedule(interval);
  return {
    request,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
