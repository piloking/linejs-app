// Unit tests for the cover adapter (cover.ts) over a fake linejs
// Timeline: result normalization (ProfileCover / envelope / bare
// URL / default), 24h TTL cache incl. negative caching, in-flight
// dedupe, failure resolving null without caching, and the
// pre-vendor absence of getHomeCover / getGroupCover.
import { describe, expect, it, vi } from "vitest";
import { COVER_TTL_MS, CoverAdapter, coverUrlFromResult } from "./cover";

const OBS_INFO = {
  type: "PHOTO",
  objectId: "oid-1",
  serviceName: "myhome",
  obsNamespace: "c",
};

describe("coverUrlFromResult", () => {
  it("builds the OBS display URL from coverObsInfo", () => {
    expect(coverUrlFromResult({ homeId: "u1", coverObsInfo: OBS_INFO }))
      .toBe("https://obs.line-apps.com/r/myhome/c/oid-1");
  });

  it("default / unset covers resolve null", () => {
    expect(coverUrlFromResult({ isDefaultCover: true, coverObsInfo: OBS_INFO }))
      .toBeNull();
    expect(coverUrlFromResult({ homeId: "u1" })).toBeNull();
    expect(coverUrlFromResult({ coverObsInfo: null })).toBeNull();
    expect(coverUrlFromResult(null)).toBeNull();
    expect(coverUrlFromResult(undefined)).toBeNull();
    expect(coverUrlFromResult("not-a-url")).toBeNull();
  });

  it("accepts bare URL, direct fields, and one envelope level", () => {
    expect(coverUrlFromResult("https://example.com/cover.jpg"))
      .toBe("https://example.com/cover.jpg");
    expect(coverUrlFromResult({ coverUrl: "https://example.com/a.jpg" }))
      .toBe("https://example.com/a.jpg");
    expect(coverUrlFromResult({ result: { coverObsInfo: OBS_INFO } }))
      .toBe("https://obs.line-apps.com/r/myhome/c/oid-1");
    expect(coverUrlFromResult({ data: { coverObsInfo: OBS_INFO } }))
      .toBe("https://obs.line-apps.com/r/myhome/c/oid-1");
  });

  it("a url on coverObsInfo wins over URL construction", () => {
    expect(coverUrlFromResult({
      coverObsInfo: { ...OBS_INFO, url: "https://cdn.example.com/x.jpg" },
    })).toBe("https://cdn.example.com/x.jpg");
  });

  it("videoCoverObsInfo alone is not a still background", () => {
    expect(coverUrlFromResult({ videoCoverObsInfo: OBS_INFO })).toBeNull();
  });
});

function makeAdapter(timeline: Record<string, unknown>, now = () => 1_000_000) {
  const onError = vi.fn();
  const adapter = new CoverAdapter({
    timeline: () => timeline as never,
    now,
    onError,
  });
  return { adapter, onError };
}

describe("CoverAdapter", () => {
  it("calls getHomeCover(homeId) / getGroupCover(groupMid), reads HomeCover.url", async () => {
    const getHomeCover = vi.fn(async () => ({ url: "https://example.com/user-cover.jpg" }));
    const getGroupCover = vi.fn(async () => ({ url: "https://example.com/group-cover.jpg" }));
    const { adapter } = makeAdapter({ getHomeCover, getGroupCover });
    await expect(adapter.getUserCover("u-aoi"))
      .resolves.toBe("https://example.com/user-cover.jpg");
    await expect(adapter.getGroupCover("c-group"))
      .resolves.toBe("https://example.com/group-cover.jpg");
    expect(getHomeCover).toHaveBeenCalledWith("u-aoi");
    expect(getGroupCover).toHaveBeenCalledWith("c-group");
  });

  it("HomeCover null (unset) resolves null", async () => {
    const { adapter } = makeAdapter({
      getHomeCover: vi.fn(async () => null),
      getGroupCover: vi.fn(async () => null),
    });
    await expect(adapter.getUserCover("u-aoi")).resolves.toBeNull();
    await expect(adapter.getGroupCover("c-group")).resolves.toBeNull();
  });

  it("absent getters (pre-vendor) resolve null", async () => {
    const { adapter } = makeAdapter({});
    await expect(adapter.getUserCover("u-aoi")).resolves.toBeNull();
    await expect(adapter.getGroupCover("c-group")).resolves.toBeNull();
  });

  it("caches within the TTL, refetches after, dedupes in flight", async () => {
    let now = 1_000_000;
    const getHomeCover = vi.fn(async () => ({ coverObsInfo: OBS_INFO }));
    const { adapter } = makeAdapter({ getHomeCover }, () => now);
    await Promise.all([adapter.getUserCover("u1"), adapter.getUserCover("u1")]);
    await adapter.getUserCover("u1");
    expect(getHomeCover).toHaveBeenCalledTimes(1);
    now += COVER_TTL_MS;
    await adapter.getUserCover("u1");
    expect(getHomeCover).toHaveBeenCalledTimes(2);
  });

  it("negative results are cached; failures are not", async () => {
    const getHomeCover = vi.fn()
      .mockResolvedValueOnce({ isDefaultCover: true })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue({ coverObsInfo: OBS_INFO });
    const { adapter, onError } = makeAdapter({ getHomeCover });
    await expect(adapter.getUserCover("u-default")).resolves.toBeNull();
    await expect(adapter.getUserCover("u-default")).resolves.toBeNull();
    expect(getHomeCover).toHaveBeenCalledTimes(1);

    await expect(adapter.getUserCover("u-flaky")).resolves.toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
    await expect(adapter.getUserCover("u-flaky"))
      .resolves.toBe("https://obs.line-apps.com/r/myhome/c/oid-1");
    expect(getHomeCover).toHaveBeenCalledTimes(3);
  });

  it("peekGroupCover serves the DTO fill without fetching", async () => {
    const getGroupCover = vi.fn(async () => ({ coverObsInfo: OBS_INFO }));
    const { adapter } = makeAdapter({ getGroupCover });
    expect(adapter.peekGroupCover("c-group")).toBeUndefined();
    await adapter.getGroupCover("c-group");
    expect(adapter.peekGroupCover("c-group"))
      .toBe("https://obs.line-apps.com/r/myhome/c/oid-1");
    adapter.reset();
    expect(adapter.peekGroupCover("c-group")).toBeUndefined();
  });
});
