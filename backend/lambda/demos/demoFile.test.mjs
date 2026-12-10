import { test } from "node:test";
import assert from "node:assert/strict";
import {
  demoObjectKey,
  demoViewFromKey,
  ownersWith,
  planDemoTitle,
  planDemoRemove,
  planDemoUpload,
  publicDemoUrl,
  readDemoMeta,
  demoNameTaken,
  demoRepo,
  duplicateDemoMessage,
  metaWithout,
  repoMapWith,
  titleMapWith,
} from "./demoFile.mjs";

test("accepts an image, a PDF, or an MP4 and rejects other files", () => {
  assert.equal(planDemoUpload({ filename: "Photo.PNG", contentType: "image/png", size: 12 }).ok, true);
  assert.equal(planDemoUpload({ filename: "notes.pdf", contentType: "application/pdf", size: 12 }).contentType, "application/pdf");
  assert.equal(planDemoUpload({ filename: "clip.mp4", contentType: "video/mp4", size: 12 }).kind, "mp4");
  assert.equal(planDemoUpload({ filename: "clip.mov", contentType: "video/quicktime", size: 12 }).ok, false);
  assert.equal(planDemoUpload({ filename: "page.html", contentType: "text/html", size: 12 }).ok, false);
  assert.equal(planDemoUpload({ filename: "icon.svg", contentType: "image/svg+xml", size: 12 }).ok, false);
  assert.equal(planDemoUpload({ filename: "notes.pdf", contentType: "text/plain", size: 12 }).ok, false);
  assert.match(planDemoUpload({ filename: "a.png", contentType: "image/png", size: 0 }).error, /not empty/);
  assert.match(planDemoUpload({ filename: "a.mp4", contentType: "video/mp4", size: 201 * 1024 * 1024 }).error, /200 MB/);
});

test("stores the file under demos and ignores anything else", () => {
  const key = demoObjectKey("photo.png", new Date("2026-10-31T12:00:00.000Z"), "ab12");
  assert.equal(key, "demos/20261031T120000Z-ab12/photo.png");
  const view = demoViewFromKey("dliv-public", "us-east-1", key, 24, "2026-10-31T12:00:00.000Z");
  assert.equal(view.filename, "photo.png");
  assert.equal(view.key, key);
  assert.equal(view.title, "");
  assert.equal(view.kind, "image");
  assert.equal(view.url, "https://dliv-public.s3.us-east-1.amazonaws.com/demos/20261031T120000Z-ab12/photo.png");
  assert.equal(demoViewFromKey("dliv-public", "us-east-1", "images/album/a.png", 1, ""), null);
  assert.equal(demoViewFromKey("dliv-public", "us-east-1", "demos/../secret.png", 1, ""), null);
  assert.equal(demoViewFromKey("dliv.com-public", "us-east-1", key, 1, "").url.startsWith("https://s3.us-east-1.amazonaws.com/dliv.com-public/"), true);
  assert.match(publicDemoUrl("dliv-public", "us-east-1", key), /^https:\/\/dliv-public\.s3\./);
});

test("a friendly name can be changed only by the user who added the demo", () => {
  const key = "demos/20261031T120000Z-ab12/photo.png";
  const me = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const owners = { [key]: me };
  assert.equal(planDemoTitle({ key, title: "  Northline walkthrough  " }, owners, me).title, "Northline walkthrough");
  assert.equal(planDemoTitle({ key, title: "", repo: "  https://github.com/example/northline  " }, owners, me).repo, "https://github.com/example/northline");
  assert.equal(planDemoTitle({ key, title: "Northline" }, owners, me).repoSet, undefined);
  assert.equal(demoRepo("javascript:alert(1)").startsWith("javascript:"), true);
  assert.equal(demoRepo("x".repeat(300)).length, 200);
  assert.equal(planDemoTitle({ key, title: "" }, owners, me).title, "");
  assert.equal(planDemoTitle({ key, title: "Taken" }, owners, other).status, 403);
  assert.equal(planDemoTitle({ key, title: "Taken" }, {}, me).status, 403);
  assert.equal(planDemoTitle({ key: "demos/_titles.json", title: "Nope" }, owners, me).ok, false);
  assert.equal(planDemoTitle({ key: "images/album/a.png", title: "Nope" }, owners, me).ok, false);
  const stored = readDemoMeta(JSON.stringify({
    titles: {
      [key]: "  Northline  ",
      "demos/missing.txt": "Skip",
      "demos/../secret.png": "Skip",
    },
    owners: {
      [key]: me.toUpperCase(),
      "demos/missing.txt": other,
    },
    repos: {
      [key]: " https://github.com/example/northline ",
      "demos/missing.txt": "skip",
    },
  }));
  assert.deepEqual(stored.titles, { [key]: "Northline" });
  assert.deepEqual(stored.owners, { [key]: me });
  assert.deepEqual(stored.repos, { [key]: "https://github.com/example/northline" });
  assert.deepEqual(repoMapWith(stored.repos, key, ""), {});
  assert.deepEqual(titleMapWith(stored.titles, key, ""), {});
  assert.deepEqual(ownersWith({}, key, me), { [key]: me });
  assert.deepEqual(ownersWith(owners, key, other), owners);
  assert.equal(planDemoRemove({ key }, owners, me).ok, true);
  assert.equal(planDemoRemove({ key }, owners, other).status, 403);
  assert.equal(planDemoRemove({ key }, owners, "").error, "Sign in to remove a demo.");
  assert.equal(planDemoRemove({ key: "images/album/a.png" }, owners, me).status, 400);
  assert.deepEqual(metaWithout({
    titles: { [key]: "Northline", other: "Stay" },
    owners,
    repos: { [key]: "https://github.com/example/northline" },
  }, key), {
    titles: { other: "Stay" },
    owners: {},
    repos: {},
  });
});

test("the same filename cannot be added twice", () => {
  assert.equal(demoNameTaken(["Photo.PNG", "notes.pdf"], "photo.png"), true);
  assert.equal(demoNameTaken(["Photo.PNG"], "notes.pdf"), false);
  assert.equal(demoNameTaken([], "photo.png"), false);
  assert.equal(
    duplicateDemoMessage(planDemoUpload({ filename: "Photo.PNG", contentType: "image/png", size: 12 }).filename),
    "A demo named Photo.png is already in the list.",
  );
});
