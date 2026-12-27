import { getIpAddress } from 'react-native-device-info';

/** Returns true if the IPv4 address belongs to a private (RFC 1918) network */
export function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const first = parseInt(parts[0], 10);
  const second = parseInt(parts[1], 10);
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

/** Returns true for the CGNAT IPv4 range assigned to Tailscale devices. */
export function isTailscaleIPv4(ip: string): boolean {
  const match = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!match) return false;

  const second = Number.parseInt(match[1], 10);
  const third = Number.parseInt(match[2], 10);
  const fourth = Number.parseInt(match[3], 10);
  return second >= 64 && second <= 127 && third <= 255 && fourth <= 255;
}

/** Returns true if the string looks like an IPv6 address */
export function isIPv6(ip: string): boolean {
  return ip.includes(':');
}

/**
 * Returns true if the phone is on Wi-Fi. getIpAddress reads only the Wi-Fi interface, on both platforms, so any
 * address given by a network counts: some Wi-Fi hands out 100.64/10, public or IPv6-only addresses. A
 * self-assigned one (169.254, fe80) does not: the interface has it without joining a network.
 */
export async function isOnLocalNetwork(): Promise<boolean> {
  try {
    const ip = await getIpAddress();
    if (!ip || ip === '0.0.0.0' || ip === '127.0.0.1') return false;
    if (isIPv6(ip)) return ip !== '::1' && ip !== '::' && !/^fe[89ab]/i.test(ip);
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !ip.startsWith('169.254.');
  } catch {
    return false;
  }
}

/** Whether a server address is this phone itself (the engine this app runs), so nothing leaves the device. */
export function isThisPhone(endpoint: string | undefined): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(endpoint ?? '');
}
