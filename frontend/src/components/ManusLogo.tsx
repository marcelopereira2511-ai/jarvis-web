// The Manus mark (public/manus.png: a black drawing on a TRANSPARENT background). On the dark HUD a
// black drawing would vanish, so it is used as a mask and painted in the colour the caller gives
// (the tool's accent): the PNG's alpha channel is the shape, no inversion or blend mode needed.

interface Props {
  size: number
  color: string
  opacity?: number
}

export function ManusLogo({ size, color, opacity = 1 }: Props) {
  const mask = 'url(/manus.png)'
  return (
    <span
      role="img"
      aria-label="Manus"
      style={{
        display: 'inline-block', width: size, height: size, flexShrink: 0, opacity,
        background: color,
        WebkitMaskImage: mask, maskImage: mask,
        WebkitMaskSize: 'contain', maskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center', maskPosition: 'center',
      }}
    />
  )
}
