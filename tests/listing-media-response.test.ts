import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { listingMediaResponse } from "../lib/listing-media-response";

const content = Buffer.alloc(512 * 1024).fill("synthetic-media");
const url = "https://example.test/api/listing-media/test";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "listing-stream-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = join(dir, "media");
  await writeFile(name, content);
  return async () => {
    const file = await open(name, "r");
    assert.ok(file instanceof EventEmitter);
    return file;
  };
}

test("listing photos stream incrementally and release the file on cancellation", async (t) => {
  const create = await fixture(t);
  const file = await create();
  const closed = once(file, "close");
  const response = await listingMediaResponse(new Request(url), file, "image/webp");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Length"), String(content.length));
  assert.equal(response.headers.get("Accept-Ranges"), null);
  assert.equal(response.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  const reader = response.body!.getReader();
  const { value } = await reader.read();
  assert.ok(value && value.length > 0 && value.length < content.length);
  assert.deepEqual(Buffer.from(value), content.subarray(0, value.length));
  await reader.cancel();
  await closed;
});

test("listing videos retain byte ranges, suffixes and full If-Range responses", async (t) => {
  const create = await fixture(t);
  for (const [range, start, end, full] of [
    ["bytes=42-100001", 42, 100001, false],
    ["bytes=-11", content.length - 11, content.length - 1, false],
    ["bytes=42-55", 0, content.length - 1, true],
  ] as const) {
    const file = await create();
    const closed = once(file, "close");
    const headers = new Headers({ Range: range });
    if (full) headers.set("If-Range", '"old"');
    const result = await listingMediaResponse(new Request(url, { headers }), file, "video/mp4");
    assert.equal(result.status, full ? 200 : 206);
    assert.equal(result.headers.get("Content-Length"), String(end - start + 1));
    assert.equal(result.headers.get("Content-Range"), full ? null : `bytes ${start}-${end}/${content.length}`);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), content.subarray(start, end + 1));
    await closed;
  }
});

test("HEAD and unsatisfiable ranges close the file without streaming", async (t) => {
  const create = await fixture(t);
  for (const method of ["HEAD", "GET"]) {
    const file = await create();
    const req = new Request(url, { method, headers: { Range: `bytes=${content.length}-` } });
    const response = await listingMediaResponse(req, file, "video/webm");
    assert.equal(response.status, method === "HEAD" ? 200 : 416);
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(response.body, null);
    assert.equal(file.fd, -1);
  }
});
