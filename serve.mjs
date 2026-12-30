// Runs the same code on your own machine: node serve.mjs, then http://localhost:8789/customsearch/v1
import { createServer } from 'node:http';
import worker from './worker.js';

const port = Number(process.env.PORT ?? 8789), host = process.env.HOST ?? '127.0.0.1';
createServer(async (from, to) => {
  const answer = await worker.fetch(new Request(`http://${host}:${port}${from.url}`, { method: from.method === 'OPTIONS' ? 'OPTIONS' : 'GET', headers: from.headers }));
  to.writeHead(answer.status, Object.fromEntries(answer.headers));
  to.end(await answer.text());
}).listen(port, host, () => console.log(`http://localhost:${port}/customsearch/v1`));
