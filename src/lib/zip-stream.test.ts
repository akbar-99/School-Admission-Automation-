import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { zipStream, type ZipEntry } from "./zip-stream";

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

test("every file comes back byte for byte, names in any script", async () => {
  const big = new Uint8Array(200_000).map((_, i) => (i * 31) & 255);
  async function* entries(): AsyncGenerator<ZipEntry> {
    yield { path: "root/KG 1 - A/Sara (260001)/Photo.jpg", data: big };
    yield { path: "root/KG 1 - A/محمد عاصف/Birth certificate.pdf", data: new TextEncoder().encode("%PDF-1.4") };
    yield { path: "root/empty.txt", data: new Uint8Array(0) };
  }
  const files = unzipSync(await collect(zipStream(entries())));
  assert.deepEqual(Object.keys(files), [
    "root/KG 1 - A/Sara (260001)/Photo.jpg",
    "root/KG 1 - A/محمد عاصف/Birth certificate.pdf",
    "root/empty.txt",
  ]);
  assert.deepEqual(files["root/KG 1 - A/Sara (260001)/Photo.jpg"], big);
  assert.equal(new TextDecoder().decode(files["root/KG 1 - A/محمد عاصف/Birth certificate.pdf"]), "%PDF-1.4");
});

test("an empty list still makes a valid ZIP", async () => {
  async function* none(): AsyncGenerator<ZipEntry> {}
  assert.deepEqual(unzipSync(await collect(zipStream(none()))), {});
});

test("cancelling the download stops reading further files", async () => {
  let read = 0;
  async function* entries(): AsyncGenerator<ZipEntry> {
    for (let i = 0; i < 100; i++) {
      read++;
      yield { path: `f${i}.bin`, data: new Uint8Array(10) };
    }
  }
  const reader = zipStream(entries()).getReader();
  await reader.read();
  await reader.cancel();
  assert.ok(read < 5, `read ${read} entries after cancel`);
});

test("a failing source fails the download instead of ending it quietly", async () => {
  async function* entries(): AsyncGenerator<ZipEntry> {
    yield { path: "ok.txt", data: new Uint8Array(1) };
    throw new Error("storage down");
  }
  await assert.rejects(collect(zipStream(entries())), /storage down/);
});
