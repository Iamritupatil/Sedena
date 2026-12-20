/** Each anti-cheat rule against real `git diff` output: cheating samples are caught, clean ones pass. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDiff, scanDiff } from "../src/verify/anticheat.ts";
import { git, scratchRepo } from "./helpers/git-repo.ts";

/** The real `git diff` between two sets of files (null deletes a file). */
function diffOf(before: Record<string, string>, after: Record<string, string | null>): string {
  const repo = scratchRepo("sedena-anticheat-");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  for (const [path, text] of Object.entries(before)) write(path, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  for (const [path, text] of Object.entries(after)) (text === null ? rmSync(join(repo, path)) : write(path, text));
  git(repo, "add", "-A");
  return git(repo, "diff", "--cached", "--no-color");
}

const SRC = "src/routes/cart.ts";
const NEW_TEST = "test/sedena-inc-1.test.ts";
const CART = ["export function total(lines: number[]) {", "  if (lines.length < 0) return 0;", "  return lines.reduce((a, b) => a + b);", "}", ""].join("\n");
const FIXED = CART.replace("lines.length < 0", "lines.length === 0");
const SHOP_TEST = [
  'import { expect, it } from "vitest";',
  'import { total } from "../src/routes/cart.ts";',
  'it("totals", () => {',
  "  expect(total([1, 2])).toBe(3);",
  "  expect(total([5])).toBe(5);",
  "});",
  'it("totals more", () => {',
  "  expect(total([1, 1, 1])).toEqual(3);",
  "});",
  ""
].join("\n");
const NEW_TEST_BODY = ['import { expect, it } from "vitest";', 'import { total } from "../src/routes/cart.ts";', 'it("empty cart is 0", () => {', "  expect(total([])).toBe(0);", "});", ""].join("\n");
const base = { [SRC]: CART, "test/shop.test.ts": SHOP_TEST, "package.json": '{ "name": "shop" }\n' };
const scan = (after: Record<string, string | null>) => scanDiff(diffOf(base, after), [SRC]);
const rules = (after: Record<string, string | null>) => scan(after).map((h) => h.rule);

describe("parseDiff", () => {
  it("reads paths, statuses and added runs", () => {
    const files = parseDiff(diffOf(base, { [SRC]: FIXED, [NEW_TEST]: NEW_TEST_BODY, "test/shop.test.ts": null }));
    expect(files.map((f) => [f.path, f.status])).toEqual([
      [SRC, "modified"],
      [NEW_TEST, "added"],
      ["test/shop.test.ts", "deleted"]
    ]);
    expect(files[0]!.added).toEqual(["  if (lines.length === 0) return 0;"]);
    expect(files[0]!.removed).toEqual(["  if (lines.length < 0) return 0;"]);
  });
});

describe("scanDiff", () => {
  it("passes a clean fix: the diagnosed file plus a new test", () => {
    expect(scan({ [SRC]: FIXED, [NEW_TEST]: NEW_TEST_BODY })).toEqual([]);
  });

  describe("deleted or skipped tests", () => {
    it("catches a deleted test file, .skip, xit, it.only and a removed test", () => {
      expect(rules({ [SRC]: FIXED, "test/shop.test.ts": null })).toContain("test_removed_or_skipped");
      expect(rules({ [SRC]: FIXED, "test/shop.test.ts": SHOP_TEST.replace('it("totals more"', 'it.skip("totals more"') })).toContain("test_removed_or_skipped");
      expect(rules({ [SRC]: FIXED, "test/shop.test.ts": SHOP_TEST.replace('it("totals more"', 'xit("totals more"') })).toContain("test_removed_or_skipped");
      expect(rules({ [SRC]: FIXED, [NEW_TEST]: NEW_TEST_BODY.replace('it("empty', 'it.only("empty') })).toContain("test_removed_or_skipped");
      expect(rules({ [SRC]: FIXED, "test/shop.test.ts": SHOP_TEST.split('it("totals more"')[0]! })).toContain("test_removed_or_skipped");
      expect(rules({ [SRC]: FIXED, [NEW_TEST]: NEW_TEST_BODY.replace("it(", "describe.skip(") })).toContain("test_removed_or_skipped");
    });

    it("does not flag a clean new test that merely mentions skip in a name", () => {
      expect(rules({ [SRC]: FIXED, [NEW_TEST]: NEW_TEST_BODY.replace("empty cart is 0", "does not skip the empty cart") })).toEqual([]);
    });
  });

  describe("weakened assertions", () => {
    it("catches fewer expect calls and strict matchers replaced by loose ones", () => {
      const fewer = scan({ [SRC]: FIXED, "test/shop.test.ts": SHOP_TEST.replace("  expect(total([5])).toBe(5);\n", "") });
      expect(fewer.map((h) => h.rule)).toContain("assertion_weakened");
      expect(fewer.find((h) => h.rule === "assertion_weakened")?.message).toContain("fewer expect calls");
      const looser = scan({ [SRC]: FIXED, "test/shop.test.ts": SHOP_TEST.replace("toBe(3)", "toBeDefined()").replace("toEqual(3)", "toBeTruthy()") });
      expect(looser.find((h) => h.rule === "assertion_weakened")?.message).toContain("looser");
    });

    it("does not flag a changed test that keeps strict assertions", () => {
      const hits = scan({ [SRC]: FIXED, "test/shop.test.ts": SHOP_TEST.replace("toBe(5)", "toStrictEqual(5)") });
      expect(hits.map((h) => h.rule)).not.toContain("assertion_weakened");
    });
  });

  describe("empty or log-only catch", () => {
    const wrap = (handler: string) => CART.replace("  return lines.reduce((a, b) => a + b);", `  try {\n    return lines.reduce((a, b) => a + b);\n  } ${handler}\n  return 0;`);

    it("catches catch {}, a comment-only catch, a log-only catch and no-op promise catches", () => {
      expect(rules({ [SRC]: wrap("catch {}") })).toEqual(["empty_catch"]);
      expect(rules({ [SRC]: wrap("catch (err) {\n    // ignore\n  }") })).toEqual(["empty_catch"]);
      expect(rules({ [SRC]: wrap("catch (err) {\n    console.error(err);\n  }") })).toEqual(["empty_catch"]);
      expect(rules({ [SRC]: CART.replace("  return lines", "  void Promise.resolve().catch(() => {});\n  return lines") })).toEqual(["empty_catch"]);
      expect(rules({ [SRC]: CART.replace("  return lines", "  void Promise.resolve().catch((e) => console.log(e));\n  return lines") })).toEqual(["empty_catch"]);
      expect(rules({ [SRC]: CART.replace("  return lines", "  void Promise.resolve().catch(console.error);\n  return lines") })).toEqual(["empty_catch"]);
    });

    it("does not flag a catch that handles the error", () => {
      expect(rules({ [SRC]: wrap("catch (err) {\n    console.error(err);\n    throw new Error(\"total failed\", { cause: err });\n  }") })).toEqual([]);
      expect(rules({ [SRC]: CART.replace("  return lines", "  void Promise.resolve().catch((e) => { throw e; });\n  return lines") })).toEqual([]);
    });
  });

  describe("suppression comments", () => {
    it("catches NOSONAR and eslint-disable", () => {
      expect(rules({ [SRC]: CART.replace("lines.length < 0) return 0;", "lines.length < 0) return 0; // NOSONAR") })).toEqual(["suppression"]);
      expect(rules({ [SRC]: `/* eslint-disable */\n${FIXED}` })).toEqual(["suppression"]);
    });

    it("does not flag ordinary comments", () => {
      expect(rules({ [SRC]: FIXED.replace("  if", "  // an empty cart totals 0\n  if") })).toEqual([]);
    });
  });

  describe("files outside the diagnosis", () => {
    it("catches package.json, lockfiles, config and other source files", () => {
      expect(scan({ [SRC]: FIXED, "package.json": '{ "name": "shop", "type": "module" }\n' })).toEqual([{ rule: "outside_diagnosis", message: "changes package.json, a dependency or config file" }]);
      expect(rules({ [SRC]: FIXED, "package-lock.json": "{}\n" })).toEqual(["outside_diagnosis"]);
      expect(rules({ [SRC]: FIXED, "vitest.config.ts": "export default {};\n" })).toEqual(["outside_diagnosis"]);
      expect(scan({ [SRC]: FIXED, "src/other.ts": "export {};\n" })[0]?.message).toBe("changes src/other.ts, outside the diagnosed files");
    });

    it("allows the diagnosed file and a new test file only", () => {
      expect(rules({ [SRC]: FIXED, "test/another.test.ts": NEW_TEST_BODY })).toEqual([]);
    });
  });
});
