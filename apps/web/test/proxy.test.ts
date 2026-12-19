// The launch site's host rules: www goes to the bare host, every other host is left alone.
import { describe, expect, it } from "vitest";
import { canonicalRedirect } from "../proxy";

describe("canonical host redirect", () => {
  it("sends www to the bare host with the same path and query", () => {
    expect(canonicalRedirect("www.atreid.run", "atreid.run", "/lend?x=1")).toBe("https://atreid.run/lend?x=1");
    expect(canonicalRedirect("WWW.atreid.run:443", "atreid.run", "/")).toBe("https://atreid.run/");
  });
  it("leaves the bare host, the service domain and an unset or odd value alone", () => {
    expect(canonicalRedirect("atreid.run", "atreid.run", "/")).toBeNull();
    expect(canonicalRedirect("web-live.up.railway.app", "atreid.run", "/")).toBeNull();
    expect(canonicalRedirect("www.atreid.run", undefined, "/")).toBeNull();
    expect(canonicalRedirect("www.atreid.run", "https://atreid.run", "/")).toBeNull();
    expect(canonicalRedirect(null, "atreid.run", "/")).toBeNull();
  });
});
