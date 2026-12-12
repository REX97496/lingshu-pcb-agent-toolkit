/**
 * PCB routing rules shared by the host-side A* planner and the generated
 * EasyEDA snippets. Keep this module dependency-free so it can be imported by
 * both route-path.js and bridge/protocol.js.
 */

const POWER_NETS = new Set([
  'GND', 'AGND', 'PGND', 'DGND',
  'VCC', 'VDD', 'VBUS', 'VIN', 'VBAT',
  '3V3', '5V', '12V', '+3V3', '+5V', '+12V',
  'VCC_3V3', 'VDD_3V3',
])

const DIFF_NETS = new Set([
  'USBDP', 'USBDN', 'USB_DP', 'USB_DN',
  'D+', 'D-', 'DP', 'DN',
  'CANH', 'CANL', 'CAN_H', 'CAN_L',
  'OUTP', 'OUTN', 'OUT_P', 'OUT_N',
])

const POWER_RE = /^\+?\d+(?:\.\d+)?V\d*$/i
const POWER_PREFIX_RE = /^(?:GND|AGND|PGND|DGND|VCC|VDD|VBUS|VIN|VBAT)(?:[_-].*)?$/i
const DIFF_SUFFIX_RE = /(?:^|[_-])(?:P|N|DP|DN)$/i

/** @param {string} net */
export function classifyNet(net) {
  const name = String(net || '').trim().toUpperCase()
  if (!name) return 'signal'
  if (POWER_NETS.has(name) || POWER_RE.test(name) || POWER_PREFIX_RE.test(name)) return 'power'
  if (DIFF_NETS.has(name) || DIFF_SUFFIX_RE.test(name)) return 'differential'
  return 'signal'
}

/**
 * Fixed width policy:
 * - signal: 10 mil by default; 6 mil is also allowed by the audit
 * - power: 20 mil
 * - differential: 8 mil
 * @param {string} net
 */
export function netWidthMil(net) {
  const kind = classifyNet(net)
  if (kind === 'power') return 20
  if (kind === 'differential') return 8
  return 10
}

/** Allowed widths for a net: signal may use 10 mil or 6 mil. */
export function netAllowedWidthsMil(net) {
  const kind = classifyNet(net)
  if (kind === 'power') return [20]
  if (kind === 'differential') return [8]
  return [6, 10]
}

/** @param {string} net */
export function netRule(net) {
  const kind = classifyNet(net)
  return {
    net: String(net || ''),
    kind,
    widthMil: kind === 'power' ? 20 : kind === 'differential' ? 8 : 10,
    allowedWidthsMil: netAllowedWidthsMil(net),
  }
}
