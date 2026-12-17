import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIPv4, isIP } from "node:net";

export type LinkResult = { status: "OK" | "BROKEN" | "INDETERMINATE"; httpStatus?: number };

const excluded = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) excluded.addSubnet(network, prefix, "ipv4");

function trusted(url: URL) {
  const approved = new Set((process.env.BUSTOS_LINK_CHECK_HOSTS ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean));
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    !isIP(url.hostname) && approved.has(url.hostname);
}

async function head(url: URL): Promise<number | undefined> {
  if (!trusted(url)) return undefined;
  const resolver = new Resolver({ timeout: 1200, tries: 1 });
  const ips = await resolver.resolve4(url.hostname).catch(() => []);
  if (!ips.length || ips.some((ip) => !isIPv4(ip) || excluded.check(ip, "ipv4"))) return undefined;
  const address = ips[0];
  return new Promise((resolve) => {
    const operation = request({
      protocol: "https:", hostname: address, port: 443, servername: url.hostname,
      method: "HEAD", path: url.pathname + url.search, agent: false,
      headers: { Host: url.hostname, "User-Agent": "BustosCMS-LinkCheck/0.1" },
      maxHeaderSize: 8192, signal: AbortSignal.timeout(2500),
    }, (response) => {
      response.destroy();
      resolve(response.statusCode);
    });
    operation.once("error", () => resolve(undefined));
    operation.end();
  });
}

export async function checkExternal(url: URL): Promise<LinkResult> {
  const code = await head(url);
  if (code === undefined) return { status: "INDETERMINATE" };
  if (code >= 200 && code < 300) return { status: "OK", httpStatus: code };
  if (code === 404 || code === 410) return { status: "BROKEN", httpStatus: code };
  return { status: "INDETERMINATE", httpStatus: code };
}
