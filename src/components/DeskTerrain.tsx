/*! From Uiverse.io by AatreyuShau - https://uiverse.io/AatreyuShau/breezy-turkey-82
 * MIT License, Copyright (c) AatreyuShau (Rusty) */
import { useId } from 'react'

// The two counter-lit layers share the height field from the original island
// pattern. A fixed viewBox keeps the relief at the same scale on narrow cards.
export function DeskTerrain() {
  const filter = useId().replace(/:/g, '') + '-desk-relief'
  return <svg className="cc-desk-terrain" viewBox="0 0 1000 440" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <defs><filter id={filter} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency=".0004" numOctaves="8" seed="4" result="broad"/>
      <feTurbulence type="fractalNoise" baseFrequency=".0001" numOctaves="8" seed="4" result="deep"/>
      <feMerge><feMergeNode in="broad"/><feMergeNode in="deep"/><feMergeNode in="broad"/><feMergeNode in="deep"/></feMerge>
      <feGaussianBlur stdDeviation="5" result="basin"/>
      <feTurbulence type="fractalNoise" baseFrequency=".0018" numOctaves="8" seed="4" result="ridge"/>
      <feTurbulence type="fractalNoise" baseFrequency=".0016" numOctaves="8" seed="4" result="grain"/>
      <feMerge><feMergeNode in="grain"/><feMergeNode in="ridge"/><feMergeNode in="basin"/></feMerge>
      <feGaussianBlur stdDeviation="5" result="mid"/>
      <feMerge><feMergeNode in="grain"/><feMergeNode in="grain"/><feMergeNode in="mid"/></feMerge>
      <feGaussianBlur stdDeviation="5" result="height"/>
      <feDiffuseLighting in="height" surfaceScale="12" diffuseConstant="1" lightingColor="#d7bb98" result="sun">
        <feDistantLight azimuth="90" elevation="0"/>
      </feDiffuseLighting>
      <feDiffuseLighting in="height" surfaceScale="12" diffuseConstant="1" lightingColor="#d1bf96" result="shade">
        <feDistantLight azimuth="-90" elevation="0"/>
      </feDiffuseLighting>
      <feComposite in="sun" in2="shade" operator="arithmetic" k2="13" k3="10"/>
    </filter></defs>
    <rect x="-40" y="-40" width="1080" height="520" fill="#344149" filter={`url(#${filter})`}/>
  </svg>
}
