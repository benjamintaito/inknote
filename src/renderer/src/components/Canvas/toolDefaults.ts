import type { InkToolSettings } from '../../hooks/useInkCanvas'

export const DEFAULT_TOOL_SETTINGS: InkToolSettings = {
  tool: 'pen',
  color: '#1a1a2e',
  baseWidth: 3,
  pressureCurve: 'smooth',
  opacity: 1,
}
