import { createServer } from 'node:http';

// The delivery scenario fixes the missing quantity multiplier.
export function price(unitPrice, quantity) {
  return unitPrice;
}

export function server() {
  return createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET' || url.pathname !== '/price') {
      res.writeHead(404).end();
      return;
    }
    const unit = Number(url.searchParams.get('unit'));
    const quantity = Number(url.searchParams.get('quantity'));
    if (!url.searchParams.has('unit') || !url.searchParams.has('quantity') || !Number.isFinite(unit) || !Number.isInteger(quantity) || unit < 0 || quantity < 0) {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ total: price(unit, quantity) }));
  });
}
