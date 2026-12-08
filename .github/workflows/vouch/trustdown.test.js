"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const td = require("./trustdown.js");

const FIXED_NOW = new Date("2026-12-08T12:00:00.000Z");

test("parseTrustdown and formatTrustdown preserve header, comments, and alphabetical sort", () => {
  const input = [
    "# Header comment",
    "",
    "zoe",
    "-github:badactor spam PRs",
    "Alice expires:2026-12-22 repo:litestar once",
    "github:bob",
    "",
  ].join("\n");

  const records = td.parseTrustdown(input);
  const output = td.formatTrustdown(records);

  assert.equal(
    output,
    [
      "# Header comment",
      "",
      "alice expires:2026-12-22 repo:litestar once",
      "-github:badactor spam PRs",
      "github:bob",
      "zoe",
      "",
    ].join("\n"),
  );
});

test("validateUsername handles @, platform prefixes, and rejects bad handles", () => {
  assert.deepEqual(td.validateUsername("@Alice-Dev"), {
    platform: null,
    username: "alice-dev",
  });
  assert.deepEqual(td.validateUsername("github:Bob_1".replace("_", "-")), {
    platform: "github",
    username: "bob-1",
  });
  assert.deepEqual(td.validateUsername("a"), { platform: null, username: "a" });

  for (const bad of ["", "-leading", "trailing-", "has space", "line\nbreak", "bad_user", "a".repeat(40)]) {
    assert.throws(() => td.validateUsername(bad));
  }
});

test("sanitizeReason strips newlines and tabs to block line injection", () => {
  assert.equal(td.sanitizeReason("first line\neviluser\r\n\tsecond"), "first line eviluser second");
  assert.equal(td.sanitizeReason("x".repeat(250)).length, 200);
});

test("resolveExpiry handles default, hours, days, weeks, exact dates, and limits", () => {
  assert.equal(td.resolveExpiry("", { now: FIXED_NOW, defaultDays: 14, maxDays: 365 }), "2026-12-22");
  assert.equal(td.resolveExpiry("12h", { now: FIXED_NOW }), "2026-12-09T00:00Z");
  assert.equal(td.resolveExpiry("48h", { now: FIXED_NOW }), "2026-12-10T12:00Z");
  assert.equal(td.resolveExpiry("3d", { now: FIXED_NOW }), "2026-12-11");
  assert.equal(td.resolveExpiry("30", { now: FIXED_NOW }), "2027-01-07");
  assert.equal(td.resolveExpiry("2w", { now: FIXED_NOW }), "2026-12-22");
  assert.equal(td.resolveExpiry("until:2027-01-31", { now: FIXED_NOW }), "2027-01-31");
  assert.equal(td.resolveExpiry("2026-12-08", { now: FIXED_NOW }), "2026-12-08");

  assert.throws(() => td.resolveExpiry("0d", { now: FIXED_NOW }));
  assert.throws(() => td.resolveExpiry("400d", { now: FIXED_NOW, maxDays: 365 }));
  assert.throws(() => td.resolveExpiry("200h", { now: FIXED_NOW }));
  assert.throws(() => td.resolveExpiry("2026-12-07", { now: FIXED_NOW }));
  assert.throws(() => td.resolveExpiry("2026-02-30", { now: FIXED_NOW }));
  assert.throws(() => td.resolveExpiry("forever", { now: FIXED_NOW }));
});

test("isExpired checks end-of-day UTC for dates and exact minute for timestamps", () => {
  assert.equal(td.isExpired(null, FIXED_NOW), false);
  assert.equal(td.isExpired("2026-12-08", new Date("2026-12-08T23:59:59.000Z")), false);
  assert.equal(td.isExpired("2026-12-08", new Date("2026-12-09T00:00:00.000Z")), true);
  assert.equal(td.isExpired("2026-12-08T12:00Z", new Date("2026-12-08T12:00:00.000Z")), false);
  assert.equal(td.isExpired("2026-12-08T12:00Z", new Date("2026-12-08T12:00:01.000Z")), true);
  assert.equal(td.isExpired("not-a-date", FIXED_NOW), true);
});

test("checkEntry enforces status, expiry, repo scope, and issue references", () => {
  const records = td.parseTrustdown(
    [
      "alice expires:2026-12-22 repo:litestar issue:#4321 once by:github:cofin",
      "bob",
      "carol expires:2026-12-01 repo:litestar once",
      "dave expires:2026-12-22 repo:sqlspec once",
      "-github:spammer repeated spam",
    ].join("\n"),
  );

  assert.equal(
    td.checkEntry(records, "Alice", { now: FIXED_NOW, repoName: "litestar", referencedIssues: [4321] }).status,
    "vouched",
  );
  assert.equal(
    td.checkEntry(records, "alice", { now: FIXED_NOW, repoName: "litestar", referencedIssues: [9999] }).status,
    "wrong_issue",
  );
  assert.equal(
    td.checkEntry(records, "alice", { now: FIXED_NOW, repoName: "sqlspec", referencedIssues: [4321] }).status,
    "wrong_repo",
  );
  assert.equal(
    td.checkEntry(records, "bob", { now: FIXED_NOW, repoName: "litestar" }).status,
    "vouched",
  );
  assert.equal(
    td.checkEntry(records, "carol", { now: FIXED_NOW, repoName: "litestar" }).status,
    "expired",
  );
  assert.equal(
    td.checkEntry(records, "dave", { now: FIXED_NOW, repoName: "litestar" }).status,
    "wrong_repo",
  );
  assert.equal(
    td.checkEntry(records, "spammer", { now: FIXED_NOW, repoName: "litestar" }).status,
    "denounced",
  );
  assert.equal(
    td.checkEntry(records, "stranger", { now: FIXED_NOW, repoName: "litestar" }).status,
    "unknown",
  );
});

test("upsertVouch replaces existing line in place (extend or shorten)", () => {
  let records = td.parseTrustdown("# header\nalice expires:2026-12-10 repo:litestar once\n");
  records = td.upsertVouch(records, "Alice", "expires:2027-01-10 repo:litestar once");
  assert.equal(td.formatTrustdown(records), "# header\nalice expires:2027-01-10 repo:litestar once\n");
});

test("pruneExpired drops only expired vouches and keeps permanent and denounced lines", () => {
  const records = td.parseTrustdown(
    [
      "# header",
      "active expires:2026-12-22 once",
      "-badguy expires:2020-01-01 spam",
      "old-date expires:2026-12-07 once",
      "old-ts expires:2026-12-08T11:59Z once",
      "perm",
    ].join("\n"),
  );

  const { records: next, pruned } = td.pruneExpired(records, FIXED_NOW);
  assert.deepEqual(pruned, ["old-date", "old-ts"]);
  assert.equal(
    td.formatTrustdown(next),
    ["# header", "active expires:2026-12-22 once", "-badguy expires:2020-01-01 spam", "perm", ""].join("\n"),
  );
});

test("shouldRemoveOnMerge removes matching once entries only", () => {
  const records = td.parseTrustdown(
    [
      "alice expires:2026-12-22 repo:litestar issue:#12 once",
      "bob expires:2026-12-22 repo:litestar",
      "perm",
      "-spammer blocked",
    ].join("\n"),
  );

  assert.equal(td.shouldRemoveOnMerge(records, "alice", { repoName: "litestar", referencedIssues: [12] }), true);
  assert.equal(td.shouldRemoveOnMerge(records, "alice", { repoName: "litestar", referencedIssues: [99] }), false);
  assert.equal(td.shouldRemoveOnMerge(records, "alice", { repoName: "sqlspec", referencedIssues: [12] }), false);
  assert.equal(td.shouldRemoveOnMerge(records, "bob", { repoName: "litestar", referencedIssues: [12] }), false);
  assert.equal(td.shouldRemoveOnMerge(records, "perm", { repoName: "litestar" }), false);
  assert.equal(td.shouldRemoveOnMerge(records, "spammer", { repoName: "litestar" }), false);
});

test("parseCommandComment parses !vouch, !unvouch, !denounce variants and ignores normal comments", () => {
  assert.equal(td.parseCommandComment("Looks good to me"), null);
  assert.equal(td.parseCommandComment("Some note\n!vouch @alice"), null);

  assert.deepEqual(td.parseCommandComment("!vouch"), {
    action: "vouch",
    user: null,
    duration: "",
    issue: null,
    permanent: false,
    keepAfterMerge: false,
    orgWide: false,
    reason: "",
  });

  assert.deepEqual(td.parseCommandComment("!Vouch @alice 48h #1234 talked on discord\nsecond line ignored"), {
    action: "vouch",
    user: "alice",
    duration: "48h",
    issue: 1234,
    permanent: false,
    keepAfterMerge: false,
    orgWide: false,
    reason: "talked on discord",
  });

  assert.deepEqual(td.parseCommandComment("!vouch @bob permanent org keep core helper"), {
    action: "vouch",
    user: "bob",
    duration: "",
    issue: null,
    permanent: true,
    keepAfterMerge: true,
    orgWide: true,
    reason: "core helper",
  });

  assert.deepEqual(td.parseCommandComment("!unvouch @alice"), {
    action: "unvouch",
    user: "alice",
    duration: "",
    issue: null,
    permanent: false,
    keepAfterMerge: false,
    orgWide: false,
    reason: "",
  });

  assert.equal(td.parseCommandComment("!unvouch extra stuff"), null);

  assert.deepEqual(td.parseCommandComment("!denounce @spammer drive-by spam"), {
    action: "denounce",
    user: "spammer",
    duration: "",
    issue: null,
    permanent: false,
    keepAfterMerge: false,
    orgWide: false,
    reason: "drive-by spam",
  });
});

test("extractReferencedIssues handles #num and full GitHub issue URLs", () => {
  const issues = td.extractReferencedIssues(
    "Fixes #4321, relates to (#99) and litestar-org/litestar#7 and https://github.com/litestar-org/litestar/issues/55 foo#888",
  );
  assert.deepEqual(issues, [7, 55, 99, 4321]);
});

test("renderTemplate replaces placeholders safely", () => {
  const rendered = td.renderTemplate("Hi @{author} on {owner}/{repo}: {reason_detail}", {
    author: "alice",
    owner: "litestar-org",
    repo: "litestar",
    reason_detail: "price $& ok",
  });
  assert.equal(rendered, "Hi @alice on litestar-org/litestar: price $& ok");
});
