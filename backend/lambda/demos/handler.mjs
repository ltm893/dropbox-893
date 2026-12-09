'use strict';
console.log('Loading demos function');

import { randomBytes } from "node:crypto";
import { S3Client, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  DEMO_PREFIX,
  DEMO_TITLES_KEY,
  demoNameTaken,
  demoObjectKey,
  demoOwnerId,
  demoViewFromKey,
  duplicateDemoMessage,
  metaWithout,
  ownersWith,
  planDemoRemove,
  planDemoTitle,
  planDemoUpload,
  readDemoMeta,
  repoMapWith,
  titleMapWith,
} from "./demoFile.mjs";

// A public bucket whose name contains a dot (dliv.com-2) has no virtual-host
// TLS certificate. Path-style URLs match the host the browser can actually open.
const client = new S3Client({ forcePathStyle: true });
const PUBLIC_BUCKET = process.env.PUBLIC_BUCKET;
const REGION = process.env.AWS_REGION ?? "us-east-1";

export const handler = async (event) => {
  try {
    if (event.httpMethod === "GET") return await listDemos();
    if (event.httpMethod === "POST") return await createUpload(event);
    if (event.httpMethod === "PATCH") return await saveTitle(event);
    if (event.httpMethod === "DELETE") return await removeDemo(event);
    return respond(405, { error: "Method not allowed" });
  } catch (err) {
    console.error(err);
    return respond(500, { error: "Demo request failed" });
  }
};

async function listDemoObjects() {
  const demos = [];
  let token;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: PUBLIC_BUCKET,
      Prefix: DEMO_PREFIX,
      ContinuationToken: token,
    }));
    for (const obj of page.Contents ?? []) {
      const view = demoViewFromKey(PUBLIC_BUCKET, REGION, obj.Key, obj.Size, obj.LastModified);
      if (view) demos.push(view);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return demos;
}

async function listDemos() {
  const meta = await loadMeta();
  const demos = await listDemoObjects();
  for (const view of demos) {
    view.title = meta.titles[view.key] || "";
    view.owner = meta.owners[view.key] || "";
    view.repo = meta.repos[view.key] || "";
  }
  demos.sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified)));
  return respond(200, { demos });
}

async function saveTitle(event) {
  const sub = demoOwnerId(event.requestContext?.authorizer?.claims?.sub);
  if (!sub) return respond(401, { error: "Sign in to name a demo." });
  const body = parseBody(event.body);
  const key = String(body.key || "");
  if (!demoViewFromKey(PUBLIC_BUCKET, REGION, key, 0, "")) {
    return respond(400, { error: "That demo is not in the list." });
  }
  try {
    await client.send(new HeadObjectCommand({ Bucket: PUBLIC_BUCKET, Key: key }));
  } catch (err) {
    if (isMissing(err)) return respond(404, { error: "That demo is not in the list." });
    throw err;
  }
  const meta = await loadMeta();
  const plan = planDemoTitle(body, meta.owners, sub);
  if (!plan.ok) return respond(plan.status, { error: plan.error });
  const repos = plan.repoSet ? repoMapWith(meta.repos, plan.key, plan.repo) : (meta.repos || {});
  await writeMeta(titleMapWith(meta.titles, plan.key, plan.title), meta.owners, repos);
  return respond(200, { key: plan.key, title: plan.title, repo: repos[plan.key] || "" });
}

async function removeDemo(event) {
  const sub = demoOwnerId(event.requestContext?.authorizer?.claims?.sub);
  if (!sub) return respond(401, { error: "Sign in to remove a demo." });
  const body = parseBody(event.body);
  const key = String(body.key || "");
  if (!demoViewFromKey(PUBLIC_BUCKET, REGION, key, 0, "")) {
    return respond(400, { error: "That demo is not in the list." });
  }
  try {
    await client.send(new HeadObjectCommand({ Bucket: PUBLIC_BUCKET, Key: key }));
  } catch (err) {
    if (isMissing(err)) return respond(404, { error: "That demo is not in the list." });
    throw err;
  }
  const meta = await loadMeta();
  const plan = planDemoRemove(body, meta.owners, sub);
  if (!plan.ok) return respond(plan.status, { error: plan.error });
  await client.send(new DeleteObjectCommand({ Bucket: PUBLIC_BUCKET, Key: plan.key }));
  const next = metaWithout(meta, plan.key);
  await writeMeta(next.titles, next.owners, next.repos);
  return respond(200, { key: plan.key });
}

async function loadMeta() {
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: PUBLIC_BUCKET, Key: DEMO_TITLES_KEY }));
    return readDemoMeta(await res.Body.transformToString());
  } catch (err) {
    if (isMissing(err)) return { titles: {}, owners: {}, repos: {} };
    throw err;
  }
}

async function writeMeta(titles, owners, repos = {}) {
  await client.send(new PutObjectCommand({
    Bucket: PUBLIC_BUCKET,
    Key: DEMO_TITLES_KEY,
    Body: JSON.stringify({ titles, owners, repos }),
    ContentType: "application/json",
  }));
}

function isMissing(err) {
  return err?.name === "NotFound" || err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404;
}

async function createUpload(event) {
  const sub = demoOwnerId(event.requestContext?.authorizer?.claims?.sub);
  if (!sub) return respond(401, { error: "Sign in to add a demo." });
  const body = parseBody(event.body);
  const plan = planDemoUpload(body);
  if (!plan.ok) return respond(400, { error: plan.error });
  const existing = await listDemoObjects();
  if (demoNameTaken(existing.map((view) => view.filename), plan.filename)) {
    return respond(409, { error: duplicateDemoMessage(plan.filename) });
  }
  const key = demoObjectKey(plan.filename, new Date(), randomBytes(4).toString("hex"));
  const meta = await loadMeta();
  await writeMeta(meta.titles, ownersWith(meta.owners, key, sub), meta.repos);
  const url = await getSignedUrl(client, new PutObjectCommand({
    Bucket: PUBLIC_BUCKET,
    Key: key,
    ContentType: plan.contentType,
  }), { expiresIn: 900 });
  return respond(200, {
    url,
    key,
    contentType: plan.contentType,
    publicUrl: demoViewFromKey(PUBLIC_BUCKET, REGION, key, plan.size, new Date()).url,
  });
}

function parseBody(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function respond(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization,Content-Type",
    },
    body: JSON.stringify(body),
  };
}
