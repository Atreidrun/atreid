// Generates ops/calendar/nyse-sessions.json for 2026 and 2027.
// Holidays and early closes follow the published NYSE holiday schedule.
// Times are 09:30 to 16:00 America/New_York, or 13:00 on early-close days.
import { writeFileSync } from "node:fs";

const HOLIDAYS = new Set([
  "2026-01-01","2026-01-19","2026-02-16","2026-04-03","2026-05-25","2026-06-19","2026-07-03","2026-09-07","2026-11-26","2026-12-25",
  "2027-01-01","2027-01-18","2027-02-15","2027-03-26","2027-05-31","2027-06-18","2027-07-05","2027-09-06","2027-11-25","2027-12-24",
]);
const EARLY_CLOSE = new Set(["2026-11-27","2026-12-24","2027-11-26"]);
// US daylight saving time: second Sunday of March to first Sunday of November.
const DST = { 2026: ["2026-03-08", "2026-11-01"], 2027: ["2027-03-14", "2027-11-07"] };

const pad = (n) => String(n).padStart(2, "0");
const sessions = [];
for (let d = new Date(Date.UTC(2026, 0, 1)); d.getUTCFullYear() <= 2027; d.setUTCDate(d.getUTCDate() + 1)) {
  const dow = d.getUTCDay();
  const key = d.toISOString().slice(0, 10);
  if (dow === 0 || dow === 6 || HOLIDAYS.has(key)) continue;
  const [s, e] = DST[d.getUTCFullYear()];
  const offset = key >= s && key < e ? 4 : 5; // hours behind UTC
  const openH = 9 + offset, closeH = (EARLY_CLOSE.has(key) ? 13 : 16) + offset;
  sessions.push({ openUtc: `${key}T${pad(openH)}:30:00Z`, closeUtc: `${key}T${pad(closeH)}:00:00Z` });
}
writeFileSync("ops/calendar/nyse-sessions.json", JSON.stringify({
  source: "NYSE Holidays & Trading Hours, https://www.nyse.com/trade/hours-calendars (2026 and 2027 holidays and 1:00 p.m. early closes)",
  note: "Regular sessions only (9:30 to 16:00 ET). Every holiday and early close checked against the NYSE page on 2026-11-28.",
  sessions,
}, null, 2) + "\n");
console.log(`${sessions.length} sessions`);
