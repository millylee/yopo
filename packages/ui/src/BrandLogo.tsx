import type { ComponentProps } from 'react'

export interface BrandLogoProps extends Omit<ComponentProps<'img'>, 'src' | 'srcSet' | 'alt'> {
  lightSrc: string
  darkSrc: string
  alt: string
  /** Omit to follow the system. Web can also pass its manual theme preference. */
  dark?: boolean
}

export function BrandLogo({ lightSrc, darkSrc, alt, dark, ...props }: BrandLogoProps) {
  const image = <img {...props} alt={alt} src={dark ? darkSrc : lightSrc} />
  if (dark !== undefined) return image
  return (
    <picture>
      <source media="(prefers-color-scheme: dark)" srcSet={darkSrc} />
      {image}
    </picture>
  )
}
