import { Readable } from 'node:stream';

/** Sends a file in pieces. Serverless hosting limits complete responses to 4.5 MB, but not streamed ones. */
export function streamBytes(data: Uint8Array, size = 256 * 1024) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= data.byteLength) { controller.close(); return; }
      controller.enqueue(data.subarray(offset, offset + size)); offset += size;
    },
  });
}
export const streamNode = (stream: Readable) => Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
