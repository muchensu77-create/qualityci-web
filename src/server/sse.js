const KEEP_ALIVE = 15000;

export function openStream(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no',
  });
  const timer = setInterval(() => res.write(': \n\n'), KEEP_ALIVE);
  res.on('close', () => clearInterval(timer));
  return {
    get closed() {
      return res.destroyed || res.writableEnded;
    },
    send(event, data) {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      clearInterval(timer);
      res.end();
    },
  };
}
