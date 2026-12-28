/** Harness 0.2 reads maxBytes. 0.3 splits the same budget into a limit and a preferred target. */
export function hostImageTarget(width: number, height: number, maxBytes: number) {
  return { width, height, maxBytes, maxImageBytes: maxBytes, imageTargetBytes: maxBytes }
}

export const PROVIDER_ID = 'wtqpool-doubao'
export const PROVIDER_NAME = 'Doubao Work'
