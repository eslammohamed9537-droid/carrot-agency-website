import { BlockList, isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

/* Behind Cloudflare every request reaches Caddy from a Cloudflare address, so the rate limits would
   count all visitors as one. When (and only when) the request came from Cloudflare's published ranges
   (https://www.cloudflare.com/ips/), the visitor's own address is taken from CF-Connecting-IP.
   A request straight to the server cannot fake it: its address is not in these ranges. */
const CF = new BlockList();
for (const r of ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14',
  '172.64.0.0/13', '131.0.72.0/22']) { const [a, p] = r.split('/'); CF.addSubnet(a, +p, 'ipv4'); }
for (const r of ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32']) {
  const [a, p] = r.split('/'); CF.addSubnet(a, +p, 'ipv6');
}
export const fromCloudflare = (ip: string) => {
  const v = ip.replace(/^::ffff:/, ''), t = isIP(v);
  return t === 4 ? CF.check(v, 'ipv4') : t === 6 ? CF.check(v, 'ipv6') : false;
};
/* CLOUDFLARE_ONLY=1 in .env (turn on only after the domain is on Cloudflare): visits that skip Cloudflare by
   going straight to the server's address are refused, so attacks cannot get around Cloudflare's protection.
   The server itself and the private Docker network (other containers) still pass. */
const LOCAL = /^(?:::1|127\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|fc|fd)/i;
export function realIp(req: Request, res: Response, next: NextFunction) {
  const peer = req.ip || '', cf = String(req.get('cf-connecting-ip') || '').trim();
  if (process.env.CLOUDFLARE_ONLY === '1' && !fromCloudflare(peer) && !LOCAL.test(peer.replace(/^::ffff:/, ''))) {
    res.status(403).type('text/plain').send('Forbidden'); return;
  }
  if (cf && isIP(cf) && fromCloudflare(peer)) {
    Object.defineProperty(req, 'ip', { value: cf, configurable: true });
    Object.defineProperty(req, 'ips', { value: [cf], configurable: true });
  }
  next();
}
