// One timer for the desktop queue and local clocks. Wakeups reset their deadlines.
type Job = { period: number; due: number; run: (wake: boolean) => void };
const jobs = new Set<Job>();
let timer: number | undefined;
let wakeAt = Infinity;
let lastWake = -Infinity;
function schedule() {
  window.clearTimeout(timer);
  if (!jobs.size) return;
  const next = Math.min(wakeAt, ...Array.from(jobs, (job) => job.due));
  timer = window.setTimeout(tick, Math.max(0, next - performance.now()));
}
function tick() {
  const now = performance.now();
  const wake = now >= wakeAt;
  if (wake) {
    lastWake = now;
    wakeAt = Infinity;
  }
  for (const job of jobs) {
    if (!wake && job.due > now) continue;
    job.due = now + job.period;
    job.run(wake);
  }
  schedule();
}
function requestWake() {
  if (wakeAt !== Infinity) return;
  wakeAt = Math.max(performance.now() + 100, lastWake + 1500);
  schedule();
}
export function subscribeRefresh(period: number, run: Job["run"]) {
  const job = { period, run, due: performance.now() + period };
  jobs.add(job);
  if (jobs.size === 1) {
    window.addEventListener("focus", requestWake);
    window.addEventListener("online", requestWake);
  }
  schedule();
  return () => {
    jobs.delete(job);
    if (!jobs.size) {
      window.removeEventListener("focus", requestWake);
      window.removeEventListener("online", requestWake);
      wakeAt = Infinity;
      lastWake = -Infinity;
    }
    schedule();
  };
}
