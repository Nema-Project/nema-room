// PEP 440 ordering for the graphifyy line (#280 §3): the check must not offer a pre-release of the
// same release over a stable install, and must order pre/post/local suffixes correctly.
import { describe, expect, test } from "vitest";
import { compareVersions, isPrerelease, offerableVersion, releaseVersion } from "../../src/components/version.js";

describe("compareVersions", () => {
  test("orders release segments numerically", () => {
    expect(compareVersions("0.9.95", "0.9.118")).toBe(-1);
    expect(compareVersions("0.9.118", "0.9.95")).toBe(1);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
  });

  test("sorts pre-releases before the release and post-releases after it", () => {
    expect(compareVersions("0.9.118rc1", "0.9.118")).toBe(-1);
    expect(compareVersions("0.9.118.dev1", "0.9.118rc1")).toBe(-1);
    expect(compareVersions("0.9.118", "0.9.118.post1")).toBe(-1);
    expect(compareVersions("0.9.118rc2", "0.9.118rc10")).toBe(-1);
  });

  test("falls back to a string comparison for malformed input", () => {
    expect(compareVersions("nonsense", "0.9.1")).toBe(1);
    expect(compareVersions("same", "same")).toBe(0);
  });
});

describe("the pre-release guard", () => {
  test("identifies pre-releases and their release prefix", () => {
    expect(isPrerelease("0.9.118rc1")).toBe(true);
    expect(isPrerelease("0.9.118")).toBe(false);
    expect(releaseVersion("0.9.118rc1")).toBe("0.9.118");
    expect(releaseVersion("garbage")).toBeNull();
  });

  test("offers a stable version, but not a pre-release of the same release over a stable install", () => {
    expect(offerableVersion("0.9.118", "0.9.95")).toBe("0.9.118");
    expect(offerableVersion("0.9.95rc1", "0.9.95")).toBeNull();
    // A stable install is never pushed onto a pre-release, even a higher one.
    expect(offerableVersion("0.9.96rc1", "0.9.95")).toBeNull();
    // A pre-release install may move to another pre-release.
    expect(offerableVersion("0.9.96rc1", "0.9.95rc2")).toBe("0.9.96rc1");
  });
});
