import { useSettings } from '../store/settings'

const WEAK_GPU_RE =
  /swiftshader|llvmpipe|softpipe|microsoft basic render|\bwarp\b|geforce\s*(?:210|310|405|510|520|605|610|620|705|710|720|730|gt\s*[1-7]\d\d|[89]\d{3})|intel.*(?:hd graphics|gma|uhd graphics [2-6]\d\d)|radeon.*(?:\bhd\b|\br[35]\b|vega\s*[23])/i

const STRONG_GPU_RE =
  /apple\s*(?:m\d|gpu)|nvidia.*(?:rtx|gtx\s*(?:9[678]0|10\d\d|16\d\d)|titan|quadro\s*(?:rtx|p[2-6]\d{3}|a\d{3,4}))|amd.*radeon.*(?:\brx\s*(?:[5-9]\d{2}|[5-9]\d{3})|pro\s*w|\b[678][689]0m\b)|intel.*arc/i

let cachedStrongGpu: boolean | null = null

/** Probes WebGL renderer string once (and immediately releases the context). */
export function hasStrongGpu(): boolean {
  if (cachedStrongGpu !== null) return cachedStrongGpu
  if (typeof window === 'undefined') {
    cachedStrongGpu = false
    return false
  }
  const platform = window.api?.platform ?? ''
  if (platform === 'darwin') {
    cachedStrongGpu = true
    return true
  }
  try {
    const canvas = document.createElement('canvas')
    const gl = (canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null
    if (!gl) {
      cachedStrongGpu = false
      return false
    }
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '')
    gl.getExtension('WEBGL_lose_context')?.loseContext()

    if (WEAK_GPU_RE.test(renderer)) {
      cachedStrongGpu = false
    } else if (STRONG_GPU_RE.test(renderer)) {
      cachedStrongGpu = true
    } else {
      // Unknown Windows/Linux GPU: stay conservative to keep weak PCs smooth.
      cachedStrongGpu = false
    }
  } catch {
    cachedStrongGpu = false
  }
  return cachedStrongGpu
}

/** True when animated `filter: blur(...)` transitions should be enabled. */
export function isRichBlurAllowed(motionLevel: string): boolean {
  return motionLevel === 'full' && hasStrongGpu()
}

export function useRichBlur(): boolean {
  const motion = useSettings((s) => s.motion)
  return isRichBlurAllowed(motion)
}
