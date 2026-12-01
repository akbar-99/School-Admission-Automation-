import { Zip, ZipPassThrough } from "fflate";

export interface ZipEntry {
  path: string; // "folder/sub/file.pdf" — forward slashes
  data: Uint8Array;
}

// Turns entries into a ZIP as a byte stream, one file at a time. Files are
// stored, not compressed: PDFs, photos and .xlsx files are already
// compressed, so squeezing them again only costs server time.
//
// Pull-based: the next entry is only requested once the browser has taken
// the bytes of the last one, so a big download never piles up in server
// memory. Stopping the download (cancel) stops reading entries too.
export function zipStream(entries: AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
  const chunks = zipChunks(entries);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await chunks.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}

async function* zipChunks(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Uint8Array, void, undefined> {
  const out: Uint8Array[] = [];
  let failure: Error | null = null;
  // fflate calls this synchronously while a file is pushed, because each
  // file is pushed whole and the one before it is already finished.
  const zip = new Zip((err, chunk) => {
    if (err) failure = err;
    else if (chunk.length) out.push(chunk);
  });
  const drain = function* () {
    if (failure) throw failure;
    while (out.length) yield out.shift()!;
  };

  for await (const entry of entries) {
    const file = new ZipPassThrough(entry.path);
    zip.add(file);
    file.push(entry.data, true);
    yield* drain();
  }
  zip.end();
  yield* drain();
}
