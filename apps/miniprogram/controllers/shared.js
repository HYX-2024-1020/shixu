const SKINS = "shixu:mini:skins:v1";
const FILTERS = "shixu:mini:filters:v1";
const jobsKey = (base) => `shixu:mini:jobs:v1:${base}`;
const ACTIVE_JOB_STATES = ["submitting", "queued", "running", "applying"];
const captureKey = (space) => `shixu:mini:last-capture:${space}`;
const DRAFT = "shixu:mini:draft:v1";
function dateInfo(now) {
  const pad = (n) => String(n).padStart(2, "0");
  return {
    capturedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    captureDate: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
  };
}

module.exports = { SKINS, FILTERS, jobsKey, ACTIVE_JOB_STATES, captureKey, DRAFT, dateInfo };
