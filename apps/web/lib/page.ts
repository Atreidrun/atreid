import "server-only";
import { headers } from "next/headers";
import { DATA_MODE } from "./data";
import { nowFor } from "./clock";

export async function pageNow(): Promise<number> {
  const h = await headers();
  const demoTime = new URL(h.get("x-url") ?? "http://x/").searchParams.get("demoTime");
  return nowFor(DATA_MODE, demoTime);
}
