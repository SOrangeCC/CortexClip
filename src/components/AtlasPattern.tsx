/*! From Uiverse.io by AatreyuShau - https://uiverse.io/AatreyuShau/breezy-turkey-82
 * MIT License, Copyright (c) AatreyuShau (Rusty) */
import { useId } from 'react'

// Both relief layers share the same seeded terrain and are lit from opposite sides.
function TerrainFilter({ id, reverse }: { id: string; reverse: boolean }) {
  return (
    <filter id={id}>
      <feTurbulence type="fractalNoise" baseFrequency=".0004" numOctaves={8} seed={4} result="o1" />
      <feTurbulence type="fractalNoise" baseFrequency=".0008" numOctaves={8} seed={4} result="o2" />
      <feTurbulence type="fractalNoise" baseFrequency=".0001" numOctaves={8} seed={4} result="o3" />
      <feTurbulence type="fractalNoise" baseFrequency=".0018" numOctaves={8} seed={4} result="o4" />
      <feMerge result="island">
        <feMergeNode in="o1" /><feMergeNode in="o3" /><feMergeNode in="o1" /><feMergeNode in="o3" />
      </feMerge>
      <feGaussianBlur in="island" stdDeviation={5} result="noise" />
      <feTurbulence type="fractalNoise" baseFrequency=".0008" numOctaves={8} seed={4} result="o1" />
      <feTurbulence type="fractalNoise" baseFrequency=".0016" numOctaves={8} seed={4} result="o2" />
      <feMerge result="noise">
        <feMergeNode in="o2" /><feMergeNode in="o4" /><feMergeNode in="noise" />
      </feMerge>
      <feGaussianBlur in="noise" stdDeviation={5} result="noise" />
      <feTurbulence type="fractalNoise" baseFrequency=".0016" numOctaves={8} seed={4} result="o1" />
      <feTurbulence type="fractalNoise" baseFrequency=".002" numOctaves={8} seed={4} result="o2" />
      <feMerge result="noise">
        <feMergeNode in="o1" /><feMergeNode in="o1" /><feMergeNode in="noise" />
      </feMerge>
      <feGaussianBlur in="noise" stdDeviation={5} result="noise" />
      <feDiffuseLighting in="noise" surfaceScale={12} diffuseConstant={1} lightingColor={reverse ? '#d1bf96' : '#d7bb98'} result="lit">
        <feDistantLight azimuth={reverse ? -90 : 90} elevation={0} />
      </feDiffuseLighting>
      <feBlend in="lit" in2="SourceGraphic" mode="normal" />
    </filter>
  )
}

export function AtlasPattern() {
  const id = 'cc-atlas-' + useId().replace(/:/g, '')
  return (
    <div className="cc-atlas" aria-hidden="true">
      <svg width="0" height="0" focusable="false">
        <defs><TerrainFilter id={id} reverse={false} /><TerrainFilter id={id + '-back'} reverse /></defs>
      </svg>
      <div className="cc-atlas-layer" style={{ filter: `url(#${id}) brightness(20) contrast(1)` }} />
      <div className="cc-atlas-layer cc-atlas-back" style={{ filter: `url(#${id}-back) brightness(20) contrast(1)` }} />
    </div>
  )
}
