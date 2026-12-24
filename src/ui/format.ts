// Numbers for people to read.

export const count = (value: number): string => Math.round(value).toLocaleString('en-US')

/** Three meaningful digits, without an exponent. */
export function short(value: number): string {
  if (!Number.isFinite(value)) return 'n/a'
  if (value === 0) return '0'
  const size = Math.abs(value)
  if (size >= 1000) return count(value)
  if (size < 0.00001) return '< 0.00001'
  return value.toFixed(Math.min(7, Math.max(0, 2 - Math.floor(Math.log10(size)))))
}

export const milliseconds = (ms: number): string => ms < 1000 ? `${short(ms)} ms` : `${(ms / 1000).toFixed(2)} s`

/** A share of 0 to 1 in percent, to one decimal. Nothing and all are said without a decimal; a share too small for
 *  the decimal is not shown as nothing. */
export function percent(share: number): string {
  if (!Number.isFinite(share)) return 'n/a'
  const value = share * 100
  if (value === 0 || value === 100) return `${value} %`
  if (Math.abs(value) < 0.05) return '< 0.1 %'
  if (value > 99.95 && value < 100) return '> 99.9 %'
  return `${value.toFixed(1)} %`
}

/** A figure between 0 and a few, with as many decimals as asked for. */
export function ratio(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return 'n/a'
  return value === 0 ? '0' : value.toFixed(decimals)
}
