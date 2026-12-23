import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);

export async function readBody(request: IncomingMessage, limit?: number): Promise<string> {
  return (await readBytes(request, limit)).toString('utf8') || '{}';
}

export async function readBytes(request: IncomingMessage, limit?: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (limit !== undefined && size > limit) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export function send(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

export async function sendRevalidated(request: IncomingMessage, response: ServerResponse, body: unknown): Promise<void> {
  const payload = JSON.stringify(body);
  const etag = `W/"${createHash('sha1').update(payload).digest('base64url')}"`;
  const headers = { etag, 'cache-control': 'no-store', vary: 'accept-encoding' };
  if (request.headers['if-none-match'] === etag) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  const zipped = /\bgzip\b/.test(String(request.headers['accept-encoding']));
  const bytes = zipped ? await compress(payload, { level: 1 }) : Buffer.from(payload);
  response.writeHead(200, {
    ...headers,
    'content-type': 'application/json',
    'content-length': bytes.byteLength,
    ...(zipped ? { 'content-encoding': 'gzip' } : {}),
  });
  response.end(bytes);
}
