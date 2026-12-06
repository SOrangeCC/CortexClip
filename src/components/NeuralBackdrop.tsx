import neuralImage from '../assets/neural-tissue.webp?url'
import paths from '../assets/neural-paths.json'
import './neural-backdrop.css'

// The plate and the seven pulse paths use the original landing artwork's 1600 × 960 coordinates.
const fibers = paths.map(([x, y, ...controls]) => `M${x} ${y} C${controls.join(' ')}`)

export function NeuralBackdrop({ variant }: { variant: 'workspace' | 'dialog' | 'atlas' }) {
  return (
    <svg className="cc-neural-backdrop" data-neural-view={variant} viewBox="0 0 1600 960"
      preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <image href={neuralImage} width="1600" height="960" />
      {fibers.map((d, index) => <path key={d} className="cc-neural-pulse"
        d={d} pathLength="100" fill="none" strokeLinecap="round" strokeWidth="4.5"
        stroke={index < 2 ? '#9fb4ff' : index < 5 ? '#c6b8ff' : '#f0bbcf'}
        style={{ animationDuration: (6.8 + index * .41) + 's', animationDelay: (-index * 2.7) + 's' }} />)}
    </svg>
  )
}
